import React, { useEffect, useRef, useState } from "react";
import {
  Sparkles,
  Copy,
  Check,
  Upload,
  FileAudio,
  AlertTriangle,
  Play,
  PlayCircle,
  BookOpenCheck,
  Loader2,
  Plus,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  RefreshCw,
  Scissors,
  ListChecks,
  MessageSquareText,
  Eye,
  Film,
  Headphones,
  ChevronLeft,
  ChevronRight,
  Repeat,
  Square,
  AudioLines,
  SlidersHorizontal,
  MoreHorizontal,
} from "lucide-react";
import { api } from "../api";
import type {
  AzureWord,
  CoachingReport,
  DetectSegmentsResponse,
  GuideGroup,
  IssueItem,
  Material,
  MaterialAudioLesson,
  PracticeSession,
  PublicSettings,
  SessionVoiceReview,
  StudyGuide,
  VoiceReviewProvider,
} from "../types";
import type { TopicDrillContext } from "../types/topics";
import { AudioRecorder, type AudioRecorderHandle } from "../components/AudioRecorder";
import { DualWaveform, type DualWaveformHandle } from "../components/DualWaveform";
import { ProsodyChart } from "../components/ProsodyChart";
import { EchoTrainerModal } from "../components/EchoTrainerModal";
import { StudyGuideCard } from "../components/StudyGuideCard";
import { LinkImportPanel } from "../components/LinkImportPanel";
import { LocalImportPanel } from "../components/LocalImportPanel";
import { CoachFeedbackPanel } from "../components/CoachFeedbackPanel";
import { TransferChallengeModal } from "../components/TransferChallengeModal";
import { VoiceCoachReviewCard } from "../components/VoiceCoachReviewCard";
import { PreRecordingLessonCard } from "../components/PreRecordingLessonCard";
import {
  buildThoughtGroups,
  FADE_LEVEL_LABELS,
  FADE_LEVEL_ORDER,
  formatTextByFadeLevel,
  isWeakClozeWord,
  type FadeLevel,
} from "../utils/thoughtGroups";

interface StudioPageProps {
  loading?: boolean;
  materials: Material[];
  activeSession: PracticeSession | null;
  settings: PublicSettings | null;
  topicDrillContext?: TopicDrillContext | null;
  onReturnToTopic?: () => void;
  onExitTopicDrill?: () => void;
  onNextTopicDrill?: () => void;
  onGoTopicTransfer?: () => void;
  onStartDailyPackFromMaterial?: (mat: Material) => void;
  onActivateSession: (s: PracticeSession) => void;
  onUpdateSessionCache: (s: PracticeSession) => void;
  onClearActiveSession: () => void;
  onMaterialCreated: (m: Material) => void;
  onGoSettings: () => void;
}

export const StudioPage: React.FC<StudioPageProps> = ({
  loading = false,
  materials,
  activeSession,
  settings,
  topicDrillContext = null,
  onReturnToTopic,
  onExitTopicDrill,
  onNextTopicDrill,
  onGoTopicTransfer,
  onStartDailyPackFromMaterial,
  onActivateSession,
  onUpdateSessionCache,
  onClearActiveSession,
  onMaterialCreated,
  onGoSettings,
}) => {
  const waveformRef = useRef<DualWaveformHandle | null>(null);
  const recorderRef = useRef<AudioRecorderHandle | null>(null);
  const ttsRequestRef = useRef(0);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const segPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const segPreviewTimerRef = useRef<number | null>(null);
  const guideLoopGenRef = useRef<number>(0);
  const guideLoopOptsRef = useRef<{ rate: number; pauseMode: "none" | "1s" | "echo" }>({
    rate: 1.0,
    pauseMode: "none",
  });
  const lastPlayheadUpdateRef = useRef<number>(0);
  const userReqTokenRef = useRef<number>(0);
  const didInitRef = useRef<boolean>(false);
  const autoAiGuideTriggeredRef = useRef<Set<number>>(new Set());

  const [playheadSec, setPlayheadSec] = useState<number | null>(null);
  const [refPlayheadSec, setRefPlayheadSec] = useState<number | null>(null);
  const [refPausedAt, setRefPausedAt] = useState<number>(0);
  const [refPlaybackRate, setRefPlaybackRate] = useState<0.8 | 1.0>(1.0);
  const [guideActiveGroupIdx, setGuideActiveGroupIdx] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<"issues" | "feedback" | "story">("issues");
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);

  const [selectedMaterialId, setSelectedMaterialId] = useState<number | "">(
    topicDrillContext?.materialId ?? activeSession?.material_id ?? materials[0]?.id ?? ""
  );
  const [playingPreviewKey, setPlayingPreviewKey] = useState<string | null>(null);
  const [guideLoopPlaying, setGuideLoopPlaying] = useState(false);
  const [guideLoopPhase, setGuideLoopPhase] = useState<"playing" | "echo_wait" | null>(null);
  const [userFile, setUserFile] = useState<File | null>(null);
  const [userDurationSec, setUserDurationSec] = useState<number | null>(null);
  const [isRecording, setIsRecording] = useState(false);

  const [useAzure, setUseAzure] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [optionsOpen, setOptionsOpen] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [showNewMat, setShowNewMat] = useState(false);
  const [importTab, setImportTab] = useState<"local" | "link">("local");
  const [activeGuide, setActiveGuide] = useState<StudyGuide | null>(null);
  const [guideLoading, setGuideLoading] = useState(false);
  const [guideAiLoading, setGuideAiLoading] = useState(false);
  const [showProsodyCurve, setShowProsodyCurve] = useState(false);
  const [showWaveform, setShowWaveform] = useState(false);
  const [showCompareSection, setShowCompareSection] = useState(true);
  const [showAcousticDetails, setShowAcousticDetails] = useState(false);
  const [audioLessons, setAudioLessons] = useState<{
    openai: MaterialAudioLesson | null;
    gemini: MaterialAudioLesson | null;
  }>({ openai: null, gemini: null });
  const [audioLessonLoadingProvider, setAudioLessonLoadingProvider] =
    useState<VoiceReviewProvider | null>(null);
  const [audioLessonError, setAudioLessonError] = useState<string | null>(null);
  const audioLessonReqRef = useRef<number>(0);
  const tripleReplayGenRef = useRef<number>(0);
  const [lessonStopSignal, setLessonStopSignal] = useState(0);
  const [voiceReviewStopSignal, setVoiceReviewStopSignal] = useState(0);
  const [voiceProvider, setVoiceProvider] = useState<VoiceReviewProvider>(() => {
    try {
      const saved = window.localStorage.getItem("studio_voice_review_provider");
      if (saved === "gemini" || saved === "openai") return saved;
    } catch {
      // ignore storage failure
    }
    return "openai";
  });
  const [openaiAudioVoice, setOpenaiAudioVoice] = useState<string>(() => {
    try {
      return window.localStorage.getItem("studio_openai_audio_voice") || "cedar";
    } catch {
      return "cedar";
    }
  });
  const [voiceReviews, setVoiceReviews] = useState<{
    openai: SessionVoiceReview | null;
    gemini: SessionVoiceReview | null;
  }>({ openai: null, gemini: null });
  const [voiceReviewLoadingProvider, setVoiceReviewLoadingProvider] =
    useState<VoiceReviewProvider | null>(null);
  const [voiceReviewError, setVoiceReviewError] = useState<string | null>(null);
  const voiceReviewReqRef = useRef<number>(0);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreMenuOpen]);

  const [inspectedWordIdx, setInspectedWordIdx] = useState<number | null>(null);

  const [feedbackDraft, setFeedbackDraft] = useState(activeSession?.feedback_md ?? "");
  const [storyDraft, setStoryDraft] = useState(activeSession?.next_story_md ?? "");
  const [autoSavedAt, setAutoSavedAt] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // V1.2 convenience states
  const [autoAiFeedback, setAutoAiFeedback] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("studio_auto_ai_feedback") !== "0";
    } catch {
      return true;
    }
  });
  const activeSessionIdRef = useRef<number | null>(activeSession?.id ?? null);
  useEffect(() => {
    activeSessionIdRef.current = activeSession?.id ?? null;
  }, [activeSession?.id]);

  // Auto-display 4-field coach cards when opening a session with valid coaching JSON
  useEffect(() => {
    if (!activeSession) return;
    const raw = (activeSession.feedback_md || "").trim();
    if (!raw) {
      setPreviewMode(false);
      return;
    }
    const isJsonCards = Boolean(parseCoachingReport(raw));
    if (isJsonCards) {
      setPreviewMode(true);
    }
  }, [activeSession?.id]);
  const [fadeLevel, setFadeLevel] = useState<FadeLevel>("full");
  const [showIpa, setShowIpa] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("studio_show_ipa") !== "0";
    } catch {
      return true;
    }
  });
  const [issueScope, setIssueScope] = useState<"focus" | "all">("focus");
  const [issueCategory, setIssueCategory] = useState<"all" | "epenthesis" | "phoneme" | "pronunciation" | "prosody">("all");
  const [tightLoopActive, setTightLoopActive] = useState(false);
  const [ttsPlayingKey, setTtsPlayingKey] = useState<string | null>(null);
  const [ttsBusyKey, setTtsBusyKey] = useState<string | null>(null);
  const [activeGroupIdx, setActiveGroupIdx] = useState<number>(0);
  const [echoOpen, setEchoOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [echoTarget, setEchoTarget] = useState<{
    title: string;
    audioUrl: string;
    text: string;
    startSec: number;
    endSec?: number;
    durationSec: number;
  } | null>(null);
  const [dragUserActive, setDragUserActive] = useState(false);
  const autoSaveTimerRef = useRef<number | null>(null);
  const lastSavedTextRef = useRef<{ id: number; fb: string; st: string }>({ id: -1, fb: "", st: "" });
  const latestDraftRef = useRef<{ id: number | null; fb: string; st: string }>({
    id: activeSession?.id ?? null,
    fb: activeSession?.feedback_md ?? "",
    st: activeSession?.next_story_md ?? "",
  });
  const useAzureRef = useRef(useAzure);
  const selectedMaterialIdRef = useRef(selectedMaterialId);
  useEffect(() => {
    useAzureRef.current = useAzure;
  }, [useAzure]);
  useEffect(() => {
    selectedMaterialIdRef.current = selectedMaterialId;
  }, [selectedMaterialId]);
  useEffect(() => {
    latestDraftRef.current = {
      id: activeSession?.id ?? null,
      fb: feedbackDraft,
      st: storyDraft,
    };
  }, [activeSession?.id, feedbackDraft, storyDraft]);

  // Cold-start fix: only auto-open capture/import when loading finishes with zero sessions/materials
  useEffect(() => {
    if (loading || didInitRef.current) return;
    didInitRef.current = true;
    if (!activeSession) {
      setControlsOpen(true);
      if (materials.length === 0) setShowNewMat(true);
    }
  }, [loading, activeSession, materials.length]);

  const flushPendingDraft = (sid: number, fb: string, st: string) => {
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (lastSavedTextRef.current.id !== sid) return;
    if (fb === lastSavedTextRef.current.fb && st === lastSavedTextRef.current.st) return;
    lastSavedTextRef.current = { id: sid, fb, st };
    api
      .updateSessionText(sid, { feedback_md: fb, next_story_md: st })
      .then((updated) => {
        onUpdateSessionCache(updated);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (topicDrillContext?.materialId) {
      setSelectedMaterialId(topicDrillContext.materialId);
    }
  }, [topicDrillContext?.materialId, topicDrillContext?.drillId]);

  useEffect(() => {
    if (activeSession) {
      if (!topicDrillContext || activeSession.material_id === topicDrillContext.materialId) {
        setSelectedMaterialId(activeSession.material_id);
      }
      setFeedbackDraft(activeSession.feedback_md || "");
      setStoryDraft(activeSession.next_story_md || "");
      lastSavedTextRef.current = {
        id: activeSession.id,
        fb: activeSession.feedback_md || "",
        st: activeSession.next_story_md || "",
      };
      setAutoSavedAt(null);
      setInspectedWordIdx(null);
      setActiveIssueId(null);
      setActiveGroupIdx(0);
      setPlayheadSec(null);
    }
    return () => {
      const d = latestDraftRef.current;
      if (d.id !== null) flushPendingDraft(d.id, d.fb, d.st);
    };
  }, [activeSession?.id]);

  // Debounced auto-save: uses onUpdateSessionCache so delayed responses NEVER hijack activeSession
  useEffect(() => {
    if (!activeSession) return;
    if (lastSavedTextRef.current.id !== activeSession.id) return;
    if (feedbackDraft === lastSavedTextRef.current.fb && storyDraft === lastSavedTextRef.current.st) return;

    if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    const sid = activeSession.id;
    const fb = feedbackDraft;
    const st = storyDraft;
    autoSaveTimerRef.current = window.setTimeout(async () => {
      try {
        const updated = await api.updateSessionText(sid, { feedback_md: fb, next_story_md: st });
        lastSavedTextRef.current = { id: sid, fb, st };
        const now = new Date();
        setAutoSavedAt(
          `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
        );
        onUpdateSessionCache(updated);
      } catch {
        // silent fail
      }
    }, 1200);

    return () => {
      if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    };
  }, [feedbackDraft, storyDraft, activeSession?.id]);

  useEffect(() => {
    if (!selectedMaterialId && materials.length > 0) {
      setSelectedMaterialId(materials[0].id);
    }
  }, [materials, selectedMaterialId]);

  useEffect(() => {
    return () => {
      if (segPreviewTimerRef.current) window.clearTimeout(segPreviewTimerRef.current);
      if (segPreviewAudioRef.current) segPreviewAudioRef.current.pause();
      ttsRequestRef.current += 1;
      ttsAudioRef.current?.pause();
    };
  }, []);

  const showToast = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => setStatusMsg(null), 3200);
  };

  const stopSegmentPreview = () => {
    guideLoopGenRef.current += 1;
    tripleReplayGenRef.current += 1;
    if (segPreviewTimerRef.current) {
      window.clearTimeout(segPreviewTimerRef.current);
      segPreviewTimerRef.current = null;
    }
    if (segPreviewAudioRef.current) {
      segPreviewAudioRef.current.ontimeupdate = null;
      segPreviewAudioRef.current.onended = null;
      segPreviewAudioRef.current.pause();
      segPreviewAudioRef.current = null;
    }
    setPlayingPreviewKey(null);
    setGuideLoopPlaying(false);
    setGuideLoopPhase(null);
    setRefPlayheadSec(null);
  };

  // Echo and the microphone need exclusive playback, including pending TTS, lesson, and voice review.
  const stopStudioPlayback = () => {
    waveformRef.current?.stopAll();
    ttsRequestRef.current += 1;
    ttsAudioRef.current?.pause();
    stopSegmentPreview();
    setLessonStopSignal((n) => n + 1);
    setVoiceReviewStopSignal((n) => n + 1);
  };

  useEffect(() => {
    if (isRecording || echoOpen) stopStudioPlayback();
  }, [isRecording, echoOpen]);

  const previewDetectedSegment = (
    url: string,
    startSec: number,
    endSec: number,
    key?: string,
    options?: { rate?: number; trackPlayhead?: boolean }
  ) => {
    if (isRecording) return;
    if (key && playingPreviewKey === key) {
      stopSegmentPreview();
      return;
    }
    stopSegmentPreview();
    setLessonStopSignal((n) => n + 1);
    setVoiceReviewStopSignal((n) => n + 1);
    const rate = options?.rate ?? 1.0;
    const audio = new Audio(url);
    audio.playbackRate = rate;
    segPreviewAudioRef.current = audio;
    setPlayingPreviewKey(key ?? url);
    audio.currentTime = Math.max(0, startSec);
    if (options?.trackPlayhead) {
      setRefPlayheadSec(Math.max(0, startSec));
      audio.ontimeupdate = () => {
        setRefPlayheadSec(Number(audio.currentTime.toFixed(2)));
      };
    }
    audio.onended = () => {
      setPlayingPreviewKey(null);
      setRefPlayheadSec(null);
    };
    audio.play().catch(() => {
      setPlayingPreviewKey(null);
      setRefPlayheadSec(null);
    });
    const wallMs = ((Math.max(0.2, endSec - startSec)) / Math.max(0.5, rate)) * 1000 + 120;
    segPreviewTimerRef.current = window.setTimeout(() => {
      stopSegmentPreview();
    }, Math.max(350, wallMs));
  };

  const handleTimeUpdate = (track: "ref" | "user", time: number) => {
    const now = performance.now();
    if (now - lastPlayheadUpdateRef.current < 90) return;
    lastPlayheadUpdateRef.current = now;
    if (track === "ref") {
      setPlayheadSec(Number(time.toFixed(2)));
    } else if (activeSession && activeSession.user_duration > 0) {
      // Approximate mapping for user track playhead onto ref chart timeline
      const ratio = activeSession.ref_duration / activeSession.user_duration;
      setPlayheadSec(Number((time * ratio).toFixed(2)));
    }
  };

  const findAlignmentByUserIdx = (uIdx: number) => {
    return activeSession?.word_alignment?.find((p) => p.user_idx === uIdx);
  };

  const playABClip = (rS: number, rE: number, uS: number, uE: number, pad = 0.35) => {
    if (waveformRef.current) {
      waveformRef.current.playABWordPair(rS, rE, uS, uE, pad);
      return;
    }
    if (!activeSession) return;
    stopSegmentPreview();
    const refStart = Math.max(0, rS - pad);
    const refEnd = Math.min(activeSession.ref_duration, Math.max(refStart + 0.3, rE + pad));
    const usrStart = Math.max(0, uS - pad);
    const usrEnd = Math.min(activeSession.user_duration, Math.max(usrStart + 0.3, uE + pad));

    const playSegment = (url: string, start: number, end: number, onDone?: () => void) => {
      const audio = new Audio(url);
      segPreviewAudioRef.current = audio;
      setPlayingPreviewKey("ab-clip");
      audio.currentTime = start;
      audio.play().catch(() => {
        setPlayingPreviewKey(null);
      });
      const durMs = Math.max(300, (end - start) * 1000 + 80);
      segPreviewTimerRef.current = window.setTimeout(() => {
        audio.pause();
        if (onDone) {
          segPreviewTimerRef.current = window.setTimeout(onDone, 220);
        } else {
          setPlayingPreviewKey(null);
        }
      }, durMs);
    };

    playSegment(activeSession.ref_audio_url, refStart, refEnd, () => {
      playSegment(activeSession.user_audio_url, usrStart, usrEnd);
    });
  };

  const activateIssue = (item: IssueItem) => {
    setActiveIssueId(item.id);
    if (item.user_idx !== undefined && item.user_idx !== null) {
      setInspectedWordIdx(item.user_idx);
    }
    const uS = item.user_start_sec ?? item.start_sec;
    const uE = item.user_end_sec ?? item.end_sec;
    playABClip(item.start_sec, item.end_sec, uS, uE, 0.4);
  };

  const activateWord = (w: AzureWord, uIdx: number) => {
    setInspectedWordIdx(uIdx);
    const matchingIssue = activeSession?.top_issues.find(
      (i) => i.user_idx !== undefined && i.user_idx !== null && i.user_idx === uIdx
    );
    setActiveIssueId(matchingIssue?.id ?? null);
    const pair = findAlignmentByUserIdx(uIdx);
    const rS = pair?.ref_start_sec ?? w.offset_sec;
    const rE = pair?.ref_end_sec ?? w.offset_sec + w.duration_sec;
    const uS = pair?.user_start_sec ?? w.offset_sec;
    const uE = pair?.user_end_sec ?? w.offset_sec + w.duration_sec;
    playABClip(rS, rE, uS, uE, 0.4);
  };

  const thoughtGroups = React.useMemo(() => {
    if (!activeSession) return [];
    return buildThoughtGroups(
      activeSession.azure?.enabled ? activeSession.azure.words : undefined,
      activeSession.material_transcript,
      activeSession.ref_duration
    );
  }, [activeSession?.id, activeSession?.azure?.words, activeSession?.material_transcript, activeSession?.ref_duration]);

  const activeGroup = thoughtGroups[activeGroupIdx] ?? thoughtGroups[0] ?? null;

  const playThoughtGroup = (groupIdx: number) => {
    const grp = thoughtGroups[groupIdx];
    if (!grp || !activeSession) return;
    setActiveGroupIdx(groupIdx);
    const refPairs = (activeSession.word_alignment || []).filter(
      (p) => p.user_idx !== undefined && p.user_idx >= grp.startWordIdx && p.user_idx <= grp.endWordIdx
    );
    if (refPairs.length > 0) {
      const rS = Math.min(...refPairs.map((p) => p.ref_start_sec));
      const rE = Math.max(...refPairs.map((p) => p.ref_end_sec));
      const uS = Math.min(...refPairs.map((p) => p.user_start_sec));
      const uE = Math.max(...refPairs.map((p) => p.user_end_sec));
      playABClip(rS, rE, uS, uE, 0.2);
    } else if (waveformRef.current) {
      waveformRef.current.seekAndPlayRef(grp.startSec, grp.endSec);
    } else {
      previewDetectedSegment(activeSession.ref_audio_url, grp.startSec, grp.endSec, `tg-${groupIdx}`);
    }
  };

  const openEchoForFull = () => {
    if (activeSession && (!controlsOpen || Number(selectedMaterialId) === activeSession.material_id)) {
      setEchoTarget({
        title: `${activeSession.material_title} · 整段`,
        audioUrl: activeSession.ref_audio_url,
        text: activeSession.material_transcript,
        startSec: 0,
        endSec: activeSession.ref_duration,
        durationSec: activeSession.ref_duration,
      });
      setEchoOpen(true);
    } else if (selectedMaterial) {
      setEchoTarget({
        title: `${selectedMaterial.title} · 整段`,
        audioUrl: selectedMaterial.ref_audio_url,
        text: selectedMaterial.transcript,
        startSec: 0,
        endSec: selectedMaterial.duration,
        durationSec: selectedMaterial.duration,
      });
      setEchoOpen(true);
    }
  };

  const openEchoForGroup = (grpIdx: number) => {
    const grp = thoughtGroups[grpIdx];
    if (!grp || !activeSession) return;
    const refPairs = (activeSession.word_alignment || []).filter(
      (p) => p.user_idx !== undefined && p.user_idx >= grp.startWordIdx && p.user_idx <= grp.endWordIdx
    );
    const startSec = refPairs.length > 0 ? Math.min(...refPairs.map((p) => p.ref_start_sec)) : grp.startSec;
    const endSec = refPairs.length > 0 ? Math.max(...refPairs.map((p) => p.ref_end_sec)) : grp.endSec;
    setEchoTarget({
      title: `${activeSession.material_title} · 意群 ${grpIdx + 1}/${thoughtGroups.length}`,
      audioUrl: activeSession.ref_audio_url,
      text: grp.text,
      startSec: Math.max(0, startSec - 0.12),
      endSec: endSec + 0.15,
      durationSec: activeSession.ref_duration,
    });
    setEchoOpen(true);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (echoOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      // Global Esc stops playback
      if (e.key === "Escape") {
        stopStudioPlayback();
        return;
      }

      // Unified Study Guide shortcuts (Study Guide is always primary on top)
      if (selectedMaterial) {
        if ((e.key === "r" || e.key === "R") && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          recorderRef.current?.toggleRecording();
          return;
        }
        if (isRecording) return;
        if (activeSession && ["1", "2", "3", "4", "5"].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          if (rightTab === "issues") {
            const idx = Number(e.key) - 1;
            const item = filteredIssues[idx];
            if (item) {
              e.preventDefault();
              activateIssue(item);
              return;
            }
          }
        }
        const groups = activeGuide?.groups ?? [];
        if (e.key === "ArrowRight" && groups.length > 0) {
          e.preventDefault();
          const next = guideActiveGroupIdx === null ? 0 : Math.min(groups.length - 1, guideActiveGroupIdx + 1);
          setGuideActiveGroupIdx(next);
          playGuideGroup(groups[next]);
        } else if (e.key === "ArrowLeft" && groups.length > 0) {
          e.preventDefault();
          const prev = guideActiveGroupIdx === null ? 0 : Math.max(0, guideActiveGroupIdx - 1);
          setGuideActiveGroupIdx(prev);
          playGuideGroup(groups[prev]);
        } else if (e.key === " " && !e.metaKey && !e.ctrlKey && !e.altKey && !showWaveform) {
          e.preventDefault();
          if (guideActiveGroupIdx !== null && groups[guideActiveGroupIdx]) {
            playGuideGroup(groups[guideActiveGroupIdx]);
          } else {
            toggleFullRefPlayback(false);
          }
        } else if ((e.key === "e" || e.key === "E") && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          if (guideActiveGroupIdx !== null && groups[guideActiveGroupIdx]) {
            echoGuideGroup(groups[guideActiveGroupIdx]);
          } else {
            openEchoForFull();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const selectedMaterial = materials.find((m) => m.id === Number(selectedMaterialId));

  const targetGuideMatId = Number(selectedMaterialId) || activeSession?.material_id || null;
  const targetGuideMat = materials.find((m) => m.id === targetGuideMatId) ?? null;

  const toggleFullRefPlayback = (forceRestart = false) => {
    if (!selectedMaterial) return;
    const key = "prepractice-ref-full";
    if (!forceRestart && playingPreviewKey === key && segPreviewAudioRef.current) {
      // Pause in place and remember exact timestamp so next click resumes!
      const pausedAt = Number(segPreviewAudioRef.current.currentTime.toFixed(2));
      stopSegmentPreview();
      setRefPausedAt(pausedAt);
      setRefPlayheadSec(pausedAt);
      return;
    }
    const startAt =
      !forceRestart && refPausedAt > 0.2 && refPausedAt < selectedMaterial.duration - 0.5
        ? refPausedAt
        : 0;
    setRefPausedAt(0);
    previewDetectedSegment(
      selectedMaterial.ref_audio_url,
      startAt,
      selectedMaterial.duration,
      key,
      { rate: refPlaybackRate, trackPlayhead: true }
    );
  };

  useEffect(() => {
    setActiveGuide(null);
    setGuideActiveGroupIdx(null);
    setRefPausedAt(0);
    if (!targetGuideMatId) return;

    let cancelled = false;
    setGuideLoading(true);
    api
      .getMaterialGuide(targetGuideMatId)
      .then((g) => {
        if (cancelled) return;
        setActiveGuide(g);
        // Automatically trigger Gemini Layer 2 reading guide once for newly prepared materials (R06: only after external consent)
        const hasGemini = Boolean(settings?.configured.gemini);
        const hasExternalConsent = settings?.values?.external_consent_ack === "1";
        if (
          hasGemini &&
          hasExternalConsent &&
          !g.ai_guide?.ok &&
          g.groups.length > 0 &&
          !autoAiGuideTriggeredRef.current.has(targetGuideMatId)
        ) {
          autoAiGuideTriggeredRef.current.add(targetGuideMatId);
          setGuideAiLoading(true);
          api
            .refreshMaterialGuide(targetGuideMatId, true)
            .then((enriched) => {
              if (!cancelled && Number(selectedMaterialIdRef.current) === targetGuideMatId) {
                setActiveGuide(enriched);
              }
            })
            .catch(() => {
              // Silent background fallback — Layer 1 deterministic IPA + intonation guide stays visible
            })
            .finally(() => {
              if (!cancelled) setGuideAiLoading(false);
            });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setGuideLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [targetGuideMatId, settings?.configured.gemini]);

  const handleRefreshGuide = async (withAi: boolean) => {
    const matId = selectedMaterial?.id ?? activeSession?.material_id;
    if (!matId) return;
    if (withAi) setGuideAiLoading(true);
    else setGuideLoading(true);
    setError(null);
    try {
      const g = await api.refreshMaterialGuide(matId, withAi);
      setActiveGuide(g);
      showToast(withAi ? "已通过 Gemini 生成原声导读并缓存" : "已重算本地声学预习总谱");
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新预习总谱失败");
    } finally {
      setGuideLoading(false);
      setGuideAiLoading(false);
    }
  };

  const playGuideGroup = (g: GuideGroup) => {
    const mat = targetGuideMat ?? selectedMaterial;
    if (!mat) return;
    previewDetectedSegment(
      mat.ref_audio_url,
      Math.max(0, g.start_sec - 0.08),
      g.end_sec + 0.12,
      `guide-grp-${g.index}`,
      { rate: refPlaybackRate, trackPlayhead: true }
    );
  };

  const playGuideRange = (startSec: number, endSec: number, key: string) => {
    const mat = targetGuideMat ?? selectedMaterial;
    if (!mat) return;
    previewDetectedSegment(mat.ref_audio_url, startSec, endSec, key, {
      rate: refPlaybackRate,
      trackPlayhead: true,
    });
  };

  const updateGuideLoopOpts = (opts: { rate: number; pauseMode: "none" | "1s" | "echo" }) => {
    guideLoopOptsRef.current = opts;
    if (segPreviewAudioRef.current && guideLoopPlaying) {
      segPreviewAudioRef.current.playbackRate = opts.rate;
    }
  };

  const startGuideLoop = (
    ranges: { startSec: number; endSec: number }[],
    opts: { rate: number; pauseMode: "none" | "1s" | "echo" }
  ) => {
    if (isRecording || ranges.length === 0) return;
    const mat = targetGuideMat ?? selectedMaterial;
    if (!mat) return;

    stopStudioPlayback();
    guideLoopOptsRef.current = opts;
    const myGen = ++guideLoopGenRef.current;
    const audio = new Audio(mat.ref_audio_url);
    segPreviewAudioRef.current = audio;
    setPlayingPreviewKey("guide-loop");
    setGuideLoopPlaying(true);
    setGuideLoopPhase("playing");

    const totalSpokenSec = ranges.reduce((acc, r) => acc + Math.max(0.25, r.endSec - r.startSec), 0);

    const playSliceAt = (sliceIdx: number) => {
      if (guideLoopGenRef.current !== myGen) return;
      const curOpts = guideLoopOptsRef.current;
      const slice = ranges[sliceIdx];
      if (!slice) return;

      const rate = Math.max(0.5, curOpts.rate || 1.0);
      setGuideLoopPhase("playing");
      audio.playbackRate = rate;
      audio.currentTime = Math.max(0, slice.startSec);
      setRefPlayheadSec(Number(Math.max(0, slice.startSec).toFixed(2)));

      let advanced = false;
      const finishSlice = () => {
        if (advanced || guideLoopGenRef.current !== myGen) return;
        advanced = true;
        if (segPreviewTimerRef.current) {
          window.clearTimeout(segPreviewTimerRef.current);
          segPreviewTimerRef.current = null;
        }
        audio.ontimeupdate = null;
        audio.onended = null;
        audio.pause();

        const nextIdx = sliceIdx + 1;
        if (nextIdx < ranges.length) {
          // Natural short breath pause between non-contiguous selected segments
          segPreviewTimerRef.current = window.setTimeout(() => {
            playSliceAt(nextIdx);
          }, 420);
        } else {
          // Completed full pass -> pause according to current pauseMode before repeating!
          const latestOpts = guideLoopOptsRef.current;
          let waitMs = 420;
          if (latestOpts.pauseMode === "1s") {
            waitMs = 1000;
          } else if (latestOpts.pauseMode === "echo") {
            const echoSec = Math.min(12, Math.max(1.8, totalSpokenSec / Math.max(0.5, latestOpts.rate || 1.0) + 0.55));
            waitMs = Math.round(echoSec * 1000);
            setGuideLoopPhase("echo_wait");
            setRefPlayheadSec(null);
          }
          segPreviewTimerRef.current = window.setTimeout(() => {
            playSliceAt(0);
          }, waitMs);
        }
      };

      audio.ontimeupdate = () => {
        if (guideLoopGenRef.current !== myGen) return;
        setRefPlayheadSec(Number(audio.currentTime.toFixed(2)));
        if (audio.currentTime >= slice.endSec) {
          finishSlice();
        }
      };
      audio.onended = finishSlice;

      const sliceWallMs = ((Math.max(0.25, slice.endSec - slice.startSec)) / rate) * 1000 + 260;
      segPreviewTimerRef.current = window.setTimeout(finishSlice, Math.max(400, sliceWallMs));
      audio.play().catch(() => {
        if (guideLoopGenRef.current === myGen) stopSegmentPreview();
      });
    };

    playSliceAt(0);
  };

  const echoGuideGroup = (g: GuideGroup) => {
    if (isRecording) return;
    if (activeSession) {
      setEchoTarget({
        title: `${activeSession.material_title} · 意群 ${g.index + 1}`,
        audioUrl: activeSession.ref_audio_url,
        text: g.text,
        startSec: Math.max(0, g.start_sec - 0.12),
        endSec: g.end_sec + 0.15,
        durationSec: activeSession.ref_duration,
      });
      setEchoOpen(true);
      return;
    }
    const mat = targetGuideMat ?? selectedMaterial;
    if (!mat) return;
    setEchoTarget({
      title: `${mat.title} · 意群 ${g.index + 1}`,
      audioUrl: mat.ref_audio_url,
      text: g.text,
      startSec: Math.max(0, g.start_sec - 0.12),
      endSec: g.end_sec + 0.15,
      durationSec: mat.duration,
    });
    setEchoOpen(true);
  };

  const handleClearUserAudio = () => {
    userReqTokenRef.current += 1;
    setUserFile(null);
    setUserDurationSec(null);
  };

  const handleUserAudioReady = (file: File) => {
    const token = ++userReqTokenRef.current;
    setUserFile(file);
    setUserDurationSec(null);
    setError(null);
    // Read duration locally in-browser — always treat recording/upload as one single take (no multi-take splitting!)
    try {
      const objUrl = URL.createObjectURL(file);
      const probe = new Audio();
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        if (userReqTokenRef.current === token && Number.isFinite(probe.duration) && probe.duration > 0) {
          setUserDurationSec(Number(probe.duration.toFixed(1)));
        }
        URL.revokeObjectURL(objUrl);
      };
      probe.onerror = () => {
        URL.revokeObjectURL(objUrl);
      };
      probe.src = objUrl;
    } catch {
      // ignore local duration probe error
    }
  };

  const handleSelectVoiceProvider = (next: VoiceReviewProvider) => {
    setVoiceProvider(next);
    setVoiceReviewError(null);
    try {
      window.localStorage.setItem("studio_voice_review_provider", next);
    } catch {
      // ignore
    }
  };

  const handleSelectOpenaiAudioVoice = (nextVoice: string) => {
    setOpenaiAudioVoice(nextVoice);
    try {
      window.localStorage.setItem("studio_openai_audio_voice", nextVoice);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!settings) return;
    if (voiceProvider === "openai" && !settings.configured.openai && settings.configured.gemini) {
      setVoiceProvider("gemini");
    } else if (voiceProvider === "gemini" && !settings.configured.gemini && settings.configured.openai) {
      setVoiceProvider("openai");
    }
  }, [settings?.configured.openai, settings?.configured.gemini]);

  useEffect(() => {
    const sid = activeSession?.id;
    setVoiceReviews({ openai: null, gemini: null });
    setVoiceReviewError(null);
    if (!sid) {
      setVoiceReviewLoadingProvider(null);
      return;
    }
    const reqToken = ++voiceReviewReqRef.current;
    api
      .getVoiceReview(sid)
      .then((res) => {
        if (voiceReviewReqRef.current !== reqToken || activeSessionIdRef.current !== sid) return;
        if (res.reviews) {
          setVoiceReviews({
            openai: res.reviews.openai ?? null,
            gemini: res.reviews.gemini ?? null,
          });
        }
      })
      .catch(() => {
        // Silent cache probe failure
      });
  }, [activeSession?.id]);

  const handleToggleVoiceReviewStar = async (
    noteId: number,
    starred: boolean,
    provider: VoiceReviewProvider
  ) => {
    try {
      const res = await api.toggleVoiceReviewStar(noteId, starred);
      setVoiceReviews((prev) => {
        const cur = prev[provider];
        if (!cur || cur.note_id !== noteId) return prev;
        return { ...prev, [provider]: { ...cur, starred: res.item.starred } };
      });
      showToast(res.item.starred ? "已收藏到「记录 → 私教点评」学习资料库" : "已取消收藏");
    } catch (err) {
      setVoiceReviewError(err instanceof Error ? err.message : "收藏状态更新失败");
    }
  };

  const handleGenerateVoiceReview = (
    targetSid: number,
    provider: VoiceReviewProvider,
    force = false,
    voiceOverride?: string
  ) => {
    const providerOk =
      provider === "openai" ? Boolean(settings?.configured.openai) : Boolean(settings?.configured.gemini);
    if (!providerOk) return;
    const reqToken = ++voiceReviewReqRef.current;
    setVoiceReviewError(null);
    setVoiceReviewLoadingProvider(provider);
    api
      .generateVoiceReview(targetSid, {
        provider,
        voice: provider === "openai" ? voiceOverride ?? openaiAudioVoice : undefined,
        force,
      })
      .then((res) => {
        if (voiceReviewReqRef.current !== reqToken || activeSessionIdRef.current !== targetSid) return;
        setVoiceReviews((prev) => ({ ...prev, [provider]: res }));
        showToast(
          `${provider === "openai" ? "GPT Audio 1.5" : "Gemini 3.8"} 私教语音点评已就绪，点「播放私教语音」直接听`
        );
      })
      .catch((err) => {
        if (voiceReviewReqRef.current !== reqToken || activeSessionIdRef.current !== targetSid) return;
        setVoiceReviewError(err instanceof Error ? err.message : "私教语音点评失败");
      })
      .finally(() => {
        if (voiceReviewReqRef.current === reqToken) {
          setVoiceReviewLoadingProvider(null);
        }
      });
  };

  useEffect(() => {
    const mid = Number(selectedMaterialId);
    setAudioLessons({ openai: null, gemini: null });
    setAudioLessonError(null);
    if (!mid || !Number.isFinite(mid)) {
      setAudioLessonLoadingProvider(null);
      return;
    }
    const reqToken = ++audioLessonReqRef.current;
    api
      .getMaterialAudioLesson(mid)
      .then((res) => {
        if (audioLessonReqRef.current !== reqToken || Number(selectedMaterialIdRef.current) !== mid) return;
        if (res.lessons) {
          setAudioLessons({
            openai: res.lessons.openai ?? null,
            gemini: res.lessons.gemini ?? null,
          });
        }
      })
      .catch(() => {
        // silent cache probe
      });
  }, [selectedMaterialId]);

  const handleGenerateAudioLesson = (
    materialId: number,
    provider: VoiceReviewProvider,
    force = false,
    voiceOverride?: string
  ) => {
    const reqToken = ++audioLessonReqRef.current;
    setAudioLessonError(null);
    setAudioLessonLoadingProvider(provider);
    api
      .generateMaterialAudioLesson(materialId, {
        provider,
        voice: provider === "openai" ? voiceOverride ?? openaiAudioVoice : undefined,
        force,
      })
      .then((res) => {
        if (audioLessonReqRef.current !== reqToken || Number(selectedMaterialIdRef.current) !== materialId) return;
        setAudioLessons((prev) => ({ ...prev, [provider]: res }));
        showToast("录前私教语音精讲课已就绪，点播放即可听（支持下载）");
      })
      .catch((err) => {
        if (audioLessonReqRef.current !== reqToken || Number(selectedMaterialIdRef.current) !== materialId) return;
        setAudioLessonError(err instanceof Error ? err.message : "精讲课生成失败");
      })
      .finally(() => {
        if (audioLessonReqRef.current === reqToken) {
          setAudioLessonLoadingProvider(null);
        }
      });
  };

  const findPhraseSpanInSession = (phrase: string) => {
    if (!activeSession) return null;
    const tokens = phrase
      .toLowerCase()
      .replace(/[^a-z'\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) return null;

    const pairs = activeSession.word_alignment || [];
    const normPairs = pairs.map((p) => (p.norm || p.word || "").toLowerCase().replace(/[^a-z']/g, ""));
    let matchStart = -1;
    let matchEnd = -1;
    for (let i = 0; i <= normPairs.length - tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < tokens.length; j++) {
        if (normPairs[i + j] !== tokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matchStart = i;
        matchEnd = i + tokens.length - 1;
        break;
      }
    }
    if (matchStart < 0) {
      const keyTok = tokens.find((t) => t.length >= 3) || tokens[0];
      const idx = normPairs.findIndex((w) => w === keyTok);
      if (idx >= 0) {
        matchStart = idx;
        matchEnd = idx;
      }
    }
    if (matchStart >= 0) {
      const slice = pairs.slice(matchStart, matchEnd + 1);
      return {
        rS: Math.min(...slice.map((p) => p.ref_start_sec)),
        rE: Math.max(...slice.map((p) => p.ref_end_sec)),
        uS: Math.min(...slice.map((p) => p.user_start_sec)),
        uE: Math.max(...slice.map((p) => p.user_end_sec)),
        firstUserIdx: slice.find((p) => p.user_idx !== undefined && p.user_idx !== null)?.user_idx ?? null,
      };
    }
    return null;
  };

  const tripleReplayPhraseInSession = (phrase: string) => {
    if (!activeSession || isRecording) return;
    const span = findPhraseSpanInSession(phrase);
    if (!span) {
      locatePhraseInSession(phrase);
      return;
    }
    if (span.firstUserIdx !== null) {
      setInspectedWordIdx(span.firstUserIdx);
    }
    stopStudioPlayback();
    const myGen = ++tripleReplayGenRef.current;
    const pad = 0.22;
    const steps: { url: string; start: number; end: number; rate: number }[] = [
      { url: activeSession.user_audio_url, start: Math.max(0, span.uS - pad), end: span.uE + pad, rate: 0.85 },
      { url: activeSession.ref_audio_url, start: Math.max(0, span.rS - pad), end: span.rE + pad, rate: 0.85 },
      { url: activeSession.ref_audio_url, start: Math.max(0, span.rS - pad), end: span.rE + pad, rate: 1.0 },
    ];
    const playStep = (idx: number) => {
      if (tripleReplayGenRef.current !== myGen || idx >= steps.length) return;
      const st = steps[idx];
      const audio = new Audio(st.url);
      segPreviewAudioRef.current = audio;
      audio.playbackRate = st.rate;
      audio.currentTime = st.start;
      let done = false;
      const finish = () => {
        if (done || tripleReplayGenRef.current !== myGen) return;
        done = true;
        audio.ontimeupdate = null;
        audio.onended = null;
        audio.pause();
        if (idx + 1 < steps.length) {
          segPreviewTimerRef.current = window.setTimeout(() => playStep(idx + 1), 420);
        }
      };
      audio.ontimeupdate = () => {
        if (tripleReplayGenRef.current !== myGen) {
          audio.pause();
          return;
        }
        if (audio.currentTime >= st.end) finish();
      };
      audio.onended = finish;
      const wallMs = ((Math.max(0.25, st.end - st.start)) / st.rate) * 1000 + 280;
      segPreviewTimerRef.current = window.setTimeout(finish, Math.max(450, wallMs));
      audio.play().catch(finish);
    };
    showToast("三连慢听：你的录音 0.85x → 原声 0.85x → 原声常速");
    playStep(0);
  };

  const locatePhraseInSession = (phrase: string) => {
    if (!activeSession || isRecording) return;
    const tokens = phrase
      .toLowerCase()
      .replace(/[^a-z'\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) return;

    const pairs = activeSession.word_alignment || [];
    const normPairs = pairs.map((p) => (p.norm || p.word || "").toLowerCase().replace(/[^a-z']/g, ""));
    let matchStart = -1;
    let matchEnd = -1;
    for (let i = 0; i <= normPairs.length - tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < tokens.length; j++) {
        if (normPairs[i + j] !== tokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matchStart = i;
        matchEnd = i + tokens.length - 1;
        break;
      }
    }
    if (matchStart < 0) {
      // Fallback: match the first content token (>=3 chars)
      const keyTok = tokens.find((t) => t.length >= 3) || tokens[0];
      const idx = normPairs.findIndex((w) => w === keyTok);
      if (idx >= 0) {
        matchStart = idx;
        matchEnd = idx;
      }
    }
    if (matchStart >= 0) {
      const slice = pairs.slice(matchStart, matchEnd + 1);
      const rS = Math.min(...slice.map((p) => p.ref_start_sec));
      const rE = Math.max(...slice.map((p) => p.ref_end_sec));
      const uS = Math.min(...slice.map((p) => p.user_start_sec));
      const uE = Math.max(...slice.map((p) => p.user_end_sec));
      const firstUserIdx = slice.find((p) => p.user_idx !== undefined && p.user_idx !== null)?.user_idx;
      if (firstUserIdx !== undefined && firstUserIdx !== null) {
        setInspectedWordIdx(firstUserIdx);
      }
      playABClip(rS, rE, uS, uE, 0.25);
      return;
    }

    // Secondary fallback: Azure words array
    const azWords = activeSession.azure?.words || [];
    const keyTok = tokens.find((t) => t.length >= 3) || tokens[0];
    const azIdx = azWords.findIndex(
      (w) => w.word.toLowerCase().replace(/[^a-z']/g, "") === keyTok
    );
    if (azIdx >= 0) {
      activateWord(azWords[azIdx], azIdx);
    }
  };

  const maybeAutoGenerateCoaching = (session: PracticeSession) => {
    const oaiOk = Boolean(settings?.configured.openai);
    const gemOk = Boolean(settings?.configured.gemini);
    if (!autoAiFeedback || (!oaiOk && !gemOk)) return;
    if (session.prosody.summary.duration_mismatch || !session.prosody.summary.can_compare_global) return;
    const chosen: VoiceReviewProvider =
      voiceProvider === "openai"
        ? oaiOk
          ? "openai"
          : "gemini"
        : gemOk
        ? "gemini"
        : "openai";
    handleGenerateVoiceReview(session.id, chosen, false);
  };

  const handleReanalyze = async () => {
    if (!activeSession || reanalyzing) return;
    setReanalyzing(true);
    setError(null);
    const targetId = activeSession.id;
    try {
      const updated = await api.reanalyzeSession(targetId, false);
      onUpdateSessionCache(updated);
      if (activeIssueId && !updated.top_issues.some((i) => i.id === activeIssueId)) {
        setActiveIssueId(null);
      }
      showToast(`已重跑诊断（复用缓存音频与 Azure 数据，零额外额度），当前 ${updated.top_issues.length} 个核心问题`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重跑诊断失败");
    } finally {
      setReanalyzing(false);
    }
  };

  const handleVerdict = async (issueId: string, verdict: "improved" | "retry" | "false_positive") => {
    if (!activeSession) return;
    const current = activeSession.issue_verdicts?.[issueId];
    const next = current === verdict ? null : verdict;
    try {
      const updated = await api.updateSessionVerdict(activeSession.id, issueId, next);
      onUpdateSessionCache(updated);
      if (next === "false_positive") showToast("已标记为误报，后续将不再计入错题本与微故事");
      else if (next === "improved") showToast("太棒了！已标记为「已改善」");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存标记失败");
    }
  };

  const handleCompare = async () => {
    if (!selectedMaterialId) {
      setError("请先选择或创建一段参考材料。");
      return;
    }
    if (!userFile) {
      setError("请先录制或上传你的模仿音频。");
      return;
    }
    setError(null);
    setComparing(true);
    try {
      const form = new FormData();
      form.append("material_id", String(selectedMaterialId));
      form.append("use_azure", String(useAzure));
      if (topicDrillContext && Number(selectedMaterialId) === topicDrillContext.materialId) {
        form.append("unit_id", topicDrillContext.unitId);
        form.append("drill_id", topicDrillContext.drillId);
        form.append("attempt_id", `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      }
      form.append("audio", userFile);

      const session = await api.compareAudio(form);
      onActivateSession(session);
      setOptionsOpen(false);
      setShowCompareSection(true);
      setFeedbackDraft(session.feedback_md || "");
      setStoryDraft(session.next_story_md || "");
      setUserFile(null);
      setUserDurationSec(null);
      setControlsOpen(false);
      setIssueScope("focus");
      setIssueCategory("all");
      setRightTab("issues");
      requestAnimationFrame(() =>
        document.getElementById("latest-compare")?.scrollIntoView({ behavior: "smooth", block: "start" })
      );
      showToast(
        session.prosody.summary.duration_mismatch
          ? "已保存记录，但检测到时长不匹配（已熔断 DTW 曲线）"
          : "对齐对比完成！"
      );
      maybeAutoGenerateCoaching(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "对比失败");
    } finally {
      setComparing(false);
    }
  };

  const copyText = async (key: string, text: string, label: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    showToast(`已复制${label}，可直接粘贴`);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleCopyPrompt = async (kind: "coaching" | "next_story" | "siyuan_md") => {
    if (!activeSession) return;
    try {
      const res = await api.getPrompt(activeSession.id, kind);
      const label =
        kind === "coaching"
          ? "纠音点评 Prompt（含 JSON 证据）"
          : kind === "next_story"
          ? "下期微故事 Prompt"
          : "思源格式 Markdown";
      await copyText(kind, res.text, label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成 Prompt 失败");
    }
  };

  const parseCoachingReport = (raw: string): CoachingReport | null => {
    const trimmed = (raw || "").trim();
    if (!trimmed) return null;
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : trimmed.startsWith("{") ? trimmed : "";
    if (!candidate) return null;
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === "object" && Array.isArray(obj.cards)) {
        return {
          summary: typeof obj.summary === "string" ? obj.summary : "",
          cards: obj.cards,
        };
      }
    } catch {
      return null;
    }
    return null;
  };

  const handlePlayMinimalPair = async (a: string, b?: string) => {
    const key = `${a}|${b ?? ""}`;
    if (ttsBusyKey || isRecording) return;
    if (key === ttsPlayingKey) {
      ttsAudioRef.current?.pause();
      return;
    }
    const request = ++ttsRequestRef.current;
    waveformRef.current?.stopAll();
    setTtsBusyKey(key);
    try {
      const res = await api.synthesizePair(a, b);
      if (request !== ttsRequestRef.current) return;
      if (ttsAudioRef.current) ttsAudioRef.current.pause();
      const audio = new Audio(res.audio_url);
      ttsAudioRef.current = audio;
      audio.onplaying = () => setTtsPlayingKey(key);
      audio.onpause = () => {
        if (ttsAudioRef.current === audio) setTtsPlayingKey(null);
      };
      await audio.play();
    } catch (err) {
      setError(err instanceof Error ? err.message : "合成最小对立词失败");
    } finally {
      setTtsBusyKey(null);
    }
  };

  const handleAiGenerate = async (
    kind: "coaching" | "next_story",
    options?: { attachAudio?: boolean; focusUserIndices?: number[] }
  ) => {
    if (!activeSession) return;
    setError(null);
    setAiLoading(options?.attachAudio ? "coaching_audio" : kind);
    try {
      const res = await api.aiGenerate(activeSession.id, kind, options);
      if (kind === "coaching") {
        setFeedbackDraft(res.text);
        setRightTab("feedback");
      } else {
        setStoryDraft(res.text);
        setRightTab("story");
      }
      setPreviewMode(true);
      onUpdateSessionCache(res.session);
      showToast(
        res.audio_attached
          ? `已用 ${res.model} 完成「音频双锚定」教练卡诊断`
          : `已通过 ${res.provider} (${res.model}) 生成并保存`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI 生成失败");
    } finally {
      setAiLoading(null);
    }
  };

  const handleSaveText = async () => {
    if (!activeSession) return;
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    setSaving(true);
    try {
      const updated = await api.updateSessionText(activeSession.id, {
        feedback_md: feedbackDraft,
        next_story_md: storyDraft,
      });
      lastSavedTextRef.current = { id: activeSession.id, fb: feedbackDraft, st: storyDraft };
      onUpdateSessionCache(updated);
      showToast("点评与练习稿已保存到本地 SQLite");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handlePushSiYuan = async () => {
    if (!activeSession) return;
    try {
      await api.updateSessionText(activeSession.id, {
        feedback_md: feedbackDraft,
        next_story_md: storyDraft,
      });
      const res = await api.pushSiYuan(activeSession.id);
      showToast(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "推送思源笔记失败");
    }
  };

  const llmReady = settings?.configured.llm_any ?? false;
  const openaiReady = settings?.configured.openai ?? false;
  const geminiReady = settings?.configured.gemini ?? false;
  const azureReady = settings?.configured.azure ?? false;
  const groqReady = settings?.configured.groq ?? false;
  const siyuanReady = settings?.configured.siyuan ?? false;

  const scoreTone = (val?: number | null) => {
    if (val === undefined || val === null) return "border-slate-200 bg-slate-50 text-slate-500";
    if (val >= 90) return "border-emerald-200 bg-emerald-50 text-emerald-700";
    if (val >= 80) return "border-sky-200 bg-sky-50 text-sky-700";
    if (val >= 70) return "border-amber-200 bg-amber-50 text-amber-700";
    return "border-rose-200 bg-rose-50 text-rose-700";
  };

  const refDurForMatch = selectedMaterial?.duration ?? 0;
  const previewRatio =
    userDurationSec && refDurForMatch > 0 ? userDurationSec / refDurForMatch : null;
  const previewRatioOk = previewRatio !== null && previewRatio >= 0.65 && previewRatio <= 1.5;

  const toggleShowIpa = () => {
    setShowIpa((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("studio_show_ipa", next ? "1" : "0");
      } catch {
        // ignore storage failures
      }
      return next;
    });
  };

  const getIssueBucket = (item: IssueItem): "epenthesis" | "phoneme" | "pronunciation" | "prosody" => {
    if (item.category === "epenthesis_stop") return "epenthesis";
    if (item.source === "phoneme") return "phoneme";
    if (item.source === "azure") return "pronunciation";
    return "prosody";
  };

  const wordIpaByIdx = (uIdx: number | null | undefined): string => {
    if (uIdx === null || uIdx === undefined || !activeSession?.azure?.words) return "";
    const w = activeSession.azure.words[uIdx];
    if (!w) return "";
    if (w.canonical_ipa) return w.canonical_ipa;
    if (!w.phonemes?.length) return "";
    return w.phonemes.map((p) => p.phoneme).join("");
  };

  const focusIssues = React.useMemo(() => {
    if (!activeSession) return [];
    const flagged = activeSession.top_issues.filter((i) => i.is_focus);
    return flagged.length > 0 ? flagged : activeSession.top_issues.slice(0, 5);
  }, [activeSession?.id, activeSession?.top_issues]);

  const epenthesisAfterUserIdx = React.useMemo(() => {
    const map = new Map<number, NonNullable<IssueItem["occurrences"]>[number]>();
    if (!activeSession) return map;
    for (const item of activeSession.top_issues) {
      if (item.category === "epenthesis_stop" && item.occurrences) {
        for (const occ of item.occurrences) {
          if (occ.user_idx !== null && occ.user_idx !== undefined) {
            map.set(occ.user_idx, occ);
          }
        }
      }
    }
    return map;
  }, [activeSession?.id, activeSession?.top_issues]);

  const wordIssueMap = React.useMemo(() => {
    const map = new Map<number, IssueItem[]>();
    if (!activeSession) return map;
    for (const item of activeSession.top_issues) {
      if (item.category === "epenthesis_stop") continue;
      if (item.user_idx !== null && item.user_idx !== undefined) {
        const list = map.get(item.user_idx) ?? [];
        list.push(item);
        map.set(item.user_idx, list);
      }
    }
    return map;
  }, [activeSession?.id, activeSession?.top_issues]);

  const scopedIssues = React.useMemo(() => {
    if (!activeSession) return [];
    return issueScope === "focus" ? focusIssues : activeSession.top_issues;
  }, [activeSession, issueScope, focusIssues]);

  const issueCategoryCounts = React.useMemo(() => {
    const counts = { all: scopedIssues.length, epenthesis: 0, phoneme: 0, pronunciation: 0, prosody: 0 };
    for (const item of scopedIssues) {
      counts[getIssueBucket(item)] += 1;
    }
    return counts;
  }, [scopedIssues]);

  const filteredIssues = React.useMemo(() => {
    if (issueCategory === "all") return scopedIssues;
    return scopedIssues.filter((i) => getIssueBucket(i) === issueCategory);
  }, [scopedIssues, issueCategory]);

  const parsedCoachingReport = React.useMemo(
    () => parseCoachingReport(feedbackDraft),
    [feedbackDraft]
  );

  const inspectedWord =
    inspectedWordIdx !== null && activeSession?.azure?.words
      ? activeSession.azure.words[inspectedWordIdx] ?? null
      : null;
  const inspectedPair = inspectedWordIdx !== null ? findAlignmentByUserIdx(inspectedWordIdx) : undefined;
  const activeIssueUserIdx =
    activeSession?.top_issues.find((i) => i.id === activeIssueId)?.user_idx ?? null;

  const preparing = Boolean(selectedMaterial);
  const importing = showNewMat;
  const showCapture = optionsOpen || !selectedMaterial;
  const materialPicker = (
    <select
      aria-label="参考材料"
      title={selectedMaterial?.title}
      disabled={isRecording}
      value={selectedMaterialId}
      onChange={(e) => {
        userReqTokenRef.current += 1;
        const nextId = e.target.value ? Number(e.target.value) : "";
        setSelectedMaterialId(nextId);
        // F04 fix: explicitly exit topicDrillContext if user switches away to another material
        if (topicDrillContext && nextId !== topicDrillContext.materialId) {
          onExitTopicDrill?.();
        }
        if (activeSession && nextId && nextId !== activeSession.material_id) {
          onClearActiveSession();
        }
      }}
      className="studio-input min-w-0 w-full flex-1 truncate px-3 py-2 text-sm font-medium"
    >
      <option value="">请选择材料...</option>
      {materials.map((m) => (
        <option key={m.id} value={m.id}>
          {m.title} ({m.duration.toFixed(1)}s){m.ref_prosody_cached ? " · 已缓存" : ""}
        </option>
      ))}
    </select>
  );
  const recorder = (
    <AudioRecorder
      ref={recorderRef}
      onRecorded={(f) => {
        // NEVER auto-submit for comparison on stop — let user preview, clear/re-record, or explicitly click 评估对比!
        handleUserAudioReady(f);
      }}
      onCleared={handleClearUserAudio}
      onRecordingStateChange={setIsRecording}
      disabled={comparing}
    />
  );

  if (loading) {
    return (
      <div role="status" className="studio-card flex items-center gap-2 p-6 text-sm text-slate-600">
        <Loader2 className="size-4 animate-spin text-sky-600" /> 正在载入练习…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {topicDrillContext && (
        <div className="studio-card flex flex-wrap items-center justify-between gap-2.5 border-sky-200 bg-sky-50/60 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onReturnToTopic}
              className="inline-flex min-h-[36px] items-center font-semibold text-sky-700 hover:underline"
            >
              ← 返回主题：{topicDrillContext.unitTitle}
            </button>
            <span className="rounded-md bg-white px-2 py-0.5 text-slate-600 ring-1 ring-sky-200">
              {topicDrillContext.totalDrills === 1 && topicDrillContext.focusId === "evening_full"
                ? "精修整段 30s 晚间短文"
                : `精修第 ${topicDrillContext.drillIndex + 1} / ${topicDrillContext.totalDrills} 句`}
            </span>
            <span className="text-slate-500">· 美音合成示范</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {topicDrillContext.drillIndex + 1 < topicDrillContext.totalDrills && onNextTopicDrill && (
              <button type="button" onClick={onNextTopicDrill} className="studio-action text-xs">
                下一句 →
              </button>
            )}
            {onGoTopicTransfer && (
              <button
                type="button"
                onClick={onGoTopicTransfer}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
              >
                换题脱稿说 →
              </button>
            )}
          </div>
        </div>
      )}

      {statusMsg && (
        <div role="status" className="studio-toast flex items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2.5 text-xs font-medium text-emerald-700 shadow-lg">
          <Check className="h-4 w-4 text-emerald-600" />
          {statusMsg}
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="underline opacity-80 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {materials.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 basis-full items-center gap-3 sm:max-w-xl sm:flex-1">
            <h2 className="studio-title shrink-0">预习总谱</h2>
            {materialPicker}
          </div>
          <div className="flex items-center gap-2">
            {!topicDrillContext && selectedMaterial && selectedMaterial.transcript?.trim() && onStartDailyPackFromMaterial && (
              <button
                type="button"
                disabled={isRecording}
                onClick={() => onStartDailyPackFromMaterial(selectedMaterial)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50"
                title="以当前原声片段为起点，进入 25 分钟听说读写 + 角色反问 + 严改闭环"
              >
                <BookOpenCheck className="size-3.5" />
                25分钟综合练
              </button>
            )}
            <button
              type="button"
              disabled={isRecording}
              aria-expanded={importing}
              onClick={() => {
                setMoreMenuOpen(false);
                setControlsOpen(!importing);
                setShowNewMat(!importing);
              }}
              className="studio-action"
            >
              {importing ? <ChevronUp className="size-4" /> : <Plus className="size-4" />}
              {importing ? "收起导入" : "导入材料"}
            </button>

            <div ref={moreMenuRef} className="relative">
              <button
                type="button"
                disabled={isRecording}
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
                className={`studio-action ${moreMenuOpen ? "border-sky-300 bg-sky-50 text-sky-700" : ""}`}
              >
                <MoreHorizontal className="size-4" />
                <span>更多</span>
              </button>

              {moreMenuOpen && (
                <div className="absolute right-0 top-full z-40 mt-2 w-52 space-y-1 rounded-2xl border border-slate-200 bg-white p-1.5 text-xs shadow-xl shadow-slate-900/10">
                  {geminiReady && (activeSession || selectedMaterial) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setTransferOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-violet-700 hover:bg-violet-50"
                    >
                      <MessageSquareText className="size-3.5" />
                      30s 脱稿挑战
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      openEchoForFull();
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <Headphones className="size-3.5" />
                    Echo 整段跟读
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setOptionsOpen(importing || !optionsOpen);
                      setShowNewMat(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <SlidersHorizontal className="size-3.5" />
                    {showCapture && !importing ? "收起录音选项" : "录音选项与上传"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setControlsOpen(true);
                      setShowNewMat(true);
                      setImportTab("link");
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <Scissors className="size-3.5" />
                    继续切片（播客/链接）
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {(importing || showCapture) && (
        <>
            {showNewMat && (
              <div hidden={isRecording} className="studio-card p-3 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 sm:text-base">
                      {materials.length === 0 ? "导入第一段原声" : "导入参考材料"}
                    </h3>
                    <p className="mt-0.5 hidden text-xs text-slate-500 sm:block">
                      {importTab === "local" ? "上传音频或视频，选取一段原声生成预习总谱。" : "粘贴节目或单集链接，选取 30 秒练习。"}
                    </p>
                  </div>
                  <div className="studio-segments">
                    <button
                      type="button"
                      onClick={() => setImportTab("local")}
                      aria-pressed={importTab === "local"}
                    >
                      本地上传
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportTab("link")}
                      aria-pressed={importTab === "link"}
                    >
                      链接导入
                    </button>
                  </div>
                </div>

                {importTab === "link" ? (
                  <LinkImportPanel
                    playbackBlocked={isRecording || echoOpen}
                    groqReady={groqReady}
                    geminiReady={geminiReady}
                    onGoSettings={onGoSettings}
                    onCancel={materials.length > 0 ? () => setShowNewMat(false) : undefined}
                    onMaterialLoaded={(created) => {
                      onMaterialCreated(created);
                      setSelectedMaterialId(created.id);
                      onClearActiveSession();
                      setShowNewMat(false);
                      window.scrollTo(0, 0);
                      showToast(`已载入 ${created.duration.toFixed(1)} 秒片段`);
                    }}
                  />
                ) : (
                  <LocalImportPanel
                    groqReady={groqReady}
                    playbackBlocked={isRecording || echoOpen}
                    hasExistingMaterials={materials.length > 0}
                    onGoSettings={onGoSettings}
                    onPreviewSegment={previewDetectedSegment}
                    onToast={showToast}
                    onError={setError}
                    onCancel={materials.length > 0 ? () => setShowNewMat(false) : undefined}
                    onMaterialLoaded={(created, keepCutting) => {
                      onMaterialCreated(created);
                      setSelectedMaterialId(created.id);
                      if (!keepCutting) {
                        onClearActiveSession();
                        setShowNewMat(false);
                        window.scrollTo(0, 0);
                        showToast(
                          created.ref_prosody_cached
                            ? `已保存单遍参考「${created.title}」并生成预习总谱`
                            : `已添加参考材料「${created.title}」`
                        );
                      }
                    }}
                  />
                )}
              </div>
            )}

            {materials.length > 0 && showCapture && (
            <div id="capture" hidden={importing && !isRecording} className="studio-card p-3 sm:p-4">
            <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-12">
              {/* Step 1: Reference well */}
              {!preparing && <div className="min-w-0 lg:col-span-4">
                <div className="mb-2.5 flex min-h-[28px] items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    参考材料
                  </span>
                  {selectedMaterial && (
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {selectedMaterial.duration.toFixed(1)}s
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {materialPicker}
                  {selectedMaterial && (
                    <button
                      type="button"
                      onClick={() =>
                        previewDetectedSegment(selectedMaterial.ref_audio_url, 0, selectedMaterial.duration, "ref-main")
                      }
                      className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-2 text-xs font-medium transition ${
                        playingPreviewKey === "ref-main"
                          ? "border-sky-500 bg-sky-600 text-white"
                          : "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100"
                      }`}
                      disabled={isRecording}
                      title="试听 / 停止参考原声"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {playingPreviewKey === "ref-main" ? "停止" : "试听"}
                    </button>
                  )}
                </div>
              </div>}

              {/* Step 2: Single-take user recording / upload well */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragUserActive(true);
                }}
                onDragLeave={() => setDragUserActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragUserActive(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) {
                    handleUserAudioReady(f);
                  }
                }}
                className={`min-w-0 rounded-xl ${preparing ? "lg:col-span-12" : "lg:col-span-8"} ${
                  dragUserActive ? "bg-sky-50 ring-2 ring-sky-300" : ""
                }`}
              >
                <div className="mb-2.5 flex min-h-[28px] flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    我的模仿
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {geminiReady && (
                      <label
                        title="对比完成后自动让 Gemini 听 Top 2 错词切片生成 4 字段教练卡"
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-200"
                      >
                        <input
                          type="checkbox"
                          checked={autoAiFeedback}
                          onChange={(e) => {
                            const next = e.target.checked;
                            setAutoAiFeedback(next);
                            try {
                              window.localStorage.setItem("studio_auto_ai_feedback", next ? "1" : "0");
                            } catch {
                              // ignore
                            }
                          }}
                          className="rounded border-violet-300 accent-violet-600"
                        />
                        自动生成点评
                      </label>
                    )}
                  </div>
                </div>

                {/* Clean horizontal action row (single full take, zero multi-take splitting!) */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {!preparing && recorder}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition hover:border-amber-400 hover:bg-amber-50/40 hover:text-amber-700">
                    <Upload className="h-3.5 w-3.5" />
                    <span>{userFile ? "换一个文件" : "拖入 / 上传音频或视频"}</span>
                    <input
                      type="file"
                      accept="audio/*,video/*,.mp4,.mov,.mkv,.m4v,.avi"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) {
                          handleUserAudioReady(f);
                        }
                      }}
                    />
                  </label>

                  {userFile && (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700">
                      <FileAudio className="h-3.5 w-3.5 text-sky-600" />
                      <span className="max-w-[160px] truncate">{userFile.name}</span>
                    </span>
                  )}

                  {userFile && userDurationSec !== null && (
                    <span className="rounded-md bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200 tabular-nums">
                      整段 {userDurationSec.toFixed(1)}s 已就绪
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Unified bottom action & duration-match footer */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
              <div className="text-xs">
                {previewRatio !== null && userDurationSec !== null ? (
                  previewRatioOk ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 tabular-nums">
                      <Check className="h-3.5 w-3.5" />
                      时长匹配 {previewRatio.toFixed(2)}x（{userDurationSec.toFixed(1)}s / {refDurForMatch.toFixed(1)}s）· 可直接对比
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 tabular-nums">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      时长比例 {previewRatio.toFixed(2)}x（{userDurationSec.toFixed(1)}s / {refDurForMatch.toFixed(1)}s）· 仍可直接点击评估对比
                    </span>
                  )
                ) : (
                  <span className="text-slate-400">完成录音或上传文件后，点击右侧按钮开始评估对比</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={useAzure}
                    onChange={(e) => setUseAzure(e.target.checked)}
                    className="rounded border-slate-300 accent-sky-600"
                  />
                  <span>
                    Azure 词级打分
                    <span className={`ml-1 text-[10px] font-semibold ${azureReady ? "text-emerald-600" : "text-slate-400"}`}>
                      ({azureReady ? "在线" : "未配"})
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  disabled={comparing || isRecording || !selectedMaterialId || !userFile}
                  onClick={handleCompare}
                  className="btn-primary !min-h-[36px] !px-5 !text-xs"
                >
                  {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {comparing ? "分析中..." : "开始评估对比"}
                </button>
              </div>
            </div>
            </div>
            )}
        </>
      )}

      {/* Main Studio Stage: Study Guide ALWAYS stays on top */}
      {materials.length === 0 ? null : selectedMaterial ? (
        <div hidden={importing && !isRecording} className="studio-card p-3 sm:p-5">
          <StudyGuideCard
            materialId={selectedMaterial.id}
            guide={activeGuide}
            loading={guideLoading}
            aiLoading={guideAiLoading}
            geminiReady={geminiReady}
            showIpa={showIpa}
            onToggleIpa={toggleShowIpa}
            playheadSec={refPlayheadSec}
            activeGroupIdx={guideActiveGroupIdx}
            onActiveGroupChange={setGuideActiveGroupIdx}
            onRefreshLocal={() => handleRefreshGuide(false)}
            onGenerateAi={() => handleRefreshGuide(true)}
            onPlayGroup={playGuideGroup}
            onEchoGroup={echoGuideGroup}
            onPlayRange={playGuideRange}
            loopPlaying={guideLoopPlaying}
            loopPhase={guideLoopPhase}
            onStartLoop={startGuideLoop}
            onStopLoop={stopSegmentPreview}
            onUpdateLoopOpts={updateGuideLoopOpts}
          />

          <div className="practice-dock" data-recording={isRecording} role="group" aria-label="练习控制">
            <div className="dock-transport flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => toggleFullRefPlayback(false)}
                disabled={isRecording}
                className={`studio-action ${
                  playingPreviewKey === "prepractice-ref-full"
                    ? "bg-sky-700 text-white"
                    : "bg-sky-600 text-white hover:bg-sky-700"
                }`}
              >
                {playingPreviewKey === "prepractice-ref-full" ? (
                  <Square className="size-3 fill-current" />
                ) : (
                  <Play className="size-3.5 fill-current" />
                )}
                {playingPreviewKey === "prepractice-ref-full"
                  ? "暂停"
                  : refPausedAt > 0.2
                  ? `继续 ${Math.floor(refPausedAt / 60)}:${String(Math.floor(refPausedAt % 60)).padStart(2, "0")}`
                  : "听原声"}
              </button>
              {refPausedAt > 0.2 && playingPreviewKey !== "prepractice-ref-full" && (
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => toggleFullRefPlayback(true)}
                  title="从头重听原声"
                  className="studio-action px-2"
                >
                  <RotateCcw className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                disabled={isRecording}
                onClick={() => setRefPlaybackRate((r) => (r === 1.0 ? 0.8 : 1.0))}
                className="studio-action tabular-nums" title="切换原声倍速"
              >
                {refPlaybackRate.toFixed(1)}×
              </button>
              {recorder}
            </div>

            <div className="dock-tools flex flex-wrap items-center gap-2">
              {comparing ? (
                <span role="status" className="flex items-center gap-1 text-xs text-[#174eb0]">
                  <Loader2 className="size-4 animate-spin" />正在对齐双轨…
                </span>
              ) : userFile && !isRecording && !importing ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={comparing || !selectedMaterialId}
                    onClick={() => void handleCompare()}
                    className="btn-primary !min-h-[34px] !px-3.5 !text-xs"
                  >
                    <Sparkles className="size-3.5" />
                    开始评估对比
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      recorderRef.current?.clear();
                      handleClearUserAudio();
                    }}
                    className="btn-tertiary !min-h-[32px] !px-2 text-rose-600 hover:bg-rose-50"
                  >
                    清除重录
                  </button>
                </div>
              ) : activeSession ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowCompareSection(true);
                    requestAnimationFrame(() =>
                      document.getElementById("latest-compare")?.scrollIntoView({ behavior: "smooth", block: "start" })
                    );
                  }}
                  className="studio-action border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                >
                  最新对比 ↓
                </button>
              ) : (
                <span className="hidden text-xs text-slate-400 lg:inline">
                  {isRecording ? "R 停止录音" : "Space 播放 · R 录音 · ← → 切意群"}
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="studio-card flex flex-col items-center justify-center px-6 py-14 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 ring-1 ring-sky-200">
            <FileAudio className="h-5 w-5" />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">选择一段参考材料开始预习与练习</h3>
        </div>
      )}

      {/* Pre-Recording Private-Coach Audio Masterclass (2.5-4.5 min chaptered audio for commute/prep!) */}
      {selectedMaterial && !(importing && !isRecording) && (
        <PreRecordingLessonCard
          materialId={selectedMaterial.id}
          materialTitle={selectedMaterial.title}
          openaiReady={openaiReady}
          geminiReady={geminiReady}
          activeProvider={voiceProvider}
          openaiVoice={openaiAudioVoice}
          lessons={audioLessons}
          loadingProvider={audioLessonLoadingProvider}
          error={audioLessonError}
          isRecording={isRecording}
          stopSignal={lessonStopSignal}
          onPlaybackStart={() => {
            waveformRef.current?.stopAll();
            ttsRequestRef.current += 1;
            ttsAudioRef.current?.pause();
            stopSegmentPreview();
            setVoiceReviewStopSignal((n) => n + 1);
          }}
          onSelectProvider={handleSelectVoiceProvider}
          onSelectOpenaiVoice={handleSelectOpenaiAudioVoice}
          onGenerate={(provider, force, voiceOverride) =>
            handleGenerateAudioLesson(selectedMaterial.id, provider, Boolean(force), voiceOverride)
          }
        />
      )}

      {/* Latest Take Comparison — cleanly displayed BELOW Study Guide */}
      {activeSession && (
        <section
          id="latest-compare"
          hidden={importing && !isRecording}
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white px-4 py-2.5 shadow-2xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm font-semibold text-slate-900">最新一次模仿对比</span>
              {activeSession.azure?.enabled && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                  <span className={`rounded-full border px-2 py-0.5 font-medium ${scoreTone(activeSession.azure.accuracy_score)}`}>
                    准确 {activeSession.azure.accuracy_score ?? "-"}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 font-medium ${scoreTone(activeSession.azure.fluency_score)}`}>
                    流利 {activeSession.azure.fluency_score ?? "-"}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 font-medium ${scoreTone(activeSession.azure.prosody_score)}`}>
                    韵律 {activeSession.azure.prosody_score ?? "-"}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 font-medium ${scoreTone(activeSession.azure.completeness_score)}`}>
                    完整 {activeSession.azure.completeness_score ?? "-"}
                  </span>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isRecording}
                onClick={() => setShowAcousticDetails((v) => !v)}
                className={`studio-action text-xs ${
                  showAcousticDetails ? "border-[#bfd7fe] bg-[#eef4ff] text-[#174eb0]" : ""
                }`}
              >
                <ListChecks className="size-3.5" />
                {showAcousticDetails
                  ? "收起声学体检详情"
                  : `声学体检详情 (${activeSession.top_issues.length})`}
              </button>
              <button
                type="button"
                disabled={isRecording}
                onClick={() => (siyuanReady ? void handlePushSiYuan() : onGoSettings())}
                title={
                  siyuanReady
                    ? "将音标/单词问题与完整 AI 点评同步到思源笔记（同日同章节自动追加）"
                    : "先去插件设置填写思源 API Token 和笔记本 ID"
                }
                className="studio-action border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
              >
                <BookOpenCheck className="size-3.5" />
                {siyuanReady ? "同步思源" : "配置思源同步"}
              </button>
              <button
                type="button"
                disabled={isRecording}
                onClick={() => setShowWaveform((v) => !v)}
                className={`studio-action text-xs ${
                  showWaveform ? "border-sky-300 bg-sky-50 text-sky-700" : ""
                }`}
              >
                <AudioLines className="size-3.5" />
                {showWaveform ? "收起双轨波形" : "展开双轨波形"}
              </button>
              <button
                type="button"
                disabled={isRecording || reanalyzing}
                onClick={handleReanalyze}
                title="复用已缓存的音频与 Azure 数据重跑最新诊断规则"
                className="studio-action text-xs"
              >
                <RefreshCw className={`size-3.5 ${reanalyzing ? "animate-spin" : ""}`} />
                重跑诊断
              </button>
              <button
                type="button"
                onClick={() => setShowCompareSection((v) => !v)}
                className="studio-action text-xs"
              >
                {showCompareSection ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                {showCompareSection ? "收起" : "展开"}
              </button>
            </div>
          </div>

          {showCompareSection && (
            <>
              <VoiceCoachReviewCard
                sessionId={activeSession.id}
                openaiReady={openaiReady}
                geminiReady={geminiReady}
                activeProvider={voiceProvider}
                openaiVoice={openaiAudioVoice}
                reviews={voiceReviews}
                loadingProvider={voiceReviewLoadingProvider}
                error={voiceReviewError}
                isRecording={isRecording}
                stopSignal={voiceReviewStopSignal}
                onPlaybackStart={() => {
                  waveformRef.current?.stopAll();
                  ttsRequestRef.current += 1;
                  ttsAudioRef.current?.pause();
                  stopSegmentPreview();
                  setLessonStopSignal((n) => n + 1);
                }}
                onSelectProvider={handleSelectVoiceProvider}
                onSelectOpenaiVoice={handleSelectOpenaiAudioVoice}
                onGenerate={(provider, force, voiceOverride) =>
                  handleGenerateVoiceReview(activeSession.id, provider, Boolean(force), voiceOverride)
                }
                onToggleStar={(noteId, starred, provider) =>
                  void handleToggleVoiceReviewStar(noteId, starred, provider)
                }
                onGoSettings={onGoSettings}
                onLocatePhrase={locatePhraseInSession}
                onTripleReplayPhrase={tripleReplayPhraseInSession}
              />
        <div
          ref={(node) => { if (node) node.inert = isRecording; }}
          className={`grid grid-cols-1 items-start gap-4 ${showAcousticDetails ? "lg:grid-cols-12" : ""}`}
        >
          {/* LEFT MAIN STAGE */}
          <div className={`min-w-0 space-y-4 ${showAcousticDetails ? "lg:col-span-7 xl:col-span-8" : ""}`}>
            {showWaveform && (
              <DualWaveform
                ref={waveformRef}
                refUrl={activeSession.ref_audio_url}
                userUrl={activeSession.user_audio_url}
                refDuration={activeSession.ref_duration}
                userDuration={activeSession.user_duration}
                shortcutsDisabled={echoOpen || isRecording}
                onTimeUpdate={handleTimeUpdate}
                onTightLoopChange={setTightLoopActive}
              />
            )}

            <div className="flex flex-wrap items-center gap-2 lg:hidden">
              {(["issues", "feedback", "story"] as const).map((tab, i) => (
                <button type="button" key={tab} className="studio-action flex-1"
                  onClick={() => {
                    setRightTab(tab);
                    document.getElementById("inspector")?.scrollIntoView();
                  }}>
                  {["问题", "AI 点评", "微故事"][i]} ↓
                </button>
              ))}
            </div>
            {activeSession.material_transcript && (
              <div className="studio-card p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">逐词纠音对照</span>
                    <div className="studio-segments">
                      {FADE_LEVEL_ORDER.map((lv) => (
                        <button
                          key={lv}
                          type="button"
                          onClick={() => setFadeLevel(lv)}
                          aria-pressed={fadeLevel === lv} className="text-slate-600 hover:text-slate-900"
                        >
                          {FADE_LEVEL_LABELS[lv]}
                        </button>
                      ))}
                    </div>
                    {activeSession.azure?.enabled && activeSession.azure.words?.some((w) => w.phonemes?.length) && (
                      <button
                        type="button"
                        onClick={toggleShowIpa}
                        aria-pressed={showIpa}
                        title="显示/隐藏逐词美式音标 (American IPA)"
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                          showIpa
                            ? "border-sky-200 bg-sky-50 text-sky-700"
                            : "border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-700"
                        }`}
                      >
                        <span className="font-ipa text-[11px] font-semibold">/ə/</span>
                        美式音标
                      </button>
                    )}
                  </div>
                </div>

                {fadeLevel === "hidden" ? (
                  <button
                    type="button"
                    onClick={() => setFadeLevel("full")}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 py-6 text-xs font-medium text-slate-500 hover:border-sky-300 hover:text-sky-700"
                  >
                    <Eye className="h-4 w-4" />
                    盲听模式已隐藏原稿 · 先听原声抓重音，点击此处揭晓文本
                  </button>
                ) : activeSession.azure?.enabled && activeSession.azure.words?.length ? (
                  <>
                    <div className={`flex flex-wrap items-end ${showIpa ? "gap-x-1.5 gap-y-3" : "gap-1"} leading-relaxed`}>
                      {activeSession.azure.words.map((w, idx) => {
                        const isOmit = w.error_type === "Omission";
                        const isBad = w.accuracy_score !== null && w.accuracy_score < 70;
                        const isMid = w.accuracy_score !== null && w.accuracy_score >= 70 && w.accuracy_score < 85;
                        const pair = findAlignmentByUserIdx(idx);
                        const wordIssues = wordIssueMap.get(idx) ?? [];
                        const hasPhonemeMicro = wordIssues.some((i) => i.category === "phoneme_micro");
                        const hasPronIssue = wordIssues.some(
                          (i) => i.category === "pronunciation" || i.category === "pronunciation_severe"
                        );
                        const hasFocusIssue = wordIssues.some((i) => i.is_focus);
                        const isOverStress = pair?.diagnosis === "over_stress";
                        const isUnderStress = pair?.diagnosis === "under_stress";
                        const epOcc = epenthesisAfterUserIdx.get(idx);
                        const isSelected =
                          inspectedWordIdx === idx ||
                          (activeIssueUserIdx !== null && activeIssueUserIdx === idx);

                        const inActiveGroup =
                          activeGroup && idx >= activeGroup.startWordIdx && idx <= activeGroup.endWordIdx;
                        const groupEndsHere =
                          fadeLevel === "groups" &&
                          thoughtGroups.some((g) => g.endWordIdx === idx && g.endWordIdx < activeSession.azure!.words!.length - 1);
                        const clozeHidden = fadeLevel === "cloze" && isWeakClozeWord(w.word);
                        const hasPhonemes = Boolean(w.phonemes && w.phonemes.length > 0);
                        const showTileIpa = showIpa && !clozeHidden && hasPhonemes;

                        const tileSurface = isSelected
                          ? "bg-sky-100/90 text-sky-950 ring-1.5 ring-sky-500 shadow-xs"
                          : clozeHidden
                          ? "bg-slate-100 text-slate-400"
                          : isOmit
                          ? "bg-rose-100/90 text-rose-700 ring-1 ring-rose-200"
                          : isBad || (hasPronIssue && (w.accuracy_score ?? 100) < 70)
                          ? "bg-rose-50 text-rose-800 hover:bg-rose-100/70"
                          : isMid || hasPhonemeMicro || hasPronIssue
                          ? "bg-amber-50 text-amber-900 hover:bg-amber-100/70"
                          : inActiveGroup && fadeLevel === "groups"
                          ? "bg-sky-50/80 text-slate-800 hover:bg-sky-100/70"
                          : "text-slate-800 hover:bg-slate-100/80";

                        return (
                          <React.Fragment key={`${idx}-${w.word}`}>
                            <button
                              type="button"
                              onClick={() => activateWord(w, idx)}
                              onDoubleClick={() => {
                                const g = thoughtGroups.find((tg) => idx >= tg.startWordIdx && idx <= tg.endWordIdx);
                                if (g) playThoughtGroup(g.index);
                              }}
                              title={`单击：A/B 点读单词与音素${hasPhonemes ? ` /${w.phonemes.map((p) => p.phoneme).join("")}/` : ""} | 双击：播放所属意群`}
                              className={`group relative inline-flex flex-col items-center rounded-lg px-1.5 ${
                                showTileIpa ? "pt-1 pb-0.5" : "py-0.5"
                              } transition hover:ring-1 hover:ring-sky-400 ${tileSurface}`}
                            >
                              {hasFocusIssue && !isSelected && (
                                <span
                                  className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-rose-500 ring-2 ring-white"
                                  aria-hidden="true"
                                />
                              )}
                              <span
                                className={`inline-flex items-center gap-0.5 text-[16px] leading-snug tracking-[-0.01em] ${
                                  clozeHidden
                                    ? "font-mono text-xs"
                                    : isOmit
                                    ? "line-through"
                                    : isBad || hasPronIssue || hasPhonemeMicro
                                    ? "font-semibold"
                                    : "font-medium"
                                } ${
                                  isOverStress
                                    ? "underline decoration-sky-500 decoration-[1.5px] underline-offset-[3px]"
                                    : isUnderStress
                                    ? "underline decoration-dashed decoration-slate-400 decoration-[1.5px] underline-offset-[3px]"
                                    : ""
                                }`}
                              >
                                <span>{clozeHidden ? "___" : w.word}</span>
                                {!clozeHidden && isOverStress && (
                                  <span className="text-[8px] font-bold leading-none text-sky-500" title="重读过度">
                                    ▲
                                  </span>
                                )}
                                {!clozeHidden && isUnderStress && (
                                  <span className="text-[8px] font-bold leading-none text-slate-400" title="重音偏平">
                                    ▽
                                  </span>
                                )}
                              </span>
                              {showTileIpa && (
                                <span
                                  className={`font-ipa mt-0.5 text-xs leading-tight tracking-[0.01em] ${
                                    isBad || hasPronIssue
                                      ? "font-medium text-rose-700"
                                      : isMid || hasPhonemeMicro
                                      ? "font-medium text-amber-700"
                                      : "text-slate-600"
                                  }`}
                                >
                                  <span className="opacity-50">/</span>
                                  {w.canonical_ipa ? (
                                    <span>{w.canonical_ipa}</span>
                                  ) : (
                                    w.phonemes.map((p, pi) => {
                                      const psc = p.accuracy_score;
                                      const refLow =
                                        p.ref_score !== null && p.ref_score !== undefined && p.ref_score < 65;
                                      const pCls = refLow
                                        ? "text-slate-600"
                                        : psc !== null && psc !== undefined && psc < 60
                                        ? "font-semibold text-rose-600"
                                        : psc !== null && psc !== undefined && psc < 74
                                        ? "font-semibold text-amber-600"
                                        : "text-slate-600";
                                      return (
                                        <span key={`${p.phoneme}-${pi}`} className={pCls}>
                                          {p.phoneme}
                                        </span>
                                      );
                                    })
                                  )}
                                  <span className="opacity-50">/</span>
                                </span>
                              )}
                            </button>

                            {epOcc && !clozeHidden && (
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectedWordIdx(idx);
                                  waveformRef.current?.playABWordPair(
                                    epOcc.start_sec,
                                    epOcc.end_sec,
                                    epOcc.user_start_sec,
                                    epOcc.user_end_sec,
                                    0.35
                                  );
                                }}
                                title={`疑似未失去爆破：${epOcc.phrase}（/${epOcc.stop_ipa}/ → /${epOcc.vowel_ipa}/），点击 A/B 试听`}
                                className="font-ipa -mx-1 self-center rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold leading-none text-rose-600 ring-1 ring-rose-200 transition hover:bg-rose-100 hover:ring-rose-300"
                              >
                                ‿{epOcc.vowel_ipa}
                              </button>
                            )}

                            {groupEndsHere && (
                              <span className="mx-0.5 select-none self-center font-bold text-sky-400">/</span>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>

                    {/* Thought Group Navigator Bar */}
                    {thoughtGroups.length > 0 && activeGroup && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-100 bg-sky-50/50 px-3 py-2 text-[11px]">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={activeGroupIdx <= 0}
                            onClick={() => playThoughtGroup(Math.max(0, activeGroupIdx - 1))}
                            className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:border-sky-300 hover:text-sky-700 disabled:opacity-40"
                            title="上一意群 (←)"
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                          </button>
                          <span className="font-semibold text-sky-800 tabular-nums">
                            意群 {activeGroupIdx + 1}/{thoughtGroups.length}
                          </span>
                          <button
                            type="button"
                            disabled={activeGroupIdx >= thoughtGroups.length - 1}
                            onClick={() => playThoughtGroup(Math.min(thoughtGroups.length - 1, activeGroupIdx + 1))}
                            className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:border-sky-300 hover:text-sky-700 disabled:opacity-40"
                            title="下一意群 (→)"
                          >
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                          <span className="ml-1 hidden max-w-[260px] truncate text-slate-600 sm:inline">
                            “{fadeLevel === "cloze" ? formatTextByFadeLevel(activeGroup.text, "cloze") : activeGroup.text}”
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => playThoughtGroup(activeGroupIdx)}
                            className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 font-medium text-sky-700 ring-1 ring-sky-200 hover:bg-sky-100"
                          >
                            <Play className="h-3 w-3" />
                            A/B 意群
                          </button>
                          <button
                            type="button"
                            onClick={() => openEchoForGroup(activeGroupIdx)}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
                          >
                            <Headphones className="h-3 w-3" />
                            Echo 此句
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="mt-3 border-t border-slate-100 pt-3">
                      {inspectedWord ? (
                        <div className="rounded-xl border border-slate-200/80 bg-slate-50/75 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[15px] font-bold text-slate-900">{inspectedWord.word}</span>
                              {(inspectedWord.canonical_ipa || inspectedWord.phonemes?.length > 0) && (
                                <span
                                  title="权威词典美式音标（CMUdict → Cambridge IPA）"
                                  className="font-ipa rounded-md bg-sky-50 px-2 py-0.5 text-[12.5px] font-medium text-sky-800 ring-1 ring-sky-200/70"
                                >
                                  /{inspectedWord.canonical_ipa || inspectedWord.phonemes.map((p) => p.phoneme).join("")}/
                                </span>
                              )}
                              <span
                                className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${scoreTone(
                                  inspectedWord.accuracy_score
                                )}`}
                              >
                                {inspectedWord.accuracy_score ?? "-"}分
                              </span>
                              {inspectedPair?.delta_db !== null && inspectedPair?.delta_db !== undefined && (
                                <span className="rounded-md bg-white px-2 py-0.5 font-mono text-[10.5px] text-slate-600 ring-1 ring-slate-200 tabular-nums">
                                  Δ响度 {inspectedPair.delta_db > 0 ? "+" : ""}
                                  {inspectedPair.delta_db}dB
                                  {inspectedPair.delta_st !== null && inspectedPair.delta_st !== undefined
                                    ? ` · Δ音高 ${inspectedPair.delta_st > 0 ? "+" : ""}${inspectedPair.delta_st}st`
                                    : ""}
                                  {inspectedPair.dur_ratio ? ` · 时长 ${inspectedPair.dur_ratio}x` : ""}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  if (inspectedWordIdx !== null) activateWord(inspectedWord, inspectedWordIdx);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-sky-700 ring-1 ring-sky-200 transition hover:bg-sky-50"
                              >
                                <Play className="h-3 w-3" />
                                A/B 对比
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (tightLoopActive) {
                                    waveformRef.current?.stopAll();
                                    return;
                                  }
                                  const rS = inspectedPair?.ref_start_sec ?? inspectedWord.offset_sec;
                                  const rE =
                                    inspectedPair?.ref_end_sec ??
                                    inspectedWord.offset_sec + inspectedWord.duration_sec;
                                  const uS = inspectedPair?.user_start_sec ?? inspectedWord.offset_sec;
                                  const uE =
                                    inspectedPair?.user_end_sec ??
                                    inspectedWord.offset_sec + inspectedWord.duration_sec;
                                  waveformRef.current?.loopUserThenRefPair(rS, rE, uS, uE, 0.1);
                                }}
                                title="紧切词级循环：[我的录音] → 0.3s → [原声] → 重复（前后仅留 100ms）"
                                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium ring-1 transition ${
                                  tightLoopActive
                                    ? "bg-amber-500 text-white ring-amber-500 hover:bg-amber-600"
                                    : "bg-white text-amber-700 ring-amber-200 hover:bg-amber-50"
                                }`}
                              >
                                {tightLoopActive ? (
                                  <Square className="h-2.5 w-2.5 fill-current" />
                                ) : (
                                  <Repeat className="h-3 w-3" />
                                )}
                                {tightLoopActive ? "停止循环" : "紧切循环"}
                              </button>
                              {geminiReady && inspectedWordIdx !== null && (
                                <button
                                  type="button"
                                  disabled={!!aiLoading}
                                  onClick={() => {
                                    if (
                                      (feedbackDraft || "").trim() &&
                                      !window.confirm("当前练习已有 AI 点评，单词听诊会用新结果替换它。是否继续？")
                                    ) {
                                      return;
                                    }
                                    handleAiGenerate("coaching", {
                                      attachAudio: true,
                                      focusUserIndices: [inspectedWordIdx],
                                    });
                                  }}
                                  title="把当前词的原声+你的录音 1–2s 切片与 Azure 线索一起发给 Gemini 听诊"
                                  className="inline-flex items-center gap-1 rounded-lg bg-violet-50 px-2.5 py-1 text-[11px] font-medium text-violet-700 ring-1 ring-violet-200 transition hover:bg-violet-100 disabled:opacity-50"
                                >
                                  {aiLoading === "coaching_audio" ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <AudioLines className="h-3 w-3" />
                                  )}
                                  听诊此词
                                </button>
                              )}
                            </div>
                          </div>

                          {inspectedWord.phonemes?.length > 0 && (
                            <div className="mt-2.5">
                              <div className="mb-1.5 flex items-center gap-2 text-[10px] text-slate-400">
                                <span>Azure 音素检测（对照原声）</span>
                                {inspectedWord.phonemes.some(
                                  (p) => p.ref_score !== null && p.ref_score !== undefined && p.ref_score < 65
                                ) && (
                                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-600">
                                    含「原声亦低」音素（Azure 词典偏差，已忽略标红）
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {inspectedWord.phonemes.map((p, i) => {
                                  const sc = p.accuracy_score;
                                  const refLow =
                                    p.ref_score !== null && p.ref_score !== undefined && p.ref_score < 65;
                                  const topAltItem = p.nbest_phonemes?.[0];
                                  const tgtNb = p.nbest_phonemes?.find((n) => n.phoneme === p.phoneme);
                                  const altSignificant =
                                    !refLow &&
                                    topAltItem &&
                                    topAltItem.phoneme !== p.phoneme &&
                                    tgtNb &&
                                    topAltItem.score - tgtNb.score >= 0;
                                  const topAlt = altSignificant ? topAltItem.phoneme : null;
                                  const tileCls = refLow
                                    ? "border-slate-200 border-dashed bg-slate-100/70 text-slate-500"
                                    : sc === null || sc === undefined
                                    ? "border-slate-200 bg-white text-slate-500"
                                    : sc < 60
                                    ? "border-rose-200 bg-rose-50/90 text-rose-700"
                                    : sc < 74
                                    ? "border-amber-200 bg-amber-50/90 text-amber-800"
                                    : "border-slate-200 bg-white text-slate-700";
                                  const barCls = refLow
                                    ? "bg-slate-300"
                                    : sc === null || sc === undefined
                                    ? "bg-slate-200"
                                    : sc < 60
                                    ? "bg-rose-400"
                                    : sc < 74
                                    ? "bg-amber-400"
                                    : "bg-emerald-400";
                                  return (
                                    <div
                                      key={`${p.phoneme}-${i}`}
                                      title={refLow ? `原声在此音素仅 ${Math.round(p.ref_score!)} 分，属 Azure 词典偏差` : undefined}
                                      className={`relative overflow-hidden rounded-lg border px-2 py-1 text-center ${tileCls}`}
                                    >
                                      <div className="flex items-baseline gap-1">
                                        <span className="font-ipa text-[12px] font-semibold">/{p.phoneme}/</span>
                                        <span className="font-mono text-[10px] tabular-nums opacity-80">
                                          {sc === null || sc === undefined ? "—" : Math.round(sc)}
                                        </span>
                                      </div>
                                      {refLow ? (
                                        <div className="mt-0.5 text-[9px] leading-none text-slate-500">原声亦低</div>
                                      ) : topAlt ? (
                                        <div className="font-ipa mt-0.5 text-[9.5px] leading-none text-rose-600/90">
                                          近 /{topAlt}/
                                        </div>
                                      ) : null}
                                      <span className={`absolute inset-x-0 bottom-0 h-[2px] ${barCls}`} />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span>点击任意单词或右侧问题卡，展开逐音素美式音标与 A/B 对比</span>
                        </div>
                      )}

                      <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[10px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-sm bg-rose-400" /> 重点纠音
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-sm bg-amber-400" /> 音素偏低
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="font-ipa rounded bg-rose-50 px-1 font-bold text-rose-600 ring-1 ring-rose-200">
                            ‿ə
                          </span>{" "}
                          疑似失爆/插音
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="font-bold text-sky-500">▲</span> 重读过度
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="font-bold text-slate-400">▽</span> 重音偏平
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-1.5 w-1.5 rounded-full bg-rose-500" /> 重点 5 项
                        </span>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-sm leading-relaxed text-slate-700">
                    {formatTextByFadeLevel(activeSession.material_transcript, fadeLevel)}
                  </p>
                )}
              </div>
            )}

            <div className="studio-card overflow-hidden">
              <button
                type="button"
                onClick={() => setShowProsodyCurve((v) => !v)}
                className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-50/70"
              >
                <div className="flex flex-wrap items-center gap-3 text-[11.5px]">
                  <span className="text-xs font-semibold text-slate-800">韵律速览</span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    时长{" "}
                    <strong className="text-slate-900">
                      {activeSession.prosody.summary.duration_ratio?.toFixed(2) ?? "-"}×
                    </strong>
                    {activeSession.prosody.summary.ref_duration > 0 && (
                      <span className="ml-1 font-sans text-[10.5px] text-slate-400">
                        （
                        {activeSession.prosody.summary.user_duration >= activeSession.prosody.summary.ref_duration
                          ? `长 ${(activeSession.prosody.summary.user_duration - activeSession.prosody.summary.ref_duration).toFixed(1)}s`
                          : `短 ${(activeSession.prosody.summary.ref_duration - activeSession.prosody.summary.user_duration).toFixed(1)}s`}
                        ）
                      </span>
                    )}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono text-slate-600 tabular-nums">
                    起伏{" "}
                    <strong className="text-sky-700">{activeSession.prosody.summary.ref_pitch_range_st?.toFixed(1) ?? "-"}</strong>
                    {" vs "}
                    <strong className="text-teal-700">{activeSession.prosody.summary.user_pitch_range_st?.toFixed(1) ?? "-"}</strong> st
                    {activeSession.prosody.summary.ref_pitch_range_st &&
                      activeSession.prosody.summary.user_pitch_range_st &&
                      activeSession.prosody.summary.user_pitch_range_st < activeSession.prosody.summary.ref_pitch_range_st * 0.65 && (
                        <span className="ml-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">
                          偏平
                        </span>
                      )}
                  </span>
                  {activeSession.prosody.summary.pitch_mae_st !== null && activeSession.prosody.summary.pitch_mae_st !== undefined && (
                    <span className="font-mono text-slate-600 tabular-nums">
                      偏差 <strong className="text-slate-800">{activeSession.prosody.summary.pitch_mae_st.toFixed(1)}</strong> st
                    </span>
                  )}
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                  {showProsodyCurve ? "收起曲线" : "查看曲线"}
                  {showProsodyCurve ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </span>
              </button>
              {showProsodyCurve && (
                <div className="border-t border-slate-100">
                  <ProsodyChart
                    prosody={activeSession.prosody}
                    playheadSec={playheadSec}
                    onSelectTime={(refT, userT) => waveformRef.current?.seekBoth(refT, userT)}
                  />
                </div>
              )}
            </div>
          </div>

          {/* RIGHT STICKY INSPECTOR RAIL (On-demand Acoustic Details drawer in Calm Coach Mode) */}
          {showAcousticDetails && (
          <div id="inspector" className="min-w-0 lg:sticky lg:top-[72px] lg:col-span-5 xl:col-span-4">
            <div className="studio-card flex flex-col overflow-hidden lg:max-h-[calc(100dvh-88px)]">
              <div className="flex items-center gap-1 border-b border-slate-100 bg-slate-50/70 p-2">
                <button
                  type="button"
                  onClick={() => setRightTab("issues")}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition ${
                    rightTab === "issues"
                      ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <ListChecks className="h-3.5 w-3.5 text-sky-600" />
                  问题 ({activeSession.top_issues.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("feedback")}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition ${
                    rightTab === "feedback"
                      ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  {aiLoading === "coaching_audio" || aiLoading === "coaching" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600" />
                  ) : (
                    <MessageSquareText className="h-3.5 w-3.5 text-violet-600" />
                  )}
                  AI 点评
                  {!aiLoading && (feedbackDraft || "").trim() && (
                    <span className="h-1.5 w-1.5 rounded-full bg-violet-500" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("story")}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition ${
                    rightTab === "story"
                      ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <BookOpenCheck className="h-3.5 w-3.5 text-amber-600" />
                  微故事
                </button>
              </div>

              {rightTab === "issues" && (
                <div className="flex-1 space-y-2 overflow-y-auto p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="studio-segments">
                      <button
                        type="button"
                        onClick={() => setIssueScope("all")}
                        aria-pressed={issueScope === "all"} className="text-slate-600 hover:text-slate-900"
                      >
                        全部 ({activeSession.top_issues.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setIssueScope("focus")}
                        aria-pressed={issueScope === "focus"} className="text-slate-600 hover:text-slate-900"
                      >
                        重点 ({focusIssues.length})
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleReanalyze}
                      disabled={reanalyzing}
                      title="用最新诊断规则重跑当前记录（不重复消耗 Azure 额度，保留点评与笔记）"
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200 transition hover:border-sky-300 hover:text-sky-700 hover:ring-sky-200 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${reanalyzing ? "animate-spin text-sky-600" : ""}`} />
                      {reanalyzing ? "重跑中…" : "重跑诊断"}
                    </button>
                  </div>

                  {scopedIssues.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {(
                        [
                          ["all", "全部", issueCategoryCounts.all],
                          ["epenthesis", "失爆", issueCategoryCounts.epenthesis],
                          ["phoneme", "音素", issueCategoryCounts.phoneme],
                          ["pronunciation", "发音", issueCategoryCounts.pronunciation],
                          ["prosody", "韵律", issueCategoryCounts.prosody],
                        ] as const
                      )
                        .filter(([k, , cnt]) => k === "all" || cnt > 0)
                        .map(([k, label, cnt]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setIssueCategory(k)}
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium tabular-nums transition ${
                              issueCategory === k
                                ? "bg-slate-800 text-white"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200/80"
                            }`}
                          >
                            {label} {cnt}
                          </button>
                        ))}
                    </div>
                  )}

                  {activeSession.azure && !activeSession.azure.enabled && (
                    <div className="studio-subcard px-3 py-2 text-xs text-slate-600">
                      {activeSession.azure.reason}{" "}
                      {!azureReady ? (
                        <button
                          type="button"
                          onClick={onGoSettings}
                          className="font-medium text-sky-600 underline hover:text-sky-700"
                        >
                          去配置 Azure
                        </button>
                      ) : !activeSession.material_transcript?.trim() ? (
                        <span className="font-medium text-amber-700">
                          （前往「材料与记录」点编辑补上英文原稿即可解锁单词与音素打分）
                        </span>
                      ) : null}
                    </div>
                  )}

                  {filteredIssues.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">
                      {activeSession.top_issues.length === 0
                        ? "暂未检测到明显异常点，可对照音高曲线微调语气。"
                        : "当前筛选下没有问题，可切回「全部」。"}
                    </p>
                  ) : (
                    filteredIssues.map((item, idx) => {
                      const isActive = activeIssueId === item.id;
                      const isEpenthesis = item.category === "epenthesis_stop";
                      const wordIpa = wordIpaByIdx(item.user_idx);
                      const tagLabel = isEpenthesis
                        ? "失爆"
                        : item.source === "phoneme"
                        ? "音素"
                        : item.source === "azure"
                        ? "发音"
                        : "韵律";
                      const verdict = activeSession.issue_verdicts?.[item.id];
                      return (
                        <div
                          key={item.id}
                          className={`group w-full rounded-xl border p-3 text-left transition ${
                            verdict === "false_positive"
                              ? "opacity-55 "
                              : ""
                          }${
                            isActive
                              ? "border-sky-300 bg-sky-50"
                              : "border-transparent bg-slate-50 hover:border-slate-200"
                          }`}
                        >
                          <button type="button" onClick={() => activateIssue(item)} className="w-full text-left">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="kbd">{idx + 1}</span>
                                <span className="text-xs font-medium text-slate-500">
                                  {tagLabel}
                                </span>
                                {item.is_focus && issueScope === "all" && (
                                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-rose-600 ring-1 ring-rose-200/80">
                                    重点
                                  </span>
                                )}
                                {item.is_reduction_hint && (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200">
                                    弱读
                                  </span>
                                )}
                                <span className="text-sm font-semibold text-slate-900">{item.title}</span>
                                {wordIpa && !isEpenthesis && (
                                  <span className="font-ipa text-xs text-slate-600">
                                    /{wordIpa}/
                                  </span>
                                )}
                              </div>
                              <PlayCircle
                                className={`h-4 w-4 shrink-0 transition ${
                                  isActive ? "text-sky-600" : "text-slate-400 group-hover:text-sky-600"
                                }`}
                              />
                            </div>
                            <p className="mt-1.5 text-[13px] leading-relaxed text-slate-600">{item.detail}</p>
                          </button>

                          {item.occurrences && item.occurrences.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {item.occurrences.map((occ) => (
                                <button
                                  key={`${item.id}-${occ.user_idx ?? occ.phrase}`}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveIssueId(item.id);
                                    if (occ.user_idx !== undefined && occ.user_idx !== null) {
                                      setInspectedWordIdx(occ.user_idx);
                                    }
                                    waveformRef.current?.playABWordPair(
                                      occ.start_sec,
                                      occ.end_sec,
                                      occ.user_start_sec,
                                      occ.user_end_sec,
                                      0.35
                                    );
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-rose-50/80 px-2 py-0.5 text-[10px] font-medium text-rose-700 ring-1 ring-rose-200 transition hover:bg-rose-100"
                                  title={`点击 A/B 对比「${occ.phrase}」`}
                                >
                                  <span>{occ.phrase}</span>
                                  <span className="font-mono text-[9px] text-rose-500">
                                    /{occ.stop_ipa}/→/{occ.vowel_ipa}/
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => handleVerdict(item.id, "improved")}
                              className={`rounded px-2 py-0.5 font-medium transition ${
                                verdict === "improved"
                                  ? "bg-emerald-600 text-white"
                                  : "bg-white text-slate-500 ring-1 ring-slate-200 hover:text-emerald-700"
                              }`}
                            >
                              已改善
                            </button>
                            <button
                              type="button"
                              onClick={() => handleVerdict(item.id, "retry")}
                              className={`rounded px-2 py-0.5 font-medium transition ${
                                verdict === "retry"
                                  ? "bg-amber-500 text-white"
                                  : "bg-white text-slate-500 ring-1 ring-slate-200 hover:text-amber-700"
                              }`}
                            >
                              仍需练
                            </button>
                            <button
                              type="button"
                              onClick={() => handleVerdict(item.id, "false_positive")}
                              className={`rounded px-2 py-0.5 font-medium transition ${
                                verdict === "false_positive"
                                  ? "bg-slate-700 text-white"
                                  : "bg-white text-slate-400 ring-1 ring-slate-200 hover:text-slate-700"
                              }`}
                            >
                              误报
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}

                  <div className="border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt("coaching")}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 transition hover:bg-sky-100"
                    >
                      {copiedKey === "coaching" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      复制点评 Prompt（含 JSON 证据）
                    </button>
                  </div>
                </div>
              )}

              {(rightTab === "feedback" || rightTab === "story") && (
                <CoachFeedbackPanel
                  sessionId={activeSession.id}
                  mode={rightTab}
                  draft={rightTab === "feedback" ? feedbackDraft : storyDraft}
                  onDraftChange={(next) =>
                    rightTab === "feedback" ? setFeedbackDraft(next) : setStoryDraft(next)
                  }
                  parsedCoachingReport={parsedCoachingReport}
                  previewMode={previewMode}
                  onTogglePreview={() => setPreviewMode((v) => !v)}
                  autoSavedAt={autoSavedAt}
                  saving={saving}
                  aiLoading={aiLoading}
                  llmReady={llmReady}
                  geminiReady={geminiReady}
                  azureReady={azureReady}
                  siyuanReady={siyuanReady}
                  isRecording={isRecording}
                  ttsBusyKey={ttsBusyKey}
                  ttsPlayingKey={ttsPlayingKey}
                  onCopyPrompt={handleCopyPrompt}
                  onPushSiYuan={handlePushSiYuan}
                  onAiGenerate={handleAiGenerate}
                  onSaveText={handleSaveText}
                  onPlayMinimalPair={handlePlayMinimalPair}
                  onGoSettings={onGoSettings}
                />
              )}
            </div>
          </div>
          )}
        </div>
            </>
          )}
        </section>
      )}

      {/* Fullscreen Echo Focus Trainer */}
      {echoTarget && (
        <EchoTrainerModal
          open={echoOpen}
          title={echoTarget.title}
          audioUrl={echoTarget.audioUrl}
          text={echoTarget.text}
          startSec={echoTarget.startSec}
          endSec={echoTarget.endSec}
          durationSec={echoTarget.durationSec}
          onClose={() => setEchoOpen(false)}
        />
      )}

      {/* 30s Spontaneous Transfer Challenge Modal */}
      {transferOpen && (activeSession || selectedMaterial) && (
        <TransferChallengeModal
          open={transferOpen}
          materialId={activeSession ? activeSession.material_id : selectedMaterial!.id}
          materialTitle={activeSession ? activeSession.material_title : selectedMaterial!.title}
          onClose={() => setTransferOpen(false)}
        />
      )}
    </div>
  );
};
