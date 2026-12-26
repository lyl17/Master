import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Calendar,
  ExternalLink,
  FileText,
  Globe,
  Link2,
  Loader2,
  Newspaper,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import { api } from "../../api";
import { TopicApiError, topicsApi } from "../../api/topics";
import { TopicJourneyOverview } from "./TopicJourneyStepper";
import type { Material, PublicSettings } from "../../types";
import {
  SKILL_LABELS,
  type DiscoverResponse,
  type DiscoveryCandidate,
  type LinkPreviewResponse,
  type ReadingLevel,
  type TopicPreferences,
  type TopicSkill,
  type TopicSummaryItem,
  type TopicUnit,
  type WeeklyReport,
} from "../../types/topics";

interface TopicHomeProps {
  materials: Material[];
  settings: PublicSettings | null;
  recentUnits: TopicSummaryItem[];
  initialSkill?: TopicSkill | null;
  onUnitReady: (unit: TopicUnit) => void;
  onOpenUnit: (unitId: string) => void;
  onGoStudioLinkImport: () => void;
  onGoSettings: () => void;
  onGoLibrary: (tab?: "topics" | "expressions" | "weekly", subTab?: "expressions" | "weaknesses") => void;
  onConsentError?: (err: TopicApiError, retry?: () => Promise<void> | void) => void;
}

const SUGGESTION_CHIPS = [
  { label: "按兴趣写一篇", mode: "create" as const, prompt: "写一个关于用 AI 写代码到底省不省时间的日常故事，英语自然一点。" },
  { label: "今日热点", mode: "discover" as const, prompt: "今天科技与生活有什么值得聊的热点？给我挑一篇英语适中的报道。" },
  { label: "找领域文章", mode: "discover" as const, prompt: "帮我找一篇最近关于 AI 编程效率的研究报道，英语简单一点。" },
];

const STAGE_LABEL: Record<string, string> = {
  draft: "准备中",
  reading: "阅读中",
  rehearsal: "热身复述中",
  chat: "对话中",
  review: "待精修",
  drill: "精修中",
  transfer: "换题中",
  done: "已完成",
};

export const TopicHome: React.FC<TopicHomeProps> = ({
  materials,
  settings,
  recentUnits,
  initialSkill,
  onUnitReady,
  onOpenUnit,
  onGoStudioLinkImport,
  onGoSettings,
  onGoLibrary,
  onConsentError,
}) => {
  const [query, setQuery] = useState("");
  const [explicitMode, setExplicitMode] = useState<"auto" | "create" | "discover">("auto");
  const [timeFilter, setTimeFilter] = useState<"today_event" | "today_published" | "last_24h" | "last_7d" | "any">("any");
  const [level, setLevel] = useState<ReadingLevel>("B1+");
  const [skill, setSkill] = useState<TopicSkill>(initialSkill || "compare");

  useEffect(() => {
    if (initialSkill) setSkill(initialSkill);
  }, [initialSkill]);
  const [prefs, setPrefs] = useState<TopicPreferences | null>(null);
  const [showPrefs, setShowPrefs] = useState(false);
  const [interestInput, setInterestInput] = useState("");
  const [mutedInput, setMutedInput] = useState("");

  // Supplied material / Link preview modes
  const [subMode, setSubMode] = useState<"intake" | "paste" | "material" | "link">("intake");
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [selectedMatId, setSelectedMatId] = useState<number | "">(materials[0]?.id ?? "");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkPreview, setLinkPreview] = useState<LinkPreviewResponse | null>(null);
  const [linkEditableText, setLinkEditableText] = useState("");
  const [linkLoading, setLinkLoading] = useState(false);

  // Discovery & creation state
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<DiscoverResponse | null>(null);
  const [seenCandidateIds, setSeenCandidateIds] = useState<string[]>([]);
  const [weeklySummary, setWeeklySummary] = useState<WeeklyReport | null>(null);
  const [enablingSearch, setEnablingSearch] = useState(false);
  const resultsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (discovery && resultsRef.current) {
      resultsRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [discovery]);

  useEffect(() => {
    topicsApi.getPreferences().then((p) => {
      setPrefs(p);
      setLevel(p.default_level);
    }).catch(() => {});
    topicsApi.getWeeklyReport().then(setWeeklySummary).catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedMatId && materials.length > 0) setSelectedMatId(materials[0].id);
  }, [materials, selectedMatId]);

  const activeResume = recentUnits.find((u) => !u.archived_at && u.stage !== "done");

  const startCreatedTopic = async (
    kind: "topic" | "search" | "paste" | "material" | "link",
    opts: {
      input?: string;
      title?: string;
      material_id?: number;
      candidate_id?: string;
      source_url?: string;
      source_publisher?: string;
      source_published_on?: string | null;
      lvl?: ReadingLevel;
    }
  ) => {
    setBusy(true);
    setError(null);
    setBusyLabel(
      kind === "topic"
        ? "正在按你的需求写这篇英文文章…"
        : kind === "search"
        ? "正在核对来源并整理适读版…"
        : "正在整理正文与可迁移表达…"
    );
    try {
      const targetLevel = opts.lvl || level;
      const created = await topicsApi.createTopic({
        kind,
        input: opts.input || "",
        title: opts.title || "",
        material_id: opts.material_id,
        candidate_id: opts.candidate_id,
        source_url: opts.source_url,
        source_publisher: opts.source_publisher,
        source_published_on: opts.source_published_on,
        level: targetLevel,
        skill,
        goal: 4,
      });
      // Immediately prepare reading (or extract chunks for paste/material/link if LLM ready)
      const runPrepare = async (targetUnit: TopicUnit) => {
        setBusy(true);
        setError(null);
        setBusyLabel(
          kind === "topic"
            ? "正在按你的需求写这篇英文文章…"
            : kind === "search"
            ? "正在核对来源并整理适读版…"
            : "正在整理正文与可迁移表达…"
        );
        try {
          const prepared = await topicsApi.prepareReading(
            targetUnit.id,
            { level: targetLevel, simplify: kind === "search" },
            targetUnit.revision
          );
          onUnitReady(prepared);
        } catch (prepErr) {
          if (prepErr instanceof TopicApiError && prepErr.code === "CONSENT_REQUIRED" && onConsentError) {
            onConsentError(prepErr, () => runPrepare(targetUnit));
            return;
          }
          // If paste/material/link already has original reading, still open it gracefully!
          if (targetUnit.snapshot.reading) {
            onUnitReady(targetUnit);
          } else {
            throw prepErr;
          }
        } finally {
          setBusy(false);
          setBusyLabel("");
        }
      };

      await runPrepare(created);
    } catch (err) {
      if (err instanceof TopicApiError && err.code === "CONSENT_REQUIRED" && onConsentError) {
        onConsentError(err, () => startCreatedTopic(kind, opts));
      } else {
        setError(err instanceof Error ? err.message : "准备阅读失败，请重试。");
      }
      setBusy(false);
      setBusyLabel("");
    }
  };

  const handleDiscoverSubmit = async (
    overrideMode?: "auto" | "create" | "discover",
    overrideFilter?: "today_event" | "today_published" | "last_24h" | "last_7d" | "any",
    excludeIds: string[] = []
  ) => {
    const q = query.trim();
    if (!q) {
      setError("先说说今天想读什么，或者点下方快捷提示。");
      return;
    }
    const useMode = overrideMode ?? explicitMode;
    const useFilter = overrideFilter ?? timeFilter;
    setBusy(true);
    setError(null);
    setBusyLabel(useMode === "create" ? "正在写这篇文章…" : "正在分析需求并核对来源…");
    try {
      const res = await topicsApi.discover({
        query: q,
        mode: useMode,
        time_filter: useFilter,
        level,
        exclude_ids: excludeIds,
      });
      if (res.level) setLevel(res.level);

      if (res.resolved_mode === "create") {
        setDiscovery(null);
        await startCreatedTopic("topic", { input: q, lvl: res.level });
        return;
      }
      if (res.resolved_mode === "supplied") {
        setDiscovery(null);
        await startCreatedTopic("paste", { input: q, lvl: res.level });
        return;
      }
      if (res.resolved_mode === "article_url" && res.detected_url) {
        setSubMode("link");
        setLinkUrl(res.detected_url);
        setDiscovery(null);
        await handlePreviewLink(res.detected_url);
        return;
      }

      setDiscovery(res);
      if (res.candidates?.length) {
        setSeenCandidateIds((prev) => Array.from(new Set([...prev, ...res.candidates.map((c) => c.candidate_id)])));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "检索失败，已保留你的输入。");
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  };

  const handlePreviewLink = async (urlOverride?: string) => {
    const targetUrl = (urlOverride ?? linkUrl).trim();
    if (!targetUrl) {
      setError("请粘贴文章网址（http:// 或 https://）。");
      return;
    }
    setLinkLoading(true);
    setError(null);
    setLinkPreview(null);
    try {
      const res = await topicsApi.linkPreview(targetUrl);
      setLinkPreview(res);
      setLinkEditableText(res.text || res.snippet || "");
    } catch (err) {
      const msg = err instanceof TopicApiError ? err.message : err instanceof Error ? err.message : "网页正文提取失败";
      setError(`${msg}（链接已保留，可打开原网页复制正文后切换到「粘贴原文」）`);
    } finally {
      setLinkLoading(false);
    }
  };

  const handleSavePrefs = async (next: Partial<TopicPreferences> & { clear?: boolean }) => {
    try {
      const updated = await topicsApi.patchPreferences({ ...next, version: prefs?.version });
      setPrefs(updated);
      setLevel(updated.default_level);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存偏好失败");
    }
  };

  const addInterest = async () => {
    const t = interestInput.trim();
    if (!t || !prefs) return;
    setInterestInput("");
    await handleSavePrefs({ interests: Array.from(new Set([...prefs.interests, t])) });
  };

  const addMuted = async () => {
    const t = mutedInput.trim();
    if (!t || !prefs) return;
    setMutedInput("");
    await handleSavePrefs({ muted_topics: Array.from(new Set([...prefs.muted_topics, t])) });
  };

  const renderCandidateCard = (c: DiscoveryCandidate, isPrimary: boolean) => (
    <div
      key={c.candidate_id}
      className={`rounded-2xl border p-5 transition ${
        isPrimary ? "border-sky-200 bg-white shadow-sm" : "border-slate-200 bg-slate-50/70"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <span className="font-semibold text-sky-700">{c.publisher}</span>
        {c.date_note && <span>· {c.date_note}</span>}
        {c.est_minutes && <span>· 约 {c.est_minutes} 分钟</span>}
        {c.access === "snippet" && (
          <span className="rounded-md bg-amber-50 px-2 py-0.5 font-medium text-amber-700">仅摘要</span>
        )}
        {c.source_count && c.source_count > 1 && (
          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-600">
            今日精选 · {c.source_count} 家报道
          </span>
        )}
      </div>
      <h3 className={`mt-2 font-semibold text-slate-900 ${isPrimary ? "text-lg" : "text-base"}`}>{c.title}</h3>
      {c.snippet && <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-slate-600">{c.snippet}</p>}
      {c.why_zh && (
        <div className="mt-3 border-l-[3px] border-sky-300 pl-3 text-xs leading-relaxed text-slate-600">
          <strong className="text-sky-800">为什么值得读：</strong>
          {c.why_zh}
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        {c.access === "full" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => startCreatedTopic("search", { candidate_id: c.candidate_id, input: query, title: c.title })}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            读适读版 ({level})
            <ArrowRight className="h-4 w-4" />
          </button>
        ) : (
          <span className="text-xs text-amber-700">还没有拿到完整内容，可打开原文后复制粘贴。</span>
        )}
        <a
          href={c.url}
          target="_blank"
          rel="noopener noreferrer"
          className="studio-action inline-flex min-h-[40px] items-center gap-1 text-sky-700"
        >
          打开原文
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1152px] space-y-4 pb-12">
      {/* Resume unfinished unit banner — aligned cleanly to the 780px home column */}
      {activeResume && (
        <div className="studio-card mx-auto flex max-w-[780px] flex-wrap items-center justify-between gap-4 border-sky-200 bg-sky-50/50 px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-sky-700">
              <span>继续上次</span>
              <span className="rounded-md bg-white px-2 py-0.5 text-slate-600 ring-1 ring-sky-200">
                {STAGE_LABEL[activeResume.stage] || activeResume.stage}
              </span>
              {activeResume.learner_turn_count > 0 && (
                <span className="text-slate-600">
                  已回答 {activeResume.learner_turn_count} / {activeResume.chat_goal} 轮
                </span>
              )}
              {activeResume.has_draft && (
                <span className="rounded-md bg-amber-100 px-2 py-0.5 text-amber-800">有未发送草稿</span>
              )}
            </div>
            <h2 className="mt-1 truncate text-base font-semibold text-slate-900">{activeResume.title}</h2>
            {activeResume.last_question && (
              <p className="mt-0.5 truncate text-xs text-slate-600">上一个问题 · {activeResume.last_question}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenUnit(activeResume.id)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              继续{activeResume.stage === "chat" ? "对话" : activeResume.stage === "reading" ? "阅读" : "练习"}
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Due weakness recycling banner (V2.4 P2) */}
      {weeklySummary?.weakness_summary && weeklySummary.weakness_summary.due_count > 0 && (
        <div className="mx-auto flex max-w-[780px] flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-950">
          <span>
            <strong>今日待回炉卡壳点（{weeklySummary.weakness_summary.due_count} 项）：</strong>
            {(
              weeklySummary.weakness_summary.top_active.filter((w) => w.is_due).length > 0
                ? weeklySummary.weakness_summary.top_active.filter((w) => w.is_due)
                : weeklySummary.weakness_summary.top_active
            )
              .slice(0, 2)
              .map((w) => w.label_zh)
              .join(" · ")}
            （可先做 1 题盲测，也会自动融入今天练习）
          </span>
          <button
            type="button"
            onClick={() => onGoLibrary("expressions", "weaknesses")}
            className="font-semibold text-amber-900 underline hover:text-amber-700"
          >
            先去盲测 / 查看回炉库 →
          </button>
        </div>
      )}

      {/* Visual 6-step daily learning roadmap (shows what today's path is & current resume step) */}
      <TopicJourneyOverview activeResume={activeResume} onResumeClick={onOpenUnit} />

      {/* Main natural-language intake card */}
      <article className="studio-card mx-auto max-w-[780px] p-5 sm:p-9">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-wide text-sky-700">按你的兴趣读英语 · 从读懂到说得出</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowPrefs((v) => !v)}
              className="studio-action text-xs"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              偏好 ({prefs?.default_level || level})
            </button>
            <div className="studio-segments">
              {([
                ["intake", "说说想读什么"],
                ["paste", "粘贴原文"],
                ["link", "文章网址"],
                ["material", "已有材料"],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={subMode === id}
                  onClick={() => {
                    setSubMode(id);
                    setError(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Collapsible Preferences Drawer */}
        {showPrefs && prefs && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-slate-800">本机阅读偏好（仅你明确保存后用于下次）</strong>
              <button
                type="button"
                onClick={() => handleSavePrefs({ clear: true })}
                className="text-slate-500 underline hover:text-rose-600"
              >
                清除偏好
              </button>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-slate-600">默认阅读难度</div>
                <div className="studio-segments">
                  {(["B1", "B1+", "B2"] as ReadingLevel[]).map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      aria-pressed={prefs.default_level === lv}
                      onClick={() => handleSavePrefs({ default_level: lv })}
                    >
                      {lv}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 text-slate-600">感兴趣的领域</div>
                <div className="flex gap-1.5">
                  <input
                    value={interestInput}
                    onChange={(e) => setInterestInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addInterest())}
                    placeholder="如 AI 编程、滑雪…"
                    className="studio-input flex-1 px-2.5 py-1 text-xs"
                  />
                  <button type="button" onClick={addInterest} className="studio-action">添加</button>
                </div>
                {prefs.interests.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {prefs.interests.map((tag) => (
                      <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-sky-800">
                        {tag}
                        <button
                          type="button"
                          aria-label={`移除 ${tag}`}
                          onClick={() => handleSavePrefs({ interests: prefs.interests.filter((x) => x !== tag) })}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="sm:col-span-2">
                <div className="mb-1 text-slate-600">少看这类（检索时自动过滤）</div>
                <div className="flex gap-1.5">
                  <input
                    value={mutedInput}
                    onChange={(e) => setMutedInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addMuted())}
                    placeholder="输入不想看到的关键词…"
                    className="studio-input flex-1 px-2.5 py-1 text-xs"
                  />
                  <button type="button" onClick={addMuted} className="studio-action">屏蔽</button>
                </div>
                {prefs.muted_topics.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {prefs.muted_topics.map((tag) => (
                      <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-slate-700">
                        {tag}
                        <button
                          type="button"
                          aria-label={`取消屏蔽 ${tag}`}
                          onClick={() => handleSavePrefs({ muted_topics: prefs.muted_topics.filter((x) => x !== tag) })}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {subMode === "intake" && (
          <>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[32px]">
              今天想读点什么？
            </h1>
            <p className="mt-1.5 text-sm text-slate-500">
              用中文或英文说说你想了解的话题、想找的新闻研究，或者让我按你的兴趣写一篇故事。
            </p>

            <form
              className="mt-5"
              onSubmit={(e) => {
                e.preventDefault();
                void handleDiscoverSubmit();
              }}
            >
              <label htmlFor="topic-intake" className="sr-only">你的阅读需求</label>
              <textarea
                id="topic-intake"
                rows={3}
                maxLength={1200}
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  if (!val.trim()) setExplicitMode("auto");
                  setDiscovery(null);
                  setSeenCandidateIds([]);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!busy) void handleDiscoverSubmit();
                  }
                }}
                placeholder="例如：Costco的经营理念 / 帮我找一篇最近关于 AI 编程效率的研究 / 写一篇雪山探险故事…（按 Enter 提交）"
                className="studio-input w-full px-4 py-3 text-base leading-relaxed"
              />

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {SUGGESTION_CHIPS.map((chip) => {
                  const isSamplePrompt = SUGGESTION_CHIPS.some((c) => c.prompt === query.trim());
                  const hasCustomQuery = Boolean(query.trim()) && !isSamplePrompt;
                  return (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={busy}
                      aria-pressed={explicitMode === chip.mode}
                      onClick={() => {
                        const nextFilter = chip.label === "今日热点" ? "today_published" : "any";
                        setExplicitMode(chip.mode);
                        setTimeFilter(nextFilter);
                        setError(null);
                        if (hasCustomQuery) {
                          // Preserve the user's own topic and execute immediately in the chosen mode!
                          void handleDiscoverSubmit(chip.mode, nextFilter);
                        } else {
                          setQuery(chip.prompt);
                        }
                      }}
                      className={`min-h-[36px] rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                        explicitMode === chip.mode && (hasCustomQuery || query === chip.prompt)
                          ? "border-sky-300 bg-sky-50 text-sky-800"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-sky-50"
                      }`}
                    >
                      {chip.label === "按兴趣写一篇" && <Sparkles className="mr-1 inline h-3.5 w-3.5 text-sky-600" />}
                      {chip.label === "今日热点" && <Newspaper className="mr-1 inline h-3.5 w-3.5 text-sky-600" />}
                      {chip.label === "找领域文章" && <Search className="mr-1 inline h-3.5 w-3.5 text-sky-600" />}
                      {hasCustomQuery
                        ? chip.label === "按兴趣写一篇"
                          ? "直接按此话题写一篇"
                          : chip.label === "今日热点"
                          ? "查此话题今日热点"
                          : "联网找此话题英文文章"
                        : chip.label}
                    </button>
                  );
                })}
                {prefs?.interests.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      setQuery(`帮我找一篇关于 ${tag} 的有趣英文文章，或写一段讨论`);
                      setExplicitMode("auto");
                    }}
                    className="min-h-[36px] rounded-lg border border-dashed border-sky-200 bg-sky-50/40 px-3 py-1.5 text-xs text-sky-800 hover:bg-sky-50"
                  >
                    ★ {tag}
                  </button>
                ))}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <label className="inline-flex items-center gap-1.5">
                    <span>试读难度</span>
                    <select
                      value={level}
                      onChange={(e) => setLevel(e.target.value as ReadingLevel)}
                      className="studio-input px-2 py-1 text-xs"
                    >
                      <option value="B1">B1 简明</option>
                      <option value="B1+">B1+ 适读</option>
                      <option value="B2">B2 进阶</option>
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <span>今日沟通目标</span>
                    <select
                      value={skill}
                      onChange={(e) => setSkill(e.target.value as TopicSkill)}
                      className="studio-input px-2 py-1 text-xs"
                    >
                      {(Object.keys(SKILL_LABELS) as TopicSkill[]).map((k) => (
                        <option key={k} value={k}>
                          {SKILL_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {busy ? busyLabel || "准备中…" : "准备阅读"}
                  {!busy && <ArrowRight className="h-4 w-4" />}
                </button>
              </div>
            </form>
          </>
        )}

        {subMode === "paste" && (
          <div className="mt-4 space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">粘贴自己的英文段落或文章</h2>
            <p className="text-xs text-slate-500">先按原文保留原貌，进入后可按需另生成简读版并提取可迁移口语表达。</p>
            <input
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder="标题（可选，不填自动取首句）"
              className="studio-input w-full px-3.5 py-2 text-sm"
            />
            <textarea
              rows={7}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="粘贴一段英文报道、播客逐字稿或书摘…"
              className="studio-input w-full px-3.5 py-3 text-sm leading-relaxed"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || !pasteText.trim()}
                onClick={() => startCreatedTopic("paste", { input: pasteText, title: pasteTitle })}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                载入原文阅读
              </button>
            </div>
          </div>
        )}

        {subMode === "link" && (
          <div className="mt-4 space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">粘贴公开英文文章网址（预览后确认）</h2>
            <p className="text-xs text-slate-500">
              仅读取公开网页正文并去掉脚本与导航；先预览正文并允许编辑，确认后才送入模型处理。音视频/播客链接请走原对比工作台。
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="url"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="https://..."
                className="studio-input flex-1 px-3.5 py-2.5 text-sm"
              />
              <button
                type="button"
                disabled={linkLoading || !linkUrl.trim()}
                onClick={() => handlePreviewLink()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {linkLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                提取预览
              </button>
            </div>

            {linkPreview && (
              <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <div>
                    <strong className="text-slate-900">{linkPreview.title}</strong>
                    <span className="ml-2 text-sky-700">{linkPreview.publisher}</span>
                    {linkPreview.published_on && <span className="ml-2">· {linkPreview.published_on}</span>}
                  </div>
                  <a href={linkPreview.final_url} target="_blank" rel="noopener noreferrer" className="text-sky-700 underline">
                    查看来源 ↗
                  </a>
                </div>
                {linkPreview.access === "snippet" && (
                  <p className="text-xs text-amber-700">仅提取到摘要，可在下方补全正文后再确认载入。</p>
                )}
                <textarea
                  rows={7}
                  value={linkEditableText}
                  onChange={(e) => setLinkEditableText(e.target.value)}
                  className="studio-input w-full px-3 py-2.5 text-sm leading-relaxed"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setLinkPreview(null)} className="studio-action">
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busy || !linkEditableText.trim()}
                    onClick={() =>
                      startCreatedTopic("link", {
                        input: linkEditableText,
                        title: linkPreview.title,
                        source_url: linkPreview.final_url,
                        source_publisher: linkPreview.publisher,
                        source_published_on: linkPreview.published_on,
                      })
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    确认载入阅读
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {subMode === "material" && (
          <div className="mt-4 space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">从已有发音材料原稿开始</h2>
            <p className="text-xs text-slate-500">
              会保存此刻原稿的独立快照，后续修改或裁剪旧材料不会影响本次主题记录。
            </p>
            {materials.length === 0 ? (
              <p className="rounded-xl bg-slate-50 p-4 text-xs text-slate-500">
                当前还没有参考材料，可以先在「对比工作台」上传或导入音频，或直接粘贴英文原文。
              </p>
            ) : (
              <>
                <select
                  value={selectedMatId}
                  onChange={(e) => setSelectedMatId(e.target.value ? Number(e.target.value) : "")}
                  className="studio-input w-full px-3.5 py-2.5 text-sm"
                >
                  {materials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title} ({m.duration.toFixed(1)}s)
                    </option>
                  ))}
                </select>
                {selectedMatId && (
                  <div className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
                    {materials.find((m) => m.id === selectedMatId)?.transcript || "（该材料暂无英文原稿）"}
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busy || !selectedMatId}
                    onClick={() => startCreatedTopic("material", { material_id: Number(selectedMatId) })}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    载入材料原稿
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* Discovery results / choose_mode / empty / unavailable */}
        {discovery && (
          <div ref={resultsRef} className="mt-6 space-y-4 border-t border-slate-200 pt-5">
            {discovery.resolved_mode === "media_url" && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
                <p>{discovery.message}</p>
                <button
                  type="button"
                  onClick={onGoStudioLinkImport}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
                >
                  前往对比工作台导入音视频
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {discovery.status === "choose_mode" && (
              <div className="space-y-3">
                <p className="text-sm font-medium text-slate-800">关于「{query}」，你想找真实英文文章，还是让我直接写一篇？</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDiscoverSubmit("discover")}
                    className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-sky-400 hover:bg-sky-50/40"
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <Globe className="h-4 w-4 text-sky-600" />
                      找真实英文文章 / 报道
                    </div>
                    <p className="mt-1 text-xs text-slate-500">联网检索真实来源与日期，保留出处并可生成适读版</p>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDiscoverSubmit("create")}
                    className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-sky-400 hover:bg-sky-50/40"
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <Sparkles className="h-4 w-4 text-sky-600" />
                      按这个兴趣写一篇
                    </div>
                    <p className="mt-1 text-xs text-slate-500">立即创作 250–350 词美式英语短文（标明 AI 创作）</p>
                  </button>
                </div>
              </div>
            )}

            {discovery.status === "unavailable" && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                <p className="font-semibold">{discovery.message || "本次没有联网检索，已保留你的问题。"}</p>
                <p className="mt-1 text-amber-800">
                  系统不会用模型编造假新闻或假链接。你可以先授权或配置检索服务，或者改为粘贴原文 / 主动选择 AI 创作。
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(discovery as DiscoverResponse & { consent_required?: boolean }).consent_required && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        await topicsApi.patchConsent({ scopes: ["search"] });
                        void handleDiscoverSubmit("discover");
                      }}
                      className="inline-flex min-h-[36px] items-center rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                      同意联网检索并继续
                    </button>
                  )}
                  {!(discovery as DiscoverResponse & { consent_required?: boolean }).consent_required &&
                    settings?.configured.gemini &&
                    !settings?.configured.search_ready && (
                      <button
                        type="button"
                        disabled={busy || enablingSearch}
                        onClick={async () => {
                          setEnablingSearch(true);
                          setError(null);
                          try {
                            await api.saveSettings({ search_provider: "gemini_search" });
                            await topicsApi.patchConsent({ scopes: ["search"] });
                            await handleDiscoverSubmit("discover");
                          } catch (err) {
                            setError(err instanceof Error ? err.message : "开启 Gemini 联网检索失败");
                          } finally {
                            setEnablingSearch(false);
                          }
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                      >
                        {enablingSearch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
                        一键用已配置的 Gemini 开启联网搜索并查找
                      </button>
                    )}
                  <button type="button" onClick={onGoSettings} className="studio-action text-sky-700">
                    <Settings className="h-3.5 w-3.5" />
                    去配置联网检索
                  </button>
                  <button type="button" onClick={() => handleDiscoverSubmit("discover")} className="studio-action">
                    <RefreshCw className="h-3.5 w-3.5" />
                    重试检索
                  </button>
                  <button type="button" onClick={() => setSubMode("paste")} className="studio-action">
                    粘贴原文
                  </button>
                  <button
                    type="button"
                    onClick={() => startCreatedTopic("topic", { input: query })}
                    className="studio-action"
                  >
                    改由 AI 按此主题创作（非新闻）
                  </button>
                </div>
              </div>
            )}

            {discovery.status === "empty" && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
                <p className="font-semibold text-slate-900">{discovery.message || "今天暂时没有找到符合条件的报道。"}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {discovery.window.filter !== "last_7d" && (
                    <button
                      type="button"
                      onClick={() => {
                        setTimeFilter("last_7d");
                        void handleDiscoverSubmit("discover", "last_7d");
                      }}
                      className="studio-action text-sky-700"
                    >
                      <Calendar className="h-3.5 w-3.5" />
                      扩到近一周试试
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setTimeFilter("any");
                      void handleDiscoverSubmit("discover", "any");
                    }}
                    className="studio-action"
                  >
                    不限时间再查
                  </button>
                  <button
                    type="button"
                    onClick={() => startCreatedTopic("topic", { input: query })}
                    className="studio-action"
                  >
                    主动改为 AI 创作一篇
                  </button>
                </div>
              </div>
            )}

            {discovery.status === "ready" && discovery.candidates.length > 0 && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    检索窗口：{discovery.window.filter}（{discovery.window.local_day} · {discovery.window.timezone}）
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={timeFilter}
                      onChange={(e) => {
                        const tf = e.target.value as typeof timeFilter;
                        setTimeFilter(tf);
                        void handleDiscoverSubmit("discover", tf);
                      }}
                      className="studio-input px-2 py-1 text-xs"
                    >
                      <option value="today_published">今日发布</option>
                      <option value="last_24h">近 24 小时</option>
                      <option value="last_7d">近一周</option>
                      <option value="any">不限时间</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDiscoverSubmit("discover", timeFilter, seenCandidateIds)}
                      className="studio-action"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      换一篇
                    </button>
                  </div>
                </div>
                {discovery.candidates.map((c, idx) => renderCandidateCard(c, idx === 0))}
              </div>
            )}
          </div>
        )}
      </article>

      {/* Bottom strip: Weekly summary + Recent topics */}
      <div className="mx-auto grid max-w-[780px] grid-cols-1 gap-4 sm:grid-cols-2">
        {/* Recent Topics */}
        <div className="studio-card p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
              <BookOpen className="h-4 w-4 text-sky-600" />
              最近主题
            </h3>
            <button type="button" onClick={() => onGoLibrary("topics")} className="text-xs font-medium text-sky-700 hover:underline">
              查看全部 →
            </button>
          </div>
          {recentUnits.length === 0 ? (
            <p className="text-xs leading-relaxed text-slate-500">
              还没有主题记录。从上面说一句想读的内容开始你的第一个主题吧。
            </p>
          ) : (
            <ul className="space-y-2">
              {recentUnits.slice(0, 4).map((u) => (
                <li key={u.id}>
                  <button
                    type="button"
                    onClick={() => onOpenUnit(u.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs hover:bg-slate-50"
                  >
                    <span className="truncate font-medium text-slate-800">{u.title}</span>
                    <span className="shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                      {STAGE_LABEL[u.stage] || u.stage}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Weekly Summary Card */}
        <div className="studio-card p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
              <TrendingUp className="h-4 w-4 text-emerald-600" />
              近 7 天学习进展
            </h3>
            <button type="button" onClick={() => onGoLibrary("weekly")} className="text-xs font-medium text-sky-700 hover:underline">
              完整周报 →
            </button>
          </div>
          {weeklySummary ? (
            <div className="space-y-2 text-xs text-slate-600">
              <div className="flex flex-wrap gap-3">
                <span>
                  本周主题 <strong className="text-slate-900">{weeklySummary.counts.units_this_week}</strong>
                </span>
                <span>
                  独立复用 <strong className="text-emerald-700">{weeklySummary.counts.reused_this_week}</strong>
                </span>
                <span>
                  28 天跨主题 <strong className="text-sky-700">{weeklySummary.counts.cross_topic_reused_28d}</strong>
                </span>
              </div>
              <p className="leading-relaxed text-slate-600">
                下次建议：<strong className="text-slate-800">{weeklySummary.next_recommendation.skill_label}</strong>
                {" — "}
                {weeklySummary.next_recommendation.reason_zh}
              </p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSkill(weeklySummary.next_recommendation.skill)}
                  className="text-xs font-medium text-sky-700 hover:underline"
                >
                  套用此目标
                </button>
                <button
                  type="button"
                  onClick={() => onGoLibrary("expressions")}
                  className="text-xs text-slate-500 hover:text-slate-800 hover:underline"
                >
                  打开个人表达库
                </button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              {settings?.configured.search_ready ? "联网搜索已就绪。" : "可按兴趣创作，或在设置页开启联网检索。"}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
