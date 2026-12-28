"""Security-focused API tests: auth enforcement and information leakage."""

from types import SimpleNamespace

import aiohttp
import pytest

from tests.conftest import TEST_TOKEN
from app.tools.url_request_tool import PublicAddressResolver, is_safe_url


class TestAuthenticationEnforcement:
    def test_root_is_public(self, client):
        res = client.get("/")
        assert res.status_code == 200
        body = res.json()
        assert "MCPPro" in body["message"]

    def test_public_health_leaks_nothing(self, client):
        """The unauthenticated /health must not reveal store/provider internals."""
        res = client.get("/health")
        assert res.status_code == 200
        body = res.json()
        assert body == {"status": "healthy"}
        assert "vector_store" not in body
        assert "llm_provider" not in body

    def test_run_requires_auth(self, client):
        res = client.post(
            "/mcppro-agent/run",
            json={"documents": "https://example.com/a.pdf", "questions": ["q?"]},
        )
        assert res.status_code == 401

    def test_run_rejects_bad_token(self, client):
        res = client.post(
            "/mcppro-agent/run",
            headers={"Authorization": "Bearer wrong-token"},
            json={"documents": "https://example.com/a.pdf", "questions": ["q?"]},
        )
        assert res.status_code == 401

    def test_run_rejects_malformed_header(self, client):
        res = client.post(
            "/mcppro-agent/run",
            headers={"Authorization": "Basic abc"},
            json={"documents": "https://example.com/a.pdf", "questions": ["q?"]},
        )
        assert res.status_code == 401

    def test_detailed_health_requires_auth(self, client):
        res = client.get("/mcppro-agent/health")
        assert res.status_code == 401

    def test_documents_list_requires_auth(self, client):
        res = client.get("/documents?user_id=user-1")
        assert res.status_code == 401

    def test_document_upload_requires_auth(self, client):
        res = client.post(
            "/documents/upload",
            files={"file": ("a.txt", b"hello", "text/plain")},
        )
        assert res.status_code == 401


class TestAuthenticatedEndpoints:
    def test_detailed_health_with_token(self, client, auth_headers):
        res = client.get("/mcppro-agent/health", headers=auth_headers)
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "healthy"
        assert body["vector_store"] == "inmemory"

    def test_documents_list_with_token(self, client, auth_headers):
        res = client.get("/documents?user_id=user-1", headers=auth_headers)
        assert res.status_code == 200
        assert isinstance(res.json(), list)

    def test_upload_rejects_disallowed_extension(self, client, auth_headers):
        res = client.post(
            "/documents/upload",
            headers=auth_headers,
            data={"user_id": "user-1"},
            files={"file": ("evil.exe", b"MZ...", "application/octet-stream")},
        )
        assert res.status_code == 400
        assert "Unsupported file type" in res.json()["detail"]

    def test_upload_rejects_empty_file(self, client, auth_headers):
        res = client.post(
            "/documents/upload",
            headers=auth_headers,
            data={"user_id": "user-1"},
            files={"file": ("empty.txt", b"", "text/plain")},
        )
        assert res.status_code == 400

    def test_upload_stops_at_size_limit(self, client, auth_headers, monkeypatch):
        from app.api.v1.endpoints import documents

        monkeypatch.setattr(documents, "MAX_UPLOAD_BYTES", 4)
        res = client.post(
            "/documents/upload",
            headers=auth_headers,
            data={"user_id": "user-1"},
            files={"file": ("large.txt", b"12345", "text/plain")},
        )
        assert res.status_code == 413

    @pytest.mark.parametrize("streamed", [False, True])
    def test_upload_limits_body_before_multipart_parsing(self, client, auth_headers, monkeypatch, streamed):
        from app import main

        monkeypatch.setattr(main, "MAX_UPLOAD_BYTES", 4)
        body = b"x" * (70 * 1024)
        response = client.post(
            "/api/v1/documents/upload",
            headers={
                **auth_headers,
                "Content-Type": "multipart/form-data; boundary=test",
            },
            content=iter([body]) if streamed else body,
        )
        assert response.status_code == 413

    def test_upload_rejects_mismatched_binary_signature(self, client, auth_headers):
        res = client.post(
            "/documents/upload",
            headers=auth_headers,
            data={"user_id": "user-1"},
            files={"file": ("fake.pdf", b"not-a-pdf", "application/pdf")},
        )
        assert res.status_code == 400
        assert "does not match" in res.json()["detail"]

    def test_document_query_requires_tenant_and_bounded_k(self, client, auth_headers):
        missing_tenant = client.post(
            "/documents/query",
            headers=auth_headers,
            json={"query": "policy", "k": 5},
        )
        oversized_k = client.post(
            "/documents/query",
            headers=auth_headers,
            json={"query": "policy", "k": 51, "user_id": "user-1"},
        )
        assert missing_tenant.status_code == 422
        assert oversized_k.status_code == 422

    def test_upload_passes_scope_to_ingestion_and_isolates_document_ids(self, client, auth_headers, monkeypatch):
        from app.api.v1.endpoints import documents

        calls = []

        async def index(**kwargs):
            calls.append(kwargs)
            return {"success": True, "document_id": kwargs["document_id"], "chunks_processed": 1, "vector_store": "test"}

        monkeypatch.setattr(documents, "_get_services", lambda: {"document_processor": SimpleNamespace(process_document_file=index)})
        for user, is_global in [("user-1", False), ("user-2", False), ("user-1", True), ("user-1", False)]:
            response = client.post(
                "/documents/upload",
                headers=auth_headers,
                data={"user_id": user, "is_global": str(is_global).lower()},
                files={"file": ("policy.txt", b"same content", "text/plain")},
            )
            assert response.status_code == 200
            assert calls[-1]["user_id"] == user
            assert calls[-1]["is_global"] is is_global

        assert len({call["document_id"] for call in calls}) == 4
        tracked_id = "00000000-0000-4000-8000-000000000999"
        tracked = client.post(
            "/documents/upload", headers=auth_headers,
            data={"user_id": "user-1", "document_id": tracked_id},
            files={"file": ("policy.txt", b"same content", "text/plain")},
        )
        assert tracked.status_code == 200
        assert tracked.json()["document_id"] == calls[-1]["document_id"] == tracked_id

    def test_document_query_returns_only_owned_or_global_chunks(self, client, auth_headers, monkeypatch):
        from app.api.v1.endpoints import documents

        class Store:
            def similarity_search_with_score(self, _query, k):
                assert k == 20
                return [
                    (SimpleNamespace(page_content="other", metadata={"user_id": "user-2"}), 0.9),
                    (SimpleNamespace(page_content="legacy", metadata={}), 0.8),
                    (SimpleNamespace(page_content="global", metadata={"is_global": True}), 0.7),
                    (SimpleNamespace(page_content="owned", metadata={"user_id": "user-1"}), 0.6),
                ]

        monkeypatch.setattr(documents, "_get_services", lambda: {"vector_store": Store()})
        res = client.post(
            "/documents/query",
            headers=auth_headers,
            json={"query": "policy", "k": 5, "user_id": "user-1"},
        )
        assert res.status_code == 200
        assert [chunk["content"] for chunk in res.json()["chunks"]] == ["global", "owned"]


class TestOutboundUrlSecurity:
    async def test_connector_rejects_non_public_dns_answer(self, monkeypatch):
        async def resolve(*args, **kwargs):
            return [{"host": "10.0.0.5"}]

        monkeypatch.setattr(aiohttp.ThreadedResolver, "resolve", resolve)
        resolver = PublicAddressResolver()
        with pytest.raises(OSError, match="Outbound address"):
            await resolver.resolve("example.com", 443)

    def test_private_and_loopback_targets_are_blocked_by_default(self):
        assert is_safe_url("http://127.0.0.1/admin")[0] is False
        assert is_safe_url("http://10.0.0.5/internal")[0] is False
        assert is_safe_url("http://169.254.169.254/latest/meta-data")[0] is False
        assert is_safe_url("http://224.0.0.1/")[0] is False
        assert is_safe_url("http://192.0.2.1/")[0] is False
        assert is_safe_url("http://[::ffff:127.0.0.1]/")[0] is False

    def test_url_credentials_are_rejected(self):
        safe, reason = is_safe_url("https://user:password@example.com/resource")
        assert safe is False
        assert "Credentials" in reason


async def test_unscoped_mcp_retrieval_never_summarizes_private_chunks(monkeypatch):
    from app.tools.retrieve_context_tool import RetrieveContextTool

    tool = object.__new__(RetrieveContextTool)
    tool.llm_provider = None

    async def search(query, k, document_id):
        return [
            (SimpleNamespace(page_content="private", metadata={"user_id": "other"}), 0.9),
            (SimpleNamespace(page_content="shared", metadata={"is_global": True}), 0.8),
        ]

    monkeypatch.setattr(tool, "_search", search)
    result = await tool.execute(questions=["policy"])
    assert result.success
    assert [chunk["content"] for chunk in result.result["chunks"]] == ["shared"]


async def test_mcp_retrieval_caps_search_work(monkeypatch):
    from unittest.mock import AsyncMock

    from app.tools.retrieve_context_tool import RetrieveContextTool

    tool = RetrieveContextTool(vector_store=object(), llm_provider=object())
    search = AsyncMock()
    monkeypatch.setattr(tool, "_search", search)
    assert not (await tool.execute(questions=["query"] * 9)).success
    assert not (await tool.execute(questions=["x" * 8001])).success
    assert not (await tool.execute(questions=["query"], k=51)).success
    search.assert_not_awaited()


def test_document_delete_is_scoped_idempotent_and_reports_store_failure(client, auth_headers, monkeypatch):
    from app.api.v1.endpoints import documents
    from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService

    document_id = "00000000-0000-4000-8000-000000000123"
    store = InMemoryVectorStoreService()
    store.vector_store.store.update({
        key: {"metadata": {"document_id": document_id, "user_id": user, "is_global": shared}}
        for key, user, shared in [("mine", "alice", False), ("theirs", "bob", False), ("shared", "alice", True)]
    })
    monkeypatch.setattr(documents, "_get_services", lambda: {"vector_store": store})
    url = f"/documents/{document_id}?user_id=alice&is_global=false"
    assert client.delete(url, headers=auth_headers).status_code == 200
    assert set(store.vector_store.store) == {"theirs", "shared"}
    assert client.delete(url, headers=auth_headers).status_code == 200
    monkeypatch.setattr(store, "delete_by_document_id", lambda *args, **kwargs: False)
    assert client.delete(url, headers=auth_headers).status_code == 503


def test_local_qdrant_deletes_by_document_metadata():
    from qdrant_client import QdrantClient, models
    from app.services.vector_stores.qdrant_vector_store import QdrantVectorStoreService

    store = object.__new__(QdrantVectorStoreService)
    store.collection_name = "test-documents"
    with_client = QdrantClient(":memory:")
    try:
        store.client = with_client
        with_client.create_collection(
            store.collection_name, vectors_config=models.VectorParams(size=2, distance=models.Distance.COSINE),
        )
        with_client.upsert(store.collection_name, [
            models.PointStruct(id=i, vector=[1.0, 0.0], payload={
                "metadata": {"document_id": "parent", "user_id": user, "is_global": shared},
            })
            for i, user, shared in [(1, "owner", False), (2, "other", False), (3, "owner", True)]
        ])
        assert store.delete_by_document_id("parent", user_id="owner", is_global=False)
        assert store.delete_by_document_id("parent", user_id="owner", is_global=False)
        remaining, _ = with_client.scroll(store.collection_name)
        assert {point.id for point in remaining} == {2, 3}
    finally:
        with_client.close()


class TestRunValidation:
    def test_run_rejects_empty_questions(self, client, auth_headers):
        res = client.post(
            "/mcppro-agent/run",
            headers=auth_headers,
            json={"documents": "https://example.com/a.pdf", "questions": []},
        )
        assert res.status_code == 422

    def test_run_rejects_oversized_input(self, client, auth_headers):
        res = client.post(
            "/mcppro-agent/run",
            headers=auth_headers,
            json={
                "documents": "https://example.com/a.pdf",
                "questions": ["x" * 9000],
            },
        )
        assert res.status_code == 422
