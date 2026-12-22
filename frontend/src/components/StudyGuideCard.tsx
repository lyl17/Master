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

  if (!guide || (guide.groups.length === 0 && !guide.ai_guide?.parsed)) {
    const busy = loading || aiLoading;
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-200 bg-slate-50/60 px-6 py-10 text-center">
        <p className="text-xs text-slate-500">
          该材料尚未生成预习总谱（可能缺少英文原稿或尚未运行声学标注）。
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => (geminiReady ? onGenerateAi() : onRefreshLocal())}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-600 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:brightness-105 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {busy
            ? "正在自动转写并生成美式音标与语调总谱…"
            : geminiReady
            ? "一键转写并生成预习总谱 + 原声导读"
            : "一键转写并生成预习总谱"}
        </button>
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
      : guide.source_mode === "groq_timestamps"
      ? "Groq 时间戳"
      : "文本规则预估";

  return (
    <div className="space-y-3">
      {/* Top Toolbar: always visible above the sheet, holds active group replay/echo! */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
            {sourceLabel} · {guide.groups.length} 意群
          </span>
          {activeGroup && guide.has_timing ? (
            <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] text-sky-900 ring-1 ring-sky-200">
              <span className="font-mono font-semibold text-sky-700">
                #{String(activeGroup.index + 1).padStart(2, "0")}
              </span>
              <span className="font-medium">
                {activeGroup.intonation.arrow} {activeGroup.tone_label}
              </span>
              <button
                type="button"
                onClick={() => onPlayGroup(activeGroup)}
                className="inline-flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-medium text-sky-700 ring-1 ring-sky-200 hover:bg-sky-100"
              >
                <Play className="h-2.5 w-2.5" />
                再听
              </button>
              <button
                type="button"
                onClick={() => onEchoGroup(activeGroup)}
                className="inline-flex items-center gap-0.5 rounded bg-emerald-600 px-1.5 py-0.5 font-medium text-white hover:bg-emerald-500"
              >
                <Headphones className="h-2.5 w-2.5" />
                Echo
              </button>
            </div>
          ) : guide.has_timing ? (
            <span className="hidden text-[11px] text-slate-400 sm:inline">
              点击任意意群播放原声
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={onRefreshLocal}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200 transition hover:border-sky-300 hover:text-sky-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            重算
          </button>
          <button
            type="button"
            disabled={!geminiReady || aiLoading}
            onClick={onGenerateAi}
            title={
              geminiReady
                ? "让 Gemini 亲耳听参考原声，补充连读/失爆/易错点导读"
                : "请先在插件设置配置 Gemini API Key"
            }
            className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-violet-500 disabled:opacity-45"
          >
            {aiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            {guide.ai_guide?.ok ? "刷新导读" : "原声导读"}
          </button>
        </div>
      </div>

      {/* Inline quick tip for the currently selected group */}
      {activeGroup && noteByGroup.get(activeGroup.index + 1) && (
        <div className="rounded-xl border border-violet-100 bg-violet-50/50 px-3 py-2 text-[12px] text-slate-700">
          <span className="mr-1.5 font-mono text-[10.5px] font-semibold text-violet-700">
            意群 {String(activeGroup.index + 1).padStart(2, "0")}
          </span>
          {noteByGroup.get(activeGroup.index + 1)!.tip}
        </div>
      )}

      {/* ONE Continuous Flowing Editorial Sheet with Fixed 3-Row Grid per Word */}
      {guide.groups.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
          <span>Gemini 原声导读已就绪，但该材料暂无英文原稿，点击右侧按钮一键自动转写并补全逐词美式音标总谱：</span>
          <button
            type="button"
            disabled={loading || aiLoading}
            onClick={onRefreshLocal}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            补全英文原稿与音标总谱
          </button>
        </div>
      ) : (
      <div className="rounded-2xl border border-slate-200/90 bg-[#fcfdff] px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-start gap-x-0.5 gap-y-3">
          {guide.groups.map((g, gPos) => {
            const tone = g.intonation.tone;
            const isHighlighted = hoveredGroupIdx === g.index || activeGroupIdx === g.index;
            const isLongPause = (g.pause_after_ms ?? 0) >= 420;
            const isLastGroup = gPos === guide.groups.length - 1;
            const aiNote = noteByGroup.get(g.index + 1);

            const activateGroup = () => {
              setActiveGroupIdx(g.index);
              if (guide.has_timing) onPlayGroup(g);
            };

            return (
              <React.Fragment key={g.index}>
                {g.word_indices.map((wi, localPos) => {
                  const w = guide.words[wi];
                  if (!w) return null;
                  const isPrim = w.stress_level === "primary";
                  const isSec = w.stress_level === "secondary";
                  const isWeak = w.stress_level === "weak";
                  const isNuc = w.is_nucleus;
                  const isLastWordInGroup = localPos === g.word_indices.length - 1;
                  const link = !isLastWordInGroup ? w.link_after : null;

                  // Keep word + its trailing connector/slash in one inline-flex unit so
                  // neither boundary arcs nor "/" slashes ever orphan at the start of a line!
                  return (
                    <span
                      key={wi}
                      onMouseEnter={() => setHoveredGroupIdx(g.index)}
                      onMouseLeave={() => setHoveredGroupIdx(null)}
                      onClick={activateGroup}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          activateGroup();
                        }
                      }}
                      role={guide.has_timing ? "button" : undefined}
                      tabIndex={guide.has_timing ? 0 : undefined}
                      title={
                        aiNote
                          ? `意群 ${g.index + 1}：${aiNote.tip}`
                          : guide.has_timing
                          ? `意群 ${g.index + 1} · ${g.tone_label}（点击播放）`
                          : undefined
                      }
                      className={`inline-flex items-start rounded-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                        guide.has_timing ? "cursor-pointer" : ""
                      } ${
                        activeGroupIdx === g.index
                          ? "bg-sky-50"
                          : isHighlighted
                          ? "bg-slate-100/80"
                          : ""
                      }`}
                    >
                      {/* Fixed 3-row word cell: [18px annotation] / [24px word] / [17px IPA] */}
                      <span
                        className={`grid justify-items-center px-1 ${
                          showIpa
                            ? "grid-rows-[18px_24px_17px]"
                            : "grid-rows-[18px_24px]"
                        }`}
                      >
                        {/* Row 1: Unified calm sky intonation arrow on nucleus OR stress dot */}
                        <span className="flex h-[18px] items-end justify-center">
                          {isNuc && guide.has_timing && tone !== "unknown" ? (
                            <span
                              className={`text-[15px] font-bold leading-none ${
                                tone === "level" ? "text-slate-400" : "text-sky-700"
                              }`}
                              title={g.tone_label}
                            >
                              {g.intonation.arrow}
                            </span>
                          ) : isPrim ? (
                            <span
                              className="mb-[5px] block h-[4px] w-[4px] rounded-full bg-slate-700"
                              aria-hidden="true"
                            />
                          ) : isSec ? (
                            <span
                              className="mb-[5px] block h-[3px] w-[3px] rounded-full bg-slate-400"
                              aria-hidden="true"
                            />
                          ) : null}
                        </span>

                        {/* Row 2: Crisp 17px English word */}
                        <span
                          className={`flex h-[24px] items-center whitespace-nowrap text-[17px] leading-[24px] tracking-[-0.012em] ${
                            isNuc
                              ? "font-bold text-slate-950 underline decoration-sky-500 decoration-[1.5px] underline-offset-[3px]"
                              : isPrim
                              ? "font-semibold text-slate-900"
                              : isWeak
                              ? "font-normal text-slate-500"
                              : "font-medium text-slate-800"
                          }`}
                        >
                          {w.word}
                          {w.punct && <span className="font-normal text-slate-500">{w.punct}</span>}
                        </span>

                        {/* Row 3: Accessible 12px Cambridge-style US IPA (always reserves row height when showIpa=true) */}
                        {showIpa && (
                          <span
                            className={`font-ipa flex h-[17px] items-center whitespace-nowrap text-[12px] leading-[17px] ${
                              isNuc
                                ? "font-medium text-slate-700"
                                : isWeak
                                ? "text-slate-500"
                                : "text-slate-600"
                            }`}
                          >
                            {w.ipa ? `/${w.ipa}/` : ""}
                          </span>
                        )}
                      </span>

                      {/* Connected-speech link marker locked to Row 2 (English baseline) */}
                      {link && (
                        <span
                          title={`${link.label}（规则提示）`}
                          className={`mt-[18px] flex h-[24px] w-[11px] shrink-0 items-end justify-center pb-[2px] text-[11px] font-bold leading-none ${
                            link.kind === "flap_t"
                              ? "text-amber-700"
                              : link.kind === "stop_unreleased"
                              ? "text-rose-600"
                              : "text-slate-400"
                          }`}
                        >
                          {link.badge}
                        </span>
                      )}

                      {/* Thought-group slash divider locked to Row 2 of the group's LAST word — never orphans! */}
                      {isLastWordInGroup && !isLastGroup && (
                        <span
                          title={g.pause_after_ms ? `停顿 ${Math.round(g.pause_after_ms)} ms` : "意群停顿"}
                          className={`mt-[18px] flex h-[24px] shrink-0 select-none items-center px-[6px] font-mono text-[16px] font-medium leading-none ${
                            isLongPause ? "text-sky-600" : "text-slate-300"
                          }`}
                        >
                          {isLongPause ? "//" : "/"}
                        </span>
                      )}
                    </span>
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>

        {/* Calm Inline Legend */}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-sky-700">↗ ↘</span> 升降起始词
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-slate-400">→</span> 平稳延续
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-[4px] w-[4px] rounded-full bg-slate-700" /> 实测重读
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-rose-600">‿</span> 失爆候选
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-amber-700">ɾ</span> 闪音候选
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-slate-400">‿</span> 辅元连读
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-mono text-slate-400">/</span> 短停 <span className="font-mono text-sky-600">//</span> 长停
          </span>
        </div>
      </div>
      )}

      {/* Gemini Native-Audio Reading Guide */}
      {aiParsed && (
        <div className="space-y-3 rounded-2xl border border-violet-200/80 bg-violet-50/40 p-4">
          {aiParsed.overall_feel && (
            <div className="text-[13px] leading-relaxed text-violet-950">
              <span className="mr-2 inline-flex items-center gap-1 rounded bg-violet-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                <Sparkles className="h-2.5 w-2.5" />
                原声总评
              </span>
              {aiParsed.overall_feel}
            </div>
          )}

          {aiParsed.key_traps && aiParsed.key_traps.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {aiParsed.key_traps.map((t, i) => (
                <div key={i} className="rounded-xl bg-white px-3 py-2 text-[12px] ring-1 ring-violet-200/70">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">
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
                <span className="text-[11px] font-semibold text-violet-700">先练词：</span>
                {aiParsed.focus_words.map((fw, i) => (
                  <span
                    key={i}
                    title={fw.drill}
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[11.5px] text-slate-800 ring-1 ring-violet-200"
                  >
                    <span className="font-semibold">{fw.word}</span>
                    {fw.ipa && <span className="font-ipa text-[11px] text-sky-700">{fw.ipa}</span>}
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
                className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-700 hover:underline"
              >
                {showGroupNotes ? "收起逐意群导读" : `逐意群导读 (${aiParsed.group_notes.length})`}
                {showGroupNotes ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            )}
          </div>

          {showGroupNotes && aiParsed.group_notes && aiParsed.group_notes.length > 0 && (
            <div className="space-y-1.5 border-t border-violet-200/70 pt-2.5 text-[12px]">
              {aiParsed.group_notes.map((n, i) => (
                <div key={i} className="flex items-start gap-2 text-slate-700">
                  <span className="mt-0.5 shrink-0 font-mono text-[10.5px] font-semibold text-violet-600">
                    {String(n.group).padStart(2, "0")}
                  </span>
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1 py-0.5 text-[9.5px] font-semibold ${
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
