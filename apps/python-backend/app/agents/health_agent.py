import os
import json
import logging
import asyncio
import re
import fnmatch
import subprocess
from typing import List, Dict, Any
from app.core.safe_git import run_git_sync
from app.rag_engine.ai_gateway import ai_complete

logger = logging.getLogger(__name__)

_ENV_EXAMPLE = re.compile(r"(example|sample|template)", re.IGNORECASE)


def is_env_file(name: str) -> bool:
    """.env, .env.local, prod.env... (files that usually hold keys)."""
    return name == ".env" or name.startswith(".env.") or name.endswith(".env")


def is_env_example(name: str) -> bool:
    """.env.example and the like are meant to be committed."""
    return bool(_ENV_EXAMPLE.search(name))


def _gitignore_matches(root_path: str, rel: str) -> bool:
    """Without a Git repository: read .gitignore at the top like Git does (/anchored, dir/, !negation)."""
    try:
        with open(os.path.join(root_path, ".gitignore"), "r", encoding="utf-8", errors="ignore") as gf:
            lines = gf.read().splitlines()
    except OSError:
        return False
    parts = rel.split("/")
    ignored = False
    for raw in lines:
        pat = raw.strip()
        if not pat or pat.startswith("#"):
            continue
        negate = pat.startswith("!")
        pat = pat[1:] if negate else pat
        dir_only = pat.endswith("/")
        pat = pat.rstrip("/")
        anchored = "/" in pat  # a slash at the start or in the middle ties the rule to the top folder
        pat = pat.lstrip("/")
        # Candidates: the file itself, and each folder that contains it (a folder rule covers its files)
        candidates = ["/".join(parts[:i]) for i in range(1, len(parts))] + ([] if dir_only else [rel])
        for cand in candidates:
            target = cand if anchored else cand.rsplit("/", 1)[-1]
            if fnmatch.fnmatchcase(target, pat):
                ignored = not negate
                break
    return ignored


def is_gitignored(root_path: str, rel: str) -> bool:
    """Ask Git itself whether it would leave the file out. Falls back to reading .gitignore outside a repository."""
    try:
        # Without --no-index: a committed .env is uploaded even when .gitignore lists it, so it counts as not ignored
        # Asked from the file's own folder: the open folder can contain several repositories
        folder, name = os.path.split(os.path.join(root_path, rel))
        proc = run_git_sync(["check-ignore", "-q", "--", name], folder, trusted=False, timeout=20)
        if proc.returncode in (0, 1):
            return proc.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        pass
    return _gitignore_matches(root_path, rel)


async def scan_workspace_health(root_path: str) -> Dict[str, Any]:
    """
    Scans the workspace for security vulnerabilities, code smells, and performance issues.
    Returns a structured dict with health_score and issues.
    """
    if not os.path.isdir(root_path):
        return {"health_score": 100, "issues": [{"severity": "info", "message": "Invalid workspace path", "file": root_path, "suggested_fix": ""}]}

    # 1. Collect key files to scan (the AI reads only as much as fits)
    target_files = []
    skip_dirs = {".git", "node_modules", "venv", ".venv", "__pycache__", "dist", "build", ".next"}
    valid_exts = {".py", ".js", ".jsx", ".ts", ".tsx", ".go", ".rs", ".php", ".html", ".env", ".env.local", ".env.example"}
    
    env_files = []  # secrets: only their names and whether Git ignores them are used, never their content

    for root, dirs, files in os.walk(root_path):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for f in files:
            if any(f.endswith(ext) for ext in valid_exts):
                fp = os.path.join(root, f)
                if is_env_file(f):
                    if not is_env_example(f):
                        env_files.append(os.path.relpath(fp, root_path).replace("\\", "/"))
                    continue
                target_files.append(fp)

    # Decided here, not by the AI: a secrets file Git would upload is always critical
    env_issues = [{
        "severity": "critical",
        "message": f"{rel} holds secrets and Git does not ignore it, so it can be uploaded with your code.",
        "file": rel,
        "suggested_fix": f"Add {rel} to .gitignore. If it was ever committed, change every key in it.",
    } for rel in env_files if not is_gitignored(root_path, rel)]

    # Entry points and code that handles logins or data matter more than the rest
    important = re.compile(r"(main|index|app|server|auth|login|user|db|database|api|route|config|\\.env)", re.IGNORECASE)
    target_files.sort(key=lambda f: (not important.search(os.path.basename(f)), f.count(os.sep)))

    if not target_files:
        return {"health_score": 50 if env_issues else 100,
                "issues": env_issues or [{"severity": "info", "message": "No source files found to scan", "file": root_path, "suggested_fix": ""}]}

    # 2. Read contents
    combined_context = ""
    files_read = 0
    total_chars = 0
    MAX_CHARS = 12000
    
    for fp in target_files:
        if total_chars >= MAX_CHARS:
            break
        try:
            with open(fp, "r", encoding="utf-8", errors="ignore") as fh:
                content = fh.read()
                
                # If adding this file exceeds our global budget, truncate it to fit
                chars_left = MAX_CHARS - total_chars
                if len(content) > chars_left:
                    content = content[:chars_left] + "\n...[truncated]"
                
                rel_path = os.path.relpath(fp, root_path)
                added_text = f"--- FILE: {rel_path} ---\n{content}\n\n"
                combined_context += added_text
                total_chars += len(added_text)
                files_read += 1
        except Exception as e:
            logger.warning(f"Could not read {fp}: {e}")

    # 3. Ask the AI
    system_prompt = (
        "You are Aeres IDE's elite Code Health & Security Scanner. "
        "Analyze the provided source code files for: "
        "1. Security vulnerabilities (e.g. hardcoded secrets, injection flaws, XSS). "
        "2. Code smells (e.g. duplicated code, huge functions, poor naming). "
        "3. Performance bottlenecks. "
        ".env files are checked separately and are not shown to you: do not report anything about them. "
        "If a code file merely imports 'dotenv' or reads environment variables, that is correct, DO NOT flag it. "
        "You MUST return ONLY a valid JSON object matching this schema exactly:\n"
        "{\n"
        '  "health_score": <int 0-100>,\n'
        '  "issues": [\n'
        '    {\n'
        '      "severity": "<critical|warning|info>",\n'
        '      "message": "<description of the issue>",\n'
        '      "file": "<relative file path>",\n'
        '      "suggested_fix": "<1-2 sentence description of how to fix it>"\n'
        '    }\n'
        "  ]\n"
        "}\n"
        "Do not include any markdown fences or extra text, just the JSON."
    )

    user_prompt = f"Scan the following codebase files and generate the JSON health report:\n\n{combined_context}"

    try:
        raw_resp = await asyncio.wait_for(
            ai_complete(
                system=system_prompt,
                user=user_prompt,
                max_tokens=2000,
                temperature=0.1,
                intelligence_level="fast"
            ),
            timeout=45.0
        )
        
        cleaned = raw_resp.strip()
        
        # Use regex to extract JSON object from potentially conversational response
        json_match = re.search(r'\{.*\}', cleaned, re.DOTALL)
        if json_match:
            cleaned = json_match.group(0)
            
        result = json.loads(cleaned)
        
        # Ensure schema
        if "health_score" not in result or "issues" not in result:
            raise ValueError("Invalid schema")

        if env_issues:
            result["issues"] = env_issues + list(result["issues"])
            if isinstance(result["health_score"], (int, float)):
                result["health_score"] = min(result["health_score"], 50)
        return {**result, "files_read": files_read, "files_total": len(target_files)}
    except Exception as e:
        logger.error(f"[HealthAgent] Failed to analyze workspace: {e}")
        # Fallback
        return {
            "health_score": None,
            "error": f"The AI scan did not finish: {e}",
            "issues": env_issues + [
                {
                    "severity": "warning",
                    "message": f"Health scanner encountered an AI processing error: {str(e)}",
                    "file": "System",
                    "suggested_fix": "Check Settings > AI, then scan again."
                }
            ]
        }
