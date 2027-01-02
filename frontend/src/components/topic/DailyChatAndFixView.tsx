import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Eye,
  EyeOff,
  HelpCircle,
  Keyboard,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Plus,
  Sparkles,
  Square,
  Star,
  Volume2,
  Wand2,
  X,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import type {
  ChatAssistResult,
  DayPackVocabItem,
  DrillVariant,
  SpokenBlockItem,
  TopicUnit,
  TurnDeepExplain,
  TurnMicroPolish,
  TurnScaffold,
  TurnScaffoldChunk,
  WordDiffOp,
} from "../../types/topics";
import { TargetedPracticeView } from "./TargetedPracticeView";

export interface SharedVoiceState {
  recording: boolean;
  requesting: boolean;
  recordingOrRequesting: boolean;
  seconds: number;
  level: number;
  error: string | null;
  setError: (e: string | null) => void;
  stop: (cancel?: boolean) => void;
}

interface DailyChatAndFixViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  voice: SharedVoiceState;
  activeVoicePurpose: "home_first" | "chat" | "transfer" | null;
  uploadingDraft: boolean;
  transcribing: boolean;
  chatDraftText: string;
  setChatDraftText: (s: string) => void;
  transferDraftText: string;
  setTransferDraftText: (s: string) => void;
  initialTypingMode?: boolean;
  focusCardId?: string | null;
  onFocusCardChange?: (cardId: string | null) => void;
  workspaceTab?: "chat" | "practice" | "evening";
  onChangeWorkspaceTab?: (tab: "chat" | "practice" | "evening") => void;
  hideTopBar?: boolean;
  onStartVoice: (purpose: "chat" | "transfer") => void;
  onUnitUpdated: (u: TopicUnit) => void;
  onLeave: () => void;
  onFinishDone: (summaryText: string) => void;
  onLaunchSingleDrill: (cardId: string, variant: DrillVariant) => Promise<void>;
  onError: (err: unknown, retry?: () => Promise<void> | void) => void;
}

const DAILY_MAX_TURNS = 30;

function renderPunctuationAwareDiff(ops: WordDiffOp[]) {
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

function wordUsedInChat(word: string, allLearnerTextLower: string): boolean {
  const clean = word.trim().toLowerCase();
  if (!clean || !allLearnerTextLower) return false;
  if (allLearnerTextLower.includes(clean)) return true;
  if (clean.length >= 5 && (clean.endsWith("s") || clean.endsWith("e"))) {
    const stem = clean.slice(0, -1);
    return new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[a-z]{0,3}\\b`).test(allLearnerTextLower);
  }
  return false;
}

function chunkUsedInChat(ch: TurnScaffoldChunk, allLearnerTextLower: string): boolean {
  if (!allLearnerTextLower) return false;
  const low = allLearnerTextLower.replace(/’/g, "'").replace(/\s+/g, " ").trim();
  const bid = ch.id || "";
  // V2.8: Mirror backend slot-replacement regexes 1:1 so "How does the new plan work?" lights up identically!
  if (bid === "how_long_much") return /\bhow\s+(?:long|much)\s+(?:would|does|did|will|is|are)\b/.test(low);
  if (bid === "how_does_work") return /\bhow\s+(?:does|do|did)\b.{1,40}\bwork\b/.test(low);
  if (bid === "instead_of") return /\binstead of\b/.test(low);
  if (bid === "boils_down_to") return /\bboils?\s+down\s+to\b/.test(low);
  if (bid === "plus_add") return /(?:^|[.!?]\s*)plus\b/.test(low);
  if (bid === "makes_sense_but") return /\bmakes?\s+sense\b/.test(low);
  if (bid === "i_get_that_but") return /\bi\s+get\s+that\b/.test(low);
  if (bid === "not_sure_if") return /\bnot\s+sure\s+(?:if|whether)\b/.test(low);
  if (bid === "depends_on") {
    if (/\bdepends?\s+on\s+(?:to|of|for|in|at)\b/.test(low)) return false;
    return /\bdepends?\s+on\s+[a-z]/.test(low);
  }
  if (bid === "reason_is") return /\bthe\s+reason\s+is\b/.test(low);
  if (bid === "for_me_main") return /\bthe\s+main\s+thing\s+is\b/.test(low);
  if (bid === "my_worry_is") return /\bmy\s+worry\s+is\b/.test(low);
  if (bid === "only_problem") return /\bthe\s+only\s+problem\s+is\b/.test(low);

  const rawCore = (ch.speak || ch.phrase || "")
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/\.\.\./g, " ")
    .replace(/[?,!.;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!rawCore) return false;
  if (rawCore.split(" ").length >= 2 && new RegExp(`\\b${rawCore.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(low)) {
    return true;
  }
  const firstTwo = rawCore.split(" ").slice(0, 3).join(" ");
  if (firstTwo.length >= 6 && firstTwo.includes(" ") && low.includes(firstTwo)) return true;
  return false;
}

function maskPhraseForStage2(phrase: string): string {
  // Mask one key content word (>3 letters) to create a gentle active-recall cloze: "My ______ is that ..."
  const tokens = phrase.split(/(\s+)/);
  let masked = false;
  const skip = new Set(["that", "this", "with", "from", "have", "what", "could", "would", "should", "there", "really", "always", "might"]);
  return tokens
    .map((tok) => {
      if (masked) return tok;
      const clean = tok.replace(/[^a-zA-Z]/g, "").toLowerCase();
      if (clean.length >= 4 && !skip.has(clean) && !tok.includes("[")) {
        masked = true;
        return tok.replace(/[a-zA-Z]+/, "______");
      }
      return tok;
    })
    .join("");
}

function renderUniversalPhrase(phrase: string) {
  const parts = phrase.split(/(\[[^\]]+\])/g);
  return parts.map((part, i) => {
    if (part.startsWith("[") && part.endsWith("]")) {
      return (
        <span
          key={i}
          className="mx-0.5 inline-block rounded bg-sky-100/85 px-1.5 py-0 text-[10.5px] font-medium text-sky-800"
        >
          {part.slice(1, -1)}
        </span>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

export const DailyChatAndFixView: React.FC<DailyChatAndFixViewProps> = ({
  unit,
  audioFocus,
  voice,
  activeVoicePurpose,
  uploadingDraft,
  transcribing,
  chatDraftText,
  setChatDraftText,
  initialTypingMode,
  workspaceTab,
  onChangeWorkspaceTab,
  hideTopBar = false,
  onStartVoice,
  onUnitUpdated,
  onLeave,
  onFinishDone,
  onLaunchSingleDrill,
  onError,
}) => {
  const chat = unit.snapshot.chat;
  const turns = chat.turns || [];
  const learnerTurns = turns.filter((t) => t.role === "learner" && !t.excluded);
  const coachTurns = turns.filter((t) => t.role === "coach");
  const latestCoach = coachTurns[coachTurns.length - 1] || null;
  const hasPractice = Boolean(unit.snapshot.practice?.targets?.length);
  const hasEveningScript = Boolean(unit.snapshot.practice?.evening_script?.sentences?.length);

  const chatDraft =
    unit.snapshot.drafts_by_purpose?.chat ||
    (unit.snapshot.draft?.purpose === "chat" ? unit.snapshot.draft : null);

  const [internalStep, setInternalStep] = useState<"chat" | "fix">(() => {
    const h = new Date().getHours();
    if (hasEveningScript && (h >= 18 || h < 6)) return "fix";
    if (hasPractice && (unit.stage === "review" || unit.stage === "transfer" || unit.stage === "drill")) return "fix";
    return "chat";
  });
  const step: "chat" | "fix" = workspaceTab ? (workspaceTab === "chat" ? "chat" : "fix") : internalStep;
  const setStep = (next: "chat" | "fix") => {
    setInternalStep(next);
    if (onChangeWorkspaceTab) {
      onChangeWorkspaceTab(next === "chat" ? "chat" : "practice");
    }
  };
  // Daytime reading -> default typing mode (quiet at work); evening voice entry -> voice mode
  const [typingMode, setTypingMode] = useState<boolean>(() => {
    if (initialTypingMode !== undefined) return initialTypingMode;
    const h = new Date().getHours();
    return Boolean(unit.snapshot.reading) && h >= 6 && h < 18;
  });
  const [showScaffold, setShowScaffold] = useState(true);
  const [localScaffolds, setLocalScaffolds] = useState<Record<string, TurnScaffold>>({});
  const [loadingScaffoldFor, setLoadingScaffoldFor] = useState<string | null>(null);
  const [localPolishes, setLocalPolishes] = useState<Record<string, TurnMicroPolish>>({});
  const [polishingTurnIds, setPolishingTurnIds] = useState<Record<string, boolean>>({});
  const [masteredVocabIds, setMasteredVocabIds] = useState<Record<string, boolean>>({});

  const [textInput, setTextInput] = useState("");
  const [composing, setComposing] = useState(false);
  const [sending, setSending] = useState(false);
  const [fetchingCoach, setFetchingCoach] = useState(false);
  const [hintLoading, setHintLoading] = useState(false);
  const [activeHint, setActiveHint] = useState<{ starter: string; note_zh: string } | null>(null);
  const [finishing, setFinishing] = useState(false);

  // Live always-on "Help Me" co-pilot (auto-triggers on pause or Tab / Help me click)
  const [autoAssist, setAutoAssist] = useState(false);
  const [assistLoading, setAssistLoading] = useState(false);
  const [assistData, setAssistData] = useState<ChatAssistResult | null>(null);
  const [assistModelTag, setAssistModelTag] = useState<string>("");
  const [assistShowFullRef, setAssistShowFullRef] = useState(false);
  const [inlineFixNotice, setInlineFixNotice] = useState<string | null>(null);
  const [expandedPolishIds, setExpandedPolishIds] = useState<Record<string, boolean>>({});
  const [deepExplainingIds, setDeepExplainingIds] = useState<Record<string, boolean>>({});
  const [localDeepExplains, setLocalDeepExplains] = useState<Record<string, TurnDeepExplain>>({});
  const [expandedDeepIds, setExpandedDeepIds] = useState<Record<string, boolean>>({});
  const [savedUpgradeKeys, setSavedUpgradeKeys] = useState<Record<string, boolean>>({});
  const assistGenRef = useRef(0);
  const lastAssistedDraftRef = useRef<string>("__init__");
  const pendingRescuesRef = useRef<
    { kind: "inline_fix" | "phrase_rescue"; before?: string; after: string; reason_zh?: string }[]
  >([]);
  const shownAssistsThisTurnRef = useRef<ChatAssistResult[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Click-to-explain any word inside an AI partner bubble
  const [bubbleWordLookup, setBubbleWordLookup] = useState<{
    turnId: string;
    word: string;
    loading: boolean;
    item?: DayPackVocabItem;
    error?: string;
  } | null>(null);

  // Intent-categorized spoken blocks catalog + live proficiency + favorites + progressive hint fading + personal capture
  const [spokenBlocks, setSpokenBlocks] = useState<SpokenBlockItem[]>([]);
  const [scaffoldTab, setScaffoldTab] = useState<string>("recommended");
  const [expandedBlockKey, setExpandedBlockKey] = useState<string | null>(null);
  const [revealedBlockIds, setRevealedBlockIds] = useState<Record<string, boolean>>({});
  const [expandAllRec, setExpandAllRec] = useState(false);
  const [quickPhraseInput, setQuickPhraseInput] = useState("");
  const [savingQuickPhrase, setSavingQuickPhrase] = useState(false);
  const [savedPolishTurns, setSavedPolishTurns] = useState<Record<string, boolean>>({});
  const [editingSaveTurnId, setEditingSaveTurnId] = useState<string | null>(null);
  const [editingSavePhrase, setEditingSavePhrase] = useState("");

  const suggestReusablePrefix = (fullSentence: string): string => {
    const clean = fullSentence.trim().replace(/[.!?]+$/, "");
    const words = clean.split(/\s+/);
    if (words.length <= 6) return clean;
    return `${words.slice(0, 5).join(" ")} ...`;
  };

  const handleSavePersonalPhrase = async (phrase: string, meaningZh = "", exampleEn = "", sourceNote = "今日想用") => {
    const clean = phrase.trim();
    if (clean.length < 3 || savingQuickPhrase) return;
    setSavingQuickPhrase(true);
    try {
      await topicsApi.createPersonalSpokenBlock({
        phrase: clean,
        meaning_zh: meaningZh,
        example_en: exampleEn,
        source_note: sourceNote,
      });
      setQuickPhraseInput("");
      loadSpokenBlocks();
    } catch (err) {
      onError(err);
    } finally {
      setSavingQuickPhrase(false);
    }
  };

  const loadSpokenBlocks = () => {
    topicsApi
      .listSpokenBlocks()
      .then((res) => {
        if (res.ok && Array.isArray(res.items)) {
          setSpokenBlocks(res.items);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadSpokenBlocks();
  }, []);

  const spokenBlockById = useMemo(() => {
    const m: Record<string, SpokenBlockItem> = {};
    for (const b of spokenBlocks) m[b.id] = b;
    return m;
  }, [spokenBlocks]);

  const handleToggleFavoriteBlock = async (blockId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSpokenBlocks((prev) =>
      prev.map((b) => (b.id === blockId ? { ...b, is_favorite: !b.is_favorite } : b))
    );
    try {
      const res = await topicsApi.toggleSpokenBlockFavorite(blockId);
      setSpokenBlocks((prev) =>
        prev.map((b) =>
          b.id === blockId
            ? {
                ...b,
                is_favorite: res.is_favorite,
                used_count: res.used_count,
                distinct_days: res.distinct_days,
                mastery_score: res.mastery_score,
                mastery_level: res.mastery_level,
                mastery_label_zh: res.mastery_label_zh,
              }
            : b
        )
      );
    } catch {
      loadSpokenBlocks();
    }
  };

  const tailRef = useRef<HTMLDivElement | null>(null);
  const openingAttemptedRef = useRef<string | null>(null);
  const scaffoldAttemptedRef = useRef<Set<string>>(new Set());
  const unitRef = useRef(unit);
  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  // Safety guard: auto-open Turn 0 so the AI ALWAYS greets & starts the topic first!
  const triggerInitialOpening = async (forceFreshKey = false) => {
    const cur = unitRef.current;
    if (!cur || fetchingCoach || (cur.snapshot.chat.turns || []).length > 0) return;
    setFetchingCoach(true);
    try {
      const packId = cur.snapshot.daily?.pack?.id;
      const hasContext = Boolean(
        cur.snapshot.reading?.text ||
          (cur.snapshot.source?.raw_text || "").trim() ||
          (cur.snapshot.source?.input || "").trim()
      );
      const opts = packId
        ? { openingId: `pack_${packId}`, dailyMode: true }
        : hasContext
        ? { dailyMode: true }
        : { openingId: "open_dentist_v1", dailyMode: true };
      const idemKey = forceFreshKey
        ? `daily-auto-open-${cur.id}-r${cur.revision}-${Date.now()}`
        : `daily-auto-open-${cur.id}-r${cur.revision}`;
      const nextUnit = await topicsApi.createQuestion(
        cur.id,
        null,
        cur.revision,
        idemKey,
        "mixed",
        false,
        opts
      );
      onUnitUpdated(nextUnit);
    } catch (err) {
      onError(err);
    } finally {
      setFetchingCoach(false);
    }
  };

  useEffect(() => {
    if (step !== "chat") return;
    if (turns.length > 0) return;
    const attemptSig = `${unit.id}:r${unit.revision}`;
    if (openingAttemptedRef.current === attemptSig) return;
    openingAttemptedRef.current = attemptSig;
    void triggerInitialOpening(false);
  }, [step, unit.id, unit.revision, turns.length]);

  // Auto-load (or upgrade legacy v1) 2-part universal reference toolbox for latest coach turn
  useEffect(() => {
    if (step !== "chat" || !showScaffold || chat.locked) return;
    if (!latestCoach || latestCoach.is_closing_reply) return;
    const existing = localScaffolds[latestCoach.id] || latestCoach.scaffold;
    if (existing && (existing.schema_v ?? 1) >= 2) return;
    const key = `${unit.id}:${latestCoach.id}:v2`;
    if (scaffoldAttemptedRef.current.has(key)) return;
    scaffoldAttemptedRef.current.add(key);
    setLoadingScaffoldFor(latestCoach.id);
    topicsApi
      .generateTurnScaffold(unit.id, latestCoach.id, Boolean(existing))
      .then((res) => {
        if (res.scaffold) {
          setLocalScaffolds((prev) => ({ ...prev, [latestCoach.id]: res.scaffold }));
        }
      })
      .catch(() => {
        // Silent — user can still chat or tap refresh
      })
      .finally(() => {
        setLoadingScaffoldFor((cur) => (cur === latestCoach.id ? null : cur));
      });
  }, [step, showScaffold, chat.locked, unit.id, latestCoach?.id, latestCoach?.scaffold]);

  useEffect(() => {
    // P0-06 fix: when parent controls `workspaceTab`, NEVER auto-override it (prevents evening -> practice hijack)!
    if (workspaceTab) return;
    if (hasPractice && (unit.stage === "review" || unit.stage === "transfer" || unit.stage === "drill")) {
      setStep("fix");
    }
  }, [workspaceTab, hasPractice, unit.stage]);

  useEffect(() => {
    if (step === "chat") {
      tailRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [turns.length, step]);

  useEffect(() => {
    return () => {
      audioFocus.stopPlayback();
    };
  }, [audioFocus.stopPlayback]);

  // Aggregate all learner utterances for live "已用出 ✓" feedback on toolbox words
  const allLearnerTextLower = useMemo(
    () =>
      learnerTurns
        .map((t) => (t.edited || t.raw || t.text || "").toLowerCase())
        .join(" "),
    [learnerTurns]
  );

  // Collect all unique article unknown words successfully reused across this chat (学以致用!)
  const usedArticleVocabs = useMemo(() => {
    const map = new Map<string, { id: string; word: string; zh: string }>();
    for (const t of learnerTurns) {
      for (const uv of t.used_vocab_words || []) {
        if (uv.id && !map.has(uv.id)) map.set(uv.id, uv);
      }
    }
    return Array.from(map.values());
  }, [learnerTurns]);

  const activeScaffold: TurnScaffold | null = latestCoach
    ? localScaffolds[latestCoach.id] || latestCoach.scaffold || null
    : null;

  const playCoachLine = (turnId: string, text: string) => {
    const key = `daily-coach:${turnId}`;
    if (unit.capabilities?.tts_ready) {
      void audioFocus.playAsync(
        key,
        async () => {
          try {
            const res = await topicsApi.synthesizeSpeech(unit.id, {
              source_id: turnId,
              variant: "coach",
              voice: unit.capabilities?.default_voice,
            });
            return res.audio_url;
          } catch {
            return null;
          }
        },
        { browserFallbackText: text }
      );
    } else {
      audioFocus.speakBrowser(key, text);
    }
  };

  // P0-02 fix: detect if the latest non-excluded turn is an unanswered learner turn (e.g. /questions failed earlier)
  const lastActiveTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (!turns[i].excluded) return turns[i];
    }
    return null;
  }, [turns]);
  const awaitingCoachRetry = Boolean(
    lastActiveTurn && lastActiveTurn.role === "learner" && !fetchingCoach && !sending && !chat.locked
  );

  const handleRetryCoachReply = async () => {
    if (!lastActiveTurn || lastActiveTurn.role !== "learner" || fetchingCoach) return;
    const cur = unitRef.current;
    const activeCount = (cur.snapshot.chat.turns || []).filter((t) => t.role === "learner" && !t.excluded).length;
    const reachedHardCap = activeCount >= DAILY_MAX_TURNS;
    setFetchingCoach(true);
    try {
      const nextUnit = await topicsApi.createQuestion(
        cur.id,
        lastActiveTurn.id,
        cur.revision,
        `daily-q-${cur.id}-${lastActiveTurn.id}-${reachedHardCap ? "close" : "next"}`,
        "mixed",
        reachedHardCap,
        { dailyMode: true }
      );
      onUnitUpdated(nextUnit);
    } catch (qErr) {
      onError(qErr);
    } finally {
      setFetchingCoach(false);
    }
  };

  // Free-flowing send: NEVER auto-terminates at turn 4! Keeps the RPG flowing up to 30 turns.
  const handleSendChatTurn = async (textToSend: string, draftId?: string | null) => {
    const cleaned = textToSend.trim();
    if (!cleaned || sending || fetchingCoach || awaitingCoachRetry) return;
    const cur = unitRef.current;
    const curCoachTurns = (cur.snapshot.chat.turns || []).filter((t) => t.role === "coach");
    const qId = curCoachTurns[curCoachTurns.length - 1]?.id;
    if (!qId) return;

    setSending(true);
    setActiveHint(null);
    try {
      const revealedList = Object.keys(revealedBlockIds).filter((k) => revealedBlockIds[k]);
      // Collect BOTH clicked Tab rescues AND Tab suggestions the user manually typed into the final message!
      const collectedRescues: {
        kind: "inline_fix" | "phrase_rescue";
        before?: string;
        after: string;
        reason_zh?: string;
      }[] = [...pendingRescuesRef.current];
      const cleanedLow = cleaned.toLowerCase();
      for (const shown of shownAssistsThisTurnRef.current) {
        if (shown.inline_fix?.fixed_span) {
          const fx = shown.inline_fix.fixed_span.trim();
          if (fx.length >= 2 && cleanedLow.includes(fx.toLowerCase())) {
            collectedRescues.push({
              kind: "inline_fix",
              before: shown.inline_fix.wrong_span,
              after: fx,
              reason_zh: shown.inline_fix.reason_zh || "",
            });
          }
        }
        for (const ph of shown.phrases || []) {
          const pe = (ph.en || "").replace(/\.\.\./g, "").trim();
          if (pe.length >= 4 && cleanedLow.includes(pe.toLowerCase())) {
            collectedRescues.push({
              kind: "phrase_rescue",
              before: "",
              after: pe,
              reason_zh: ph.zh || "",
            });
          }
        }
      }
      const dedupRescues: typeof collectedRescues = [];
      const seenR = new Set<string>();
      for (const item of collectedRescues) {
        const k = `${item.kind}::${item.after.trim().toLowerCase()}`;
        if (!item.after.trim() || seenR.has(k)) continue;
        seenR.add(k);
        dedupRescues.push(item);
      }

      const turnRes = await topicsApi.createTurn(
        cur.id,
        draftId
          ? {
              question_id: qId,
              draft_id: draftId,
              edited: cleaned,
              scaffold_visible: showScaffold,
              revealed_block_ids: revealedList,
              assist_rescues: dedupRescues,
            }
          : {
              question_id: qId,
              text: cleaned,
              scaffold_visible: showScaffold,
              revealed_block_ids: revealedList,
              assist_rescues: dedupRescues,
            },
        cur.revision,
        `daily-turn-${cur.id}-${qId}-${Date.now()}`
      );
      const updated = turnRes.unit;
      onUnitUpdated(updated);
      setTextInput("");
      setChatDraftText("");
      setRevealedBlockIds({});
      pendingRescuesRef.current = [];
      shownAssistsThisTurnRef.current = [];
      // Refresh spoken block proficiency counts live after each learner turn!
      loadSpokenBlocks();

      const newLearnerCount = (updated.snapshot.chat.turns || []).filter(
        (t) => t.role === "learner" && !t.excluded
      ).length;
      const latestLearnerId =
        [...(updated.snapshot.chat.turns || [])].reverse().find((t) => t.role === "learner")?.id || null;
      const reachedHardCap = newLearnerCount >= DAILY_MAX_TURNS;

      // Auto-check sentence pattern & grammar immediately in parallel (non-blocking, preserves skeleton)
      if (latestLearnerId) {
        void runPolishTurn(updated.id, latestLearnerId, true);
      }

      setFetchingCoach(true);
      try {
        const nextUnit = await topicsApi.createQuestion(
          updated.id,
          latestLearnerId,
          updated.revision,
          `daily-q-${updated.id}-${latestLearnerId || newLearnerCount}-${reachedHardCap ? "close" : "next"}`,
          "mixed",
          reachedHardCap,
          { dailyMode: true }
        );
        onUnitUpdated(nextUnit);
      } catch (qErr) {
        onError(qErr);
      } finally {
        setFetchingCoach(false);
      }
    } catch (err) {
      onError(err);
    } finally {
      setSending(false);
    }
  };

  const runPolishTurn = async (targetUnitId: string, turnId: string, silent = false) => {
    setPolishingTurnIds((prev) => ({ ...prev, [turnId]: true }));
    try {
      const res = await topicsApi.polishTurn(targetUnitId, turnId);
      setLocalPolishes((prev) => ({ ...prev, [turnId]: res.polish }));
    } catch (err) {
      if (!silent) onError(err);
    } finally {
      setPolishingTurnIds((prev) => {
        if (!prev[turnId]) return prev;
        const next = { ...prev };
        delete next[turnId];
        return next;
      });
    }
  };

  const handleDeepExplainTurn = async (turnId: string, existing?: TurnDeepExplain | null) => {
    if (existing) {
      setExpandedDeepIds((prev) => ({ ...prev, [turnId]: !prev[turnId] }));
      return;
    }
    if (deepExplainingIds[turnId]) return;
    setDeepExplainingIds((prev) => ({ ...prev, [turnId]: true }));
    setExpandedDeepIds((prev) => ({ ...prev, [turnId]: true }));
    try {
      const res = await topicsApi.deepExplainTurn(unit.id, turnId);
      setLocalDeepExplains((prev) => ({ ...prev, [turnId]: res.deep_explain }));
      if (res.unit) onUnitUpdated(res.unit);
    } catch (err) {
      setExpandedDeepIds((prev) => ({ ...prev, [turnId]: false }));
      onError(err);
    } finally {
      setDeepExplainingIds((prev) => ({ ...prev, [turnId]: false }));
    }
  };

  const handlePolishSingleTurn = async (turnId: string) => {
    if (polishingTurnIds[turnId]) return;
    await runPolishTurn(unit.id, turnId, false);
  };

  const handleMarkReusedVocabKnown = async (vocabId: string) => {
    try {
      await topicsApi.patchVocab(vocabId, "mastered");
      setMasteredVocabIds((prev) => ({ ...prev, [vocabId]: true }));
    } catch (err) {
      onError(err);
    }
  };

  const runChatAssist = async (draftOverride?: string, silent = false) => {
    if (!latestCoach || sending || fetchingCoach) return;
    const targetDraft = (draftOverride !== undefined ? draftOverride : textInput).trim();
    const myGen = ++assistGenRef.current;
    lastAssistedDraftRef.current = `${latestCoach.id}::${targetDraft}`;
    setAssistLoading(true);
    try {
      const res = await topicsApi.assistChat(unitRef.current.id, {
        draft: targetDraft,
        question_id: latestCoach.id,
      });
      if (myGen !== assistGenRef.current) return;
      setAssistData(res.assist);
      shownAssistsThisTurnRef.current = [...shownAssistsThisTurnRef.current.slice(-5), res.assist];
      setAssistModelTag(res.model || "");
      setAssistShowFullRef(res.assist.mode === "mixed_rescue");
    } catch (err) {
      if (myGen !== assistGenRef.current) return;
      if (!silent) onError(err);
    } finally {
      if (myGen === assistGenRef.current) setAssistLoading(false);
    }
  };

  // Surgical 1-click inline replacement: replaces ONLY `wrong_span` -> `fixed_span` while keeping user's sentence!
  const handleApplyInlineFix = (wrongSpan: string, fixedSpan: string, reasonZh = "") => {
    const idx = textInput.toLowerCase().indexOf(wrongSpan.toLowerCase());
    if (idx < 0) return;
    const before = textInput.slice(0, idx);
    const after = textInput.slice(idx + wrongSpan.length);
    const needSpaceBefore = before.length > 0 && !/\s$/.test(before) && /^[A-Za-z]/.test(fixedSpan);
    const needSpaceAfter = after.length > 0 && !/^[\s.,!?;:]/.test(after) && /[A-Za-z]$/.test(fixedSpan);
    const nextText = `${before}${needSpaceBefore ? " " : ""}${fixedSpan}${needSpaceAfter ? " " : ""}${after}`;
    setTextInput(nextText);
    pendingRescuesRef.current.push({
      kind: "inline_fix",
      before: wrongSpan,
      after: fixedSpan,
      reason_zh: reasonZh,
    });
    lastAssistedDraftRef.current = `${latestCoach?.id || ""}::${nextText.trim()}`;
    setAssistData((prev) => (prev ? { ...prev, inline_fix: null } : null));
    setInlineFixNotice(`已修正：${wrongSpan} → ${fixedSpan}`);
    window.setTimeout(() => setInlineFixNotice(null), 2600);
    textareaRef.current?.focus();
  };

  const handleAppendChunk = (chunkEn: string, chunkZh = "") => {
    const clean = chunkEn.replace(/\.\.\./g, "").trim();
    if (!clean) return;
    const cur = textInput;
    const needsSpace = cur.length > 0 && !/\s$/.test(cur);
    const next = `${cur}${needsSpace ? " " : ""}${clean} `;
    setTextInput(next);
    pendingRescuesRef.current.push({
      kind: "phrase_rescue",
      before: "",
      after: clean,
      reason_zh: chunkZh,
    });
    textareaRef.current?.focus();
  };

  // Clear live assist when coach advances to a new turn
  useEffect(() => {
    assistGenRef.current += 1;
    setAssistData(null);
    setAssistLoading(false);
    lastAssistedDraftRef.current = "__init__";
    pendingRescuesRef.current = [];
    shownAssistsThisTurnRef.current = [];
  }, [latestCoach?.id]);

  // Optional auto-assist (off by default — Tab is the primary trigger; when enabled, waits a calm 2.5s pause)
  useEffect(() => {
    if (!autoAssist || !typingMode || !latestCoach || sending || fetchingCoach || composing) return;
    const trimmed = textInput.trim();
    if (!trimmed) return;
    const hasZh = /[\u4e00-\u9fff]/.test(trimmed);
    if (!hasZh && trimmed.length < 10) return;
    const sig = `${latestCoach.id}::${trimmed}`;
    if (sig === lastAssistedDraftRef.current) return;

    const timer = window.setTimeout(() => {
      void runChatAssist(trimmed, true);
    }, 2500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textInput, autoAssist, typingMode, latestCoach?.id, sending, fetchingCoach, composing]);

  const handleExplainCoachWord = async (turnId: string, word: string, fullLine: string) => {
    const clean = word.replace(/^[^A-Za-z'-]+|[^A-Za-z'-]+$/g, "").trim();
    if (!clean) return;
    setBubbleWordLookup({ turnId, word: clean, loading: true });
    try {
      const res = await topicsApi.explainWord(unit.id, {
        word: clean,
        sentence: fullLine,
        level: unit.snapshot.reading?.level || "B1+",
      });
      setBubbleWordLookup({ turnId, word: clean, loading: false, item: res.item });
    } catch (err) {
      setBubbleWordLookup({
        turnId,
        word: clean,
        loading: false,
        error: err instanceof Error ? err.message : "暂无法查询该词",
      });
    }
  };

  const renderClickableCoachText = (turnId: string, text: string) => {
    const tokens = text.split(/([A-Za-z][A-Za-z'-]*)/g);
    return tokens.map((tok, idx) => {
      if (/^[A-Za-z][A-Za-z'-]*$/.test(tok)) {
        const isPicked =
          bubbleWordLookup &&
          bubbleWordLookup.turnId === turnId &&
          bubbleWordLookup.word.toLowerCase() === tok.toLowerCase();
        return (
          <span
            key={idx}
            role="button"
            tabIndex={0}
            onClick={() => void handleExplainCoachWord(turnId, tok, text)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void handleExplainCoachWord(turnId, tok, text);
              }
            }}
            className={`cursor-pointer rounded px-0.5 transition hover:bg-sky-100 hover:text-sky-900 ${
              isPicked ? "bg-amber-100 text-amber-950 underline decoration-amber-400" : ""
            }`}
          >
            {tok}
          </span>
        );
      }
      return <React.Fragment key={idx}>{tok}</React.Fragment>;
    });
  };

  const handleRequestHint = async () => {
    if (hintLoading || !latestCoach) return;
    setHintLoading(true);
    try {
      const cur = unitRef.current;
      const res = await topicsApi.requestHint(cur.id, {
        question_id: latestCoach.id,
        type: "starter",
      });
      setActiveHint({ starter: res.starter, note_zh: res.note_zh });
      const fresh = await topicsApi.getTopic(cur.id);
      onUnitUpdated(fresh);
    } catch (err) {
      onError(err);
    } finally {
      setHintLoading(false);
    }
  };

  const handleDiscardDraft = async (draftId: string) => {
    try {
      const cur = unitRef.current;
      await topicsApi.deleteDraft(cur.id, draftId);
      const fresh = await topicsApi.getTopic(cur.id);
      onUnitUpdated(fresh);
      setChatDraftText("");
    } catch (err) {
      onError(err);
    }
  };

  const handleEnterFixStep = () => {
    if (learnerTurns.length === 0) {
      onLeave();
      return;
    }
    audioFocus.stopPlayback();
    setStep("fix");
    window.scrollTo(0, 0);
  };

  const handleFinishSession = async () => {
    if (finishing) return;
    setFinishing(true);
    audioFocus.stopPlayback();
    try {
      const cur = unitRef.current;
      const prac = cur.snapshot.practice;
      const hasPracticeDone = Boolean(
        prac?.evening_script ||
          (prac?.stage1_items || []).some((x) => x.passed) ||
          (prac?.stage2_items || []).some((x) => x.passed)
      );
      const finished = await topicsApi.finishTopic(
        cur.id,
        { outcome: hasPracticeDone ? "practice" : "chat" },
        cur.revision
      );
      onUnitUpdated(finished);
      topicsApi.settleTopic(finished.id).catch(() => {});
      const summaryMsg = prac?.evening_script
        ? "今天的错点巩固和晚间口语短文都保存好了，收工。"
        : hasPracticeDone
        ? "今天聊完也做了针对性错点巩固，收工。"
        : "今天这轮自由对话已经记下来了，收工。";
      onFinishDone(summaryMsg);
    } catch (err) {
      onError(err);
    } finally {
      setFinishing(false);
    }
  };

  // ==================== STEP ①: 自由角色扮演对话（桌面端右侧固定两栏参考工具箱） ====================
  if (step === "chat") {
    const sceneBanner = turns[0]?.scene_zh || "";
    const chatLockedOrEnded = Boolean(
      chat.locked || learnerTurns.length >= DAILY_MAX_TURNS
    );
    const isChatRecording = voice.recordingOrRequesting && activeVoicePurpose === "chat";
    const showRightPanel = Boolean(!chatLockedOrEnded && showScaffold && latestCoach);

    const articleWords = (activeScaffold?.words || []).filter((w) => w.from_article);
    const everydayWords = (activeScaffold?.words || []).filter((w) => !w.from_article);
    const liveTypingLower = `${textInput} ${chatDraftText}`.toLowerCase();

    const INTENT_TABS: { id: string; label: string }[] = [
      { id: "recommended", label: "本轮推荐" },
      { id: "favorites", label: `★ 收藏${spokenBlocks.some((b) => b.is_favorite) ? `(${spokenBlocks.filter((b) => b.is_favorite).length})` : ""}` },
      { id: "react", label: "接话表态" },
      { id: "contrast", label: "转折顾虑" },
      { id: "ask", label: "自然追问" },
      { id: "idea", label: "提想法" },
      { id: "logic", label: "因果举例" },
    ];

    const displayedBlocks: {
      key: string;
      id?: string;
      tag_zh: string;
      phrase: string;
      speak: string;
      meaning_zh: string;
      tip_zh?: string;
      example_en?: string;
      carry_over?: boolean;
    }[] =
      scaffoldTab === "recommended"
        ? (activeScaffold?.chunks || []).map((ch, idx) => {
            const cat = ch.id ? spokenBlockById[ch.id] : undefined;
            return {
              key: `${latestCoach.id}-ch-${ch.id || idx}`,
              id: ch.id,
              tag_zh: ch.tag_zh,
              phrase: ch.phrase,
              speak:
                ch.speak ||
                cat?.speak ||
                ch.phrase
                  .replace(/\[[^\]]+\]/g, "")
                  .replace(/\.\.\./g, "")
                  .replace(/\s+/g, " ")
                  .trim(),
              meaning_zh: ch.meaning_zh,
              tip_zh: ch.tip_zh || cat?.tip_zh,
              example_en: ch.example_en || cat?.example_en,
              carry_over: ch.carry_over,
            };
          })
        : (scaffoldTab === "favorites"
            ? spokenBlocks.filter((b) => b.is_favorite)
            : spokenBlocks.filter((b) => b.move === scaffoldTab)
          ).map((b) => ({
            key: `cat-${scaffoldTab}-${b.id}`,
            id: b.id,
            tag_zh: b.tag_zh,
            phrase: b.phrase,
            speak: b.speak,
            meaning_zh: b.meaning_zh,
            tip_zh: b.tip_zh,
            example_en: b.example_en,
          }));

    const handleRefreshScaffold = () => {
      if (!latestCoach || loadingScaffoldFor) return;
      setLoadingScaffoldFor(latestCoach.id);
      topicsApi
        .generateTurnScaffold(unit.id, latestCoach.id, true)
        .then((res) => {
          if (res.scaffold) {
            setLocalScaffolds((prev) => ({ ...prev, [latestCoach.id]: res.scaffold }));
          }
        })
        .catch(onError)
        .finally(() => setLoadingScaffoldFor(null));
    };

    const scaffoldPanelNode = showRightPanel && latestCoach ? (
      <aside
        aria-label="本轮通用句式与词库参考"
        className="studio-card p-5 lg:sticky lg:top-20 lg:max-h-[calc(100vh-108px)] lg:overflow-y-auto"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[14px] font-semibold text-slate-900">
            <Sparkles className="h-4 w-4 text-sky-600" />
            表达参考库
          </div>
          {fetchingCoach || loadingScaffoldFor === latestCoach.id ? (
            <span className="inline-flex items-center gap-1 text-xs text-sky-700">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              更新中…
            </span>
          ) : (
            scaffoldTab === "recommended" && (
              <button
                type="button"
                onClick={handleRefreshScaffold}
                className="btn-tertiary px-2 text-xs"
                title="重新生成本轮通用零件与简单词"
              >
                <RefreshCw className="h-3 w-3" />
                换一批
              </button>
            )
          )}
        </div>

        {/* Clean Segmented Intent Strip */}
        <div className="mb-3.5 flex items-center gap-1 overflow-x-auto pb-1">
          {INTENT_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setScaffoldTab(t.id)}
              className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                scaffoldTab === t.id
                  ? "bg-[#eaf2ff] font-semibold text-[#174eb0]"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeScaffold || scaffoldTab !== "recommended" ? (
          <div className="space-y-4">
            {/* Part 1: Scrollable Intent-Categorized Building Blocks with Live Lighting, Micro-Examples, Star & Proficiency */}
            <div className="space-y-2">
              {scaffoldTab === "recommended" && activeScaffold?.combo_tip_zh && (
                <div className="rounded-xl border border-sky-100 bg-sky-50/70 px-2.5 py-2 text-[11px] leading-relaxed text-sky-900">
                  <span className="font-semibold text-sky-700">拼句思路：</span>
                  {activeScaffold.combo_tip_zh}
                </div>
              )}

              {/* Quick 1-line capture inside Favorites tab (for Busuu / Gemini phrases!) */}
              {scaffoldTab === "favorites" && (
                <div className="flex items-center gap-1.5 rounded-xl border border-amber-200/80 bg-amber-50/50 p-2">
                  <input
                    type="text"
                    value={quickPhraseInput}
                    onChange={(e) => setQuickPhraseInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && quickPhraseInput.trim()) {
                        e.preventDefault();
                        void handleSavePersonalPhrase(quickPhraseInput, "来自 Busuu / 日常积累", "", "今日想用");
                      }
                    }}
                    placeholder="＋ 今天想试着用的一句话（如 I'm getting used to ...）"
                    className="studio-input flex-1 bg-white px-2.5 py-1.5 text-[11px]"
                  />
                  <button
                    type="button"
                    disabled={savingQuickPhrase || quickPhraseInput.trim().length < 3}
                    onClick={() => void handleSavePersonalPhrase(quickPhraseInput, "来自 Busuu / 日常积累", "", "今日想用")}
                    className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-lg bg-sky-600 px-2.5 text-[11px] font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" />
                    存入
                  </button>
                </div>
              )}

              {displayedBlocks.length === 0 ? (
                <div className="rounded-xl bg-slate-50 px-3 py-4 text-center text-xs text-slate-400">
                  {scaffoldTab === "favorites"
                    ? "还没有收藏句式——点任意句式右上角的 ☆ 或在上方直接写一句今天想用的表达，之后新话题会自动优先推荐给你。"
                    : "正在加载该意图句式…"}
                </div>
              ) : (
                <div className="max-h-[42vh] space-y-1.5 overflow-y-auto pr-0.5">
                  {(scaffoldTab === "recommended" && !expandAllRec ? displayedBlocks.slice(0, 4) : displayedBlocks).map((ch) => {
                    const usedPast = chunkUsedInChat(ch, allLearnerTextLower);
                    const typingNow = !usedPast && liveTypingLower.length >= 4 && chunkUsedInChat(ch, liveTypingLower);
                    const isLit = usedPast || typingNow;
                    const stat = ch.id ? spokenBlockById[ch.id] : undefined;
                    const isExpanded = expandedBlockKey === ch.key;
                    const score = stat?.mastery_score ?? 0;
                    const hintStage = stat?.hint_stage || "full";
                    const isRevealed = Boolean(ch.id && revealedBlockIds[ch.id]);
                    const showIntentOnly = !isLit && !isRevealed && (hintStage === "intent_only" || hintStage === "retired");
                    const showMasked = !isLit && !isRevealed && hintStage === "masked";

                    return (
                      <div
                        key={ch.key}
                        onClick={() => {
                          const nextOpen = !isExpanded;
                          setExpandedBlockKey(nextOpen ? ch.key : null);
                          // V2.8.1: Expanding a masked/intent-only block exposes its example/tip -> record hint reveal!
                          if (nextOpen && ch.id && (showMasked || showIntentOnly)) {
                            setRevealedBlockIds((prev) => ({ ...prev, [ch.id!]: true }));
                          }
                        }}
                        className={`group cursor-pointer rounded-xl px-2.5 py-2 text-xs transition ${
                          usedPast
                            ? "bg-emerald-50/85 ring-1 ring-emerald-300/90"
                            : typingNow
                            ? "bg-sky-50/90 ring-1 ring-sky-300"
                            : "bg-slate-50/90 hover:bg-sky-50/60"
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <span
                            className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${
                              usedPast
                                ? "bg-emerald-600 text-white ring-emerald-600"
                                : typingNow
                                ? "bg-sky-600 text-white ring-sky-600"
                                : "bg-white text-sky-700 ring-sky-200/80"
                            }`}
                          >
                            {usedPast ? "✓ 已用出" : typingNow ? "✨ 正在用" : ch.tag_zh}
                          </span>
                          <div className="min-w-0 flex-1 leading-snug">
                            {showIntentOnly ? (
                              <div className="space-y-1">
                                <div className="font-semibold text-slate-800">
                                  我想表达：{ch.meaning_zh}
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (ch.id) setRevealedBlockIds((prev) => ({ ...prev, [ch.id!]: true }));
                                  }}
                                  className="text-[10.5px] font-medium text-sky-700 hover:underline"
                                >
                                  先试试自己说 · 看起手式 ↓
                                </button>
                              </div>
                            ) : showMasked ? (
                              <div className="space-y-0.5">
                                <div lang="en" className="font-semibold text-slate-900">
                                  {renderUniversalPhrase(maskPhraseForStage2(ch.phrase))}
                                </div>
                                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                                  <span>{ch.meaning_zh}</span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (ch.id) setRevealedBlockIds((prev) => ({ ...prev, [ch.id!]: true }));
                                    }}
                                    className="text-[10px] font-medium text-sky-700 hover:underline"
                                  >
                                    显示完整表达
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div lang="en" className={`font-semibold ${isLit ? "text-emerald-950" : "text-slate-900"}`}>
                                  {renderUniversalPhrase(ch.phrase)}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                  <span>{ch.meaning_zh}</span>
                                  {stat && stat.used_count > 0 && (
                                    <span
                                      className="inline-flex items-center gap-0.5 text-[10px] text-slate-400"
                                      title={`熟练度：${stat.mastery_label_zh}（独立口语 ${stat.voice_days || 0}/3 天）`}
                                    >
                                      {[1, 2, 3, 4].map((dot) => (
                                        <span
                                          key={dot}
                                          className={`inline-block h-1.5 w-1.5 rounded-full ${
                                            score >= dot ? "bg-emerald-500" : "bg-slate-200"
                                          }`}
                                        />
                                      ))}
                                    </span>
                                  )}
                                </div>
                              </>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-0.5">
                            {!showIntentOnly && (
                              <button
                                type="button"
                                aria-label="听发音"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  // V2.8.1: Playing audio of a masked block also reveals target English -> record hint reveal!
                                  if (ch.id && showMasked) {
                                    setRevealedBlockIds((prev) => ({ ...prev, [ch.id!]: true }));
                                  }
                                  audioFocus.speakBrowser(`sc-ch:${ch.key}`, ch.speak);
                                }}
                                className="grid h-6 w-6 place-items-center rounded-md text-slate-400 hover:bg-white hover:text-sky-600"
                                title="听美式发音"
                              >
                                <Volume2 className="h-3 w-3" />
                              </button>
                            )}
                            {ch.id && (
                              <button
                                type="button"
                                aria-label={stat?.is_favorite ? "取消收藏" : "收藏句式"}
                                onClick={(e) => void handleToggleFavoriteBlock(ch.id!, e)}
                                className={`grid h-6 w-6 place-items-center rounded-md transition ${
                                  stat?.is_favorite
                                    ? "text-amber-500 hover:bg-white"
                                    : "text-slate-300 hover:bg-white hover:text-amber-500"
                                }`}
                                title={stat?.is_favorite ? "已收藏（跨话题优先推荐）" : "收藏到常用句式"}
                              >
                                <Star className={`h-3 w-3 ${stat?.is_favorite ? "fill-current" : ""}`} />
                              </button>
                            )}
                            <span className="grid h-6 w-5 place-items-center text-slate-300">
                              {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                            </span>
                          </div>
                        </div>

                        {/* Click-to-expand 1-line micro-example + grammar slot tip (NO auto-fill!) */}
                        {isExpanded && (
                          <div className="mt-2 space-y-1.5 border-t border-slate-200/70 pt-2 text-[11px]">
                            {ch.tip_zh && (
                              <div className="text-slate-600">
                                <span className="font-semibold text-sky-700">接法：</span>
                                {ch.tip_zh}
                              </div>
                            )}
                            {ch.example_en && (
                              <div className="flex items-start justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-slate-200/70">
                                <span lang="en" className="font-medium text-slate-800">
                                  e.g. {ch.example_en}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    audioFocus.speakBrowser(`sc-ex:${ch.key}`, ch.example_en!);
                                  }}
                                  className="shrink-0 text-sky-600 hover:text-sky-800"
                                  title="听例句发音"
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                            {stat && (
                              <div className="text-[10px] text-slate-400">
                                熟练度：<span className="font-semibold text-slate-600">{stat.mastery_label_zh}</span> · 独立口语 {stat.voice_days || 0}/3 天（累计 {stat.used_count} 次）
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {scaffoldTab === "recommended" && displayedBlocks.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setExpandAllRec((v) => !v)}
                      className="w-full py-1 text-center text-[11px] font-medium text-slate-400 hover:text-sky-700"
                    >
                      {expandAllRec ? "收起多余推荐 ↑" : `展开全部 ${displayedBlocks.length} 条推荐 ↓`}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Part 2: Two-tier word bank (Article unknown words + Simple A2-B1 everyday words) */}
            {activeScaffold && (articleWords.length > 0 || everydayWords.length > 0) && (
            <div className="space-y-3 border-t border-slate-100 pt-3">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                <span>② 当前语境词库</span>
                <span className="font-normal text-slate-400">打出来自动亮绿</span>
              </div>

              {articleWords.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-medium text-rose-600">本文待学生词（学以致用）</div>
                  <div className="flex flex-wrap gap-1.5">
                    {articleWords.map((wd, idx) => {
                      const used = wordUsedInChat(wd.word, allLearnerTextLower) || (liveTypingLower.length >= 3 && wordUsedInChat(wd.word, liveTypingLower));
                      return (
                        <button
                          key={`${latestCoach.id}-awd-${idx}`}
                          type="button"
                          onClick={() => audioFocus.speakBrowser(`sc-awd:${wd.word}`, wd.word)}
                          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                            used
                              ? "bg-emerald-50 text-emerald-900 ring-1 ring-emerald-300"
                              : "bg-rose-50/75 text-slate-900 ring-1 ring-rose-200/80 hover:bg-rose-50"
                          }`}
                          title="点一下听美式发音"
                        >
                          {used ? (
                            <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                          ) : (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                          )}
                          <span lang="en" className="font-semibold">
                            {wd.word}
                          </span>
                          {wd.zh && <span className="text-[11px] text-slate-500">{wd.zh}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {everydayWords.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-medium text-slate-500">日常简单高频词 / 搭配</div>
                  <div className="flex flex-wrap gap-1.5">
                    {everydayWords.map((wd, idx) => {
                      const used = wordUsedInChat(wd.word, allLearnerTextLower) || (liveTypingLower.length >= 3 && wordUsedInChat(wd.word, liveTypingLower));
                      return (
                        <button
                          key={`${latestCoach.id}-ewd-${idx}`}
                          type="button"
                          onClick={() => audioFocus.speakBrowser(`sc-ewd:${wd.word}`, wd.word)}
                          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                            used
                              ? "bg-emerald-50 text-emerald-900 ring-1 ring-emerald-300"
                              : "bg-slate-50 text-slate-800 ring-1 ring-slate-200/70 hover:bg-sky-50/70"
                          }`}
                          title="点一下听美式发音"
                        >
                          {used ? <Check className="h-3 w-3 shrink-0 text-emerald-600" /> : null}
                          <span lang="en" className="font-semibold">
                            {wd.word}
                          </span>
                          {wd.zh && <span className="text-[11px] text-slate-500">{wd.zh}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            )}
          </div>
        ) : (
          !loadingScaffoldFor && (
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>暂无本轮语块参考</span>
              <button
                type="button"
                onClick={handleRefreshScaffold}
                className="text-sky-700 hover:underline"
              >
                加载语块参考
              </button>
            </div>
          )
        )}
      </aside>
    ) : null;

    return (
      <div className={`mx-auto pb-8 ${showRightPanel ? "max-w-[1160px]" : "max-w-[820px]"}`}>
        {/* Top bar (compact single-line status + secondary/tertiary actions) */}
        {hideTopBar ? (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] text-slate-500">
              {learnerTurns.length > 0
                ? `已聊 ${learnerTurns.length} 轮 · 写到卡壳或想先检查表达时按 Tab 呼出 Help me`
                : "像和朋友聊天一样直接回复，卡词可中英混打，按 Tab 随时呼出 Help me"}
            </span>
            <div className="flex items-center gap-2">
              {!chatLockedOrEnded && (
                <button
                  type="button"
                  onClick={() => setShowScaffold((v) => !v)}
                  className="btn-tertiary"
                  title={showScaffold ? "收起右侧参考库" : "展开右侧参考库"}
                >
                  {showScaffold ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  <span>{showScaffold ? "参考库已开" : "展开参考库"}</span>
                </button>
              )}
              {learnerTurns.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleEnterFixStep()}
                  className="btn-secondary"
                >
                  去错点巩固
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="mb-4 flex items-center justify-between gap-2 text-xs text-slate-500">
            <button
              type="button"
              onClick={() => {
                audioFocus.stopPlayback();
                onLeave();
              }}
              className="inline-flex min-h-[36px] items-center gap-1 font-medium text-slate-700 hover:text-sky-700"
            >
              <ChevronLeft className="h-4 w-4" />
              离开
            </button>
            <span className="truncate font-medium text-slate-700">{unit.title}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowScaffold((v) => !v)}
                className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition ${
                  showScaffold
                    ? "bg-sky-50 text-sky-700 ring-1 ring-sky-200/80"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
                title={showScaffold ? "隐藏右侧语块与词库（纯脱稿练习）" : "显示右侧语块与词库参考"}
              >
                {showScaffold ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                {showScaffold ? "提示已开" : "脱稿模式"}
              </button>
              <button
                type="button"
                onClick={() => handleEnterFixStep()}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white shadow-xs hover:bg-sky-700"
              >
                {learnerTurns.length > 0 ? "针对性巩固 →" : "返回"}
              </button>
            </div>
          </div>
        )}

        {/* Desktop 2-column layout: Left = Chat + Sticky Input Bar, Right = Sticky 2-Part Toolbox */}
        <div className={showRightPanel ? "grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_390px]" : ""}>
          <div className="min-w-0">
            {/* Subtle scene reminder */}
            {sceneBanner && (
              <div className="mb-4 rounded-xl bg-[#f4f6f9] px-4 py-2.5 text-xs leading-relaxed text-slate-600">
                {sceneBanner}
              </div>
            )}

            {/* Chat transcript (extra bottom padding on mobile so sticky input bar never overlaps last bubble) */}
            <div className="space-y-3.5 pb-24 lg:pb-8">
          {turns.map((t) => {
            const lineText = t.text || t.edited || t.raw || "";
            if (t.role === "coach") {
              const pKey = `daily-coach:${t.id}`;
              const isPlaying = audioFocus.playingKey === pKey;
              const isLatestCoachTurn = latestCoach?.id === t.id;
              const turnIdeas = isLatestCoachTurn ? activeScaffold?.ideas || [] : [];
              const wordCard = bubbleWordLookup && bubbleWordLookup.turnId === t.id ? bubbleWordLookup : null;
              return (
                <div key={t.id} className="bubble-enter flex flex-col items-start gap-2.5">
                  <div className="max-w-[92%] rounded-2xl rounded-tl-md border border-[#e5e8ee] bg-white px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                    <p lang="en" className="text-[16px] leading-[1.72] text-[#142037]">
                      {renderClickableCoachText(t.id, lineText)}
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => playCoachLine(t.id, lineText)}
                        className={`btn-tertiary -ml-2 px-2 text-xs ${isPlaying ? "text-sky-700" : ""}`}
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        {isPlaying ? "播放中…" : "重播"}
                      </button>
                      <span className="text-xs text-slate-400">点句中生词可直接查释义</span>
                    </div>

                    {wordCard && (
                      <div className="copilot-tray-enter mt-3 rounded-xl bg-[#f8f9fb] px-3.5 py-2.5 text-[13px] text-slate-800 ring-1 ring-[#e5e8ee]">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span lang="en" className="font-semibold text-slate-900">
                              {wordCard.word}
                            </span>
                            {wordCard.item?.ipa && (
                              <span className="font-ipa text-xs text-sky-700">{wordCard.item.ipa}</span>
                            )}
                            <button
                              type="button"
                              onClick={() => audioFocus.speakBrowser(`bw:${wordCard.word}`, wordCard.word)}
                              className="btn-tertiary h-7 min-h-0 px-1.5"
                              title="听发音"
                            >
                              <Volume2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => setBubbleWordLookup(null)}
                            className="btn-tertiary h-7 min-h-0 px-1.5"
                            aria-label="关闭查词"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {wordCard.loading ? (
                          <div className="mt-1 inline-flex items-center gap-1.5 text-xs text-slate-500">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                            正在查释义…
                          </div>
                        ) : wordCard.error ? (
                          <div className="mt-1 text-xs text-rose-700">{wordCard.error}</div>
                        ) : wordCard.item ? (
                          <div className="mt-1 space-y-1 text-xs">
                            {wordCard.item.zh && <div className="font-semibold text-slate-900">{wordCard.item.zh}</div>}
                            {wordCard.item.simple_en && (
                              <div lang="en" className="leading-relaxed text-slate-600">
                                {wordCard.item.simple_en}
                              </div>
                            )}
                            {wordCard.item.example_en && (
                              <div lang="en" className="text-sky-800">
                                e.g. {wordCard.item.example_en}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {/* Calm white talking-angle chips for the latest coach turn */}
                  {isLatestCoachTurn && !chatLockedOrEnded && turnIdeas.length > 0 && (
                    <div className="flex max-w-[92%] flex-wrap gap-2">
                      {turnIdeas.map((idea, i) => (
                        <button
                          key={`${t.id}-idea-${i}`}
                          type="button"
                          onClick={() => void runChatAssist(idea.angle_zh, false)}
                          className="rounded-xl border border-[#e5e8ee] bg-white px-3 py-2 text-left transition hover:border-sky-300 hover:bg-[#f8fbff]"
                          title="点一下让 Help me 展开这个角度的地道表达"
                        >
                          <div className="text-xs font-semibold text-slate-800">{idea.angle_zh}</div>
                          {idea.keywords.length > 0 && (
                            <div lang="en" className="mt-0.5 text-xs text-slate-500">
                              {idea.keywords.join(" · ")}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            if (t.excluded) return null;
            const lKey = `daily-learner:${t.id}`;
            const polish = t.micro_polish || localPolishes[t.id] || null;
            const isPolishing = Boolean(polishingTurnIds[t.id]);
            const isPolishExpanded = Boolean(expandedPolishIds[t.id]);
            const deepExplain = t.deep_explain || localDeepExplains[t.id] || null;
            const isDeepExplaining = Boolean(deepExplainingIds[t.id]);
            const isDeepExpanded = Boolean(expandedDeepIds[t.id]);
            const reusedWords = t.used_vocab_words || [];

            return (
              <div key={t.id} className="bubble-enter flex flex-col items-end gap-1.5">
                {/* Soft mist-blue user bubble (low eye-strain, Apple/Linear clarity) */}
                <div className="max-w-[90%] rounded-2xl rounded-tr-md border border-[#cfe0fb] bg-[#eaf2ff] px-4 py-3 text-[#0f2447]">
                  <p lang="en" className="text-[15.5px] leading-[1.68]">
                    {lineText}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 text-xs">
                    {reusedWords.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-white/75 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700">
                        <Sparkles className="h-3 w-3" />
                        用到了 {reusedWords.map((w) => w.word).join("、")}
                      </span>
                    )}
                    {t.audio_url && (
                      <button
                        type="button"
                        onClick={() => audioFocus.playUrl(lKey, t.audio_url!)}
                        className="btn-tertiary h-7 min-h-0 px-2 text-xs text-[#194e9f]"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        回听
                      </button>
                    )}
                    {!polish && !isPolishing && (
                      <button
                        type="button"
                        onClick={() => void handlePolishSingleTurn(t.id)}
                        className="btn-tertiary h-7 min-h-0 px-2 text-xs text-[#194e9f]"
                        title="检查句型结构与基础语法（保留你的表达骨架）"
                      >
                        <Wand2 className="h-3 w-3" />
                        微调检查
                      </button>
                    )}
                  </div>
                </div>

                {/* Live checking indicator */}
                {!polish && isPolishing && (
                  <div className="inline-flex items-center gap-1.5 px-2 py-1 text-xs text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin text-sky-600" />
                    正在轻度微调…
                  </div>
                )}

                {/* Calm Post-Send Feedback: quiet 1-line natural phrasing by default, full diff & private-coach deep explain on demand! */}
                {polish && (
                  <div className="max-w-[90%] rounded-xl border border-[#e5e8ee] bg-white px-3.5 py-2.5 text-[13px]">
                    {polish.already_clean ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-emerald-700">
                        <span className="flex items-center gap-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            表达自然地道。{polish.note_zh ? <span className="font-normal text-slate-500"> {polish.note_zh}</span> : null}
                          </span>
                        </span>
                        <button
                          type="button"
                          disabled={isDeepExplaining}
                          onClick={() => void handleDeepExplainTurn(t.id, deepExplain)}
                          className="btn-tertiary h-7 min-h-0 px-2 text-xs text-[#174eb0]"
                        >
                          {isDeepExplaining ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          {isDeepExpanded && deepExplain ? "收起详讲" : "拓宽地道说法"}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <div className="min-w-0 flex-1">
                            <span className="mr-1.5 text-xs font-semibold text-sky-700">更自然说法</span>
                            <span lang="en" className="font-medium text-slate-900">
                              {polish.minimal_fix}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => audioFocus.speakBrowser(`pol-fix:${t.id}`, polish.minimal_fix)}
                              className="btn-tertiary h-7 min-h-0 px-2 text-xs"
                              title="听地道读法"
                            >
                              <Volume2 className="h-3.5 w-3.5" />
                              听读法
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPolishIds((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                              }
                              className="btn-tertiary h-7 min-h-0 px-2 text-xs text-sky-700"
                            >
                              {isPolishExpanded ? "收起对比" : "展开对比"}
                            </button>
                            <button
                              type="button"
                              disabled={isDeepExplaining}
                              onClick={() => void handleDeepExplainTurn(t.id, deepExplain)}
                              title="展开母语思维详讲 + 3 种语气地道升级 + 易混对比记忆卡"
                              className="btn-tertiary h-7 min-h-0 px-2 text-xs font-semibold text-[#174eb0]"
                            >
                              {isDeepExplaining ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Sparkles className="h-3 w-3" />
                              )}
                              {isDeepExpanded && deepExplain ? "收起详讲" : "讲透这句"}
                            </button>
                          </div>
                        </div>

                        {isPolishExpanded && (
                          <div className="copilot-tray-enter space-y-2 border-t border-[#edf0f5] pt-2">
                            {polish.diff && polish.diff.length > 0 && (
                              <div lang="en" className="rounded-lg bg-[#f8f9fb] px-3 py-2 text-[13.5px] leading-relaxed text-slate-800">
                                {renderPunctuationAwareDiff(polish.diff)}
                              </div>
                            )}
                            {polish.note_zh && (
                              <p className="text-xs leading-relaxed text-slate-600">{polish.note_zh}</p>
                            )}
                            <div className="flex items-center justify-end">
                              <button
                                type="button"
                                disabled={Boolean(savedPolishTurns[t.id])}
                                onClick={() => {
                                  setEditingSaveTurnId(editingSaveTurnId === t.id ? null : t.id);
                                  setEditingSavePhrase(suggestReusablePrefix(polish.minimal_fix));
                                }}
                                className="btn-tertiary h-7 min-h-0 px-2 text-xs text-amber-700 disabled:text-emerald-700"
                              >
                                <Star className={`h-3.5 w-3.5 ${savedPolishTurns[t.id] ? "fill-current" : ""}`} />
                                {savedPolishTurns[t.id] ? "已存为常用" : "存为常用句式"}
                              </button>
                            </div>

                            {editingSaveTurnId === t.id && !savedPolishTurns[t.id] && (
                              <div className="rounded-xl bg-[#f8f9fb] p-2.5 space-y-2 ring-1 ring-[#e5e8ee]">
                                <div className="text-xs font-medium text-slate-700">
                                  调整可复用句式骨架（留白处用 ... 表示）
                                </div>
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={editingSavePhrase}
                                    onChange={(e) => setEditingSavePhrase(e.target.value)}
                                    className="studio-input flex-1 bg-white px-3 py-1.5 text-xs"
                                  />
                                  <button
                                    type="button"
                                    disabled={savingQuickPhrase || editingSavePhrase.trim().length < 3}
                                    onClick={() => {
                                      setSavedPolishTurns((prev) => ({ ...prev, [t.id]: true }));
                                      setEditingSaveTurnId(null);
                                      void handleSavePersonalPhrase(
                                        editingSavePhrase,
                                        polish.note_zh || "来自对话微调",
                                        polish.minimal_fix,
                                        "对话收藏"
                                      );
                                    }}
                                    className="btn-primary min-h-[32px] px-3 text-xs"
                                  >
                                    保存
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingSaveTurnId(null)}
                                    className="btn-tertiary"
                                  >
                                    取消
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Private-Coach Deep Explanation Drawer (Native Mindset + 3-Tier Upgrades + Contrast Memory Cards) */}
                    {isDeepExpanded && (
                      <div className="copilot-tray-enter mt-2.5 space-y-2.5 border-t border-[#dce9ff] bg-[#f8fbff] -mx-3.5 -mb-2.5 rounded-b-xl px-3.5 py-3">
                        {isDeepExplaining && !deepExplain ? (
                          <div className="flex items-center gap-2 text-xs text-[#174eb0]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            私教正在拆解母语思维与 3 种地道说法…
                          </div>
                        ) : deepExplain ? (
                          <>
                            <div className="space-y-1">
                              <div className="text-[11px] font-semibold text-[#174eb0]">母语者脑子里的画面</div>
                              <p className="text-xs leading-relaxed text-slate-700">{deepExplain.native_mindset_zh}</p>
                              {deepExplain.key_rule_zh && (
                                <p className="text-xs leading-relaxed text-slate-600">
                                  <span className="font-semibold text-slate-800">可迁移规律：</span>
                                  {deepExplain.key_rule_zh}
                                </p>
                              )}
                            </div>

                            {deepExplain.upgrades && deepExplain.upgrades.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold text-slate-500">三种地道说法阶梯</div>
                                {deepExplain.upgrades.map((up, uIdx) => {
                                  const uKey = `${t.id}:up:${uIdx}`;
                                  const isSaved = Boolean(savedUpgradeKeys[uKey]);
                                  return (
                                    <div
                                      key={uKey}
                                      className="rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200/80"
                                    >
                                      <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0 flex-1">
                                          <span className="rounded bg-[#eef4ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#174eb0]">
                                            {up.label_zh}
                                          </span>
                                          <div lang="en" className="mt-1 text-[13px] font-medium text-slate-900">
                                            {up.en}
                                          </div>
                                          {up.zh && <div className="mt-0.5 text-[11.5px] text-slate-500">{up.zh}</div>}
                                          {up.when_zh && (
                                            <div className="mt-0.5 text-[11px] text-slate-400">{up.when_zh}</div>
                                          )}
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => audioFocus.speakBrowser(uKey, up.en)}
                                            className="btn-tertiary h-7 min-h-0 px-1.5 text-xs"
                                            title="听发音"
                                          >
                                            <Volume2 className="h-3.5 w-3.5" />
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isSaved || savingQuickPhrase}
                                            onClick={() => {
                                              setSavedUpgradeKeys((prev) => ({ ...prev, [uKey]: true }));
                                              void handleSavePersonalPhrase(
                                                suggestReusablePrefix(up.en),
                                                up.zh || up.label_zh,
                                                up.en,
                                                "私教详讲收藏"
                                              );
                                            }}
                                            className="btn-tertiary h-7 min-h-0 px-1.5 text-[11px] text-amber-700 disabled:text-emerald-700"
                                            title="存为个人常用句式"
                                          >
                                            <Star className={`h-3 w-3 ${isSaved ? "fill-current" : ""}`} />
                                            {isSaved ? "已存" : "存"}
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {deepExplain.contrast_pairs && deepExplain.contrast_pairs.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-semibold text-slate-500">易混对比记忆卡</div>
                                {deepExplain.contrast_pairs.map((cp, cIdx) => (
                                  <div
                                    key={cIdx}
                                    className="rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-amber-200/80"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5 font-medium">
                                      {cp.wrong_or_confused && (
                                        <span lang="en" className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">
                                          易混：{cp.wrong_or_confused}
                                        </span>
                                      )}
                                      <span className="text-slate-400">vs</span>
                                      <span lang="en" className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-800">
                                        地道：{cp.right_or_target}
                                      </span>
                                    </div>
                                    <div className="mt-1 leading-relaxed text-slate-600">{cp.diff_zh}</div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {turns.length === 0 && !fetchingCoach && (
            <div className="studio-card p-6 text-center">
              <p className="text-sm text-slate-600">刚才开场连接有点慢，点一下让对方马上跟你打招呼开聊。</p>
              <button
                type="button"
                onClick={() => void triggerInitialOpening(true)}
                className="btn-primary mt-4"
              >
                <RefreshCw className="h-4 w-4" />
                重新开场
              </button>
            </div>
          )}

          {fetchingCoach && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 rounded-2xl border border-[#e5e8ee] bg-white px-4 py-3 text-xs text-slate-600">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1d5fd1]" />
                {turns.length === 0 ? "对方正在结合文章向你打招呼并开启话题…" : "对方正在回应并刷新本轮语块词库…"}
              </div>
            </div>
          )}

          {/* P0-02 recovery: learner turn saved, but coach reply failed -> retry ONLY coach reply without losing or duplicating learner turn! */}
          {awaitingCoachRetry && (
            <div className="flex justify-start">
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-950">
                <span>你的发言已保存，对方刚才没能及时回应。</span>
                <button
                  type="button"
                  onClick={() => void handleRetryCoachReply()}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重试对方回应
                </button>
              </div>
            </div>
          )}

          {/* Pending voice draft review strip */}
          {chatDraft && !chatLockedOrEnded && (
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs text-sky-900">
                <span className="font-medium">
                  {transcribing ? "正在识别你的语音…" : "核对一下识别文本，没问题就发出"}
                </span>
                {chatDraft.audio_url && (
                  <button
                    type="button"
                    onClick={() => audioFocus.playUrl(`draft:${chatDraft.draft_id}`, chatDraft.audio_url!)}
                    className="inline-flex items-center gap-1 text-sky-700 hover:underline"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    回听
                  </button>
                )}
              </div>
              <textarea
                rows={2}
                value={chatDraftText}
                onChange={(e) => setChatDraftText(e.target.value)}
                disabled={transcribing}
                placeholder={transcribing ? "识别中…" : "可微调识别错词，然后点发送"}
                className="studio-input w-full bg-white px-3 py-2 text-sm"
              />
              <div className="mt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={sending || transcribing}
                  onClick={() => void handleDiscardDraft(chatDraft.draft_id)}
                  className="studio-action text-xs"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重录
                </button>
                <button
                  type="button"
                  disabled={sending || transcribing || !chatDraftText.trim()}
                  onClick={() => void handleSendChatTurn(chatDraftText, chatDraft.draft_id)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  发送
                </button>
              </div>
            </div>
          )}

          {/* Optional inline Chinese help note */}
          {activeHint && !chatLockedOrEnded && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-950">
              <div className="font-medium">{activeHint.note_zh}</div>
              {activeHint.starter && (
                <div lang="en" className="mt-1 font-semibold text-amber-900">
                  起手参考：{activeHint.starter}
                </div>
              )}
            </div>
          )}

          {chatLockedOrEnded && (
            <div className="studio-card mt-4 p-5 text-center">
              <p className="text-sm font-medium text-slate-700">这轮对话已经聊得很充分，可以把刚才的错点拿去做针对性巩固。</p>
              <button
                type="button"
                onClick={() => handleEnterFixStep()}
                className="mt-4 inline-flex min-h-[46px] items-center gap-2 rounded-2xl bg-sky-600 px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700"
              >
                进入错点循序巩固
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}

              <div ref={tailRef} />
            </div>

            {/* Unified Sticky Composer + Live Help-Me Co-pilot Dock (appears once AI greets & opens the topic) */}
            {!chatLockedOrEnded && turns.length > 0 && (
              <div
                className="composer-dock sticky bottom-3 z-30 overflow-hidden"
                style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
              >
                {voice.error && (
                  <div role="alert" className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
                    {voice.error}
                  </div>
                )}

                {inlineFixNotice && (
                  <div role="status" className="copilot-tray-enter flex items-center gap-1.5 border-b border-emerald-200/80 bg-[#eef9f1] px-4 py-2 text-xs font-medium text-[#15803d]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{inlineFixNotice}</span>
                  </div>
                )}

                {typingMode ? (
                  <div>
                    {/* Integrated Top Co-pilot Tray (shares the same outer border — zero floating clutter!) */}
                    {(assistLoading || assistData) && (
                      <div className="copilot-tray-enter border-b border-[#edf0f5] bg-[#f8f9fb] px-4 py-3 text-[13px]">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                            {assistLoading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                            ) : (
                              <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                            )}
                            <span>
                              {assistLoading
                                ? "Help me 正在组织表达…"
                                : assistData?.mode === "mixed_rescue"
                                ? "Help me · 中英混打救急"
                                : assistData?.mode === "continue"
                                ? "Help me · 续写与即时语法"
                                : "Help me · 起手思路"}
                            </span>
                            {assistModelTag && !assistLoading && (
                              <span className="font-mono text-[11px] font-normal text-slate-400">
                                {assistModelTag}
                              </span>
                            )}
                          </div>
                          {assistData && (
                            <button
                              type="button"
                              onClick={() => setAssistData(null)}
                              className="btn-tertiary h-7 min-h-0 px-1.5"
                              aria-label="收起提示"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        {assistData && (
                          <div className="mt-2.5 space-y-2.5">
                            {/* Surgical 1-Click Live Fix Row (replaces ONLY wrong_span / stuck Chinese!) */}
                            {assistData.inline_fix && (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#fef7e6] px-3 py-2 text-xs text-slate-800">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                                  <span className="text-slate-500 line-through">{assistData.inline_fix.wrong_span}</span>
                                  <span className="text-slate-400">→</span>
                                  <span lang="en" className="font-semibold text-slate-950">
                                    {assistData.inline_fix.fixed_span}
                                  </span>
                                  {assistData.inline_fix.reason_zh && (
                                    <span className="text-slate-500">（{assistData.inline_fix.reason_zh}）</span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleApplyInlineFix(
                                      assistData.inline_fix!.wrong_span,
                                      assistData.inline_fix!.fixed_span,
                                      assistData.inline_fix!.reason_zh || ""
                                    )
                                  }
                                  className="btn-secondary min-h-[28px] px-2.5 text-xs font-semibold text-[#174eb0]"
                                >
                                  只改这处
                                </button>
                              </div>
                            )}

                            {/* Calm 1-line grammar/direction note */}
                            {assistData.quick_tip_zh && !assistData.inline_fix && (
                              <div className="text-xs leading-relaxed text-slate-600">{assistData.quick_tip_zh}</div>
                            )}

                            {/* Spoken Chunk Chips (click text to hear, + icon to append chunk) */}
                            {assistData.phrases.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {assistData.phrases.map((ph, idx) => (
                                  <div
                                    key={idx}
                                    className="inline-flex items-center overflow-hidden rounded-lg border border-[#dfe5ee] bg-white text-xs"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => audioFocus.speakBrowser(`hlp-ph:${idx}`, ph.en)}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-[#f5f8fc]"
                                      title="点击听发音"
                                    >
                                      <Volume2 className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                                      <span lang="en" className="font-semibold text-slate-900">
                                        {ph.en}
                                      </span>
                                      {ph.zh && <span className="text-slate-500">{ph.zh}</span>}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleAppendChunk(ph.en, ph.zh || "")}
                                      className="border-l border-[#edf0f5] px-2 py-1.5 text-slate-400 hover:bg-[#eaf2ff] hover:text-[#174eb0]"
                                      title="插入这个词块到输入框"
                                      aria-label={`插入 ${ph.en}`}
                                    >
                                      <Plus className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Collapsible Natural Full Sentence Reference */}
                            {assistData.natural_sentence && (
                              <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-[#e5e8ee]">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setAssistShowFullRef((v) => !v)}
                                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900"
                                  >
                                    {assistShowFullRef ? (
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                    完整自然口语参考
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      audioFocus.speakBrowser("hlp-nat", assistData.natural_sentence)
                                    }
                                    className="btn-tertiary h-7 min-h-0 px-2 text-xs"
                                  >
                                    <Volume2 className="h-3.5 w-3.5" />
                                    听读法
                                  </button>
                                </div>
                                {assistShowFullRef && (
                                  <div className="mt-1.5 space-y-0.5">
                                    <div lang="en" className="text-[14px] leading-relaxed text-slate-900">
                                      {assistData.natural_sentence}
                                    </div>
                                    {assistData.natural_zh && (
                                      <div className="text-xs text-slate-500">{assistData.natural_zh}</div>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Seamless Borderless Textarea */}
                    <div className="px-4 pt-3 pb-2">
                      <textarea
                        ref={textareaRef}
                        rows={2}
                        value={textInput}
                        onChange={(e) => setTextInput(e.target.value)}
                        onCompositionStart={() => setComposing(true)}
                        onCompositionEnd={() => setComposing(false)}
                        onKeyDown={(e) => {
                          if (e.key === "Tab" && !composing) {
                            e.preventDefault();
                            void runChatAssist(textInput, false);
                            return;
                          }
                          if (e.key === "Escape" && assistData) {
                            e.preventDefault();
                            setAssistData(null);
                            return;
                          }
                          if (e.key === "Enter" && !e.shiftKey && !composing && textInput.trim()) {
                            e.preventDefault();
                            setAssistData(null);
                            void handleSendChatTurn(textInput);
                          }
                        }}
                        placeholder="直接用英文聊；卡词可中英混打（如 we will 赶上这个趋势），按 Tab 呼出 Help me 检查与提示…"
                        className="w-full resize-none border-0 bg-transparent text-[15px] leading-[1.6] text-slate-900 placeholder:text-slate-400 focus:outline-none"
                      />
                    </div>

                    {/* Unified 3-Tier Bottom Toolbar (Tertiary Voice · Secondary Help me · Primary Send) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#f0f2f6] bg-[#fcfcfd] px-3.5 py-2">
                      <div className="flex items-center gap-3 text-xs text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          按 <kbd className="kbd font-mono text-[10px]">Tab</kbd> 呼出提示与局部纠错
                        </span>
                        <label className="hidden cursor-pointer items-center gap-1.5 text-slate-400 hover:text-slate-600 sm:inline-flex">
                          <input
                            type="checkbox"
                            checked={autoAssist}
                            onChange={(e) => setAutoAssist(e.target.checked)}
                            className="rounded border-slate-300 text-sky-600"
                          />
                          <span>停顿 2.5s 自动联想</span>
                        </label>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setTypingMode(false)}
                          className="btn-tertiary"
                          title="切到语音开口说"
                        >
                          <Mic className="h-3.5 w-3.5" />
                          语音
                        </button>
                        <button
                          type="button"
                          disabled={assistLoading || sending || fetchingCoach || !latestCoach}
                          onClick={() => void runChatAssist(textInput, false)}
                          className="btn-secondary"
                          title="随时求助（支持空白、半句英文或中英混打；快捷键 Tab）"
                        >
                          {assistLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-sky-600" />}
                          Help me
                        </button>
                        <button
                          type="button"
                          disabled={sending || fetchingCoach || !textInput.trim()}
                          onClick={() => {
                            setAssistData(null);
                            void handleSendChatTurn(textInput);
                          }}
                          className="btn-primary"
                        >
                          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                          发送
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 p-3">
                    <button
                      type="button"
                      disabled={hintLoading || isChatRecording}
                      onClick={() => void handleRequestHint()}
                      className="btn-secondary"
                    >
                      {hintLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <HelpCircle className="h-3.5 w-3.5" />}
                      Help me
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={uploadingDraft || transcribing || sending || fetchingCoach}
                        onClick={() => {
                          if (isChatRecording) voice.stop(false);
                          else onStartVoice("chat");
                        }}
                        className={`inline-flex min-h-[44px] min-w-[164px] items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold text-white shadow-sm transition disabled:opacity-50 ${
                          isChatRecording ? "bg-rose-600 hover:bg-rose-700" : "bg-[#1d5fd1] hover:bg-[#174eb0]"
                        }`}
                      >
                        {uploadingDraft || transcribing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : isChatRecording ? (
                          <Square className="h-3.5 w-3.5 fill-current" />
                        ) : (
                          <Mic className="h-4 w-4" />
                        )}
                        {uploadingDraft
                          ? "上传中…"
                          : transcribing
                          ? "识别中…"
                          : voice.requesting && activeVoicePurpose === "chat"
                          ? "准备麦克风…"
                          : isChatRecording
                          ? `说完了 (${voice.seconds}s)`
                          : "开口说"}
                      </button>
                      {isChatRecording && (
                        <button
                          type="button"
                          onClick={() => voice.stop(true)}
                          className="btn-tertiary"
                        >
                          取消
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isChatRecording}
                      onClick={() => setTypingMode(true)}
                      className="btn-secondary"
                      title="改用打字"
                    >
                      <Keyboard className="h-3.5 w-3.5" />
                      打字
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right column on desktop (sticky), stacks cleanly underneath on mobile */}
          {scaffoldPanelNode}
        </div>
      </div>
    );
  }

  // ==================== STEP ②: 错点循序巩固（挖空改错 -> 轻场景造句 -> 专属晚间口语短文） ====================
  return (
    <TargetedPracticeView
      unit={unit}
      audioFocus={audioFocus}
      mode={workspaceTab === "evening" ? "evening" : "practice"}
      hideTopBar={hideTopBar}
      onModeChange={(m) => onChangeWorkspaceTab?.(m)}
      usedArticleVocabs={usedArticleVocabs}
      masteredVocabIds={masteredVocabIds}
      onMarkVocabKnown={(vid) => void handleMarkReusedVocabKnown(vid)}
      onUnitUpdated={onUnitUpdated}
      onBackToChat={() => setStep("chat")}
      onFinishSession={() => void handleFinishSession()}
      finishing={finishing}
      onLaunchStudioDrill={onLaunchSingleDrill}
      onError={onError}
    />
  );
};
