"""Names that arrive from outside and are used as folder names."""

import re

_RESERVED = re.compile(r"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", re.IGNORECASE)


def is_safe_name(name: object) -> bool:
    """True for a plain folder name: no separators, no "..", no Windows device names."""
    return (
        isinstance(name, str)
        and re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,120}", name) is not None
        and not name.endswith(".")
        and not _RESERVED.match(name)
    )
