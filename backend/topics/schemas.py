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


CEFRLevel = Literal["A1", "A2", "B1", "B1+", "B2", "C1", "C2"]


class DiscoverRequest(BaseModel):
    query: str
    mode: Literal["auto", "create", "discover"] = "auto"
    time_filter: Literal["today_event", "today_published", "last_24h", "last_7d", "any"] = "any"
    timezone: str = "Asia/Shanghai"
    level: CEFRLevel = "B1+"
    min_minutes: int | None = Field(default=None, ge=1, le=20)
    max_minutes: int | None = Field(default=None, ge=1, le=25)
    exclude_ids: list[str] = Field(default_factory=list)


class PreferencesPatchRequest(BaseModel):
    interests: list[str] | None = None
    muted_topics: list[str] | None = None
    default_level: CEFRLevel | None = None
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
    level: CEFRLevel = "B1+"
    skill: Literal["describe", "narrate", "opinion", "compare", "hypothesize", "stance", "organize", "ask"] = "compare"
    goal: int = Field(default=4, ge=4, le=8)
    origin_id: str | None = None
    timezone: str = "Asia/Shanghai"
    topic_key: str | None = None
    opening_id: str | None = None
    daily_entry: Literal["article", "instant", "busuu"] | None = None
    curated_article_id: str | None = None
    busuu_target_phrase: str | None = None
    scene_zh: str | None = None
    opening_line: str | None = None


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
    level: CEFRLevel = "B1+"
    simplify: bool = False
    length: Literal["short", "normal", "long"] = "normal"
    min_minutes: int | None = Field(default=None, ge=1, le=20)
    max_minutes: int | None = Field(default=None, ge=1, le=25)
    skip_chunks: bool = False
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
    opening_id: str | None = None
    daily_mode: bool = False
    timezone: str = "Asia/Shanghai"


class DayPackRequest(BaseModel):
    reading_version: int = 1
    source_ids: list[str] = Field(default_factory=list)
    timezone: str = "Asia/Shanghai"


class WordExplainRequest(BaseModel):
    word: str = Field(min_length=1, max_length=80)
    sentence: str = ""
    sid: str = ""
    level: CEFRLevel = "B1+"


class UnknownWordEntry(BaseModel):
    word: str = Field(min_length=1, max_length=80)
    sid: str = ""
    ipa: str = ""
    pos: str = ""
    simple_en: str = ""
    example_en: str = ""
    zh: str = ""
    context_sentence: str = ""


class AddUnknownWordsRequest(BaseModel):
    items: list[UnknownWordEntry] = Field(min_length=1, max_length=30)
    timezone: str = "Asia/Shanghai"


class PatchVocabRequest(BaseModel):
    status: Literal["to_learn", "mastered"] | None = None
    want_speak: bool | None = None


class CreatePersonalBlockRequest(BaseModel):
    phrase: str = Field(..., min_length=3, max_length=120)
    meaning_zh: str = Field(default="", max_length=120)
    example_en: str = Field(default="", max_length=240)
    source_note: str = Field(default="", max_length=80)
    move: str = Field(default="custom", max_length=24)


class TonightSpeakStartRequest(BaseModel):
    force: bool = False


class TonightSpeakEvaluateRequest(BaseModel):
    phase: Literal["initial", "followup", "reaction"] = "initial"
    session_id: str | None = Field(default=None, max_length=64)
    text: str = Field(..., min_length=1, max_length=2000)
    used_voice: bool = False
    help_level: int = Field(default=0, ge=0, le=4)
    saw_demo: bool = False
    timezone: str = Field(default="Asia/Shanghai", max_length=64)


class RehearsalPromptsRequest(BaseModel):
    refresh: bool = False
    timezone: str = "Asia/Shanghai"


class RehearsalWriteAnswerItem(BaseModel):
    prompt_id: str
    answer: str


class RehearsalWriteSubmitRequest(BaseModel):
    answers: list[RehearsalWriteAnswerItem]
    prompt_set_id: str | None = None
    scope: Literal["rehearsal", "day"] = "rehearsal"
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


class AssistRescueItem(BaseModel):
    kind: Literal["inline_fix", "phrase_rescue"] = "inline_fix"
    before: str = Field(default="", max_length=120)
    after: str = Field(..., min_length=1, max_length=160)
    reason_zh: str = Field(default="", max_length=160)


class CreateTurnRequest(BaseModel):
    question_id: str
    draft_id: str | None = None
    text: str | None = None
    edited: str | None = None
    help_requested: bool = False
    scaffold_visible: bool = False
    revealed_block_ids: list[str] = Field(default_factory=list)
    assist_rescues: list[AssistRescueItem] = Field(default_factory=list, max_length=12)
    timezone: str = "Asia/Shanghai"


class ScaffoldRequest(BaseModel):
    turn_id: str | None = None
    force: bool = False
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
    source_hash: str | None = None
    played: Literal["none", "started", "ended"] | None = None
    transcript_seen: bool | None = None
    writing_seen: bool | None = None
    timezone: str = "Asia/Shanghai"


class HintRequest(BaseModel):
    question_id: str
    type: Literal["starter", "chinese_rescue", "example"] = "starter"
    expression_ids: list[str] = Field(default_factory=list)
    chinese_query: str = ""
    timezone: str = "Asia/Shanghai"


class ChatAssistRequest(BaseModel):
    draft: str = Field(default="", max_length=1200)
    question_id: str | None = None
    timezone: str = "Asia/Shanghai"


class ReviewRequest(BaseModel):
    chat_version: int | None = None
    strict_audit: bool = True
    timezone: str = "Asia/Shanghai"


class SpeechRequest(BaseModel):
    source_id: str
    variant: Literal["original", "minimal", "natural", "confirmed_alt", "example", "sentence", "coach", "day_demo", "evening_script"] = "minimal"
    voice: str = "en-US-AriaNeural"
    provider: Literal["auto", "gemini_tts", "elevenlabs", "azure"] | None = None
    rate: float = 1.0
    confirmed: bool = False


class CreateDrillRequest(BaseModel):
    source_id: str
    variant: Literal["original", "minimal", "natural", "confirmed_alt", "example", "evening_script"] = "minimal"
    voice: str = "en-US-AriaNeural"
    provider: Literal["auto", "gemini_tts", "elevenlabs", "azure"] | None = None
    rate: float = 1.0
    confirmed: bool = False


class PracticeStartRequest(BaseModel):
    force: bool = False
    reset: bool = False
    timezone: str = "Asia/Shanghai"


class PracticeMoreRequest(BaseModel):
    stage: Literal["stage1", "stage2"]
    target_id: str | None = None
    count: int | None = None
    pack_id: str | None = None
    pack_version: int | None = None
    timezone: str = "Asia/Shanghai"


class PracticeCheckRequest(BaseModel):
    stage: Literal["stage1", "stage2"]
    item_id: str
    answer: str
    pack_id: str | None = None
    pack_version: int | None = None
    attempt_id: str | None = None
    seen_hint: bool = False
    seen_model: bool = False
    timezone: str = "Asia/Shanghai"


class PracticeEveningScriptRequest(BaseModel):
    force: bool = False
    pack_id: str | None = None
    duration_tier: Literal["30s", "45s", "60s"] = "30s"
    framework_id: str | None = Field(default=None, max_length=40)
    timezone: str = "Asia/Shanghai"


class CustomEveningScriptRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    title_zh: str | None = Field(default=None, max_length=80)
    pack_id: str | None = None
    timezone: str = "Asia/Shanghai"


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
