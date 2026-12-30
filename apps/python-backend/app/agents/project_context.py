"""Find the project files that a chat question is about, with a plain word search."""

import os
import re
from collections import Counter

from app.core.project_files import project_files

SOURCE_EXTS = (".js", ".jsx", ".ts", ".tsx", ".py", ".css", ".html", ".md", ".go", ".rs", ".c", ".cpp", ".h",
               ".java", ".rb", ".php", ".sql", ".dart", ".kt", ".swift", ".cs", ".lua", ".vue", ".svelte")
COMMON_WORDS = {"about", "code", "does", "explain", "file", "files", "find", "from", "function", "have", "help",
                "into", "make", "please", "project", "show", "tell", "that", "their", "there", "this", "used",
                "using", "what", "when", "where", "which", "will", "with", "work", "works", "would", "write", "your"}
MAX_FILES = 3000
MAX_FILE_SIZE = 300_000
LINES_AROUND = 12


def find_project_context(question: str, root_path: str, max_files: int = 4) -> str:
    """Return parts of the files that contain the rarest words of the question."""
    words = {w.lower() for w in re.findall(r"[A-Za-z_][A-Za-z0-9_]{3,}", question)} - COMMON_WORDS
    if not words or not os.path.isdir(root_path):
        return ""

    matches = []  # (relative path, words found, lines)
    files_with_word = Counter()
    for relative in project_files(root_path, SOURCE_EXTS, MAX_FILES):
        path = os.path.join(root_path, relative)
        try:
            if os.path.getsize(path) > MAX_FILE_SIZE:
                continue
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                text = f.read()
        except OSError:
            continue
        searched = f"{relative}\n{text}".lower()
        found = {w for w in words if w in searched}
        if found:
            files_with_word.update(found)
            matches.append((relative, found, text.splitlines()))

    # A word found in few files says more about the question than one found everywhere
    def score(match):
        relative, found, _ = match
        return sum((3 if w in relative.lower() else 1) / files_with_word[w] for w in found)

    parts = []
    for relative, found, lines in sorted(matches, key=score, reverse=True)[:max_files]:
        best = max(range(len(lines)), key=lambda i: sum(1 / files_with_word[w] for w in found if w in lines[i].lower()), default=0)
        start = max(0, best - LINES_AROUND)
        snippet = "\n".join(line[:300] for line in lines[start:best + LINES_AROUND + 1])
        parts.append(f"--- {relative} (from line {start + 1}) ---\n{snippet}")
    return "\n\n".join(parts)
