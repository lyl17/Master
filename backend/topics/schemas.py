from __future__ import annotations

import uuid
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field

SKILLS = ("describe", "narrate", "opinion", "compare", "hypothesize", "stance", "organize", "ask")
SKILL_LABELS: dict[str, str] = {
    "describe": "描述事实",
    "narrate": "讲述经历",
    "opinion": "表达观点",
    "compare": "比较选择",
    "hypothesize": "假设推理",
    "stance": "表达态度",
    "organize": "组织长表达",
    "ask": "主动发问",
}
LEVELS = ("B1", "B1+", "B2")
SOURCE_KINDS = ("topic", "search", "paste", "material", "link")
STAGES = ("draft", "reading", "rehearsal", "chat", "review", "drill", "transfer", "done")
DRILL_VARIANTS = ("original", "minimal", "natural", "confirmed_alt", "example")
WEAKNESS_CATEGORIES = ("article", "prep", "collocation", "tense_number", "question_form", "skeleton", "other")
WEAKNESS_CATEGORY_LABELS: dict[str, str] = {
    "article": "冠词",
    "prep": "介词",
    "collocation": "搭配",
    "tense_number": "时态/单复数",
    "question_form": "提问语序",
    "skeleton": "句式骨架",
    "other": "表达准确度",
}


def raise_topic_error(
    status_code: int,
    code: str,
    message: str,
    *,
    retryable: bool = False,
    unit_id: str | None = None,
    revision: int | None = None,
    extra: dict[str, Any] | None = None,
) -> None:
    detail: dict[str, Any] = {
        "code": code,
        "message": message,
        "retryable": retryable,
        "request_id": f"req_{uuid.uuid4().hex[:10]}",
    }
    if unit_id is not None:
        detail["unit_id"] = unit_id
    if revision is not None:
        detail["revision"] = revision
    if extra:
        detail.update(extra)
    raise HTTPException(status_code=status_code, detail=detail)


class DiscoverRequest(BaseModel):
    query: str
    mode: Literal["auto", "create", "discover"] = "auto"
    time_filter: Literal["today_event", "today_published", "last_24h", "last_7d", "any"] = "any"
    timezone: str = "Asia/Shanghai"
    level: Literal["B1", "B1+", "B2"] = "B1+"
    exclude_ids: list[str] = Field(default_factory=list)


class PreferencesPatchRequest(BaseModel):
    interests: list[str] | None = None
    muted_topics: list[str] | None = None
    default_level: Literal["B1", "B1+", "B2"] | None = None
    version: int | None = None
    clear: bool = False


class CreateTopicRequest(BaseModel):
    kind: Literal["topic", "search", "paste", "material", "link"] = "topic"
    input: str = ""
    title: str = ""
    material_id: int | None = None
    candidate_id: str | None = None
    source_url: str | None = None
    source_publisher: str | None = None
    source_published_on: str | None = None
    level: Literal["B1", "B1+", "B2"] = "B1+"
    skill: Literal["describe", "narrate", "opinion", "compare", "hypothesize", "stance", "organize", "ask"] = "compare"
    goal: int = Field(default=4, ge=4, le=8)
    origin_id: str | None = None
    timezone: str = "Asia/Shanghai"
    topic_key: str | None = None


class PatchTopicRequest(BaseModel):
    resume: dict[str, Any] | None = None
    archived: bool | None = None
    focus_ids: list[str] | None = None
    skill: Literal["describe", "narrate", "opinion", "compare", "hypothesize", "stance", "organize", "ask"] | None = None
    goal: int | None = Field(default=None, ge=4, le=8)
    title: str | None = None
    topic_key: str | None = None


class PrepareReadingRequest(BaseModel):
    source_version: int = 1
    level: Literal["B1", "B1+", "B2"] = "B1+"
    simplify: bool = False
    length: Literal["short", "normal"] = "normal"
    view_original: bool = False
    reading_version: int | None = None
    timezone: str = "Asia/Shanghai"


class PatchReadingRequest(BaseModel):
    reading_version: int
    feedback: Literal["easy", "right", "hard"] | None = None
    focus_ids: list[str] | None = None


class LinkPreviewRequest(BaseModel):
    url: str


class QuestionRequest(BaseModel):
    after_turn_id: str | None = None
    chat_mode: Literal["mixed", "answer", "ask"] | None = None
    closing_reply: bool = False
    timezone: str = "Asia/Shanghai"


class RehearsalPromptsRequest(BaseModel):
    refresh: bool = False
    timezone: str = "Asia/Shanghai"


class RehearsalWriteAnswerItem(BaseModel):
    prompt_id: str
    answer: str


class RehearsalWriteSubmitRequest(BaseModel):
    answers: list[RehearsalWriteAnswerItem]
    prompt_set_id: str | None = None
    timezone: str = "Asia/Shanghai"


class RehearsalRetellSubmitRequest(BaseModel):
    draft_id: str | None = None
    text: str | None = None
    edited: str | None = None
    attempt_no: int = Field(default=1, ge=1, le=2)
    used_cues: bool = True
    duration_sec: float | None = None
    timezone: str = "Asia/Shanghai"


class TransferRevealHintRequest(BaseModel):
    timezone: str = "Asia/Shanghai"


class WeaknessBlindTestRequest(BaseModel):
    answer: str
    used_voice: bool = False
    timezone: str = "Asia/Shanghai"


class TranscribeDraftRequest(BaseModel):
    language_mode: Literal["auto", "mixed", "en", "zh"] = "auto"


class CreateTurnRequest(BaseModel):
    question_id: str
    draft_id: str | None = None
    text: str | None = None
    edited: str | None = None
    help_requested: bool = False
    timezone: str = "Asia/Shanghai"


class PatchTurnRequest(BaseModel):
    edited: str | None = None
    excluded: bool | None = None
    reason: str = ""
    timezone: str = "Asia/Shanghai"


class ExposureRequest(BaseModel):
    view: str
    source_ids: list[str] = Field(default_factory=list)
    expression_ids: list[str] = Field(default_factory=list)
    question_id: str | None = None
    timezone: str = "Asia/Shanghai"


class HintRequest(BaseModel):
    question_id: str
    type: Literal["starter", "chinese_rescue", "example"] = "starter"
    expression_ids: list[str] = Field(default_factory=list)
    chinese_query: str = ""
    timezone: str = "Asia/Shanghai"


class ReviewRequest(BaseModel):
    chat_version: int | None = None
    strict_audit: bool = True
    timezone: str = "Asia/Shanghai"


class SpeechRequest(BaseModel):
    source_id: str
    variant: Literal["original", "minimal", "natural", "confirmed_alt", "example", "sentence", "coach"] = "minimal"
    voice: str = "en-US-AriaNeural"
    rate: float = 1.0
    confirmed: bool = False


class CreateDrillRequest(BaseModel):
    source_id: str
    variant: Literal["original", "minimal", "natural", "confirmed_alt", "example"] = "minimal"
    voice: str = "en-US-AriaNeural"
    rate: float = 1.0
    confirmed: bool = False


class CreateTransferRequest(BaseModel):
    drill_id: str | None = None
    card_id: str | None = None
    timezone: str = "Asia/Shanghai"


class TransferAnswerRequest(BaseModel):
    draft_id: str | None = None
    text: str | None = None
    edited: str | None = None
    used_hint: bool = False
    timezone: str = "Asia/Shanghai"


class FinishTopicRequest(BaseModel):
    outcome: Literal["read", "chat", "practice"] = "practice"
    skip_reason: str = ""
    timezone: str = "Asia/Shanghai"


class SettleTopicRequest(BaseModel):
    chat_version: int | None = None
    timezone: str = "Asia/Shanghai"


class SaveExpressionRequest(BaseModel):
    source_id: str
    pattern_id: str | None = None
    intent: Literal["save", "activate"] = "save"
    pattern: str | None = None
    meaning_zh: str | None = None
    kind: Literal["word", "chunk", "sentence"] = "chunk"
    context_sentence: str | None = None
    timezone: str = "Asia/Shanghai"


class PatchExpressionRequest(BaseModel):
    state: Literal["saved", "active", "paused"] | None = None
    next_due_at: str | None = None
    expected_updated_at: str | None = None


class DismissEventRequest(BaseModel):
    reason: str = ""
    undo: bool = False


class PatchWeaknessRequest(BaseModel):
    state: Literal["active", "stabilized", "paused"] | None = None
    reset_streak: bool = False
