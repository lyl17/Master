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
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import type {
  DrillVariant,
  SpokenBlockItem,
  TopicUnit,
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

  // Safety guard: auto-open Turn 0 if chat has 0 turns
  const triggerInitialOpening = async () => {
    const cur = unitRef.current;
    if (!cur || fetchingCoach || (cur.snapshot.chat.turns || []).length > 0) return;
    setFetchingCoach(true);
    try {
      const packId = cur.snapshot.daily?.pack?.id;
      const openingId = packId ? `pack_${packId}` : cur.snapshot.reading ? "open_article_generic_v1" : "open_dentist_v1";
      const nextUnit = await topicsApi.createQuestion(
        cur.id,
        null,
        cur.revision,
        `daily-auto-open-${cur.id}`,
        "mixed",
        false,
        { openingId, dailyMode: true }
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
    if (openingAttemptedRef.current === unit.id) return;
    openingAttemptedRef.current = unit.id;
    void triggerInitialOpening();
  }, [step, unit.id, turns.length]);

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
      const turnRes = await topicsApi.createTurn(
        cur.id,
        draftId
          ? { question_id: qId, draft_id: draftId, edited: cleaned, scaffold_visible: showScaffold, revealed_block_ids: revealedList }
          : { question_id: qId, text: cleaned, scaffold_visible: showScaffold, revealed_block_ids: revealedList },
        cur.revision,
        `daily-turn-${cur.id}-${qId}-${Date.now()}`
      );
      const updated = turnRes.unit;
      onUnitUpdated(updated);
      setTextInput("");
      setChatDraftText("");
      setRevealedBlockIds({});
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
        className="rounded-2xl border border-sky-200/80 bg-white p-4 shadow-xs lg:sticky lg:top-20 lg:max-h-[calc(100vh-108px)] lg:overflow-y-auto"
      >
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <Sparkles className="h-3.5 w-3.5 text-sky-600" />
            口语表达零件库
          </div>
          {fetchingCoach || loadingScaffoldFor === latestCoach.id ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-sky-600">
              <Loader2 className="h-3 w-3 animate-spin" />
              刷新中…
            </span>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-slate-400">点卡片看例句 · 自己手敲</span>
              {scaffoldTab === "recommended" && (
                <button
                  type="button"
                  onClick={handleRefreshScaffold}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-100 hover:text-sky-700"
                  title="重新生成本轮通用零件与简单词"
                >
                  <RefreshCw className="h-2.5 w-2.5" />
                  换一批
                </button>
              )}
            </div>
          )}
        </div>

        {/* Scrollable Intent Category Pill Strip */}
        <div className="mb-3 flex items-center gap-1 overflow-x-auto pb-1">
          {INTENT_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setScaffoldTab(t.id)}
              className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                scaffoldTab === t.id
                  ? "bg-sky-600 text-white shadow-xs"
                  : "bg-slate-100/90 text-slate-600 hover:bg-slate-200/80"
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
        {/* Top bar (compact action strip when unified workspace bar is shown above) */}
        {hideTopBar ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="text-xs text-slate-500">
              {learnerTurns.length > 0
                ? `已聊 ${learnerTurns.length} 轮 · 每发一句自动查句型语法`
                : "看着右侧通用零件与简单词，轻松聊几句即可"}
            </span>
            <div className="flex items-center gap-2">
              {!chatLockedOrEnded && (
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
                  <span className="hidden lg:inline">{showScaffold ? "右侧参考已开" : "脱稿模式"}</span>
                  <span className="lg:hidden">{showScaffold ? "看参考" : "脱稿模式"}</span>
                </button>
              )}
              {learnerTurns.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleEnterFixStep()}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white shadow-xs hover:bg-sky-700"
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
              return (
                <div key={t.id} className="flex justify-start">
                  <div className="max-w-[90%] rounded-2xl rounded-tl-md border border-slate-200 bg-white px-4 py-3.5 shadow-xs">
                    <p lang="en" className="text-[16px] leading-relaxed text-slate-900">
                      {lineText}
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => playCoachLine(t.id, lineText)}
                        className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                          isPlaying ? "text-sky-700" : "text-slate-400 hover:text-sky-700"
                        }`}
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        {isPlaying ? "播放中…" : "重播"}
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            if (t.excluded) return null;
            const lKey = `daily-learner:${t.id}`;
            const polish = t.micro_polish || localPolishes[t.id] || null;
            const isPolishing = Boolean(polishingTurnIds[t.id]);
            const reusedWords = t.used_vocab_words || [];

            return (
              <div key={t.id} className="flex flex-col items-end gap-1.5">
                <div className="max-w-[90%] rounded-2xl rounded-tr-md bg-sky-600 px-4 py-3 text-white shadow-xs">
                  <p lang="en" className="text-[15px] leading-relaxed">
                    {lineText}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center justify-end gap-3 text-[11px]">
                    {reusedWords.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-white/15 px-1.5 py-0.5 text-[10px] text-sky-50">
                        <Sparkles className="h-2.5 w-2.5" />
                        用到了 {reusedWords.map((w) => w.word).join("、")}
                      </span>
                    )}
                    {t.audio_url && (
                      <button
                        type="button"
                        onClick={() => audioFocus.playUrl(lKey, t.audio_url!)}
                        className="inline-flex items-center gap-1 text-sky-100 hover:text-white"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        回听
                      </button>
                    )}
                    {!polish && !isPolishing && (
                      <button
                        type="button"
                        onClick={() => void handlePolishSingleTurn(t.id)}
                        className="inline-flex items-center gap-1 text-sky-100 hover:text-white"
                        title="检查句型结构与基础语法（保留你的表达骨架）"
                      >
                        <Wand2 className="h-3 w-3" />
                        检查语法
                      </button>
                    )}
                  </div>
                </div>

                {/* Live checking indicator while automatic grammar check runs */}
                {!polish && isPolishing && (
                  <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 text-[11px] text-slate-500 shadow-xs">
                    <Loader2 className="h-3 w-3 animate-spin text-sky-600" />
                    正在检查句型与语法…
                  </div>
                )}

                {/* Automatic inline surgical syntax & grammar check card (preserves learner skeleton!) */}
                {polish && (
                  <div className="max-w-[90%] rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-xs">
                    {polish.already_clean ? (
                      <div className="flex items-center gap-1.5 font-medium text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          句型与语法自然。{polish.note_zh ? <span className="font-normal text-slate-500"> {polish.note_zh}</span> : null}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-sky-700">句型与语法微调 · 保留你的骨架</span>
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              disabled={Boolean(savedPolishTurns[t.id])}
                              onClick={() => {
                                setEditingSaveTurnId(editingSaveTurnId === t.id ? null : t.id);
                                setEditingSavePhrase(suggestReusablePrefix(polish.minimal_fix));
                              }}
                              className="inline-flex items-center gap-0.5 text-[11px] text-amber-600 hover:underline disabled:text-emerald-600"
                              title="提取可复用句式存进我的常用表达"
                            >
                              <Star className={`h-3 w-3 ${savedPolishTurns[t.id] ? "fill-current" : ""}`} />
                              {savedPolishTurns[t.id] ? "已存常用" : "存为常用"}
                            </button>
                            <button
                              type="button"
                              onClick={() => audioFocus.speakBrowser(`pol-fix:${t.id}`, polish.minimal_fix)}
                              className="inline-flex items-center gap-0.5 text-[11px] text-slate-400 hover:text-sky-700"
                              title="听正确读法"
                            >
                              <Volume2 className="h-3 w-3" />
                              听读法
                            </button>
                          </div>
                        </div>
                        {polish.diff && polish.diff.length > 0 ? (
                          <div lang="en" className="text-[13px] leading-relaxed text-slate-800">
                            {renderPunctuationAwareDiff(polish.diff)}
                          </div>
                        ) : (
                          <div lang="en" className="text-[13px] font-medium text-slate-900">
                            {polish.minimal_fix}
                          </div>
                        )}
                        {polish.note_zh && <p className="text-[11px] text-slate-500">{polish.note_zh}</p>}
                        {editingSaveTurnId === t.id && !savedPolishTurns[t.id] && (
                          <div className="mt-2 rounded-xl border border-amber-200/80 bg-amber-50/50 p-2.5 space-y-1.5">
                            <div className="text-[10.5px] font-semibold text-amber-900">
                              调整可复用句式骨架（留白处用 ... 表示）
                            </div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={editingSavePhrase}
                                onChange={(e) => setEditingSavePhrase(e.target.value)}
                                className="studio-input flex-1 bg-white px-2.5 py-1 text-xs"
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
                                className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingSaveTurnId(null)}
                                className="text-[11px] text-slate-400 hover:text-slate-700"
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
              </div>
            );
          })}

          {turns.length === 0 && !fetchingCoach && (
            <div className="studio-card p-6 text-center">
              <p className="text-sm text-slate-600">对话还没开场，点击下方按钮立即开始这段对话。</p>
              <button
                type="button"
                onClick={() => void triggerInitialOpening()}
                className="mt-4 inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
              >
                <RefreshCw className="h-4 w-4" />
                开始对话
              </button>
            </div>
          )}

          {fetchingCoach && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                {turns.length === 0 ? "正在准备对话开场…" : "对方正在回应并刷新本轮语块词库…"}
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

            {/* Sticky bottom input bar aligned cleanly to the chat column */}
            {!chatLockedOrEnded && (
              <div
                className="sticky bottom-3 z-30 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur"
                style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
              >
                {voice.error && (
                  <div role="alert" className="mb-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
                    {voice.error}
                  </div>
                )}

                {typingMode ? (
                  <div className="flex items-end gap-2">
                    <textarea
                      rows={2}
                      value={textInput}
                      onChange={(e) => setTextInput(e.target.value)}
                      onCompositionStart={() => setComposing(true)}
                      onCompositionEnd={() => setComposing(false)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !composing && textInput.trim()) {
                          e.preventDefault();
                          void handleSendChatTurn(textInput);
                        }
                      }}
                      placeholder="看着右侧语块和词库，自己打一句回复或追问（Enter 发送，想聊几轮都行）…"
                      className="studio-input flex-1 px-3.5 py-2.5 text-sm"
                    />
                    <button
                      type="button"
                      disabled={sending || fetchingCoach || !textInput.trim()}
                      onClick={() => void handleSendChatTurn(textInput)}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                      {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                      发送
                    </button>
                    <button
                      type="button"
                      onClick={() => setTypingMode(false)}
                      className="studio-action min-h-[44px] text-xs"
                      title="切到语音开口说"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      语音
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={hintLoading || isChatRecording}
                      onClick={() => void handleRequestHint()}
                      className="studio-action min-h-[44px] px-3 text-xs"
                    >
                      {hintLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <HelpCircle className="h-3.5 w-3.5" />}
                      帮一下
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={uploadingDraft || transcribing || sending || fetchingCoach}
                        onClick={() => {
                          if (isChatRecording) voice.stop(false);
                          else onStartVoice("chat");
                        }}
                        className={`inline-flex min-h-[48px] min-w-[168px] items-center justify-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition disabled:opacity-50 ${
                          isChatRecording ? "bg-rose-600 hover:bg-rose-700" : "bg-sky-600 hover:bg-sky-700"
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
                          className="studio-action min-h-[44px] px-3 text-xs"
                        >
                          取消
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isChatRecording}
                      onClick={() => setTypingMode(true)}
                      className="studio-action min-h-[44px] px-3 text-xs"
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
