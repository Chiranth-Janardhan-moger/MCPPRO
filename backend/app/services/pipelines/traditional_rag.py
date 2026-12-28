import asyncio
from typing import Any


async def traditional_rag(
    *,
    document_id: str,
    document_url: str,
    questions: list[str],
    k: int,
    vector_store,
    document_processor,
    retrieval_service,
    settings,
) -> tuple[list[str], dict[str, Any], dict[str, Any]]:
    """Restore or index the document, then run one pass of scoped RAG."""
    cache_enabled = settings.ENABLE_CACHING and vector_store.supports_caching()
    cache_key = f"v2:{settings.EMBEDDING_MODEL}:{document_url}::std"
    chunks_count = (await asyncio.to_thread(vector_store.load_from_cache, cache_key, document_id)
                    if cache_enabled else 0)
    cache_used = chunks_count > 0
    store_type = vector_store.store_type

    if not cache_used:
        result = await document_processor.process_document_url(
            document_url=document_url, document_id=document_id, use_llm_pdf_loader=False,
        )
        if not result["success"]:
            raise RuntimeError(result["error"])
        chunks_count = result["chunks_processed"]
        store_type = result["vector_store"]

    query_results = await retrieval_service.process_document_queries(
        document_id=document_id, questions=questions, k=k,
    )
    if cache_enabled and not cache_used and chunks_count >= settings.CACHE_MIN_CHUNKS:
        await asyncio.to_thread(vector_store.save_to_cache, cache_key, document_id)

    return query_results["answers"], {
        "document_id": document_id,
        "chunks_processed": chunks_count,
        "vector_store": store_type,
        "cache_used": cache_used,
        "processing_mode": "traditional",
    }, {
        "chunks_per_question": k,
        "total_questions": len(questions),
        "retrieval_method": "LangChain RetrievalQA",
        "cache_used": cache_used,
        "processing_mode": "traditional",
        "debug_info": query_results["debug_info"],
    }
