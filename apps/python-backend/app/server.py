from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import asyncio
import os

if os.name == 'nt':
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

from app.api.endpoints import (
    api_keys,
    db_viewer,
    ai,
    analyze,
    contracts,
    catalyst,
    deps,
    git,
    git_extra,
    perf,
    rag,
    lsp_ws,
    dap_ws,
    env,
    proxy,
    extensions,
    usage,
)
from app.core.ai_provider import AiProviderMiddleware
from app.core.access import ALLOWED_ORIGINS, PREVIEW_KEY, AccessMiddleware, install_log_redaction
from app.scrapers.cron_scraper import start_cron_scraper

VERSION = "0.1.2"


def create_app() -> FastAPI:
    application = FastAPI(
        title="Aeres IDE Backend",
        version=VERSION,
        openapi_url=None,  # no page that lists every route
    )
    
    @application.on_event("startup")
    async def startup_event():
        install_log_redaction()  # uvicorn may have replaced its loggers' handlers since import
        start_cron_scraper()
        
    # Added first, so CORS (added after it) also covers its 403 answers
    application.add_middleware(AiProviderMiddleware)
    application.add_middleware(AccessMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.exception_handler(git.GitError)
    async def git_error(_, error):
        return JSONResponse({"detail": str(error)}, status_code=400)

    @application.get("/api/health")
    async def health():
        return {"status": "ok", "version": VERSION}

    @application.get("/api/preview-key")
    async def preview_key():
        return {"key": PREVIEW_KEY}

    @application.get("/")
    async def root():
        return {"name": "Aeres IDE Backend API", "status": "running"}

    application.include_router(analyze.router, prefix="/api/analyze", tags=["analyze"])
    application.include_router(rag.router, prefix="/api/rag", tags=["rag"])
    application.include_router(git.router, prefix="/api/git", tags=["git"])
    application.include_router(git_extra.router, prefix="/api/git", tags=["git-extra"])
    application.include_router(ai.router, prefix="/api/ai", tags=["ai"])
    application.include_router(perf.router, prefix="/api/perf", tags=["perf"])
    application.include_router(contracts.router, prefix="/api/contracts", tags=["contracts"])
    application.include_router(catalyst.router, prefix="/api/catalyst", tags=["catalyst"])
    application.include_router(deps.router, prefix="/api/deps", tags=["deps"])
    application.include_router(api_keys.router, prefix="/api/keys", tags=["api_keys"])
    application.include_router(lsp_ws.router, prefix="/api/lsp", tags=["lsp-ws"])
    application.include_router(dap_ws.router, prefix="/api/debug/dap", tags=["dap-ws"])
    application.include_router(env.router, prefix="/api/env", tags=["env"])
    application.include_router(proxy.router, prefix="/api/proxy", tags=["proxy"])
    application.include_router(db_viewer.router, prefix="/api/db", tags=["db-viewer"])
    application.include_router(extensions.router, prefix="/api/extensions", tags=["extensions"])
    application.include_router(usage.router, prefix="/api/usage", tags=["usage"])

    return application


app = create_app()
