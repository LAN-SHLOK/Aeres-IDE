"""Finds which project files import each other. Reads text only and never runs project code."""

import os
import re
from typing import Dict, List

from app.core.project_files import project_files

SCRIPT_EXTS = (".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte")
OTHER_EXTS = (".py", ".css", ".scss", ".html", ".c", ".cpp", ".cc", ".h", ".hpp")
MAX_FILES = 5000
MAX_FILE_SIZE = 500_000

SCRIPT_IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}/[^'"]+|@/[^'"]+)['"]""")
STYLE_IMPORT = re.compile(r"""@(?:import|use)\s+(?:url\()?['"]?([^'")\s;]+)""")
HTML_IMPORT = re.compile(r"""(?:src|href)\s*=\s*['"]([^'"#?]+)""")
C_INCLUDE = re.compile(r'^\s*#\s*include\s*"([^"]+)"', re.MULTILINE)
PY_IMPORT = re.compile(r"^[ \t]*import[ \t]+([\w.,\t ]+)", re.MULTILINE)
PY_FROM = re.compile(r"^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)", re.MULTILINE)


def build_import_graph(root_path: str) -> Dict[str, List]:
    """Return {"files": number read, "edges": [[importing file, imported file], ...]} with relative paths."""
    files = project_files(root_path, SCRIPT_EXTS + OTHER_EXTS, MAX_FILES)
    known = set(files)

    # "app.core.config" -> file, also when the package folder is below the project root
    modules: Dict[str, List[str]] = {}
    for path in files:
        if path.endswith(".py"):
            parts = path[:-3].split("/")
            if parts[-1] == "__init__":
                parts.pop()
            for start in range(len(parts)):
                modules.setdefault(".".join(parts[start:]), []).append(path)

    def by_path(source: str, target: str):
        base = ("src/" + target[2:]) if target.startswith("@/") else os.path.join(os.path.dirname(source), target)
        base = os.path.normpath(base).replace("\\", "/")
        for candidate in [base, *(base + e for e in SCRIPT_EXTS), *(f"{base}/index{e}" for e in SCRIPT_EXTS)]:
            if candidate in known:
                return candidate
        return None

    def by_module(source: str, module: str):
        found = modules.get(module, [])
        # Several files can have the same module name: take the one closest to the importing file
        return max(found, key=lambda p: len(os.path.commonprefix([p, source])), default=None)

    def python_targets(source: str, text: str):
        for match in PY_IMPORT.finditer(text):
            for name in match.group(1).split(","):
                if name.split():
                    yield by_module(source, name.split()[0])
        for match in PY_FROM.finditer(text):
            module, names = match.groups()
            dots = len(module) - len(module.lstrip("."))
            if dots:
                package = source.split("/")[:-1]
                package = package[:len(package) - (dots - 1)]
                module = ".".join(package + ([module.lstrip(".")] if module.lstrip(".") else []))
            names = [n.split()[0] for n in names.strip("()").replace("\n", " ").split(",") if n.split()]
            submodules = [by_module(source, f"{module}.{n}") for n in names]
            yield from submodules
            if not all(submodules):
                yield by_module(source, module)

    edges = set()
    for source in files:
        full = os.path.join(root_path, source)
        try:
            if os.path.getsize(full) > MAX_FILE_SIZE:
                continue
            with open(full, "r", encoding="utf-8", errors="replace") as f:
                text = f.read()
        except OSError:
            continue
        lower = source.lower()
        if lower.endswith(".py"):
            targets = python_targets(source, text)
        else:
            pattern = (SCRIPT_IMPORT if lower.endswith(SCRIPT_EXTS) else HTML_IMPORT if lower.endswith(".html")
                       else STYLE_IMPORT if lower.endswith((".css", ".scss")) else C_INCLUDE)
            targets = (by_path(source, m.group(1).lstrip("/") if lower.endswith(".html") else m.group(1))
                       for m in pattern.finditer(text))
        edges.update((source, t) for t in targets if t and t != source)
    return {"files": len(files), "edges": sorted(map(list, edges))}
