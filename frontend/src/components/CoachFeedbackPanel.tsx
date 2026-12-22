import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  AudioLines,
  Copy,
  Headphones,
  KeyRound,
  Loader2,
  Save,
  Send,
  Sparkles,
  Square,
  TrendingUp,
  Volume2,
} from "lucide-react";
import { api } from "../api";
import type {
  CoachingReport,
  FullAudioReviewParsed,
  ProgressJudgeParsed,
} from "../types";

interface CoachFeedbackPanelProps {
  sessionId: number;
  mode: "feedback" | "story";
  draft: string;
  onDraftChange: (next: string) => void;
  parsedCoachingReport: CoachingReport | null;
  previewMode: boolean;
  onTogglePreview: () => void;
  autoSavedAt: string | null;
  saving: boolean;
  aiLoading: string | null;
  llmReady: boolean;
  geminiReady: boolean;
  azureReady: boolean;
  siyuanReady: boolean;
  isRecording: boolean;
  ttsBusyKey: string | null;
  ttsPlayingKey: string | null;
  onCopyPrompt: (kind: "coaching" | "next_story" | "siyuan_md") => void;
  onPushSiYuan: () => void;
  onAiGenerate: (kind: "coaching" | "next_story", options?: { attachAudio?: boolean }) => void;
  onSaveText: () => void;
  onPlayMinimalPair: (a: string, b?: string) => void;
  onGoSettings: () => void;
}

export const CoachFeedbackPanel: React.FC<CoachFeedbackPanelProps> = ({
  sessionId,
  mode,
  draft,
  onDraftChange,
  parsedCoachingReport,
  previewMode,
  onTogglePreview,
  autoSavedAt,
  saving,
  aiLoading,
  llmReady,
  geminiReady,
  azureReady,
  siyuanReady,
  isRecording,
  ttsBusyKey,
  ttsPlayingKey,
  onCopyPrompt,
  onPushSiYuan,
  onAiGenerate,
  onSaveText,
  onPlayMinimalPair,
  onGoSettings,
}) => {
  const reviewingCoach = previewMode && mode === "feedback" && Boolean(parsedCoachingReport);
  const [fullReviewLoading, setFullReviewLoading] = useState(false);
  const [fullReview, setFullReview] = useState<FullAudioReviewParsed | null>(null);
  const [progressLoading, setProgressLoading] = useState(false);
  const [progressJudge, setProgressJudge] = useState<ProgressJudgeParsed | null>(null);
  const [nativeErr, setNativeErr] = useState<string | null>(null);

  useEffect(() => {
    setFullReview(null);
    setProgressJudge(null);
    setNativeErr(null);
  }, [sessionId]);

  const handleFullAudioReview = async () => {
    if (fullReviewLoading) return;
    setNativeErr(null);
    setFullReviewLoading(true);
    try {
      const res = await api.fullAudioReview(sessionId);
      setFullReview(res.parsed);
    } catch (err) {
      setNativeErr(err instanceof Error ? err.message : "整段双轨直听失败");
    } finally {
      setFullReviewLoading(false);
    }
  };

  const handleProgressJudge = async () => {
    if (progressLoading) return;
    setNativeErr(null);
    setProgressLoading(true);
    try {
      const res = await api.progressJudge(sessionId);
      setProgressJudge(res.parsed);
    } catch (err) {
      setNativeErr(err instanceof Error ? err.message : "三轨进步验收失败");
    } finally {
      setProgressLoading(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
      <div className={`${reviewingCoach ? "order-last" : ""} flex flex-wrap items-center gap-1.5`}>
        <button
          type="button"
          onClick={() => onCopyPrompt(mode === "feedback" ? "coaching" : "next_story")}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
        >
          <Copy className="h-3 w-3" />
          {mode === "feedback" ? "复制点评 Prompt" : "复制微故事 Prompt"}
        </button>
        <button
          type="button"
          onClick={() => onCopyPrompt("siyuan_md")}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-600 hover:border-sky-300"
        >
          复制思源 MD
        </button>
        {siyuanReady ? (
          <button
            type="button"
            onClick={onPushSiYuan}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
          >
            <Send className="h-3 w-3" />
            同步思源
          </button>
        ) : (
          <button
            type="button"
            onClick={onPushSiYuan}
            title="请先在插件设置填写思源 API Token 与目标笔记本"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-600 hover:border-emerald-300 hover:text-emerald-700"
          >
            <Send className="h-3 w-3" />
            同步思源
          </button>
        )}
      </div>

      {llmReady ? (
        reviewingCoach ? (
          <div className="order-last flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2">
            <button
              type="button"
              disabled={!!aiLoading}
              onClick={() => onAiGenerate("coaching")}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-violet-700 hover:bg-violet-50 disabled:opacity-50"
            >
              {aiLoading === "coaching" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              重新生成文本卡
            </button>
            {geminiReady && (
              <button
                type="button"
                disabled={!!aiLoading}
                onClick={() => onAiGenerate("coaching", { attachAudio: true })}
                title="自动截取 Top 2 重点词的原声与模仿 1–2s 音频 + Azure JSON 一并发送给 Gemini"
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
              >
                {aiLoading === "coaching_audio" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <AudioLines className="h-3 w-3" />
                )}
                音频复诊 (Gemini)
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              disabled={!!aiLoading}
              onClick={() => onAiGenerate(mode === "feedback" ? "coaching" : "next_story")}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
            >
              {aiLoading === "coaching" || aiLoading === "next_story" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {mode === "feedback" ? "AI 生成 4 字段教练卡" : "AI 生成下期练习稿"}
            </button>
            {mode === "feedback" && geminiReady && (
              <button
                type="button"
                disabled={!!aiLoading}
                onClick={() => onAiGenerate("coaching", { attachAudio: true })}
                title="自动截取 Top 2 重点词的原声与模仿 1–2s 音频 + Azure JSON 一并发送给 Gemini"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
              >
                {aiLoading === "coaching_audio" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <AudioLines className="h-3.5 w-3.5" />
                )}
                音频切片双锚定诊断（Gemini）
              </button>
            )}
          </div>
        )
      ) : (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
          <span className="flex items-center gap-1">
            <KeyRound className="h-3 w-3 text-sky-600" />
            贴给网页版 Gemini / GPT 后回填
          </span>
          <button
            type="button"
            onClick={onGoSettings}
            className="shrink-0 font-semibold text-sky-600 hover:text-sky-700"
          >
            配 Key →
          </button>
        </div>
      )}

      {/* Gemini Native-Audio Superpowers: Full Dual-Track Blindspot Review + 3-Track Progress Judge */}
      {mode === "feedback" && geminiReady && (
        <div className="space-y-2 rounded-xl border border-sky-200/80 bg-sky-50/40 p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={fullReviewLoading || progressLoading}
              onClick={() => void handleFullAudioReview()}
              title="把整段参考原声 + 整段你的模仿直接发给 Gemini，专抓 Azure 听不出来的洋味、连读、情绪与词尾拖音"
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
            >
              {fullReviewLoading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Headphones className="h-3 w-3" />
              )}
              {fullReviewLoading ? "整段听音中…" : "整段双轨直听"}
            </button>
            <button
              type="button"
              disabled={progressLoading || fullReviewLoading}
              onClick={() => void handleProgressJudge()}
              title="把参考原声 + 上一遍录音 + 这一遍最新录音三轨发给 Gemini，亲耳验收真实进步"
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-50 disabled:opacity-50"
            >
              {progressLoading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <TrendingUp className="h-3 w-3" />
              )}
              {progressLoading ? "三轨验收中…" : "对比上遍验收"}
            </button>
          </div>

          {nativeErr && (
            <p className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
              {nativeErr}
            </p>
          )}

          {fullReview && (
            <div className="space-y-2 rounded-lg bg-white p-2.5 text-xs ring-1 ring-sky-200/70">
              <div className="font-semibold text-sky-900">🎧 Gemini 整段听感诊断（Azure 盲区）</div>
              {fullReview.overall_verdict && (
                <p className="leading-relaxed text-slate-700">{fullReview.overall_verdict}</p>
              )}
              {fullReview.azure_blindspots && fullReview.azure_blindspots.length > 0 && (
                <div className="space-y-1.5">
                  {fullReview.azure_blindspots.map((b, i) => (
                    <div key={i} className="rounded-md bg-slate-50 p-2">
                      <div className="font-semibold text-slate-900">{b.phrase}</div>
                      <div className="mt-0.5 text-[11.5px] text-rose-700">{b.issue}</div>
                      <div className="mt-0.5 text-[11.5px] text-slate-600">{b.fix}</div>
                    </div>
                  ))}
                </div>
              )}
              {fullReview.personal_radar && fullReview.personal_radar.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {fullReview.personal_radar.map((pr, i) => (
                    <span
                      key={i}
                      title={pr.note}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium ring-1 ${
                        pr.status.includes("稳")
                          ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
                          : "bg-amber-50 text-amber-800 ring-amber-200"
                      }`}
                    >
                      <span>{pr.target}</span>
                      <span>· {pr.status}</span>
                    </span>
                  ))}
                </div>
              )}
              {fullReview.next_take_focus && (
                <div className="rounded-md bg-violet-50 px-2.5 py-1.5 text-[11.5px] font-medium text-violet-900">
                  下一遍只盯这一条：{fullReview.next_take_focus}
                </div>
              )}
            </div>
          )}

          {progressJudge && (
            <div className="space-y-2 rounded-lg bg-white p-2.5 text-xs ring-1 ring-emerald-200/80">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-emerald-900">📈 三轨进步验收</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    progressJudge.verdict_level === "improved"
                      ? "bg-emerald-100 text-emerald-800"
                      : progressJudge.verdict_level === "partial"
                      ? "bg-amber-100 text-amber-800"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {progressJudge.verdict_level === "improved"
                    ? "明显进步"
                    : progressJudge.verdict_level === "partial"
                    ? "局部改善"
                    : "与上遍接近"}
                </span>
              </div>
              {progressJudge.headline && (
                <p className="font-medium text-slate-800">{progressJudge.headline}</p>
              )}
              {progressJudge.improved && progressJudge.improved.length > 0 && (
                <ul className="space-y-1 text-[11.5px] text-emerald-800">
                  {progressJudge.improved.map((item, i) => (
                    <li key={i}>✓ {item}</li>
                  ))}
                </ul>
              )}
              {progressJudge.still_needs_work && progressJudge.still_needs_work.length > 0 && (
                <ul className="space-y-1 text-[11.5px] text-amber-800">
                  {progressJudge.still_needs_work.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
              )}
              {progressJudge.coach_next_step && (
                <div className="rounded-md bg-emerald-50 px-2.5 py-1.5 text-[11.5px] font-medium text-emerald-900">
                  下一步：{progressJudge.coach_next_step}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePreview}
            className="text-[11px] font-medium text-slate-500 hover:text-sky-600"
          >
            {previewMode ? "切换到编辑" : "Markdown 预览"}
          </button>
          {autoSavedAt && (
            <span className="text-[10px] text-emerald-600">已自动保存 {autoSavedAt}</span>
          )}
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={onSaveText}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
          保存
        </button>
      </div>

      {previewMode ? (
        mode === "feedback" && parsedCoachingReport ? (
          <div className="space-y-3">
            {parsedCoachingReport.summary && (
              <div className="border-l-2 border-violet-300 pl-3 text-[13px] leading-relaxed text-slate-700">
                <span className="mr-1.5 font-semibold text-sky-700">总评</span>
                {parsedCoachingReport.summary}
              </div>
            )}
            {parsedCoachingReport.cards.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">本次没有需要强行纠正的核心问题。</p>
            ) : (
              parsedCoachingReport.cards.map((card, cIdx) => (
                <div
                  key={`${card.word}-${cIdx}`}
                  className="studio-subcard space-y-3 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200/70 pb-2">
                    <span className="text-lg font-semibold text-slate-900">{card.word}</span>
                    {card.vector && (
                      <span className="font-ipa rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 ring-1 ring-rose-200">
                        {card.vector}
                      </span>
                    )}
                  </div>
                  <div className="space-y-3 text-[13px] leading-relaxed">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-500">听感偏差</div>
                      <p className="mt-0.5 text-slate-700">{card.perceived_error}</p>
                    </div>
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-500">发音动作</div>
                      <p className="mt-0.5 text-slate-700">{card.physical_anchor}</p>
                    </div>
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-500">母语干扰</div>
                      <p className="mt-0.5 text-slate-700">{card.l1_trap}</p>
                    </div>
                    {card.disagreement && card.disagreement.trim() && (
                      <div className="rounded-lg bg-violet-50 p-2 text-violet-800 ring-1 ring-violet-200">
                        <span className="font-semibold">与 Azure 线索有分歧：</span>
                        {card.disagreement}
                      </div>
                    )}
                    {card.minimal_pairs && card.minimal_pairs.length > 0 && (
                      <div className="border-t border-slate-200 pt-2">
                        <div className="mb-1.5 text-xs font-semibold text-slate-500">
                          最小对立词自测 · Azure TTS
                        </div>
                        <div className="space-y-1">
                          {card.minimal_pairs.map((mp, mpIdx) => {
                            const pairKey = `${mp.a}|${mp.b}`;
                            return (
                              <div
                                key={`${pairKey}-${mpIdx}`}
                                className="flex items-center justify-between gap-2 rounded-md bg-white px-2 py-1.5"
                              >
                                <div className="min-w-0">
                                  <span className="font-mono text-[11px] font-semibold text-slate-900">
                                    {mp.a} ↔ {mp.b}
                                  </span>
                                  {mp.tip && (
                                    <span className="ml-1.5 text-[10px] text-slate-500">{mp.tip}</span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  disabled={isRecording || !azureReady || ttsBusyKey !== null}
                                  onClick={() => onPlayMinimalPair(mp.a, mp.b)}
                                  title={azureReady ? "用 Azure 免费层 TTS 合成连读对比并缓存" : "请先配置 Azure Speech Key"}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-40"
                                >
                                  {ttsBusyKey === pairKey ? (
                                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                  ) : ttsPlayingKey === pairKey ? (
                                    <Square className="size-3 fill-current" />
                                  ) : (
                                    <Volume2 className="size-3" />
                                  )}
                                  {ttsPlayingKey === pairKey ? "停止" : "听词对"}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="studio-subcard markdown-body min-h-[300px] flex-1 overflow-y-auto p-3.5 text-xs">
            {draft.trim() ? (
              <ReactMarkdown>{draft}</ReactMarkdown>
            ) : (
              <p className="text-slate-400">暂无内容。粘贴回填后点「保存」即可长期留档。</p>
            )}
          </div>
        )
      ) : (
        <textarea
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          placeholder={
            mode === "feedback"
              ? "在此粘贴网页版 Gemini / ChatGPT / 真人老师的点评（支持 Markdown）..."
              : "在此粘贴或生成下期 30 秒定制练习微故事..."
          }
          className="studio-input min-h-[300px] flex-1 resize-y p-3 font-mono text-xs leading-relaxed"
        />
      )}
    </div>
  );
};
