import React, { useCallback, useEffect, useState } from "react";
import { AudioWaveform, Library, Settings, SlidersHorizontal } from "lucide-react";
import { api } from "./api";
import type { Material, PracticeSession, PublicSettings } from "./types";
import { StudioPage } from "./pages/StudioPage";
import { LibraryPage } from "./pages/LibraryPage";
import { SettingsPage } from "./pages/SettingsPage";

type Page = "studio" | "library" | "settings";

export default function App() {
  const [page, setPage] = useState<Page>("studio");
  const [materials, setMaterials] = useState<Material[]>([]);
  const [sessions, setSessions] = useState<PracticeSession[]>([]);
  const [activeSession, setActiveSession] = useState<PracticeSession | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [backendOk, setBackendOk] = useState<boolean | null>(null);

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

  const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
    { id: "studio", label: "对比工作台", icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
    { id: "library", label: "材料与记录", icon: <Library className="h-3.5 w-3.5" /> },
    { id: "settings", label: "插件设置", icon: <Settings className="h-3.5 w-3.5" /> },
  ];

  const enabled = [settings?.configured.azure && "Azure", settings?.configured.llm_any && "AI"].filter(Boolean);
  const navigate = (next: Page) => {
    setPage(next);
    window.scrollTo(0, 0);
  };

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
          <nav aria-label="主导航" className="flex h-full items-stretch gap-1 sm:gap-4">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={page === item.id ? "page" : undefined}
                onClick={() => navigate(item.id)}
                className={`inline-flex items-center justify-center gap-1.5 border-b-2 px-2 pt-0.5 text-xs font-medium transition sm:text-[13px] ${
                  page === item.id ? "border-sky-600 text-sky-700" : "border-transparent text-slate-500 hover:text-slate-900"
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </nav>
          <div className="hidden flex-1 justify-end md:flex">
            <button type="button" onClick={() => navigate("settings")}
              title="查看插件设置" className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-sky-700">
              <span className={`size-2 rounded-full ${
                backendOk === false ? "bg-rose-500" : backendOk ? "bg-emerald-500" : "bg-slate-400"
              }`} />
              {backendOk === false ? "后端离线" : backendOk ? "本地引擎在线" : "连接中"}
              {backendOk && enabled.length > 0 && <span className="hidden border-l border-slate-200 pl-2 lg:inline">{enabled.join(" · ")} 已配置</span>}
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

        {page === "studio" && (
          <StudioPage
            loading={loading}
            materials={materials}
            activeSession={activeSession}
            settings={settings}
            onActivateSession={handleActivateSession}
            onUpdateSessionCache={handleUpdateSessionCache}
            onClearActiveSession={() => setActiveSession(null)}
            onMaterialCreated={(m) => setMaterials((prev) => [m, ...prev])}
            onGoSettings={() => navigate("settings")}
          />
        )}

        {page === "library" && (
          <LibraryPage
            materials={materials}
            sessions={sessions}
            onRefresh={loadAll}
            onOpenSession={(s) => {
              setActiveSession(s);
              navigate("studio");
            }}
          />
        )}

        {page === "settings" && <SettingsPage settings={settings} onUpdated={setSettings} />}
      </main>
    </div>
  );
}
