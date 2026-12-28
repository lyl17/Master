import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Undo2,
  XCircle,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import {
  WEAKNESS_CATEGORY_LABELS,
  type ExpressionDetail,
  type ExpressionItem,
  type WeaknessPatternItem,
} from "../../types/topics";

interface ExpressionBankViewProps {
  initialSubTab?: "expressions" | "weaknesses";
  onOpenUnit: (unitId: string) => void;
}

const STATE_BADGE: Record<string, { label: string; cls: string }> = {
  saved: { label: "仅收藏", cls: "bg-slate-100 text-slate-600" },
  active: { label: "重点复习中", cls: "bg-sky-50 text-sky-700" },
  paused: { label: "已暂停", cls: "bg-amber-50 text-amber-700" },
  mastered: { label: "已掌握", cls: "bg-emerald-50 text-emerald-700" },
};

export const ExpressionBankView: React.FC<ExpressionBankViewProps> = ({ initialSubTab, onOpenUnit }) => {
  const [subTab, setSubTab] = useState<"expressions" | "weaknesses">(initialSubTab || "expressions");
  const [items, setItems] = useState<ExpressionItem[]>([]);
  const [weaknesses, setWeaknesses] = useState<WeaknessPatternItem[]>([]);
  const [wkCounts, setWkCounts] = useState({ active: 0, due: 0, stabilized: 0 });
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExpressionDetail | null>(null);
  const [playingAudio, setPlayingAudio] = useState<HTMLAudioElement | null>(null);

  // Upgrade #5: Blind test state on due/active weaknesses (hides old fix until submitted)
  const [blindTestingId, setBlindTestingId] = useState<string | null>(null);
  const [blindInput, setBlindInput] = useState("");
  const [blindSubmitting, setBlindSubmitting] = useState(false);
  const [blindResultById, setBlindResultById] = useState<
    Record<string, { passed: boolean; verdict_zh: string; concise_spoken: string }>
  >({});

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  const [blindError, setBlindError] = useState<string | null>(null);

  const handleSubmitBlindTest = async (wk: WeaknessPatternItem) => {
    if (!blindInput.trim() || blindSubmitting) return;
    setBlindSubmitting(true);
    setBlindError(null);
    try {
      const res = await topicsApi.blindTestWeakness(wk.id, { answer: blindInput.trim(), used_voice: false });
      const verdict = res.feedback?.verdict_zh || res.verdict_zh || (res.passed ? "这次造句准确自然。" : "还有可修正处。");
      const concise = res.feedback?.concise_spoken || res.concise_spoken || "";
      setBlindResultById((prev) => ({
        ...prev,
        [wk.id]: { passed: res.passed, verdict_zh: verdict, concise_spoken: concise },
      }));
      setBlindInput("");
      await load();
    } catch (err) {
      setBlindError(err instanceof Error ? err.message : "提交试写失败，请重试");
    } finally {
      setBlindSubmitting(false);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const [exprRes, wkRes] = await Promise.all([
        topicsApi.listExpressions({ q: query, state: stateFilter }),
        topicsApi.listWeaknesses(),
      ]);
      setItems(exprRes.items);
      setWeaknesses(wkRes.items);
      setWkCounts(wkRes.counts);
    } finally {
      setLoading(false);
    }
  };

  const handlePatchWeakness = async (wk: WeaknessPatternItem, body: { state?: "active" | "stabilized" | "paused"; reset_streak?: boolean }) => {
    await topicsApi.patchWeakness(wk.id, body);
    await load();
  };

  const handleDeleteWeakness = async (wk: WeaknessPatternItem) => {
    if (!window.confirm(`确定删除卡壳点「${wk.label_zh}」吗？`)) return;
    await topicsApi.deleteWeakness(wk.id);
    await load();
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
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              {subTab === "expressions" ? "个人表达库与复用证据" : "高频卡壳点回炉库"}
            </h2>
            <div className="studio-segments text-xs">
              <button
                type="button"
                aria-pressed={subTab === "expressions"}
                onClick={() => setSubTab("expressions")}
              >
                表达复用库 ({items.length})
              </button>
              <button
                type="button"
                aria-pressed={subTab === "weaknesses"}
                onClick={() => setSubTab("weaknesses")}
              >
                卡壳点回炉 ({wkCounts.active}{wkCounts.due > 0 ? ` · ${wkCounts.due}待测` : ""})
              </button>
            </div>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {subTab === "expressions"
              ? "至少 3 个后续自然日独立语音用对、且跨不同话题，才自动进入「已掌握」；误判可随时撤销重算。"
              : "严格批改中反复出现的冠词/介词/搭配/时态/提问语序坑会自动进入回炉队列并注入次日练习，脱稿语音跨日零错 3 次才标为「已稳固」。"}
          </p>
        </div>
        {subTab === "expressions" && (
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
        )}
      </div>

      {subTab === "weaknesses" ? (
        loading ? (
          <p className="text-xs text-slate-500">加载卡壳点回炉库…</p>
        ) : weaknesses.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-4 text-xs text-slate-500">
            暂无已记录卡壳点。完成短写、脱稿复述或严格对话复盘后，冠词/介词/搭配/时态/提问语序等高频问题会自动沉淀到这里并安排回炉复测。
          </p>
        ) : (
          <div className="space-y-2.5">
            {weaknesses.map((wk) => (
              <div key={wk.id} className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-800">
                        {WEAKNESS_CATEGORY_LABELS[wk.category] || wk.category}
                      </span>
                      <span className="text-sm font-semibold text-slate-900">{wk.label_zh}</span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          wk.state === "stabilized"
                            ? "bg-emerald-50 text-emerald-700"
                            : wk.state === "paused"
                            ? "bg-amber-50 text-amber-700"
                            : wk.is_due
                            ? "bg-rose-50 text-rose-700"
                            : "bg-sky-50 text-sky-700"
                        }`}
                      >
                        {wk.state === "stabilized"
                          ? "已稳固"
                          : wk.state === "paused"
                          ? "已暂停"
                          : wk.is_due
                          ? "今日待回炉"
                          : "追踪中"}
                      </span>
                      <span className="text-slate-500">
                        出错 {wk.occurrences} 次 · 脱稿零错 {wk.clean_streak_days} / {wk.target_clean_days} 天
                      </span>
                    </div>
                    {blindTestingId === wk.id && !blindResultById[wk.id] ? (
                      <div className="mt-2 space-y-2 rounded-xl border border-sky-200 bg-sky-50/50 p-3">
                        <div className="flex items-center gap-1.5 font-semibold text-sky-900">
                          <EyeOff className="h-3.5 w-3.5" />
                          试写一句练习（避开「{wk.label_zh}」，仅作练习不计跨日口语天数）
                        </div>
                        {blindError && <p className="text-rose-700">{blindError}</p>}
                        <div className="flex flex-wrap gap-2">
                          <input
                            value={blindInput}
                            onChange={(e) => setBlindInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSubmitBlindTest(wk);
                              }
                            }}
                            placeholder={
                              wk.category === "question_form"
                                ? "直接写出一个完整的英文问句（以 ? 结尾）…"
                                : "直接写出 1 句自然的英文，检验是否还会踩这个坑…"
                            }
                            className="studio-input min-w-[220px] flex-1 px-3 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            disabled={blindSubmitting || !blindInput.trim()}
                            onClick={() => void handleSubmitBlindTest(wk)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                          >
                            {blindSubmitting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                            提交试写
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {blindResultById[wk.id] && (
                          <div
                            className={`mt-2 rounded-xl border p-2.5 text-xs ${
                              blindResultById[wk.id].passed
                                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                                : "border-rose-200 bg-rose-50 text-rose-900"
                            }`}
                          >
                            <div className="flex items-center gap-1.5 font-semibold">
                              {blindResultById[wk.id].passed ? (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              ) : (
                                <AlertTriangle className="h-3.5 w-3.5" />
                              )}
                              {blindResultById[wk.id].verdict_zh}
                            </div>
                            {blindResultById[wk.id].concise_spoken && (
                              <p lang="en" className="mt-1 font-medium text-slate-900">
                                参考口语版：{blindResultById[wk.id].concise_spoken}
                              </p>
                            )}
                          </div>
                        )}
                        {(wk.example_wrong || wk.example_fix) && (
                          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs">
                            {wk.example_wrong && (
                              <p lang="en" className="text-slate-500 line-through decoration-rose-400">
                                {wk.example_wrong}
                              </p>
                            )}
                            {wk.example_fix && (
                              <p lang="en" className="mt-0.5 font-medium text-slate-900">
                                → {wk.example_fix}
                              </p>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {wk.state === "active" && (
                      <button
                        type="button"
                        onClick={() => {
                          if (blindTestingId === wk.id) {
                            setBlindTestingId(null);
                          } else {
                            setBlindTestingId(wk.id);
                            setBlindInput("");
                            setBlindResultById((prev) => {
                              const cp = { ...prev };
                              delete cp[wk.id];
                              return cp;
                            });
                          }
                        }}
                        className="studio-action text-xs text-sky-700"
                      >
                        <EyeOff className="h-3 w-3" />
                        {blindTestingId === wk.id ? "收起试写" : "试一句"}
                      </button>
                    )}
                    {wk.state === "active" && (
                      <button
                        type="button"
                        onClick={() => void handlePatchWeakness(wk, { state: "paused" })}
                        className="studio-action text-xs"
                      >
                        <Pause className="h-3 w-3" />
                        暂停
                      </button>
                    )}
                    {wk.state === "paused" && (
                      <button
                        type="button"
                        onClick={() => void handlePatchWeakness(wk, { state: "active" })}
                        className="studio-action text-xs text-sky-700"
                      >
                        <RotateCcw className="h-3 w-3" />
                        解除暂停
                      </button>
                    )}
                    {wk.state !== "active" && (
                      <button
                        type="button"
                        onClick={() => void handlePatchWeakness(wk, { state: "active", reset_streak: true })}
                        className="studio-action text-xs text-amber-800"
                      >
                        <RotateCcw className="h-3 w-3" />
                        从零重测
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeleteWeakness(wk)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除卡壳点"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : loading ? (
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
