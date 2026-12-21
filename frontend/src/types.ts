export interface Material {
  id: number;
  title: string;
  transcript: string;
  ref_audio_file: string;
  ref_audio_url: string;
  duration: number;
  tags: string;
  session_count?: number;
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

export interface AzurePhoneme {
  phoneme: string;
  accuracy_score: number;
}

export interface AzureWord {
  word: string;
  offset_sec: number;
  duration_sec: number;
  accuracy_score: number | null;
  error_type: string;
  phonemes: AzurePhoneme[];
}

export interface AzureResult {
  enabled: boolean;
  reason?: string;
  recognized_text?: string;
  accuracy_score?: number | null;
  fluency_score?: number | null;
  prosody_score?: number | null;
  completeness_score?: number | null;
  words?: AzureWord[];
}

export interface IssueItem {
  id: string;
  source: "azure" | "prosody";
  category: string;
  severity: "high" | "medium" | "low";
  score: number;
  start_sec: number;
  end_sec: number;
  title: string;
  detail: string;
  word: string | null;
  error_type: string | null;
  accuracy_score: number | null;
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
  top_issues: IssueItem[];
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

export interface PublicSettings {
  values: Record<string, string>;
  configured: {
    gemini: boolean;
    openai: boolean;
    azure: boolean;
    siyuan: boolean;
    llm_any: boolean;
  };
  secret_set: Record<string, boolean>;
}
