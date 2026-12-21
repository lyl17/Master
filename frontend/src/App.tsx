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
      if (sess.length > 0 && !activeSession) {
        setActiveSession(sess[0]);
      }
    } catch {
      setBackendOk(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSessionChange = (s: PracticeSession) => {
    setActiveSession(s);
    setSessions((prev) => {
      const exists = prev.some((item) => item.id === s.id);
      return exists ? prev.map((item) => (item.id === s.id ? s : item)) : [s, ...prev];
    });
  };

  const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
    { id: "studio", label: "对比工作台", icon: <SlidersHorizontal className="h-4 w-4" /> },
    { id: "library", label: "材料与记录", icon: <Library className="h-4 w-4" /> },
    { id: "settings", label: "插件设置", icon: <Settings className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100">
      {/* Studio Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#0B0F17]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/25 to-teal-500/20 text-cyan-300 ring-1 ring-cyan-500/30">
              <AudioWaveform className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight text-slate-100">English Mimic Studio</div>
              <div className="text-[11px] text-slate-400">个人英语模仿与纠音工作台</div>
            </div>
          </div>

          <nav className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/70 p-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setPage(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  page === item.id
                    ? "bg-slate-800 text-cyan-300 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {item.icon}
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="hidden items-center gap-2 md:flex">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                backendOk === false
                  ? "bg-rose-500/15 text-rose-300"
                  : backendOk
                  ? "bg-emerald-500/10 text-emerald-300"
                  : "bg-slate-800 text-slate-400"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backendOk === false ? "bg-rose-400" : backendOk ? "bg-emerald-400" : "bg-slate-400"
                }`}
              />
              {backendOk === false ? "后端未连接" : backendOk ? "本地引擎在线" : "连接中"}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {backendOk === false && (
          <div className="mb-5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            无法连接到 FastAPI 后端（http://127.0.0.1:8000）。请先启动后端服务：
            <code className="ml-2 rounded bg-slate-950/70 px-2 py-0.5 text-cyan-300">
              .venv/bin/uvicorn backend.main:app --reload
            </code>
          </div>
        )}

        {page === "studio" && (
          <StudioPage
            materials={materials}
            activeSession={activeSession}
            settings={settings}
            onSessionChange={handleSessionChange}
            onMaterialCreated={(m) => setMaterials((prev) => [m, ...prev])}
            onGoSettings={() => setPage("settings")}
          />
        )}

        {page === "library" && (
          <LibraryPage
            materials={materials}
            sessions={sessions}
            onRefresh={loadAll}
            onOpenSession={(s) => {
              setActiveSession(s);
              setPage("studio");
            }}
          />
        )}

        {page === "settings" && <SettingsPage settings={settings} onUpdated={setSettings} />}
      </main>
    </div>
  );
}
