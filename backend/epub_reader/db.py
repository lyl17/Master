from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT_DIR / "data"
EPUB_ROOT_DIR = DATA_DIR / "epub"
EPUB_ORIGINALS_DIR = EPUB_ROOT_DIR / "originals"
EPUB_AUDIO_DIR = EPUB_ROOT_DIR / "audio"
EPUB_EXPORTS_DIR = EPUB_ROOT_DIR / "exports"
EPUB_DB_PATH = DATA_DIR / "epub_reader.db"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    EPUB_ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)
    EPUB_AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    EPUB_EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(EPUB_DB_PATH), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 8000")
    return conn


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS epub_books (
                id TEXT PRIMARY KEY,
                epub_hash TEXT UNIQUE NOT NULL,
                filename TEXT NOT NULL,
                original_path TEXT NOT NULL,
                title TEXT NOT NULL,
                author TEXT NOT NULL DEFAULT '',
                language TEXT NOT NULL DEFAULT 'en',
                chapter_count INTEGER NOT NULL DEFAULT 0,
                paragraph_count INTEGER NOT NULL DEFAULT 0,
                glossary_count INTEGER NOT NULL DEFAULT 0,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS epub_chapters (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                chapter_index INTEGER NOT NULL,
                title TEXT NOT NULL,
                depth INTEGER NOT NULL DEFAULT 1,
                href TEXT NOT NULL DEFAULT '',
                paragraph_count INTEGER NOT NULL DEFAULT 0,
                word_count INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (book_id) REFERENCES epub_books(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_epub_chapters_book ON epub_chapters(book_id, chapter_index);

            CREATE TABLE IF NOT EXISTS epub_paragraphs (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL,
                para_index INTEGER NOT NULL,
                kind TEXT NOT NULL DEFAULT 'paragraph',
                heading_level INTEGER NOT NULL DEFAULT 0,
                text TEXT NOT NULL,
                text_hash TEXT NOT NULL,
                speakable_default INTEGER NOT NULL DEFAULT 1,
                annotations_json TEXT NOT NULL DEFAULT '[]',
                FOREIGN KEY (book_id) REFERENCES epub_books(id) ON DELETE CASCADE,
                FOREIGN KEY (chapter_id) REFERENCES epub_chapters(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_epub_paragraphs_chapter ON epub_paragraphs(chapter_id, para_index);
            CREATE INDEX IF NOT EXISTS idx_epub_paragraphs_book ON epub_paragraphs(book_id, para_index);

            CREATE TABLE IF NOT EXISTS epub_book_glossary (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                term TEXT NOT NULL,
                term_key TEXT NOT NULL,
                definition TEXT NOT NULL,
                source_chapter_id TEXT NOT NULL DEFAULT '',
                note_id TEXT NOT NULL DEFAULT '',
                FOREIGN KEY (book_id) REFERENCES epub_books(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_epub_glossary_book_key ON epub_book_glossary(book_id, term_key);

            CREATE TABLE IF NOT EXISTS epub_audio_cache (
                cache_key TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL DEFAULT '',
                paragraph_id TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'paragraph',
                epub_hash TEXT NOT NULL,
                text_hash TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                voice TEXT NOT NULL,
                style_hash TEXT NOT NULL,
                wav_path TEXT NOT NULL,
                mp3_path TEXT NOT NULL DEFAULT '',
                duration_sec REAL NOT NULL DEFAULT 0,
                chunk_count INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_epub_audio_para ON epub_audio_cache(book_id, paragraph_id, model, voice, style_hash);

            CREATE TABLE IF NOT EXISTS epub_jobs (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                scope TEXT NOT NULL,
                chapter_id TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL,
                voice TEXT NOT NULL,
                style_prompt TEXT NOT NULL,
                style_hash TEXT NOT NULL,
                include_headings INTEGER NOT NULL DEFAULT 1,
                include_captions INTEGER NOT NULL DEFAULT 0,
                convert_mp3 INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'queued',
                total_items INTEGER NOT NULL DEFAULT 0,
                completed_items INTEGER NOT NULL DEFAULT 0,
                cached_items INTEGER NOT NULL DEFAULT 0,
                failed_items INTEGER NOT NULL DEFAULT 0,
                current_paragraph_id TEXT NOT NULL DEFAULT '',
                errors_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (book_id) REFERENCES epub_books(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_epub_jobs_book ON epub_jobs(book_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS epub_explain_cache (
                cache_key TEXT PRIMARY KEY,
                target_text TEXT NOT NULL,
                target_kind TEXT NOT NULL,
                sentence_hash TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS epub_saved_vocab (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL DEFAULT '',
                book_title TEXT NOT NULL DEFAULT '',
                chapter_title TEXT NOT NULL DEFAULT '',
                term TEXT NOT NULL,
                term_key TEXT NOT NULL,
                target_kind TEXT NOT NULL DEFAULT 'word',
                ipa TEXT NOT NULL DEFAULT '',
                english_def TEXT NOT NULL DEFAULT '',
                chinese_meaning TEXT NOT NULL DEFAULT '',
                context_explanation TEXT NOT NULL DEFAULT '',
                example_en TEXT NOT NULL DEFAULT '',
                example_zh TEXT NOT NULL DEFAULT '',
                source_sentence TEXT NOT NULL DEFAULT '',
                source_type TEXT NOT NULL DEFAULT 'builtin',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_epub_saved_vocab_book_term
                ON epub_saved_vocab(book_id, term_key);
            """
        )
        conn.commit()
    finally:
        conn.close()


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return dict(row)


def parse_json_col(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default
