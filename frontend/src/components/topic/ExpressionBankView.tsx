import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  XCircle,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { ExpressionDetail, ExpressionItem } from "../../types/topics";

interface ExpressionBankViewProps {
  onOpenUnit: (unitId: string) => void;
}

const STATE_BADGE: Record<string, { label: string; cls: string }> = {
  saved: { label: "仅收藏", cls: "bg-slate-100 text-slate-600" },
  active: { label: "重点复习中", cls: "bg-sky-50 text-sky-700" },
  paused: { label: "已暂停", cls: "bg-amber-50 text-amber-700" },
  mastered: { label: "已掌握", cls: "bg-emerald-50 text-emerald-700" },
};

export const ExpressionBankView: React.FC<ExpressionBankViewProps> = ({ onOpenUnit }) => {
  const [items, setItems] = useState<ExpressionItem[]>([]);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExpressionDetail | null>(null);
  const [playingAudio, setPlayingAudio] = useState<HTMLAudioElement | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await topicsApi.listExpressions({ q: query, state: stateFilter });
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [stateFilter]);

  useEffect(() => {
    return () => {
      playingAudio?.pause();
    };
  }, [playingAudio]);

  const toggleExpand = async (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      setDetail(null);
      return;
    }
    setExpandedId(id);
    try {
      const d = await topicsApi.getExpression(id);
      setDetail(d);
    } catch {
      setDetail(null);
    }
  };

  const handlePatchState = async (it: ExpressionItem, nextState: "active" | "paused" | "saved") => {
    await topicsApi.patchExpression(it.id, { state: nextState, expected_updated_at: it.updated_at });
    await load();
    if (expandedId === it.id) {
      setDetail(await topicsApi.getExpression(it.id));
    }
  };

  const handleDismiss = async (exprId: string, eventId: string, undo: boolean) => {
    await topicsApi.dismissExpressionEvent(exprId, eventId, { reason: "user_review", undo });
    await load();
    setDetail(await topicsApi.getExpression(exprId));
  };

  const handleDelete = async (it: ExpressionItem) => {
    const preview = await topicsApi.deleteExpression(it.id, true);
    const ok = window.confirm(
      `确定删除表达「${it.pattern}」吗？\n将移除 ${preview.impact.events_count} 条关联事件，但不会删除原有对话与跟读材料。`
    );
    if (!ok) return;
    await topicsApi.deleteExpression(it.id, false);
    if (expandedId === it.id) {
      setExpandedId(null);
      setDetail(null);
    }
    await load();
  };

  const playUrl = (url: string) => {
    playingAudio?.pause();
    const a = new Audio(url);
    setPlayingAudio(a);
    void a.play();
  };

  return (
    <div className="studio-card p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">个人表达库与复用证据</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            至少 3 个后续自然日独立语音用对、且跨不同话题，才自动进入「已掌握」；误判可随时撤销重算。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void load();
            }}
          >
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索表达或释义…"
              className="studio-input px-3 py-1.5 text-xs"
            />
            <button type="submit" className="studio-action">
              <Search className="h-3.5 w-3.5" />
            </button>
          </form>
          <select
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
            className="studio-input px-2.5 py-1.5 text-xs"
          >
            <option value="">全部状态</option>
            <option value="active">重点复习中</option>
            <option value="mastered">已掌握</option>
            <option value="saved">仅收藏</option>
            <option value="paused">已暂停</option>
          </select>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-slate-500">加载表达库中…</p>
      ) : items.length === 0 ? (
        <p className="rounded-xl bg-slate-50 p-4 text-xs text-slate-500">
          暂无表达记录。在「主题学习」阅读文章时点击表达收藏或加入重点复习，就会出现在这里。
        </p>
      ) : (
        <div className="space-y-2.5">
          {items.map((it) => {
            const badge = STATE_BADGE[it.state] || STATE_BADGE.saved;
            const sum = it.evidence_summary;
            const isOpen = expandedId === it.id;
            return (
              <div key={it.id} className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span lang="en" className="text-sm font-semibold text-slate-900">
                        {it.pattern}
                      </span>
                      <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="text-xs text-slate-500">
                        独立复用 {sum.independent_days} / {sum.target_days} 天
                        {sum.needs_cross_topic ? " · 再换个场景试试" : ""}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">{it.meaning_zh}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {it.state === "active" && (
                      <button type="button" onClick={() => handlePatchState(it, "paused")} className="studio-action text-xs">
                        <Pause className="h-3 w-3" />
                        暂停
                      </button>
                    )}
                    {(it.state === "paused" || it.state === "saved") && (
                      <button type="button" onClick={() => handlePatchState(it, "active")} className="studio-action text-xs text-sky-700">
                        <RotateCcw className="h-3 w-3" />
                        {it.state === "paused" ? "恢复复习" : "加入重点"}
                      </button>
                    )}
                    <button type="button" onClick={() => toggleExpand(it.id)} className="studio-action text-xs">
                      {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      证据
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(it)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除表达"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {isOpen && detail && detail.id === it.id && (
                  <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-xs">
                    {detail.events.length === 0 ? (
                      <p className="text-slate-500">暂无关联事件。</p>
                    ) : (
                      detail.events.map((ev) => {
                        const quote = String(ev.payload?.quote || ev.payload?.example || "");
                        const span = String(ev.payload?.span || "");
                        const audioId = ev.payload?.audio_id ? String(ev.payload.audio_id) : null;
                        const isExcluded = ev.verdict === "excluded" || Boolean(ev.invalidated_at);
                        return (
                          <div
                            key={ev.event_id}
                            className={`flex flex-wrap items-start justify-between gap-2 rounded-lg p-2.5 ${
                              isExcluded ? "bg-slate-50 opacity-65" : "bg-slate-50"
                            }`}
                          >
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-slate-700">{ev.local_day}</span>
                                <span className="rounded bg-white px-1.5 py-0.5 text-[10px] ring-1 ring-slate-200">
                                  {ev.kind}
                                  {ev.verdict ? ` · ${ev.verdict}` : ""}
                                </span>
                                {ev.unit_title && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenUnit(ev.unit_id)}
                                    className="text-sky-700 hover:underline"
                                  >
                                    {ev.unit_title} ↗
                                  </button>
                                )}
                              </div>
                              {quote && (
                                <p lang="en" className="text-slate-800">
                                  “{quote}” {span && <code className="ml-1 rounded bg-emerald-50 px-1 text-emerald-800">{span}</code>}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              {audioId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    playUrl(`/api/topics/${encodeURIComponent(ev.unit_id)}/audio/${encodeURIComponent(audioId)}`)
                                  }
                                  className="inline-flex items-center gap-1 text-sky-700 hover:underline"
                                >
                                  <Play className="h-3 w-3" />
                                  回听
                                </button>
                              )}
                              {ev.kind === "use" && (
                                isExcluded ? (
                                  ev.invalidation_reason === "turn_excluded" ? (
                                    <span className="text-[11px] text-slate-400">已随轮次失效</span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleDismiss(it.id, ev.event_id, true)}
                                      className="inline-flex items-center gap-1 text-sky-700 hover:underline"
                                    >
                                      <Undo2 className="h-3 w-3" />
                                      撤销误判
                                    </button>
                                  )
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleDismiss(it.id, ev.event_id, false)}
                                    className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-700"
                                  >
                                    <XCircle className="h-3 w-3" />
                                    标误判
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
