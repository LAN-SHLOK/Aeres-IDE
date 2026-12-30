"""Settings > AI, and test data for the API Sandbox."""

import json

import openai
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.ai_provider import ProviderError, current_provider
from app.rag_engine.ai_client import make_client
from app.rag_engine.ai_gateway import ai_complete

router = APIRouter()


class ApiPayloadRequest(BaseModel):
    method: str
    url: str


@router.get("/models")
async def list_models():
    """Names of the models that the chosen provider offers for this key."""
    provider = current_provider()
    try:
        page = await make_client(provider).models.list(timeout=20)
        # Google writes "models/gemini-..."
        return {"models": sorted({m.id.removeprefix("models/") for m in page.data})}
    except ProviderError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except (openai.AuthenticationError, openai.PermissionDeniedError):
        raise HTTPException(status_code=400, detail=f"{provider.name} does not accept this API key.")
    except openai.APIConnectionError:
        raise HTTPException(status_code=400, detail=f"{provider.name} did not answer at {provider.url}.")
    except openai.OpenAIError as e:
        raise HTTPException(status_code=400, detail=f"{provider.name} could not list its models: {e}")


@router.get("/test")
async def test_model():
    """One very short question, to see that the key and the model work."""
    try:
        await ai_complete("Answer with one word.", "Say OK.", max_tokens=200, max_waits=0)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"model": current_provider().model}


@router.post("/generate-api-payload")
async def generate_api_payload(req: ApiPayloadRequest):
    """Generate a mock JSON payload for an API request."""
    system = (
        "You are an API assistant. The user will provide an HTTP method and URL. "
        "Generate a realistic JSON body payload for that request. "
        "Output ONLY valid JSON. No markdown formatting, no explanations."
    )
    try:
        payload = await ai_complete(system, f"Method: {req.method}\nURL: {req.url}\n\nGenerate JSON body:", max_tokens=500, temperature=0.3)
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))
    payload = payload.strip().strip("`").removeprefix("json").strip()
    try:
        return {"payload": json.loads(payload)}
    except ValueError:
        return {"payload": payload}
