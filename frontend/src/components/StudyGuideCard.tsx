import React from "react";
import { Play, Headphones, Sparkles, RefreshCw, Loader2, AlertTriangle } from "lucide-react";
import type { GuideGroup, GuideSparkPoint, StudyGuide } from "../types";

interface StudyGuideCardProps {
  guide: StudyGuide | null;
  loading: boolean;
  aiLoading: boolean;
  geminiReady: boolean;
  showIpa: boolean;
  onRefreshLocal: () => void;
  onGenerateAi: () => void;
  onPlayGroup: (g: GuideGroup) => void;
  onEchoGroup: (g: GuideGroup) => void;
}

const PitchSparkline: React.FC<{ points: GuideSparkPoint[]; tone: GuideGroup["intonation"]["tone"] }> = ({
  points,
  tone,
}) => {
  const valid = points.filter((p) => p.y !== null);
  if (valid.length < 2) return null;
  const W = 76;
  const H = 26;
  const stroke =
    tone === "rise" ? "#059669" : tone === "fall" ? "#0284c7" : "#64748b";

  // Build polyline breaks when y is null
  const segments: string[] = [];
  let cur: string[] = [];
  for (const p of points) {
    if (p.y === null) {
      if (cur.length >= 2) segments.push(cur.join(" "));
      cur = [];
      continue;
    }
    const x = (p.t * (W - 6) + 3).toFixed(1);
    const y = (H / 2 - p.y * (H / 2 - 4)).toFixed(1);
    cur.push(`${x},${y}`);
  }
  if (cur.length >= 2) segments.push(cur.join(" "));

  return (
    <svg width={W} height={H} className="shrink-0 overflow-visible" aria-hidden="true">
      <line x1={2} y1={H / 2} x2={W - 2} y2={H / 2} stroke="#e2e8f0" strokeWidth={1} strokeDasharray="2 2" />
      {segments.map((pts, i) => (
        <polyline
          key={i}
          fill="none"
          stroke={stroke}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          points={pts}
        />
      ))}
    </svg>
  );
};

export const StudyGuideCard: React.FC<StudyGuideCardProps> = ({
  guide,
  loading,
  aiLoading,
  geminiReady,
  showIpa,
  onRefreshLocal,
  onGenerateAi,
  onPlayGroup,
  onEchoGroup,
}) => {
  if (loading && !guide) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
        正在生成参考朗读总谱（IPA + 意群 + 实测重读与升降调）…
      </div>
    );
  }

  if (!guide || guide.groups.length === 0) {
    return (
      <div className="py-8 text-center text-xs text-slate-400">
        暂无预习总谱数据，请确保参考材料已填写英文原稿。
      </div>
    );
  }

  const aiParsed = guide.ai_guide?.parsed;
  const noteByGroup = new Map<number, { tip: string; source?: string }>();
  for (const n of aiParsed?.group_notes ?? []) {
    noteByGroup.set(n.group, { tip: n.tip, source: n.source });
  }

  const sourceLabel =
    guide.source_mode === "azure_prosody"
      ? "原声 Azure + Parselmouth 实测"
      : guide.source_mode === "groq_prosody"
      ? "原声 Groq + Parselmouth 实测"
      : "仅文本规则（补充原声时间戳后可测重读/升降调）";

  return (
    <div className="space-y-3">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
            {sourceLabel}
          </span>
          <span className="text-[10.5px] text-slate-500">
            共 <strong className="text-slate-700">{guide.groups.length}</strong> 个意群
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={onRefreshLocal}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[10.5px] font-medium text-slate-600 ring-1 ring-slate-200 hover:border-sky-300 hover:text-sky-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            重算总谱
          </button>
          <button
            type="button"
            disabled={!geminiReady || aiLoading}
            onClick={onGenerateAi}
            title={geminiReady ? "让 Gemini 亲耳听参考原声，补充连读/失爆/易错点导读（每份材料只跑一次）" : "请先在插件设置配置 Gemini API Key"}
            className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1 text-[10.5px] font-semibold text-white transition hover:bg-violet-500 disabled:opacity-45"
          >
            {aiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            {guide.ai_guide?.ok ? "刷新原声导读" : "Gemini 原声导读"}
          </button>
        </div>
      </div>

      {/* Gemini Overall Feel + Key Traps */}
      {aiParsed && (
        <div className="rounded-xl border border-violet-200/80 bg-violet-50/45 p-3 space-y-2.5">
          {aiParsed.overall_feel && (
            <div className="text-xs leading-relaxed text-violet-950">
              <span className="mr-1.5 inline-flex items-center gap-1 rounded bg-violet-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                <Sparkles className="h-2.5 w-2.5" />
                原声总评
              </span>
              {aiParsed.overall_feel}
            </div>
          )}
          {aiParsed.key_traps && aiParsed.key_traps.length > 0 && (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {aiParsed.key_traps.map((t, i) => (
                <div key={i} className="rounded-lg bg-white px-2.5 py-2 text-[11px] ring-1 ring-violet-200/70">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-700 ring-1 ring-amber-200">
                      {t.type}
                    </span>
                    <span className="font-semibold text-slate-900">{t.phrase}</span>
                  </div>
                  <p className="mt-1 text-slate-600 leading-relaxed">{t.tip}</p>
                </div>
              ))}
            </div>
          )}
          {aiParsed.focus_words && aiParsed.focus_words.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[10px] font-semibold text-violet-700">先练这几个词：</span>
              {aiParsed.focus_words.map((fw, i) => (
                <span
                  key={i}
                  title={fw.drill}
                  className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-[10.5px] text-slate-800 ring-1 ring-violet-200"
                >
                  <span className="font-semibold">{fw.word}</span>
                  {fw.ipa && <span className="font-ipa text-[10px] text-sky-700">{fw.ipa}</span>}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Musical Score Rows (Thought Groups) */}
      <div className="space-y-2">
        {guide.groups.map((g) => {
          const tone = g.intonation.tone;
          const toneBadgeCls =
            tone === "rise"
              ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
              : tone === "fall"
              ? "bg-sky-50 text-sky-700 ring-sky-200"
              : "bg-slate-100 text-slate-600 ring-slate-200";
          const aiNote = noteByGroup.get(g.index + 1);

          return (
            <div
              key={g.index}
              className="rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 transition hover:border-sky-200"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* Left Group Controls + Word Tiles */}
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <div className="mt-1 flex shrink-0 flex-col items-center gap-1">
                    <span className="font-mono text-[10px] font-bold text-slate-400 tabular-nums">
                      {String(g.index + 1).padStart(2, "0")}
                    </span>
                    {guide.has_timing && (
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => onPlayGroup(g)}
                          title="播放此意群原声"
                          className="rounded p-1 text-sky-600 hover:bg-sky-50"
                        >
                          <Play className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onEchoGroup(g)}
                          title="用 Echo 模式跟读此意群"
                          className="rounded p-1 text-emerald-600 hover:bg-emerald-50"
                        >
                          <Headphones className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-end gap-x-1 gap-y-2">
                    {g.word_indices.map((wi, localPos) => {
                      const w = guide.words[wi];
                      if (!w) return null;
                      const isPrim = w.stress_level === "primary";
                      const isSec = w.stress_level === "secondary";
                      const isWeak = w.stress_level === "weak";
                      const isNuc = w.is_nucleus;
                      const isLastInGroup = localPos === g.word_indices.length - 1;

                      return (
                        <React.Fragment key={wi}>
                          <div
                            className={`inline-flex flex-col items-center rounded-md px-1.5 py-0.5 ${
                              isNuc
                                ? tone === "rise"
                                  ? "bg-emerald-50/90 ring-1 ring-emerald-200"
                                  : "bg-sky-50/90 ring-1 ring-sky-200"
                                : ""
                            }`}
                            title={
                              w.rel_db !== null
                                ? `响度 ${w.rel_db > 0 ? "+" : ""}${w.rel_db}dB${
                                    w.rel_st !== null ? ` · 音高 ${w.rel_st > 0 ? "+" : ""}${w.rel_st}st` : ""
                                  }`
                                : undefined
                            }
                          >
                            {/* Stress marker above word */}
                            <span className="h-2.5 text-[8px] leading-none">
                              {isPrim ? (
                                <span className={isNuc ? "text-sky-600" : "text-slate-700"}>●</span>
                              ) : isSec ? (
                                <span className="text-slate-400">•</span>
                              ) : (
                                ""
                              )}
                            </span>
                            <span
                              className={`text-[14.5px] leading-tight ${
                                isNuc
                                  ? "font-bold text-slate-950"
                                  : isPrim
                                  ? "font-semibold text-slate-900"
                                  : isWeak
                                  ? "font-normal text-slate-400"
                                  : "font-medium text-slate-700"
                              }`}
                            >
                              {w.word}
                              {w.punct && <span className="text-slate-400">{w.punct}</span>}
                            </span>
                            {showIpa && w.ipa && (
                              <span
                                className={`font-ipa mt-0.5 text-[10px] leading-none ${
                                  isNuc
                                    ? "font-medium text-sky-700"
                                    : isWeak
                                    ? "text-slate-300"
                                    : "text-slate-400"
                                }`}
                              >
                                /{w.ipa}/
                              </span>
                            )}
                          </div>

                          {/* Connected speech boundary hint */}
                          {!isLastInGroup && w.link_after && (
                            <span
                              title={`${w.link_after.label}（规则提示）`}
                              className={`mb-2 -mx-0.5 self-end rounded px-0.5 text-[9.5px] font-bold leading-none ${
                                w.link_after.kind === "flap_t"
                                  ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200"
                                  : w.link_after.kind === "stop_unreleased"
                                  ? "bg-rose-50 text-rose-600 ring-1 ring-rose-200"
                                  : "text-slate-400"
                              }`}
                            >
                              {w.link_after.badge}
                            </span>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>

                {/* Right Real F0 Sparkline + Tone Arrow */}
                {guide.has_timing && (
                  <div className="flex shrink-0 flex-col items-end gap-1 pl-2">
                    <PitchSparkline points={g.intonation.sparkline} tone={tone} />
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${toneBadgeCls}`}
                      title={`调核起止音高变化 ${g.intonation.delta_st ?? 0} 半音（置信度：${g.intonation.confidence}）`}
                    >
                      <span>{g.intonation.arrow}</span>
                      <span>{g.tone_label}</span>
                      {g.intonation.confidence === "low" && (
                        <AlertTriangle className="h-2.5 w-2.5 text-amber-500" />
                      )}
                    </span>
                  </div>
                )}
              </div>

              {aiNote && (
                <div className="mt-2 flex items-start gap-1.5 border-t border-slate-100 pt-1.5 text-[11px] text-slate-600">
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                      aiNote.source === "heard"
                        ? "bg-violet-50 text-violet-700 ring-1 ring-violet-200"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {aiNote.source === "heard" ? "实听" : "规则"}
                  </span>
                  <span>{aiNote.tip}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <span className="text-slate-700">●</span> 原声实测重读
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="rounded bg-sky-50 px-1 font-semibold text-sky-700 ring-1 ring-sky-200">词</span> 调核（起升/起降词）
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="rounded bg-rose-50 px-1 font-bold text-rose-600 ring-1 ring-rose-200">‿</span> 失爆候选
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="rounded bg-amber-50 px-1 font-bold text-amber-700 ring-1 ring-amber-200">ɾ</span> 闪音候选
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="text-emerald-600 font-semibold">↗ 升</span> / <span className="text-sky-600 font-semibold">↘ 降</span> / <span className="text-slate-500 font-semibold">→ 平</span>
        </span>
      </div>
    </div>
  );
};
