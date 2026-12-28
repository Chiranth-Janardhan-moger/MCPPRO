import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, Mock

import pytest

from app.config.settings import settings
from app.services.pipelines.traditional_rag import traditional_rag
from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService
from app.services.vector_stores.vector_store_cache import VectorStoreCache
from app.tools import process_document_tool


@pytest.fixture
def cache():
    test_root = Path(__file__).resolve().parents[1] / "vector_store_cache"
    test_root.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="test-", dir=test_root) as directory:
        yield VectorStoreCache(directory)


@pytest.mark.parametrize("writer", ["pipeline", "tool"])
async def test_standard_snapshot_is_shared_by_pipeline_and_url_tool(cache, monkeypatch, writer):
    url = "https://example.test/cache-test.pdf"
    document_id = str(uuid.uuid5(uuid.NAMESPACE_URL, url))
    monkeypatch.setattr(settings, "ENABLE_CACHING", True)
    monkeypatch.setattr(settings, "CACHE_MIN_CHUNKS", 2)
    embed = AsyncMock(return_value=[[1.0], [1.0]])
    monkeypatch.setattr(
        "app.services.vector_stores.inmemory_vector_store.EmbeddingFactory.create_embedding_model",
        lambda *_: Mock(aembed_documents=embed),
    )
    monkeypatch.setattr(
        "app.services.vector_stores.inmemory_vector_store.VectorStoreCache", lambda: cache
    )

    def new_store():
        store = InMemoryVectorStoreService()
        store.vector_store.store["unrelated"] = {
            "id": "unrelated",
            "vector": [0.0],
            "text": "another document",
            "metadata": {"document_id": "unrelated"},
        }
        return store

    async def run(entry, store):
        async def process(document_url, document_id, use_llm_pdf_loader):
            await store.aadd_documents(
                ["first", "second"], [{"document_id": document_id}] * 2, ["first", "second"]
            )
            return {"success": True, "chunks_processed": 2, "vector_store": store.store_type}

        processor = Mock(process_document_url=AsyncMock(side_effect=process))
        if entry == "pipeline":
            retrieve = AsyncMock(return_value={"answers": ["answer"], "debug_info": []})
            answers, metadata, raw = await traditional_rag(
                document_id=document_id,
                document_url=url,
                questions=["question"],
                k=1,
                vector_store=store,
                document_processor=processor,
                retrieval_service=Mock(process_document_queries=retrieve),
                settings=settings,
            )
            retrieve.assert_awaited_once_with(document_id=document_id, questions=["question"], k=1)
            assert answers == ["answer"]
            assert metadata["cache_used"] == raw["cache_used"]
            return processor, metadata, metadata["cache_used"]

        monkeypatch.setattr(process_document_tool.VectorStoreFactory, "create_vector_store", lambda _: store)
        monkeypatch.setattr(process_document_tool, "DocumentProcessor", lambda **_: processor)
        response = await process_document_tool.ProcessDocumentTool().execute(document_url=url)
        assert response.success, response.error
        return processor, response.result, response.result["cached_used"]

    processor, result, cache_used = await run(writer, new_store())
    assert not cache_used
    assert result["document_id"] == document_id
    assert result["chunks_processed"] == 2
    processor.process_document_url.assert_awaited_once_with(
        document_url=url, document_id=document_id, use_llm_pdf_loader=False
    )
    embed.assert_awaited_once_with(["first", "second"])
    embed.reset_mock()

    reader = "tool" if writer == "pipeline" else "pipeline"
    fresh_store = new_store()
    processor, result, cache_used = await run(reader, fresh_store)
    assert cache_used
    assert result["document_id"] == document_id
    assert result["chunks_processed"] == 2
    assert set(fresh_store.vector_store.store) == {"unrelated", "first", "second"}
    processor.process_document_url.assert_not_awaited()
    embed.assert_not_awaited()
