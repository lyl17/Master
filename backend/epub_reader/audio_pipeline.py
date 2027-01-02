from __future__ import annotations

import hashlib
import io
import json
import re
import shutil
import subprocess
import threading
import time
import uuid
import wave
from pathlib import Path
from typing import Any

from backend.epub_reader import db as epub_db
from backend.epub_reader.providers.tts_provider import (
    DEFAULT_NARRATION_STYLE,
    TTSProvider,
    TTSProviderError,
    get_tts_provider,
    wav_duration_and_rate,
)

# Common abbreviations that should NOT terminate a sentence split
_ABBREV_RE = re.compile(
    r"\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|e\.g|i\.e|Fig|Ch|No|Vol|p|pp|U\.S|U\.K|A\.M|P\.M)\.$",
    re.IGNORECASE,
)


# Bump cache schema version whenever TTS request encoding changes so stale audio is never replayed
AUDIO_CACHE_SCHEMA_VERSION = "v2_speech_meta"


def sha256_str(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def compute_style_hash(style_prompt: str) -> str:
    norm_style = re.sub(r"\s+", " ", (style_prompt or DEFAULT_NARRATION_STYLE)).strip()
    return sha256_str(f"{AUDIO_CACHE_SCHEMA_VERSION}|{norm_style}")


def build_audio_cache_key(
    *,
    epub_hash: str,
    text_hash: str,
    model: str,
    voice: str,
    style_prompt: str,
) -> tuple[str, str]:
    """Return (cache_key, style_hash) uniquely identifying a synthesized audio artifact."""
    style_hash = compute_style_hash(style_prompt)
    raw = f"{AUDIO_CACHE_SCHEMA_VERSION}|{epub_hash}|{text_hash}|{model.strip()}|{voice.strip()}|{style_hash}"
    return sha256_str(raw), style_hash


def split_sentences_preserving_text(text: str) -> list[str]:
    """Split text on sentence boundaries without dropping or rewriting any words."""
    clean = re.sub(r"\s+", " ", (text or "")).strip()
    if not clean:
        return []
    tokens = clean.split(" ")
    sentences: list[str] = []
    buf: list[str] = []
    for tok in tokens:
        buf.append(tok)
        stripped = tok.rstrip('"\')]}”’')
        if stripped.endswith((".", "!", "?")) and not _ABBREV_RE.search(stripped):
            sentences.append(" ".join(buf))
            buf = []
    if buf:
        sentences.append(" ".join(buf))
    return sentences


def chunk_text_for_tts(text: str, max_chars: int = 950) -> list[str]:
    """
    Split a long paragraph into TTS-safe chunks strictly on sentence (or clause/word) boundaries,
    preserving 100% of the verbatim English text.
    """
    clean = re.sub(r"\s+", " ", (text or "")).strip()
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]

    sentences = split_sentences_preserving_text(clean)
    chunks: list[str] = []
    current = ""

    def _push_long_sentence(sent: str) -> None:
        nonlocal current
        if len(sent) <= max_chars:
            if not current:
                current = sent
            elif len(current) + 1 + len(sent) <= max_chars:
                current = f"{current} {sent}"
            else:
                chunks.append(current)
                current = sent
            return

        if current:
            chunks.append(current)
            current = ""

        # Split overly long single sentence on clause delimiters first, then words
        parts = re.split(r"(?<=[;:—–,])\s+", sent)
        sub = ""
        for part in parts:
            if len(part) > max_chars:
                if sub:
                    chunks.append(sub)
                    sub = ""
                wbuf: list[str] = []
                wlen = 0
                for w in part.split(" "):
                    add = len(w) + (1 if wbuf else 0)
                    if wbuf and wlen + add > max_chars:
                        chunks.append(" ".join(wbuf))
                        wbuf = [w]
                        wlen = len(w)
                    else:
                        wbuf.append(w)
                        wlen += add
                if wbuf:
                    chunks.append(" ".join(wbuf))
            elif not sub:
                sub = part
            elif len(sub) + 1 + len(part) <= max_chars:
                sub = f"{sub} {part}"
            else:
                chunks.append(sub)
                sub = part
        if sub:
            chunks.append(sub)

    for s in sentences:
        _push_long_sentence(s)
    if current:
        chunks.append(current)

    return [c.strip() for c in chunks if c.strip()]


def stitch_wav_chunks(
    wav_chunks: list[bytes],
    *,
    intra_pause_ms: int = 260,
    tail_pause_ms: int = 420,
) -> tuple[bytes, float, int]:
    """
    Concatenate one or more WAV byte blobs into a single lossless PCM WAV
    with short natural pauses between sub-chunks and at paragraph end.
    """
    if not wav_chunks:
        raise ValueError("Cannot stitch empty wav_chunks.")

    frames_list: list[bytes] = []
    nchannels = 1
    sampwidth = 2
    framerate = 24000

    for idx, blob in enumerate(wav_chunks):
        with wave.open(io.BytesIO(blob), "rb") as wf:
            if idx == 0:
                nchannels = wf.getnchannels()
                sampwidth = wf.getsampwidth()
                framerate = wf.getframerate()
            frames_list.append(wf.readframes(wf.getnframes()))

    def _silence_bytes(ms: int) -> bytes:
        if ms <= 0:
            return b""
        n_frames = int(framerate * (ms / 1000.0))
        return b"\x00" * (n_frames * nchannels * sampwidth)

    out_buf = io.BytesIO()
    with wave.open(out_buf, "wb") as out_wf:
        out_wf.setnchannels(nchannels)
        out_wf.setsampwidth(sampwidth)
        out_wf.setframerate(framerate)
        for idx, raw_frames in enumerate(frames_list):
            out_wf.writeframes(raw_frames)
            if idx < len(frames_list) - 1 and intra_pause_ms > 0:
                out_wf.writeframes(_silence_bytes(intra_pause_ms))
        if tail_pause_ms > 0:
            out_wf.writeframes(_silence_bytes(tail_pause_ms))

    stitched = out_buf.getvalue()
    dur, rate = wav_duration_and_rate(stitched)
    return stitched, dur, rate


def convert_wav_to_mp3(wav_path: Path, mp3_path: Path, *, speed: float = 1.0) -> Path | None:
    """Optional high-quality VBR MP3 conversion via local ffmpeg, with optional pitch-preserving atempo speed."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not wav_path.exists():
        return None
    safe_speed = max(0.75, min(1.5, float(speed or 1.0)))
    mp3_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_mp3 = mp3_path.with_suffix(".tmp.mp3")
    cmd = [ffmpeg, "-y", "-i", str(wav_path)]
    if abs(safe_speed - 1.0) >= 0.01:
        cmd.extend(["-filter:a", f"atempo={safe_speed:.2f}"])
    cmd.extend(["-codec:a", "libmp3lame", "-q:a", "2", str(tmp_mp3)])
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if res.returncode == 0 and tmp_mp3.exists() and tmp_mp3.stat().st_size > 0:
        tmp_mp3.replace(mp3_path)
        return mp3_path
    tmp_mp3.unlink(missing_ok=True)
    return None


def synthesize_or_get_cached_audio(
    *,
    book_id: str,
    chapter_id: str,
    chapter_index: int,
    paragraph_id: str,
    kind: str,
    epub_hash: str,
    text: str,
    text_hash: str,
    voice: str,
    style_prompt: str,
    model: str,
    convert_mp3: bool = False,
    max_chunk_chars: int = 950,
    max_retries: int = 3,
    retry_backoff_sec: float = 0.8,
    provider: TTSProvider | None = None,
) -> dict[str, Any]:
    """
    Core cached synthesis primitive:
    - Computes deterministic cache key (epub_hash + text_hash + model + voice + style_hash).
    - If cached WAV exists on disk, NEVER re-calls TTS provider (0 duplicate billing).
    - Otherwise splits on sentence boundaries, synthesizes with retries, stitches WAV, writes atomically.
    """
    tts = provider or get_tts_provider()
    cache_key, style_hash = build_audio_cache_key(
        epub_hash=epub_hash,
        text_hash=text_hash,
        model=model,
        voice=voice,
        style_prompt=style_prompt,
    )

    conn = epub_db.get_conn()
    try:
        existing = conn.execute(
            "SELECT * FROM epub_audio_cache WHERE cache_key = ?",
            (cache_key,),
        ).fetchone()
    finally:
        conn.close()

    if existing:
        wav_path = Path(existing["wav_path"])
        if wav_path.exists() and wav_path.stat().st_size > 44:
            mp3_str = str(existing["mp3_path"] or "")
            need_update_meta = (
                existing["kind"] == "preview"
                and kind in ("paragraph", "heading", "caption")
                and (existing["paragraph_id"] != paragraph_id or existing["kind"] != kind)
            )
            if convert_mp3 and (not mp3_str or not Path(mp3_str).exists()):
                mp3_out = convert_wav_to_mp3(wav_path, wav_path.with_suffix(".mp3"))
                if mp3_out:
                    mp3_str = str(mp3_out)
                    need_update_meta = True
            if need_update_meta:
                conn = epub_db.get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE epub_audio_cache
                        SET mp3_path = ?,
                            chapter_id = CASE WHEN kind = 'preview' AND ? != 'preview' THEN ? ELSE chapter_id END,
                            paragraph_id = CASE WHEN kind = 'preview' AND ? != 'preview' THEN ? ELSE paragraph_id END,
                            kind = CASE WHEN kind = 'preview' AND ? != 'preview' THEN ? ELSE kind END
                        WHERE cache_key = ?
                        """,
                        (mp3_str, kind, chapter_id, kind, paragraph_id, kind, kind, cache_key),
                    )
                    conn.commit()
                finally:
                    conn.close()
            return {
                "cache_key": cache_key,
                "cached": True,
                "wav_path": str(wav_path),
                "mp3_path": mp3_str,
                "audio_url": f"/api/epub/audio/{cache_key}",
                "duration_sec": float(existing["duration_sec"] or 0),
                "chunk_count": int(existing["chunk_count"] or 1),
                "provider": existing["provider"],
                "model": existing["model"],
                "voice": existing["voice"],
            }

    chunks = chunk_text_for_tts(text, max_chars=max_chunk_chars)
    wav_parts: list[bytes] = []
    for chunk in chunks:
        attempt = 0
        while True:
            attempt += 1
            try:
                res = tts.synthesize_wav(
                    chunk,
                    voice=voice,
                    style_prompt=style_prompt,
                    model=model,
                )
                wav_parts.append(res.wav_bytes)
                break
            except TTSProviderError as exc:
                if not exc.retryable or attempt >= max_retries:
                    raise
                if retry_backoff_sec > 0:
                    time.sleep(retry_backoff_sec * attempt)
            except Exception as exc:
                if attempt >= max_retries:
                    raise TTSProviderError(str(exc), code="TTS_CHUNK_FAILED", retryable=True) from exc
                if retry_backoff_sec > 0:
                    time.sleep(retry_backoff_sec * attempt)

    tail_ms = 420 if kind in ("paragraph", "heading", "caption") else 120
    stitched_wav, duration_sec, _ = stitch_wav_chunks(
        wav_parts,
        intra_pause_ms=260,
        tail_pause_ms=tail_ms,
    )

    out_dir = epub_db.EPUB_AUDIO_DIR / epub_hash[:12] / f"ch_{chapter_index:03d}"
    out_dir.mkdir(parents=True, exist_ok=True)
    wav_path = out_dir / f"{cache_key[:24]}.wav"
    tmp_wav = wav_path.with_suffix(".tmp.wav")
    tmp_wav.write_bytes(stitched_wav)
    tmp_wav.replace(wav_path)

    mp3_str = ""
    if convert_mp3:
        mp3_out = convert_wav_to_mp3(wav_path, wav_path.with_suffix(".mp3"))
        if mp3_out:
            mp3_str = str(mp3_out)

    now_iso = epub_db.utc_now_iso()
    conn = epub_db.get_conn()
    try:
        conn.execute(
            """
            INSERT INTO epub_audio_cache (
                cache_key, book_id, chapter_id, paragraph_id, kind,
                epub_hash, text_hash, provider, model, voice, style_hash,
                wav_path, mp3_path, duration_sec, chunk_count, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                wav_path = excluded.wav_path,
                mp3_path = excluded.mp3_path,
                duration_sec = excluded.duration_sec,
                chunk_count = excluded.chunk_count,
                created_at = excluded.created_at
            """,
            (
                cache_key,
                book_id,
                chapter_id,
                paragraph_id,
                kind,
                epub_hash,
                text_hash,
                tts.provider_name,
                model,
                voice,
                style_hash,
                str(wav_path),
                mp3_str,
                duration_sec,
                len(chunks),
                now_iso,
            ),
        )
        conn.commit()
    finally:
        conn.close()

    return {
        "cache_key": cache_key,
        "cached": False,
        "wav_path": str(wav_path),
        "mp3_path": mp3_str,
        "audio_url": f"/api/epub/audio/{cache_key}",
        "duration_sec": duration_sec,
        "chunk_count": len(chunks),
        "provider": tts.provider_name,
        "model": model,
        "voice": voice,
    }


def _select_target_paragraphs(
    conn: Any,
    *,
    book_id: str,
    scope: str,
    chapter_id: str,
    include_headings: bool,
    include_captions: bool,
) -> list[dict[str, Any]]:
    allowed_kinds = ["paragraph"]
    if include_headings:
        allowed_kinds.append("heading")
    if include_captions:
        allowed_kinds.append("caption")
    placeholders = ",".join("?" for _ in allowed_kinds)

    if scope == "chapter":
        rows = conn.execute(
            f"""
            SELECT p.*, c.chapter_index
            FROM epub_paragraphs p
            JOIN epub_chapters c ON c.id = p.chapter_id
            WHERE p.book_id = ? AND p.chapter_id = ? AND p.kind IN ({placeholders})
            ORDER BY p.para_index ASC
            """,
            (book_id, chapter_id, *allowed_kinds),
        ).fetchall()
    else:
        rows = conn.execute(
            f"""
            SELECT p.*, c.chapter_index
            FROM epub_paragraphs p
            JOIN epub_chapters c ON c.id = p.chapter_id
            WHERE p.book_id = ? AND p.kind IN ({placeholders})
            ORDER BY c.chapter_index ASC, p.para_index ASC
            """,
            (book_id, *allowed_kinds),
        ).fetchall()
    return [dict(r) for r in rows]


class AudioJobManager:
    """Thread-safe resumable background audio generation manager backed by SQLite."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        conn = epub_db.get_conn()
        try:
            row = conn.execute("SELECT * FROM epub_jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                return None
            return self._serialize_job(dict(row))
        finally:
            conn.close()

    def list_jobs(self, book_id: str) -> list[dict[str, Any]]:
        conn = epub_db.get_conn()
        try:
            rows = conn.execute(
                "SELECT * FROM epub_jobs WHERE book_id = ? ORDER BY created_at DESC LIMIT 20",
                (book_id,),
            ).fetchall()
            return [self._serialize_job(dict(r)) for r in rows]
        finally:
            conn.close()

    def _serialize_job(self, row: dict[str, Any]) -> dict[str, Any]:
        row["include_headings"] = bool(row.get("include_headings"))
        row["include_captions"] = bool(row.get("include_captions"))
        row["convert_mp3"] = bool(row.get("convert_mp3"))
        row["errors"] = epub_db.parse_json_col(row.pop("errors_json", "[]"), [])
        total = max(0, int(row.get("total_items") or 0))
        done = int(row.get("completed_items") or 0)
        row["progress_pct"] = round((done / total) * 100, 1) if total > 0 else 100.0
        return row

    def cancel_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            ev = self._cancel_events.get(job_id)
            if ev:
                ev.set()
        conn = epub_db.get_conn()
        try:
            conn.execute(
                "UPDATE epub_jobs SET status = 'paused', updated_at = ? WHERE id = ? AND status IN ('queued', 'running')",
                (epub_db.utc_now_iso(), job_id),
            )
            conn.commit()
        finally:
            conn.close()
        return self.get_job(job_id)

    def start_job(
        self,
        *,
        book_id: str,
        scope: str,
        chapter_id: str = "",
        voice: str,
        style_prompt: str,
        model: str,
        include_headings: bool = True,
        include_captions: bool = False,
        convert_mp3: bool = False,
        run_sync: bool = False,
        retry_backoff_sec: float = 0.8,
        provider: TTSProvider | None = None,
    ) -> dict[str, Any]:
        tts = provider or get_tts_provider()
        norm_style = re.sub(r"\s+", " ", (style_prompt or DEFAULT_NARRATION_STYLE)).strip()
        style_hash = compute_style_hash(norm_style)

        conn = epub_db.get_conn()
        try:
            book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (book_id,)).fetchone()
            if not book:
                raise ValueError("未找到对应的 EPUB 书籍。")
            targets = _select_target_paragraphs(
                conn,
                book_id=book_id,
                scope=scope,
                chapter_id=chapter_id,
                include_headings=include_headings,
                include_captions=include_captions,
            )
            job_id = f"job_{uuid.uuid4().hex[:10]}"
            now_iso = epub_db.utc_now_iso()
            conn.execute(
                """
                INSERT INTO epub_jobs (
                    id, book_id, scope, chapter_id, model, voice, style_prompt, style_hash,
                    include_headings, include_captions, convert_mp3, status,
                    total_items, completed_items, cached_items, failed_items,
                    current_paragraph_id, errors_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, 0, 0, 0, '', '[]', ?, ?)
                """,
                (
                    job_id,
                    book_id,
                    scope,
                    chapter_id,
                    model,
                    voice,
                    norm_style,
                    style_hash,
                    1 if include_headings else 0,
                    1 if include_captions else 0,
                    1 if convert_mp3 else 0,
                    len(targets),
                    now_iso,
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()

        return self._launch(
            job_id=job_id,
            run_sync=run_sync,
            retry_backoff_sec=retry_backoff_sec,
            provider=tts,
        )

    def resume_job(
        self,
        job_id: str,
        *,
        run_sync: bool = False,
        retry_backoff_sec: float = 0.8,
        provider: TTSProvider | None = None,
    ) -> dict[str, Any]:
        """Resume a paused or partially failed job without re-synthesizing already cached paragraphs."""
        conn = epub_db.get_conn()
        try:
            row = conn.execute("SELECT * FROM epub_jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                raise ValueError("未找到对应的生成任务。")
            if row["status"] == "running":
                return self._serialize_job(dict(row))
            conn.execute(
                "UPDATE epub_jobs SET status = 'queued', errors_json = '[]', failed_items = 0, updated_at = ? WHERE id = ?",
                (epub_db.utc_now_iso(), job_id),
            )
            conn.commit()
        finally:
            conn.close()

        return self._launch(
            job_id=job_id,
            run_sync=run_sync,
            retry_backoff_sec=retry_backoff_sec,
            provider=provider or get_tts_provider(),
        )

    def _launch(
        self,
        *,
        job_id: str,
        run_sync: bool,
        retry_backoff_sec: float,
        provider: TTSProvider,
    ) -> dict[str, Any]:
        cancel_ev = threading.Event()
        with self._lock:
            self._cancel_events[job_id] = cancel_ev

        def _worker() -> None:
            self._run_job_loop(
                job_id=job_id,
                cancel_ev=cancel_ev,
                retry_backoff_sec=retry_backoff_sec,
                provider=provider,
            )

        if run_sync:
            _worker()
            return self.get_job(job_id) or {}

        th = threading.Thread(target=_worker, name=f"epub-tts-{job_id}", daemon=True)
        with self._lock:
            self._threads[job_id] = th
        th.start()
        return self.get_job(job_id) or {}

    def _run_job_loop(
        self,
        *,
        job_id: str,
        cancel_ev: threading.Event,
        retry_backoff_sec: float,
        provider: TTSProvider,
    ) -> None:
        conn = epub_db.get_conn()
        try:
            job = conn.execute("SELECT * FROM epub_jobs WHERE id = ?", (job_id,)).fetchone()
            if not job:
                return
            book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (job["book_id"],)).fetchone()
            if not book:
                return
            targets = _select_target_paragraphs(
                conn,
                book_id=job["book_id"],
                scope=job["scope"],
                chapter_id=job["chapter_id"],
                include_headings=bool(job["include_headings"]),
                include_captions=bool(job["include_captions"]),
            )
            conn.execute(
                "UPDATE epub_jobs SET status = 'running', total_items = ?, updated_at = ? WHERE id = ?",
                (len(targets), epub_db.utc_now_iso(), job_id),
            )
            conn.commit()
            job_d = dict(job)
            epub_hash = str(book["epub_hash"])
        finally:
            conn.close()

        completed = 0
        cached_count = 0
        failed = 0
        errors: list[dict[str, str]] = []
        fatal_stop = False

        for para in targets:
            if cancel_ev.is_set():
                break
            pid = str(para["id"])
            conn = epub_db.get_conn()
            try:
                conn.execute(
                    "UPDATE epub_jobs SET current_paragraph_id = ?, updated_at = ? WHERE id = ?",
                    (pid, epub_db.utc_now_iso(), job_id),
                )
                conn.commit()
            finally:
                conn.close()

            try:
                res = synthesize_or_get_cached_audio(
                    book_id=job_d["book_id"],
                    chapter_id=str(para["chapter_id"]),
                    chapter_index=int(para["chapter_index"]),
                    paragraph_id=pid,
                    kind=str(para["kind"]),
                    epub_hash=epub_hash,
                    text=str(para["text"]),
                    text_hash=str(para["text_hash"]),
                    voice=job_d["voice"],
                    style_prompt=job_d["style_prompt"],
                    model=job_d["model"],
                    convert_mp3=bool(job_d["convert_mp3"]),
                    retry_backoff_sec=retry_backoff_sec,
                    provider=provider,
                )
                completed += 1
                if res.get("cached"):
                    cached_count += 1
            except TTSProviderError as exc:
                failed += 1
                errors.append({"paragraph_id": pid, "code": exc.code, "message": str(exc)})
                if exc.code in ("GEMINI_API_KEY_MISSING", "GEMINI_TTS_MODEL_UNAVAILABLE"):
                    fatal_stop = True
            except Exception as exc:
                failed += 1
                errors.append({"paragraph_id": pid, "code": "TTS_ERROR", "message": str(exc)[:220]})

            conn = epub_db.get_conn()
            try:
                conn.execute(
                    """
                    UPDATE epub_jobs
                    SET completed_items = ?, cached_items = ?, failed_items = ?,
                        errors_json = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (completed, cached_count, failed, json.dumps(errors[-50:], ensure_ascii=False), epub_db.utc_now_iso(), job_id),
                )
                conn.commit()
            finally:
                conn.close()

            if fatal_stop:
                break

        if cancel_ev.is_set():
            final_status = "paused"
        elif failed > 0:
            final_status = "failed"
        else:
            final_status = "completed"

        conn = epub_db.get_conn()
        try:
            conn.execute(
                """
                UPDATE epub_jobs
                SET status = ?, current_paragraph_id = '', updated_at = ?
                WHERE id = ?
                """,
                (final_status, epub_db.utc_now_iso(), job_id),
            )
            conn.commit()
        finally:
            conn.close()


JOB_MANAGER = AudioJobManager()
