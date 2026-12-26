import React, { useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Mic,
  Volume2,
  X,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import { WordDictionaryPopover } from "../WordDictionaryPopover";
import {
  SKILL_LABELS,
  type DrillVariant,
  type ReadingChunk,
  type ReadingLevel,
  type ReadingSentence,
  type TopicUnit,
} from "../../types/topics";

interface TopicReadingViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  onUnitUpdated: (u: TopicUnit) => void;
  onStartRehearsal?: () => void;
  onStartChat: () => void;
  onContinueNewUnitSameTopic?: () => void;
  onDrillExample: (chunk: ReadingChunk, variant: DrillVariant) => void;
  onFinishReadOnly: () => void;
  onBackHome: () => void;
  onGoSettings: () => void;
  onError: (err: unknown) => void;
}

const ORIGIN_LABEL: Record<string, string> = {
  authored: "AI 创作 · 虚构或主题短文",
  adapted: "根据来源改写 · 英文适读版",
  original: "原文",
};

export const TopicReadingView: React.FC<TopicReadingViewProps> = ({
  unit,
  audioFocus,
  onUnitUpdated,
  onStartRehearsal,
  onStartChat,
  onContinueNewUnitSameTopic,
  onDrillExample,
  onFinishReadOnly,
  onBackHome,
  onGoSettings,
  onError,
}) => {
  const reading = unit.snapshot.reading;
  const history = unit.snapshot.reading_history || [];
  const chunks = reading?.chunks || unit.snapshot.chunks || [];
  const savedItems = unit.snapshot.saved_items || [];
  const focusIds = unit.snapshot.focus_ids || [];

  const [selectedChunkId, setSelectedChunkId] = useState<string | null>(
    focusIds[0] || chunks[0]?.id || null
  );
  const [showAllChunks, setShowAllChunks] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [adjustingLevel, setAdjustingLevel] = useState(false);
  const [savingPref, setSavingPref] = useState(false);
  const [prefSavedNotice, setPrefSavedNotice] = useState(false);
  const [savingExprKey, setSavingExprKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Word dictionary lookup state (reusing existing V1 WordDictionaryPopover)
  const [lookupWord, setLookupWord] = useState<{
    word: string;
    context: string;
    sentenceId: string;
    anchorRect: DOMRect | null;
  } | null>(null);

  const sentenceRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const mobileDrawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileDrawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const isUnitDone = unit.stage === "done" || Boolean(unit.snapshot.chat.locked && unit.snapshot.chat.turns.length === 0);

  // F24 fix: Esc-to-close + focus management for mobile expression drawer
  React.useEffect(() => {
    if (!mobileDrawerOpen) return;
    mobileDrawerCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileDrawerOpen(false);
        window.setTimeout(() => mobileDrawerTriggerRef.current?.focus(), 0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileDrawerOpen]);

  const closeMobileDrawer = () => {
    setMobileDrawerOpen(false);
    window.setTimeout(() => mobileDrawerTriggerRef.current?.focus(), 0);
  };

  const visibleChunks = showAllChunks ? chunks.slice(0, 5) : chunks.slice(0, 3);
  const activeChunk = chunks.find((c) => c.id === selectedChunkId) || visibleChunks[0] || null;
  const activeChunkSourceSentence = React.useMemo(() => {
    if (!activeChunk?.source_ids?.length || !reading?.sentences) return null;
    return reading.sentences.find((s) => s.id === activeChunk.source_ids[0]) || null;
  }, [activeChunk, reading?.sentences]);

  // Group sentences into paragraphs
  const paragraphs = useMemo(() => {
    const map = new Map<number, ReadingSentence[]>();
    for (const s of reading?.sentences || []) {
      const list = map.get(s.paragraph) || [];
      list.push(s);
      map.set(s.paragraph, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [reading?.sentences]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2800);
  };

  const handleSelectChunk = (chunk: ReadingChunk, fromPassage = false) => {
    setSelectedChunkId(chunk.id);
    if (!fromPassage && chunk.source_ids?.length) {
      const el = sentenceRefs.current[chunk.source_ids[0]];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
    if (fromPassage && window.innerWidth < 1024) {
      setMobileDrawerOpen(true);
    }
  };

  const handleToggleFocus = async (chunkId: string) => {
    const exists = focusIds.includes(chunkId);
    const next = exists ? focusIds.filter((id) => id !== chunkId) : [...focusIds, chunkId].slice(-2);
    try {
      const updated = await topicsApi.patchReading(
        unit.id,
        { reading_version: reading?.version || 1, focus_ids: next },
        unit.revision
      );
      onUnitUpdated(updated);
      setSelectedChunkId(chunkId);
    } catch (err) {
      onError(err);
    }
  };

  const handleSwitchLevel = async (targetLevel: ReadingLevel, viewOriginal = false) => {
    setAdjustingLevel(true);
    try {
      const updated = await topicsApi.prepareReading(
        unit.id,
        { level: targetLevel, simplify: !viewOriginal, view_original: viewOriginal },
        unit.revision
      );
      onUnitUpdated(updated);
      const nextChunks = updated.snapshot.reading?.chunks || [];
      setSelectedChunkId(nextChunks[0]?.id || null);
      showNotice(viewOriginal ? "已切换到原文版本" : `已切换到 ${targetLevel} 适读版`);
    } catch (err) {
      onError(err);
    } finally {
      setAdjustingLevel(false);
    }
  };

  const handleSwitchHistoryVersion = async (ver: number) => {
    setAdjustingLevel(true);
    try {
      const updated = await topicsApi.prepareReading(
        unit.id,
        { reading_version: ver },
        unit.revision
      );
      onUnitUpdated(updated);
    } catch (err) {
      onError(err);
    } finally {
      setAdjustingLevel(false);
    }
  };

  const handleFeedback = async (fb: "easy" | "right" | "hard") => {
    if (!reading) return;
    try {
      const updated = await topicsApi.patchReading(
        unit.id,
        { reading_version: reading.version, feedback: fb },
        unit.revision
      );
      onUnitUpdated(updated);
      showNotice("已记录本篇难度体感（不会擅自修改全局默认难度）");
    } catch (err) {
      onError(err);
    }
  };

  const handleSaveDefaultLevel = async () => {
    if (!reading) return;
    setSavingPref(true);
    try {
      await topicsApi.patchPreferences({ default_level: reading.level });
      setPrefSavedNotice(true);
      window.setTimeout(() => setPrefSavedNotice(false), 2500);
    } catch (err) {
      onError(err);
    } finally {
      setSavingPref(false);
    }
  };

  const handleSaveExpression = async (
    sourceId: string,
    intent: "save" | "activate",
    opts?: { pattern?: string; meaning_zh?: string; kind?: "word" | "chunk" | "sentence"; context_sentence?: string }
  ) => {
    setSavingExprKey(`${sourceId}:${intent}`);
    try {
      const res = await topicsApi.saveExpression(unit.id, {
        source_id: sourceId,
        intent,
        ...opts,
      });
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
      if (res.backlog_warning) {
        showNotice("已加入重点复习队列（当前到期表达较多，建议先消化已有表达）");
      } else {
        showNotice(intent === "activate" ? "已加入跨主题重点复习队列" : "已收藏到个人资料库（不增加复习负担）");
      }
    } catch (err) {
      onError(err);
    } finally {
      setSavingExprKey(null);
    }
  };

  // F02 fix: browser speech fallback runs strictly inside useAudioFocus token guard!
  const handleListenSentence = (s: ReadingSentence) => {
    const key = `sent:${s.id}`;
    if (unit.capabilities?.tts_ready) {
      void audioFocus.playAsync(
        key,
        async () => {
          const res = await topicsApi.synthesizeSpeech(unit.id, {
            source_id: s.id,
            variant: "sentence",
            voice: unit.capabilities?.default_voice,
          });
          return res.audio_url;
        },
        { browserFallbackText: s.text }
      );
    } else {
      audioFocus.speakBrowser(key, s.text);
    }
  };

  const handleListenChunkExample = (ch: ReadingChunk) => {
    const key = `chunk:${ch.id}`;
    if (unit.capabilities?.tts_ready) {
      void audioFocus.playAsync(
        key,
        async () => {
          const res = await topicsApi.synthesizeSpeech(unit.id, {
            source_id: ch.id,
            variant: "example",
            voice: unit.capabilities?.default_voice,
          });
          return res.audio_url;
        },
        { browserFallbackText: ch.example }
      );
    } else {
      audioFocus.speakBrowser(key, ch.example);
    }
  };

  const renderSentenceInteractive = (s: ReadingSentence) => {
    // Check if any chunk highlights this sentence
    const matchedChunks = chunks.filter((c) => c.source_ids?.includes(s.id));
    const isSelectedSentence = activeChunk && activeChunk.source_ids?.includes(s.id);
    const isPlaying = audioFocus.playingKey === `sent:${s.id}`;

    // Render clickable words + highlight anchor phrase if verbatim
    const verbatimChunk = matchedChunks.find((c) => c.mode === "verbatim" && c.anchor_text && s.text.toLowerCase().includes(c.anchor_text.toLowerCase()));
    const tokens = s.text.split(/(\s+)/);

    return (
      <span
        key={s.id}
        ref={(el) => {
          sentenceRefs.current[s.id] = el;
        }}
        className={`group relative inline rounded px-0.5 transition ${
          isPlaying
            ? "bg-sky-100 text-sky-950"
            : isSelectedSentence
            ? "bg-[#deecff]/70"
            : matchedChunks.length > 0
            ? "border-b border-dashed border-sky-400"
            : ""
        }`}
      >
        {verbatimChunk ? (
          <button
            type="button"
            aria-pressed={activeChunk?.id === verbatimChunk.id}
            onClick={() => handleSelectChunk(verbatimChunk, true)}
            className={`inline border-0 bg-transparent p-0 text-left font-inherit ${
              activeChunk?.id === verbatimChunk.id
                ? "bg-[#deecff] text-[#124889] underline decoration-sky-600 decoration-2 underline-offset-4"
                : "text-[#124889] underline decoration-sky-400 decoration-dashed underline-offset-4 hover:bg-sky-50"
            }`}
          >
            {s.text}
          </button>
        ) : (
          tokens.map((tok, i) => {
            if (/^\s+$/.test(tok)) return <React.Fragment key={i}>{tok}</React.Fragment>;
            const clean = tok.replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, "");
            if (!clean) return <React.Fragment key={i}>{tok}</React.Fragment>;
            return (
              <span
                key={i}
                onClick={(e) => {
                  if (matchedChunks.length > 0 && e.altKey) {
                    handleSelectChunk(matchedChunks[0], true);
                    return;
                  }
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setLookupWord({ word: clean, context: s.text, sentenceId: s.id, anchorRect: rect });
                }}
                className="cursor-pointer rounded hover:bg-sky-100/80 hover:text-sky-900"
                title="点击查美音释义"
              >
                {tok}
              </span>
            );
          })
        )}{" "}
        {/* F05 fix: visible clickable anchor pill for adapted/linked chunks on touch & desktop (no Alt key required!) */}
        {!verbatimChunk && matchedChunks.length > 0 && (
          <button
            type="button"
            onClick={() => handleSelectChunk(matchedChunks[0], true)}
            className="mx-0.5 inline-flex min-h-[26px] items-center rounded-md bg-sky-50 px-1.5 py-0.5 font-sans text-[11px] font-medium text-sky-800 ring-1 ring-sky-200 hover:bg-sky-100"
            title="查看本句对应的口语表达"
          >
            表达
          </button>
        )}
        {/* F25 fix: stronger contrast + larger touch target on inline listen button */}
        <button
          type="button"
          onClick={() => handleListenSentence(s)}
          title="朗读本句"
          aria-label={`朗读第 ${s.id} 句`}
          className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full text-slate-600 transition hover:bg-sky-100 hover:text-sky-800"
        >
          <Volume2 className="h-3.5 w-3.5" />
        </button>{" "}
      </span>
    );
  };

  const renderAsideContent = () => {
    const cues = unit.snapshot.retell_cues || reading?.retell_cues || [];
    const pinnedTelling = chunks.find((c) => focusIds.includes(c.id) && c.track !== "asking") || chunks.find((c) => c.track !== "asking");
    const pinnedAsking = chunks.find((c) => focusIds.includes(c.id) && c.track === "asking") || chunks.find((c) => c.track === "asking");

    return (
    <div className="space-y-4">
      {(pinnedTelling || pinnedAsking) && (
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3 text-xs">
          <div className="font-semibold text-indigo-900">今日主练：1 讲 + 1 问骨架</div>
          <div className="mt-1.5 space-y-1">
            {pinnedTelling && (
              <div className="flex items-start gap-1.5">
                <span className="shrink-0 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">讲</span>
                <span lang="en" className="font-medium text-slate-800">{pinnedTelling.pattern}</span>
              </div>
            )}
            {pinnedAsking && (
              <div className="flex items-start gap-1.5">
                <span className="shrink-0 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">问</span>
                <span lang="en" className="font-medium text-slate-800">{pinnedAsking.pattern}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {cues.length > 0 && (
        <div className="rounded-xl border border-sky-100 bg-sky-50/50 p-3">
          <div className="text-[11px] font-semibold text-sky-800">脱稿复述关键词（Step 2 用）</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {cues.map((c, i) => (
              <span key={i} lang="en" className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-sky-200">
                {c}
              </span>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="text-xs font-semibold text-sky-700">
          值得学的 {chunks.length} 个表达 · {SKILL_LABELS[unit.skill]}
        </div>
        <h2 className="mt-0.5 text-base font-semibold text-slate-900">什么时候用得上？</h2>
        {reading?.reason_if_few && (
          <p className="mt-1 text-xs text-slate-500">{reading.reason_if_few}</p>
        )}
      </div>

      {chunks.length === 0 ? (
        <div className="rounded-xl bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
          {unit.capabilities?.llm_ready ? (
            <p>本篇暂未提取到可迁移表达，你可以直接带着自己的想法开始对话。</p>
          ) : (
            <div className="space-y-2">
              <p>原文已保存。配置文本模型后可自动提取场景化口语表达。</p>
              <button type="button" onClick={onGoSettings} className="studio-action text-sky-700">
                前往插件设置
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {visibleChunks.map((ch) => {
              const isSelected = activeChunk?.id === ch.id;
              const isFocused = focusIds.includes(ch.id);
              return (
                <button
                  key={ch.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleSelectChunk(ch, false)}
                  className={`block w-full rounded-xl border p-3 text-left transition ${
                    isSelected
                      ? "border-sky-500 bg-sky-50 text-sky-950"
                      : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-semibold leading-snug">
                      {isFocused ? "✓ " : ""}
                      {ch.pattern}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          ch.track === "asking"
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-sky-50 text-sky-700"
                        }`}
                      >
                        {ch.track === "asking" ? "发问骨架" : "讲述骨架"}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          ch.mode === "verbatim"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-violet-50 text-violet-700"
                        }`}
                      >
                        {ch.mode === "verbatim" ? "原文" : ch.mode === "generated" ? "场景配句" : "改写"}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-slate-500">{ch.meaning_zh || ch.intent_zh}</div>
                </button>
              );
            })}
          </div>

          {chunks.length > 3 && (
            <button
              type="button"
              onClick={() => setShowAllChunks((v) => !v)}
              className="flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline"
            >
              {showAllChunks ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              {showAllChunks ? "收起到 3 条" : `展开全部 ${chunks.length} 条表达`}
            </button>
          )}

          {activeChunk && (
            <section className="space-y-3 border-t border-slate-100 pt-3 text-xs leading-relaxed text-slate-700">
              {/* F05 fix: display actual source sentence text separately from spoken example */}
              {activeChunkSourceSentence && (
                <div className="rounded-lg bg-slate-50 px-2.5 py-2">
                  <div className="text-[11px] text-slate-500">
                    {activeChunk.mode === "verbatim" ? "本文原句" : "对应原文观点"}
                  </div>
                  <p lang="en" className="mt-0.5 text-xs text-slate-800">{activeChunkSourceSentence.text}</p>
                </div>
              )}

              <div>
                <div className="text-[11px] text-slate-500">
                  {activeChunk.mode === "verbatim" ? "完整口语例句" : "由原文改写的地道口语例句"}
                </div>
                <div className="mt-1 flex items-start justify-between gap-2">
                  <q className="block font-medium text-sky-900">{activeChunk.example}</q>
                  <button
                    type="button"
                    aria-label="听例句美音"
                    onClick={() => handleListenChunkExample(activeChunk)}
                    className="grid min-h-[34px] min-w-[34px] shrink-0 place-items-center rounded-lg text-sky-700 hover:bg-sky-100"
                    title="听例句美音"
                  >
                    <Volume2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {activeChunk.when_zh && (
                <div>
                  <strong className="text-slate-900">什么时候说：</strong>
                  {activeChunk.when_zh}
                </div>
              )}

              {activeChunk.why_zh && (
                <div className="text-slate-600">
                  <strong className="text-slate-800">为什么值得学：</strong>
                  {activeChunk.why_zh}
                </div>
              )}

              {activeChunk.transfer_example && (
                <div className="border-l-[3px] border-sky-300 pl-3">
                  <strong className="block text-[11px] text-sky-800">
                    换个场景 · {activeChunk.transfer_domain_zh || "日常生活"}
                  </strong>
                  <span lang="en" className="text-slate-800">{activeChunk.transfer_example}</span>
                </div>
              )}

              {activeChunk.avoid_zh && (
                <details className="text-slate-600">
                  <summary className="cursor-pointer font-medium text-sky-700">什么时候不适合用？</summary>
                  <p className="mt-1">{activeChunk.avoid_zh}</p>
                </details>
              )}

              {/* F05 fix: provide BOTH '收藏原句' (save without review burden) AND '加入重点复习' (activate)! */}
              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleToggleFocus(activeChunk.id)}
                  className={`studio-action min-h-[36px] text-xs ${
                    focusIds.includes(activeChunk.id) ? "bg-sky-50 text-sky-800" : ""
                  }`}
                >
                  <Check className="h-3.5 w-3.5" />
                  {focusIds.includes(activeChunk.id) ? "已带入对话" : "带入对话"}
                </button>
                {activeChunkSourceSentence && (
                  <button
                    type="button"
                    disabled={savingExprKey !== null}
                    onClick={() =>
                      handleSaveExpression(activeChunkSourceSentence.id, "save", {
                        pattern: activeChunkSourceSentence.text,
                        meaning_zh: activeChunk.meaning_zh || "收藏原句",
                        kind: "sentence",
                        context_sentence: activeChunkSourceSentence.text,
                      })
                    }
                    className="studio-action min-h-[36px] text-xs"
                  >
                    <Bookmark className="h-3.5 w-3.5" />
                    收藏原句
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingExprKey !== null}
                  onClick={() =>
                    handleSaveExpression(activeChunk.id, "activate", {
                      context_sentence: activeChunkSourceSentence?.text || activeChunk.example,
                    })
                  }
                  className="studio-action min-h-[36px] text-xs"
                >
                  {savedItems.some((x) => x.source_id === activeChunk.id && x.state === "active") ? (
                    <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Bookmark className="h-3.5 w-3.5" />
                  )}
                  加入重点复习
                </button>
                <button
                  type="button"
                  onClick={() => onDrillExample(activeChunk, "example")}
                  className="studio-action min-h-[36px] text-xs text-sky-700"
                >
                  <Mic className="h-3.5 w-3.5" />
                  直接练例句
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
    );
  };

  if (!reading) {
    return (
      <div className="studio-card mx-auto max-w-2xl p-6 text-center">
        <p className="text-sm text-slate-600">当前主题尚未生成正文。</p>
        <button
          type="button"
          onClick={() => handleSwitchLevel(unit.snapshot.source.level || "B1+")}
          disabled={adjustingLevel}
          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white"
        >
          {adjustingLevel && <Loader2 className="h-4 w-4 animate-spin" />}
          立即生成阅读内容
        </button>
      </div>
    );
  }

  const hasRawSource = Boolean(unit.snapshot.source.raw_text);

  return (
    <div className="mx-auto max-w-[1152px] pb-24 lg:pb-10">
      {notice && (
        <div role="status" className="studio-toast rounded-xl border border-sky-200 bg-white px-4 py-2 text-xs font-medium text-sky-800 shadow-lg">
          {notice}
        </div>
      )}

      {/* Top breadcrumb / trail */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <div className="flex items-center gap-2">
          <button type="button" onClick={onBackHome} className="font-medium text-sky-700 hover:underline">
            ← 主题主页
          </button>
          <span>/</span>
          <span className="font-medium text-slate-700">{unit.title}</span>
        </div>
        <button type="button" onClick={onFinishReadOnly} className="text-slate-500 hover:text-slate-800 hover:underline">
          今天只读到这里
        </button>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left: Reading Canvas */}
        <article className="studio-card p-5 sm:p-8 lg:p-9">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-sky-700">
              {ORIGIN_LABEL[reading.origin] || reading.origin} · {reading.level} · {reading.word_count} 词
            </span>

            {/* Difficulty & Version Switcher */}
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="studio-segments">
                {(["B1", "B1+", "B2"] as ReadingLevel[]).map((lv) => (
                  <button
                    key={lv}
                    type="button"
                    disabled={adjustingLevel}
                    aria-pressed={reading.origin !== "original" && reading.level === lv}
                    onClick={() => handleSwitchLevel(lv, false)}
                  >
                    {lv}
                  </button>
                ))}
                {hasRawSource && (
                  <button
                    type="button"
                    disabled={adjustingLevel}
                    aria-pressed={reading.origin === "original"}
                    onClick={() => handleSwitchLevel(reading.level, true)}
                  >
                    原版
                  </button>
                )}
              </div>
              {adjustingLevel && <Loader2 className="h-4 w-4 animate-spin text-sky-600" />}
            </div>
          </div>

          <h1 tabIndex={-1} className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[29px] sm:leading-tight">
            {reading.title_en || unit.title}
          </h1>

          {/* V1 Original Material Audio Clip Player (distinct from Azure sentence TTS) */}
          {unit.snapshot.source.ref_audio_url && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/60 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-sky-900">
                <Volume2 className="h-4 w-4 shrink-0 text-sky-700" />
                <span><strong>原声素材片段</strong>（先盲听 1 遍再看正文拆骨架）</span>
              </div>
              <button
                type="button"
                onClick={() => audioFocus.playUrl(`ref-clip:${unit.id}`, unit.snapshot.source.ref_audio_url!)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-700"
              >
                <Volume2 className="h-3.5 w-3.5" />
                {audioFocus.playingKey === `ref-clip:${unit.id}` ? "停止原声" : "听原声片段"}
              </button>
            </div>
          )}

          {/* F17 fix: only render source URL as link if public http(s):// */}
          {unit.snapshot.source.url && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{unit.snapshot.source.publisher || "原始来源"}</span>
              {unit.snapshot.source.date_note && <span>· {unit.snapshot.source.date_note}</span>}
              {/^https?:\/\//i.test(unit.snapshot.source.url) ? (
                <a
                  href={unit.snapshot.source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-sky-700 underline underline-offset-2"
                >
                  查看原文
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <span className="text-slate-500">{unit.snapshot.source.url}</span>
              )}
            </div>
          )}

          {/* Reading passage — Georgia serif, 19px / 1.75 */}
          <div
            lang="en"
            className="mt-6 space-y-4 text-[18px] leading-[1.75] text-[#23334a] sm:text-[19px]"
            style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}
          >
            {paragraphs.map(([pNum, sents]) => (
              <p key={pNum}>{sents.map((s) => renderSentenceInteractive(s))}</p>
            ))}
          </div>

          {reading.discussion && (
            <div className="mt-6 border-t border-slate-200 pt-4 text-sm text-slate-600">
              <strong className="text-slate-800">思考题：</strong>
              <span lang="en">{reading.discussion}</span>
            </div>
          )}

          {/* Reading comfort feedback & explicit save default level */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-2">
              <span>这篇读起来：</span>
              {([
                ["easy", "偏简单"],
                ["right", "刚好"],
                ["hard", "偏难"],
              ] as const).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={reading.feedback === val}
                  onClick={() => handleFeedback(val)}
                  className={`rounded-lg border px-2.5 py-1 transition ${
                    reading.feedback === val
                      ? "border-sky-300 bg-sky-50 font-medium text-sky-800"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {history.length > 1 && (
                <select
                  value={reading.version}
                  onChange={(e) => handleSwitchHistoryVersion(Number(e.target.value))}
                  aria-label="切换已生成版本"
                  className="studio-input px-2 py-1 text-xs"
                >
                  {history.map((h) => (
                    <option key={h.version} value={h.version}>
                      v{h.version} ({h.origin === "original" ? "原版" : h.level})
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={savingPref}
                onClick={handleSaveDefaultLevel}
                className="text-sky-700 hover:underline"
              >
                {prefSavedNotice ? "✓ 已设为默认难度" : `以后默认按 ${reading.level}`}
              </button>
            </div>
          </div>
        </article>

        {/* Right Aside (Desktop) — pinned primary CTA visible inside 1280×800 viewport */}
        <aside className="studio-card hidden lg:sticky lg:top-[72px] lg:flex lg:max-h-[calc(100vh-112px)] lg:flex-col">
          <div className="flex-1 overflow-y-auto p-5">
            {renderAsideContent()}
          </div>
          <div className="shrink-0 space-y-2 border-t border-slate-100 bg-white p-4">
            {!isUnitDone && onStartRehearsal && unit.snapshot.chat.turns.length === 0 ? (
              <>
                <button
                  type="button"
                  onClick={onStartRehearsal}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  Step 2 · 骨架快换与脱稿复述
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={onStartChat}
                  className="w-full py-1 text-center text-xs font-medium text-slate-500 hover:text-sky-700"
                >
                  跳过热身，直接进入 2 答 2 问对话 →
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={isUnitDone && onContinueNewUnitSameTopic ? onContinueNewUnitSameTopic : onStartChat}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  {isUnitDone ? "基于这篇另开对话" : unit.snapshot.chat.turns.length > 0 ? "继续对话" : "开始聊聊"}
                  <ArrowRight className="h-4 w-4" />
                </button>
                <p className="text-center text-[11px] text-slate-500">
                  {isUnitDone ? "旧记录只读保留，将新建关联对话" : "不选表达也能直接开聊 · 随时可停"}
                </p>
              </>
            )}
          </div>
        </aside>
      </div>

      {/* Mobile Bottom Sticky Bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t border-slate-200 bg-white/95 px-4 py-2.5 backdrop-blur lg:hidden" style={{ paddingBottom: "calc(10px + env(safe-area-inset-bottom))" }}>
        <button
          ref={mobileDrawerTriggerRef}
          type="button"
          onClick={() => setMobileDrawerOpen(true)}
          className="studio-action min-h-[44px] px-3.5 text-sm"
        >
          选表达 ({chunks.length})
        </button>
        <button
          type="button"
          onClick={
            isUnitDone && onContinueNewUnitSameTopic
              ? onContinueNewUnitSameTopic
              : !isUnitDone && onStartRehearsal && unit.snapshot.chat.turns.length === 0
              ? onStartRehearsal
              : onStartChat
          }
          className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white"
        >
          {isUnitDone
            ? "基于这篇另开对话"
            : unit.snapshot.chat.turns.length > 0
            ? "继续对话"
            : onStartRehearsal
            ? "短写与脱稿复述"
            : "开始聊聊"}
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>

      {/* Mobile Expression Drawer (F24 fix: modal dialog with Esc + focus management) */}
      {mobileDrawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="本文表达与用法"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeMobileDrawer();
          }}
          className="fixed inset-0 z-40 flex flex-col justify-end bg-slate-900/40 lg:hidden"
        >
          <div className="max-h-[82vh] overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">本文表达与用法</span>
              <button
                ref={mobileDrawerCloseRef}
                type="button"
                aria-label="关闭表达抽屉"
                onClick={closeMobileDrawer}
                className="grid min-h-[44px] min-w-[44px] place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {renderAsideContent()}
          </div>
        </div>
      )}

      {/* Reused V1 American English Dictionary Popover */}
      <WordDictionaryPopover
        target={
          lookupWord && lookupWord.anchorRect
            ? {
                word: lookupWord.word,
                context: lookupWord.context,
                anchorRect: lookupWord.anchorRect,
              }
            : null
        }
        onClose={() => setLookupWord(null)}
      />
    </div>
  );
};
