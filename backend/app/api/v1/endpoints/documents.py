from typing import Annotated
import asyncio
import os
import tempfile
import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field, StringConstraints

from app.api.v1.endpoints.mcppro_agent import _get_services
from app.core.auth import verify_token
from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService

router = APIRouter()

ALLOWED_EXTENSIONS = {
    ".pdf", ".doc", ".docx", ".ppt", ".pptx",
    ".txt", ".md", ".xlsx", ".xls", ".jpg", ".jpeg", ".png",
    ".csv", ".json", ".xml", ".html",
}
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 1024 * 1024

BINARY_SIGNATURES = {
    ".pdf": (b"%PDF-",),
    ".png": (b"\x89PNG\r\n\x1a\n",),
    ".jpg": (b"\xff\xd8\xff",),
    ".jpeg": (b"\xff\xd8\xff",),
    ".docx": (b"PK\x03\x04",),
    ".pptx": (b"PK\x03\x04",),
    ".xlsx": (b"PK\x03\x04",),
    ".doc": (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",),
    ".ppt": (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",),
    ".xls": (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",),
}


@router.post("/upload")
async def upload_document(
    file: UploadFile = File(...),
    user_id: str = Form(..., min_length=1, max_length=128),
    is_global: bool = Form(False),
    document_id: uuid.UUID | None = Form(None),
    _: bool = Depends(verify_token),
):
    """Upload a local file, chunk + embed it into the vector store."""
    filename = (file.filename or "upload").replace("\\", "/").rsplit("/", 1)[-1]
    ext = os.path.splitext(filename)[1].lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. Allowed: {sorted(ALLOWED_EXTENSIONS)}",
        )

    fd, temp_path = tempfile.mkstemp(suffix=ext)
    result = None
    try:
        size = 0
        prefix = b""
        with os.fdopen(fd, "wb") as tmp:
            while chunk := await file.read(UPLOAD_CHUNK_BYTES):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="File exceeds 25MB limit")
                if len(prefix) < 16:
                    prefix = (prefix + chunk)[:16]
                tmp.write(chunk)

        if size == 0:
            raise HTTPException(status_code=400, detail="Empty file")
        signatures = BINARY_SIGNATURES.get(ext)
        if signatures and not any(prefix.startswith(signature) for signature in signatures):
            raise HTTPException(status_code=400, detail="File content does not match its extension")

        detected_type = ext.lstrip(".") or "txt"
        doc_id = str(document_id or uuid.uuid4())
        services = _get_services()
        result = await services["document_processor"].process_document_file(
            file_path=temp_path,
            detected_type=detected_type,
            document_id=doc_id,
            source=filename,
            user_id=user_id,
            is_global=is_global,
        )
    finally:
        await file.close()
        try:
            os.remove(temp_path)
        except OSError:
            pass

    if not result or not result.get("success"):
        raise HTTPException(status_code=500, detail="Document processing failed")

    return {
        "success": True,
        "document_id": result["document_id"],
        "filename": filename,
        "chunks_processed": result["chunks_processed"],
        "vector_store": result["vector_store"],
    }


@router.get("")
async def list_documents(
    user_id: str = Query(..., min_length=1, max_length=128),
    _: bool = Depends(verify_token),
):
    """List documents currently indexed in the vector store."""
    services = _get_services()
    vector_store = services["vector_store"]
    return [
        summary
        for summary in await asyncio.to_thread(vector_store.get_document_summaries)
        if summary.get("is_global") is True or summary.get("user_id") == user_id
    ]


class DocumentSearchRequest(BaseModel):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8_000)]
    k: int = Field(default=5, ge=1, le=50)
    user_id: str = Field(min_length=1, max_length=128)


@router.post("/query")
async def query_documents(
    payload: DocumentSearchRequest,
    _: bool = Depends(verify_token),
):
    """Semantic vector search across indexed documents."""
    query_str = payload.query.strip()
    services = _get_services()
    vector_store = services["vector_store"]
    try:
        if isinstance(vector_store, InMemoryVectorStoreService):
            results = await asyncio.to_thread(
                vector_store.similarity_search_with_score,
                query_str,
                k=payload.k,
                filter={"user_id": payload.user_id},
            )
        elif hasattr(vector_store, "similarity_search_with_score"):
            results = await asyncio.to_thread(
                vector_store.similarity_search_with_score, query_str, k=min(payload.k * 4, 200),
            )
        elif hasattr(vector_store, "similarity_search"):
            raw = await asyncio.to_thread(vector_store.similarity_search, query_str, k=min(payload.k * 4, 200))
            results = [(d, 0.0) for d in raw]
        else:
            results = []

        chunks = []
        for doc, score in results:
            content = getattr(doc, "page_content", "") or (doc.get("text") if isinstance(doc, dict) else str(doc))
            meta = getattr(doc, "metadata", {}) or (doc.get("metadata") if isinstance(doc, dict) else {})
            
            doc_user = meta.get("user_id")
            is_glob = meta.get("is_global") is True
            if not is_glob and doc_user != payload.user_id:
                continue

            chunks.append({
                "content": content,
                "metadata": meta,
                "score": float(score) if score is not None else 0.0,
            })
            if len(chunks) >= payload.k:
                break

        return {
            "success": True,
            "query": query_str,
            "count": len(chunks),
            "chunks": chunks,
        }
    except Exception:
        raise HTTPException(status_code=503, detail="Document search is temporarily unavailable")



@router.delete("/{document_id}")
async def delete_document(
    document_id: uuid.UUID,
    user_id: str = Query(..., min_length=1, max_length=128),
    is_global: bool = False,
    _: bool = Depends(verify_token),
):
    """Delete a document by ID from the vector store."""
    services = _get_services()
    vector_store = services["vector_store"]
    try:
        success = await asyncio.to_thread(
            vector_store.delete_by_document_id, str(document_id), user_id=user_id, is_global=is_global,
        )
    except Exception:
        success = False
    if not success:
        raise HTTPException(status_code=503, detail="Document index could not be updated")
    return {"success": True, "document_id": document_id}
