export interface EpubVoiceOption {
  id: string;
  label: string;
  tone: string;
}

export interface EpubTtsProviderOption {
  id: "gemini" | "azure";
  label: string;
  configured: boolean;
  default_model: string;
  models: { id: string; label: string }[];
  default_voice: string;
  voices: EpubVoiceOption[];
  pricing_note: string;
}

export interface EpubRuntimeConfig {
  gemini_configured: boolean;
  azure_configured: boolean;
  openai_configured: boolean;
  tts_provider: "gemini" | "azure";
  tts_model: string;
  tts_voice: string;
  voices: EpubVoiceOption[];
  tts_providers: EpubTtsProviderOption[];
  default_style_prompt: string;
  explain_provider: string;
  explain_model: string;
}

export interface EpubNarrationEstimate {
  scope: "chapter" | "book";
  provider: string;
  model: string;
  voice: string;
  total_paragraphs: number;
  cached_paragraphs: number;
  remaining_paragraphs: number;
  remaining_words: number;
  remaining_chars: number;
  est_duration_min: number;
  est_cost_usd: number;
  est_overage_usd: number;
  est_cny: number;
  billing_note: string;
}

export interface EpubModelAccessResult {
  ok: boolean;
  provider: string;
  model: string;
  code: string;
  message: string;
  available_tts_models: string[];
  setup_steps: string[];
}

export interface EpubBookSummary {
  id: string;
  epub_hash: string;
  filename: string;
  title: string;
  author: string;
  language: string;
  chapter_count: number;
  paragraph_count: number;
  glossary_count: number;
  created_at: string;
  updated_at: string;
}

export interface EpubChapterSummary {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  depth: number;
  href: string;
  paragraph_count: number;
  word_count: number;
  cached_audio_count: number;
}

export interface EpubGlossaryItem {
  id: string;
  book_id: string;
  term: string;
  term_key: string;
  definition: string;
  source_chapter_id: string;
  note_id: string;
}

export interface EpubBookDetail extends EpubBookSummary {
  chapters: EpubChapterSummary[];
  glossary: EpubGlossaryItem[];
  active_audio_profile: {
    model: string;
    voice: string;
    style_hash: string;
  };
}

export interface EpubParagraphAudio {
  cache_key: string;
  audio_url: string;
  mp3_url?: string | null;
  duration_sec: number;
  chunk_count: number;
}

export interface EpubParagraph {
  id: string;
  book_id: string;
  chapter_id: string;
  para_index: number;
  kind: "heading" | "paragraph" | "caption" | "reference";
  heading_level: number;
  text: string;
  text_hash: string;
  speakable_default: boolean;
  annotations: { id?: string; term?: string; text?: string; definition?: string }[];
  audio: EpubParagraphAudio | null;
}

export interface EpubChapterDetail {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  depth: number;
  href: string;
  paragraph_count: number;
  word_count: number;
  paragraphs: EpubParagraph[];
}

export interface EpubPreviewResponse {
  cache_key: string;
  cached: boolean;
  audio_url: string;
  duration_sec: number;
  provider: string;
  model: string;
  voice: string;
  sample_text: string;
  paragraph_id: string;
}

export interface EpubJob {
  id: string;
  book_id: string;
  scope: "chapter" | "book";
  chapter_id: string;
  model: string;
  voice: string;
  style_prompt: string;
  include_headings: boolean;
  include_captions: boolean;
  convert_mp3: boolean;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  total_items: number;
  completed_items: number;
  cached_items: number;
  failed_items: number;
  current_paragraph_id: string;
  errors: { paragraph_id: string; code: string; message: string }[];
  progress_pct: number;
  created_at: string;
  updated_at: string;
}

export interface EpubExplainResult {
  target: string;
  target_kind: "word" | "phrase" | "sentence";
  ipa: string;
  english_def: string;
  chinese_meaning: string;
  context_explanation: string;
  example_en: string;
  example_zh: string;
  source_type: "book_glossary" | "builtin" | "gpt";
  cached?: boolean;
  model?: string;
}

export interface EpubSavedVocabItem {
  id: string;
  book_id: string;
  book_title: string;
  chapter_title: string;
  term: string;
  term_key: string;
  target_kind: "word" | "phrase" | "sentence";
  ipa: string;
  english_def: string;
  chinese_meaning: string;
  context_explanation: string;
  example_en: string;
  example_zh: string;
  source_sentence: string;
  source_type: string;
  created_at: string;
  updated_at: string;
}

export interface EpubExportPackResult {
  ok: boolean;
  slug: string;
  pack_dir: string;
  zip_path: string;
  download_url: string;
  exported_audio_files: number;
  vocab_count: number;
}

export interface EpubExportMp3Result {
  ok: boolean;
  format: "mp3" | "wav";
  filename: string;
  download_url: string;
  duration_sec: number;
  paragraph_count: number;
  size_bytes: number;
}
