import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { TopicApiError, topicsApi } from "../api/topics";
import { useAudioFocus } from "../hooks/useAudioFocus";
import { useTopicUnit } from "../hooks/useTopicUnit";
import type { Material, PublicSettings } from "../types";
import type {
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

interface TopicPageProps {
  materials: Material[];
  settings: PublicSettings | null;
  initialUnitId?: string | null;
  initialView?: TopicStage | null;
  initialFocusId?: string | null;
  initialSkill?: TopicSkill | null;
  initialMaterialId?: number | null;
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
  initialUnitId,
  initialView,
  initialFocusId,
  initialSkill,
  initialMaterialId,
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
  const [view, setView] = useState<"home" | TopicStage>("home");
  const [reviewFocusId, setReviewFocusId] = useState<string | null>(initialFocusId || null);
  const [chatPreferredMode, setChatPreferredMode] = useState<"mixed" | "answer" | "ask">("mixed");
  const [creatingFromMat, setCreatingFromMat] = useState(false);
  const [consentTick, setConsentTick] = useState(0);
  const [consentPrompt, setConsentPrompt] = useState<{
    scope: string;
    target: string;
    data: string;
    message: string;
    retry?: () => Promise<void> | void;
  } | null>(null);

  // R10 fix: hydrate from sessionStorage BEFORE enabling sessionStorage writes!
  const hydratedRef = useRef(false);

  const refreshRecent = async () => {
    try {
      const res = await topicsApi.listTopics({ archived: false, limit: 12 });
      setRecentUnits(res.items);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshRecent();
  }, []);

  // Explicit navigation target (e.g., returning from Studio drill with focusId or clicking from Library)
  useEffect(() => {
    if (!initialUnitId) return;
    hydratedRef.current = true;
    if (initialFocusId) setReviewFocusId(initialFocusId);
    void (async () => {
      const loaded = await loadUnit(initialUnitId);
      if (loaded) {
        const nextView = initialView || loaded.snapshot.resume?.view || loaded.stage;
        setView(nextView === "draft" ? "reading" : nextView);
      }
      onConsumeInitialTarget?.();
    })();
  }, [initialUnitId, initialView, initialFocusId]);

  // Explicit V1 Material -> One-click 25-min Daily Integrated Pack (V2.4 P0)
  // Reuses an existing unfinished unit for the same material_id and respects user default_level & 4-turn goal.
  useEffect(() => {
    if (!initialMaterialId) return;
    hydratedRef.current = true;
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
              const target = parsed.view || loaded.snapshot.resume?.view || loaded.stage;
              setView(target === "draft" ? "reading" : target === "drill" ? "review" : target);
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
    const loaded = await loadUnit(unitId);
    if (loaded) {
      const v = preferredView || loaded.snapshot.resume?.view || loaded.stage;
      setView(v === "draft" ? "reading" : v === "drill" ? "review" : v);
      window.scrollTo(0, 0);
    }
  };

  const handleUnitReady = (u: TopicUnit) => {
    audioFocus.stopPlayback();
    applyServerUnit(u);
    setView(u.stage === "draft" ? "reading" : u.stage);
    void refreshRecent();
    window.scrollTo(0, 0);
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

  // F03 fix: pass origin_id cleanly with empty input so backend clones source + current reading verbatim!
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

      {/* Visual 6-Step Journey Progress Stepper */}
      {unit && view !== "home" && (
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
          {creatingFromMat ? "正在把这段 30–60 秒原声整理为今日综合练习（拆双轨骨架 + 脱稿关键词）…" : "正在载入主题单元…"}
        </div>
      )}

      {!loading && !creatingFromMat && view === "home" && (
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

      {!loading && !creatingFromMat && unit && view === "reading" && (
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

      {!loading && !creatingFromMat && unit && view === "rehearsal" && (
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

      {!loading && !creatingFromMat && unit && view === "chat" && (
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

      {!loading && unit && (view === "review" || view === "drill") && (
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

      {!loading && unit && view === "transfer" && (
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

      {!loading && unit && view === "done" && (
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
