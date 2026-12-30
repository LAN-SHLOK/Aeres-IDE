import asyncio
import os
import json
from typing import List, Dict
from app.core.config import settings
from app.rag_engine.ai_gateway import ai_complete
from app.rag_engine.vector_db import query_relevant_fix
from app.agents.project_context import find_project_context
from app.core.project_files import project_files

FILE_LIST_LIMIT = 200

# How chat answers are laid out (Settings, AI, Answer style). Many readers are students:
# a predictable shape makes long answers easy to scan.
ANSWER_LAYOUTS = {
    "organised": (
        "Lay out every answer in Markdown like this:\n"
        "1. Start with one short sentence that answers the question directly (no heading before it).\n"
        "2. Then sections with short '### ' headings, only the ones that help: for example "
        "'### How it works', '### Steps', '### Code', '### Watch out'.\n"
        "3. Use numbered lists for steps and bullet lists for options; keep each item to one or two lines.\n"
        "4. Put code in fenced blocks with the language name, and name the file above the block when it is a file.\n"
        "5. Use **bold** only for the few words that matter most.\n"
        "6. End with '### In short' and one or two lines. Skip it for answers under five lines.\n"
        "Use plain words, explain terms a beginner may not know, and never pad the answer."
    ),
    "short": (
        "Answer in at most five short lines of Markdown. Give the direct answer first. "
        "Show code only if it is needed, in one fenced block with the language name. No headings."
    ),
    "detailed": (
        "Give a thorough answer in Markdown: start with a one-sentence answer, then '### ' sections that explain "
        "the why and the how step by step, with numbered steps, fenced code blocks with the language name, "
        "an example, common mistakes under '### Watch out', and finish with '### In short'."
    ),
}


def answer_layout(style: str) -> str:
    return ANSWER_LAYOUTS.get((style or "").lower(), ANSWER_LAYOUTS["organised"])


class CodebaseAgent:
    def __init__(self, root_path: str):
        self.root_path = root_path

    async def answer_question(self, question: str, file_context: str = "", history: List[Dict] = None,
                              images: List[str] = None, style: str = "organised") -> str:
        if images and not question.strip():
            question = "What is in the attached image?"
        # Fast-path: Skip CPU-heavy RAG embedding generation for simple greetings or very short queries
        clean_q = question.strip().lower().rstrip("?.! ")
        greetings = {
            "hi", "hello", "hey", "yo", "sup", "greetings", "howdy", "hola",
            "how are you", "how's it going", "how are you doing",
            "who are you", "what is this", "what are you", "what can you do", "help",
            "test"
        }
        
        files = []
        if clean_q in greetings or len(clean_q) < 8:
            context = project = ""
        else:
            project = await asyncio.to_thread(find_project_context, question, self.root_path) if self.root_path else ""
            # Which files exist: without this a general question ("scan my codebase") matched no
            # file, and the AI answered that no project was loaded
            if self.root_path and os.path.isdir(self.root_path):
                files = await asyncio.to_thread(project_files, self.root_path, ("",), FILE_LIST_LIMIT)
            try:
                # The first call loads a large model: answer without these notes rather than keep the user waiting
                rag_results = await asyncio.wait_for(asyncio.to_thread(query_relevant_fix, question, n_results=3), 6)
                context = "\n\n".join([r["document"] for r in rag_results])
            except Exception as e:
                print(f"[CodebaseAgent] RAG query failed, bypassing: {e!r}")
                context = ""
        
        full_context = f"Global Documentation/Context:\n{context}\n\nMatching Project Files:\n{project}\n\nOpen File:\n{file_context}"
        if files:
            more = f" (the first {FILE_LIST_LIMIT})" if len(files) >= FILE_LIST_LIMIT else ""
            full_context += f"\n\nFiles In The Open Project{more}:\n" + "\n".join(files)
        if history:
            earlier = "\n".join(f"{m.get('role', 'user')}: {str(m.get('content', ''))[:2000]}" for m in history[-6:])
            full_context += f"\n\nEarlier Messages In This Chat:\n{earlier}"
        
        system_prompt = (
            "You are Aeres IDE's lead architect. You help developers understand and modify their codebase. "
            "Use the provided context to answer questions accurately. If you don't know, say so. "
            "When the context lists the files of the open project, the project is loaded: work from that list "
            "and the file parts you were given, and name files the developer could ask about next. "
            "Be technical, concise, and proactive.\n\n" + answer_layout(style)
        )
        
        user_prompt = f"Context:\n{full_context}\n\nQuestion: {question}"
        
        # Images go to the vision model, as in Agent mode
        return await ai_complete(system_prompt, user_prompt, max_tokens=4096, images=images or ())

    async def agent_edit(self, instruction: str, file_path: str, file_content: str) -> dict:
        """
        Agentic edit mode: Given an instruction and file content, return the full modified file.
        Returns { "action": "edit", "file_path": "...", "new_content": "...", "explanation": "..." }
        """
        system_prompt = (
            "You are Aeres IDE's coding agent. You receive a file and an instruction. "
            "You MUST return a JSON object with exactly these keys:\n"
            '- "action": always "edit"\n'
            '- "file_path": the file path provided\n'
            '- "new_content": the COMPLETE modified file content with the requested changes applied\n'
            '- "explanation": a brief 1-2 sentence summary of what you changed\n\n'
            "RULES:\n"
            "1. Return ONLY valid JSON. No markdown, no code fences, no extra text.\n"
            "2. The new_content must be the ENTIRE file with changes applied, not just a diff.\n"
            "3. Preserve all existing code that is not related to the instruction.\n"
            "4. If you cannot make the change, set action to 'none' and explain why."
        )
        
        user_prompt = (
            f"FILE PATH: {file_path}\n\n"
            f"CURRENT FILE CONTENT:\n```\n{file_content}\n```\n\n"
            f"INSTRUCTION: {instruction}"
        )
        
        try:
            raw = await ai_complete(system_prompt, user_prompt, max_tokens=8192, temperature=0.1)
            
            # Try to parse JSON from the response
            cleaned = raw.strip()
            import re
            json_match = re.search(r'\{.*\}', cleaned, re.DOTALL)
            if json_match:
                cleaned = json_match.group(0)
            else:
                raise json.JSONDecodeError("No JSON block found", cleaned, 0)
                
            result = json.loads(cleaned)
            result["file_path"] = file_path  # ensure correct path
            return result
        except json.JSONDecodeError:
            # Fallback: return the raw response as explanation
            return {
                "action": "none",
                "file_path": file_path,
                "new_content": file_content,
                "explanation": f"Could not parse agent response. Raw output:\n{raw[:500]}"
            }
        except Exception as e:
            print(f"[CodebaseAgent] Agent edit error: {e}")
            return {
                "action": "error",
                "file_path": file_path,
                "new_content": file_content,
                "explanation": str(e)
            }

    def search_code(self, query: str) -> List[Dict]:
        """Simple grep-like search (fallback if rg is missing)."""
        results = []
        for root, _, files in os.walk(self.root_path):
            if any(x in root for x in [".git", "node_modules", "venv", "__pycache__"]):
                continue
            for file in files:
                if any(file.endswith(ext) for ext in [".js", ".jsx", ".ts", ".tsx", ".py", ".html", ".css"]):
                    path = os.path.join(root, file)
                    try:
                        with open(path, "r", encoding="utf-8", errors="replace") as f:
                            for i, line in enumerate(f):
                                if query.lower() in line.lower():
                                    results.append({
                                        "file": os.path.relpath(path, self.root_path),
                                        "line": i + 1,
                                        "content": line.strip()
                                    })
                                    if len(results) > 100: return results
                    except: continue
        return results
