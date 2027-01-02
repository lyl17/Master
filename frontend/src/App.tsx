import React, { useCallback, useEffect, useRef, useState } from "react";
import { AudioWaveform, BookOpenText, FolderPlus, Headphones, Library, MoreHorizontal, Settings, SlidersHorizontal } from "lucide-react";
import { api } from "./api";
import { topicsApi } from "./api/topics";
import type { Material, PracticeSession, PublicSettings } from "./types";
import type { TopicDrillContext, TopicSkill, TopicStage } from "./types/topics";
import { TopicPage } from "./pages/TopicPage";
import { StudioPage } from "./pages/StudioPage";
import { LibraryPage, type LibrarySection } from "./pages/LibraryPage";
import { SettingsPage } from "./pages/SettingsPage";
import { EpubReaderPage } from "./pages/EpubReaderPage";

type Page = "topics" | "epub" | "studio" | "library" | "settings";

export default function App() {
  const [page, setPage] = useState<Page>("topics");
  const [topicFullMode, setTopicFullMode] = useState(false);
  const [homeResetTick, setHomeResetTick] = useState(0);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const [materials, setMaterials] = useState<Material[]>([]);
  const [sessions, setSessions] = useState<PracticeSession[]>([]);
  const [activeSession, setActiveSession] = useState<PracticeSession | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [v1Loaded, setV1Loaded] = useState(false);
  const [loadingV1, setLoadingV1] = useState(false);
  const [backendOk, setBackendOk] = useState<boolean | null>(null);

  // Explicit Master V2 navigation contexts (prevent global activeSession hijacking!)
  const [topicDrillContext, setTopicDrillContext] = useState<TopicDrillContext | null>(null);
  const [topicNavTarget, setTopicNavTarget] = useState<{
    unitId: string;
    view?: TopicStage;
    focusId?: string | null;
  } | null>(null);
  const [topicInitialSkill, setTopicInitialSkill] = useState<TopicSkill | null>(null);
  const [topicInitialMaterialId, setTopicInitialMaterialId] = useState<number | null>(null);
  const [libraryInitialSection, setLibraryInitialSection] = useState<LibrarySection | undefined>(undefined);
  const [libraryExpressionSubTab, setLibraryExpressionSubTab] = useState<"expressions" | "weaknesses">("expressions");
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const topicDrillCtxRef = useRef<TopicDrillContext | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    topicDrillCtxRef.current = topicDrillContext;
  }, [topicDrillContext]);

  // Close "⋯" dropdown on outside click or Escape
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
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreMenuOpen]);

  // Lightweight boot: check backend & settings only so "今天" paints immediately without loading V1 assets
  useEffect(() => {
    api
      .getSettings()
      .then((cfg) => {
        setBackendOk(true);
        setSettings(cfg);
      })
      .catch(() => {
        setBackendOk(false);
      });
  }, []);

  const loadAll = useCallback(async () => {
    setLoadingV1(true);
    try {
      const [mats, sess, cfg] = await Promise.all([
        api.listMaterials(),
        api.listSessions(),
        api.getSettings(),
      ]);
      setBackendOk(true);
      setMaterials(mats);
      setSessions(sess);
      setSettings(cfg);
      setV1Loaded(true);
      setActiveSession((prev) => {
        // NEVER let async loadAll overwrite/hijack an active Topic Drill target material (A03)!
        const drillCtx = topicDrillCtxRef.current;
        if (drillCtx) {
          if (prev && prev.material_id === drillCtx.materialId) {
            return sess.find((s) => s.id === prev.id) ?? prev;
          }
          return sess.find((s) => s.material_id === drillCtx.materialId) ?? null;
        }
        if (prev && sess.some((s) => s.id === prev.id)) {
          return sess.find((s) => s.id === prev.id) ?? prev;
        }
        return sess.length > 0 ? sess[0] : null;
      });
    } catch {
      setBackendOk(false);
    } finally {
      setLoadingV1(false);
    }
  }, []);

  // Lazy-load V1 materials/sessions only when user enters Studio, Library, or Full Mode
  useEffect(() => {
    if (!v1Loaded && (page === "studio" || page === "library" || (page === "topics" && topicFullMode))) {
      void loadAll();
    }
  }, [page, topicFullMode, v1Loaded, loadAll]);

  const handleActivateSession = (s: PracticeSession) => {
    setActiveSession(s);
    setSessions((prev) => {
      const exists = prev.some((item) => item.id === s.id);
      return exists ? prev.map((item) => (item.id === s.id ? s : item)) : [s, ...prev];
    });
  };

  const handleUpdateSessionCache = (s: PracticeSession) => {
    setSessions((prev) => {
      const exists = prev.some((item) => item.id === s.id);
      return exists ? prev.map((item) => (item.id === s.id ? s : item)) : [s, ...prev];
    });
    setActiveSession((cur) => (cur && cur.id === s.id ? s : cur));
  };

  const handleMaterialCreated = (m: Material) => {
    setMaterials((prev) => {
      const exists = prev.some((item) => item.id === m.id);
      return exists ? prev.map((item) => (item.id === m.id ? m : item)) : [m, ...prev];
    });
  };

  const navigate = (next: Page) => {
    setMoreMenuOpen(false);
    if (next === "studio") {
      setTopicDrillContext(null);
    }
    setPage(next);
    window.scrollTo(0, 0);
  };

  const handleGoToday = () => {
    setMoreMenuOpen(false);
    setTopicDrillContext(null);
    setTopicFullMode(false);
    setPage("topics");
    setHomeResetTick((t) => t + 1);
    window.scrollTo(0, 0);
  };

  const handleEnterStudioDrill = (ctx: TopicDrillContext) => {
    if (ctx.material) {
      handleMaterialCreated(ctx.material);
    }
    const existingForDrill = sessions.find((s) => s.material_id === ctx.materialId) ?? null;
    setActiveSession(existingForDrill);
    setTopicDrillContext(ctx);
    setPage("studio");
    window.scrollTo(0, 0);
  };

  const handleReturnToTopic = (viewOverride?: TopicStage) => {
    if (!topicDrillContext) {
      setPage("topics");
      return;
    }
    setTopicNavTarget({
      unitId: topicDrillContext.unitId,
      view: viewOverride || topicDrillContext.returnView,
      focusId: topicDrillContext.focusId,
    });
    setTopicDrillContext(null);
    setPage("topics");
    window.scrollTo(0, 0);
  };

  const handleNextTopicDrill = async () => {
    if (!topicDrillContext?.queue) return;
    const nextIdx = topicDrillContext.drillIndex + 1;
    const nextItem = topicDrillContext.queue[nextIdx];
    if (!nextItem) {
      handleReturnToTopic("review");
      return;
    }
    try {
      const unit = await topicsApi.getTopic(topicDrillContext.unitId);
      const res = await topicsApi.createDrill(
        unit.id,
        {
          source_id: nextItem.source_id,
          variant: nextItem.variant,
          voice: unit.capabilities?.default_voice,
          confirmed: Boolean(nextItem.confirmed),
        },
        unit.revision
      );
      handleEnterStudioDrill({
        ...topicDrillContext,
        drillId: res.drill_id,
        materialId: res.material.id,
        material: res.material,
        focusId: nextItem.source_id,
        drillIndex: nextIdx,
      });
    } catch (err) {
      setNavNotice(err instanceof Error ? err.message : "下一句合成失败，请稍后重试。");
      window.setTimeout(() => setNavNotice(null), 4000);
    }
  };

  const handleGoTopicTransfer = async () => {
    if (!topicDrillContext) return;
    try {
      const unit = await topicsApi.getTopic(topicDrillContext.unitId);
      await topicsApi.createTransfer(unit.id, { drill_id: topicDrillContext.drillId }, unit.revision);
      handleReturnToTopic("transfer");
    } catch (err) {
      setNavNotice(err instanceof Error ? err.message : "生成换题失败，请重试。");
      window.setTimeout(() => setNavNotice(null), 4000);
    }
  };

  const isMoreActive = page === "studio" || page === "settings" || (page === "topics" && topicFullMode);

  return (
    <div className="min-h-screen">
      {/* V2.5 streamlined top nav: 今天 | 听读 | 记录 | ⋯ */}
      <header className="sticky top-0 z-30 border-b border-[#e5e8ee] bg-white/95 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-2 px-4 sm:px-6">
          <button
            type="button"
            onClick={handleGoToday}
            className="flex items-center gap-2.5 text-left"
          >
            <div className="grid size-8 place-items-center rounded-[10px] bg-[#1d5fd1] text-white">
              <AudioWaveform className="size-5" />
            </div>
            <span className="text-[15px] font-semibold tracking-tight text-[#142037]">Master</span>
          </button>

          <nav aria-label="主导航" className="flex h-full items-center gap-1 sm:gap-3">
            <button
              type="button"
              aria-current={page === "topics" && !topicFullMode ? "page" : undefined}
              onClick={handleGoToday}
              className={`inline-flex h-full items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition ${
                page === "topics" && !topicFullMode
                  ? "border-[#1d5fd1] text-[#174eb0]"
                  : "border-transparent text-slate-500 hover:text-[#142037]"
              }`}
            >
              <BookOpenText className="h-4 w-4" />
              今天
            </button>

            <button
              type="button"
              aria-current={page === "epub" ? "page" : undefined}
              onClick={() => navigate("epub")}
              className={`inline-flex h-full items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition ${
                page === "epub"
                  ? "border-[#1d5fd1] text-[#174eb0]"
                  : "border-transparent text-slate-500 hover:text-[#142037]"
              }`}
            >
              <Headphones className="h-4 w-4" />
              听读
            </button>

            <button
              type="button"
              aria-current={page === "library" ? "page" : undefined}
              onClick={() => navigate("library")}
              className={`inline-flex h-full items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition ${
                page === "library"
                  ? "border-[#1d5fd1] text-[#174eb0]"
                  : "border-transparent text-slate-500 hover:text-[#142037]"
              }`}
            >
              <Library className="h-4 w-4" />
              记录
            </button>

            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                aria-label="更多功能"
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  isMoreActive
                    ? "bg-[#eaf2ff] text-[#174eb0]"
                    : "text-slate-500 hover:bg-slate-100 hover:text-[#142037]"
                }`}
              >
                <MoreHorizontal className="h-5 w-5" />
              </button>

              {moreMenuOpen && (
                <div className="absolute right-0 top-11 z-40 w-60 rounded-2xl border border-[#e5e8ee] bg-white p-1.5 shadow-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setTopicDrillContext(null);
                      setTopicFullMode(true);
                      setPage("topics");
                      window.scrollTo(0, 0);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium transition ${
                      page === "topics" && topicFullMode
                        ? "bg-[#eaf2ff] text-[#174eb0]"
                        : "text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <FolderPlus className="h-4 w-4 text-[#1d5fd1]" />
                    <div>
                      <div>用自己的材料 / 完整练习</div>
                      <div className="text-[12px] font-normal text-slate-500">粘贴文章、播客或专项训练</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate("studio")}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium transition ${
                      page === "studio" ? "bg-[#eaf2ff] text-[#174eb0]" : "text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <SlidersHorizontal className="h-4 w-4 text-slate-600" />
                    <div>
                      <div>美音精修工作台</div>
                      <div className="text-[12px] font-normal text-slate-500">双轨对比、唇舌指导与切片</div>
                    </div>
                  </button>

                  <div className="my-1 border-t border-[#e5e8ee]" />

                  <button
                    type="button"
                    onClick={() => navigate("settings")}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium transition ${
                      page === "settings" ? "bg-[#eaf2ff] text-[#174eb0]" : "text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <Settings className="h-4 w-4 text-slate-600" />
                    <div>设置与隐私</div>
                  </button>
                </div>
              )}
            </div>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-[1360px] px-3 py-4 sm:px-6 sm:py-5">
        {backendOk === false && (
          <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            无法连接到 FastAPI 后端（http://127.0.0.1:8000）。请在终端运行：
            <code className="ml-2 rounded bg-white px-2 py-0.5 font-mono text-rose-800 ring-1 ring-rose-200">
              ./start.sh
            </code>
          </div>
        )}

        {navNotice && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
            {navNotice}
          </div>
        )}

        {page === "topics" && (
          <TopicPage
            materials={materials}
            settings={settings}
            fullMode={topicFullMode}
            homeResetTick={homeResetTick}
            initialUnitId={topicNavTarget?.unitId}
            initialView={topicNavTarget?.view}
            initialFocusId={topicNavTarget?.focusId}
            initialSkill={topicInitialSkill}
            initialMaterialId={topicInitialMaterialId}
            onSetFullMode={setTopicFullMode}
            onConsumeInitialTarget={() => setTopicNavTarget(null)}
            onConsumeInitialMaterial={() => setTopicInitialMaterialId(null)}
            onEnterStudioDrill={handleEnterStudioDrill}
            onMaterialCreated={handleMaterialCreated}
            onGoStudioLinkImport={() => navigate("studio")}
            onGoSettings={() => navigate("settings")}
            onConsentUpdated={() => {
              api.getSettings().then(setSettings).catch(() => {});
            }}
            onGoLibrary={(tab, subTab) => {
              setLibraryInitialSection(tab || "topics");
              setLibraryExpressionSubTab(subTab || "expressions");
              navigate("library");
            }}
          />
        )}

        {page === "epub" && <EpubReaderPage />}

        {page === "studio" && (
          <StudioPage
            loading={loadingV1 && !v1Loaded}
            materials={materials}
            activeSession={activeSession}
            settings={settings}
            topicDrillContext={topicDrillContext}
            onReturnToTopic={() => handleReturnToTopic()}
            onExitTopicDrill={() => setTopicDrillContext(null)}
            onNextTopicDrill={() => void handleNextTopicDrill()}
            onGoTopicTransfer={() => void handleGoTopicTransfer()}
            onStartDailyPackFromMaterial={(mat) => {
              setTopicDrillContext(null);
              setTopicNavTarget(null);
              setTopicFullMode(true);
              setTopicInitialMaterialId(mat.id);
              navigate("topics");
            }}
            onActivateSession={handleActivateSession}
            onUpdateSessionCache={handleUpdateSessionCache}
            onClearActiveSession={() => setActiveSession(null)}
            onMaterialCreated={handleMaterialCreated}
            onGoSettings={() => navigate("settings")}
          />
        )}

        {page === "library" && (
          <LibraryPage
            materials={materials}
            sessions={sessions}
            initialSection={libraryInitialSection}
            initialExpressionSubTab={libraryExpressionSubTab}
            onRefresh={loadAll}
            onOpenSession={(s) => {
              setTopicDrillContext(null);
              setActiveSession(s);
              navigate("studio");
            }}
            onOpenSessionById={async (sid) => {
              let found = sessions.find((s) => s.id === sid) || null;
              if (!found) {
                try {
                  found = await api.getSession(sid);
                } catch {
                  setNavNotice("未找到该历史录音记录（可能已被删除）。");
                  window.setTimeout(() => setNavNotice(null), 3500);
                  return;
                }
              }
              setTopicDrillContext(null);
              setActiveSession(found);
              navigate("studio");
            }}
            onOpenTopic={(unitId, preferredView) => {
              setTopicNavTarget({ unitId, view: preferredView });
              navigate("topics");
            }}
            onStartTopicWithSkill={(sk) => {
              setTopicInitialSkill(sk);
              setTopicNavTarget(null);
              setTopicFullMode(true);
              navigate("topics");
            }}
          />
        )}

        {page === "settings" && <SettingsPage settings={settings} onUpdated={setSettings} />}
      </main>
    </div>
  );
}
