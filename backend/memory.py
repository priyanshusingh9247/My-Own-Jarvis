"""Local Hybrid RAG (BM25 + Dense Vector + Reciprocal Rank Fusion) and Long-Term Episodic Memory."""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import math
import os
import re
import sqlite3
import time
from collections import Counter
from pathlib import Path
from typing import Any

import httpx
import numpy as np

from backend.config import ROOT_DIR
from backend.security import ensure_secure_dir, is_safe_index_file, validate_index_path

DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "jarvis_memory.db"
TOKEN_RE = re.compile(r"[a-zA-Z0-9_\u0900-\u097F]{2,}")
VECTOR_DIM = 256
SUPPORTED_EXTS = {".md", ".txt", ".py", ".js", ".ts", ".json", ".toml", ".html", ".css", ".csv"}


def _tokenize(text: str) -> list[str]:
    return TOKEN_RE.findall(text.lower())


def _hash_embedding(text: str, dim: int = VECTOR_DIM) -> list[float]:
    """Deterministic fast char-trigram + word subword normalized projection embedding (works 100% offline)."""
    vec = np.zeros(dim, dtype=np.float32)
    tokens = _tokenize(text)
    if not tokens:
        return vec.tolist()
    for tok in tokens:
        h = int.from_bytes(hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest(), "little")
        idx = h % dim
        sign = 1.0 if ((h >> 8) & 1) else -1.0
        vec[idx] += sign * 1.4
        padded = f"^{tok}$"
        for i in range(len(padded) - 2):
            tri = padded[i : i + 3]
            th = int.from_bytes(hashlib.blake2b(tri.encode("utf-8"), digest_size=8).digest(), "little")
            vec[th % dim] += (1.0 if ((th >> 8) & 1) else -1.0) * 0.6
    norm = float(np.linalg.norm(vec))
    if norm > 1e-8:
        vec /= norm
    return vec.astype(float).tolist()


def _cosine(a: list[float], b: list[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    va = np.asarray(a, dtype=np.float32)
    vb = np.asarray(b, dtype=np.float32)
    denom = float(np.linalg.norm(va) * np.linalg.norm(vb))
    return float(np.dot(va, vb) / denom) if denom > 1e-8 else 0.0


class HybridMemoryEngine:
    """SQLite-backed Episodic Memory and Hybrid RAG index with BM25 + Cosine + RRF."""

    def __init__(self, db_path: Path = DB_PATH, ollama_host: str = "http://127.0.0.1:11434") -> None:
        self.db_path = db_path
        self.ollama_host = ollama_host
        self.embedding_model: str | None = None
        if self.db_path.parent == DATA_DIR:
            ensure_secure_dir(self.db_path.parent, 0o700)
        else:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()
        try:
            os.chmod(self.db_path, 0o600)
        except OSError:
            pass

    @contextmanager
    def _connect(self) -> Any:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS episodes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL,
                    text TEXT NOT NULL,
                    tags TEXT NOT NULL DEFAULT '',
                    embedding_json TEXT NOT NULL,
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS doc_chunks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    embedding_json TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.commit()

    async def detect_ollama_embedder(self) -> str | None:
        """Check if a local neural embedding model is installed in Ollama."""
        try:
            async with httpx.AsyncClient(timeout=2.0) as client:
                r = await client.get(f"{self.ollama_host}/api/tags")
                if r.status_code != 200:
                    return None
                names = [m.get("name", "") for m in r.json().get("models", [])]
                for candidate in ("nomic-embed-text", "mxbai-embed-large", "all-minilm", "bge-m3"):
                    for name in names:
                        if candidate in name:
                            self.embedding_model = name
                            return name
        except Exception:
            pass
        return None

    async def embed(self, text: str) -> tuple[list[float], str]:
        """Compute embedding using Ollama neural embedder if available, otherwise local subword hash."""
        if self.embedding_model:
            try:
                async with httpx.AsyncClient(timeout=6.0) as client:
                    r = await client.post(
                        f"{self.ollama_host}/api/embeddings",
                        json={"model": self.embedding_model, "prompt": text},
                    )
                    if r.status_code == 200:
                        emb = r.json().get("embedding")
                        if isinstance(emb, list) and emb:
                            return emb, self.embedding_model
            except Exception:
                pass
        return _hash_embedding(text), "subword-hash-256d"

    async def remember(self, text: str, kind: str = "fact", tags: str = "") -> dict[str, Any]:
        clean = text.strip()
        if not clean:
            return {"ok": False, "error": "Empty memory text"}
        emb, backend = await self.embed(clean)
        now = time.time()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO episodes (kind, text, tags, embedding_json, created_at) VALUES (?, ?, ?, ?, ?)",
                (kind, clean, tags, json.dumps(emb), now),
            )
            conn.commit()
            row_id = cur.lastrowid
        return {"ok": True, "id": row_id, "kind": kind, "text": clean, "backend": backend}

    def delete_episode(self, episode_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM episodes WHERE id = ?", (episode_id,))
            conn.commit()
            return cur.rowcount > 0

    def list_episodes(self, limit: int = 30) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, kind, text, tags, created_at FROM episodes ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def _bm25_scores(self, query_tokens: list[str], docs_tokens: list[list[str]]) -> list[float]:
        n_docs = len(docs_tokens)
        if n_docs == 0 or not query_tokens:
            return [0.0] * n_docs
        avgdl = sum(len(d) for d in docs_tokens) / max(1, n_docs)
        df: Counter[str] = Counter()
        for dt in docs_tokens:
            for term in set(dt):
                df[term] += 1

        k1 = 1.5
        b = 0.75
        scores: list[float] = []
        for dt in docs_tokens:
            tf = Counter(dt)
            dl = len(dt)
            s = 0.0
            for q in query_tokens:
                if q not in tf:
                    continue
                idf = math.log((n_docs - df[q] + 0.5) / (df[q] + 0.5) + 1.0)
                freq = tf[q]
                s += idf * (freq * (k1 + 1.0)) / (freq + k1 * (1.0 - b + b * dl / max(1.0, avgdl)))
            scores.append(s)
        return scores

    def _hybrid_rank(self, query: str, q_emb: list[float], records: list[dict[str, Any]], top_k: int) -> list[dict[str, Any]]:
        if not records:
            return []
        q_tokens = _tokenize(query)
        docs_tokens = [_tokenize(r["text"]) for r in records]
        bm25 = self._bm25_scores(q_tokens, docs_tokens)
        cos = [_cosine(q_emb, json.loads(r["embedding_json"])) if len(q_emb) == len(json.loads(r["embedding_json"])) else _cosine(_hash_embedding(query), _hash_embedding(r["text"])) for r in records]

        bm25_order = sorted(range(len(records)), key=lambda i: bm25[i], reverse=True)
        cos_order = sorted(range(len(records)), key=lambda i: cos[i], reverse=True)

        bm25_rank = {idx: rank + 1 for rank, idx in enumerate(bm25_order)}
        cos_rank = {idx: rank + 1 for rank, idx in enumerate(cos_order)}

        scored: list[dict[str, Any]] = []
        rrf_k = 60.0
        for idx, rec in enumerate(records):
            if bm25[idx] <= 0.0 and cos[idx] < 0.08:
                continue
            rrf = (1.0 / (rrf_k + bm25_rank[idx])) + (1.0 / (rrf_k + cos_rank[idx]))
            # Bonus weighting for exact lexical + cosine alignment
            fused = rrf * 30.0 + 0.45 * max(0.0, cos[idx]) + 0.15 * min(1.0, bm25[idx] / 4.0)
            scored.append(
                {
                    "id": rec["id"],
                    "source": rec.get("source", rec.get("kind", "memory")),
                    "text": rec["text"],
                    "bm25": round(bm25[idx], 3),
                    "cosine": round(cos[idx], 3),
                    "score": round(fused, 4),
                }
            )
        scored.sort(key=lambda item: item["score"], reverse=True)
        return scored[:top_k]

    async def index_path(self, target_path: str, chunk_chars: int = 700, overlap: int = 120) -> dict[str, Any]:
        """Chunk and index files or directories into local Hybrid RAG within strict boundary guards."""
        ok_path, p, err_reason = validate_index_path(target_path)
        if not ok_path or p is None:
            return {"ok": False, "error": err_reason}

        files: list[Path] = []
        if p.is_file():
            if is_safe_index_file(p, p.parent):
                files = [p]
            else:
                return {"ok": False, "error": "File is restricted from indexing"}
        else:
            for item in p.rglob("*"):
                if (
                    item.is_file()
                    and item.suffix.lower() in SUPPORTED_EXTS
                    and not any(skip in item.parts for skip in (".venv", "node_modules", ".git", "__pycache__", "vendor", "data"))
                    and is_safe_index_file(item, p)
                ):
                    files.append(item)
                if len(files) >= 120:
                    break

        chunks_added = 0
        now = time.time()
        with self._connect() as conn:
            for fp in files:
                try:
                    raw = fp.read_text(encoding="utf-8", errors="ignore")
                except Exception:
                    continue
                if not raw.strip():
                    continue
                rel = str(fp)
                conn.execute("DELETE FROM doc_chunks WHERE source = ?", (rel,))
                step = max(120, chunk_chars - overlap)
                idx = 0
                for start in range(0, min(len(raw), 60000), step):
                    snippet = raw[start : start + chunk_chars].strip()
                    if len(snippet) < 40:
                        continue
                    emb, _ = await self.embed(snippet)
                    conn.execute(
                        "INSERT INTO doc_chunks (source, chunk_index, text, embedding_json, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (rel, idx, snippet, json.dumps(emb), now),
                    )
                    idx += 1
                    chunks_added += 1
            conn.commit()
        return {"ok": True, "files_indexed": len(files), "chunks_added": chunks_added}

    async def search(self, query: str, top_k: int = 5, scope: str = "all") -> dict[str, Any]:
        q_emb, backend = await self.embed(query)
        episodes: list[dict[str, Any]] = []
        docs: list[dict[str, Any]] = []
        with self._connect() as conn:
            if scope in ("all", "episodes"):
                episodes = [dict(r) for r in conn.execute("SELECT id, kind, text, embedding_json FROM episodes").fetchall()]
            if scope in ("all", "docs"):
                docs = [dict(r) for r in conn.execute("SELECT id, source, text, embedding_json FROM doc_chunks").fetchall()]

        ep_hits = self._hybrid_rank(query, q_emb, episodes, top_k)
        doc_hits = self._hybrid_rank(query, q_emb, docs, top_k)
        combined = sorted(ep_hits + doc_hits, key=lambda x: x["score"], reverse=True)[:top_k]
        return {"query": query, "backend": backend, "results": combined, "episodes": ep_hits, "docs": doc_hits}

    def stats(self) -> dict[str, Any]:
        with self._connect() as conn:
            ep_count = conn.execute("SELECT COUNT(*) FROM episodes").fetchone()[0]
            chunk_count = conn.execute("SELECT COUNT(*) FROM doc_chunks").fetchone()[0]
            sources = conn.execute("SELECT COUNT(DISTINCT source) FROM doc_chunks").fetchone()[0]
        return {
            "episodes": int(ep_count),
            "doc_chunks": int(chunk_count),
            "indexed_files": int(sources),
            "embedding_backend": self.embedding_model or "subword-hash-256d",
            "db_path": str(self.db_path),
        }
