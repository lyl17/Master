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
      setActiveSession((prev) => {
        if (prev && sess.some((s) => s.id === prev.id)) {
          return sess.find((s) => s.id === prev.id) ?? prev;
        }
        return sess.length > 0 ? sess[0] : null;
      });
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
    { id: "studio", label: "对比工作台", icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
    { id: "library", label: "材料与记录", icon: <Library className="h-3.5 w-3.5" /> },
    { id: "settings", label: "插件设置", icon: <Settings className="h-3.5 w-3.5" /> },
  ];

  const azureOn = settings?.configured.azure;
  const llmOn = settings?.configured.llm_any;

  return (
    <div className="min-h-screen text-slate-100">
      {/* Minimal Studio Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#080B11]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1340px] items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400/20 to-teal-500/15 text-cyan-300 ring-1 ring-cyan-400/30">
              <AudioWaveform className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <div className="text-[13px] font-semibold tracking-tight text-slate-100">English Mimic Studio</div>
              <div className="text-[10px] text-slate-500">双轨模仿与纠音工作台</div>
            </div>
          </div>

          <nav className="flex items-center gap-0.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setPage(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  page === item.id
                    ? "bg-white/[0.1] text-white shadow-sm"
                    : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
                }`}
              >
                {item.icon}
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="hidden items-center gap-2 md:flex">
            {azureOn && (
              <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/25 bg-violet-500/10 px-2.5 py-0.5 text-[10px] font-medium text-violet-300">
                Azure
              </span>
            )}
            {llmOn && (
              <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2.5 py-0.5 text-[10px] font-medium text-cyan-300">
                AI API
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${
                backendOk === false
                  ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                  : backendOk
                  ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
                  : "border-white/10 bg-white/5 text-slate-400"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backendOk === false ? "bg-rose-400" : backendOk ? "bg-emerald-400" : "bg-slate-400"
                }`}
              />
              {backendOk === false ? "后端离线" : backendOk ? "本地引擎在线" : "连接中"}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1340px] px-4 py-5 sm:px-6">
        {backendOk === false && (
          <div className="mb-5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            无法连接到 FastAPI 后端（http://127.0.0.1:8000）。请在终端运行：
            <code className="ml-2 rounded bg-black/40 px-2 py-0.5 text-cyan-300">./start.sh</code>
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
