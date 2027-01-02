import type {
  DetectSegmentsResponse,
  DrillCompareResponse,
  FullAudioReviewParsed,
  Material,
  MaterialAudioLesson,
  MaterialAudioLessonsResponse,
  HabitStatsResponse,
  ImportAssetResponse,
  ImportBookmarksResponse,
  ImportClipResponse,
  ImportFeedResponse,
  MistakeStat,
  OpenaiModelItem,
  OpenaiUsageResponse,
  PracticeSession,
  ProgressJudgeParsed,
  PublicSettings,
  RecommendedClipPick,
  SavedImportSource,
  SegmentInfo,
  SessionVoiceReview,
  SessionVoiceReviewsResponse,
  StudyGuide,
  TimeMachineResponse,
  TranscribeResponse,
  TransferChallengeParsed,
  TransferEvalParsed,
  VoiceCoachDemoResponse,
  VoiceReviewArchiveItem,
  VoiceReviewProvider,
  WordDictLookupResponse,
} from "./types";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) msg = data.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => req<{ ok: boolean; version?: string; ffmpeg: boolean; plugins: PublicSettings["configured"] }>("/api/health"),

  // Audio segment splitting & Groq ASR
  detectAudioSegments: (form: FormData) =>
    req<DetectSegmentsResponse>("/api/audio/detect-segments", { method: "POST", body: form }),
  transcribeAudio: (form: FormData) =>
    req<TranscribeResponse>("/api/audio/transcribe", { method: "POST", body: form }),

  // Multi-source link import
  importResolve: (url: string) =>
    req<ImportFeedResponse | ImportAssetResponse>("/api/import/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    }),
  importFetchEpisode: (body: {
    audio_url: string;
    title: string;
    transcript_url?: string | null;
    source_url?: string;
  }) =>
    req<ImportAssetResponse>("/api/import/fetch_episode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  importTranscribeClip: (body: { asset_id: string; start_sec: number; end_sec: number }) =>
    req<TranscribeResponse>("/api/import/transcribe_clip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  importTranscribeWindow: (body: { asset_id: string; start_sec: number; window_sec?: number }) =>
    req<{
      ok: boolean;
      window_start: number;
      window_end: number;
      added_count: number;
      model: string;
      asset: ImportAssetResponse;
    }>("/api/import/transcribe_window", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  importRecommendClip: (assetId: string) =>
    req<{ ok: boolean; provider?: string; model?: string; picks: RecommendedClipPick[] }>(
      "/api/import/recommend_clip",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset_id: assetId }),
      }
    ),
  importSnap: (body: {
    asset_id: string;
    start_sec: number;
    end_sec?: number;
    max_duration?: number;
    snap_start?: boolean;
  }) =>
    req<{
      start_sec: number;
      end_sec: number;
      duration: number;
      snapped: boolean;
      method: "subtitle" | "silence" | "none";
    }>("/api/import/snap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  importClip: (body: {
    asset_id: string;
    start_sec: number;
    end_sec: number;
    title?: string;
    transcript?: string;
    create_material?: boolean;
  }) =>
    req<ImportClipResponse>("/api/import/clip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  listImportBookmarks: () => req<ImportBookmarksResponse>("/api/import/bookmarks"),
  saveImportBookmark: (body: { url: string; title: string; kind: "feed" | "asset" }) =>
    req<SavedImportSource>("/api/import/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteImportBookmark: (sourceId: number) =>
    req<{ ok: boolean }>(`/api/import/bookmarks/${sourceId}`, { method: "DELETE" }),
  getImportAsset: (assetId: string) =>
    req<ImportAssetResponse>(`/api/import/assets/${encodeURIComponent(assetId)}`),

  // Materials
  listMaterials: () => req<Material[]>("/api/materials"),
  createMaterial: (form: FormData) => req<Material>("/api/materials", { method: "POST", body: form }),
  getMaterialSegments: (id: number) =>
    req<{ material_id: number; total_duration: number; multi_take: boolean; segments: SegmentInfo[] }>(
      `/api/materials/${id}/segments`
    ),
  cropMaterial: (id: number, start_sec: number, end_sec: number) =>
    req<Material>(`/api/materials/${id}/crop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start_sec, end_sec }),
    }),
  getMaterialGuide: (id: number) => req<StudyGuide>(`/api/materials/${id}/guide`),
  refreshMaterialGuide: (id: number, withAi = false) =>
    req<StudyGuide>(`/api/materials/${id}/guide/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ with_ai: withAi }),
    }),
  updateMaterial: (id: number, body: { title?: string; transcript?: string; tags?: string }) =>
    req<Material>(`/api/materials/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  analyzeMaterialRef: (id: number) => req<Material>(`/api/materials/${id}/analyze-ref`, { method: "POST" }),
  deleteMaterial: (id: number) => req<{ ok: boolean }>(`/api/materials/${id}`, { method: "DELETE" }),

  // Sessions & Compare
  listSessions: (materialId?: number) =>
    req<PracticeSession[]>(materialId ? `/api/sessions?material_id=${materialId}` : "/api/sessions"),
  getSession: (id: number) => req<PracticeSession>(`/api/sessions/${id}`),
  deleteSession: (id: number) => req<{ ok: boolean }>(`/api/sessions/${id}`, { method: "DELETE" }),
  compareAudio: (form: FormData) => req<PracticeSession>("/api/compare", { method: "POST", body: form }),
  updateSessionText: (id: number, body: { feedback_md?: string; next_story_md?: string; notes?: string }) =>
    req<PracticeSession>(`/api/sessions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateSessionVerdict: (id: number, issue_id: string, verdict: "improved" | "retry" | "false_positive" | null) =>
    req<PracticeSession>(`/api/sessions/${id}/verdict`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id, verdict }),
    }),
  reanalyzeSession: (id: number, refreshAzure = false) =>
    req<PracticeSession>(`/api/sessions/${id}/reanalyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_azure: refreshAzure }),
    }),

  // Prompt & AI
  getPrompt: (sessionId: number, kind: "coaching" | "next_story" | "siyuan_md") =>
    req<{ kind: string; text: string }>(`/api/sessions/${sessionId}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind }),
    }),
  aiGenerate: (
    sessionId: number,
    kind: "coaching" | "next_story",
    options?: { attachAudio?: boolean; focusUserIndices?: number[] }
  ) =>
    req<{ ok: boolean; provider: string; model: string; audio_attached?: boolean; text: string; session: PracticeSession }>(
      `/api/sessions/${sessionId}/ai-generate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          attach_audio: options?.attachAudio ?? false,
          focus_user_indices: options?.focusUserIndices,
        }),
      }
    ),
  synthesizePair: (a: string, b?: string) =>
    req<{ ok: boolean; audio_url: string; cached: boolean; voice: string }>("/api/tts/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ a, b }),
    }),
  lookupWord: (word: string, context?: string) =>
    req<WordDictLookupResponse>(
      `/api/dictionary/lookup?word=${encodeURIComponent(word)}${
        context ? `&context=${encodeURIComponent(context)}` : ""
      }`
    ),
  pushSiYuan: (sessionId: number) =>
    req<{ ok: boolean; message: string; doc_id?: string }>(`/api/sessions/${sessionId}/push-siyuan`, {
      method: "POST",
    }),
  getVoiceReview: (sessionId: number) =>
    req<SessionVoiceReviewsResponse>(`/api/sessions/${sessionId}/voice-review`),
  generateVoiceReview: (
    sessionId: number,
    options?: { provider?: VoiceReviewProvider | "auto"; voice?: string; force?: boolean }
  ) =>
    req<SessionVoiceReview>(`/api/sessions/${sessionId}/voice-review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: options?.provider ?? "auto",
        voice: options?.voice,
        force: options?.force ?? false,
      }),
    }),
  listVoiceReviews: (starredOnly = false, limit = 80) =>
    req<{ ok: boolean; items: VoiceReviewArchiveItem[] }>(
      `/api/voice-reviews?starred_only=${starredOnly ? "true" : "false"}&limit=${limit}`
    ),
  toggleVoiceReviewStar: (noteId: number, starred: boolean) =>
    req<{ ok: boolean; item: VoiceReviewArchiveItem }>(`/api/voice-reviews/${noteId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ starred }),
    }),
  deleteVoiceReview: (noteId: number) =>
    req<{ ok: boolean }>(`/api/voice-reviews/${noteId}`, { method: "DELETE" }),
  getMaterialAudioLesson: (materialId: number) =>
    req<MaterialAudioLessonsResponse>(`/api/materials/${materialId}/audio-lesson`),
  generateMaterialAudioLesson: (
    materialId: number,
    options?: { provider?: VoiceReviewProvider | "auto"; voice?: string; force?: boolean }
  ) =>
    req<MaterialAudioLesson>(`/api/materials/${materialId}/audio-lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: options?.provider ?? "auto",
        voice: options?.voice,
        force: options?.force ?? false,
      }),
    }),
  getTimeMachine: () => req<TimeMachineResponse>("/api/progress/time-machine"),
  fullAudioReview: (sessionId: number) =>
    req<{ ok: boolean; model?: string; raw_text: string; parsed: FullAudioReviewParsed | null }>(
      `/api/sessions/${sessionId}/full-audio-review`,
      { method: "POST" }
    ),
  progressJudge: (sessionId: number) =>
    req<{
      ok: boolean;
      model?: string;
      prev_session_id?: number;
      raw_text: string;
      parsed: ProgressJudgeParsed | null;
    }>(`/api/sessions/${sessionId}/progress-judge`, { method: "POST" }),
  transferChallenge: (materialId: number) =>
    req<{ ok: boolean; model?: string; parsed: TransferChallengeParsed | null }>(
      `/api/materials/${materialId}/transfer-challenge`,
      { method: "POST" }
    ),
  transferEval: (materialId: number, form: FormData) =>
    req<{ ok: boolean; model?: string; parsed: TransferEvalParsed | null }>(
      `/api/materials/${materialId}/transfer-eval`,
      { method: "POST", body: form }
    ),
  drillCompare: (materialId: number, form: FormData) =>
    req<DrillCompareResponse>(`/api/materials/${materialId}/drill-compare`, {
      method: "POST",
      body: form,
    }),
  generateVoiceCoachDemo: (payload: {
    mode: "bilingual" | "english";
    target_kind: "sentence" | "word";
    text: string;
    context?: string;
    diagnosis_summary?: string;
    tips?: string[];
    phoneme_issues?: string[];
  }) =>
    req<VoiceCoachDemoResponse>("/api/coach/voice-demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  pushDrillToSiYuan: (
    materialId: number,
    payload: {
      sentence_text: string;
      azure_result?: unknown;
      top_issues?: unknown[];
      gemini_verdict?: string;
      gemini_fixes?: string[];
      lip_shape?: string;
      tongue_pos?: string;
      coach_script?: string;
    }
  ) =>
    req<{ ok: boolean; message: string; doc_id?: string; appended?: boolean }>(
      `/api/materials/${materialId}/push-siyuan-drill`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),

  // Mistakes & Habits
  listMistakes: () => req<MistakeStat[]>("/api/mistakes"),
  getHabits: () => req<HabitStatsResponse>("/api/habits"),

  // Settings
  getSettings: () => req<PublicSettings>("/api/settings"),
  listGeminiModels: () =>
    req<{
      ok: boolean;
      message: string;
      models: {
        id: string;
        display_name: string;
        audio_native: boolean;
        recommended: boolean;
        legacy: boolean;
        note: string;
      }[];
    }>("/api/settings/gemini-models"),
  listOpenaiModels: () =>
    req<{
      ok: boolean;
      message: string;
      models: OpenaiModelItem[];
    }>("/api/settings/openai-models"),
  getOpenaiUsage: () => req<OpenaiUsageResponse>("/api/settings/openai-usage"),
  saveSettings: (values: Record<string, string>) =>
    req<PublicSettings>("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    }),
  testConnection: (provider: "gemini" | "openai" | "azure" | "gemini_tts" | "elevenlabs" | "groq" | "siyuan" | "search" | "tts_sentence") =>
    req<{
      ok: boolean;
      message: string;
      notebooks?: { id: string; name: string; closed: boolean }[];
      audio_url?: string;
      voice?: string;
      rate_limits?: Record<string, string>;
    }>(
      "/api/settings/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      }
    ),
};
