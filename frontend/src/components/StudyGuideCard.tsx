import React, { useState } from "react";
import { Play, Headphones, Sparkles, RefreshCw, Loader2, ChevronDown, ChevronUp } from "lucide-react";
import type { GuideGroup, StudyGuide } from "../types";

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
  const [hoveredGroupIdx, setHoveredGroupIdx] = useState<number | null>(null);
  const [showGroupNotes, setShowGroupNotes] = useState<boolean>(false);
  const [activeGroupIdx, setActiveGroupIdx] = useState<number | null>(null);

  if (loading && !guide) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
        正在排布参考朗读总谱（美式音标 + 意群 + 实测重读与升降调）…
      </div>
    );
  }

  if (!guide || guide.groups.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">
        暂无预习总谱数据，请确保参考材料已填写英文原稿。
      </div>
    );
  }

  const aiParsed = guide.ai_guide?.parsed;
  const noteByGroup = new Map<number, { tip: string; source?: string }>();
  for (const n of aiParsed?.group_notes ?? []) {
    noteByGroup.set(n.group, { tip: n.tip, source: n.source });
  }

  const activeGroup = activeGroupIdx !== null ? guide.groups[activeGroupIdx] ?? null : null;

  const sourceLabel =
    guide.source_mode === "azure_prosody"
      ? "原声声学实测"
      : guide.source_mode === "groq_prosody"
      ? "Groq + 声学实测"
      : "文本规则预估";

  return (
    <div className="space-y-3.5">
      {/* Compact Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10.5px] font-medium text-slate-600">
            {sourceLabel} · {guide.groups.length} 意群
          </span>
          <span className="hidden text-[10.5px] text-slate-400 sm:inline">
            点击任意意群直接播放原声
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={onRefreshLocal}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[10.5px] font-medium text-slate-600 ring-1 ring-slate-200 transition hover:border-sky-300 hover:text-sky-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            重算总谱
          </button>
          <button
            type="button"
            disabled={!geminiReady || aiLoading}
            onClick={onGenerateAi}
            title={
              geminiReady
                ? "让 Gemini 亲耳听参考原声，补充连读/失爆/易错点导读（每份材料只跑一次）"
                : "请先在插件设置配置 Gemini API Key"
            }
            className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1 text-[10.5px] font-semibold text-white transition hover:bg-violet-500 disabled:opacity-45"
          >
            {aiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            {guide.ai_guide?.ok ? "刷新原声导读" : "Gemini 原声导读"}
          </button>
        </div>
      </div>

      {/* ONE Continuous Flowing Pronunciation Study Sheet */}
      <div className="rounded-2xl border border-slate-200/90 bg-[#fcfdff] px-5 py-6 shadow-inner shadow-slate-100/80 sm:px-7">
        <div className="flex flex-wrap items-end gap-x-1 gap-y-5 leading-none">
          {guide.groups.map((g, gPos) => {
            const tone = g.intonation.tone;
            const isHighlighted = hoveredGroupIdx === g.index || activeGroupIdx === g.index;
            const isLongPause = (g.pause_after_ms ?? 0) >= 420;
            const isLastGroup = gPos === guide.groups.length - 1;
            const aiNote = noteByGroup.get(g.index + 1);

            const arrowColor =
              tone === "rise"
                ? "text-emerald-600"
                : tone === "fall"
                ? "text-rose-500"
                : "text-slate-400";

            const nucleusHighlight =
              tone === "rise"
                ? "decoration-emerald-500"
                : tone === "fall"
                ? "decoration-rose-500"
                : "decoration-sky-400";

            return (
              <React.Fragment key={g.index}>
                <span
                  onMouseEnter={() => setHoveredGroupIdx(g.index)}
                  onMouseLeave={() => setHoveredGroupIdx(null)}
                  onClick={() => {
                    setActiveGroupIdx(g.index);
                    if (guide.has_timing) onPlayGroup(g);
                  }}
                  title={
                    aiNote
                      ? `意群 ${g.index + 1}（点击播放）：${aiNote.tip}`
                      : `意群 ${g.index + 1} · ${g.tone_label}${
                          g.intonation.delta_st !== null ? ` (${g.intonation.delta_st > 0 ? "+" : ""}${g.intonation.delta_st} st)` : ""
                        }（点击播放原声）`
                  }
                  className={`inline-flex flex-wrap items-end gap-x-1 rounded-lg px-1 py-0.5 transition ${
                    guide.has_timing ? "cursor-pointer" : ""
                  } ${
                    activeGroupIdx === g.index
                      ? "bg-sky-100/70 ring-1 ring-sky-200"
                      : isHighlighted
                      ? "bg-slate-100/90"
                      : ""
                  }`}
                >
                  {g.word_indices.map((wi, localPos) => {
                    const w = guide.words[wi];
                    if (!w) return null;
                    const isPrim = w.stress_level === "primary";
                    const isSec = w.stress_level === "secondary";
                    const isWeak = w.stress_level === "weak";
                    const isNuc = w.is_nucleus;
                    const isLastWordInGroup = localPos === g.word_indices.length - 1;

                    return (
                      <React.Fragment key={wi}>
                        <span className="inline-flex flex-col items-center px-0.5">
                          {/* Top Annotation Layer: Red-pen Intonation Arrow on Nucleus + Stress Dot */}
                          <span className="mb-1 flex h-4 items-end justify-center gap-0.5">
                            {isNuc && guide.has_timing && tone !== "unknown" ? (
                              <span
                                className={`inline-flex items-center text-[15px] font-extrabold leading-none ${arrowColor}`}
                                title={g.tone_label}
                              >
                                {g.intonation.arrow}
                              </span>
                            ) : isPrim ? (
                              <span className="mb-0.5 text-[7px] leading-none text-slate-700">●</span>
                            ) : isSec ? (
                              <span className="mb-0.5 text-[6px] leading-none text-slate-300">•</span>
                            ) : null}
                          </span>

                          {/* Word Layer */}
                          <span
                            className={`text-[17px] leading-snug tracking-[-0.012em] ${
                              isNuc
                                ? `font-bold text-slate-950 underline decoration-2 underline-offset-4 ${nucleusHighlight}`
                                : isPrim
                                ? "font-semibold text-slate-900"
                                : isWeak
                                ? "font-normal text-slate-400"
                                : "font-medium text-slate-700"
                            }`}
                          >
                            {w.word}
                            {w.punct && <span className="font-normal text-slate-400">{w.punct}</span>}
                          </span>

                          {/* IPA Layer */}
                          {showIpa && w.ipa && (
                            <span
                              className={`font-ipa mt-1 text-[10.5px] leading-none ${
                                isNuc
                                  ? "font-medium text-slate-600"
                                  : isWeak
                                  ? "text-slate-300"
                                  : "text-slate-400"
                              }`}
                            >
                              /{w.ipa}/
                            </span>
                          )}
                        </span>

                        {/* Red-pen Connected Speech Mark between adjacent words */}
                        {!isLastWordInGroup && w.link_after && (
                          <span
                            title={`${w.link_after.label}（规则提示）`}
                            className={`mb-4 -mx-1 self-end text-[11px] font-bold leading-none ${
                              w.link_after.kind === "flap_t"
                                ? "text-amber-600"
                                : w.link_after.kind === "stop_unreleased"
                                ? "text-rose-500"
                                : "text-slate-300"
                            }`}
                          >
                            {w.link_after.badge}
                          </span>
                        )}
                      </React.Fragment>
                    );
                  })}
                </span>

                {/* Thought Group Slash Divider */}
                {!isLastGroup && (
                  <span
                    className={`mx-1.5 mb-3 select-none self-end font-mono text-[20px] font-light leading-none ${
                      isLongPause ? "text-sky-500" : "text-slate-300"
                    }`}
                    title={
                      g.pause_after_ms
                        ? `停顿 ${Math.round(g.pause_after_ms)} ms`
                        : "意群停顿"
                    }
                  >
                    {isLongPause ? "//" : "/"}
                  </span>
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Selected Group Mini Action Strip */}
        {activeGroup && guide.has_timing && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 text-slate-600">
              <span className="font-mono text-[10.5px] font-semibold text-sky-700">
                意群 {String(activeGroup.index + 1).padStart(2, "0")}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  activeGroup.intonation.tone === "rise"
                    ? "bg-emerald-50 text-emerald-700"
                    : activeGroup.intonation.tone === "fall"
                    ? "bg-rose-50 text-rose-700"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {activeGroup.intonation.arrow} {activeGroup.tone_label}
              </span>
              {noteByGroup.get(activeGroup.index + 1) && (
                <span className="text-slate-600">
                  {noteByGroup.get(activeGroup.index + 1)!.tip}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onPlayGroup(activeGroup)}
                className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 font-medium text-sky-700 ring-1 ring-sky-200 hover:bg-sky-50"
              >
                <Play className="h-3 w-3" />
                再听此群
              </button>
              <button
                type="button"
                onClick={() => onEchoGroup(activeGroup)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
              >
                <Headphones className="h-3 w-3" />
                Echo 跟读
              </button>
            </div>
          </div>
        )}

        {/* Quiet Inline Legend */}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-2.5 text-[10px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="text-[12px] font-bold text-emerald-600">↗</span> 升调起始
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-[12px] font-bold text-rose-500">↘</span> 降调起始
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-[12px] font-bold text-slate-400">→</span> 平稳延续
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-[8px] text-slate-700">●</span> 实测重读
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-rose-500">‿</span> 失爆候选
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-amber-600">ɾ</span> 闪音候选
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-mono text-slate-400">/</span> 短停 <span className="font-mono text-sky-500">//</span> 长停
          </span>
        </div>
      </div>

      {/* Gemini Native-Audio Reading Guide */}
      {aiParsed && (
        <div className="rounded-2xl border border-violet-200/80 bg-violet-50/40 p-4 space-y-3">
          {aiParsed.overall_feel && (
            <div className="text-xs leading-relaxed text-violet-950">
              <span className="mr-2 inline-flex items-center gap-1 rounded bg-violet-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                <Sparkles className="h-2.5 w-2.5" />
                原声总评
              </span>
              {aiParsed.overall_feel}
            </div>
          )}

          {aiParsed.key_traps && aiParsed.key_traps.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {aiParsed.key_traps.map((t, i) => (
                <div key={i} className="rounded-xl bg-white px-3 py-2 text-[11px] ring-1 ring-violet-200/70">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-700 ring-1 ring-amber-200">
                      {t.type}
                    </span>
                    <span className="font-semibold text-slate-900">{t.phrase}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-slate-600">{t.tip}</p>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {aiParsed.focus_words && aiParsed.focus_words.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] font-semibold text-violet-700">先练这几个词：</span>
                {aiParsed.focus_words.map((fw, i) => (
                  <span
                    key={i}
                    title={fw.drill}
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[11px] text-slate-800 ring-1 ring-violet-200"
                  >
                    <span className="font-semibold">{fw.word}</span>
                    {fw.ipa && <span className="font-ipa text-[10px] text-sky-700">{fw.ipa}</span>}
                  </span>
                ))}
              </div>
            ) : (
              <span />
            )}

            {aiParsed.group_notes && aiParsed.group_notes.length > 0 && (
              <button
                type="button"
                onClick={() => setShowGroupNotes((v) => !v)}
                className="inline-flex items-center gap-1 text-[10.5px] font-medium text-violet-700 hover:underline"
              >
                {showGroupNotes ? "收起逐意群导读" : `展开逐意群导读 (${aiParsed.group_notes.length})`}
                {showGroupNotes ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            )}
          </div>

          {showGroupNotes && aiParsed.group_notes && aiParsed.group_notes.length > 0 && (
            <div className="space-y-1 border-t border-violet-200/70 pt-2.5 text-[11px]">
              {aiParsed.group_notes.map((n, i) => (
                <div key={i} className="flex items-start gap-2 text-slate-700">
                  <span className="mt-0.5 shrink-0 font-mono text-[10px] font-semibold text-violet-600">
                    {String(n.group).padStart(2, "0")}
                  </span>
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1 py-0.2 text-[9px] font-semibold ${
                      n.source === "heard"
                        ? "bg-violet-100 text-violet-700"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {n.source === "heard" ? "实听" : "规则"}
                  </span>
                  <span>{n.tip}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
