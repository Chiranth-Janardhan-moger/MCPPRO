"""Measure cold indexing against disk-cache reuse for a loopback document."""

import argparse
import asyncio
from contextlib import redirect_stdout
from hashlib import sha256
import json
from pathlib import Path
import platform
from statistics import median
import sys
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import patch
from uuid import NAMESPACE_URL, uuid5

from aiohttp import web
from langchain_core.messages import AIMessage

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from app.config.settings import settings
from app.embedders.embedding_factory import DeterministicEmbeddings, EmbeddingFactory
from app.services.pipelines.traditional_rag import traditional_rag
from app.services.preprocessors.document_processor import DocumentProcessor
from app.services.retrievers.retrieval_service import RetrievalService
from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService
from app.services.vector_stores.vector_store_cache import VectorStoreCache
from app.tools.url_request_tool import URLRequestTool


DOCUMENT = "The copper export reference code is COP-401.\n\n" + "\n\n".join(
    f"Inventory section {index}. This section describes routine storage inspections, labeling, "
    "scheduling, and forms for warehouse operations. Record each stock count and track it in the register."
    for index in range(600)
)


class CountingEmbeddings(DeterministicEmbeddings):
    embedded = 0

    def embed_documents(self, texts):
        self.embedded += len(texts)
        return super().embed_documents(texts)


class FixtureAnswer:
    def get_langchain_llm(self):
        return self

    async def ainvoke(self, messages):
        return AIMessage(content="COP-401" if "COP-401" in messages[0]["content"] else "not found")


async def measure(directory, pairs):
    downloads = 0

    async def serve_document(_request):
        nonlocal downloads
        downloads += 1
        return web.Response(text=DOCUMENT)

    app = web.Application()
    app.router.add_get('/{sample}.txt', serve_document)
    runner = web.AppRunner(app)
    await runner.setup()
    try:
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        host, port = runner.addresses[0]
        with patch.multiple(settings, ALLOW_PRIVATE_URLS=True, ENABLE_CACHING=True, CACHE_MIN_CHUNKS=1,
                            CACHE_MAX_ENTRIES=2, CACHE_MAX_BYTES=64 * 1024 * 1024, CACHE_TTL_SECONDS=600):
            try:
                results = []
                for sample in range(pairs + 1):
                    url = f"http://{host}:{port}/{sample}.txt"
                    case = {}
                    for phase in ("cold", "warm"):
                        embeddings = CountingEmbeddings(dim=256)
                        with patch.object(EmbeddingFactory, "create_embedding_model", return_value=embeddings):
                            store = InMemoryVectorStoreService()
                        store.cache_manager = VectorStoreCache(str(directory / "snapshots"))
                        processor = DocumentProcessor(store, chunk_size=800, chunk_overlap=120)
                        before = downloads
                        started = perf_counter()
                        answers, metadata, _ = await traditional_rag(
                            document_id=str(uuid5(NAMESPACE_URL, url)), document_url=url,
                            questions=["What is the copper export reference code?"], k=3, vector_store=store,
                            document_processor=processor, retrieval_service=RetrievalService(store, FixtureAnswer()),
                            settings=settings,
                        )
                        case[phase] = {"ms": round((perf_counter() - started) * 1000, 3),
                                       "downloads": downloads - before, "document_embeddings": embeddings.embedded,
                                       "chunks": metadata["chunks_processed"], "cache_hit": metadata["cache_used"]}
                        if answers != ["COP-401"]:
                            raise RuntimeError("Fixture answer was not retrieved")
                    cold, warm = case["cold"], case["warm"]
                    if (not warm["cache_hit"] or warm["downloads"] or warm["document_embeddings"] or
                        cold["cache_hit"] or cold["downloads"] != 1 or cold["document_embeddings"] <= 0 or
                        warm["chunks"] != cold["document_embeddings"]):
                        raise RuntimeError(f"Unexpected cache behavior: {case}")
                    if sample:
                        results.append(case)
                return results
            finally:
                await URLRequestTool.cleanup_session()
    finally:
        await runner.cleanup()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--pairs", type=int, default=8)
    args = parser.parse_args()
    if args.pairs < 1:
        parser.error("--pairs must be positive")
    local_cache = BACKEND / "vector_store_cache"
    local_cache.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=local_cache, prefix="benchmark-") as path:
        with redirect_stdout(sys.stderr), patch("tempfile.tempdir", path):
            results = asyncio.run(measure(Path(path), args.pairs))

    files = ("scripts/benchmark_document_cache.py", "app/services/pipelines/traditional_rag.py",
             "app/services/preprocessors/document_processor.py", "app/services/preprocessors/file_processor.py",
             "app/services/vector_stores/inmemory_vector_store.py", "app/services/vector_stores/vector_store_cache.py",
             "app/services/retrievers/retrieval_service.py", "app/embedders/embedding_factory.py")
    report = json.dumps({"fixture": "same-host HTTP, deterministic embeddings, scripted answer; not live model latency",
                         "platform": platform.platform(), "python": platform.python_version(),
                         "document_sha256": sha256(DOCUMENT.encode()).hexdigest(), "document_bytes": len(DOCUMENT.encode()),
                         "source_sha256": {path: sha256((BACKEND / path).read_bytes()).hexdigest() for path in files},
                         "median_ms": {phase: median(row[phase]["ms"] for row in results) for phase in ("cold", "warm")},
                         "pairs": results}, indent=2) + "\n"
    if args.output:
        args.output.write_text(report, encoding="utf-8")
    else:
        print(report, end="")


if __name__ == "__main__":
    main()
