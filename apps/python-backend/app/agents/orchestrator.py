"""Orchestrator — runs the full modernization pipeline."""

from __future__ import annotations

import json
import asyncio
from typing import AsyncGenerator

from app.agents.anomaly_detector import detect_language, traverse_and_flag
from app.rag_engine.ai_gateway import (
    assemble_strict_prompt,
    generate_modernize_rule,
    enforce_syntax_only
)
from app.rag_engine.vector_db import query_relevant_fix

import ast
try:
    import astor
except ImportError:
    astor = None

def apply_ast_rule(content: str, old_sig: str, new_sig: str, language: str) -> str:
    """Mathematically swaps the old signature with the new signature using AST parsing."""
    if language == "python" and astor:
        try:
            tree = ast.parse(content)
            old_tree = ast.parse(old_sig)
            new_tree = ast.parse(new_sig)
            
            class RuleTransformer(ast.NodeTransformer):
                def __init__(self, target_ast, replacement_ast):
                    self.target_ast = target_ast
                    self.replacement_ast = replacement_ast
                    self.matched = False
                    
                def generic_visit(self, node):
                    # Naive exact AST match
                    if hasattr(self.target_ast, 'body') and len(self.target_ast.body) > 0:
                        if ast.dump(node) == ast.dump(self.target_ast.body[0]):
                            self.matched = True
                            return self.replacement_ast.body[0]
                    return super().generic_visit(node)
                    
            transformer = RuleTransformer(old_tree, new_tree)
            new_ast = transformer.visit(tree)
            
            if transformer.matched:
                return astor.to_source(new_ast)
        except Exception:
            pass
            
    # Fallback to precise exact string replacement for non-Python or failed AST parsing
    if old_sig and old_sig in content:
        return content.replace(old_sig, new_sig)
    return content


def get_folder_structure(file_path: str) -> str:
    """Climb up from file_path to find project root and build a depth=2 tree."""
    import os
    try:
        current = os.path.dirname(os.path.abspath(file_path))
        root = current
        for _ in range(5):
            if os.path.exists(os.path.join(current, "package.json")) or os.path.exists(os.path.join(current, ".git")):
                root = current
                break
            parent = os.path.dirname(current)
            if parent == current:
                break
            current = parent
        
        tree = []
        for dirpath, dirnames, filenames in os.walk(root):
            if 'node_modules' in dirnames: dirnames.remove('node_modules')
            if '.git' in dirnames: dirnames.remove('.git')
            if 'venv' in dirnames: dirnames.remove('venv')
            if '__pycache__' in dirnames: dirnames.remove('__pycache__')
            
            depth = dirpath.replace(root, '').count(os.sep)
            if depth > 2:
                del dirnames[:]
                continue
                
            indent = "  " * depth
            folder_name = os.path.basename(dirpath) or root
            tree.append(f"{indent}📁 {folder_name}/")
            
            subindent = "  " * (depth + 1)
            for f in filenames[:10]: # Limit to 10 files
                tree.append(f"{subindent}📄 {f}")
                
        return "\n".join(tree)
    except Exception:
        return ""


# First word of a rule's docs_query -> name of the saved guide
_GUIDE_NAMES = {"node.js": "node", "next.js": "next", "ruby": "rails"}


def _guides_for(docs_query: str) -> list:
    """Only the guide of the right language or framework, so React advice never reaches a Go file."""
    topic = docs_query.lower().split()[0] if docs_query.split() else ""
    return [_GUIDE_NAMES.get(topic, topic)] if topic and topic != "migrate" else []


def _keep_last_newline(original: str, rewritten: str) -> str:
    return rewritten + "\n" if original.endswith("\n") and not rewritten.endswith("\n") else rewritten


async def run_modernize_pipeline(
    file_content: str, file_path: str, dep_name: str = None
) -> AsyncGenerator[str, None]:
    """Run the modernization pipeline using AST Rule Generation."""
    language = detect_language(file_path)
    flags = traverse_and_flag(file_content, language)

    if not flags:
        # Fallback to AI Analysis for anything not in the DB
        folder_structure = await asyncio.to_thread(get_folder_structure, file_path)
        dep_instruction = f"CRITICAL: The user wants to completely remove the '{dep_name}' dependency from this file. You MUST rewrite the file to use modern native equivalents (e.g. fetch, axios, native fs) instead of '{dep_name}'." if dep_name else ""
        
        prompt = f"""You are an expert Principal Engineer. Your task is to perform a comprehensive modernization and refactoring of the following {language} file.

{dep_instruction}

Analyze the file for:
1. Deprecated functions and legacy patterns.
2. Missing or weak typing (add robust type hints for Python/TypeScript).
3. Suboptimal async/await logic or blocking operations.
4. Old framework-specific patterns (e.g., legacy React patterns, old Next.js routing/image tags).
5. Code readability, performance anti-patterns, and standard library best practices.


If the file is already perfectly modern and optimal, output exactly the word 'NO_DEPRECATIONS'.
Otherwise, output ONLY the fully modernized and fixed source code. 
CRITICAL: Do NOT output markdown, explanations, or wrap the code in ```. Output the raw, completely rewritten file from start to finish. Do NOT truncate the file.

File:
```
{file_content}
```
"""
        
        try:
            raw_content = await generate_modernize_rule(prompt)
        except Exception as e:
            yield json.dumps({"type": "error", "message": f"Modernize failed: {e}"})
            return
        new_file_content = enforce_syntax_only(raw_content)
        
        if not new_file_content or "NO_DEPRECATIONS" in new_file_content[:200]:
            yield json.dumps({
                "type": "no_deprecations"
            })
            return
            
        yield json.dumps({
            "type": "flag_found",
            "flag": {"function_name": "AI Legacy Detection", "severity": "info", "code_snippet": "AI found sub-optimal code", "line_number": 0, "replacement": "AI Modernization", "docs_query": "", "since_version": ""},
            "source_url": "AI Detection",
        })
        
        yield json.dumps({"type": "code_chunk", "content": _keep_last_newline(file_content, new_file_content)})
        yield json.dumps({"type": "done"})
        return

    current_content = file_content
    folder_structure = await asyncio.to_thread(get_folder_structure, file_path)

    # Each step rewrites the whole file, so handle a pattern once even if it appears on many lines
    unique_flags = list({flag.function_name: flag for flag in reversed(flags)}.values())[::-1]
    for flag in unique_flags:
        try:
            # ONLY use offline VectorDB populated by the cron_scraper
            rag_results = await asyncio.to_thread(query_relevant_fix, flag.docs_query or flag.function_name,
                                                  packages=_guides_for(flag.docs_query))
            context = "\n\n".join(r["document"] for r in rag_results if r.get("document"))
            
            source_url = ""
            if rag_results and rag_results[0].get("source_url"):
                source_url = rag_results[0]["source_url"]

            # Prompt now asks for the entire modernized file
            prompt = assemble_strict_prompt(current_content, context, flag.function_name, folder_structure, dep_name=dep_name)

            yield json.dumps({
                "type": "flag_found",
                "flag": flag.model_dump(),
                "source_url": source_url,
            })

            # Get the fully modernized file from the LLM
            raw_content = await generate_modernize_rule(prompt)
            new_file_content = enforce_syntax_only(raw_content)
            
            if new_file_content:
                current_content = _keep_last_newline(file_content, new_file_content)

            yield json.dumps({"type": "code_chunk", "content": current_content})

        except Exception as e:
            import traceback
            traceback.print_exc()
            yield json.dumps({"type": "error", "message": f"Modernize failed: {e}"})
            return

    yield json.dumps({"type": "done"})
