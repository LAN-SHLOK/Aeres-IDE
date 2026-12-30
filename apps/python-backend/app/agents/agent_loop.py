"""
Aeres Agent Loop — The brain of the agentic coding assistant.

Implements a tool-use loop where the LLM decides which tools to call,
executes them, and feeds results back until a final answer is produced.
"""

import fnmatch
import os
import json
import asyncio
import re
import urllib.request
from typing import AsyncGenerator, Dict, List, Optional
from app.agents.agent_memory import fit_history
from app.agents.code_outline import outline_path
from app.core.ai_provider import current_provider
from app.rag_engine.ai_gateway import ai_tool_complete
from app.rag_engine.ai_client import estimate_tokens, token_limit
from app.rag_engine.vector_db import query_relevant_fix
from app.agents.agent_tools import (
    fetch_public_url,
    open_request,
    resolve_in_workspace,
    run_command,
    wait_for_answer,
)

# ──────────────────────────────────────────
# Tool Definitions (Groq function-calling format)
# ──────────────────────────────────────────

AGENT_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a file, or only lines start_line to end_line. Long files come in parts: the answer says which start_line gives the next part.",
            "parameters": {
                "type": "object",
                "properties": {
                    "file_path": {
                        "type": "string",
                        "description": "Absolute path to the file to read"
                    },
                    "start_line": {
                        "type": "integer",
                        "description": "First line to read. Default 1."
                    },
                    "end_line": {
                        "type": "integer",
                        "description": "Last line to read. Optional."
                    }
                },
                "required": ["file_path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "outline",
            "description": "List the classes, functions and headings of a file, or of all code files in a folder, with line numbers. Much cheaper than read_file: use it first, then read only the lines you need.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute path of a file or folder"}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "update_plan",
            "description": "Save the plan for a task with several parts. It stays visible to you for the whole task, even when old steps are forgotten. Mark finished steps with [x].",
            "parameters": {
                "type": "object",
                "properties": {
                    "steps": {"type": "string", "description": "One step per line, for example: [x] create index.html"}
                },
                "required": ["steps"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Create a NEW file or OVERWRITE an existing file with the provided content. For existing files, the user will be asked to accept or reject. Use edit_file for surgical changes instead.",
            "parameters": {
                "type": "object",
                "properties": {
                    "file_path": {
                        "type": "string",
                        "description": "Absolute path to the file to write"
                    },
                    "content": {
                        "type": "string",
                        "description": "The complete file content to write"
                    },
                    "description": {
                        "type": "string",
                        "description": "Brief explanation of what this write does"
                    }
                },
                "required": ["file_path", "content", "description"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "Make a surgical edit to an existing file by replacing specific text. The user will be shown a diff and asked to accept or reject.",
            "parameters": {
                "type": "object",
                "properties": {
                    "file_path": {
                        "type": "string",
                        "description": "Absolute path to the file to edit"
                    },
                    "find": {
                        "type": "string",
                        "description": "The exact text to find and replace (must match exactly)"
                    },
                    "replace": {
                        "type": "string",
                        "description": "The replacement text"
                    },
                    "description": {
                        "type": "string",
                        "description": "Brief explanation of what this edit does"
                    }
                },
                "required": ["file_path", "find", "replace", "description"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "search_code",
            "description": "Search the entire codebase for a text pattern. Returns matching file paths and line numbers.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "The text pattern to search for"
                    },
                    "file_pattern": {
                        "type": "string",
                        "description": "Optional glob pattern to filter files (e.g., '*.py', '*.jsx')"
                    }
                },
                "required": ["query"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "list_directory",
            "description": "List all files and subdirectories in a directory. Use this to understand project structure.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path to the directory to list"
                    },
                    "recursive": {
                        "type": "boolean",
                        "description": "If true, list recursively (max 3 levels deep)"
                    }
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Execute a shell command and get its output. The user approves it first and it is stopped after 120 seconds. Good for quick checks like 'node -v', 'dir', etc.",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "The shell command" },
                    "cwd": { "type": "string", "description": "Working directory (defaults to workspace root)" }
                },
                "required": ["command"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "run_in_terminal",
            "description": "Run a command in the IDE's visible integrated terminal (Windows PowerShell on Windows, so join commands with ; and not &&). The user approves it and sees the output live, but you do NOT get the output. Use for: npm run dev, python app.py, pip install, npm install, long-running servers, etc.",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Command to run in the IDE terminal" }
                },
                "required": ["command"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "ask_user",
            "description": "Ask the user a clarifying question when the instruction is ambiguous.",
            "parameters": {
                "type": "object",
                "properties": {
                    "question": { "type": "string", "description": "The question" }
                },
                "required": ["question"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "create_plan",
            "description": "Create an implementation plan as a markdown artifact in .aeres/plans/. Use this BEFORE starting complex multi-step tasks to outline your approach, design decisions, and ordered steps.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Short descriptive title for the plan (used as filename slug)" },
                    "content": { "type": "string", "description": "Full markdown content of the implementation plan" }
                },
                "required": ["title", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "create_walkthrough",
            "description": "Create a walkthrough/summary markdown artifact in .aeres/walkthroughs/. Use this AFTER completing work to document what was changed, tested, and verified.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Short descriptive title for the walkthrough" },
                    "content": { "type": "string", "description": "Full markdown content summarizing the work done" }
                },
                "required": ["title", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "save_context",
            "description": "Persist a knowledge note for future conversations in .aeres/context/. Save important project decisions, architecture notes, or user preferences so you can recall them in future sessions.",
            "parameters": {
                "type": "object",
                "properties": {
                    "topic": { "type": "string", "description": "Topic identifier (used as filename, e.g. 'tech_stack', 'architecture')" },
                    "content": { "type": "string", "description": "The knowledge content to persist" }
                },
                "required": ["topic", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "open_browser",
            "description": "Open a URL in the user's system browser for verification. Use after starting a dev server, deploying, or when you need the user to see a web page.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "The URL to open" },
                    "reason": { "type": "string", "description": "Brief reason for opening this URL" }
                },
                "required": ["url"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "multi_edit_file",
            "description": "Make multiple surgical find-and-replace edits to a file in a single pass. Use this for complex refactors or multi-line changes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "file_path": { "type": "string", "description": "Absolute path to the file to edit" },
                    "description": { "type": "string", "description": "Brief explanation of what this edit does" },
                    "edits": {
                        "type": "array",
                        "description": "List of find/replace chunks",
                        "items": {
                            "type": "object",
                            "properties": {
                                "find": { "type": "string", "description": "The exact text to find and replace (must match exactly)" },
                                "replace": { "type": "string", "description": "The replacement text" }
                            },
                            "required": ["find", "replace"]
                        }
                    }
                },
                "required": ["file_path", "description", "edits"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "read_url",
            "description": "Fetch content from a web URL. The HTML will be stripped and returned as basic text. Use this to read documentation, API references, or external knowledge.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "The URL to fetch (must start with http:// or https://)" }
                },
                "required": ["url"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "semantic_search",
            "description": "Perform a semantic natural language query against the codebase vector database to find related files and snippets.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "The search query (e.g., 'jwt validation logic')" }
                },
                "required": ["query"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "search_web",
            "description": "Search the web (DuckDuckGo) for documentation, tutorials, or error resolutions.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "The search term or error message" }
                },
                "required": ["query"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "find_symbol",
            "description": "Find the definition of a specific class, function, or symbol name in the codebase.",
            "parameters": {
                "type": "object",
                "properties": {
                    "symbol": { "type": "string", "description": "The class or function name to locate" }
                },
                "required": ["symbol"]
            }
        }
    },
]

# ──────────────────────────────────────────
# System Prompt
# ──────────────────────────────────────────

# Sent again with every step, so every sentence here costs part of the user's limit
AGENT_SYSTEM_PROMPT = """You are Aeres, a careful senior software engineer working inside Aeres IDE on the user's Windows, macOS or Linux computer. Finish the whole task with the tools, not only the first part of it.

How to work:
- For a task with several parts, decide the steps first, then do them one at a time.
- For a task with several parts, save the steps with update_plan and mark each one [x] when done.
- Find files with search_code or list_directory. Never guess a path.
- Look at code with outline first, then read only the lines you need (read_file start_line and end_line). Do not read whole files you do not need.
- Read the part of a file you will change before you change it. In edit_file, `find` must be the exact text, with enough lines to match only once.
- Prefer small edits to rewriting a file. Create a long new file in parts: write_file for the first part, then edit_file to add the rest.
- Write complete, working code without placeholders. Follow the style of the project.
- Before you rename or change something shared, search for its uses and update them.
- When a command or edit fails, read the error, find the cause and fix it. If the same approach fails twice, try another one.
- Check your work with the project's own tests, build or type check when it has one. Use run_command when you need the output, and run_in_terminal for servers that keep running.
- The user approves every edit and command. If one is rejected, do not try the same thing again.
- Use ask_user only when you cannot decide something yourself.

When everything is done, answer with a short summary: what you changed, how you checked it, and anything that is not finished. Never say something works if you did not check it."""

# ──────────────────────────────────────────
# Tool Execution (Server-side for read-only tools)
# ──────────────────────────────────────────

def _cut(text: str, size: int) -> str:
    return text if len(text) <= size else text[:size].rsplit("\n", 1)[0] + "\n... (outline cut: search_code finds the rest)"


def execute_read_file(args: dict, root_path: str, max_chars: int = 12000, outline_first: bool = False) -> str:
    """Read a file, or the part from start_line (to end_line) that fits in max_chars.

    With outline_first (keys with a small limit per minute), a file that does not fit whole
    is answered with its outline and its first lines, so the agent reads only what it needs."""
    fp = args.get("file_path", "")
    try:
        fp = resolve_in_workspace(fp, root_path)
        with open(fp, "r", encoding="utf-8", errors="replace") as f:
            text = f.read()
        lines = text.split("\n")
        asked_part = args.get("start_line") or args.get("end_line")
        if outline_first and not asked_part and len(text) > max_chars:
            from app.agents.code_outline import outline_text
            outline = outline_text(text, fp)
            if outline:
                head = "\n".join(lines[:30])
                return (f"[File: {fp}, {len(lines)} lines: too long to send whole. Outline with line numbers, "
                        f"then lines 1-30. Read the part you need with start_line and end_line.]\n"
                        + _cut("\n".join(outline), max_chars // 2) + f"\n\n[Lines 1-30]\n{head}")
        start = max(1, int(args.get("start_line") or 1))
        if start > len(lines):
            return f"Error: the file has only {len(lines)} lines"
        last = min(len(lines), int(args.get("end_line") or len(lines)))
        if last < start:
            return f"Error: end_line {last} is before start_line {start}"
        end, size = start - 1, 0
        while end < last and (end < start or size + len(lines[end]) < max_chars):
            size += len(lines[end]) + 1
            end += 1
        more = "" if end >= last else f"\n[More lines follow. Use start_line={end + 1} to read on.]"
        return f"[File: {fp}, lines {start}-{end} of {len(lines)}]\n" + "\n".join(lines[start - 1:end]) + more
    except FileNotFoundError:
        return f"Error: File not found: {fp}"
    except Exception as e:
        return f"Error reading file: {e}"

def known_tool_name(name: str) -> str:
    """Our name for a tool. gpt-oss models often add a namespace they were trained with,
    such as "repo_browser.list_directory" or "functions.read_file"."""
    name = name or ""
    if "." in name:
        last = name.rsplit(".", 1)[1]
        if any(t["function"]["name"] == last for t in AGENT_TOOLS):
            return last
    return name


def _tool_call_for_history(tc) -> dict:
    """A tool call as it goes back to the AI, with everything the model sent.

    Gemini 3 adds extra_content.google.thought_signature and refuses the next request
    when it is missing, so the call must not be rebuilt from its name and arguments only.
    """
    entry = tc.model_dump(exclude_none=True) if hasattr(tc, "model_dump") else {}
    entry["id"] = tc.id
    entry["type"] = "function"
    entry["function"] = {**entry.get("function", {}), "name": tc.function.name, "arguments": tc.function.arguments}
    return entry


SEARCH_MAX_BYTES = 2_000_000
_BINARY_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".pdf", ".zip", ".gz", ".tar",
                ".7z", ".exe", ".dll", ".so", ".dylib", ".pyc", ".class", ".jar", ".woff", ".woff2", ".ttf",
                ".otf", ".mp3", ".mp4", ".wav", ".mov", ".db", ".sqlite", ".bin"}


def _searchable_text(path: str) -> bool:
    """A text file that is not too large. Binary files contain NUL bytes near the start."""
    if os.path.splitext(path)[1].lower() in _BINARY_EXTS:
        return False
    try:
        if os.path.getsize(path) > SEARCH_MAX_BYTES:
            return False
        with open(path, "rb") as fh:
            return b"\0" not in fh.read(8192)
    except OSError:
        return False


def execute_search_code(args: dict, root_path: str) -> str:
    """Search the codebase for a pattern."""
    query = args.get("query", "")
    file_pattern = args.get("file_pattern", "")
    
    results = []
    skip = {".git", "node_modules", "venv", "__pycache__", ".next", "dist", "build", ".venv"}

    for root, dirs, files in os.walk(root_path):
        dirs[:] = [d for d in dirs if d not in skip]
        for f in files:
            if file_pattern and not fnmatch.fnmatch(f, file_pattern):
                continue
            fp = os.path.join(root, f)
            # Every text file is searched (.vue, .svelte, .scss, .h, .mjs, Dockerfile...), not a fixed list
            if not _searchable_text(fp):
                continue
            try:
                with open(fp, "r", encoding="utf-8", errors="replace") as fh:
                    for i, line in enumerate(fh, 1):
                        if query.lower() in line.lower():
                            rel = os.path.relpath(fp, root_path)
                            results.append(f"  {rel}:{i}  {line.strip()[:120]}")
                            if len(results) > 50:
                                return f"Found {len(results)}+ matches for '{query}':\n" + "\n".join(results)
            except:
                continue
    
    if not results:
        return f"No matches found for '{query}'"
    return f"Found {len(results)} matches for '{query}':\n" + "\n".join(results)

def execute_list_directory(args: dict, root_path: str) -> str:
    """List directory contents."""
    recursive = args.get("recursive", False)
    try:
        dir_path = resolve_in_workspace(args.get("path") or root_path, root_path)
    except PermissionError as e:
        return f"Error: {e}"
    
    if not os.path.isdir(dir_path):
        return f"Error: Not a directory: {dir_path}"
    
    skip = {".git", "node_modules", "venv", "__pycache__", ".next", "dist", "build", ".venv"}
    output = [f"[Directory: {dir_path}]"]
    
    def list_level(path, prefix="", depth=0):
        if depth > (3 if recursive else 0):
            return
        try:
            entries = sorted(os.listdir(path))
        except:
            return
        for entry in entries:
            if entry in skip:
                continue
            full = os.path.join(path, entry)
            is_dir = os.path.isdir(full)
            icon = "[DIR]" if is_dir else "[FILE]"
            output.append(f"{prefix}{icon} {entry}")
            if is_dir and recursive:
                list_level(full, prefix + "  ", depth + 1)
    
    list_level(dir_path)
    return "\n".join(output[:200])

def execute_search_web(query: str) -> str:
    """Search DuckDuckGo HTML without external API keys and return premium structured text."""
    import urllib.parse
    from bs4 import BeautifulSoup
    try:
        url = "https://html.duckduckgo.com/html/"
        data = urllib.parse.urlencode({"q": query}).encode("utf-8")
        req = urllib.request.Request(
            url, 
            data=data,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
                "Content-Type": "application/x-www-form-urlencoded"
            }
        )
        with urllib.request.urlopen(req, timeout=10) as response:
            html = response.read()
            soup = BeautifulSoup(html, "html.parser")
            results = []
            
            # Look for normal result blocks
            for r in soup.find_all("div", class_="result__body")[:5]:
                title_elem = r.find("a", class_="result__url")
                snippet_elem = r.find("a", class_="result__snippet")
                
                title = title_elem.text.strip() if title_elem else "Result"
                link = title_elem["href"] if title_elem and title_elem.has_attr("href") else "#"
                snippet = snippet_elem.text.strip() if snippet_elem else ""
                
                # Resolve DuckDuckGo redirect link if present
                if "uddg=" in link:
                    try:
                        parsed = urllib.parse.urlparse(link)
                        qs = urllib.parse.parse_qs(parsed.query)
                        if "uddg" in qs:
                            link = qs["uddg"][0]
                    except:
                        pass
                
                results.append(f"- **{title}**\n  URL: {link}\n  Snippet: {snippet}")
                
            if results:
                return "\n\n".join(results)
            return "No web results found."
    except Exception as e:
        return f"Web search error: {str(e)}"


def execute_find_symbol(symbol: str, root_path: str) -> str:
    """Find a symbol definition across Python, JavaScript, and TypeScript files with rich surrounding context."""
    matches = []
    py_fn = re.compile(rf"^\s*(def|async\s+def)\s+{re.escape(symbol)}\b")
    py_cl = re.compile(rf"^\s*class\s+{re.escape(symbol)}\b")
    js_fn = re.compile(rf"\b(function|class)\s+{re.escape(symbol)}\b")
    js_const = re.compile(rf"\b(const|let|var)\s+{re.escape(symbol)}\b")
    
    ignore_dirs = {".git", "node_modules", "dist", "build", "venv", ".venv", "__pycache__", ".aeres", ".next"}
    
    for root, dirs, files in os.walk(root_path):
        dirs[:] = [d for d in dirs if d not in ignore_dirs]
        for file in files:
            if not file.endswith((".py", ".js", ".jsx", ".ts", ".tsx")):
                continue
            fp = os.path.join(root, file)
            try:
                with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                    lines = f.readlines()
                    
                for line_num, line in enumerate(lines, 1):
                    if (py_fn.search(line) or py_cl.search(line) or 
                        js_fn.search(line) or js_const.search(line) or
                        f"class {symbol}" in line or f"function {symbol}" in line or
                        f"interface {symbol}" in line or f"type {symbol}" in line):
                        
                        rel_path = os.path.relpath(fp, root_path)
                        
                        # Extract surrounding lines (5 before, 10 after)
                        start = max(0, line_num - 6)
                        end = min(len(lines), line_num + 11)
                        snippet_lines = []
                        for idx in range(start, end):
                            prefix = "--> " if idx == line_num - 1 else "    "
                            snippet_lines.append(f"{prefix}{idx+1}: {lines[idx].rstrip()}")
                        
                        snippet = "\n".join(snippet_lines)
                        matches.append(
                            f"- **{symbol}** defined in `{rel_path}` at line **{line_num}**:\n"
                            f"```\n{snippet}\n```"
                        )
                        break # One match per file is enough
            except Exception:
                pass
    if matches:
        return "\n\n".join(matches[:5])
    return f"Symbol '{symbol}' not found in codebase."


# ──────────────────────────────────────────
# Agent Loop — The Main Brain
# ──────────────────────────────────────────

async def run_agent_loop(**kwargs) -> AsyncGenerator[dict, None]:
    """Run the agent. The last event is always "done", so the UI knows it can stop waiting."""
    try:
        async for step in _agent_steps(**kwargs):
            yield step
    except Exception as e:
        yield {"type": "error", "content": f"The agent stopped: {e}"}
    yield {"type": "done"}


# Tools the user must approve first. The UI does the work for all of them except
# run_command and sends back the result.
APPROVAL_TOOLS = {"write_file", "edit_file", "multi_edit_file", "run_command", "run_in_terminal", "open_browser"}


# Enough for coding. Used alone when the key allows few tokens per minute, because the list is sent every time
CORE_TOOLS = {"read_file", "outline", "update_plan", "write_file", "edit_file", "search_code", "list_directory",
              "run_command", "run_in_terminal", "ask_user"}


def compact_tools(tools: list) -> list:
    """The same tools with short descriptions: the list is sent with every step."""
    def first_sentence(text: str, size: int) -> str:
        text = (text or "").strip()
        cut = text.find(". ")
        text = text[: cut + 1] if 0 < cut < size else text
        return text if len(text) <= size else text[: size - 3].rstrip() + "..."

    out = []
    for tool in tools:
        fn = tool["function"]
        params = fn.get("parameters", {})
        props = {name: {**spec, "description": first_sentence(spec.get("description", ""), 60)}
                 if spec.get("description") else spec
                 for name, spec in params.get("properties", {}).items()}
        out.append({"type": "function", "function": {
            **fn, "description": first_sentence(fn.get("description", ""), 160),
            "parameters": {**params, "properties": props}}})
    return out


def with_plan(system: str, plan: str) -> str:
    """The system prompt with the current plan: it is never cut from the history."""
    return f"{system}\n\nYour plan for this task (keep it up to date with update_plan):\n{plan}" if plan else system


def _log_line(tool: str, args: dict, result: str) -> str:
    target = next((str(args[k]) for k in ("file_path", "command", "query", "path", "url", "symbol", "title") if args.get(k)), "")
    exit_code = re.search(r"\[Exit code: -?\d+\]", result)
    outcome = exit_code.group() if exit_code else result.split("\n")[0][:80]
    return f"{tool} {target[:100]}: {outcome}"


def _stopped_text(reason: str, log: list) -> str:
    done = [line for line in log if not line.startswith(("read_file", "search", "list_directory", "find_symbol"))]
    steps = "\n".join(f"- {line}" for line in done[-15:]) or "- No files were changed."
    return f"{reason} Done so far:\n{steps}\n\nWrite \"continue\" to go on from here."


async def _agent_steps(
    instruction: str,
    context: str,
    file_path: str,
    root_path: str,
    conversation: List[dict] = None,
    images: List[str] = None,
    max_iterations: int = 40,
) -> AsyncGenerator[dict, None]:
    """
    Run the agentic loop. Yields step events as dicts:
    - { type: "thinking", content: "..." }
    - { type: "tool_call", tool: "read_file", args: {...}, id: "..." }
    - { type: "tool_result", tool: "read_file", result: "...", id: "..." }
    - { type: "needs_confirm", tool: "write_file", args: {...}, id: "..." }
    - { type: "message", content: "final answer" }
    - { type: "error", content: "..." }
    """
    
    # Build initial message history
    messages = [{"role": "system", "content": AGENT_SYSTEM_PROMPT}]
    
    # Add conversation history if provided
    if conversation:
        for msg in conversation[-10:]:  # last 10 messages for context
            messages.append({"role": msg.get("role", "user"), "content": msg.get("content", "")})
    
    # Keys with a small limit per minute get less extra text: it is sent again with every step
    first_limit = token_limit(current_provider().model)
    lean = bool(first_limit and first_limit < 15000)

    # Build the user message with context
    user_msg = instruction
    if file_path:
        user_msg += f"\n\n[Active file: {file_path}]"
    if context:
        preview = 800 if lean else 2000
        user_msg += f"\n\n[File content preview (first {preview} chars)]:\n{context[:preview]}"
    user_msg += f"\n\n[Workspace root: {root_path}]"
    
    # Load persisted context notes from .aeres/context/
    context_dir = os.path.join(root_path, ".aeres", "context")
    if os.path.isdir(context_dir):
        notes = []
        for f in sorted(os.listdir(context_dir)):
            if f.endswith('.md'):
                try:
                    with open(os.path.join(context_dir, f), 'r', encoding='utf-8') as fh:
                        notes.append(f"### {f[:-3]}\n{fh.read()[:300 if lean else 500]}")
                except:
                    pass
        if notes:
            user_msg += "\n\n[Saved project context notes]:\n" + "\n\n".join(notes[:5])
    
    # Add RAG context
    try:
        # The first call loads a large model: start without these notes rather than keep the user waiting
        rag_results = [] if lean else await asyncio.wait_for(asyncio.to_thread(query_relevant_fix, instruction, n_results=2), 6)
        if rag_results:
            rag_context = "\n".join([r["document"][:300] for r in rag_results])
            user_msg += f"\n\n[Related documentation]:\n{rag_context}"
    except:
        pass
    
    if images:
        content = [{"type": "text", "text": user_msg}]
        for img in images:
            if not img.startswith("data:"):
                img = f"data:image/jpeg;base64,{img}"
            content.append({
                "type": "image_url",
                "image_url": {
                    "url": img
                }
            })
        messages.append({"role": "user", "content": content})
    else:
        messages.append({"role": "user", "content": user_msg})
    task = len(messages) - 1  # where the user's request is
    request = messages[task]
    log = []  # one line for every finished step
    calls_seen = {}
    plan = ""  # set by update_plan, kept in the system prompt

    yield {"type": "thinking", "content": "Understanding your request..."}
    
    iteration = -1
    bad_answers = 0  # in a row: malformed, empty or cut off
    model = current_provider().vision_model if images else current_provider().model
    while True:
        iteration += 1
        if iteration and iteration % max_iterations == 0:
            question_id = f"continue-{iteration}"
            open_request(question_id)
            yield {"type": "needs_confirm", "tool": "ask_user", "id": question_id, "args": {
                "question": f"I have done {iteration} steps and I am not finished yet. Should I continue?"}}
            go_on, note = await wait_for_answer(question_id)
            if not go_on:
                yield {"type": "message", "content": _stopped_text("You chose to stop here.", log)}
                return
            if note:
                messages.append({"role": "user", "content": note})

        limit = token_limit(model)
        small = bool(limit and limit < 15000)
        tools = compact_tools([t for t in AGENT_TOOLS if t["function"]["name"] in CORE_TOOLS]) if small else AGENT_TOOLS
        result_chars = 4000 if small else 12000
        messages[0] = {"role": "system", "content": with_plan(AGENT_SYSTEM_PROMPT, plan)}
        # Leave part of the limit for the answer, which can contain a whole file
        fit_history(messages, task, log, (limit * 6 // 10 if limit else 60000) - estimate_tokens(tools))
        task = next(i for i, m in enumerate(messages) if m is request)

        notes = asyncio.Queue()
        answer = asyncio.create_task(ai_tool_complete(
            messages=messages, tools=tools, max_tokens=8192, temperature=0.1, on_wait=notes.put_nowait))
        try:
            while not answer.done():
                await asyncio.wait({answer}, timeout=0.3)
                while not notes.empty():
                    yield {"type": "thinking", "content": notes.get_nowait()}
            response = answer.result()
        except Exception as e:
            err_str = str(e)
            malformed = any(t in err_str for t in ("tool call validation failed", "attempted to call tool", "tool_use_failed", "Failed to call a function"))
            bad_answers += 1
            if malformed and bad_answers <= 3:
                yield {"type": "thinking", "content": "The AI made a formatting mistake. Trying again..."}
                messages.append({"role": "user", "content": "Your last tool call was not valid. Use the tool calling format, with a tool name from the list and valid JSON. If the content was long, write it in smaller parts."})
                continue
            # Kept in the conversation, so "continue" picks up from here
            yield {"type": "message", "content": _stopped_text("The task is not finished.", log)}
            yield {"type": "error", "content": err_str if "rate limit" in err_str else f"AI error: {err_str}"}
            return
        finally:
            answer.cancel()  # does nothing when it is finished; stops it when the user interrupts

        choice = response.choices[0] if response.choices else None
        if not choice:
            yield {"type": "error", "content": "No response from AI model"}
            return
        
        message = choice.message
        
        # If the model wants to call tools
        if message.tool_calls:
            bad_answers = 0
            # Add the assistant message to history
            messages.append({
                "role": "assistant",
                "content": message.content or "",
                "tool_calls": [_tool_call_for_history(tc) for tc in message.tool_calls],
            })
            
            for tc in message.tool_calls:
                tool_name = known_tool_name(tc.function.name)
                try:
                    tool_args = json.loads(tc.function.arguments)
                except (json.JSONDecodeError, TypeError):
                    tool_args = None
                if not isinstance(tool_args, dict):
                    messages.append({
                        "role": "tool",
                        "tool_call_id": tc.id,
                        "content": "Error: the tool arguments were not valid JSON, or were cut off. Try again, and write long content in smaller parts.",
                    })
                    continue
                
                yield {
                    "type": "tool_call",
                    "tool": tool_name,
                    "args": tool_args,
                    "id": tc.id,
                    "iteration": iteration + 1,
                }
                
                # Execute the tool
                result = ""
                
                if tool_name == "read_file":
                    result = await asyncio.to_thread(execute_read_file, tool_args, root_path, result_chars, small)

                elif tool_name == "outline":
                    try:
                        target = resolve_in_workspace(tool_args.get("path") or root_path, root_path)
                        result = await asyncio.to_thread(outline_path, target, result_chars)
                    except (PermissionError, OSError) as e:
                        result = f"Error: {e}"

                elif tool_name == "update_plan":
                    plan = str(tool_args.get("steps", "")).strip()[:1500]
                    result = "Plan saved. It stays in your instructions; mark steps [x] with update_plan as you finish them."
                    
                elif tool_name == "search_code":
                    result = await asyncio.to_thread(execute_search_code, tool_args, root_path)
                    
                elif tool_name == "list_directory":
                    result = await asyncio.to_thread(execute_list_directory, tool_args, root_path)
                    
                elif tool_name in APPROVAL_TOOLS:
                    error = None
                    if "file_path" in tool_args or tool_name in ("write_file", "edit_file", "multi_edit_file"):
                        try:
                            # The UI writes to exactly the path that was checked here
                            tool_args["file_path"] = resolve_in_workspace(tool_args.get("file_path", ""), root_path)
                        except PermissionError as e:
                            error = f"Error: {e}"
                    if tool_name == "run_command":
                        try:
                            tool_args["cwd"] = resolve_in_workspace(tool_args.get("cwd", ""), root_path)
                        except PermissionError as e:
                            error = f"Error: {e}"
                    if tool_name == "open_browser" and not str(tool_args.get("url", "")).startswith(("http://", "https://")):
                        error = "Error: only http and https addresses can be opened"

                    if error:
                        result = error
                    else:
                        open_request(tc.id)
                        yield {
                            "type": "needs_confirm",
                            "tool": tool_name,
                            "args": tool_args,
                            "id": tc.id,
                            "iteration": iteration + 1,
                        }
                        approved, answer = await wait_for_answer(tc.id)
                        if not approved:
                            result = f"Not done: {answer or 'the user rejected this'}"
                        elif tool_name == "run_command":
                            result = await run_command(tool_args.get("command", ""), tool_args["cwd"])
                        else:
                            result = answer or "Done"

                elif tool_name == "ask_user":
                    open_request(tc.id)
                    yield {
                        "type": "needs_confirm",
                        "tool": "ask_user",
                        "args": {"question": tool_args.get("question", "")},
                        "id": tc.id,
                    }
                    answered, answer = await wait_for_answer(tc.id)
                    result = f"The user answered: {answer}" if answered else f"No answer: {answer or 'the user skipped the question'}"

                elif tool_name == "read_url":
                    url = tool_args.get("url", "")
                    try:
                        html = await asyncio.to_thread(fetch_public_url, url)
                        # Simple HTML tag stripping
                        text = re.sub(r'<style.*?</style>', '', html, flags=re.DOTALL | re.IGNORECASE)
                        text = re.sub(r'<script.*?</script>', '', text, flags=re.DOTALL | re.IGNORECASE)
                        text = re.sub(r'<[^>]+>', ' ', text)
                        result = re.sub(r'\s+', ' ', text).strip()[:5000]
                    except Exception as e:
                        result = f"Failed to fetch URL {url}: {str(e)}"
                
                elif tool_name == "semantic_search":
                    query = tool_args.get("query", "")
                    try:
                        results = await asyncio.to_thread(query_relevant_fix, query, n_results=5)
                        if results:
                            lines = []
                            for idx, r in enumerate(results):
                                lines.append(f"Result {idx+1} (Source: {r.get('source_url', 'N/A')}, Function: {r.get('function', 'N/A')}):\n{r.get('document')}\n")
                            result = "\n".join(lines)
                        else:
                            result = "No semantically matching documents found."
                    except Exception as e:
                        result = f"Semantic search failed: {str(e)}"
                
                elif tool_name == "search_web":
                    query = tool_args.get("query", "")
                    result = await asyncio.to_thread(execute_search_web, query)
                
                elif tool_name == "find_symbol":
                    symbol = tool_args.get("symbol", "")
                    result = await asyncio.to_thread(execute_find_symbol, symbol, root_path)
                
                elif tool_name == "create_plan":
                    title = tool_args.get("title", "plan")
                    content = tool_args.get("content", "")
                    slug = re.sub(r'[^a-z0-9]+', '_', title.lower()).strip('_')
                    plan_dir = os.path.join(root_path, ".aeres", "plans")
                    os.makedirs(plan_dir, exist_ok=True)
                    plan_path = os.path.join(plan_dir, f"{slug}.md")
                    plan = f"{title}\n{content}"[:1500]  # also kept in the instructions for the rest of the task
                    with open(plan_path, 'w', encoding='utf-8') as fh:
                        fh.write(f"# {title}\n\n{content}")
                    yield {
                        "type": "artifact_created",
                        "artifact_type": "plan",
                        "title": title,
                        "path": plan_path,
                        "id": tc.id,
                    }
                    result = f"Implementation plan saved to {plan_path}"
                
                elif tool_name == "create_walkthrough":
                    title = tool_args.get("title", "walkthrough")
                    content = tool_args.get("content", "")
                    slug = re.sub(r'[^a-z0-9]+', '_', title.lower()).strip('_')
                    wt_dir = os.path.join(root_path, ".aeres", "walkthroughs")
                    os.makedirs(wt_dir, exist_ok=True)
                    wt_path = os.path.join(wt_dir, f"{slug}.md")
                    with open(wt_path, 'w', encoding='utf-8') as fh:
                        fh.write(f"# {title}\n\n{content}")
                    yield {
                        "type": "artifact_created",
                        "artifact_type": "walkthrough",
                        "title": title,
                        "path": wt_path,
                        "id": tc.id,
                    }
                    result = f"Walkthrough saved to {wt_path}"
                
                elif tool_name == "save_context":
                    topic = tool_args.get("topic", "note")
                    content = tool_args.get("content", "")
                    slug = re.sub(r'[^a-z0-9]+', '_', topic.lower()).strip('_')
                    ctx_dir = os.path.join(root_path, ".aeres", "context")
                    os.makedirs(ctx_dir, exist_ok=True)
                    ctx_path = os.path.join(ctx_dir, f"{slug}.md")
                    with open(ctx_path, 'w', encoding='utf-8') as fh:
                        fh.write(f"# {topic}\n\n{content}")
                    yield {
                        "type": "context_saved",
                        "topic": topic,
                        "path": ctx_path,
                        "id": tc.id,
                    }
                    result = f"Context note '{topic}' saved to {ctx_path}"
                
                else:
                    result = f"Unknown tool: {tool_name}"
                
                # Smart result truncation to keep loop fast & accurate
                if len(result) > result_chars + 500:
                    truncated_result = result[:result_chars] + "\n\n[Warning: Tool output truncated. Use more specific filters or target lines to view additional data.]"
                else:
                    truncated_result = result
                
                log.append(_log_line(tool_name, tool_args, result))
                same = (tool_name, tc.function.arguments, result)
                calls_seen[same] = calls_seen.get(same, 0) + 1
                if calls_seen[same] >= 3:
                    truncated_result += "\n[You already did exactly this with the same result. Do something different, or finish with a summary.]"

                # Yield the result
                yield {
                    "type": "tool_result",
                    "tool": tool_name,
                    "result": truncated_result,
                    "id": tc.id,
                }
                
                # Add tool result to message history
                messages.append({
                    "role": "tool",
                    "tool_call_id": tc.id,
                    "content": truncated_result,
                })
        
        else:
            final = (message.content or "").strip()
            cut_off = getattr(choice, "finish_reason", None) == "length"
            if final and not cut_off:
                yield {"type": "message", "content": final}
                return
            # Nothing was done in this step: ask again instead of stopping without a word
            bad_answers += 1
            if bad_answers > 3:
                yield {"type": "message", "content": _stopped_text("The task is not finished.", log)}
                yield {"type": "error", "content": "The AI gave no usable answer several times. Try again, or ask for a smaller part of the work."}
                return
            yield {"type": "thinking", "content": "The answer was cut off. Continuing in smaller parts..." if cut_off else "The AI gave an empty answer. Trying again..."}
            if final:
                messages.append({"role": "assistant", "content": final[:1000]})
            messages.append({"role": "user", "content": "Your answer was cut off or empty. Continue the task with one small step, or give the final summary if everything is done."})
