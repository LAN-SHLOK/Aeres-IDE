from fastapi import APIRouter

from app.core.config import settings

router = APIRouter()


@router.get("/")
def get_keys():
    """Older versions kept the Groq key in a file of the backend. It still works."""
    return {"is_configured": bool(settings.GROQ_API_KEY)}
