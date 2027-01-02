import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Clock,
  ExternalLink,
  Loader2,
  MessageSquare,
  Moon,
  Newspaper,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { TopicApiError, topicsApi } from "../../api/topics";
import type {
  DailyCuratedArticle,
  DailyPickItem,
  DailyPicksResponse,
  DiscoverResponse,
  DiscoveryCandidate,
  LinkPreviewResponse,
  ReadingLevel,
  TopicSummaryItem,
  TopicUnit,
} from "../../types/topics";

interface TodayCardProps {
  recentUnits: TopicSummaryItem[];
  curatedArticles: DailyCuratedArticle[];
  busy: boolean;
  onUnitReady: (unit: TopicUnit) => void;
  onStartDirectChat?: (unit: TopicUnit) => void;
  onOpenArticleUnit: (unitId: string) => void;
  onOpenEveningUnit?: (unitId: string) => void;
  onStartCuratedArticle: (article: DailyCuratedArticle) => void;
  onResumeUnit: (unitId: string, preferredView?: "chat" | "review" | "reading") => void;
  onConsentError?: (err: unknown, retry?: () => Promise<void> | void) => void;
}

const CEFR_LEVELS: ReadingLevel[] = ["A1", "A2", "B1", "B1+", "B2", "C1", "C2"];
const CEFR_WPM: Record<ReadingLevel, number> = {
  A1: 70,
  A2: 85,
  B1: 100,
  "B1+": 110,
  B2: 130,
  C1: 155,
  C2: 175,
};

const QUICK_DURATION_PRESETS: { label: string; min: number; max: number }[] = [
  { label: "2–3 分钟", min: 2, max: 3 },
  { label: "4–5 分钟", min: 4, max: 5 },
  { label: "6–8 分钟", min: 6, max: 8 },
];

const PICK_CATEGORIES: { id: "all" | "investing" | "business" | "tech"; label: string }[] = [
  { id: "all", label: "今日综合" },
  { id: "investing", label: "价值投资" },
  { id: "business", label: "商业宏观" },
  { id: "tech", label: "科技战略" },
];

const SLIDER_MIN = 1;
const SLIDER_MAX = 15;

function getLocalTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export const TodayCard: React.FC<TodayCardProps> = ({
  recentUnits,
  curatedArticles,
  busy,
  onUnitReady,
  onStartDirectChat,
  onOpenArticleUnit,
  onOpenEveningUnit,
  onStartCuratedArticle,
  onResumeUnit,
  onConsentError,
}) => {
  const todayIso = useMemo(() => getLocalTodayIso(), []);

  // CEFR Level & Draggable Reading Time Range (persisted in localStorage)
  const [level, setLevel] = useState<ReadingLevel>(() => {
    try {
      const saved = window.localStorage.getItem("master_v25_level") as ReadingLevel | null;
      if (saved && CEFR_LEVELS.includes(saved)) return saved;
    } catch {
      // ignore
    }
    return "B1+";
  });

  const [minMinutes, setMinMinutes] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem("master_v25_min_min"));
      if (Number.isFinite(n) && n >= SLIDER_MIN && n <= SLIDER_MAX) return n;
    } catch {
      // ignore
    }
    return 4;
  });

  const [maxMinutes, setMaxMinutes] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem("master_v25_max_min"));
      if (Number.isFinite(n) && n >= SLIDER_MIN && n <= SLIDER_MAX) return n;
    } catch {
      // ignore
    }
    return 6;
  });

  const handleSetLevel = (lv: ReadingLevel) => {
    setLevel(lv);
    try {
      window.localStorage.setItem("master_v25_level", lv);
    } catch {
      // ignore
    }
  };

  const handleSetRange = (lo: number, hi: number) => {
    const clampedLo = Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, lo));
    const clampedHi = Math.max(clampedLo, Math.min(SLIDER_MAX, hi));
    setMinMinutes(clampedLo);
    setMaxMinutes(clampedHi);
    try {
      window.localStorage.setItem("master_v25_min_min", String(clampedLo));
      window.localStorage.setItem("master_v25_max_min", String(clampedHi));
    } catch {
      // ignore
    }
  };

  // Daily real-article picks state (auto-updates by date!)
  const [pickCategory, setPickCategory] = useState<"all" | "investing" | "business" | "tech">("all");
  const [dailyPicks, setDailyPicks] = useState<DailyPicksResponse | null>(null);
  const [picksLoading, setPicksLoading] = useState(false);
  const [seenPickIds, setSeenPickIds] = useState<string[]>([]);
  const picksDebounceRef = useRef<number | null>(null);

  const loadDailyPicks = async (opts?: {
    category?: "all" | "investing" | "business" | "tech";
    exclude?: string[];
    refresh?: boolean;
  }) => {
    const cat = opts?.category ?? pickCategory;
    setPicksLoading(true);
    try {
      const res = await topicsApi.getDailyPicks({
        category: cat,
        level,
        min_minutes: minMinutes,
        max_minutes: maxMinutes,
        exclude_ids: opts?.exclude,
        refresh: opts?.refresh,
      });
      setDailyPicks(res);
    } catch {
      // keep previous or fallback
    } finally {
      setPicksLoading(false);
    }
  };

  // Debounced auto-load when category, CEFR level, or slider range changes
  useEffect(() => {
    if (picksDebounceRef.current) window.clearTimeout(picksDebounceRef.current);
    picksDebounceRef.current = window.setTimeout(() => {
      void loadDailyPicks({ category: pickCategory, exclude: [] });
    }, 220);
    return () => {
      if (picksDebounceRef.current) window.clearTimeout(picksDebounceRef.current);
    };
  }, [pickCategory, level, minMinutes, maxMinutes]);

  const handleNextBatchPicks = () => {
    const currentIds = (dailyPicks?.items || []).map((it) => it.candidate_id);
    const nextSeen = Array.from(new Set([...seenPickIds, ...currentIds]));
    // If pool exhausted, wrap around cleanly
    if (dailyPicks && (dailyPicks.remaining_in_pool ?? 0) === 0) {
      setSeenPickIds([]);
      void loadDailyPicks({ category: pickCategory, exclude: [], refresh: true });
      return;
    }
    setSeenPickIds(nextSeen);
    void loadDailyPicks({ category: pickCategory, exclude: nextSeen });
  };

  // Daytime smart discovery / input / paste / URL states
  const [query, setQuery] = useState("");
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [loadingSourceId, setLoadingSourceId] = useState<string | null>(null);
  const [discoverLabel, setDiscoverLabel] = useState("");
  const [discoverErr, setDiscoverErr] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<DiscoverResponse | null>(null);
  const [seenCandidateIds, setSeenCandidateIds] = useState<string[]>([]);
  const [linkPreview, setLinkPreview] = useState<LinkPreviewResponse | null>(null);

  // IME guard + collapsible filter panel
  const [composing, setComposing] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  // Priority resume items from server summaries
  const pendingDraftUnit = useMemo(
    () =>
      recentUnits.find(
        (u) => !u.archived_at && u.has_draft && u.draft_purpose === "chat" && u.stage !== "done"
      ) || null,
    [recentUnits]
  );

  const activeEveningChat = useMemo(
    () =>
      recentUnits.find(
        (u) =>
          !u.archived_at &&
          u.stage === "chat" &&
          !u.daily_summary?.chat_locked &&
          u.learner_turn_count > 0
      ) || null,
    [recentUnits]
  );

  const pendingReviewUnit = useMemo(
    () => recentUnits.find((u) => !u.archived_at && u.stage === "review") || null,
    [recentUnits]
  );

  const todayArticleUnit = useMemo(() => {
    const candidates = recentUnits.filter(
      (u) =>
        !u.archived_at &&
        u.stage !== "done" &&
        u.daily_summary?.has_reading &&
        u.daily_summary?.contact_day === todayIso &&
        Boolean(u.daily_summary?.contact_last_at)
    );
    candidates.sort((a, b) =>
      String(b.daily_summary?.contact_last_at || "").localeCompare(String(a.daily_summary?.contact_last_at || ""))
    );
    return candidates[0] || null;
  }, [recentUnits, todayIso]);

  const recentReadableUnit = useMemo(
    () =>
      todayArticleUnit ||
      recentUnits.find(
        (u) => !u.archived_at && u.stage !== "done" && u.daily_summary?.has_reading
      ) ||
      null,
    [todayArticleUnit, recentUnits]
  );

  // V2.8.1: Surface TODAY'S unit for "今晚开口" (even if user only read today without chatting or generating script yet!)
  const eveningScriptUnit = useMemo(
    () =>
      recentUnits.find(
        (u) =>
          !u.archived_at &&
          (u.daily_summary?.has_evening_script || u.daily_summary?.has_reading) &&
          (u.daily_summary?.contact_day === todayIso ||
            String(u.updated_at || "").slice(0, 10) === todayIso)
      ) || null,
    [recentUnits, todayIso]
  );

  const rangeLabel = minMinutes === maxMinutes ? `${minMinutes} 分钟` : `${minMinutes}–${maxMinutes} 分钟`;

  const estWordsLo = Math.round(minMinutes * CEFR_WPM[level] * 0.88);
  const estWordsHi = Math.round(maxMinutes * CEFR_WPM[level] * 1.05);

  const createAndOpenArticle = async (
    kind: "topic" | "search" | "paste" | "link",
    opts: {
      input?: string;
      title?: string;
      candidate_id?: string;
      source_url?: string;
      source_publisher?: string;
      source_published_on?: string | null;
      sourceKey?: string;
    }
  ) => {
    const srcKey = opts.sourceKey || opts.candidate_id || "top";
    setDiscoverBusy(true);
    setLoadingSourceId(srcKey);
    setDiscoverErr(null);
    setDiscoverLabel(
      kind === "topic"
        ? `正在按 ${level} / ${rangeLabel} 写文…`
        : kind === "search"
        ? `正在抓取并整理…`
        : "正在整理正文…"
    );
    try {
      const created = await topicsApi.createTopic({
        kind,
        input: opts.input || "",
        title: opts.title || "",
        candidate_id: opts.candidate_id,
        source_url: opts.source_url,
        source_publisher: opts.source_publisher,
        source_published_on: opts.source_published_on,
        daily_entry: "article",
        level,
        skill: "narrate",
        goal: 4,
      });

      const runPrepare = async (targetUnit: TopicUnit) => {
        setDiscoverBusy(true);
        setLoadingSourceId(srcKey);
        setDiscoverErr(null);
        try {
          const prepared = await topicsApi.prepareReading(
            targetUnit.id,
            {
              level,
              simplify: kind === "search",
              min_minutes: minMinutes,
              max_minutes: maxMinutes,
              skip_chunks: true,
            },
            targetUnit.revision
          );
          onUnitReady(prepared);
        } catch (prepErr) {
          if (prepErr instanceof TopicApiError && prepErr.code === "CONSENT_REQUIRED" && onConsentError) {
            onConsentError(prepErr, () => runPrepare(targetUnit));
            return;
          }
          if (targetUnit.snapshot.reading) {
            onUnitReady(targetUnit);
          } else {
            throw prepErr;
          }
        } finally {
          setDiscoverBusy(false);
          setLoadingSourceId(null);
          setDiscoverLabel("");
        }
      };

      await runPrepare(created);
    } catch (err) {
      if (err instanceof TopicApiError && err.code === "CONSENT_REQUIRED" && onConsentError) {
        onConsentError(err, () => createAndOpenArticle(kind, opts));
      } else {
        setDiscoverErr(err instanceof Error ? err.message : "准备阅读失败，请重试。");
      }
      setDiscoverBusy(false);
      setLoadingSourceId(null);
      setDiscoverLabel("");
    }
  };

  const handleDirectChat = async (
    rawText: string,
    opts?: {
      kind?: "paste" | "link";
      title?: string;
      source_url?: string;
      source_publisher?: string;
      source_published_on?: string | null;
      sourceKey?: string;
    }
  ) => {
    const clean = rawText.trim();
    if (clean.length < 8) {
      setDiscoverErr("请先粘贴一段你想聊的背景内容（中文、英文或中英摘要都行，至少 8 个字符）。");
      return;
    }
    const srcKey = opts?.sourceKey || "direct_chat";
    setDiscoverBusy(true);
    setLoadingSourceId(srcKey);
    setDiscoverErr(null);
    setDiscoverLabel("正在基于这段材料开启对话…");
    try {
      const firstLine = clean.split(/\r?\n/).find((ln) => ln.trim())?.trim() || clean;
      const shortTitle = (opts?.title || firstLine).slice(0, 48);
      const created = await topicsApi.createTopic({
        kind: opts?.kind || "paste",
        input: clean,
        title: shortTitle,
        source_url: opts?.source_url,
        source_publisher: opts?.source_publisher,
        source_published_on: opts?.source_published_on,
        daily_entry: "article",
        level,
        skill: "narrate",
        goal: 4,
      });

      const runOpenChat = async (targetUnit: TopicUnit) => {
        setDiscoverBusy(true);
        setLoadingSourceId(srcKey);
        setDiscoverErr(null);
        setDiscoverLabel("AI 正在阅读材料并准备开场提问…");
        try {
          const started = await topicsApi.createQuestion(
            targetUnit.id,
            null,
            targetUnit.revision,
            undefined,
            "mixed",
            false,
            { dailyMode: true }
          );
          if (onStartDirectChat) {
            onStartDirectChat(started);
          } else {
            onUnitReady(started);
          }
        } catch (qErr) {
          if (qErr instanceof TopicApiError && qErr.code === "CONSENT_REQUIRED" && onConsentError) {
            onConsentError(qErr, () => runOpenChat(targetUnit));
            return;
          }
          throw qErr;
        } finally {
          setDiscoverBusy(false);
          setLoadingSourceId(null);
          setDiscoverLabel("");
        }
      };

      await runOpenChat(created);
    } catch (err) {
      if (err instanceof TopicApiError && err.code === "CONSENT_REQUIRED" && onConsentError) {
        onConsentError(err, () => handleDirectChat(rawText, opts));
      } else {
        setDiscoverErr(err instanceof Error ? err.message : "开启对话失败，请稍后重试。");
      }
      setDiscoverBusy(false);
      setLoadingSourceId(null);
      setDiscoverLabel("");
    }
  };

  const handleSmartDiscover = async (
    mode: "auto" | "create" | "discover",
    customQuery?: string,
    timeFilter: "last_7d" | "any" = "any",
    excludeIds: string[] = []
  ) => {
    const q = (customQuery ?? query).trim();
    if (!q) {
      setDiscoverErr("先输入想读的话题、英文段落或网址，或者直接选下方今日真实精选。");
      return;
    }
    setDiscoverBusy(true);
    setLoadingSourceId("top");
    setDiscoverErr(null);
    setLinkPreview(null);
    setDiscoverLabel(
      mode === "create"
        ? `正在写一篇 ${minMinutes}–${maxMinutes} 分钟的文章…`
        : `正在按 ${level} / ${minMinutes}–${maxMinutes} 分钟筛选真实文章…`
    );

    try {
      if (/^https?:\/\/\S+$/i.test(q)) {
        const prev = await topicsApi.linkPreview(q);
        setLinkPreview(prev);
        setDiscovery(null);
        return;
      }

      const res = await topicsApi.discover({
        query: q,
        mode,
        time_filter: timeFilter,
        level,
        min_minutes: minMinutes,
        max_minutes: maxMinutes,
        exclude_ids: excludeIds,
      });

      if (res.resolved_mode === "create") {
        setDiscovery(null);
        await createAndOpenArticle("topic", { input: q });
        return;
      }
      if (res.resolved_mode === "supplied") {
        setDiscovery(null);
        await createAndOpenArticle("paste", { input: q });
        return;
      }
      if (res.resolved_mode === "article_url" && res.detected_url) {
        const prev = await topicsApi.linkPreview(res.detected_url);
        setLinkPreview(prev);
        setDiscovery(null);
        return;
      }

      // If user clicked "准备阅读" with a short topic (choose_mode), prioritize real-article search first!
      if (res.resolved_mode === "choose_mode" && mode === "auto") {
        const realRes = await topicsApi.discover({
          query: q,
          mode: "discover",
          time_filter: timeFilter,
          level,
          min_minutes: minMinutes,
          max_minutes: maxMinutes,
          exclude_ids: excludeIds,
        });
        setDiscovery(realRes);
        if (realRes.candidates?.length) {
          setSeenCandidateIds((prev) => Array.from(new Set([...prev, ...realRes.candidates.map((c) => c.candidate_id)])));
        }
        return;
      }

      setDiscovery(res);
      if (res.candidates?.length) {
        setSeenCandidateIds((prev) => Array.from(new Set([...prev, ...res.candidates.map((c) => c.candidate_id)])));
      }
    } catch (err) {
      if (err instanceof TopicApiError && err.code === "CONSENT_REQUIRED" && onConsentError) {
        onConsentError(err, () => handleSmartDiscover(mode, q, timeFilter, excludeIds));
      } else {
        setDiscoverErr(err instanceof Error ? err.message : "检索失败，请稍后重试。");
      }
    } finally {
      setDiscoverBusy(false);
      setLoadingSourceId(null);
      setDiscoverLabel("");
    }
  };

  const handlePickCandidate = (c: DiscoveryCandidate) => {
    void createAndOpenArticle("search", {
      candidate_id: c.candidate_id,
      title: c.title,
      input: c.title,
      source_url: c.url,
      source_publisher: c.publisher,
      source_published_on: c.published_on,
      sourceKey: c.candidate_id,
    });
  };

  const handlePickDailyItem = (item: DailyPickItem) => {
    if (item.source_type === "curated_fallback" && item.curated_article_id) {
      const found = curatedArticles.find((a) => a.article_id === item.curated_article_id);
      if (found) {
        onStartCuratedArticle(found);
        return;
      }
    }
    void createAndOpenArticle("search", {
      candidate_id: item.candidate_id,
      title: item.title,
      input: item.title,
      source_url: item.url,
      source_publisher: item.publisher,
      source_published_on: item.published_on,
      sourceKey: item.candidate_id,
    });
  };

  const anyBusy = busy || discoverBusy;
  const resumeBannerUnit = pendingDraftUnit || activeEveningChat || pendingReviewUnit;
  const sidebarRecentUnits = useMemo(
    () => recentUnits.filter((u) => !u.archived_at).slice(0, 6),
    [recentUnits]
  );

  // Dual slider percentage positions
  const leftPct = ((minMinutes - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;
  const rightPct = ((maxMinutes - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;

  return (
    <section className="mx-auto max-w-[1160px] pt-1 sm:pt-3">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* ==================== LEFT MAIN COLUMN: INTAKE + DAILY REAL PICKS ==================== */}
        <div className="min-w-0 space-y-5">
          {/* Mobile-only compact resume & evening script banners (shown in right rail on lg+) */}
          <div className="space-y-3 lg:hidden">
            {resumeBannerUnit && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50/75 px-4 py-2.5 text-xs">
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-sky-800">
                    {pendingDraftUnit
                      ? "有未发出的录音："
                      : resumeBannerUnit.stage === "review"
                      ? "待看刚才那句纠正："
                      : "继续上次对话："}
                  </span>
                  <span className="ml-1 truncate text-slate-700">{resumeBannerUnit.title}</span>
                </div>
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() =>
                    onResumeUnit(
                      resumeBannerUnit.id,
                      resumeBannerUnit.stage === "review" && !pendingDraftUnit ? "review" : "chat"
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-700"
                >
                  继续
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {eveningScriptUnit && onOpenEveningUnit && (
              <div className="studio-card flex flex-wrap items-center justify-between gap-3 border-sky-200 bg-sky-50/55 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-700">
                    <Moon className="h-3.5 w-3.5" />
                    今晚开口 · 不看范文先自己说
                  </div>
                  <div className="mt-0.5 truncate text-sm font-bold text-slate-900">
                    {eveningScriptUnit.title}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => onOpenEveningUnit(eveningScriptUnit.id)}
                  className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white shadow-xs hover:bg-sky-700"
                >
                  今晚开口
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
          {/* Smart Real-Article Intake Card */}
          <div className="studio-card p-5 sm:p-7">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h1 tabIndex={-1} className="text-xl font-bold tracking-tight text-slate-900 outline-none sm:text-2xl">
                今天想读点什么？
              </h1>
              {recentReadableUnit && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => onOpenArticleUnit(recentReadableUnit.id)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline"
                >
                  接着读：{recentReadableUnit.title.slice(0, 24)}
                  {recentReadableUnit.title.length > 24 ? "…" : ""} →
                </button>
              )}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
              输入想读的主题、网址，或直接粘贴 Gemini / 外部阅读摘要（中文或英文都行，点「直接开聊」跳过改写马上用英文聊）。
            </p>

            <textarea
              rows={2}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !composing && query.trim() && !anyBusy) {
                  e.preventDefault();
                  void handleSmartDiscover("auto");
                }
              }}
              placeholder="例如：价值投资护城河 / 粘贴文章链接 / 粘贴刚在 Gemini 看完的摘要直接开聊…"
              className="studio-input mt-4 w-full px-4 py-3 text-sm leading-relaxed"
            />

            {/* P2-01: Collapsible Reading Time & CEFR Level chip (keeps first article visible above the fold) */}
            <div className="mt-3 rounded-xl bg-[#f8f9fb] px-3.5 py-2.5 border border-[#e5e8ee]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-[#142037] px-2 py-0.5 text-[12px] font-semibold text-white">
                    {level}
                  </span>
                  <span className="font-mono text-xs font-semibold text-[#174eb0] tabular-nums">
                    {rangeLabel} · 约 {estWordsLo}–{estWordsHi} 词
                  </span>
                </div>
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => setFilterOpen((v) => !v)}
                  className="btn-tertiary"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {filterOpen ? "收起筛选" : "调整难度与时长"}
                </button>
              </div>

              {filterOpen && (
                <div className="mt-3 space-y-3 border-t border-[#e5e8ee] pt-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-medium text-slate-600">阅读时长</span>
                    {QUICK_DURATION_PRESETS.map((p) => {
                      const active = minMinutes === p.min && maxMinutes === p.max;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          disabled={anyBusy}
                          onClick={() => handleSetRange(p.min, p.max)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                            active
                              ? "bg-[#eaf2ff] text-[#174eb0] ring-1 ring-[#bfd7fe]"
                              : "bg-white text-slate-600 ring-1 ring-[#d8dfe9] hover:text-[#142037]"
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Dual-thumb draggable range slider (1–15 min) */}
                  <div className="relative flex h-6 items-center px-1">
                    <div className="relative h-1.5 w-full rounded-full bg-slate-200">
                      <div
                        className="absolute h-full rounded-full bg-sky-500"
                        style={{ left: `${leftPct}%`, width: `${Math.max(2, rightPct - leftPct)}%` }}
                      />
                    </div>
                    <input
                      type="range"
                      aria-label="最短阅读分钟数"
                      min={SLIDER_MIN}
                      max={SLIDER_MAX}
                      step={1}
                      value={minMinutes}
                      disabled={anyBusy}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        handleSetRange(Math.min(val, maxMinutes), maxMinutes);
                      }}
                      className="dual-range-input absolute inset-x-0 w-full"
                      style={{ zIndex: minMinutes > SLIDER_MAX - 2 ? 4 : 3 }}
                    />
                    <input
                      type="range"
                      aria-label="最长阅读分钟数"
                      min={SLIDER_MIN}
                      max={SLIDER_MAX}
                      step={1}
                      value={maxMinutes}
                      disabled={anyBusy}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        handleSetRange(minMinutes, Math.max(val, minMinutes));
                      }}
                      className="dual-range-input absolute inset-x-0 w-full"
                      style={{ zIndex: 4 }}
                    />
                  </div>
                  <div className="flex items-center justify-between px-1 text-[10px] text-slate-400">
                    <span>1 分钟</span>
                    <span>5 分钟</span>
                    <span>10 分钟</span>
                    <span>15 分钟</span>
                  </div>

                  {/* CEFR Level selector (A1–C2) */}
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200/70 pt-2.5 text-xs">
                    <span className="mr-1 font-medium text-slate-600">阅读难度</span>
                    {CEFR_LEVELS.map((lv) => (
                      <button
                        key={lv}
                        type="button"
                        disabled={anyBusy}
                        onClick={() => handleSetLevel(lv)}
                        className={`min-w-[36px] rounded-lg px-2 py-1 text-xs font-semibold transition ${
                          level === lv
                            ? "bg-slate-900 text-white"
                            : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900"
                        }`}
                      >
                        {lv}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {discoverErr && (
              <div role="alert" className="mt-3 rounded-xl bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
                {discoverErr}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => {
                    const prompt = query.trim() || "value investing economic moat business analysis recent";
                    if (!query.trim()) setQuery("价值投资与商业护城河");
                    void handleSmartDiscover("discover", prompt, "any");
                  }}
                  className="btn-secondary"
                >
                  <Search className="h-3.5 w-3.5 text-[#1d5fd1]" />
                  找真实文章
                </button>
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => {
                    const prompt = query.trim() || "今天商业、投资或科技有什么值得读的真实报道？";
                    if (!query.trim()) setQuery(prompt);
                    void handleSmartDiscover("discover", prompt, "last_7d");
                  }}
                  className="btn-secondary"
                >
                  <Newspaper className="h-3.5 w-3.5 text-[#1d5fd1]" />
                  今日热点
                </button>
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => {
                    const prompt =
                      query.trim() || "写一篇关于价值投资中如何判断公司长期护城河的英文深度阅读，举具体商业案例。";
                    setQuery(prompt);
                    void handleSmartDiscover("create", prompt);
                  }}
                  className="btn-secondary"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#1d5fd1]" />
                  AI 定制写一篇
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {onStartDirectChat && (
                  <button
                    type="button"
                    disabled={anyBusy || query.trim().length < 8 || /^https?:\/\/\S+$/i.test(query.trim())}
                    onClick={() => void handleDirectChat(query)}
                    title="直接把你粘贴的中文/英文材料作为上下文，跳过阅读整理马上进入英文对话"
                    className="btn-secondary"
                  >
                    {discoverBusy && loadingSourceId === "direct_chat" ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[#1d5fd1]" />
                    ) : (
                      <MessageSquare className="h-4 w-4 text-[#1d5fd1]" />
                    )}
                    {discoverBusy && loadingSourceId === "direct_chat" ? "开聊中…" : "直接开聊"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={anyBusy || !query.trim()}
                  onClick={() => void handleSmartDiscover("auto")}
                  className="btn-primary"
                >
                  {discoverBusy && loadingSourceId === "top" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {discoverBusy && loadingSourceId === "top" ? discoverLabel || "筛选中…" : "准备阅读"}
                  {!(discoverBusy && loadingSourceId === "top") && <ArrowRight className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>

          {/* URL Link Preview Result */}
          {linkPreview && (
            <div className="studio-card space-y-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] font-medium text-sky-700">
                    {linkPreview.publisher || "网页正文"} ·{" "}
                    {(linkPreview.text || linkPreview.snippet || "").split(/\s+/).filter(Boolean).length} 词
                  </div>
                  <h2 className="mt-0.5 text-base font-bold text-slate-900">{linkPreview.title}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setLinkPreview(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p lang="en" className="line-clamp-3 text-xs leading-relaxed text-slate-600">
                {linkPreview.text || linkPreview.snippet}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                {onStartDirectChat && (
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() =>
                      void handleDirectChat(linkPreview.text || linkPreview.snippet || "", {
                        kind: "link",
                        title: linkPreview.title,
                        source_url: linkPreview.url,
                        source_publisher: linkPreview.publisher,
                        source_published_on: linkPreview.published_on,
                        sourceKey: "link_chat",
                      })
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/80 px-4 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                  >
                    {discoverBusy && loadingSourceId === "link_chat" ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        开聊中…
                      </>
                    ) : (
                      <>
                        <MessageSquare className="h-3.5 w-3.5" />
                        直接开聊这篇
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() =>
                    void createAndOpenArticle("link", {
                      title: linkPreview.title,
                      input: linkPreview.text || linkPreview.snippet,
                      source_url: linkPreview.url,
                      source_publisher: linkPreview.publisher,
                      source_published_on: linkPreview.published_on,
                      sourceKey: "link",
                    })
                  }
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {discoverBusy && loadingSourceId === "link" ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      整理中…
                    </>
                  ) : (
                    <>
                      开始静读这篇
                      <ArrowRight className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Real-Article Search Candidates List */}
          {discovery && (
            <div className="studio-card space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    为你筛选的真实文章（{discovery.candidates.length}）
                  </h2>
                  {discovery.message && <p className="mt-0.5 text-xs text-slate-500">{discovery.message}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => void handleSmartDiscover("discover", query, "any", seenCandidateIds)}
                    className="studio-action text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    换一批
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiscovery(null)}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                    title="收起候选"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {discovery.candidates.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-4 text-xs text-slate-600">
                  {discovery.message || "暂未搜到合适的真实文章。"}
                  <button
                    type="button"
                    onClick={() => void createAndOpenArticle("topic", { input: query })}
                    className="ml-2 font-semibold text-sky-700 underline"
                  >
                    改由 AI 按 {level} / {minMinutes}–{maxMinutes} 分钟写一篇 →
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {discovery.candidates.map((c) => (
                    <div
                      key={c.candidate_id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition hover:border-sky-200 hover:bg-white"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          <span className="font-semibold text-slate-700">{c.publisher}</span>
                          {c.published_on && (
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              {c.published_on}
                            </span>
                          )}
                          {c.est_minutes && (
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">
                              约 {c.est_minutes} 分钟 · {level}
                            </span>
                          )}
                          {c.url && (
                            <a
                              href={c.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 text-sky-700 hover:underline"
                            >
                              原文 <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <div className="mt-1 text-sm font-semibold text-slate-900">{c.title}</div>
                        {c.snippet && <p className="mt-1 line-clamp-2 text-xs text-slate-600">{c.snippet}</p>}
                      </div>
                      <button
                        type="button"
                        disabled={anyBusy}
                        onClick={() => handlePickCandidate(c)}
                        className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                      >
                        {discoverBusy && loadingSourceId === c.candidate_id ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            整理中…
                          </>
                        ) : (
                          <>
                            读这篇
                            <ArrowRight className="h-3.5 w-3.5" />
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Daily Auto-Updating Real Curated Feed (replaces the 4 static hardcoded cards!) */}
          {!discovery && !linkPreview && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    {dailyPicks?.offline_fallback
                      ? "内置精选短文（离线模式）"
                      : `今日真实精选 · ${dailyPicks?.local_day || todayIso}`}
                  </h2>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {dailyPicks?.offline_fallback
                      ? "当前未拉取到外部 RSS，先用内置短文练习；点击后按你的难度整理"
                      : `按当天日期从价值投资、商业宏观与科技专栏自动更新，点击后按 ${level} 与 ${rangeLabel} 整理`}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={picksLoading || anyBusy}
                  onClick={handleNextBatchPicks}
                  className="studio-action text-xs"
                >
                  {picksLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  换一批
                </button>
              </div>

              {/* Domain category pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {PICK_CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={picksLoading || anyBusy}
                    onClick={() => {
                      setSeenPickIds([]);
                      setPickCategory(c.id);
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      pickCategory === c.id
                        ? "bg-[#eaf2ff] text-[#174eb0] ring-1 ring-[#bfd7fe]"
                        : "bg-white text-slate-600 ring-1 ring-[#e5e8ee] hover:text-[#142037]"
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
                {dailyPicks && !dailyPicks.offline_fallback && dailyPicks.total_pool > 0 && (
                  <span className="ml-auto text-[12px] text-slate-500">
                    今日已拉取 {dailyPicks.total_pool} 篇真实来源
                  </span>
                )}
              </div>

              {picksLoading && !dailyPicks ? (
                <div className="studio-card flex items-center justify-center gap-2 py-10 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                  正在拉取今日价值投资、商业与科技精选文章…
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(dailyPicks?.items || []).map((item) => {
                    const isThisLoading = discoverBusy && loadingSourceId === item.candidate_id;
                    return (
                    <article
                      key={item.candidate_id}
                      className={`studio-card flex flex-col justify-between p-4 transition ${
                        isThisLoading ? "border-sky-400 ring-1 ring-sky-200" : "hover:border-sky-300 hover:shadow-sm"
                      }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded-md bg-sky-50 px-1.5 py-0.5 font-semibold text-sky-700">
                            {item.category_zh}
                          </span>
                          <span className="font-medium text-slate-600">{item.publisher}</span>
                          <span className="ml-auto font-mono text-slate-400">
                            {item.needs_fetch ? "待读取正文" : `约 ${item.est_minutes} 分钟`}
                          </span>
                        </div>

                        <h3 lang="en" className="mt-2 line-clamp-2 text-sm font-bold leading-snug text-slate-900">
                          {item.title_zh || item.title}
                        </h3>

                        {item.snippet && (
                          <p lang="en" className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-500">
                            {item.snippet}
                          </p>
                        )}
                      </div>

                      <div className="mt-3.5 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs">
                        <div className="flex items-center gap-2 text-[11px] text-slate-400">
                          {item.published_on && <span>{item.published_on}</span>}
                          {item.url && (
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 text-slate-500 hover:text-sky-700"
                            >
                              原文 <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={anyBusy}
                          onClick={() => handlePickDailyItem(item)}
                          className="inline-flex items-center gap-1 font-semibold text-sky-700 hover:text-sky-900 disabled:opacity-60"
                        >
                          {isThisLoading ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              抓取并按 {level} 整理中…
                            </>
                          ) : (
                            <>
                              读这篇
                              <ArrowRight className="h-3.5 w-3.5" />
                            </>
                          )}
                        </button>
                      </div>
                    </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ==================== RIGHT STICKY RAIL: TODAY'S RHYTHM + CONTINUE + RECENT ==================== */}
        <aside className="hidden space-y-4 lg:sticky lg:top-20 lg:block">
          {/* Today's 15-min Calm Rhythm Progress Card */}
          {(() => {
            const todayUnits = recentUnits.filter(
              (u) => (u.updated_at || u.created_at || "").slice(0, 10) === todayIso
            );
            const didReadOrChat = todayUnits.some(
              (u) => (u.learner_turn_count || 0) > 0 || Boolean(u.daily_summary?.has_reading)
            );
            const didChat = todayUnits.some((u) => (u.learner_turn_count || 0) >= 2);
            const didEvening = todayUnits.some(
              (u) => Boolean(u.daily_summary?.has_evening_script) || (u.drills_count || 0) > 0
            );
            const stepsDone = [didReadOrChat, didChat, didEvening].filter(Boolean).length;
            return (
              <div className="studio-card p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-bold text-[#142037]">今日 15 分钟轻节奏</span>
                  <span className="font-mono text-[11px] font-semibold text-[#174eb0] tabular-nums">
                    {stepsDone}/3
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-center text-[11px]">
                  {[
                    { label: "白天读/聊", done: didReadOrChat },
                    { label: "开口造句", done: didChat },
                    { label: "晚间精修", done: didEvening },
                  ].map((st) => (
                    <div
                      key={st.label}
                      className={`rounded-lg px-1.5 py-1.5 font-medium transition ${
                        st.done
                          ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80"
                          : "bg-[#f8f9fb] text-slate-500 ring-1 ring-[#e5e8ee]"
                      }`}
                    >
                      {st.done ? "✓ " : "○ "}
                      {st.label}
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Active / Ready Study Actions */}
          {(resumeBannerUnit || (eveningScriptUnit && onOpenEveningUnit)) && (
            <div className="studio-card p-4 space-y-3">
              <div className="text-[13px] font-bold text-[#142037]">继续当前进度</div>

              {eveningScriptUnit && onOpenEveningUnit && (
                <div className="rounded-xl border border-[#dce9ff] bg-[#f8fbff] p-3">
                  <div className="flex items-center justify-between gap-1 text-[12px] font-semibold text-[#174eb0]">
                    <span className="inline-flex items-center gap-1">
                      <Moon className="h-3.5 w-3.5" />
                      今晚开口
                    </span>
                    <span className="rounded bg-white px-1.5 py-0.5 text-[11px] ring-1 ring-[#dce9ff]">
                      先说后听
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-[13px] font-semibold text-[#142037]">
                    {eveningScriptUnit.title}
                  </div>
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => onOpenEveningUnit(eveningScriptUnit.id)}
                    className="btn-primary mt-2.5 w-full"
                  >
                    进入今晚开口
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {resumeBannerUnit && (
                <div className="rounded-xl bg-[#f8f9fb] p-3 border border-[#e5e8ee]">
                  <div className="text-[12px] font-semibold text-slate-600">
                    {pendingDraftUnit
                      ? "有未发出的录音"
                      : resumeBannerUnit.stage === "review"
                      ? "待继续巩固"
                      : "未完成的对话"}
                  </div>
                  <div className="mt-1 line-clamp-2 text-[13px] font-semibold text-[#142037]">
                    {resumeBannerUnit.title}
                  </div>
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() =>
                      onResumeUnit(
                        resumeBannerUnit.id,
                        resumeBannerUnit.stage === "review" && !pendingDraftUnit ? "review" : "chat"
                      )
                    }
                    className="btn-secondary mt-2 w-full"
                  >
                    接着练
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Recent Reading / Learning Units */}
          <div className="rounded-2xl border border-slate-200/80 bg-white/90 p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                最近学习
              </span>
              <span className="text-[11px] text-slate-400">{sidebarRecentUnits.length} 篇</span>
            </div>

            {sidebarRecentUnits.length === 0 ? (
              <p className="mt-3 text-xs leading-relaxed text-slate-400">
                从左侧选一篇感兴趣的话题或精选文章开始，读完后直接聊观点、巩固错点并生成 30 秒口语短文。
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {sidebarRecentUnits.map((u) => {
                  const hasEv = Boolean(u.daily_summary?.has_evening_script);
                  const turns = u.learner_turn_count || 0;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      disabled={anyBusy}
                      onClick={() => onResumeUnit(u.id)}
                      className="group block w-full rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-left transition hover:border-sky-200 hover:bg-sky-50/40"
                    >
                      <div className="line-clamp-2 text-xs font-semibold leading-snug text-slate-800 group-hover:text-sky-800">
                        {u.title}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                        {u.daily_summary?.has_reading && (
                          <span className="inline-flex items-center gap-0.5">
                            <BookOpen className="h-2.5 w-2.5" />
                            阅读
                          </span>
                        )}
                        {turns > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-sky-700">
                            <MessageSquare className="h-2.5 w-2.5" />
                            {turns} 轮对话
                          </span>
                        )}
                        {hasEv && (
                          <span className="rounded bg-emerald-50 px-1 py-0.5 font-medium text-emerald-700">
                            含 30s 短文
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Subtle 4-step workflow guide */}
          <div className="rounded-2xl border border-slate-200/70 bg-slate-50/70 px-4 py-3 text-[11px] leading-relaxed text-slate-500">
            <div className="font-semibold text-slate-700">每日学习闭环</div>
            <div className="mt-1">1. 静读标生词 → 2. 借语块聊观点 → 3. 盲测巩固错点 → 4. 晚间 30 秒口语短文精修</div>
          </div>
        </aside>
      </div>
    </section>
  );
};
