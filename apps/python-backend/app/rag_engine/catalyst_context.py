"""Extra facts for Catalyst answers, read from the imported repository on disk.

The search only returns short snippets. With those alone the model guessed which class
owns a method, what a method returns and how the project writes its tests. Two cheap
additions fix most of that:
- an outline of each file the search found: classes, their bases, every method with its
  full signature and the first line of its docstring;
- the start of the test file for that code, so new tests follow the project's style
  (for example freezegun instead of time.sleep).
Both are trimmed to fit the small per-minute token limits of free keys.
"""

from __future__ import annotations

import ast
import os
import re

MAX_OUTLINE_CHARS = 2200
MAX_TEST_CHARS = 1100
_JS_EXTS = (".js", ".jsx", ".ts", ".tsx")
_TEST_HINTS = {
    "freezegun": "Time is frozen with freezegun (freeze_time), not time.sleep.",
    "time_machine": "Time is controlled with time_machine, not time.sleep.",
    "monkeypatch": "pytest monkeypatch is used for patching.",
    "unittest.mock": "unittest.mock is used for patching.",
    "@pytest.fixture": "pytest fixtures are used.",
    "pytest.mark.parametrize": "Cases are written with pytest.mark.parametrize.",
    "unittest.TestCase": "Tests are unittest.TestCase classes.",
    "describe(": "Tests use describe/it blocks.",
    "vi.": "Tests use Vitest (vi).",
    "jest.": "Tests use Jest.",
}


def _inside(repo_path: str, rel_path: str) -> str | None:
    """Absolute path of rel_path, or None when it would leave the repository."""
    root = os.path.realpath(repo_path)
    full = os.path.realpath(os.path.join(root, rel_path))
    return full if full.startswith(root + os.sep) and os.path.isfile(full) else None


def _read(path: str, limit: int = 400_000) -> str:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read(limit)
    except OSError:
        return ""


def _first_doc_line(node) -> str:
    doc = ast.get_docstring(node) or ""
    line = doc.strip().splitlines()[0] if doc.strip() else ""
    return f"  # {line[:90]}" if line else ""


def _signature(fn) -> str:
    prefix = "async def" if isinstance(fn, ast.AsyncFunctionDef) else "def"
    args = ast.unparse(fn.args)
    ret = f" -> {ast.unparse(fn.returns)}" if fn.returns is not None else ""
    return f"{prefix} {fn.name}({args}){ret}:"


def python_outline(source: str) -> str:
    """Classes with bases and method signatures, plus top-level functions."""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return ""
    lines = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            bases = ", ".join(ast.unparse(b) for b in node.bases)
            lines.append(f"class {node.name}({bases}):{_first_doc_line(node)}")
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    lines.append(f"    {_signature(item)}{_first_doc_line(item)}")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            lines.append(f"{_signature(node)}{_first_doc_line(node)}")
        elif isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "__all__" for t in node.targets):
            lines.append("__all__ = [...]  # this module lists its public names")
    return "\n".join(lines)


_JS_DECL = re.compile(
    r"^\s*(export\s+)?(default\s+)?(async\s+)?(function\s*\*?\s*\w+\s*\([^)]*\)|class\s+\w+(\s+extends\s+[\w.]+)?|"
    r"(const|let)\s+\w+\s*=\s*(async\s*)?\([^)]*\)\s*=>)",
)
_JS_METHOD = re.compile(r"^\s{2,}(async\s+)?(static\s+)?(get\s+|set\s+)?(\w+)\s*\([^)]*\)\s*\{")


def js_outline(source: str) -> str:
    lines = []
    for raw in source.splitlines():
        if _JS_DECL.match(raw):
            lines.append(raw.strip().rstrip("{").strip())
        elif _JS_METHOD.match(raw) and not raw.strip().startswith(("if", "for", "while", "switch", "catch", "return")):
            lines.append("    " + raw.strip().rstrip("{").strip())
    return "\n".join(lines)


def file_outlines(repo_path: str, rel_paths: list[str], max_chars: int = MAX_OUTLINE_CHARS) -> str:
    blocks, used = [], 0
    for rel in dict.fromkeys(rel_paths):  # keep order, drop repeats
        full = _inside(repo_path, rel)
        if not full:
            continue
        source = _read(full)
        outline = python_outline(source) if rel.endswith(".py") else js_outline(source) if rel.endswith(_JS_EXTS) else ""
        if not outline:
            continue
        block = f"FILE: {rel}\n{outline}"
        if used + len(block) > max_chars:
            room = max_chars - used
            if room > 200:
                blocks.append(block[:room] + "\n... (outline cut)")
            break
        blocks.append(block)
        used += len(block)
    return "\n\n".join(blocks) if blocks else "(No outline available.)"


def _is_test_file(name: str) -> bool:
    return bool(re.match(r"(test_.*\.py|.*_test\.py|.*\.(test|spec)\.[jt]sx?)$", name))


def find_test_files(repo_path: str, rel_paths: list[str], limit: int = 2) -> list[str]:
    """Test files named after the source files, for example timed.py -> test_timed.py."""
    stems = {os.path.splitext(os.path.basename(p))[0] for p in rel_paths if not _is_test_file(os.path.basename(p))}
    found = []
    for root, dirs, files in os.walk(repo_path):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("node_modules", "venv", ".venv")]
        for name in files:
            if not _is_test_file(name):
                continue
            stem = re.sub(r"^test_|_test$|\.(test|spec)$", "", os.path.splitext(name)[0])
            if stem in stems:
                found.append(os.path.relpath(os.path.join(root, name), repo_path).replace(os.sep, "/"))
    return sorted(found)[:limit]


def project_test_style(repo_path: str, rel_paths: list[str], max_chars: int = MAX_TEST_CHARS) -> str:
    """The start of the matching test file(s) plus short notes on the style they use."""
    tests = find_test_files(repo_path, rel_paths)
    if not tests:
        return "(No matching test file found. Say where you would put the tests.)"
    parts, notes = [], []
    per_file = max_chars // len(tests)
    for rel in tests:
        source = _read(os.path.join(repo_path, rel))
        for key, note in _TEST_HINTS.items():
            if key in source and note not in notes:
                notes.append(note)
        parts.append(f"FILE: {rel}\n{source[:per_file]}")
    head = "Style notes: " + " ".join(notes) + "\n\n" if notes else ""
    return head + "\n\n".join(parts)
