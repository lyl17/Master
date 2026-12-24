from __future__ import annotations

import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Any

from fastapi import UploadFile

from backend.core.audio_utils import convert_to_wav16k, get_audio_duration, validate_audio_quality
from backend.core.reference_service import analyze_material_reference_safe, create_material_from_wav_in_conn
from backend.db import storage, topics as topics_db
from backend.plugins import article_search, azure_tts, groq_asr
from backend.topics import coach, reading, scheduler
from backend.topics.schemas import (
    CreateDrillRequest,
    CreateTopicRequest,
    CreateTransferRequest,
    CreateTurnRequest,
    DismissEventRequest,
    ExposureRequest,
    FinishTopicRequest,
    HintRequest,
    PatchExpressionRequest,
    PatchReadingRequest,
    PatchTopicRequest,
    PatchTurnRequest,
    PrepareReadingRequest,
    QuestionRequest,
    ReviewRequest,
    SaveExpressionRequest,
    SettleTopicRequest,
    SpeechRequest,
    TranscribeDraftRequest,
    TransferAnswerRequest,
    raise_topic_error,
)

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB
MAX_CHAT_TURNS = 8
UNFILLED_SLOT_RE = re.compile(r"(\.\.\.|…|\[[^\]]+\]|<[^>]+>|___)")
VALID_HTTP_URL_RE = re.compile(r"^https?://\S+$", re.I)


# ---- R06: Explicit External Data Consent Gate ----

def get_external_consent(settings: dict[str, str] | None = None) -> dict[str, Any]:
    cfg = settings if settings is not None else storage.get_all_settings()
    ack = (cfg.get("external_consent_ack") or "").strip()
    raw_scopes = (cfg.get("external_consent_scopes") or "").strip()
    scopes = [s.strip() for s in raw_scopes.split(",") if s.strip()]
    if ack == "1" and not scopes:
        scopes = ["llm", "asr", "tts", "search"]
    return {
        "acknowledged": bool(ack == "1" or scopes),
        "scopes": sorted(set(scopes)),
    }


def has_external_consent(settings: dict[str, str], scope: str) -> bool:
    c = get_external_consent(settings)
    if "all" in c["scopes"] or scope in c["scopes"]:
        return True
    return False


def require_external_consent(
    settings: dict[str, str],
    scope: str,
    *,
    unit_id: str | None = None,
    revision: int | None = None,
) -> None:
    if has_external_consent(settings, scope):
        return
    scope_info = {
        "llm": (settings.get("llm_provider") or "gemini", "文章正文、对话文本或学习指令"),
        "asr": ("Groq Whisper", "当前一段语音录音（WAV）"),
        "tts": ("Azure Speech TTS", "当前选中的英文整句文本"),
        "search": (settings.get("search_provider") or "search", "精简的主题检索关键词与时间窗口"),
    }
    target, data_desc = scope_info.get(scope, ("外部云服务", "当前操作所需文本或音频"))
    raise_topic_error(
        403,
        "CONSENT_REQUIRED",
        f"首次调用外部服务前需要你的确认：将向 {target} 发送「{data_desc}」。你也可以拒绝并继续使用离线阅读与本地波形对比。",
        retryable=False,
        unit_id=unit_id,
        revision=revision,
        extra={"consent_scope": scope, "consent_target": target, "consent_data": data_desc},
    )


def save_external_consent(scopes: list[str], revoke: bool = False) -> dict[str, Any]:
    allowed = {"llm", "asr", "tts", "search", "all"}
    if revoke:
        storage.save_settings({"external_consent_ack": "", "external_consent_scopes": ""})
        return get_external_consent()
    clean = sorted({s.strip().lower() for s in scopes if s.strip().lower() in allowed})
    if not clean:
        clean = ["llm", "asr", "tts", "search"]
    storage.save_settings(
        {
            "external_consent_ack": "1",
            "external_consent_scopes": ",".join(clean),
        }
    )
    return get_external_consent()


def _sanitize_http_url(raw: str | None) -> str:
    s = (raw or "").strip()
    return s if VALID_HTTP_URL_RE.match(s) else ""


def parse_if_match(if_match: str | None) -> int | None:
    if not if_match:
        return None
    cleaned = if_match.strip().strip('"').strip("'").lstrip("W/").strip('"')
    if not cleaned:
        return None
    try:
        return int(cleaned)
    except ValueError:
        raise_topic_error(400, "INVALID_IF_MATCH", f"无效的 If-Match 版本号：{if_match}")
        return None


def _capabilities() -> dict[str, Any]:
    pub = storage.get_public_settings()
    cfg = pub["configured"]
    consent = get_external_consent()
    return {
        "llm_ready": cfg["llm_any"],
        "search_ready": cfg["search_ready"],
        "tts_ready": cfg["tts_ready"],
        "asr_ready": cfg["asr_ready"],
        "azure_ready": cfg["azure"],
        "default_voice": pub["values"].get("tts_voice") or azure_tts.DEFAULT_VOICE,
        "coach_auto_play": pub["values"].get("coach_auto_play") == "1",
        "external_consent": consent,
    }


def sanitize_unit_for_client(unit: dict[str, Any]) -> dict[str, Any]:
    """
    Hide internal due targets (`chat.hidden_due`) while conversation is still active
    so blind cross-topic recall is never spoiled on the client.
    """
    out = dict(unit)
    snap = json.loads(json.dumps(unit["snapshot"]))
    chat = snap.get("chat") or {}
    if unit["stage"] in ("draft", "reading", "chat"):
        chat.pop("hidden_due", None)
        for t in chat.get("turns") or []:
            if t.get("role") == "coach":
                t.pop("opportunity_candidates", None)
    snap["chat"] = chat

    # Attach current material existence status on drills without mutating DB
    drills = snap.get("drills") or []
    if drills:
        for d in drills:
            mid = d.get("material_id")
            if mid:
                mat = storage.get_material(int(mid))
                if not mat:
                    d["material_stale"] = True
                    d["material_missing"] = True
                else:
                    d["material_missing"] = False
                    d["material_stale"] = (mat.get("transcript") or "").strip() != (d.get("text") or "").strip()
    out["snapshot"] = snap
    out["capabilities"] = _capabilities()
    return out


# ---- Create Topic Unit ----

def create_topic_unit(body: CreateTopicRequest, idem_key: str = "") -> tuple[dict[str, Any], int]:
    fp = topics_db.make_fingerprint(body.model_dump())
    route = "POST:/api/topics"
    conn = storage.get_conn()
    reserved = False
    try:
        # R09 fix: atomic idempotency reservation inside SQLite so concurrent identical creates produce 1 unit!
        res_status, cached_resp, code = topics_db.reserve_idempotency(conn, idem_key, route, fp)
        if res_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的请求参数。")
        if res_status == "hit" and cached_resp is not None:
            return cached_resp, code
        if res_status == "in_progress":
            raise_topic_error(409, "OPERATION_IN_PROGRESS", "相同请求正在处理中，请稍候刷新。", retryable=True)
        reserved = bool(idem_key)

        # F03 fix: cloning an existing unit via origin_id preserves source + current reading cleanly
        origin_unit = topics_db.get_unit_in_conn(conn, body.origin_id) if body.origin_id else None
        source: dict[str, Any] = {
            "kind": body.kind,
            "input": (body.input or "").strip(),
            "level": body.level,
            "locale": "en-US",
            "version": 1,
        }
        title = (body.title or "").strip()
        topic_key = (body.topic_key or "").strip()
        initial_reading: dict[str, Any] | None = None

        if origin_unit and not body.input and not body.candidate_id and body.material_id is None:
            orig_snap = origin_unit["snapshot"]
            source = json.loads(json.dumps(orig_snap.get("source") or source))
            orig_reading = orig_snap.get("reading")
            if orig_reading:
                initial_reading = json.loads(json.dumps(orig_reading))
                initial_reading["version"] = 1
                initial_reading["feedback"] = None
            title = title or origin_unit["title"]
            topic_key = topic_key or origin_unit["topic_key"]
        elif body.kind == "search":
            if not body.candidate_id:
                raise_topic_error(400, "MISSING_CANDIDATE", "请选择一篇文章候选后再进入阅读。")
            cand = topics_db.get_discovery_candidate(body.candidate_id)
            if not cand:
                raise_topic_error(404, "CANDIDATE_EXPIRED", "候选文章已过期，请重新检索后再选择。", retryable=True)
            # F14 fix: reject cross-day expired candidates!
            today_day = scheduler.local_day_for_tz(body.timezone)
            if cand.get("_cached_local_day") and cand.get("_cached_local_day") != today_day:
                raise_topic_error(410, "CANDIDATE_EXPIRED", "该候选来自前一日缓存，请重新检索后再选择。", retryable=True)
            if cand.get("access") == "unavailable":
                raise_topic_error(422, "SOURCE_UNAVAILABLE", "该来源无法读取正文，请直接打开原网页或换一篇。")
            source.update(
                {
                    "candidate_id": body.candidate_id,
                    "query": cand.get("query") or body.input,
                    "title": cand.get("title", ""),
                    "publisher": cand.get("publisher", ""),
                    "url": _sanitize_http_url(cand.get("url", "")),
                    "published_on": cand.get("published_on"),
                    "event_on": cand.get("event_on"),
                    "date_note": cand.get("date_note", ""),
                    "access": cand.get("access", "snippet"),
                    "raw_text": cand.get("content") if cand.get("access") == "full" else "",
                    "snippet": cand.get("snippet") or "",
                    "fetched_at": topics_db.utc_now_iso(),
                }
            )
            title = title or cand.get("title") or "检索文章"
            topic_key = topic_key or reading.make_topic_slug(title)

        elif body.kind == "material":
            if body.material_id is None:
                raise_topic_error(400, "MISSING_MATERIAL", "请选择一份已有材料。")
            mat = storage.get_material(body.material_id)
            if not mat:
                raise_topic_error(404, "MATERIAL_NOT_FOUND", "所选参考材料不存在。")
            raw_txt = (mat.get("transcript") or "").strip()
            if not raw_txt:
                raise_topic_error(422, "EMPTY_TRANSCRIPT", "该材料缺少英文原稿，请先补充或转写原稿。")
            source.update(
                {
                    "material_id": mat["id"],
                    "title": mat["title"],
                    "raw_text": raw_txt,
                    "ref_audio_file": mat["ref_audio_file"],
                    "ref_duration": mat["duration"],
                    "snapshot_at": topics_db.utc_now_iso(),
                }
            )
            title = title or mat["title"]
            topic_key = topic_key or reading.make_topic_slug(title)
            sents = coach.split_into_sentences(raw_txt)
            initial_reading = {
                "version": 1,
                "level": body.level,
                "origin": "original",
                "title_en": mat["title"],
                "title_zh": mat["title"],
                "sentences": sents,
                "text": raw_txt,
                "word_count": coach.count_english_words(raw_txt),
                "discussion": "",
                "chunks": [],
                "focus_ids": [],
                "feedback": None,
                "created_at": topics_db.utc_now_iso(),
            }

        elif body.kind in ("paste", "link"):
            raw_txt = (body.input or "").strip()
            if not raw_txt:
                raise_topic_error(400, "EMPTY_INPUT", "请粘贴英文正文后再开始。")
            # F17 fix: only allow public http(s):// URLs for source_url
            safe_url = _sanitize_http_url(body.source_url)
            source.update(
                {
                    "raw_text": raw_txt,
                    "title": title or raw_txt.splitlines()[0][:60],
                    "url": safe_url,
                    "publisher": body.source_publisher or "",
                    "published_on": body.source_published_on,
                }
            )
            title = title or source["title"]
            topic_key = topic_key or reading.make_topic_slug(title)
            sents = coach.split_into_sentences(raw_txt)
            initial_reading = {
                "version": 1,
                "level": body.level,
                "origin": "original",
                "title_en": title,
                "title_zh": title,
                "sentences": sents,
                "text": raw_txt,
                "word_count": coach.count_english_words(raw_txt),
                "discussion": "",
                "chunks": [],
                "focus_ids": [],
                "feedback": None,
                "created_at": topics_db.utc_now_iso(),
            }

        else:  # topic
            if not source["input"]:
                raise_topic_error(400, "EMPTY_INPUT", "请先输入你想读或聊的主题。")
            title = title or source["input"][:48]
            topic_key = topic_key or reading.make_topic_slug(source["input"])

        unit_id = f"u_{uuid.uuid4().hex[:12]}"
        stage = "reading" if initial_reading else "draft"
        snapshot: dict[str, Any] = {
            "schema_version": 1,
            "origin_id": body.origin_id,
            "source": source,
            "reading": initial_reading,
            "reading_history": [initial_reading] if initial_reading else [],
            "chunks": list(initial_reading.get("chunks") or []) if initial_reading else [],
            "focus_ids": list(initial_reading.get("focus_ids") or []) if initial_reading else [],
            "saved_items": [],
            "chat": {
                "goal": body.goal,
                "version": 1,
                "locked": False,
                "turns": [],
                "hidden_due": [],
            },
            "draft": None,
            "hints_used": [],
            "review": None,
            "drills": [],
            "transfers": [],
            "settlement": None,
            "summary": None,
            "resume": {"view": stage, "item_id": None, "sentence_id": "s1" if initial_reading else None},
            "operations": {},
        }

        unit = topics_db.create_unit_in_conn(
            conn=conn,
            unit_id=unit_id,
            title=title,
            topic_key=topic_key,
            skill=body.skill,
            stage=stage,
            snapshot=snapshot,
        )
        resp = sanitize_unit_for_client(unit)
        topics_db.save_idempotency(conn, idem_key, route, fp, 201, resp, entity_id=unit_id)
        conn.commit()
        return resp, 201
    except Exception:
        if reserved:
            topics_db.release_idempotency(conn, idem_key, route)
        conn.rollback()
        raise
    finally:
        conn.close()


# ---- Patch Topic Unit ----

def patch_topic_unit(unit_id: str, body: PatchTopicRequest, if_match: str | None) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题学习单元不存在。", unit_id=unit_id)

        snap = json.loads(json.dumps(unit["snapshot"]))
        chat = snap.get("chat") or {}
        has_chat = any(t.get("role") == "learner" and not t.get("excluded") for t in (chat.get("turns") or []))

        next_title = body.title.strip() if body.title and body.title.strip() else None
        next_topic_key = body.topic_key.strip() if body.topic_key and body.topic_key.strip() else None
        next_skill = body.skill
        if has_chat and next_skill and next_skill != unit["skill"]:
            raise_topic_error(409, "CHAT_ALREADY_STARTED", "开始对话后不能更改本轮沟通目标。", unit_id=unit_id, revision=unit["revision"])

        if body.goal is not None:
            chat["goal"] = body.goal
        if body.focus_ids is not None:
            if has_chat:
                raise_topic_error(409, "CHAT_ALREADY_STARTED", "开始对话后不能更换目标表达。", unit_id=unit_id, revision=unit["revision"])
            snap["focus_ids"] = list(dict.fromkeys(body.focus_ids))[:2]
            if snap.get("reading"):
                snap["reading"]["focus_ids"] = snap["focus_ids"]

        if body.resume is not None:
            cur_res = snap.get("resume") or {}
            cur_res.update(body.resume)
            snap["resume"] = cur_res

        snap["chat"] = chat
        archived_at = ...
        if body.archived is True:
            archived_at = topics_db.utc_now_iso()
        elif body.archived is False:
            archived_at = None

        updated, err = topics_db.update_unit_in_conn(
            conn,
            unit_id,
            expected_rev,
            title=next_title,
            topic_key=next_topic_key,
            skill=next_skill,
            snapshot=snap,
            archived_at=archived_at,
        )
        if err == "VERSION_CONFLICT":
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "检测到更新的版本，请刷新后重试。",
                unit_id=unit_id,
                revision=updated["revision"] if updated else None,
                extra={"current": sanitize_unit_for_client(updated) if updated else None},
            )
        conn.commit()
        return sanitize_unit_for_client(updated)  # type: ignore[arg-type]
    finally:
        conn.close()


# ---- Prepare Reading (Authored / Adapted / Original + Chunks) ----

def prepare_reading(
    unit_id: str,
    body: PrepareReadingRequest,
    if_match: str | None = None,
    idem_key: str = "",
) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    fp = topics_db.make_fingerprint(body.model_dump())

    conn = storage.get_conn()
    try:
        hit_status, cached_resp, _ = topics_db.lookup_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/prepare", fp)
        if hit_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的参数。", unit_id=unit_id)
        if hit_status == "hit" and cached_resp is not None:
            return cached_resp

        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题学习单元不存在。", unit_id=unit_id)
        if expected_rev is not None and expected_rev != unit["revision"]:
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突，请先同步最新状态。", unit_id=unit_id, revision=unit["revision"])

        snap = json.loads(json.dumps(unit["snapshot"]))
        source = snap.get("source") or {}
        history: list[dict[str, Any]] = list(snap.get("reading_history") or [])

        # 1. Reuse existing reading version if explicitly requested or matching (level, origin)
        target_origin = "original" if body.view_original else ("authored" if source.get("kind") == "topic" else "adapted")
        if body.reading_version is not None:
            for rv in history:
                if rv.get("version") == body.reading_version:
                    snap["reading"] = rv
                    snap["chunks"] = rv.get("chunks") or []
                    snap["focus_ids"] = rv.get("focus_ids") or []
                    updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, stage="reading" if unit["stage"] == "draft" else None, snapshot=snap)
                    if err == "VERSION_CONFLICT":
                        raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)
                    conn.commit()
                    return sanitize_unit_for_client(updated)  # type: ignore[arg-type]

        for rv in history:
            if rv.get("origin") == target_origin and (target_origin == "original" or rv.get("level") == body.level):
                if rv.get("chunks") or not _capabilities()["llm_ready"]:
                    snap["reading"] = rv
                    snap["chunks"] = rv.get("chunks") or []
                    snap["focus_ids"] = rv.get("focus_ids") or []
                    updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, stage="reading" if unit["stage"] == "draft" else None, snapshot=snap)
                    if err == "VERSION_CONFLICT":
                        raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)
                    conn.commit()
                    return sanitize_unit_for_client(updated)  # type: ignore[arg-type]

        # Snapshot mastered patterns for expression deprioritization
        mastered_rows = conn.execute("SELECT pattern FROM expression_bank WHERE state='mastered'").fetchall()
        mastered_patterns = [r["pattern"] for r in mastered_rows]
    finally:
        conn.close()

    # Run LLM outside DB transaction!
    settings = storage.get_all_settings()
    llm_ready = bool(settings.get("gemini_api_key") or settings.get("openai_api_key"))
    src_kind = source.get("kind", "topic")
    raw_text = (source.get("raw_text") or "").strip()

    # Check snippet-only search source (F14 fix: block BOTH adapted AND view_original when only snippet!)
    if source.get("access") == "snippet" or (src_kind == "search" and source.get("access") != "full"):
        raise_topic_error(
            422,
            "SNIPPET_ONLY",
            "还没有拿到完整内容，当前仅获取到来源摘要。请打开原文查看，或复制正文后粘贴导入。",
            unit_id=unit_id,
            revision=unit["revision"],
        )

    # R06 fix: require external consent before calling LLM for authoring/adapting/chunk extraction
    needs_llm = (
        (src_kind == "topic" and not body.view_original)
        or (body.simplify and not body.view_original)
        or (llm_ready and not body.view_original)
    )
    if llm_ready and needs_llm:
        require_external_consent(settings, "llm", unit_id=unit_id, revision=unit["revision"])

    new_title_en = source.get("title") or unit["title"]
    new_title_zh = unit["title"]
    new_topic_key = unit["topic_key"]
    discussion = ""
    sentences: list[dict[str, Any]] = []
    passage_text = ""
    origin = target_origin

    if body.view_original and raw_text:
        origin = "original"
        passage_text = raw_text
        sentences = coach.split_into_sentences(raw_text)
    elif src_kind in ("paste", "material", "link") and not body.simplify and not history:
        origin = "original"
        passage_text = raw_text
        sentences = coach.split_into_sentences(raw_text)
    elif src_kind in ("paste", "material", "link") and not body.simplify and history and history[0].get("origin") == "original" and not history[0].get("chunks"):
        # Extract chunks for existing original reading
        origin = "original"
        passage_text = raw_text
        sentences = history[0].get("sentences") or coach.split_into_sentences(raw_text)
    elif not llm_ready:
        if raw_text:
            origin = "original"
            passage_text = raw_text
            sentences = coach.split_into_sentences(raw_text)
        else:
            raise_topic_error(
                503,
                "LLM_UNCONFIGURED",
                "尚未配置文本模型（Gemini 或 OpenAI 兼容接口），无法按主题创作短文。可前往「插件设置」配置，或直接粘贴英文原文阅读。",
                unit_id=unit_id,
                revision=unit["revision"],
            )
    elif src_kind == "topic":
        origin = "authored"
        gen = coach.generate_authored_reading(
            topic_input=source.get("input") or unit["title"],
            level=body.level,
            skill=unit["skill"],
            settings=settings,
            length=body.length,
        )
        if not gen.get("ok"):
            raise_topic_error(
                502,
                gen.get("code", "LLM_INVALID_OUTPUT"),
                gen.get("message", "生成短文失败，请重试。"),
                retryable=True,
                unit_id=unit_id,
                revision=unit["revision"],
            )
        data = gen["data"]
        passage_text = str(data["passage"]).strip()
        new_title_en = str(data.get("title_en") or new_title_en).strip()
        new_title_zh = str(data.get("title_zh") or new_title_zh).strip()
        if data.get("topic_key"):
            new_topic_key = reading.make_topic_slug(str(data["topic_key"]))
        discussion = str(data.get("discussion") or "").strip()
        sentences = coach.split_into_sentences(passage_text)
    else:
        origin = "adapted"
        gen = coach.generate_adapted_reading(
            source_text=raw_text,
            source_title=source.get("title") or unit["title"],
            level=body.level,
            skill=unit["skill"],
            settings=settings,
            publisher=source.get("publisher", ""),
            published_on=source.get("published_on"),
        )
        if not gen.get("ok"):
            raise_topic_error(
                502,
                gen.get("code", "LLM_INVALID_OUTPUT"),
                gen.get("message", "适读版生成失败，当前版本仍可继续阅读。"),
                retryable=True,
                unit_id=unit_id,
                revision=unit["revision"],
            )
        data = gen["data"]
        paras = data["paragraphs"]
        passage_text = "\n\n".join(str(p["text"]).strip() for p in paras)
        new_title_en = str(data.get("title_en") or new_title_en).strip()
        new_title_zh = str(data.get("title_zh") or new_title_zh).strip()
        if data.get("topic_key"):
            new_topic_key = reading.make_topic_slug(str(data["topic_key"]))
        discussion = str(data.get("discussion") or "").strip()
        # Split sentences while preserving per-paragraph evidence_ids
        sentences = []
        s_idx = 1
        for p_idx, p in enumerate(paras, start=1):
            sub_sents = coach.split_into_sentences(str(p["text"]).strip())
            eids = p.get("evidence_ids") or ["p1"]
            for ss in sub_sents:
                sentences.append(
                    {
                        "id": f"s{s_idx}",
                        "paragraph": p_idx,
                        "text": ss["text"],
                        "evidence_ids": eids,
                    }
                )
                s_idx += 1

    # Extract 3-5 expressions if LLM is ready
    chunks_out: list[dict[str, Any]] = []
    reason_if_few = ""
    if llm_ready and sentences:
        ch_res = coach.extract_reading_chunks(
            sentences=sentences,
            level=body.level,
            skill=unit["skill"],
            settings=settings,
            mastered_patterns=mastered_patterns,
        )
        if ch_res.get("ok"):
            cdata = ch_res["data"]
            if not discussion and cdata.get("discussion"):
                discussion = str(cdata["discussion"]).strip()
            reason_if_few = str(cdata.get("reason_if_few") or "").strip()
            for idx, ch in enumerate(cdata.get("chunks") or [], start=1):
                chunks_out.append(
                    {
                        "id": f"c{idx}_{uuid.uuid4().hex[:6]}",
                        **ch,
                    }
                )
    elif not llm_ready:
        reason_if_few = "原文已保存。配置文本模型后可自动提取可迁移口语表达。"

    # Persist in short transaction
    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题学习单元不存在。", unit_id=unit_id)
        if expected_rev is not None and expected_rev != fresh["revision"]:
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "阅读准备期间单元已更新，未覆盖较新修改。",
                unit_id=unit_id,
                revision=fresh["revision"],
                extra={"current": sanitize_unit_for_client(fresh)},
            )

        snap = json.loads(json.dumps(fresh["snapshot"]))
        history = list(snap.get("reading_history") or [])
        next_ver = max([int(r.get("version", 0)) for r in history], default=0) + 1

        # If replacing an original v1 that had no chunks yet, update v1 in-place; else append new version
        replacing_v1 = (
            len(history) == 1
            and history[0].get("origin") == "original"
            and origin == "original"
            and not history[0].get("chunks")
        )
        ver_num = 1 if replacing_v1 else next_ver
        default_focus = [chunks_out[0]["id"]] if chunks_out else []
        reading_obj = {
            "version": ver_num,
            "level": body.level,
            "origin": origin,
            "title_en": new_title_en,
            "title_zh": new_title_zh,
            "sentences": sentences,
            "text": passage_text,
            "word_count": coach.count_english_words(passage_text),
            "discussion": discussion,
            "reason_if_few": reason_if_few,
            "chunks": chunks_out,
            "focus_ids": default_focus,
            "feedback": None,
            "created_at": topics_db.utc_now_iso(),
        }
        if replacing_v1:
            history[0] = reading_obj
        else:
            history.append(reading_obj)

        snap["reading"] = reading_obj
        snap["reading_history"] = history
        snap["chunks"] = chunks_out
        snap["focus_ids"] = default_focus
        snap["resume"] = {"view": "reading", "item_id": None, "sentence_id": sentences[0]["id"] if sentences else None}

        next_stage = "reading" if fresh["stage"] == "draft" else fresh["stage"]
        updated, err = topics_db.update_unit_in_conn(
            conn,
            unit_id,
            fresh["revision"],
            title=new_title_zh or fresh["title"],
            topic_key=new_topic_key or fresh["topic_key"],
            stage=next_stage,
            snapshot=snap,
        )
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)

        resp = sanitize_unit_for_client(updated)  # type: ignore[arg-type]
        topics_db.save_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/prepare", fp, 200, resp)
        conn.commit()
        return resp
    finally:
        conn.close()


# ---- Patch Reading Version / Feedback / Focus ----

def patch_reading(unit_id: str, body: PatchReadingRequest, if_match: str | None) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = json.loads(json.dumps(unit["snapshot"]))
        history = list(snap.get("reading_history") or [])
        target = next((r for r in history if int(r.get("version", 0)) == body.reading_version), None)
        if not target:
            raise_topic_error(404, "READING_VERSION_NOT_FOUND", "指定的阅读版本不存在。", unit_id=unit_id, revision=unit["revision"])

        if body.feedback is not None:
            target["feedback"] = body.feedback
        if body.focus_ids is not None:
            # F06 fix: freeze focus_ids once conversation has started!
            has_chat = any(
                t.get("role") == "learner" and not t.get("excluded")
                for t in ((snap.get("chat") or {}).get("turns") or [])
            )
            if has_chat:
                raise_topic_error(
                    409,
                    "CHAT_ALREADY_STARTED",
                    "开始对话后不能更换本轮目标表达。",
                    unit_id=unit_id,
                    revision=unit["revision"],
                    extra={"current": sanitize_unit_for_client(unit)},
                )
            valid_cids = {c["id"] for c in (target.get("chunks") or [])}
            filtered = [cid for cid in body.focus_ids if cid in valid_cids][:2]
            target["focus_ids"] = filtered
            snap["focus_ids"] = filtered

        snap["reading"] = target
        snap["chunks"] = target.get("chunks") or []
        snap["reading_history"] = history

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, snapshot=snap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "版本冲突。",
                unit_id=unit_id,
                revision=updated["revision"] if updated else None,
                extra={"current": sanitize_unit_for_client(updated) if updated else None},
            )
        conn.commit()
        return sanitize_unit_for_client(updated)  # type: ignore[arg-type]
    finally:
        conn.close()


# ---- Conversation Questions ----

def create_question(unit_id: str, body: QuestionRequest, if_match: str | None, idem_key: str = "") -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    fp = topics_db.make_fingerprint(body.model_dump())

    conn = storage.get_conn()
    try:
        hit_status, cached_resp, _ = topics_db.lookup_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/questions", fp)
        if hit_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的参数。", unit_id=unit_id)
        if hit_status == "hit" and cached_resp is not None:
            return cached_resp

        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        if expected_rev is not None and expected_rev != unit["revision"]:
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=unit["revision"])

        snap = json.loads(json.dumps(unit["snapshot"]))
        chat = snap.get("chat") or {"goal": 6, "version": 1, "locked": False, "turns": [], "hidden_due": []}
        if chat.get("locked"):
            raise_topic_error(409, "CHAT_LOCKED", "本轮对话已结束复盘，请新建关联主题继续聊。", unit_id=unit_id, revision=unit["revision"])

        turns = chat.get("turns") or []
        # Deduplicate by natural key `after_turn_id`: same round returns existing coach question!
        for t in turns:
            if t.get("role") == "coach" and t.get("after_turn_id") == body.after_turn_id:
                return sanitize_unit_for_client(unit)

        reading_obj = snap.get("reading") or {}
        reading_text = reading_obj.get("text") or ""
        focus_ids = set(snap.get("focus_ids") or [])
        focus_chunks = [c for c in (snap.get("chunks") or []) if c.get("id") in focus_ids]

        # On opening turn, freeze V2.2 due expressions (0-2) & record conservative reading exposures
        due_exprs = chat.get("hidden_due") or []
        exposed_by_reading: list[str] = []
        if not turns and not due_exprs:
            sel = scheduler.select_due_expressions_in_conn(
                conn,
                unit_id=unit_id,
                topic_key=unit["topic_key"],
                skill=unit["skill"],
                reading_text=reading_text,
            )
            due_exprs = [
                {"id": e["id"], "pattern": e["pattern"], "meaning_zh": e["meaning_zh"]}
                for e in sel["selected"]
            ]
            exposed_by_reading = sel["exposed_by_reading"]
    finally:
        conn.close()

    settings = storage.get_all_settings()
    if not (settings.get("gemini_api_key") or settings.get("openai_api_key")):
        raise_topic_error(
            503,
            "LLM_UNCONFIGURED",
            "尚未配置文本模型，无法生成对话追问。请先前往「插件设置」配置。",
            unit_id=unit_id,
            revision=unit["revision"],
        )
    require_external_consent(settings, "llm", unit_id=unit_id, revision=unit["revision"])

    # F01 fix: enforce hard 8-turn cap server-side!
    learner_turns_done = [t for t in turns if t.get("role") == "learner" and not t.get("excluded")]
    if len(learner_turns_done) >= MAX_CHAT_TURNS:
        raise_topic_error(
            409,
            "CHAT_MAX_TURNS_REACHED",
            f"本次对话已达到上限（{MAX_CHAT_TURNS} 轮），请进入复盘查看你的原话与建议。",
            unit_id=unit_id,
            revision=unit["revision"],
        )

    res = coach.generate_coach_question(
        topic_title=unit["title"],
        reading_summary=reading_text or unit["title"],
        skill=unit["skill"],
        goal=int(chat.get("goal", 6)),
        turns=turns,
        focus_chunks=focus_chunks,
        due_expressions=due_exprs,
        settings=settings,
    )
    if not res.get("ok"):
        raise_topic_error(
            502,
            res.get("code", "LLM_UNAVAILABLE"),
            res.get("message", "生成追问失败，请重试。"),
            retryable=True,
            unit_id=unit_id,
            revision=unit["revision"],
        )
    qdata = res["data"]

    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = json.loads(json.dumps(fresh["snapshot"]))
        chat = snap.get("chat") or {"goal": 6, "version": 1, "locked": False, "turns": [], "hidden_due": []}
        if chat.get("locked"):
            raise_topic_error(409, "CHAT_LOCKED", "对话已结束，拒绝迟到的教练发言。", unit_id=unit_id, revision=fresh["revision"])

        # Re-check natural uniqueness after LLM call
        for t in chat.get("turns") or []:
            if t.get("role") == "coach" and t.get("after_turn_id") == body.after_turn_id:
                return sanitize_unit_for_client(fresh)

        if not chat.get("hidden_due") and due_exprs:
            chat["hidden_due"] = due_exprs

        q_id = f"q_{uuid.uuid4().hex[:8]}"
        now_iso = topics_db.utc_now_iso()
        l_day = scheduler.local_day_for_tz(body.timezone)

        coach_turn = {
            "id": q_id,
            "role": "coach",
            "after_turn_id": body.after_turn_id,
            "text": qdata["reply"],
            "purpose": qdata.get("purpose", "follow_up"),
            "opportunity_candidates": qdata.get("opportunity_candidates") or [],
            "created_at": now_iso,
        }
        chat.setdefault("turns", []).append(coach_turn)
        snap["chat"] = chat
        snap["resume"] = {"view": "chat", "item_id": q_id, "sentence_id": (snap.get("resume") or {}).get("sentence_id")}

        # Record conservative exposures for expressions appearing in reading or leaked by AI
        for eid in set(exposed_by_reading + (qdata.get("leaked_expression_ids") or [])):
            reason = "reading_contained_pattern" if eid in exposed_by_reading else "coach_leaked_pattern"
            topics_db.record_expression_event_in_conn(
                conn,
                expression_id=eid,
                unit_id=unit_id,
                kind="exposure",
                evidence_key=f"{unit_id}/{eid}/{q_id}/exposure/{reason}",
                payload={"reason": reason, "question_id": q_id},
                local_day=l_day,
                occurred_at=now_iso,
            )

        # Record opportunity events for genuinely offered hidden due targets
        for eid in qdata.get("opportunity_candidates") or []:
            if eid not in (qdata.get("leaked_expression_ids") or []):
                topics_db.record_expression_event_in_conn(
                    conn,
                    expression_id=eid,
                    unit_id=unit_id,
                    kind="opportunity",
                    evidence_key=f"{unit_id}/{eid}/{q_id}/opportunity",
                    payload={"question_id": q_id, "question_text": qdata["reply"]},
                    local_day=l_day,
                    occurred_at=now_iso,
                )

        next_stage = "chat" if fresh["stage"] in ("draft", "reading") else fresh["stage"]
        updated, err = topics_db.update_unit_in_conn(conn, unit_id, fresh["revision"], stage=next_stage, snapshot=snap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)

        resp = sanitize_unit_for_client(updated)  # type: ignore[arg-type]
        topics_db.save_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/questions", fp, 200, resp)
        conn.commit()
        return resp
    finally:
        conn.close()


# ---- Audio Draft Upload, Transcribe, Discard ----

def upload_audio_draft(
    unit_id: str,
    purpose: str,
    audio: UploadFile,
    if_match: str | None = None,
) -> dict[str, Any]:
    if purpose not in ("chat", "transfer"):
        raise_topic_error(400, "INVALID_PURPOSE", "purpose 仅支持 chat 或 transfer。", unit_id=unit_id)
    unit = topics_db.get_unit(unit_id)
    if not unit:
        raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)

    storage.AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    suffix = Path(audio.filename or "audio.webm").suffix or ".webm"
    raw_name = f".topic_raw_{uuid.uuid4().hex[:10]}{suffix}"
    wav_name = f"topic_{unit_id[:8]}_{purpose}_{uuid.uuid4().hex[:8]}.wav"
    raw_path = storage.AUDIO_DIR / raw_name
    wav_path = storage.AUDIO_DIR / wav_name

    # Enforce upload size limit
    total = 0
    try:
        with raw_path.open("wb") as out_f:
            while True:
                chunk = audio.file.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise_topic_error(413, "UPLOAD_TOO_LARGE", "单次录音上传不能超过 15 MB。", unit_id=unit_id)
                out_f.write(chunk)
        convert_to_wav16k(raw_path, wav_path)
        duration_sec = get_audio_duration(wav_path)
        duration_ms = int(round(duration_sec * 1000))
        # F10 fix: strictly enforce 300ms minimum and 61s maximum
        if duration_ms < 300:
            wav_path.unlink(missing_ok=True)
            raise_topic_error(422, "AUDIO_TOO_SHORT", "录音过短（不足 0.3 秒），请按住说完再松开。", unit_id=unit_id)
        if duration_ms > 61500:
            wav_path.unlink(missing_ok=True)
            raise_topic_error(422, "AUDIO_TOO_LONG", "单次录音不能超过 60 秒。", unit_id=unit_id)
    except Exception as exc:
        wav_path.unlink(missing_ok=True)
        if hasattr(exc, "status_code"):
            raise
        raise_topic_error(400, "AUDIO_DECODE_FAILED", f"音频处理失败：{exc}", unit_id=unit_id)
    finally:
        raw_path.unlink(missing_ok=True)

    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            wav_path.unlink(missing_ok=True)
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)

        exp_rev = parse_if_match(if_match)
        if exp_rev is not None and exp_rev != fresh["revision"]:
            # F10 & F27 fix: unlink uploaded wav on 409 AND return current snapshot!
            wav_path.unlink(missing_ok=True)
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "版本冲突，请先同步最新状态后再录音。",
                unit_id=unit_id,
                revision=fresh["revision"],
                extra={"current": sanitize_unit_for_client(fresh)},
            )

        audio_meta = topics_db.register_topic_audio_in_conn(
            conn,
            unit_id=unit_id,
            filename=wav_name,
            purpose=purpose,
            duration_ms=duration_ms,
        )
        draft_id = f"drf_{uuid.uuid4().hex[:10]}"
        draft_obj = {
            "draft_id": draft_id,
            "purpose": purpose,
            "audio_id": audio_meta["audio_id"],
            "audio_url": f"/api/topics/{unit_id}/audio/{audio_meta['audio_id']}",
            "duration_ms": duration_ms,
            "raw": None,
            "uncertain_spans": [],
            "has_chinese": False,
            "transcribe_status": "pending",
            "created_at": topics_db.utc_now_iso(),
        }
        snap = json.loads(json.dumps(fresh["snapshot"]))
        snap["draft"] = draft_obj
        updated, err = topics_db.update_unit_in_conn(conn, unit_id, exp_rev, snapshot=snap)
        if err == "VERSION_CONFLICT":
            conn.rollback()
            wav_path.unlink(missing_ok=True)
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "版本冲突。",
                unit_id=unit_id,
                revision=updated["revision"] if updated else None,
                extra={"current": sanitize_unit_for_client(updated) if updated else None},
            )
        conn.commit()
        return {
            "unit_id": unit_id,
            "revision": updated["revision"],  # type: ignore[index]
            **draft_obj,
        }
    except Exception:
        conn.rollback()
        if wav_path.exists():
            wav_path.unlink(missing_ok=True)
        raise
    finally:
        conn.close()


def transcribe_audio_draft(unit_id: str, draft_id: str, body: TranscribeDraftRequest) -> dict[str, Any]:
    unit = topics_db.get_unit(unit_id)
    if not unit:
        raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
    snap = unit["snapshot"]
    draft = snap.get("draft")
    if not draft or draft.get("draft_id") != draft_id:
        raise_topic_error(404, "DRAFT_NOT_FOUND", "语音草稿不存在或已提交。", unit_id=unit_id, revision=unit["revision"])

    audio_row = topics_db.get_topic_audio(unit_id, draft["audio_id"])
    if not audio_row:
        raise_topic_error(404, "AUDIO_NOT_FOUND", "录音文件不存在。", unit_id=unit_id)
    wav_path = storage.AUDIO_DIR / audio_row["filename"]
    if not wav_path.exists():
        raise_topic_error(404, "AUDIO_NOT_FOUND", "录音文件已丢失。", unit_id=unit_id)

    settings = storage.get_all_settings()
    groq_key = settings.get("groq_api_key", "")
    groq_model = settings.get("groq_model", "whisper-large-v3-turbo")
    if groq_key:
        require_external_consent(settings, "asr", unit_id=unit_id, revision=unit["revision"])

    res = groq_asr.transcribe_conversation_audio(
        wav_path=wav_path,
        api_key=groq_key,
        model=groq_model,
        language_mode=body.language_mode,
    )
    if not res.get("ok"):
        status_code = 503 if res.get("code") == "ASR_UNCONFIGURED" else (504 if res.get("code") == "ASR_TIMEOUT" else 502)
        raise_topic_error(
            status_code,
            res.get("code", "ASR_FAILED"),
            res.get("message", "语音识别失败，录音已保留。"),
            retryable=bool(res.get("retryable", True)),
            unit_id=unit_id,
            revision=unit["revision"],
        )

    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        fsnap = json.loads(json.dumps(fresh["snapshot"]))
        fdraft = fsnap.get("draft")
        if fdraft and fdraft.get("draft_id") == draft_id:
            fdraft["raw"] = res["raw"]
            fdraft["uncertain_spans"] = res.get("uncertain_spans") or []
            fdraft["has_chinese"] = bool(res.get("has_chinese"))
            fdraft["transcribe_status"] = res.get("status", "ok")
            fdraft["model"] = res.get("model", groq_model)
            fsnap["draft"] = fdraft
            updated, _ = topics_db.update_unit_in_conn(conn, unit_id, None, snapshot=fsnap)
            conn.commit()
            return {
                "unit_id": unit_id,
                "revision": updated["revision"],  # type: ignore[index]
                "draft_id": draft_id,
                "audio_id": fdraft["audio_id"],
                "raw": res["raw"],
                "uncertain_spans": fdraft["uncertain_spans"],
                "has_chinese": fdraft["has_chinese"],
                "status": fdraft["transcribe_status"],
            }
        raise_topic_error(409, "DRAFT_STALE", "草稿已变更，请重新录音。", unit_id=unit_id, revision=fresh["revision"])
    finally:
        conn.close()


def delete_audio_draft(unit_id: str, draft_id: str) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = json.loads(json.dumps(unit["snapshot"]))
        draft = snap.get("draft")
        if not draft or draft.get("draft_id") != draft_id:
            return {"ok": True, "revision": unit["revision"]}

        aid = draft.get("audio_id")
        snap["draft"] = None
        updated, _ = topics_db.update_unit_in_conn(conn, unit_id, None, snapshot=snap)
        file_to_unlink: Path | None = None
        if aid:
            row = conn.execute("SELECT filename FROM topic_audio_assets WHERE audio_id=? AND unit_id=?", (aid, unit_id)).fetchone()
            if row:
                conn.execute("DELETE FROM topic_audio_assets WHERE audio_id=?", (aid,))
                file_to_unlink = storage.AUDIO_DIR / Path(row["filename"]).name
        conn.commit()
        # F10 fix: unlink file ONLY after SQLite transaction commits!
        if file_to_unlink is not None:
            file_to_unlink.unlink(missing_ok=True)
        return {"ok": True, "revision": updated["revision"]}  # type: ignore[index]
    finally:
        conn.close()


# ---- Commit & Patch Learner Turns ----

def create_learner_turn(
    unit_id: str,
    body: CreateTurnRequest,
    if_match: str | None = None,
    idem_key: str = "",
) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    fp = topics_db.make_fingerprint(body.model_dump())

    conn = storage.get_conn()
    try:
        hit_status, cached_resp, _ = topics_db.lookup_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/turns", fp)
        if hit_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的内容。", unit_id=unit_id)
        if hit_status == "hit" and cached_resp is not None:
            return cached_resp

        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        if expected_rev is not None and expected_rev != unit["revision"]:
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突，请先同步最新状态。", unit_id=unit_id, revision=unit["revision"])

        snap = json.loads(json.dumps(unit["snapshot"]))
        chat = snap.get("chat") or {"goal": 6, "version": 1, "locked": False, "turns": []}
        if chat.get("locked"):
            raise_topic_error(409, "CHAT_LOCKED", "本轮对话已结束，不能继续提交回答。", unit_id=unit_id, revision=unit["revision"])

        turns = chat.get("turns") or []
        learner_done = [t for t in turns if t.get("role") == "learner" and not t.get("excluded")]
        # F01 fix: enforce hard 8-turn cap & ensure question_id is the latest coach turn
        if len(learner_done) >= MAX_CHAT_TURNS:
            raise_topic_error(409, "CHAT_MAX_TURNS_REACHED", f"已达 {MAX_CHAT_TURNS} 轮上限，请结束对话并复盘。", unit_id=unit_id, revision=unit["revision"])
        coach_turns = [t for t in turns if t.get("role") == "coach"]
        if not coach_turns or not any(t.get("id") == body.question_id for t in coach_turns):
            raise_topic_error(404, "QUESTION_NOT_FOUND", "对应的教练问题不存在。", unit_id=unit_id, revision=unit["revision"])
        if coach_turns[-1].get("id") != body.question_id:
            raise_topic_error(409, "STALE_QUESTION", "请先等待或重试最新一轮追问，不能重复回答历史问题。", unit_id=unit_id, revision=unit["revision"])

        draft = snap.get("draft")
        mode = "text"
        audio_id: str | None = None
        raw_text = ""
        edited_text: str | None = None
        asr_disputed = False

        if body.draft_id:
            if not draft or draft.get("draft_id") != body.draft_id:
                raise_topic_error(404, "DRAFT_NOT_FOUND", "待发送的语音草稿不存在。", unit_id=unit_id, revision=unit["revision"])
            mode = "voice"
            audio_id = draft.get("audio_id")
            raw_text = (draft.get("raw") or "").strip()
            asr_disputed = draft.get("transcribe_status") == "uncertain"
            if body.edited is not None and body.edited.strip() != raw_text:
                edited_text = body.edited.strip()
        else:
            raw_text = (body.text or "").strip()

        effective = (edited_text or raw_text).strip()
        if not effective:
            raise_topic_error(422, "EMPTY_ANSWER", "回答内容不能为空，请重新录音或输入文字。", unit_id=unit_id, revision=unit["revision"])

        # F01 fix: if this question already has a non-excluded reply, return it ONLY if same text; otherwise 409!
        existing_reply = next(
            (t for t in turns if t.get("role") == "learner" and t.get("reply_to") == body.question_id and not t.get("excluded")),
            None,
        )
        if existing_reply:
            prev_eff = (existing_reply.get("edited") or existing_reply.get("raw") or "").strip()
            if prev_eff == effective:
                return {
                    "unit_id": unit_id,
                    "revision": unit["revision"],
                    "turn": existing_reply,
                    "learner_turn_count": len(learner_done),
                    "unit": sanitize_unit_for_client(unit),
                }
            raise_topic_error(
                409,
                "QUESTION_ALREADY_ANSWERED",
                "这一轮问题已经提交过回答，请先等待教练追问或刷新状态。",
                unit_id=unit_id,
                revision=unit["revision"],
                extra={"current": sanitize_unit_for_client(unit)},
            )

        if body.draft_id:
            snap["draft"] = None

        # A07 fix: detect Chinese help on BOTH raw_text and effective text so editing doesn't erase original help flag
        raw_has_zh_help = bool(re.search(r"[\u4e00-\u9fff]", raw_text) and any(k in raw_text for k in ("怎么说", "英文", "翻译", "用英语")))
        eff_has_zh_help = bool(re.search(r"[\u4e00-\u9fff]", effective) and any(k in effective for k in ("怎么说", "英文", "翻译", "用英语")))
        help_requested = bool(body.help_requested or eff_has_zh_help)

        turn_id = f"t_{uuid.uuid4().hex[:8]}"
        now_iso = topics_db.utc_now_iso()
        l_day = scheduler.local_day_for_tz(body.timezone)
        learner_turn = {
            "id": turn_id,
            "role": "learner",
            "revision": 1,
            "mode": mode,
            "audio_id": audio_id,
            "audio_url": f"/api/topics/{unit_id}/audio/{audio_id}" if audio_id else None,
            "raw": raw_text,
            "edited": edited_text,
            "edited_before_submit": bool(edited_text),
            "help_requested": help_requested,
            "raw_help_requested": raw_has_zh_help,
            "asr_disputed": asr_disputed,
            "excluded": False,
            "reply_to": body.question_id,
            "created_at": now_iso,
            "local_day": l_day,
        }
        turns.append(learner_turn)
        chat["turns"] = turns
        # R05 fix: increment chat.version on EVERY learner turn submission
        chat["version"] = int(chat.get("version", 1)) + 1
        snap["chat"] = chat
        snap["resume"] = {"view": "chat", "item_id": turn_id, "sentence_id": (snap.get("resume") or {}).get("sentence_id")}

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, stage="chat", snapshot=snap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)

        learner_count = sum(1 for t in turns if t.get("role") == "learner" and not t.get("excluded"))
        resp = {
            "unit_id": unit_id,
            "revision": updated["revision"],  # type: ignore[index]
            "turn": learner_turn,
            "learner_turn_count": learner_count,
            "unit": sanitize_unit_for_client(updated),  # type: ignore[arg-type]
        }
        topics_db.save_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/turns", fp, 200, resp)
        conn.commit()
        return resp
    finally:
        conn.close()


def patch_learner_turn(
    unit_id: str,
    turn_id: str,
    body: PatchTurnRequest,
    if_match: str | None = None,
) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)

        snap = json.loads(json.dumps(unit["snapshot"]))
        chat = snap.get("chat") or {}
        turns = chat.get("turns") or []
        target = next((t for t in turns if t.get("id") == turn_id and t.get("role") == "learner"), None)
        if not target:
            raise_topic_error(404, "TURN_NOT_FOUND", "该条发言不存在。", unit_id=unit_id, revision=unit["revision"])

        if body.edited is not None:
            target["edited"] = body.edited.strip() or None
            target["edit_reason"] = body.reason
        if body.excluded is not None:
            target["excluded"] = bool(body.excluded)
            target["exclude_reason"] = body.reason
        target["revision"] = int(target.get("revision", 1)) + 1
        chat["version"] = int(chat.get("version", 1)) + 1
        snap["chat"] = chat

        # Mark existing review stale so user can regenerate review cleanly without touching existing drills/materials
        if snap.get("review"):
            snap["review"]["stale"] = True
            snap["review"]["cards"] = [
                c for c in (snap["review"].get("cards") or [])
                if not (c.get("turn_id") == turn_id and body.excluded)
            ]

        # R07 fix: tag invalidation_reason='turn_excluded' so dismiss(undo=True) can NEVER resurrect excluded turns!
        now_iso = topics_db.utc_now_iso()
        affected = conn.execute(
            "SELECT DISTINCT expression_id FROM expression_events WHERE unit_id=? AND turn_id=? AND invalidated_at IS NULL",
            (unit_id, turn_id),
        ).fetchall()
        conn.execute(
            "UPDATE expression_events SET invalidated_at=?, verdict='excluded', invalidation_reason='turn_excluded' WHERE unit_id=? AND turn_id=? AND invalidated_at IS NULL",
            (now_iso, unit_id, turn_id),
        )
        for r in affected:
            scheduler.recompute_expression_state_in_conn(conn, r["expression_id"])

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, snapshot=snap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)
        conn.commit()
        return sanitize_unit_for_client(updated)  # type: ignore[arg-type]
    finally:
        conn.close()


# ---- Exposures & Hints ----

def record_exposures(unit_id: str, body: ExposureRequest) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = unit["snapshot"]
        l_day = scheduler.local_day_for_tz(body.timezone)
        now_iso = topics_db.utc_now_iso()

        # Map source_ids -> expression_ids on the server
        expr_ids: set[str] = set(body.expression_ids)
        for ch in snap.get("chunks") or []:
            if ch.get("expression_id") and (ch.get("id") in body.source_ids or any(s in body.source_ids for s in (ch.get("source_ids") or []))):
                expr_ids.add(ch["expression_id"])
        # If user opens reading or full expression panel during chat, conservatively record exposure for unit's active expressions
        if body.view in ("reading_peek", "expressions_panel"):
            for d in (snap.get("chat") or {}).get("hidden_due") or []:
                expr_ids.add(d["id"])

        recorded = 0
        for eid in expr_ids:
            exists = conn.execute("SELECT id FROM expression_bank WHERE id=?", (eid,)).fetchone()
            if not exists:
                continue
            ev_key = f"{unit_id}/{eid}/{body.question_id or body.view}/exposure/{uuid.uuid4().hex[:6]}"
            topics_db.record_expression_event_in_conn(
                conn,
                expression_id=eid,
                unit_id=unit_id,
                kind="exposure",
                evidence_key=ev_key,
                payload={"view": body.view, "source_ids": body.source_ids, "question_id": body.question_id},
                local_day=l_day,
                occurred_at=now_iso,
            )
            recorded += 1
        conn.commit()
        return {"ok": True, "recorded": recorded}
    finally:
        conn.close()


def request_hint(unit_id: str, body: HintRequest) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = json.loads(json.dumps(unit["snapshot"]))
        chat = snap.get("chat") or {}
        turns = chat.get("turns") or []
        q_turn = next((t for t in turns if t.get("id") == body.question_id and t.get("role") == "coach"), None)
        if not q_turn:
            raise_topic_error(404, "QUESTION_NOT_FOUND", "对应问题不存在。", unit_id=unit_id)

        focus_ids = set(snap.get("focus_ids") or [])
        focus_chunks = [c for c in (snap.get("chunks") or []) if c.get("id") in focus_ids]
        l_day = scheduler.local_day_for_tz(body.timezone)
        now_iso = topics_db.utc_now_iso()

        # Record exposure BEFORE returning hint (per 04-contracts.md §2)
        exp_targets = set(body.expression_ids)
        for fc in focus_chunks:
            if fc.get("expression_id"):
                exp_targets.add(fc["expression_id"])
        for d in chat.get("hidden_due") or []:
            if body.type == "starter":
                exp_targets.add(d["id"])
        for eid in exp_targets:
            if conn.execute("SELECT id FROM expression_bank WHERE id=?", (eid,)).fetchone():
                topics_db.record_expression_event_in_conn(
                    conn,
                    expression_id=eid,
                    unit_id=unit_id,
                    kind="exposure",
                    evidence_key=f"{unit_id}/{eid}/{body.question_id}/hint/{body.type}",
                    payload={"hint_type": body.type, "question_id": body.question_id},
                    local_day=l_day,
                    occurred_at=now_iso,
                )
        conn.commit()
    finally:
        conn.close()

    settings = storage.get_all_settings()
    if focus_chunks and body.type == "example":
        starter = focus_chunks[0].get("example") or focus_chunks[0].get("pattern") or ""
        note_zh = f"可以参考这个表达起头：{focus_chunks[0].get('meaning_zh', '')}"
    elif settings.get("gemini_api_key") or settings.get("openai_api_key"):
        res = coach.generate_chat_hint(
            question_text=q_turn["text"],
            hint_type=body.type,
            focus_chunks=focus_chunks,
            chinese_query=body.chinese_query,
            settings=settings,
        )
        if res.get("ok"):
            starter = res["data"]["starter"]
            note_zh = res["data"].get("note_zh", "")
        else:
            starter = focus_chunks[0].get("example", "For me, it depends on ...") if focus_chunks else "For me, I usually ..."
            note_zh = "先用自己的话说出第一反应，聊完再统一看表达。"
    else:
        starter = focus_chunks[0].get("example", "For me, it depends on ...") if focus_chunks else "For me, I usually ..."
        note_zh = "先用自己的话说出第一反应，聊完再统一看表达。"

    # Persist hint marker on snapshot
    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if fresh:
            fsnap = json.loads(json.dumps(fresh["snapshot"]))
            hints = list(fsnap.get("hints_used") or [])
            hints.append(
                {
                    "question_id": body.question_id,
                    "type": body.type,
                    "starter": starter,
                    "note_zh": note_zh,
                    "created_at": topics_db.utc_now_iso(),
                }
            )
            fsnap["hints_used"] = hints
            updated, _ = topics_db.update_unit_in_conn(conn, unit_id, None, snapshot=fsnap)
            conn.commit()
            return {"ok": True, "starter": starter, "note_zh": note_zh, "revision": updated["revision"]}  # type: ignore[index]
    finally:
        conn.close()
    return {"ok": True, "starter": starter, "note_zh": note_zh}


# ---- Post-Chat Review ----

def generate_review(
    unit_id: str,
    body: ReviewRequest,
    if_match: str | None = None,
    idem_key: str = "",
) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    fp = topics_db.make_fingerprint(body.model_dump())

    conn = storage.get_conn()
    try:
        hit_status, cached_resp, _ = topics_db.lookup_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/review", fp)
        if hit_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的参数。", unit_id=unit_id)
        if hit_status == "hit" and cached_resp is not None:
            return cached_resp

        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        # R05 fix: forbid re-opening a finished ('done') unit back into 'review'!
        if unit["stage"] == "done":
            raise_topic_error(
                409,
                "UNIT_ALREADY_DONE",
                "该主题已完结归档，不能改写旧复盘；请基于这篇新开一轮对话。",
                unit_id=unit_id,
                revision=unit["revision"],
                extra={"current": sanitize_unit_for_client(unit)},
            )
        if expected_rev is not None and expected_rev != unit["revision"]:
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "版本冲突。",
                unit_id=unit_id,
                revision=unit["revision"],
                extra={"current": sanitize_unit_for_client(unit)},
            )

        snap = unit["snapshot"]
        chat = snap.get("chat") or {}
        turns = chat.get("turns") or []
        valid_learner_turns = [t for t in turns if t.get("role") == "learner" and not t.get("excluded")]
        if not valid_learner_turns:
            raise_topic_error(422, "NO_LEARNER_TURNS", "还没有提交任何回答，至少说一句后再复盘。", unit_id=unit_id, revision=unit["revision"])

        focus_ids = set(snap.get("focus_ids") or [])
        focus_chunks = [c for c in (snap.get("chunks") or []) if c.get("id") in focus_ids]
        chat_version = int(chat.get("version", 1))
    finally:
        conn.close()

    settings = storage.get_all_settings()
    if not (settings.get("gemini_api_key") or settings.get("openai_api_key")):
        raise_topic_error(
            503,
            "LLM_UNCONFIGURED",
            "尚未配置文本模型，无法生成 AI 复盘。你仍可以直接回听本轮原声。",
            unit_id=unit_id,
            revision=unit["revision"],
        )
    require_external_consent(settings, "llm", unit_id=unit_id, revision=unit["revision"])

    res = coach.generate_review_report(
        topic_title=unit["title"],
        skill=unit["skill"],
        turns=turns,
        focus_chunks=focus_chunks,
        settings=settings,
    )
    if not res.get("ok"):
        raise_topic_error(
            502,
            res.get("code", "LLM_INVALID_OUTPUT"),
            res.get("message", "生成复盘失败，请重试。"),
            retryable=True,
            unit_id=unit_id,
            revision=unit["revision"],
        )
    rdata = res["data"]

    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        # R05 fix: re-verify stage != done AND chat.version unchanged before committing review!
        if fresh["stage"] == "done":
            raise_topic_error(
                409,
                "UNIT_ALREADY_DONE",
                "复盘生成期间主题已完结，已丢弃过期复盘结果。",
                unit_id=unit_id,
                revision=fresh["revision"],
                extra={"current": sanitize_unit_for_client(fresh)},
            )
        fsnap = json.loads(json.dumps(fresh["snapshot"]))
        fchat = fsnap.get("chat") or {}
        if int(fchat.get("version", 1)) != chat_version:
            raise_topic_error(
                409,
                "CHAT_VERSION_CHANGED",
                "复盘生成期间对话原话已修订，已丢弃过期复盘，请重新生成复盘。",
                unit_id=unit_id,
                revision=fresh["revision"],
                extra={"current": sanitize_unit_for_client(fresh)},
            )
        fchat["locked"] = True
        fsnap["chat"] = fchat

        cards = []
        for idx, c in enumerate(rdata.get("cards") or [], start=1):
            cards.append({"id": f"k{idx}_{uuid.uuid4().hex[:6]}", **c})

        # Ensure every valid learner turn is available for selection even when zero errors
        praise_turns = rdata.get("praise_turns") or []
        if not cards and not praise_turns:
            for t in valid_learner_turns[:3]:
                praise_turns.append(
                    {
                        "turn_id": t["id"],
                        "quote": (t.get("edited") or t.get("raw") or "").strip(),
                        "reason_zh": "这句意思说清楚了，可以直接拿去练美音流畅度。",
                    }
                )

        fsnap["review"] = {
            "chat_version": chat_version,
            "stale": False,
            "cards": cards,
            "praise_turns": praise_turns,
            "focus_feedback": rdata.get("focus_feedback") or [],
            "created_at": topics_db.utc_now_iso(),
        }
        fsnap["resume"] = {
            "view": "review",
            "item_id": cards[0]["id"] if cards else None,
            "sentence_id": (fsnap.get("resume") or {}).get("sentence_id"),
        }

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, fresh["revision"], stage="review", snapshot=fsnap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)

        resp = sanitize_unit_for_client(updated)  # type: ignore[arg-type]
        topics_db.save_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/review", fp, 200, resp)
        conn.commit()
        return resp
    finally:
        conn.close()


# ---- Speech Synthesis & Drill Material Creation ----

def _resolve_speakable_text(
    snap: dict[str, Any],
    source_id: str,
    variant: str,
    confirmed: bool = False,
) -> tuple[str, str]:
    """
    Resolve a server-owned complete English sentence for synthesis/drilling.
    NEVER synthesizes raw client text, unfilled slot patterns, or unconfirmed `confirmed_alt`.
    Returns (english_text, label_suffix).
    """
    # 1. Review card
    review = snap.get("review") or {}
    for idx, c in enumerate(review.get("cards") or [], start=1):
        if c.get("id") == source_id:
            if variant == "confirmed_alt":
                if not confirmed:
                    raise_topic_error(422, "ALT_NOT_CONFIRMED", "扩写版改变了语气或侧重点，请先勾选确认后再合成。")
                text = (c.get("confirmed_alt") or "").strip()
            elif variant == "original":
                text = (c.get("quote") or "").strip()
            elif variant == "natural":
                text = (c.get("natural") or "").strip()
            else:
                text = (c.get("minimal") or c.get("quote") or "").strip()
            if not text:
                raise_topic_error(422, "EMPTY_VARIANT_TEXT", "该选项没有可合成的英文句子。")
            if UNFILLED_SLOT_RE.search(text):
                raise_topic_error(422, "UNFILLED_SLOT", "不能用含未填槽位的句型骨架直接合成参考音。")
            return text, f"复盘 #{idx}"

    # 2. Praise turn / Learner turn (for zero-error review branch)
    for idx, t in enumerate((snap.get("chat") or {}).get("turns") or [], start=1):
        if t.get("id") == source_id:
            if t.get("role") == "coach" and variant == "coach":
                return (t.get("text") or "").strip(), f"教练 #{idx}"
            if t.get("role") == "learner" and not t.get("excluded"):
                text = (t.get("edited") or t.get("raw") or "").strip()
                if not text:
                    raise_topic_error(422, "EMPTY_VARIANT_TEXT", "该发言为空，无法合成。")
                return text, f"原话 #{idx}"

    # 3. Reading chunk complete example
    for idx, ch in enumerate(snap.get("chunks") or [], start=1):
        if ch.get("id") == source_id:
            text = (ch.get("example") or ch.get("transfer_example") or "").strip()
            if not text or UNFILLED_SLOT_RE.search(text):
                raise_topic_error(422, "UNFILLED_SLOT", "该表达缺少完整可朗读例句。")
            return text, f"表达 #{idx}"

    # 4. Reading sentence
    reading_obj = snap.get("reading") or {}
    for s in reading_obj.get("sentences") or []:
        if s.get("id") == source_id:
            return (s.get("text") or "").strip(), s["id"]

    # 5. Transfer question
    for tr in snap.get("transfers") or []:
        if tr.get("id") == source_id:
            return (tr.get("question") or "").strip(), "换题"

    raise_topic_error(404, "SOURCE_NOT_FOUND", f"未找到可合成的来源项：{source_id}")
    return "", ""


def synthesize_topic_speech(unit_id: str, body: SpeechRequest) -> dict[str, Any]:
    unit = topics_db.get_unit(unit_id)
    if not unit:
        raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)

    text, _ = _resolve_speakable_text(unit["snapshot"], body.source_id, body.variant, confirmed=body.confirmed)
    settings = storage.get_all_settings()
    if settings.get("azure_speech_key") and settings.get("azure_speech_region"):
        require_external_consent(settings, "tts", unit_id=unit_id, revision=unit["revision"])
    voice = body.voice or settings.get("tts_voice") or azure_tts.DEFAULT_VOICE

    res = azure_tts.synthesize_sentence(
        text=text,
        speech_key=settings.get("azure_speech_key", ""),
        speech_region=settings.get("azure_speech_region", ""),
        output_dir=storage.AUDIO_DIR,
        voice=voice,
        rate=body.rate,
    )
    if not res.get("ok"):
        status = 503 if res.get("code") == "TTS_UNCONFIGURED" else (422 if res.get("code") in ("TEXT_TOO_LONG", "INVALID_VOICE", "INVALID_RATE") else 502)
        raise_topic_error(
            status,
            res.get("code", "TTS_UNAVAILABLE"),
            res.get("message", "已保存句子，暂时没能生成示范音。"),
            retryable=bool(res.get("retryable", True)),
            unit_id=unit_id,
            revision=unit["revision"],
        )

    conn = storage.get_conn()
    try:
        audio_meta = topics_db.register_topic_audio_in_conn(
            conn,
            unit_id=unit_id,
            filename=res["filename"],
            purpose=f"speech_{body.variant}",
            duration_ms=int(round(float(res.get("duration_sec", 0.0)) * 1000)),
        )
        conn.commit()
    finally:
        conn.close()

    return {
        "ok": True,
        "audio_id": audio_meta["audio_id"],
        "audio_url": f"/api/topics/{unit_id}/audio/{audio_meta['audio_id']}",
        "voice": res["voice"],
        "rate": res["rate"],
        "cached": res["cached"],
        "duration_sec": res["duration_sec"],
        "text": text,
    }


def create_topic_drill(
    unit_id: str,
    body: CreateDrillRequest,
    if_match: str | None = None,
    idem_key: str = "",
) -> dict[str, Any]:
    """
    Create or reuse a pronunciation drill material for a review sentence or chunk example:
    1. Resolves complete English sentence server-side & checks no unfilled slots / confirmed_alt guard.
    2. Checks existing drill mapping for identical (source_id, variant, voice, rate, text) whose material still exists.
    3. Synthesizes verified 16kHz mono PCM WAV outside DB transaction (no silent truncation/voice fallback).
    4. Atomically inserts independent V1 `materials` row + writes `unit.drills[].material_id` in ONE transaction.
    5. Runs post-commit retryable reference analysis (Azure + StudyGuide).
    """
    expected_rev = parse_if_match(if_match)
    fp = topics_db.make_fingerprint(body.model_dump())

    conn = storage.get_conn()
    try:
        hit_status, cached_resp, _ = topics_db.lookup_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/drills", fp)
        if hit_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的参数。", unit_id=unit_id)
        if hit_status == "hit" and cached_resp is not None:
            return cached_resp

        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        if expected_rev is not None and expected_rev != unit["revision"]:
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=unit["revision"])

        snap = unit["snapshot"]
        text, label_suffix = _resolve_speakable_text(snap, body.source_id, body.variant, confirmed=body.confirmed)
        settings = storage.get_all_settings()
        voice = body.voice or settings.get("tts_voice") or azure_tts.DEFAULT_VOICE

        # Reuse existing non-stale drill mapping with matching (source_id, variant, voice, rate, text)
        for existing in snap.get("drills") or []:
            if (
                existing.get("source_id") == body.source_id
                and existing.get("variant") == body.variant
                and existing.get("voice") == voice
                and round(float(existing.get("rate", 1.0)), 2) == round(float(body.rate), 2)
                and existing.get("text") == text
                and existing.get("material_id")
            ):
                mat = storage.get_material(int(existing["material_id"]))
                if mat and (mat.get("transcript") or "").strip() == text:
                    return {
                        "unit_id": unit_id,
                        "revision": unit["revision"],
                        "stage": unit["stage"],
                        "drill_id": existing["id"],
                        "material": mat,
                        # F09 fix: report actual Azure ref analysis cache status, not deterministic guide existence!
                        "ref_status": "ready" if mat.get("ref_prosody_cached") else "pending",
                        "reused": True,
                    }
    finally:
        conn.close()

    if settings.get("azure_speech_key") and settings.get("azure_speech_region"):
        require_external_consent(settings, "tts", unit_id=unit_id, revision=unit["revision"])

    # Synthesize outside DB transaction
    tts_res = azure_tts.synthesize_sentence(
        text=text,
        speech_key=settings.get("azure_speech_key", ""),
        speech_region=settings.get("azure_speech_region", ""),
        output_dir=storage.AUDIO_DIR,
        voice=voice,
        rate=body.rate,
    )
    if not tts_res.get("ok"):
        status = 503 if tts_res.get("code") == "TTS_UNCONFIGURED" else (422 if tts_res.get("code") in ("TEXT_TOO_LONG", "INVALID_VOICE", "INVALID_RATE") else 502)
        raise_topic_error(
            status,
            tts_res.get("code", "TTS_UNAVAILABLE"),
            tts_res.get("message", "句子已保存，暂时没能生成示范音。"),
            retryable=bool(tts_res.get("retryable", True)),
            unit_id=unit_id,
            revision=unit["revision"],
        )

    synth_wav = Path(tts_res["path"])

    # Atomic transaction: re-check existing drill mapping (R09 fix!) + create independent V1 material + write drill mapping
    conn = storage.get_conn()
    created_wav: Path | None = None
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        if expected_rev is not None and expected_rev != fresh["revision"]:
            raise_topic_error(
                409,
                "VERSION_CONFLICT",
                "版本冲突。",
                unit_id=unit_id,
                revision=fresh["revision"],
                extra={"current": sanitize_unit_for_client(fresh)},
            )

        # R09 fix: re-check inside write transaction in case a concurrent identical request already committed this drill!
        for existing in (fresh["snapshot"].get("drills") or []):
            if (
                existing.get("source_id") == body.source_id
                and existing.get("variant") == body.variant
                and existing.get("voice") == tts_res["voice"]
                and round(float(existing.get("rate", 1.0)), 2) == round(float(tts_res["rate"]), 2)
                and existing.get("text") == text
                and existing.get("material_id")
            ):
                mat_row = conn.execute("SELECT * FROM materials WHERE id=?", (int(existing["material_id"]),)).fetchone()
                if mat_row and (mat_row["transcript"] or "").strip() == text:
                    mat_existing = storage.get_material(int(existing["material_id"]))
                    if mat_existing:
                        return {
                            "unit_id": unit_id,
                            "revision": fresh["revision"],
                            "stage": fresh["stage"],
                            "drill_id": existing["id"],
                            "material": mat_existing,
                            "ref_status": "ready" if mat_existing.get("ref_prosody_cached") else "pending",
                            "reused": True,
                        }

        mat_title = f"{fresh['title'][:28]} · {label_suffix}"
        mat, created_wav = create_material_from_wav_in_conn(
            conn=conn,
            title=mat_title,
            transcript=text,
            source_wav=synth_wav,
            tags=f"topic-drill,tts:{tts_res['voice']}",
        )

        fsnap = json.loads(json.dumps(fresh["snapshot"]))
        drill_id = f"d_{uuid.uuid4().hex[:8]}"
        drill_obj = {
            "id": drill_id,
            "source_id": body.source_id,
            "variant": body.variant,
            "voice": tts_res["voice"],
            "rate": tts_res["rate"],
            "source_kind": "synthesized_ga",
            "material_id": mat["id"],
            "session_ids": [],
            "text": text,
            "created_at": topics_db.utc_now_iso(),
        }
        fsnap.setdefault("drills", []).append(drill_obj)
        fsnap["resume"] = {
            "view": "drill",
            "item_id": drill_id,
            "sentence_id": (fsnap.get("resume") or {}).get("sentence_id"),
        }

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, fresh["revision"], stage="drill", snapshot=fsnap)
        if err == "VERSION_CONFLICT":
            conn.rollback()
            if created_wav and created_wav.exists():
                created_wav.unlink(missing_ok=True)
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)

        resp = {
            "unit_id": unit_id,
            "revision": updated["revision"],  # type: ignore[index]
            "stage": "drill",
            "drill_id": drill_id,
            "material": mat,
            "ref_status": "pending",
            "reused": False,
        }
        topics_db.save_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/drills", fp, 200, resp)
        conn.commit()
    except Exception:
        conn.rollback()
        if created_wav and created_wav.exists():
            created_wav.unlink(missing_ok=True)
        raise
    finally:
        conn.close()

    # Post-commit retryable reference analysis (Azure ref words + deterministic StudyGuide)
    analyzed_mat, ref_status = analyze_material_reference_safe(mat["id"])
    resp["material"] = analyzed_mat or mat
    resp["ref_status"] = ref_status
    return resp


def reserve_compare_attempt(
    *,
    attempt_id: str,
    unit_id: str,
    drill_id: str,
    material_id: int,
) -> tuple[str, int | None]:
    """
    R04 fix: atomically reserve a topic compare attempt BEFORE running prosody/Azure/insert.
    Returns ("reserved", None) | ("hit", existing_session_id) | ("conflict", None) | ("in_progress", None).
    """
    ctx_fp = topics_db.make_fingerprint({"unit_id": unit_id, "drill_id": drill_id, "material_id": int(material_id)})
    conn = storage.get_conn()
    try:
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO topic_compare_attempts
                (attempt_id, unit_id, drill_id, material_id, context_fp, session_id, status, created_at)
            VALUES (?, ?, ?, ?, ?, NULL, 'pending', ?)
            """,
            (attempt_id, unit_id, drill_id, int(material_id), ctx_fp, topics_db.utc_now_iso()),
        )
        if cur.rowcount == 1:
            conn.commit()
            return ("reserved", None)
        row = conn.execute(
            "SELECT unit_id, drill_id, material_id, context_fp, session_id, status FROM topic_compare_attempts WHERE attempt_id=?",
            (attempt_id,),
        ).fetchone()
        if not row:
            return ("conflict", None)
        if (
            row["unit_id"] != unit_id
            or row["drill_id"] != drill_id
            or int(row["material_id"]) != int(material_id)
            or (row["context_fp"] and row["context_fp"] != ctx_fp)
        ):
            return ("conflict", None)
        if row["status"] == "pending":
            return ("in_progress", None)
        return ("hit", int(row["session_id"]) if row["session_id"] is not None else None)
    finally:
        conn.close()


def release_compare_attempt(attempt_id: str) -> None:
    if not attempt_id:
        return
    conn = storage.get_conn()
    try:
        conn.execute("DELETE FROM topic_compare_attempts WHERE attempt_id=? AND status='pending'", (attempt_id,))
        conn.commit()
    finally:
        conn.close()


def attach_compare_session_in_conn(
    conn: Any,
    *,
    unit_id: str,
    drill_id: str,
    material_id: int,
    attempt_id: str,
    session_id: int,
) -> dict[str, Any]:
    """
    Called by `/api/compare` when in topic-drill mode inside the SAME transaction as session insert.
    Verifies unit <-> drill <-> material ownership and finalizes the reserved attempt_id.
    """
    unit = topics_db.get_unit_in_conn(conn, unit_id)
    if not unit:
        raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
    snap = json.loads(json.dumps(unit["snapshot"]))
    drills = snap.get("drills") or []
    drill = next((d for d in drills if d.get("id") == drill_id), None)
    if not drill or int(drill.get("material_id", -1)) != int(material_id):
        raise_topic_error(400, "DRILL_MATERIAL_MISMATCH", "该对比材料不属于当前主题精修任务。", unit_id=unit_id)

    sids = list(drill.get("session_ids") or [])
    if session_id not in sids:
        sids.append(session_id)
    drill["session_ids"] = sids
    snap["drills"] = drills
    topics_db.update_unit_in_conn(conn, unit_id, None, snapshot=snap)

    ctx_fp = topics_db.make_fingerprint({"unit_id": unit_id, "drill_id": drill_id, "material_id": int(material_id)})
    if attempt_id:
        conn.execute(
            """
            INSERT INTO topic_compare_attempts
                (attempt_id, unit_id, drill_id, material_id, context_fp, session_id, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'done', ?)
            ON CONFLICT(attempt_id) DO UPDATE SET session_id=excluded.session_id, status='done'
            """,
            (attempt_id, unit_id, drill_id, int(material_id), ctx_fp, session_id, topics_db.utc_now_iso()),
        )
    return drill


def lookup_compare_attempt(attempt_id: str) -> int | None:
    if not attempt_id:
        return None
    conn = storage.get_conn()
    try:
        row = conn.execute("SELECT session_id FROM topic_compare_attempts WHERE attempt_id=? AND status='done'", (attempt_id,)).fetchone()
        return int(row["session_id"]) if row and row["session_id"] is not None else None
    finally:
        conn.close()


# ---- Transfer (Blind New-Scenario Question & Answer) ----

def create_transfer(
    unit_id: str,
    body: CreateTransferRequest,
    if_match: str | None = None,
    idem_key: str = "",
) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    fp = topics_db.make_fingerprint(body.model_dump())

    conn = storage.get_conn()
    try:
        hit_status, cached_resp, _ = topics_db.lookup_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/transfers", fp)
        if hit_status == "conflict":
            raise_topic_error(409, "IDEMPOTENCY_CONFLICT", "相同的 Idempotency-Key 使用了不同的参数。", unit_id=unit_id)
        if hit_status == "hit" and cached_resp is not None:
            return cached_resp

        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = unit["snapshot"]
        source_sentence = ""
        point = ""
        if body.drill_id:
            drill = next((d for d in (snap.get("drills") or []) if d.get("id") == body.drill_id), None)
            if drill:
                source_sentence = drill.get("text", "")
                card = next((c for c in ((snap.get("review") or {}).get("cards") or []) if c.get("id") == drill.get("source_id")), None)
                if card:
                    point = card.get("point", "")
        if not source_sentence and body.card_id:
            card = next((c for c in ((snap.get("review") or {}).get("cards") or []) if c.get("id") == body.card_id), None)
            if card:
                source_sentence = card.get("minimal") or card.get("quote") or ""
                point = card.get("point", "")
        if not source_sentence:
            # Fallback to latest practiced or learner sentence
            drills = snap.get("drills") or []
            if drills:
                source_sentence = drills[-1].get("text", "")
            else:
                turns = [t for t in ((snap.get("chat") or {}).get("turns") or []) if t.get("role") == "learner" and not t.get("excluded")]
                if turns:
                    source_sentence = turns[-1].get("edited") or turns[-1].get("raw") or ""
    finally:
        conn.close()

    settings = storage.get_all_settings()
    if settings.get("gemini_api_key") or settings.get("openai_api_key"):
        res = coach.generate_transfer_prompt(
            source_sentence=source_sentence or unit["title"],
            point=point,
            skill=unit["skill"],
            topic_title=unit["title"],
            settings=settings,
        )
        if res.get("ok"):
            tdata = res["data"]
        else:
            raise_topic_error(502, res.get("code", "LLM_UNAVAILABLE"), res.get("message", "生成换题失败。"), retryable=True, unit_id=unit_id)
    else:
        tdata = {
            "question": "Think about a different part of your week—what is something that takes more effort or time than you expected, and why?",
            "scenario_zh": "换一个日常场景，用自己的话脱稿回答约 15–30 秒。",
            "hint_starter": "In my daily life, I usually...",
        }

    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        fsnap = json.loads(json.dumps(fresh["snapshot"]))
        tr_id = f"tr_{uuid.uuid4().hex[:8]}"
        transfer_obj = {
            "id": tr_id,
            "drill_id": body.drill_id,
            "card_id": body.card_id,
            "question": tdata["question"],
            "scenario_zh": tdata.get("scenario_zh", ""),
            "hint_starter": tdata.get("hint_starter", ""),
            "target_point": point,
            "attempts": [],
            "answer_text": None,
            "feedback": None,
            "created_at": topics_db.utc_now_iso(),
        }
        fsnap.setdefault("transfers", []).append(transfer_obj)
        fsnap["resume"] = {"view": "transfer", "item_id": tr_id, "sentence_id": (fsnap.get("resume") or {}).get("sentence_id")}

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, stage="transfer", snapshot=fsnap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)

        resp = {
            "unit_id": unit_id,
            "revision": updated["revision"],  # type: ignore[index]
            "transfer_id": tr_id,
            "transfer": transfer_obj,
            "unit": sanitize_unit_for_client(updated),  # type: ignore[arg-type]
        }
        topics_db.save_idempotency(conn, idem_key, f"POST:/api/topics/{unit_id}/transfers", fp, 200, resp)
        conn.commit()
        return resp
    finally:
        conn.close()


def submit_transfer_answer(
    unit_id: str,
    transfer_id: str,
    body: TransferAnswerRequest,
    if_match: str | None = None,
) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = unit["snapshot"]
        tr = next((t for t in (snap.get("transfers") or []) if t.get("id") == transfer_id), None)
        if not tr:
            raise_topic_error(404, "TRANSFER_NOT_FOUND", "换题任务不存在。", unit_id=unit_id)

        draft = snap.get("draft")
        audio_id: str | None = None
        mode = "text"
        raw_text = ""
        if body.draft_id and draft and draft.get("draft_id") == body.draft_id:
            mode = "voice"
            audio_id = draft.get("audio_id")
            raw_text = (body.edited or draft.get("raw") or "").strip()
        else:
            raw_text = (body.edited or body.text or "").strip()

        if not raw_text:
            raise_topic_error(422, "EMPTY_ANSWER", "请先录音或输入你的回答。", unit_id=unit_id)
        question_text = tr.get("question", "")
        target_point = tr.get("target_point", "")
    finally:
        conn.close()

    settings = storage.get_all_settings()
    # F08 fix: NEVER fake clear=True when LLM is unconfigured, unconsented, or fails! Use clear=None + status='unevaluated'.
    if (settings.get("gemini_api_key") or settings.get("openai_api_key")) and has_external_consent(settings, "llm"):
        ev = coach.evaluate_transfer_answer(
            question=question_text,
            answer_text=raw_text,
            target_point=target_point,
            used_hint=body.used_hint,
            settings=settings,
        )
        feedback = ev["data"] if ev.get("ok") else {
            "clear": None,
            "status": "unevaluated",
            "verdict_zh": "回答已保存，自动点评暂时不可用（未评测），你可以先回听或重试。",
            "evidence_span": "",
            "suggestion_zh": "",
        }
    else:
        feedback = {
            "clear": None,
            "status": "unevaluated",
            "verdict_zh": "回答已保存（当前未启用文本模型自动点评，未做清晰度判定）。",
            "evidence_span": "",
            "suggestion_zh": "",
        }

    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        fsnap = json.loads(json.dumps(fresh["snapshot"]))
        ftr = next((t for t in (fsnap.get("transfers") or []) if t.get("id") == transfer_id), None)
        if not ftr:
            raise_topic_error(404, "TRANSFER_NOT_FOUND", "换题任务不存在。", unit_id=unit_id)

        attempt = {
            "id": f"ta_{uuid.uuid4().hex[:6]}",
            "mode": mode,
            "audio_id": audio_id,
            "audio_url": f"/api/topics/{unit_id}/audio/{audio_id}" if audio_id else None,
            "text": raw_text,
            "used_hint": bool(body.used_hint),
            "feedback": feedback,
            "created_at": topics_db.utc_now_iso(),
        }
        ftr.setdefault("attempts", []).append(attempt)
        ftr["answer_text"] = raw_text
        ftr["audio_id"] = audio_id
        ftr["audio_url"] = attempt["audio_url"]
        ftr["used_hint"] = bool(body.used_hint)
        ftr["feedback"] = feedback
        if body.draft_id and (fsnap.get("draft") or {}).get("draft_id") == body.draft_id:
            fsnap["draft"] = None

        # Record transfer event (NEVER counts toward cross-day mastery!)
        l_day = scheduler.local_day_for_tz(body.timezone)
        for ch in fsnap.get("chunks") or []:
            if ch.get("id") in (fsnap.get("focus_ids") or []) and ch.get("expression_id"):
                eid = ch["expression_id"]
                if conn.execute("SELECT id FROM expression_bank WHERE id=?", (eid,)).fetchone():
                    topics_db.record_expression_event_in_conn(
                        conn,
                        expression_id=eid,
                        unit_id=unit_id,
                        kind="transfer",
                        evidence_key=f"{unit_id}/{eid}/{transfer_id}/{attempt['id']}/transfer",
                        payload={"transfer_id": transfer_id, "text": raw_text, "used_hint": body.used_hint, "clear": feedback.get("clear")},
                        local_day=l_day,
                    )

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, snapshot=fsnap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)
        conn.commit()
        return {
            "unit_id": unit_id,
            "revision": updated["revision"],  # type: ignore[index]
            "transfer": ftr,
            "attempt": attempt,
            "unit": sanitize_unit_for_client(updated),  # type: ignore[arg-type]
        }
    finally:
        conn.close()


# ---- Finish & Summary ----

def finish_topic_unit(unit_id: str, body: FinishTopicRequest, if_match: str | None = None) -> dict[str, Any]:
    expected_rev = parse_if_match(if_match)
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = json.loads(json.dumps(unit["snapshot"]))
        turns = [t for t in ((snap.get("chat") or {}).get("turns") or []) if t.get("role") == "learner" and not t.get("excluded")]
        transfers = snap.get("transfers") or []
        drills = snap.get("drills") or []

        first_quote = (turns[0].get("edited") or turns[0].get("raw") or "") if turns else ""
        latest_transfer = next((tr for tr in reversed(transfers) if tr.get("answer_text")), None)
        summary = {
            "outcome": body.outcome,
            "skip_reason": body.skip_reason,
            "initial_quote": first_quote,
            "transfer_answer": latest_transfer.get("answer_text") if latest_transfer else None,
            "transfer_used_hint": latest_transfer.get("used_hint") if latest_transfer else False,
            "transfer_feedback": latest_transfer.get("feedback") if latest_transfer else None,
            "learner_rounds": len(turns),
            "drills_count": len(drills),
            "saved_count": len(snap.get("saved_items") or []),
            "finished_at": topics_db.utc_now_iso(),
        }
        snap["summary"] = summary
        if snap.get("chat"):
            snap["chat"]["locked"] = True
        snap["resume"] = {"view": "done", "item_id": None, "sentence_id": (snap.get("resume") or {}).get("sentence_id")}

        updated, err = topics_db.update_unit_in_conn(conn, unit_id, expected_rev, stage="done", snapshot=snap)
        if err == "VERSION_CONFLICT":
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=updated["revision"] if updated else None)
        conn.commit()
        return sanitize_unit_for_client(updated)  # type: ignore[arg-type]
    finally:
        conn.close()


# ---- V2.2 Cross-Topic Settlement ----

def settle_topic_expressions(
    unit_id: str,
    body: SettleTopicRequest,
    if_match: str | None = None,
) -> dict[str, Any]:
    """
    Settle independent cross-day/cross-topic expression reuse on a frozen/finished chat.
    Idempotent: re-running updates the same evidence_key and recomputes expression states deterministically.
    """
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        snap = unit["snapshot"]
        chat = snap.get("chat") or {}
        chat_version = int(chat.get("version", 1))
        turns = [t for t in (chat.get("turns") or []) if t.get("role") == "learner" and not t.get("excluded")]
        if not turns:
            return {"ok": True, "unit_id": unit_id, "hits": [], "uncertain": [], "status": "no_turns"}

        # F19 fix: prioritize this unit's hidden_due targets first, then other active expressions!
        due_ids = [d["id"] for d in (chat.get("hidden_due") or []) if d.get("id")]
        active_rows = conn.execute("SELECT * FROM expression_bank WHERE state='active'").fetchall()
        due_first = []
        others = []
        for r in active_rows:
            s = scheduler.summarize_expression_evidence_in_conn(conn, r["id"])
            if s.get("initial_unit_id") == unit_id:
                continue
            if r["id"] in due_ids:
                due_first.append(dict(r))
            else:
                others.append(dict(r))
        candidates = due_first + others
    finally:
        conn.close()

    if not candidates:
        return {"ok": True, "unit_id": unit_id, "hits": [], "uncertain": [], "status": "no_candidates"}

    settings = storage.get_all_settings()
    judgments: list[dict[str, Any]] = []
    if not (settings.get("gemini_api_key") or settings.get("openai_api_key")) or not has_external_consent(settings, "llm"):
        # F21 fix: do NOT write empty settled_at when judge wasn't run so future retry can settle properly
        return {"ok": False, "unit_id": unit_id, "hits": [], "uncertain": [], "status": "unevaluated"}

    res = coach.judge_expression_reuse(turns=turns, candidate_expressions=candidates, settings=settings)
    if not res.get("ok"):
        return {"ok": False, "unit_id": unit_id, "hits": [], "uncertain": [], "status": "failed"}
    judgments = res["data"].get("judgments") or []

    turn_map = {t["id"]: t for t in turns}
    conn = storage.get_conn()
    try:
        fresh = topics_db.get_unit_in_conn(conn, unit_id)
        if not fresh:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        # R05 fix: discard stale settlement if chat.version changed during LLM judge!
        if int((fresh["snapshot"].get("chat") or {}).get("version", 1)) != chat_version:
            raise_topic_error(
                409,
                "CHAT_VERSION_CHANGED",
                "结算期间对话原话已修订，已丢弃过期结算结果，请重新核对。",
                unit_id=unit_id,
                revision=fresh["revision"],
                extra={"current": sanitize_unit_for_client(fresh)},
            )

        hits = []
        uncertain = []
        touched_eids: set[str] = set()
        for j in judgments:
            eid = j["expression_id"]
            tid = j["turn_id"]
            t_obj = turn_map.get(tid)
            if not t_obj:
                continue
            t_rev = int(t_obj.get("revision", 1))
            l_day = t_obj.get("local_day") or scheduler.local_day_for_tz(body.timezone)
            occurred_at = t_obj.get("created_at") or topics_db.utc_now_iso()

            # Check prior exposures before turn
            prior_exp = conn.execute(
                "SELECT 1 FROM expression_events WHERE expression_id=? AND unit_id=? AND kind='exposure' AND invalidated_at IS NULL AND occurred_at <= ? LIMIT 1",
                (eid, unit_id, occurred_at),
            ).fetchone()

            if not (j.get("fits_context") and j.get("pattern_used")):
                verdict = "not_matched"
            elif t_obj.get("mode") != "voice" or t_obj.get("edited") or t_obj.get("edited_before_submit") or t_obj.get("help_requested") or t_obj.get("asr_disputed"):
                verdict = "uncertain" if t_obj.get("asr_disputed") else "assisted"
            elif prior_exp:
                verdict = "assisted"
            else:
                verdict = "independent"

            ev_key = f"{unit_id}/{eid}/{tid}/{t_rev}/use"
            ev = topics_db.record_expression_event_in_conn(
                conn,
                expression_id=eid,
                unit_id=unit_id,
                kind="use",
                evidence_key=ev_key,
                turn_id=tid,
                verdict=verdict,
                occurred_at=occurred_at,
                local_day=l_day,
                payload={
                    "turn_revision": t_rev,
                    "mode": t_obj.get("mode", "voice"),
                    "audio_id": t_obj.get("audio_id"),
                    "edited_before_submit": bool(t_obj.get("edited") or t_obj.get("edited_before_submit")),
                    "help_requested": bool(t_obj.get("help_requested")),
                    "asr_disputed": bool(t_obj.get("asr_disputed")),
                    "quote": t_obj.get("raw", ""),
                    "span": j.get("span", ""),
                    "fits_context": bool(j.get("fits_context")),
                    "pattern_used": bool(j.get("pattern_used")),
                    "reason_zh": j.get("reason_zh", ""),
                    "topic_key": fresh["topic_key"],
                    "rule_version": 1,
                },
            )
            touched_eids.add(eid)
            if verdict == "independent" and ev.get("verdict") == "independent":
                hits.append({**j, "event_id": ev["event_id"], "verdict": verdict, "local_day": l_day, "audio_id": t_obj.get("audio_id")})
            elif verdict == "uncertain":
                uncertain.append({**j, "event_id": ev["event_id"], "verdict": verdict})

        recomputed_map = {}
        for eid in touched_eids:
            rec = scheduler.recompute_expression_state_in_conn(conn, eid)
            if rec:
                recomputed_map[eid] = {
                    "state": rec["state"],
                    "pattern": rec["pattern"],
                    "independent_days": rec["evidence_summary"]["independent_days"],
                    "cross_topic_met": rec["evidence_summary"]["cross_topic_met"],
                    "needs_cross_topic": rec["evidence_summary"]["needs_cross_topic"],
                }

        for h in hits:
            h["progress"] = recomputed_map.get(h["expression_id"])

        fsnap = json.loads(json.dumps(fresh["snapshot"]))
        fsnap["settlement"] = {
            "chat_version": int((fsnap.get("chat") or {}).get("version", 1)),
            "settled_at": topics_db.utc_now_iso(),
            "hits": hits,
            "uncertain": uncertain,
        }
        updated, _ = topics_db.update_unit_in_conn(conn, unit_id, None, snapshot=fsnap)
        conn.commit()
        return {
            "ok": True,
            "unit_id": unit_id,
            "revision": updated["revision"],  # type: ignore[index]
            "hits": hits,
            "uncertain": uncertain,
            "recomputed": recomputed_map,
        }
    finally:
        conn.close()


# ---- Expressions Save / Activate / Patch / Dismiss ----

def save_unit_expression(unit_id: str, body: SaveExpressionRequest) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)

        snap = json.loads(json.dumps(unit["snapshot"]))
        reading_obj = snap.get("reading") or {}
        reading_ver = int(reading_obj.get("version", 1))
        l_day = scheduler.local_day_for_tz(body.timezone)
        now_iso = topics_db.utc_now_iso()

        pattern = (body.pattern or "").strip()
        meaning_zh = (body.meaning_zh or "").strip()
        quote = (body.context_sentence or "").strip()
        kind = body.kind
        matched_chunk: dict[str, Any] | None = None

        for ch in snap.get("chunks") or []:
            if ch.get("id") == body.source_id or (body.pattern_id and ch.get("id") == body.pattern_id):
                matched_chunk = ch
                pattern = pattern or ch.get("pattern", "")
                meaning_zh = meaning_zh or ch.get("meaning_zh") or ch.get("intent_zh", "")
                quote = quote or ch.get("example", "")
                kind = "chunk"
                break

        if not pattern:
            for s in reading_obj.get("sentences") or []:
                if s.get("id") == body.source_id:
                    pattern = s["text"]
                    quote = s["text"]
                    kind = "sentence"
                    break

        if not pattern:
            raise_topic_error(400, "MISSING_PATTERN", "请提供要收藏的表达或原句。", unit_id=unit_id)

        # Backlog warning if activating while overdue queue is heavy (still allowed if user insists!)
        backlog = scheduler.get_review_backlog_in_conn(conn)
        state = "active" if body.intent == "activate" else "saved"
        next_due = None
        if state == "active":
            from datetime import datetime, timedelta, timezone

            next_due = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(timespec="seconds").replace("+00:00", "Z")

        expr = topics_db.upsert_expression_in_conn(
            conn,
            pattern=pattern,
            meaning_zh=meaning_zh or "个人收藏表达",
            kind=kind,
            state=state,
            next_due_at=next_due,
        )
        ev_key = f"{unit_id}/{expr['id']}/{body.source_id}/source"
        topics_db.record_expression_event_in_conn(
            conn,
            expression_id=expr["id"],
            unit_id=unit_id,
            kind="source",
            evidence_key=ev_key,
            local_day=l_day,
            occurred_at=now_iso,
            payload={
                "source_id": body.source_id,
                "reading_version": reading_ver,
                "quote": quote or pattern,
                "example": matched_chunk.get("example") if matched_chunk else quote,
                "initial_topic_key": unit["topic_key"],
                "initial_day": l_day,
                "activated": state == "active",
                "rule_version": 1,
            },
        )

        # Link chunk -> expression_id and store in unit saved_items preserving reading_version & sentence context
        if matched_chunk is not None:
            matched_chunk["expression_id"] = expr["id"]
        saved_items = list(snap.get("saved_items") or [])
        if not any(x.get("expression_id") == expr["id"] and x.get("source_id") == body.source_id for x in saved_items):
            saved_items.append(
                {
                    "expression_id": expr["id"],
                    "source_id": body.source_id,
                    "reading_version": reading_ver,
                    "pattern": expr["pattern"],
                    "meaning_zh": expr["meaning_zh"],
                    "quote": quote or pattern,
                    "state": expr["state"],
                    "saved_at": now_iso,
                }
            )
        snap["saved_items"] = saved_items
        updated, _ = topics_db.update_unit_in_conn(conn, unit_id, None, snapshot=snap)
        conn.commit()
        return {
            "ok": True,
            "expression_id": expr["id"],
            "expression": expr,
            "backlog_warning": backlog["pause_new_recommended"] if state == "active" else False,
            "backlog": backlog,
            "revision": updated["revision"],  # type: ignore[index]
        }
    finally:
        conn.close()


def patch_expression(expression_id: str, body: PatchExpressionRequest) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        row = conn.execute("SELECT * FROM expression_bank WHERE id=?", (expression_id,)).fetchone()
        if not row:
            raise_topic_error(404, "EXPRESSION_NOT_FOUND", "表达记录不存在。")
        if body.expected_updated_at and body.expected_updated_at != row["updated_at"]:
            raise_topic_error(409, "VERSION_CONFLICT", "表达状态已被更新，请刷新后重试。")

        next_state = body.state or row["state"]
        next_due = body.next_due_at if body.next_due_at is not None else row["next_due_at"]
        manual_due = body.next_due_at if body.next_due_at is not None else (row["manual_due_at"] if "manual_due_at" in row.keys() else None)
        activated_at = row["activated_at"] if "activated_at" in row.keys() else None
        now_iso = topics_db.utc_now_iso()
        if next_state == "active" and not activated_at:
            activated_at = now_iso
        conn.execute(
            "UPDATE expression_bank SET state=?, next_due_at=?, manual_due_at=?, activated_at=?, updated_at=? WHERE id=?",
            (next_state, next_due, manual_due, activated_at, now_iso, expression_id),
        )
        # Recompute so mastered is ALWAYS derived from evidence (never manually forged, paused & manual_due preserved)
        recomputed = scheduler.recompute_expression_state_in_conn(conn, expression_id)
        conn.commit()
        return recomputed  # type: ignore[return-value]
    finally:
        conn.close()


def dismiss_expression_event(expression_id: str, event_id: str, body: DismissEventRequest) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        ev = conn.execute(
            "SELECT * FROM expression_events WHERE event_id=? AND expression_id=?",
            (event_id, expression_id),
        ).fetchone()
        if not ev:
            raise_topic_error(404, "EVENT_NOT_FOUND", "证据记录不存在。")

        payload = json.loads(ev["payload_json"] or "{}")
        inv_reason = ev["invalidation_reason"] if "invalidation_reason" in ev.keys() else None
        if body.undo:
            # R07 & F21 fix: NEVER allow undo to resurrect an event invalidated because the learner excluded/edited the turn!
            if inv_reason and inv_reason != "user_dismissed":
                raise_topic_error(
                    409,
                    "CANNOT_UNDO_EXCLUDED_TURN",
                    "该条证据对应的发言已被排除或修订，不能通过撤销误判恢复。",
                )
            prev_verdict = payload.pop("previous_verdict", None) or "independent"
            payload.pop("dismiss_reason", None)
            conn.execute(
                "UPDATE expression_events SET verdict=?, invalidated_at=NULL, invalidation_reason=NULL, payload_json=? WHERE event_id=?",
                (prev_verdict, json.dumps(payload, ensure_ascii=False), event_id),
            )
        else:
            if ev["verdict"] != "excluded":
                payload["previous_verdict"] = ev["verdict"]
            payload["dismiss_reason"] = body.reason or "user_marked_false_positive"
            conn.execute(
                "UPDATE expression_events SET verdict='excluded', invalidated_at=?, invalidation_reason='user_dismissed', payload_json=? WHERE event_id=?",
                (topics_db.utc_now_iso(), json.dumps(payload, ensure_ascii=False), event_id),
            )

        recomputed = scheduler.recompute_expression_state_in_conn(conn, expression_id)
        # F21 fix: sync unit settlement snapshot hit status so refresh reflects dismissal/undo!
        unit_row = topics_db.get_unit_in_conn(conn, ev["unit_id"])
        if unit_row and unit_row["snapshot"].get("settlement"):
            usnap = json.loads(json.dumps(unit_row["snapshot"]))
            for h in usnap["settlement"].get("hits") or []:
                if h.get("event_id") == event_id:
                    h["dismissed"] = not body.undo
                    if recomputed:
                        h["progress"] = {
                            "state": recomputed["state"],
                            "pattern": recomputed["pattern"],
                            "independent_days": recomputed["evidence_summary"]["independent_days"],
                            "cross_topic_met": recomputed["evidence_summary"]["cross_topic_met"],
                            "needs_cross_topic": recomputed["evidence_summary"]["needs_cross_topic"],
                        }
            topics_db.update_unit_in_conn(conn, ev["unit_id"], None, snapshot=usnap)
        conn.commit()
        return {
            "ok": True,
            "expression": recomputed,
            "undone": bool(body.undo),
        }
    finally:
        conn.close()


# ---- Preview & Confirmed Deletion / Audio Cleanup ----

def delete_topic_unit(unit_id: str, preview: bool = True, confirm_revision: int | None = None) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)

        audio_rows = topics_db.list_topic_audio_for_unit(conn, unit_id)
        ev_rows = conn.execute(
            "SELECT event_id, expression_id, kind FROM expression_events WHERE unit_id=?",
            (unit_id,),
        ).fetchall()
        affected_eids = sorted({r["expression_id"] for r in ev_rows})
        orphan_eids = []
        for eid in affected_eids:
            other_cnt = int(
                conn.execute(
                    "SELECT COUNT(*) AS cnt FROM expression_events WHERE expression_id=? AND unit_id != ?",
                    (eid, unit_id),
                ).fetchone()["cnt"]
            )
            if other_cnt == 0:
                orphan_eids.append(eid)

        snap = unit["snapshot"]
        drills = snap.get("drills") or []
        preserved_materials = [
            {"material_id": d["material_id"], "text": d.get("text", "")}
            for d in drills
            if d.get("material_id") and storage.get_material(int(d["material_id"]))
        ]
        learner_turns_count = sum(1 for t in ((snap.get("chat") or {}).get("turns") or []) if t.get("role") == "learner")

        impact = {
            "unit_id": unit_id,
            "title": unit["title"],
            "revision": unit["revision"],
            "audio_files_count": sum(1 for a in audio_rows if not a.get("cleared_at")),
            "turns_count": learner_turns_count,
            "events_count": len(ev_rows),
            "orphan_expressions_count": len(orphan_eids),
            "preserved_materials": preserved_materials,
            "preserved_materials_count": len(preserved_materials),
        }
        if preview:
            return {"preview": True, "impact": impact}

        if confirm_revision is not None and confirm_revision != unit["revision"]:
            raise_topic_error(409, "VERSION_CONFLICT", "确认删除前主题已发生变化，请重新确认。", unit_id=unit_id, revision=unit["revision"])

        # Collect owned audio filenames (skip shared TTS cache files starting with tts_sent_)
        files_to_unlink = [
            a["filename"]
            for a in audio_rows
            if a.get("filename") and a["filename"].startswith("topic_")
        ]

        # R03 fix: purge all cached idempotency responses & compare attempts in the SAME transaction!
        topics_db.purge_idempotency_for_unit(conn, unit_id)
        cur = conn.execute(
            "DELETE FROM topic_units WHERE id=? AND revision=?",
            (unit_id, unit["revision"]),
        )
        if cur.rowcount == 0:
            conn.rollback()
            raise_topic_error(409, "VERSION_CONFLICT", "删除期间主题已被修改，请重新确认。", unit_id=unit_id)
        for eid in orphan_eids:
            conn.execute("DELETE FROM expression_bank WHERE id=?", (eid,))
        for eid in affected_eids:
            if eid not in orphan_eids:
                scheduler.recompute_expression_state_in_conn(conn, eid)
        conn.commit()

        for fname in files_to_unlink:
            p = storage.AUDIO_DIR / Path(fname).name
            if p.exists():
                p.unlink(missing_ok=True)

        return {"deleted": True, "impact": impact}
    finally:
        conn.close()


def clear_topic_audio(unit_id: str, preview: bool = True, confirm_revision: int | None = None) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        unit = topics_db.get_unit_in_conn(conn, unit_id)
        if not unit:
            raise_topic_error(404, "UNIT_NOT_FOUND", "主题单元不存在。", unit_id=unit_id)
        audio_rows = [
            a for a in topics_db.list_topic_audio_for_unit(conn, unit_id)
            if not a.get("cleared_at") and a.get("filename", "").startswith("topic_")
        ]
        impact = {
            "unit_id": unit_id,
            "revision": unit["revision"],
            "audio_files_count": len(audio_rows),
            "note": "仅清理本单元的个人录音原声，保留文本、复盘与已确认的使用证据。",
        }
        if preview:
            return {"preview": True, "impact": impact}
        if confirm_revision is not None and confirm_revision != unit["revision"]:
            raise_topic_error(409, "VERSION_CONFLICT", "版本冲突。", unit_id=unit_id, revision=unit["revision"])

        now_iso = topics_db.utc_now_iso()
        snap = json.loads(json.dumps(unit["snapshot"]))
        for t in (snap.get("chat") or {}).get("turns") or []:
            if t.get("audio_id"):
                t["audio_cleared"] = True
                t["audio_url"] = None
        for tr in snap.get("transfers") or []:
            if tr.get("audio_id"):
                tr["audio_cleared"] = True
                tr["audio_url"] = None
            for att in tr.get("attempts") or []:
                if att.get("audio_id"):
                    att["audio_cleared"] = True
                    att["audio_url"] = None
        # F21 fix: also clear stale audio references in settlement hits and expression_events payloads!
        if snap.get("settlement"):
            for h in snap["settlement"].get("hits") or []:
                if h.get("audio_id"):
                    h["audio_id"] = None
                    h["audio_cleared"] = True
        if snap.get("draft") and snap["draft"].get("audio_id"):
            snap["draft"] = None

        ev_rows = conn.execute("SELECT event_id, payload_json FROM expression_events WHERE unit_id=?", (unit_id,)).fetchall()
        for er in ev_rows:
            ep = json.loads(er["payload_json"] or "{}")
            if ep.get("audio_id"):
                ep["audio_id"] = None
                ep["audio_cleared"] = True
                conn.execute("UPDATE expression_events SET payload_json=? WHERE event_id=?", (json.dumps(ep, ensure_ascii=False), er["event_id"]))

        conn.execute(
            "UPDATE topic_audio_assets SET cleared_at=? WHERE unit_id=? AND filename LIKE 'topic_%'",
            (now_iso, unit_id),
        )
        updated, _ = topics_db.update_unit_in_conn(conn, unit_id, unit["revision"], snapshot=snap)
        conn.commit()

        for a in audio_rows:
            p = storage.AUDIO_DIR / Path(a["filename"]).name
            if p.exists():
                p.unlink(missing_ok=True)
        return {"cleared": True, "impact": impact, "revision": updated["revision"]}  # type: ignore[index]
    finally:
        conn.close()


def delete_expression(expression_id: str, preview: bool = True) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        row = conn.execute("SELECT * FROM expression_bank WHERE id=?", (expression_id,)).fetchone()
        if not row:
            raise_topic_error(404, "EXPRESSION_NOT_FOUND", "表达记录不存在。")
        ev_cnt = int(conn.execute("SELECT COUNT(*) AS cnt FROM expression_events WHERE expression_id=?", (expression_id,)).fetchone()["cnt"])
        impact = {
            "expression_id": expression_id,
            "pattern": row["pattern"],
            "events_count": ev_cnt,
            "note": "删除表达及关联证据，不会删除原有对话与练习材料。",
        }
        if preview:
            return {"preview": True, "impact": impact}

        # Filter dangling expression references in snapshots without deleting conversations
        units = conn.execute("SELECT id, snapshot_json FROM topic_units").fetchall()
        for u in units:
            if expression_id in (u["snapshot_json"] or ""):
                snap = json.loads(u["snapshot_json"])
                snap["saved_items"] = [x for x in (snap.get("saved_items") or []) if x.get("expression_id") != expression_id]
                for ch in snap.get("chunks") or []:
                    if ch.get("expression_id") == expression_id:
                        ch.pop("expression_id", None)
                if snap.get("chat") and snap["chat"].get("hidden_due"):
                    snap["chat"]["hidden_due"] = [d for d in snap["chat"]["hidden_due"] if d.get("id") != expression_id]
                conn.execute("UPDATE topic_units SET snapshot_json=? WHERE id=?", (json.dumps(snap, ensure_ascii=False), u["id"]))

        conn.execute("DELETE FROM expression_bank WHERE id=?", (expression_id,))
        conn.commit()
        return {"deleted": True, "impact": impact}
    finally:
        conn.close()


# ---- V2.2 Link Preview (SSRF-safe) ----

def preview_article_link(url: str) -> dict[str, Any]:
    settings = storage.get_all_settings()
    proxy = (settings.get("ytdlp_proxy") or "").strip()
    res = article_search.fetch_public_article(url, proxy=proxy)
    if not res.get("ok"):
        raise_topic_error(
            422,
            res.get("error_code", "LINK_PREVIEW_FAILED"),
            res.get("message", "无法提取该网页正文，已保留链接，可手动复制正文粘贴。"),
            retryable=res.get("error_code") in ("FETCH_TIMEOUT", "FETCH_FAILED"),
            extra={"url": url, "final_url": res.get("final_url", url), "snippet": res.get("snippet", "")},
        )
    return res
