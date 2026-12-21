import React, { useEffect, useState } from "react";
import { Trash2, Clock, FolderOpen, AlertCircle, Play } from "lucide-react";
import { api } from "../api";
import type { Material, MistakeStat, PracticeSession } from "../types";

interface LibraryPageProps {
  materials: Material[];
  sessions: PracticeSession[];
  onRefresh: () => void;
  onOpenSession: (s: PracticeSession) => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  materials,
  sessions,
  onRefresh,
  onOpenSession,
}) => {
  const [mistakes, setMistakes] = useState<MistakeStat[]>([]);

  useEffect(() => {
    api.listMistakes().then(setMistakes).catch(() => {});
  }, [sessions.length]);

  const handleDelete = async (id: number, title: string) => {
    if (!window.confirm(`确定删除参考材料「${title}」及其全部练习记录吗？`)) return;
    await api.deleteMaterial(id);
    onRefresh();
  };

  return (
    <div className="space-y-5">
      {/* Frequent Mistakes */}
      <div className="studio-card p-5">
        <div className="mb-3 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-slate-100">高频薄弱点汇总（自动聚合最近练习）</h2>
        </div>
        {mistakes.length === 0 ? (
          <p className="text-xs text-slate-400">完成几次双轨对比后，系统会自动在这里统计你的高频错题与韵律弱项。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {mistakes.map((m) => (
              <div
                key={m.label}
                title={m.sample_detail}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-1.5 text-xs"
              >
                <span className={m.source === "azure" ? "text-violet-300" : "text-cyan-300"}>{m.label}</span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                  ×{m.count}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Materials */}
      <div className="studio-card p-5">
        <div className="mb-3 flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-slate-100">参考材料库 ({materials.length})</h2>
        </div>
        {materials.length === 0 ? (
          <p className="text-xs text-slate-400">还没有参考材料，去「对比工作台」导入你的第一段音频吧。</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {materials.map((m) => (
              <div key={m.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-100">{m.title}</div>
                    <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-400">
                      <span className="font-mono">{m.duration.toFixed(1)}s</span>
                      <span>练习 {m.session_count ?? 0} 次</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(m.id, m.title)}
                    className="rounded p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-400"
                    title="删除材料"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {m.transcript && (
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-400">{m.transcript}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Practice Sessions */}
      <div className="studio-card p-5">
        <div className="mb-3 flex items-center gap-2">
          <Clock className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">历史练习记录 ({sessions.length})</h2>
        </div>
        {sessions.length === 0 ? (
          <p className="text-xs text-slate-400">暂无练习记录。</p>
        ) : (
          <div className="space-y-2.5">
            {sessions.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-100">{s.material_title}</span>
                    {s.azure?.enabled && (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
                        Azure {s.azure.accuracy_score ?? "-"}
                      </span>
                    )}
                    <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                      DTW 相关 {s.prosody.summary.pitch_correlation?.toFixed(2) ?? "—"}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {s.created_at.replace("T", " ").slice(0, 19)} · Top {s.top_issues.length} 问题 ·{" "}
                    {s.feedback_md.trim() ? "已含点评" : "待补充点评"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenSession(s)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition hover:bg-cyan-500/20"
                >
                  <Play className="h-3.5 w-3.5" />
                  在工作台打开
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
