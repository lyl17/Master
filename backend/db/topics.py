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
        """
    )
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

    conn.execute("CREATE INDEX IF NOT EXISTS idx_idem_entity ON topic_idempotency(entity_id)")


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
            if "default_level" in updates and updates["default_level"] in ("B1", "B1+", "B2"):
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
            turns = (snap.get("chat") or {}).get("turns") or []
            learner_turns = [t for t in turns if t.get("role") == "learner" and not t.get("excluded")]
            coach_turns = [t for t in turns if t.get("role") == "coach"]
            last_question = coach_turns[-1]["text"] if coach_turns else None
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
                    "level": (snap.get("reading") or {}).get("level") or (snap.get("source") or {}).get("level", "B1+"),
                    "learner_turn_count": len(learner_turns),
                    "chat_goal": (snap.get("chat") or {}).get("goal", 6),
                    "last_question": last_question,
                    "has_draft": bool(snap.get("draft")),
                    "resume": snap.get("resume") or {"view": r["stage"]},
                    "drills_count": len(snap.get("drills") or []),
                    "transfers_count": len(snap.get("transfers") or []),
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
