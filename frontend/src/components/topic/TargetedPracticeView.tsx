import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  AudioWaveform,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Eye,
  EyeOff,
  Lightbulb,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Sparkles,
  Volume2,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import type {
  DrillVariant,
  PracticeStage1Feedback,
  PracticeStage1Item,
  PracticeStage2Item,
  TargetedPracticeData,
  TopicUnit,
  WordDiffOp,
} from "../../types/topics";

interface TargetedPracticeViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  mode?: "practice" | "evening";
  hideTopBar?: boolean;
  onModeChange?: (mode: "practice" | "evening") => void;
  usedArticleVocabs: { id: string; word: string; zh: string }[];
  masteredVocabIds: Record<string, boolean>;
  onMarkVocabKnown: (vocabId: string) => void;
  onUnitUpdated: (u: TopicUnit) => void;
  onBackToChat: () => void;
  onFinishSession: () => void;
  finishing: boolean;
  onLaunchStudioDrill: (sourceId: string, variant: DrillVariant) => Promise<void>;
  onError: (err: unknown, retry?: () => Promise<void> | void) => void;
}

type PracticeTab = "stage1" | "stage2" | "evening";

function renderDiff(ops: WordDiffOp[]) {
  return ops.map((op, i) => {
    const needsSpaceBefore = i > 0 && !/^[,.;:!?)\]}]/.test(op.text);
    const space = needsSpaceBefore ? " " : "";
    if (op.op === "del") {
      return (
        <React.Fragment key={i}>
          {space}
          <del className="text-[#9d3340] line-through decoration-1">{op.text}</del>
        </React.Fragment>
      );
    }
    if (op.op === "ins") {
      return (
        <React.Fragment key={i}>
          {space}
          <ins className="rounded bg-[#deecff] px-1 text-[#194e9f] no-underline">{op.text}</ins>
        </React.Fragment>
      );
    }
    return (
      <React.Fragment key={i}>
        {space}
        <span>{op.text}</span>
      </React.Fragment>
    );
  });
}

function joinDisplayTokens(tokens: string[]): string {
  let out = "";
  for (const tok of tokens) {
    if (!out) out = tok;
    else if (/^[,.;:!?)\]}]$/.test(tok)) out += tok;
    else if (out.endsWith("(") || out.endsWith("[") || out.endsWith("{") || out.endsWith("“")) out += tok;
    else out += " " + tok;
  }
  return out;
}

function renderStage1Prompt(item: PracticeStage1Item, revealed: boolean) {
  // 'spot': hidden error! NEVER highlight before submission; after submission, highlight the EXACT diffed wrong span (never naive indexOf!)
  if (item.kind === "spot") {
    if (!revealed) {
      return item.prompt_en;
    }
    if (item.prompt_diff && item.prompt_diff.length > 0) {
      const promptOps = item.prompt_diff.filter((op) => op.op !== "ins");
      return promptOps.map((op, i) => {
        const needsSpaceBefore = i > 0 && !/^[,.;:!?)\]}]/.test(op.text);
        const space = needsSpaceBefore ? " " : "";
        if (op.op === "del") {
          return (
            <React.Fragment key={i}>
              {space}
              <span className="inline-block rounded-lg bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-800 line-through decoration-rose-500 decoration-2">
                {op.text}
              </span>
            </React.Fragment>
          );
        }
        return (
          <React.Fragment key={i}>
            {space}
            <span>{op.text}</span>
          </React.Fragment>
        );
      });
    }
    // Exact prefix/suffix token diff against full_sentence (handles duplicate words like "I want to exchange this card [to] cash.")
    if (item.full_sentence) {
      const tokRe = /[A-Za-z0-9'’-]+|[^\sA-Za-z0-9'’-]+/g;
      const a = item.prompt_en.match(tokRe) || [];
      const b = item.full_sentence.match(tokRe) || [];
      let start = 0;
      while (start < a.length && start < b.length && a[start].toLowerCase() === b[start].toLowerCase()) {
        start++;
      }
      let endA = a.length - 1;
      let endB = b.length - 1;
      while (endA >= start && endB >= start && a[endA].toLowerCase() === b[endB].toLowerCase()) {
        endA--;
        endB--;
      }
      if (start <= endA) {
        const prefix = joinDisplayTokens(a.slice(0, start));
        const wrongPart = joinDisplayTokens(a.slice(start, endA + 1));
        const suffix = joinDisplayTokens(a.slice(endA + 1));
        const suffixNeedsSpace = suffix && !/^[,.;:!?)\]}]/.test(suffix);
        return (
          <>
            {prefix}
            {prefix ? " " : ""}
            <span className="inline-block rounded-lg bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-800 line-through decoration-rose-500 decoration-2">
              {wrongPart}
            </span>
            {suffixNeedsSpace ? " " : ""}
            {suffix}
          </>
        );
      }
    }
    return item.prompt_en;
  }
  if (item.kind === "fix") {
    const parts = item.prompt_en.split(/(\[[^\]]+\])/g);
    return parts.map((part, idx) => {
      if (part.startsWith("[") && part.endsWith("]")) {
        return (
          <span
            key={idx}
            className="mx-0.5 inline-block rounded-lg bg-rose-100 px-2 py-0.5 font-semibold text-rose-800 line-through decoration-rose-500 decoration-2"
          >
            {part.slice(1, -1)}
          </span>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  }
  const parts = item.prompt_en.split(/(_{2,})/g);
  return parts.map((part, idx) => {
    if (/^_{2,}$/.test(part)) {
      return (
        <span
          key={idx}
          className="mx-1 inline-block min-w-[84px] border-b-2 border-sky-500 px-2 text-center font-semibold text-sky-700"
        >
          {item.passed ? item.answer : "______"}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderHighlightedSentence(en: string, highlight?: string) {
  if (!highlight) return en;
  const idx = en.toLowerCase().indexOf(highlight.toLowerCase());
  if (idx < 0) return en;
  const before = en.slice(0, idx);
  const match = en.slice(idx, idx + highlight.length);
  const after = en.slice(idx + highlight.length);
  return (
    <>
      {before}
      <mark className="rounded-md bg-sky-100 px-1.5 py-0.5 font-semibold text-sky-900">{match}</mark>
      {after}
    </>
  );
}

export const TargetedPracticeView: React.FC<TargetedPracticeViewProps> = ({
  unit,
  audioFocus,
  mode,
  hideTopBar = false,
  onModeChange,
  usedArticleVocabs,
  masteredVocabIds,
  onMarkVocabKnown,
  onUnitUpdated,
  onBackToChat,
  onFinishSession,
  finishing,
  onLaunchStudioDrill,
  onError,
}) => {
  const practice: TargetedPracticeData | null = unit.snapshot.practice || null;
  const targets = practice?.targets || [];
  const stage1Items = practice?.stage1_items || [];
  const stage2Items = practice?.stage2_items || [];
  const eveningScript = practice?.evening_script || null;

  const [tab, setTab] = useState<PracticeTab>(() => {
    if (mode === "evening") return "evening";
    if (mode === "practice") return "stage1";
    const h = new Date().getHours();
    if (eveningScript && (h >= 18 || h < 6)) return "evening";
    return "stage1";
  });

  // Anti-spoiler: targets notes drawer collapsed by default during active drills!
  const [showTargetNotes, setShowTargetNotes] = useState(false);

  const [loadingInit, setLoadingInit] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingEvening, setLoadingEvening] = useState(false);
  const [drillingStudio, setDrillingStudio] = useState(false);

  // Stage 1 state
  const [s1Idx, setS1Idx] = useState(() => {
    const firstOpen = stage1Items.findIndex((x) => !x.passed);
    return firstOpen >= 0 ? firstOpen : 0;
  });
  const [s1Input, setS1Input] = useState("");
  const [s1Checking, setS1Checking] = useState(false);
  const [s1ShowHint, setS1ShowHint] = useState(false);
  const [s1LastFeedback, setS1LastFeedback] = useState<PracticeStage1Feedback | null>(null);
  const s1InputRef = useRef<HTMLInputElement | null>(null);

  // Stage 2 state (blind direct Chinese -> simple English, NO target spoiler!)
  const [s2Idx, setS2Idx] = useState(() => {
    const firstOpen = stage2Items.findIndex((x) => !x.passed);
    return firstOpen >= 0 ? firstOpen : 0;
  });
  const [s2Input, setS2Input] = useState("");
  const [s2Checking, setS2Checking] = useState(false);
  const [s2ShowTarget, setS2ShowTarget] = useState(false);
  const [s2ShowModel, setS2ShowModel] = useState(false);
  const [composing, setComposing] = useState(false);

  // Stage 3 (Evening script) state
  const [blindMode, setBlindMode] = useState(false);
  const [peekIds, setPeekIds] = useState<Record<string, boolean>>({});

  const initAttemptedRef = useRef<string | null>(null);

  const targetById = useMemo(() => {
    const m: Record<string, (typeof targets)[number]> = {};
    for (const t of targets) m[t.id] = t;
    return m;
  }, [targets]);

  const triggerStartPractice = async (force = false) => {
    if (loadingInit) return;
    setLoadingInit(true);
    try {
      const res = await topicsApi.startPractice(unit.id, force);
      onUnitUpdated(res.unit);
      setS1Idx(0);
      setS2Idx(0);
      setS1Input("");
      setS1ShowHint(false);
      setS1LastFeedback(null);
      setS2Input("");
      setS2ShowTarget(false);
      setS2ShowModel(false);
    } catch (err) {
      onError(err, () => void triggerStartPractice(force));
    } finally {
      setLoadingInit(false);
    }
  };

  // Auto-generate (or auto-upgrade legacy v1 untouched pack to v2 blind interleaved pack)
  useEffect(() => {
    const isLegacyV1 = Boolean(practice && (practice.schema_v ?? 1) < 2);
    const hasProgress =
      stage1Items.some((x) => x.passed) || stage2Items.some((x) => x.passed) || Boolean(eveningScript);
    if (practice && targets.length > 0 && !(isLegacyV1 && !hasProgress)) return;
    const guardKey = `${unit.id}:${isLegacyV1 ? "upgrade_v2" : "init"}`;
    if (initAttemptedRef.current === guardKey) return;
    initAttemptedRef.current = guardKey;
    void triggerStartPractice(isLegacyV1);
  }, [unit.id, practice?.schema_v, targets.length]);

  const curS1: PracticeStage1Item | null = stage1Items[s1Idx] || stage1Items[0] || null;
  useEffect(() => {
    if (!curS1) return;
    setS1Input(curS1.user_input || (curS1.passed ? curS1.answer : ""));
    setS1LastFeedback(curS1.feedback || null);
    setS1ShowHint(false);
    window.setTimeout(() => s1InputRef.current?.focus(), 40);
  }, [curS1?.id]);

  const curS2: PracticeStage2Item | null = stage2Items[s2Idx] || stage2Items[0] || null;
  useEffect(() => {
    if (!curS2) return;
    setS2Input(curS2.user_input || "");
    setS2ShowTarget(false);
    setS2ShowModel(false);
  }, [curS2?.id]);

  const s1PassedCount = stage1Items.filter((x) => x.passed).length;
  const s2PassedCount = stage2Items.filter((x) => x.passed).length;

  const handleCheckStage1 = async () => {
    if (!curS1 || !s1Input.trim() || s1Checking) return;
    setS1Checking(true);
    try {
      const res = await topicsApi.checkPracticeItem(unit.id, {
        stage: "stage1",
        item_id: curS1.id,
        answer: s1Input.trim(),
      });
      onUnitUpdated(res.unit);
      const fb = res.feedback as PracticeStage1Feedback;
      setS1LastFeedback({
        passed: res.passed,
        feedback_zh: fb.feedback_zh,
        corrected_sentence: fb.corrected_sentence,
        diff: fb.diff,
      });
      if (!res.passed) {
        // Keep the user's input right in the box so they can see their mistake & edit it directly!
        window.setTimeout(() => s1InputRef.current?.focus(), 40);
      }
    } catch (err) {
      onError(err);
    } finally {
      setS1Checking(false);
    }
  };

  const handleMoreItems = async (stage: "stage1" | "stage2", targetId?: string) => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const prevLen = stage === "stage1" ? stage1Items.length : stage2Items.length;
      const res = await topicsApi.generateMorePractice(unit.id, {
        stage,
        target_id: targetId,
        count: stage === "stage1" ? (targetId ? 3 : 5) : 3,
      });
      onUnitUpdated(res.unit);
      if (stage === "stage1") {
        setS1Idx(prevLen);
        setTab("stage1");
      } else {
        setS2Idx(prevLen);
        setTab("stage2");
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleCheckStage2 = async () => {
    if (!curS2 || !s2Input.trim() || s2Checking) return;
    setS2Checking(true);
    try {
      const res = await topicsApi.checkPracticeItem(unit.id, {
        stage: "stage2",
        item_id: curS2.id,
        answer: s2Input.trim(),
      });
      onUnitUpdated(res.unit);
    } catch (err) {
      onError(err);
    } finally {
      setS2Checking(false);
    }
  };

  const handleOpenOrGenerateEvening = async (force = false) => {
    setTab("evening");
    onModeChange?.("evening");
    if (eveningScript && !force) return;
    if (loadingEvening) return;
    setLoadingEvening(true);
    try {
      if (!practice || targets.length === 0) {
        const stRes = await topicsApi.startPractice(unit.id, false);
        onUnitUpdated(stRes.unit);
      }
      const res = await topicsApi.generateEveningScript(unit.id, force);
      onUnitUpdated(res.unit);
      setBlindMode(false);
      setPeekIds({});
    } catch (err) {
      onError(err, () => void handleOpenOrGenerateEvening(force));
    } finally {
      setLoadingEvening(false);
    }
  };

  useEffect(() => {
    if (mode === "evening") {
      if (tab !== "evening") setTab("evening");
      if (!eveningScript && !loadingEvening && !loadingInit && practice && targets.length > 0) {
        void handleOpenOrGenerateEvening(false);
      }
    } else if (mode === "practice" && tab === "evening") {
      setTab("stage1");
    }
  }, [mode, practice?.targets?.length, eveningScript]);

  const playEveningAudio = (sourceId: string, fallbackText: string) => {
    const key = `evening:${sourceId}`;
    if (unit.capabilities?.tts_ready && fallbackText.length <= 300) {
      void audioFocus.playAsync(
        key,
        async () => {
          try {
            const res = await topicsApi.synthesizeSpeech(unit.id, {
              source_id: sourceId,
              variant: "evening_script",
              voice: unit.capabilities?.default_voice,
            });
            return res.audio_url;
          } catch {
            return null;
          }
        },
        { browserFallbackText: fallbackText }
      );
    } else {
      audioFocus.speakBrowser(key, fallbackText);
    }
  };

  const handleLaunchEveningStudio = async (sourceId: string) => {
    if (drillingStudio) return;
    setDrillingStudio(true);
    try {
      await onLaunchStudioDrill(sourceId, "evening_script");
    } catch (err) {
      onError(err);
    } finally {
      setDrillingStudio(false);
    }
  };

  return (
    <div className="mx-auto max-w-[780px] pb-16">
      {!hideTopBar && (
        <div className="mb-4 flex items-center justify-between gap-2 text-xs text-slate-500">
          <button
            type="button"
            onClick={onBackToChat}
            className="inline-flex min-h-[36px] items-center gap-1 font-medium text-slate-700 hover:text-sky-700"
          >
            <ChevronLeft className="h-4 w-4" />
            回看对话
          </button>
          <span className="truncate font-medium text-slate-700">错点循序巩固</span>
          <button
            type="button"
            disabled={finishing}
            onClick={onFinishSession}
            className="min-h-[36px] font-semibold text-sky-700 hover:text-sky-900 disabled:opacity-50"
          >
            {finishing ? "保存中…" : "完成今日练习"}
          </button>
        </div>
      )}

      {/* Sub-step switcher inside ③ 错点巩固 */}
      {(!hideTopBar || tab !== "evening") && (
        <div
          className={`mb-5 grid gap-2 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xs ${
            hideTopBar ? "grid-cols-2" : "grid-cols-3"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setTab("stage1");
              onModeChange?.("practice");
            }}
            className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition ${
              tab === "stage1" ? "bg-sky-600 text-white shadow-xs" : "text-slate-600 hover:bg-slate-50"
            }`}
          >
            <span>3A 盲测快练（盲填 / 找茬）</span>
            {stage1Items.length > 0 && (
              <span className={`text-[10px] ${tab === "stage1" ? "text-sky-100" : "text-slate-400"}`}>
                {s1PassedCount}/{stage1Items.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("stage2");
              onModeChange?.("practice");
            }}
            className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition ${
              tab === "stage2" ? "bg-sky-600 text-white shadow-xs" : "text-slate-600 hover:bg-slate-50"
            }`}
          >
            <span>3B 大白话盲译造句</span>
            {stage2Items.length > 0 && (
              <span className={`text-[10px] ${tab === "stage2" ? "text-sky-100" : "text-slate-400"}`}>
                {s2PassedCount}/{stage2Items.length}
              </span>
            )}
          </button>
          {!hideTopBar && (
            <button
              type="button"
              onClick={() => void handleOpenOrGenerateEvening(false)}
              className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition ${
                tab === "evening" ? "bg-sky-600 text-white shadow-xs" : "text-slate-600 hover:bg-slate-50"
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              <span>晚间口语短文</span>
            </button>
          )}
        </div>
      )}

      {/* Article unknown words reused in chat */}
      {usedArticleVocabs.length > 0 && (
        <div className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
            <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
            学以致用：刚才对话里用出了 {usedArticleVocabs.length} 个本文生词
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {usedArticleVocabs.map((uv) => {
              const done = Boolean(masteredVocabIds[uv.id]);
              return (
                <div
                  key={uv.id}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-xs ring-1 ring-emerald-200"
                >
                  <span lang="en" className="font-semibold text-slate-900">
                    {uv.word}
                  </span>
                  {done ? (
                    <span className="text-[11px] font-medium text-emerald-700">✓ 已认识</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onMarkVocabKnown(uv.id)}
                      className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-700"
                    >
                      标为已认识
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Initial loading state */}
      {loadingInit && (
        <div className="studio-card flex flex-col items-center justify-center gap-3 py-14 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-sky-600" />
          <div className="text-sm font-medium text-slate-700">正在全面扫描你刚才对话里的全部错点与搭配…</div>
          <p className="text-xs text-slate-400">正在生成混排盲测题（盲填 + 不标线找茬）与极简大白话造句题</p>
        </div>
      )}

      {/* Empty / retry fallback */}
      {!loadingInit && (!practice || targets.length === 0) && (
        <div className="studio-card p-6 text-center">
          <p className="text-sm text-slate-700">暂时还没拿到本轮针对性训练题。</p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => void triggerStartPractice(true)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              <RefreshCw className="h-4 w-4" />
              生成错点巩固题
            </button>
            <button type="button" onClick={onBackToChat} className="studio-action min-h-[42px]">
              返回对话
            </button>
          </div>
        </div>
      )}

      {/* Main practice content */}
      {!loadingInit && practice && targets.length > 0 && (
        <>
          {/* Collapsible Anti-Spoiler Target Notes Bar */}
          <div className="mb-4 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowTargetNotes((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-sky-700"
              >
                {showTargetNotes ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
                <span>
                  本轮共提炼出 {targets.length} 个真实错点（做题时默认收起防剧透 ·{" "}
                  {showTargetNotes ? "收起笔记" : "点此展开笔记"}）
                </span>
              </button>
              <button
                type="button"
                disabled={loadingInit}
                onClick={() => void triggerStartPractice(true)}
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-sky-700"
                title="重新全面扫描对话错点并生成新题"
              >
                <RefreshCw className="h-3 w-3" />
                重新提炼
              </button>
            </div>

            {showTargetNotes && (
              <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
                {targets.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl bg-slate-50/90 px-3 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {t.wrong_example && (
                        <>
                          <span lang="en" className="text-rose-700 line-through">
                            {t.wrong_example}
                          </span>
                          <span className="text-slate-400">→</span>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => audioFocus.speakBrowser(`tgt:${t.id}`, t.correct_form.replace(/\.\.\./g, ""))}
                        className="inline-flex items-center gap-1 font-semibold text-sky-800 hover:underline"
                        title="听读法"
                      >
                        <span lang="en">{t.correct_form}</span>
                        <Volume2 className="h-3 w-3 text-slate-400" />
                      </button>
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={() => void handleMoreItems("stage1", t.id)}
                        className="ml-auto rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-sky-700 ring-1 ring-sky-200/80 hover:bg-sky-50"
                      >
                        +3 专练
                      </button>
                    </div>
                    {t.rule_zh && <div className="mt-1 text-[11px] text-slate-500">{t.rule_zh}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ==================== STAGE 3A: 混排盲测快练（盲填语块 + 不标线找茬） ==================== */}
          {tab === "stage1" && curS1 && (
            <section className="studio-card p-6 sm:p-7">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      curS1.kind === "spot"
                        ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80"
                        : "bg-sky-50 text-sky-700 ring-1 ring-sky-200/80"
                    }`}
                  >
                    {curS1.kind === "spot"
                      ? "找茬改错（无标线）"
                      : curS1.kind === "fix"
                      ? "改错快练"
                      : "盲填语块"}{" "}
                    · 第 {s1Idx + 1} / {stage1Items.length} 题
                  </span>
                  {curS1.kind === "spot" && !s1LastFeedback && (
                    <span className="text-[11px] text-slate-400">句中暗藏 1 处中式/语法错，自己揪出来</span>
                  )}
                </div>

                {/* Clickable question progress dots */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {stage1Items.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => setS1Idx(i)}
                      className={`h-2.5 w-2.5 rounded-full transition ${
                        i === s1Idx
                          ? "scale-125 bg-sky-600"
                          : it.passed
                          ? "bg-emerald-500"
                          : "bg-slate-200 hover:bg-slate-300"
                      }`}
                      title={`第 ${i + 1} 题`}
                    />
                  ))}
                </div>
              </div>

              {curS1.scene_zh && (
                <div className="rounded-xl bg-[#f4f6f9] px-4 py-2.5 text-sm font-medium text-slate-700">
                  意思：{curS1.scene_zh}
                </div>
              )}

              <p lang="en" className="mt-4 text-xl font-medium leading-relaxed text-slate-900">
                {renderStage1Prompt(curS1, Boolean(s1LastFeedback))}
              </p>

              {/* On-demand hint only (no spoiler by default!) */}
              {curS1.hint_zh && !s1LastFeedback && (
                <div className="mt-2">
                  {s1ShowHint ? (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
                      <Lightbulb className="h-3.5 w-3.5 text-amber-600" />
                      提示：{curS1.hint_zh}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setS1ShowHint(true)}
                      className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-sky-700"
                    >
                      <Lightbulb className="h-3.5 w-3.5" />
                      想不起来？偷看一点提示
                    </button>
                  )}
                </div>
              )}

              {/* Answer input */}
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <input
                  ref={s1InputRef}
                  type="text"
                  value={s1Input}
                  onChange={(e) => setS1Input(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !composing) {
                      e.preventDefault();
                      if (s1LastFeedback?.passed && s1Input.trim() === (curS1.user_input || curS1.answer).trim()) {
                        if (s1Idx < stage1Items.length - 1) setS1Idx(s1Idx + 1);
                        else setTab("stage2");
                      } else {
                        void handleCheckStage1();
                      }
                    }
                  }}
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  placeholder={
                    curS1.kind === "spot"
                      ? "输入改对后的词（如 for / for sale），或直接敲整句（AI 会逐字分析）…"
                      : "凭印象填入空缺的英文（回车由 AI 实时分析你的写法）…"
                  }
                  className="studio-input min-w-[220px] flex-1 px-4 py-2.5 text-base"
                  autoComplete="off"
                />
                <button
                  type="button"
                  disabled={s1Checking || !s1Input.trim()}
                  onClick={() => void handleCheckStage1()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {s1Checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  {s1Checking ? "分析中…" : "核对"}
                </button>
              </div>

              {/* Instant AI diagnosis of the learner's ACTUAL input */}
              {s1LastFeedback && (
                <div
                  className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
                    s1LastFeedback.passed
                      ? "border-emerald-200 bg-emerald-50/80 text-emerald-900"
                      : "border-rose-200 bg-rose-50/80 text-rose-900"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-medium leading-relaxed">
                      {s1LastFeedback.passed ? "✓ " : "✗ "}
                      {s1LastFeedback.feedback_zh}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        audioFocus.speakBrowser(
                          `s1:${curS1.id}`,
                          s1LastFeedback.corrected_sentence || curS1.full_sentence
                        )
                      }
                      className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      听整句
                    </button>
                  </div>
                  {!s1LastFeedback.passed && s1LastFeedback.diff && s1LastFeedback.diff.length > 0 && (
                    <div lang="en" className="mt-2 rounded-lg bg-white/80 px-3 py-2 text-sm leading-relaxed text-slate-800">
                      {renderDiff(s1LastFeedback.diff)}
                    </div>
                  )}
                  <div lang="en" className="mt-1.5 text-sm font-semibold text-slate-800">
                    {s1LastFeedback.corrected_sentence || curS1.full_sentence}
                  </div>
                  {targetById[curS1.target_id] && (
                    <div className="mt-1.5 text-xs text-slate-500">
                      本题考点：<span lang="en" className="font-semibold text-sky-800">{targetById[curS1.target_id].correct_form}</span>
                      {targetById[curS1.target_id].rule_zh ? `（${targetById[curS1.target_id].rule_zh}）` : ""}
                    </div>
                  )}
                  {!s1LastFeedback.passed && (
                    <div className="mt-1 text-xs text-rose-700">
                      你可以直接在上方输入框改对再按回车，AI 会马上帮你重新核对。
                    </div>
                  )}
                </div>
              )}

              {/* Footer controls */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void handleMoreItems("stage1")}
                    className="studio-action min-h-[40px] px-3.5 text-xs"
                  >
                    {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                    再出 5 题混排
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {s1Idx < stage1Items.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setS1Idx(s1Idx + 1)}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700"
                    >
                      下一题
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setTab("stage2")}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700"
                    >
                      顺手了，去大白话造句
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  )}
                  {s1Idx < stage1Items.length - 1 && (
                    <button
                      type="button"
                      onClick={() => setTab("stage2")}
                      className="text-xs font-medium text-slate-500 hover:text-sky-700"
                    >
                      够了，去造句 →
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* ==================== STAGE 3B: 极简大白话盲译造句（无模糊故事、无生词、不剧透考点） ==================== */}
          {tab === "stage2" && curS2 && (
            <section className="studio-card p-6 sm:p-7">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-lg bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700">
                    大白话盲译 · 第 {s2Idx + 1} / {stage2Items.length} 句
                  </span>
                  <span className="text-[11px] text-slate-400">直接翻成简单英文，不提前剧透考点</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {stage2Items.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => setS2Idx(i)}
                      className={`h-2.5 w-2.5 rounded-full transition ${
                        i === s2Idx
                          ? "scale-125 bg-sky-600"
                          : it.passed
                          ? "bg-emerald-500"
                          : "bg-slate-200 hover:bg-slate-300"
                      }`}
                      title={`第 ${i + 1} 句`}
                    />
                  ))}
                </div>
              </div>

              <div className="rounded-2xl bg-[#f4f6f9] px-5 py-4">
                <div className="text-[11px] font-medium text-slate-500">用最简单的英文说出这句：</div>
                <p className="mt-1.5 text-xl font-bold leading-snug text-slate-900">
                  「{curS2.scene_zh}」
                </p>
              </div>

              {/* Only show super-simple helper words if backend provided any */}
              {curS2.helper_words && curS2.helper_words.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-slate-400">参考词：</span>
                  {curS2.helper_words.map((hw, i) => (
                    <button
                      key={`${curS2.id}-hw-${i}`}
                      type="button"
                      onClick={() => audioFocus.speakBrowser(`s2-hw:${hw.word}`, hw.word)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2.5 py-1 text-xs text-slate-700 ring-1 ring-slate-200/80 hover:bg-sky-50"
                      title="点一下听美式发音"
                    >
                      <span lang="en" className="font-semibold">
                        {hw.word}
                      </span>
                      {hw.zh && <span className="text-slate-400">{hw.zh}</span>}
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-4 space-y-2.5">
                <textarea
                  rows={2}
                  value={s2Input}
                  onChange={(e) => setS2Input(e.target.value)}
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !composing && s2Input.trim()) {
                      e.preventDefault();
                      void handleCheckStage2();
                    }
                  }}
                  placeholder="直接写出简单自然的英文短句（Enter 检查）…"
                  className="studio-input w-full px-4 py-3 text-base"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setS2ShowTarget((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-sky-700"
                    >
                      <Lightbulb className="h-3.5 w-3.5" />
                      {s2ShowTarget ? "收起考点提示" : "偷看考点搭配"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setS2ShowModel((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-sky-700"
                    >
                      {s2ShowModel ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      {s2ShowModel ? "收起参考句" : "看参考例句"}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={s2Checking || !s2Input.trim()}
                    onClick={() => void handleCheckStage2()}
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {s2Checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    {s2Checking ? "检查中…" : "检查这句"}
                  </button>
                </div>
              </div>

              {s2ShowTarget && (
                <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-sky-200/80 bg-sky-50/70 px-3.5 py-2 text-xs text-sky-900">
                  <div>
                    <span className="font-semibold">本题目标搭配：</span>
                    <span lang="en" className="font-bold">
                      {curS2.target_phrase}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => audioFocus.speakBrowser(`s2-tgt:${curS2.id}`, curS2.target_phrase.replace(/\.\.\./g, ""))}
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-sky-700 hover:underline"
                  >
                    <Volume2 className="h-3 w-3" />
                    听发音
                  </button>
                </div>
              )}

              {s2ShowModel && curS2.model_example && (
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950">
                  <div>
                    <span className="font-semibold">参考句：</span>
                    <span lang="en" className="font-medium">
                      {curS2.model_example}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => audioFocus.speakBrowser(`s2-mod:${curS2.id}`, curS2.model_example!)}
                    className="shrink-0 text-amber-800 hover:underline"
                  >
                    听读法
                  </button>
                </div>
              )}

              {/* Stage 2 AI Feedback */}
              {curS2.feedback && (
                <div
                  className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
                    curS2.feedback.passed
                      ? "border-emerald-200 bg-emerald-50/80 text-emerald-900"
                      : "border-amber-200 bg-amber-50/80 text-amber-950"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      {curS2.feedback.passed ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      ) : null}
                      <span>{curS2.feedback.passed ? "这句过关了！" : "差一点，微调一下就能过："}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        audioFocus.speakBrowser(`s2-fix:${curS2.id}`, curS2.feedback?.minimal_fix || curS2.user_input || "")
                      }
                      className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      听读法
                    </button>
                  </div>
                  {!curS2.feedback.passed && curS2.feedback.diff && curS2.feedback.diff.length > 0 && (
                    <div lang="en" className="mt-1.5 text-base leading-relaxed text-slate-900">
                      {renderDiff(curS2.feedback.diff)}
                    </div>
                  )}
                  <p className="mt-1.5 text-xs leading-relaxed opacity-90">{curS2.feedback.feedback_zh}</p>
                  <div className="mt-1.5 text-xs text-slate-500">
                    考点搭配：<span lang="en" className="font-semibold text-sky-800">{curS2.target_phrase}</span>
                  </div>
                </div>
              )}

              {/* Footer controls */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void handleMoreItems("stage2")}
                  className="studio-action min-h-[40px] px-3.5 text-xs"
                >
                  {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  再出 3 句
                </button>

                <div className="flex items-center gap-2">
                  {s2Idx < stage2Items.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => setS2Idx(s2Idx + 1)}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700"
                    >
                      下一句
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleOpenOrGenerateEvening(false)}
                    className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-5 text-sm font-semibold transition ${
                      s2Idx >= stage2Items.length - 1
                        ? "bg-sky-600 text-white hover:bg-sky-700"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    <Moon className="h-4 w-4" />
                    生成晚间口语短文
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* ==================== STAGE ④: 专属晚间口语短文 ==================== */}
          {tab === "evening" && (
            <section className="studio-card p-6 sm:p-8">
              {loadingEvening && (
                <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                  <Loader2 className="h-6 w-6 animate-spin text-sky-600" />
                  <div className="text-sm font-medium text-slate-700">
                    正在把今天练熟的高频搭配串成一段自然美式口语短文…
                  </div>
                </div>
              )}

              {!loadingEvening && !eveningScript && (
                <div className="py-8 text-center">
                  <p className="text-sm text-slate-600">
                    把你今天巩固的 {targets.length} 个核心搭配，串成一段轻松自然的美式口语短文，留着晚上张嘴练。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleOpenOrGenerateEvening(false)}
                    className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-6 text-sm font-semibold text-white hover:bg-sky-700"
                  >
                    <Sparkles className="h-4 w-4" />
                    立即生成我的晚间口语短文
                  </button>
                </div>
              )}

              {!loadingEvening && eveningScript && (
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700">
                        <Moon className="h-3.5 w-3.5" />
                        专属晚间口语练习文本
                      </div>
                      <h2 className="mt-1 text-lg font-bold text-slate-900">{eveningScript.title_zh}</h2>
                      {eveningScript.context_zh && (
                        <p className="mt-1 text-xs text-slate-500">{eveningScript.context_zh}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setBlindMode((v) => !v);
                          setPeekIds({});
                        }}
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition ${
                          blindMode
                            ? "bg-amber-100 text-amber-900 ring-1 ring-amber-300"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        {blindMode ? <BookOpen className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        {blindMode ? "显示原文" : "遮住原文 · 看着搭配说"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenOrGenerateEvening(true)}
                        className="studio-action min-h-[36px] px-2.5 text-xs"
                        title="换一个小故事串起这些搭配"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        换一段
                      </button>
                    </div>
                  </div>

                  {eveningScript.used_phrases && eveningScript.used_phrases.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-slate-400">已串入搭配：</span>
                      {eveningScript.used_phrases.map((ph, idx) => (
                        <span
                          key={idx}
                          lang="en"
                          className="rounded-lg bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 ring-1 ring-sky-200/70"
                        >
                          {ph}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl bg-[#f4f6f9] p-3">
                    <button
                      type="button"
                      onClick={() => playEveningAudio("evening_full", eveningScript.full_text)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white shadow-xs hover:bg-sky-700"
                    >
                      <Volume2 className="h-4 w-4" />
                      {audioFocus.playingKey === "evening:evening_full" ? "正在播放整段…" : "听整段美音示范"}
                    </button>
                    <button
                      type="button"
                      disabled={drillingStudio}
                      onClick={() => void handleLaunchEveningStudio("evening_full")}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white px-4 text-xs font-semibold text-slate-800 ring-1 ring-slate-200 hover:bg-sky-50 hover:text-sky-800 disabled:opacity-50"
                    >
                      {drillingStudio ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <AudioWaveform className="h-3.5 w-3.5 text-sky-600" />
                      )}
                      导入美音工作台 · 录音精修这段
                    </button>
                  </div>

                  <div className="mt-5 space-y-3">
                    {eveningScript.sentences.map((s, idx) => {
                      const revealed = !blindMode || Boolean(peekIds[s.id]);
                      return (
                        <div
                          key={s.id}
                          className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 transition hover:border-sky-200"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              {revealed ? (
                                <p lang="en" className="text-[17px] leading-relaxed text-slate-900">
                                  {renderHighlightedSentence(s.en, s.highlight)}
                                </p>
                              ) : (
                                <div className="space-y-1.5">
                                  <div className="text-sm font-medium text-slate-800">
                                    {idx + 1}. {s.zh}
                                  </div>
                                  {s.highlight && (
                                    <div className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-800 ring-1 ring-sky-200/80">
                                      搭配提示：<span lang="en">{s.highlight}</span>
                                    </div>
                                  )}
                                </div>
                              )}
                              {revealed && s.zh && <p className="mt-1 text-xs text-slate-500">{s.zh}</p>}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {blindMode && (
                                <button
                                  type="button"
                                  onClick={() => setPeekIds((prev) => ({ ...prev, [s.id]: !prev[s.id] }))}
                                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                                >
                                  {peekIds[s.id] ? "遮住" : "偷看"}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => playEveningAudio(s.id, s.en)}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-sky-50 hover:text-sky-700"
                                title="听这一句美音"
                              >
                                <Volume2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <span className="text-xs text-slate-400">
                      已自动保存：晚上打开今天这篇就能直接听、直接开口练。
                    </span>
                    <button
                      type="button"
                      disabled={finishing}
                      onClick={onFinishSession}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-600 px-6 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {finishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      今日收工
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
};
