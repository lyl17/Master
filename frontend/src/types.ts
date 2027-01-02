export interface AsrWordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface AsrSegmentTimestamp {
  text: string;
  start: number;
  end: number;
}

export interface TranscribeResponse {
  ok: boolean;
  text: string;
  model: string;
  words?: AsrWordTimestamp[];
  segments?: AsrSegmentTimestamp[];
  raw_payload?: Record<string, unknown>;
}

export interface ImportEpisode {
  id: string;
  title: string;
  pub_date: string;
  duration: number;
  audio_url: string;
  transcript_url: string | null;
}

export interface ImportFeedResponse {
  type: "feed";
  show_title: string;
  feed_url: string;
  selected_episode: ImportEpisode | null;
  episodes: ImportEpisode[];
}

export interface ImportAssetResponse {
  type: "asset";
  cached?: boolean;
  asset_id: string;
  source_url: string;
  title: string;
  audio_file: string;
  audio_url: string;
  duration: number;
  subtitle_source: "youtube_manual" | "youtube_auto" | "podcast_transcript" | "podcast_transcript_json" | "none" | string;
  segments: AsrSegmentTimestamp[];
  last_end_sec: number;
}

export interface ImportClipResponse {
  ok: boolean;
  asset_id: string;
  start_sec: number;
  end_sec: number;
  last_end_sec: number;
  duration: number;
  audio_file: string;
  audio_url: string;
  material: Material | null;
}

export interface SegmentInfo {
  index: number;
  start_sec: number;
  end_sec: number;
  duration: number;
}

export interface DetectSegmentsResponse {
  audio_file: string;
  audio_url: string;
  total_duration: number;
  multi_take: boolean;
  segments: SegmentInfo[];
  recommended_index: number;
  extracted_from_video?: boolean;
}

export interface GuideLinkHint {
  kind: "flap_t" | "stop_unreleased" | "cv_link";
  badge: string;
  label: string;
}

export interface LetterMark {
  start: number;
  end: number;
  kind: "lp" | "ft" | "sil";
  tip: string;
}

export interface PersonalAlertWord {
  word: string;
  word_idx: number;
  start_sec: number;
  end_sec: number;
  ipa: string;
}

export interface PersonalAlertItem {
  id: string;
  star: boolean;
  title: string;
  words: PersonalAlertWord[];
  fix: string;
  self_check: string;
  note?: string;
}

export interface GuideWord {
  idx: number;
  word: string;
  punct: string;
  ipa: string | null;
  is_function_word: boolean;
  start_sec: number;
  end_sec: number;
  gap_after_ms: number | null;
  rel_db: number | null;
  rel_st: number | null;
  stress_level: "primary" | "secondary" | "weak" | "neutral";
  is_nucleus: boolean;
  link_after: GuideLinkHint | null;
  letter_marks?: LetterMark[];
}

export interface GuideSparkPoint {
  t: number;
  y: number | null;
  st: number | null;
}

export interface GuideGroup {
  index: number;
  word_indices: number[];
  text: string;
  start_sec: number;
  end_sec: number;
  pause_after_ms: number | null;
  nucleus_word_idx: number;
  nucleus_word: string;
  intonation: {
    tone: "rise" | "fall" | "level" | "unknown";
    arrow: string;
    delta_st: number | null;
    confidence: "high" | "medium" | "low";
    sparkline: GuideSparkPoint[];
  };
  tone_label: string;
  links: GuideLinkHint[];
}

export interface AiReadingGuideParsed {
  overall_feel?: string;
  group_notes?: { group: number; tip: string; source?: string }[];
  key_traps?: { phrase: string; type: string; tip: string }[];
  focus_words?: { word: string; ipa?: string; drill: string }[];
}

export interface StudyGuide {
  version: number;
  source_mode: string;
  has_timing: boolean;
  total_duration: number;
  words: GuideWord[];
  groups: GuideGroup[];
  personal_alerts?: PersonalAlertItem[];
  ai_guide?: {
    ok: boolean;
    provider?: string;
    model?: string;
    audio_attached?: boolean;
    raw_text?: string;
    parsed?: AiReadingGuideParsed | null;
  } | null;
}

export interface Material {
  id: number;
  title: string;
  transcript: string;
  ref_audio_file: string;
  ref_audio_url: string;
  duration: number;
  tags: string;
  session_count?: number;
  ref_prosody_cached?: boolean;
  has_guide?: boolean;
  ref_guide?: StudyGuide | null;
  forked_from_id?: number;
  created_at: string;
}

export interface ProsodyPoint {
  t: number;
  user_t?: number;
  ref_pitch: number | null;
  user_pitch: number | null;
  ref_intensity: number | null;
  user_intensity: number | null;
}

export interface ProsodySummary {
  ref_duration: number;
  user_duration: number;
  duration_ratio: number;
  duration_mismatch?: boolean;
  duration_warning?: string | null;
  quality_status?: string;
  reason_codes?: string[];
  can_compare_global?: boolean;
  can_compare_words?: boolean;
  ref_median_f0_hz: number;
  user_median_f0_hz: number;
  ref_pitch_range_st: number;
  user_pitch_range_st: number;
  pitch_correlation: number | null;
  pitch_mae_st: number | null;
}

export interface ProsodyData {
  summary: ProsodySummary;
  aligned_series: ProsodyPoint[];
  raw_series: ProsodyPoint[];
  prosody_issues: IssueItem[];
}

export interface NBestPhoneme {
  phoneme: string;
  score: number;
}

export interface AzurePhoneme {
  phoneme: string;
  accuracy_score: number | null;
  ref_score?: number | null;
  nbest_phonemes?: NBestPhoneme[];
}

export interface AzureWord {
  word: string;
  canonical_ipa?: string;
  ref_word_score?: number | null;
  offset_ms?: number;
  duration_ms?: number;
  offset_sec: number;
  duration_sec: number;
  accuracy_score: number | null;
  error_type: string;
  phonemes: AzurePhoneme[];
}

export interface AzureResult {
  enabled: boolean;
  phoneme_alphabet?: string;
  reason?: string;
  recognized_text?: string;
  accuracy_score?: number | null;
  fluency_score?: number | null;
  prosody_score?: number | null;
  completeness_score?: number | null;
  words?: AzureWord[];
}

export interface WordAlignmentPair {
  pair_id?: string;
  ref_idx?: number;
  user_idx?: number;
  word: string;
  norm: string;
  is_function_word: boolean;
  ref_start_sec: number;
  ref_end_sec: number;
  user_start_sec: number;
  user_end_sec: number;
  ref_rel_db: number | null;
  user_rel_db: number | null;
  ref_rel_st: number | null;
  user_rel_st: number | null;
  ref_rel_dur: number;
  user_rel_dur: number;
  delta_db: number | null;
  delta_st: number | null;
  dur_ratio: number | null;
  diagnosis: "over_stress" | "under_stress" | null;
}

export interface IssueOccurrence {
  pair_id?: string;
  ref_idx?: number | null;
  user_idx?: number | null;
  word: string;
  next_word: string;
  phrase: string;
  start_sec: number;
  end_sec: number;
  user_start_sec: number;
  user_end_sec: number;
  stop_ipa: string;
  vowel_ipa: string;
  stop_score: number | null;
  vowel_score: number;
}

export interface IssueItem {
  id: string;
  pair_id?: string;
  ref_idx?: number | null;
  user_idx?: number | null;
  source: "azure" | "prosody" | "phoneme";
  category: string;
  severity: "high" | "medium" | "low";
  score: number;
  start_sec: number;
  end_sec: number;
  user_start_sec?: number;
  user_end_sec?: number;
  title: string;
  detail: string;
  word: string | null;
  error_type: string | null;
  accuracy_score: number | null;
  is_reduction_hint?: boolean;
  is_focus?: boolean;
  occurrences?: IssueOccurrence[];
  metrics?: {
    delta_db?: number | null;
    delta_st?: number | null;
    dur_ratio?: number | null;
    ref_rel_db?: number | null;
    user_rel_db?: number | null;
  };
  phoneme_deviation?: {
    target: string;
    score: number;
    actual?: string | null;
    actual_score?: number | null;
    delta_m?: number | null;
    delta_a?: number | null;
    nbest?: NBestPhoneme[];
  };
}

export interface PracticeSession {
  id: number;
  material_id: number;
  material_title: string;
  material_transcript: string;
  ref_audio_url: string;
  ref_duration: number;
  user_audio_url: string;
  user_duration: number;
  prosody: ProsodyData;
  azure: AzureResult | null;
  word_alignment: WordAlignmentPair[];
  top_issues: IssueItem[];
  issue_verdicts?: Record<string, "improved" | "retry" | "false_positive">;
  feedback_md: string;
  next_story_md: string;
  notes: string;
  created_at: string;
}

export interface MistakeStat {
  label: string;
  category: string;
  source: string;
  count: number;
  sample_detail: string;
}

export interface HabitItem {
  kind: string;
  label: string;
  count: number;
  sessions: number;
  distinct_days: number;
  examples: string[];
  fossilized: boolean;
  tip: string;
}

export interface PhonemeVectorStat {
  target_ipa: string;
  actual_ipa: string | null;
  vector: string;
  count: number;
  distinct_days: number;
  words: string[];
  avg_score: number | null;
  fossilized: boolean;
}

export interface RecurringWordStat {
  word: string;
  count: number;
  distinct_days: number;
  avg_score: number | null;
  fossilized: boolean;
}

export interface HabitStatsResponse {
  habits: HabitItem[];
  phoneme_vectors: PhonemeVectorStat[];
  recurring_words: RecurringWordStat[];
}

export interface CoachingMinimalPair {
  a: string;
  b: string;
  tip?: string;
}

export interface CoachingCard {
  word: string;
  vector?: string;
  perceived_error: string;
  physical_anchor: string;
  l1_trap: string;
  minimal_pairs?: CoachingMinimalPair[];
  disagreement?: string;
}

export interface CoachingReport {
  summary: string;
  cards: CoachingCard[];
}

export interface PublicSettings {
  values: Record<string, string>;
  configured: {
    gemini: boolean;
    openai: boolean;
    openai_admin?: boolean;
    azure: boolean;
    elevenlabs?: boolean;
    groq: boolean;
    siyuan: boolean;
    llm_any: boolean;
    search_ready?: boolean;
    tts_ready?: boolean;
    asr_ready?: boolean;
  };
  secret_set: Record<string, boolean>;
}

export interface OpenaiModelItem {
  id: string;
  display_name: string;
  recommended: boolean;
  reasoning: boolean;
  snapshot: boolean;
  note: string;
}

export interface LlmUsageBucket {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  est_cost_usd: number;
}

export interface OpenaiUsageResponse {
  ok: boolean;
  local_usage: {
    provider: string;
    today_date: string;
    month: string;
    today: LlmUsageBucket;
    this_month: LlmUsageBucket;
    all_time: LlmUsageBucket;
    by_model_month: { model: string; calls: number; total_tokens: number; est_cost_usd: number }[];
  };
  org_month_cost_usd: number | null;
  org_status: "ok" | "admin_key_required" | "forbidden" | "error";
  org_message: string;
  billing_url: string;
}

export interface SavedImportSource {
  id: number;
  url: string;
  title: string;
  kind: "feed" | "asset";
  created_at: string;
  updated_at: string;
}

export interface RecentImportAsset {
  asset_id: string;
  source_url: string;
  title: string;
  duration: number;
  subtitle_source: string;
  segments_count: number;
  last_end_sec: number;
  updated_at: string;
}

export interface ImportBookmarksResponse {
  sources: SavedImportSource[];
  recent_assets: RecentImportAsset[];
}

export interface RecommendedClipPick {
  start_idx: number;
  end_idx: number;
  start_sec: number;
  end_sec: number;
  duration: number;
  title_tag: string;
  reason: string;
}

export interface FullAudioReviewParsed {
  overall_verdict?: string;
  azure_blindspots?: { phrase: string; issue: string; fix: string }[];
  personal_radar?: { target: string; status: string; note: string }[];
  next_take_focus?: string;
}

export interface ProgressJudgeParsed {
  verdict_level?: "improved" | "partial" | "flat";
  headline?: string;
  improved?: string[];
  still_needs_work?: string[];
  coach_next_step?: string;
}

export interface TransferChallengeParsed {
  target_chunks?: { chunk: string; meaning_cn: string }[];
  scenario_cn?: string;
  sample_opener?: string;
}

export interface TransferEvalParsed {
  transcript?: string;
  chunk_feedback?: string;
  pronunciation_carryover?: string;
  more_native_version?: string;
}

export interface WordDictLookupResponse {
  word: string;
  ipa: string;
  pos: string;
  meaning_cn: string;
  tip: string;
  cached: boolean;
  audio_url: string | null;
}

export interface DrillCompareResponse {
  ok: boolean;
  ref_audio_url: string;
  user_audio_url: string;
  ref_duration: number;
  user_duration: number;
  reference_text: string;
  prosody_summary: ProsodySummary;
  azure: AzureResult | null;
  top_issues: IssueItem[];
  gemini_feedback?: {
    ok: boolean;
    model?: string;
    message?: string;
    parsed?: {
      verdict?: string;
      fixes?: string[];
      pass_ready?: boolean;
    } | null;
  } | null;
}

export interface VoiceCoachDemoResponse {
  ok: boolean;
  audio_url: string;
  script: string;
  lip_shape?: string;
  tongue_pos?: string;
  model: string;
  mode: "bilingual" | "english";
  cached: boolean;
}

export type PronunciationDiagramKind =
  | "u_lax"
  | "ae_open"
  | "th_tongue"
  | "r_curl"
  | "dark_l"
  | "unreleased_stop"
  | "flap_t"
  | "pitch_wave"
  | "weak_form"
  | "";

export interface VoiceReviewFocusPoint {
  tag_zh: string;
  title_zh: string;
  how_zh: string;
  demo_en?: string;
  diagram_kind?: PronunciationDiagramKind;
  l1_trap_zh?: string;
  practice_words?: string[];
  mnemonic_zh?: string;
}

export interface AudioLessonChapter {
  index: number;
  title_zh: string;
  tag_zh: string;
  focus_en?: string;
  key_points_zh: string[];
  diagram_kind?: PronunciationDiagramKind;
  spoken_script: string;
  start_sec?: number;
  end_sec?: number;
}

export interface MaterialAudioLesson {
  ok?: boolean;
  cached?: boolean;
  id?: number;
  material_id: number;
  provider: VoiceReviewProvider;
  llm_model?: string;
  tts_model?: string;
  tts_voice?: string;
  audio_url: string;
  duration_sec: number;
  title_zh: string;
  overview_zh: string;
  chapters: AudioLessonChapter[];
  full_script: string;
  created_at?: string;
  updated_at?: string;
}

export interface MaterialAudioLessonsResponse {
  ok: boolean;
  exists: boolean;
  default_provider: VoiceReviewProvider;
  lessons: {
    openai: MaterialAudioLesson | null;
    gemini: MaterialAudioLesson | null;
  };
}

export interface TimeMachineTake {
  session_id: number;
  material_id: number;
  material_title: string;
  audio_url: string;
  duration_sec: number;
  accuracy: number | null;
  fluency: number | null;
  prosody: number | null;
  pitch_range_st: number | null;
  issues_count: number;
  created_at: string;
}

export interface TimeMachinePair {
  kind: "same_material" | "journey_span";
  material_id: number;
  material_title: string;
  takes_count: number;
  before: TimeMachineTake;
  after: TimeMachineTake;
  delta_accuracy: number | null;
  delta_prosody: number | null;
}

export interface TimeMachineResponse {
  ok: boolean;
  ready: boolean;
  total_takes: number;
  distinct_days: number;
  pair: TimeMachinePair | null;
  same_material_pairs: TimeMachinePair[];
  highlights_zh: string[];
}

export type VoiceReviewProvider = "openai" | "gemini";

export interface SessionVoiceReview {
  ok: boolean;
  exists?: boolean;
  cached?: boolean;
  note_id?: number;
  starred?: boolean;
  provider?: VoiceReviewProvider;
  audio_url: string;
  duration_sec?: number;
  llm_model?: string;
  tts_model?: string;
  tts_voice?: string;
  headline_zh: string;
  strength_zh?: string;
  focus_points: VoiceReviewFocusPoint[];
  skip_note_zh?: string;
  spoken_script: string;
}

export interface VoiceReviewArchiveItem {
  id: number;
  session_id: number;
  material_id: number;
  material_title: string;
  provider: VoiceReviewProvider;
  llm_model: string;
  tts_voice: string;
  audio_url: string;
  duration_sec: number;
  headline_zh: string;
  strength_zh: string;
  focus_points: VoiceReviewFocusPoint[];
  skip_note_zh: string;
  spoken_script: string;
  starred: boolean;
  created_at: string;
}

export interface SessionVoiceReviewsResponse {
  ok: boolean;
  exists: boolean;
  default_provider: VoiceReviewProvider;
  reviews: {
    openai: SessionVoiceReview | null;
    gemini: SessionVoiceReview | null;
  };
}
