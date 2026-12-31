import React, { useEffect, useMemo, useState } from "react";
import { Loader2, Star, Volume2 } from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { SpokenBlockItem, SpokenBlocksResponse } from "../../types/topics";

const MOVE_LABELS: Record<string, string> = {
  react: "接话表态",
  contrast: "转折顾虑",
  ask: "自然追问",
  idea: "提想法",
  logic: "因果举例",
  custom: "我的常用",
};

const MASTERY_BADGE: Record<string, string> = {
  mastered: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  spoken: "bg-sky-50 text-sky-700 ring-sky-200",
  recall: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  assisted: "bg-amber-50 text-amber-800 ring-amber-200",
  new: "bg-slate-100 text-slate-500 ring-slate-200",
};

function speakText(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.rate = 0.96;
    window.speechSynthesis.speak(u);
  } catch {
    // ignore
  }
}

export const SpokenBlocksMasteryView: React.FC = () => {
  const [data, setData] = useState<SpokenBlocksResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [moveFilter, setMoveFilter] = useState<string>("all");
  const [levelFilter, setLevelFilter] = useState<"all" | "mastered" | "in_progress" | "new">("all");

  const load = async () => {
    setLoading(true);
    try {
      const res = await topicsApi.listSpokenBlocks();
      setData(res);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleToggleFav = async (blockId: string) => {
    setData((prev) => {
      if (!prev) return prev;
      const items = prev.items.map((b) =>
        b.id === blockId ? { ...b, is_favorite: !b.is_favorite } : b
      );
      return {
        ...prev,
        items,
        summary: {
          ...prev.summary,
          favorites: items.filter((x) => x.is_favorite).length,
        },
      };
    });
    try {
      const res = await topicsApi.toggleSpokenBlockFavorite(blockId);
      setData((prev) => {
        if (!prev) return prev;
        const items = prev.items.map((b) =>
          b.id === blockId
            ? {
                ...b,
                is_favorite: res.is_favorite,
                used_count: res.used_count,
                distinct_days: res.distinct_days,
                mastery_score: res.mastery_score,
                mastery_level: res.mastery_level,
                mastery_label_zh: res.mastery_label_zh,
              }
            : b
        );
        return {
          ...prev,
          items,
          summary: {
            ...prev.summary,
            favorites: items.filter((x) => x.is_favorite).length,
          },
        };
      });
    } catch {
      void load();
    }
  };

  const filtered = useMemo(() => {
    if (!data) return [];
    return data.items.filter((b) => {
      if (moveFilter === "favorites" && !b.is_favorite) return false;
      if (moveFilter !== "all" && moveFilter !== "favorites" && b.move !== moveFilter) return false;
      if (levelFilter === "mastered" && b.mastery_level !== "mastered") return false;
      if (levelFilter === "in_progress" && (b.mastery_level === "new" || b.mastery_level === "mastered")) return false;
      if (levelFilter === "new" && b.mastery_level !== "new") return false;
      return true;
    });
  }, [data, moveFilter, levelFilter]);

  if (loading && !data) {
    return (
      <div className="studio-card flex items-center justify-center gap-2 py-14 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
        正在加载常用口语句式熟练度…
      </div>
    );
  }

  const summary = data?.summary || { total: 0, favorites: 0, practiced: 0, voice_practiced: 0, mastered: 0 };

  return (
    <div className="space-y-4">
      {/* Top 4 KPI summary cards (honest separation of independent voice vs total typed) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="studio-card p-3.5">
          <div className="text-[11px] text-slate-500">已内化（3 天 2 话题独立语音）</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-700">{summary.mastered}</div>
        </div>
        <div className="studio-card p-3.5">
          <div className="text-[11px] text-slate-500">独立语音说出</div>
          <div className="mt-1 font-mono text-2xl font-bold text-sky-700">
            {summary.voice_practiced ?? 0}
            <span className="ml-1 text-xs font-normal text-slate-400">（累计练过 {summary.practiced}）</span>
          </div>
        </div>
        <div className="studio-card p-3.5">
          <div className="text-[11px] text-slate-500">★ 收藏优先推荐</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-600">{summary.favorites}</div>
        </div>
        <div className="studio-card p-3.5">
          <div className="text-[11px] text-slate-500">掌握进度</div>
          <div className="mt-1 font-mono text-2xl font-bold text-slate-800">
            {summary.total > 0 ? Math.round((summary.mastered / summary.total) * 100) : 0}%
          </div>
        </div>
      </div>

      {/* Filter bar: Intent categories + Proficiency level */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "all", label: "全部意图" },
            { id: "favorites", label: `★ 收藏 (${summary.favorites})` },
            { id: "react", label: "接话表态" },
            { id: "contrast", label: "转折顾虑" },
            { id: "ask", label: "自然追问" },
            { id: "idea", label: "提想法" },
            { id: "logic", label: "因果举例" },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMoveFilter(t.id)}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                moveFilter === t.id
                  ? "bg-sky-600 text-white shadow-xs"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 text-xs">
          {(
            [
              ["all", "全部"],
              ["mastered", "已内化"],
              ["in_progress", "练习中"],
              ["new", "未用过"],
            ] as const
          ).map(([lv, label]) => (
            <button
              key={lv}
              type="button"
              onClick={() => setLevelFilter(lv)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                levelFilter === lv
                  ? "bg-slate-900 text-white"
                  : "bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Cards Grid */}
      {filtered.length === 0 ? (
        <div className="studio-card py-12 text-center text-xs text-slate-400">
          当前筛选下暂无句式。在对话中自然用出右侧零件，或点右上角 ☆ 收藏即可自动累积熟练度。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filtered.map((b) => (
            <article key={b.id} className="studio-card flex flex-col justify-between p-4">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200/70">
                      {MOVE_LABELS[b.move] || b.move} · {b.tag_zh}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ring-1 ${MASTERY_BADGE[b.mastery_level]}`}
                    >
                      {b.mastery_label_zh}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => speakText(b.speak)}
                      className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-sky-50 hover:text-sky-700"
                      title="听句式读法"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleFav(b.id)}
                      className={`grid h-7 w-7 place-items-center rounded-lg transition ${
                        b.is_favorite
                          ? "text-amber-500 hover:bg-amber-50"
                          : "text-slate-300 hover:bg-slate-100 hover:text-amber-500"
                      }`}
                      title={b.is_favorite ? "取消收藏" : "收藏（新话题对话优先推荐）"}
                    >
                      <Star className={`h-4 w-4 ${b.is_favorite ? "fill-current" : ""}`} />
                    </button>
                  </div>
                </div>

                <div lang="en" className="mt-2 text-base font-bold text-slate-900">
                  {b.phrase}
                </div>
                <div className="mt-0.5 text-xs text-slate-600">
                  {b.meaning_zh}
                  {b.tip_zh ? <span className="text-slate-400"> · {b.tip_zh}</span> : null}
                </div>

                {b.example_en && (
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    <span lang="en">e.g. {b.example_en}</span>
                    <button
                      type="button"
                      onClick={() => speakText(b.example_en)}
                      className="shrink-0 text-sky-600 hover:text-sky-800"
                      title="听例句"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* 4-step V2.8 credible proficiency bar: 会借用 -> 能想起 -> 能说出 -> 已内化 */}
              <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
                <div className="flex items-center gap-1.5">
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4].map((step) => (
                      <span
                        key={step}
                        className={`h-1.5 w-5 rounded-full ${
                          b.mastery_score >= step ? "bg-emerald-500" : "bg-slate-200"
                        }`}
                      />
                    ))}
                  </div>
                  <span>独立口语 {Math.min(3, b.voice_days || 0)}/3 天</span>
                </div>
                <span className="font-mono text-slate-400">累计用出 {b.used_count} 次</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
