import subprocess, ast, json, re, sys, os, shutil
from pathlib import Path
from typing import List, Dict, Optional

from app.core.safe_git import run_git_sync

def git(args: List[str], cwd: str) -> str:
    try:
        # Read-only history: the project's own git programs are never needed, so they stay off
        result = run_git_sync(args, cwd, trusted=False, timeout=60)
        return result.stdout.decode("utf-8", errors="replace").strip()
    except Exception as e:
        print(f"[CausalTracer] Git error: {e}")
        return ""

def get_function_commits(repo_path: str, file_path: str, function_name: str, limit: int = 30) -> tuple[List[Dict], bool]:
    """Commits that changed the function, and whether they are about the whole file instead."""
    # Use git log -L to trace function changes. 
    # Note: :func:file syntax can be tricky on Windows with backslashes.
    # Convert to forward slashes for git.
    git_file_path = file_path.replace("\\", "/")
    
    args = ["log", f"-L:{function_name}:{git_file_path}", f'--format=%H|||%an|||%ae|||%at|||%s', f"-{limit}"]
    raw = git(args, repo_path)
    
    whole_file = not raw
    if whole_file:
        # Fallback to general file history if -L fails
        args = ["log", f'--format=%H|||%an|||%ae|||%at|||%s', f"-{limit}", "--", git_file_path]
        raw = git(args, repo_path)
        
    commits = []
    for line in raw.split('\n'):
        if '|||' in line:
            parts = line.split('|||', 4)
            if len(parts) < 5: continue
            h, author, email, ts, subject = parts
            commits.append({'hash': h[:7], 'full_hash': h, 'author': author, 'email': email,
                          'timestamp': int(ts) * 1000, 'subject': subject})
    return commits, whole_file

def get_ast_changes(repo_path: str, commit_hash: str, file_path: str) -> List[str]:
    """Extract what AST-level structures changed in this commit for this file."""
    diff = git(['show', commit_hash, '--', file_path.replace("\\", "/")], repo_path)
    if not diff: return ["logic modified"]
    
    changes = []
    # Detect renames
    rename_pattern = re.compile(r'-\s*(def|const|let|var|function|class)\s+(\w+)')
    for m in rename_pattern.finditer(diff):
        add_pattern = re.compile(rf'\+\s*{m.group(1)}\s+(\w+)')
        add_match = add_pattern.search(diff)
        if add_match and add_match.group(1) != m.group(2):
            changes.append(f"renamed {m.group(1)} '{m.group(2)}' → '{add_match.group(1)}'")
            
    # Detect added/removed null checks
    if re.search(r'-.*if.*(?:None|null|undefined)', diff):
        changes.append("removed null/None guard")
    if re.search(r'\+.*if.*(?:None|null|undefined)', diff):
        changes.append("added null/None guard")
        
    # Detect import changes
    import_removed = re.findall(r'^-.*import\s+(\w+)', diff, re.MULTILINE)
    import_added = re.findall(r'^\+.*import\s+(\w+)', diff, re.MULTILINE)
    for imp in import_removed:
        if imp not in import_added:
            changes.append(f"removed import '{imp}'")
            
    if not changes:
        changes.append("logic modified")
    return list(set(changes))

def build_causal_chain(repo_path: str, file_path: str, function_name: str, error_message: str = "") -> Dict:
    """Build the full causal chain for a function's current broken state."""
    # Convert absolute path to relative if needed, accounting for case & slash differences on Windows
    repo_abs = Path(repo_path).resolve()
    file_abs = Path(file_path).resolve()
    try:
        file_path = str(file_abs.relative_to(repo_abs))
    except ValueError:
        # Fallback manual relative resolution if drives or casing are slightly different
        repo_str = str(repo_abs).lower().replace("\\", "/")
        file_str = str(file_abs).lower().replace("\\", "/")
        if file_str.startswith(repo_str):
            file_path = str(file_abs)[len(str(repo_abs)):].lstrip("\\/")
        else:
            file_path = str(file_abs)

    commits, whole_file = get_function_commits(repo_path, file_path, function_name)
    if not commits:
        return {"nodes": [], "edges": [], "error": "No git history found for this function"}

    nodes = []
    edges = []
    # Add current error node
    nodes.append({
        "id": "error", 
        "type": "error", 
        "label": error_message or "Current state",
        "file": Path(file_path).name, 
        "timestamp": None
    })

    for i, commit in enumerate(commits[:8]):  # limit to 8 nodes for readability
        changes = get_ast_changes(repo_path, commit['full_hash'], file_path)
        node_id = commit['hash']
        
        # Heuristic for "isCausal": renames or removals are higher risk
        is_causal = any(any(k in c for k in ['renamed', 'removed', 'import']) for c in changes)
        
        nodes.append({
            "id": node_id, 
            "type": "commit",
            "label": commit['subject'][:60],
            "author": commit['author'],
            "hash": commit['hash'],
            "timestamp": commit['timestamp'],
            "changes": changes,
            "isCausal": is_causal
        })
        
        if i == 0:
            edges.append({"from": node_id, "to": "error", "label": "caused"})
        else:
            edges.append({"from": node_id, "to": commits[i-1]['hash'], "label": "led to"})

    return {
        "nodes": nodes, 
        "edges": edges, 
        "function": function_name, 
        "file": file_path,
        "whole_file": whole_file,
    }
