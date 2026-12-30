"""Which AI answers the current request.

The app sends the user's choice in headers with every call, so nothing about it is stored here.
Every provider must understand the OpenAI chat format; most do.
"""

import ipaddress
import os
from contextvars import ContextVar
from dataclasses import dataclass
from urllib.parse import unquote, urlparse

from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import settings
from app.core.usage import set_profile


class ProviderError(RuntimeError):
    """The user has to change something in Settings > AI."""


@dataclass(frozen=True)
class Provider:
    name: str
    url: str
    key: str
    model: str
    fast_model: str
    vision_model: str


def _groq(key: str = "", model: str = "", fast_model: str = "") -> Provider:
    return Provider(
        name="Groq",
        url=os.environ.get("GROQ_BASE_URL", "https://api.groq.com") + "/openai/v1",
        key=key or settings.GROQ_API_KEY,
        model=model or settings.GROQ_MODEL,
        fast_model=fast_model or settings.GROQ_FAST_MODEL,
        vision_model=settings.GROQ_VISION_MODEL,
    )


_chosen: ContextVar[Provider | None] = ContextVar("ai_provider", default=None)


def current_provider() -> Provider:
    return _chosen.get() or _groq()


def is_local(host: str) -> bool:
    if host == "localhost" or host.endswith(".local"):
        return True
    try:
        return ipaddress.ip_address(host).is_private
    except ValueError:
        return False


def check_provider(provider: Provider) -> None:
    address = urlparse(provider.url)
    if address.scheme not in ("http", "https") or not address.hostname:
        raise ProviderError("The address of the AI provider is not valid. Check it in Settings > AI.")
    local = is_local(address.hostname)
    if address.scheme == "http" and provider.key and not local:
        raise ProviderError("The address of the AI provider must start with https://, or your key could be read on the way.")
    if not provider.key and not local:
        raise ProviderError(f"There is no API key for {provider.name}. Add it in Settings > AI.")


class AiProviderMiddleware:
    """Remembers the provider named in the headers while this request is answered."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            sent = {k[5:].decode(): unquote(v.decode("latin-1")).strip() for k, v in scope["headers"] if k.startswith(b"x-ai-")}
            # Whose AI usage this is counted for (the signed-in email), else "local"
            set_profile(next((unquote(v.decode("latin-1")) for k, v in scope["headers"] if k == b"x-aeres-profile"), ""))
            model, fast = sent.get("model", ""), sent.get("fast-model", "")
            if sent.get("url"):
                _chosen.set(Provider(sent.get("name") or "AI", sent["url"].rstrip("/"), sent.get("key", ""), model, fast or model, model))
            elif sent:
                _chosen.set(_groq(sent.get("key", ""), model, fast))
        await self.app(scope, receive, send)
