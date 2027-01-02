import type { Material } from "../types";
import type {
  AudioDraft,
  DailyCatalogOpening,
  ChatAssistResult,
  DailyCuratedArticle,
  DailyPicksResponse,
  DayPackVocabItem,
  DiscoverResponse,
  DrillVariant,
  ExpressionDetail,
  ExpressionItem,
  LinkPreviewResponse,
  ReadingLevel,
  ReadingVocabItem,
  SpokenBlocksResponse,
  TonightSpeakAttempt,
  TonightSpeakSession,
  TopicApiErrorDetail,
  EveningSpeakingScript,
  PracticeStage1Feedback,
  PracticeStage1Item,
  PracticeStage2Feedback,
  PracticeStage2Item,
  SpeechWordTiming,
  TargetedPracticeData,
  TopicPreferences,
  TopicSkill,
  TopicStage,
  TopicSummaryItem,
  TopicUnit,
  TransferAttempt,
  TransferItem,
  TurnDeepExplain,
  TurnMicroPolish,
  TurnScaffold,
  WeaknessPatternItem,
  WeeklyReport,
} from "../types/topics";

export class TopicApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  detail: TopicApiErrorDetail;

  constructor(status: number, detail: TopicApiErrorDetail) {
    super(detail.message || `请求失败 (${status})`);
    this.name = "TopicApiError";
    this.status = status;
    this.code = detail.code || "UNKNOWN_ERROR";
    this.retryable = Boolean(detail.retryable);
    this.detail = detail;
  }
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}

async function topicReq<T>(
  url: string,
  init?: RequestInit & { ifMatch?: number | null; idempotencyKey?: string }
): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (init?.ifMatch !== undefined && init?.ifMatch !== null) {
    headers.set("If-Match", `"${init.ifMatch}"`);
  }
  if (init?.idempotencyKey) {
    headers.set("Idempotency-Key", init.idempotencyKey);
  }
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    let detail: TopicApiErrorDetail = {
      code: `HTTP_${res.status}`,
      message: `请求失败 (${res.status})`,
      retryable: res.status >= 500 || res.status === 429,
    };
    try {
      const data = await res.json();
      if (data?.detail && typeof data.detail === "object") {
        detail = { ...detail, ...data.detail };
      } else if (typeof data?.detail === "string") {
        detail.message = data.detail;
      }
    } catch {
      // ignore non-JSON body
    }
    throw new TopicApiError(res.status, detail);
  }
  return res.json() as Promise<T>;
}

export const topicsApi = {
  discover: (body: {
    query: string;
    mode?: "auto" | "create" | "discover";
    time_filter?: "today_event" | "today_published" | "last_24h" | "last_7d" | "any";
    level?: ReadingLevel;
    min_minutes?: number;
    max_minutes?: number;
    exclude_ids?: string[];
  }) =>
    topicReq<DiscoverResponse>("/api/topics/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  getDailyCatalog: () =>
    topicReq<{ openings: DailyCatalogOpening[]; curated_articles: DailyCuratedArticle[] }>("/api/topics/daily-catalog"),

  getDailyPicks: (params?: {
    category?: "all" | "investing" | "business" | "tech";
    level?: ReadingLevel;
    min_minutes?: number;
    max_minutes?: number;
    exclude_ids?: string[];
    refresh?: boolean;
  }) => {
    const qs = new URLSearchParams({ timezone: getLocalTimezone() });
    if (params?.category) qs.set("category", params.category);
    if (params?.level) qs.set("level", params.level);
    if (params?.min_minutes !== undefined) qs.set("min_minutes", String(params.min_minutes));
    if (params?.max_minutes !== undefined) qs.set("max_minutes", String(params.max_minutes));
    if (params?.exclude_ids?.length) qs.set("exclude_ids", params.exclude_ids.join(","));
    if (params?.refresh) qs.set("refresh", "true");
    return topicReq<DailyPicksResponse>(`/api/topics/daily-picks?${qs.toString()}`);
  },

  getPreferences: () => topicReq<TopicPreferences>("/api/topics/preferences"),

  patchPreferences: (body: {
    interests?: string[];
    muted_topics?: string[];
    default_level?: ReadingLevel;
    version?: number;
    clear?: boolean;
  }) =>
    topicReq<TopicPreferences>("/api/topics/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getConsent: () => topicReq<{ acknowledged: boolean; scopes: string[] }>("/api/topics/consent"),

  patchConsent: (body: { scopes?: string[]; revoke?: boolean }) =>
    topicReq<{ acknowledged: boolean; scopes: string[] }>("/api/topics/consent", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  linkPreview: (url: string) =>
    topicReq<LinkPreviewResponse>("/api/topics/link-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    }),

  getWeeklyReport: (endDay?: string) => {
    const qs = new URLSearchParams({ timezone: getLocalTimezone() });
    if (endDay) qs.set("end_day", endDay);
    return topicReq<WeeklyReport>(`/api/topics/report/weekly?${qs.toString()}`);
  },

  listTopics: (params?: { archived?: boolean | null; q?: string; cursor?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.archived === true) qs.set("archived", "true");
    else if (params?.archived === false) qs.set("archived", "false");
    if (params?.q) qs.set("q", params.q);
    if (params?.cursor) qs.set("cursor", params.cursor);
    if (params?.limit) qs.set("limit", String(params.limit));
    return topicReq<{ items: TopicSummaryItem[]; next_cursor: string | null }>(`/api/topics?${qs.toString()}`);
  },

  createTopic: (
    body: {
      kind: "topic" | "search" | "paste" | "material" | "link";
      input?: string;
      title?: string;
      material_id?: number;
      candidate_id?: string;
      source_url?: string;
      source_publisher?: string;
      source_published_on?: string | null;
      level?: ReadingLevel;
      skill?: TopicSkill;
      goal?: number;
      origin_id?: string;
      opening_id?: string;
      daily_entry?: "article" | "instant" | "busuu";
      curated_article_id?: string;
      busuu_target_phrase?: string;
      scene_zh?: string;
      opening_line?: string;
    },
    idempotencyKey = newIdempotencyKey()
  ) =>
    topicReq<TopicUnit>("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      idempotencyKey,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  getTopic: (unitId: string) => topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}`),

  patchTopic: (
    unitId: string,
    body: {
      resume?: { view?: TopicStage; item_id?: string | null; sentence_id?: string | null };
      archived?: boolean;
      focus_ids?: string[];
      skill?: TopicSkill;
      goal?: number;
      title?: string;
      topic_key?: string;
    },
    ifMatch?: number | null
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify(body),
    }),

  prepareReading: (
    unitId: string,
    body: {
      level?: ReadingLevel;
      simplify?: boolean;
      length?: "short" | "normal" | "long";
      min_minutes?: number;
      max_minutes?: number;
      skip_chunks?: boolean;
      view_original?: boolean;
      reading_version?: number;
    },
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey()
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/prepare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      idempotencyKey,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  patchReading: (
    unitId: string,
    body: { reading_version: number; feedback?: "easy" | "right" | "hard"; focus_ids?: string[] },
    ifMatch?: number | null
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/reading`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify(body),
    }),

  generateDayPack: (
    unitId: string,
    body: { reading_version?: number; source_ids?: string[] },
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey()
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/day-pack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      idempotencyKey,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  explainWord: (
    unitId: string,
    body: { word: string; sentence?: string; sid?: string; level?: ReadingLevel }
  ) =>
    topicReq<{ ok: boolean; cached: boolean; item: DayPackVocabItem }>(
      `/api/topics/${encodeURIComponent(unitId)}/word-explain`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  addUnknownWords: (
    unitId: string,
    items: {
      word: string;
      sid?: string;
      ipa?: string;
      pos?: string;
      simple_en?: string;
      example_en?: string;
      zh?: string;
      context_sentence?: string;
    }[]
  ) =>
    topicReq<{ ok: boolean; added: ReadingVocabItem[]; unit_unknown_words: ReadingVocabItem[] }>(
      `/api/topics/${encodeURIComponent(unitId)}/unknown-words`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, timezone: getLocalTimezone() }),
      }
    ),

  listVocab: (params?: { status?: "to_learn" | "mastered" | "all"; q?: string; unit_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.q) qs.set("q", params.q);
    if (params?.unit_id) qs.set("unit_id", params.unit_id);
    return topicReq<{ items: ReadingVocabItem[]; counts: { to_learn: number; mastered: number } }>(
      `/api/vocab?${qs.toString()}`
    );
  },

  patchVocab: (
    vocabId: string,
    payload: "to_learn" | "mastered" | { status?: "to_learn" | "mastered"; want_speak?: boolean }
  ) =>
    topicReq<ReadingVocabItem>(`/api/vocab/${encodeURIComponent(vocabId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(typeof payload === "string" ? { status: payload } : payload),
    }),

  deleteVocab: (vocabId: string) =>
    topicReq<{ deleted: boolean; id: string }>(`/api/vocab/${encodeURIComponent(vocabId)}`, {
      method: "DELETE",
    }),

  createQuestion: (
    unitId: string,
    afterTurnId: string | null,
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey(),
    chatMode?: "mixed" | "answer" | "ask",
    closingReply = false,
    opts?: { openingId?: string; dailyMode?: boolean }
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/questions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      idempotencyKey,
      body: JSON.stringify({
        after_turn_id: afterTurnId,
        ...(chatMode ? { chat_mode: chatMode } : {}),
        ...(closingReply ? { closing_reply: true } : {}),
        ...(opts?.openingId ? { opening_id: opts.openingId } : {}),
        ...(opts?.dailyMode ? { daily_mode: true } : {}),
        timezone: getLocalTimezone(),
      }),
    }),

  prepareRehearsalPrompts: (unitId: string, refresh = false, ifMatch?: number | null) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/rehearsal/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify({ refresh, timezone: getLocalTimezone() }),
    }),

  submitRehearsalWriting: (
    unitId: string,
    answers: { prompt_id: string; answer: string }[],
    ifMatch?: number | null,
    promptSetId?: string | null,
    scope: "rehearsal" | "day" = "rehearsal"
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/rehearsal/write`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify({
        answers,
        scope,
        ...(promptSetId ? { prompt_set_id: promptSetId } : {}),
        timezone: getLocalTimezone(),
      }),
    }),

  submitRehearsalRetell: (
    unitId: string,
    body: {
      draft_id?: string | null;
      text?: string | null;
      edited?: string | null;
      duration_sec?: number;
      attempt_no?: number;
      used_cues?: boolean;
    },
    ifMatch?: number | null
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/rehearsal/retell`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  uploadDraft: (unitId: string, audio: File, purpose: "chat" | "transfer" | "retell", ifMatch?: number | null) => {
    const fd = new FormData();
    fd.append("purpose", purpose);
    fd.append("audio", audio);
    return topicReq<AudioDraft & { unit_id: string; revision: number; unit?: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/drafts`,
      { method: "POST", body: fd, ifMatch }
    );
  },

  transcribeDraft: (unitId: string, draftId: string, languageMode: "auto" | "mixed" | "en" | "zh" = "auto") =>
    topicReq<{
      unit_id: string;
      revision: number;
      draft_id: string;
      audio_id: string;
      raw: string;
      uncertain_spans: { text: string; start: number; end: number; reason: string }[];
      has_chinese: boolean;
      status: "ok" | "uncertain" | "empty";
      unit?: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/drafts/${encodeURIComponent(draftId)}/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language_mode: languageMode }),
    }),

  deleteDraft: (unitId: string, draftId: string) =>
    topicReq<{ ok: boolean; revision: number }>(
      `/api/topics/${encodeURIComponent(unitId)}/drafts/${encodeURIComponent(draftId)}`,
      { method: "DELETE" }
    ),

  createTurn: (
    unitId: string,
    body: {
      question_id: string;
      draft_id?: string | null;
      text?: string | null;
      edited?: string | null;
      help_requested?: boolean;
      scaffold_visible?: boolean;
      revealed_block_ids?: string[];
      assist_rescues?: {
        kind: "inline_fix" | "phrase_rescue";
        before?: string;
        after: string;
        reason_zh?: string;
      }[];
    },
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey()
  ) =>
    topicReq<{ unit_id: string; revision: number; learner_turn_count: number; unit: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/turns`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ifMatch,
        idempotencyKey,
        body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
      }
    ),

  generateTurnScaffold: (unitId: string, turnId?: string, force = false) =>
    topicReq<{ ok: boolean; cached: boolean; turn_id: string; scaffold: TurnScaffold }>(
      `/api/topics/${encodeURIComponent(unitId)}/scaffold`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(turnId ? { turn_id: turnId } : {}),
          ...(force ? { force: true } : {}),
          timezone: getLocalTimezone(),
        }),
      }
    ),

  polishTurn: (unitId: string, turnId: string) =>
    topicReq<{ ok: boolean; cached: boolean; turn_id: string; polish: TurnMicroPolish }>(
      `/api/topics/${encodeURIComponent(unitId)}/turns/${encodeURIComponent(turnId)}/polish`,
      { method: "POST" }
    ),

  assistChat: (unitId: string, body: { draft: string; question_id?: string | null }) =>
    topicReq<{ ok: boolean; provider: string; model: string; assist: ChatAssistResult }>(
      `/api/topics/${encodeURIComponent(unitId)}/chat-assist`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, timezone: getLocalTimezone() }),
      }
    ),

  startPractice: (unitId: string, force = false, reset = false) =>
    topicReq<{ ok: boolean; cached: boolean; practice: TargetedPracticeData; unit: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/practice/start`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force, reset, timezone: getLocalTimezone() }),
      }
    ),

  deepExplainTurn: (unitId: string, turnId: string) =>
    topicReq<{ ok: boolean; cached?: boolean; deep_explain: TurnDeepExplain; unit: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/turns/${encodeURIComponent(turnId)}/deep-explain`,
      { method: "POST" }
    ),

  generateMorePractice: (
    unitId: string,
    body: { stage: "stage1" | "stage2"; target_id?: string; count?: number; pack_id?: string; pack_version?: number }
  ) =>
    topicReq<{
      ok: boolean;
      added: (PracticeStage1Item | PracticeStage2Item)[];
      practice: TargetedPracticeData;
      unit: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/practice/more`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, timezone: getLocalTimezone() }),
    }),

  checkPracticeItem: (
    unitId: string,
    body: {
      stage: "stage1" | "stage2";
      item_id: string;
      answer: string;
      pack_id?: string;
      pack_version?: number;
      attempt_id?: string;
      seen_hint?: boolean;
      seen_model?: boolean;
    }
  ) =>
    topicReq<{
      ok: boolean;
      passed: boolean;
      item: PracticeStage1Item | PracticeStage2Item;
      feedback: PracticeStage1Feedback | PracticeStage2Feedback;
      practice: TargetedPracticeData;
      unit: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/practice/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, timezone: getLocalTimezone() }),
    }),

  generateEveningScript: (
    unitId: string,
    force = false,
    packId?: string,
    durationTier: "30s" | "45s" | "60s" = "30s",
    frameworkId?: string
  ) =>
    topicReq<{
      ok: boolean;
      cached: boolean;
      evening_script: EveningSpeakingScript;
      practice: TargetedPracticeData;
      unit: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/practice/evening-script`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        force,
        duration_tier: durationTier,
        ...(frameworkId ? { framework_id: frameworkId } : {}),
        ...(packId ? { pack_id: packId } : {}),
        timezone: getLocalTimezone(),
      }),
    }),

  setCustomEveningScript: (
    unitId: string,
    body: { text: string; title_zh?: string; pack_id?: string }
  ) =>
    topicReq<{
      ok: boolean;
      evening_script: EveningSpeakingScript;
      practice: TargetedPracticeData;
      unit: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/practice/evening-script/custom`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, timezone: getLocalTimezone() }),
    }),

  patchTurn: (
    unitId: string,
    turnId: string,
    body: { edited?: string | null; excluded?: boolean; reason?: string },
    ifMatch?: number | null
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/turns/${encodeURIComponent(turnId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  recordExposure: (
    unitId: string,
    body: {
      view: string;
      source_ids?: string[];
      expression_ids?: string[];
      question_id?: string | null;
      source_hash?: string;
      played?: "none" | "started" | "ended";
      transcript_seen?: boolean;
      writing_seen?: boolean;
    }
  ) =>
    topicReq<{ ok: boolean; recorded: number; revision?: number }>(`/api/topics/${encodeURIComponent(unitId)}/exposures`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  requestHint: (
    unitId: string,
    body: { question_id: string; type: "starter" | "chinese_rescue" | "example"; chinese_query?: string }
  ) =>
    topicReq<{ ok: boolean; starter: string; note_zh: string; revision?: number }>(
      `/api/topics/${encodeURIComponent(unitId)}/hints`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
      }
    ),

  generateReview: (
    unitId: string,
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey(),
    strictAudit = true
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      idempotencyKey,
      body: JSON.stringify({ strict_audit: strictAudit, timezone: getLocalTimezone() }),
    }),

  synthesizeSpeech: (
    unitId: string,
    body: {
      source_id: string;
      variant: DrillVariant | "sentence" | "coach" | "day_demo";
      voice?: string;
      provider?: "auto" | "gemini_tts" | "elevenlabs" | "azure";
      rate?: number;
      confirmed?: boolean;
    }
  ) =>
    topicReq<{
      ok: boolean;
      provider?: string;
      audio_id: string;
      audio_url: string;
      voice: string;
      rate: number;
      cached: boolean;
      duration_sec: number;
      text: string;
      word_timings?: SpeechWordTiming[];
    }>(`/api/topics/${encodeURIComponent(unitId)}/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  createDrill: (
    unitId: string,
    body: {
      source_id: string;
      variant: DrillVariant;
      voice?: string;
      provider?: "auto" | "gemini_tts" | "elevenlabs" | "azure";
      rate?: number;
      confirmed?: boolean;
    },
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey()
  ) =>
    topicReq<{
      unit_id: string;
      revision: number;
      stage: string;
      drill_id: string;
      material: Material;
      ref_status: string;
      reused?: boolean;
    }>(`/api/topics/${encodeURIComponent(unitId)}/drills`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      idempotencyKey,
      body: JSON.stringify(body),
    }),

  createTransfer: (
    unitId: string,
    body: { drill_id?: string | null; card_id?: string | null },
    ifMatch?: number | null,
    idempotencyKey = newIdempotencyKey()
  ) =>
    topicReq<{ unit_id: string; revision: number; transfer_id: string; transfer: TransferItem; unit: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/transfers`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ifMatch,
        idempotencyKey,
        body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
      }
    ),

  revealTransferHint: (unitId: string, transferId: string, ifMatch?: number | null) =>
    topicReq<{ unit_id: string; revision: number; transfer: TransferItem; unit: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/transfers/${encodeURIComponent(transferId)}/reveal-hint`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ifMatch,
        body: JSON.stringify({ timezone: getLocalTimezone() }),
      }
    ),

  submitTransferAnswer: (
    unitId: string,
    transferId: string,
    body: { draft_id?: string | null; text?: string | null; edited?: string | null; used_hint?: boolean },
    ifMatch?: number | null
  ) =>
    topicReq<{
      unit_id: string;
      revision: number;
      transfer: TransferItem;
      attempt: TransferAttempt;
      unit: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/transfers/${encodeURIComponent(transferId)}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  finishTopic: (
    unitId: string,
    body: { outcome: "read" | "chat" | "practice"; skip_reason?: string },
    ifMatch?: number | null
  ) =>
    topicReq<TopicUnit>(`/api/topics/${encodeURIComponent(unitId)}/finish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ifMatch,
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  settleTopic: (unitId: string) =>
    topicReq<{
      ok: boolean;
      unit_id: string;
      revision?: number;
      hits: TopicUnit["snapshot"]["settlement"] extends infer S
        ? S extends { hits: infer H }
          ? H
          : never
        : never;
      uncertain: unknown[];
    }>(`/api/topics/${encodeURIComponent(unitId)}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: getLocalTimezone() }),
    }),

  deleteTopic: (unitId: string, preview = true, confirmRevision?: number) => {
    const qs = new URLSearchParams({ preview: preview ? "true" : "false" });
    if (confirmRevision !== undefined) qs.set("confirm_revision", String(confirmRevision));
    return topicReq<{
      preview?: boolean;
      deleted?: boolean;
      impact: {
        unit_id: string;
        title: string;
        revision: number;
        audio_files_count: number;
        turns_count: number;
        events_count: number;
        weakness_events_count?: number;
        orphan_expressions_count: number;
        preserved_materials_count: number;
      };
    }>(`/api/topics/${encodeURIComponent(unitId)}?${qs.toString()}`, { method: "DELETE" });
  },

  clearTopicAudio: (unitId: string, preview = true, confirmRevision?: number) => {
    const qs = new URLSearchParams({ preview: preview ? "true" : "false" });
    if (confirmRevision !== undefined) qs.set("confirm_revision", String(confirmRevision));
    return topicReq<{
      preview?: boolean;
      cleared?: boolean;
      revision?: number;
      impact: { unit_id: string; revision: number; audio_files_count: number; note: string };
    }>(`/api/topics/${encodeURIComponent(unitId)}/audio?${qs.toString()}`, { method: "DELETE" });
  },

  saveExpression: (
    unitId: string,
    body: {
      source_id: string;
      pattern_id?: string;
      intent: "save" | "activate";
      pattern?: string;
      meaning_zh?: string;
      kind?: "word" | "chunk" | "sentence";
      context_sentence?: string;
    }
  ) =>
    topicReq<{
      ok: boolean;
      expression_id: string;
      expression: ExpressionItem;
      backlog_warning: boolean;
      revision: number;
    }>(`/api/topics/${encodeURIComponent(unitId)}/expressions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),

  listExpressions: (params?: { q?: string; state?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.state) qs.set("state", params.state);
    return topicReq<{ items: ExpressionItem[]; next_cursor: string | null }>(`/api/expressions?${qs.toString()}`);
  },

  getExpression: (expressionId: string) =>
    topicReq<ExpressionDetail>(`/api/expressions/${encodeURIComponent(expressionId)}`),

  patchExpression: (
    expressionId: string,
    body: { state?: "saved" | "active" | "paused"; next_due_at?: string | null; expected_updated_at?: string }
  ) =>
    topicReq<ExpressionItem>(`/api/expressions/${encodeURIComponent(expressionId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  dismissExpressionEvent: (expressionId: string, eventId: string, body: { reason?: string; undo?: boolean }) =>
    topicReq<{ ok: boolean; expression: ExpressionItem; undone: boolean }>(
      `/api/expressions/${encodeURIComponent(expressionId)}/events/${encodeURIComponent(eventId)}/dismiss`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  deleteExpression: (expressionId: string, preview = true) =>
    topicReq<{
      preview?: boolean;
      deleted?: boolean;
      impact: { expression_id: string; pattern: string; events_count: number; note: string };
    }>(`/api/expressions/${encodeURIComponent(expressionId)}?preview=${preview ? "true" : "false"}`, {
      method: "DELETE",
    }),

  listWeaknesses: (params?: { state?: string; category?: string }) => {
    const qs = new URLSearchParams();
    if (params?.state) qs.set("state", params.state);
    if (params?.category) qs.set("category", params.category);
    return topicReq<{
      items: WeaknessPatternItem[];
      counts: { active: number; due: number; stabilized: number };
    }>(`/api/weaknesses?${qs.toString()}`);
  },

  patchWeakness: (
    weaknessId: string,
    body: { state?: "active" | "stabilized" | "paused"; reset_streak?: boolean }
  ) =>
    topicReq<WeaknessPatternItem>(`/api/weaknesses/${encodeURIComponent(weaknessId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  deleteWeakness: (weaknessId: string) =>
    topicReq<{ deleted: boolean; id: string }>(`/api/weaknesses/${encodeURIComponent(weaknessId)}`, {
      method: "DELETE",
    }),

  blindTestWeakness: (weaknessId: string, body: { answer: string; used_voice?: boolean }) =>
    topicReq<{
      ok: boolean;
      passed: boolean;
      credited_voice_day?: boolean;
      verdict_zh: string;
      concise_spoken: string;
      feedback?: {
        clear: boolean | null;
        verdict_zh: string;
        concise_spoken?: string;
        suggestion_zh?: string;
      };
      weakness: WeaknessPatternItem;
    }>(`/api/weaknesses/${encodeURIComponent(weaknessId)}/blind-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        answer: body.answer,
        used_voice: false,
        timezone: getLocalTimezone(),
      }),
    }),

  listSpokenBlocks: () => topicReq<SpokenBlocksResponse>("/api/spoken-blocks"),

  toggleSpokenBlockFavorite: (blockId: string) =>
    topicReq<{
      ok: boolean;
      block_id: string;
      is_favorite: boolean;
      used_count: number;
      assisted_count?: number;
      independent_count?: number;
      distinct_days: number;
      voice_days?: number;
      independent_topics?: number;
      mastery_score: number;
      mastery_level: string;
      mastery_label_zh: string;
      hint_stage?: "full" | "masked" | "intent_only" | "retired";
      last_used_at: string | null;
    }>(`/api/spoken-blocks/${encodeURIComponent(blockId)}/favorite`, { method: "POST" }),

  createPersonalSpokenBlock: (body: {
    phrase: string;
    meaning_zh?: string;
    example_en?: string;
    source_note?: string;
    move?: string;
  }) =>
    topicReq<{ ok: boolean; item: { id: string; phrase: string; meaning_zh: string } }>(
      "/api/spoken-blocks/personal",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  deletePersonalSpokenBlock: (blockId: string) =>
    topicReq<{ ok: boolean; deleted: boolean }>(`/api/spoken-blocks/personal/${encodeURIComponent(blockId)}`, {
      method: "DELETE",
    }),

  startTonightSpeak: (unitId: string, force = false) =>
    topicReq<{ ok: boolean; cached: boolean; tonight_speak: TonightSpeakSession; unit: TopicUnit }>(
      `/api/topics/${encodeURIComponent(unitId)}/tonight/start`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      }
    ),

  evaluateTonightSpeak: (
    unitId: string,
    body: {
      phase: "initial" | "followup" | "reaction";
      session_id?: string;
      text: string;
      used_voice?: boolean;
      help_level?: number;
      saw_demo?: boolean;
    }
  ) =>
    topicReq<{
      ok: boolean;
      phase: "initial" | "followup" | "reaction";
      attempt: TonightSpeakAttempt;
      tonight_speak: TonightSpeakSession;
      unit: TopicUnit;
    }>(`/api/topics/${encodeURIComponent(unitId)}/tonight/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: getLocalTimezone(), ...body }),
    }),
};
