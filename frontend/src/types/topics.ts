import type { Material } from "../types";

export type TopicSkill =
  | "describe"
  | "narrate"
  | "opinion"
  | "compare"
  | "hypothesize"
  | "stance"
  | "organize";

export const SKILL_LABELS: Record<TopicSkill, string> = {
  describe: "描述事实",
  narrate: "讲述经历",
  opinion: "表达观点",
  compare: "比较选择",
  hypothesize: "假设推理",
  stance: "表达态度",
  organize: "组织长表达",
};

export type ReadingLevel = "B1" | "B1+" | "B2";
export type TopicStage = "draft" | "reading" | "chat" | "review" | "drill" | "transfer" | "done";
export type SourceKind = "topic" | "search" | "paste" | "material" | "link";
export type DrillVariant = "original" | "minimal" | "natural" | "confirmed_alt" | "example";

export interface TopicApiErrorDetail {
  code: string;
  message: string;
  retryable?: boolean;
  request_id?: string;
  unit_id?: string;
  revision?: number;
  current?: TopicUnit;
  url?: string;
  final_url?: string;
  snippet?: string;
  consent_scope?: string;
  consent_target?: string;
  consent_data?: string;
}

export interface TopicCapabilities {
  llm_ready: boolean;
  search_ready: boolean;
  tts_ready: boolean;
  asr_ready: boolean;
  azure_ready: boolean;
  default_voice: string;
  coach_auto_play: boolean;
  external_consent?: {
    acknowledged: boolean;
    scopes: string[];
  };
}

export interface TopicPreferences {
  interests: string[];
  muted_topics: string[];
  default_level: ReadingLevel;
  version: number;
}

export interface DiscoveryCandidate {
  candidate_id: string;
  publisher: string;
  url: string;
  canonical_url?: string;
  published_on: string | null;
  event_on: string | null;
  date_note?: string;
  title: string;
  access: "full" | "snippet" | "unavailable";
  snippet: string;
  why_zh: string;
  est_minutes?: number;
  recommended_level?: ReadingLevel;
  source_count?: number;
  also_covered_by?: string[];
}

export interface DiscoverResponse {
  resolved_mode: "discover" | "create" | "supplied" | "choose_mode" | "media_url" | "article_url";
  window: {
    timezone: string;
    filter: string;
    local_day: string;
    start_day?: string | null;
    end_day?: string | null;
  };
  level: ReadingLevel;
  status: "ready" | "choose_mode" | "empty" | "unavailable";
  candidates: DiscoveryCandidate[];
  total_candidates?: number;
  cached?: boolean;
  message?: string;
  search_ready?: boolean;
  detected_url?: string | null;
  suggestions?: { mode: "discover" | "create"; label: string; desc: string }[];
}

export interface LinkPreviewResponse {
  ok: boolean;
  url: string;
  final_url: string;
  title: string;
  publisher: string;
  published_on: string | null;
  access: "full" | "snippet" | "unavailable";
  paragraphs: string[];
  text: string;
  snippet: string;
  message?: string;
}

export interface ReadingSentence {
  id: string;
  paragraph: number;
  text: string;
  evidence_ids?: string[];
}

export interface ReadingChunk {
  id: string;
  expression_id?: string;
  pattern: string;
  anchor_text?: string;
  meaning_zh: string;
  intent_zh: string;
  why_zh: string;
  when_zh: string;
  register_zh: string;
  avoid_zh: string;
  slots?: string[];
  mode: "verbatim" | "adapted" | "generated";
  source_ids: string[];
  example: string;
  transfer_domain_zh?: string;
  transfer_example: string;
  alternative?: string;
}

export interface ReadingVersion {
  version: number;
  level: ReadingLevel;
  origin: "original" | "authored" | "adapted";
  title_en: string;
  title_zh: string;
  sentences: ReadingSentence[];
  text: string;
  word_count: number;
  discussion: string;
  reason_if_few?: string;
  chunks: ReadingChunk[];
  focus_ids: string[];
  feedback: "easy" | "right" | "hard" | null;
  created_at: string;
}

export interface ChatTurn {
  id: string;
  role: "coach" | "learner";
  revision?: number;
  mode?: "voice" | "text";
  text?: string;
  purpose?: string;
  after_turn_id?: string | null;
  reply_to?: string;
  audio_id?: string | null;
  audio_url?: string | null;
  audio_cleared?: boolean;
  raw?: string;
  edited?: string | null;
  edited_before_submit?: boolean;
  help_requested?: boolean;
  asr_disputed?: boolean;
  excluded?: boolean;
  created_at?: string;
  local_day?: string;
}

export interface AudioDraft {
  draft_id: string;
  purpose: "chat" | "transfer";
  audio_id: string;
  audio_url: string;
  duration_ms: number;
  raw: string | null;
  uncertain_spans: { text: string; start: number; end: number; reason: string }[];
  has_chinese: boolean;
  transcribe_status: "pending" | "ok" | "uncertain" | "empty";
  created_at: string;
}

export interface WordDiffOp {
  op: "eq" | "del" | "ins";
  text: string;
}

export interface ReviewCard {
  id: string;
  turn_id: string;
  turn_revision: number;
  quote: string;
  category: "grammar" | "naturalness" | "clarify" | "translation_help" | "correct";
  intent_zh: string;
  minimal: string;
  natural: string;
  confirmed_alt?: string;
  confirmed_alt_note_zh?: string;
  nuance_zh?: string;
  point: string;
  tag: string;
  diff_minimal?: WordDiffOp[];
}

export interface ReviewData {
  chat_version: number;
  stale?: boolean;
  cards: ReviewCard[];
  praise_turns: { turn_id: string; quote: string; reason_zh: string }[];
  focus_feedback: {
    expression_id: string;
    pattern: string;
    status: "attempted" | "not_seen" | "needs_confirm";
    turn_ids: string[];
    note_zh: string;
  }[];
  created_at: string;
}

export interface DrillItem {
  id: string;
  source_id: string;
  variant: DrillVariant;
  voice: string;
  rate: number;
  source_kind: string;
  material_id: number;
  session_ids: number[];
  text: string;
  material_stale?: boolean;
  material_missing?: boolean;
  created_at: string;
}

export interface TransferAttempt {
  id: string;
  mode: "voice" | "text";
  audio_id?: string | null;
  audio_url?: string | null;
  audio_cleared?: boolean;
  text: string;
  used_hint: boolean;
  feedback: {
    clear: boolean | null;
    status?: "evaluated" | "unevaluated";
    verdict_zh: string;
    evidence_span: string;
    suggestion_zh: string;
  };
  created_at: string;
}

export interface TransferItem {
  id: string;
  drill_id?: string | null;
  card_id?: string | null;
  question: string;
  scenario_zh: string;
  hint_starter: string;
  target_point?: string;
  attempts: TransferAttempt[];
  answer_text: string | null;
  audio_id?: string | null;
  audio_url?: string | null;
  used_hint?: boolean;
  feedback: TransferAttempt["feedback"] | null;
  created_at: string;
}

export interface SettlementHit {
  event_id: string;
  expression_id: string;
  turn_id: string;
  span: string;
  quote: string;
  reason_zh: string;
  verdict: string;
  local_day: string;
  audio_id?: string | null;
  audio_cleared?: boolean;
  dismissed?: boolean;
  progress?: {
    state: string;
    pattern: string;
    independent_days: number;
    cross_topic_met: boolean;
    needs_cross_topic: boolean;
  };
}

export interface TopicSnapshot {
  schema_version: number;
  origin_id?: string | null;
  source: {
    kind: SourceKind;
    input?: string;
    title?: string;
    publisher?: string;
    url?: string;
    published_on?: string | null;
    event_on?: string | null;
    date_note?: string;
    access?: string;
    material_id?: number;
    raw_text?: string;
    level?: ReadingLevel;
    version?: number;
  };
  reading: ReadingVersion | null;
  reading_history: ReadingVersion[];
  chunks: ReadingChunk[];
  focus_ids: string[];
  saved_items: {
    expression_id: string;
    source_id: string;
    reading_version: number;
    pattern: string;
    meaning_zh: string;
    quote: string;
    state: string;
    saved_at: string;
  }[];
  chat: {
    goal: number;
    version: number;
    locked: boolean;
    turns: ChatTurn[];
  };
  draft: AudioDraft | null;
  hints_used: { question_id: string; type: string; starter: string; note_zh: string; created_at: string }[];
  review: ReviewData | null;
  drills: DrillItem[];
  transfers: TransferItem[];
  settlement: {
    chat_version: number;
    settled_at: string;
    hits: SettlementHit[];
    uncertain: SettlementHit[];
  } | null;
  summary: {
    outcome: string;
    skip_reason?: string;
    initial_quote: string;
    transfer_answer: string | null;
    transfer_used_hint: boolean;
    transfer_feedback: TransferAttempt["feedback"] | null;
    learner_rounds: number;
    drills_count: number;
    saved_count: number;
    finished_at: string;
  } | null;
  resume: {
    view: TopicStage;
    item_id?: string | null;
    sentence_id?: string | null;
  };
}

export interface TopicUnit {
  id: string;
  title: string;
  topic_key: string;
  skill: TopicSkill;
  stage: TopicStage;
  revision: number;
  snapshot: TopicSnapshot;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  capabilities?: TopicCapabilities;
}

export interface TopicSummaryItem {
  id: string;
  title: string;
  topic_key: string;
  skill: TopicSkill;
  stage: TopicStage;
  revision: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  source_kind: SourceKind;
  level: ReadingLevel;
  learner_turn_count: number;
  chat_goal: number;
  last_question: string | null;
  has_draft: boolean;
  resume: { view: TopicStage; item_id?: string | null; sentence_id?: string | null };
  drills_count: number;
  transfers_count: number;
}

export interface ExpressionEvidenceEvent {
  event_id: string;
  unit_id: string;
  unit_title: string;
  topic_key: string;
  turn_id: string | null;
  local_day: string;
  occurred_at: string;
  span: string;
  quote: string;
  audio_id?: string | null;
  reason_zh: string;
}

export interface ExpressionEvidenceSummary {
  independent_days: number;
  target_days: number;
  cross_topic_met: boolean;
  needs_cross_topic: boolean;
  valid_events: ExpressionEvidenceEvent[];
  initial_topic_key: string | null;
  initial_unit_id: string | null;
  initial_day: string | null;
  derived_state: "saved" | "active" | "paused" | "mastered";
}

export interface ExpressionItem {
  id: string;
  pattern_key: string;
  pattern: string;
  meaning_zh: string;
  kind: "word" | "chunk" | "sentence";
  state: "saved" | "active" | "paused" | "mastered";
  added_at: string;
  next_due_at: string | null;
  updated_at: string;
  evidence_summary: ExpressionEvidenceSummary;
}

export interface ExpressionDetail extends ExpressionItem {
  events: {
    event_id: string;
    unit_id: string;
    unit_title?: string;
    unit_topic_key?: string;
    kind: string;
    turn_id: string | null;
    verdict: string | null;
    local_day: string;
    occurred_at: string;
    invalidated_at: string | null;
    invalidation_reason?: string | null;
    payload: Record<string, unknown>;
  }[];
}

export interface WeeklyReport {
  window: {
    start_day: string;
    end_day: string;
    prev_start_day: string;
    prev_end_day: string;
    timezone: string;
  };
  counts: {
    units_this_week: number;
    sessions_this_week: number;
    reused_this_week: number;
    reused_prev_week: number;
    cross_topic_reused_28d: number;
    opportunity_hits_28d: number;
    opportunity_total_28d: number;
    transfer_after_drill_hits_28d: number;
    transfer_after_drill_total_28d: number;
  };
  backlog: {
    overdue_count: number;
    oldest_overdue_days: number;
    added_last_7d: number;
    independent_uses_last_7d: number;
    pause_new_recommended: boolean;
    weekly_new_target: number;
  };
  can_say_independently: {
    expression_id: string;
    pattern: string;
    meaning_zh: string;
    state: string;
    independent_days: number;
    cross_topic_met: boolean;
    first_quote: string;
    first_unit_id: string | null;
    latest_quote: string;
    latest_span: string;
    latest_unit_id: string;
    latest_unit_title: string;
    latest_turn_id: string | null;
    latest_audio_id?: string | null;
    latest_day: string;
  }[];
  recurring_patterns: {
    top_grammar: {
      tag: string;
      point: string;
      distinct_days: number;
      unit_count: number;
      examples: { unit_id: string; unit_title: string; quote: string; minimal: string; day: string }[];
    } | null;
    grammar_list: {
      tag: string;
      point: string;
      distinct_days: number;
      unit_count: number;
      examples: { unit_id: string; unit_title: string; quote: string; minimal: string; day: string }[];
    }[];
    top_phoneme: {
      label: string;
      target_ipa: string;
      actual_ipa: string | null;
      distinct_days: number;
      distinct_words: string[];
      distinct_word_count: number;
      session_count: number;
      sample_session_id: number;
      sample_material_title: string;
    } | null;
    phoneme_list: {
      label: string;
      target_ipa: string;
      actual_ipa: string | null;
      distinct_days: number;
      distinct_words: string[];
      distinct_word_count: number;
      session_count: number;
      sample_session_id: number;
      sample_material_title: string;
    }[];
  };
  skill_observations: {
    skill: TopicSkill;
    label: string;
    units: number;
    struggles: number;
    completed: number;
    unit_ids: string[];
  }[];
  next_recommendation: {
    has_sufficient_evidence: boolean;
    skill: TopicSkill;
    skill_label: string;
    reason_zh: string;
    suggested_task_zh: string;
    evidence_unit_ids: string[];
  };
}

export interface TopicDrillContext {
  unitId: string;
  unitTitle: string;
  drillId: string;
  materialId: number;
  sessionId?: number;
  returnView: "review" | "reading" | "transfer";
  focusId?: string;
  drillIndex: number;
  totalDrills: number;
  material?: Material;
  queue?: { source_id: string; variant: DrillVariant; confirmed?: boolean }[];
}
