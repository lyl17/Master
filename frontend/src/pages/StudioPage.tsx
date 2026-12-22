import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Sparkles,
  Copy,
  Check,
  Upload,
  FileAudio,
  AlertTriangle,
  Play,
  PlayCircle,
  Send,
  Save,
  BookOpenCheck,
  Loader2,
  Plus,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  RefreshCw,
  KeyRound,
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
  Volume2,
  AudioLines,
} from "lucide-react";
import { api } from "../api";
import type {
  AsrSegmentTimestamp,
  AsrWordTimestamp,
  AzureWord,
  CoachingReport,
  DetectSegmentsResponse,
  GuideGroup,
  IssueItem,
  Material,
  PracticeSession,
  PublicSettings,
  StudyGuide,
} from "../types";
import { AudioRecorder } from "../components/AudioRecorder";
import { DualWaveform, type DualWaveformHandle } from "../components/DualWaveform";
import { MiniCropWaveform } from "../components/MiniCropWaveform";
import { ProsodyChart } from "../components/ProsodyChart";
import { EchoTrainerModal } from "../components/EchoTrainerModal";
import { StudyGuideCard } from "../components/StudyGuideCard";
import { LinkImportPanel } from "../components/LinkImportPanel";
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
  onActivateSession,
  onUpdateSessionCache,
  onClearActiveSession,
  onMaterialCreated,
  onGoSettings,
}) => {
  const waveformRef = useRef<DualWaveformHandle | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const segPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const segPreviewTimerRef = useRef<number | null>(null);
  const lastPlayheadUpdateRef = useRef<number>(0);
  const userReqTokenRef = useRef<number>(0);
  const didInitRef = useRef<boolean>(false);
  const autoAiGuideTriggeredRef = useRef<Set<number>>(new Set());

  const [playheadSec, setPlayheadSec] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<"issues" | "feedback" | "story">("issues");
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);

  const [selectedMaterialId, setSelectedMaterialId] = useState<number | "">(
    activeSession?.material_id ?? materials[0]?.id ?? ""
  );
  const [playingPreviewKey, setPlayingPreviewKey] = useState<string | null>(null);
  const [userFile, setUserFile] = useState<File | null>(null);
  const [userDetect, setUserDetect] = useState<DetectSegmentsResponse | null>(null);
  const [selectedTakeIdx, setSelectedTakeIdx] = useState<number>(1); // 0 = full audio (all passes)
  const [detectingUser, setDetectingUser] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  const [useAzure, setUseAzure] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [controlsOpen, setControlsOpen] = useState(false);
  const [showNewMat, setShowNewMat] = useState(false);
  const [importTab, setImportTab] = useState<"local" | "link">("local");
  const [newTitle, setNewTitle] = useState("");
  const [newTranscript, setNewTranscript] = useState("");
  const [newRefFile, setNewRefFile] = useState<File | null>(null);
  const [refDetect, setRefDetect] = useState<DetectSegmentsResponse | null>(null);
  const [selectedRefSegIdx, setSelectedRefSegIdx] = useState<number>(1);
  const [refCropStart, setRefCropStart] = useState<number>(0);
  const [refCropEnd, setRefCropEnd] = useState<number>(0);
  const [refAsrWords, setRefAsrWords] = useState<AsrWordTimestamp[]>([]);
  const [refAsrSegments, setRefAsrSegments] = useState<AsrSegmentTimestamp[]>([]);
  const [refAsrRawPayload, setRefAsrRawPayload] = useState<Record<string, unknown> | null>(null);
  const [refCropMode, setRefCropMode] = useState<"sentences" | "words">("sentences");
  const [refRangeAnchorSegIdx, setRefRangeAnchorSegIdx] = useState<number | null>(null);
  const [refRangeAnchorWordIdx, setRefRangeAnchorWordIdx] = useState<number | null>(null);
  const [keepCuttingAfterSave, setKeepCuttingAfterSave] = useState<boolean>(false);
  const [refCropPlayhead, setRefCropPlayhead] = useState<number | null>(null);
  const [transcriptView, setTranscriptView] = useState<"compare" | "guide">("compare");
  const [activeGuide, setActiveGuide] = useState<StudyGuide | null>(null);
  const [guideLoading, setGuideLoading] = useState(false);
  const [guideAiLoading, setGuideAiLoading] = useState(false);
  const [showProsodyCurve, setShowProsodyCurve] = useState(false);
  const [refTranscriptEdited, setRefTranscriptEdited] = useState<boolean>(false);
  const [detectingRef, setDetectingRef] = useState(false);
  const [transcribingRef, setTranscribingRef] = useState(false);
  const [creatingMat, setCreatingMat] = useState(false);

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
  const [autoCompare, setAutoCompare] = useState(true);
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

  // Stop any active playback immediately when recording starts (audio mutex)
  useEffect(() => {
    if (isRecording) {
      waveformRef.current?.stopAll();
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
      }
      if (segPreviewAudioRef.current) {
        segPreviewAudioRef.current.pause();
      }
      if (segPreviewTimerRef.current) {
        window.clearTimeout(segPreviewTimerRef.current);
        segPreviewTimerRef.current = null;
      }
      setPlayingPreviewKey(null);
    }
  }, [isRecording]);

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
  const [ttsBusyKey, setTtsBusyKey] = useState<string | null>(null);
  const [activeGroupIdx, setActiveGroupIdx] = useState<number>(0);
  const [echoOpen, setEchoOpen] = useState(false);
  const [echoTarget, setEchoTarget] = useState<{
    title: string;
    audioUrl: string;
    text: string;
    startSec: number;
    endSec?: number;
    durationSec: number;
  } | null>(null);
  const [dragRefActive, setDragRefActive] = useState(false);
  const [dragUserActive, setDragUserActive] = useState(false);
  const pendingAutoCompareRef = useRef(false);
  const autoSaveTimerRef = useRef<number | null>(null);
  const lastSavedTextRef = useRef<{ id: number; fb: string; st: string }>({ id: -1, fb: "", st: "" });
  const latestDraftRef = useRef<{ id: number | null; fb: string; st: string }>({
    id: activeSession?.id ?? null,
    fb: activeSession?.feedback_md ?? "",
    st: activeSession?.next_story_md ?? "",
  });
  const autoCompareRef = useRef(autoCompare);
  const useAzureRef = useRef(useAzure);
  const selectedMaterialIdRef = useRef(selectedMaterialId);
  useEffect(() => {
    autoCompareRef.current = autoCompare;
  }, [autoCompare]);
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
    if (activeSession) {
      setSelectedMaterialId(activeSession.material_id);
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
      if (ttsAudioRef.current) ttsAudioRef.current.pause();
    };
  }, []);

  const showToast = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => setStatusMsg(null), 3200);
  };

  const stopSegmentPreview = () => {
    if (segPreviewTimerRef.current) {
      window.clearTimeout(segPreviewTimerRef.current);
      segPreviewTimerRef.current = null;
    }
    if (segPreviewAudioRef.current) {
      segPreviewAudioRef.current.pause();
      segPreviewAudioRef.current = null;
    }
    setPlayingPreviewKey(null);
  };

  const previewDetectedSegment = (url: string, startSec: number, endSec: number, key?: string) => {
    if (key && playingPreviewKey === key) {
      stopSegmentPreview();
      return;
    }
    stopSegmentPreview();
    const audio = new Audio(url);
    segPreviewAudioRef.current = audio;
    setPlayingPreviewKey(key ?? url);
    audio.currentTime = Math.max(0, startSec);
    audio.onended = () => setPlayingPreviewKey(null);
    audio.play().catch(() => setPlayingPreviewKey(null));
    segPreviewTimerRef.current = window.setTimeout(() => {
      stopSegmentPreview();
    }, Math.max(300, (endSec - startSec) * 1000));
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

  const activateIssue = (item: IssueItem) => {
    setActiveIssueId(item.id);
    if (item.user_idx !== undefined && item.user_idx !== null) {
      setInspectedWordIdx(item.user_idx);
    }
    const uS = item.user_start_sec ?? item.start_sec;
    const uE = item.user_end_sec ?? item.end_sec;
    waveformRef.current?.playABWordPair(item.start_sec, item.end_sec, uS, uE, 0.4);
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
    waveformRef.current?.playABWordPair(rS, rE, uS, uE, 0.4);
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
      waveformRef.current?.playABWordPair(rS, rE, uS, uE, 0.2);
    } else {
      waveformRef.current?.seekAndPlayRef(grp.startSec, grp.endSec);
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
      if (!activeSession || isRecording || echoOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (["1", "2", "3", "4", "5"].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (rightTab !== "issues") return;
        const idx = Number(e.key) - 1;
        const item = filteredIssues[idx];
        if (item) {
          e.preventDefault();
          activateIssue(item);
        }
      } else if (e.key === "Escape") {
        waveformRef.current?.stopAll();
        if (ttsAudioRef.current) ttsAudioRef.current.pause();
        if (segPreviewAudioRef.current) segPreviewAudioRef.current.pause();
        setPlayingPreviewKey(null);
      } else if (e.key === "ArrowLeft" && thoughtGroups.length > 0) {
        e.preventDefault();
        playThoughtGroup(Math.max(0, activeGroupIdx - 1));
      } else if (e.key === "ArrowRight" && thoughtGroups.length > 0) {
        e.preventDefault();
        playThoughtGroup(Math.min(thoughtGroups.length - 1, activeGroupIdx + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const selectedMaterial = materials.find((m) => m.id === Number(selectedMaterialId));

  const syncTranscriptToCrop = (words: AsrWordTimestamp[], startSec: number, endSec: number) => {
    if (!words.length) return;
    const inside = words.filter((w) => {
      const mid = (w.start + w.end) / 2;
      return mid >= startSec - 0.05 && mid <= endSec + 0.05;
    });
    if (inside.length > 0) {
      setNewTranscript(inside.map((w) => w.word).join(" "));
    }
  };

  const targetGuideMatId = activeSession ? activeSession.material_id : Number(selectedMaterialId) || null;
  const targetGuideMat = materials.find((m) => m.id === targetGuideMatId) ?? null;

  useEffect(() => {
    setActiveGuide(null);
    if (!targetGuideMatId) return;
    // In pre-practice mode (!activeSession), ALWAYS load the study guide immediately!
    // In activeSession mode, load when user switches to the "guide" tab.
    if (activeSession && transcriptView !== "guide") return;

    let cancelled = false;
    setGuideLoading(true);
    api
      .getMaterialGuide(targetGuideMatId)
      .then((g) => {
        if (cancelled) return;
        setActiveGuide(g);
        // Automatically trigger Gemini Layer 2 reading guide once for newly prepared materials
        const hasGemini = Boolean(settings?.configured.gemini);
        if (
          !activeSession &&
          hasGemini &&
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
  }, [targetGuideMatId, activeSession?.id, transcriptView, settings?.configured.gemini]);

  const loadOrOpenGuide = async (matId: number) => {
    setTranscriptView("guide");
    if (activeGuide && guideLoading) return;
    setGuideLoading(true);
    try {
      const g = await api.getMaterialGuide(matId);
      setActiveGuide(g);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载预习总谱失败");
    } finally {
      setGuideLoading(false);
    }
  };

  const handleRefreshGuide = async (withAi: boolean) => {
    const matId = activeSession?.material_id ?? selectedMaterial?.id;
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
    if (activeSession && waveformRef.current) {
      waveformRef.current.seekAndPlayRef(Math.max(0, g.start_sec - 0.08), g.end_sec + 0.12);
      return;
    }
    const mat = targetGuideMat ?? selectedMaterial;
    if (!mat) return;
    previewDetectedSegment(
      mat.ref_audio_url,
      Math.max(0, g.start_sec - 0.08),
      g.end_sec + 0.12,
      `guide-grp-${g.index}`
    );
  };

  const echoGuideGroup = (g: GuideGroup) => {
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

  const fmtShortClock = (sec: number) => {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return `${String(m).padStart(2, "0")}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
  };

  const applyCropFromRange = (startSec: number, endSec: number, respectManual = true) => {
    const maxDur = refDetect?.total_duration ?? endSec;
    const s = Number(Math.max(0, startSec).toFixed(2));
    const e = Number(Math.min(maxDur, Math.max(s + 0.05, endSec)).toFixed(2));
    setRefCropStart(s);
    setRefCropEnd(e);
    if (!respectManual || !refTranscriptEdited) {
      if (refAsrWords.length > 0) {
        syncTranscriptToCrop(refAsrWords, s, e);
      }
      if (!respectManual) setRefTranscriptEdited(false);
    }
  };

  const handleClickSentence = (segIdx: number, shiftKey: boolean) => {
    const seg = refAsrSegments[segIdx];
    if (!seg) return;
    if (shiftKey && refRangeAnchorSegIdx !== null) {
      const lo = Math.min(refRangeAnchorSegIdx, segIdx);
      const hi = Math.max(refRangeAnchorSegIdx, segIdx);
      const start = Math.max(0, refAsrSegments[lo].start - 0.08);
      const end = refAsrSegments[hi].end + 0.12;
      applyCropFromRange(start, end);
      showToast(`已连选第 ${lo + 1}–${hi + 1} 句`);
    } else {
      setRefRangeAnchorSegIdx(segIdx);
      applyCropFromRange(Math.max(0, seg.start - 0.08), seg.end + 0.12);
    }
  };

  const handleClickAsrWord = (wordIdx: number, shiftKey: boolean) => {
    const w = refAsrWords[wordIdx];
    if (!w) return;
    if (shiftKey && refRangeAnchorWordIdx !== null) {
      const lo = Math.min(refRangeAnchorWordIdx, wordIdx);
      const hi = Math.max(refRangeAnchorWordIdx, wordIdx);
      applyCropFromRange(Math.max(0, refAsrWords[lo].start - 0.06), refAsrWords[hi].end + 0.1);
      showToast(`已框选第 ${lo + 1}–${hi + 1} 词`);
    } else {
      setRefRangeAnchorWordIdx(wordIdx);
      if (refDetect) {
        previewDetectedSegment(refDetect.audio_url, w.start, Math.max(w.end + 0.25, w.start + 0.5), `rw-${wordIdx}`);
      }
      showToast(`已设起点「${w.word}」(${w.start.toFixed(1)}s)，Shift+点击终点词即可框选`);
    }
  };

  const runTranscribeRefFull = async (
    detectRes: DetectSegmentsResponse,
    cropStart: number,
    cropEnd: number,
    silent = false
  ) => {
    setTranscribingRef(true);
    try {
      const form = new FormData();
      form.append("audio_file", detectRes.audio_file);
      // Transcribe FULL audio once so sentences & words bidirectionally drive the crop waveform!
      const res = await api.transcribeAudio(form);
      const words = res.words || [];
      const segs = res.segments || [];
      setRefAsrWords(words);
      setRefAsrSegments(segs);
      setRefAsrRawPayload({
        text: res.text,
        model: res.model,
        words,
        segments: segs,
        raw_payload: res.raw_payload,
      });
      setRefCropMode(segs.length > 0 ? "sentences" : "words");
      setRefRangeAnchorSegIdx(null);
      setRefRangeAnchorWordIdx(null);
      setRefTranscriptEdited(false);
      if (words.length > 0 && cropEnd > cropStart) {
        syncTranscriptToCrop(words, cropStart, cropEnd);
      } else {
        setNewTranscript(res.text);
      }
      if (!silent) {
        showToast(`已对齐 ${segs.length} 句 / ${words.length} 词，点句或 Shift+点词即可精准截取`);
      } else {
        showToast(`已自动对齐 ${segs.length} 句 / ${words.length} 词的时间戳`);
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : "自动转写失败");
      }
    } finally {
      setTranscribingRef(false);
    }
  };

  const handleSelectNewRefFile = async (file: File | null) => {
    setNewRefFile(file);
    setRefDetect(null);
    setRefAsrWords([]);
    setRefAsrSegments([]);
    setRefAsrRawPayload(null);
    setRefRangeAnchorSegIdx(null);
    setRefRangeAnchorWordIdx(null);
    setRefCropPlayhead(null);
    setRefTranscriptEdited(false);
    setSelectedRefSegIdx(1);
    setRefCropStart(0);
    setRefCropEnd(0);
    if (!file) return;
    if (!newTitle.trim()) {
      const base = file.name.replace(/\.[^.]+$/, "").trim();
      if (base) setNewTitle(base);
    }
    setDetectingRef(true);
    try {
      const form = new FormData();
      form.append("audio", file);
      const res = await api.detectAudioSegments(form);
      setRefDetect(res);
      const longSegs = res.segments.filter((s) => s.duration >= 5.0);
      const defaultSeg = longSegs.length > 0 ? longSegs[0] : res.segments[0];
      const initIdx = defaultSeg ? defaultSeg.index : 0;
      const initStart = defaultSeg ? defaultSeg.start_sec : 0;
      const initEnd = defaultSeg ? defaultSeg.end_sec : res.total_duration;
      setSelectedRefSegIdx(initIdx);
      setRefCropStart(initStart);
      setRefCropEnd(initEnd);

      // Auto-transcribe FULL audio once with word timestamps when Groq is configured!
      if (groqReady) {
        runTranscribeRefFull(res, initStart, initEnd, true);
      }
    } catch {
      // ignore fallback
    } finally {
      setDetectingRef(false);
    }
  };

  const handleClearUserAudio = () => {
    userReqTokenRef.current += 1;
    pendingAutoCompareRef.current = false;
    setUserFile(null);
    setUserDetect(null);
    setSelectedTakeIdx(1);
    setDetectingUser(false);
  };

  const handleUserAudioReady = async (file: File) => {
    const token = ++userReqTokenRef.current;
    setUserFile(file);
    setUserDetect(null);
    setSelectedTakeIdx(1);
    setDetectingUser(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("audio", file);
      form.append("ref_duration", String(selectedMaterial?.duration ?? 0));
      const res = await api.detectAudioSegments(form);
      // Discard stale response if user cleared or recorded/uploaded a newer file
      if (userReqTokenRef.current !== token) return;
      setUserDetect(res);
      const refD = selectedMaterial?.duration ?? 0;
      const bestSegDiff =
        res.segments.length > 0 && refD > 0
          ? Math.min(...res.segments.map((s) => Math.abs(s.duration - refD)))
          : 999;
      const fullDiff = refD > 0 ? Math.abs(res.total_duration - refD) : 999;
      const autoIdx = res.multi_take && refD > 0 && fullDiff + 2.0 < bestSegDiff ? 0 : res.recommended_index || 1;
      setSelectedTakeIdx(autoIdx);
      if (res.extracted_from_video) {
        showToast(
          res.multi_take
            ? `已从视频提取音轨并拆出 ${res.segments.length} 段（也可直接选「整段全部」）`
            : "已自动从视频中提取音轨！"
        );
      } else if (res.multi_take) {
        showToast(
          autoIdx === 0
            ? `检测到多段，「整段 ${res.total_duration.toFixed(1)}s」最贴近参考时长，已默认选中`
            : `检测到 ${res.segments.length} 遍复述，已默认选中第 ${autoIdx} 遍`
        );
      }
      if (
        autoCompareRef.current &&
        !res.multi_take &&
        selectedMaterialIdRef.current &&
        pendingAutoCompareRef.current &&
        userReqTokenRef.current === token
      ) {
        const matId = selectedMaterialIdRef.current;
        const azureFlag = useAzureRef.current;
        pendingAutoCompareRef.current = false;
        window.setTimeout(() => {
          if (
            userReqTokenRef.current === token &&
            autoCompareRef.current &&
            selectedMaterialIdRef.current === matId
          ) {
            runCompareWithDetect(res, res.recommended_index || 1, matId, azureFlag);
          }
        }, 80);
      } else {
        pendingAutoCompareRef.current = false;
      }
    } catch (err) {
      if (userReqTokenRef.current !== token) return;
      setError(err instanceof Error ? err.message : "静音切分检测失败");
    } finally {
      if (userReqTokenRef.current === token) setDetectingUser(false);
    }
  };

  const handleAutoTranscribeRef = async () => {
    if (refDetect?.audio_file) {
      await runTranscribeRefFull(refDetect, refCropStart, refCropEnd, false);
      return;
    }
    if (!newRefFile) {
      setError("请先选择参考音频或视频文件。");
      return;
    }
    setError(null);
    setTranscribingRef(true);
    try {
      const form = new FormData();
      form.append("audio", newRefFile);
      const res = await api.transcribeAudio(form);
      setNewTranscript(res.text);
      showToast(`已通过 Groq (${res.model}) 自动识别英文原稿`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "自动转写失败");
    } finally {
      setTranscribingRef(false);
    }
  };

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || (!newRefFile && !refDetect?.audio_file)) {
      setError("请填写材料标题并上传参考音频或视频。");
      return;
    }
    if (refDetect?.audio_file && refCropEnd <= refCropStart) {
      setError("截取结束时间必须大于开始时间。");
      return;
    }
    setError(null);
    setCreatingMat(true);
    try {
      const form = new FormData();
      form.append("title", newTitle.trim());
      form.append("transcript", newTranscript.trim());
      if (refDetect?.audio_file) {
        form.append("audio_file", refDetect.audio_file);
        const isCropped =
          refCropEnd > refCropStart &&
          (refCropStart > 0.05 || refCropEnd < refDetect.total_duration - 0.05);
        if (isCropped) {
          form.append("start_sec", String(refCropStart));
          form.append("end_sec", String(refCropEnd));
        }
        if (keepCuttingAfterSave) {
          form.append("keep_temp", "true");
        }
      } else if (newRefFile) {
        form.append("audio", newRefFile);
      }
      if (refAsrRawPayload) {
        form.append("asr_raw_json", JSON.stringify(refAsrRawPayload));
      }
      const created = await api.createMaterial(form);
      onMaterialCreated(created);
      setSelectedMaterialId(created.id);
      if (!keepCuttingAfterSave) {
        onClearActiveSession();
      }
      if (keepCuttingAfterSave && refDetect?.audio_file) {
        // Keep long audio & ASR timestamps loaded so user can immediately cut the next clip!
        setNewTitle("");
        setRefTranscriptEdited(false);
        showToast(`已保存片段「${created.title}」，可继续在当前长音频里切下一段`);
      } else {
        setNewTitle("");
        setNewTranscript("");
        setNewRefFile(null);
        setRefDetect(null);
        setRefAsrWords([]);
        setRefAsrSegments([]);
        setRefAsrRawPayload(null);
        setRefRangeAnchorSegIdx(null);
        setRefRangeAnchorWordIdx(null);
        setRefCropPlayhead(null);
        setRefTranscriptEdited(false);
        setRefCropStart(0);
        setRefCropEnd(0);
        setShowNewMat(false);
        showToast(
          created.ref_prosody_cached
            ? `已保存单遍参考「${created.title}」并生成预习总谱`
            : `已添加参考材料「${created.title}」`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setCreatingMat(false);
    }
  };

  const maybeAutoGenerateCoaching = (session: PracticeSession) => {
    if (!autoAiFeedback || !settings?.configured.gemini) return;
    if (session.prosody.summary.duration_mismatch || !session.prosody.summary.can_compare_global) return;
    if ((session.feedback_md || "").trim()) return;
    if (!session.top_issues || session.top_issues.length === 0) return;

    const targetSid = session.id;
    setAiLoading("coaching_audio");
    api
      .aiGenerate(targetSid, "coaching", { attachAudio: true })
      .then((res) => {
        onUpdateSessionCache(res.session);
        if (activeSessionIdRef.current === targetSid) {
          setFeedbackDraft(res.text);
          setPreviewMode(true);
        }
        showToast("Gemini 已自动生成 4 字段教练卡，切到「AI 点评」查看");
      })
      .catch(() => {
        // Silent background fail — user can still trigger manually from AI 点评 tab
      })
      .finally(() => {
        setAiLoading((cur) => (cur === "coaching_audio" ? null : cur));
      });
  };

  const runCompareWithDetect = async (
    detectRes: DetectSegmentsResponse,
    takeIdx: number,
    matIdOverride?: number | "",
    useAzureOverride?: boolean
  ) => {
    const matId = matIdOverride !== undefined ? matIdOverride : selectedMaterialIdRef.current;
    const azureFlag = useAzureOverride !== undefined ? useAzureOverride : useAzureRef.current;
    if (!matId) return;
    setError(null);
    setComparing(true);
    try {
      const form = new FormData();
      form.append("material_id", String(matId));
      form.append("use_azure", String(azureFlag));
      form.append("audio_file", detectRes.audio_file);
      const seg = detectRes.segments.find((s) => s.index === takeIdx);
      if (takeIdx > 0 && seg && detectRes.multi_take) {
        form.append("start_sec", String(seg.start_sec));
        form.append("end_sec", String(seg.end_sec));
      }
      const session = await api.compareAudio(form);
      onActivateSession(session);
      setFeedbackDraft(session.feedback_md || "");
      setStoryDraft(session.next_story_md || "");
      setUserFile(null);
      setUserDetect(null);
      setControlsOpen(false);
      setTranscriptView("compare");
      setIssueScope("focus");
      setIssueCategory("all");
      setRightTab("issues");
      showToast(
        session.prosody.summary.duration_mismatch
          ? "已保存记录，但检测到时长不匹配（已熔断 DTW 曲线）"
          : "单遍对齐对比完成！"
      );
      maybeAutoGenerateCoaching(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "对比失败");
    } finally {
      setComparing(false);
    }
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
    if (!userFile && !userDetect?.audio_file) {
      setError("请先录制或上传你的模仿音频。");
      return;
    }
    setError(null);
    setComparing(true);
    try {
      const form = new FormData();
      form.append("material_id", String(selectedMaterialId));
      form.append("use_azure", String(useAzure));

      if (userDetect?.audio_file) {
        form.append("audio_file", userDetect.audio_file);
        const seg = userDetect.segments.find((s) => s.index === selectedTakeIdx);
        if (selectedTakeIdx > 0 && seg && userDetect.multi_take) {
          form.append("start_sec", String(seg.start_sec));
          form.append("end_sec", String(seg.end_sec));
        }
      } else if (userFile) {
        form.append("audio", userFile);
      }

      const session = await api.compareAudio(form);
      onActivateSession(session);
      setFeedbackDraft(session.feedback_md || "");
      setStoryDraft(session.next_story_md || "");
      setUserFile(null);
      setUserDetect(null);
      setControlsOpen(false);
      setTranscriptView("compare");
      setIssueScope("focus");
      setIssueCategory("all");
      setRightTab("issues");
      showToast(
        session.prosody.summary.duration_mismatch
          ? "已保存记录，但检测到时长不匹配（已熔断 DTW 曲线）"
          : "单遍对齐对比完成！"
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
    if (ttsBusyKey) return;
    waveformRef.current?.stopAll();
    setTtsBusyKey(key);
    try {
      const res = await api.synthesizePair(a, b);
      if (ttsAudioRef.current) ttsAudioRef.current.pause();
      const audio = new Audio(res.audio_url);
      ttsAudioRef.current = audio;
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

  const fmtClock = (sec: number) => {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  };

  const selectedUserDuration = !userDetect
    ? null
    : !userDetect.multi_take || selectedTakeIdx === 0
    ? userDetect.total_duration
    : userDetect.segments.find((s) => s.index === selectedTakeIdx)?.duration ?? userDetect.total_duration;

  const refDurForMatch = selectedMaterial?.duration ?? 0;
  const previewRatio =
    selectedUserDuration && refDurForMatch > 0 ? selectedUserDuration / refDurForMatch : null;
  const previewRatioOk = previewRatio !== null && previewRatio >= 0.65 && previewRatio <= 1.5;

  const fullTakeClosest =
    Boolean(userDetect?.multi_take) &&
    refDurForMatch > 0 &&
    Math.abs((userDetect?.total_duration ?? 0) - refDurForMatch) <
      Math.min(...(userDetect?.segments.map((s) => Math.abs(s.duration - refDurForMatch)) ?? [999]));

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

  return (
    <div className="space-y-4">
      {statusMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2.5 text-xs font-medium text-emerald-700 shadow-lg">
          <Check className="h-4 w-4 text-emerald-600" />
          {statusMsg}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="underline opacity-80 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {/* Compact Collapsible Capture Panel */}
      <div className="studio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <span className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-sky-700">
              {activeSession ? "当前练习" : "新建对比"}
            </span>
            <h2 className="text-sm font-semibold text-slate-900">
              {activeSession ? activeSession.material_title : "导入单遍参考音频 → 录制模仿 → 词级对齐对比"}
            </h2>
            {activeSession && (
              <span className="hidden text-[11px] text-slate-500 tabular-nums sm:inline">
                Ref {activeSession.ref_duration.toFixed(1)}s · Mine {activeSession.user_duration.toFixed(1)}s
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {(selectedMaterial || activeSession) && (
              <button
                type="button"
                onClick={openEchoForFull}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                title="进入全屏 Echo 自动留白跟读模式"
              >
                <Headphones className="h-3.5 w-3.5" />
                Echo 跟读
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setControlsOpen(true);
                setShowNewMat((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700"
            >
              <Plus className="h-3.5 w-3.5" />
              新参考材料
            </button>
            {activeSession && (
              <button
                type="button"
                disabled={isRecording}
                title={isRecording ? "录音中，请先停止或放弃录音" : undefined}
                onClick={() => setControlsOpen((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 transition hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {isRecording ? "录音中…" : controlsOpen ? "收起录音栏" : "重录 / 新对比"}
                {controlsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>

        {(controlsOpen || !activeSession) && (
          <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-4 sm:px-5">
            {showNewMat && (
              <div
                className={`${materials.length > 0 ? "mb-4" : ""} rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm`}
              >
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {materials.length === 0 ? "导入你的第一段参考材料" : "导入参考材料"}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      支持本地音视频上传，或直接粘贴 YouTube / Apple Podcasts / RSS / 音频直链
                    </p>
                  </div>
                  <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs">
                    <button
                      type="button"
                      onClick={() => setImportTab("local")}
                      className={`rounded-lg px-3 py-1 font-semibold transition ${
                        importTab === "local"
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      本地上传
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportTab("link")}
                      className={`rounded-lg px-3 py-1 font-semibold transition ${
                        importTab === "link"
                          ? "bg-sky-600 text-white shadow-xs"
                          : "text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      链接导入
                    </button>
                  </div>
                </div>

                {importTab === "link" ? (
                  <LinkImportPanel
                    groqReady={groqReady}
                    onGoSettings={onGoSettings}
                    onCancel={materials.length > 0 ? () => setShowNewMat(false) : undefined}
                    onMaterialLoaded={(created) => {
                      onMaterialCreated(created);
                      setSelectedMaterialId(created.id);
                      onClearActiveSession();
                      setShowNewMat(false);
                      showToast(`已载入片段「${created.title}」（${created.duration.toFixed(1)}s），已自动生成预习总谱`);
                    }}
                  />
                ) : (
                <form onSubmit={handleCreateMaterial}>
                {materials.length === 0 && (
                  <div className="mb-3.5 flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-500">
                    <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-1 text-sky-700 ring-1 ring-sky-200">
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-sky-600 text-[9.5px] font-bold text-white">1</span>
                      上传原声
                    </span>
                    <span className="text-slate-300">→</span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1">
                      2 预习总谱
                    </span>
                    <span className="text-slate-300">→</span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1">
                      3 跟读纠音
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex h-7 items-center justify-between">
                      <span className="text-[11.5px] font-semibold text-slate-700">音频 / 视频文件</span>
                      {detectingRef && (
                        <span className="inline-flex items-center gap-1 text-[10.5px] text-sky-600">
                          <Loader2 className="h-3 w-3 animate-spin" /> 检测中...
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      placeholder="材料标题（例如：Day 83 美音模仿 · 单遍）"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      className="studio-input h-9 w-full px-3 text-sm"
                    />
                    <label
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragRefActive(true);
                      }}
                      onDragLeave={() => setDragRefActive(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragRefActive(false);
                        const f = e.dataTransfer.files?.[0];
                        if (f) handleSelectNewRefFile(f);
                      }}
                      className={`flex min-h-[132px] flex-1 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-4 text-center text-xs transition ${
                        dragRefActive
                          ? "border-sky-500 bg-sky-50 text-sky-700"
                          : "border-slate-300 bg-slate-50/80 text-slate-600 hover:border-sky-400 hover:bg-sky-50/40 hover:text-sky-700"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Upload className="h-4 w-4 text-sky-600" />
                        <span className="font-medium">
                          {newRefFile ? newRefFile.name : "拖拽或点击上传音频 / 视频"}
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-400">
                        <Film className="h-3 w-3" /> 支持 mp3 / wav / m4a / mp4 / mov / mkv（视频自动提取音轨）
                      </span>
                      <input
                        type="file"
                        accept="audio/*,video/*,.mp4,.mov,.mkv,.m4v,.avi"
                        className="hidden"
                        onChange={(e) => handleSelectNewRefFile(e.target.files?.[0] ?? null)}
                      />
                    </label>
                    {refDetect?.extracted_from_video && (
                      <div className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                        <Film className="h-3 w-3" /> 视频已自动提取为 16kHz 单声道音轨
                      </div>
                    )}

                    {refDetect && (
                      <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-900">
                            <Scissors className="h-3.5 w-3.5 text-amber-600" />
                            自由截取参考范围（可点预设或直接拖拽波形）
                          </span>
                          <span className="font-mono text-[10px] text-amber-800 tabular-nums">
                            总长 {refDetect.total_duration.toFixed(1)}s
                          </span>
                        </div>

                        {/* Interactive waveform drag-to-crop + preview */}
                        <MiniCropWaveform
                          audioUrl={refDetect.audio_url}
                          startSec={refCropStart}
                          endSec={refCropEnd}
                          onPlayheadChange={setRefCropPlayhead}
                          onRangeChange={(s, e) => {
                            setSelectedRefSegIdx(-1);
                            setRefCropStart(s);
                            setRefCropEnd(e);
                            if (refAsrWords.length > 0 && !refTranscriptEdited) {
                              syncTranscriptToCrop(refAsrWords, s, e);
                            }
                          }}
                        />

                        {/* Quick detected pass presets + full audio */}
                        {refDetect.multi_take && (
                          <div className="flex flex-wrap gap-1.5">
                            {refDetect.segments.map((seg) => {
                              const isShort = seg.duration < 5.0;
                              const isActive = selectedRefSegIdx === seg.index;
                              return (
                                <button
                                  key={seg.index}
                                  type="button"
                                  onClick={() => {
                                    setSelectedRefSegIdx(seg.index);
                                    setRefCropStart(seg.start_sec);
                                    setRefCropEnd(seg.end_sec);
                                    if (refAsrWords.length > 0 && !refTranscriptEdited) {
                                      syncTranscriptToCrop(refAsrWords, seg.start_sec, seg.end_sec);
                                    }
                                  }}
                                  className={`rounded-md border px-2 py-1 text-[11px] tabular-nums transition ${
                                    isActive
                                      ? "border-amber-500 bg-white font-semibold text-amber-900 shadow-sm"
                                      : isShort
                                      ? "border-amber-200 bg-amber-50/60 text-amber-700/75 hover:bg-white"
                                      : "border-amber-200 bg-amber-100/60 text-amber-900 hover:bg-white"
                                  }`}
                                >
                                  第 {seg.index} 遍 ({seg.duration.toFixed(1)}s){isShort ? " · 短" : ""}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              onClick={() => {
                                const endD = Number(refDetect.total_duration.toFixed(2));
                                setSelectedRefSegIdx(0);
                                setRefCropStart(0);
                                setRefCropEnd(endD);
                                if (refAsrWords.length > 0 && !refTranscriptEdited) {
                                  syncTranscriptToCrop(refAsrWords, 0, endD);
                                }
                              }}
                              className={`rounded-md border px-2 py-1 text-[11px] tabular-nums transition ${
                                selectedRefSegIdx === 0
                                  ? "border-emerald-500 bg-white font-semibold text-emerald-800 shadow-sm"
                                  : "border-dashed border-amber-300 bg-white/70 text-slate-600 hover:border-emerald-400"
                              }`}
                            >
                              整段 ({refDetect.total_duration.toFixed(1)}s)
                            </button>
                          </div>
                        )}

                        {/* Exact numeric seconds fine-tune (0.01s precision matching click-to-crop!) */}
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-900">
                          <span>截取区间：</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max={refDetect.total_duration}
                            value={refCropStart}
                            onChange={(e) => {
                              setSelectedRefSegIdx(-1);
                              const nextS = Math.max(0, parseFloat(e.target.value) || 0);
                              setRefCropStart(nextS);
                              if (!refTranscriptEdited && refAsrWords.length > 0 && refCropEnd > nextS) {
                                syncTranscriptToCrop(refAsrWords, nextS, refCropEnd);
                              }
                            }}
                            className="studio-input w-20 px-2 py-1 font-mono text-xs tabular-nums"
                          />
                          <span>s —</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max={refDetect.total_duration}
                            value={refCropEnd}
                            onChange={(e) => {
                              setSelectedRefSegIdx(-1);
                              const nextE = Math.min(refDetect.total_duration, parseFloat(e.target.value) || 0);
                              setRefCropEnd(nextE);
                              if (!refTranscriptEdited && refAsrWords.length > 0 && nextE > refCropStart) {
                                syncTranscriptToCrop(refAsrWords, refCropStart, nextE);
                              }
                            }}
                            className="studio-input w-20 px-2 py-1 font-mono text-xs tabular-nums"
                          />
                          {refCropEnd > refCropStart ? (
                            <span className="font-mono text-amber-800 tabular-nums">
                              s（共 {(refCropEnd - refCropStart).toFixed(2)}s）
                            </span>
                          ) : (
                            <span className="font-semibold text-rose-600">结束时间需大于开始时间</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex h-7 items-center justify-between">
                      <span className="text-[11.5px] font-semibold text-slate-700">英文原稿</span>
                      {groqReady ? (
                        <button
                          type="button"
                          disabled={transcribingRef || !newRefFile}
                          onClick={handleAutoTranscribeRef}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-45"
                        >
                          {transcribingRef ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          {transcribingRef ? "识别中..." : "识别当前选区原稿"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={onGoSettings}
                          className="text-[11px] font-medium text-emerald-700 hover:underline"
                        >
                          配 Groq Key 解锁自动转写 →
                        </button>
                      )}
                    </div>
                    {/* Bidirectional waveform-synced sentence & word clipper (Jianying / Descript style) */}
                    {(refAsrWords.length > 0 || refAsrSegments.length > 0) && refDetect && (
                      <div className="rounded-xl border border-sky-100 bg-sky-50/40 p-2.5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                          <div className="inline-flex rounded-md border border-sky-200/80 bg-white p-0.5">
                            {refAsrSegments.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setRefCropMode("sentences")}
                                className={`rounded px-2 py-0.5 font-medium transition ${
                                  refCropMode === "sentences"
                                    ? "bg-sky-600 text-white"
                                    : "text-slate-600 hover:text-sky-700"
                                }`}
                              >
                                按句快选 ({refAsrSegments.length})
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setRefCropMode("words")}
                              className={`rounded px-2 py-0.5 font-medium transition ${
                                refCropMode === "words"
                                  ? "bg-sky-600 text-white"
                                  : "text-slate-600 hover:text-sky-700"
                              }`}
                            >
                              逐词精切 ({refAsrWords.length})
                            </button>
                          </div>
                          <div className="flex items-center gap-2 text-slate-500">
                            <span>
                              {refCropMode === "sentences"
                                ? "点击选单句 · Shift+点连选多句"
                                : "点击设起点 · Shift+点设终点"}
                            </span>
                            {refTranscriptEdited && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRefTranscriptEdited(false);
                                  syncTranscriptToCrop(refAsrWords, refCropStart, refCropEnd);
                                }}
                                className="font-medium text-sky-600 hover:underline"
                              >
                                恢复同步
                              </button>
                            )}
                          </div>
                        </div>

                        {refCropMode === "sentences" && refAsrSegments.length > 0 ? (
                          <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                            {refAsrSegments.map((seg, sIdx) => {
                              const mid = (seg.start + seg.end) / 2;
                              const inCrop =
                                seg.end > refCropStart + 0.05 && seg.start < refCropEnd - 0.05;
                              const isSpeaking =
                                refCropPlayhead !== null &&
                                refCropPlayhead >= seg.start &&
                                refCropPlayhead <= seg.end;
                              const isAnchor = refRangeAnchorSegIdx === sIdx;
                              return (
                                <div
                                  key={`${sIdx}-${seg.start}`}
                                  onClick={(e) => handleClickSentence(sIdx, e.shiftKey)}
                                  className={`group flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                                    isSpeaking
                                      ? "border-amber-300 bg-amber-50/90"
                                      : inCrop
                                      ? "border-sky-300 bg-white shadow-2xs"
                                      : isAnchor
                                      ? "border-sky-200 bg-sky-50"
                                      : "border-transparent bg-white/70 hover:border-slate-200 hover:bg-white"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      previewDetectedSegment(refDetect.audio_url, seg.start, seg.end, `seg-${sIdx}`);
                                    }}
                                    title="试听这句"
                                    className="mt-0.5 shrink-0 rounded p-0.5 text-sky-600 hover:bg-sky-100"
                                  >
                                    <Play className="h-3 w-3" />
                                  </button>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 font-mono text-[9.5px] text-slate-400 tabular-nums">
                                      <span>
                                        {fmtShortClock(seg.start)}–{fmtShortClock(seg.end)}
                                      </span>
                                      <span className="text-slate-300">·</span>
                                      <span>{(seg.end - seg.start).toFixed(1)}s</span>
                                      {inCrop && mid >= refCropStart && mid <= refCropEnd && (
                                        <span className="rounded bg-sky-100 px-1 font-sans text-[9px] font-semibold text-sky-700">
                                          已选
                                        </span>
                                      )}
                                    </div>
                                    <p className={`mt-0.5 leading-snug ${inCrop ? "text-slate-900 font-medium" : "text-slate-600"}`}>
                                      {seg.text}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="max-h-36 overflow-y-auto">
                            <div className="flex flex-wrap gap-1 text-xs leading-relaxed">
                              {refAsrWords.map((w, idx) => {
                                const mid = (w.start + w.end) / 2;
                                const inCrop = mid >= refCropStart - 0.05 && mid <= refCropEnd + 0.05;
                                const isAnchor = refRangeAnchorWordIdx === idx;
                                const isSpoken =
                                  refCropPlayhead !== null &&
                                  refCropPlayhead >= w.start - 0.04 &&
                                  refCropPlayhead <= w.end + 0.04;
                                return (
                                  <button
                                    key={`${idx}-${w.word}`}
                                    type="button"
                                    onClick={(e) => handleClickAsrWord(idx, e.shiftKey)}
                                    title={`${w.start.toFixed(2)}s – ${w.end.toFixed(2)}s | 点击设起点并试听 · Shift+点设终点`}
                                    className={`rounded px-1 py-0.5 transition ${
                                      isSpoken
                                        ? "bg-amber-400 font-semibold text-slate-950 shadow-sm"
                                        : isAnchor
                                        ? "bg-sky-600 font-semibold text-white"
                                        : inCrop
                                        ? "bg-white text-slate-800 ring-1 ring-sky-200/70 hover:ring-sky-400"
                                        : "text-slate-400/70 hover:text-slate-600"
                                    }`}
                                  >
                                    {w.word}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    <textarea
                      placeholder="粘贴或用 Groq 一键识别单遍英文原稿..."
                      value={newTranscript}
                      onChange={(e) => {
                        setNewTranscript(e.target.value);
                        setRefTranscriptEdited(true);
                      }}
                      rows={refAsrWords.length > 0 ? 3 : 6}
                      className="studio-input min-h-[176px] w-full flex-1 resize-y px-3 py-2.5 text-sm leading-relaxed"
                    />
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-[11px] text-slate-500">
                      口语缩读按实际发音填写（如 <code className="rounded bg-slate-100 px-1 text-sky-700">gonna</code> 而非{" "}
                      <code className="rounded bg-slate-100 px-1 text-slate-600">going to</code>），对齐更准。
                    </p>
                    {refDetect && refDetect.total_duration >= 35 && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
                        <input
                          type="checkbox"
                          checked={keepCuttingAfterSave}
                          onChange={(e) => setKeepCuttingAfterSave(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600"
                        />
                        保存后继续切下一段
                      </label>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {materials.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowNewMat(false)}
                        className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600 hover:bg-slate-50"
                      >
                        取消
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={creatingMat || transcribingRef || Boolean(refDetect?.audio_file && refCropEnd <= refCropStart)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                    >
                      {creatingMat || transcribingRef ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FileAudio className="h-3.5 w-3.5" />
                      )}
                      {transcribingRef
                        ? "正在自动识别原稿..."
                        : refDetect && refCropEnd > refCropStart && (refCropStart > 0.05 || refCropEnd < refDetect.total_duration - 0.05)
                        ? `截取 ${refCropStart.toFixed(1)}–${refCropEnd.toFixed(1)}s (${(refCropEnd - refCropStart).toFixed(1)}s) 并保存`
                        : "转码并存入材料库"}
                    </button>
                  </div>
                </div>
              </form>
                )}
              </div>
            )}

            {materials.length > 0 && (
            <>
            <div className="grid items-stretch gap-3.5 lg:grid-cols-12">
              {/* Step 1: Reference well */}
              <div className="flex h-full flex-col rounded-2xl border border-slate-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] lg:col-span-4">
                <div className="mb-2.5 flex min-h-[28px] items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-sky-100 text-[10px] font-bold text-sky-700">
                      1
                    </span>
                    参考材料
                  </span>
                  {selectedMaterial && (
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {selectedMaterial.duration.toFixed(1)}s
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={selectedMaterialId}
                    onChange={(e) => {
                      pendingAutoCompareRef.current = false;
                      userReqTokenRef.current += 1;
                      const nextId = e.target.value ? Number(e.target.value) : "";
                      setSelectedMaterialId(nextId);
                      if (activeSession && nextId && nextId !== activeSession.material_id) {
                        onClearActiveSession();
                      }
                    }}
                    className="studio-input min-w-0 flex-1 px-3 py-2 text-sm font-medium"
                  >
                    <option value="">请选择材料...</option>
                    {materials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title} ({m.duration.toFixed(1)}s){m.ref_prosody_cached ? " · 已缓存" : ""}
                      </option>
                    ))}
                  </select>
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
                      title="试听 / 停止参考原声"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {playingPreviewKey === "ref-main" ? "停止" : "试听"}
                    </button>
                  )}
                </div>
                {selectedMaterial?.transcript && (
                  <p className="mt-2.5 line-clamp-3 flex-1 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-100">
                    {selectedMaterial.transcript}
                  </p>
                )}
              </div>

              {/* Step 2: User recording / video / multi-take well */}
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
                    pendingAutoCompareRef.current = true;
                    handleUserAudioReady(f);
                  }
                }}
                className={`flex flex-col rounded-2xl border p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition lg:col-span-8 ${
                  dragUserActive
                    ? "border-amber-400 bg-amber-50/60 ring-2 ring-dashed ring-amber-300"
                    : "border-slate-200/80 bg-white"
                }`}
              >
                <div className="mb-2.5 flex min-h-[28px] flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-100 text-[10px] font-bold text-amber-700">
                      2
                    </span>
                    我的模仿（录音或拖入音频 / 视频）
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-200/70">
                      <input
                        type="checkbox"
                        checked={autoCompare}
                        onChange={(e) => setAutoCompare(e.target.checked)}
                        className="rounded border-slate-300 accent-sky-600"
                      />
                      停录自动对比
                    </label>
                    {geminiReady && (
                      <label
                        title="对比完成后自动让 Gemini 听 Top 2 错词切片生成 4 字段教练卡"
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-violet-50 px-2.5 py-1 text-[11px] font-medium text-violet-700 ring-1 ring-violet-200/70 hover:bg-violet-100/70"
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

                {/* Clean horizontal action row */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <AudioRecorder
                    onRecorded={(f) => {
                      pendingAutoCompareRef.current = true;
                      handleUserAudioReady(f);
                    }}
                    onCleared={handleClearUserAudio}
                    onRecordingStateChange={setIsRecording}
                    disabled={comparing}
                  />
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
                          pendingAutoCompareRef.current = true;
                          handleUserAudioReady(f);
                        }
                      }}
                    />
                  </label>

                  {userFile && (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700">
                      {userDetect?.extracted_from_video ? (
                        <Film className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <FileAudio className="h-3.5 w-3.5 text-sky-600" />
                      )}
                      <span className="max-w-[160px] truncate">{userFile.name}</span>
                      {userDetect?.extracted_from_video && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          已提音轨
                        </span>
                      )}
                    </span>
                  )}

                  {detectingUser && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" /> 拆遍检测中...
                    </span>
                  )}
                  {userDetect && !userDetect.multi_take && (
                    <span className="rounded-md bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200 tabular-nums">
                      单遍 {userDetect.total_duration.toFixed(1)}s 已就绪
                    </span>
                  )}
                </div>

                {/* Multi-take structured grid picker (includes Full Audio option!) */}
                {userDetect?.multi_take && (
                  <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-slate-700">
                        检测到 {userDetect.segments.length} 个片段，请选择要对比的单遍或整段：
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        总长 {userDetect.total_duration.toFixed(1)}s
                      </span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                      {userDetect.segments.map((seg) => {
                        const isSelected = selectedTakeIdx === seg.index;
                        const isShort = seg.duration < 5.0;
                        const isRec = !fullTakeClosest && seg.index === userDetect.recommended_index;
                        const pKey = `usr-seg-${seg.index}`;
                        const isPlaying = playingPreviewKey === pKey;
                        return (
                          <div
                            key={seg.index}
                            className={`flex items-center justify-between overflow-hidden rounded-xl border transition ${
                              isSelected
                                ? "border-sky-500 bg-sky-50 shadow-sm ring-1 ring-sky-200"
                                : isShort
                                ? "border-slate-200 bg-white/60 opacity-75 hover:opacity-100"
                                : "border-slate-200 bg-white hover:border-sky-300"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedTakeIdx(seg.index)}
                              className="min-w-0 flex-1 px-3 py-2 text-left"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`text-xs font-semibold ${
                                    isSelected ? "text-sky-800" : "text-slate-800"
                                  }`}
                                >
                                  第 {seg.index} 遍
                                </span>
                                {isRec && (
                                  <span className="rounded bg-sky-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                                    推荐
                                  </span>
                                )}
                                {isShort && (
                                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[9px] font-medium text-slate-600">
                                    短片
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 font-mono text-[10px] text-slate-500 tabular-nums">
                                {fmtClock(seg.start_sec)}–{fmtClock(seg.end_sec)} · {seg.duration.toFixed(1)}s
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                previewDetectedSegment(userDetect.audio_url, seg.start_sec, seg.end_sec, pKey)
                              }
                              className={`flex h-full items-center border-l px-2.5 transition ${
                                isPlaying
                                  ? "border-sky-300 bg-sky-600 text-white"
                                  : "border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                              }`}
                              title={isPlaying ? "停止试听" : "试听该片段"}
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}

                      {/* Full audio option for when BOTH ref and MOV contain 2 passes */}
                      <div
                        className={`flex items-center justify-between overflow-hidden rounded-xl border transition ${
                          selectedTakeIdx === 0
                            ? "border-emerald-500 bg-emerald-50 shadow-sm ring-1 ring-emerald-200"
                            : "border-dashed border-slate-300 bg-white hover:border-emerald-400"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedTakeIdx(0)}
                          className="min-w-0 flex-1 px-3 py-2 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`text-xs font-semibold ${
                                selectedTakeIdx === 0 ? "text-emerald-800" : "text-slate-700"
                              }`}
                            >
                              整段全部
                            </span>
                            {fullTakeClosest && (
                              <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                                推荐
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-slate-500 tabular-nums">
                            保留全部 · {userDetect.total_duration.toFixed(1)}s
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            previewDetectedSegment(userDetect.audio_url, 0, userDetect.total_duration, "usr-full")
                          }
                          className={`flex h-full items-center border-l px-2.5 transition ${
                            playingPreviewKey === "usr-full"
                              ? "border-emerald-300 bg-emerald-600 text-white"
                              : "border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-emerald-700"
                          }`}
                          title="试听整段"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Unified bottom action & duration-match footer */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.02)]">
              <div className="text-xs">
                {previewRatio !== null ? (
                  previewRatioOk ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 tabular-nums">
                      <Check className="h-3.5 w-3.5" />
                      时长匹配 {previewRatio.toFixed(2)}x（{selectedUserDuration?.toFixed(1)}s / {refDurForMatch.toFixed(1)}s）· 可直接对比
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 tabular-nums">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      时长比例 {previewRatio.toFixed(2)}x 偏离（{selectedUserDuration?.toFixed(1)}s / {refDurForMatch.toFixed(1)}s）· 若双方都是多遍可选「整段全部」，或先裁剪参考为单遍
                    </span>
                  )
                ) : (
                  <span className="text-slate-400">录制或上传模仿音频后，系统会自动检测遍数并校验时长匹配度</span>
                )}
              </div>

              <div className="flex items-center gap-3">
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
                  disabled={comparing || isRecording || detectingUser || !selectedMaterialId || (!userFile && !userDetect?.audio_file)}
                  onClick={handleCompare}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 px-5 py-2 text-xs font-semibold text-white shadow-sm shadow-sky-600/20 transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {comparing
                    ? "分析中..."
                    : userDetect?.multi_take
                    ? selectedTakeIdx === 0
                      ? "对比整段全部"
                      : `对比第 ${selectedTakeIdx} 遍`
                    : "开始双轨对比"}
                </button>
              </div>
            </div>
            </>
            )}
          </div>
        )}
      </div>

      {/* Main Studio Stage */}
      {!activeSession ? (
        materials.length === 0 ? null : selectedMaterial ? (
          <div className="studio-card p-4 sm:p-5">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-violet-50 px-2.5 py-0.5 text-[11px] font-semibold text-violet-700 ring-1 ring-violet-200">
                  第一步 · 预习总谱
                </span>
                <h3 className="text-sm font-bold text-slate-900">{selectedMaterial.title}</h3>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {selectedMaterial.duration.toFixed(1)}s
                </span>
                {guideAiLoading && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2.5 py-0.5 text-[11px] font-medium text-violet-700 ring-1 ring-violet-200">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Gemini 正在听原声生成连读/失爆导读…
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const next = !showIpa;
                    setShowIpa(next);
                    try {
                      window.localStorage.setItem("studio_show_ipa", next ? "1" : "0");
                    } catch {
                      // ignore
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                    showIpa
                      ? "border-sky-300 bg-sky-50 text-sky-700"
                      : "border-slate-200 bg-white text-slate-500 hover:text-slate-800"
                  }`}
                >
                  <span className="font-mono text-[10.5px]">/ə/</span>
                  美式音标
                </button>
                <button
                  type="button"
                  onClick={() =>
                    previewDetectedSegment(
                      selectedMaterial.ref_audio_url,
                      0,
                      selectedMaterial.duration,
                      "prepractice-ref-full"
                    )
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    playingPreviewKey === "prepractice-ref-full"
                      ? "border-sky-600 bg-sky-600 text-white"
                      : "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100"
                  }`}
                >
                  <Play className="h-3.5 w-3.5" />
                  {playingPreviewKey === "prepractice-ref-full" ? "停止原声" : "听整段原声"}
                </button>
                <button
                  type="button"
                  onClick={openEchoForFull}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500"
                >
                  <Headphones className="h-3.5 w-3.5" />
                  Echo 跟读
                </button>
              </div>
            </div>

            <StudyGuideCard
              guide={activeGuide}
              loading={guideLoading}
              aiLoading={guideAiLoading}
              geminiReady={geminiReady}
              showIpa={showIpa}
              onRefreshLocal={() => handleRefreshGuide(false)}
              onGenerateAi={() => handleRefreshGuide(true)}
              onPlayGroup={playGuideGroup}
              onEchoGroup={echoGuideGroup}
            />

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-[11.5px] text-slate-600 ring-1 ring-slate-200/70">
              <span>
                听熟意群、重音与升降调后，直接在上方点击 <strong>「开始录音」</strong> 或拖入跟读音频，系统会自动进行双轨对齐与逐词纠音。
              </span>
            </div>
          </div>
        ) : (
          <div className="studio-card flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 ring-1 ring-sky-200">
              <FileAudio className="h-5 w-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">选择一段参考材料开始预习与练习</h3>
          </div>
        )
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-12">
          {/* LEFT MAIN STAGE */}
          <div className="space-y-4 lg:col-span-7 xl:col-span-8">
            {activeSession.material_transcript && (
              <div className="studio-card p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">对照原稿</span>
                    <div className="inline-flex rounded-lg border border-sky-200/80 bg-sky-50/70 p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setTranscriptView("compare")}
                        className={`rounded-md px-2 py-0.5 font-semibold transition ${
                          transcriptView === "compare"
                            ? "bg-white text-sky-700 shadow-sm"
                            : "text-slate-500 hover:text-slate-800"
                        }`}
                      >
                        纠音对比
                      </button>
                      <button
                        type="button"
                        onClick={() => loadOrOpenGuide(activeSession.material_id)}
                        className={`rounded-md px-2 py-0.5 font-semibold transition ${
                          transcriptView === "guide"
                            ? "bg-violet-600 text-white shadow-sm"
                            : "text-violet-700 hover:text-violet-900"
                        }`}
                      >
                        预习总谱
                      </button>
                    </div>
                    {transcriptView === "compare" && (
                      <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[10px]">
                        {FADE_LEVEL_ORDER.map((lv) => (
                          <button
                            key={lv}
                            type="button"
                            onClick={() => setFadeLevel(lv)}
                            className={`rounded-md px-2 py-0.5 font-medium transition ${
                              fadeLevel === lv
                                ? "bg-white text-sky-700 shadow-sm"
                                : "text-slate-500 hover:text-slate-800"
                            }`}
                          >
                            {FADE_LEVEL_LABELS[lv]}
                          </button>
                        ))}
                      </div>
                    )}
                    {activeSession.azure?.enabled && activeSession.azure.words?.some((w) => w.phonemes?.length) && (
                      <button
                        type="button"
                        onClick={toggleShowIpa}
                        title="显示/隐藏逐词美式音标 (American IPA)"
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium transition ${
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
                  {activeSession.azure?.enabled && (
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.accuracy_score)}`}>
                        准确 {activeSession.azure.accuracy_score ?? "-"}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.fluency_score)}`}>
                        流利 {activeSession.azure.fluency_score ?? "-"}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.prosody_score)}`}>
                        韵律 {activeSession.azure.prosody_score ?? "-"}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.completeness_score)}`}>
                        完整 {activeSession.azure.completeness_score ?? "-"}
                      </span>
                    </div>
                  )}
                </div>

                {transcriptView === "guide" ? (
                  <StudyGuideCard
                    guide={activeGuide}
                    loading={guideLoading}
                    aiLoading={guideAiLoading}
                    geminiReady={geminiReady}
                    showIpa={showIpa}
                    onRefreshLocal={() => handleRefreshGuide(false)}
                    onGenerateAi={() => handleRefreshGuide(true)}
                    onPlayGroup={playGuideGroup}
                    onEchoGroup={echoGuideGroup}
                  />
                ) : fadeLevel === "hidden" ? (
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
                          ? "bg-rose-50 text-rose-800 ring-1 ring-rose-200/90 hover:bg-rose-100/70"
                          : isMid || hasPhonemeMicro || hasPronIssue
                          ? "bg-amber-50/90 text-amber-900 ring-1 ring-amber-200/90 hover:bg-amber-100/70"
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
                                className={`inline-flex items-center gap-0.5 text-[14.5px] leading-snug tracking-[-0.01em] ${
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
                                  className={`font-ipa mt-0.5 text-[10.5px] leading-tight tracking-[0.01em] ${
                                    isBad || hasPronIssue
                                      ? "font-medium text-rose-600/90"
                                      : isMid || hasPhonemeMicro
                                      ? "font-medium text-amber-700/90"
                                      : "text-slate-400"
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
                                        ? "text-slate-400"
                                        : psc !== null && psc !== undefined && psc < 60
                                        ? "font-semibold text-rose-600"
                                        : psc !== null && psc !== undefined && psc < 74
                                        ? "font-semibold text-amber-600"
                                        : "text-slate-400";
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
                    <strong className="text-amber-700">{activeSession.prosody.summary.user_pitch_range_st?.toFixed(1) ?? "-"}</strong> st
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

          {/* RIGHT STICKY INSPECTOR RAIL */}
          <div className="lg:sticky lg:top-[68px] lg:col-span-5 xl:col-span-4">
            <div className="studio-card flex max-h-[calc(100vh-88px)] flex-col overflow-hidden">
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
                <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[10.5px]">
                      <button
                        type="button"
                        onClick={() => setIssueScope("all")}
                        className={`rounded-md px-2 py-0.5 font-medium transition tabular-nums ${
                          issueScope === "all"
                            ? "bg-white text-slate-900 shadow-sm"
                            : "text-slate-500 hover:text-slate-800"
                        }`}
                      >
                        全部 ({activeSession.top_issues.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setIssueScope("focus")}
                        className={`rounded-md px-2 py-0.5 font-medium transition tabular-nums ${
                          issueScope === "focus"
                            ? "bg-white text-rose-700 shadow-sm"
                            : "text-slate-500 hover:text-slate-800"
                        }`}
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
                      const accent = isEpenthesis
                        ? "border-l-rose-500"
                        : item.source === "phoneme"
                        ? "border-l-amber-500"
                        : item.source === "azure"
                        ? "border-l-violet-500"
                        : "border-l-sky-500";
                      const tagLabel = isEpenthesis
                        ? "失爆"
                        : item.source === "phoneme"
                        ? "音素"
                        : item.source === "azure"
                        ? "发音"
                        : "韵律";
                      const tagCls = isEpenthesis
                        ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                        : item.source === "phoneme"
                        ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200"
                        : item.source === "azure"
                        ? "bg-violet-50 text-violet-700 ring-1 ring-violet-200"
                        : "bg-sky-50 text-sky-700 ring-1 ring-sky-200";

                      const verdict = activeSession.issue_verdicts?.[item.id];
                      return (
                        <div
                          key={item.id}
                          className={`studio-subcard group w-full border-l-[3px] ${accent} p-3 text-left transition ${
                            verdict === "false_positive"
                              ? "opacity-55 "
                              : ""
                          }${
                            isActive
                              ? "border-sky-300 bg-sky-50/70 ring-1 ring-sky-200"
                              : "hover:border-slate-300 hover:bg-white"
                          }`}
                        >
                          <button type="button" onClick={() => activateIssue(item)} className="w-full text-left">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="kbd">{idx + 1}</span>
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${tagCls}`}>
                                  {tagLabel}
                                </span>
                                {item.is_focus && (
                                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-rose-600 ring-1 ring-rose-200/80">
                                    重点
                                  </span>
                                )}
                                {item.is_reduction_hint && (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200">
                                    弱读
                                  </span>
                                )}
                                <span className="text-xs font-semibold text-slate-900">{item.title}</span>
                                {wordIpa && !isEpenthesis && (
                                  <span className="font-ipa rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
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
                            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">{item.detail}</p>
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

                          <div className="mt-2 flex items-center gap-1.5 border-t border-slate-200/70 pt-2 text-[10px]">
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
                <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt(rightTab === "feedback" ? "coaching" : "next_story")}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
                    >
                      <Copy className="h-3 w-3" />
                      {rightTab === "feedback" ? "复制点评 Prompt" : "复制微故事 Prompt"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt("siyuan_md")}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-600 hover:border-sky-300"
                    >
                      复制思源 MD
                    </button>
                    {siyuanReady && (
                      <button
                        type="button"
                        onClick={handlePushSiYuan}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                      >
                        <Send className="h-3 w-3" />
                        直推
                      </button>
                    )}
                  </div>

                  {llmReady ? (
                    <div className="flex flex-col gap-1.5">
                      <button
                        type="button"
                        disabled={!!aiLoading}
                        onClick={() => handleAiGenerate(rightTab === "feedback" ? "coaching" : "next_story")}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                      >
                        {aiLoading === "coaching" || aiLoading === "next_story" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        {rightTab === "feedback" ? "AI 生成 4 字段教练卡" : "AI 生成下期练习稿"}
                      </button>
                      {rightTab === "feedback" && geminiReady && (
                        <button
                          type="button"
                          disabled={!!aiLoading}
                          onClick={() => handleAiGenerate("coaching", { attachAudio: true })}
                          title="自动截取 Top 2 重点词的原声与模仿 1–2s 音频 + Azure JSON 一并发送给 Gemini"
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
                        >
                          {aiLoading === "coaching_audio" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <AudioLines className="h-3.5 w-3.5" />
                          )}
                          音频切片双锚定诊断（Gemini）
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                      <span className="flex items-center gap-1">
                        <KeyRound className="h-3 w-3 text-sky-600" />
                        贴给网页版 Gemini / GPT 后回填
                      </span>
                      <button
                        type="button"
                        onClick={onGoSettings}
                        className="shrink-0 font-semibold text-sky-600 hover:text-sky-700"
                      >
                        配 Key →
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPreviewMode((v) => !v)}
                        className="text-[11px] font-medium text-slate-500 hover:text-sky-600"
                      >
                        {previewMode ? "切换到编辑" : "Markdown 预览"}
                      </button>
                      {autoSavedAt && (
                        <span className="text-[10px] text-emerald-600">已自动保存 {autoSavedAt}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSaveText}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                      保存
                    </button>
                  </div>

                  {previewMode ? (
                    rightTab === "feedback" && parsedCoachingReport ? (
                      <div className="min-h-[300px] flex-1 space-y-2.5 overflow-y-auto pr-0.5">
                        {parsedCoachingReport.summary && (
                          <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2.5 text-xs leading-relaxed text-sky-900">
                            <span className="mr-1.5 font-semibold text-sky-700">总评</span>
                            {parsedCoachingReport.summary}
                          </div>
                        )}
                        {parsedCoachingReport.cards.length === 0 ? (
                          <p className="py-6 text-center text-xs text-slate-400">本次没有需要强行纠正的核心问题。</p>
                        ) : (
                          parsedCoachingReport.cards.map((card, cIdx) => (
                            <div
                              key={`${card.word}-${cIdx}`}
                              className="studio-subcard space-y-2 p-3 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200/70 pb-2">
                                <span className="text-[13px] font-bold text-slate-900">{card.word}</span>
                                {card.vector && (
                                  <span className="font-ipa rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 ring-1 ring-rose-200">
                                    {card.vector}
                                  </span>
                                )}
                              </div>
                              <div className="space-y-1.5 text-[11px] leading-relaxed">
                                <div className="rounded-lg bg-white p-2 ring-1 ring-slate-200/70">
                                  <div className="text-[10px] font-semibold text-rose-600">① 听感偏差</div>
                                  <p className="mt-0.5 text-slate-700">{card.perceived_error}</p>
                                </div>
                                <div className="rounded-lg bg-white p-2 ring-1 ring-slate-200/70">
                                  <div className="text-[10px] font-semibold text-sky-700">② 体感触点锚点</div>
                                  <p className="mt-0.5 text-slate-700">{card.physical_anchor}</p>
                                </div>
                                <div className="rounded-lg bg-white p-2 ring-1 ring-slate-200/70">
                                  <div className="text-[10px] font-semibold text-amber-700">③ 汉语母语排雷</div>
                                  <p className="mt-0.5 text-slate-700">{card.l1_trap}</p>
                                </div>
                                {card.disagreement && card.disagreement.trim() && (
                                  <div className="rounded-lg bg-violet-50 p-2 text-violet-800 ring-1 ring-violet-200">
                                    <span className="font-semibold">与 Azure 线索有分歧：</span>
                                    {card.disagreement}
                                  </div>
                                )}
                                {card.minimal_pairs && card.minimal_pairs.length > 0 && (
                                  <div className="rounded-lg bg-emerald-50/60 p-2 ring-1 ring-emerald-200/80">
                                    <div className="mb-1.5 text-[10px] font-semibold text-emerald-700">
                                      ④ 最小对立词自测（Azure TTS）
                                    </div>
                                    <div className="space-y-1">
                                      {card.minimal_pairs.map((mp, mpIdx) => {
                                        const pairKey = `${mp.a}|${mp.b}`;
                                        return (
                                          <div
                                            key={`${pairKey}-${mpIdx}`}
                                            className="flex items-center justify-between gap-2 rounded-md bg-white px-2 py-1 ring-1 ring-emerald-200/60"
                                          >
                                            <div className="min-w-0">
                                              <span className="font-mono text-[11px] font-semibold text-slate-900">
                                                {mp.a} ↔ {mp.b}
                                              </span>
                                              {mp.tip && (
                                                <span className="ml-1.5 text-[10px] text-slate-500">{mp.tip}</span>
                                              )}
                                            </div>
                                            <button
                                              type="button"
                                              disabled={!azureReady || ttsBusyKey !== null}
                                              onClick={() => handlePlayMinimalPair(mp.a, mp.b)}
                                              title={azureReady ? "用 Azure 免费层 TTS 合成连读对比并缓存" : "请先配置 Azure Speech Key"}
                                              className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                                            >
                                              {ttsBusyKey === pairKey ? (
                                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                              ) : (
                                                <Volume2 className="h-2.5 w-2.5" />
                                              )}
                                              听词对
                                            </button>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    ) : (
                      <div className="studio-subcard markdown-body min-h-[300px] flex-1 overflow-y-auto p-3.5 text-xs">
                        {(rightTab === "feedback" ? feedbackDraft : storyDraft).trim() ? (
                          <ReactMarkdown>{rightTab === "feedback" ? feedbackDraft : storyDraft}</ReactMarkdown>
                        ) : (
                          <p className="text-slate-400">暂无内容。粘贴回填后点「保存」即可长期留档。</p>
                        )}
                      </div>
                    )
                  ) : (
                    <textarea
                      value={rightTab === "feedback" ? feedbackDraft : storyDraft}
                      onChange={(e) =>
                        rightTab === "feedback" ? setFeedbackDraft(e.target.value) : setStoryDraft(e.target.value)
                      }
                      placeholder={
                        rightTab === "feedback"
                          ? "在此粘贴网页版 Gemini / ChatGPT / 真人老师的点评（支持 Markdown）..."
                          : "在此粘贴或生成下期 30 秒定制练习微故事..."
                      }
                      className="studio-input min-h-[300px] flex-1 resize-y p-3 font-mono text-xs leading-relaxed"
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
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
    </div>
  );
};
