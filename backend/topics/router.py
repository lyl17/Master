from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, Header, Query, UploadFile
from fastapi.responses import FileResponse, JSONResponse

from pydantic import BaseModel, Field

from backend.db import storage, topics as topics_db
from backend.topics import reading, scheduler, service
from backend.topics.schemas import (
    CreateDrillRequest,
    CreateTopicRequest,
    CreateTransferRequest,
    CreateTurnRequest,
    DiscoverRequest,
    DismissEventRequest,
    ExposureRequest,
    FinishTopicRequest,
    HintRequest,
    LinkPreviewRequest,
    PatchExpressionRequest,
    PatchReadingRequest,
    PatchTopicRequest,
    PatchTurnRequest,
    PatchWeaknessRequest,
    PreferencesPatchRequest,
    PrepareReadingRequest,
    QuestionRequest,
    RehearsalPromptsRequest,
    RehearsalRetellSubmitRequest,
    RehearsalWriteSubmitRequest,
    ReviewRequest,
    SaveExpressionRequest,
    SettleTopicRequest,
    SpeechRequest,
    TranscribeDraftRequest,
    TransferAnswerRequest,
    TransferRevealHintRequest,
    WeaknessBlindTestRequest,
    raise_topic_error,
)

router = APIRouter(tags=["topics"])


# ---- Fixed paths MUST be registered BEFORE dynamic /{unit_id} routes ----

@router.post("/api/topics/discover")
def api_topics_discover(body: DiscoverRequest) -> dict[str, Any]:
    return reading.discover_articles(
        query=body.query,
        mode=body.mode,
        time_filter=body.time_filter,
        tz_name=body.timezone,
        level=body.level,
        exclude_ids=body.exclude_ids,
    )


@router.get("/api/topics/preferences")
def api_get_preferences() -> dict[str, Any]:
    return topics_db.get_topic_preferences()


@router.patch("/api/topics/preferences")
def api_patch_preferences(body: PreferencesPatchRequest) -> dict[str, Any]:
    updated, err = topics_db.save_topic_preferences(
        body.model_dump(exclude_none=True),
        expected_version=body.version,
    )
    if err == "VERSION_CONFLICT":
        raise_topic_error(409, "VERSION_CONFLICT", "偏好已被更新，请刷新后重试。", extra={"current": updated})
    return updated  # type: ignore[return-value]


class ConsentPatchRequest(BaseModel):
    scopes: list[str] = Field(default_factory=lambda: ["llm", "asr", "tts", "search"])
    revoke: bool = False


@router.get("/api/topics/consent")
def api_get_consent() -> dict[str, Any]:
    return service.get_external_consent()


@router.patch("/api/topics/consent")
def api_patch_consent(body: ConsentPatchRequest) -> dict[str, Any]:
    return service.save_external_consent(body.scopes, revoke=body.revoke)


@router.post("/api/topics/link-preview")
def api_link_preview(body: LinkPreviewRequest) -> dict[str, Any]:
    return service.preview_article_link(body.url)


@router.get("/api/topics/report/weekly")
def api_weekly_report(
    end_day: str | None = Query(default=None),
    timezone: str = Query(default="Asia/Shanghai"),
) -> dict[str, Any]:
    conn = storage.get_conn()
    try:
        return scheduler.build_weekly_report_in_conn(conn, end_day=end_day, tz_name=timezone)
    finally:
        conn.close()


# ---- Topic Units CRUD & Workflow ----

@router.post("/api/topics")
def api_create_topic(
    body: CreateTopicRequest,
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> JSONResponse:
    data, status_code = service.create_topic_unit(body, idem_key=idempotency_key)
    return JSONResponse(content=data, status_code=status_code)


@router.get("/api/topics")
def api_list_topics(
    archived: bool | None = Query(default=False),
    q: str = Query(default=""),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    return topics_db.list_units(archived=archived, q=q, cursor=cursor, limit=limit)


@router.get("/api/topics/{unit_id}")
def api_get_topic(unit_id: str) -> dict[str, Any]:
    unit = topics_db.get_unit(unit_id)
    if not unit:
        raise_topic_error(404, "UNIT_NOT_FOUND", "主题学习单元不存在。", unit_id=unit_id)
    return service.sanitize_unit_for_client(unit)


@router.patch("/api/topics/{unit_id}")
def api_patch_topic(
    unit_id: str,
    body: PatchTopicRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.patch_topic_unit(unit_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/prepare")
def api_prepare_reading(
    unit_id: str,
    body: PrepareReadingRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> dict[str, Any]:
    return service.prepare_reading(unit_id, body, if_match=if_match, idem_key=idempotency_key)


@router.patch("/api/topics/{unit_id}/reading")
def api_patch_reading(
    unit_id: str,
    body: PatchReadingRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.patch_reading(unit_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/questions")
def api_create_question(
    unit_id: str,
    body: QuestionRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> dict[str, Any]:
    return service.create_question(unit_id, body, if_match=if_match, idem_key=idempotency_key)


@router.post("/api/topics/{unit_id}/drafts")
def api_upload_draft(
    unit_id: str,
    purpose: str = Form("chat"),
    audio: UploadFile = File(...),
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.upload_audio_draft(unit_id, purpose=purpose, audio=audio, if_match=if_match)


@router.post("/api/topics/{unit_id}/drafts/{draft_id}/transcribe")
def api_transcribe_draft(
    unit_id: str,
    draft_id: str,
    body: TranscribeDraftRequest,
) -> dict[str, Any]:
    return service.transcribe_audio_draft(unit_id, draft_id, body)


@router.delete("/api/topics/{unit_id}/drafts/{draft_id}")
def api_delete_draft(unit_id: str, draft_id: str) -> dict[str, Any]:
    return service.delete_audio_draft(unit_id, draft_id)


@router.post("/api/topics/{unit_id}/turns")
def api_create_turn(
    unit_id: str,
    body: CreateTurnRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> dict[str, Any]:
    return service.create_learner_turn(unit_id, body, if_match=if_match, idem_key=idempotency_key)


@router.patch("/api/topics/{unit_id}/turns/{turn_id}")
def api_patch_turn(
    unit_id: str,
    turn_id: str,
    body: PatchTurnRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.patch_learner_turn(unit_id, turn_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/exposures")
def api_record_exposures(unit_id: str, body: ExposureRequest) -> dict[str, Any]:
    return service.record_exposures(unit_id, body)


@router.post("/api/topics/{unit_id}/hints")
def api_request_hint(unit_id: str, body: HintRequest) -> dict[str, Any]:
    return service.request_hint(unit_id, body)


@router.post("/api/topics/{unit_id}/rehearsal/prompts")
def api_rehearsal_prompts(
    unit_id: str,
    body: RehearsalPromptsRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.prepare_rehearsal_prompts(unit_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/rehearsal/write")
def api_rehearsal_write(
    unit_id: str,
    body: RehearsalWriteSubmitRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.submit_rehearsal_writing(unit_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/rehearsal/retell")
def api_rehearsal_retell(
    unit_id: str,
    body: RehearsalRetellSubmitRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.submit_rehearsal_retell(unit_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/review")
def api_generate_review(
    unit_id: str,
    body: ReviewRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> dict[str, Any]:
    return service.generate_review(unit_id, body, if_match=if_match, idem_key=idempotency_key)


@router.post("/api/topics/{unit_id}/speech")
def api_synthesize_speech(unit_id: str, body: SpeechRequest) -> dict[str, Any]:
    return service.synthesize_topic_speech(unit_id, body)


@router.post("/api/topics/{unit_id}/drills")
def api_create_drill(
    unit_id: str,
    body: CreateDrillRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> dict[str, Any]:
    return service.create_topic_drill(unit_id, body, if_match=if_match, idem_key=idempotency_key)


@router.post("/api/topics/{unit_id}/transfers")
def api_create_transfer(
    unit_id: str,
    body: CreateTransferRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
    idempotency_key: str = Header(default="", alias="Idempotency-Key"),
) -> dict[str, Any]:
    return service.create_transfer(unit_id, body, if_match=if_match, idem_key=idempotency_key)


@router.post("/api/topics/{unit_id}/transfers/{transfer_id}/reveal-hint")
def api_transfer_reveal_hint(
    unit_id: str,
    transfer_id: str,
    body: TransferRevealHintRequest,
) -> dict[str, Any]:
    return service.reveal_transfer_hint(unit_id, transfer_id, body)


@router.post("/api/topics/{unit_id}/transfers/{transfer_id}/answer")
def api_transfer_answer(
    unit_id: str,
    transfer_id: str,
    body: TransferAnswerRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.submit_transfer_answer(unit_id, transfer_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/finish")
def api_finish_topic(
    unit_id: str,
    body: FinishTopicRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.finish_topic_unit(unit_id, body, if_match=if_match)


@router.post("/api/topics/{unit_id}/settle")
def api_settle_topic(
    unit_id: str,
    body: SettleTopicRequest,
    if_match: str | None = Header(default=None, alias="If-Match"),
) -> dict[str, Any]:
    return service.settle_topic_expressions(unit_id, body, if_match=if_match)


@router.get("/api/topics/{unit_id}/audio/{audio_id}")
def api_get_topic_audio(unit_id: str, audio_id: str) -> FileResponse:
    row = topics_db.get_topic_audio(unit_id, audio_id)
    if not row or row.get("cleared_at"):
        raise_topic_error(404, "AUDIO_NOT_FOUND", "录音不存在或已清理。", unit_id=unit_id)
    path = (storage.AUDIO_DIR / Path(row["filename"]).name).resolve()
    if storage.AUDIO_DIR.resolve() not in path.parents or not path.exists():
        raise_topic_error(404, "AUDIO_NOT_FOUND", "音频文件不存在。", unit_id=unit_id)
    return FileResponse(path, media_type="audio/wav", filename=path.name)


@router.delete("/api/topics/{unit_id}")
def api_delete_topic(
    unit_id: str,
    preview: bool = Query(default=True),
    confirm_revision: int | None = Query(default=None),
) -> dict[str, Any]:
    return service.delete_topic_unit(unit_id, preview=preview, confirm_revision=confirm_revision)


@router.delete("/api/topics/{unit_id}/audio")
def api_clear_topic_audio(
    unit_id: str,
    preview: bool = Query(default=True),
    confirm_revision: int | None = Query(default=None),
) -> dict[str, Any]:
    return service.clear_topic_audio(unit_id, preview=preview, confirm_revision=confirm_revision)


# ---- Expression Bank & Evidence ----

@router.get("/api/expressions")
def api_list_expressions(
    q: str = Query(default=""),
    state: str = Query(default=""),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
) -> dict[str, Any]:
    return topics_db.list_expressions(q=q, state=state, cursor=cursor, limit=limit)


@router.post("/api/topics/{unit_id}/expressions")
def api_save_unit_expression(unit_id: str, body: SaveExpressionRequest) -> dict[str, Any]:
    return service.save_unit_expression(unit_id, body)


@router.get("/api/expressions/{expression_id}")
def api_get_expression(expression_id: str) -> dict[str, Any]:
    detail = topics_db.get_expression_detail(expression_id)
    if not detail:
        raise_topic_error(404, "EXPRESSION_NOT_FOUND", "表达记录不存在。")
    return detail


@router.patch("/api/expressions/{expression_id}")
def api_patch_expression(expression_id: str, body: PatchExpressionRequest) -> dict[str, Any]:
    return service.patch_expression(expression_id, body)


@router.post("/api/expressions/{expression_id}/events/{event_id}/dismiss")
def api_dismiss_event(expression_id: str, event_id: str, body: DismissEventRequest) -> dict[str, Any]:
    return service.dismiss_expression_event(expression_id, event_id, body)


@router.delete("/api/expressions/{expression_id}")
def api_delete_expression(expression_id: str, preview: bool = Query(default=True)) -> dict[str, Any]:
    return service.delete_expression(expression_id, preview=preview)


# ---- V2.4 P2: Weakness / Recurring Error Pattern Queue ----

@router.get("/api/weaknesses")
def api_list_weaknesses(
    state: str = Query(default=""),
    category: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=100),
) -> dict[str, Any]:
    return topics_db.list_weaknesses(state=state, category=category, limit=limit)


@router.patch("/api/weaknesses/{weakness_id}")
def api_patch_weakness(weakness_id: str, body: PatchWeaknessRequest) -> dict[str, Any]:
    return service.patch_weakness(weakness_id, body)


@router.post("/api/weaknesses/{weakness_id}/blind-test")
def api_blind_test_weakness(weakness_id: str, body: WeaknessBlindTestRequest) -> dict[str, Any]:
    return service.blind_test_weakness(weakness_id, body)


@router.delete("/api/weaknesses/{weakness_id}")
def api_delete_weakness(weakness_id: str) -> dict[str, Any]:
    return service.delete_weakness(weakness_id)
