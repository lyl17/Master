import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Settings,
  Volume2,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import type { DrillVariant, ReviewCard, TopicUnit, WordDiffOp } from "../../types/topics";

interface TopicReviewViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  initialFocusId?: string | null;
  onUnitUpdated: (u: TopicUnit) => void;
  onLaunchDrill: (
    queue: { source_id: string; variant: DrillVariant; confirmed?: boolean }[]
  ) => Promise<void>;
  onSkipToTransfer: (cardId?: string) => void;
  onFinishHere: () => void;
  onGoSettings?: () => void;
  onError: (err: unknown) => void;
}

const TAG_ZH_MAP: Record<string, string> = {
  verb_pattern: "动词搭配",
  tense: "时态一致",
  preposition: "介词用法",
  article: "冠词与单复数",
  word_choice: "选词地道度",
  word_order: "语序结构",
  clause: "从句衔接",
  expression: "自然表达",
};

function renderPunctuationAwareDiff(ops: WordDiffOp[]) {
  return ops.map((op, i) => {
    const needsSpaceBefore = i > 0 && !/^[,.;:!?)\]}]/.test(op.text);
    const space = needsSpaceBefore ? " " : "";
    if (op.op === "del") {
      return (
        <React.Fragment key={i}>
          {space}
          <del className="text-[#9d3340] line-through decoration-1">{op.text}</del>
        </React.Fragment>
      );
    }
    if (op.op === "ins") {
      return (
        <React.Fragment key={i}>
          {space}
          <ins className="rounded bg-[#deecff] px-1 text-[#194e9f] no-underline">{op.text}</ins>
        </React.Fragment>
      );
    }
    return (
      <React.Fragment key={i}>
        {space}
        <span>{op.text}</span>
      </React.Fragment>
    );
  });
}

export const TopicReviewView: React.FC<TopicReviewViewProps> = ({
  unit,
  audioFocus,
  initialFocusId,
  onUnitUpdated,
  onLaunchDrill,
  onSkipToTransfer,
  onFinishHere,
  onGoSettings,
  onError,
}) => {
  const review = unit.snapshot.review;
  const turns = unit.snapshot.chat.turns || [];
  const cards = review?.cards || [];
  const praiseTurns = review?.praise_turns || [];
  const focusFeedback = review?.focus_feedback || [];
  const ttsReady = Boolean(unit.capabilities?.tts_ready);

  const [activeCardIdx, setActiveCardIdx] = useState(() => {
    if (initialFocusId) {
      const idx = cards.findIndex((c) => c.id === initialFocusId);
      if (idx >= 0) return idx;
    }
    return 0;
  });
  const [selectedVariantByCard, setSelectedVariantByCard] = useState<Record<string, DrillVariant>>({});
  const [confirmedAltByCard, setConfirmedAltByCard] = useState<Record<string, boolean>>({});
  // R10 fix: multi-select queue is OPT-IN; when empty, primary CTA ALWAYS drills the currently viewed `activeCard`!
  const [multiQueueIds, setMultiQueueIds] = useState<string[]>([]);
  const [selectedPraiseTurnId, setSelectedPraiseTurnId] = useState<string | null>(
    cards.length === 0 && praiseTurns[0] ? praiseTurns[0].turn_id : null
  );

  // Sync activeCardIdx when returning from Studio with focusId
  useEffect(() => {
    if (initialFocusId) {
      const idx = cards.findIndex((c) => c.id === initialFocusId);
      if (idx >= 0) setActiveCardIdx(idx);
    }
  }, [initialFocusId, cards.length]);

  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [editTurnText, setEditTurnText] = useState("");
  const [regenerating, setRegenerating] = useState(false);
  const [drilling, setDrilling] = useState(false);

  const activeCard: ReviewCard | null = cards[activeCardIdx] || cards[0] || null;
  const effectiveIds = multiQueueIds.length > 0 ? multiQueueIds : activeCard ? [activeCard.id] : [];

  const getTurnById = (tid: string) => turns.find((t) => t.id === tid);
  const getQuestionForTurn = (tid: string) => {
    const t = getTurnById(tid);
    if (!t?.reply_to) return null;
    return turns.find((q) => q.id === t.reply_to) || null;
  };
  const getVariant = (cardId: string): DrillVariant => selectedVariantByCard[cardId] || "minimal";

  // F31 fix: validate confirmed_alt across EVERY card in the target queue!
  const unconfirmedCardIndex = effectiveIds.findIndex((cid) => {
    return getVariant(cid) === "confirmed_alt" && !confirmedAltByCard[cid];
  });

  const toggleQueue = (cardId: string) => {
    setMultiQueueIds((prev) => {
      if (prev.includes(cardId)) return prev.filter((x) => x !== cardId);
      if (prev.length >= 3) return prev;
      return [...prev, cardId];
    });
  };

  const handleSaveTurnCorrection = async (turnId: string, exclude = false) => {
    setRegenerating(true);
    try {
      const patched = await topicsApi.patchTurn(
        unit.id,
        turnId,
        exclude
          ? { excluded: true, reason: "user_excluded_misheard" }
          : { edited: editTurnText.trim(), reason: "user_corrected_asr" },
        unit.revision
      );
      // F07 fix: commit patched unit FIRST so even if review regeneration fails, saved turn edit isn't lost!
      onUnitUpdated(patched);
      setEditingTurnId(null);
      const validLeft = patched.snapshot.chat.turns.filter((t) => t.role === "learner" && !t.excluded);
      if (validLeft.length > 0) {
        const refreshed = await topicsApi.generateReview(unit.id, patched.revision);
        onUnitUpdated(refreshed);
        setActiveCardIdx(0);
        setMultiQueueIds([]);
      }
    } catch (err) {
      onError(err);
    } finally {
      setRegenerating(false);
    }
  };

  const handleRegenerateReview = async () => {
    setRegenerating(true);
    try {
      const refreshed = await topicsApi.generateReview(unit.id, unit.revision);
      onUnitUpdated(refreshed);
      setMultiQueueIds([]);
    } catch (err) {
      onError(err);
    } finally {
      setRegenerating(false);
    }
  };

  const handleStartDrills = async () => {
    if (drilling || review?.stale) return;
    setDrilling(true);
    try {
      if (cards.length > 0) {
        const queue = effectiveIds.map((id) => {
          const v = getVariant(id);
          return { source_id: id, variant: v, confirmed: v === "confirmed_alt" ? Boolean(confirmedAltByCard[id]) : false };
        });
        await onLaunchDrill(queue);
      } else if (selectedPraiseTurnId) {
        await onLaunchDrill([{ source_id: selectedPraiseTurnId, variant: "original" }]);
      }
    } catch (err) {
      onError(err);
    } finally {
      setDrilling(false);
    }
  };

  const handlePreviewTTS = (sourceId: string, variant: DrillVariant, confirmed = false) => {
    const key = `rev-tts:${sourceId}:${variant}`;
    void audioFocus.playAsync(key, async () => {
      try {
        const res = await topicsApi.synthesizeSpeech(unit.id, {
          source_id: sourceId,
          variant,
          voice: unit.capabilities?.default_voice,
          confirmed,
        });
        return res.audio_url;
      } catch (err) {
        onError(err);
        return null;
      }
    });
  };

  if (!review) {
    return (
      <div className="studio-card mx-auto max-w-2xl p-6 text-center">
        <p className="text-sm text-slate-600">还没有生成本轮对话的复盘。</p>
        <button
          type="button"
          disabled={regenerating}
          onClick={handleRegenerateReview}
          className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white"
        >
          {regenerating && <Loader2 className="h-4 w-4 animate-spin" />}
          生成复盘
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1152px] pb-24 lg:pb-10">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <div className="flex items-center gap-2">
          <span className="font-medium text-slate-700">{unit.title}</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px]">第 3 步 · 对话复盘</span>
          {review.stale && (
            <button
              type="button"
              onClick={handleRegenerateReview}
              disabled={regenerating}
              className="inline-flex min-h-[32px] items-center gap-1 rounded bg-amber-100 px-2.5 py-0.5 font-medium text-amber-900 hover:bg-amber-200"
            >
              <RefreshCw className={`h-3 w-3 ${regenerating ? "animate-spin" : ""}`} />
              原话已修订 · 点此刷新复盘（刷新前暂不可合成旧卡）
            </button>
          )}
        </div>
        <button type="button" onClick={onFinishHere} className="min-h-[36px] text-slate-500 hover:text-slate-800 hover:underline">
          今天先到这
        </button>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left: Primary Review Card or Zero-Error Praise Selection */}
        <article className="studio-card p-5 sm:p-8">
          {cards.length === 0 ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700">
                <CheckCircle2 className="h-5 w-5" />
                这次意思说清楚了，没有必须纠正的语法错误。想选哪一句练美音流畅度？
              </div>
              <div className="space-y-2.5">
                {praiseTurns.map((pt) => {
                  const turn = getTurnById(pt.turn_id);
                  const selected = selectedPraiseTurnId === pt.turn_id;
                  return (
                    <button
                      key={pt.turn_id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setSelectedPraiseTurnId(pt.turn_id)}
                      className={`block w-full rounded-xl border p-4 text-left transition ${
                        selected ? "border-sky-500 bg-sky-50" : "border-slate-200 bg-white hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span lang="en" className="text-base font-semibold text-slate-900">
                          {selected ? "✓ " : ""}
                          {pt.quote}
                        </span>
                        {turn?.audio_url && !turn.audio_cleared && (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              void audioFocus.playUrl(`praise:${pt.turn_id}`, turn.audio_url!);
                            }}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100"
                          >
                            <Play className="h-3 w-3" />
                            回听
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">{pt.reason_zh}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            activeCard && (() => {
              const turn = getTurnById(activeCard.turn_id);
              const variant = getVariant(activeCard.id);
              const altConfirmed = Boolean(confirmedAltByCard[activeCard.id]);
              const tagLabel =
                activeCard.category === "translation_help"
                  ? "中文求助"
                  : activeCard.category === "clarify"
                  ? "意思待确认"
                  : activeCard.category === "correct"
                  ? "表达正确 · 可选润色"
                  : TAG_ZH_MAP[activeCard.tag] || "语法与表达";
              return (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-sky-700">
                      对话复盘 · {cards.length} 处值得练（当前第 {activeCardIdx + 1} / {cards.length} 句）
                    </span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">{tagLabel}</span>
                  </div>

                  {activeCard.intent_zh && (
                    <h1 tabIndex={-1} className="text-xl font-bold text-slate-900 sm:text-2xl">
                      你想说的是「{activeCard.intent_zh}」
                    </h1>
                  )}

                  {/* Original quote with audio playback & punctuation-aware local diff */}
                  <div className="rounded-2xl bg-slate-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span>你的原话</span>
                      <div className="flex items-center gap-3">
                        {turn?.audio_url && !turn.audio_cleared && (
                          <button
                            type="button"
                            onClick={() => audioFocus.playUrl(`orig:${turn.id}`, turn.audio_url!)}
                            className="inline-flex min-h-[32px] items-center gap-1 font-medium text-sky-700 hover:underline"
                          >
                            <Play className="h-3.5 w-3.5" />
                            {audioFocus.playingKey === `orig:${turn.id}` ? "停止" : "回听原声"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTurnId(activeCard.turn_id);
                            setEditTurnText(activeCard.quote);
                          }}
                          className="inline-flex min-h-[32px] items-center gap-1 text-slate-500 hover:text-rose-700"
                        >
                          <Pencil className="h-3 w-3" />
                          这不是我说的 / 识别有误
                        </button>
                      </div>
                    </div>

                    {editingTurnId === activeCard.turn_id ? (
                      <div className="mt-2.5 space-y-2">
                        <textarea
                          rows={2}
                          value={editTurnText}
                          onChange={(e) => setEditTurnText(e.target.value)}
                          className="studio-input w-full px-3 py-2 text-sm"
                        />
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <button type="button" onClick={() => setEditingTurnId(null)} className="studio-action">
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={regenerating}
                            onClick={() => handleSaveTurnCorrection(activeCard.turn_id, true)}
                            className="studio-action text-rose-700"
                          >
                            排除本轮并重算
                          </button>
                          <button
                            type="button"
                            disabled={regenerating || !editTurnText.trim()}
                            onClick={() => handleSaveTurnCorrection(activeCard.turn_id, false)}
                            className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
                          >
                            保存校正并刷新复盘
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p lang="en" className="mt-2 text-lg leading-relaxed text-slate-900">
                        {activeCard.diff_minimal && activeCard.diff_minimal.length > 0
                          ? renderPunctuationAwareDiff(activeCard.diff_minimal)
                          : activeCard.quote}
                      </p>
                    )}
                  </div>

                  {/* Selectable variants */}
                  <div>
                    <h3 className="mb-2 text-sm font-semibold text-slate-900">选一句合成美音并进工作台精修</h3>
                    <div className="space-y-2.5">
                      <div
                        className={`rounded-xl border p-3.5 transition ${
                          variant === "minimal" ? "border-sky-500 bg-sky-50" : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedVariantByCard((p) => ({ ...p, [activeCard.id]: "minimal" }))}
                            className="flex-1 text-left"
                          >
                            <div lang="en" className="text-base font-semibold text-slate-900">
                              {variant === "minimal" ? "✓ " : ""}
                              {activeCard.minimal}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">最小修正 · 保留你的原意和语气（推荐）</div>
                          </button>
                          {ttsReady && (
                            <button
                              type="button"
                              aria-label="试听最小修正句"
                              onClick={() => handlePreviewTTS(activeCard.id, "minimal")}
                              className="grid min-h-[38px] min-w-[38px] place-items-center rounded-lg text-sky-700 hover:bg-sky-100"
                              title="试听美音示范"
                            >
                              <Volume2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {activeCard.natural && activeCard.natural !== activeCard.minimal && (
                        <div
                          className={`rounded-xl border p-3.5 transition ${
                            variant === "natural" ? "border-sky-500 bg-sky-50" : "border-slate-200 bg-white"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedVariantByCard((p) => ({ ...p, [activeCard.id]: "natural" }))}
                              className="flex-1 text-left"
                            >
                              <div lang="en" className="text-base font-semibold text-slate-900">
                                {variant === "natural" ? "✓ " : ""}
                                {activeCard.natural}
                              </div>
                              <div className="mt-0.5 text-xs text-slate-500">
                                自然表达{activeCard.nuance_zh ? ` · ${activeCard.nuance_zh}` : ""}
                              </div>
                            </button>
                            {ttsReady && (
                              <button
                                type="button"
                                aria-label="试听自然表达句"
                                onClick={() => handlePreviewTTS(activeCard.id, "natural")}
                                className="grid min-h-[38px] min-w-[38px] place-items-center rounded-lg text-sky-700 hover:bg-sky-100"
                                title="试听美音示范"
                              >
                                <Volume2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {activeCard.confirmed_alt && (
                        <div
                          className={`rounded-xl border p-3.5 transition ${
                            variant === "confirmed_alt" ? "border-sky-500 bg-sky-50" : "border-slate-200 bg-white"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedVariantByCard((p) => ({ ...p, [activeCard.id]: "confirmed_alt" }))}
                            className="block w-full text-left"
                          >
                            <div lang="en" className="text-base font-semibold text-slate-900">
                              {variant === "confirmed_alt" ? "✓ " : ""}
                              {activeCard.confirmed_alt}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
                              换种说法（含语气变化）{activeCard.confirmed_alt_note_zh ? ` · ${activeCard.confirmed_alt_note_zh}` : ""}
                            </div>
                          </button>
                          {variant === "confirmed_alt" && (
                            <label className="mt-2 flex items-center gap-2 text-xs text-sky-900">
                              <input
                                type="checkbox"
                                checked={altConfirmed}
                                onChange={(e) =>
                                  setConfirmedAltByCard((p) => ({ ...p, [activeCard.id]: e.target.checked }))
                                }
                              />
                              我确认想表达这层意思（勾选后才能合成示范音）
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {activeCard.point && (
                    <div className="border-l-[3px] border-sky-400 pl-3.5 text-sm text-slate-700">
                      <strong className="block text-xs text-sky-800">只记这一点</strong>
                      {activeCard.point}
                    </div>
                  )}
                </div>
              );
            })()
          )}

          {focusFeedback.length > 0 && (
            <div className="mt-6 space-y-2 border-t border-slate-100 pt-4">
              <h3 className="text-xs font-semibold text-slate-700">本次自选表达使用情况</h3>
              {focusFeedback.map((ff) => (
                <div key={ff.expression_id} className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
                  <strong className="text-sky-900">{ff.pattern || ff.expression_id}</strong>
                  <span className="ml-2 rounded bg-white px-1.5 py-0.5 text-[11px] ring-1 ring-slate-200">
                    {ff.status === "attempted" ? "本轮已尝试（当次不计跨日掌握）" : ff.status === "needs_confirm" ? "待核对" : "本次还没用到"}
                  </span>
                  {ff.note_zh && <p className="mt-1 text-slate-600">{ff.note_zh}</p>}
                </div>
              ))}
            </div>
          )}
        </article>

        {/* Right Aside */}
        <aside className="studio-card p-5 lg:sticky lg:top-[72px]">
          {activeCard && (() => {
            const q = getQuestionForTurn(activeCard.turn_id);
            return (
              <div className="mb-4">
                <div className="text-xs font-semibold text-slate-500">这句话来自哪里？</div>
                {q && <p lang="en" className="mt-1 text-sm text-slate-800">{q.text}</p>}
              </div>
            );
          })()}

          {cards.length > 1 && (
            <div className="mb-4 space-y-1.5 border-t border-slate-100 pt-3">
              <div className="text-xs font-semibold text-slate-600">
                其他待练句（默认练当前查看句；点「+ 串联」可连续练至多 3 句）
              </div>
              {cards.map((c, idx) => {
                const qPos = multiQueueIds.indexOf(c.id);
                const inQueue = qPos >= 0;
                return (
                  <div
                    key={c.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                      idx === activeCardIdx ? "border-sky-400 bg-sky-50/70" : "border-slate-200 bg-white"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveCardIdx(idx)}
                      className="min-h-[32px] min-w-0 flex-1 truncate text-left font-medium text-slate-800"
                    >
                      #{idx + 1} {c.minimal}
                    </button>
                    <button
                      type="button"
                      aria-label={`第 ${idx + 1} 句${inQueue ? "已加入串联队列，点击移除" : "加入串联队列"}`}
                      aria-pressed={inQueue}
                      onClick={() => toggleQueue(c.id)}
                      className={`min-h-[32px] shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ${
                        inQueue ? "bg-sky-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      }`}
                    >
                      {inQueue ? (
                        <>
                          <Check className="mr-0.5 inline h-3 w-3" />
                          顺位 {qPos + 1}
                        </>
                      ) : (
                        "+ 串联"
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* F31 & R10 fix: Primary CTA matches TTS availability and drills the exact active/queued sentence */}
          <div className="space-y-2.5">
            {unconfirmedCardIndex >= 0 && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                待练第 {unconfirmedCardIndex + 1} 句选择了含语气变化的扩写版，请先切到该卡勾选确认。
              </p>
            )}

            {ttsReady ? (
              <>
                {(cards.length > 0 || selectedPraiseTurnId) && (
                  <button
                    type="button"
                    disabled={drilling || Boolean(review.stale) || unconfirmedCardIndex >= 0}
                    onClick={handleStartDrills}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {drilling ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {drilling
                      ? "正在合成美音参考…"
                      : multiQueueIds.length > 1
                      ? `依次精修已选 ${multiQueueIds.length} 句`
                      : cards.length > 0
                      ? `精修第 ${activeCardIdx + 1} 句（合成美音）`
                      : "精修所选原句（合成美音）"}
                    {!drilling && <ArrowRight className="h-4 w-4" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSkipToTransfer(activeCard?.id)}
                  className="studio-action min-h-[42px] w-full text-xs"
                >
                  跳过发音精修，直接换题脱稿说
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onSkipToTransfer(activeCard?.id)}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  跳过精修，直接换题脱稿说
                  <ArrowRight className="h-4 w-4" />
                </button>
                <div className="flex items-start justify-between gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
                  <div className="flex items-start gap-1.5">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>尚未配置 Azure Speech TTS，配置后即可合成美音示范进工作台精修。</span>
                  </div>
                  {onGoSettings && (
                    <button type="button" onClick={onGoSettings} className="shrink-0 font-semibold text-sky-700 underline">
                      <Settings className="mr-0.5 inline h-3 w-3" />
                      配置
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          <details className="mt-4 border-t border-slate-100 pt-3 text-xs">
            <summary className="cursor-pointer font-medium text-sky-700">
              展开完整对话记录 ({turns.filter((t) => t.role === "learner" && !t.excluded).length} 轮)
            </summary>
            <div className="mt-2 max-h-60 space-y-2 overflow-y-auto text-slate-600">
              {turns.map((t) =>
                t.excluded ? null : (
                  <div key={t.id}>
                    <span className="font-semibold">{t.role === "coach" ? "教练：" : "我："}</span>
                    <span>{t.role === "coach" ? t.text : t.edited || t.raw}</span>
                  </div>
                )
              )}
            </div>
          </details>
        </aside>
      </div>
    </div>
  );
};
