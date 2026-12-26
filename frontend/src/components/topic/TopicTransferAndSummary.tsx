import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  HelpCircle,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Undo2,
  XCircle,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import { useVoiceCapture } from "../../hooks/useVoiceCapture";
import { WEAKNESS_CATEGORY_LABELS, type TopicUnit } from "../../types/topics";

interface TopicTransferViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  onUnitUpdated: (u: TopicUnit) => void;
  onFinishUnit: () => void;
  onBackDrillOrReview: () => void;
  onError: (err: unknown) => void;
}

export const TopicTransferView: React.FC<TopicTransferViewProps> = ({
  unit,
  audioFocus,
  onUnitUpdated,
  onFinishUnit,
  onBackDrillOrReview,
  onError,
}) => {
  const transfers = unit.snapshot.transfers || [];
  const activeTransfer = transfers[transfers.length - 1] || null;

  const [showHint, setShowHint] = useState(Boolean(activeTransfer?.hint_revealed || activeTransfer?.used_hint));
  const [revealingHint, setRevealingHint] = useState(false);
  const [answerText, setAnswerText] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const unitRef = useRef(unit);
  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  const draft =
    unit.snapshot.drafts_by_purpose?.transfer ||
    (unit.snapshot.draft?.purpose === "transfer" ? unit.snapshot.draft : null);

  useEffect(() => {
    if (draft?.raw) setAnswerText(draft.raw);
  }, [draft?.draft_id, draft?.raw]);

  useEffect(() => {
    setShowHint(Boolean(activeTransfer?.hint_revealed || activeTransfer?.used_hint));
  }, [activeTransfer?.id, activeTransfer?.hint_revealed, activeTransfer?.used_hint]);

  const handleRevealHint = async () => {
    if (!activeTransfer || showHint || revealingHint) return;
    setRevealingHint(true);
    try {
      const res = await topicsApi.revealTransferHint(unit.id, activeTransfer.id, unit.revision);
      onUnitUpdated(res.unit);
      setShowHint(true);
    } catch (err) {
      onError(err);
    } finally {
      setRevealingHint(false);
    }
  };

  const handleVoiceCaptured = useCallback(
    async (file: File) => {
      const cur = unitRef.current;
      setBusy(true);
      try {
        const uploaded = await topicsApi.uploadDraft(cur.id, file, "transfer", cur.revision);
        if (uploaded.unit) onUnitUpdated(uploaded.unit);
        try {
          const asr = await topicsApi.transcribeDraft(cur.id, uploaded.draft_id, "auto");
          setAnswerText(asr.raw);
          if (asr.unit) onUnitUpdated(asr.unit);
        } catch (asrErr) {
          onError(asrErr);
          if (!uploaded.unit) {
            const fresh = await topicsApi.getTopic(cur.id);
            onUnitUpdated(fresh);
          }
        }
      } catch (err) {
        onError(err);
      } finally {
        setBusy(false);
      }
    },
    [onError, onUnitUpdated]
  );

  // R02 fix: shared voice capture controller guarantees Esc/blur/unmount stops tracks with zero leaks & zero uploads!
  const voice = useVoiceCapture({
    audioFocus,
    maxSeconds: 60,
    minMs: 300,
    filePrefix: "transfer",
    onCaptured: (file) => void handleVoiceCaptured(file),
  });

  const handleSubmitTransfer = async () => {
    if (!activeTransfer || !answerText.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await topicsApi.submitTransferAnswer(
        unit.id,
        activeTransfer.id,
        {
          draft_id: draft?.draft_id || null,
          text: draft ? null : answerText.trim(),
          edited: draft ? answerText.trim() : null,
          used_hint: showHint,
        },
        unit.revision
      );
      onUnitUpdated(res.unit);
      setAnswerText("");
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateNewPrompt = async () => {
    setBusy(true);
    try {
      const res = await topicsApi.createTransfer(unit.id, {}, unit.revision);
      onUnitUpdated(res.unit);
      setShowHint(false);
      setAnswerText("");
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!activeTransfer) {
    return (
      <div className="studio-card mx-auto max-w-2xl p-6 text-center">
        <p className="text-sm text-slate-600">准备好收起原稿，换一个生活场景脱稿说 15–30 秒吗？</p>
        <button
          type="button"
          disabled={busy}
          onClick={handleCreateNewPrompt}
          className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          生成脱稿新问题
        </button>
      </div>
    );
  }

  const fb = activeTransfer.feedback;
  const hasSubmitted = Boolean(fb && activeTransfer.answer_text);

  return (
    <div className="mx-auto max-w-[1152px] pb-20">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <button type="button" onClick={onBackDrillOrReview} className="min-h-[36px] font-medium text-sky-700 hover:underline">
          ← 返回复盘
        </button>
        {/* F32 fix: hide '跳过换题' once the learner has submitted & received feedback */}
        {!hasSubmitted && (
          <button type="button" onClick={onFinishUnit} className="min-h-[36px] text-slate-500 hover:text-slate-800 hover:underline">
            跳过换题，查看小结
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
        <article className="studio-card p-5 sm:p-8">
          <div className="text-xs font-semibold text-sky-700">脱稿换题练习 · 已收起原稿与目标答案</div>
          <h1 tabIndex={-1} className="mt-2 text-2xl font-bold text-slate-900">
            换个新场景试试看
          </h1>
          {activeTransfer.scenario_zh && <p className="mt-1 text-xs text-slate-500">{activeTransfer.scenario_zh}</p>}

          <div className="mt-5 rounded-2xl bg-[#f4f6f9] p-5">
            <div className="text-xs text-slate-500">新问题</div>
            <p lang="en" className="mt-1.5 text-xl font-medium leading-relaxed text-slate-900">
              {activeTransfer.question}
            </p>
          </div>

          <div className="mt-4">
            {showHint ? (
              <div className="border-l-[3px] border-sky-400 pl-3 text-sm text-slate-700">
                <strong className="block text-xs text-sky-800">起手式 · 已看提示</strong>
                <span lang="en">{activeTransfer.hint_starter || "For me, ..."}</span>
              </div>
            ) : (
              <button
                type="button"
                disabled={revealingHint}
                onClick={() => void handleRevealHint()}
                className="inline-flex min-h-[38px] items-center gap-1 text-xs font-medium text-sky-700 hover:underline disabled:opacity-50"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                {revealingHint ? "记录中…" : "看起手式（如实标记“借助提示”，不扣分）"}
              </button>
            )}
          </div>

          {voice.error && (
            <div role="alert" className="mt-3 rounded-xl bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
              {voice.error}
            </div>
          )}

          {/* Voice + text response area */}
          <div className="mt-5 space-y-3 border-t border-slate-100 pt-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (voice.recording) voice.stop(false);
                  else void voice.start();
                }}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white ${
                  voice.recording ? "bg-rose-600" : "bg-sky-600 hover:bg-sky-700"
                }`}
              >
                {voice.recording ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-4 w-4" />}
                {voice.recording ? `停止录音 (${voice.seconds}s / 60s)` : busy ? "识别中…" : "录音脱稿回答 (15–30s)"}
              </button>
              {voice.recording && (
                <button type="button" onClick={() => voice.stop(true)} className="studio-action min-h-[44px]">
                  取消 (Esc)
                </button>
              )}
              {draft?.audio_url && (
                <button
                  type="button"
                  onClick={() => audioFocus.playUrl(`tr-draft:${draft.draft_id}`, draft.audio_url)}
                  className="studio-action min-h-[44px]"
                >
                  <Play className="h-3.5 w-3.5" />
                  回听刚才录的
                </button>
              )}
            </div>

            <textarea
              rows={3}
              value={answerText}
              onChange={(e) => setAnswerText(e.target.value)}
              placeholder="录音后会自动填入，也可以直接输入你的英文回答…"
              className="studio-input w-full px-3.5 py-2.5 text-base"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting || !answerText.trim()}
                onClick={handleSubmitTransfer}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {hasSubmitted ? "再提交一次新回答" : "提交脱稿回答"}
              </button>
            </div>
          </div>

          {/* F08 fix: Three-state transfer feedback (clear / needs_work / unevaluated — NEVER fake clear=true!) */}
          {hasSubmitted && fb && (
            <div
              className={`mt-6 rounded-2xl border p-4 text-sm ${
                fb.clear === true
                  ? "border-emerald-200 bg-emerald-50/50"
                  : fb.clear === false
                  ? "border-amber-200 bg-amber-50/50"
                  : "border-slate-200 bg-slate-50"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong
                  className={`flex items-center gap-1.5 ${
                    fb.clear === true
                      ? "text-emerald-800"
                      : fb.clear === false
                      ? "text-amber-800"
                      : "text-slate-700"
                  }`}
                >
                  {fb.clear === true ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <AlertCircle className="h-4 w-4" />
                  )}
                  {fb.clear === true
                    ? "意思讲清楚了"
                    : fb.clear === false
                    ? "还可以说得更清楚一点"
                    : "回答已保存（未评测）"}
                  {activeTransfer.used_hint && (
                    <span className="rounded bg-white px-2 py-0.5 text-[11px] font-normal text-slate-600 ring-1 ring-slate-200">
                      借助提示
                    </span>
                  )}
                </strong>
                {activeTransfer.audio_url && (
                  <button
                    type="button"
                    onClick={() => audioFocus.playUrl(`tr-ans:${activeTransfer.id}`, activeTransfer.audio_url!)}
                    className="text-xs font-medium text-sky-700 hover:underline"
                  >
                    ▶ 回听本次录音
                  </button>
                )}
              </div>
              {fb.error_tags && fb.error_tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {fb.error_tags.map((tag) => (
                    <span key={tag} className="rounded bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                      {WEAKNESS_CATEGORY_LABELS[tag] || tag}
                    </span>
                  ))}
                </div>
              )}
              {fb.concise_spoken && (
                <div className="mt-2 rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-slate-200">
                  <span className="font-semibold text-slate-500">最简洁口语版：</span>
                  <span lang="en" className="ml-1 font-medium text-slate-900">{fb.concise_spoken}</span>
                </div>
              )}
              <p className="mt-1.5 text-slate-800">{fb.verdict_zh}</p>
              {fb.evidence_span && (
                <p className="mt-1 text-xs text-slate-600">
                  有效片段：<code className="rounded bg-white px-1.5 py-0.5 text-sky-900">{fb.evidence_span}</code>
                </p>
              )}
              {fb.suggestion_zh && <p className="mt-1 text-xs text-slate-600">小建议：{fb.suggestion_zh}</p>}
              <p className="mt-2 text-[11px] text-slate-500">
                注：当场换题只记录这次表达清晰度，不计入跨日口语掌握次数。
              </p>
            </div>
          )}
        </article>

        <aside className="studio-card p-5 lg:sticky lg:top-[72px]">
          <h2 className="text-base font-semibold text-slate-900">说你自己的经历</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            想到什么就说什么，不用背刚才的原句。这次只看你能不能把意思讲清楚。
          </p>
          <div className="mt-5 space-y-2">
            {hasSubmitted && (
              <button
                type="button"
                onClick={onFinishUnit}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
              >
                完成并查看本次小结
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            <button type="button" onClick={handleCreateNewPrompt} disabled={busy} className="studio-action min-h-[42px] w-full text-xs">
              <RotateCcw className="h-3.5 w-3.5" />
              换一个新问题再试
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};

// ---- S07 & S08 Summary + V2.2 Cross-Topic Reuse Settlement ----

interface TopicSummaryViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  onUnitUpdated: (u: TopicUnit) => void;
  onStartNewTopic: () => void;
  onContinueNewUnitSameTopic: () => void;
  onOpenExpressionBank: () => void;
  onError: (err: unknown) => void;
}

export const TopicSummaryView: React.FC<TopicSummaryViewProps> = ({
  unit,
  audioFocus,
  onUnitUpdated,
  onStartNewTopic,
  onContinueNewUnitSameTopic,
  onOpenExpressionBank,
  onError,
}) => {
  const summary = unit.snapshot.summary;
  const settlement = unit.snapshot.settlement;
  const savedItems = unit.snapshot.saved_items || [];
  const hasChatTurns = unit.snapshot.chat.turns.some((t) => t.role === "learner" && !t.excluded);

  const [settling, setSettling] = useState(false);
  const settledOnceRef = useRef<string | null>(null);

  useEffect(() => {
    if (hasChatTurns && !settlement && settledOnceRef.current !== unit.id) {
      settledOnceRef.current = unit.id;
      void runSettle();
    }
  }, [unit.id, hasChatTurns, settlement]);

  const runSettle = async () => {
    setSettling(true);
    try {
      await topicsApi.settleTopic(unit.id);
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
    } catch (err) {
      onError(err);
    } finally {
      setSettling(false);
    }
  };

  // F21 fix: reload authoritative unit state after dismiss/undo instead of stale local Map
  const handleDismissHit = async (expressionId: string, eventId: string, undo: boolean) => {
    try {
      await topicsApi.dismissExpressionEvent(expressionId, eventId, {
        reason: "user_marked_false_positive",
        undo,
      });
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
    } catch (err) {
      onError(err);
    }
  };

  const isReadOnly = summary?.outcome === "read" || (!hasChatTurns && !summary?.transfer_answer);

  return (
    <div className="mx-auto max-w-[1152px] pb-16">
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
        <article className="studio-card space-y-5 p-5 sm:p-8">
          <div className="text-xs font-semibold text-emerald-700">
            本次小结 · {isReadOnly ? "只读输入已完成" : summary?.transfer_used_hint ? "借助提示完成" : "已完成本次练习"}
          </div>
          <h1 tabIndex={-1} className="text-2xl font-bold text-slate-900">
            {unit.title}
          </h1>

          {isReadOnly ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-600">
                本次只完成了阅读输入，原文与收藏已保留。随时可以从「材料与记录 → 主题记录」基于这篇另开对话。
              </p>
              {savedItems.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-700">本次收藏的表达 ({savedItems.length})</h3>
                  {savedItems.map((it) => (
                    <div key={`${it.expression_id}-${it.source_id}`} className="rounded-xl bg-slate-50 p-3 text-xs">
                      <strong className="text-sky-900">{it.pattern}</strong>
                      <span className="ml-2 text-slate-500">{it.meaning_zh}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {summary?.initial_quote && (
                <div className="rounded-2xl bg-[#f4f6f9] p-4">
                  <div className="text-xs text-slate-500">最初对话原话</div>
                  <p lang="en" className="mt-1 text-base text-slate-900">{summary.initial_quote}</p>
                </div>
              )}
              {summary?.transfer_answer && (
                <div className="rounded-2xl bg-[#edf5ff] p-4">
                  <div className="text-xs text-sky-800">
                    换题脱稿回答{summary.transfer_used_hint ? "（借助提示）" : ""}
                  </div>
                  <p lang="en" className="mt-1 text-base text-slate-900">{summary.transfer_answer}</p>
                  {summary.transfer_feedback?.verdict_zh && (
                    <p className="mt-2 text-xs text-slate-600">{summary.transfer_feedback.verdict_zh}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* V2.2 Cross-Topic Reuse Evidence Reveal (S08) */}
          {hasChatTurns && (
            <div className="border-t border-slate-200 pt-5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <Sparkles className="h-4 w-4 text-emerald-600" />
                  跨主题旧表达独立复用核对
                </h2>
                <button
                  type="button"
                  disabled={settling}
                  onClick={runSettle}
                  className="text-xs font-medium text-sky-700 hover:underline"
                >
                  {settling ? "核对中…" : "重新核对"}
                </button>
              </div>

              {settling ? (
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                  正在检查本次原话是否独立用上了以前学过的表达…
                </div>
              ) : settlement && settlement.hits.length > 0 ? (
                <div className="space-y-3">
                  {settlement.hits.map((h) => {
                    const isDismissed = Boolean(h.dismissed);
                    return (
                      <div
                        key={h.event_id}
                        className={`rounded-xl border p-4 text-xs ${
                          isDismissed
                            ? "border-slate-200 bg-slate-50 opacity-70"
                            : "border-emerald-200 bg-emerald-50/50"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-semibold text-emerald-900">
                            {h.progress?.pattern || h.expression_id}
                            <span className="ml-2 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                              独立复用 {h.progress?.independent_days ?? 0} / 3 天
                              {h.progress?.state === "mastered"
                                ? " · 已掌握"
                                : h.progress?.needs_cross_topic
                                ? " · 再换个场景试试"
                                : ""}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {h.audio_id && !h.audio_cleared && (
                              <button
                                type="button"
                                onClick={() =>
                                  audioFocus.playUrl(
                                    `hit:${h.event_id}`,
                                    `/api/topics/${encodeURIComponent(unit.id)}/audio/${encodeURIComponent(h.audio_id!)}`
                                  )
                                }
                                className="inline-flex min-h-[32px] items-center gap-1 font-medium text-sky-700 hover:underline"
                              >
                                <Play className="h-3 w-3" />
                                回听原话
                              </button>
                            )}
                            {isDismissed ? (
                              <button
                                type="button"
                                onClick={() => handleDismissHit(h.expression_id, h.event_id, true)}
                                className="inline-flex min-h-[32px] items-center gap-1 text-sky-700 hover:underline"
                              >
                                <Undo2 className="h-3 w-3" />
                                撤销误判
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleDismissHit(h.expression_id, h.event_id, false)}
                                className="inline-flex min-h-[32px] items-center gap-1 text-slate-500 hover:text-rose-700"
                              >
                                <XCircle className="h-3 w-3" />
                                标为误判
                              </button>
                            )}
                          </div>
                        </div>
                        <p lang="en" className="mt-1.5 text-sm text-slate-900">
                          “{h.quote}”
                        </p>
                        <p className="mt-1 text-slate-600">
                          命中片段：<code className="rounded bg-white px-1 py-0.5 text-emerald-800">{h.span}</code> · {h.reason_zh}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  本次没有命中新的到期旧表达，无妨——聊天以自然表达想法为主，留给下次合适的话题即可。
                </p>
              )}
            </div>
          )}
        </article>

        <aside className="studio-card p-5 lg:sticky lg:top-[72px]">
          <h2 className="text-base font-semibold text-slate-900">留给下一次</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            当天跟读与换题不计入掌握次数；未来至少 3 个不同自然日、且跨不同话题独立用对，才算真正掌握。
          </p>
          <div className="mt-4 space-y-2 text-xs text-slate-600">
            <div>对话轮数：{summary?.learner_rounds ?? 0} 轮</div>
            <div>发音精修：{summary?.drills_count ?? unit.snapshot.drills.length} 句</div>
            <div>收藏表达：{savedItems.length} 条</div>
          </div>
          <div className="mt-5 space-y-2">
            <button
              type="button"
              onClick={onStartNewTopic}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
            >
              回到主题主页
              <ArrowRight className="h-4 w-4" />
            </button>
            <button type="button" onClick={onContinueNewUnitSameTopic} className="studio-action min-h-[42px] w-full text-xs">
              基于这篇另开对话
            </button>
            <button type="button" onClick={onOpenExpressionBank} className="studio-action min-h-[42px] w-full text-xs">
              查看个人表达库
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};
