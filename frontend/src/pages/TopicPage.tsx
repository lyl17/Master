import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  Loader2,
  MessageSquare,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { TopicApiError, topicsApi } from "../api/topics";
import { useAudioFocus } from "../hooks/useAudioFocus";
import { useTopicUnit } from "../hooks/useTopicUnit";
import { useVoiceCapture } from "../hooks/useVoiceCapture";
import type { Material, PublicSettings } from "../types";
import type {
  DailyCatalogOpening,
  DailyCuratedArticle,
  DrillVariant,
  ReadingChunk,
  TopicDrillContext,
  TopicSkill,
  TopicStage,
  TopicSummaryItem,
  TopicUnit,
} from "../types/topics";
import { TopicHome } from "../components/topic/TopicHome";
import { TopicJourneyStepper } from "../components/topic/TopicJourneyStepper";
import { TopicReadingView } from "../components/topic/TopicReadingView";
import { TopicRehearsalView } from "../components/topic/TopicRehearsalView";
import { TopicChatView } from "../components/topic/TopicChatView";
import { TopicReviewView } from "../components/topic/TopicReviewView";
import { TopicSummaryView, TopicTransferView } from "../components/topic/TopicTransferAndSummary";
import { TodayCard, type FrozenSpeakTarget } from "../components/topic/TodayCard";
import { DayReadingMinimalView } from "../components/topic/DayReadingMinimalView";
import { DailyChatAndFixView } from "../components/topic/DailyChatAndFixView";

interface TopicPageProps {
  materials: Material[];
  settings: PublicSettings | null;
  fullMode?: boolean;
  homeResetTick?: number;
  initialUnitId?: string | null;
  initialView?: TopicStage | null;
  initialFocusId?: string | null;
  initialSkill?: TopicSkill | null;
  initialMaterialId?: number | null;
  onSetFullMode?: (v: boolean) => void;
  onConsumeInitialTarget?: () => void;
  onConsumeInitialMaterial?: () => void;
  onEnterStudioDrill: (ctx: TopicDrillContext) => void;
  onMaterialCreated: (m: Material) => void;
  onGoStudioLinkImport: () => void;
  onGoSettings: () => void;
  onGoLibrary: (tab?: "topics" | "expressions" | "weekly", subTab?: "expressions" | "weaknesses") => void;
  onConsentUpdated?: () => void;
}

export const TopicPage: React.FC<TopicPageProps> = ({
  materials,
  settings,
  fullMode = false,
  homeResetTick = 0,
  initialUnitId,
  initialView,
  initialFocusId,
  initialSkill,
  initialMaterialId,
  onSetFullMode,
  onConsumeInitialTarget,
  onConsumeInitialMaterial,
  onEnterStudioDrill,
  onMaterialCreated,
  onGoStudioLinkImport,
  onGoSettings,
  onGoLibrary,
  onConsentUpdated,
}) => {
  const {
    unit,
    loading,
    error,
    setError,
    conflictUnit,
    loadUnit,
    applyServerUnit,
    handleApiError,
    resolveConflictWithLatest,
  } = useTopicUnit();
  const audioFocus = useAudioFocus();

  const [recentUnits, setRecentUnits] = useState<TopicSummaryItem[]>([]);
  const [openings, setOpenings] = useState<DailyCatalogOpening[]>([]);
  const [curatedArticles, setCuratedArticles] = useState<DailyCuratedArticle[]>([]);
  const [view, setView] = useState<"home" | TopicStage>("home");
  const [reviewFocusId, setReviewFocusId] = useState<string | null>(initialFocusId || null);
  const [chatPreferredMode, setChatPreferredMode] = useState<"mixed" | "answer" | "ask">("mixed");
  const [creatingFromMat, setCreatingFromMat] = useState(false);
  const [dailyBusy, setDailyBusy] = useState(false);
  const [dailyChatPreferTyping, setDailyChatPreferTyping] = useState<boolean | undefined>(undefined);
  const [dailySubTab, setDailySubTab] = useState<"chat" | "practice" | "evening">("chat");
  const [doneNotice, setDoneNotice] = useState<string | null>(null);

  useEffect(() => {
    if (view === "chat") setDailySubTab("chat");
  }, [view]);

  // Unified Daily Workspace resolver: explicit nav always wins; supports transfer & evening script return!
  const resolveDailyTarget = (
    loaded: TopicUnit,
    preferred?: TopicStage | null,
    focusId?: string | null
  ): { view: TopicStage | "home"; subTab: "chat" | "practice" | "evening" } => {
    const hasReading = Boolean(loaded.snapshot.reading);
    const learnerCount = (loaded.snapshot.chat.turns || []).filter(
      (t) => t.role === "learner" && !t.excluded
    ).length;
    const hasEvening = Boolean(loaded.snapshot.practice?.evening_script?.sentences?.length);
    const hasPendingTransfer = (loaded.snapshot.transfers || []).some((tr) => Boolean(tr.question) && !tr.feedback);
    const h = new Date().getHours();
    const isNight = h >= 18 || h < 6;

    if (preferred === "reading" && hasReading) {
      return { view: "reading", subTab: "chat" };
    }
    if (preferred === "chat") {
      return { view: "chat", subTab: "chat" };
    }
    if (preferred === "transfer") {
      return { view: "review", subTab: "evening" };
    }
    if (preferred === "review" || preferred === "drill") {
      if (focusId === "evening_full" || focusId?.startsWith("es_") || hasPendingTransfer) {
        return { view: "review", subTab: "evening" };
      }
      if (learnerCount > 0 || hasEvening) {
        return { view: "review", subTab: isNight && hasEvening ? "evening" : "practice" };
      }
      return { view: hasReading ? "reading" : "chat", subTab: "chat" };
    }
    // Opening an existing/finished unit (from 记录 or cold refresh): always land cleanly inside the 4-tab workspace!
    if (hasPendingTransfer || (hasEvening && isNight)) {
      return { view: "review", subTab: "evening" };
    }
    if (learnerCount > 0 && (loaded.stage === "done" || Boolean(loaded.snapshot.practice?.targets?.length))) {
      return { view: "review", subTab: "practice" };
    }
    if ((loaded.snapshot.chat.turns || []).length > 0) {
      return { view: "chat", subTab: "chat" };
    }
    if (hasReading) {
      return { view: "reading", subTab: "chat" };
    }
    return { view: "chat", subTab: "chat" };
  };
  const [consentTick, setConsentTick] = useState(0);
  const [consentPrompt, setConsentPrompt] = useState<{
    scope: string;
    target: string;
    data: string;
    message: string;
    retry?: () => Promise<void> | void;
  } | null>(null);

  // Stable parent-held voice state for TodayCard -> DailyChatAndFixView (V2.5 §5.2)
  const [activeVoicePurpose, setActiveVoicePurpose] = useState<"home_first" | "chat" | "transfer" | null>(null);
  const [uploadingDailyDraft, setUploadingDailyDraft] = useState(false);
  const [transcribingDailyDraft, setTranscribingDailyDraft] = useState(false);
  const [chatDraftText, setChatDraftText] = useState("");
  const [transferDraftText, setTransferDraftText] = useState("");

  const voicePurposeRef = useRef<"home_first" | "chat" | "transfer" | null>(null);
  const pendingTargetRef = useRef<FrozenSpeakTarget | null>(null);
  const unitRef = useRef<TopicUnit | null>(unit);
  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  // Sync draft texts when server unit changes
  useEffect(() => {
    const cd =
      unit?.snapshot.drafts_by_purpose?.chat ||
      (unit?.snapshot.draft?.purpose === "chat" ? unit.snapshot.draft : null);
    setChatDraftText(cd?.raw || "");
    const td =
      unit?.snapshot.drafts_by_purpose?.transfer ||
      (unit?.snapshot.draft?.purpose === "transfer" ? unit.snapshot.draft : null);
    setTransferDraftText(td?.raw || "");
  }, [
    unit?.snapshot.drafts_by_purpose?.chat?.draft_id,
    unit?.snapshot.drafts_by_purpose?.chat?.raw,
    unit?.snapshot.drafts_by_purpose?.transfer?.draft_id,
    unit?.snapshot.drafts_by_purpose?.transfer?.raw,
    unit?.snapshot.draft?.draft_id,
    unit?.snapshot.draft?.raw,
  ]);

  // R10 fix: hydrate from sessionStorage BEFORE enabling sessionStorage writes!
  const hydratedRef = useRef(false);

  const refreshRecent = async () => {
    try {
      const res = await topicsApi.listTopics({ archived: false, limit: 16 });
      setRecentUnits(res.items);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshRecent();
    topicsApi
      .getDailyCatalog()
      .then((cat) => {
        setOpenings(cat.openings || []);
        setCuratedArticles(cat.curated_articles || []);
      })
      .catch(() => {});
  }, []);

  // Clicking "今天" in top nav resets back to TodayCard cleanly
  const prevHomeTickRef = useRef(homeResetTick);
  useEffect(() => {
    if (homeResetTick !== prevHomeTickRef.current) {
      prevHomeTickRef.current = homeResetTick;
      audioFocus.stopPlayback();
      applyServerUnit(null);
      setView("home");
      void refreshRecent();
    }
  }, [homeResetTick]);

  // Helper: ensure unit exists for a FrozenSpeakTarget (Evening B or C)
  const ensureUnitForSpeakTarget = async (target: FrozenSpeakTarget): Promise<TopicUnit> => {
    if (target.kind === "evening_article" && target.unitId) {
      const loaded = await topicsApi.getTopic(target.unitId);
      if ((loaded.snapshot.chat.turns || []).length === 0) {
        return topicsApi.createQuestion(
          loaded.id,
          null,
          loaded.revision,
          `daily-open-${loaded.id}-${target.openingId}`,
          "mixed",
          false,
          { openingId: target.openingId, dailyMode: true }
        );
      }
      return loaded;
    }
    return topicsApi.createTopic({
      kind: "topic",
      input: target.userInput || target.titleZh,
      title: target.titleZh,
      skill: "narrate",
      goal: 4,
      opening_id: target.openingId,
      daily_entry: target.kind === "busuu" ? "busuu" : "instant",
      busuu_target_phrase: target.busuuPhrase,
      scene_zh: target.sceneZh,
      opening_line: target.line,
    });
  };

  const handleVoiceFileCaptured = async (file: File) => {
    const purpose = voicePurposeRef.current;
    const target = pendingTargetRef.current;
    voicePurposeRef.current = null;
    pendingTargetRef.current = null;
    setActiveVoicePurpose(null);

    if (!purpose) return;

    if (purpose === "home_first" && target) {
      setDailyBusy(true);
      setUploadingDailyDraft(true);
      setError(null);
      try {
        const readyUnit = await ensureUnitForSpeakTarget(target);
        applyServerUnit(readyUnit, true);
        setView("chat");
        void refreshRecent();

        const uploaded = await topicsApi.uploadDraft(readyUnit.id, file, "chat", readyUnit.revision);
        const unitAfterUpload = uploaded.unit || (await topicsApi.getTopic(readyUnit.id));
        applyServerUnit(unitAfterUpload);
        setUploadingDailyDraft(false);

        const draftId =
          uploaded.draft_id ||
          unitAfterUpload.snapshot.drafts_by_purpose?.chat?.draft_id ||
          unitAfterUpload.snapshot.draft?.draft_id;
        if (draftId) {
          setTranscribingDailyDraft(true);
          try {
            const transcribed = await topicsApi.transcribeDraft(readyUnit.id, draftId, "auto");
            const unitAfterAsr = transcribed.unit || (await topicsApi.getTopic(readyUnit.id));
            applyServerUnit(unitAfterAsr);
            setChatDraftText(transcribed.raw || "");
          } catch (tErr) {
            handleErrorOrConsent(tErr);
          } finally {
            setTranscribingDailyDraft(false);
          }
        }
      } catch (err) {
        handleErrorOrConsent(err);
      } finally {
        setDailyBusy(false);
        setUploadingDailyDraft(false);
      }
      return;
    }

    const cur = unitRef.current;
    if (!cur) return;
    const uploadPurpose = purpose === "transfer" ? "transfer" : "chat";
    setUploadingDailyDraft(true);
    try {
      const uploaded = await topicsApi.uploadDraft(cur.id, file, uploadPurpose, cur.revision);
      const unitAfterUpload = uploaded.unit || (await topicsApi.getTopic(cur.id));
      applyServerUnit(unitAfterUpload);
      setUploadingDailyDraft(false);

      const draftId =
        uploaded.draft_id ||
        unitAfterUpload.snapshot.drafts_by_purpose?.[uploadPurpose]?.draft_id ||
        unitAfterUpload.snapshot.draft?.draft_id;
      if (draftId) {
        setTranscribingDailyDraft(true);
        try {
          const transcribed = await topicsApi.transcribeDraft(cur.id, draftId, "auto");
          const unitAfterAsr = transcribed.unit || (await topicsApi.getTopic(cur.id));
          applyServerUnit(unitAfterAsr);
          const raw = transcribed.raw || "";
          if (uploadPurpose === "transfer") setTransferDraftText(raw);
          else setChatDraftText(raw);
        } catch (tErr) {
          handleErrorOrConsent(tErr);
        } finally {
          setTranscribingDailyDraft(false);
        }
      }
    } catch (err) {
      handleErrorOrConsent(err);
    } finally {
      setUploadingDailyDraft(false);
    }
  };

  const dailyVoice = useVoiceCapture({
    audioFocus,
    maxSeconds: 60,
    filePrefix: "daily_voice",
    onCaptured: (file) => {
      void handleVoiceFileCaptured(file);
    },
  });

  // Cancel daily mic cleanly if user switches to fullMode
  useEffect(() => {
    if (fullMode && dailyVoice.recordingOrRequesting) {
      dailyVoice.stop(true);
      voicePurposeRef.current = null;
      pendingTargetRef.current = null;
      setActiveVoicePurpose(null);
    }
  }, [fullMode, dailyVoice.recordingOrRequesting, dailyVoice.stop]);

  // Explicit navigation target (e.g., returning from Studio drill with focusId or clicking from Library)
  useEffect(() => {
    if (!initialUnitId) return;
    hydratedRef.current = true;
    if (initialFocusId) setReviewFocusId(initialFocusId);
    void (async () => {
      const loaded = await loadUnit(initialUnitId);
      if (loaded) {
        if (!fullMode) {
          const resolved = resolveDailyTarget(loaded, initialView || undefined, initialFocusId);
          setView(resolved.view);
          setDailySubTab(resolved.subTab);
        } else {
          const nextView = initialView || loaded.snapshot.resume?.view || loaded.stage;
          setView(nextView === "draft" ? "reading" : nextView);
        }
      }
      onConsumeInitialTarget?.();
    })();
  }, [initialUnitId, initialView, initialFocusId]);

  // Explicit V1 Material -> One-click 25-min Daily Integrated Pack (opens fullMode)
  useEffect(() => {
    if (!initialMaterialId) return;
    hydratedRef.current = true;
    onSetFullMode?.(true);
    onConsumeInitialMaterial?.();
    void (async () => {
      setCreatingFromMat(true);
      setError(null);
      try {
        const [prefs, listed] = await Promise.all([
          topicsApi.getPreferences().catch(() => null),
          topicsApi.listTopics({ archived: false, limit: 20 }).catch(() => ({ items: [] as TopicSummaryItem[] })),
        ]);
        const targetMat = materials.find((m) => m.id === initialMaterialId);
        const candidates = listed.items.filter(
          (u) => u.source_kind === "material" && u.stage !== "done" && (!targetMat || u.title === targetMat.title)
        );
        for (const c of candidates.slice(0, 3)) {
          try {
            const full = await topicsApi.getTopic(c.id);
            if (full.snapshot.source.material_id === initialMaterialId && full.stage !== "done") {
              handleUnitReady(full);
              return;
            }
          } catch {
            // continue
          }
        }
        const preferredLevel = prefs?.default_level || "B1+";
        const created = await topicsApi.createTopic({
          kind: "material",
          material_id: initialMaterialId,
          level: preferredLevel,
          skill: "compare",
          goal: 4,
        });
        try {
          const prepared = await topicsApi.prepareReading(
            created.id,
            { level: preferredLevel, simplify: false },
            created.revision
          );
          handleUnitReady(prepared);
        } catch (prepErr) {
          if (prepErr instanceof TopicApiError && prepErr.code === "CONSENT_REQUIRED") {
            handleErrorOrConsent(prepErr, async () => {
              const p = await topicsApi.prepareReading(
                created.id,
                { level: preferredLevel, simplify: false },
                created.revision
              );
              handleUnitReady(p);
            });
          }
          if (created.snapshot.reading) handleUnitReady(created);
        }
      } catch (err) {
        handleErrorOrConsent(err);
      } finally {
        setCreatingFromMat(false);
      }
    })();
  }, [initialMaterialId]);

  // Cold refresh recovery (runs BEFORE write effect is unlocked!)
  useEffect(() => {
    if (hydratedRef.current || initialUnitId) return;
    let recovered = false;
    try {
      const raw = window.sessionStorage.getItem("master_v2_active_unit");
      if (raw) {
        const parsed = JSON.parse(raw) as { unitId?: string; view?: TopicStage; focusId?: string | null };
        if (parsed.unitId) {
          recovered = true;
          if (parsed.focusId) setReviewFocusId(parsed.focusId);
          void (async () => {
            const loaded = await loadUnit(parsed.unitId!);
            hydratedRef.current = true;
            if (loaded) {
              if (!fullMode) {
                const resolved = resolveDailyTarget(loaded, parsed.view);
                setView(resolved.view);
                setDailySubTab(resolved.subTab);
              } else {
                const rawTarget = parsed.view || loaded.snapshot.resume?.view || loaded.stage;
                setView(rawTarget === "draft" ? "reading" : rawTarget === "drill" ? "review" : rawTarget);
              }
            }
          })();
        }
      }
    } catch {
      // ignore
    }
    if (!recovered) {
      hydratedRef.current = true;
    }
  }, [initialUnitId]);

  // Persist active unit & view ONLY AFTER initial hydration completes (R10 fix!)
  useEffect(() => {
    if (!hydratedRef.current) return;
    try {
      if (unit && view !== "home") {
        window.sessionStorage.setItem(
          "master_v2_active_unit",
          JSON.stringify({ unitId: unit.id, view, focusId: reviewFocusId })
        );
      } else if (view === "home") {
        window.sessionStorage.removeItem("master_v2_active_unit");
      }
    } catch {
      // ignore
    }
  }, [unit?.id, view, reviewFocusId]);

  // Focus new heading on view transitions (F24)
  useEffect(() => {
    if (loading) return;
    const h1 = document.querySelector<HTMLElement>("main h1[tabindex='-1']");
    if (h1) h1.focus({ preventScroll: true });
  }, [view, loading]);

  const handleErrorOrConsent = (err: unknown, retry?: () => Promise<void> | void) => {
    if (err instanceof TopicApiError && err.code === "CONSENT_REQUIRED") {
      setConsentPrompt({
        scope: err.detail.consent_scope || "llm",
        target: err.detail.consent_target || "外部云服务",
        data: err.detail.consent_data || "当前操作所需文本或音频",
        message: err.message,
        retry,
      });
      return;
    }
    handleApiError(err);
  };

  const handleApproveConsent = async () => {
    const pendingRetry = consentPrompt?.retry;
    const scopeToGrant = consentPrompt?.scope || "llm";
    try {
      await topicsApi.patchConsent({ scopes: [scopeToGrant] });
      setConsentPrompt(null);
      setError(null);
      setConsentTick((t) => t + 1);
      onConsentUpdated?.();
      if (pendingRetry) {
        await pendingRetry();
      } else if (unit) {
        const fresh = await topicsApi.getTopic(unit.id);
        applyServerUnit(fresh);
      }
    } catch (err) {
      handleApiError(err);
    }
  };

  const openUnit = async (unitId: string, preferredView?: TopicStage) => {
    audioFocus.stopPlayback();
    setDoneNotice(null);
    const loaded = await loadUnit(unitId);
    if (loaded) {
      if (!fullMode) {
        const resolved = resolveDailyTarget(loaded, preferredView);
        setView(resolved.view);
        setDailySubTab(resolved.subTab);
      } else {
        const rawV = preferredView || loaded.snapshot.resume?.view || loaded.stage;
        setView(rawV === "draft" ? "reading" : rawV === "drill" ? "review" : rawV);
      }
      window.scrollTo(0, 0);
    }
  };

  const handleUnitReady = (u: TopicUnit) => {
    audioFocus.stopPlayback();
    setDoneNotice(null);
    applyServerUnit(u, true);
    setView(u.stage === "draft" ? "reading" : u.stage);
    void refreshRecent();
    window.scrollTo(0, 0);
  };

  // Daily Mode A: Start a curated daytime article (zero LLM latency!)
  const handleStartCuratedArticle = async (article: DailyCuratedArticle) => {
    if (dailyBusy) return;
    setDailyBusy(true);
    setDoneNotice(null);
    setError(null);
    try {
      const created = await topicsApi.createTopic({
        kind: "topic",
        input: article.title_zh,
        title: article.title_zh,
        curated_article_id: article.article_id,
        daily_entry: "article",
        skill: "narrate",
        goal: 4,
      });
      handleUnitReady(created);
      setView("reading");
    } catch (err) {
      handleErrorOrConsent(err);
    } finally {
      setDailyBusy(false);
    }
  };

  // Daily Mode A -> B: From minimal reading view straight into role-play chat (typing-first at work!)
  const handleDayReadingTalkAboutThis = async () => {
    const cur = unitRef.current;
    if (!cur || dailyBusy) return;
    audioFocus.stopPlayback();
    setDailyChatPreferTyping(true);
    setDailyBusy(true);
    try {
      // Refresh latest revision first so background updates never trigger spurious 409 conflicts
      const latest = await topicsApi.getTopic(cur.id);
      if ((latest.snapshot.chat.turns || []).length > 0) {
        applyServerUnit(latest);
        setView("chat");
        window.scrollTo(0, 0);
        return;
      }
      const packId = latest.snapshot.daily?.pack?.id;
      const openingId = packId ? `pack_${packId}` : "open_article_generic_v1";
      const nextUnit = await topicsApi.createQuestion(
        latest.id,
        null,
        latest.revision,
        `daily-read-to-chat-${latest.id}`,
        "mixed",
        false,
        { openingId, dailyMode: true }
      );
      applyServerUnit(nextUnit);
      setView("chat");
      void refreshRecent();
      window.scrollTo(0, 0);
    } catch (err) {
      handleErrorOrConsent(err);
    } finally {
      setDailyBusy(false);
    }
  };

  // Daily Home tap-to-speak gesture (keeps useVoiceCapture mounted across Home -> Chat!)
  const handleHomeStartSpeakGesture = (target: FrozenSpeakTarget) => {
    setDoneNotice(null);
    setDailyChatPreferTyping(false);
    pendingTargetRef.current = target;
    voicePurposeRef.current = "home_first";
    setActiveVoicePurpose("home_first");
    void dailyVoice.start();
  };

  const handleHomeStopSpeakGesture = (cancel: boolean) => {
    if (cancel) {
      pendingTargetRef.current = null;
      voicePurposeRef.current = null;
      setActiveVoicePurpose(null);
    }
    dailyVoice.stop(cancel);
  };

  const handleHomeStartSpeakWithText = async (target: FrozenSpeakTarget, firstText: string) => {
    if (dailyBusy || !firstText.trim()) return;
    setDailyBusy(true);
    setDailyChatPreferTyping(true);
    setDoneNotice(null);
    setError(null);
    try {
      const readyUnit = await ensureUnitForSpeakTarget(target);
      applyServerUnit(readyUnit, true);
      setDailySubTab("chat");
      setView("chat");

      const allTurns = readyUnit.snapshot.chat.turns || [];
      const lastTurn = allTurns[allTurns.length - 1];
      // P0-02 fix: NEVER send to the FIRST coach turn! Always target the LATEST unanswered coach turn!
      let targetUnit = readyUnit;
      if (lastTurn && lastTurn.role === "learner" && !lastTurn.excluded) {
        // Recover cleanly if previous session left an unanswered learner turn
        targetUnit = await topicsApi.createQuestion(
          readyUnit.id,
          lastTurn.id,
          readyUnit.revision,
          `daily-recover-q-${readyUnit.id}-${lastTurn.id}`,
          "mixed",
          false,
          { dailyMode: true }
        );
        applyServerUnit(targetUnit);
      }
      const latestCoachId =
        [...(targetUnit.snapshot.chat.turns || [])].reverse().find((t) => t.role === "coach")?.id || "";
      const turnRes = await topicsApi.createTurn(
        targetUnit.id,
        { question_id: latestCoachId, text: firstText.trim() },
        targetUnit.revision,
        `daily-first-text-${targetUnit.id}-${Date.now()}`
      );
      const afterTurn = turnRes.unit;
      applyServerUnit(afterTurn);
      const latestLearnerId =
        [...(afterTurn.snapshot.chat.turns || [])].reverse().find((t) => t.role === "learner")?.id || null;

      // Also kick off background micro-polish on this turn just like regular chat!
      if (latestLearnerId) {
        topicsApi.polishTurn(afterTurn.id, latestLearnerId).catch(() => {});
      }

      const nextUnit = await topicsApi.createQuestion(
        afterTurn.id,
        latestLearnerId,
        afterTurn.revision,
        `daily-first-q-${afterTurn.id}-${latestLearnerId || "0"}`,
        "mixed",
        false,
        { dailyMode: true }
      );
      applyServerUnit(nextUnit);
      void refreshRecent();
    } catch (err) {
      handleErrorOrConsent(err);
    } finally {
      setDailyBusy(false);
    }
  };

  const handleDailyStartVoice = (purpose: "chat" | "transfer") => {
    voicePurposeRef.current = purpose;
    setActiveVoicePurpose(purpose);
    void dailyVoice.start();
  };

  const launchDrillQueue = async (
    queue: { source_id: string; variant: DrillVariant; confirmed?: boolean }[],
    returnView: "review" | "reading" = "review"
  ) => {
    if (!unit || queue.length === 0) return;
    audioFocus.stopPlayback();
    const first = queue[0];
    setReviewFocusId(first.source_id);
    const res = await topicsApi.createDrill(
      unit.id,
      {
        source_id: first.source_id,
        variant: first.variant,
        voice: unit.capabilities?.default_voice,
        confirmed: Boolean(first.confirmed),
      },
      unit.revision
    );
    onMaterialCreated(res.material);
    const fresh = await topicsApi.getTopic(unit.id);
    applyServerUnit(fresh);
    onEnterStudioDrill({
      unitId: unit.id,
      unitTitle: unit.title,
      drillId: res.drill_id,
      materialId: res.material.id,
      returnView,
      focusId: first.source_id,
      drillIndex: 0,
      totalDrills: queue.length,
      material: res.material,
      queue,
    });
  };

  const handleDrillChunkExample = async (chunk: ReadingChunk, variant: DrillVariant) => {
    try {
      await launchDrillQueue([{ source_id: chunk.id, variant }], "reading");
    } catch (err) {
      handleErrorOrConsent(err);
    }
  };

  const handleSkipToTransfer = async (cardId?: string) => {
    if (!unit) return;
    try {
      const res = await topicsApi.createTransfer(unit.id, { card_id: cardId }, unit.revision);
      applyServerUnit(res.unit);
      setView("transfer");
      window.scrollTo(0, 0);
    } catch (err) {
      handleErrorOrConsent(err);
    }
  };

  const handleFinishUnit = async (outcome: "read" | "chat" | "practice") => {
    if (!unit) return;
    try {
      const finished = await topicsApi.finishTopic(unit.id, { outcome }, unit.revision);
      applyServerUnit(finished);
      setView("done");
      void refreshRecent();
      window.scrollTo(0, 0);
    } catch (err) {
      handleErrorOrConsent(err);
    }
  };

  const handleContinueNewUnitSameTopic = async () => {
    if (!unit) return;
    try {
      const created = await topicsApi.createTopic({
        kind: unit.snapshot.source.kind || "topic",
        input: "",
        title: unit.title,
        level: unit.snapshot.reading?.level || "B1+",
        skill: unit.skill,
        origin_id: unit.id,
      });
      handleUnitReady(created);
      setView("chat");
    } catch (err) {
      handleErrorOrConsent(err);
    }
  };

  return (
    <div className="space-y-4">
      {/* R06: Explicit External Data Consent Dialog */}
      {consentPrompt && (
        <div role="dialog" aria-modal="true" aria-label="外部服务数据授权确认" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="studio-card w-full max-w-md space-y-4 p-6 shadow-xl">
            <div className="flex items-center gap-2 text-sky-700">
              <ShieldCheck className="h-5 w-5" />
              <h2 className="text-base font-semibold text-slate-900">首次调用外部云服务确认</h2>
            </div>
            <p className="text-xs leading-relaxed text-slate-600">{consentPrompt.message}</p>
            <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
              <div><strong>目标服务：</strong>{consentPrompt.target}</div>
              <div className="mt-1"><strong>发送内容：</strong>{consentPrompt.data}</div>
              <div className="mt-1 text-slate-500">所有录音与学习记录默认保存在本机，你随时可在设置页撤销授权。</div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setConsentPrompt(null)} className="studio-action min-h-[40px]">
                暂不发送（继续离线）
              </button>
              <button
                type="button"
                onClick={handleApproveConsent}
                className="inline-flex min-h-[40px] items-center rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
              >
                同意并继续
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Optimistic concurrency conflict banner (A02) */}
      {conflictUnit && (
        <div role="alert" className="mx-auto flex max-w-[1152px] flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>检测到另一窗口已保存更新版本（v{conflictUnit.revision}），当前未提交草稿已保留，避免覆盖。</span>
          </div>
          <button type="button" onClick={resolveConflictWithLatest} className="studio-action text-sky-700">
            <RefreshCw className="h-3.5 w-3.5" />
            加载最新状态
          </button>
        </div>
      )}

      {error && !conflictUnit && (
        <div role="alert" className="mx-auto flex max-w-[1152px] items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-medium underline">
            关闭
          </button>
        </div>
      )}

      {/* One-sentence finish toast on Daily TodayCard */}
      {doneNotice && !fullMode && view === "home" && (
        <div role="status" className="mx-auto flex max-w-[560px] items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {doneNotice}
          </span>
          <button type="button" onClick={() => setDoneNotice(null)} className="text-emerald-700 underline">
            知道了
          </button>
        </div>
      )}

      {/* Full Mode banner & 6-Step Journey Progress Stepper (ONLY in fullMode!) */}
      {fullMode && (
        <div className="mx-auto flex max-w-[1152px] items-center justify-between gap-2 rounded-xl bg-slate-100/80 px-4 py-2 text-xs text-slate-600">
          <span>当前为「完整专项模式」（支持导入自己的文章、播客切片与 6 步专项训练）</span>
          <button
            type="button"
            onClick={() => {
              audioFocus.stopPlayback();
              onSetFullMode?.(false);
              setView("home");
            }}
            className="font-semibold text-sky-700 hover:underline"
          >
            切回轻量「今天」模式
          </button>
        </div>
      )}

      {fullMode && unit && view !== "home" && (
        <TopicJourneyStepper
          unit={unit}
          currentView={view}
          onSelectStage={(nextStage) => {
            audioFocus.stopPlayback();
            setView(nextStage);
          }}
        />
      )}

      {(loading || creatingFromMat) && (
        <div className="mx-auto flex max-w-md items-center justify-center gap-2 py-16 text-sm text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-sky-600" />
          {creatingFromMat ? "正在把这段 30–60 秒原声整理为今日综合练习（拆双轨骨架 + 脱稿关键词）…" : "正在载入…"}
        </div>
      )}

      {/* ==================== DEFAULT V2.5 DAY-NIGHT DAILY MODE ==================== */}
      {!loading && !creatingFromMat && !fullMode && view === "home" && (
        <TodayCard
          recentUnits={recentUnits}
          openings={openings}
          curatedArticles={curatedArticles}
          isRecording={dailyVoice.recording}
          isRequestingMic={dailyVoice.requesting}
          recordingSeconds={dailyVoice.seconds}
          voiceError={dailyVoice.error}
          busy={dailyBusy}
          onUnitReady={(u) => {
            handleUnitReady(u);
            setView("reading");
          }}
          onOpenArticleUnit={(id) => void openUnit(id, "reading")}
          onOpenEveningUnit={(id) => {
            setReviewFocusId("evening_full");
            void openUnit(id, "review");
          }}
          onStartCuratedArticle={(art) => void handleStartCuratedArticle(art)}
          onResumeUnit={(id, v) => void openUnit(id, v)}
          onStartSpeakGesture={handleHomeStartSpeakGesture}
          onStopSpeakGesture={handleHomeStopSpeakGesture}
          onStartSpeakWithText={(t, txt) => void handleHomeStartSpeakWithText(t, txt)}
          onConsentError={handleErrorOrConsent}
        />
      )}

      {/* ==================== UNIFIED 4-TAB DAILY WORKSPACE HEADER ==================== */}
      {!loading && !creatingFromMat && !fullMode && unit && view !== "home" && (() => {
        const hasReading = Boolean(unit.snapshot.reading);
        const lCount = (unit.snapshot.chat.turns || []).filter((t) => t.role === "learner" && !t.excluded).length;
        const activeTab: "reading" | "chat" | "practice" | "evening" =
          view === "reading" ? "reading" : dailySubTab;

        const goTab = (next: "reading" | "chat" | "practice" | "evening") => {
          audioFocus.stopPlayback();
          if (next === "reading") {
            setView("reading");
          } else if (next === "chat") {
            if ((unit.snapshot.chat.turns || []).length === 0 && hasReading) {
              setDailySubTab("chat");
              void handleDayReadingTalkAboutThis();
            } else {
              setDailySubTab("chat");
              setView("chat");
            }
          } else {
            setDailySubTab(next);
            setView("review");
          }
          window.scrollTo(0, 0);
        };

        return (
          <div className="mx-auto mb-5 flex max-w-[1140px] flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-xs">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  audioFocus.stopPlayback();
                  applyServerUnit(null);
                  setView("home");
                  void refreshRecent();
                }}
                className="hidden min-h-[34px] shrink-0 items-center gap-1 rounded-xl px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-sky-700 sm:inline-flex"
              >
                <ChevronLeft className="h-4 w-4" />
                今天
              </button>
              <span className="hidden max-w-[220px] truncate text-xs font-semibold text-slate-800 md:inline">
                {unit.title}
              </span>
            </div>

            <nav aria-label="本篇学习步骤" className="flex flex-wrap items-center gap-1">
              {hasReading && (
                <button
                  type="button"
                  onClick={() => goTab("reading")}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 ${
                    activeTab === "reading"
                      ? "bg-sky-600 text-white shadow-xs"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span className="sm:hidden">阅读</span>
                  <span className="hidden sm:inline">1. 阅读</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => goTab("chat")}
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 ${
                  activeTab === "chat"
                    ? "bg-sky-600 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span className="sm:hidden">对话</span>
                <span className="hidden sm:inline">{hasReading ? "2. 对话" : "1. 对话"}</span>
                {lCount > 0 && (
                  <span
                    className={`rounded-md px-1.5 py-0 text-[10px] ${
                      activeTab === "chat" ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {lCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                disabled={lCount === 0}
                onClick={() => goTab("practice")}
                title={lCount === 0 ? "先在对话里发至少 1 句话，再做针对性错点巩固" : "基于刚才对话的错点做阶梯巩固"}
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 sm:px-3 ${
                  activeTab === "practice"
                    ? "bg-sky-600 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className="sm:hidden">巩固</span>
                <span className="hidden sm:inline">{hasReading ? "3. 错点巩固" : "2. 错点巩固"}</span>
              </button>
              <button
                type="button"
                disabled={lCount === 0}
                onClick={() => goTab("evening")}
                title={lCount === 0 ? "先聊几句，再把高频搭配串成晚间口语短文" : "把今天练熟的搭配串成 4 句大白话，晚上开口练"}
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 sm:px-3 ${
                  activeTab === "evening"
                    ? "bg-sky-600 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <Moon className="h-3.5 w-3.5" />
                <span className="sm:hidden">晚练</span>
                <span className="hidden sm:inline">{hasReading ? "4. 晚间短文" : "3. 晚间短文"}</span>
              </button>
            </nav>
          </div>
        );
      })()}

      {!loading && !creatingFromMat && !fullMode && unit && view === "reading" && (
        <DayReadingMinimalView
          unit={unit}
          audioFocus={audioFocus}
          hideTopBar={true}
          onUnitUpdated={applyServerUnit}
          onBackToday={() => {
            audioFocus.stopPlayback();
            setView("home");
            void refreshRecent();
          }}
          onTalkAboutThis={() => {
            setDailySubTab("chat");
            void handleDayReadingTalkAboutThis();
          }}
          onOpenFullReading={() => onSetFullMode?.(true)}
          onError={handleErrorOrConsent}
        />
      )}

      {!loading &&
        !creatingFromMat &&
        !fullMode &&
        unit &&
        view !== "home" &&
        view !== "reading" && (
          <DailyChatAndFixView
            unit={unit}
            audioFocus={audioFocus}
            voice={dailyVoice}
            activeVoicePurpose={activeVoicePurpose}
            uploadingDraft={uploadingDailyDraft}
            transcribing={transcribingDailyDraft}
            chatDraftText={chatDraftText}
            setChatDraftText={setChatDraftText}
            transferDraftText={transferDraftText}
            setTransferDraftText={setTransferDraftText}
            initialTypingMode={dailyChatPreferTyping}
            focusCardId={reviewFocusId}
            onFocusCardChange={setReviewFocusId}
            workspaceTab={dailySubTab}
            onChangeWorkspaceTab={(nextTab) => {
              setDailySubTab(nextTab);
              setView(nextTab === "chat" ? "chat" : "review");
            }}
            hideTopBar={true}
            onStartVoice={handleDailyStartVoice}
            onUnitUpdated={applyServerUnit}
            onLeave={() => {
              audioFocus.stopPlayback();
              setView("home");
              void refreshRecent();
            }}
            onFinishDone={(msg) => {
              audioFocus.stopPlayback();
              applyServerUnit(null);
              setDoneNotice(msg);
              setView("home");
              void refreshRecent();
            }}
            onLaunchSingleDrill={async (cardId, variant) => {
              await launchDrillQueue([{ source_id: cardId, variant }], "review");
            }}
            onError={handleErrorOrConsent}
          />
        )}

      {/* ==================== FULL MODE (Own Materials / 6-Step Specialty) ==================== */}
      {!loading && !creatingFromMat && fullMode && view === "home" && (
        <TopicHome
          materials={materials}
          settings={settings}
          recentUnits={recentUnits}
          initialSkill={initialSkill}
          onUnitReady={handleUnitReady}
          onOpenUnit={(id) => void openUnit(id)}
          onGoStudioLinkImport={onGoStudioLinkImport}
          onGoSettings={onGoSettings}
          onGoLibrary={onGoLibrary}
          onConsentError={(err, retry) => handleErrorOrConsent(err, retry)}
        />
      )}

      {!loading && !creatingFromMat && fullMode && unit && view === "reading" && (
        <TopicReadingView
          unit={unit}
          audioFocus={audioFocus}
          onUnitUpdated={applyServerUnit}
          onStartRehearsal={() => {
            audioFocus.stopPlayback();
            setView("rehearsal");
            window.scrollTo(0, 0);
          }}
          onStartChat={() => {
            audioFocus.stopPlayback();
            setChatPreferredMode("mixed");
            setView("chat");
            window.scrollTo(0, 0);
          }}
          onContinueNewUnitSameTopic={() => void handleContinueNewUnitSameTopic()}
          onDrillExample={(ch, v) => void handleDrillChunkExample(ch, v)}
          onFinishReadOnly={() => void handleFinishUnit("read")}
          onBackHome={() => {
            audioFocus.stopPlayback();
            setView("home");
            void refreshRecent();
          }}
          onGoSettings={onGoSettings}
          onError={handleErrorOrConsent}
        />
      )}

      {!loading && !creatingFromMat && fullMode && unit && view === "rehearsal" && (
        <TopicRehearsalView
          unit={unit}
          audioFocus={audioFocus}
          consentTick={consentTick}
          onUnitUpdated={applyServerUnit}
          onBackReading={() => {
            audioFocus.stopPlayback();
            setView("reading");
          }}
          onProceedChat={(prefMode) => {
            audioFocus.stopPlayback();
            setChatPreferredMode(prefMode || "mixed");
            setView("chat");
            window.scrollTo(0, 0);
          }}
          onError={handleErrorOrConsent}
        />
      )}

      {!loading && !creatingFromMat && fullMode && unit && view === "chat" && (
        <TopicChatView
          unit={unit}
          audioFocus={audioFocus}
          initialChatMode={chatPreferredMode}
          onUnitUpdated={applyServerUnit}
          onBackReading={() => {
            audioFocus.stopPlayback();
            setView("reading");
          }}
          onGoReview={() => {
            audioFocus.stopPlayback();
            setView("review");
            window.scrollTo(0, 0);
          }}
          onStartNewUnitFromReading={() => void handleContinueNewUnitSameTopic()}
          onError={handleErrorOrConsent}
        />
      )}

      {!loading && fullMode && unit && (view === "review" || view === "drill") && (
        <TopicReviewView
          unit={unit}
          audioFocus={audioFocus}
          initialFocusId={reviewFocusId}
          onFocusCardChange={(cid) => setReviewFocusId(cid)}
          onUnitUpdated={applyServerUnit}
          onLaunchDrill={(queue) => launchDrillQueue(queue, "review")}
          onSkipToTransfer={(cid) => void handleSkipToTransfer(cid)}
          onFinishHere={() => void handleFinishUnit("chat")}
          onGoSettings={onGoSettings}
          onError={handleErrorOrConsent}
        />
      )}

      {!loading && fullMode && unit && view === "transfer" && (
        <TopicTransferView
          unit={unit}
          audioFocus={audioFocus}
          onUnitUpdated={applyServerUnit}
          onFinishUnit={() => void handleFinishUnit("practice")}
          onBackDrillOrReview={() => {
            audioFocus.stopPlayback();
            setView("review");
          }}
          onError={handleErrorOrConsent}
        />
      )}

      {!loading && fullMode && unit && view === "done" && (
        <TopicSummaryView
          unit={unit}
          audioFocus={audioFocus}
          onUnitUpdated={applyServerUnit}
          onStartNewTopic={() => {
            audioFocus.stopPlayback();
            applyServerUnit(null);
            setView("home");
            void refreshRecent();
          }}
          onContinueNewUnitSameTopic={() => void handleContinueNewUnitSameTopic()}
          onOpenExpressionBank={() => onGoLibrary("expressions")}
          onError={handleErrorOrConsent}
        />
      )}
    </div>
  );
};
