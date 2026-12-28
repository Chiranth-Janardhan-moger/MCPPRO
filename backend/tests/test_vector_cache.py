import json
import multiprocessing
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time

import pytest

from app.config.settings import settings
from app.services.vector_stores.vector_store_cache import VectorStoreCache


@pytest.fixture
def cache_directory():
    test_root = Path(__file__).resolve().parents[1] / "vector_store_cache"
    test_root.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="test-", dir=test_root) as directory:
        yield Path(directory)


def _publish_in_process(directory, url, second_ready, first_read, second_attempt, second_done):
    settings.CACHE_TTL_SECONDS = 60
    settings.CACHE_MAX_ENTRIES = 2
    settings.CACHE_MAX_BYTES = 32
    cache = VectorStoreCache(str(directory))
    source = directory / f"staged-{url}"
    source.write_text(url, encoding="utf-8")

    if url == "first":
        assert second_ready.wait(20), "second writer did not initialize"
        load_metadata = cache._load_metadata

        def hold_first_read():
            metadata = load_metadata()
            cache._load_metadata = load_metadata
            first_read.set()
            assert second_attempt.wait(20), "second writer did not reach the cache"
            # Without serialization the second writer finishes while this snapshot is stale.
            second_done.wait(1)
            return metadata

        cache._load_metadata = hold_first_read
    else:
        second_ready.set()
        assert first_read.wait(20), "first writer did not read metadata"
        second_attempt.set()

    assert cache.cache_vector_store(url, str(source))
    if url == "second":
        second_done.set()


def test_concurrent_processes_preserve_both_cache_entries(cache_directory):
    context = multiprocessing.get_context("spawn")
    events = [context.Event() for _ in range(4)]
    processes = []
    try:
        for url in ("first", "second"):
            process = context.Process(
                target=_publish_in_process, args=(cache_directory, url, *events)
            )
            process.start()
            processes.append(process)
        for process in processes:
            process.join(30)
            assert process.exitcode == 0, f"{process.name} exited with {process.exitcode}"
    finally:
        for process in processes:
            if process.is_alive():
                process.terminate()
                process.join(5)
            process.close()

    cache = VectorStoreCache(str(cache_directory))
    assert set(cache.list_cached_urls()) == {"first", "second"}
    for url in ("first", "second"):
        assert Path(cache.get_cache_path(url)).read_text(encoding="utf-8") == url


def test_snapshot_contains_only_the_requested_document(cache_directory):
    from app.services.vector_stores.inmemory_vector_store import InMemoryVectorStoreService

    store = InMemoryVectorStoreService()
    store.cache_manager = VectorStoreCache(str(cache_directory))
    store.vector_store.store = {
        "a": {"id": "a", "vector": [1.0], "text": "target", "metadata": {"document_id": "a"}},
        "b": {"id": "b", "vector": [0.0], "text": "private", "metadata": {"document_id": "b"}},
    }

    assert not store.save_to_cache("missing", "missing")
    assert store.save_to_cache("target", "a")
    store.vector_store.store.clear()
    assert store.load_from_cache("target", "missing") == 0
    assert not store.vector_store.store
    assert store.load_from_cache("target", "a") == 1
    assert list(store.vector_store.store) == ["a"]


def test_cache_expires_and_prunes_to_limits(cache_directory, monkeypatch):
    monkeypatch.setattr(settings, "CACHE_TTL_SECONDS", 60)
    monkeypatch.setattr(settings, "CACHE_MAX_ENTRIES", 1)
    monkeypatch.setattr(settings, "CACHE_MAX_BYTES", 8)
    cache = VectorStoreCache(str(cache_directory))
    source = cache_directory / "staged"
    source.write_bytes(b"old")
    assert cache.cache_vector_store("old", str(source))
    old_path = cache.get_cache_path("old")
    stale = time.time() - 120
    os.utime(old_path, (stale, stale))
    assert not cache.has_cached_store("old")

    source.write_bytes(b"new")
    assert cache.cache_vector_store("new", str(source))
    assert not os.path.exists(old_path)
    assert cache.list_cached_urls() == ["new"]
    source.write_bytes(b"too large")
    assert not cache.cache_vector_store("oversized", str(source))
    assert cache.list_cached_urls() == ["new"]


def test_interrupted_metadata_publish_preserves_previous_json(cache_directory, monkeypatch):
    cache = VectorStoreCache(str(cache_directory))
    source = cache_directory / "staged"
    source.write_bytes(b"first")
    assert cache.cache_vector_store("first", str(source))
    previous = json.loads(cache.metadata_file.read_text())
    replace = os.replace

    def fail_before_commit(src, dst):
        if dst == cache.metadata_file:
            raise OSError("test interrupted metadata publish")
        return replace(src, dst)

    monkeypatch.setattr(os, "replace", fail_before_commit)
    source.write_bytes(b"second")
    assert not cache.cache_vector_store("second", str(source))
    assert json.loads(cache.metadata_file.read_text()) == previous
