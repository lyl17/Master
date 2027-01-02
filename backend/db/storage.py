from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT_DIR / "data"
AUDIO_DIR = DATA_DIR / "audio"
CACHE_DIR = DATA_DIR / "cache" / "import"
DB_PATH = DATA_DIR / "studio.db"


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS materials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                transcript TEXT NOT NULL DEFAULT '',
                ref_audio_file TEXT NOT NULL,
                duration REAL NOT NULL DEFAULT 0,
                tags TEXT NOT NULL DEFAULT '',
                ref_words_json TEXT,
                ref_azure_json TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                material_id INTEGER NOT NULL,
                user_audio_file TEXT NOT NULL,
                user_duration REAL NOT NULL DEFAULT 0,
                prosody_json TEXT NOT NULL,
                azure_json TEXT,
                word_alignment_json TEXT,
                top_issues_json TEXT NOT NULL,
                feedback_md TEXT NOT NULL DEFAULT '',
                next_story_md TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS import_assets (
                asset_id TEXT PRIMARY KEY,
                source_url TEXT NOT NULL,
                audio_url_hash TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                audio_file TEXT NOT NULL,
                duration REAL NOT NULL DEFAULT 0,
                subtitle_source TEXT NOT NULL DEFAULT 'none',
                segments_json TEXT NOT NULL DEFAULT '[]',
                last_end_sec REAL NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS saved_import_sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'feed',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS word_dictionary_cache (
                word_key TEXT PRIMARY KEY,
                word TEXT NOT NULL,
                ipa TEXT NOT NULL DEFAULT '',
                pos TEXT NOT NULL DEFAULT '',
                meaning_cn TEXT NOT NULL DEFAULT '',
                tip TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS llm_usage_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                est_cost_usd REAL NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_llm_usage_provider_created ON llm_usage_logs(provider, created_at DESC);

            CREATE TABLE IF NOT EXISTS voice_review_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL,
                material_id INTEGER NOT NULL,
                material_title TEXT NOT NULL DEFAULT '',
                provider TEXT NOT NULL DEFAULT 'openai',
                llm_model TEXT NOT NULL DEFAULT '',
                tts_voice TEXT NOT NULL DEFAULT '',
                audio_url TEXT NOT NULL,
                duration_sec REAL NOT NULL DEFAULT 0,
                headline_zh TEXT NOT NULL DEFAULT '',
                strength_zh TEXT NOT NULL DEFAULT '',
                focus_points_json TEXT NOT NULL DEFAULT '[]',
                skip_note_zh TEXT NOT NULL DEFAULT '',
                spoken_script TEXT NOT NULL DEFAULT '',
                starred INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_voice_review_notes_created ON voice_review_notes(starred DESC, created_at DESC);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_review_notes_unique ON voice_review_notes(session_id, provider, audio_url);

            CREATE TABLE IF NOT EXISTS material_audio_lessons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                material_id INTEGER NOT NULL,
                provider TEXT NOT NULL DEFAULT 'openai',
                llm_model TEXT NOT NULL DEFAULT '',
                tts_model TEXT NOT NULL DEFAULT '',
                tts_voice TEXT NOT NULL DEFAULT '',
                audio_url TEXT NOT NULL,
                duration_sec REAL NOT NULL DEFAULT 0,
                title_zh TEXT NOT NULL DEFAULT '',
                overview_zh TEXT NOT NULL DEFAULT '',
                chapters_json TEXT NOT NULL DEFAULT '[]',
                full_script TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_material_audio_lessons_mat_prov ON material_audio_lessons(material_id, provider);
            """
        )
        # Non-destructive column migrations for existing databases
        mat_cols = {r["name"] for r in conn.execute("PRAGMA table_info(materials)").fetchall()}
        if "ref_words_json" not in mat_cols:
            conn.execute("ALTER TABLE materials ADD COLUMN ref_words_json TEXT")
        if "ref_azure_json" not in mat_cols:
            conn.execute("ALTER TABLE materials ADD COLUMN ref_azure_json TEXT")
        if "ref_guide_json" not in mat_cols:
            conn.execute("ALTER TABLE materials ADD COLUMN ref_guide_json TEXT")
        if "ref_asr_raw_json" not in mat_cols:
            conn.execute("ALTER TABLE materials ADD COLUMN ref_asr_raw_json TEXT")

        sess_cols = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
        if "word_alignment_json" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN word_alignment_json TEXT")
        if "issue_verdicts_json" not in sess_cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN issue_verdicts_json TEXT")

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_sessions_material_created ON sessions(material_id, created_at DESC, id DESC)"
        )
        from backend.db import topics as topics_db

        topics_db.init_topics_tables(conn)
        conn.commit()
    finally:
        conn.close()


# ---- Settings helpers ----

SETTING_ENV_MAP = {
    "gemini_api_key": "GEMINI_API_KEY",
    "gemini_model": "GEMINI_MODEL",
    "openai_api_key": "OPENAI_API_KEY",
    "openai_admin_key": "OPENAI_ADMIN_KEY",
    "openai_base_url": "OPENAI_BASE_URL",
    "openai_model": "OPENAI_MODEL",
    "llm_provider": "LLM_PROVIDER",
    "azure_speech_key": "AZURE_SPEECH_KEY",
    "azure_speech_region": "AZURE_SPEECH_REGION",
    "groq_api_key": "GROQ_API_KEY",
    "groq_model": "GROQ_MODEL",
    "siyuan_url": "SIYUAN_URL",
    "siyuan_token": "SIYUAN_TOKEN",
    "siyuan_notebook_id": "SIYUAN_NOTEBOOK_ID",
    "ytdlp_proxy": "YTDLP_PROXY",
    "ytdlp_cookies_from_browser": "YTDLP_COOKIES_FROM_BROWSER",
    "search_provider": "SEARCH_PROVIDER",
    "tavily_api_key": "TAVILY_API_KEY",
    "brave_api_key": "BRAVE_API_KEY",
    "serper_api_key": "SERPER_API_KEY",
    "tts_provider": "TTS_PROVIDER",
    "tts_voice": "TTS_VOICE",
    "gemini_tts_model": "GEMINI_TTS_MODEL",
    "gemini_tts_voice": "GEMINI_TTS_VOICE",
    "elevenlabs_api_key": "ELEVENLABS_API_KEY",
    "elevenlabs_voice_id": "ELEVENLABS_VOICE_ID",
    "elevenlabs_model_id": "ELEVENLABS_MODEL_ID",
    "coach_auto_play": "COACH_AUTO_PLAY",
    "external_consent_ack": "EXTERNAL_CONSENT_ACK",
    "external_consent_scopes": "EXTERNAL_CONSENT_SCOPES",
}

SETTING_DEFAULTS = {
    "llm_provider": "openai",
    "gemini_model": "gemini-3.5-flash-lite",
    "openai_base_url": "https://api.openai.com/v1",
    "openai_model": "gpt-4o-mini",
    "azure_speech_region": "eastus",
    "groq_model": "whisper-large-v3-turbo",
    "siyuan_url": "http://127.0.0.1:6806",
    "search_provider": "none",
    "tts_provider": "auto",
    "tts_voice": "en-US-AriaNeural",
    "gemini_tts_model": "gemini-3.8-flash-lite-tts",
    "gemini_tts_voice": "Schedar",
    "elevenlabs_voice_id": "21m00Tcm4TlvDq8ikWAM",
    "elevenlabs_model_id": "eleven_flash_v2_5",
    "coach_auto_play": "0",
    "external_consent_ack": "",
    "external_consent_scopes": "",
}


SECRET_SETTING_KEYS = {
    "gemini_api_key",
    "openai_api_key",
    "openai_admin_key",
    "azure_speech_key",
    "elevenlabs_api_key",
    "groq_api_key",
    "siyuan_token",
    "tavily_api_key",
    "brave_api_key",
    "serper_api_key",
}


def is_search_ready(raw: dict[str, str]) -> bool:
    sp = (raw.get("search_provider") or "none").strip().lower()
    if sp == "tavily":
        return bool(raw.get("tavily_api_key"))
    if sp == "brave":
        return bool(raw.get("brave_api_key"))
    if sp == "serper":
        return bool(raw.get("serper_api_key"))
    if sp == "gemini_search":
        return bool(raw.get("gemini_api_key"))
    return False


def get_all_settings() -> dict[str, str]:
    conn = get_conn()
    try:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        stored = {r["key"]: r["value"] for r in rows}
    finally:
        conn.close()

    result: dict[str, str] = {}
    for key, env_name in SETTING_ENV_MAP.items():
        if key in ("external_consent_ack", "external_consent_scopes") and key in stored:
            # P0-3 fix: explicit stored consent/revocation ("0" / "") MUST take precedence over env!
            result[key] = stored[key]
            continue
        val = stored.get(key)
        if val is None or val == "":
            val = os.getenv(env_name, SETTING_DEFAULTS.get(key, ""))
        result[key] = val
    return result


def get_public_settings() -> dict[str, Any]:
    """Return settings with secrets masked so frontend can show configured status safely."""
    raw = get_all_settings()
    masked: dict[str, Any] = {}
    status: dict[str, bool] = {}
    for k, v in raw.items():
        if k in SECRET_SETTING_KEYS:
            status[k] = bool(v)
            masked[k] = (f"{v[:4]}••••{v[-4:]}" if len(v) > 10 else "••••") if v else ""
        else:
            masked[k] = v

    azure_ok = bool(raw.get("azure_speech_key") and raw.get("azure_speech_region"))
    elevenlabs_ok = bool(raw.get("elevenlabs_api_key"))
    gemini_ok = bool(raw.get("gemini_api_key"))
    tts_pref = (raw.get("tts_provider") or "auto").strip().lower()
    if tts_pref == "azure":
        tts_ready_val = azure_ok
    elif tts_pref == "elevenlabs":
        tts_ready_val = elevenlabs_ok
    elif tts_pref == "gemini_tts":
        tts_ready_val = gemini_ok
    else:
        tts_ready_val = bool(azure_ok or elevenlabs_ok or gemini_ok)
    groq_ok = bool(raw.get("groq_api_key"))
    llm_ok = bool(raw.get("gemini_api_key") or raw.get("openai_api_key"))
    search_ok = is_search_ready(raw)

    return {
        "values": masked,
        "configured": {
            "gemini": bool(raw.get("gemini_api_key")),
            "openai": bool(raw.get("openai_api_key")),
            "openai_admin": bool(raw.get("openai_admin_key")),
            "azure": azure_ok,
            "elevenlabs": elevenlabs_ok,
            "groq": groq_ok,
            "siyuan": bool(raw.get("siyuan_url") and raw.get("siyuan_token")),
            "llm_any": llm_ok,
            "search_ready": search_ok,
            "tts_ready": tts_ready_val,
            "asr_ready": groq_ok,
        },
        "secret_set": status,
    }


def save_settings(updates: dict[str, str]) -> dict[str, Any]:
    conn = get_conn()
    try:
        normalized = dict(updates)
        # P0-3 fix: explicitly revoking external_consent_ack='0' MUST also clear external_consent_scopes!
        if str(normalized.get("external_consent_ack", "")).strip() == "0":
            normalized["external_consent_ack"] = "0"
            normalized["external_consent_scopes"] = ""
        for k, v in normalized.items():
            if k not in SETTING_ENV_MAP:
                continue
            # Do not overwrite real secret with masked placeholder
            if k in SECRET_SETTING_KEYS and "••••" in v:
                continue
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (k, v.strip()),
            )
        conn.commit()
    finally:
        conn.close()
    return get_public_settings()


# ---- LLM Usage Tracking ----

def record_llm_usage(
    provider: str,
    model: str,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    est_cost_usd: float = 0.0,
) -> None:
    """Persist real token usage from official API responses without ever failing callers."""
    p_tok = max(0, int(prompt_tokens or 0))
    c_tok = max(0, int(completion_tokens or 0))
    total = p_tok + c_tok
    if total <= 0 and est_cost_usd <= 0:
        return
    try:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO llm_usage_logs (provider, model, prompt_tokens, completion_tokens, total_tokens, est_cost_usd, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    (provider or "openai").strip().lower(),
                    (model or "").strip(),
                    p_tok,
                    c_tok,
                    total,
                    round(max(0.0, float(est_cost_usd or 0.0)), 6),
                    _now_iso(),
                ),
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass


def get_llm_usage_summary(provider: str = "openai") -> dict[str, Any]:
    """Summarize today / current month / all-time token usage and estimated USD cost."""
    prov = (provider or "openai").strip().lower()
    now_local = datetime.now(timezone.utc).astimezone()
    day_prefix = now_local.strftime("%Y-%m-%d")
    month_prefix = now_local.strftime("%Y-%m")

    def _agg(conn: sqlite3.Connection, prefix: str | None = None) -> dict[str, Any]:
        if prefix:
            row = conn.execute(
                """
                SELECT COUNT(*) AS calls,
                       COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
                       COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
                       COALESCE(SUM(total_tokens), 0) AS total_tokens,
                       COALESCE(SUM(est_cost_usd), 0.0) AS est_cost_usd
                FROM llm_usage_logs
                WHERE provider = ? AND created_at LIKE ?
                """,
                (prov, f"{prefix}%"),
            ).fetchone()
        else:
            row = conn.execute(
                """
                SELECT COUNT(*) AS calls,
                       COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
                       COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
                       COALESCE(SUM(total_tokens), 0) AS total_tokens,
                       COALESCE(SUM(est_cost_usd), 0.0) AS est_cost_usd
                FROM llm_usage_logs
                WHERE provider = ?
                """,
                (prov,),
            ).fetchone()
        return {
            "calls": int(row["calls"]) if row else 0,
            "prompt_tokens": int(row["prompt_tokens"]) if row else 0,
            "completion_tokens": int(row["completion_tokens"]) if row else 0,
            "total_tokens": int(row["total_tokens"]) if row else 0,
            "est_cost_usd": round(float(row["est_cost_usd"] or 0.0), 4) if row else 0.0,
        }

    conn = get_conn()
    try:
        today = _agg(conn, day_prefix)
        month = _agg(conn, month_prefix)
        all_time = _agg(conn, None)
        model_rows = conn.execute(
            """
            SELECT model,
                   COUNT(*) AS calls,
                   COALESCE(SUM(total_tokens), 0) AS total_tokens,
                   COALESCE(SUM(est_cost_usd), 0.0) AS est_cost_usd
            FROM llm_usage_logs
            WHERE provider = ? AND created_at LIKE ?
            GROUP BY model
            ORDER BY total_tokens DESC
            LIMIT 6
            """,
            (prov, f"{month_prefix}%"),
        ).fetchall()
    finally:
        conn.close()

    return {
        "provider": prov,
        "today_date": day_prefix,
        "month": month_prefix,
        "today": today,
        "this_month": month,
        "all_time": all_time,
        "by_model_month": [
            {
                "model": r["model"],
                "calls": int(r["calls"]),
                "total_tokens": int(r["total_tokens"]),
                "est_cost_usd": round(float(r["est_cost_usd"] or 0.0), 4),
            }
            for r in model_rows
        ],
    }


# ---- Materials CRUD ----

def create_material_in_conn(
    conn: sqlite3.Connection,
    title: str,
    transcript: str,
    ref_audio_file: str,
    duration: float,
    tags: str = "",
) -> dict[str, Any]:
    now = _now_iso()
    cur = conn.execute(
        """
        INSERT INTO materials (title, transcript, ref_audio_file, duration, tags, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (title, transcript, ref_audio_file, duration, tags, now),
    )
    row = conn.execute("SELECT * FROM materials WHERE id=?", (cur.lastrowid,)).fetchone()
    return _material_to_dict(row)


def create_material(title: str, transcript: str, ref_audio_file: str, duration: float, tags: str = "") -> dict[str, Any]:
    conn = get_conn()
    try:
        mat = create_material_in_conn(conn, title, transcript, ref_audio_file, duration, tags)
        conn.commit()
        return mat
    finally:
        conn.close()


def list_materials() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT m.*, COUNT(s.id) AS session_count
            FROM materials m
            LEFT JOIN sessions s ON s.material_id = m.id
            GROUP BY m.id
            ORDER BY m.created_at DESC, m.id DESC
            """
        ).fetchall()
        return [_material_to_dict(r) for r in rows]
    finally:
        conn.close()


def count_sessions_for_material(material_id: int) -> int:
    conn = get_conn()
    try:
        row = conn.execute("SELECT COUNT(*) AS cnt FROM sessions WHERE material_id=?", (material_id,)).fetchone()
        return int(row["cnt"]) if row else 0
    finally:
        conn.close()


def get_material(material_id: int) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
        return _material_to_dict(row) if row else None
    finally:
        conn.close()


def update_material(
    material_id: int,
    title: str | None = None,
    transcript: str | None = None,
    tags: str | None = None,
    ref_audio_file: str | None = None,
    duration: float | None = None,
) -> dict[str, Any] | None:
    existing = get_material(material_id)
    if not existing:
        return None
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE materials SET title=?, transcript=?, tags=?, ref_audio_file=?, duration=? WHERE id=?",
            (
                title if title is not None else existing["title"],
                transcript if transcript is not None else existing["transcript"],
                tags if tags is not None else existing["tags"],
                ref_audio_file if ref_audio_file is not None else existing["ref_audio_file"],
                duration if duration is not None else existing["duration"],
                material_id,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
        return _material_to_dict(row)
    finally:
        conn.close()


def save_material_ref_cache(
    material_id: int,
    ref_words: list[dict[str, Any]] | None,
    ref_azure: dict[str, Any] | None,
    expected_transcript: str | None = None,
) -> dict[str, Any] | None:
    """
    Save reference word cache. If expected_transcript is provided, only write when the
    material's transcript still matches so a slow stale Azure response never overwrites newer edits.
    """
    conn = get_conn()
    try:
        if expected_transcript is not None:
            cur = conn.execute(
                "UPDATE materials SET ref_words_json=?, ref_azure_json=? WHERE id=? AND transcript=?",
                (
                    json.dumps(ref_words, ensure_ascii=False) if ref_words is not None else None,
                    json.dumps(ref_azure, ensure_ascii=False) if ref_azure is not None else None,
                    material_id,
                    expected_transcript,
                ),
            )
            if cur.rowcount == 0:
                row = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
                return _material_to_dict(row) if row else None
        else:
            conn.execute(
                "UPDATE materials SET ref_words_json=?, ref_azure_json=? WHERE id=?",
                (
                    json.dumps(ref_words, ensure_ascii=False) if ref_words is not None else None,
                    json.dumps(ref_azure, ensure_ascii=False) if ref_azure is not None else None,
                    material_id,
                ),
            )
        conn.commit()
        row = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
        return _material_to_dict(row) if row else None
    finally:
        conn.close()


def delete_material(material_id: int) -> bool:
    conn = get_conn()
    try:
        mat = conn.execute("SELECT ref_audio_file FROM materials WHERE id=?", (material_id,)).fetchone()
        if not mat:
            return False
        sess_rows = conn.execute("SELECT user_audio_file FROM sessions WHERE material_id=?", (material_id,)).fetchall()
        ref_file = mat["ref_audio_file"]
        conn.execute("DELETE FROM sessions WHERE material_id=?", (material_id,))
        conn.execute("DELETE FROM materials WHERE id=?", (material_id,))
        # Only unlink ref_audio_file if NO other forked material still references it
        still_used = conn.execute(
            "SELECT COUNT(*) AS cnt FROM materials WHERE ref_audio_file=?",
            (ref_file,),
        ).fetchone()["cnt"]
        conn.commit()

        files_to_remove = [r["user_audio_file"] for r in sess_rows]
        if still_used == 0:
            files_to_remove.append(ref_file)
        for fname in files_to_remove:
            p = AUDIO_DIR / fname
            if p.exists():
                p.unlink(missing_ok=True)
        return True
    finally:
        conn.close()


def save_material_guide(material_id: int, guide: dict[str, Any] | None) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE materials SET ref_guide_json=? WHERE id=?",
            (json.dumps(guide, ensure_ascii=False) if guide is not None else None, material_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
        return _material_to_dict(row) if row else None
    finally:
        conn.close()


def save_material_asr_raw(material_id: int, asr_raw: dict[str, Any] | None) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE materials SET ref_asr_raw_json=? WHERE id=?",
            (json.dumps(asr_raw, ensure_ascii=False) if asr_raw is not None else None, material_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
        return _material_to_dict(row) if row else None
    finally:
        conn.close()


def _material_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["ref_audio_url"] = f"/api/audio/{d['ref_audio_file']}"
    ref_words_raw = d.pop("ref_words_json", None)
    ref_azure_raw = d.pop("ref_azure_json", None)
    ref_guide_raw = d.pop("ref_guide_json", None)
    ref_asr_raw = d.pop("ref_asr_raw_json", None)
    d["ref_words"] = json.loads(ref_words_raw) if ref_words_raw else None
    d["ref_azure"] = json.loads(ref_azure_raw) if ref_azure_raw else None
    d["ref_guide"] = json.loads(ref_guide_raw) if ref_guide_raw else None
    d["ref_asr_raw"] = json.loads(ref_asr_raw) if ref_asr_raw else None
    d["ref_prosody_cached"] = bool(d["ref_words"])
    d["has_guide"] = bool(d["ref_guide"])
    return d


# ---- Sessions CRUD ----

def create_session_in_conn(
    conn: sqlite3.Connection,
    material_id: int,
    user_audio_file: str,
    user_duration: float,
    prosody: dict[str, Any],
    azure: dict[str, Any] | None,
    top_issues: list[dict[str, Any]],
    word_alignment: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    now = _now_iso()
    cur = conn.execute(
        """
        INSERT INTO sessions (
            material_id, user_audio_file, user_duration,
            prosody_json, azure_json, word_alignment_json, top_issues_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            material_id,
            user_audio_file,
            user_duration,
            json.dumps(prosody, ensure_ascii=False),
            json.dumps(azure, ensure_ascii=False) if azure is not None else None,
            json.dumps(word_alignment, ensure_ascii=False) if word_alignment is not None else None,
            json.dumps(top_issues, ensure_ascii=False),
            now,
        ),
    )
    row = conn.execute(
        """
        SELECT s.*, m.title AS material_title, m.transcript AS material_transcript,
               m.ref_audio_file AS ref_audio_file, m.duration AS ref_duration,
               m.ref_azure_json AS ref_azure_json
        FROM sessions s
        JOIN materials m ON m.id = s.material_id
        WHERE s.id=?
        """,
        (int(cur.lastrowid),),
    ).fetchone()
    return _session_to_dict(row)


def create_session(
    material_id: int,
    user_audio_file: str,
    user_duration: float,
    prosody: dict[str, Any],
    azure: dict[str, Any] | None,
    top_issues: list[dict[str, Any]],
    word_alignment: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    conn = get_conn()
    try:
        sess = create_session_in_conn(
            conn,
            material_id,
            user_audio_file,
            user_duration,
            prosody,
            azure,
            top_issues,
            word_alignment,
        )
        conn.commit()
        return sess
    finally:
        conn.close()


def get_session(session_id: int) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        row = conn.execute(
            """
            SELECT s.*, m.title AS material_title, m.transcript AS material_transcript,
                   m.ref_audio_file AS ref_audio_file, m.duration AS ref_duration,
                   m.ref_azure_json AS ref_azure_json
            FROM sessions s
            JOIN materials m ON m.id = s.material_id
            WHERE s.id=?
            """,
            (session_id,),
        ).fetchone()
        return _session_to_dict(row) if row else None
    finally:
        conn.close()


def list_sessions(material_id: int | None = None, limit: int = 50) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        if material_id is not None:
            rows = conn.execute(
                """
                SELECT s.*, m.title AS material_title, m.transcript AS material_transcript,
                       m.ref_audio_file AS ref_audio_file, m.duration AS ref_duration,
                       m.ref_azure_json AS ref_azure_json
                FROM sessions s
                JOIN materials m ON m.id = s.material_id
                WHERE s.material_id=?
                ORDER BY s.created_at DESC, s.id DESC
                LIMIT ?
                """,
                (material_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT s.*, m.title AS material_title, m.transcript AS material_transcript,
                       m.ref_audio_file AS ref_audio_file, m.duration AS ref_duration,
                       m.ref_azure_json AS ref_azure_json
                FROM sessions s
                JOIN materials m ON m.id = s.material_id
                ORDER BY s.created_at DESC, s.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [_session_to_dict(r) for r in rows]
    finally:
        conn.close()


def update_session_text(
    session_id: int,
    feedback_md: str | None = None,
    next_story_md: str | None = None,
    notes: str | None = None,
) -> dict[str, Any] | None:
    existing = get_session(session_id)
    if not existing:
        return None
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE sessions SET feedback_md=?, next_story_md=?, notes=? WHERE id=?",
            (
                feedback_md if feedback_md is not None else existing["feedback_md"],
                next_story_md if next_story_md is not None else existing["next_story_md"],
                notes if notes is not None else existing["notes"],
                session_id,
            ),
        )
        conn.commit()
        return get_session(session_id)
    finally:
        conn.close()


def update_session_analysis(
    session_id: int,
    prosody: dict[str, Any],
    azure: dict[str, Any] | None,
    top_issues: list[dict[str, Any]],
    word_alignment: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Refresh computed acoustic/ranking fields while preserving notes, feedback, stories, and verdicts."""
    existing = get_session(session_id)
    if not existing:
        return None
    conn = get_conn()
    try:
        conn.execute(
            """
            UPDATE sessions
            SET prosody_json=?, azure_json=?, top_issues_json=?, word_alignment_json=?
            WHERE id=?
            """,
            (
                json.dumps(prosody, ensure_ascii=False),
                json.dumps(azure, ensure_ascii=False) if azure is not None else None,
                json.dumps(top_issues, ensure_ascii=False),
                json.dumps(word_alignment or [], ensure_ascii=False),
                session_id,
            ),
        )
        conn.commit()
        return get_session(session_id)
    finally:
        conn.close()


def delete_session(session_id: int) -> bool:
    conn = get_conn()
    try:
        row = conn.execute("SELECT user_audio_file FROM sessions WHERE id=?", (session_id,)).fetchone()
        if not row:
            return False
        conn.execute("DELETE FROM sessions WHERE id=?", (session_id,))
        conn.commit()
        p = AUDIO_DIR / row["user_audio_file"]
        if p.exists():
            p.unlink(missing_ok=True)
        return True
    finally:
        conn.close()


def update_session_verdict(session_id: int, issue_id: str, verdict: str | None) -> dict[str, Any] | None:
    """Atomically read-modify-write user verdict inside BEGIN IMMEDIATE so concurrent clicks never clobber."""
    conn = get_conn()
    try:
        conn.isolation_level = None
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT issue_verdicts_json FROM sessions WHERE id=?", (session_id,)).fetchone()
        if not row:
            conn.execute("ROLLBACK")
            return None
        verdicts: dict[str, str] = json.loads(row["issue_verdicts_json"]) if row["issue_verdicts_json"] else {}
        if verdict in ("improved", "retry", "false_positive"):
            verdicts[issue_id] = verdict
        else:
            verdicts.pop(issue_id, None)
        conn.execute(
            "UPDATE sessions SET issue_verdicts_json=? WHERE id=?",
            (json.dumps(verdicts, ensure_ascii=False), session_id),
        )
        conn.execute("COMMIT")
        return get_session(session_id)
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        conn.close()


def get_frequent_mistakes(limit: int = 12) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute("SELECT top_issues_json, issue_verdicts_json FROM sessions ORDER BY created_at DESC LIMIT 40").fetchall()
    finally:
        conn.close()

    counter: dict[str, dict[str, Any]] = {}
    for r in rows:
        try:
            issues = json.loads(r["top_issues_json"])
            verdicts = json.loads(r["issue_verdicts_json"]) if r["issue_verdicts_json"] else {}
        except Exception:
            continue
        for item in issues:
            # Count only focus issues (legacy rows without is_focus default to True)
            if not item.get("is_focus", True):
                continue
            # Exclude user-confirmed false positives from mistake stats
            if verdicts.get(item.get("id", "")) == "false_positive":
                continue
            key = item.get("word") or item.get("title") or ""
            if not key:
                continue
            if key not in counter:
                counter[key] = {
                    "label": key,
                    "category": item.get("category", "prosody"),
                    "source": item.get("source", "prosody"),
                    "count": 0,
                    "sample_detail": item.get("detail", ""),
                }
            counter[key]["count"] += 1

    ranked = sorted(counter.values(), key=lambda x: x["count"], reverse=True)
    return ranked[:limit]


def get_phoneme_habit_stats(limit: int = 16) -> dict[str, Any]:
    """
    Aggregate cross-session fossilized pronunciation habits instead of raw word counts:
      - habits: stop + consonant extra schwa occurrences across sessions/days
      - phoneme_vectors: (target_ipa -> actual_ipa) recurring offset vectors
      - recurring_words: low-scoring words with distinct practice days
    Excludes user-confirmed false_positive verdicts.
    """
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT top_issues_json, issue_verdicts_json, created_at FROM sessions ORDER BY created_at DESC LIMIT 80"
        ).fetchall()
    finally:
        conn.close()

    ep_total_occ = 0
    ep_sessions = 0
    ep_days: set[str] = set()
    ep_examples: list[str] = []

    vectors: dict[tuple[str, str], dict[str, Any]] = {}
    words_agg: dict[str, dict[str, Any]] = {}

    for r in rows:
        day = (r["created_at"] or "")[:10]
        try:
            issues = json.loads(r["top_issues_json"]) if r["top_issues_json"] else []
            verdicts = json.loads(r["issue_verdicts_json"]) if r["issue_verdicts_json"] else {}
        except Exception:
            continue

        session_had_ep = False
        for item in issues:
            if verdicts.get(item.get("id", "")) == "false_positive":
                continue
            cat = item.get("category") or ""
            word = (item.get("word") or "").strip().lower()

            if cat == "epenthesis_stop":
                occs = item.get("occurrences") or []
                if occs:
                    ep_total_occ += len(occs)
                    session_had_ep = True
                    if day:
                        ep_days.add(day)
                    for o in occs:
                        ph = o.get("phrase") or ""
                        if ph and ph not in ep_examples and len(ep_examples) < 8:
                            ep_examples.append(ph)
            elif cat == "phoneme_micro":
                dev = item.get("phoneme_deviation") or {}
                tgt = (dev.get("target") or "").strip()
                act = (dev.get("actual") or "").strip()
                if tgt:
                    key = (tgt, act)
                    entry = vectors.setdefault(
                        key,
                        {
                            "target_ipa": tgt,
                            "actual_ipa": act or None,
                            "count": 0,
                            "days": set(),
                            "words": [],
                            "scores": [],
                        },
                    )
                    entry["count"] += 1
                    if day:
                        entry["days"].add(day)
                    if word and word not in entry["words"] and len(entry["words"]) < 6:
                        entry["words"].append(word)
                    sc = dev.get("score")
                    if sc is not None:
                        entry["scores"].append(float(sc))
            elif cat in ("pronunciation", "pronunciation_severe") and word:
                if item.get("is_reduction_hint"):
                    continue
                entry = words_agg.setdefault(
                    word,
                    {
                        "word": word,
                        "count": 0,
                        "days": set(),
                        "scores": [],
                    },
                )
                entry["count"] += 1
                if day:
                    entry["days"].add(day)
                sc = item.get("accuracy_score")
                if sc is not None:
                    entry["scores"].append(float(sc))

        if session_had_ep:
            ep_sessions += 1

    habits: list[dict[str, Any]] = []
    if ep_total_occ > 0:
        habits.append(
            {
                "kind": "epenthesis",
                "label": "未失去爆破 / 爆破后多余插音",
                "count": ep_total_occ,
                "sessions": ep_sessions,
                "distinct_days": len(ep_days),
                "examples": ep_examples,
                "fossilized": ep_total_occ >= 2 or len(ep_days) >= 2,
                "tip": "词尾 /t d p b k g/ 紧跟辅音时停住口型不爆破，避免带出多余 /ə/。",
            }
        )

    phoneme_vectors: list[dict[str, Any]] = []
    for entry in vectors.values():
        avg_sc = round(sum(entry["scores"]) / len(entry["scores"]), 1) if entry["scores"] else None
        distinct_days = len(entry["days"])
        phoneme_vectors.append(
            {
                "target_ipa": entry["target_ipa"],
                "actual_ipa": entry["actual_ipa"],
                "vector": f"/{entry['target_ipa']}/ → /{entry['actual_ipa']}/"
                if entry["actual_ipa"]
                else f"/{entry['target_ipa']}/ 偏低",
                "count": entry["count"],
                "distinct_days": distinct_days,
                "words": entry["words"],
                "avg_score": avg_sc,
                "fossilized": entry["count"] >= 2 or distinct_days >= 2,
            }
        )
    phoneme_vectors.sort(key=lambda x: (1 if x["actual_ipa"] else 0, x["distinct_days"], x["count"]), reverse=True)

    recurring_words: list[dict[str, Any]] = []
    for entry in words_agg.values():
        avg_sc = round(sum(entry["scores"]) / len(entry["scores"]), 1) if entry["scores"] else None
        distinct_days = len(entry["days"])
        recurring_words.append(
            {
                "word": entry["word"],
                "count": entry["count"],
                "distinct_days": distinct_days,
                "avg_score": avg_sc,
                "fossilized": entry["count"] >= 2 or distinct_days >= 2,
            }
        )
    recurring_words.sort(key=lambda x: (x["distinct_days"], x["count"], -(x["avg_score"] or 100)), reverse=True)

    return {
        "habits": habits,
        "phoneme_vectors": phoneme_vectors[:limit],
        "recurring_words": recurring_words[:limit],
    }


def upsert_import_asset(
    asset_id: str,
    source_url: str,
    audio_url_hash: str,
    title: str,
    audio_file: str,
    duration: float,
    subtitle_source: str,
    segments: list[dict[str, Any]],
) -> dict[str, Any]:
    now = _now_iso()
    conn = get_conn()
    try:
        existing = conn.execute(
            "SELECT * FROM import_assets WHERE audio_url_hash=?",
            (audio_url_hash,),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE import_assets
                SET title=?, duration=?, subtitle_source=?, segments_json=?, updated_at=?
                WHERE audio_url_hash=?
                """,
                (
                    title or existing["title"],
                    duration or existing["duration"],
                    subtitle_source if subtitle_source != "none" else existing["subtitle_source"],
                    json.dumps(segments, ensure_ascii=False) if segments else existing["segments_json"],
                    now,
                    audio_url_hash,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM import_assets WHERE audio_url_hash=?", (audio_url_hash,)).fetchone()
        else:
            conn.execute(
                """
                INSERT INTO import_assets (
                    asset_id, source_url, audio_url_hash, title, audio_file,
                    duration, subtitle_source, segments_json, last_end_sec, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    asset_id,
                    source_url,
                    audio_url_hash,
                    title,
                    audio_file,
                    duration,
                    subtitle_source,
                    json.dumps(segments, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM import_assets WHERE asset_id=?", (asset_id,)).fetchone()
        return _import_asset_to_dict(row)
    finally:
        conn.close()


def get_import_asset(asset_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM import_assets WHERE asset_id=?", (asset_id,)).fetchone()
        return _import_asset_to_dict(row) if row else None
    finally:
        conn.close()


def update_import_asset_progress(asset_id: str, last_end_sec: float) -> None:
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE import_assets SET last_end_sec=?, updated_at=? WHERE asset_id=?",
            (round(max(0.0, last_end_sec), 2), _now_iso(), asset_id),
        )
        conn.commit()
    finally:
        conn.close()


def merge_import_asset_segments(
    asset_id: str,
    new_segments: list[dict[str, Any]],
    window_start: float,
    window_end: float,
    subtitle_source: str = "groq_window",
) -> dict[str, Any] | None:
    """Incrementally merge newly transcribed timestamped sentences into import_assets."""
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM import_assets WHERE asset_id=?", (asset_id,)).fetchone()
        if not row:
            return None
        existing = json.loads(row["segments_json"]) if row["segments_json"] else []
        kept: list[dict[str, Any]] = []
        for seg in existing:
            s = float(seg.get("start", 0.0))
            e = float(seg.get("end", s))
            mid = 0.5 * (s + e)
            # Replace segments inside the freshly transcribed window to prevent duplicates
            if mid < window_start - 0.05 or mid > window_end + 0.05:
                kept.append(seg)
        merged = kept + new_segments
        merged.sort(key=lambda x: (float(x.get("start", 0.0)), float(x.get("end", 0.0))))

        next_source = row["subtitle_source"]
        if not next_source or next_source == "none":
            next_source = subtitle_source

        conn.execute(
            "UPDATE import_assets SET segments_json=?, subtitle_source=?, updated_at=? WHERE asset_id=?",
            (json.dumps(merged, ensure_ascii=False), next_source, _now_iso(), asset_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM import_assets WHERE asset_id=?", (asset_id,)).fetchone()
        return _import_asset_to_dict(updated) if updated else None
    finally:
        conn.close()


def list_import_assets(limit: int = 15) -> list[dict[str, Any]]:
    """List recent cached import assets whose audio files still exist on disk."""
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM import_assets ORDER BY updated_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
    finally:
        conn.close()

    items: list[dict[str, Any]] = []
    for row in rows:
        p = CACHE_DIR / Path(row["audio_file"]).name
        if not p.exists():
            continue
        segs = json.loads(row["segments_json"]) if row["segments_json"] else []
        items.append(
            {
                "asset_id": row["asset_id"],
                "source_url": row["source_url"],
                "title": row["title"],
                "duration": row["duration"],
                "subtitle_source": row["subtitle_source"],
                "segments_count": len(segs),
                "last_end_sec": row["last_end_sec"],
                "updated_at": row["updated_at"],
            }
        )
    return items


def list_saved_import_sources() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT id, url, title, kind, created_at, updated_at FROM saved_import_sources ORDER BY updated_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def upsert_saved_import_source(url: str, title: str, kind: str = "feed") -> dict[str, Any]:
    now = _now_iso()
    clean_url = url.strip()
    clean_title = (title or "").strip() or clean_url
    clean_kind = kind if kind in ("feed", "asset") else "feed"
    conn = get_conn()
    try:
        existing = conn.execute(
            "SELECT id FROM saved_import_sources WHERE url=?",
            (clean_url,),
        ).fetchone()
        if existing:
            conn.execute(
                "UPDATE saved_import_sources SET title=?, kind=?, updated_at=? WHERE id=?",
                (clean_title, clean_kind, now, existing["id"]),
            )
            conn.commit()
            row = conn.execute(
                "SELECT id, url, title, kind, created_at, updated_at FROM saved_import_sources WHERE id=?",
                (existing["id"],),
            ).fetchone()
        else:
            cur = conn.execute(
                "INSERT INTO saved_import_sources (url, title, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (clean_url, clean_title, clean_kind, now, now),
            )
            conn.commit()
            row = conn.execute(
                "SELECT id, url, title, kind, created_at, updated_at FROM saved_import_sources WHERE id=?",
                (cur.lastrowid,),
            ).fetchone()
        return dict(row)
    finally:
        conn.close()


def delete_saved_import_source(source_id: int) -> bool:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM saved_import_sources WHERE id=?", (source_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def get_cached_word_dict(word_key: str) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT word_key, word, ipa, pos, meaning_cn, tip, updated_at FROM word_dictionary_cache WHERE word_key=?",
            (word_key.lower().strip(),),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def save_cached_word_dict(
    word_key: str,
    word: str,
    ipa: str,
    pos: str,
    meaning_cn: str,
    tip: str = "",
) -> dict[str, Any]:
    now = _now_iso()
    k = word_key.lower().strip()
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO word_dictionary_cache (word_key, word, ipa, pos, meaning_cn, tip, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(word_key) DO UPDATE SET
                ipa=excluded.ipa,
                pos=excluded.pos,
                meaning_cn=excluded.meaning_cn,
                tip=excluded.tip,
                updated_at=excluded.updated_at
            """,
            (k, word, ipa, pos, meaning_cn, tip, now),
        )
        conn.commit()
        return {
            "word_key": k,
            "word": word,
            "ipa": ipa,
            "pos": pos,
            "meaning_cn": meaning_cn,
            "tip": tip,
            "updated_at": now,
        }
    finally:
        conn.close()


def _import_asset_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "asset_id": row["asset_id"],
        "source_url": row["source_url"],
        "title": row["title"],
        "audio_file": row["audio_file"],
        "audio_url": f"/api/import/audio/{row['asset_id']}",
        "duration": row["duration"],
        "subtitle_source": row["subtitle_source"],
        "segments": json.loads(row["segments_json"]) if row["segments_json"] else [],
        "last_end_sec": row["last_end_sec"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _session_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    from backend.core.ipa_dict import enrich_azure_words_with_ipa

    keys = row.keys()
    verdicts_raw = row["issue_verdicts_json"] if "issue_verdicts_json" in keys else None
    azure_data = json.loads(row["azure_json"]) if row["azure_json"] else None
    ref_azure_data = (
        json.loads(row["ref_azure_json"])
        if ("ref_azure_json" in keys and row["ref_azure_json"])
        else None
    )
    word_alignment = json.loads(row["word_alignment_json"]) if row["word_alignment_json"] else []
    azure_data = enrich_azure_words_with_ipa(azure_data, ref_azure=ref_azure_data, word_alignment=word_alignment)

    return {
        "id": row["id"],
        "material_id": row["material_id"],
        "material_title": row["material_title"],
        "material_transcript": row["material_transcript"],
        "ref_audio_url": f"/api/audio/{row['ref_audio_file']}",
        "ref_duration": row["ref_duration"],
        "user_audio_url": f"/api/audio/{row['user_audio_file']}",
        "user_duration": row["user_duration"],
        "prosody": json.loads(row["prosody_json"]),
        "azure": azure_data,
        "word_alignment": word_alignment,
        "top_issues": json.loads(row["top_issues_json"]),
        "issue_verdicts": json.loads(verdicts_raw) if verdicts_raw else {},
        "feedback_md": row["feedback_md"],
        "next_story_md": row["next_story_md"],
        "notes": row["notes"],
        "created_at": row["created_at"],
    }


def _voice_review_note_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "session_id": row["session_id"],
        "material_id": row["material_id"],
        "material_title": row["material_title"],
        "provider": row["provider"],
        "llm_model": row["llm_model"],
        "tts_voice": row["tts_voice"],
        "audio_url": row["audio_url"],
        "duration_sec": row["duration_sec"],
        "headline_zh": row["headline_zh"],
        "strength_zh": row["strength_zh"],
        "focus_points": json.loads(row["focus_points_json"]) if row["focus_points_json"] else [],
        "skip_note_zh": row["skip_note_zh"],
        "spoken_script": row["spoken_script"],
        "starred": bool(row["starred"]),
        "created_at": row["created_at"],
    }


def upsert_voice_review_note(
    *,
    session_id: int,
    material_id: int,
    material_title: str,
    provider: str,
    llm_model: str,
    tts_voice: str,
    audio_url: str,
    duration_sec: float,
    headline_zh: str,
    strength_zh: str,
    focus_points: list[dict[str, Any]],
    skip_note_zh: str,
    spoken_script: str,
) -> dict[str, Any]:
    conn = get_conn()
    now = _now_iso()
    try:
        conn.execute(
            """
            INSERT INTO voice_review_notes (
                session_id, material_id, material_title, provider, llm_model, tts_voice,
                audio_url, duration_sec, headline_zh, strength_zh, focus_points_json,
                skip_note_zh, spoken_script, starred, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            ON CONFLICT(session_id, provider, audio_url) DO UPDATE SET
                material_title=excluded.material_title,
                llm_model=excluded.llm_model,
                tts_voice=excluded.tts_voice,
                duration_sec=excluded.duration_sec,
                headline_zh=excluded.headline_zh,
                strength_zh=excluded.strength_zh,
                focus_points_json=excluded.focus_points_json,
                skip_note_zh=excluded.skip_note_zh,
                spoken_script=excluded.spoken_script
            """,
            (
                int(session_id),
                int(material_id),
                material_title,
                provider,
                llm_model,
                tts_voice,
                audio_url,
                float(duration_sec or 0.0),
                headline_zh,
                strength_zh,
                json.dumps(focus_points or [], ensure_ascii=False),
                skip_note_zh,
                spoken_script,
                now,
            ),
        )
        conn.commit()
        row = conn.execute(
            "SELECT * FROM voice_review_notes WHERE session_id = ? AND provider = ? AND audio_url = ?",
            (int(session_id), provider, audio_url),
        ).fetchone()
        assert row is not None
        return _voice_review_note_to_dict(row)
    finally:
        conn.close()


def list_voice_review_notes(starred_only: bool = False, limit: int = 80) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        if starred_only:
            rows = conn.execute(
                "SELECT * FROM voice_review_notes WHERE starred = 1 ORDER BY created_at DESC LIMIT ?",
                (int(limit),),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM voice_review_notes ORDER BY starred DESC, created_at DESC LIMIT ?",
                (int(limit),),
            ).fetchall()
        return [_voice_review_note_to_dict(r) for r in rows]
    finally:
        conn.close()


def toggle_voice_review_star(note_id: int, starred: bool) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        cur = conn.execute(
            "UPDATE voice_review_notes SET starred = ? WHERE id = ?",
            (1 if starred else 0, int(note_id)),
        )
        conn.commit()
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM voice_review_notes WHERE id = ?", (int(note_id),)).fetchone()
        return _voice_review_note_to_dict(row) if row else None
    finally:
        conn.close()


def delete_voice_review_note(note_id: int) -> bool:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM voice_review_notes WHERE id = ?", (int(note_id),))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def _material_audio_lesson_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "material_id": row["material_id"],
        "provider": row["provider"],
        "llm_model": row["llm_model"],
        "tts_model": row["tts_model"],
        "tts_voice": row["tts_voice"],
        "audio_url": row["audio_url"],
        "duration_sec": row["duration_sec"],
        "title_zh": row["title_zh"],
        "overview_zh": row["overview_zh"],
        "chapters": json.loads(row["chapters_json"]) if row["chapters_json"] else [],
        "full_script": row["full_script"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def upsert_material_audio_lesson(
    *,
    material_id: int,
    provider: str,
    llm_model: str,
    tts_model: str,
    tts_voice: str,
    audio_url: str,
    duration_sec: float,
    title_zh: str,
    overview_zh: str,
    chapters: list[dict[str, Any]],
    full_script: str,
) -> dict[str, Any]:
    conn = get_conn()
    now = _now_iso()
    norm_p = "openai" if provider == "openai" else "gemini"
    try:
        conn.execute(
            """
            INSERT INTO material_audio_lessons (
                material_id, provider, llm_model, tts_model, tts_voice, audio_url,
                duration_sec, title_zh, overview_zh, chapters_json, full_script,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(material_id, provider) DO UPDATE SET
                llm_model=excluded.llm_model,
                tts_model=excluded.tts_model,
                tts_voice=excluded.tts_voice,
                audio_url=excluded.audio_url,
                duration_sec=excluded.duration_sec,
                title_zh=excluded.title_zh,
                overview_zh=excluded.overview_zh,
                chapters_json=excluded.chapters_json,
                full_script=excluded.full_script,
                updated_at=excluded.updated_at
            """,
            (
                int(material_id),
                norm_p,
                llm_model,
                tts_model,
                tts_voice,
                audio_url,
                float(duration_sec or 0.0),
                title_zh,
                overview_zh,
                json.dumps(chapters or [], ensure_ascii=False),
                full_script,
                now,
                now,
            ),
        )
        conn.commit()
        row = conn.execute(
            "SELECT * FROM material_audio_lessons WHERE material_id = ? AND provider = ?",
            (int(material_id), norm_p),
        ).fetchone()
        assert row is not None
        return _material_audio_lesson_to_dict(row)
    finally:
        conn.close()


def get_material_audio_lessons(material_id: int) -> dict[str, dict[str, Any] | None]:
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM material_audio_lessons WHERE material_id = ?",
            (int(material_id),),
        ).fetchall()
    finally:
        conn.close()
    out: dict[str, dict[str, Any] | None] = {"openai": None, "gemini": None}
    for r in rows:
        item = _material_audio_lesson_to_dict(r)
        audio_name = Path(item.get("audio_url") or "").name
        if audio_name and (AUDIO_DIR / audio_name).exists():
            item["ok"] = True
            item["cached"] = True
            out["openai" if item["provider"] == "openai" else "gemini"] = item
    return out


def get_voice_time_machine_data() -> dict[str, Any]:
    """
    Build real before-vs-after voice comparison pairs from local SQLite practice history
    so the learner can literally HEAR their progress across takes/days.
    """
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT s.id, s.material_id, m.title AS material_title, s.user_audio_file,
                   s.user_duration, s.azure_json, s.prosody_json, s.top_issues_json, s.created_at
            FROM sessions s
            JOIN materials m ON m.id = s.material_id
            ORDER BY s.created_at ASC, s.id ASC
            """
        ).fetchall()
    finally:
        conn.close()

    def _pack(r: sqlite3.Row) -> dict[str, Any]:
        az = json.loads(r["azure_json"]) if r["azure_json"] else {}
        pr = (json.loads(r["prosody_json"]) if r["prosody_json"] else {}).get("summary") or {}
        issues = json.loads(r["top_issues_json"]) if r["top_issues_json"] else []
        return {
            "session_id": r["id"],
            "material_id": r["material_id"],
            "material_title": r["material_title"],
            "audio_url": f"/api/audio/{r['user_audio_file']}",
            "duration_sec": round(float(r["user_duration"] or 0.0), 1),
            "accuracy": az.get("accuracy_score") if az.get("enabled") else None,
            "fluency": az.get("fluency_score") if az.get("enabled") else None,
            "prosody": az.get("prosody_score") if az.get("enabled") else None,
            "pitch_range_st": pr.get("user_pitch_range_st"),
            "issues_count": len(issues),
            "created_at": r["created_at"],
        }

    valid = [
        _pack(r)
        for r in rows
        if r["user_audio_file"] and (AUDIO_DIR / Path(r["user_audio_file"]).name).exists()
    ]
    total_takes = len(valid)
    distinct_days = len({v["created_at"][:10] for v in valid if v.get("created_at")})

    if total_takes < 2:
        return {
            "ok": True,
            "ready": False,
            "total_takes": total_takes,
            "distinct_days": distinct_days,
            "pair": None,
            "same_material_pairs": [],
            "highlights_zh": [],
        }

    by_mat: dict[int, list[dict[str, Any]]] = {}
    for v in valid:
        by_mat.setdefault(int(v["material_id"]), []).append(v)

    same_pairs: list[dict[str, Any]] = []
    for mid, items in by_mat.items():
        if len(items) >= 2:
            first, last = items[0], items[-1]
            acc_d = (
                round(float(last["accuracy"]) - float(first["accuracy"]), 1)
                if last["accuracy"] is not None and first["accuracy"] is not None
                else None
            )
            pro_d = (
                round(float(last["prosody"]) - float(first["prosody"]), 1)
                if last["prosody"] is not None and first["prosody"] is not None
                else None
            )
            same_pairs.append(
                {
                    "kind": "same_material",
                    "material_id": mid,
                    "material_title": last["material_title"],
                    "takes_count": len(items),
                    "before": first,
                    "after": last,
                    "delta_accuracy": acc_d,
                    "delta_prosody": pro_d,
                }
            )
    same_pairs.sort(key=lambda p: (p["after"]["created_at"], p["takes_count"]), reverse=True)

    # Primary comparison: prefer most recent same-material multi-take pair, else earliest vs latest overall
    if same_pairs:
        hero = same_pairs[0]
    else:
        first, last = valid[0], valid[-1]
        hero = {
            "kind": "journey_span",
            "material_id": last["material_id"],
            "material_title": f"{first['material_title']} → {last['material_title']}",
            "takes_count": total_takes,
            "before": first,
            "after": last,
            "delta_accuracy": (
                round(float(last["accuracy"]) - float(first["accuracy"]), 1)
                if last["accuracy"] is not None and first["accuracy"] is not None
                else None
            ),
            "delta_prosody": (
                round(float(last["prosody"]) - float(first["prosody"]), 1)
                if last["prosody"] is not None and first["prosody"] is not None
                else None
            ),
        }

    # Recent-5 vs Early-5 trend highlights
    highlights: list[str] = []
    if total_takes >= 4:
        early = [v for v in valid[: min(5, total_takes // 2)] if v["accuracy"] is not None]
        recent = [v for v in valid[-min(5, total_takes // 2) :] if v["accuracy"] is not None]
        if early and recent:
            ea = sum(float(x["accuracy"]) for x in early) / len(early)
            ra = sum(float(x["accuracy"]) for x in recent) / len(recent)
            if ra - ea >= 1.5:
                highlights.append(f"最近平均准确度提升 +{ra - ea:.1f} 分（{ea:.1f} → {ra:.1f}）")
            elif ra >= 90:
                highlights.append(f"最近平均准确度稳定在 {ra:.1f} 分，清晰度底子非常稳")
        ep = [v for v in valid[: min(5, total_takes // 2)] if v["prosody"] is not None]
        rp = [v for v in valid[-min(5, total_takes // 2) :] if v["prosody"] is not None]
        if ep and rp:
            e_p = sum(float(x["prosody"]) for x in ep) / len(ep)
            r_p = sum(float(x["prosody"]) for x in rp) / len(rp)
            if r_p - e_p >= 1.5:
                highlights.append(f"语调韵律分上升 +{r_p - e_p:.1f} 分（{e_p:.1f} → {r_p:.1f}）")
    if not highlights:
        highlights.append(f"已累计完成 {total_takes} 遍开口录音（跨越 {distinct_days} 天），点击下方可直接对比前后原声。")

    return {
        "ok": True,
        "ready": True,
        "total_takes": total_takes,
        "distinct_days": distinct_days,
        "pair": hero,
        "same_material_pairs": same_pairs[:5],
        "highlights_zh": highlights,
    }
