"""Outlines with line numbers: the cheap way for the agent to look at code.

Reading a whole file costs about one token per 3 to 4 characters, every step after it too,
because the history is sent again each time. An outline lists only classes, functions and
headings with their line numbers, so the agent can read just the lines it needs.
"""

from __future__ import annotations

import ast
import os
import re

SKIP_DIRS = {"node_modules", "venv", ".venv", "__pycache__", "dist", "build", ".next", "target", "coverage", ".git"}
CODE_EXTS = (".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".md", ".html", ".css", ".scss", ".go", ".rs", ".java", ".cs", ".php", ".rb")


def _doc(node) -> str:
    doc = (ast.get_docstring(node) or "").strip()
    return f"  # {doc.splitlines()[0][:80]}" if doc else ""


def _sig(fn) -> str:
    kind = "async def" if isinstance(fn, ast.AsyncFunctionDef) else "def"
    ret = f" -> {ast.unparse(fn.returns)}" if fn.returns is not None else ""
    return f"{kind} {fn.name}({ast.unparse(fn.args)}){ret}"


def _span(node) -> str:
    end = getattr(node, "end_lineno", None)
    return f"{node.lineno}-{end}" if end and end != node.lineno else f"{node.lineno}"


def python_outline(source: str) -> list[str]:
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return []
    out = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            bases = ", ".join(ast.unparse(b) for b in node.bases)
            out.append(f"{_span(node)}: class {node.name}({bases}){_doc(node)}")
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    out.append(f"{_span(item)}:     {_sig(item)}{_doc(item)}")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.append(f"{_span(node)}: {_sig(node)}{_doc(node)}")
        elif isinstance(node, (ast.Import, ast.ImportFrom)) and not out:
            continue
        elif isinstance(node, ast.Assign) and node.targets and isinstance(node.targets[0], ast.Name) and node.targets[0].id.isupper():
            out.append(f"{node.lineno}: {node.targets[0].id} = ...")
    return out


_PATTERNS = {
    "js": [
        re.compile(r"^\s*(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*\w+\s*\([^)]*\)?"),
        re.compile(r"^\s*(export\s+)?(default\s+)?class\s+\w+"),
        re.compile(r"^\s*(export\s+)?(const|let|var)\s+\w+\s*=\s*(async\s*)?(\([^)]*\)|\w+)\s*=>"),
        re.compile(r"^\s*(export\s+)?(const|let)\s+[A-Z]\w*\s*="),  # components and constants
        re.compile(r"^\s*(export\s+)?(interface|type|enum)\s+\w+"),
        re.compile(r"^\s{2,4}(async\s+)?(static\s+)?\w+\s*\([^)]*\)\s*\{\s*$"),  # class methods
    ],
    "md": [re.compile(r"^#{1,4}\s+\S")],
    "css": [re.compile(r"^[^\s{}@/][^{]*\{\s*$"), re.compile(r"^@(media|layer|keyframes|container)\b")],
    "html": [re.compile(r"<(section|header|footer|main|nav|form|script|style|template)\b[^>]*>", re.I),
             re.compile(r"\bid=\"[^\"]+\"")],
    "other": [re.compile(r"^\s*(pub\s+)?(fn|func|struct|impl|enum|trait|interface|class|def|public|private|protected)\b")],
}
_KEYWORDS = ("if ", "if(", "for ", "for(", "while", "switch", "catch", "return", "else")


def pattern_outline(source: str, ext: str, limit: int = 120) -> list[str]:
    kind = ("js" if ext in (".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte") else
            "md" if ext == ".md" else "css" if ext in (".css", ".scss") else "html" if ext == ".html" else "other")
    out = []
    for number, line in enumerate(source.splitlines(), 1):
        stripped = line.strip()
        if not stripped or stripped.startswith(_KEYWORDS) or len(stripped) > 160:
            continue
        if any(p.search(line) if kind == "html" else p.match(line) for p in _PATTERNS[kind]):
            out.append(f"{number}: {stripped.rstrip('{').strip()[:110]}")
            if len(out) >= limit:
                out.append("... (more)")
                break
    return out


def outline_text(source: str, path: str) -> list[str]:
    ext = os.path.splitext(path)[1].lower()
    return python_outline(source) if ext == ".py" else pattern_outline(source, ext)


def outline_path(path: str, max_chars: int = 4000) -> str:
    """Outline of one file, or of every code file in a folder, within max_chars."""
    if os.path.isfile(path):
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            source = f.read(800_000)
        lines = outline_text(source, path)
        total = source.count("\n") + 1
        body = "\n".join(lines) if lines else "(nothing to outline: read the file instead)"
        text = f"[Outline of {path}, {total} lines. Read a part with read_file start_line and end_line]\n{body}"
        return text if len(text) <= max_chars else text[:max_chars] + "\n... (outline cut)"

    blocks, used = [], 0
    for root, dirs, files in os.walk(path):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        for name in sorted(files):
            if not name.endswith(CODE_EXTS) or name.endswith((".min.js", ".min.css")):
                continue
            full = os.path.join(root, name)
            try:
                if os.path.getsize(full) > 800_000:
                    continue
                with open(full, "r", encoding="utf-8", errors="replace") as f:
                    lines = outline_text(f.read(), full)
            except OSError:
                continue
            rel = os.path.relpath(full, path).replace(os.sep, "/")
            block = f"## {rel}\n" + ("\n".join(lines[:25]) + ("\n..." if len(lines) > 25 else "") if lines else "(no outline)")
            if used + len(block) > max_chars:
                blocks.append("... (more files: outline a smaller folder or one file)")
                return "\n".join(blocks)
            blocks.append(block)
            used += len(block) + 1
    return "\n".join(blocks) if blocks else "(no code files in this folder)"
