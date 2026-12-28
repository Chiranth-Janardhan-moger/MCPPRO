import errno
import hashlib
import json
import logging
import os
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from app.config.settings import settings

if os.name == "nt":
    import msvcrt
else:
    import fcntl

logger = logging.getLogger(__name__)


class VectorStoreCache:
    """Bounded URL snapshot cache shared by workers on the same local disk."""

    def __init__(self, cache_dir: str = "vector_store_cache"):
        self.cache_dir = Path(cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.metadata_file = self.cache_dir / "cache_metadata.json"

    @contextmanager
    def _directory_lock(self) -> Iterator[None]:
        # Every worker opens its own handle. Closing it, even on process exit,
        # releases the OS lock. Never delete the lock file while workers use it.
        with (self.cache_dir / ".cache.lock").open("a+b") as handle:
            fd = handle.fileno()
            deadline = time.monotonic() + 5
            while True:
                try:
                    if os.name == "nt":
                        handle.seek(0)
                        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                    else:
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except OSError as error:
                    if error.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                        raise
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Timed out waiting for the vector cache lock") from error
                    time.sleep(0.02)
            yield

    def _load_metadata(self) -> dict[str, dict[str, Any]]:
        try:
            data = json.loads(self.metadata_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {key: entry for key, entry in data.items()
                        if isinstance(entry, dict) and isinstance(entry.get("document_url"), str)}
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as error:
            logger.warning("Could not read vector cache metadata: %s", error)
        return {}

    def _save_metadata(self, metadata: dict[str, dict[str, Any]]) -> None:
        temporary_path = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.cache_dir, delete=False) as f:
                temporary_path = Path(f.name)
                json.dump(metadata, f)
            os.replace(temporary_path, self.metadata_file)
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)

    def _get_cache_key(self, document_url: str) -> str:
        return hashlib.sha256(document_url.encode()).hexdigest()[:16]

    def _get_cache_path(self, cache_key: str) -> Path:
        return self.cache_dir / f"{cache_key}.vs"

    def get_cache_path(self, document_url: str) -> str | None:
        path = self._get_cache_path(self._get_cache_key(document_url))
        try:
            return str(path) if time.time() - path.stat().st_mtime < settings.CACHE_TTL_SECONDS else None
        except FileNotFoundError:
            return None

    def has_cached_store(self, document_url: str) -> bool:
        return self.get_cache_path(document_url) is not None

    def _snapshots(self) -> Iterator[tuple[float, Path, int]]:
        for path in self.cache_dir.glob("*.vs"):
            if path.name.startswith("temp_vector_store_"):
                continue
            try:
                stat = path.stat()
            except FileNotFoundError:
                continue
            yield stat.st_mtime, path, stat.st_size

    def _prune(self, metadata: dict[str, dict[str, Any]]) -> None:
        now = time.time()
        kept = set()
        size = 0
        for modified_at, path, file_size in sorted(self._snapshots(), reverse=True):
            if (now - modified_at >= settings.CACHE_TTL_SECONDS
                or len(kept) >= settings.CACHE_MAX_ENTRIES
                or size + file_size > settings.CACHE_MAX_BYTES):
                path.unlink(missing_ok=True)
            else:
                kept.add(path.stem)
                size += file_size
        for key in metadata.keys() - kept:
            metadata.pop(key)

    def cache_vector_store(self, document_url: str, vector_store_path: str) -> bool:
        try:
            if Path(vector_store_path).stat().st_size > settings.CACHE_MAX_BYTES:
                return False
            cache_key = self._get_cache_key(document_url)
            cache_path = self._get_cache_path(cache_key)
            with self._directory_lock():
                metadata = self._load_metadata()
                had_snapshot = cache_path.exists()
                os.replace(vector_store_path, cache_path)
                try:
                    os.utime(cache_path)
                    metadata[cache_key] = {
                        "document_url": document_url,
                        "cache_path": str(cache_path),
                        "created_at": datetime.now(timezone.utc).isoformat(),
                    }
                    self._prune(metadata)
                    self._save_metadata(metadata)
                except OSError:
                    if not had_snapshot:
                        cache_path.unlink(missing_ok=True)
                    raise
                return cache_key in metadata
        except OSError as error:
            logger.warning("Could not publish vector cache snapshot: %s", error)
            return False

    def get_cache_info(self, document_url: str) -> dict[str, Any] | None:
        with self._directory_lock():
            return self._load_metadata().get(self._get_cache_key(document_url)) if self.has_cached_store(document_url) else None

    def clear_cache(self, document_url: str | None = None) -> None:
        with self._directory_lock():
            if document_url is None:
                for _, path, _ in self._snapshots():
                    path.unlink(missing_ok=True)
                self._save_metadata({})
            else:
                key = self._get_cache_key(document_url)
                self._get_cache_path(key).unlink(missing_ok=True)
                metadata = self._load_metadata()
                metadata.pop(key, None)
                self._save_metadata(metadata)

    def _active_metadata(self) -> dict[str, dict[str, Any]]:
        return {key: entry for key, entry in self._load_metadata().items()
                if self.has_cached_store(entry["document_url"])}

    def list_cached_urls(self) -> list[str]:
        with self._directory_lock():
            return [entry["document_url"] for entry in self._active_metadata().values()]

    def get_cache_stats(self) -> dict[str, Any]:
        with self._directory_lock():
            now = time.time()
            files = [size for mtime, _, size in self._snapshots() if now - mtime < settings.CACHE_TTL_SECONDS]
            return {
                "total_entries": len(self._active_metadata()),
                "total_files": len(files),
                "total_size_mb": round(sum(files) / (1024 * 1024), 2),
                "cache_dir": str(self.cache_dir),
            }
