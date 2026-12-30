"""AI usage per model for the profile in x-aeres-profile: graphs, limits and warnings."""

from typing import Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from app.core import usage

router = APIRouter()


class LimitRequest(BaseModel):
    provider: str = Field(..., min_length=1, max_length=200)
    model: str = Field(..., min_length=1, max_length=300)
    daily_tokens: Optional[int] = Field(None, ge=0)
    daily_requests: Optional[int] = Field(None, ge=0)


@router.get("")
async def get_usage(days: int = Query(30, ge=1, le=usage.KEEP_DAYS)):
    return usage.summary(days)


@router.get("/state")
async def get_state():
    """Small answer to poll: the worst state today and the models near or at a limit."""
    return usage.state()


@router.put("/limits")
async def put_limits(req: LimitRequest):
    limit = usage.set_limit(req.provider, req.model, req.daily_tokens, req.daily_requests)
    return {"profile": usage.current_profile(), "provider": req.provider, "model": req.model, "limit": limit}


@router.delete("")
async def delete_usage():
    usage.clear_history()
    return {"profile": usage.current_profile(), "cleared": True}
