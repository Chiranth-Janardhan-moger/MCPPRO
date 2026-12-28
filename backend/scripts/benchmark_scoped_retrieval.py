"""Measure candidate filtering with deterministic embeddings and no provider calls."""

import argparse
from contextlib import redirect_stdout
from datetime import datetime, timezone
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import platform
from statistics import median, quantiles
import subprocess
import sys
from time import perf_counter
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.embedders.embedding_factory import DeterministicEmbeddings
from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService


def run_case(size, samples):
    with redirect_stdout(sys.stderr), patch(
        "app.services.vector_stores.inmemory_vector_store.EmbeddingFactory.create_embedding_model",
        return_value=DeterministicEmbeddings(dim=256),
    ):
        store = InMemoryVectorStoreService()
    queries = ["remote work allowance", "asset return protocol", "travel approval limit"]
    for idx in range(size):
        topic = queries[idx % len(queries)]
        owned = idx < len(queries)
        store.vector_store.add_texts(
            [f"{topic} {'supplement' if owned else ''}"],
            metadatas=[{"user_id": "reader" if owned else "other", "relevant": topic}],
            ids=[str(idx)],
        )

    def postfilter(query):
        return [(doc, score) for doc, score in store.similarity_search_with_score(query, k=20)
                if doc.metadata["user_id"] == "reader"][:5]

    def prefilter(query):
        return store.similarity_search_with_score(query, k=5, filter={"user_id": "reader"})

    paths = {"postfilter": postfilter, "prefilter": prefilter}
    timings = {name: [] for name in paths}
    hits = dict.fromkeys(paths, 0)
    for query in queries:
        for path in paths.values():
            path(query)

    for index in range(samples):
        query = queries[index % len(queries)]
        order = paths.items() if index % 2 == 0 else reversed(list(paths.items()))
        for name, path in order:
            started = perf_counter()
            results = path(query)
            timings[name].append((perf_counter() - started) * 1000)
            hits[name] += any(doc.metadata["relevant"] == query for doc, _ in results)

    return {
        "chunks": size,
        "unique_queries": len(queries),
        "samples_per_path": samples,
        "paths": {
            name: {
                "median_ms": round(median(values), 3),
                "p95_ms": round(quantiles(values, n=100, method="inclusive")[94], 3),
                "hits_at_5": hits[name],
            }
            for name, values in timings.items()
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", type=int, default=60)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.samples < 2:
        parser.error("--samples must be at least 2")

    repo = Path(__file__).resolve().parents[2]
    git = ["git", "-c", f"safe.directory={repo.as_posix()}", "-C", str(repo)]
    with redirect_stdout(sys.stderr):
        cases = [run_case(size, args.samples) for size in (100, 1000)]
    payload = {
        "benchmark": "scoped-retrieval-fixture-v1",
        "measured_at_utc": datetime.now(timezone.utc).isoformat(),
        "head": subprocess.check_output([*git, "rev-parse", "HEAD"], text=True).strip(),
        "worktree_dirty": bool(subprocess.check_output([*git, "status", "--porcelain"], text=True).strip()),
        "source_sha256": {
            path: sha256((repo / path).read_bytes()).hexdigest()
            for path in (
                "backend/scripts/benchmark_scoped_retrieval.py",
                "backend/app/embedders/embedding_factory.py",
                "backend/app/services/vector_stores/inmemory_vector_store.py",
            )
        },
        "platform": platform.platform(),
        "processor": platform.processor(),
        "python": platform.python_version(),
        "langchain_core": version("langchain-core"),
        "embedding": "MCPPRO deterministic feature hashing, 256 dimensions",
        "cases": cases,
    }
    result = json.dumps(payload, indent=2) + "\n"
    if args.output:
        args.output.write_text(result, encoding="utf-8")
    else:
        sys.stdout.write(result)


if __name__ == "__main__":
    main()
