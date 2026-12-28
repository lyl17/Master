from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from backend.topics.schemas import SKILL_LABELS, SKILLS


def local_day_for_tz(tz_name: str = "Asia/Shanghai", now_utc: datetime | None = None) -> str:
    try:
        tz = ZoneInfo(tz_name or "Asia/Shanghai")
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")
    utc = now_utc or datetime.now(timezone.utc)
    if utc.tzinfo is None:
        utc = utc.replace(tzinfo=timezone.utc)
    return utc.astimezone(tz).strftime("%Y-%m-%d")


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def summarize_expression_evidence_in_conn(
    conn: sqlite3.Connection,
    expression_id: str,
) -> dict[str, Any]:
    """
    Deterministic evaluation of an expression's independent cross-day, cross-topic reuse evidence.
    Strictly enforces every rule from docs/master-v2/05-learning.md §3:
      1. After initial learning unit, on a later local_day, in a different unit.
      2. Voice mode only; unedited raw transcript only; no uncertain/disputed ASR.
      3. No prior exposure to THIS expression in that unit before the turn occurred.
      4. Max 1 valid count per (unit_id, local_day) — picks earliest valid event per day.
      5. Mastered iff >= 3 distinct valid subsequent local days AND >= 1 distinct topic_key
         different from initial learning topic_key.
    """
    expr = conn.execute("SELECT * FROM expression_bank WHERE id=?", (expression_id,)).fetchone()
    if not expr:
        return {
            "independent_days": 0,
            "target_days": 3,
            "cross_topic_met": False,
            "needs_cross_topic": False,
            "valid_events": [],
            "initial_topic_key": None,
            "initial_unit_id": None,
            "initial_day": None,
            "derived_state": "saved",
        }

    rows = conn.execute(
        """
        SELECT e.*, u.topic_key AS unit_topic_key, u.title AS unit_title
        FROM expression_events e
        LEFT JOIN topic_units u ON u.id = e.unit_id
        WHERE e.expression_id=?
        ORDER BY e.occurred_at ASC, e.event_id ASC
        """,
        (expression_id,),
    ).fetchall()

    # Determine initial learning unit, day, topic_key, and activation timestamp (R07 fix)
    initial_unit_id: str | None = None
    initial_topic_key: str | None = None
    initial_day: str | None = None
    activated_at: str | None = expr["activated_at"] if "activated_at" in expr.keys() else None

    exposures_by_unit: dict[str, list[str]] = {}
    all_use_rows: list[dict[str, Any]] = []
    opportunities: list[dict[str, Any]] = []

    for r in rows:
        d = dict(r)
        payload = json.loads(d["payload_json"] or "{}")
        d["payload"] = payload
        if d["invalidated_at"]:
            continue
        k = d["kind"]
        if k == "source":
            if initial_unit_id is None:
                initial_unit_id = d["unit_id"]
                initial_topic_key = payload.get("initial_topic_key") or d.get("unit_topic_key")
                initial_day = payload.get("initial_day") or d["local_day"]
            if payload.get("activated") and (activated_at is None or d["occurred_at"] < activated_at):
                activated_at = d["occurred_at"]
        elif k == "exposure":
            exposures_by_unit.setdefault(d["unit_id"], []).append(d["occurred_at"])
        elif k == "opportunity":
            opportunities.append(d)
        elif k == "use":
            all_use_rows.append(d)

    # Filter valid independent uses chronologically
    valid_by_day: dict[str, dict[str, Any]] = {}
    all_valid_events: list[dict[str, Any]] = []
    used_units: set[str] = set()
    latest_event_at: str | None = activated_at or expr["added_at"]
    latest_event_kind: str = "added"

    for ev in all_use_rows:
        payload = ev["payload"]
        if ev["verdict"] != "independent":
            if ev["verdict"] == "assisted":
                if not latest_event_at or ev["occurred_at"] > latest_event_at:
                    latest_event_at = ev["occurred_at"]
                    latest_event_kind = "assisted"
            continue

        # Rule 1 (R07 fix): must be AFTER activation, after initial unit, different unit, later local_day
        if activated_at and ev["occurred_at"] < activated_at:
            continue
        if initial_unit_id and ev["unit_id"] == initial_unit_id:
            continue
        if initial_day and ev["local_day"] <= initial_day:
            continue

        # Rule 2 & 4: must be formal voice conversation, unedited raw transcript, non-help, non-trivial span
        mode = payload.get("mode", "voice")
        if mode != "voice":
            continue
        if payload.get("edited_before_submit") or payload.get("was_edited"):
            continue
        if payload.get("help_requested") or payload.get("asr_disputed"):
            continue
        span_str = str(payload.get("span") or "").strip()
        if not span_str:
            continue
        if expr["kind"] != "word" and len(re.findall(r"[A-Za-z']+", span_str)) < 2:
            continue
        if payload.get("fits_context") is not True or payload.get("pattern_used") is not True:
            continue

        # Rule 3: no prior exposure in this unit before this turn occurred
        unit_exps = exposures_by_unit.get(ev["unit_id"], [])
        if any(exp_ts <= ev["occurred_at"] for exp_ts in unit_exps):
            continue

        # Rule 5: max 1 count per unit; F18 fix: collect all valid per-unit events so cross-topic
        # checks ALL valid uses (even a later different-topic use on the same day!), while day count
        # still counts at most 1 per local_day.
        if ev["unit_id"] in used_units:
            continue
        used_units.add(ev["unit_id"])
        ev_obj = {
            "event_id": ev["event_id"],
            "unit_id": ev["unit_id"],
            "unit_title": ev.get("unit_title") or "",
            "topic_key": payload.get("topic_key") or ev.get("unit_topic_key") or "",
            "turn_id": ev["turn_id"],
            "local_day": ev["local_day"],
            "occurred_at": ev["occurred_at"],
            "span": span_str,
            "quote": payload.get("quote", ""),
            "audio_id": payload.get("audio_id"),
            "reason_zh": payload.get("reason_zh", ""),
        }
        all_valid_events.append(ev_obj)
        if ev["local_day"] not in valid_by_day:
            valid_by_day[ev["local_day"]] = ev_obj
        if not latest_event_at or ev["occurred_at"] > latest_event_at:
            latest_event_at = ev["occurred_at"]
            latest_event_kind = "independent"

    # F20 fix: track missed opportunities so scheduling retries next day (+1d)
    latest_missed_opp_at: str | None = None
    for opp in opportunities:
        if opp["unit_id"] not in used_units:
            if not latest_missed_opp_at or opp["occurred_at"] > latest_missed_opp_at:
                latest_missed_opp_at = opp["occurred_at"]
    if latest_missed_opp_at and (not latest_event_at or latest_missed_opp_at > latest_event_at):
        latest_event_at = latest_missed_opp_at
        latest_event_kind = "missed_opportunity"

    valid_events = sorted(valid_by_day.values(), key=lambda x: (x["local_day"], x["occurred_at"]))
    indep_days = len(valid_events)

    # F18 fix: check cross-topic condition across ALL valid eligible events
    distinct_topics = {e["topic_key"] for e in all_valid_events if e["topic_key"]}
    if initial_topic_key:
        cross_topic_met = any(t != initial_topic_key for t in distinct_topics)
    else:
        cross_topic_met = len(distinct_topics) >= 2

    needs_cross_topic = indep_days >= 3 and not cross_topic_met

    cur_state = expr["state"]
    if cur_state == "paused":
        derived_state = "paused"
    elif cur_state == "saved":
        derived_state = "saved"
    else:
        derived_state = "mastered" if (indep_days >= 3 and cross_topic_met) else "active"

    return {
        "independent_days": indep_days,
        "target_days": 3,
        "cross_topic_met": cross_topic_met,
        "needs_cross_topic": needs_cross_topic,
        "valid_events": valid_events,
        "initial_topic_key": initial_topic_key,
        "initial_unit_id": initial_unit_id,
        "initial_day": initial_day,
        "derived_state": derived_state,
        "latest_event_at": latest_event_at,
        "latest_event_kind": latest_event_kind,
        "opportunity_count": len(opportunities),
    }


def recompute_expression_state_in_conn(
    conn: sqlite3.Connection,
    expression_id: str,
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    """
    Recomputes an expression's `state` and `next_due_at` from scratch based on events.
    Never increments counters directly.
    """
    expr = conn.execute("SELECT * FROM expression_bank WHERE id=?", (expression_id,)).fetchone()
    if not expr:
        return None

    summary = summarize_expression_evidence_in_conn(conn, expression_id)
    derived_state = summary["derived_state"]
    indep = summary["independent_days"]
    now = now_utc or datetime.now(timezone.utc)
    base_dt = _parse_iso(summary.get("latest_event_at")) or _parse_iso(expr["added_at"]) or now

    next_due_at: str | None = expr["next_due_at"]
    manual_due_at = expr["manual_due_at"] if "manual_due_at" in expr.keys() else None
    if derived_state in ("saved", "paused", "mastered"):
        next_due_at = None
    elif manual_due_at:
        # F20 fix: honor explicit user-set next_due_at until an event supersedes it
        manual_dt = _parse_iso(manual_due_at)
        if manual_dt and manual_dt > base_dt:
            next_due_at = manual_due_at
        else:
            manual_due_at = None
            next_due_at = (base_dt + timedelta(days=1)).isoformat(timespec="seconds").replace("+00:00", "Z")
    else:
        if summary["latest_event_kind"] in ("assisted", "missed_opportunity"):
            delta_days = 1
        elif indep == 0:
            delta_days = 1
        elif indep == 1:
            delta_days = 3
        elif indep == 2:
            delta_days = 7
        else:
            delta_days = 3
        next_due_at = (base_dt + timedelta(days=delta_days)).isoformat(timespec="seconds").replace("+00:00", "Z")

    now_iso = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    conn.execute(
        "UPDATE expression_bank SET state=?, next_due_at=?, manual_due_at=?, updated_at=? WHERE id=?",
        (derived_state, next_due_at, manual_due_at, now_iso, expression_id),
    )
    row = conn.execute("SELECT * FROM expression_bank WHERE id=?", (expression_id,)).fetchone()
    out = dict(row)
    out["evidence_summary"] = summary
    return out


# ---- V2.2 Due Selection & Backlog Control ----

def _normalize_for_match(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-zA-Z0-9\s']", " ", (text or "").lower())).strip()


def _pattern_appears_in_text(pattern: str, text: str) -> bool:
    """Conservative exposure check: detect if the core lexical skeleton of a pattern appears in reading text."""
    norm_text = _normalize_for_match(text)
    if not norm_text:
        return False
    # Strip ellipsis and slot placeholders
    core = re.sub(r"(\.\.\.|…|\[[^\]]+\]|<[^>]+>|\bdoing\b|\bsomething\b|\bsomeone\b)", " ", pattern, flags=re.I)
    tokens = [t for t in _normalize_for_match(core).split() if len(t) >= 2]
    if len(tokens) < 2:
        return False
    phrase = " ".join(tokens[:4])
    return phrase in norm_text


def get_review_backlog_in_conn(
    conn: sqlite3.Connection,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    now = now_utc or datetime.now(timezone.utc)
    now_iso = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    rows = conn.execute(
        "SELECT id, next_due_at, added_at FROM expression_bank WHERE state='active' AND next_due_at IS NOT NULL AND next_due_at <= ?",
        (now_iso,),
    ).fetchall()
    overdue_count = len(rows)
    oldest_overdue_days = 0
    for r in rows:
        dt = _parse_iso(r["next_due_at"])
        if dt:
            days = max(0, int((now - dt).total_seconds() // 86400))
            if days > oldest_overdue_days:
                oldest_overdue_days = days

    seven_days_ago = (now - timedelta(days=7)).isoformat(timespec="seconds").replace("+00:00", "Z")
    added_7d = int(
        conn.execute(
            "SELECT COUNT(*) AS cnt FROM expression_bank WHERE state IN ('active','mastered') AND added_at >= ?",
            (seven_days_ago,),
        ).fetchone()["cnt"]
    )
    valid_7d = int(
        conn.execute(
            "SELECT COUNT(*) AS cnt FROM expression_events WHERE kind='use' AND verdict='independent' AND invalidated_at IS NULL AND occurred_at >= ?",
            (seven_days_ago,),
        ).fetchone()["cnt"]
    )
    pause_new_recommended = overdue_count > 4 or oldest_overdue_days > 7
    return {
        "overdue_count": overdue_count,
        "oldest_overdue_days": oldest_overdue_days,
        "added_last_7d": added_7d,
        "independent_uses_last_7d": valid_7d,
        "pause_new_recommended": pause_new_recommended,
        "weekly_new_target": 2,
    }


def select_due_expressions_in_conn(
    conn: sqlite3.Connection,
    *,
    unit_id: str,
    topic_key: str,
    skill: str,
    reading_text: str = "",
    exclude_ids: set[str] | None = None,
    now_utc: datetime | None = None,
    max_items: int = 2,
) -> dict[str, Any]:
    """
    Select 0–2 due active expressions suitable for this new conversation (V2.2).
    - Excludes expressions learned in this unit or appearing verbatim in the reading text
      (conservatively marked exposed rather than used for blind testing).
    - Prefers cross-topic candidates when an expression already has >= 2 uses on its original topic.
    - Never sacrifices conversation quality: returns empty list if none fit naturally.
    """
    now = now_utc or datetime.now(timezone.utc)
    now_iso = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    rows = conn.execute(
        "SELECT * FROM expression_bank WHERE state='active' AND (next_due_at IS NULL OR next_due_at <= ?)",
        (now_iso,),
    ).fetchall()

    excluded = set(exclude_ids or set())
    candidates: list[tuple[tuple[int, int, int, str], dict[str, Any]]] = []
    exposed_by_reading: list[str] = []

    for r in rows:
        eid = r["id"]
        if eid in excluded:
            continue
        summary = summarize_expression_evidence_in_conn(conn, eid)
        if summary.get("initial_unit_id") == unit_id:
            continue
        if reading_text and _pattern_appears_in_text(r["pattern"], reading_text):
            exposed_by_reading.append(eid)
            continue

        # Topic fit: general communicative frames (chunks) fit almost any topic;
        # domain-specific words only if they match topic or are general.
        is_cross_topic = bool(topic_key and summary.get("initial_topic_key") != topic_key)
        if summary.get("needs_cross_topic") and not is_cross_topic:
            continue

        due_dt = _parse_iso(r["next_due_at"])
        overdue_days = max(0, int((now - due_dt).total_seconds() // 86400)) if due_dt else 0
        priority = (
            1 if (summary.get("needs_cross_topic") and is_cross_topic) else 0,
            1 if is_cross_topic else 0,
            overdue_days,
            -(summary["independent_days"]),
            r["updated_at"],
        )
        item = dict(r)
        item["evidence_summary"] = summary
        candidates.append((priority, item))  # type: ignore[arg-type]

    candidates.sort(key=lambda x: x[0], reverse=True)
    selected = [c[1] for c in candidates[: max(0, min(2, max_items))]]
    backlog = get_review_backlog_in_conn(conn, now_utc=now)
    return {
        "selected": selected,
        "exposed_by_reading": exposed_by_reading,
        "backlog": backlog,
        "suggested_topic_hint": (
            "你有到期旧表达正等待换个新场景使用，下次可以换一个不同领域的话题聊聊。"
            if not selected and backlog["overdue_count"] > 0
            else None
        ),
    }


# ---- V2.3 Evidence-Based Weekly Report & Skill Observation ----

def build_weekly_report_in_conn(
    conn: sqlite3.Connection,
    end_day: str | None = None,
    tz_name: str = "Asia/Shanghai",
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """
    Build the V2.3 weekly report strictly from real evidence:
    - Exact 7-day local date window [end_day - 6d, end_day] (plus previous 7d window for comparison).
    - Reads ALL V1 sessions in window (NOT capped at 80!) and filters out false_positive verdicts.
    - Three focused conclusions with drill-down evidence:
      1. Now able to say independently (reused expressions this week with first vs latest quote).
      2. Recurring patterns (top grammar tag + top non-false-positive phoneme pattern across >= 2 distinct days).
      3. What to practice next (28-day skill observation requiring >= 3 units & >= 2 struggles before flagging weak spot).
    """
    try:
        tz = ZoneInfo(tz_name or "Asia/Shanghai")
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")
        tz_name = "Asia/Shanghai"

    if end_day:
        end_date = datetime.strptime(end_day, "%Y-%m-%d").date()
    else:
        end_date = datetime.strptime(local_day_for_tz(tz_name, now_utc=now_utc), "%Y-%m-%d").date()

    start_date = end_date - timedelta(days=6)
    prev_end_date = start_date - timedelta(days=1)
    prev_start_date = prev_end_date - timedelta(days=6)
    obs_28_start = end_date - timedelta(days=27)

    start_s = start_date.isoformat()
    end_s = end_date.isoformat()
    prev_start_s = prev_start_date.isoformat()
    prev_end_s = prev_end_date.isoformat()
    obs_28_s = obs_28_start.isoformat()

    # 1. Independent cross-day reused expressions in this 7-day window (and 28-day cross-topic KPI)
    all_expr_rows = conn.execute("SELECT * FROM expression_bank").fetchall()
    reused_this_week: list[dict[str, Any]] = []
    reused_prev_week_ids: set[str] = set()
    cross_topic_28d_ids: set[str] = set()

    for er in all_expr_rows:
        eid = er["id"]
        summary = summarize_expression_evidence_in_conn(conn, eid)
        valid = summary["valid_events"]
        init_topic = summary.get("initial_topic_key")

        # Find first source quote
        src_row = conn.execute(
            "SELECT payload_json, unit_id, local_day FROM expression_events WHERE expression_id=? AND kind='source' AND invalidated_at IS NULL ORDER BY occurred_at ASC LIMIT 1",
            (eid,),
        ).fetchone()
        first_quote = ""
        first_unit_id = summary.get("initial_unit_id")
        if src_row:
            sp = json.loads(src_row["payload_json"] or "{}")
            first_quote = sp.get("quote") or sp.get("example") or er["pattern"]

        week_hits = [ev for ev in valid if start_s <= ev["local_day"] <= end_s]
        prev_hits = [ev for ev in valid if prev_start_s <= ev["local_day"] <= prev_end_s]
        if prev_hits:
            reused_prev_week_ids.add(eid)

        for ev in valid:
            if obs_28_s <= ev["local_day"] <= end_s and init_topic and ev["topic_key"] and ev["topic_key"] != init_topic:
                cross_topic_28d_ids.add(eid)

        if week_hits:
            latest = week_hits[-1]
            reused_this_week.append(
                {
                    "expression_id": eid,
                    "pattern": er["pattern"],
                    "meaning_zh": er["meaning_zh"],
                    "state": er["state"],
                    "independent_days": summary["independent_days"],
                    "cross_topic_met": summary["cross_topic_met"],
                    "first_quote": first_quote,
                    "first_unit_id": first_unit_id,
                    "latest_quote": latest["quote"],
                    "latest_span": latest["span"],
                    "latest_unit_id": latest["unit_id"],
                    "latest_unit_title": latest["unit_title"],
                    "latest_turn_id": latest["turn_id"],
                    "latest_audio_id": latest["audio_id"],
                    "latest_day": latest["local_day"],
                }
            )

    # 2. Recurring grammar patterns & 28d skill observations (F22 fix: include archived units,
    # use actual review/turn event dates instead of updated_at, exclude stale reviews & non-grammar cards!)
    unit_rows = conn.execute("SELECT * FROM topic_units").fetchall()
    grammar_by_tag: dict[str, dict[str, Any]] = {}
    skill_stats_28d: dict[str, dict[str, Any]] = {
        s: {"skill": s, "label": SKILL_LABELS[s], "units": 0, "struggles": 0, "completed": 0, "unit_ids": []}
        for s in SKILLS
    }
    units_in_week = 0
    drilled_units_28d = 0
    drilled_and_transferred_28d = 0

    for ur in unit_rows:
        snap = json.loads(ur["snapshot_json"] or "{}")
        turns = [
            t for t in ((snap.get("chat") or {}).get("turns") or [])
            if t.get("role") == "learner" and not t.get("excluded")
        ]
        review = snap.get("review") or {}
        transfers = snap.get("transfers") or []
        drills = snap.get("drills") or []

        # Determine true activity date from actual review/turn/creation timestamp (NOT arbitrary rename/archive updated_at!)
        ev_ts = (
            review.get("created_at")
            or (turns[-1].get("created_at") if turns else None)
            or (transfers[-1].get("created_at") if transfers else None)
            or ur["created_at"]
        )
        dt = _parse_iso(ev_ts)
        if not dt:
            continue
        u_day = dt.astimezone(tz).strftime("%Y-%m-%d")

        if start_s <= u_day <= end_s:
            units_in_week += 1
            if review and not review.get("stale"):
                cards = review.get("cards") or []
                for c in cards:
                    # F22 fix: only accepted minimal-correction grammar cards count as recurring grammar errors!
                    if c.get("category") != "grammar" or c.get("ignored"):
                        continue
                    tag = (c.get("tag") or "expression").strip()
                    entry = grammar_by_tag.setdefault(
                        tag,
                        {
                            "tag": tag,
                            "point": c.get("point") or tag,
                            "days": set(),
                            "unit_ids": set(),
                            "examples": [],
                        },
                    )
                    entry["days"].add(u_day)
                    entry["unit_ids"].add(ur["id"])
                    if len(entry["examples"]) < 3:
                        entry["examples"].append(
                            {
                                "unit_id": ur["id"],
                                "unit_title": ur["title"],
                                "turn_id": c.get("turn_id"),
                                "quote": c.get("quote", ""),
                                "minimal": c.get("minimal", ""),
                                "day": u_day,
                            }
                        )

        if obs_28_s <= u_day <= end_s:
            sk = ur["skill"]
            if sk in skill_stats_28d:
                if drills:
                    drilled_units_28d += 1
                    if any(tr.get("answer_text") for tr in transfers):
                        drilled_and_transferred_28d += 1
                if turns or transfers:
                    st = skill_stats_28d[sk]
                    st["units"] += 1
                    st["unit_ids"].append(ur["id"])
                    used_help = any(t.get("help_requested") for t in turns) or bool(snap.get("hints_used"))
                    grammar_cards = (
                        [
                            c for c in (review.get("cards") or [])
                            if c.get("category") == "grammar" and not c.get("ignored")
                        ]
                        if (review and not review.get("stale"))
                        else []
                    )
                    transfer_clear = all(
                        (tr.get("feedback") or {}).get("clear") is not False
                        for tr in transfers
                        if tr.get("feedback")
                    )
                    if used_help or len(grammar_cards) >= 2 or not transfer_clear:
                        st["struggles"] += 1
                    else:
                        st["completed"] += 1

    recurring_grammar: list[dict[str, Any]] = []
    for entry in grammar_by_tag.values():
        distinct_days = len(entry["days"])
        if distinct_days >= 2:
            recurring_grammar.append(
                {
                    "tag": entry["tag"],
                    "point": entry["point"],
                    "distinct_days": distinct_days,
                    "unit_count": len(entry["unit_ids"]),
                    "examples": entry["examples"],
                }
            )
    recurring_grammar.sort(key=lambda x: (x["distinct_days"], x["unit_count"]), reverse=True)

    # 3. Recurring pronunciation issues across ALL V1 sessions in [start_s, end_s] (NO 80-session cap!)
    sess_rows = conn.execute(
        """
        SELECT s.id, s.material_id, s.top_issues_json, s.issue_verdicts_json, s.created_at, m.title AS material_title
        FROM sessions s
        JOIN materials m ON m.id = s.material_id
        ORDER BY s.created_at DESC
        """
    ).fetchall()

    phoneme_agg: dict[str, dict[str, Any]] = {}
    sessions_in_week = 0
    for sr in sess_rows:
        s_dt = _parse_iso(sr["created_at"])
        if not s_dt:
            continue
        s_day = s_dt.astimezone(tz).strftime("%Y-%m-%d")
        if not (start_s <= s_day <= end_s):
            continue
        sessions_in_week += 1
        issues = json.loads(sr["top_issues_json"] or "[]")
        verdicts = json.loads(sr["issue_verdicts_json"] or "{}")
        # Deduplicate repeated recordings of the exact same word/issue on the same day -> track distinct days & words
        for iss in issues:
            if verdicts.get(iss.get("id", "")) == "false_positive":
                continue
            pd = iss.get("phoneme_deviation")
            if not pd or not pd.get("target"):
                continue
            target = str(pd["target"])
            actual = pd.get("actual")
            key = f"{target}->{actual or 'low'}"
            word = (iss.get("word") or "").strip().lower()
            entry = phoneme_agg.setdefault(
                key,
                {
                    "target_ipa": target,
                    "actual_ipa": actual,
                    "days": set(),
                    "words": set(),
                    "session_ids": set(),
                    "occurrences": 0,
                    "sample_session_id": sr["id"],
                    "sample_material_title": sr["material_title"],
                },
            )
            entry["days"].add(s_day)
            if word:
                entry["words"].add(word)
            entry["session_ids"].add(sr["id"])
            entry["occurrences"] += 1

    recurring_phonemes: list[dict[str, Any]] = []
    for entry in phoneme_agg.values():
        distinct_days = len(entry["days"])
        if distinct_days >= 2:
            label = (
                f"/{entry['target_ipa']}/ 多次被评为偏近 /{entry['actual_ipa']}/"
                if entry["actual_ipa"]
                else f"/{entry['target_ipa']}/ 多次评分偏低"
            )
            recurring_phonemes.append(
                {
                    "label": label,
                    "target_ipa": entry["target_ipa"],
                    "actual_ipa": entry["actual_ipa"],
                    "distinct_days": distinct_days,
                    "distinct_words": sorted(entry["words"])[:6],
                    "distinct_word_count": len(entry["words"]),
                    "session_count": len(entry["session_ids"]),
                    "sample_session_id": entry["sample_session_id"],
                    "sample_material_title": entry["sample_material_title"],
                }
            )
    recurring_phonemes.sort(
        key=lambda x: (x["distinct_days"], x["distinct_word_count"], x["session_count"]),
        reverse=True,
    )

    # 4. Opportunity independent-use rate (28d) — F22 fix: scope numerator to same 28d window & AFTER opportunity!
    opp_rows = conn.execute(
        "SELECT expression_id, unit_id, MIN(occurred_at) AS first_opp_at FROM expression_events WHERE kind='opportunity' AND invalidated_at IS NULL AND local_day >= ? AND local_day <= ? GROUP BY expression_id, unit_id",
        (obs_28_s, end_s),
    ).fetchall()
    opp_hits = 0
    for r in opp_rows:
        summary = summarize_expression_evidence_in_conn(conn, r["expression_id"])
        if any(
            ev["unit_id"] == r["unit_id"]
            and obs_28_s <= ev["local_day"] <= end_s
            and ev["occurred_at"] >= r["first_opp_at"]
            for ev in summary["valid_events"]
        ):
            opp_hits += 1
    opp_pairs_count = len(opp_rows)

    # 5. Next-step skill recommendation (strictly >= 3 units AND >= 2 struggles before labeling weak area!)
    weak_candidates = [
        st for st in skill_stats_28d.values() if st["units"] >= 3 and st["struggles"] >= 2
    ]
    weak_candidates.sort(key=lambda x: (x["struggles"], x["units"]), reverse=True)
    unobserved = [st for st in skill_stats_28d.values() if st["units"] == 0]
    observed = [st for st in skill_stats_28d.values() if st["units"] > 0]

    if weak_candidates:
        pick = weak_candidates[0]
        recommendation = {
            "has_sufficient_evidence": True,
            "skill": pick["skill"],
            "skill_label": pick["label"],
            "reason_zh": f"近 28 天你在「{pick['label']}」练了 {pick['units']} 个主题，其中 {pick['struggles']} 次需要提示或反复修改，最近常卡在这里。",
            "suggested_task_zh": f"选一个你熟悉的日常话题，围绕「{pick['label']}」先不看提示说 3–5 轮。",
            "evidence_unit_ids": pick["unit_ids"][-3:],
        }
    elif unobserved:
        pick = unobserved[0]
        recommendation = {
            "has_sufficient_evidence": False,
            "skill": pick["skill"],
            "skill_label": pick["label"],
            "reason_zh": (
                f"当前样本还不多（已练过 {len(observed)} 项能力），「{pick['label']}」还没练到，适合轮换试试。"
                if observed
                else f"样本还不够判断弱项，先从「{pick['label']}」聊一个你感兴趣的话题开始吧。"
            ),
            "suggested_task_zh": f"用你喜欢的主题试试「{pick['label']}」，随时可以改选其他目标。",
            "evidence_unit_ids": [],
        }
    else:
        least = min(skill_stats_28d.values(), key=lambda x: x["units"])
        recommendation = {
            "has_sufficient_evidence": False,
            "skill": least["skill"],
            "skill_label": least["label"],
            "reason_zh": f"各项能力都已尝试过且暂无连续卡点，可以再挑一个新话题巩固「{least['label']}」。",
            "suggested_task_zh": f"换一个新场景练习「{least['label']}」。",
            "evidence_unit_ids": least["unit_ids"][-2:],
        }

    backlog = get_review_backlog_in_conn(conn, now_utc=now_utc)
    weakness_summary = summarize_weaknesses_in_conn(conn, now_utc=now_utc)

    return {
        "window": {
            "start_day": start_s,
            "end_day": end_s,
            "prev_start_day": prev_start_s,
            "prev_end_day": prev_end_s,
            "timezone": tz_name,
        },
        "counts": {
            "units_this_week": units_in_week,
            "sessions_this_week": sessions_in_week,
            "reused_this_week": len(reused_this_week),
            "reused_prev_week": len(reused_prev_week_ids),
            "cross_topic_reused_28d": len(cross_topic_28d_ids),
            "opportunity_hits_28d": opp_hits,
            "opportunity_total_28d": opp_pairs_count,
            "transfer_after_drill_hits_28d": drilled_and_transferred_28d,
            "transfer_after_drill_total_28d": drilled_units_28d,
        },
        "backlog": backlog,
        "weakness_summary": weakness_summary,
        "can_say_independently": reused_this_week,
        "recurring_patterns": {
            "top_grammar": recurring_grammar[0] if recurring_grammar else None,
            "grammar_list": recurring_grammar[:5],
            "top_phoneme": recurring_phonemes[0] if recurring_phonemes else None,
            "phoneme_list": recurring_phonemes[:5],
        },
        "skill_observations": list(skill_stats_28d.values()),
        "next_recommendation": recommendation,
    }


# ---- Weakness / Recurring Error Pattern Scheduler (V2.4 P2 — hardened per V2.4-REVIEW §4.4) ----

# Cadence strictly relative to latest_error_day: D+1, D+3, D+7 (NOT compounding 1 -> 4 -> 11!)
WEAKNESS_CADENCE_DAYS = [1, 3, 7]


def recompute_weakness_state_in_conn(
    conn: sqlite3.Connection,
    weakness_id: str,
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    """
    Deterministically recompute occurrences, examples, clean_streak_days & state for a weakness pattern:
      - Ignores invalidated events (invalidated_at IS NOT NULL).
      - Rebuilds example_wrong & example_fix from the latest live 'error' event (P0-4 safety).
      - Counts distinct local_days with kind='clean_pass' strictly AFTER latest_error_day
        (NO same-day clean credit on the day the error happened!).
      - Stabilizes when distinct clean days >= target_clean_days (default 3).
      - Schedules next_due_at strictly relative to latest_error_at: D+1, D+3, D+7.
    """
    row = conn.execute("SELECT * FROM weakness_patterns WHERE id=?", (weakness_id,)).fetchone()
    if not row:
        return None
    utc_now = now_utc or datetime.now(timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=timezone.utc)
    now_iso = utc_now.isoformat(timespec="seconds").replace("+00:00", "Z")

    events = conn.execute(
        """
        SELECT rowid, * FROM weakness_events
        WHERE weakness_id=? AND invalidated_at IS NULL
        ORDER BY occurred_at ASC, rowid ASC
        """,
        (weakness_id,),
    ).fetchall()

    latest_err_at = ""
    latest_err_day = ""
    latest_err_rowid = -1
    latest_quote = ""
    latest_fix = ""
    error_count = 0
    for ev in events:
        if ev["kind"] == "error":
            error_count += 1
            if (ev["occurred_at"], ev["rowid"]) >= (latest_err_at, latest_err_rowid):
                latest_err_at = ev["occurred_at"]
                latest_err_day = ev["local_day"] or ""
                latest_err_rowid = ev["rowid"]
                if ev["quote"]:
                    latest_quote = ev["quote"]
                if ev["fix"]:
                    latest_fix = ev["fix"]

    clean_days: set[str] = set()
    for ev in events:
        if ev["kind"] == "clean_pass":
            # Strictly later local_day than latest error (same-day recovery is practice, not cross-day recall!)
            if latest_err_rowid < 0:
                clean_days.add(ev["local_day"])
            elif ev["local_day"] > latest_err_day and (ev["occurred_at"], ev["rowid"]) > (latest_err_at, latest_err_rowid):
                clean_days.add(ev["local_day"])

    streak = len(clean_days)
    target = int(row["target_clean_days"] or 3)
    curr_state = row["state"]

    if curr_state == "paused":
        next_state = "paused"
        next_due = row["next_due_at"]
    elif streak >= target:
        next_state = "stabilized"
        next_due = None
    else:
        next_state = "active"
        days_ahead = WEAKNESS_CADENCE_DAYS[min(streak, len(WEAKNESS_CADENCE_DAYS) - 1)]
        base_dt = _parse_iso(latest_err_at) if latest_err_at else utc_now
        if base_dt is None:
            base_dt = utc_now
        next_due = (base_dt + timedelta(days=days_ahead)).isoformat(timespec="seconds").replace("+00:00", "Z")

    conn.execute(
        """
        UPDATE weakness_patterns
        SET state=?,
            clean_streak_days=?,
            occurrences=?,
            example_wrong=?,
            example_fix=?,
            next_due_at=?,
            updated_at=?
        WHERE id=?
        """,
        (
            next_state,
            streak,
            error_count,
            latest_quote[:260],
            latest_fix[:260],
            next_due,
            now_iso,
            weakness_id,
        ),
    )
    updated = conn.execute("SELECT * FROM weakness_patterns WHERE id=?", (weakness_id,)).fetchone()
    return dict(updated) if updated else None


def record_weakness_error_in_conn(
    conn: sqlite3.Connection,
    *,
    unit_id: str,
    category: str,
    pattern_key: str,
    label_zh: str,
    quote: str,
    fix: str,
    local_day: str,
    evidence_suffix: str,
    source_ref: str = "",
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """
    §4.4 fix: insert unique weakness_event FIRST; only recompute exact occurrences from live events
    so duplicate evidence_key calls NEVER double-count occurrences!
    """
    from backend.db import topics as topics_db

    utc_now = now_utc or datetime.now(timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=timezone.utc)
    now_iso = utc_now.isoformat(timespec="seconds").replace("+00:00", "Z")
    due_iso = (utc_now + timedelta(days=1)).isoformat(timespec="seconds").replace("+00:00", "Z")

    wk = topics_db.upsert_weakness_in_conn(
        conn,
        category=category,
        pattern_key=pattern_key,
        label_zh=label_zh,
        example_wrong=quote,
        example_fix=fix,
        now_iso=now_iso,
        next_due_at=due_iso,
        increment_occurrences=False,
    )
    ev_key = f"werr/{unit_id}/{wk['id']}/{evidence_suffix}"
    _, inserted = topics_db.record_weakness_event_in_conn(
        conn,
        weakness_id=wk["id"],
        unit_id=unit_id,
        kind="error",
        evidence_key=ev_key,
        local_day=local_day,
        quote=quote,
        fix=fix,
        source_ref=source_ref,
        occurred_at=now_iso,
    )
    if inserted:
        return recompute_weakness_state_in_conn(conn, wk["id"], now_utc=utc_now) or wk
    row = conn.execute("SELECT * FROM weakness_patterns WHERE id=?", (wk["id"],)).fetchone()
    return dict(row) if row else wk


def record_weakness_clean_pass_in_conn(
    conn: sqlite3.Connection,
    *,
    weakness_id: str,
    unit_id: str,
    local_day: str,
    quote: str = "",
    source_ref: str = "",
    evidence_suffix: str = "clean",
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    """
    §4.4 fix: record a clean_pass event ONLY if evidence is verifiable and strictly on a later
    local_day than the latest error (same-day credit is rejected inside recompute_weakness_state_in_conn).
    """
    from backend.db import topics as topics_db

    exists = conn.execute("SELECT * FROM weakness_patterns WHERE id=?", (weakness_id,)).fetchone()
    if not exists or exists["state"] == "paused":
        return None
    utc_now = now_utc or datetime.now(timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=timezone.utc)
    now_iso = utc_now.isoformat(timespec="seconds").replace("+00:00", "Z")
    ev_key = f"wpass/{unit_id}/{weakness_id}/{local_day}/{evidence_suffix}"
    _, inserted = topics_db.record_weakness_event_in_conn(
        conn,
        weakness_id=weakness_id,
        unit_id=unit_id,
        kind="clean_pass",
        evidence_key=ev_key,
        local_day=local_day,
        quote=quote,
        source_ref=source_ref,
        occurred_at=now_iso,
    )
    if inserted:
        return recompute_weakness_state_in_conn(conn, weakness_id, now_utc=utc_now)
    row = conn.execute("SELECT * FROM weakness_patterns WHERE id=?", (weakness_id,)).fetchone()
    return dict(row) if row else None


def invalidate_weakness_events_for_source_in_conn(
    conn: sqlite3.Connection,
    unit_id: str,
    source_ref: str,
) -> list[str]:
    """§4.4 fix: when a learner turn is edited/excluded, invalidate linked weakness_events and recompute."""
    if not source_ref:
        return []
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    rows = conn.execute(
        "SELECT DISTINCT weakness_id FROM weakness_events WHERE unit_id=? AND source_ref=? AND invalidated_at IS NULL",
        (unit_id, source_ref),
    ).fetchall()
    wids = [r["weakness_id"] for r in rows]
    if not wids:
        return []
    conn.execute(
        "UPDATE weakness_events SET invalidated_at=? WHERE unit_id=? AND source_ref=? AND invalidated_at IS NULL",
        (now_iso, unit_id, source_ref),
    )
    for wid in wids:
        recompute_weakness_state_in_conn(conn, wid)
    return wids


def select_due_weaknesses_in_conn(
    conn: sqlite3.Connection,
    *,
    limit: int = 2,
    include_active_fallback: bool = False,
    now_utc: datetime | None = None,
) -> list[dict[str, Any]]:
    """
    Pick up to `limit` due active weakness patterns (next_due_at <= now).
    """
    utc_now = now_utc or datetime.now(timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=timezone.utc)
    now_iso = utc_now.isoformat(timespec="seconds").replace("+00:00", "Z")

    due_rows = conn.execute(
        """
        SELECT * FROM weakness_patterns
        WHERE state = 'active' AND (next_due_at IS NULL OR next_due_at <= ?)
        ORDER BY occurrences DESC, COALESCE(next_due_at, '0000') ASC
        LIMIT ?
        """,
        (now_iso, limit),
    ).fetchall()
    picked = [dict(r) for r in due_rows]
    if len(picked) < limit and include_active_fallback:
        picked_ids = {p["id"] for p in picked}
        more = conn.execute(
            """
            SELECT * FROM weakness_patterns
            WHERE state = 'active'
            ORDER BY occurrences DESC, updated_at DESC
            LIMIT ?
            """,
            (limit + len(picked_ids),),
        ).fetchall()
        for r in more:
            if r["id"] not in picked_ids and len(picked) < limit:
                picked.append(dict(r))
                picked_ids.add(r["id"])
    return picked


def summarize_weaknesses_in_conn(
    conn: sqlite3.Connection,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    utc_now = now_utc or datetime.now(timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=timezone.utc)
    now_iso = utc_now.isoformat(timespec="seconds").replace("+00:00", "Z")
    rows = conn.execute(
        "SELECT * FROM weakness_patterns ORDER BY occurrences DESC, updated_at DESC"
    ).fetchall()
    active = [dict(r) for r in rows if r["state"] == "active"]
    due = [r for r in active if not r["next_due_at"] or r["next_due_at"] <= now_iso]
    stabilized = [dict(r) for r in rows if r["state"] == "stabilized"]
    # UI #6 fix: prioritize actually due items in top_active so TopicHome banner matches due_count!
    due_ids = {d["id"] for d in due}
    ordered_active = due + [a for a in active if a["id"] not in due_ids]
    return {
        "active_count": len(active),
        "due_count": len(due),
        "stabilized_count": len(stabilized),
        "top_active": ordered_active[:4],
    }


def select_one_unexposed_due_weakness_in_conn(
    conn: sqlite3.Connection,
    *,
    local_day: str,
    exclude_unit_id: str | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any] | None:
    """
    V2.5 §6.2: Freeze at most ONE due weakness per daily chat session, prioritizing recurring
    patterns (occurrences >= 2) and excluding any weakness already exposed today in daytime
    writing/demo/hints across units so blind recall is never spoiled.
    """
    candidates = select_due_weaknesses_in_conn(conn, limit=10, now_utc=now_utc, include_active_fallback=False)
    if not candidates:
        return None

    exposed_wids: set[str] = set()
    exposed_cats: set[str] = set()
    rows_ev = conn.execute(
        "SELECT DISTINCT weakness_id FROM weakness_events WHERE local_day = ? AND invalidated_at IS NULL",
        (local_day,),
    ).fetchall()
    for r in rows_ev:
        exposed_wids.add(r["weakness_id"])

    rows_u = conn.execute(
        "SELECT id, snapshot_json FROM topic_units WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 30"
    ).fetchall()
    for r in rows_u:
        if exclude_unit_id and r["id"] == exclude_unit_id:
            continue
        try:
            snap = json.loads(r["snapshot_json"])
        except Exception:
            continue
        daily = snap.get("daily") or {}
        contact = daily.get("contact") or {}
        if contact.get("day") != local_day:
            continue
        wa = daily.get("write_audit") or {}
        for it in wa.get("items") or []:
            for tag in it.get("error_tags") or []:
                exposed_cats.add(str(tag))

    ranked = sorted(
        candidates,
        key=lambda w: (
            0 if int(w.get("occurrences", 1)) >= 2 else 1,
            -int(w.get("occurrences", 1)),
            w.get("next_due_at") or "",
        ),
    )
    for w in ranked:
        if w["id"] in exposed_wids:
            continue
        if w.get("category") in exposed_cats:
            continue
        return w
    return None
