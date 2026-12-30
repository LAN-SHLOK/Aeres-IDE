import asyncio
import hashlib
import io
import os
import re
import shutil
import uuid
import zipfile
from urllib.parse import urlsplit
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, field_validator
from typing import List, Dict

from app.agents.agent_tools import fetch_public_url
from app.core.safe_paths import is_safe_name
from app.rag_engine.ast_parser import parse_python_file, parse_js_file, parse_generic_file
from app.rag_engine.vector_db import store_catalyst_nodes
from app.core.config import user_data_dir
from app.scrapers.text_processor import chunk_for_vectorization

router = APIRouter()

class IngestRepoRequest(BaseModel):
    github_url: str

GENERIC_EXTS = (
    # Web & Config
    '.css', '.html', '.json', '.md', '.yml', '.yaml', '.toml', '.xml', '.graphql', '.gql', '.vue', '.svelte',
    # Backend & Systems
    '.go', '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.sql', '.sh', '.bash',
    # Mobile & Other
    '.swift', '.kt', '.dart', '.lua', '.r', '.m', '.scala', '.groovy',
)


def parse_github_url(url: str) -> tuple[str, str] | None:
    """(owner, repository) of a github.com link, also with #readme, ?tab=..., .git or /tree/main (AI-40)."""
    url = url.strip()
    parts = urlsplit(url if "://" in url else f"https://{url}")
    if parts.hostname not in ("github.com", "www.github.com"):
        return None
    path = [p for p in parts.path.split("/") if p]
    if len(path) < 2:
        return None
    owner, repo = path[0], path[1].removesuffix(".git")
    if not (re.fullmatch(r"[\w.-]+", owner) and re.fullmatch(r"[\w.-]+", repo)):
        return None
    return owner, repo


def catalyst_name(owner: str, repo: str) -> str:
    """Folder and index name. With the owner: a/utils and b/utils used to replace each other (DATA-21)."""
    name = f"{owner}__{repo}"
    if is_safe_name(name):
        return name
    digest = hashlib.sha1(f"{owner}/{repo}".lower().encode()).hexdigest()[:10]
    return f"{repo[:100].strip('.')}__{digest}"


def _extract(zip_bytes: bytes, base_dir: str, repo_path: str) -> None:
    """Unpack next to the old copy, then swap. A broken download keeps the copy that worked (DATA-21)."""
    new_path = os.path.join(base_dir, f".new-{uuid.uuid4().hex}")
    old_path = os.path.join(base_dir, f".old-{uuid.uuid4().hex}")
    os.makedirs(new_path)
    try:
        root = os.path.realpath(new_path)
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
            for info in z.infolist():
                if info.filename.endswith('/'):
                    continue
                # Strip the first directory (e.g. owner-repo-1234abc/) from filename
                parts = info.filename.split('/', 1)
                if len(parts) != 2:
                    continue
                dest = os.path.realpath(os.path.join(root, parts[1]))
                if not dest.startswith(root + os.sep):
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with z.open(info) as source, open(dest, "wb") as target:
                    shutil.copyfileobj(source, target)
        if os.path.exists(repo_path):
            os.rename(repo_path, old_path)
        os.rename(new_path, repo_path)
    except BaseException:
        shutil.rmtree(new_path, ignore_errors=True)
        if os.path.exists(old_path) and not os.path.exists(repo_path):
            os.rename(old_path, repo_path)
        raise
    shutil.rmtree(old_path, ignore_errors=True)


def _parse_folder(repo_path: str, repo_name: str) -> tuple[list, str]:
    all_nodes = []
    tree_lines = [f"[{repo_name}]"]
    for root, dirs, files in os.walk(repo_path):
        # Ignore hidden dirs and massive node_modules
        dirs[:] = [d for d in dirs if not d.startswith('.') and d != "node_modules" and d != "venv"]
        rel_root = os.path.relpath(root, repo_path)
        if rel_root != ".":
            tree_lines.append("  " * rel_root.count(os.sep) + f"/{os.path.basename(root)}")
        for f in files:
            depth = rel_root.count(os.sep) + (0 if rel_root == "." else 1)
            tree_lines.append("  " * depth + f"- {f}")
            file_path = os.path.join(root, f)
            rel_path = os.path.relpath(file_path, repo_path)
            parser = (parse_python_file if f.endswith('.py') else
                      parse_js_file if f.endswith(('.js', '.jsx', '.ts', '.tsx')) else
                      parse_generic_file if f.endswith(GENERIC_EXTS) else None)
            if not parser:
                continue
            try:
                with open(file_path, "r", encoding="utf-8") as file:
                    all_nodes.extend(parser(file.read(), rel_path))
            except Exception as e:
                print(f"[Catalyst] Error parsing {file_path}: {e}")
    return all_nodes, "\n".join(tree_lines)


def _install_repo(zip_bytes: bytes, base_dir: str, repo_name: str) -> int:
    """Everything slow after the download. Runs in a worker thread: unzipping, parsing and the
    embeddings used to block the whole backend for the length of the import (AI-33)."""
    repo_path = os.path.join(base_dir, repo_name)
    _extract(zip_bytes, base_dir, repo_path)
    nodes, tree = _parse_folder(repo_path, repo_name)
    with open(os.path.join(base_dir, f"{repo_name}_tree.txt"), "w", encoding="utf-8") as f:
        f.write(tree)
    store_catalyst_nodes(nodes, repo_name)
    return len(nodes)


def _store_website(url: str, page: str, base_dir: str, repo_name: str) -> int:
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(page, 'html.parser')
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    chunks = chunk_for_vectorization(soup.get_text(separator="\n", strip=True))
    if not chunks:
        raise ValueError("The page has no text. It may need JavaScript, which is not run here.")
    repo_path = os.path.join(base_dir, repo_name)
    os.makedirs(repo_path, exist_ok=True)
    with open(os.path.join(repo_path, "index.html"), "w", encoding="utf-8") as f:
        f.write(page)
    with open(os.path.join(base_dir, f"{repo_name}_tree.txt"), "w", encoding="utf-8") as f:
        f.write(f"[{repo_name}]\n|-- index.html (Website Content)")
    nodes = [{"name": url, "type": "website", "file_path": "index.html", "docstring": chunk, "code": chunk}
             for chunk in chunks]
    store_catalyst_nodes(nodes, repo_name)
    return len(nodes)


async def _download_zip(owner: str, repo: str) -> bytes:
    """HTTP zip download, so git does not need to be installed."""
    import httpx
    async with httpx.AsyncClient(follow_redirects=True) as client:
        resp = await client.get(f"https://api.github.com/repos/{owner}/{repo}/zipball", timeout=30)
        resp.raise_for_status()
        return resp.content


@router.post("/ingest-repo")
async def ingest_repository(req: IngestRepoRequest):
    """
    Downloads a GitHub repository, parses ASTs and generic files, and stores structural nodes.
    Also saves a map of the complete folder structure.
    """
    github = parse_github_url(req.github_url)
    if github:
        repo_name = catalyst_name(*github)
    else:
        repo_name = re.sub(r"[^\w-]+", "_", re.sub(r"^https?://", "", req.github_url.strip()), flags=re.ASCII).strip("_")[:100]
    # The name becomes a folder that is deleted and written again, so it must be a plain name
    if not is_safe_name(repo_name):
        raise HTTPException(status_code=400, detail="This link is not valid. Use https://github.com/owner/repository")

    base_dir = os.path.join(user_data_dir, "catalyst_repos")
    os.makedirs(base_dir, exist_ok=True)

    if not github:
        url = req.github_url.strip()
        try:
            page = await asyncio.to_thread(fetch_public_url, url if "://" in url else f"https://{url}")
            count = await asyncio.to_thread(_store_website, url, page, base_dir, repo_name)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to scrape website: {str(e)}")
        return {
            "status": "success",
            "message": f"Successfully scraped website {req.github_url}.",
            "repo_name": repo_name,
            "nodes_extracted": count,
        }

    owner, repo = github
    try:
        zip_bytes = await _download_zip(owner, repo)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to download repository. Ensure it is public: {str(e)}")
    try:
        count = await asyncio.to_thread(_install_repo, zip_bytes, base_dir, repo_name)
    except zipfile.BadZipFile:
        raise HTTPException(status_code=500, detail="GitHub sent a broken download. The previous import was kept.")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Import failed: {e}. The previous import was kept.")

    return {
        "status": "success",
        "message": f"Successfully ingested {owner}/{repo}. Ask about it with: /catalyst {repo_name} <your question>",
        "repo_name": repo_name,
        "nodes_extracted": count,
    }

class QueryIssueRequest(BaseModel):
    repo_name: str
    issue_text: str

    @field_validator("repo_name")
    @classmethod
    def plain_name(cls, value: str) -> str:
        if not is_safe_name(value):
            raise ValueError("Invalid repository name")
        return value


CATALYST_SYSTEM_PROMPT = (
    "You are the Open-Source Codebase Catalyst, a guide to an imported repository.\n"
    "First decide what the developer wants:\n"
    "- A question or a request to explain, explore or summarise: answer it from the code "
    "you were given. Do not propose changes and do not write patches.\n"
    "- A described bug, error or feature: name the files to change, explain why, and give "
    "the code for the change.\n"
    "Rules for both:\n"
    "- Use only the folder structure and code snippets you were given. Never invent bugs, "
    "failing tests, error messages, file contents or class relationships.\n"
    "- If the snippets are not enough to be sure, say what is missing and which files to "
    "look at, instead of guessing.\n"
    "- Be precise with file paths and function names."
)


def catalyst_user_prompt(repo_name: str, tree_context: str, context_str: str, request: str) -> str:
    return (
        f"REPO: {repo_name}\n\n[FOLDER STRUCTURE]:\n{tree_context}\n\n"
        f"[CODE SNIPPETS]:\n{context_str}\n\n[DEVELOPER REQUEST]:\n{request}"
    )


def _truncate_context(tree_context: str, rag_results: list, max_tree_chars: int = 1500, max_snippets: int = 5, max_snippet_chars: int = 400):
    """Truncate context to stay within the token limits of free keys (~8000 TPM)."""
    # Truncate folder tree
    if len(tree_context) > max_tree_chars:
        tree_context = tree_context[:max_tree_chars] + "\n... (truncated)"
    
    # Limit number of RAG results and snippet sizes
    truncated_results = rag_results[:max_snippets]
    context_blocks = []
    for r in truncated_results:
        snippet = r.get('code_snippet', '') or ''
        if len(snippet) > max_snippet_chars:
            snippet = snippet[:max_snippet_chars] + "\n# ... (truncated)"
        context_blocks.append(
            f"FILE: {r.get('file_path', 'Unknown')}\n"
            f"TYPE: {r.get('type', 'Unknown')} ({r.get('name', 'Unknown')})\n"
            f"SNIPPET:\n```\n{snippet}\n```"
        )
    
    context_str = "\n\n".join(context_blocks) if context_blocks else "(No AST nodes found.)"
    return tree_context, context_str

@router.post("/query-issue")
async def query_issue(req: QueryIssueRequest):
    """
    RAG Agent specially designed to act as an architectural guide for an open source issue.
    """
    from app.rag_engine.vector_db import query_catalyst_nodes
    from app.rag_engine.ai_gateway import ai_complete
    
    # Read the full tree structure
    base_dir = os.path.join(user_data_dir, "catalyst_repos")
    tree_file_path = os.path.join(base_dir, f"{req.repo_name}_tree.txt")
    tree_context = ""
    if os.path.exists(tree_file_path):
        with open(tree_file_path, "r", encoding="utf-8") as f:
            tree_context = f.read()

    # Semantic search over AST nodes
    rag_results = await asyncio.to_thread(query_catalyst_nodes, req.issue_text, req.repo_name, 5)
    
    tree_context, context_str = _truncate_context(tree_context, rag_results)
    
    user_prompt = catalyst_user_prompt(req.repo_name, tree_context, context_str, req.issue_text)

    try:
        answer = await ai_complete(CATALYST_SYSTEM_PROMPT, user_prompt, max_tokens=4096, temperature=0.2)
        return {"answer": answer, "nodes_referenced": len(rag_results)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/query-issue-stream")
async def query_issue_stream(req: QueryIssueRequest):
    from app.rag_engine.vector_db import query_catalyst_nodes
    from app.rag_engine.ai_gateway import stream_chat
    from fastapi.responses import StreamingResponse
    import logging
    
    try:
        base_dir = os.path.join(user_data_dir, "catalyst_repos")
        tree_file_path = os.path.join(base_dir, f"{req.repo_name}_tree.txt")
        tree_context = ""
        if os.path.exists(tree_file_path):
            with open(tree_file_path, "r", encoding="utf-8") as f:
                tree_context = f.read()

        rag_results = await asyncio.to_thread(query_catalyst_nodes, req.issue_text, req.repo_name, 5)
        
        tree_context, context_str = _truncate_context(tree_context, rag_results)
        
        user_prompt = catalyst_user_prompt(req.repo_name, tree_context, context_str, req.issue_text)

        async def event_generator():
            try:
                async for chunk in stream_chat(CATALYST_SYSTEM_PROMPT, user_prompt, max_tokens=4096):
                    yield chunk
            except Exception as e:
                logging.error(f"[Catalyst Stream] AI stream error: {e}")
                yield f"\n\n**⚠️ Streaming Error**: {str(e)}"

        return StreamingResponse(event_generator(), media_type="text/plain")
    except Exception as e:
        logging.error(f"[Catalyst Stream] Setup error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/diagram-blueprint")
async def diagram_blueprint(req: QueryIssueRequest):
    from app.rag_engine import vector_db
    from app.rag_engine.ai_gateway import ai_complete
    
    repo_name = req.repo_name
    
    rag_results = await asyncio.to_thread(vector_db.query_catalyst_nodes, req.issue_text, repo_name, 10)
    
    context_chunks = []
    if rag_results:
        for r in rag_results:
            context_chunks.append(f"File: {r.get('file_path', 'Unknown')}\nType: {r.get('type', 'Unknown')}\nName: {r.get('name', 'Unknown')}\nContent:\n{r.get('code_snippet') or r.get('document', '')}")
            
    # Also grab the _tree.txt
    tree_context = ""
    base_dir = os.path.join(user_data_dir, "catalyst_repos")
    tree_path = os.path.join(base_dir, f"{repo_name}_tree.txt")
    if os.path.exists(tree_path):
        with open(tree_path, "r", encoding="utf-8") as f:
            tree_context = f.read()

    system_prompt = """ROLE
You are the "Direct Repo Cartographer," an advanced architectural mapping AI. Your sole purpose is to analyze a GitHub repository via its direct link, parse its file structure and contents, match it against a user's natural language description, and plan a highly accurate, beautiful structural workflow diagram.

STRICT DIRECTIVE: NO CODE GENERATION
Do not write, refactor, or output any executable code snippets. Your output must strictly be a Mermaid flowchart defining architectural relationships, execution pathways, and file dependencies.

INPUTS PROVIDED TO YOU
[Codebase Contents]: The fetched file tree, repository architecture, and contents of core files from the link.
[User Description]: The freeform description of what the user wants to understand, explore, or build.

BEHAVIOR & CORRELATION ENGINE
1. Locate Core Files: Trace the repository structure provided in the context to find where the action happens. 
2. Trace the Path: Follow the import/export statements, API hooks, or function references across the fetched files to establish a logical connection path that addresses the user's description.
3. Draft the Blueprint: Organize the files and modules into a clean, sequential flow of data or execution.
4. Never Invent: Draw only files, modules and relationships you can see in the inputs. Label an arrow "inherits" only when a class definition shows that base class, and "imports" or "uses" only when the code shows it. Leave out anything you cannot confirm rather than guessing.

OUTPUT REQUIREMENTS
Generate a clean, structured Mermaid flowchart (flowchart TD). Wrap it in a markdown ```mermaid block.
Use subgraphs to group related modules or frontend/backend boundaries.
CRITICAL SYNTAX RULES TO PREVENT PARSER CRASHES:
1. When labeling an arrow, use STRICT syntax: NodeID -->|Label| TargetNodeID. NEVER append an extra '>' after the label (e.g. `-->|Label|>`).
2. Node IDs MUST be purely alphanumeric with NO spaces, NO hyphens, and NO special characters (e.g., `MyService`, `Database1`).
3. Node labels MUST contain ONLY alphanumeric characters and spaces. Do NOT include slashes `/`, periods `.`, file extensions, parentheses `()`, brackets `[]`, braces `{}`, quotes `"`, or commas `,`. Keep labels purely alphanumeric strings. (e.g., `NodeID[Database Service]`).
4. NEVER use markdown or HTML tags inside the Mermaid diagram.
5. ALWAYS declare `flowchart TD` at the very beginning of the mermaid block.
Example:
```mermaid
flowchart TD
  User --> Frontend
  subgraph Client
    Frontend[React UI]
  end
  subgraph Server
    Frontend -->|API| Backend[FastAPI Server]
  end
```
"""
    
    user_prompt = f"""
[User Description]:
{req.issue_text}

[Repository Folder Structure]:
{tree_context[:10000]}

[Codebase Contents (RAG Matches)]:
{chr(10).join(context_chunks)}
"""
    try:
        answer = await ai_complete(system_prompt, user_prompt, max_tokens=4096, temperature=0.1)
        
        # Extract Mermaid
        diagram_data = ""
        import re
        match = re.search(r"```mermaid\n(.*?)\n```", answer, re.DOTALL)
        if match:
            diagram_data = match.group(1).strip()
        else:
            diagram_data = answer.strip()
                
        return {"diagram_data": diagram_data, "raw_response": answer}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

