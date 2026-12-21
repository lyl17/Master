import type {
  DetectSegmentsResponse,
  Material,
  HabitStatsResponse,
  MistakeStat,
  PracticeSession,
  PublicSettings,
  SegmentInfo,
  StudyGuide,
  TranscribeResponse,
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
  pushSiYuan: (sessionId: number) =>
    req<{ ok: boolean; message: string; doc_id?: string }>(`/api/sessions/${sessionId}/push-siyuan`, {
      method: "POST",
    }),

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
  saveSettings: (values: Record<string, string>) =>
    req<PublicSettings>("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    }),
  testConnection: (provider: "gemini" | "openai" | "azure" | "groq" | "siyuan") =>
    req<{ ok: boolean; message: string; notebooks?: { id: string; name: string; closed: boolean }[] }>(
      "/api/settings/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      }
    ),
};
