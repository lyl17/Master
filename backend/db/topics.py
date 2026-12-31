from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.db import storage


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def init_topics_tables(conn: sqlite3.Connection) -> None:
    """Incremental, idempotent migration for Master V2 tables. Never mutates V1 tables."""
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS topic_units (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            topic_key TEXT NOT NULL,
            skill TEXT NOT NULL,
            stage TEXT NOT NULL CHECK(stage IN
                ('draft','reading','chat','review','drill','transfer','done')),
            revision INTEGER NOT NULL DEFAULT 1,
            snapshot_json TEXT NOT NULL,
            archived_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS topic_recent ON topic_units(archived_at, updated_at);

        CREATE TABLE IF NOT EXISTS expression_bank (
            id TEXT PRIMARY KEY,
            pattern_key TEXT NOT NULL UNIQUE,
            pattern TEXT NOT NULL,
            meaning_zh TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('word','chunk','sentence')),
            state TEXT NOT NULL CHECK(state IN ('saved','active','paused','mastered')),
            added_at TEXT NOT NULL,
            next_due_at TEXT,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS expr_due ON expression_bank(state, next_due_at);

        CREATE TABLE IF NOT EXISTS expression_events (
            event_id TEXT PRIMARY KEY,
            expression_id TEXT NOT NULL REFERENCES expression_bank(id) ON DELETE CASCADE,
            unit_id TEXT NOT NULL REFERENCES topic_units(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK(kind IN
                ('source','opportunity','exposure','use','transfer','dismiss')),
            turn_id TEXT,
            evidence_key TEXT NOT NULL UNIQUE,
            verdict TEXT,
            payload_json TEXT NOT NULL,
            occurred_at TEXT NOT NULL,
            local_day TEXT NOT NULL,
            invalidated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS expr_history ON expression_events(expression_id, local_day);
        CREATE INDEX IF NOT EXISTS unit_events ON expression_events(unit_id, kind);

        CREATE TABLE IF NOT EXISTS topic_idempotency (
            idem_key TEXT PRIMARY KEY,
            route TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            status_code INTEGER NOT NULL,
            response_json TEXT NOT NULL,
            entity_id TEXT,
            state TEXT NOT NULL DEFAULT 'done',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS topic_discovery_cache (
            candidate_id TEXT PRIMARY KEY,
            query_hash TEXT NOT NULL,
            local_day TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_discovery_query ON topic_discovery_cache(query_hash, local_day);

        CREATE TABLE IF NOT EXISTS topic_audio_assets (
            audio_id TEXT PRIMARY KEY,
            unit_id TEXT NOT NULL REFERENCES topic_units(id) ON DELETE CASCADE,
            filename TEXT NOT NULL,
            purpose TEXT NOT NULL,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            cleared_at TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_topic_audio_unit ON topic_audio_assets(unit_id);

        CREATE TABLE IF NOT EXISTS topic_compare_attempts (
            attempt_id TEXT PRIMARY KEY,
            unit_id TEXT NOT NULL,
            drill_id TEXT NOT NULL,
            material_id INTEGER NOT NULL DEFAULT 0,
            context_fp TEXT NOT NULL DEFAULT '',
            session_id INTEGER,
            status TEXT NOT NULL DEFAULT 'done',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weakness_patterns (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL CHECK(category IN
                ('article','prep','collocation','tense_number','question_form','skeleton','other')),
            pattern_key TEXT NOT NULL UNIQUE,
            label_zh TEXT NOT NULL,
            example_wrong TEXT NOT NULL DEFAULT '',
            example_fix TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','stabilized','paused')),
            occurrences INTEGER NOT NULL DEFAULT 1,
            clean_streak_days INTEGER NOT NULL DEFAULT 0,
            target_clean_days INTEGER NOT NULL DEFAULT 3,
            next_due_at TEXT,
            last_seen_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_weakness_due ON weakness_patterns(state, next_due_at);

        CREATE TABLE IF NOT EXISTS weakness_events (
            event_id TEXT PRIMARY KEY,
            weakness_id TEXT NOT NULL REFERENCES weakness_patterns(id) ON DELETE CASCADE,
            unit_id TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('error','clean_pass','trigger')),
            evidence_key TEXT NOT NULL UNIQUE,
            quote TEXT NOT NULL DEFAULT '',
            fix TEXT NOT NULL DEFAULT '',
            local_day TEXT NOT NULL,
            occurred_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_weakness_events_wid ON weakness_events(weakness_id, local_day);

        CREATE TABLE IF NOT EXISTS reading_vocab (
            id TEXT PRIMARY KEY,
            word TEXT NOT NULL,
            word_key TEXT NOT NULL,
            ipa TEXT NOT NULL DEFAULT '',
            pos TEXT NOT NULL DEFAULT '',
            simple_en TEXT NOT NULL DEFAULT '',
            example_en TEXT NOT NULL DEFAULT '',
            zh TEXT NOT NULL DEFAULT '',
            sid TEXT NOT NULL DEFAULT '',
            context_sentence TEXT NOT NULL DEFAULT '',
            unit_id TEXT NOT NULL DEFAULT '',
            source_title TEXT NOT NULL DEFAULT '',
            source_publisher TEXT NOT NULL DEFAULT '',
            source_url TEXT NOT NULL DEFAULT '',
            added_day TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'to_learn' CHECK(status IN ('to_learn','mastered')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(unit_id, word_key, sid)
        );
        CREATE INDEX IF NOT EXISTS idx_reading_vocab_day ON reading_vocab(status, added_day DESC);
        CREATE INDEX IF NOT EXISTS idx_reading_vocab_unit ON reading_vocab(unit_id);

        CREATE TABLE IF NOT EXISTS spoken_block_stats (
            block_id TEXT PRIMARY KEY,
            is_favorite INTEGER NOT NULL DEFAULT 0,
            used_count INTEGER NOT NULL DEFAULT 0,
            used_days_json TEXT NOT NULL DEFAULT '[]',
            assisted_count INTEGER NOT NULL DEFAULT 0,
            independent_count INTEGER NOT NULL DEFAULT 0,
            voice_days_json TEXT NOT NULL DEFAULT '[]',
            independent_topics_json TEXT NOT NULL DEFAULT '[]',
            last_used_at TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS personal_spoken_blocks (
            id TEXT PRIMARY KEY,
            phrase TEXT NOT NULL,
            meaning_zh TEXT NOT NULL DEFAULT '',
            example_en TEXT NOT NULL DEFAULT '',
            source_note TEXT NOT NULL DEFAULT '',
            move TEXT NOT NULL DEFAULT 'custom',
            created_at TEXT NOT NULL
        );
        """
    )
    # Non-destructive column migrations for V2.8 spoken_block_stats & reading_vocab
    sb_cols = {r["name"] for r in conn.execute("PRAGMA table_info(spoken_block_stats)").fetchall()}
    if "assisted_count" not in sb_cols:
        conn.execute("ALTER TABLE spoken_block_stats ADD COLUMN assisted_count INTEGER NOT NULL DEFAULT 0")
    if "independent_count" not in sb_cols:
        conn.execute("ALTER TABLE spoken_block_stats ADD COLUMN independent_count INTEGER NOT NULL DEFAULT 0")
    if "voice_days_json" not in sb_cols:
        conn.execute("ALTER TABLE spoken_block_stats ADD COLUMN voice_days_json TEXT NOT NULL DEFAULT '[]'")
    if "independent_topics_json" not in sb_cols:
        conn.execute("ALTER TABLE spoken_block_stats ADD COLUMN independent_topics_json TEXT NOT NULL DEFAULT '[]'")
    if "voice_topics_json" not in sb_cols:
        conn.execute("ALTER TABLE spoken_block_stats ADD COLUMN voice_topics_json TEXT NOT NULL DEFAULT '[]'")

    rv_cols = {r["name"] for r in conn.execute("PRAGMA table_info(reading_vocab)").fetchall()}
    if "want_speak" not in rv_cols:
        conn.execute("ALTER TABLE reading_vocab ADD COLUMN want_speak INTEGER NOT NULL DEFAULT 0")
    if "recalled_count" not in rv_cols:
        conn.execute("ALTER TABLE reading_vocab ADD COLUMN recalled_count INTEGER NOT NULL DEFAULT 0")
    if "last_recalled_at" not in rv_cols:
        conn.execute("ALTER TABLE reading_vocab ADD COLUMN last_recalled_at TEXT")
    # Non-destructive incremental column migrations for existing V2 tables
    idem_cols = {r["name"] for r in conn.execute("PRAGMA table_info(topic_idempotency)").fetchall()}
    if "entity_id" not in idem_cols:
        conn.execute("ALTER TABLE topic_idempotency ADD COLUMN entity_id TEXT")
    if "state" not in idem_cols:
        conn.execute("ALTER TABLE topic_idempotency ADD COLUMN state TEXT NOT NULL DEFAULT 'done'")

    eb_cols = {r["name"] for r in conn.execute("PRAGMA table_info(expression_bank)").fetchall()}
    if "activated_at" not in eb_cols:
        conn.execute("ALTER TABLE expression_bank ADD COLUMN activated_at TEXT")
    if "manual_due_at" not in eb_cols:
        conn.execute("ALTER TABLE expression_bank ADD COLUMN manual_due_at TEXT")

    ev_cols = {r["name"] for r in conn.execute("PRAGMA table_info(expression_events)").fetchall()}
    if "invalidation_reason" not in ev_cols:
        conn.execute("ALTER TABLE expression_events ADD COLUMN invalidation_reason TEXT")

    att_cols = {r["name"] for r in conn.execute("PRAGMA table_info(topic_compare_attempts)").fetchall()}
    if "material_id" not in att_cols:
        conn.execute("ALTER TABLE topic_compare_attempts ADD COLUMN material_id INTEGER NOT NULL DEFAULT 0")
    if "context_fp" not in att_cols:
        conn.execute("ALTER TABLE topic_compare_attempts ADD COLUMN context_fp TEXT NOT NULL DEFAULT ''")
    if "status" not in att_cols:
        conn.execute("ALTER TABLE topic_compare_attempts ADD COLUMN status TEXT NOT NULL DEFAULT 'done'")

    wev_cols = {r["name"] for r in conn.execute("PRAGMA table_info(weakness_events)").fetchall()}
    if "source_ref" not in wev_cols:
        conn.execute("ALTER TABLE weakness_events ADD COLUMN source_ref TEXT NOT NULL DEFAULT ''")
    if "invalidated_at" not in wev_cols:
        conn.execute("ALTER TABLE weakness_events ADD COLUMN invalidated_at TEXT")

    conn.execute("CREATE INDEX IF NOT EXISTS idx_idem_entity ON topic_idempotency(entity_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_weakness_events_unit ON weakness_events(unit_id)")


def ensure_topics_schema() -> None:
    conn = storage.get_conn()
    try:
        init_topics_tables(conn)
        conn.commit()
    finally:
        conn.close()


# ---- Idempotency helpers ----

def make_fingerprint(payload: Any) -> str:
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def lookup_idempotency(
    conn: sqlite3.Connection, idem_key: str, route: str, fingerprint: str
) -> tuple[str, dict[str, Any] | None, int]:
    """
    Returns:
      - ("hit", response_dict, status_code) if completed and target entity still exists
      - ("in_progress", None, 202) if another request holds the reservation
      - ("conflict", None, 409) if same key was used with different payload
      - ("miss", None, 0) otherwise
    """
    if not idem_key:
        return ("miss", None, 0)
    scoped = f"{route}:{idem_key}"
    row = conn.execute(
        "SELECT fingerprint, status_code, response_json, entity_id, state FROM topic_idempotency WHERE idem_key=?",
        (scoped,),
    ).fetchone()
    if not row:
        return ("miss", None, 0)
    if row["fingerprint"] != fingerprint:
        return ("conflict", None, 409)
    if row["state"] == "pending":
        return ("in_progress", None, 202)
    # R03 fix: verify bound topic_unit still exists; never replay deleted unit content!
    ent_id = row["entity_id"]
    if ent_id:
        alive = conn.execute("SELECT 1 FROM topic_units WHERE id=?", (ent_id,)).fetchone()
        if not alive:
            conn.execute("DELETE FROM topic_idempotency WHERE idem_key=?", (scoped,))
            return ("miss", None, 0)
    return ("hit", json.loads(row["response_json"]), int(row["status_code"]))


def reserve_idempotency(
    conn: sqlite3.Connection,
    idem_key: str,
    route: str,
    fingerprint: str,
    entity_id: str | None = None,
) -> tuple[str, dict[str, Any] | None, int]:
    """
    Atomically reserve an idempotency key inside SQLite so concurrent identical requests
    cannot both pass lookup as 'miss' (R09 fix).
    """
    if not idem_key:
        return ("reserved", None, 0)
    scoped = f"{route}:{idem_key}"
    cur = conn.execute(
        """
        INSERT OR IGNORE INTO topic_idempotency
            (idem_key, route, fingerprint, status_code, response_json, entity_id, state, created_at)
        VALUES (?, ?, ?, 202, '{}', ?, 'pending', ?)
        """,
        (scoped, route, fingerprint, entity_id, utc_now_iso()),
    )
    if cur.rowcount == 1:
        return ("reserved", None, 0)
    # Already existed -> inspect existing state
    return lookup_idempotency(conn, idem_key, route, fingerprint)


def save_idempotency(
    conn: sqlite3.Connection,
    idem_key: str,
    route: str,
    fingerprint: str,
    status_code: int,
    response: dict[str, Any],
    entity_id: str | None = None,
) -> None:
    if not idem_key:
        return
    scoped = f"{route}:{idem_key}"
    resolved_entity = entity_id or response.get("unit_id") or response.get("id")
    conn.execute(
        """
        INSERT OR REPLACE INTO topic_idempotency
            (idem_key, route, fingerprint, status_code, response_json, entity_id, state, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'done', ?)
        """,
        (
            scoped,
            route,
            fingerprint,
            int(status_code),
            json.dumps(response, ensure_ascii=False),
            str(resolved_entity) if resolved_entity else None,
            utc_now_iso(),
        ),
    )


def release_idempotency(conn: sqlite3.Connection, idem_key: str, route: str) -> None:
    if not idem_key:
        return
    conn.execute("DELETE FROM topic_idempotency WHERE idem_key=? AND state='pending'", (f"{route}:{idem_key}",))


def purge_idempotency_for_unit(conn: sqlite3.Connection, unit_id: str) -> None:
    """R03 fix: remove all cached idempotency responses & compare attempts referencing a deleted unit."""
    conn.execute("DELETE FROM topic_idempotency WHERE entity_id=?", (unit_id,))
    conn.execute("DELETE FROM topic_idempotency WHERE route LIKE ?", (f"%/api/topics/{unit_id}/%",))
    conn.execute("DELETE FROM topic_compare_attempts WHERE unit_id=?", (unit_id,))


# ---- Discovery candidate cache ----

def save_discovery_candidates(
    conn: sqlite3.Connection,
    query_hash: str,
    local_day: str,
    candidates: list[dict[str, Any]],
) -> None:
    now = utc_now_iso()
    for c in candidates:
        cid = c["candidate_id"]
        conn.execute(
            """
            INSERT OR REPLACE INTO topic_discovery_cache
                (candidate_id, query_hash, local_day, payload_json, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (cid, query_hash, local_day, json.dumps(c, ensure_ascii=False), now),
        )


def get_discovery_candidate(candidate_id: str) -> dict[str, Any] | None:
    conn = storage.get_conn()
    try:
        row = conn.execute(
            "SELECT payload_json, local_day, created_at FROM topic_discovery_cache WHERE candidate_id=?",
            (candidate_id,),
        ).fetchone()
        if not row:
            return None
        data = json.loads(row["payload_json"])
        data["_cached_local_day"] = row["local_day"]
        return data
    finally:
        conn.close()


def get_cached_discovery_list(query_hash: str, local_day: str) -> list[dict[str, Any]]:
    conn = storage.get_conn()
    try:
        rows = conn.execute(
            "SELECT payload_json FROM topic_discovery_cache WHERE query_hash=? AND local_day=? ORDER BY created_at ASC",
            (query_hash, local_day),
        ).fetchall()
        return [json.loads(r["payload_json"]) for r in rows]
    finally:
        conn.close()


# ---- Topic Preferences (stored in existing settings table with version) ----

DEFAULT_PREFERENCES: dict[str, Any] = {
    "interests": [],
    "muted_topics": [],
    "default_level": "B1+",
    "version": 1,
}


def get_topic_preferences() -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        row = conn.execute(
            "SELECT value FROM settings WHERE key='topic_preferences_json'"
        ).fetchone()
        if not row or not row["value"]:
            return dict(DEFAULT_PREFERENCES)
        data = json.loads(row["value"])
        return {
            "interests": list(data.get("interests") or []),
            "muted_topics": list(data.get("muted_topics") or []),
            "default_level": data.get("default_level") or "B1+",
            "version": int(data.get("version") or 1),
        }
    except Exception:
        return dict(DEFAULT_PREFERENCES)
    finally:
        conn.close()


def save_topic_preferences(
    updates: dict[str, Any],
    expected_version: int | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    conn = storage.get_conn()
    try:
        row = conn.execute(
            "SELECT value FROM settings WHERE key='topic_preferences_json'"
        ).fetchone()
        current = dict(DEFAULT_PREFERENCES)
        if row and row["value"]:
            try:
                loaded = json.loads(row["value"])
                current.update(loaded)
            except Exception:
                pass
        cur_ver = int(current.get("version") or 1)
        if expected_version is not None and expected_version != cur_ver:
            return (current, "VERSION_CONFLICT")

        if updates.get("clear"):
            next_prefs = {
                "interests": [],
                "muted_topics": [],
                "default_level": "B1+",
                "version": cur_ver + 1,
            }
        else:
            interests = current["interests"]
            if "interests" in updates and updates["interests"] is not None:
                interests = [
                    str(x).strip()
                    for x in updates["interests"]
                    if str(x).strip()
                ][:20]
            muted = current["muted_topics"]
            if "muted_topics" in updates and updates["muted_topics"] is not None:
                muted = [
                    str(x).strip()
                    for x in updates["muted_topics"]
                    if str(x).strip()
                ][:20]
            level = current["default_level"]
            if "default_level" in updates and updates["default_level"] in ("A1", "A2", "B1", "B1+", "B2", "C1", "C2"):
                level = updates["default_level"]
            next_prefs = {
                "interests": interests,
                "muted_topics": muted,
                "default_level": level,
                "version": cur_ver + 1,
            }

        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('topic_preferences_json', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (json.dumps(next_prefs, ensure_ascii=False),),
        )
        conn.commit()
        return (next_prefs, None)
    finally:
        conn.close()


# ---- Topic Units CRUD ----

def _unit_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    snap = json.loads(row["snapshot_json"])
    return {
        "id": row["id"],
        "title": row["title"],
        "topic_key": row["topic_key"],
        "skill": row["skill"],
        "stage": row["stage"],
        "revision": int(row["revision"]),
        "snapshot": snap,
        "archived_at": row["archived_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def create_unit_in_conn(
    conn: sqlite3.Connection,
    unit_id: str,
    title: str,
    topic_key: str,
    skill: str,
    stage: str,
    snapshot: dict[str, Any],
) -> dict[str, Any]:
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO topic_units
            (id, title, topic_key, skill, stage, revision, snapshot_json, archived_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, NULL, ?, ?)
        """,
        (unit_id, title, topic_key, skill, stage, json.dumps(snapshot, ensure_ascii=False), now, now),
    )
    row = conn.execute("SELECT * FROM topic_units WHERE id=?", (unit_id,)).fetchone()
    return _unit_row_to_dict(row)


def get_unit_in_conn(conn: sqlite3.Connection, unit_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM topic_units WHERE id=?", (unit_id,)).fetchone()
    return _unit_row_to_dict(row) if row else None


def get_unit(unit_id: str) -> dict[str, Any] | None:
    conn = storage.get_conn()
    try:
        return get_unit_in_conn(conn, unit_id)
    finally:
        conn.close()


def update_unit_in_conn(
    conn: sqlite3.Connection,
    unit_id: str,
    expected_revision: int | None,
    *,
    title: str | None = None,
    topic_key: str | None = None,
    skill: str | None = None,
    stage: str | None = None,
    snapshot: dict[str, Any] | None = None,
    archived_at: Any = ...,
    bump_revision: bool = True,
) -> tuple[dict[str, Any] | None, str | None]:
    """
    Optimistically updates a unit inside an open transaction.
    Returns (updated_unit, None) or (current_unit, "VERSION_CONFLICT") or (None, "NOT_FOUND").
    """
    row = conn.execute("SELECT * FROM topic_units WHERE id=?", (unit_id,)).fetchone()
    if not row:
        return (None, "NOT_FOUND")
    cur_rev = int(row["revision"])
    if expected_revision is not None and expected_revision != cur_rev:
        return (_unit_row_to_dict(row), "VERSION_CONFLICT")

    next_rev = cur_rev + 1 if bump_revision else cur_rev
    now = utc_now_iso()
    next_archived = row["archived_at"] if archived_at is ... else archived_at
    next_snap_json = (
        json.dumps(snapshot, ensure_ascii=False)
        if snapshot is not None
        else row["snapshot_json"]
    )
    cur = conn.execute(
        """
        UPDATE topic_units
        SET title=?, topic_key=?, skill=?, stage=?, revision=?, snapshot_json=?, archived_at=?, updated_at=?
        WHERE id=? AND revision=?
        """,
        (
            title if title is not None else row["title"],
            topic_key if topic_key is not None else row["topic_key"],
            skill if skill is not None else row["skill"],
            stage if stage is not None else row["stage"],
            next_rev,
            next_snap_json,
            next_archived,
            now,
            unit_id,
            cur_rev,
        ),
    )
    if cur.rowcount == 0:
        fresh = conn.execute("SELECT * FROM topic_units WHERE id=?", (unit_id,)).fetchone()
        return (_unit_row_to_dict(fresh) if fresh else None, "VERSION_CONFLICT")

    updated = conn.execute("SELECT * FROM topic_units WHERE id=?", (unit_id,)).fetchone()
    return (_unit_row_to_dict(updated), None)


def list_units(
    archived: bool | None = False,
    q: str = "",
    cursor: str | None = None,
    limit: int = 20,
) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        clauses: list[str] = []
        params: list[Any] = []
        if archived is False:
            clauses.append("archived_at IS NULL")
        elif archived is True:
            clauses.append("archived_at IS NOT NULL")
        if q.strip():
            like = f"%{q.strip()}%"
            clauses.append("(title LIKE ? OR topic_key LIKE ? OR snapshot_json LIKE ?)")
            params.extend([like, like, like])
        if cursor:
            clauses.append("updated_at < ?")
            params.append(cursor)

        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(100, int(limit)))
        rows = conn.execute(
            f"SELECT * FROM topic_units {where} ORDER BY updated_at DESC, id DESC LIMIT ?",
            [*params, safe_limit + 1],
        ).fetchall()

        has_more = len(rows) > safe_limit
        page_rows = rows[:safe_limit]
        items = []
        for r in page_rows:
            snap = json.loads(r["snapshot_json"])
            chat_obj = snap.get("chat") or {}
            turns = chat_obj.get("turns") or []
            learner_turns = [t for t in turns if t.get("role") == "learner" and not t.get("excluded")]
            coach_turns = [t for t in turns if t.get("role") == "coach"]
            last_question = coach_turns[-1]["text"] if coach_turns else None
            daily = snap.get("daily") or {}
            contact = daily.get("contact") or {}
            pack = daily.get("pack") or {}
            reading_obj = snap.get("reading") or {}
            drafts_by_p = snap.get("drafts_by_purpose") or {}
            chat_draft = drafts_by_p.get("chat") or (snap.get("draft") if (snap.get("draft") or {}).get("purpose") == "chat" else None)
            transfer_draft = drafts_by_p.get("transfer") or (snap.get("draft") if (snap.get("draft") or {}).get("purpose") == "transfer" else None)
            draft_purpose = "chat" if chat_draft else ("transfer" if transfer_draft else ((snap.get("draft") or {}).get("purpose") if snap.get("draft") else None))
            opening_obj = pack.get("opening") or {}
            # Only expose pack opening when user had real contact with cited refs (or finished playing)
            seen_sids = set(contact.get("seen_sids") or [])
            played_state = contact.get("played") or "none"
            pack_refs = set(opening_obj.get("refs") or [])
            can_use_pack_opening = bool(
                opening_obj.get("line")
                and (
                    (pack_refs and pack_refs.issubset(seen_sids))
                    or played_state == "ended"
                    or bool(contact.get("transcript_seen"))
                )
            )
            daily_ctx = chat_obj.get("daily_context") or {}
            prac_obj = snap.get("practice") or {}
            ev_obj = prac_obj.get("evening_script") or {}
            pending_transfer = any(
                bool(tr.get("question")) and not tr.get("feedback")
                for tr in (snap.get("transfers") or [])
            )
            items.append(
                {
                    "id": r["id"],
                    "title": r["title"],
                    "topic_key": r["topic_key"],
                    "skill": r["skill"],
                    "stage": r["stage"],
                    "revision": int(r["revision"]),
                    "archived_at": r["archived_at"],
                    "created_at": r["created_at"],
                    "updated_at": r["updated_at"],
                    "source_kind": (snap.get("source") or {}).get("kind", "topic"),
                    "level": reading_obj.get("level") or (snap.get("source") or {}).get("level", "B1+"),
                    "learner_turn_count": len(learner_turns),
                    "chat_goal": chat_obj.get("goal", 4),
                    "last_question": last_question,
                    "has_draft": bool(snap.get("draft") or drafts_by_p),
                    "draft_purpose": draft_purpose,
                    "resume": snap.get("resume") or {"view": r["stage"]},
                    "drills_count": len(snap.get("drills") or []),
                    "transfers_count": len(snap.get("transfers") or []),
                    "daily_summary": {
                        "entry": daily.get("entry"),
                        "contact_day": contact.get("day") or None,
                        "contact_last_at": contact.get("last_at") or None,
                        "played": played_state,
                        "has_day_pack": bool(pack.get("id")),
                        "has_reading": bool(reading_obj.get("text")),
                        "reading_excerpt": (reading_obj.get("text") or "")[:160],
                        "source_label": (snap.get("source") or {}).get("publisher") or (snap.get("source") or {}).get("source_label") or "",
                        "opening_id": daily_ctx.get("opening_id") or (f"pack_{pack.get('id')}" if can_use_pack_opening else "open_article_generic_v1"),
                        "opening_scene_zh": (
                            (coach_turns[0].get("scene_zh") if coach_turns else None)
                            or (opening_obj.get("scene_zh") if can_use_pack_opening else "")
                        ),
                        "opening_line": (
                            last_question
                            or (opening_obj.get("line") if can_use_pack_opening else "How would this change things for you?")
                        ),
                        "chat_locked": bool(chat_obj.get("locked")),
                        "has_evening_script": bool(ev_obj.get("sentences")),
                        "evening_title_zh": str(ev_obj.get("title_zh") or ""),
                        "evening_est_seconds": int(ev_obj.get("est_seconds") or 0),
                        "practice_targets_count": len(prac_obj.get("targets") or []),
                        "has_pending_transfer": pending_transfer,
                    },
                }
            )
        next_cursor = page_rows[-1]["updated_at"] if has_more and page_rows else None
        return {"items": items, "next_cursor": next_cursor}
    finally:
        conn.close()


# ---- Audio asset registry (opaque audio_id -> filename) ----

def register_topic_audio_in_conn(
    conn: sqlite3.Connection,
    unit_id: str,
    filename: str,
    purpose: str,
    duration_ms: int = 0,
    audio_id: str | None = None,
) -> dict[str, Any]:
    aid = audio_id or f"aud_{uuid.uuid4().hex[:12]}"
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO topic_audio_assets (audio_id, unit_id, filename, purpose, duration_ms, cleared_at, created_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?)
        """,
        (aid, unit_id, Path(filename).name, purpose, int(duration_ms), now),
    )
    return {
        "audio_id": aid,
        "unit_id": unit_id,
        "filename": Path(filename).name,
        "purpose": purpose,
        "duration_ms": int(duration_ms),
    }


def get_topic_audio(unit_id: str, audio_id: str) -> dict[str, Any] | None:
    conn = storage.get_conn()
    try:
        row = conn.execute(
            "SELECT * FROM topic_audio_assets WHERE audio_id=? AND unit_id=?",
            (audio_id, unit_id),
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def list_topic_audio_for_unit(conn: sqlite3.Connection, unit_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM topic_audio_assets WHERE unit_id=?",
        (unit_id,),
    ).fetchall()
    return [dict(r) for r in rows]


# ---- Expression Bank & Events ----

def normalize_pattern_key(pattern: str, kind: str = "chunk") -> str:
    import re
    clean = re.sub(r"[^a-zA-Z0-9\s\-']", " ", (pattern or "").lower())
    clean = re.sub(r"\s+", "-", clean).strip("-")
    prefix = {"word": "w", "chunk": "c", "sentence": "s"}.get(kind, "c")
    if not clean:
        clean = uuid.uuid4().hex[:8]
    return f"{prefix}:{clean[:96]}"


def upsert_expression_in_conn(
    conn: sqlite3.Connection,
    pattern: str,
    meaning_zh: str,
    kind: str = "chunk",
    state: str = "saved",
    pattern_key: str | None = None,
    next_due_at: str | None = None,
) -> dict[str, Any]:
    pkey = pattern_key or normalize_pattern_key(pattern, kind)
    now = utc_now_iso()
    existing = conn.execute(
        "SELECT * FROM expression_bank WHERE pattern_key=?",
        (pkey,),
    ).fetchone()
    if existing:
        # Upgrade saved -> active if requested; never demote mastered implicitly
        next_state = existing["state"]
        activated_at = existing["activated_at"] if "activated_at" in existing.keys() else None
        if state == "active" and existing["state"] == "saved":
            next_state = "active"
            if not activated_at:
                activated_at = now
        elif state == "active" and not activated_at:
            activated_at = now
        due = next_due_at if (next_state == "active" and not existing["next_due_at"]) else existing["next_due_at"]
        conn.execute(
            "UPDATE expression_bank SET meaning_zh=?, state=?, next_due_at=?, activated_at=?, updated_at=? WHERE id=?",
            (meaning_zh or existing["meaning_zh"], next_state, due, activated_at, now, existing["id"]),
        )
        row = conn.execute("SELECT * FROM expression_bank WHERE id=?", (existing["id"],)).fetchone()
        return dict(row)

    eid = f"exp_{uuid.uuid4().hex[:10]}"
    activated_at = now if state == "active" else None
    conn.execute(
        """
        INSERT INTO expression_bank
            (id, pattern_key, pattern, meaning_zh, kind, state, added_at, activated_at, next_due_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (eid, pkey, pattern.strip(), meaning_zh.strip(), kind, state, now, activated_at, next_due_at, now),
    )
    row = conn.execute("SELECT * FROM expression_bank WHERE id=?", (eid,)).fetchone()
    return dict(row)


def record_expression_event_in_conn(
    conn: sqlite3.Connection,
    expression_id: str,
    unit_id: str,
    kind: str,
    evidence_key: str,
    payload: dict[str, Any],
    local_day: str,
    turn_id: str | None = None,
    verdict: str | None = None,
    occurred_at: str | None = None,
    preserve_manual_dismiss: bool = True,
) -> dict[str, Any]:
    now = occurred_at or utc_now_iso()
    existing = conn.execute(
        "SELECT * FROM expression_events WHERE evidence_key=?",
        (evidence_key,),
    ).fetchone()
    if existing:
        if preserve_manual_dismiss and existing["verdict"] == "excluded" and existing["invalidated_at"]:
            return dict(existing)
        conn.execute(
            """
            UPDATE expression_events
            SET verdict=?, payload_json=?, occurred_at=?, local_day=?, invalidated_at=NULL
            WHERE event_id=?
            """,
            (verdict, json.dumps(payload, ensure_ascii=False), now, local_day, existing["event_id"]),
        )
        row = conn.execute(
            "SELECT * FROM expression_events WHERE event_id=?",
            (existing["event_id"],),
        ).fetchone()
        return dict(row)

    ev_id = f"ev_{uuid.uuid4().hex[:12]}"
    conn.execute(
        """
        INSERT INTO expression_events
            (event_id, expression_id, unit_id, kind, turn_id, evidence_key, verdict, payload_json, occurred_at, local_day, invalidated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        """,
        (
            ev_id,
            expression_id,
            unit_id,
            kind,
            turn_id,
            evidence_key,
            verdict,
            json.dumps(payload, ensure_ascii=False),
            now,
            local_day,
        ),
    )
    row = conn.execute("SELECT * FROM expression_events WHERE event_id=?", (ev_id,)).fetchone()
    return dict(row)


def list_expressions(
    q: str = "",
    state: str = "",
    cursor: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        clauses: list[str] = []
        params: list[Any] = []
        if state and state in ("saved", "active", "paused", "mastered"):
            clauses.append("state = ?")
            params.append(state)
        if q.strip():
            like = f"%{q.strip()}%"
            clauses.append("(pattern LIKE ? OR meaning_zh LIKE ?)")
            params.extend([like, like])
        if cursor:
            clauses.append("updated_at < ?")
            params.append(cursor)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(100, int(limit)))
        rows = conn.execute(
            f"SELECT * FROM expression_bank {where} ORDER BY updated_at DESC, id DESC LIMIT ?",
            [*params, safe_limit + 1],
        ).fetchall()
        has_more = len(rows) > safe_limit
        page_rows = rows[:safe_limit]

        from backend.topics.scheduler import summarize_expression_evidence_in_conn

        items = []
        for r in page_rows:
            item = dict(r)
            summary = summarize_expression_evidence_in_conn(conn, r["id"])
            item["evidence_summary"] = summary
            items.append(item)
        next_cursor = page_rows[-1]["updated_at"] if has_more and page_rows else None
        return {"items": items, "next_cursor": next_cursor}
    finally:
        conn.close()


def get_expression_detail(expression_id: str) -> dict[str, Any] | None:
    conn = storage.get_conn()
    try:
        row = conn.execute("SELECT * FROM expression_bank WHERE id=?", (expression_id,)).fetchone()
        if not row:
            return None
        events = conn.execute(
            """
            SELECT e.*, u.title AS unit_title, u.topic_key AS unit_topic_key
            FROM expression_events e
            LEFT JOIN topic_units u ON u.id = e.unit_id
            WHERE e.expression_id=?
            ORDER BY e.occurred_at ASC, e.event_id ASC
            """,
            (expression_id,),
        ).fetchall()
        ev_list = []
        for ev in events:
            d = dict(ev)
            d["payload"] = json.loads(d.pop("payload_json") or "{}")
            ev_list.append(d)

        from backend.topics.scheduler import summarize_expression_evidence_in_conn

        result = dict(row)
        result["events"] = ev_list
        result["evidence_summary"] = summarize_expression_evidence_in_conn(conn, expression_id)
        return result
    finally:
        conn.close()


# ---- Weakness / Recurring Error Pattern Queue (V2.4 P2) ----

VALID_WEAKNESS_CATEGORIES = (
    "article",
    "prep",
    "collocation",
    "tense_number",
    "question_form",
    "skeleton",
    "other",
)

# §4.4 Canonical weakness taxonomy + synonym alias table (prevents key fragmentation & double-prefixing)
CANONICAL_WEAKNESS_LABELS: dict[str, str] = {
    "article:missing_indefinite_singular": "单数可数名词漏用 a/an",
    "article:missing_definite": "特指名词漏用/误用 the",
    "article:extra_article": "不可数或泛指名词多加冠词",
    "prep:wrong_preposition": "高频介词搭配误用",
    "prep:missing_preposition": "动词或名词后漏介词",
    "collocation:verb_pattern": "高频动词固定搭配（如 spend time doing）",
    "collocation:word_choice": "高频动宾搭配生硬",
    "tense_number:agreement_or_plural": "主谓一致或可数名词单复数",
    "tense_number:past_tense": "过去事实未切换过去时",
    "question_form:opinion_wh": "问看法误用疑问词（用 What do you think / How do you feel）",
    "question_form:missing_do_support": "一般疑问/特殊疑问漏助动词 do/does/did",
    "question_form:word_order": "疑问句或间接问句语序错位",
    "question_form:confirm_term": "确认英文叫法句式（What do you call ...）",
    "skeleton:chinglish_literal": "中式逐词直译，缺少现成英语骨架",
}

WEAKNESS_ALIAS_MAP: dict[str, tuple[str, str]] = {
    # Article aliases
    "missing_a": ("article", "missing_indefinite_singular"),
    "missing_an": ("article", "missing_indefinite_singular"),
    "missing_a_an": ("article", "missing_indefinite_singular"),
    "omit_a_an": ("article", "missing_indefinite_singular"),
    "omit_a": ("article", "missing_indefinite_singular"),
    "missing_indefinite_article": ("article", "missing_indefinite_singular"),
    "missing_indefinite_singular": ("article", "missing_indefinite_singular"),
    "indefinite_article": ("article", "missing_indefinite_singular"),
    "missing_article": ("article", "missing_indefinite_singular"),
    "missing_the": ("article", "missing_definite"),
    "definite_article": ("article", "missing_definite"),
    "wrong_the": ("article", "missing_definite"),
    "extra_article": ("article", "extra_article"),
    "extra_the": ("article", "extra_article"),
    # Question form aliases
    "how_vs_what_think": ("question_form", "opinion_wh"),
    "how_do_you_think": ("question_form", "opinion_wh"),
    "opinion_wh": ("question_form", "opinion_wh"),
    "ask_opinion": ("question_form", "opinion_wh"),
    "missing_do": ("question_form", "missing_do_support"),
    "missing_do_support": ("question_form", "missing_do_support"),
    "missing_auxiliary": ("question_form", "missing_do_support"),
    "do_support": ("question_form", "missing_do_support"),
    "question_word_order": ("question_form", "word_order"),
    "indirect_question": ("question_form", "word_order"),
    "word_order": ("question_form", "word_order"),
    "confirm_term": ("question_form", "confirm_term"),
    "what_do_you_call": ("question_form", "confirm_term"),
    # Tense / number aliases
    "subject_verb": ("tense_number", "agreement_or_plural"),
    "subject_verb_agreement": ("tense_number", "agreement_or_plural"),
    "third_person": ("tense_number", "agreement_or_plural"),
    "singular_plural": ("tense_number", "agreement_or_plural"),
    "plural": ("tense_number", "agreement_or_plural"),
    "agreement_or_plural": ("tense_number", "agreement_or_plural"),
    "past_tense": ("tense_number", "past_tense"),
    "tense": ("tense_number", "past_tense"),
    # Preposition & collocation aliases
    "wrong_prep": ("prep", "wrong_preposition"),
    "wrong_preposition": ("prep", "wrong_preposition"),
    "preposition": ("prep", "wrong_preposition"),
    "missing_prep": ("prep", "missing_preposition"),
    "missing_preposition": ("prep", "missing_preposition"),
    "verb_pattern": ("collocation", "verb_pattern"),
    "spend_time_doing": ("collocation", "verb_pattern"),
    "chinglish": ("skeleton", "chinglish_literal"),
    "chinglish_literal": ("skeleton", "chinglish_literal"),
    "literal_translation": ("skeleton", "chinglish_literal"),
}


def normalize_weakness_key(category: str, raw_key: str, label_zh: str = "") -> str:
    cat = category if category in VALID_WEAKNESS_CATEGORIES else "other"
    raw = (raw_key or "").strip().lower()
    # Strip any existing category prefix ONCE (fixes article:missing_a -> article:article_missing_a!)
    if ":" in raw:
        pref, rest = raw.split(":", 1)
        if pref.strip() in VALID_WEAKNESS_CATEGORIES:
            cat = pref.strip()
            raw = rest.strip()
    base = raw or (label_zh or "general").strip().lower()
    base = "".join(ch if (ch.isalnum() or ch in ("_", "-", " ")) else " " for ch in base)
    slug = "_".join(base.replace("-", "_").split()).strip("_")[:48] or "general"
    # Strip duplicated leading category token e.g. "article_missing_a" -> "missing_a"
    if slug.startswith(f"{cat}_") and len(slug) > len(cat) + 2:
        slug = slug[len(cat) + 1 :]
    if slug in WEAKNESS_ALIAS_MAP:
        mapped_cat, mapped_slug = WEAKNESS_ALIAS_MAP[slug]
        return f"{mapped_cat}:{mapped_slug}"
    return f"{cat}:{slug}"[:64]


def upsert_weakness_in_conn(
    conn: sqlite3.Connection,
    *,
    category: str,
    pattern_key: str,
    label_zh: str,
    example_wrong: str = "",
    example_fix: str = "",
    now_iso: str | None = None,
    next_due_at: str | None = None,
    increment_occurrences: bool = False,
) -> dict[str, Any]:
    norm_key = normalize_weakness_key(category, pattern_key, label_zh)
    cat = norm_key.split(":", 1)[0]
    if cat not in VALID_WEAKNESS_CATEGORIES:
        cat = "other"
    canonical_label = CANONICAL_WEAKNESS_LABELS.get(norm_key) or (label_zh or norm_key).strip()[:120]
    now = now_iso or utc_now_iso()
    existing = conn.execute(
        "SELECT * FROM weakness_patterns WHERE pattern_key=?",
        (norm_key,),
    ).fetchone()
    if existing:
        wid = existing["id"]
        next_state = existing["state"] if existing["state"] == "paused" else "active"
        occ_expr = "occurrences + 1" if increment_occurrences else "occurrences"
        conn.execute(
            f"""
            UPDATE weakness_patterns
            SET label_zh=?,
                example_wrong=CASE WHEN ? != '' THEN ? ELSE example_wrong END,
                example_fix=CASE WHEN ? != '' THEN ? ELSE example_fix END,
                state=?,
                occurrences={occ_expr},
                next_due_at=COALESCE(?, next_due_at),
                last_seen_at=?,
                updated_at=?
            WHERE id=?
            """,
            (
                canonical_label,
                example_wrong.strip(),
                example_wrong.strip()[:260],
                example_fix.strip(),
                example_fix.strip()[:260],
                next_state,
                next_due_at,
                now,
                now,
                wid,
            ),
        )
    else:
        wid = f"wk_{hashlib.sha1(norm_key.encode('utf-8')).hexdigest()[:10]}"
        conn.execute(
            """
            INSERT INTO weakness_patterns
                (id, category, pattern_key, label_zh, example_wrong, example_fix, state,
                 occurrences, clean_streak_days, target_clean_days, next_due_at, last_seen_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0, 3, ?, ?, ?, ?)
            """,
            (
                wid,
                cat,
                norm_key,
                canonical_label,
                example_wrong.strip()[:260],
                example_fix.strip()[:260],
                1 if increment_occurrences else 0,
                next_due_at,
                now,
                now,
                now,
            ),
        )
    row = conn.execute("SELECT * FROM weakness_patterns WHERE id=?", (wid,)).fetchone()
    return dict(row)


def record_weakness_event_in_conn(
    conn: sqlite3.Connection,
    *,
    weakness_id: str,
    unit_id: str,
    kind: str,
    evidence_key: str,
    local_day: str,
    quote: str = "",
    fix: str = "",
    source_ref: str = "",
    occurred_at: str | None = None,
) -> tuple[dict[str, Any], bool]:
    now = occurred_at or utc_now_iso()
    existing = conn.execute(
        "SELECT * FROM weakness_events WHERE evidence_key=?",
        (evidence_key,),
    ).fetchone()
    if existing:
        return dict(existing), False
    ev_id = f"wev_{uuid.uuid4().hex[:10]}"
    conn.execute(
        """
        INSERT INTO weakness_events
            (event_id, weakness_id, unit_id, kind, evidence_key, quote, fix, source_ref, local_day, occurred_at, invalidated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        """,
        (ev_id, weakness_id, unit_id, kind, evidence_key, quote[:320], fix[:320], source_ref[:80], local_day, now),
    )
    row = conn.execute("SELECT * FROM weakness_events WHERE event_id=?", (ev_id,)).fetchone()
    return dict(row), True


def purge_weaknesses_for_unit_in_conn(conn: sqlite3.Connection, unit_id: str) -> dict[str, int]:
    """
    P0-4 fix: delete all weakness_events belonging to a deleted unit, rebuild remaining
    weakness_patterns (examples, counts, streak, state) from live events, and drop patterns
    with zero remaining sources so deleted transcripts NEVER linger in the weakness queue.
    """
    affected_rows = conn.execute(
        "SELECT DISTINCT weakness_id FROM weakness_events WHERE unit_id=?",
        (unit_id,),
    ).fetchall()
    affected_ids = [r["weakness_id"] for r in affected_rows]
    deleted_events = conn.execute("DELETE FROM weakness_events WHERE unit_id=?", (unit_id,)).rowcount

    from backend.topics import scheduler as _sched

    deleted_patterns = 0
    for wid in affected_ids:
        rem = conn.execute(
            "SELECT COUNT(*) AS cnt FROM weakness_events WHERE weakness_id=? AND invalidated_at IS NULL",
            (wid,),
        ).fetchone()["cnt"]
        if int(rem) == 0:
            conn.execute("DELETE FROM weakness_patterns WHERE id=?", (wid,))
            deleted_patterns += 1
        else:
            _sched.recompute_weakness_state_in_conn(conn, wid)

    # Also clean stale embedded due_weaknesses snapshots in other units referencing deleted patterns
    if deleted_patterns > 0:
        live_ids = {r["id"] for r in conn.execute("SELECT id FROM weakness_patterns").fetchall()}
        for u_row in conn.execute("SELECT id, snapshot_json FROM topic_units").fetchall():
            if "due_weaknesses" not in (u_row["snapshot_json"] or ""):
                continue
            snap = json.loads(u_row["snapshot_json"])
            changed = False
            if isinstance(snap.get("due_weaknesses"), list):
                filtered = [w for w in snap["due_weaknesses"] if w.get("id") in live_ids]
                if len(filtered) != len(snap["due_weaknesses"]):
                    snap["due_weaknesses"] = filtered
                    changed = True
            if isinstance(snap.get("rehearsal"), dict) and isinstance(snap["rehearsal"].get("due_weaknesses"), list):
                filtered = [w for w in snap["rehearsal"]["due_weaknesses"] if w.get("id") in live_ids]
                if len(filtered) != len(snap["rehearsal"]["due_weaknesses"]):
                    snap["rehearsal"]["due_weaknesses"] = filtered
                    changed = True
            if changed:
                conn.execute(
                    "UPDATE topic_units SET snapshot_json=? WHERE id=?",
                    (json.dumps(snap, ensure_ascii=False), u_row["id"]),
                )

    return {"deleted_events": int(deleted_events), "deleted_patterns": deleted_patterns}


def list_weaknesses(
    *,
    state: str = "",
    category: str = "",
    limit: int = 50,
) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        clauses: list[str] = []
        params: list[Any] = []
        if state in ("active", "stabilized", "paused"):
            clauses.append("state = ?")
            params.append(state)
        if category in VALID_WEAKNESS_CATEGORIES:
            clauses.append("category = ?")
            params.append(category)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(100, int(limit)))
        rows = conn.execute(
            f"""
            SELECT * FROM weakness_patterns
            {where}
            ORDER BY
                CASE state WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END ASC,
                COALESCE(next_due_at, '9999-12-31') ASC,
                occurrences DESC,
                updated_at DESC
            LIMIT ?
            """,
            [*params, safe_limit],
        ).fetchall()
        now_iso = utc_now_iso()
        items = []
        for r in rows:
            d = dict(r)
            evs = conn.execute(
                """
                SELECT event_id, unit_id, kind, quote, fix, source_ref, local_day, occurred_at
                FROM weakness_events
                WHERE weakness_id=? AND invalidated_at IS NULL
                ORDER BY occurred_at DESC
                LIMIT 6
                """,
                (r["id"],),
            ).fetchall()
            d["recent_events"] = [dict(e) for e in evs]
            d["is_due"] = bool(d["state"] == "active" and (not d["next_due_at"] or d["next_due_at"] <= now_iso))
            items.append(d)

        # UI #6 fix: aggregate counts across the ENTIRE table, never capped by `limit=50`!
        agg = conn.execute(
            """
            SELECT
                SUM(CASE WHEN state='active' THEN 1 ELSE 0 END) AS active_cnt,
                SUM(CASE WHEN state='active' AND (next_due_at IS NULL OR next_due_at <= ?) THEN 1 ELSE 0 END) AS due_cnt,
                SUM(CASE WHEN state='stabilized' THEN 1 ELSE 0 END) AS stab_cnt
            FROM weakness_patterns
            """,
            (now_iso,),
        ).fetchone()
        return {
            "items": items,
            "counts": {
                "active": int(agg["active_cnt"] or 0),
                "due": int(agg["due_cnt"] or 0),
                "stabilized": int(agg["stab_cnt"] or 0),
            },
        }
    finally:
        conn.close()


# ---- Universal Spoken Block Proficiency & Favorites (V2.8 Credible Evidence) ----

def _compute_block_proficiency(
    used_count: int,
    distinct_days: int,
    independent_count: int = 0,
    voice_days_count: int = 0,
    voice_topics_count: int = 0,
) -> tuple[int, str, str]:
    """
    Return (level_int 0..4, level_key, label_zh).
    V2.8.1 strict rule:
    - 0: new       (未用过)
    - 1: assisted  (会借用: used with hint/typing)
    - 2: recall    (能想起: used independently without full English prompt)
    - 3: spoken    (能说出: independent voice usage)
    - 4: mastered  (已内化: >=3 distinct independent VOICE days AND >=2 distinct independent VOICE topics!)
    """
    if voice_days_count >= 3 and voice_topics_count >= 2:
        return (4, "mastered", "已内化")
    if voice_days_count >= 1:
        return (3, "spoken", "能说出")
    if independent_count >= 1:
        return (2, "recall", "能想起")
    if used_count >= 1:
        return (1, "assisted", "会借用")
    return (0, "new", "未用过")


def _hint_stage_for_score(score: int, used_count: int) -> str:
    """Progressive hint fading stage for UI: full -> masked -> intent_only -> retired."""
    if score >= 4:
        return "retired"
    if score >= 3:
        return "intent_only"
    if score >= 2 or used_count >= 2:
        return "masked"
    return "full"


def record_spoken_block_uses_in_conn(
    conn: sqlite3.Connection,
    block_ids: list[str],
    local_day: str,
    *,
    unit_id: str = "",
    independent: bool = False,
    is_voice: bool = False,
) -> None:
    if not block_ids:
        return
    now = utc_now_iso()
    seen: set[str] = set()
    for bid in block_ids:
        clean_id = str(bid or "").strip()
        if not clean_id or clean_id in seen:
            continue
        seen.add(clean_id)
        row = conn.execute(
            """
            SELECT used_count, used_days_json, assisted_count, independent_count, voice_days_json, independent_topics_json, voice_topics_json
            FROM spoken_block_stats WHERE block_id = ?
            """,
            (clean_id,),
        ).fetchone()
        if row:
            days = json.loads(row["used_days_json"] or "[]")
            v_days = json.loads(row["voice_days_json"] or "[]")
            i_topics = json.loads(row["independent_topics_json"] or "[]")
            v_topics = json.loads(row["voice_topics_json"] or "[]")
            if not isinstance(days, list):
                days = []
            if not isinstance(v_days, list):
                v_days = []
            if not isinstance(i_topics, list):
                i_topics = []
            if not isinstance(v_topics, list):
                v_topics = []
            if local_day and local_day not in days:
                days.append(local_day)
            if independent and is_voice and local_day and local_day not in v_days:
                v_days.append(local_day)
            if independent and unit_id and unit_id not in i_topics:
                i_topics.append(unit_id)
            if independent and is_voice and unit_id and unit_id not in v_topics:
                v_topics.append(unit_id)
            conn.execute(
                """
                UPDATE spoken_block_stats
                SET used_count = ?, used_days_json = ?,
                    assisted_count = ?, independent_count = ?,
                    voice_days_json = ?, independent_topics_json = ?, voice_topics_json = ?,
                    last_used_at = ?, updated_at = ?
                WHERE block_id = ?
                """,
                (
                    int(row["used_count"] or 0) + 1,
                    json.dumps(days[-60:], ensure_ascii=False),
                    int(row["assisted_count"] or 0) + (0 if independent else 1),
                    int(row["independent_count"] or 0) + (1 if independent else 0),
                    json.dumps(v_days[-60:], ensure_ascii=False),
                    json.dumps(i_topics[-60:], ensure_ascii=False),
                    json.dumps(v_topics[-60:], ensure_ascii=False),
                    now,
                    now,
                    clean_id,
                ),
            )
        else:
            days = [local_day] if local_day else []
            v_days = [local_day] if (independent and is_voice and local_day) else []
            i_topics = [unit_id] if (independent and unit_id) else []
            v_topics = [unit_id] if (independent and is_voice and unit_id) else []
            conn.execute(
                """
                INSERT INTO spoken_block_stats
                (block_id, is_favorite, used_count, used_days_json, assisted_count, independent_count, voice_days_json, independent_topics_json, voice_topics_json, last_used_at, updated_at)
                VALUES (?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    clean_id,
                    json.dumps(days, ensure_ascii=False),
                    0 if independent else 1,
                    1 if independent else 0,
                    json.dumps(v_days, ensure_ascii=False),
                    json.dumps(i_topics, ensure_ascii=False),
                    json.dumps(v_topics, ensure_ascii=False),
                    now,
                    now,
                ),
            )


def get_all_spoken_block_stats() -> dict[str, dict[str, Any]]:
    conn = storage.get_conn()
    try:
        rows = conn.execute("SELECT * FROM spoken_block_stats").fetchall()
    finally:
        conn.close()
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        days = json.loads(r["used_days_json"] or "[]")
        v_days = json.loads(r["voice_days_json"] or "[]")
        i_topics = json.loads(r["independent_topics_json"] or "[]")
        v_topics = json.loads(r["voice_topics_json"] or "[]") if "voice_topics_json" in r.keys() else []
        used_count = int(r["used_count"] or 0)
        assisted_count = int(r["assisted_count"] or 0)
        independent_count = int(r["independent_count"] or 0)
        distinct_days = len(set(str(d) for d in (days if isinstance(days, list) else []) if d))
        voice_days_count = len(set(str(d) for d in (v_days if isinstance(v_days, list) else []) if d))
        independent_topics_count = len(set(str(t) for t in (i_topics if isinstance(i_topics, list) else []) if t))
        voice_topics_count = len(set(str(t) for t in (v_topics if isinstance(v_topics, list) else []) if t))
        lvl_int, lvl_key, lvl_label = _compute_block_proficiency(
            used_count, distinct_days, independent_count, voice_days_count, voice_topics_count
        )
        out[r["block_id"]] = {
            "is_favorite": bool(r["is_favorite"]),
            "used_count": used_count,
            "assisted_count": assisted_count,
            "independent_count": independent_count,
            "distinct_days": distinct_days,
            "voice_days": voice_days_count,
            "independent_topics": independent_topics_count,
            "voice_topics": voice_topics_count,
            "mastery_score": lvl_int,
            "mastery_level": lvl_key,
            "mastery_label_zh": lvl_label,
            "hint_stage": _hint_stage_for_score(lvl_int, used_count),
            "last_used_at": r["last_used_at"],
        }
    return out


def toggle_spoken_block_favorite(block_id: str) -> dict[str, Any]:
    now = utc_now_iso()
    conn = storage.get_conn()
    try:
        row = conn.execute("SELECT * FROM spoken_block_stats WHERE block_id = ?", (block_id,)).fetchone()
        if row:
            next_fav = 0 if int(row["is_favorite"] or 0) else 1
            conn.execute(
                "UPDATE spoken_block_stats SET is_favorite = ?, updated_at = ? WHERE block_id = ?",
                (next_fav, now, block_id),
            )
        else:
            next_fav = 1
            conn.execute(
                """
                INSERT INTO spoken_block_stats (block_id, is_favorite, used_count, used_days_json, assisted_count, independent_count, voice_days_json, independent_topics_json, last_used_at, updated_at)
                VALUES (?, 1, 0, '[]', 0, 0, '[]', '[]', NULL, ?)
                """,
                (block_id, now),
            )
        conn.commit()
    finally:
        conn.close()
    st = get_all_spoken_block_stats().get(block_id) or {
        "is_favorite": bool(next_fav),
        "used_count": 0,
        "assisted_count": 0,
        "independent_count": 0,
        "distinct_days": 0,
        "voice_days": 0,
        "independent_topics": 0,
        "mastery_score": 0,
        "mastery_level": "new",
        "mastery_label_zh": "未用过",
        "hint_stage": "full",
        "last_used_at": None,
    }
    return {"block_id": block_id, **st}


def list_favorite_unmastered_block_ids(limit: int = 2) -> list[str]:
    stats = get_all_spoken_block_stats()
    cands = [
        (bid, st["independent_count"], st["used_count"], st.get("last_used_at") or "")
        for bid, st in stats.items()
        if st["is_favorite"] and st["mastery_level"] != "mastered"
    ]
    cands.sort(key=lambda x: (x[1], x[2], x[3]))
    return [c[0] for c in cands[:limit]]


def list_personal_spoken_blocks() -> list[dict[str, Any]]:
    conn = storage.get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM personal_spoken_blocks ORDER BY created_at DESC LIMIT 80"
        ).fetchall()
    finally:
        conn.close()
    return [dict(r) for r in rows]


def create_personal_spoken_block(
    phrase: str,
    meaning_zh: str = "",
    example_en: str = "",
    source_note: str = "",
    move: str = "custom",
) -> dict[str, Any]:
    now = utc_now_iso()
    bid = f"pb_{uuid.uuid4().hex[:8]}"
    clean_phrase = phrase.strip()
    conn = storage.get_conn()
    try:
        conn.execute(
            """
            INSERT INTO personal_spoken_blocks (id, phrase, meaning_zh, example_en, source_note, move, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (bid, clean_phrase, meaning_zh.strip(), example_en.strip(), source_note.strip(), move or "custom", now),
        )
        # Auto-favorite newly saved personal phrases so they immediately enter cross-topic recall!
        conn.execute(
            """
            INSERT INTO spoken_block_stats (block_id, is_favorite, used_count, used_days_json, assisted_count, independent_count, voice_days_json, independent_topics_json, last_used_at, updated_at)
            VALUES (?, 1, 0, '[]', 0, 0, '[]', '[]', NULL, ?)
            ON CONFLICT(block_id) DO UPDATE SET is_favorite = 1, updated_at = excluded.updated_at
            """,
            (bid, now),
        )
        conn.commit()
    finally:
        conn.close()
    return {
        "id": bid,
        "phrase": clean_phrase,
        "meaning_zh": meaning_zh.strip(),
        "example_en": example_en.strip(),
        "source_note": source_note.strip(),
        "move": move or "custom",
        "created_at": now,
    }


def delete_personal_spoken_block(block_id: str) -> bool:
    conn = storage.get_conn()
    try:
        cur = conn.execute("DELETE FROM personal_spoken_blocks WHERE id = ?", (block_id,))
        conn.execute("DELETE FROM spoken_block_stats WHERE block_id = ?", (block_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def list_want_speak_vocab_for_recall(exclude_unit_id: str = "", limit: int = 3) -> list[dict[str, Any]]:
    conn = storage.get_conn()
    try:
        rows = conn.execute(
            """
            SELECT id, word, word_key, zh, unit_id, recalled_count, last_recalled_at
            FROM reading_vocab
            WHERE status = 'to_learn' AND want_speak = 1 AND unit_id != ?
            ORDER BY recalled_count ASC, COALESCE(last_recalled_at, '') ASC, updated_at DESC
            LIMIT ?
            """,
            (exclude_unit_id or "", limit),
        ).fetchall()
    finally:
        conn.close()
    return [dict(r) for r in rows]


def record_cross_topic_vocab_recall_in_conn(conn: sqlite3.Connection, vocab_ids: list[str]) -> None:
    """Increment cross-topic active recall count for `want_speak=1` words; auto-master after 2 independent cross-topic uses!"""
    if not vocab_ids:
        return
    now = utc_now_iso()
    for vid in set(vocab_ids):
        row = conn.execute("SELECT recalled_count, status FROM reading_vocab WHERE id = ?", (vid,)).fetchone()
        if not row:
            continue
        next_rc = int(row["recalled_count"] or 0) + 1
        next_status = "mastered" if next_rc >= 2 else row["status"]
        conn.execute(
            "UPDATE reading_vocab SET recalled_count = ?, last_recalled_at = ?, status = ?, updated_at = ? WHERE id = ?",
            (next_rc, now, next_status, now, vid),
        )
