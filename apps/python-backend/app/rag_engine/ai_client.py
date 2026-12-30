"""Send chat requests to the AI provider within the limits of the user's key.

Providers limit tokens per minute and per day. A request that is too big is made smaller, a short
limit is waited out, and when the big model is used up for the day the smaller one takes over.
"""

import asyncio
import json
import re
import time
from typing import Callable, Optional

import openai
from openai import AsyncOpenAI

from app.core import usage
from app.core.ai_provider import Provider, ProviderError, check_provider, current_provider

LONGEST_WAIT = 90  # seconds; a longer wait means the daily limit was reached
MIN_ANSWER = 600   # tokens

_tokens_per_minute = {}  # (key, model) -> limit that the provider reported
_refused = {}            # (url, model) -> options that this model does not know
_used_up_until = {}      # (key, model) -> time when it can be used again


def estimate_tokens(value) -> int:
    """Rough and slightly high, so that requests stay below the limit."""
    if isinstance(value, list):
        return sum(estimate_tokens(v) for v in value)
    if isinstance(value, dict):
        if value.get("type") == "image_url":
            return 1500
        return 4 + sum(estimate_tokens(v) for v in value.values())
    return len(value if isinstance(value, str) else json.dumps(value)) // 3


def token_limit(model: str) -> Optional[int]:
    """Tokens per minute for this key, or None when no answer has told us yet."""
    return _tokens_per_minute.get((current_provider().key, model))


def make_client(provider: Provider) -> AsyncOpenAI:
    check_provider(provider)
    headers = {"anthropic-version": "2023-06-01"} if "api.anthropic.com" in provider.url else None
    return AsyncOpenAI(api_key=provider.key or "none", base_url=provider.url, max_retries=0, default_headers=headers)


def _without(request: dict, options: set) -> dict:
    changed = {k: v for k, v in request.items() if k not in options}
    if "max_tokens" in options and "max_tokens" in request:
        changed["max_completion_tokens"] = request["max_tokens"]  # the newer name
    return changed


def _refused_option(request: dict, error: openai.BadRequestError) -> Optional[str]:
    """The option that this model does not know, or None when that is not the problem."""
    text = str(error)
    if "max_completion_tokens" in text and "max_tokens" in request:
        return "max_tokens"
    for option in ("temperature", "stop", "reasoning_effort", "tool_choice"):
        if option in request and option in text:
            return option
    return None


def _wait_seconds(error: openai.APIStatusError) -> float:
    try:
        return float(error.response.headers["retry-after"])
    except (KeyError, ValueError):
        pass
    found = re.search(r"try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)(ms|s))?", str(error))
    if found and any(found.groups()):
        hours, minutes, seconds, unit = found.groups()
        return int(hours or 0) * 3600 + int(minutes or 0) * 60 + float(seconds or 0) / (1000 if unit == "ms" else 1)
    return 20


_NO_CREDIT = ("insufficient_quota", "check your plan and billing", "credit balance is too low",
              "insufficient balance", "requires more credits")


def _out_of_credit(error: openai.APIStatusError) -> bool:
    """The account has no money left. Waiting does not help, unlike a rate limit.

    OpenAI sends this as a 429 like a rate limit, DeepSeek and OpenRouter as 402, Anthropic as 400.
    """
    text = f"{getattr(error, 'code', '') or ''} {error}".lower()
    return error.status_code == 402 or any(sign in text for sign in _NO_CREDIT)


def _duration(seconds: float) -> str:
    if seconds < 90:
        return f"{round(seconds)} seconds"
    minutes = round(seconds / 60)
    return f"{minutes} minutes" if minutes < 90 else f"{round(minutes / 60)} hours"


def _usage_numbers(found, prompt_estimate: int, answer_text: str) -> dict:
    """Token counts from the provider's `usage`, or an estimate when it sent none."""
    if found is not None and (getattr(found, "total_tokens", None) or getattr(found, "prompt_tokens", None)):
        prompt = getattr(found, "prompt_tokens", 0) or 0
        completion = getattr(found, "completion_tokens", 0) or 0
        return dict(prompt_tokens=prompt, completion_tokens=completion,
                    total_tokens=getattr(found, "total_tokens", None) or prompt + completion, estimated=False)
    completion = estimate_tokens(answer_text or "")
    return dict(prompt_tokens=prompt_estimate, completion_tokens=completion,
                total_tokens=prompt_estimate + completion, estimated=True)


def _answer_text(response) -> str:
    parts = []
    for choice in getattr(response, "choices", None) or []:
        message = getattr(choice, "message", None)
        if message is None:
            continue
        parts.append(getattr(message, "content", None) or "")
        for call in getattr(message, "tool_calls", None) or []:
            function = getattr(call, "function", None)
            parts.append(f"{getattr(function, 'name', '')}{getattr(function, 'arguments', '')}")
    return "".join(parts)


class _MeteredStream:
    """Passes a streamed answer through and counts its tokens when it ends.

    Asked with stream_options.include_usage, providers end with a chunk that has `usage` and no
    choices; it is read here, before callers skip such chunks.
    """

    def __init__(self, stream, provider: str, model: str, prompt_estimate: int, headers=None):
        self._stream, self._provider, self._model = stream, provider, model
        self._prompt_estimate, self._headers = prompt_estimate, headers
        self._usage, self._text, self._recorded = None, [], False

    def __getattr__(self, name):
        return getattr(self._stream, name)

    def _record(self):
        if self._recorded:
            return
        self._recorded = True
        usage.record(self._provider, self._model, headers=self._headers,
                     **_usage_numbers(self._usage, self._prompt_estimate, "".join(self._text)))

    async def __aiter__(self):
        try:
            async for chunk in self._stream:
                if getattr(chunk, "usage", None) is not None:
                    self._usage = chunk.usage
                for choice in getattr(chunk, "choices", None) or []:
                    delta = getattr(choice, "delta", None)
                    if delta is not None and getattr(delta, "content", None):
                        self._text.append(delta.content)
                yield chunk
        finally:
            self._record()


async def create_chat(request: dict, on_wait: Callable[[str], None] = None, max_waits: int = 2):
    """Like client.chat.completions.create(**request). `on_wait` gets a sentence for the user."""
    provider = current_provider()
    key = provider.key
    say = on_wait or (lambda text: None)
    client = make_client(provider)
    if not request["model"]:
        raise ProviderError("No AI model is chosen. Pick one in Settings > AI.")
    wanted = request["max_tokens"]
    prompt_tokens = estimate_tokens(request["messages"]) + estimate_tokens(request.get("tools") or [])
    waits = failures = 0
    made_smaller = set()
    streaming = bool(request.get("stream"))
    dropped_usage_option = False  # retried once without stream_options after a 400

    while True:
        spare = provider.fast_model
        has_spare = request["model"] == provider.model and spare != provider.model
        if has_spare and _used_up_until.get((key, request["model"]), 0) > time.time():
            request = {**request, "model": spare}
        name = (key, request["model"])
        request = _without(request, _refused.get((provider.url, request["model"]), set()))

        limit = _tokens_per_minute.get(name)
        answer = max(MIN_ANSWER, min(wanted, limit - prompt_tokens - 100)) if limit else wanted
        size = "max_completion_tokens" if "max_completion_tokens" in request else "max_tokens"
        body = {**request, size: answer}
        asks_usage = (streaming and not dropped_usage_option
                      and "stream_options" not in _refused.get((provider.url, request["model"]), set()))
        if asks_usage:
            body["stream_options"] = {"include_usage": True}
        try:
            try:
                raw = await client.chat.completions.with_raw_response.create(**body)
            except openai.APIStatusError as e:
                if _out_of_credit(e):
                    usage.record_limit_hit(provider.name, request["model"], used_up_seconds=3600,
                                           headers=getattr(e.response, "headers", None))
                    raise ProviderError(f"{provider.name} says your account has no credit left. Add credit or a "
                                        "payment method on their website, or pick another provider in Settings > AI.") from e
                raise
            reported = raw.headers.get("x-ratelimit-limit-tokens", "")
            if reported.isdigit():
                _tokens_per_minute[name] = int(reported)
            if streaming:
                if dropped_usage_option:  # it worked without: this provider does not know the option
                    _refused.setdefault((provider.url, request["model"]), set()).add("stream_options")
                return _MeteredStream(raw.parse(), provider.name, request["model"], prompt_tokens, raw.headers)
            response = raw.parse()
            usage.record(provider.name, request["model"], headers=raw.headers,
                         **_usage_numbers(getattr(response, "usage", None), prompt_tokens, _answer_text(response)))
            return response
        except openai.RateLimitError as e:
            seconds = _wait_seconds(e)
            usage.record_limit_hit(provider.name, request["model"],
                                   used_up_seconds=seconds if seconds > LONGEST_WAIT else None,
                                   headers=getattr(e.response, "headers", None))
            if seconds > LONGEST_WAIT:
                _used_up_until[name] = time.time() + seconds
                if has_spare and request["model"] != spare and _used_up_until.get((key, spare), 0) < time.time():
                    say("The daily limit of the main AI model is used up. Continuing with the smaller model.")
                    continue
                raise RuntimeError(f"{provider.name} rate limit: your key is used up for now. Try again in about {_duration(seconds)}.") from e
            waits += 1
            if waits > max_waits:
                raise RuntimeError(f"{provider.name} rate limit: your key gets too few tokens per minute. Try again in a minute.") from e
            say(f"The limit per minute of {provider.name} is reached. Continuing by itself in {_duration(seconds + 1)}...")
            await asyncio.sleep(seconds + 1)
        except (openai.APIConnectionError, openai.InternalServerError) as e:
            failures += 1
            if failures > 3 or max_waits == 0:
                raise RuntimeError(f"{provider.name} did not answer at {provider.url}. Check your internet connection, or that the local AI is running.") from e
            say(f"{provider.name} did not answer. Trying again...")
            await asyncio.sleep(2 ** failures)
        except (openai.AuthenticationError, openai.PermissionDeniedError) as e:
            raise ProviderError(f"{provider.name} does not accept your API key. Check it in Settings > AI.") from e
        except openai.NotFoundError as e:
            raise ProviderError(f"{provider.name} does not have the model \"{request['model']}\" at {provider.url}. Pick another one in Settings > AI.") from e
        except openai.BadRequestError as e:
            option = _refused_option(request, e)
            if option is None and asks_usage:
                # Some OpenAI-compatible servers refuse stream_options: once more without it
                if "stream_options" in str(e) or "include_usage" in str(e):
                    _refused.setdefault((provider.url, request["model"]), set()).add("stream_options")
                dropped_usage_option = True
                continue
            if option is None:
                raise
            _refused.setdefault((provider.url, request["model"]), set()).add(option)
        except openai.APIStatusError as e:
            if e.status_code != 413:
                raise
            if name in made_smaller:
                raise RuntimeError("This request is larger than your key allows per minute. Ask for a smaller part of the work.") from e
            made_smaller.add(name)
            found = re.search(r"Limit (\d+)", str(e))
            _tokens_per_minute[name] = int(found.group(1)) if found else 8000
