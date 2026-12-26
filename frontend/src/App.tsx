import React, { useCallback, useEffect, useRef, useState } from "react";
import { AudioWaveform, BookOpenText, Library, Settings, SlidersHorizontal } from "lucide-react";
import { api } from "./api";
import { topicsApi } from "./api/topics";
import type { Material, PracticeSession, PublicSettings } from "./types";
import type { TopicDrillContext, TopicSkill, TopicStage } from "./types/topics";
import { TopicPage } from "./pages/TopicPage";
import { StudioPage } from "./pages/StudioPage";
import { LibraryPage, type LibrarySection } from "./pages/LibraryPage";
import { SettingsPage } from "./pages/SettingsPage";

type Page = "topics" | "studio" | "library" | "settings";

export default function App() {
  const [page, setPage] = useState<Page>("topics");
  const [materials, setMaterials] = useState<Material[]>([]);
  const [sessions, setSessions] = useState<PracticeSession[]>([]);
  const [activeSession, setActiveSession] = useState<PracticeSession | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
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
  useEffect(() => {
    topicDrillCtxRef.current = topicDrillContext;
  }, [topicDrillContext]);

  const loadAll = useCallback(async () => {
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
      setActiveSession((prev) => {
        // NEVER let async loadAll overwrite/hijack an active Topic Drill target material (A03)!
        const drillCtx = topicDrillCtxRef.current;
        if (drillCtx) {
          if (prev && prev.material_id === drillCtx.materialId) {
            return sess.find((s) => s.id === prev.id) ?? prev;
          }
          const matching = sess.find((s) => s.material_id === drillCtx.materialId) ?? null;
          return matching;
        }
        if (prev && sess.some((s) => s.id === prev.id)) {
          return sess.find((s) => s.id === prev.id) ?? prev;
        }
        return sess.length > 0 ? sess[0] : null;
      });
    } catch {
      setBackendOk(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleActivateSession = (s: PracticeSession) => {
    setActiveSession(s);
    setSessions((prev) => {
      const exists = prev.some((item) => item.id === s.id);
      return exists ? prev.map((item) => (item.id === s.id ? s : item)) : [s, ...prev];
    });
  };

  // Update cached session metadata (e.g., debounced auto-save or verdict) WITHOUT switching activeSession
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
    if (next === "studio") {
      // Direct click on Studio nav tab opens standalone V1 Studio without topic return bar
      setTopicDrillContext(null);
    }
    setPage(next);
    window.scrollTo(0, 0);
  };

  // Enter existing Studio from a Topic drill with strict isolation against stale activeSession (A03)
  const handleEnterStudioDrill = (ctx: TopicDrillContext) => {
    if (ctx.material) {
      handleMaterialCreated(ctx.material);
    }
    // Clear any unrelated activeSession so material B never hijacks material A!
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
      // F04 fix: surface error clearly instead of silently kicking back to review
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

  const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
    { id: "topics", label: "主题学习", icon: <BookOpenText className="h-3.5 w-3.5" /> },
    { id: "studio", label: "对比工作台", icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
    { id: "library", label: "材料与记录", icon: <Library className="h-3.5 w-3.5" /> },
    { id: "settings", label: "插件设置", icon: <Settings className="h-3.5 w-3.5" /> },
  ];

  const enabled = [
    settings?.configured.azure && "Azure",
    settings?.configured.llm_any && "AI",
    settings?.configured.search_ready && "检索",
  ].filter(Boolean);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-2 px-3 sm:px-6">
          <div className="flex items-center gap-2.5 md:flex-1">
            <div className="grid size-8 place-items-center rounded-[10px] bg-sky-600 text-white">
              <AudioWaveform className="size-5" />
            </div>
            <span className="hidden text-[15px] font-semibold tracking-tight sm:block">English Mimic Studio</span>
          </div>
          <nav aria-label="主导航" className="flex h-full items-stretch gap-1 overflow-x-auto sm:gap-4">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={page === item.id ? "page" : undefined}
                onClick={() => navigate(item.id)}
                className={`inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1.5 pt-0.5 text-xs font-medium transition sm:gap-1.5 sm:px-2 sm:text-[13px] ${
                  page === item.id ? "border-sky-600 text-sky-700" : "border-transparent text-slate-500 hover:text-slate-900"
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </nav>
          <div className="hidden flex-1 justify-end md:flex">
            <button
              type="button"
              onClick={() => navigate("settings")}
              title="查看插件设置"
              className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-sky-700"
            >
              <span
                className={`size-2 rounded-full ${
                  backendOk === false ? "bg-rose-500" : backendOk ? "bg-emerald-500" : "bg-slate-400"
                }`}
              />
              {backendOk === false ? "后端离线" : backendOk ? "本地引擎在线" : "连接中"}
              {backendOk && enabled.length > 0 && (
                <span className="hidden border-l border-slate-200 pl-2 lg:inline">{enabled.join(" · ")} 已配置</span>
              )}
            </button>
          </div>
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
            initialUnitId={topicNavTarget?.unitId}
            initialView={topicNavTarget?.view}
            initialFocusId={topicNavTarget?.focusId}
            initialSkill={topicInitialSkill}
            initialMaterialId={topicInitialMaterialId}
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

        {page === "studio" && (
          <StudioPage
            loading={loading}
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
              // F23 fix: if session is older than latest 50, fetch via api.getSession(sid)!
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
            onOpenTopic={(unitId) => {
              setTopicNavTarget({ unitId });
              navigate("topics");
            }}
            onStartTopicWithSkill={(sk) => {
              // F23 fix: pass chosen skill from Weekly Report into TopicHome!
              setTopicInitialSkill(sk);
              setTopicNavTarget(null);
              navigate("topics");
            }}
          />
        )}

        {page === "settings" && <SettingsPage settings={settings} onUpdated={setSettings} />}
      </main>
    </div>
  );
}
