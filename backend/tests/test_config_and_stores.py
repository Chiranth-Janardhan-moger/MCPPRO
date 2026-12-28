"""Configuration and vector-store unit tests (offline)."""

import pytest
from pydantic import ValidationError

from app.config.settings import Settings


class TestSettingsDefaults:
    def test_current_gemini_model_default(self):
        s = Settings(BEARER_TOKEN="t")
        # gemini-2.0-flash was shut down by Google; default must be newer.
        assert s.GEMINI_MODEL.startswith("gemini-3")

    def test_pinecone_key_is_optional(self):
        s = Settings(BEARER_TOKEN="t")
        assert s.PINECONE_API_KEY is None

    def test_cors_origins_parsed(self):
        s = Settings(BEARER_TOKEN="t", CORS_ORIGINS="http://a.com, http://b.com")
        assert s.cors_origin_list == ["http://a.com", "http://b.com"]

    def test_mcp_auth_token_optional(self):
        s = Settings(BEARER_TOKEN="t")
        assert s.MCP_SERVER_AUTH_TOKEN is None

    def test_production_requires_authentication(self):
        with pytest.raises(ValidationError, match="BEARER_TOKEN"):
            Settings(ENVIRONMENT="production", BEARER_TOKEN="")

    def test_production_rejects_private_url_override(self):
        with pytest.raises(ValidationError, match="ALLOW_PRIVATE_URLS"):
            Settings(
                ENVIRONMENT="production",
                BEARER_TOKEN="production-secret",
                ALLOW_PRIVATE_URLS=True,
            )

    def test_qdrant_hnsw_defaults(self):
        s = Settings(BEARER_TOKEN="t")
        assert s.QDRANT_HNSW_M == 16
        assert s.QDRANT_HNSW_EF_CONSTRUCT == 100
        assert s.QDRANT_HNSW_EF_SEARCH == 64
        assert s.QDRANT_HNSW_ON_DISK is False


class TestInMemoryStore:
    def _make_store(self):
        from app.services.vector_stores.inmemory_vector_store import (
            InMemoryVectorStoreService,
        )

        return InMemoryVectorStoreService(embedding_model="text-embedding-3-small")

    def _inject(self, store, doc_id, source, n_chunks):
        from langchain_core.documents import Document

        for i in range(n_chunks):
            doc = Document(
                page_content=f"chunk {i}",
                metadata={"document_id": doc_id, "source": source, "chunk_index": i},
            )
            key = f"{doc_id}-{i}"
            store.vector_store.store[key] = doc

    def test_document_summaries_group_by_id(self):
        store = self._make_store()
        self._inject(store, "doc-1", "report.pdf", 3)
        self._inject(store, "doc-2", "notes.md", 2)

        summaries = store.get_document_summaries()
        by_id = {s["id"]: s for s in summaries}
        assert set(by_id) == {"doc-1", "doc-2"}
        assert by_id["doc-1"]["chunk_count"] == 3
        assert by_id["doc-1"]["file_name"] == "report.pdf"
        assert by_id["doc-1"]["status"] == "ready"

    def test_distinct_metadata_values(self):
        store = self._make_store()
        self._inject(store, "a", "x", 1)
        self._inject(store, "b", "y", 1)
        self._inject(store, "a", "x", 2)
        values = store.get_distinct_metadata_values("document_id")
        assert sorted(values) == ["a", "b"]


class TestVectorStoreFallback:
    def test_remote_failure_falls_back_to_local_store(self, monkeypatch, tmp_path):
        from app.services.vector_stores.vector_store_factory import VectorStoreFactory

        VectorStoreFactory._instances.clear()
        s = Settings(
            BEARER_TOKEN="t",
            DEFAULT_VECTOR_STORE="qdrant",
            QDRANT_URL="https://nonexistent.invalid:6333",
            QDRANT_PATH=str(tmp_path / "local_qdrant"),
        )

        sentinel_local = object()
        calls = []

        def fake_qdrant(settings):
            calls.append("remote")
            raise RuntimeError("No such host is known")

        def fake_local(settings):
            calls.append("local")
            return sentinel_local

        monkeypatch.setattr(VectorStoreFactory, "_create_qdrant_store", staticmethod(fake_qdrant))
        monkeypatch.setattr(VectorStoreFactory, "_create_local_fallback_store", staticmethod(fake_local))

        store = VectorStoreFactory.create_vector_store(s)
        assert store is sentinel_local
        assert calls == ["remote", "local"]

        # Cached on subsequent calls so dead remote host is not retried repeatedly.
        assert VectorStoreFactory.create_vector_store(s) is sentinel_local
        assert calls == ["remote", "local"]
        VectorStoreFactory._instances.clear()

    def test_local_qdrant_failure_falls_back_to_inmemory(self, monkeypatch, tmp_path):
        from app.services.vector_stores import vector_store_factory as vsf

        s = Settings(
            BEARER_TOKEN="t",
            DEFAULT_VECTOR_STORE="qdrant",
            QDRANT_PATH=str(tmp_path / "locked_qdrant"),
        )
        sentinel_mem = object()

        def fail_qdrant(**kwargs):
            raise RuntimeError("storage folder is already accessed")

        monkeypatch.setattr(vsf, "QdrantVectorStoreService", fail_qdrant)
        monkeypatch.setattr(vsf.VectorStoreFactory, "_create_inmemory_store", staticmethod(lambda _s: sentinel_mem))

        assert vsf.VectorStoreFactory._create_local_fallback_store(s) is sentinel_mem


def test_app_main_defers_heavy_ml_imports():
    """Keep Render 512 MiB startup well under budget by avoiding eager ML/OCR imports."""
    import subprocess
    import sys

    probe = (
        "import sys, app.main; "
        "heavy = [m for m in ('torch', 'torchvision', 'torchaudio', 'easyocr', 'cv2', 'scipy', 'skimage', 'fastembed') "
        "if m in sys.modules]; "
        "assert not heavy, f'Eagerly imported heavy modules: {heavy}'"
    )
    proc = subprocess.run(
        [sys.executable, "-c", probe],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr or proc.stdout
