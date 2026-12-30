import asyncio
import os
import re
import shutil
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

@router.post("/ingest-repo")
async def ingest_repository(req: IngestRepoRequest):
    """
    Clones a GitHub repository, parses ASTs and generic files, and stores structural nodes.
    Also saves a map of the complete folder structure.
    """
    github = re.fullmatch(r"(?:https?://)?(?:www\.)?github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?(?:/.*)?", req.github_url.strip())
    if github:
        repo_name = github.group(2)
    else:
        repo_name = re.sub(r"[^\w-]+", "_", re.sub(r"^https?://", "", req.github_url.strip()), flags=re.ASCII).strip("_")[:100]
    # The name becomes a folder that is deleted and written again, so it must be a plain name
    if not is_safe_name(repo_name):
        raise HTTPException(status_code=400, detail="This link is not valid. Use https://github.com/owner/repository")

    base_dir = os.path.join(user_data_dir, "catalyst_repos")
    os.makedirs(base_dir, exist_ok=True)
    repo_path = os.path.join(base_dir, repo_name)
    
    if not github:
        from bs4 import BeautifulSoup
        try:
            url = req.github_url.strip()
            page = await asyncio.to_thread(fetch_public_url, url if "://" in url else f"https://{url}")
            soup = BeautifulSoup(page, 'html.parser')
            for tag in soup(["script", "style", "noscript"]):
                tag.decompose()
            chunks = chunk_for_vectorization(soup.get_text(separator="\n", strip=True))
            if not chunks:
                raise ValueError("The page has no text. It may need JavaScript, which is not run here.")

            os.makedirs(repo_path, exist_ok=True)
            with open(os.path.join(repo_path, "index.html"), "w", encoding="utf-8") as f:
                f.write(page)
            
            with open(os.path.join(base_dir, f"{repo_name}_tree.txt"), "w", encoding="utf-8") as f:
                f.write(f"[{repo_name}]\n|-- index.html (Website Content)")
                
            all_nodes = [
                {"name": url, "type": "website", "file_path": "index.html", "docstring": chunk, "code": chunk}
                for chunk in chunks
            ]
            store_catalyst_nodes(all_nodes, repo_name)
            return {
                "status": "success",
                "message": f"Successfully scraped website {req.github_url}.",
                "repo_name": repo_name,
                "nodes_extracted": len(all_nodes)
            }
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to scrape website: {str(e)}")

    # Fallback to HTTP Zip Download for actual repos to avoid requiring git installed
    import httpx
    import zipfile
    import io
    
    if github:
        zip_url = f"https://api.github.com/repos/{github.group(1)}/{repo_name}/zipball"
        try:
            async with httpx.AsyncClient(follow_redirects=True) as client:
                resp = await client.get(zip_url, timeout=30)
                resp.raise_for_status()

                # Replace the old copy only after the download worked
                if os.path.exists(repo_path):
                    shutil.rmtree(repo_path)
                os.makedirs(repo_path, exist_ok=True)
                repo_root = os.path.realpath(repo_path)

                with zipfile.ZipFile(io.BytesIO(resp.content)) as z:
                    for file_info in z.infolist():
                        if not file_info.filename.endswith('/'):
                            # Strip the first directory (e.g. owner-repo-1234abc/) from filename
                            filename_parts = file_info.filename.split('/', 1)
                            if len(filename_parts) == 2:
                                dest_path = os.path.realpath(os.path.join(repo_root, filename_parts[1]))
                                if not dest_path.startswith(repo_root + os.sep):
                                    continue
                                os.makedirs(os.path.dirname(dest_path), exist_ok=True)
                                with z.open(file_info) as source, open(dest_path, "wb") as target:
                                    shutil.copyfileobj(source, target)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to download repository. Ensure it is public: {str(e)}")

    # 2. Walk and Parse ASTs
    all_nodes = []
    tree_lines = [f"[{repo_name}]"]
    valid_generic_exts = {
        # Web & Config
        '.css', '.html', '.json', '.md', '.yml', '.yaml', '.toml', '.xml', '.graphql', '.gql', '.vue', '.svelte',
        # Backend & Systems
        '.go', '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.sql', '.sh', '.bash',
        # Mobile & Other
        '.swift', '.kt', '.dart', '.lua', '.r', '.m', '.scala', '.groovy'
    }
    
    for root, dirs, files in os.walk(repo_path):
        # Ignore hidden dirs and massive node_modules
        dirs[:] = [d for d in dirs if not d.startswith('.') and d != "node_modules" and d != "venv"]
        
        rel_root = os.path.relpath(root, repo_path)
        if rel_root != ".":
            depth = rel_root.count(os.sep)
            tree_lines.append("  " * depth + f"/{os.path.basename(root)}")
            
        for f in files:
            depth = rel_root.count(os.sep) + (0 if rel_root == "." else 1)
            tree_lines.append("  " * depth + f"- {f}")
            
            file_path = os.path.join(root, f)
            rel_path = os.path.relpath(file_path, repo_path)
            try:
                if f.endswith('.py'):
                    with open(file_path, "r", encoding="utf-8") as file:
                        source = file.read()
                    nodes = parse_python_file(source, rel_path)
                    all_nodes.extend(nodes)
                elif f.endswith(('.js', '.jsx', '.ts', '.tsx')):
                    with open(file_path, "r", encoding="utf-8") as file:
                        source = file.read()
                    nodes = parse_js_file(source, rel_path)
                    all_nodes.extend(nodes)
                elif f.endswith(tuple(valid_generic_exts)):
                    with open(file_path, "r", encoding="utf-8") as file:
                        source = file.read()
                    nodes = parse_generic_file(source, rel_path)
                    all_nodes.extend(nodes)
            except Exception as e:
                print(f"[Catalyst] Error parsing {file_path}: {e}")

    # Save the tree structure to a file
    tree_text = "\n".join(tree_lines)
    tree_file_path = os.path.join(base_dir, f"{repo_name}_tree.txt")
    with open(tree_file_path, "w", encoding="utf-8") as f:
        f.write(tree_text)

    # 3. Store in Vector DB
    if all_nodes:
        store_catalyst_nodes(all_nodes, repo_name)
    
    return {
        "status": "success",
        "message": f"Successfully ingested {repo_name}.",
        "repo_name": repo_name,
        "nodes_extracted": len(all_nodes)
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
    rag_results = query_catalyst_nodes(req.issue_text, req.repo_name, n_results=5)
    
    tree_context, context_str = _truncate_context(tree_context, rag_results)
    
    system_prompt = (
        "You are the Open-Source Codebase Catalyst, an expert developer and architectural guide. "
        "Help the developer implement a fix for the provided Issue.\n"
        "1. Identify the core files that need modification.\n"
        "2. Explain why those files are relevant.\n"
        "3. Provide correct code for the necessary changes.\n"
        "4. Be precise with file paths and function names."
    )
    
    user_prompt = f"REPO: {req.repo_name}\n\n[FOLDER STRUCTURE]:\n{tree_context}\n\n[AST CONTEXT]:\n{context_str}\n\n[ISSUE]:\n{req.issue_text}"
    
    try:
        answer = await ai_complete(system_prompt, user_prompt, max_tokens=4096, temperature=0.2)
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

        rag_results = query_catalyst_nodes(req.issue_text, req.repo_name, n_results=5)
        
        tree_context, context_str = _truncate_context(tree_context, rag_results)
        
        system_prompt = (
            "You are the Open-Source Codebase Catalyst, an expert developer and architectural guide. "
            "Help the developer implement a fix for the provided Issue.\n"
            "1. Identify the core files that need modification.\n"
            "2. Explain why those files are relevant.\n"
            "3. Provide correct code for the necessary changes.\n"
            "4. Be precise with file paths and function names."
        )
        
        user_prompt = f"REPO: {req.repo_name}\n\n[FOLDER STRUCTURE]:\n{tree_context}\n\n[AST CONTEXT]:\n{context_str}\n\n[ISSUE]:\n{req.issue_text}"
        
        async def event_generator():
            try:
                async for chunk in stream_chat(system_prompt, user_prompt, max_tokens=4096):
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
    
    rag_results = vector_db.query_catalyst_nodes(req.issue_text, repo_name, n_results=10)
    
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

