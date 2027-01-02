import type {
  EpubBookDetail,
  EpubBookSummary,
  EpubChapterDetail,
  EpubExplainResult,
  EpubExportMp3Result,
  EpubExportPackResult,
  EpubJob,
  EpubModelAccessResult,
  EpubNarrationEstimate,
  EpubPreviewResponse,
  EpubRuntimeConfig,
  EpubSavedVocabItem,
} from "../types/epub";

export class EpubApiError extends Error {
  status: number;
  code: string;
  setupSteps: string[];
  availableModels: string[];

  constructor(
    message: string,
    status: number,
    code = "EPUB_API_ERROR",
    setupSteps: string[] = [],
    availableModels: string[] = []
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.setupSteps = setupSteps;
    this.availableModels = availableModels;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code = "EPUB_API_ERROR";
    let setupSteps: string[] = [];
    let availableModels: string[] = [];
    try {
      const body = await res.json();
      const d = body?.detail ?? body;
      if (typeof d === "string") {
        msg = d;
      } else if (d && typeof d === "object") {
        msg = d.message || msg;
        code = d.code || code;
        setupSteps = Array.isArray(d.setup_steps) ? d.setup_steps : [];
        availableModels = Array.isArray(d.available_models) ? d.available_models : [];
      }
    } catch {
      // keep default status text
    }
    throw new EpubApiError(msg, res.status, code, setupSteps, availableModels);
  }
  return (await res.json()) as T;
}

function buildAudioProfileQuery(params?: { model?: string; voice?: string; style_prompt?: string }): string {
  if (!params) return "";
  const qs = new URLSearchParams();
  if (params.model) qs.set("model", params.model);
  if (params.voice) qs.set("voice", params.voice);
  if (params.style_prompt) qs.set("style_prompt", params.style_prompt);
  const str = qs.toString();
  return str ? `?${str}` : "";
}

export const epubApi = {
  getConfig: () => req<EpubRuntimeConfig>("/api/epub/config"),

  checkTtsAccess: (model?: string, provider: "gemini" | "azure" = "gemini") =>
    req<EpubModelAccessResult>("/api/epub/tts/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, model: model || null }),
    }),

  listBooks: () => req<{ items: EpubBookSummary[] }>("/api/epub/books"),

  importBook: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<EpubBookDetail>("/api/epub/books/import", {
      method: "POST",
      body: fd,
    });
  },

  getBook: (bookId: string, profile?: { model?: string; voice?: string; style_prompt?: string }) =>
    req<EpubBookDetail>(`/api/epub/books/${encodeURIComponent(bookId)}${buildAudioProfileQuery(profile)}`),

  deleteBook: (bookId: string) =>
    req<{ deleted: boolean; id: string }>(`/api/epub/books/${encodeURIComponent(bookId)}`, {
      method: "DELETE",
    }),

  getChapter: (
    bookId: string,
    chapterId: string,
    profile?: { model?: string; voice?: string; style_prompt?: string }
  ) =>
    req<EpubChapterDetail>(
      `/api/epub/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}${buildAudioProfileQuery(profile)}`
    ),

  previewAudio: (
    bookId: string,
    body: {
      provider?: "gemini" | "azure";
      chapter_id?: string | null;
      paragraph_id?: string | null;
      voice: string;
      model?: string;
      style_prompt: string;
    }
  ) =>
    req<EpubPreviewResponse>(`/api/epub/books/${encodeURIComponent(bookId)}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  estimateNarration: (
    bookId: string,
    body: {
      provider?: "gemini" | "azure";
      scope: "chapter" | "book";
      chapter_id?: string;
      voice: string;
      model?: string;
      style_prompt: string;
      include_headings: boolean;
      include_captions: boolean;
    }
  ) =>
    req<EpubNarrationEstimate>(`/api/epub/books/${encodeURIComponent(bookId)}/estimate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  generateNarration: (
    bookId: string,
    body: {
      provider?: "gemini" | "azure";
      scope: "chapter" | "book";
      chapter_id?: string;
      voice: string;
      model?: string;
      style_prompt: string;
      include_headings: boolean;
      include_captions: boolean;
      convert_mp3: boolean;
    }
  ) =>
    req<EpubJob>(`/api/epub/books/${encodeURIComponent(bookId)}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  listJobs: (bookId: string) =>
    req<{ items: EpubJob[] }>(`/api/epub/books/${encodeURIComponent(bookId)}/jobs`),

  getJob: (jobId: string) => req<EpubJob>(`/api/epub/jobs/${encodeURIComponent(jobId)}`),

  cancelJob: (jobId: string) =>
    req<EpubJob>(`/api/epub/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),

  resumeJob: (jobId: string) =>
    req<EpubJob>(`/api/epub/jobs/${encodeURIComponent(jobId)}/resume`, { method: "POST" }),

  speakSnippet: (
    bookId: string,
    body: { provider?: "gemini" | "azure"; text: string; voice: string; model?: string; style_prompt: string }
  ) =>
    req<{ cache_key: string; cached: boolean; audio_url: string; duration_sec: number }>(
      `/api/epub/books/${encodeURIComponent(bookId)}/speak-snippet`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  explain: (
    bookId: string,
    body: {
      target: string;
      target_kind: "word" | "phrase" | "sentence";
      sentence: string;
      chapter_title?: string;
      force_gpt?: boolean;
    }
  ) =>
    req<EpubExplainResult>(`/api/epub/books/${encodeURIComponent(bookId)}/explain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  listVocab: (params?: { book_id?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.book_id) qs.set("book_id", params.book_id);
    if (params?.q) qs.set("q", params.q);
    const s = qs.toString();
    return req<{ items: EpubSavedVocabItem[]; count: number }>(`/api/epub/vocab${s ? `?${s}` : ""}`);
  },

  saveVocab: (body: {
    book_id: string;
    book_title?: string;
    chapter_title?: string;
    term: string;
    target_kind: "word" | "phrase" | "sentence";
    ipa?: string;
    english_def?: string;
    chinese_meaning?: string;
    context_explanation?: string;
    example_en?: string;
    example_zh?: string;
    source_sentence?: string;
    source_type?: string;
  }) =>
    req<{ ok: boolean; item: EpubSavedVocabItem }>("/api/epub/vocab", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  deleteVocab: (vocabId: string) =>
    req<{ deleted: boolean; id: string }>(`/api/epub/vocab/${encodeURIComponent(vocabId)}`, {
      method: "DELETE",
    }),

  vocabExportUrl: (format: "csv" | "md", bookId?: string) => {
    const qs = new URLSearchParams({ format });
    if (bookId) qs.set("book_id", bookId);
    return `/api/epub/vocab/export?${qs.toString()}`;
  },

  exportPack: (
    bookId: string,
    body: { voice: string; model?: string; style_prompt: string; prefer_mp3: boolean }
  ) =>
    req<EpubExportPackResult>(`/api/epub/books/${encodeURIComponent(bookId)}/export-pack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  exportMp3: (
    bookId: string,
    body: {
      provider?: "gemini" | "azure";
      scope: "book" | "chapter";
      chapter_id?: string;
      voice: string;
      model?: string;
      style_prompt: string;
      speed?: number;
    }
  ) =>
    req<EpubExportMp3Result>(`/api/epub/books/${encodeURIComponent(bookId)}/export-mp3`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
};
