from __future__ import annotations

import re
from typing import AsyncGenerator, Optional, Sequence, Union

from app.core.ai_provider import current_provider
from app.rag_engine.ai_client import create_chat


import logging


# Models that think before they answer. The thinking counts against max_tokens, so a short
# limit (a commit message, a suggestion) is used up before any answer is written.
_THINKING = re.compile(
    r"gpt-oss|gpt-5(?!.*chat)|(^|/)o[134](-|$)|gemini-(2\.5|[3-9])|deepseek-(reasoner|r1)|qwq|qwen3|magistral|grok-(3-mini|4)",
    re.IGNORECASE,
)
THINKING_ROOM = 2048


def thinks(model: str) -> bool:
    return bool(_THINKING.search(model or ""))


def _reasoning_options(model: str, max_tokens: int, fast: bool) -> dict:
    """Leave room for the thinking, and keep short jobs quick. A model that does not know
    reasoning_effort refuses it once and create_chat leaves it out from then on."""
    if not thinks(model):
        return {"max_tokens": max_tokens}
    if fast:
        return {"max_tokens": max_tokens + THINKING_ROOM, "reasoning_effort": "low"}
    return {"max_tokens": max_tokens if max_tokens >= 4096 else max_tokens + THINKING_ROOM}


async def generate_modernize_rule(prompt: str) -> str:
    """Ask for a complete rewritten file. Raises if the answer was cut off."""
    logging.info(f"[AI] Generating AST transformation rule...")
    resp = await create_chat(dict(
        model=current_provider().model,
        messages=[{"role": "user", "content": prompt}],
        # The answer is a whole file, so allow about as much as was sent plus room to think.
        # Not simply the maximum: Groq and others count this number against the rate limit.
        max_tokens=min(32768, max(4096, len(prompt) // 3 + 2048)),
        temperature=0.1,
    ))
    choice = resp.choices[0]
    if choice.finish_reason == "length":
        raise RuntimeError("This file is too long: the AI answer was cut off, so nothing was changed.")
    return (choice.message.content or "") if choice.message else ""

async def stream_modernized_code(prompt: str) -> AsyncGenerator[str, None]:
    logging.info(f"[AI] Starting stream completion...")
    stream = await create_chat(dict(
        model=current_provider().model,
        messages=[{"role": "user", "content": prompt}],
        max_tokens=8192,
        temperature=0.1,
        stream=True,
    ))
    first_chunk = True
    buffer = ""
    async for chunk in stream:
        if not chunk.choices:
            continue
        choice = chunk.choices[0]
        delta = choice.delta
        if delta and delta.content:
            content = delta.content
            if first_chunk:
                buffer += content
                if len(buffer) < 20:
                    if not any(buffer.startswith(x) for x in ("`", "``", "```")):
                        yield buffer
                        buffer = ""
                        first_chunk = False
                    continue
                else:
                    cleaned = buffer.strip()
                    if cleaned.startswith("```"):
                        nl_idx = cleaned.find("\n")
                        if nl_idx != -1:
                            cleaned = cleaned[nl_idx + 1:]
                        else:
                            cleaned = ""
                    yield cleaned
                    buffer = ""
                    first_chunk = False
            else:
                if "```" in content:
                    content = content.split("```")[0]
                    if content:
                        yield content
                    break
                yield content
    if buffer:
        yield buffer

async def stream_chat(system: str, user: str, max_tokens: int = 8192) -> AsyncGenerator[str, None]:
    stream = await create_chat(dict(
        model=current_provider().model,
        messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
        max_tokens=max_tokens,
        temperature=0.2,
        stream=True,
    ))
    async for chunk in stream:
        if not chunk.choices:  # some providers end with a message that only has numbers
            continue
        delta = chunk.choices[0].delta
        if delta and delta.content:
            yield delta.content



def with_images(text: str, images: Sequence[str] = ()):
    """Message content: plain text, or text and pictures in the OpenAI format."""
    if not images:
        return text
    return [{"type": "text", "text": text}] + [
        {"type": "image_url", "image_url": {"url": img if img.startswith("data:") else f"data:image/jpeg;base64,{img}"}}
        for img in images
    ]


async def ai_complete(
    system: str,
    user: str,
    max_tokens: int = 2048,
    temperature: float = 0.2,
    stop: Optional[Union[str, Sequence[str]]] = None,
    model: Optional[str] = None,
    intelligence_level: str = "complex",
    max_waits: int = 2,
    images: Sequence[str] = (),
) -> str:
    provider = current_provider()
    if images:
        intelligence_level = "vision"
    selected_model = model or {"fast": provider.fast_model, "vision": provider.vision_model}.get(intelligence_level, provider.model)
    kwargs = dict(
        model=selected_model,
        messages=[
            {"role": "system", "content": system},
            {"role": "user", "content": with_images(user, images)},
        ],
        temperature=temperature,
        **_reasoning_options(selected_model, max_tokens, intelligence_level == "fast"),
    )
    if stop is not None:
        kwargs["stop"] = stop
    resp = await create_chat(kwargs, max_waits=max_waits)
    choice = resp.choices[0]
    if not (choice.message and choice.message.content) and choice.finish_reason == "length":
        # A thinking model we do not know by name used all tokens to think: once more with room
        roomier = {**kwargs, "max_tokens": kwargs["max_tokens"] + 2 * THINKING_ROOM}
        choice = (await create_chat(roomier, max_waits=max_waits)).choices[0]
    return (choice.message.content or "") if choice.message else ""


async def ai_tool_complete(
    messages: list,
    tools: list = None,
    max_tokens: int = 4096,
    temperature: float = 0.1,
    on_wait=None,
):
    """Completion with tool-use (function-calling) support.
    Returns the raw response object so callers can access tool_calls.
    """
    # Auto-detect if any message contains an image_url
    has_image = False
    for msg in messages:
        content = msg.get("content")
        if isinstance(content, list):
            for item in content:
                if isinstance(item, dict) and item.get("type") == "image_url":
                    has_image = True
                    break
        if has_image:
            break

    provider = current_provider()
    model = provider.vision_model if has_image else provider.model

    kwargs = dict(
        model=model,
        messages=messages,
        max_tokens=max_tokens,
        temperature=temperature,
    )
    if tools:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = "auto"
    
    return await create_chat(kwargs, on_wait=on_wait, max_waits=30)


# A chat sentence such as "Sure, here is the code:". Code never matches: no = ( { ; and it must end like a sentence.
_CHAT_LINE = re.compile(r"^(here is|here's|sure|of course|certainly|i'll|i will|i've|let me|the fix)\b[^=({;]*[:.!]$", re.IGNORECASE)


def enforce_syntax_only(raw: str) -> str:
    """Remove the chat text and code fence around an answer, and nothing inside the code."""
    lines = raw.strip().split("\n")
    while lines and (not lines[0].strip() or _CHAT_LINE.match(lines[0].strip())):
        lines.pop(0)
    if lines and lines[0].strip().startswith("```"):
        lines.pop(0)
        closing = [i for i, line in enumerate(lines) if line.strip() == "```"]
        if closing:
            lines = lines[: closing[-1]]
    return "\n".join(lines).strip()


def assemble_strict_prompt(file_content: str, scraped_docs: str, flagged_function: str, folder_structure: str = "", dep_name: str = None) -> str:
    folder_context = f"\nWORKSPACE FOLDER STRUCTURE:\n```\n{folder_structure}\n```\n(Use this to ensure your imports and relative paths remain correct.)\n" if folder_structure else ""
    dep_instruction = f"\nCRITICAL INSTRUCTION: The user is specifically asking to remove the '{dep_name}' dependency from this file. You MUST completely rewrite the file to use modern native equivalents (e.g. native fetch API, axios, or native fs) instead of '{dep_name}'." if dep_name else ""
    return f"""You are an elite Principal Engineer and code modernization engine. Your job is to rewrite the provided file to remove the deprecated function and comprehensively modernize the entire file according to the official documentation and best practices.

DEPRECATED FUNCTION DETECTED: {flagged_function}
{folder_context}{dep_instruction}
OFFICIAL MIGRATION DOCUMENTATION (Read carefully):
{scraped_docs}

USER'S FULL FILE CONTENT:
```
{file_content}
```

RULES:
1. Locate and fix the deprecated function `{flagged_function}` in the user's code using the official migration documentation.
2. Beyond just fixing the deprecation, perform a comprehensive modernization of the entire file. Look for missing type hints, suboptimal async/await logic, legacy patterns, and performance anti-patterns.
3. Completely rewrite the user's code to be optimal and modern. Ensure all imports match the user's provided Folder Structure.
4. Output ONLY the raw, completely modernized source code. Do NOT output markdown, do NOT output explanations, do NOT wrap it in ```. Just the raw text of the file.
5. CRITICAL: You MUST output the ENTIRE file from the very first line to the very last line. Do NOT use comments like "// ... rest of the code". Do NOT truncate the file. If you truncate the file, the user's application will break.
"""


