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

    while True:
        spare = provider.fast_model
        has_spare = request["model"] == provider.model and spare != provider.model
        if has_spare and _used_up_until.get((key, request["model"]), 0) > time.time():
            request = {**request, "model": spare}
        name = (key, request["model"])
        request = _without(request, _refused.get((provider.url, request["model"]), set()))

        limit = _tokens_per_minute.get(name)
        answer = max(MIN_ANSWER, min(wanted, limit - prompt_tokens - 100)) if limit else wanted
        try:
            size = "max_completion_tokens" if "max_completion_tokens" in request else "max_tokens"
            try:
                raw = await client.chat.completions.with_raw_response.create(**{**request, size: answer})
            except openai.APIStatusError as e:
                if _out_of_credit(e):
                    raise ProviderError(f"{provider.name} says your account has no credit left. Add credit or a "
                                        "payment method on their website, or pick another provider in Settings > AI.") from e
                raise
            reported = raw.headers.get("x-ratelimit-limit-tokens", "")
            if reported.isdigit():
                _tokens_per_minute[name] = int(reported)
            return raw.parse()
        except openai.RateLimitError as e:
            seconds = _wait_seconds(e)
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
