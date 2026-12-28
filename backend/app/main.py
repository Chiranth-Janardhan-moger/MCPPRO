from contextlib import asynccontextmanager
import asyncio
import logging
import platform

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import Headers
from starlette.responses import JSONResponse, Response

from app.api.v1.endpoints.documents import MAX_UPLOAD_BYTES
from app.api.v1.router import api_router
from app.config.settings import settings

logger = logging.getLogger(__name__)


class LimitDocumentUploadBody:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"].rstrip("/") not in {"/documents/upload", "/api/v1/documents/upload"}
        ):
            await self.app(scope, receive, send)
            return

        # Allow bounded space for multipart framing and the ownership fields.
        limit = MAX_UPLOAD_BYTES + 64 * 1024
        detail = "Upload request is too large"
        length = Headers(scope=scope).get("content-length")
        if length and length.isascii() and length.isdecimal() and int(length) > limit:
            await JSONResponse({"detail": detail}, status_code=413)(scope, receive, send)
            return

        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                raise HTTPException(status_code=413, detail=detail)
            return message

        await self.app(scope, bounded_receive, send)


# FastMCP Streamable-HTTP sub-application integration
try:
    from mcp_server.server import mcp
    mcp_app = mcp.http_app(path="/", transport="streamable-http")
except Exception as e:
    logger.warning("Could not initialize FastMCP http_app: %s", e)
    mcp_app = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Handle startup and shutdown events cleanly."""
    logger.info("Starting MCPPro API Server...")
    if platform.system() == "Windows":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

    if mcp_app is not None:
        async with mcp_app.lifespan(app):
            yield
    else:
        yield

    logger.info("Shutting down MCPPro API Server...")
    try:
        from app.tools.url_request_tool import URLRequestTool

        await URLRequestTool.cleanup_session()
    except Exception as e:
        logger.warning("Error cleaning up HTTP session: %s", e)

    await asyncio.sleep(0.1)
    logger.info("Cleanup completed")


app = FastAPI(
    title=settings.PROJECT_NAME,
    version="1.0.0",
    description="LLM-Powered Intelligent Query-Retrieval and Agentic System for Document and Query Processing",
    lifespan=lifespan,
)

# CORS: wildcard origins combined with credentials is invalid and unsafe.
# Allowed origins are configurable via the CORS_ORIGINS setting (comma-separated).
app.add_middleware(LimitDocumentUploadBody)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "mcp-session-id"],
)

# Mount primary API router under /api/v1, and mount root aliases for backward compatibility
app.include_router(api_router, prefix="/api/v1")
app.include_router(api_router, include_in_schema=False)

if mcp_app is not None:
    app.mount("/mcp", mcp_app)
    logger.info("Mounted FastMCP streamable-http app at /mcp")


@app.get("/")
async def root():
    return {
        "message": "MCPPro Intelligence System API",
        "version": "1.0.0",
        "docs": "/docs",
        "mcp": "/mcp",
    }


@app.get("/health")
async def health():
    return {"status": "healthy"}


@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    return Response(status_code=204)


@app.get("/api/v1/mcp-status")
async def mcp_status():
    return {
        "status": "online" if mcp_app is not None else "unavailable",
        "transport": "streamable-http",
        "tools": ["retrieve_context", "rag_search"],
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=settings.API_HOST,
        port=settings.API_PORT,
        access_log=True,
        log_level="info",
    )
