import hashlib
import os
import threading
from typing import Any, Optional

from app.core.config import settings
from app.rag_engine.embedder import generate_embeddings

_client: Optional[Any] = None
_collection = None
_catalyst_collection = None
# Two threads that create a new database at the same time make one of them fail
_start_lock = threading.Lock()


def init_local_chroma():
    with _start_lock:
        return _collection if _catalyst_collection is not None else _open_database()


def _open_database():
    global _client, _collection, _catalyst_collection
    try:
        import chromadb
        path = settings.CHROMA_DB_PATH
        os.makedirs(path, exist_ok=True)
        _client = chromadb.PersistentClient(path=path)
        _collection = _client.get_or_create_collection("migration_docs")
        _catalyst_collection = _client.get_or_create_collection("catalyst_nodes")
        return _collection
    except Exception as e:
        print(f"[Chroma] Failed to initialize: {e}")
        raise RuntimeError(f"Chroma DB failed to initialize: {e}")


def get_collection():
    if _collection is None:
        init_local_chroma()
    return _collection


def get_catalyst_collection():
    if _catalyst_collection is None:
        init_local_chroma()
    return _catalyst_collection



def _chunk_id(function_name: str, index: int, chunk: str) -> str:
    h = hashlib.sha256(chunk.encode("utf-8", errors="replace")).hexdigest()[:16]
    return f"{function_name}_{index}_{h}"


def store_migration_context(chunks: list, source_url: str, function_name: str):
    col = get_collection()
    embeddings = generate_embeddings(chunks)
    old = set(col.get(where={"function": function_name}, include=[])["ids"])
    ids = [_chunk_id(function_name, i, c) for i, c in enumerate(chunks)]
    col.upsert(
        ids=ids,
        embeddings=embeddings,
        documents=chunks,
        metadatas=[{"source_url": source_url, "function": function_name} for _ in chunks],
    )
    if old - set(ids):
        col.delete(ids=list(old - set(ids)))


# Squared distance between the question and a text. Higher means they have little in common.
MAX_DISTANCE = 0.8            # inside the guide of the right package
MAX_DISTANCE_ANY_GUIDE = 0.5  # when all guides are searched


def query_relevant_fix(flagged_function: str, n_results: int = 5, packages: Optional[list] = None) -> list:
    """Texts about the question, best first. With `packages`, only from the guides of those packages."""
    if packages is not None and not packages:
        return []
    try:
        col = get_collection()
        embedding = generate_embeddings([flagged_function])[0]
        results = col.query(query_embeddings=[embedding], n_results=n_results,
                            where={"function": {"$in": packages}} if packages else None)
        distances = (results.get("distances") or [[]])[0]
        docs = results.get("documents") or [[]]
        metas = results.get("metadatas") or [[]]
        row_docs = docs[0] if docs else []
        row_metas = metas[0] if metas else []
        out = []
        for d, m, distance in zip(row_docs, row_metas, distances):
            if distance > (MAX_DISTANCE if packages else MAX_DISTANCE_ANY_GUIDE):
                continue
            meta = m or {}
            out.append(
                {
                    "document": d,
                    "source_url": meta.get("source_url", ""),
                    "function": meta.get("function", ""),
                }
            )
        return out
    except Exception as e:
        print(f"[VectorDB] Query error: {e}")
        return []

def get_package_migration_docs(package_name: str) -> list:
    """Retrieve all migration docs for a specific package from ChromaDB metadata."""
    try:
        col = get_collection()
        results = col.get(where={"function": package_name})
        
        docs = results.get("documents") or []
        metas = results.get("metadatas") or []
        
        # The number in the id is the position in the guide
        order = sorted(range(len(docs)), key=lambda i: int(results["ids"][i].rsplit("_", 2)[1]))

        out = []
        for d, m in ((docs[i], metas[i]) for i in order):
            meta = m or {}
            out.append(
                {
                    "document": d,
                    "source_url": meta.get("source_url", ""),
                    "package": meta.get("function", ""),
                }
            )
        return out
    except Exception as e:
        print(f"[VectorDB] get_package_migration_docs error: {e}")
        return []

def _catalyst_text(node: dict) -> str:
    """What a question is compared with: name, docstring and the start of the code.
    Only name and docstring were used, so Go, Rust, Java and Markdown pieces (no docstring,
    names like chunk_3) all looked the same to the search (AI-31)."""
    parts = [f"{node['type']} {node['name']}"]
    for text in (node.get("docstring") or "", (node.get("code") or "")[:1500]):
        if text and text not in parts:
            parts.append(text)
    return "\n".join(parts)


def _max_batch(col) -> int:
    """Chroma refuses more rows than this in one call (5461 here)."""
    client = getattr(col, "_client", None) or _client
    try:
        return max(1, int(client.get_max_batch_size()))
    except Exception:
        return 5000


def store_catalyst_nodes(nodes: list, repo_name: str):
    """Replace the repository's pieces. The old index stays until the new one is stored completely."""
    if not nodes:
        return
    col = get_catalyst_collection()
    texts = [_catalyst_text(n) for n in nodes]
    embeddings = generate_embeddings(texts)  # the slow part, before anything changes
    ids = [f"{repo_name}_{n['file_path']}_{n['type']}_{n['name']}_{i}" for i, n in enumerate(nodes)]
    metadatas = [{
        "repo": repo_name,
        "file_path": n["file_path"],
        "type": n["type"],
        "name": n["name"],
        "code_snippet": n.get("code", "")[:2000],  # truncate code to save space
    } for n in nodes]

    old = set(col.get(where={"repo": repo_name}, include=[])["ids"])
    # In parts: one call with 6000 pieces failed after the old index was already deleted (AI-32)
    size = _max_batch(col)
    for i in range(0, len(ids), size):
        col.upsert(ids=ids[i:i + size], embeddings=embeddings[i:i + size],
                   documents=texts[i:i + size], metadatas=metadatas[i:i + size])
    # Pieces of files that are gone since the last import
    stale = list(old - set(ids))
    for i in range(0, len(stale), size):
        col.delete(ids=stale[i:i + size])


def query_catalyst_nodes(query: str, repo_name: str, n_results: int = 5) -> list:
    try:
        col = get_catalyst_collection()
        embedding = generate_embeddings([query])[0]
        results = col.query(
            query_embeddings=[embedding],
            n_results=n_results,
            where={"repo": repo_name}
        )
        docs = results.get("documents") or [[]]
        metas = results.get("metadatas") or [[]]
        row_docs = docs[0] if docs else []
        row_metas = metas[0] if metas else []
        out = []
        for d, m in zip(row_docs, row_metas):
            meta = m or {}
            out.append({
                "document": d,
                "repo": meta.get("repo", ""),
                "file_path": meta.get("file_path", ""),
                "type": meta.get("type", ""),
                "name": meta.get("name", ""),
                "code_snippet": meta.get("code_snippet", "")
            })
        return out
    except Exception as e:
        print(f"[VectorDB] query_catalyst_nodes error: {e}")
        return []
