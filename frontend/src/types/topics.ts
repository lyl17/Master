import type { Material } from "../types";

export type TopicSkill =
  | "describe"
  | "narrate"
  | "opinion"
  | "compare"
  | "hypothesize"
  | "stance"
  | "organize"
  | "ask";

export const SKILL_LABELS: Record<TopicSkill, string> = {
  describe: "描述事实",
  narrate: "讲述经历",
  opinion: "表达观点",
  compare: "比较选择",
  hypothesize: "假设推理",
  stance: "表达态度",
  organize: "组织长表达",
  ask: "主动发问",
};

export type WeaknessCategory =
  | "article"
  | "prep"
  | "collocation"
  | "tense_number"
  | "question_form"
  | "skeleton"
  | "other";

export const WEAKNESS_CATEGORY_LABELS: Record<WeaknessCategory, string> = {
  article: "冠词",
  prep: "介词",
  collocation: "搭配",
  tense_number: "时态/单复数",
  question_form: "提问语序",
  skeleton: "句式骨架",
  other: "基础准确度",
};

export type ReadingLevel = "A1" | "A2" | "B1" | "B1+" | "B2" | "C1" | "C2";
export type TopicStage = "draft" | "reading" | "rehearsal" | "chat" | "review" | "drill" | "transfer" | "done";
export type SourceKind = "topic" | "search" | "paste" | "material" | "link";
export type DrillVariant = "original" | "minimal" | "natural" | "confirmed_alt" | "example" | "evening_script";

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
  elevenlabs_ready?: boolean;
  gemini_tts_ready?: boolean;
  tts_provider?: string;
  gemini_tts_voice?: string;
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
  access: "full" | "snippet" | "snippet_only" | "unavailable";
  needs_fetch?: boolean;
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
  access: "full" | "snippet" | "snippet_only" | "unavailable";
  needs_fetch?: boolean;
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
  track?: "telling" | "asking";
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
  retell_cues?: string[];
  chunks: ReadingChunk[];
  focus_ids: string[];
  feedback: "easy" | "right" | "hard" | null;
  created_at: string;
}

export interface DailyCatalogOpening {
  opening_id: string;
  topic_key: string;
  category: string;
  title_zh: string;
  role_zh: string;
  scene_zh: string;
  line: string;
  keywords: string[];
}

export interface DailyCuratedArticle {
  article_id: string;
  topic_key: string;
  category: string;
  title_zh: string;
  title_en: string;
  source_label: string;
  est_minutes: number;
  excerpt: string;
}

export interface DailyPickItem {
  candidate_id: string;
  curated_article_id?: string;
  publisher: string;
  category: "investing" | "business" | "tech" | string;
  category_zh: string;
  url: string;
  title: string;
  title_zh?: string;
  published_on: string | null;
  date_note: string;
  access: "full" | "snippet" | "snippet_only" | "unavailable";
  needs_fetch?: boolean;
  snippet: string;
  word_count: number;
  est_minutes: number;
  target_level: ReadingLevel;
  why_zh: string;
  source_type: "real_feed" | "curated_fallback";
}

export interface DailyPicksResponse {
  local_day: string;
  category: string;
  level: ReadingLevel;
  min_minutes: number;
  max_minutes: number;
  offline_fallback: boolean;
  total_pool: number;
  remaining_in_pool?: number;
  items: DailyPickItem[];
}

export interface DayPackWriting {
  sid: string;
  quote: string;
  meaning_zh: string;
  intent_zh: string;
}

export interface DayPackSpokenSentence {
  role: "change" | "impact" | "take" | "ask";
  text: string;
  refs: string[];
  action?: string;
}

export interface DayPackVocabItem {
  sid: string;
  word: string;
  ipa?: string;
  pos?: string;
  simple_en: string;
  example_en?: string;
  zh?: string;
}

export interface ReadingVocabItem {
  id: string;
  word: string;
  word_key: string;
  ipa: string;
  pos: string;
  simple_en: string;
  example_en: string;
  zh: string;
  sid: string;
  context_sentence: string;
  unit_id: string;
  source_title: string;
  source_publisher: string;
  source_url: string;
  added_day: string;
  status: "to_learn" | "mastered";
  want_speak?: number | boolean;
  created_at: string;
  updated_at: string;
}

export interface DayPack {
  id: string;
  status?: "ok" | "insufficient";
  reading_version: number;
  source_hash: string;
  writing?: DayPackWriting | null;
  vocab?: DayPackVocabItem[];
  spoken?: DayPackSpokenSentence[];
  frame?: string;
  opening?: {
    refs: string[];
    scene_zh: string;
    line: string;
  };
}

export interface DayContact {
  day: string;
  last_at: string;
  source_hash: string;
  seen_sids: string[];
  played: "none" | "started" | "ended";
  transcript_seen: boolean;
  writing_seen: boolean;
}

export interface DailySnapshotData {
  v: number;
  entry: "article" | "instant" | "busuu";
  pack?: DayPack;
  contact?: DayContact;
  write_audit?: {
    pack_id: string;
    summary_zh: string;
    items: (RehearsalWriteAuditItem & { minimal_written?: string })[];
    submitted_at: string;
  };
}

export interface DailySummary {
  entry?: "article" | "instant" | "busuu" | null;
  contact_day?: string | null;
  contact_last_at?: string | null;
  played?: "none" | "started" | "ended";
  has_day_pack?: boolean;
  has_reading?: boolean;
  reading_excerpt?: string;
  source_label?: string;
  opening_id?: string;
  opening_scene_zh?: string;
  opening_line?: string;
  chat_locked?: boolean;
  has_evening_script?: boolean;
  evening_title_zh?: string;
  evening_est_seconds?: number;
  practice_targets_count?: number;
  has_pending_transfer?: boolean;
}

export interface TurnScaffoldChunk {
  id?: string;
  move?: string;
  tag_zh: string;
  phrase: string;
  speak?: string;
  meaning_zh: string;
  tip_zh?: string;
  example_en?: string;
  carry_over?: boolean;
}

export interface SpokenBlockItem {
  id: string;
  move: "react" | "contrast" | "idea" | "logic" | "ask" | "custom" | string;
  tag_zh: string;
  phrase: string;
  speak: string;
  meaning_zh: string;
  tip_zh: string;
  example_en: string;
  is_personal?: boolean;
  is_favorite: boolean;
  used_count: number;
  assisted_count?: number;
  independent_count?: number;
  distinct_days: number;
  voice_days?: number;
  independent_topics?: number;
  voice_topics?: number;
  mastery_score: number;
  mastery_level: "new" | "assisted" | "recall" | "spoken" | "mastered" | string;
  mastery_label_zh: string;
  hint_stage?: "full" | "masked" | "intent_only" | "retired";
  last_used_at: string | null;
}

export interface TonightSpeakFeedback {
  clear: boolean;
  has_fix: boolean;
  verdict_zh: string;
  original_span: string;
  fixed_span: string;
  reason_zh: string;
  asked_followup: boolean;
  partner_reply_en: string;
}

export interface TonightSpeakAttempt {
  text: string;
  used_voice: boolean;
  help_level: number;
  used_block_ids?: string[];
  feedback: TonightSpeakFeedback;
  created_at: string;
}

export interface TonightSpeakSession {
  id: string;
  title_zh: string;
  prompt_zh: string;
  help_layers: {
    idea_zh: string;
    frame_zh: string;
    starter_en: string;
  };
  twist_en: string;
  twist_zh: string;
  initial_attempt: TonightSpeakAttempt | null;
  followup_attempt: TonightSpeakAttempt | null;
  reaction_attempt?: TonightSpeakAttempt | null;
  created_at: string;
}

export interface SpokenBlocksResponse {
  ok: boolean;
  moves: { id: string; label_zh: string }[];
  items: SpokenBlockItem[];
  summary: {
    total: number;
    favorites: number;
    practiced: number;
    voice_practiced?: number;
    mastered: number;
  };
}

export interface TurnScaffoldWord {
  word: string;
  zh: string;
  from_article?: boolean;
}

export interface TurnScaffoldIdea {
  angle_zh: string;
  keywords: string[];
  starter_en: string;
}

export interface TurnScaffold {
  schema_v?: number;
  combo_tip_zh?: string;
  chunks: TurnScaffoldChunk[];
  words: TurnScaffoldWord[];
  ideas?: TurnScaffoldIdea[];
}

export interface ChatAssistInlineFix {
  wrong_span: string;
  fixed_span: string;
  reason_zh?: string;
}

export interface ChatAssistResult {
  mode: "starter" | "mixed_rescue" | "continue";
  quick_tip_zh: string;
  inline_fix?: ChatAssistInlineFix | null;
  phrases: { en: string; zh: string; how_zh?: string }[];
  natural_sentence: string;
  natural_zh: string;
  alt_angles: { label_zh: string; en: string }[];
}

export interface TurnMicroPolish {
  already_clean: boolean;
  minimal_fix: string;
  note_zh: string;
  diff?: WordDiffOp[];
}

export interface TurnDeepExplainUpgrade {
  tier: string;
  label_zh: string;
  en: string;
  zh: string;
  when_zh?: string;
}

export interface TurnDeepExplainContrast {
  wrong_or_confused: string;
  right_or_target: string;
  diff_zh: string;
}

export interface TurnDeepExplain {
  native_mindset_zh: string;
  key_rule_zh?: string;
  upgrades: TurnDeepExplainUpgrade[];
  contrast_pairs?: TurnDeepExplainContrast[];
  model?: string;
}

export interface ChatTurn {
  id: string;
  role: "coach" | "learner";
  revision?: number;
  turn_mode?: "answer" | "ask";
  ask_mission_zh?: string;
  ask_mission_type?: string;
  is_closing_reply?: boolean;
  scene_zh?: string;
  role_zh?: string;
  opening_id?: string;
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
  scaffold_visible?: boolean;
  used_vocab_words?: { id: string; word: string; zh: string }[];
  scaffold?: TurnScaffold;
  micro_polish?: TurnMicroPolish;
  deep_explain?: TurnDeepExplain;
  asr_disputed?: boolean;
  excluded?: boolean;
  created_at?: string;
  local_day?: string;
}

export interface AudioDraft {
  draft_id: string;
  purpose: "chat" | "transfer" | "retell";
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
  sentence_id?: string;
  turn_revision: number;
  turn_mode?: "answer" | "ask";
  quote: string;
  category: "grammar" | "naturalness" | "clarify" | "translation_help" | "correct";
  error_tags?: WeaknessCategory[];
  error_details_zh?: string[];
  concise_spoken?: string;
  tts_too_long?: boolean;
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
  strict_audit?: boolean;
  stale?: boolean;
  audit_coverage?: {
    total_sentences: number;
    audited_sentences: number;
    issue_cards: number;
    missed_sentences: number;
  };
  cards: ReviewCard[];
  praise_turns: { turn_id: string; sentence_id?: string; quote: string; reason_zh: string }[];
  question_evidence?: { turn_id: string; span: string; follows_turn_id?: string; answered_by_turn_id?: string }[];
  adaptation_evidence?: { turn_id: string; span: string; constraint_zh: string } | null;
  focus_feedback: {
    expression_id: string;
    pattern: string;
    status: "attempted" | "not_seen" | "needs_confirm";
    turn_ids: string[];
    note_zh: string;
  }[];
  weakness_updates?: {
    recorded: { id: string; category: WeaknessCategory; label_zh: string; occurrences: number; state: string }[];
    passed: { id: string; label_zh: string; clean_streak_days: number; target_clean_days: number; state: string }[];
  };
  created_at: string;
}

export interface RehearsalOralDrill {
  id: string;
  track: "telling" | "asking";
  cue_zh: string;
  skeleton_en: string;
  example_en: string;
}

export interface RehearsalPromptItem {
  id: string;
  task_type: "telling" | "asking";
  situation_en: string;
  intent_zh: string;
  suggested_skeleton?: string;
  key_words?: string[];
  starter_en?: string;
  target_weakness_id?: string;
}

export interface RehearsalWriteAuditItem {
  prompt_id: string;
  original: string;
  passed: boolean;
  error_tags: WeaknessCategory[];
  issues_zh: string[];
  concise_spoken: string;
  diff?: WordDiffOp[];
}

export interface RehearsalRetellSentenceAudit {
  quote: string;
  error_tags: WeaknessCategory[];
  issues_zh: string[];
  concise_spoken: string;
  diff?: WordDiffOp[];
}

export interface RehearsalRetellAudit {
  attempt_no?: number;
  used_cues?: boolean;
  mode: "voice" | "text";
  audio_id?: string | null;
  audio_url?: string | null;
  transcript: string;
  verdict_zh: string;
  covered_cues: string[];
  missed_cues: string[];
  contradicted_facts?: string[];
  sentence_audits: RehearsalRetellSentenceAudit[];
  recorded_weaknesses?: { id: string; category: WeaknessCategory; label_zh: string }[];
  passed_weaknesses?: { id: string; label_zh: string; clean_streak_days: number; target_clean_days: number; state: string }[];
  submitted_at: string;
}

export interface RehearsalData {
  prompt_set_id?: string;
  oral_drills?: RehearsalOralDrill[];
  prompts?: RehearsalPromptItem[];
  due_weaknesses?: {
    id: string;
    category: WeaknessCategory;
    label_zh: string;
    clean_streak_days: number;
    target_clean_days: number;
  }[];
  write_audit?: {
    prompt_set_id?: string;
    summary_zh: string;
    items: RehearsalWriteAuditItem[];
    recorded_weaknesses?: { id: string; category: WeaknessCategory; label_zh: string; occurrences: number }[];
    submitted_at: string;
  };
  retell_audit?: RehearsalRetellAudit;
  retell_attempts?: RehearsalRetellAudit[];
  created_at?: string;
}

export interface WeaknessPatternItem {
  id: string;
  category: WeaknessCategory;
  pattern_key: string;
  label_zh: string;
  example_wrong: string;
  example_fix: string;
  state: "active" | "stabilized" | "paused";
  occurrences: number;
  clean_streak_days: number;
  target_clean_days: number;
  next_due_at: string | null;
  last_seen_at: string;
  is_due?: boolean;
  recent_events?: {
    event_id: string;
    unit_id: string;
    kind: "error" | "clean_pass" | "trigger";
    quote: string;
    fix: string;
    local_day: string;
    occurred_at: string;
  }[];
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
    error_tags?: WeaknessCategory[];
    concise_spoken?: string;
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
  hint_revealed?: boolean;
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

export interface AssistRescueItem {
  kind: "inline_fix" | "phrase_rescue";
  before?: string;
  after: string;
  reason_zh?: string;
}

export interface PracticeTarget {
  id: string;
  wrong_example: string;
  correct_form: string;
  category: string;
  rule_zh: string;
  source_quote: string;
  source_fix: string;
  from_tab_assist?: boolean;
}

export interface PracticeStage1Feedback {
  passed: boolean;
  feedback_zh: string;
  corrected_sentence?: string;
  diff?: WordDiffOp[];
}

export interface PracticeStage1Item {
  id: string;
  target_id: string;
  kind: "fill" | "fix" | "spot";
  scene_zh: string;
  prompt_en: string;
  wrong_word?: string;
  prompt_diff?: WordDiffOp[];
  hint_zh?: string;
  answer: string;
  acceptable_answers?: string[];
  full_sentence: string;
  explanation_zh?: string;
  user_input?: string;
  passed?: boolean;
  last_passed?: boolean;
  attempts?: number;
  feedback?: PracticeStage1Feedback | null;
}

export interface PracticeStage2Feedback {
  used_target: boolean;
  grammar_clean: boolean;
  passed: boolean;
  minimal_fix: string;
  feedback_zh: string;
  diff?: WordDiffOp[];
}

export interface PracticeStage2Item {
  id: string;
  target_id: string;
  target_phrase: string;
  scene_zh: string;
  helper_words?: { word: string; zh: string }[];
  model_example?: string;
  user_input?: string;
  clean_sentence?: string;
  passed?: boolean;
  last_passed?: boolean;
  seen_hint?: boolean;
  seen_model?: boolean;
  attempts?: number;
  feedback?: PracticeStage2Feedback | null;
}

export interface SpeechWordTiming {
  word: string;
  start_ms: number;
  end_ms: number;
  char_start: number;
  char_end: number;
}

export interface EveningScriptSentence {
  id: string;
  step_zh?: string;
  frame_en?: string;
  en: string;
  zh: string;
  highlight?: string;
}

export type EveningDurationTier = "30s" | "45s" | "60s";

export interface EveningSpeakingScript {
  schema_v?: number;
  duration_tier?: EveningDurationTier;
  framework_id?: string;
  framework_name_zh?: string;
  framework_outline_zh?: string;
  reusable_frames?: string[];
  transfer_example_zh?: string;
  title_zh: string;
  context_zh: string;
  used_phrases: string[];
  sentences: EveningScriptSentence[];
  full_text: string;
  word_count?: number;
  est_seconds?: number;
  source_chat_turns?: number;
  generated_at?: string;
}

export interface TargetedPracticeData {
  schema_v: number;
  pack_id?: string;
  pack_version?: number;
  no_mistakes?: boolean;
  chat_turn_count?: number;
  generated_at?: string;
  targets: PracticeTarget[];
  stage1_items: PracticeStage1Item[];
  stage2_items: PracticeStage2Item[];
  evening_script?: EveningSpeakingScript | null;
  tonight_speak?: TonightSpeakSession | null;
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
    ref_audio_url?: string | null;
    raw_text?: string;
    level?: ReadingLevel;
    version?: number;
  };
  reading: ReadingVersion | null;
  reading_history: ReadingVersion[];
  chunks: ReadingChunk[];
  retell_cues?: string[];
  due_weaknesses?: {
    id: string;
    category: WeaknessCategory;
    pattern_key?: string;
    label_zh: string;
    clean_streak_days: number;
    target_clean_days: number;
  }[];
  rehearsal?: RehearsalData;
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
    preferred_mode?: "mixed" | "answer" | "ask";
    turns: ChatTurn[];
  };
  draft: AudioDraft | null;
  drafts_by_purpose?: Partial<Record<"chat" | "transfer" | "retell", AudioDraft>>;
  daily?: DailySnapshotData;
  practice?: TargetedPracticeData | null;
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
  draft_purpose?: string | null;
  resume: { view: TopicStage; item_id?: string | null; sentence_id?: string | null };
  drills_count: number;
  transfers_count: number;
  daily_summary?: DailySummary;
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
  weakness_summary?: {
    active_count: number;
    due_count: number;
    stabilized_count: number;
    top_active: WeaknessPatternItem[];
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
