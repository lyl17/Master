import React, { useEffect, useRef, useState } from "react";
import {
  Play,
  Headphones,
  Sparkles,
  RefreshCw,
  Loader2,
  ChevronDown,
  ChevronUp,
  Volume2,
  Eye,
  EyeOff,
  Mic,
  Repeat,
  ChevronRight,
  Square,
  BookOpenCheck,
  Check,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DrillCompareResponse, GuideGroup, GuideWord, LetterMark, StudyGuide, VoiceCoachDemoResponse } from "../types";
import { splitIpaPrimaryStress, splitWordPrimaryStress, type StressSplit } from "../utils/syllableStress";
import { WordDictionaryPopover, type WordPopoverTarget } from "./WordDictionaryPopover";
import { AudioRecorder } from "./AudioRecorder";

type GuideDisplayMode = "full" | "stress_only" | "blind";
type IpaDisplayMode = "key" | "all" | "off";

const TRIVIAL_IPA_WORDS = new Set([
  "a", "an", "the", "to", "of", "in", "on", "at", "by", "as", "if", "or", "so",
  "up", "do", "go", "no", "be", "me", "my", "we", "he", "us", "am", "is", "it",
  "i", "its", "it's", "i'm", "i've", "you", "you're", "you've", "and", "but",
  "for", "not", "are", "was", "has", "had", "can", "get", "got", "one", "all",
  "out", "her", "his", "our", "she", "him", "who", "how", "why", "way", "day",
  "too", "now", "see", "new", "big", "old", "own", "man", "end", "put", "set",
  "that", "this", "they", "them", "with", "from", "have", "been", "will", "just",
  "when", "what", "some", "more", "than", "then", "into", "over", "also", "back",
  "only", "come", "make", "like", "time", "very", "your", "good", "well", "know",
  "take", "want", "need", "work", "mean", "even", "love", "job", "there's", "hey",
]);

interface StudyGuideCardProps {
  materialId?: number;
  guide: StudyGuide | null;
  loading: boolean;
  aiLoading: boolean;
  geminiReady: boolean;
  showIpa: boolean;
  onToggleIpa?: () => void;
  playheadSec?: number | null;
  activeGroupIdx?: number | null;
  onActiveGroupChange?: (idx: number | null) => void;
  onRefreshLocal: () => void;
  onGenerateAi: () => void;
  onPlayGroup: (g: GuideGroup) => void;
  onEchoGroup: (g: GuideGroup) => void;
  onPlayRange?: (startSec: number, endSec: number, key: string) => void;
  loopPlaying?: boolean;
  loopPhase?: "playing" | "echo_wait" | null;
  onStartLoop?: (
    ranges: { startSec: number; endSec: number }[],
    opts: { rate: number; pauseMode: "none" | "1s" | "echo" }
  ) => void;
  onStopLoop?: () => void;
  onUpdateLoopOpts?: (opts: { rate: number; pauseMode: "none" | "1s" | "echo" }) => void;
}

function normWord(w: string): string {
  return (w || "").toLowerCase().replace(/[^a-z']/g, "");
}

function findPhraseRange(
  phrase: string,
  words: GuideWord[]
): { start: number; end: number } | null {
  if (!phrase || !words.length) return null;
  const candidates = phrase
    .split(/[\/|,]/)
    .map((part) =>
      part
        .trim()
        .split(/\s+/)
        .map(normWord)
        .filter(Boolean)
    )
    .filter((toks) => toks.length > 0);

  const normList = words.map((w) => normWord(w.word));

  for (const toks of candidates) {
    const n = toks.length;
    for (let i = 0; i <= normList.length - n; i++) {
      let ok = true;
      for (let j = 0; j < n; j++) {
        if (normList[i + j] !== toks[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const slice = words.slice(i, i + n);
        const starts = slice.map((w) => w.start_sec).filter((v): v is number => typeof v === "number");
        const ends = slice.map((w) => w.end_sec).filter((v): v is number => typeof v === "number");
        if (starts.length > 0 && ends.length > 0) {
          return { start: Math.min(...starts), end: Math.max(...ends) };
        }
      }
    }
  }
  return null;
}

function renderAnnotatedWord(
  word: string,
  wordStress: StressSplit | null,
  letterMarks: LetterMark[] | undefined,
  isNuc: boolean,
  showRedPen: boolean
): React.ReactNode {
  const activeMarks = showRedPen && letterMarks ? letterMarks : [];
  if (!wordStress && activeMarks.length === 0) return word;

  const stressStart = wordStress ? wordStress.before.length : -1;
  const stressEnd = wordStress ? stressStart + wordStress.stressed.length : -1;

  // Build character-level spans and merge adjacent chars with identical styling
  type CharStyle = { markKind: LetterMark["kind"] | null; tip: string; inStress: boolean };
  const runs: { text: string; style: CharStyle }[] = [];

  for (let i = 0; i < word.length; i++) {
    const m = activeMarks.find((mk) => i >= mk.start && i < mk.end);
    const inStress = stressStart >= 0 && i >= stressStart && i < stressEnd;
    const style: CharStyle = {
      markKind: m ? m.kind : null,
      tip: m ? m.tip : "",
      inStress,
    };
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.style.markKind === style.markKind &&
      prev.style.inStress === style.inStress &&
      prev.style.tip === style.tip
    ) {
      prev.text += word[i];
    } else {
      runs.push({ text: word[i], style });
    }
  }

  return runs.map((r, idx) => {
    const { markKind, inStress, tip } = r.style;
    if (markKind === "lp") {
      return (
        <span
          key={idx}
          title={tip}
          className="text-rose-500/85 line-through decoration-rose-500 decoration-[1.5px]"
        >
          {r.text}
        </span>
      );
    }
    if (markKind === "ft") {
      return (
        <span
          key={idx}
          title={tip}
          className="text-amber-700 underline decoration-amber-600 decoration-wavy decoration-[1.5px] underline-offset-[3px]"
        >
          {r.text}
        </span>
      );
    }
    if (markKind === "sil") {
      return (
        <span key={idx} title={tip} className="font-normal text-slate-300">
          {r.text}
        </span>
      );
    }
    if (inStress) {
      return (
        <span
          key={idx}
          className={`underline decoration-[1.5px] underline-offset-[4px] ${
            isNuc ? "decoration-blue-400/90" : "decoration-slate-400/80"
          }`}
        >
          {r.text}
        </span>
      );
    }
    return <React.Fragment key={idx}>{r.text}</React.Fragment>;
  });
}

export const StudyGuideCard: React.FC<StudyGuideCardProps> = ({
  materialId,
  guide,
  loading,
  aiLoading,
  geminiReady,
  showIpa,
  onToggleIpa,
  playheadSec = null,
  activeGroupIdx: controlledGroupIdx,
  onActiveGroupChange,
  onRefreshLocal,
  onGenerateAi,
  onPlayGroup,
  onEchoGroup,
  onPlayRange,
  loopPlaying = false,
  loopPhase = null,
  onStartLoop,
  onStopLoop,
  onUpdateLoopOpts,
}) => {
  const [hoveredGroupIdx, setHoveredGroupIdx] = useState<number | null>(null);
  const [showGroupNotes, setShowGroupNotes] = useState<boolean>(false);
  const [internalGroupIdx, setInternalGroupIdx] = useState<number | null>(null);
  const [displayMode, setDisplayMode] = useState<GuideDisplayMode>("full");
  const [ipaMode, setIpaMode] = useState<IpaDisplayMode>(() => {
    try {
      const saved = window.localStorage.getItem("studio_guide_ipa_mode");
      if (saved === "key" || saved === "all" || saved === "off") return saved;
    } catch {
      // ignore
    }
    return showIpa ? "key" : "off";
  });
  const [selectedFocusIdx, setSelectedFocusIdx] = useState<number | null>(null);
  const [showRedPen, setShowRedPen] = useState<boolean>(true);
  const [checkedAlerts, setCheckedAlerts] = useState<Record<string, boolean>>({});
  const [showAlertsPanel, setShowAlertsPanel] = useState<boolean>(true);
  const [showAllAlerts, setShowAllAlerts] = useState<boolean>(false);
  const [dictMode, setDictMode] = useState<boolean>(false);
  const [dictTarget, setDictTarget] = useState<WordPopoverTarget | null>(null);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState<boolean>(false);
  const settingsDrawerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!settingsDrawerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (settingsDrawerRef.current && !settingsDrawerRef.current.contains(e.target as Node)) {
        setSettingsDrawerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSettingsDrawerOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [settingsDrawerOpen]);

  // Multi-select thought-group segment loop state
  const [multiSelectMode, setMultiSelectMode] = useState<boolean>(false);
  const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>([]);
  const [loopPauseMode, setLoopPauseMode] = useState<"none" | "1s" | "echo">("none");
  const [loopRate, setLoopRate] = useState<0.85 | 1.0>(1.0);

  // Sentence / thought-group range drill state
  const [drillEndGroupIdx, setDrillEndGroupIdx] = useState<number | null>(null);
  const [drillOpen, setDrillOpen] = useState<boolean>(false);
  const [pendingDrillFile, setPendingDrillFile] = useState<File | null>(null);
  const [drillComparing, setDrillComparing] = useState<boolean>(false);
  const [drillResult, setDrillResult] = useState<DrillCompareResponse | null>(null);
  const [drillError, setDrillError] = useState<string | null>(null);
  const [drillCoachBusyMode, setDrillCoachBusyMode] = useState<"bilingual" | "english" | null>(null);
  const [drillCoachDemo, setDrillCoachDemo] = useState<VoiceCoachDemoResponse | null>(null);
  const [drillCoachPlaying, setDrillCoachPlaying] = useState<boolean>(false);
  const [drillCoachError, setDrillCoachError] = useState<string | null>(null);
  const [drillSiyuanBusy, setDrillSiyuanBusy] = useState<boolean>(false);
  const [drillSiyuanMsg, setDrillSiyuanMsg] = useState<string | null>(null);
  const drillAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setMultiSelectMode(false);
    setSelectedGroupIds([]);
    setDrillEndGroupIdx(null);
    setPendingDrillFile(null);
    setDrillResult(null);
    setDrillError(null);
    setDrillCoachDemo(null);
    setDrillCoachError(null);
    setDrillCoachPlaying(false);
    setDrillSiyuanMsg(null);
    setDrillOpen(false);
    onStopLoop?.();
  }, [materialId]);

  useEffect(() => {
    if (!multiSelectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMultiSelectMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [multiSelectMode]);

  useEffect(() => {
    return () => {
      if (drillAudioRef.current) drillAudioRef.current.pause();
    };
  }, []);

  const playDrillUrl = (url: string, thenUrl?: string) => {
    if (drillAudioRef.current) {
      drillAudioRef.current.pause();
      drillAudioRef.current = null;
    }
    const a = new Audio(url);
    drillAudioRef.current = a;
    setDrillCoachPlaying(false);
    if (thenUrl) {
      a.onended = () => {
        window.setTimeout(() => {
          const b = new Audio(thenUrl);
          drillAudioRef.current = b;
          b.play().catch(() => {});
        }, 250);
      };
    }
    a.play().catch(() => {});
  };

  const effectiveIpaMode: IpaDisplayMode = showIpa ? ipaMode : "off";
  const handleSelectIpaMode = (next: IpaDisplayMode) => {
    setIpaMode(next);
    try {
      window.localStorage.setItem("studio_guide_ipa_mode", next);
    } catch {
      // ignore
    }
    if (onToggleIpa) {
      if (next === "off" && showIpa) onToggleIpa();
      else if (next !== "off" && !showIpa) onToggleIpa();
    }
  };

  const activeGroupIdx = controlledGroupIdx !== undefined ? controlledGroupIdx : internalGroupIdx;
  const setActiveGroupIdx = (idx: number | null) => {
    setInternalGroupIdx(idx);
    onActiveGroupChange?.(idx);
  };

  if (loading && !guide) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
        正在排布参考朗读总谱（美式音标 + 意群 + 实测重读与升降调）…
      </div>
    );
  }

  if (!guide || (guide.groups.length === 0 && !guide.ai_guide?.parsed)) {
    const busy = loading || aiLoading;
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-200 bg-slate-50/60 px-6 py-10 text-center">
        <p className="text-xs text-slate-500">
          该材料尚未生成预习总谱（可能缺少英文原稿或尚未运行声学标注）。
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => (geminiReady ? onGenerateAi() : onRefreshLocal())}
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:brightness-105 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {busy
            ? "正在自动转写并生成美式音标与语调总谱…"
            : geminiReady
            ? "一键转写并生成预习总谱 + 原声导读"
            : "一键转写并生成预习总谱"}
        </button>
      </div>
    );
  }

  const aiParsed = guide.ai_guide?.parsed;
  const noteByGroup = new Map<number, { tip: string; source?: string }>();
  for (const n of aiParsed?.group_notes ?? []) {
    noteByGroup.set(n.group, { tip: n.tip, source: n.source });
  }

  const activeGroup = activeGroupIdx !== null ? guide.groups[activeGroupIdx] ?? null : null;

  // Normalized sorted unique selected group indices (falls back to single active group when not multi-selecting)
  const effectiveSelectedIds: number[] =
    selectedGroupIds.length > 0
      ? selectedGroupIds.filter((i) => i >= 0 && i < guide.groups.length)
      : activeGroupIdx !== null && activeGroupIdx >= 0 && activeGroupIdx < guide.groups.length
      ? [activeGroupIdx]
      : [];
  const selectedIdSet = new Set<number>(effectiveSelectedIds);

  // Merge adjacent selected thought groups into seamless continuous slices; keep non-contiguous groups in order
  const mergedLoopSlices: { lo: number; hi: number; startSec: number; endSec: number }[] = [];
  for (const idx of effectiveSelectedIds) {
    const grp = guide.groups[idx];
    if (!grp) continue;
    const prev = mergedLoopSlices[mergedLoopSlices.length - 1];
    if (prev && idx === prev.hi + 1) {
      prev.hi = idx;
      prev.endSec = grp.end_sec + 0.12;
    } else {
      mergedLoopSlices.push({
        lo: idx,
        hi: idx,
        startSec: Math.max(0, grp.start_sec - 0.08),
        endSec: grp.end_sec + 0.12,
      });
    }
  }
  const isContiguousSelection = mergedLoopSlices.length === 1;
  const selectionLabel = mergedLoopSlices
    .map((sl) =>
      sl.lo === sl.hi
        ? `#${String(sl.lo + 1).padStart(2, "0")}`
        : `#${String(sl.lo + 1).padStart(2, "0")}–#${String(sl.hi + 1).padStart(2, "0")}`
    )
    .join(", ");
  const selectionDurationSec = mergedLoopSlices.reduce(
    (acc, sl) => acc + Math.max(0.2, sl.endSec - sl.startSec),
    0
  );

  const handleToggleLoop = () => {
    if (loopPlaying) {
      onStopLoop?.();
      return;
    }
    if (!guide.has_timing || mergedLoopSlices.length === 0 || !onStartLoop) return;
    onStartLoop(
      mergedLoopSlices.map((sl) => ({ startSec: sl.startSec, endSec: sl.endSec })),
      { rate: loopRate, pauseMode: loopPauseMode }
    );
  };

  const handleChangeLoopPause = (nextMode: "none" | "1s" | "echo") => {
    setLoopPauseMode(nextMode);
    onUpdateLoopOpts?.({ rate: loopRate, pauseMode: nextMode });
  };

  const handleChangeLoopRate = (nextRate: 0.85 | 1.0) => {
    setLoopRate(nextRate);
    onUpdateLoopOpts?.({ rate: nextRate, pauseMode: loopPauseMode });
  };

  const handleClearSelection = () => {
    onStopLoop?.();
    setSelectedGroupIds([]);
    setMultiSelectMode(false);
    setDrillEndGroupIdx(null);
    setActiveGroupIdx(null);
    setDrillOpen(false);
  };

  const drillLo =
    isContiguousSelection && mergedLoopSlices.length === 1
      ? mergedLoopSlices[0].lo
      : activeGroupIdx !== null
      ? activeGroupIdx
      : null;
  const drillHi =
    isContiguousSelection && mergedLoopSlices.length === 1
      ? mergedLoopSlices[0].hi
      : drillLo !== null
      ? Math.max(drillLo, Math.min(guide.groups.length - 1, drillEndGroupIdx ?? drillLo))
      : null;
  const drillGroups =
    drillLo !== null && drillHi !== null ? guide.groups.slice(drillLo, drillHi + 1) : [];
  const drillText = drillGroups.map((g) => g.text).join(" ");
  const drillStartSec = drillGroups.length > 0 ? drillGroups[0].start_sec : 0;
  const drillEndSec = drillGroups.length > 0 ? drillGroups[drillGroups.length - 1].end_sec : 0;

  const handleDrillRecorded = async (file: File) => {
    if (!materialId || drillGroups.length === 0) return;
    setDrillError(null);
    setDrillComparing(true);
    try {
      const form = new FormData();
      form.append("start_sec", String(drillStartSec));
      form.append("end_sec", String(drillEndSec));
      form.append("reference_text", drillText);
      form.append("use_azure", "true");
      form.append("audio", file);
      const res = await api.drillCompare(materialId, form);
      setDrillResult(res);
      setPendingDrillFile(null);
    } catch (err) {
      setDrillError(err instanceof Error ? err.message : "句段对比失败");
    } finally {
      setDrillComparing(false);
    }
  };

  const sourceLabel =
    guide.source_mode === "azure_prosody"
      ? "原声声学实测"
      : guide.source_mode === "groq_prosody"
      ? "Groq + 声学实测"
      : guide.source_mode === "groq_timestamps"
      ? "Groq 时间戳"
      : "文本规则预估";

  return (
    <div className="space-y-3">
      {/* Top Toolbar: always visible above the sheet, switches smoothly to Segment Loop Bar when multi-selecting! */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e8ee] pb-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {!(multiSelectMode || effectiveSelectedIds.length > 1 || loopPlaying) && (
            <span className="text-xs font-medium text-slate-600">
              {sourceLabel} · {guide.groups.length} 意群
            </span>
          )}

          {guide.has_timing && (multiSelectMode || effectiveSelectedIds.length > 1 || loopPlaying) ? (
            <div className="flex flex-wrap items-center gap-2">
              {effectiveSelectedIds.length > 0 ? (
                <>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-[#eaf2ff] px-2.5 py-1 font-mono text-[11.5px] font-semibold text-[#174eb0]">
                    已选 {selectionLabel}
                    <span className="font-sans font-normal text-[#174eb0]/80">
                      · {effectiveSelectedIds.length} 意群 ({selectionDurationSec.toFixed(1)}s)
                    </span>
                  </span>

                  <button
                    type="button"
                    onClick={handleToggleLoop}
                    className={
                      loopPlaying
                        ? "inline-flex min-h-[30px] items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700"
                        : "btn-primary !min-h-[30px] !px-3 !text-xs"
                    }
                  >
                    {loopPlaying ? <Square className="h-3 w-3 fill-current" /> : <Repeat className="h-3.5 w-3.5" />}
                    {loopPlaying ? (loopPhase === "echo_wait" ? "跟读留白中 · 停止" : "停止循环") : "循环播放"}
                  </button>

                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-[#f1f4f8] p-0.5 text-[11px]">
                    <span className="px-1.5 text-slate-500">停顿</span>
                    {(
                      [
                        { id: "none", label: "无" },
                        { id: "1s", label: "1s" },
                        { id: "echo", label: "跟读留白" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleChangeLoopPause(opt.id)}
                        className={`rounded-md px-2 py-1 font-medium transition ${
                          loopPauseMode === opt.id
                            ? "bg-white text-[#174eb0] shadow-xs font-semibold"
                            : "text-slate-600 hover:text-[#142037]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-[#f1f4f8] p-0.5 font-mono text-[11px]">
                    {([0.85, 1.0] as const).map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => handleChangeLoopRate(sp)}
                        className={`rounded-md px-2 py-1 font-medium transition ${
                          loopRate === sp
                            ? "bg-white text-[#174eb0] shadow-xs font-semibold"
                            : "text-slate-600 hover:text-[#142037]"
                        }`}
                      >
                        {sp === 1.0 ? "1.0x" : "0.85x"}
                      </button>
                    ))}
                  </div>

                  {materialId && isContiguousSelection && (
                    <button
                      type="button"
                      onClick={() => {
                        onStopLoop?.();
                        setDrillOpen((v) => !v);
                        setDrillError(null);
                      }}
                      className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition ${
                        drillOpen
                          ? "bg-rose-600 text-white"
                          : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100"
                      }`}
                    >
                      <Mic className="h-3 w-3" />
                      {drillOpen ? "收起精练" : "练这段"}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleClearSelection}
                    className="btn-tertiary !min-h-[28px] !px-2 !text-xs"
                  >
                    清空
                  </button>
                </>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#eaf2ff] px-2.5 py-1 text-xs font-medium text-[#174eb0]">
                  <Repeat className="h-3.5 w-3.5" />
                  多选模式：点击下方意群加入或取消循环片段（相邻意群自动无缝连播）
                </span>
              )}
            </div>
          ) : activeGroup && guide.has_timing ? (
            <div className="inline-flex flex-wrap items-center gap-1.5 text-xs text-sky-900">
              <span className="font-mono font-semibold text-[#174eb0]">
                #{String(activeGroup.index + 1).padStart(2, "0")}
              </span>
              <span className="font-medium">
                {activeGroup.intonation.arrow} {activeGroup.tone_label}
              </span>
              <button
                type="button"
                onClick={() => onPlayGroup(activeGroup)}
                className="inline-flex items-center gap-1 rounded-md bg-[#eaf2ff] px-2 py-1 font-medium text-[#174eb0] hover:bg-[#dce9ff]"
              >
                <Play className="h-2.5 w-2.5" />
                再听
              </button>
              {onStartLoop && (
                <button
                  type="button"
                  onClick={handleToggleLoop}
                  className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 font-medium text-slate-700 ring-1 ring-[#d8dfe9] hover:bg-[#f1f4f8] hover:text-[#174eb0]"
                  title="循环播放这个意群（支持停顿与跟读留白）"
                >
                  <Repeat className="h-3 w-3" />
                  循环
                </button>
              )}
              {materialId && (
                <button
                  type="button"
                  onClick={() => {
                    setDrillOpen((v) => !v);
                    setDrillError(null);
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                    drillOpen
                      ? "bg-rose-600 text-white"
                      : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100"
                  }`}
                >
                  <Mic className="h-3 w-3" />
                  {drillOpen ? "收起精练" : "练这句"}
                </button>
              )}
            </div>
          ) : guide.has_timing ? (
            <span className="hidden text-xs text-slate-500 sm:inline">
              {dictMode ? "查词模式：单击查词" : "单击听意群 · Shift+点连选片段 · 双击查词"}
            </span>
          ) : null}
        </div>

        {/* Clean Multi-Select Toggle + Settings Drawer Trigger */}
        <div ref={settingsDrawerRef} className="relative flex items-center gap-1.5">
          {guide.has_timing && guide.groups.length > 1 && onStartLoop && (
            <button
              type="button"
              aria-pressed={multiSelectMode}
              onClick={() => {
                setMultiSelectMode((prev) => {
                  const next = !prev;
                  if (next && selectedGroupIds.length === 0 && activeGroupIdx !== null) {
                    setSelectedGroupIds([activeGroupIdx]);
                  }
                  return next;
                });
              }}
              className={`btn-secondary !min-h-[32px] !px-2.5 !text-xs ${
                multiSelectMode ? "!border-[#93bbfd] !bg-[#eaf2ff] !text-[#174eb0]" : ""
              }`}
              title="开启后可自由点选多个意群组成片段循环播放（Esc 退出）"
            >
              <Repeat className="h-3.5 w-3.5" />
              <span>{multiSelectMode ? "完成多选" : "片段多选"}</span>
            </button>
          )}
          {dictMode && (
            <button
              type="button"
              onClick={() => {
                setDictMode(false);
                setDictTarget(null);
              }}
              className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 ring-1 ring-blue-200 hover:bg-blue-100"
              title="点击退出查词模式"
            >
              查词中 ×
            </button>
          )}
          {displayMode !== "full" && (
            <button
              type="button"
              onClick={() => setDisplayMode("full")}
              className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
              title="点击恢复完整文本"
            >
              {displayMode === "stress_only" ? "只看重读 ×" : "盲听 ×"}
            </button>
          )}
          {aiLoading && (
            <span className="inline-flex items-center gap-1 text-[11px] text-violet-700">
              <Loader2 className="h-3 w-3 animate-spin" />
              导读生成中…
            </span>
          )}
          <button
            type="button"
            aria-expanded={settingsDrawerOpen}
            onClick={() => setSettingsDrawerOpen((v) => !v)}
            className={`studio-action ${
              settingsDrawerOpen ? "border-sky-300 bg-sky-50 text-sky-700" : ""
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>总谱与显示</span>
          </button>

          {settingsDrawerOpen && (
            <div className="absolute right-0 top-full z-40 mt-2 w-72 space-y-3 rounded-2xl border border-slate-200 bg-white p-3.5 text-xs shadow-xl shadow-slate-900/10">
              {guide.groups.length > 0 && (
                <>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-500">文本脱稿模式</div>
                    <div className="studio-segments w-full">
                      {(
                        [
                          ["full", "完整"],
                          ["stress_only", "只看重读"],
                          ["blind", "盲听"],
                        ] as [GuideDisplayMode, string][]
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setDisplayMode(mode)}
                          aria-pressed={displayMode === mode}
                          className="flex-1 text-slate-500 hover:text-slate-900"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-500">美式音标显示</div>
                    <div className="studio-segments w-full">
                      {(
                        [
                          ["key", "核心音标"],
                          ["all", "全音标"],
                          ["off", "隐音标"],
                        ] as [IpaDisplayMode, string][]
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => handleSelectIpaMode(mode)}
                          aria-pressed={effectiveIpaMode === mode}
                          className="flex-1 text-slate-500 hover:text-slate-900"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      aria-pressed={dictMode}
                      onClick={() => {
                        setDictMode((v) => !v);
                        setDictTarget(null);
                      }}
                      className="studio-action justify-center aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
                    >
                      查词模式
                    </button>
                    <button
                      type="button"
                      aria-pressed={showRedPen}
                      onClick={() => setShowRedPen((v) => !v)}
                      className="studio-action justify-center aria-pressed:border-rose-300 aria-pressed:bg-rose-50 aria-pressed:text-rose-700"
                    >
                      红笔批注
                    </button>
                  </div>
                </>
              )}

              <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                <div className="text-[11px] font-semibold text-slate-500">总谱维护</div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setSettingsDrawerOpen(false);
                      onRefreshLocal();
                    }}
                    className="studio-action flex-1 justify-center"
                  >
                    <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
                    重算声学
                  </button>
                  <button
                    type="button"
                    disabled={!geminiReady || aiLoading}
                    onClick={() => {
                      setSettingsDrawerOpen(false);
                      onGenerateAi();
                    }}
                    className="studio-action flex-1 justify-center border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100"
                  >
                    {aiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                    {guide.ai_guide?.ok ? "刷新导读" : "生成导读"}
                  </button>
                </div>
                {activeGroup && (
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsDrawerOpen(false);
                      onEchoGroup(activeGroup);
                    }}
                    className="studio-action w-full justify-center"
                  >
                    <Headphones className="h-3.5 w-3.5" />
                    Echo 跟读当前意群
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Inline Sentence / Thought-Group Single-Take Drill Panel */}
      {drillOpen && materialId && drillGroups.length > 0 && (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
          {/* Header row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-rose-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-800">
                句句精练 #{String((drillLo ?? 0) + 1).padStart(2, "0")}
                {drillHi !== null && drillLo !== null && drillHi > drillLo
                  ? `–#${String(drillHi + 1).padStart(2, "0")}`
                  : ""}
                {" · "}
                {(drillEndSec - drillStartSec).toFixed(1)}s
              </span>
              {drillHi !== null && drillHi < guide.groups.length - 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const nextHi = Math.min(guide.groups.length - 1, drillHi + 1);
                    setDrillEndGroupIdx(nextHi);
                    setDrillResult(null);
                    if (onPlayRange) {
                      onPlayRange(
                        Math.max(0, drillStartSec - 0.08),
                        guide.groups[nextHi].end_sec + 0.12,
                        "drill-range-play"
                      );
                    }
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-sky-300 hover:text-sky-700"
                >
                  + 扩选下组
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {drillLo !== null && drillLo > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const prevIdx = drillLo - 1;
                    setActiveGroupIdx(prevIdx);
                    setDrillEndGroupIdx(prevIdx);
                    setDrillResult(null);
                    setDrillError(null);
                    onPlayGroup(guide.groups[prevIdx]);
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-sky-300 hover:text-sky-700"
                >
                  上一组
                </button>
              )}
              {drillHi !== null && drillHi < guide.groups.length - 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const nextIdx = drillHi + 1;
                    setActiveGroupIdx(nextIdx);
                    setDrillEndGroupIdx(nextIdx);
                    setDrillResult(null);
                    setDrillError(null);
                    setDrillCoachDemo(null);
                    setDrillCoachError(null);
                    setDrillCoachPlaying(false);
                    setDrillSiyuanMsg(null);
                    onPlayGroup(guide.groups[nextIdx]);
                  }}
                  className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
                >
                  下一组 <ChevronRight className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setDrillOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Target sentence */}
          <div className="rounded-lg bg-white px-3.5 py-2.5 text-[15px] font-medium leading-relaxed text-slate-900 ring-1 ring-slate-200/80">
            {drillText}
          </div>

          {/* Primary action row (max 3 main actions) */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (drillResult) {
                  playDrillUrl(drillResult.ref_audio_url);
                } else if (onPlayRange) {
                  onPlayRange(Math.max(0, drillStartSec - 0.08), drillEndSec + 0.12, "drill-ref-preview");
                } else if (activeGroup) {
                  onPlayGroup(activeGroup);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-50"
            >
              <Play className="h-3.5 w-3.5" />
              听原声
            </button>

            <AudioRecorder
              onRecorded={(f) => {
                // Keep recorded take locally so user can preview, clear/re-record, or click 开始评估!
                setPendingDrillFile(f);
                setDrillError(null);
              }}
              onCleared={() => {
                setPendingDrillFile(null);
                setDrillError(null);
              }}
              disabled={drillComparing}
            />

            {pendingDrillFile && !drillComparing && (
              <button
                type="button"
                onClick={() => void handleDrillRecorded(pendingDrillFile)}
                className="btn-primary !min-h-[34px] !px-3.5 !text-xs"
              >
                <Sparkles className="h-3.5 w-3.5" />
                开始评估这段
              </button>
            )}

            {drillResult && !drillComparing && !pendingDrillFile && (
              <button
                type="button"
                onClick={() => playDrillUrl(drillResult.user_audio_url, drillResult.ref_audio_url)}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Repeat className="h-3.5 w-3.5" />
                我 → 原声 A/B
              </button>
            )}

            {drillComparing && (
              <span className="inline-flex items-center gap-1.5 text-sky-700">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在运行 Azure 逐词打分 + Gemini 听音点评…
              </span>
            )}
          </div>

          {/* Secondary subtle utility bar */}
          {!drillComparing && (drillResult || geminiReady) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
              {drillResult && (
                <button
                  type="button"
                  onClick={() => playDrillUrl(drillResult.user_audio_url)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-teal-300 hover:text-teal-700"
                >
                  <Play className="h-3 w-3" />
                  只听我的
                </button>
              )}
              {geminiReady && (
                <>
                  <button
                    type="button"
                    disabled={drillCoachBusyMode !== null}
                    onClick={async () => {
                      if (drillCoachDemo?.mode === "bilingual" && drillCoachPlaying && drillAudioRef.current) {
                        drillAudioRef.current.pause();
                        setDrillCoachPlaying(false);
                        return;
                      }
                      setDrillCoachError(null);
                      setDrillCoachBusyMode("bilingual");
                      try {
                        const diag = drillResult?.gemini_feedback?.parsed?.verdict || "";
                        const tips = [
                          ...(drillResult?.gemini_feedback?.parsed?.fixes || []),
                          ...(drillResult?.top_issues || []).slice(0, 2).map((i) => `${i.title}: ${i.detail}`),
                        ];
                        const phonemeIssues = (drillResult?.azure?.words || [])
                          .filter((w) => w.error_type === "Omission" || (w.accuracy_score !== null && w.accuracy_score < 88))
                          .slice(0, 4)
                          .map((w) => {
                            const lowPh = (w.phonemes || [])
                              .filter((p) => p.accuracy_score !== null && p.accuracy_score < 85)
                              .map((p) => `/${p.phoneme}/(${Math.round(p.accuracy_score ?? 0)})`)
                              .join(" ");
                            return `${w.word}(${w.accuracy_score !== null ? Math.round(w.accuracy_score) : w.error_type})${lowPh ? " 偏低音素: " + lowPh : ""}`;
                          });
                        const res = await api.generateVoiceCoachDemo({
                          mode: "bilingual",
                          target_kind: "sentence",
                          text: drillText,
                          diagnosis_summary: diag,
                          tips,
                          phoneme_issues: phonemeIssues,
                        });
                        setDrillCoachDemo(res);
                        if (drillAudioRef.current) drillAudioRef.current.pause();
                        const a = new Audio(res.audio_url);
                        drillAudioRef.current = a;
                        setDrillCoachPlaying(true);
                        a.onended = () => setDrillCoachPlaying(false);
                        a.onpause = () => setDrillCoachPlaying(false);
                        await a.play();
                      } catch (err) {
                        setDrillCoachError(err instanceof Error ? err.message : "私教语音示范失败");
                      } finally {
                        setDrillCoachBusyMode(null);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium transition ${
                      drillCoachPlaying && drillCoachDemo?.mode === "bilingual"
                        ? "border-violet-500 bg-violet-600 text-white"
                        : "border-slate-200 bg-white text-violet-700 hover:border-violet-300 hover:bg-violet-50"
                    }`}
                  >
                    {drillCoachBusyMode === "bilingual" ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : drillCoachPlaying && drillCoachDemo?.mode === "bilingual" ? (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    ) : (
                      <Volume2 className="h-3 w-3" />
                    )}
                    中英唇舌示范
                  </button>
                  <button
                    type="button"
                    disabled={drillCoachBusyMode !== null}
                    onClick={async () => {
                      if (drillCoachDemo?.mode === "english" && drillCoachPlaying && drillAudioRef.current) {
                        drillAudioRef.current.pause();
                        setDrillCoachPlaying(false);
                        return;
                      }
                      setDrillCoachError(null);
                      setDrillCoachBusyMode("english");
                      try {
                        const diag = drillResult?.gemini_feedback?.parsed?.verdict || "";
                        const tips = [
                          ...(drillResult?.gemini_feedback?.parsed?.fixes || []),
                          ...(drillResult?.top_issues || []).slice(0, 2).map((i) => `${i.title}: ${i.detail}`),
                        ];
                        const phonemeIssues = (drillResult?.azure?.words || [])
                          .filter((w) => w.error_type === "Omission" || (w.accuracy_score !== null && w.accuracy_score < 88))
                          .slice(0, 4)
                          .map((w) => {
                            const lowPh = (w.phonemes || [])
                              .filter((p) => p.accuracy_score !== null && p.accuracy_score < 85)
                              .map((p) => `/${p.phoneme}/(${Math.round(p.accuracy_score ?? 0)})`)
                              .join(" ");
                            return `${w.word}(${w.accuracy_score !== null ? Math.round(w.accuracy_score) : w.error_type})${lowPh ? " 偏低音素: " + lowPh : ""}`;
                          });
                        const res = await api.generateVoiceCoachDemo({
                          mode: "english",
                          target_kind: "sentence",
                          text: drillText,
                          diagnosis_summary: diag,
                          tips,
                          phoneme_issues: phonemeIssues,
                        });
                        setDrillCoachDemo(res);
                        if (drillAudioRef.current) drillAudioRef.current.pause();
                        const a = new Audio(res.audio_url);
                        drillAudioRef.current = a;
                        setDrillCoachPlaying(true);
                        a.onended = () => setDrillCoachPlaying(false);
                        a.onpause = () => setDrillCoachPlaying(false);
                        await a.play();
                      } catch (err) {
                        setDrillCoachError(err instanceof Error ? err.message : "私教语音示范失败");
                      } finally {
                        setDrillCoachBusyMode(null);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium transition ${
                      drillCoachPlaying && drillCoachDemo?.mode === "english"
                        ? "border-sky-500 bg-sky-600 text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:border-sky-300 hover:text-sky-700"
                    }`}
                  >
                    {drillCoachBusyMode === "english" ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : drillCoachPlaying && drillCoachDemo?.mode === "english" ? (
                      <Square className="h-2.5 w-2.5 fill-current" />
                    ) : (
                      <Volume2 className="h-3 w-3" />
                    )}
                    纯英示范
                  </button>
                </>
              )}
            </div>
          )}

          {drillCoachError && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-rose-700 ring-1 ring-rose-200">{drillCoachError}</p>
          )}

          {drillCoachDemo?.script && (
            <div className="space-y-1.5 rounded-xl border border-violet-200/80 bg-violet-50/60 px-3.5 py-2.5 text-xs text-slate-700">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 font-semibold text-violet-700">
                  <Sparkles className="h-3 w-3" />
                  AI 私教唇舌示范（{drillCoachDemo.mode === "bilingual" ? "中英双语" : "纯美语"} · {drillCoachDemo.model}）
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (drillCoachPlaying && drillAudioRef.current) {
                      drillAudioRef.current.pause();
                      setDrillCoachPlaying(false);
                    } else {
                      if (drillAudioRef.current) drillAudioRef.current.pause();
                      const a = new Audio(drillCoachDemo.audio_url);
                      drillAudioRef.current = a;
                      setDrillCoachPlaying(true);
                      a.onended = () => setDrillCoachPlaying(false);
                      a.onpause = () => setDrillCoachPlaying(false);
                      a.play().catch(() => setDrillCoachPlaying(false));
                    }
                  }}
                  className="font-semibold text-violet-700 hover:underline"
                >
                  {drillCoachPlaying ? "暂停播放" : "再听一遍"}
                </button>
              </div>
              {(drillCoachDemo.lip_shape || drillCoachDemo.tongue_pos) && (
                <div className="grid gap-1.5 rounded-lg bg-white/85 px-2.5 py-2 text-[11.5px] ring-1 ring-violet-100 sm:grid-cols-2">
                  {drillCoachDemo.lip_shape && (
                    <div>
                      <span className="font-semibold text-rose-700">👄 唇形：</span>
                      <span className="text-slate-700">{drillCoachDemo.lip_shape}</span>
                    </div>
                  )}
                  {drillCoachDemo.tongue_pos && (
                    <div>
                      <span className="font-semibold text-violet-700">👅 舌位：</span>
                      <span className="text-slate-700">{drillCoachDemo.tongue_pos}</span>
                    </div>
                  )}
                </div>
              )}
              <p className="leading-relaxed text-slate-800">{drillCoachDemo.script}</p>
            </div>
          )}

          {drillError && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-rose-700 ring-1 ring-rose-200">{drillError}</p>
          )}

          {/* Unified Results: Azure Word/Phoneme Scores + Gemini Native-Audio Coaching */}
          {drillResult && (
            <div className="space-y-3 rounded-xl bg-white p-3.5 ring-1 ring-slate-200/80">
              {/* 1. Azure Pronunciation Assessment */}
              {drillResult.azure?.enabled ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-600">
                      微软 Azure 逐词与音素打分
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
                        准确 {drillResult.azure.accuracy_score ?? "-"}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
                        流利 {drillResult.azure.fluency_score ?? "-"}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
                        韵律 {drillResult.azure.prosody_score ?? "-"}
                      </span>
                    </div>
                  </div>

                  {drillResult.azure.words && drillResult.azure.words.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {drillResult.azure.words.map((w, wi) => {
                        const sc = w.accuracy_score;
                        const isBad = w.error_type === "Omission" || (sc !== null && sc < 70);
                        const isMid = !isBad && sc !== null && sc < 85;
                        const phDetail = (w.phonemes || [])
                          .map((p) => `/${p.phoneme}/:${p.accuracy_score ?? "-"}`)
                          .join(" ");
                        return (
                          <button
                            type="button"
                            key={`${wi}-${w.word}`}
                            disabled={!geminiReady || drillCoachBusyMode !== null}
                            onClick={async () => {
                              if (!geminiReady) return;
                              setDrillCoachError(null);
                              setDrillCoachBusyMode("bilingual");
                              try {
                                const res = await api.generateVoiceCoachDemo({
                                  mode: "bilingual",
                                  target_kind: "word",
                                  text: w.word,
                                  context: drillText,
                                  diagnosis_summary: phDetail
                                    ? `Azure 得分 ${sc ?? w.error_type}，音素得分：${phDetail}`
                                    : `Azure 得分 ${sc ?? w.error_type}`,
                                  phoneme_issues: phDetail ? [`${w.word}: ${phDetail}`] : [],
                                });
                                setDrillCoachDemo(res);
                                if (drillAudioRef.current) drillAudioRef.current.pause();
                                const a = new Audio(res.audio_url);
                                drillAudioRef.current = a;
                                setDrillCoachPlaying(true);
                                a.onended = () => setDrillCoachPlaying(false);
                                a.onpause = () => setDrillCoachPlaying(false);
                                await a.play();
                              } catch (err) {
                                setDrillCoachError(err instanceof Error ? err.message : "单词唇舌示范失败");
                              } finally {
                                setDrillCoachBusyMode(null);
                              }
                            }}
                            title={`${phDetail ? `音素得分：${phDetail} · ` : ""}点击让 AI 私教做这个词的唇形+舌位语音示范`}
                            className={`inline-flex flex-col items-center rounded-lg px-2 py-1 transition hover:ring-2 hover:ring-violet-400 disabled:cursor-default ${
                              isBad
                                ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                                : isMid
                                ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                                : "bg-emerald-50/70 text-slate-800 ring-1 ring-emerald-200/70"
                            }`}
                          >
                            <span className="text-xs font-semibold">
                              {w.word}
                              {sc !== null && (
                                <span className="ml-1 font-mono text-[10px] opacity-75">{Math.round(sc)}</span>
                              )}
                            </span>
                            {w.canonical_ipa && (
                              <span className="font-ipa text-[10.5px] opacity-70">{w.canonical_ipa}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {drillResult.top_issues && drillResult.top_issues.length > 0 && (
                    <div className="space-y-1 pt-1">
                      {drillResult.top_issues.slice(0, 3).map((iss, idx) => (
                        <div key={idx} className="text-[11.5px] text-slate-700">
                          <span className="mr-1.5 font-semibold text-rose-700">• {iss.title}</span>
                          <span className="text-slate-600">{iss.detail}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-[11.5px] text-amber-800">
                  Azure 提示：{drillResult.azure?.reason || "未启用 Azure 打分"}
                </div>
              )}

              {/* 2. Gemini Single-Sentence Native-Audio Coaching */}
              {drillResult.gemini_feedback?.ok && drillResult.gemini_feedback.parsed && (
                <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-700">
                      <Sparkles className="h-3 w-3" />
                      Gemini 听音点评
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {drillResult.gemini_feedback.parsed.pass_ready !== undefined && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            drillResult.gemini_feedback.parsed.pass_ready
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {drillResult.gemini_feedback.parsed.pass_ready ? "可过关 ✓" : "建议再录 1 遍"}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={drillSiyuanBusy}
                        onClick={async () => {
                          setDrillSiyuanBusy(true);
                          setDrillSiyuanMsg(null);
                          setDrillError(null);
                          try {
                            const res = await api.pushDrillToSiYuan(materialId, {
                              sentence_text: drillText,
                              azure_result: drillResult.azure,
                              top_issues: drillResult.top_issues || [],
                              gemini_verdict: drillResult.gemini_feedback?.parsed?.verdict || "",
                              gemini_fixes: drillResult.gemini_feedback?.parsed?.fixes || [],
                              lip_shape: drillCoachDemo?.lip_shape || "",
                              tongue_pos: drillCoachDemo?.tongue_pos || "",
                              coach_script: drillCoachDemo?.script || "",
                            });
                            setDrillSiyuanMsg(res.message || "已同步到思源笔记");
                          } catch (err) {
                            setDrillError(err instanceof Error ? err.message : "同步思源笔记失败");
                          } finally {
                            setDrillSiyuanBusy(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50"
                      >
                        {drillSiyuanBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : drillSiyuanMsg ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <BookOpenCheck className="h-3 w-3" />
                        )}
                        {drillSiyuanMsg ? "已同步思源" : "同步思源"}
                      </button>
                    </div>
                  </div>
                  {drillSiyuanMsg && (
                    <p className="text-[11px] font-medium text-emerald-700">✓ {drillSiyuanMsg}</p>
                  )}
                  {drillResult.gemini_feedback.parsed.verdict && (
                    <p className="text-[12.5px] leading-relaxed text-slate-800">
                      {drillResult.gemini_feedback.parsed.verdict}
                    </p>
                  )}
                  {drillResult.gemini_feedback.parsed.fixes &&
                    drillResult.gemini_feedback.parsed.fixes.length > 0 && (
                      <ul className="space-y-1 text-[11.5px] text-slate-600">
                        {drillResult.gemini_feedback.parsed.fixes.map((fx, i) => (
                          <li key={i}>→ {fx}</li>
                        ))}
                      </ul>
                    )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Inline quick tip for the currently selected group */}
      {activeGroup && noteByGroup.get(activeGroup.index + 1) && (
        <div className="rounded-xl border border-violet-100 bg-violet-50/50 px-3 py-2 text-[12px] text-slate-700">
          <span className="mr-1.5 font-mono text-[10.5px] font-semibold text-violet-700">
            意群 {String(activeGroup.index + 1).padStart(2, "0")}
          </span>
          {noteByGroup.get(activeGroup.index + 1)!.tip}
        </div>
      )}

      {/* ONE Continuous Flowing Editorial Sheet with Fixed 3-Row Grid per Word */}
      {guide.groups.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
          <span>Gemini 原声导读已就绪，但该材料暂无英文原稿，点击右侧按钮一键自动转写并补全逐词美式音标总谱：</span>
          <button
            type="button"
            disabled={loading || aiLoading}
            onClick={onRefreshLocal}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            补全英文原稿与音标总谱
          </button>
        </div>
      ) : displayMode === "blind" ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200/90 bg-[#fcfdff] px-6 py-10 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-sky-50 text-sky-600 ring-1 ring-sky-200">
            <EyeOff className="h-4 w-4" />
          </div>
          <p className="text-xs font-medium text-slate-700">
            盲听模式已开启 · 可按 <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">Space</kbd> 听原声或{" "}
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">←</kbd> /{" "}
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">→</kbd> 逐意群盲听
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {guide.groups.map((g) => {
              const isPlayingNow =
                playheadSec !== null &&
                playheadSec >= g.start_sec - 0.05 &&
                playheadSec <= g.end_sec + 0.08;
              return (
                <button
                  key={g.index}
                  type="button"
                  onClick={() => {
                    setActiveGroupIdx(g.index);
                    if (guide.has_timing) onPlayGroup(g);
                  }}
                  className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                    isPlayingNow
                      ? "border-amber-400 bg-amber-100 font-semibold text-amber-900"
                      : activeGroupIdx === g.index
                      ? "border-sky-400 bg-sky-50 font-semibold text-sky-700"
                      : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"
                  }`}
                >
                  #{String(g.index + 1).padStart(2, "0")} {g.intonation.arrow}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setDisplayMode("full")}
            className="mt-1 inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Eye className="h-3.5 w-3.5" />
            揭晓完整总谱
          </button>
        </div>
      ) : (
      <div className="py-3">
        <div className="guide-sheet flex flex-wrap items-start gap-x-1 gap-y-6 sm:gap-x-1.5 sm:gap-y-7">
          {guide.groups.map((g, gPos) => {
            const tone = g.intonation.tone;
            const isGroupPlaying =
              playheadSec !== null &&
              guide.has_timing &&
              playheadSec >= g.start_sec - 0.05 &&
              playheadSec <= g.end_sec + 0.08;
            const isSelectedForLoop =
              (multiSelectMode || selectedGroupIds.length > 1) && selectedIdSet.has(g.index);
            const inDrillRange =
              !multiSelectMode &&
              selectedGroupIds.length <= 1 &&
              drillLo !== null &&
              drillHi !== null &&
              g.index >= drillLo &&
              g.index <= drillHi;
            const isHighlighted = hoveredGroupIdx === g.index || inDrillRange || isSelectedForLoop || isGroupPlaying;
            const isLongPause = (g.pause_after_ms ?? 0) >= 420;
            const isLastGroup = gPos === guide.groups.length - 1;
            const aiNote = noteByGroup.get(g.index + 1);

            const activateGroup = () => {
              setActiveGroupIdx(g.index);
              if (guide.has_timing) onPlayGroup(g);
            };

            return (
              <React.Fragment key={g.index}>
                {g.word_indices.map((wi, localPos) => {
                  const w = guide.words[wi];
                  if (!w) return null;
                  const isPrim = w.stress_level === "primary";
                  const isWeak = w.stress_level === "weak";
                  const isNuc = w.is_nucleus;
                  const normW = normWord(w.word);
                  const isTrivial = TRIVIAL_IPA_WORDS.has(normW);
                  // Blue ONLY for the single nucleus (调核) word of each thought group!
                  const isEmphasized = isNuc;
                  // Light gray for weak words (or non-nucleus trivial function words when not strongly stressed)
                  const isDeemphasized = !isNuc && (isWeak || (isTrivial && !isPrim));
                  const isLastWordInGroup = localPos === g.word_indices.length - 1;
                  const link = !isLastWordInGroup ? w.link_after : null;
                  const isWordPlaying =
                    playheadSec !== null &&
                    typeof w.start_sec === "number" &&
                    typeof w.end_sec === "number" &&
                    playheadSec >= w.start_sec - 0.04 &&
                    playheadSec <= w.end_sec + 0.06;
                  const maskInStressMode = displayMode === "stress_only" && !isNuc && (!isPrim || isTrivial);
                  // In "核心音标" mode, never clutter trivial words like "a", "the", "you", "and"
                  const showThisIpa =
                    effectiveIpaMode === "all" ||
                    (effectiveIpaMode === "key" && !isTrivial && (!isWeak || isNuc));
                  const ipaStress = w.ipa ? splitIpaPrimaryStress(w.ipa) : null;
                  const wordStress =
                    !maskInStressMode && !isDeemphasized && w.ipa
                      ? splitWordPrimaryStress(w.word, w.ipa)
                      : null;
                  const hasRisingOrFallingArrow =
                    isNuc && guide.has_timing && tone !== "unknown" && tone !== "level";

                  // Keep word + its trailing connector/divider in one inline-flex unit so
                  // neither boundary arcs nor "|" dividers ever orphan at the start of a line!
                  return (
                    <span
                      key={wi}
                      onMouseEnter={() => setHoveredGroupIdx(g.index)}
                      onMouseLeave={() => setHoveredGroupIdx(null)}
                      onClick={(e) => {
                        if (multiSelectMode && !dictMode) {
                          if (loopPlaying) onStopLoop?.();
                          setDrillResult(null);
                          setSelectedGroupIds((prev) => {
                            const next = prev.includes(g.index)
                              ? prev.filter((id) => id !== g.index)
                              : [...prev, g.index].sort((a, b) => a - b);
                            if (next.length > 0) {
                              setActiveGroupIdx(next[0]);
                              setDrillEndGroupIdx(next[next.length - 1]);
                            } else {
                              setActiveGroupIdx(null);
                              setDrillEndGroupIdx(null);
                            }
                            return next;
                          });
                          return;
                        }
                        if (e.shiftKey && activeGroupIdx !== null && !dictMode) {
                          if (loopPlaying) onStopLoop?.();
                          const lo = Math.min(activeGroupIdx, g.index);
                          const hi = Math.max(activeGroupIdx, g.index);
                          const rangeIds: number[] = [];
                          for (let k = lo; k <= hi; k++) rangeIds.push(k);
                          setSelectedGroupIds(rangeIds);
                          setActiveGroupIdx(lo);
                          setDrillEndGroupIdx(hi);
                          setDrillResult(null);
                          if (guide.has_timing && onPlayRange) {
                            onPlayRange(
                              Math.max(0, guide.groups[lo].start_sec - 0.08),
                              guide.groups[hi].end_sec + 0.12,
                              "drill-range-play"
                            );
                          }
                          return;
                        }
                        if (loopPlaying) onStopLoop?.();
                        setSelectedGroupIds([g.index]);
                        setActiveGroupIdx(g.index);
                        setDrillEndGroupIdx(g.index);
                        setDrillResult(null);
                        if (dictMode) {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          const hasWordTiming =
                            guide.has_timing &&
                            typeof w.start_sec === "number" &&
                            typeof w.end_sec === "number";
                          setDictTarget({
                            word: w.word,
                            initialIpa: w.ipa,
                            context: g.text,
                            anchorRect: rect,
                            onPlayNativeWord:
                              hasWordTiming && onPlayRange
                                ? () =>
                                    onPlayRange(
                                      Math.max(0, w.start_sec - 0.14),
                                      w.end_sec + 0.16,
                                      `guide-word-${wi}`
                                    )
                                : undefined,
                            onPlayGroup: guide.has_timing ? () => onPlayGroup(g) : undefined,
                          });
                        } else {
                          setDictTarget(null);
                          if (guide.has_timing) onPlayGroup(g);
                        }
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const hasWordTiming =
                          guide.has_timing &&
                          typeof w.start_sec === "number" &&
                          typeof w.end_sec === "number";
                        setDictTarget({
                          word: w.word,
                          initialIpa: w.ipa,
                          context: g.text,
                          anchorRect: rect,
                          onPlayNativeWord:
                            hasWordTiming && onPlayRange
                              ? () =>
                                  onPlayRange(
                                    Math.max(0, w.start_sec - 0.14),
                                    w.end_sec + 0.16,
                                    `guide-word-${wi}`
                                  )
                              : undefined,
                          onPlayGroup: guide.has_timing ? () => onPlayGroup(g) : undefined,
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          activateGroup();
                        }
                      }}
                      role={guide.has_timing ? "button" : undefined}
                      aria-current={isWordPlaying ? "true" : undefined}
                      tabIndex={guide.has_timing ? 0 : undefined}
                      title={
                        aiNote
                          ? `意群 ${g.index + 1}：${aiNote.tip}`
                          : guide.has_timing
                          ? `意群 ${g.index + 1} · ${g.tone_label}（点击播放）`
                          : undefined
                      }
                      className={`inline-flex items-start rounded-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                        guide.has_timing ? "cursor-pointer" : ""
                      } ${
                        isWordPlaying
                          ? "bg-blue-100/95 ring-2 ring-blue-400"
                          : isSelectedForLoop
                          ? "bg-[#eaf2ff] border-b-2 border-[#5c94f5]"
                          : inDrillRange || isGroupPlaying
                          ? "bg-blue-50/70"
                          : isHighlighted
                          ? "bg-slate-100/75"
                          : ""
                      }`}
                    >
                      {/* Fixed 3-row word cell: [16px intonation arrow only] / [26px English word] / [17px clean IPA] */}
                      <span
                        className={`guide-word grid justify-items-center px-1 ${
                          effectiveIpaMode !== "off"
                            ? "grid-rows-[16px_26px_17px]"
                            : "grid-rows-[16px_26px]"
                        }`}
                      >
                        {/* Row 1: ONLY rising/falling intonation arrows (no dots!) */}
                        <span className="flex h-[16px] items-end justify-center">
                          {hasRisingOrFallingArrow ? (
                            <span
                              className="text-[14px] font-bold leading-none text-blue-600"
                              title={g.tone_label}
                            >
                              {g.intonation.arrow}
                            </span>
                          ) : null}
                        </span>

                        {/* Row 2: 3-tier typographic stress + multi-syllable underline + letter-level red-pen marks */}
                        <span
                          className={`flex h-[26px] items-center whitespace-nowrap text-[17px] leading-[26px] sm:text-[18px] tracking-[-0.012em] ${
                            maskInStressMode
                              ? "font-mono text-[13px] text-slate-300 select-none"
                              : isNuc
                              ? "font-bold text-blue-600"
                              : isDeemphasized
                              ? "font-normal text-slate-400"
                              : "font-medium text-slate-800"
                          }`}
                        >
                          {maskInStressMode
                            ? "___"
                            : renderAnnotatedWord(w.word, wordStress, w.letter_marks, isNuc, showRedPen)}
                          {w.punct && (
                            <span className={isEmphasized ? "font-normal text-blue-400" : "font-normal text-slate-400"}>
                              {w.punct}
                            </span>
                          )}
                        </span>

                        {/* Row 3: Slash-free IPA with bolded primary stressed syllable */}
                        {effectiveIpaMode !== "off" && (
                          <span
                            className={`font-ipa flex h-[17px] items-center whitespace-nowrap text-[11.5px] leading-[17px] tracking-[0.01em] ${
                              maskInStressMode || !showThisIpa
                                ? "opacity-0 select-none"
                                : isEmphasized
                                ? "text-blue-400/90"
                                : "text-slate-400"
                            }`}
                          >
                            {showThisIpa && w.ipa ? (
                              ipaStress ? (
                                <>
                                  {ipaStress.before}
                                  <span
                                    className={
                                      isEmphasized
                                        ? "font-semibold text-blue-700"
                                        : "font-semibold text-slate-700"
                                    }
                                  >
                                    {ipaStress.stressed}
                                  </span>
                                  {ipaStress.after}
                                </>
                              ) : (
                                w.ipa
                              )
                            ) : (
                              ""
                            )}
                          </span>
                        )}
                      </span>

                      {/* Connected-speech link marker locked to Row 2 (English baseline) */}
                      {link && (
                        <span
                          title={`${link.label}（规则提示）`}
                          className={`mt-[16px] flex h-[26px] w-2.5 shrink-0 items-end justify-center pb-[2px] text-[12px] font-semibold leading-none ${
                            link.kind === "flap_t"
                              ? "text-amber-600/80"
                              : link.kind === "stop_unreleased"
                              ? "text-rose-500/75"
                              : "text-slate-300"
                          }`}
                        >
                          {link.badge}
                        </span>
                      )}

                      {/* Thought-group vertical divider locked to Row 2 — never collides with IPA */}
                      {isLastWordInGroup && !isLastGroup && (
                        <span
                          title={g.pause_after_ms ? `停顿 ${Math.round(g.pause_after_ms)} ms` : "意群停顿"}
                          className={`mt-[16px] flex h-[26px] shrink-0 select-none items-center px-2 font-sans text-[15px] font-light leading-none ${
                            isLongPause ? "text-blue-400" : "text-slate-300"
                          }`}
                        >
                          {isLongPause ? "‖" : "|"}
                        </span>
                      )}
                    </span>
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>

        {/* Calm Inline Legend */}
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <span className="font-normal text-slate-400">浅灰</span> 弱读
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="font-medium text-slate-800">黑色</span> 常规重读
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-blue-600">蓝色</span> 重点强调
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-slate-700">
              par<span className="underline decoration-slate-400 decoration-[1.5px] underline-offset-[3px]">tic</span>ular
            </span>{" "}
            词内重读音节
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-blue-600">↗ ↘</span> 升降调
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-slate-400">|</span> 短停 <span className="text-blue-500">‖</span> 长停
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-slate-700">
              jus<span className="text-rose-500 line-through decoration-rose-500">t</span>
            </span>{" "}
            失爆
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-slate-700">
              ge<span className="text-amber-700 underline decoration-amber-600 decoration-wavy underline-offset-[3px]">tt</span>ing
            </span>{" "}
            Flap T
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-slate-700">
              <span className="text-slate-300">k</span>now
            </span>{" "}
            不发音
          </span>
        </div>
      </div>
      )}

      {/* ⭐ Personal High-Frequency Traps & Self-Check Checklist (from THIS clip's words only) */}
      {guide.personal_alerts && guide.personal_alerts.length > 0 && (
        <div className="rounded-xl border border-amber-200/70 bg-amber-50/30 p-3 sm:p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowAlertsPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-950"
            >
              <span>⭐ 本段重点排雷 & 体感自查</span>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10.5px] text-amber-800 tabular-nums">
                {Object.values(checkedAlerts).filter(Boolean).length}/{guide.personal_alerts.length}
              </span>
              {showAlertsPanel ? <ChevronUp className="h-3.5 w-3.5 text-amber-700" /> : <ChevronDown className="h-3.5 w-3.5 text-amber-700" />}
            </button>
            <span className="text-[11px] text-amber-800/80">
              点击例词直听原声 · 仅取自本段原稿
            </span>
          </div>

          {showAlertsPanel && (() => {
            const allAlerts = guide.personal_alerts ?? [];
            const starCount = allAlerts.filter((a) => a.star).length;
            const defaultLimit = Math.max(4, starCount + 2);
            const visibleAlerts = showAllAlerts ? allAlerts : allAlerts.slice(0, defaultLimit);
            const hiddenCount = Math.max(0, allAlerts.length - visibleAlerts.length);
            return (
            <>
            <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
              {visibleAlerts.map((al) => {
                const done = Boolean(checkedAlerts[al.id]);
                return (
                  <div
                    key={al.id}
                    className={`rounded-xl border p-2.5 text-xs transition ${
                      done
                        ? "border-emerald-200 bg-emerald-50/40 opacity-80"
                        : al.star
                        ? "border-amber-200/90 bg-white"
                        : "border-slate-200/80 bg-white"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-900">
                        <input
                          type="checkbox"
                          checked={done}
                          onChange={() =>
                            setCheckedAlerts((prev) => ({ ...prev, [al.id]: !prev[al.id] }))
                          }
                          className="h-3.5 w-3.5 rounded border-slate-300 accent-emerald-600"
                        />
                        <span className={done ? "line-through text-slate-400" : ""}>{al.title}</span>
                      </label>
                    </div>

                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {al.words.map((aw, idx) => (
                        <button
                          key={`${aw.word_idx}-${idx}`}
                          type="button"
                          onClick={() => {
                            if (guide.has_timing && onPlayRange) {
                              onPlayRange(
                                Math.max(0, aw.start_sec - 0.15),
                                aw.end_sec + 0.18,
                                `alert-${al.id}-${aw.word_idx}`
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-800 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800"
                        >
                          {guide.has_timing && onPlayRange && (
                            <Volume2 className="h-2.5 w-2.5 text-sky-600" />
                          )}
                          <span className="font-medium">{aw.word}</span>
                          {aw.ipa && (
                            <span className="font-ipa text-[10.5px] text-slate-400">{aw.ipa}</span>
                          )}
                        </button>
                      ))}
                    </div>

                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-600">{al.fix}</p>
                    <p className="mt-1 rounded-md bg-slate-50 px-2 py-1 text-[11px] text-slate-700">
                      {al.self_check}
                    </p>
                    {al.note && (
                      <p className="mt-1 text-[10.5px] text-emerald-700">{al.note}</p>
                    )}
                  </div>
                );
              })}
            </div>
            {(hiddenCount > 0 || showAllAlerts) && allAlerts.length > defaultLimit && (
              <div className="mt-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => setShowAllAlerts((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-white px-3 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-50"
                >
                  {showAllAlerts ? (
                    <>
                      收起其余自查项 <ChevronUp className="h-3 w-3" />
                    </>
                  ) : (
                    <>
                      展开其余 {hiddenCount} 项中国学习者常见自查 <ChevronDown className="h-3 w-3" />
                    </>
                  )}
                </button>
              </div>
            )}
            </>
            );
          })()}
        </div>
      )}

      {/* Gemini Native-Audio Reading Guide */}
      {aiParsed && (
        <div className="space-y-3 rounded-xl bg-slate-50 p-3 sm:p-4">
          {aiParsed.overall_feel && (
            <div className="text-[13px] leading-6 text-slate-700">
              <span className="mr-2 inline-flex items-center gap-1 text-[13px] font-semibold text-violet-700">
                <Sparkles className="h-2.5 w-2.5" />
                Gemini 原声导读
              </span>
              {aiParsed.overall_feel}
            </div>
          )}

          {aiParsed.key_traps && aiParsed.key_traps.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {aiParsed.key_traps.map((t, i) => {
                const range = guide.has_timing ? findPhraseRange(t.phrase, guide.words) : null;
                const clickable = Boolean(range && onPlayRange);
                return (
                  <div
                    key={i}
                    onClick={() => {
                      if (range && onPlayRange) {
                        onPlayRange(Math.max(0, range.start - 0.15), range.end + 0.18, `trap-${i}`);
                      }
                    }}
                    role={clickable ? "button" : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    onKeyDown={(e) => {
                      if (clickable && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        e.stopPropagation();
                        onPlayRange?.(Math.max(0, range!.start - 0.15), range!.end + 0.18, `trap-${i}`);
                      }
                    }}
                    className={`rounded-lg bg-white px-3 py-2.5 text-[13px] transition ${
                      clickable ? "cursor-pointer hover:bg-sky-50 hover:ring-1 hover:ring-sky-200" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="shrink-0 text-[11px] font-medium text-violet-700">
                          {t.type}
                        </span>
                        <span className="font-semibold text-slate-900">{t.phrase}</span>
                      </div>
                      {clickable && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-700">
                          <Volume2 className="h-2.5 w-2.5" />
                          听原声
                        </span>
                      )}
                    </div>
                    <p className="mt-1 leading-relaxed text-slate-600">{t.tip}</p>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {aiParsed.focus_words && aiParsed.focus_words.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-violet-700">先练词：</span>
                {aiParsed.focus_words.map((fw, i) => {
                  const range = guide.has_timing ? findPhraseRange(fw.word, guide.words) : null;
                  const isSelected = selectedFocusIdx === i;
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setSelectedFocusIdx(isSelected ? null : i);
                        if (range && onPlayRange) {
                          onPlayRange(Math.max(0, range.start - 0.15), range.end + 0.18, `focus-${i}`);
                        }
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11.5px] transition ${
                        isSelected
                          ? "bg-violet-600 text-white shadow-xs"
                          : "bg-white text-slate-800 ring-1 ring-violet-200 hover:bg-violet-50 hover:ring-violet-400"
                      }`}
                    >
                      {range && onPlayRange && (
                        <Volume2 className={`h-3 w-3 ${isSelected ? "text-violet-100" : "text-sky-600"}`} />
                      )}
                      <span className="font-semibold">{fw.word}</span>
                      {fw.ipa && (
                        <span className={`font-ipa text-[11px] ${isSelected ? "text-violet-100" : "text-sky-700"}`}>
                          {fw.ipa}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span />
            )}

            {aiParsed.group_notes && aiParsed.group_notes.length > 0 && (
              <button
                type="button"
                onClick={() => setShowGroupNotes((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-700 hover:underline"
              >
                {showGroupNotes ? "收起逐意群导读" : `逐意群导读 (${aiParsed.group_notes.length})`}
                {showGroupNotes ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            )}
          </div>

          {selectedFocusIdx !== null && aiParsed.focus_words?.[selectedFocusIdx] && (
            <div className="rounded-xl border border-violet-200 bg-white px-3 py-2 text-[12px] text-slate-700">
              <span className="mr-1.5 font-semibold text-violet-800">
                {aiParsed.focus_words[selectedFocusIdx].word}
              </span>
              {aiParsed.focus_words[selectedFocusIdx].ipa && (
                <span className="font-ipa mr-2 text-[11.5px] text-sky-700">
                  {aiParsed.focus_words[selectedFocusIdx].ipa}
                </span>
              )}
              <span>{aiParsed.focus_words[selectedFocusIdx].drill}</span>
            </div>
          )}

          {showGroupNotes && aiParsed.group_notes && aiParsed.group_notes.length > 0 && (
            <div className="space-y-1.5 border-t border-violet-200/70 pt-2.5 text-[12px]">
              {aiParsed.group_notes.map((n, i) => (
                <div key={i} className="flex items-start gap-2 text-slate-700">
                  <span className="mt-0.5 shrink-0 font-mono text-[10.5px] font-semibold text-violet-600">
                    {String(n.group).padStart(2, "0")}
                  </span>
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1 py-0.5 text-[9.5px] font-semibold ${
                      n.source === "heard"
                        ? "bg-violet-100 text-violet-700"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {n.source === "heard" ? "实听" : "规则"}
                  </span>
                  <span>{n.tip}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <WordDictionaryPopover target={dictTarget} onClose={() => setDictTarget(null)} />
    </div>
  );
};
