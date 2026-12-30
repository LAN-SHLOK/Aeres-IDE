from fastapi import APIRouter, HTTPException
from app.core.models import CausalChainRequest
from app.agents.causal_tracer import build_causal_chain
from app.rag_engine.ai_gateway import ai_complete
from pydantic import BaseModel
import os

router = APIRouter()

@router.post("/causal-chain")
async def get_causal_chain(body: CausalChainRequest):
    """Build and return causal blame chain for a function."""
    if not os.path.exists(body.repo_path):
        raise HTTPException(status_code=400, detail="Invalid repo_path")
        
    result = build_causal_chain(
        repo_path=body.repo_path,
        file_path=body.file_path,
        function_name=body.function_name,
        error_message=body.error_message,
    )
    return result

class CommitGenerateRequest(BaseModel):
    diff: str

@router.post("/generate-commit")
async def generate_commit(body: CommitGenerateRequest):
    """Generate a commit message using the backend LLM based on git diff."""
    system = "You are an expert developer. Read the provided git diff and write a concise, conventional commit message. Return ONLY the commit message itself, nothing else."
    user_prompt = f"Diff:\n{body.diff[:4000]}"
    try:
        msg = await ai_complete(system, user_prompt, max_tokens=100, temperature=0.3, intelligence_level="fast")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"The AI could not write a message: {e}")
    if not msg.strip():
        raise HTTPException(status_code=502, detail="The AI returned an empty message. Try again.")
    return {"message": msg.strip()}
