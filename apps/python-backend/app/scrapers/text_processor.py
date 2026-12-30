"""Splits text into pieces for the vector store."""

from __future__ import annotations

import re
from typing import List


def chunk_for_vectorization(text: str, chunk_size: int = 500) -> List[str]:
    """Pieces of about `chunk_size` characters, cut between lines.

    Only very long lines are cut inside, after a sentence, so version numbers and code stay whole.
    A piece that starts in the middle of a section repeats the section's heading.
    """
    chunks: List[str] = []
    current: List[str] = []
    heading = ""
    in_code = False

    def close():
        if any(line != heading for line in current):
            chunks.append("\n".join(current))

    for line in text.splitlines():
        if not line.strip():
            continue
        if line.startswith("```"):
            in_code = not in_code
        is_heading = not in_code and re.match(r"#{1,6} ", line)
        parts = [line]
        if len(line) > chunk_size:
            parts = re.split(r"(?<=[.!?])\s+", line)
            parts = [p[i:i + chunk_size] for p in parts for i in range(0, len(p), chunk_size)]
        for part in parts:
            size = sum(len(x) + 1 for x in current)
            if current and (size + len(part) > chunk_size or (is_heading and size > chunk_size / 2)):
                close()
                current = [heading] if heading and not is_heading else []
            current.append(part)
        if is_heading:
            heading = line[:200]
    close()
    return chunks
