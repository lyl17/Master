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
  FileText,
  Lightbulb,
  Loader2,
  Mic,
  Moon,
  Pause,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Volume2,
} from "lucide-react";
import { TopicApiError, topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import type {
  DrillVariant,
  PracticeStage1Feedback,
  PracticeStage1Item,
  PracticeStage2Item,
  SpeechWordTiming,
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

function renderHighlightedSentence(
  en: string,
  highlight?: string,
  sentenceOffsetInFull?: number,
  wordTimings?: SpeechWordTiming[],
  activeTimeMs?: number | null
) {
  // If we have active word-level timestamps from ElevenLabs, render real-time synced word highlighting!
  if (
    typeof sentenceOffsetInFull === "number" &&
    wordTimings &&
    wordTimings.length > 0 &&
    typeof activeTimeMs === "number" &&
    activeTimeMs >= 0
  ) {
    const sentEnd = sentenceOffsetInFull + en.length;
    const sentWords = wordTimings.filter(
      (w) => w.char_start >= sentenceOffsetInFull && w.char_start < sentEnd
    );
    if (sentWords.length > 0) {
      const hlLow = (highlight || "").toLowerCase();
      const hlStart = hlLow ? en.toLowerCase().indexOf(hlLow) : -1;
      const hlEnd = hlStart >= 0 ? hlStart + hlLow.length : -1;
      const nodes: React.ReactNode[] = [];
      let cursor = 0;
      sentWords.forEach((w, idx) => {
        const localStart = Math.max(cursor, w.char_start - sentenceOffsetInFull);
        const localEnd = Math.min(en.length, w.char_end - sentenceOffsetInFull);
        if (localStart > cursor) {
          nodes.push(<React.Fragment key={`gap-${idx}`}>{en.slice(cursor, localStart)}</React.Fragment>);
        }
        const tok = en.slice(localStart, localEnd);
        const isSpokenNow = activeTimeMs >= w.start_ms && activeTimeMs <= w.end_ms + 90;
        const isInCollocation = hlStart >= 0 && localStart < hlEnd && localEnd > hlStart;
        nodes.push(
          <span
            key={`w-${idx}`}
            className={
              isSpokenNow
                ? "rounded bg-sky-600 px-1 py-0.5 font-semibold text-white transition-colors duration-75"
                : isInCollocation
                ? "rounded bg-sky-100 px-0.5 font-semibold text-sky-900"
                : undefined
            }
          >
            {tok}
          </span>
        );
        cursor = localEnd;
      });
      if (cursor < en.length) {
        nodes.push(<React.Fragment key="tail">{en.slice(cursor)}</React.Fragment>);
      }
      return nodes;
    }
  }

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
  const [customScriptOpen, setCustomScriptOpen] = useState(false);
  const [customScriptText, setCustomScriptText] = useState("");
  const [savingCustomScript, setSavingCustomScript] = useState(false);
  const [customScriptErr, setCustomScriptErr] = useState<string | null>(null);
  const [durationTier, setDurationTier] = useState<"30s" | "45s" | "60s">(() => {
    try {
      const saved = window.localStorage.getItem("master_evening_tier");
      if (saved === "30s" || saved === "45s" || saved === "60s") return saved;
    } catch {
      // ignore
    }
    return "30s";
  });
  const [showTransferCard, setShowTransferCard] = useState(false);
  const [showEveningSettings, setShowEveningSettings] = useState(false);

  const existingEveningDrill = useMemo(() => {
    if (!eveningScript) return null;
    const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
    const curText = norm(eveningScript.full_text || "");
    const list = unit.snapshot.drills || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      if (
        d.source_id === "evening_full" &&
        d.material_id &&
        !d.material_missing &&
        !d.material_stale &&
        (!curText || norm(d.text || "") === curText)
      ) {
        return d;
      }
    }
    return null;
  }, [unit.snapshot.drills, eveningScript?.full_text]);
  const [eveningTtsProvider, setEveningTtsProvider] = useState<"gemini_tts" | "elevenlabs" | "azure">(() => {
    try {
      const saved = window.localStorage.getItem("master_evening_tts_provider");
      if (saved === "gemini_tts" || saved === "elevenlabs" || saved === "azure") return saved;
    } catch {
      // ignore
    }
    if (unit.capabilities?.gemini_tts_ready) return "gemini_tts";
    if (unit.capabilities?.elevenlabs_ready) return "elevenlabs";
    return "azure";
  });

  const handleSelectEveningTtsProvider = (prov: "gemini_tts" | "elevenlabs" | "azure") => {
    setEveningTtsProvider(prov);
    stopEveningFullPlayer(true);
    setEveningAudioMeta(null);
    try {
      window.localStorage.setItem("master_evening_tts_provider", prov);
    } catch {
      // ignore
    }
  };

  const handleSelectDurationTier = (tier: "30s" | "45s" | "60s") => {
    setDurationTier(tier);
    try {
      window.localStorage.setItem("master_evening_tier", tier);
    } catch {
      // ignore
    }
    if (eveningScript && eveningScript.duration_tier !== tier) {
      void handleOpenOrGenerateEvening(true, tier);
    }
  };

  // Stage 1 state (keyed strictly by pack_id + item_id so switching items NEVER bleeds feedback!)
  const packId = practice?.pack_id || "legacy";
  const [s1Idx, setS1Idx] = useState(() => {
    const firstOpen = stage1Items.findIndex((x) => !x.passed);
    return firstOpen >= 0 ? firstOpen : 0;
  });
  const [s1Drafts, setS1Drafts] = useState<Record<string, string>>({});
  const [s1CheckingIds, setS1CheckingIds] = useState<Record<string, boolean>>({});
  const [s1ShowHint, setS1ShowHint] = useState(false);
  const [s1FeedbackByKey, setS1FeedbackByKey] = useState<Record<string, PracticeStage1Feedback>>({});
  const s1InputRef = useRef<HTMLInputElement | null>(null);

  // Stage 2 state (blind direct Chinese -> simple English, NO target spoiler!)
  const [s2Idx, setS2Idx] = useState(() => {
    const firstOpen = stage2Items.findIndex((x) => !x.passed);
    return firstOpen >= 0 ? firstOpen : 0;
  });
  const [s2Drafts, setS2Drafts] = useState<Record<string, string>>({});
  const [s2CheckingIds, setS2CheckingIds] = useState<Record<string, boolean>>({});
  const [s2ShowTarget, setS2ShowTarget] = useState(false);
  const [s2ShowModel, setS2ShowModel] = useState(false);
  const [composing, setComposing] = useState(false);

  // Stage 3 (Evening 30s script + ElevenLabs word-synced audio player + V1 transfer return) state
  const [blindMode, setBlindMode] = useState(false);
  const [peekIds, setPeekIds] = useState<Record<string, boolean>>({});
  const [eveningAudioLoading, setEveningAudioLoading] = useState(false);
  const [eveningAudioPlaying, setEveningAudioPlaying] = useState(false);
  const [eveningTimeMs, setEveningTimeMs] = useState<number | null>(null);
  const [eveningAudioMeta, setEveningAudioMeta] = useState<{
    scriptText: string;
    audioUrl: string;
    provider: string;
    modelId: string;
    voice: string;
    durationSec: number;
    wordTimings: SpeechWordTiming[];
  } | null>(null);
  const eveningAudioRef = useRef<HTMLAudioElement | null>(null);
  const eveningPausedMsRef = useRef<number>(0);
  const eveningStopAtMsRef = useRef<number | null>(null);
  const eveningRafRef = useRef<number | null>(null);
  const eveningPlayGenRef = useRef<number>(0);

  // P0-06: V1 "换题脱稿说" inline return card inside ④ Evening
  const transfers = unit.snapshot.transfers || [];
  const latestTransfer = transfers.length > 0 ? transfers[transfers.length - 1] : null;
  const [transferInput, setTransferInput] = useState("");
  const [submittingTransfer, setSubmittingTransfer] = useState(false);

  // V2.8.1 ④「今晚开口」: Voice-first unprompted evening speaking BEFORE showing English model!
  const tonightSpeak = practice?.tonight_speak || null;
  const [loadingTonight, setLoadingTonight] = useState(false);
  const [tonightHelpLevel, setTonightHelpLevel] = useState(0); // 0=none, 1=idea_zh, 2=frame_zh, 3=starter_en
  const [initialTypingOpen, setInitialTypingOpen] = useState(false);
  const [tonightInitialText, setTonightInitialText] = useState("");
  const [tonightInitialUsedVoice, setTonightInitialUsedVoice] = useState(false);
  const [tonightFollowupText, setTonightFollowupText] = useState("");
  const [tonightFollowupUsedVoice, setTonightFollowupUsedVoice] = useState(false);
  const [tonightReactionText, setTonightReactionText] = useState("");
  const [tonightReactionUsedVoice, setTonightReactionUsedVoice] = useState(false);
  const [reactionInputOpen, setReactionInputOpen] = useState(false);
  const [retryingFollowupAsk, setRetryingFollowupAsk] = useState(false);
  const [submittingTonight, setSubmittingTonight] = useState<"initial" | "followup" | "reaction" | null>(null);
  const [showDemoModel, setShowDemoModel] = useState(true);
  const [showTonightChallenge, setShowTonightChallenge] = useState(() => Boolean(tonightSpeak?.initial_attempt));
  const [sawDemoBeforeInitial, setSawDemoBeforeInitial] = useState(false);
  const [dictatingPhase, setDictatingPhase] = useState<"initial" | "followup" | "reaction" | null>(null);
  const speechRecRef = useRef<any>(null);
  const tonightInitGuardRef = useRef<string | null>(null);
  const eveningInitGuardRef = useRef<string | null>(null);
  const tonightSessionIdRef = useRef<string | null>(tonightSpeak?.id || null);
  const dictatedRawRef = useRef<Record<"initial" | "followup" | "reaction", string>>({
    initial: "",
    followup: "",
    reaction: "",
  });

  useEffect(() => {
    tonightSessionIdRef.current = tonightSpeak?.id || null;
  }, [tonightSpeak?.id]);

  // V2.8.1 P0-2 tamper guard: if learner manually edits >25% of dictated text (e.g. replaces "Hello" with typed sentence), revoke usedVoice!
  const handleTonightTextManualChange = (phase: "initial" | "followup" | "reaction", nextVal: string) => {
    const rawDict = dictatedRawRef.current[phase] || "";
    let stillVoice = false;
    if (rawDict.trim()) {
      const a = rawDict.trim().toLowerCase();
      const b = nextVal.trim().toLowerCase();
      const maxLen = Math.max(a.length, b.length, 1);
      // Simple shared-word overlap check
      const aWords = new Set(a.split(/\s+/).filter(Boolean));
      const bWords = b.split(/\s+/).filter(Boolean);
      const overlap = bWords.filter((w) => aWords.has(w)).length;
      const ratio = bWords.length > 0 ? overlap / Math.max(aWords.size, bWords.length) : 0;
      stillVoice = ratio >= 0.75 && Math.abs(a.length - b.length) / maxLen <= 0.28;
    }
    if (phase === "initial") {
      setTonightInitialText(nextVal);
      if (!stillVoice) setTonightInitialUsedVoice(false);
    } else if (phase === "followup") {
      setTonightFollowupText(nextVal);
      if (!stillVoice) setTonightFollowupUsedVoice(false);
    } else {
      setTonightReactionText(nextVal);
      if (!stillVoice) setTonightReactionUsedVoice(false);
    }
  };

  const toggleTonightDictation = (phase: "initial" | "followup" | "reaction") => {
    if (dictatingPhase === phase) {
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      setDictatingPhase(null);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      if (phase === "initial") setInitialTypingOpen(true);
      onError(new Error("当前浏览器不支持直接语音听写，已为你展开文字输入框。"));
      return;
    }
    try {
      speechRecRef.current?.stop();
    } catch {
      // ignore
    }
    const rec = new SR();
    rec.lang = "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    let finalChunk =
      phase === "initial" ? tonightInitialText : phase === "followup" ? tonightFollowupText : tonightReactionText;
    if (finalChunk && !finalChunk.endsWith(" ")) finalChunk += " ";
    rec.onresult = (ev: any) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const transcript = ev.results[i][0]?.transcript || "";
        if (ev.results[i].isFinal) {
          finalChunk += transcript + " ";
        } else {
          interim += transcript;
        }
      }
      const combined = (finalChunk + interim).trim();
      dictatedRawRef.current[phase] = combined;
      if (phase === "initial") {
        setTonightInitialText(combined);
        setTonightInitialUsedVoice(true);
      } else if (phase === "followup") {
        setTonightFollowupText(combined);
        setTonightFollowupUsedVoice(true);
      } else {
        setTonightReactionText(combined);
        setTonightReactionUsedVoice(true);
      }
    };
    rec.onerror = () => setDictatingPhase(null);
    rec.onend = () => setDictatingPhase(null);
    speechRecRef.current = rec;
    setDictatingPhase(phase);
    rec.start();
  };

  const handleStartTonightSpeak = async (force = false) => {
    if (loadingTonight) return;
    const reqUid = unit.id;
    setLoadingTonight(true);
    try {
      const res = await topicsApi.startTonightSpeak(reqUid, force);
      if (unitIdRef.current !== reqUid) return;
      tonightSessionIdRef.current = res.tonight_speak?.id || null;
      onUnitUpdated(res.unit);
      if (force) {
        setTonightHelpLevel(0);
        setInitialTypingOpen(false);
        setTonightInitialText("");
        setTonightInitialUsedVoice(false);
        setTonightFollowupText("");
        setTonightFollowupUsedVoice(false);
        setTonightReactionText("");
        setTonightReactionUsedVoice(false);
        setReactionInputOpen(false);
        setRetryingFollowupAsk(false);
        setShowDemoModel(false);
        setSawDemoBeforeInitial(false);
        dictatedRawRef.current = { initial: "", followup: "", reaction: "" };
      }
    } catch (err) {
      if (unitIdRef.current === reqUid) {
        onError(err, () => void handleStartTonightSpeak(force));
      }
    } finally {
      if (unitIdRef.current === reqUid) setLoadingTonight(false);
    }
  };

  const handleEvaluateTonight = async (phase: "initial" | "followup" | "reaction") => {
    const raw = (
      phase === "initial" ? tonightInitialText : phase === "followup" ? tonightFollowupText : tonightReactionText
    ).trim();
    const reqSessionId = tonightSpeak?.id;
    if (!raw || !reqSessionId || submittingTonight) return;
    try {
      speechRecRef.current?.stop();
    } catch {
      // ignore
    }
    setDictatingPhase(null);
    const reqUid = unit.id;
    setSubmittingTonight(phase);
    try {
      const res = await topicsApi.evaluateTonightSpeak(reqUid, {
        phase,
        session_id: reqSessionId,
        text: raw,
        used_voice:
          phase === "initial"
            ? tonightInitialUsedVoice
            : phase === "followup"
            ? tonightFollowupUsedVoice
            : tonightReactionUsedVoice,
        help_level: phase === "initial" ? tonightHelpLevel : 0,
        saw_demo: phase === "initial" ? sawDemoBeforeInitial : false,
      });
      // P0-4 race guard: ignore late response if user switched topic or clicked "换个问法"!
      if (unitIdRef.current !== reqUid || tonightSessionIdRef.current !== reqSessionId) return;
      onUnitUpdated(res.unit);
      if (phase === "followup") {
        setRetryingFollowupAsk(false);
      }
      if (phase === "initial") {
        setShowDemoModel(true);
        // P0-1 fix: Always regenerate evening spoken demo AFTER initial speech so it weaves in what user JUST said tonight!
        void handleOpenOrGenerateEvening(true);
      }
    } catch (err) {
      if (unitIdRef.current === reqUid && tonightSessionIdRef.current === reqSessionId) onError(err);
    } finally {
      if (unitIdRef.current === reqUid) setSubmittingTonight(null);
    }
  };

  const unitIdRef = useRef(unit.id);
  useEffect(() => {
    unitIdRef.current = unit.id;
  }, [unit.id]);

  const tabRef = useRef(tab);
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  const learnerTurnsCount = useMemo(
    () => (unit.snapshot.chat.turns || []).filter((t) => t.role === "learner" && !t.excluded).length,
    [unit.snapshot.chat.turns]
  );

  const initAttemptedRef = useRef<string | null>(null);

  const targetById = useMemo(() => {
    const m: Record<string, (typeof targets)[number]> = {};
    for (const t of targets) m[t.id] = t;
    return m;
  }, [targets]);

  const triggerStartPractice = async (force = false, reset = false) => {
    if (loadingInit) return;
    if (reset && !window.confirm("重置题包将清空本篇已答进度与晚间短文，并重新生成全套题目。确认继续吗？")) {
      return;
    }
    const reqUid = unit.id;
    setLoadingInit(true);
    try {
      const res = await topicsApi.startPractice(reqUid, force, reset);
      if (unitIdRef.current !== reqUid) return;
      onUnitUpdated(res.unit);
      if (reset || !practice) {
        setS1Idx(0);
        setS2Idx(0);
        setS1Drafts({});
        setS1FeedbackByKey({});
        setS2Drafts({});
      }
      setS1ShowHint(false);
      setS2ShowTarget(false);
      setS2ShowModel(false);
    } catch (err) {
      if (unitIdRef.current === reqUid) {
        onError(err, () => void triggerStartPractice(force, reset));
      }
    } finally {
      if (unitIdRef.current === reqUid) setLoadingInit(false);
    }
  };

  // Auto-generate (or auto-upgrade legacy v1 untouched pack to v2 blind interleaved pack)
  // V2.8.1 P0-3 fix: ONLY auto-start ③ practice drills when user is actually on stage1/stage2 (NEVER on ④ evening!).
  useEffect(() => {
    if (tab === "evening" || mode === "evening") return;
    const isLegacyV1 = Boolean(practice && (practice.schema_v ?? 1) < 2);
    const hasProgress =
      stage1Items.some((x) => x.passed) || stage2Items.some((x) => x.passed) || Boolean(eveningScript);
    if (practice && (targets.length > 0 || practice.no_mistakes) && !(isLegacyV1 && !hasProgress)) return;
    const guardKey = `${unit.id}:${isLegacyV1 ? "upgrade_v2" : "init"}`;
    if (initAttemptedRef.current === guardKey) return;
    initAttemptedRef.current = guardKey;
    void triggerStartPractice(isLegacyV1, isLegacyV1);
  }, [unit.id, tab, mode, practice?.schema_v, practice?.no_mistakes, targets.length]);

  const curS1: PracticeStage1Item | null = stage1Items[s1Idx] || stage1Items[0] || null;
  const curS1Key = curS1 ? `${packId}:${curS1.id}` : "";
  const s1Input = curS1 ? (s1Drafts[curS1Key] ?? curS1.user_input ?? (curS1.passed ? curS1.answer : "")) : "";
  const setS1Input = (val: string) => {
    if (!curS1Key) return;
    setS1Drafts((prev) => ({ ...prev, [curS1Key]: val }));
  };
  const s1Checking = Boolean(curS1Key && s1CheckingIds[curS1Key]);
  const s1LastFeedback: PracticeStage1Feedback | null = curS1
    ? s1FeedbackByKey[curS1Key] || curS1.feedback || null
    : null;

  useEffect(() => {
    if (!curS1) return;
    setS1ShowHint(false);
    window.setTimeout(() => s1InputRef.current?.focus(), 40);
  }, [curS1?.id]);

  const curS2: PracticeStage2Item | null = stage2Items[s2Idx] || stage2Items[0] || null;
  const curS2Key = curS2 ? `${packId}:${curS2.id}` : "";
  const s2Input = curS2 ? (s2Drafts[curS2Key] ?? curS2.user_input ?? "") : "";
  const setS2Input = (val: string) => {
    if (!curS2Key) return;
    setS2Drafts((prev) => ({ ...prev, [curS2Key]: val }));
  };
  const s2Checking = Boolean(curS2Key && s2CheckingIds[curS2Key]);

  useEffect(() => {
    if (!curS2) return;
    setS2ShowTarget(false);
    setS2ShowModel(false);
  }, [curS2?.id]);

  const s1PassedCount = stage1Items.filter((x) => x.passed).length;
  const s2PassedCount = stage2Items.filter((x) => x.passed).length;

  const handleCheckStage1 = async () => {
    if (!curS1 || !s1Input.trim() || s1Checking) return;
    const reqUid = unit.id;
    const reqItemId = curS1.id;
    const reqKey = curS1Key;
    const reqAns = s1Input.trim();
    const attemptId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setS1CheckingIds((prev) => ({ ...prev, [reqKey]: true }));
    try {
      const res = await topicsApi.checkPracticeItem(reqUid, {
        stage: "stage1",
        item_id: reqItemId,
        answer: reqAns,
        pack_id: practice?.pack_id,
        pack_version: practice?.pack_version,
        attempt_id: attemptId,
        seen_hint: s1ShowHint,
      });
      if (unitIdRef.current !== reqUid) return;
      onUnitUpdated(res.unit);
      const fb = res.feedback as PracticeStage1Feedback;
      // Strictly store feedback under reqKey so switching questions NEVER bleeds into another question!
      setS1FeedbackByKey((prev) => ({
        ...prev,
        [reqKey]: {
          passed: res.passed,
          feedback_zh: fb.feedback_zh,
          corrected_sentence: fb.corrected_sentence,
          diff: fb.diff,
        },
      }));
    } catch (err) {
      if (unitIdRef.current === reqUid) onError(err);
    } finally {
      setS1CheckingIds((prev) => {
        if (!prev[reqKey]) return prev;
        const next = { ...prev };
        delete next[reqKey];
        return next;
      });
    }
  };

  const handleMoreItems = async (stage: "stage1" | "stage2", targetId?: string) => {
    if (loadingMore) return;
    const reqUid = unit.id;
    setLoadingMore(true);
    try {
      const prevLen = stage === "stage1" ? stage1Items.length : stage2Items.length;
      const res = await topicsApi.generateMorePractice(reqUid, {
        stage,
        target_id: targetId,
        count: stage === "stage1" ? (targetId ? 3 : 5) : 3,
        pack_id: practice?.pack_id,
        pack_version: practice?.pack_version,
      });
      if (unitIdRef.current !== reqUid) return;
      onUnitUpdated(res.unit);
      if (res.added.length > 0) {
        if (stage === "stage1") {
          setS1Idx(prevLen);
          setTab("stage1");
        } else {
          setS2Idx(prevLen);
          setTab("stage2");
        }
      }
    } catch (err) {
      if (unitIdRef.current === reqUid) onError(err);
    } finally {
      if (unitIdRef.current === reqUid) setLoadingMore(false);
    }
  };

  const handleCheckStage2 = async () => {
    if (!curS2 || !s2Input.trim() || s2Checking) return;
    const reqUid = unit.id;
    const reqItemId = curS2.id;
    const reqKey = curS2Key;
    const reqAns = s2Input.trim();
    const attemptId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setS2CheckingIds((prev) => ({ ...prev, [reqKey]: true }));
    try {
      const res = await topicsApi.checkPracticeItem(reqUid, {
        stage: "stage2",
        item_id: reqItemId,
        answer: reqAns,
        pack_id: practice?.pack_id,
        pack_version: practice?.pack_version,
        attempt_id: attemptId,
        seen_hint: s2ShowTarget,
        seen_model: s2ShowModel,
      });
      if (unitIdRef.current !== reqUid) return;
      onUnitUpdated(res.unit);
    } catch (err) {
      if (unitIdRef.current === reqUid) onError(err);
    } finally {
      setS2CheckingIds((prev) => {
        if (!prev[reqKey]) return prev;
        const next = { ...prev };
        delete next[reqKey];
        return next;
      });
    }
  };

  const handleSubmitInlineTransfer = async () => {
    if (!latestTransfer || !transferInput.trim() || submittingTransfer) return;
    const reqUid = unit.id;
    setSubmittingTransfer(true);
    try {
      const res = await topicsApi.submitTransferAnswer(
        reqUid,
        latestTransfer.id,
        { text: transferInput.trim(), used_hint: Boolean(latestTransfer.hint_revealed) },
        unit.revision
      );
      if (unitIdRef.current !== reqUid) return;
      onUnitUpdated(res.unit);
      setTransferInput("");
    } catch (err) {
      if (unitIdRef.current === reqUid) onError(err);
    } finally {
      if (unitIdRef.current === reqUid) setSubmittingTransfer(false);
    }
  };

  const handleOpenOrGenerateEvening = async (force = false, tierOverride?: "30s" | "45s" | "60s") => {
    setTab("evening");
    onModeChange?.("evening");
    if (eveningScript && !force) return;
    if (loadingEvening) return;
    const reqUid = unit.id;
    const activeTier = tierOverride || durationTier;
    setLoadingEvening(true);
    try {
      const res = await topicsApi.generateEveningScript(reqUid, force, practice?.pack_id, activeTier);
      if (unitIdRef.current !== reqUid) return;
      onUnitUpdated(res.unit);
      setBlindMode(false);
      setPeekIds({});
    } catch (err) {
      if (unitIdRef.current === reqUid) {
        onError(err, () => void handleOpenOrGenerateEvening(force, activeTier));
      }
    } finally {
      if (unitIdRef.current === reqUid) setLoadingEvening(false);
    }
  };

  useEffect(() => {
    if (mode === "evening") {
      if (tab !== "evening") setTab("evening");
      // Direct low-friction flow: auto-generate & display the transferable Speaking Blueprint immediately on entry!
      if (!eveningScript && !loadingEvening && eveningInitGuardRef.current !== unit.id) {
        eveningInitGuardRef.current = unit.id;
        void handleOpenOrGenerateEvening(false);
      }
      if (showTonightChallenge && !tonightSpeak && !loadingTonight && tonightInitGuardRef.current !== unit.id) {
        tonightInitGuardRef.current = unit.id;
        void handleStartTonightSpeak(false);
      }
    } else if (mode === "practice" && tab === "evening") {
      setTab("stage1");
    }
  }, [mode, unit.id, showTonightChallenge, Boolean(eveningScript)]);

  const stopEveningFullPlayer = (resetPosition = true) => {
    eveningPlayGenRef.current += 1;
    if (eveningRafRef.current !== null) {
      window.cancelAnimationFrame(eveningRafRef.current);
      eveningRafRef.current = null;
    }
    if (eveningAudioRef.current) {
      if (!resetPosition && eveningAudioRef.current.currentTime > 0) {
        eveningPausedMsRef.current = Math.round(eveningAudioRef.current.currentTime * 1000);
      } else {
        eveningPausedMsRef.current = 0;
      }
      eveningAudioRef.current.pause();
    }
    eveningStopAtMsRef.current = null;
    setEveningAudioPlaying(false);
    if (resetPosition) setEveningTimeMs(null);
  };

  // P1-09 fix: immediately stop evening audio whenever leaving ④ Evening tab!
  useEffect(() => {
    if (tab !== "evening") {
      stopEveningFullPlayer(true);
    }
  }, [tab]);

  // Stop synced evening player on unmount or script change
  useEffect(() => {
    return () => {
      eveningPlayGenRef.current += 1;
      if (eveningRafRef.current !== null) window.cancelAnimationFrame(eveningRafRef.current);
      if (eveningAudioRef.current) {
        eveningAudioRef.current.pause();
        eveningAudioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    stopEveningFullPlayer(true);
    setEveningAudioMeta(null);
  }, [eveningScript?.full_text, unit.capabilities?.tts_provider, unit.capabilities?.default_voice]);

  // Compute each sentence's exact character offset in `eveningScript.full_text`
  const sentenceOffsets = useMemo(() => {
    if (!eveningScript) return [] as { start: number; end: number }[];
    const ranges: { start: number; end: number }[] = [];
    let cursor = 0;
    const full = eveningScript.full_text || "";
    for (const s of eveningScript.sentences) {
      const pos = full.indexOf(s.en, cursor);
      const start = pos >= 0 ? pos : cursor;
      const end = start + s.en.length;
      ranges.push({ start, end });
      cursor = end;
    }
    return ranges;
  }, [eveningScript?.full_text, eveningScript?.sentences]);

  const startEveningAudioPlayback = (audioUrl: string, seekStartMs?: number, stopEndMs?: number | null) => {
    audioFocus.stopPlayback();
    if (!eveningAudioRef.current || eveningAudioRef.current.src !== new URL(audioUrl, window.location.origin).href) {
      if (eveningAudioRef.current) eveningAudioRef.current.pause();
      eveningAudioRef.current = new Audio(audioUrl);
    }
    const el = eveningAudioRef.current;
    eveningStopAtMsRef.current = stopEndMs ?? null;
    el.currentTime = seekStartMs ? Math.max(0, seekStartMs / 1000) : 0;

    const tick = () => {
      if (!eveningAudioRef.current || eveningAudioRef.current.paused) return;
      const ms = Math.round(eveningAudioRef.current.currentTime * 1000);
      setEveningTimeMs(ms);
      if (eveningStopAtMsRef.current !== null && ms >= eveningStopAtMsRef.current) {
        stopEveningFullPlayer();
        return;
      }
      eveningRafRef.current = window.requestAnimationFrame(tick);
    };

    el.onended = () => stopEveningFullPlayer();
    el.onerror = () => stopEveningFullPlayer();
    setEveningAudioPlaying(true);
    setEveningTimeMs(seekStartMs ?? 0);
    el.play()
      .then(() => {
        eveningRafRef.current = window.requestAnimationFrame(tick);
      })
      .catch(() => {
        stopEveningFullPlayer();
      });
  };

  const ensureEveningFullAudio = async (): Promise<{
    scriptText: string;
    audioUrl: string;
    provider: string;
    modelId: string;
    voice: string;
    durationSec: number;
    wordTimings: SpeechWordTiming[];
  } | null> => {
    if (!eveningScript) return null;
    if (
      eveningAudioMeta &&
      eveningAudioMeta.scriptText === eveningScript.full_text &&
      eveningAudioMeta.provider === eveningTtsProvider
    ) {
      return eveningAudioMeta;
    }
    if (!unit.capabilities?.tts_ready) return null;
    const reqUid = unit.id;
    setEveningAudioLoading(true);
    try {
      const res = await topicsApi.synthesizeSpeech(reqUid, {
        source_id: "evening_full",
        variant: "evening_script",
        voice: unit.capabilities?.default_voice,
        provider: eveningTtsProvider,
      });
      if (unitIdRef.current !== reqUid) return null;
      const meta = {
        scriptText: eveningScript.full_text,
        audioUrl: res.audio_url,
        provider: res.provider || eveningTtsProvider,
        modelId: "",
        voice: res.voice,
        durationSec: res.duration_sec,
        wordTimings: res.word_timings || [],
      };
      setEveningAudioMeta(meta);
      return meta;
    } catch (err) {
      if (unitIdRef.current === reqUid) {
        onError(err, () => void handleToggleEveningFullPlay());
      }
      return null;
    } finally {
      if (unitIdRef.current === reqUid) setEveningAudioLoading(false);
    }
  };

  const handleToggleEveningFullPlay = async () => {
    if (!eveningScript) return;
    if (eveningAudioPlaying) {
      stopEveningFullPlayer(false);
      return;
    }
    if (!unit.capabilities?.tts_ready) {
      audioFocus.speakBrowser("evening:evening_full", eveningScript.full_text);
      return;
    }
    const playGen = ++eveningPlayGenRef.current;
    const meta = await ensureEveningFullAudio();
    // P1-09 + P0-01 fix: abort if user switched tabs/left page during fetch, and NEVER silently fallback to browser speech on consent/config error!
    if (playGen !== eveningPlayGenRef.current || tabRef.current !== "evening") return;
    if (meta) {
      startEveningAudioPlayback(meta.audioUrl, eveningPausedMsRef.current || 0, null);
    }
  };

  const playEveningAudio = (sourceId: string, fallbackText: string, sentenceIdx?: number) => {
    if (
      typeof sentenceIdx === "number" &&
      eveningAudioMeta &&
      eveningAudioMeta.wordTimings.length > 0 &&
      sentenceOffsets[sentenceIdx]
    ) {
      const { start, end } = sentenceOffsets[sentenceIdx];
      const sw = eveningAudioMeta.wordTimings.filter((w) => w.char_start >= start && w.char_start < end);
      if (sw.length > 0) {
        startEveningAudioPlayback(eveningAudioMeta.audioUrl, sw[0].start_ms, sw[sw.length - 1].end_ms + 160);
        return;
      }
    }

    stopEveningFullPlayer(true);
    const key = `evening:${eveningTtsProvider}:${sourceId}`;
    if (unit.capabilities?.tts_ready && fallbackText.length <= 1200) {
      void audioFocus.playAsync(
        key,
        async () => {
          try {
            const res = await topicsApi.synthesizeSpeech(unit.id, {
              source_id: sourceId,
              variant: "evening_script",
              voice: unit.capabilities?.default_voice,
              provider: eveningTtsProvider,
            });
            return res.audio_url;
          } catch (err) {
            if (err instanceof TopicApiError && (err.code === "CONSENT_REQUIRED" || err.status === 503)) {
              onError(err, () => playEveningAudio(sourceId, fallbackText, sentenceIdx));
              return null;
            }
            return null;
          }
        },
        { browserFallbackText: undefined }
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

  const handleSaveCustomEveningScript = async () => {
    const clean = customScriptText.trim();
    if (!clean || savingCustomScript) return;
    setSavingCustomScript(true);
    setCustomScriptErr(null);
    try {
      const res = await topicsApi.setCustomEveningScript(unit.id, {
        text: clean,
        pack_id: practice?.pack_id,
      });
      stopEveningFullPlayer(true);
      setEveningAudioMeta(null);
      onUnitUpdated(res.unit);
      setShowDemoModel(true);
      if (!tonightSpeak?.initial_attempt) {
        setSawDemoBeforeInitial(true);
      }
      setCustomScriptOpen(false);
      setCustomScriptText("");
    } catch (err) {
      setCustomScriptErr(err instanceof Error ? err.message : "保存自定义文本失败，请检查长度后重试。");
    } finally {
      setSavingCustomScript(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1160px] pb-16">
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

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* ==================== LEFT MAIN COLUMN ==================== */}
        <div className="min-w-0">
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
            className={`flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2.5 text-xs font-semibold transition sm:px-3 ${
              tab === "stage1" ? "bg-sky-600 text-white shadow-xs" : "text-slate-600 hover:bg-slate-50"
            }`}
          >
            <span className="sm:hidden">3A 快练</span>
            <span className="hidden sm:inline">3A 盲测快练（盲填 / 找茬）</span>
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
            className={`flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2.5 text-xs font-semibold transition sm:px-3 ${
              tab === "stage2" ? "bg-sky-600 text-white shadow-xs" : "text-slate-600 hover:bg-slate-50"
            }`}
          >
            <span className="sm:hidden">3B 造句</span>
            <span className="hidden sm:inline">3B 大白话盲译造句</span>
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

      {/* Mobile-only article unknown words reused in chat (desktop shows in right rail) */}
      {usedArticleVocabs.length > 0 && (
        <div className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 lg:hidden">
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

      {/* P0-05: Zero-mistake clean pass state -> go directly to ④ Evening script */}
      {!loadingInit && tab !== "evening" && practice?.no_mistakes && targets.length === 0 && (
        <div className="studio-card p-6 text-center sm:p-8">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <h2 className="text-base font-bold text-slate-900">刚才的对话很扎实，暂未发现明显硬伤</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
            无需硬凑错题。你可以直接把今天聊过的真实观点串成一段 30 秒美式口语短文，晚上张嘴练。
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleOpenOrGenerateEvening(false)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              <Moon className="h-4 w-4" />
              直接生成晚间 30s 短文
            </button>
            <button
              type="button"
              onClick={() => void triggerStartPractice(true, false)}
              className="studio-action min-h-[42px] text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新扫描对话
            </button>
          </div>
        </div>
      )}

      {/* Empty / retry fallback */}
      {!loadingInit && tab !== "evening" && (!practice || (!practice.no_mistakes && targets.length === 0)) && (
        <div className="studio-card p-6 text-center">
          <p className="text-sm text-slate-700">暂时还没拿到本轮针对性训练题。</p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => void triggerStartPractice(true, false)}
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

      {/* Main practice content (3A / 3B) */}
      {!loadingInit && tab !== "evening" && practice && targets.length > 0 && (
        <>
          {/* Mobile-only Collapsible Anti-Spoiler Target Notes Bar (desktop shows in right rail) */}
          <div className="mb-4 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs lg:hidden">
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
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={loadingInit}
                  onClick={() => void triggerStartPractice(true, false)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 hover:underline"
                  title="保留已答进度与晚稿，增量补充后续对话中的新错点"
                >
                  <Plus className="h-3 w-3" />
                  补充新错点
                </button>
                <button
                  type="button"
                  disabled={loadingInit}
                  onClick={() => void triggerStartPractice(true, true)}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-600"
                  title="清空本篇题包进度与晚稿并重新生成"
                >
                  <RefreshCw className="h-3 w-3" />
                  重置题包
                </button>
              </div>
            </div>

            {showTargetNotes && (
              <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
                {targets.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl bg-slate-50/90 px-3 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {t.from_tab_assist && (
                        <span className="rounded bg-[#eaf2ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#174eb0]">
                          Tab 救场
                        </span>
                      )}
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

                {/* Clickable question progress dots (larger hit targets) */}
                <div className="flex flex-wrap items-center gap-0.5">
                  {stage1Items.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => setS1Idx(i)}
                      className="inline-flex items-center justify-center p-1"
                      title={`第 ${i + 1} 题`}
                    >
                      <span
                        className={`block h-2.5 w-2.5 rounded-full transition ${
                          i === s1Idx
                            ? "scale-125 bg-sky-600"
                            : it.passed
                            ? "bg-emerald-500"
                            : "bg-slate-200 hover:bg-slate-300"
                        }`}
                      />
                    </button>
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
                <div className="flex flex-wrap items-center gap-0.5">
                  {stage2Items.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => setS2Idx(i)}
                      className="inline-flex items-center justify-center p-1"
                      title={`第 ${i + 1} 句`}
                    >
                      <span
                        className={`block h-2.5 w-2.5 rounded-full transition ${
                          i === s2Idx
                            ? "scale-125 bg-sky-600"
                            : it.last_passed ?? it.passed
                            ? "bg-emerald-500"
                            : "bg-slate-200 hover:bg-slate-300"
                        }`}
                      />
                    </button>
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
                      const latestOk = curS2.last_passed ?? curS2.feedback?.passed;
                      if (latestOk && s2Input.trim() === (curS2.user_input || "").trim()) {
                        if (s2Idx < stage2Items.length - 1) setS2Idx(s2Idx + 1);
                        else void handleOpenOrGenerateEvening(false);
                      } else {
                        void handleCheckStage2();
                      }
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
        </>
      )}

      {/* ==================== STAGE ④: V2.8「今晚开口」独立输出闭环（先自己说 -> 改1处 -> 听示范 -> 新条件追问） ==================== */}
      {!loadingInit && tab === "evening" && (
        <div className="space-y-4">
          {/* P0-06: Inline V1「换题脱稿说」return card when user clicked 换题脱稿说 from Studio */}
          {latestTransfer && latestTransfer.question && (
            <section className="studio-card border-sky-200 bg-sky-50/40 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-100 px-2.5 py-1 text-xs font-semibold text-sky-800">
                  <Sparkles className="h-3.5 w-3.5" />
                  换题脱稿说 · 刚精修完趁热试一句
                </span>
                {latestTransfer.answer_text && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    已完成
                  </span>
                )}
              </div>
              {latestTransfer.scenario_zh && (
                <p className="mt-2.5 text-sm font-medium text-slate-800">{latestTransfer.scenario_zh}</p>
              )}
              <p lang="en" className="mt-1.5 text-base font-semibold text-slate-900">
                “{latestTransfer.question}”
              </p>

              {latestTransfer.answer_text ? (
                <div className="mt-3 space-y-2 rounded-xl bg-white p-3.5 text-sm ring-1 ring-slate-200/80">
                  <div lang="en" className="font-medium text-slate-800">
                    你的回答：{latestTransfer.answer_text}
                  </div>
                  {latestTransfer.feedback && (
                    <div className="space-y-1 text-xs leading-relaxed text-slate-600">
                      {latestTransfer.feedback.verdict_zh && <p className="font-medium text-slate-800">{latestTransfer.feedback.verdict_zh}</p>}
                      {latestTransfer.feedback.concise_spoken && (
                        <p lang="en" className="text-sky-800">参考地道说法：{latestTransfer.feedback.concise_spoken}</p>
                      )}
                      {latestTransfer.feedback.suggestion_zh && <p>{latestTransfer.feedback.suggestion_zh}</p>}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-3 space-y-2">
                  <textarea
                    rows={2}
                    value={transferInput}
                    onChange={(e) => setTransferInput(e.target.value)}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={() => setComposing(false)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !composing && transferInput.trim()) {
                        e.preventDefault();
                        void handleSubmitInlineTransfer();
                      }
                    }}
                    placeholder="用刚才练顺的表达直接回复这个新场景（Enter 提交）…"
                    className="studio-input w-full bg-white px-3.5 py-2.5 text-sm"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={submittingTransfer || !transferInput.trim()}
                      onClick={() => void handleSubmitInlineTransfer()}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                      {submittingTransfer ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      提交脱稿回答
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Optional Unprompted Speaking Challenge (only shown when user opens it, never blocks the blueprint script!) */}
          {showTonightChallenge && (
          <section className="studio-card p-6 sm:p-7">
            {loadingTonight ? (
              <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-sky-600" />
                <div className="text-sm font-medium text-slate-700">正在准备今晚脱稿开口题目…</div>
              </div>
            ) : !tonightSpeak ? (
              <div className="py-6 text-center">
                <p className="text-sm text-slate-600">不看英文范文，先用自己的话讲 2–3 句观点，再听自然示范。</p>
                <button
                  type="button"
                  onClick={() => void handleStartTonightSpeak(false)}
                  className="mt-4 inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  <Mic className="h-4 w-4" />
                  开始今晚开口
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 ring-1 ring-sky-200/70">
                      <Mic className="h-3.5 w-3.5" />
                      第一步 · 不看范文先自己说
                    </span>
                    {tonightSpeak.initial_attempt && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {tonightSpeak.initial_attempt.used_voice ? "已语音开口" : "已表达（文字）"}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={loadingTonight || Boolean(submittingTonight)}
                    onClick={() => void handleStartTonightSpeak(true)}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-sky-700 disabled:opacity-40"
                    title="换一个开放观点问题（原记录自动保留）"
                  >
                    <RefreshCw className="h-3 w-3" />
                    换个问法
                  </button>
                </div>

                <div>
                  <h2 className="text-lg font-bold text-slate-900">{tonightSpeak.title_zh}</h2>
                  <p className="mt-2 rounded-2xl bg-[#f4f6f9] px-4 py-3.5 text-[15px] font-medium leading-relaxed text-slate-800">
                    {tonightSpeak.prompt_zh}
                  </p>
                </div>

                {/* 3-Layer Progressive Help (only revealed if learner clicks) */}
                {!tonightSpeak.initial_attempt && tonightHelpLevel > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-amber-200/80 bg-amber-50/60 px-3.5 py-2.5 text-xs text-amber-950">
                    {tonightHelpLevel >= 1 && (
                      <div>
                        <span className="font-semibold text-amber-800">提示 1（思路）：</span>
                        {tonightSpeak.help_layers.idea_zh}
                      </div>
                    )}
                    {tonightHelpLevel >= 2 && (
                      <div>
                        <span className="font-semibold text-amber-800">提示 2（中文骨架）：</span>
                        {tonightSpeak.help_layers.frame_zh}
                      </div>
                    )}
                    {tonightHelpLevel >= 3 && (
                      <div>
                        <span className="font-semibold text-amber-800">提示 3（英文起手式）：</span>
                        <span lang="en" className="font-semibold text-sky-900">
                          {tonightSpeak.help_layers.starter_en}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* V2.8.1 P1-3: Voice-first clean hero UI (hides textarea by default until speaking or clicking 不方便说话!) */}
                {!tonightSpeak.initial_attempt ? (
                  <div className="space-y-3">
                    {!initialTypingOpen && !tonightInitialText && dictatingPhase !== "initial" ? (
                      <div className="flex flex-col items-center gap-3 py-4 text-center">
                        <button
                          type="button"
                          onClick={() => toggleTonightDictation("initial")}
                          className="inline-flex min-h-[54px] min-w-[200px] items-center justify-center gap-2 rounded-2xl bg-sky-600 px-7 text-base font-semibold text-white shadow-sm transition hover:bg-sky-700"
                        >
                          <Mic className="h-5 w-5" />
                          开口说说
                        </button>
                        <p className="text-xs text-slate-400">允许停顿，不必一次说完，也不用复述文章</p>
                        <div className="mt-1 flex flex-wrap items-center justify-center gap-5 text-xs font-medium text-slate-500">
                          {tonightHelpLevel < 3 && (
                            <button
                              type="button"
                              onClick={() => setTonightHelpLevel((v) => Math.min(3, v + 1))}
                              className="inline-flex items-center gap-1 hover:text-amber-700"
                            >
                              <Lightbulb className="h-3.5 w-3.5 text-amber-500" />
                              给点提示 ({tonightHelpLevel}/3)
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setInitialTypingOpen(true)}
                            className="hover:text-slate-900"
                          >
                            不方便说话
                          </button>
                          {!showDemoModel && (
                            <button
                              type="button"
                              onClick={() => {
                                setShowDemoModel(true);
                                setSawDemoBeforeInitial(true);
                                if (!eveningScript && !loadingEvening) void handleOpenOrGenerateEvening(false);
                              }}
                              className="hover:text-sky-700"
                            >
                              先听示范
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setCustomScriptErr(null);
                              setCustomScriptOpen((v) => !v);
                            }}
                            className="inline-flex items-center gap-1 hover:text-sky-700"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            粘贴我的 30s 文本
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <textarea
                          rows={3}
                          value={tonightInitialText}
                          onChange={(e) => handleTonightTextManualChange("initial", e.target.value)}
                          onCompositionStart={() => setComposing(true)}
                          onCompositionEnd={() => setComposing(false)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey && !composing && tonightInitialText.trim()) {
                              e.preventDefault();
                              void handleEvaluateTonight("initial");
                            }
                          }}
                          placeholder="用你自己的话说 2–3 句观点（允许停顿，Enter 提交看反馈）…"
                          className="studio-input w-full px-4 py-3 text-base"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => toggleTonightDictation("initial")}
                              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 text-xs font-semibold text-white shadow-xs transition ${
                                dictatingPhase === "initial"
                                  ? "bg-rose-600 hover:bg-rose-700"
                                  : "bg-sky-600 hover:bg-sky-700"
                              }`}
                            >
                              {dictatingPhase === "initial" ? (
                                <>
                                  <Square className="h-3.5 w-3.5 fill-current" />
                                  说完了
                                </>
                              ) : (
                                <>
                                  <Mic className="h-3.5 w-3.5" />
                                  {tonightInitialText ? "继续语音说" : "开口说说"}
                                </>
                              )}
                            </button>
                            {tonightHelpLevel < 3 && (
                              <button
                                type="button"
                                onClick={() => setTonightHelpLevel((v) => Math.min(3, v + 1))}
                                className="studio-action min-h-[38px] text-xs"
                              >
                                <Lightbulb className="h-3.5 w-3.5 text-amber-500" />
                                给点提示 ({tonightHelpLevel}/3)
                              </button>
                            )}
                            {!showDemoModel && (
                              <button
                                type="button"
                                onClick={() => {
                                  setShowDemoModel(true);
                                  setSawDemoBeforeInitial(true);
                                  if (!eveningScript && !loadingEvening) void handleOpenOrGenerateEvening(false);
                                }}
                                className="text-xs font-medium text-slate-400 hover:text-sky-700"
                              >
                                先听示范
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setCustomScriptErr(null);
                                setCustomScriptOpen((v) => !v);
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-sky-700"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              粘贴 30s 文本
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={submittingTonight === "initial" || !tonightInitialText.trim()}
                            onClick={() => void handleEvaluateTonight("initial")}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                          >
                            {submittingTonight === "initial" ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            提交看反馈
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  /* Step 2 Feedback: At most ONE surgical fix + clear verdict */
                  <div className="space-y-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-4">
                    <div className="text-xs text-slate-500">
                      你刚才说：<span lang="en" className="font-medium text-slate-800">{tonightSpeak.initial_attempt.text}</span>
                    </div>
                    <div className="text-sm font-semibold text-emerald-900">
                      {tonightSpeak.initial_attempt.feedback.verdict_zh}
                    </div>
                    {tonightSpeak.initial_attempt.feedback.has_fix && (
                      <div className="rounded-xl bg-white p-3.5 text-xs ring-1 ring-slate-200/80 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sky-700">今天只改这 1 个地方</span>
                          <button
                            type="button"
                            onClick={() =>
                              audioFocus.speakBrowser(
                                `ts-fix:${tonightSpeak.id}`,
                                tonightSpeak.initial_attempt!.feedback.fixed_span
                              )
                            }
                            className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline"
                          >
                            <Volume2 className="h-3.5 w-3.5" />
                            听自然说法
                          </button>
                        </div>
                        {tonightSpeak.initial_attempt.feedback.original_span && (
                          <div lang="en" className="text-rose-700 line-through">
                            {tonightSpeak.initial_attempt.feedback.original_span}
                          </div>
                        )}
                        <div lang="en" className="text-sm font-semibold text-slate-900">
                          {tonightSpeak.initial_attempt.feedback.fixed_span}
                        </div>
                        {tonightSpeak.initial_attempt.feedback.reason_zh && (
                          <div className="text-slate-500">{tonightSpeak.initial_attempt.feedback.reason_zh}</div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* V2.8 STEP 4: New Condition + Information Gap (Active Follow-up Question!) */}
                {tonightSpeak.initial_attempt && (
                  <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200/80">
                        <Sparkles className="h-3.5 w-3.5" />
                        第二步 · 新情况 + 主动追问一次
                      </span>
                      {tonightSpeak.followup_attempt && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {tonightSpeak.followup_attempt.feedback.asked_followup ? "已主动追问！" : "已回应"}
                        </span>
                      )}
                    </div>

                    <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <p lang="en" className="text-base font-semibold leading-relaxed text-slate-900">
                          “{tonightSpeak.twist_en}”
                        </p>
                        <button
                          type="button"
                          onClick={() => audioFocus.speakBrowser(`ts-twist:${tonightSpeak.id}`, tonightSpeak.twist_en)}
                          className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-white hover:text-sky-700"
                          title="听对方这句话"
                        >
                          <Volume2 className="h-4 w-4" />
                        </button>
                      </div>
                      <p className="mt-1.5 text-xs text-slate-500">{tonightSpeak.twist_zh}</p>
                    </div>

                    {!tonightSpeak.followup_attempt || retryingFollowupAsk ? (
                      <div className="space-y-2.5">
                        <textarea
                          rows={2}
                          value={tonightFollowupText}
                          onChange={(e) => handleTonightTextManualChange("followup", e.target.value)}
                          onCompositionStart={() => setComposing(true)}
                          onCompositionEnd={() => setComposing(false)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey && !composing && tonightFollowupText.trim()) {
                              e.preventDefault();
                              void handleEvaluateTonight("followup");
                            }
                          }}
                          placeholder="回应这个新变化，顺手主动追问对方一个你最想知道的细节（Enter 提交）…"
                          className="studio-input w-full px-4 py-2.5 text-sm"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => toggleTonightDictation("followup")}
                            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-white transition ${
                              dictatingPhase === "followup"
                                ? "bg-rose-600 hover:bg-rose-700"
                                : "bg-sky-600 hover:bg-sky-700"
                            }`}
                          >
                            {dictatingPhase === "followup" ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-3.5 w-3.5" />}
                            {dictatingPhase === "followup" ? "说完了" : "语音回应并追问"}
                          </button>
                          <div className="flex items-center gap-2">
                            {retryingFollowupAsk && (
                              <button
                                type="button"
                                onClick={() => setRetryingFollowupAsk(false)}
                                className="text-xs text-slate-400 hover:text-slate-700"
                              >
                                跳过
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={submittingTonight === "followup" || !tonightFollowupText.trim()}
                              onClick={() => void handleEvaluateTonight("followup")}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              {submittingTonight === "followup" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                              发送回应
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs">
                        <div className="text-slate-600">
                          你的回应：<span lang="en" className="font-medium text-slate-900">{tonightSpeak.followup_attempt.text}</span>
                        </div>
                        {!tonightSpeak.followup_attempt.feedback.asked_followup && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-900">
                            <span>对方刚才留了个信息缺口，要不要顺手主动追问一句？</span>
                            <button
                              type="button"
                              onClick={() => {
                                setTonightFollowupText("");
                                setRetryingFollowupAsk(true);
                              }}
                              className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
                            >
                              补问一句
                            </button>
                          </div>
                        )}
                        {tonightSpeak.followup_attempt.feedback.partner_reply_en && (
                          <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200/80">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-sky-700">对方回应：</span>
                              <button
                                type="button"
                                onClick={() =>
                                  audioFocus.speakBrowser(
                                    `ts-pr:${tonightSpeak.id}`,
                                    tonightSpeak.followup_attempt!.feedback.partner_reply_en
                                  )
                                }
                                className="text-slate-400 hover:text-sky-700"
                                title="听对方回答"
                              >
                                <Volume2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <p lang="en" className="mt-1 text-sm font-medium text-slate-900">
                              “{tonightSpeak.followup_attempt.feedback.partner_reply_en}”
                            </p>
                          </div>
                        )}
                        <div className="font-semibold text-emerald-800">
                          {tonightSpeak.followup_attempt.feedback.verdict_zh}
                        </div>

                        {/* V2.8.1 P1-2: Optional 3rd step 「再接一句」 reacting to partner's answer! */}
                        {tonightSpeak.reaction_attempt ? (
                          <div className="rounded-xl bg-white p-3 ring-1 ring-emerald-200 space-y-1">
                            <div className="text-[11px] font-semibold text-emerald-700">✓ 你顺着新信息接了一句：</div>
                            <div lang="en" className="text-sm font-medium text-slate-900">
                              {tonightSpeak.reaction_attempt.text}
                            </div>
                            <div className="text-slate-600">{tonightSpeak.reaction_attempt.feedback.verdict_zh}</div>
                            {tonightSpeak.reaction_attempt.feedback.has_fix && (
                              <div lang="en" className="text-sky-800">
                                更地道：{tonightSpeak.reaction_attempt.feedback.fixed_span}
                              </div>
                            )}
                          </div>
                        ) : reactionInputOpen ? (
                          <div className="space-y-2 rounded-xl bg-white p-3 ring-1 ring-sky-200">
                            <textarea
                              rows={2}
                              value={tonightReactionText}
                              onChange={(e) => handleTonightTextManualChange("reaction", e.target.value)}
                              onCompositionStart={() => setComposing(true)}
                              onCompositionEnd={() => setComposing(false)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey && !composing && tonightReactionText.trim()) {
                                  e.preventDefault();
                                  void handleEvaluateTonight("reaction");
                                }
                              }}
                              placeholder="听完对方回答，你会改变看法或补充什么？（例如 In that case, I'd ...）"
                              className="studio-input w-full px-3 py-2 text-sm"
                              autoFocus
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => toggleTonightDictation("reaction")}
                                className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg px-3 text-xs font-semibold text-white ${
                                  dictatingPhase === "reaction" ? "bg-rose-600" : "bg-sky-600"
                                }`}
                              >
                                {dictatingPhase === "reaction" ? <Square className="h-3 w-3 fill-current" /> : <Mic className="h-3 w-3" />}
                                {dictatingPhase === "reaction" ? "说完了" : "语音接一句"}
                              </button>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setReactionInputOpen(false)}
                                  className="text-xs text-slate-400 hover:text-slate-700"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={submittingTonight === "reaction" || !tonightReactionText.trim()}
                                  onClick={() => void handleEvaluateTonight("reaction")}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                                >
                                  {submittingTonight === "reaction" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                                  发送
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {!tonightSpeak.reaction_attempt && !reactionInputOpen && (
                              <button
                                type="button"
                                onClick={() => setReactionInputOpen(true)}
                                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-700"
                              >
                                <Mic className="h-3.5 w-3.5" />
                                再接一句
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={finishing}
                              onClick={onFinishSession}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {finishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                              今日收工
                            </button>
                          </div>
                          {eveningScript && (
                            <button
                              type="button"
                              disabled={drillingStudio}
                              onClick={() => {
                                stopEveningFullPlayer();
                                const firstSentId = eveningScript.sentences?.[0]?.id || "evening_full";
                                void handleLaunchEveningStudio(firstSentId);
                              }}
                              className="text-xs font-medium text-sky-700 hover:underline"
                            >
                              还有时间？精修一句发音 →
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
          )}

          {/* Connector 1: Inline Paste Custom 30s Spoken English Script (e.g. from Gemini HTML) */}
          {customScriptOpen && (
            <section className="studio-card border-sky-200 bg-sky-50/35 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <FileText className="h-4 w-4 text-sky-600" />
                  粘贴我的 30 秒英文口语文本
                </div>
                <span
                  className={`font-mono text-xs tabular-nums ${
                    customScriptText.trim().length > 700 ? "font-semibold text-rose-600" : "text-slate-500"
                  }`}
                >
                  {customScriptText.trim().split(/\s+/).filter(Boolean).length} 词 · {customScriptText.trim().length}/700 字符
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                可直接粘贴 Gemini 生成或你自己整理的英文口语短文（无需再跑大模型，保存后即可用 ElevenLabs 逐词同步播放、遮字复述或送进美音工作台精修）。
              </p>
              <textarea
                rows={4}
                value={customScriptText}
                onChange={(e) => {
                  setCustomScriptText(e.target.value);
                  if (customScriptErr) setCustomScriptErr(null);
                }}
                placeholder="例如：To be honest, I'm not sure it's worth buying right now. It really depends on whether margins hold up next quarter..."
                className="studio-input mt-3 w-full bg-white px-4 py-3 text-sm leading-relaxed"
                autoFocus
              />
              {customScriptErr && (
                <div role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
                  {customScriptErr}
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCustomScriptOpen(false);
                    setCustomScriptErr(null);
                  }}
                  className="studio-action min-h-[38px] text-xs"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingCustomScript || !customScriptText.trim() || customScriptText.trim().length > 700}
                  onClick={() => void handleSaveCustomEveningScript()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {savingCustomScript ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  保存并开始听 / 练
                </button>
              </div>
            </section>
          )}

          {/* Primary Evening Speaking Blueprint (directly visible on entry — zero blocking!) */}
          <section className="studio-card p-6 sm:p-8">
            {loadingEvening && (
              <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-[#1d5fd1]" />
                <div className="text-sm font-medium text-[#142037]">
                  正在结合今天的话题与表达，生成你的可迁移口语大纲短文…
                </div>
                <p className="text-xs text-slate-500">自动轮换实用表达框架，附每句通用骨架与脱题迁移卡</p>
              </div>
            )}

            {!loadingEvening && !eveningScript && (
              <div className="py-8 text-center">
                <p className="text-sm text-slate-600">
                  把今天聊过的观点与高频表达，整理成一段可迁移的口语大纲短文，方便反复听读与背诵套用。
                </p>
                <button
                  type="button"
                  onClick={() => void handleOpenOrGenerateEvening(false)}
                  className="btn-primary mt-4"
                >
                  <Sparkles className="h-4 w-4" />
                  立即生成可迁移口语短文
                </button>
              </div>
            )}

            {!loadingEvening && eveningScript && (
              <div>
                {/* P1-03: Notify user if new chat turns happened after script generation */}
                {Boolean(eveningScript.source_chat_turns) &&
                  learnerTurnsCount > (eveningScript.source_chat_turns || 0) && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/75 px-3.5 py-2 text-xs text-sky-900">
                      <span>
                        你刚才又聊了 {learnerTurnsCount - (eveningScript.source_chat_turns || 0)} 轮，可以把最新观点也合进这段 30 秒短文。
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleOpenOrGenerateEvening(true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-700"
                      >
                        <RefreshCw className="h-3 w-3" />
                        更新 30s 短文
                      </button>
                    </div>
                  )}

                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#174eb0]">
                      <span className="inline-flex items-center gap-1.5">
                        <Moon className="h-3.5 w-3.5" />
                        可迁移口语大纲 · {eveningScript.duration_tier === "60s" ? "60s 成段" : eveningScript.duration_tier === "45s" ? "45s 进阶" : "30s 起步"}
                      </span>
                      {eveningScript.framework_name_zh && (
                        <span className="rounded-md bg-[#eaf2ff] px-2 py-0.5 text-[11px] font-semibold text-[#174eb0] ring-1 ring-[#bfd7fe]">
                          {eveningScript.framework_name_zh}
                        </span>
                      )}
                      <span className="rounded-md bg-[#f8f9fb] px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-[#e5e8ee]">
                        {eveningAudioMeta
                          ? `${Math.round(eveningAudioMeta.durationSec)} 秒`
                          : `约 ${eveningScript.est_seconds || Math.max(18, Math.round((eveningScript.full_text.split(/\s+/).length || 60) / 2.35))} 秒`}{" "}
                        · {eveningScript.word_count || eveningScript.full_text.split(/\s+/).filter(Boolean).length} 词
                      </span>
                      {/* Active TTS engine badge */}
                      {eveningAudioMeta && (
                        <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200/70">
                          {eveningAudioMeta.provider === "gemini_tts"
                            ? `Gemini 3.8 · ${eveningAudioMeta.voice || "Schedar"}`
                            : eveningAudioMeta.wordTimings.length > 0
                            ? "ElevenLabs 逐词同步"
                            : eveningAudioMeta.provider === "elevenlabs"
                            ? "ElevenLabs 美音"
                            : "Azure 美音"}
                        </span>
                      )}
                    </div>
                    <h2 className="mt-1.5 text-lg font-bold text-[#142037]">{eveningScript.title_zh}</h2>
                    {eveningScript.framework_outline_zh && (
                      <div className="mt-1 text-xs font-medium text-[#174eb0]">
                        大纲结构：{eveningScript.framework_outline_zh}
                      </div>
                    )}
                    {eveningScript.context_zh && (
                      <p className="mt-1 text-xs text-slate-500">{eveningScript.context_zh}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 lg:hidden">
                    <button
                      type="button"
                      onClick={() => {
                        setBlindMode((v) => !v);
                        setPeekIds({});
                      }}
                      className={`btn-secondary !min-h-[34px] !px-3 !text-xs ${
                        blindMode ? "!border-amber-300 !bg-amber-50 !text-amber-900" : ""
                      }`}
                    >
                      {blindMode ? <BookOpen className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      {blindMode ? "显示原文" : "遮住原文"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenOrGenerateEvening(true)}
                      className="btn-tertiary"
                      title="自动轮换到另一套表达大纲重新生成"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      换套大纲
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomScriptErr(null);
                        setCustomScriptOpen((v) => !v);
                      }}
                      className="btn-tertiary"
                      title="直接粘贴自己的英文口语文本"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      粘贴文本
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

                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl bg-[#f4f6f9] p-3 lg:hidden">
                    <button
                      type="button"
                      disabled={eveningAudioLoading}
                      onClick={() => void handleToggleEveningFullPlay()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white shadow-xs hover:bg-sky-700 disabled:opacity-60"
                    >
                      {eveningAudioLoading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : eveningAudioPlaying ? (
                        <Pause className="h-4 w-4" />
                      ) : (
                        <Volume2 className="h-4 w-4" />
                      )}
                      {eveningAudioLoading
                        ? "正在合成美音…"
                        : eveningAudioPlaying
                        ? "暂停播放"
                        : "听整段美音示范"}
                    </button>
                    <button
                      type="button"
                      disabled={drillingStudio}
                      onClick={() => {
                        stopEveningFullPlayer();
                        void handleLaunchEveningStudio("evening_full");
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white px-4 text-xs font-semibold text-slate-800 ring-1 ring-slate-200 hover:bg-sky-50 hover:text-sky-800 disabled:opacity-50"
                    >
                      {drillingStudio ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <AudioWaveform className="h-3.5 w-3.5 text-sky-600" />
                      )}
                      {existingEveningDrill ? "直接进入美音工作台 · 继续精修" : "导入美音工作台 · 录音精修这段"}
                    </button>
                  </div>

                  <div className="mt-5 space-y-3">
                    {eveningScript.sentences.map((s, idx) => {
                      const revealed = !blindMode || Boolean(peekIds[s.id]);
                      const range = sentenceOffsets[idx];
                      const isSentenceActive = Boolean(
                        eveningAudioPlaying &&
                          eveningTimeMs !== null &&
                          eveningAudioMeta &&
                          eveningAudioMeta.wordTimings.length > 0 &&
                          range &&
                          eveningAudioMeta.wordTimings.some(
                            (w) =>
                              w.char_start >= range.start &&
                              w.char_start < range.end &&
                              eveningTimeMs >= w.start_ms &&
                              eveningTimeMs <= w.end_ms + 140
                          )
                      );
                      return (
                        <div
                          key={s.id}
                          className={`rounded-2xl border px-4 py-3.5 transition ${
                            isSentenceActive
                              ? "border-sky-300 bg-sky-50/50 shadow-xs"
                              : "border-slate-200/80 bg-white hover:border-sky-200"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              {(s.step_zh || s.frame_en) && (
                                <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                                  {s.step_zh && (
                                    <span className="rounded-md bg-[#eaf2ff] px-2 py-0.5 font-semibold text-[#174eb0]">
                                      {idx + 1}. {s.step_zh}
                                    </span>
                                  )}
                                  {s.frame_en && (
                                    <span
                                      lang="en"
                                      className="rounded-md bg-[#f8f9fb] px-2 py-0.5 font-mono text-[11.5px] font-medium text-slate-600 ring-1 ring-[#e5e8ee]"
                                    >
                                      {s.frame_en}
                                    </span>
                                  )}
                                </div>
                              )}
                              {revealed ? (
                                <p lang="en" className="text-[16.5px] leading-[1.68] text-[#142037]">
                                  {renderHighlightedSentence(
                                    s.en,
                                    s.highlight,
                                    range?.start,
                                    eveningAudioMeta?.wordTimings,
                                    eveningAudioPlaying ? eveningTimeMs : null
                                  )}
                                </p>
                              ) : (
                                <div className="space-y-1.5">
                                  <div className="text-sm font-medium text-[#142037]">
                                    {s.step_zh ? s.zh : `${idx}. ${s.zh}`}
                                  </div>
                                  {s.highlight && !s.frame_en && (
                                    <div className="inline-flex items-center gap-1 rounded-lg bg-[#eaf2ff] px-2.5 py-0.5 text-xs font-semibold text-[#174eb0]">
                                      骨架提示：<span lang="en">{s.highlight}</span>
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
                                onClick={() => playEveningAudio(s.id, s.en, idx)}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-sky-50 hover:text-sky-700"
                                title="听这一句美音"
                              >
                                <Volume2 className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                disabled={drillingStudio}
                                onClick={() => {
                                  stopEveningFullPlayer();
                                  void handleLaunchEveningStudio(s.id);
                                }}
                                className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 hover:bg-sky-50 hover:text-sky-700 disabled:opacity-40"
                                title="把这一句送进美音工作台做单句录音精修"
                              >
                                精修这句
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#e5e8ee] pt-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowTonightChallenge((v) => !v);
                          if (!showTonightChallenge && !tonightSpeak && !loadingTonight) {
                            void handleStartTonightSpeak(false);
                          }
                        }}
                        className="btn-secondary"
                      >
                        <Mic className="h-3.5 w-3.5 text-[#1d5fd1]" />
                        {showTonightChallenge ? "收起脱稿挑战" : "熟了？开启脱稿新情景挑战"}
                      </button>
                      <span className="text-xs text-slate-400">已自动保存，随时回来听读</span>
                    </div>
                    <button
                      type="button"
                      disabled={finishing}
                      onClick={onFinishSession}
                      className="btn-primary"
                    >
                      {finishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      今日收工
                    </button>
                  </div>
                </div>
              )}
          </section>
        </div>
      )}
        </div>

        {/* ==================== DESKTOP RIGHT STICKY RAIL ==================== */}
        <aside className="hidden space-y-4 lg:sticky lg:top-20 lg:block">
          {tab !== "evening" ? (
            <>
              {/* Progress Overview Card */}
              <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">本轮巩固进度</span>
                  {targets.length > 0 && (
                    <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700">
                      {targets.length} 个真实错点
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setTab("stage1");
                      onModeChange?.("practice");
                    }}
                    className={`rounded-xl border px-2.5 py-2 transition ${
                      tab === "stage1"
                        ? "border-sky-300 bg-sky-50/70 text-sky-900"
                        : "border-slate-100 bg-slate-50/70 text-slate-600 hover:border-slate-200"
                    }`}
                  >
                    <div className="text-[11px] font-medium">3A 快练</div>
                    <div className="mt-0.5 font-mono text-sm font-bold">
                      {s1PassedCount}/{stage1Items.length}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab("stage2");
                      onModeChange?.("practice");
                    }}
                    className={`rounded-xl border px-2.5 py-2 transition ${
                      tab === "stage2"
                        ? "border-sky-300 bg-sky-50/70 text-sky-900"
                        : "border-slate-100 bg-slate-50/70 text-slate-600 hover:border-slate-200"
                    }`}
                  >
                    <div className="text-[11px] font-medium">3B 造句</div>
                    <div className="mt-0.5 font-mono text-sm font-bold">
                      {s2PassedCount}/{stage2Items.length}
                    </div>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpenOrGenerateEvening(false)}
                  className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/70 px-3 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                >
                  <Moon className="h-3.5 w-3.5" />
                  {eveningScript ? "进入晚间 30 秒短文 →" : "生成晚间 30 秒短文 →"}
                </button>
              </div>

              {/* Anti-Spoiler Target Notes Drawer inside Right Rail */}
              {targets.length > 0 && (
                <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowTargetNotes((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-bold text-slate-800 hover:text-sky-700"
                    >
                      {showTargetNotes ? (
                        <ChevronUp className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      )}
                      错点笔记（{showTargetNotes ? "收起" : "防剧透已收起"}）
                    </button>
                  </div>

                  {showTargetNotes ? (
                    <div className="mt-3 space-y-2 max-h-[380px] overflow-y-auto pr-0.5">
                      {targets.map((t) => (
                        <div key={t.id} className="rounded-xl bg-slate-50/90 px-3 py-2 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {t.from_tab_assist && (
                              <span className="rounded bg-[#eaf2ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#174eb0]">
                                Tab 救场
                              </span>
                            )}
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
                  ) : (
                    <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                      做题时默认收起错点清单防止剧透；需要复盘或针对某条错点加练时点上方展开。
                    </p>
                  )}

                  <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-[11px]">
                    <button
                      type="button"
                      disabled={loadingInit}
                      onClick={() => void triggerStartPractice(true, false)}
                      className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline"
                    >
                      <Plus className="h-3 w-3" />
                      补充新错点
                    </button>
                    <button
                      type="button"
                      disabled={loadingInit}
                      onClick={() => void triggerStartPractice(true, true)}
                      className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-600"
                    >
                      <RefreshCw className="h-3 w-3" />
                      重置题包
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Evening Script Control Panel — always visible as soon as script is ready */}
              {eveningScript ? (
                <div className="studio-card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800">
                      <Moon className="h-3.5 w-3.5 text-sky-600" />
                      晚练控制台
                    </span>
                    <div className="flex items-center gap-1.5">
                      {existingEveningDrill && (
                        <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80">
                          已导入工作台
                        </span>
                      )}
                      <span className="text-[11px] text-slate-400">
                        {eveningAudioMeta
                          ? `${Math.round(eveningAudioMeta.durationSec)} 秒`
                          : `约 ${eveningScript.est_seconds || 30} 秒`}
                      </span>
                    </div>
                  </div>

                  {existingEveningDrill ? (
                    <>
                      {/* Already imported: jump STRAIGHT into 美音工作台 as #1 primary action! */}
                      <button
                        type="button"
                        disabled={drillingStudio}
                        onClick={() => {
                          stopEveningFullPlayer();
                          void handleLaunchEveningStudio("evening_full");
                        }}
                        className="btn-primary w-full"
                      >
                        {drillingStudio ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <AudioWaveform className="h-4 w-4" />
                        )}
                        直接进入美音工作台 · 继续精修
                      </button>

                      <button
                        type="button"
                        disabled={eveningAudioLoading}
                        onClick={() => void handleToggleEveningFullPlay()}
                        className="btn-secondary w-full"
                      >
                        {eveningAudioLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : eveningAudioPlaying ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" />
                        )}
                        {eveningAudioLoading
                          ? `正在用 ${eveningTtsProvider === "gemini_tts" ? "Gemini 3.8" : eveningTtsProvider === "elevenlabs" ? "ElevenLabs" : "Azure"} 合成…`
                          : eveningAudioPlaying
                          ? "暂停播放"
                          : "听整段美音示范"}
                      </button>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setBlindMode((v) => !v);
                            setPeekIds({});
                          }}
                          className={`btn-secondary !min-h-[34px] !px-2.5 !text-xs ${
                            blindMode ? "!border-amber-300 !bg-amber-50 !text-amber-900" : ""
                          }`}
                        >
                          {blindMode ? <BookOpen className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                          {blindMode ? "显示原文" : "遮住原文"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowEveningSettings((v) => !v)}
                          className="btn-secondary !min-h-[34px] !px-2.5 !text-xs"
                        >
                          {showEveningSettings ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          调整短文/声音
                        </button>
                      </div>

                      {showEveningSettings && (
                        <div className="space-y-3 border-t border-slate-100 pt-3">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                              <span>美音引擎</span>
                              <span className="font-normal text-slate-400">
                                {eveningTtsProvider === "gemini_tts"
                                  ? `自然流畅 · ${unit.capabilities?.gemini_tts_voice || "Schedar"}`
                                  : eveningTtsProvider === "elevenlabs"
                                  ? "支持逐词同步"
                                  : "标准美音"}
                              </span>
                            </div>
                            <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#f1f4f8] p-1">
                              {(
                                [
                                  { id: "gemini_tts", label: "Gemini 3.8", ready: unit.capabilities?.gemini_tts_ready !== false },
                                  { id: "elevenlabs", label: "ElevenLabs", ready: unit.capabilities?.elevenlabs_ready !== false },
                                  { id: "azure", label: "Azure", ready: unit.capabilities?.azure_ready !== false },
                                ] as const
                              ).map((eng) => {
                                const active = eveningTtsProvider === eng.id;
                                return (
                                  <button
                                    key={eng.id}
                                    type="button"
                                    disabled={!eng.ready || eveningAudioLoading}
                                    onClick={() => handleSelectEveningTtsProvider(eng.id)}
                                    title={eng.ready ? `切换为 ${eng.label}` : `尚未在设置页配置 ${eng.label}`}
                                    className={`rounded-lg py-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
                                      active
                                        ? "bg-white text-[#174eb0] shadow-xs"
                                        : "text-slate-600 hover:text-[#142037]"
                                    }`}
                                  >
                                    {eng.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                              <span>循序进阶时长</span>
                              <span className="font-normal text-slate-400">自动轮换大纲</span>
                            </div>
                            <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#f1f4f8] p-1">
                              {(
                                [
                                  { id: "30s", label: "30s 起步" },
                                  { id: "45s", label: "45s 进阶" },
                                  { id: "60s", label: "60s 成段" },
                                ] as const
                              ).map((opt) => {
                                const active = (eveningScript.duration_tier || durationTier) === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    disabled={loadingEvening}
                                    onClick={() => handleSelectDurationTier(opt.id)}
                                    className={`rounded-lg py-1.5 text-[11.5px] font-semibold transition ${
                                      active
                                        ? "bg-white text-[#174eb0] shadow-xs"
                                        : "text-slate-600 hover:text-[#142037]"
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={loadingEvening}
                              onClick={() => void handleOpenOrGenerateEvening(true)}
                              className="btn-secondary !min-h-[34px] !px-2.5 !text-xs"
                              title="自动轮换一套不同的可迁移表达大纲"
                            >
                              <RefreshCw className={`h-3.5 w-3.5 ${loadingEvening ? "animate-spin" : ""}`} />
                              换套大纲
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCustomScriptErr(null);
                                setCustomScriptOpen((v) => !v);
                              }}
                              className="btn-secondary !min-h-[34px] !px-2.5 !text-xs"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              粘贴文本
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={eveningAudioLoading}
                        onClick={() => void handleToggleEveningFullPlay()}
                        className="btn-primary w-full"
                      >
                        {eveningAudioLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : eveningAudioPlaying ? (
                          <Pause className="h-4 w-4" />
                        ) : (
                          <Volume2 className="h-4 w-4" />
                        )}
                        {eveningAudioLoading
                          ? `正在用 ${eveningTtsProvider === "gemini_tts" ? "Gemini 3.8" : eveningTtsProvider === "elevenlabs" ? "ElevenLabs" : "Azure"} 合成…`
                          : eveningAudioPlaying
                          ? "暂停播放"
                          : "听整段美音示范"}
                      </button>

                      {/* Inline TTS Engine Switcher (Gemini 3.8 vs ElevenLabs vs Azure) */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                          <span>美音引擎</span>
                          <span className="font-normal text-slate-400">
                            {eveningTtsProvider === "gemini_tts"
                              ? `自然流畅 · ${unit.capabilities?.gemini_tts_voice || "Schedar"}`
                              : eveningTtsProvider === "elevenlabs"
                              ? "支持逐词同步"
                              : "标准美音"}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#f1f4f8] p-1">
                          {(
                            [
                              { id: "gemini_tts", label: "Gemini 3.8", ready: unit.capabilities?.gemini_tts_ready !== false },
                              { id: "elevenlabs", label: "ElevenLabs", ready: unit.capabilities?.elevenlabs_ready !== false },
                              { id: "azure", label: "Azure", ready: unit.capabilities?.azure_ready !== false },
                            ] as const
                          ).map((eng) => {
                            const active = eveningTtsProvider === eng.id;
                            return (
                              <button
                                key={eng.id}
                                type="button"
                                disabled={!eng.ready || eveningAudioLoading}
                                onClick={() => handleSelectEveningTtsProvider(eng.id)}
                                title={eng.ready ? `切换为 ${eng.label}` : `尚未在设置页配置 ${eng.label}`}
                                className={`rounded-lg py-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
                                  active
                                    ? "bg-white text-[#174eb0] shadow-xs"
                                    : "text-slate-600 hover:text-[#142037]"
                                }`}
                              >
                                {eng.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Progressive Duration Tier Selector (30s -> 45s -> 60s) */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                          <span>循序进阶时长</span>
                          <span className="font-normal text-slate-400">自动轮换大纲</span>
                        </div>
                        <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#f1f4f8] p-1">
                          {(
                            [
                              { id: "30s", label: "30s 起步" },
                              { id: "45s", label: "45s 进阶" },
                              { id: "60s", label: "60s 成段" },
                            ] as const
                          ).map((opt) => {
                            const active = (eveningScript.duration_tier || durationTier) === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={loadingEvening}
                                onClick={() => handleSelectDurationTier(opt.id)}
                                className={`rounded-lg py-1.5 text-[11.5px] font-semibold transition ${
                                  active
                                    ? "bg-white text-[#174eb0] shadow-xs"
                                    : "text-slate-600 hover:text-[#142037]"
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={drillingStudio}
                        onClick={() => {
                          stopEveningFullPlayer();
                          void handleLaunchEveningStudio("evening_full");
                        }}
                        className="btn-secondary w-full"
                      >
                        {drillingStudio ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1d5fd1]" />
                        ) : (
                          <AudioWaveform className="h-3.5 w-3.5 text-[#1d5fd1]" />
                        )}
                        导入美音工作台 · 录音精修
                      </button>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setBlindMode((v) => !v);
                            setPeekIds({});
                          }}
                          className={`btn-secondary !min-h-[34px] !px-2.5 !text-xs ${
                            blindMode ? "!border-amber-300 !bg-amber-50 !text-amber-900" : ""
                          }`}
                        >
                          {blindMode ? <BookOpen className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                          {blindMode ? "显示原文" : "遮住原文"}
                        </button>
                        <button
                          type="button"
                          disabled={loadingEvening}
                          onClick={() => void handleOpenOrGenerateEvening(true)}
                          className="btn-secondary !min-h-[34px] !px-2.5 !text-xs"
                          title="自动轮换一套不同的可迁移表达大纲"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${loadingEvening ? "animate-spin" : ""}`} />
                          换套大纲
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setCustomScriptErr(null);
                          setCustomScriptOpen((v) => !v);
                        }}
                        className="btn-tertiary w-full"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        粘贴我的英文口语文本
                      </button>
                    </>
                  )}

                  {/* Reusable Transferable Outline Card */}
                  {eveningScript.sentences.some((s) => s.frame_en) && (
                    <div className="border-t border-[#e5e8ee] pt-3">
                      <button
                        type="button"
                        onClick={() => setShowTransferCard((v) => !v)}
                        className="flex w-full items-center justify-between text-left text-[12px] font-semibold text-[#174eb0] hover:underline"
                      >
                        <span>脱题万能大纲卡（换话题套用）</span>
                        {showTransferCard ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                      {showTransferCard && (
                        <div className="mt-2 space-y-1.5 rounded-xl bg-[#f8f9fb] p-2.5 text-[11.5px] border border-[#e5e8ee]">
                          {eveningScript.sentences.map((s, idx) => (
                            <div key={`tr-${s.id}`} className="leading-snug">
                              <span className="font-semibold text-[#174eb0]">{idx + 1}. {s.step_zh || "步骤"}：</span>
                              <span lang="en" className="font-mono text-[#142037]">{s.frame_en || s.highlight || "…"}</span>
                            </div>
                          ))}
                          {eveningScript.transfer_example_zh && (
                            <p className="mt-1.5 border-t border-[#e5e8ee] pt-1.5 text-[11px] leading-relaxed text-slate-500">
                              {eveningScript.transfer_example_zh}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {eveningScript.used_phrases && eveningScript.used_phrases.length > 0 && (
                    <div className="border-t border-slate-100 pt-3">
                      <div className="mb-1.5 text-[11px] font-semibold text-slate-500">已串入核心搭配</div>
                      <div className="flex flex-wrap gap-1.5">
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
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs text-xs leading-relaxed text-slate-500 space-y-3">
                  <div>
                    <div className="font-bold text-slate-800">今晚开口节奏</div>
                    <ol className="mt-2 space-y-1.5 list-decimal pl-4">
                      <li>不看范文，先用自己的话讲 2–3 句观点</li>
                      <li>看 1 处最关键的修正，再听自然美音示范</li>
                      <li>回应新情况并主动追问，最后顺着对方再接一句</li>
                    </ol>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomScriptErr(null);
                      setCustomScriptOpen((v) => !v);
                    }}
                    className="inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 hover:border-sky-200 hover:bg-sky-50/60 hover:text-sky-800"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    已有 30s 文本？直接粘贴练
                  </button>
                </div>
              )}
            </>
          )}

          {/* Reused Article Vocab Card (shared in right rail for both ③ & ④) */}
          {usedArticleVocabs.length > 0 && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                学以致用：本文生词（{usedArticleVocabs.length}）
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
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
        </aside>
      </div>
    </div>
  );
};
