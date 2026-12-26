import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  HelpCircle,
  Keyboard,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import { useVoiceCapture } from "../../hooks/useVoiceCapture";
import { SKILL_LABELS, type TopicUnit } from "../../types/topics";

interface TopicChatViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  initialChatMode?: "mixed" | "answer" | "ask";
  onUnitUpdated: (u: TopicUnit) => void;
  onBackReading: () => void;
  onGoReview: () => void;
  onStartNewUnitFromReading?: () => void;
  onError: (err: unknown) => void;
}

const MAX_CHAT_TURNS = 8;

export const TopicChatView: React.FC<TopicChatViewProps> = ({
  unit,
  audioFocus,
  initialChatMode,
  onUnitUpdated,
  onBackReading,
  onGoReview,
  onStartNewUnitFromReading,
  onError,
}) => {
  const chat = unit.snapshot.chat;
  const turns = chat.turns || [];
  const learnerTurns = turns.filter((t) => t.role === "learner" && !t.excluded);
  const askTurnCount = learnerTurns.filter((t) => t.turn_mode === "ask").length;
  const answerTurnCount = learnerTurns.length - askTurnCount;
  const coachTurns = turns.filter((t) => t.role === "coach");
  const latestCoach = coachTurns[coachTurns.length - 1] || null;
  const lastTurn = turns[turns.length - 1] || null;
  const reachedMax = learnerTurns.length >= MAX_CHAT_TURNS;
  const reachedGoal = learnerTurns.length >= chat.goal;
  // Upgrade #2: if the final learner turn was an active question ("ask"), the interviewee MUST give a closing reply!
  const needsClosingReply = Boolean(
    lastTurn && lastTurn.role === "learner" && lastTurn.turn_mode === "ask" && !chat.locked && (reachedGoal || reachedMax)
  );
  const waitingForCoach = Boolean(
    lastTurn && lastTurn.role === "learner" && !chat.locked && !reachedMax && !reachedGoal
  );
  const canAskExtraRound = Boolean(
    !needsClosingReply &&
      !chat.locked &&
      reachedGoal &&
      !reachedMax &&
      (lastTurn?.role === "learner" || lastTurn?.is_closing_reply)
  );
  const canAnswerCurrentQuestion = Boolean(
    latestCoach &&
      !latestCoach.is_closing_reply &&
      (!lastTurn || lastTurn.role === "coach") &&
      !chat.locked &&
      !reachedMax
  );

  const [inputMode, setInputMode] = useState<"voice" | "text">("voice");
  const [tapMode, setTapMode] = useState(false); // false = hold-to-talk, true = click start/stop
  const [chatMode, setChatMode] = useState<"mixed" | "answer" | "ask">(
    initialChatMode || chat.preferred_mode || (unit.skill === "ask" ? "ask" : "mixed")
  );
  const [uploadingDraft, setUploadingDraft] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [draftEditText, setDraftEditText] = useState(unit.snapshot.draft?.raw || "");
  const [textInput, setTextInput] = useState("");
  const [composing, setComposing] = useState(false);
  const [sending, setSending] = useState(false);
  const [fetchingCoach, setFetchingCoach] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [hintLoading, setHintLoading] = useState(false);
  const [activeHint, setActiveHint] = useState<{ starter: string; note_zh: string } | null>(null);
  const [peekReading, setPeekReading] = useState(false);

  const tailRef = useRef<HTMLDivElement | null>(null);
  const openingRequestedRef = useRef<string | null>(null);
  const unitRef = useRef(unit);
  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  const draft =
    unit.snapshot.drafts_by_purpose?.chat ||
    (unit.snapshot.draft?.purpose === "chat" ? unit.snapshot.draft : null);

  useEffect(() => {
    setDraftEditText(draft?.raw || "");
  }, [draft?.draft_id, draft?.raw]);

  // Preserve server preferred_mode across refresh (P1-5)
  useEffect(() => {
    if (chat.preferred_mode) {
      setChatMode(chat.preferred_mode);
    }
  }, [unit.id, chat.preferred_mode]);

  const uploadAndTranscribe = useCallback(
    async (file: File) => {
      const curUnit = unitRef.current;
      setUploadingDraft(true);
      try {
        const uploaded = await topicsApi.uploadDraft(curUnit.id, file, "chat", curUnit.revision);
        if (uploaded.unit) {
          onUnitUpdated(uploaded.unit);
        } else {
          const fresh1 = await topicsApi.getTopic(curUnit.id);
          onUnitUpdated(fresh1);
        }
        setUploadingDraft(false);

        setTranscribing(true);
        try {
          const asr = await topicsApi.transcribeDraft(curUnit.id, uploaded.draft_id, "auto");
          setDraftEditText(asr.raw);
          if (asr.unit) {
            onUnitUpdated(asr.unit);
          } else {
            const fresh2 = await topicsApi.getTopic(curUnit.id);
            onUnitUpdated(fresh2);
          }
        } catch (asrErr) {
          onError(asrErr);
        } finally {
          setTranscribing(false);
        }
      } catch (err) {
        setUploadingDraft(false);
        onError(err);
      }
    },
    [onError, onUnitUpdated]
  );

  // R01 & P0-2 fix: shared robust microphone controller
  const voice = useVoiceCapture({
    audioFocus,
    maxSeconds: 60,
    minMs: 300,
    filePrefix: "chat",
    onCaptured: (file) => void uploadAndTranscribe(file),
  });

  // P0-2 fix: cancel/stop mic if user switches from voice to text
  useEffect(() => {
    if (inputMode !== "voice" && voice.recordingOrRequesting) {
      voice.stop(true);
    }
  }, [inputMode, voice.recordingOrRequesting, voice.stop]);

  // Auto-request opening question when entering unlocked chat with 0 turns
  useEffect(() => {
    if (turns.length === 0 && !chat.locked && unit.stage !== "done" && openingRequestedRef.current !== unit.id) {
      openingRequestedRef.current = unit.id;
      void fetchNextCoachQuestion(null);
    }
  }, [unit.id, turns.length, chat.locked, unit.stage]);

  // F02 fix: browser speech fallback stays inside useAudioFocus token guard!
  const playCoachTurn = (turnId: string, text: string) => {
    const key = `coach:${turnId}`;
    if (unit.capabilities?.tts_ready) {
      void audioFocus.playAsync(
        key,
        async () => {
          const res = await topicsApi.synthesizeSpeech(unit.id, {
            source_id: turnId,
            variant: "coach",
            voice: unit.capabilities?.default_voice,
          });
          return res.audio_url;
        },
        { browserFallbackText: text }
      );
    } else {
      audioFocus.speakBrowser(key, text);
    }
  };

  const fetchNextCoachQuestion = async (
    afterTurnId: string | null,
    overrideMode?: "mixed" | "answer" | "ask",
    closingReply = false
  ) => {
    const cur = unitRef.current;
    const useMode = overrideMode || chatMode;
    setFetchingCoach(true);
    try {
      const updated = await topicsApi.createQuestion(
        cur.id,
        afterTurnId,
        cur.revision,
        undefined,
        useMode,
        closingReply
      );
      onUnitUpdated(updated);
      setActiveHint(null);
      const latest = updated.snapshot.chat.turns.filter((t) => t.role === "coach").slice(-1)[0];
      if (latest && updated.capabilities?.coach_auto_play) {
        playCoachTurn(latest.id, latest.text || "");
      }
      window.setTimeout(() => tailRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
    } catch (err) {
      onError(err);
    } finally {
      setFetchingCoach(false);
    }
  };

  const handleRetryTranscribe = async () => {
    if (!draft) return;
    setTranscribing(true);
    try {
      const asr = await topicsApi.transcribeDraft(unit.id, draft.draft_id, "auto");
      setDraftEditText(asr.raw);
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
    } catch (err) {
      onError(err);
    } finally {
      setTranscribing(false);
    }
  };

  const handleDiscardDraft = async () => {
    if (!draft) return;
    try {
      await topicsApi.deleteDraft(unit.id, draft.draft_id);
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
      setDraftEditText("");
    } catch (err) {
      onError(err);
    }
  };

  const handleSendAnswer = async (opts: { isDraft: boolean; helpRequested?: boolean }) => {
    if (!latestCoach || sending || !canAnswerCurrentQuestion) return;
    const content = opts.isDraft ? draftEditText.trim() : textInput.trim();
    if (!content) return;

    setSending(true);
    try {
      const res = await topicsApi.createTurn(
        unit.id,
        {
          question_id: latestCoach.id,
          draft_id: opts.isDraft ? draft?.draft_id : null,
          text: opts.isDraft ? null : content,
          edited: opts.isDraft && content !== (draft?.raw || "") ? content : null,
          help_requested: Boolean(opts.helpRequested),
        },
        unit.revision
      );
      onUnitUpdated(res.unit);
      setTextInput("");
      setDraftEditText("");
      setActiveHint(null);

      // Upgrade #2: Below goal -> request next turn; at goal/max AND final turn was an active question ("ask") -> ALWAYS request closing reply!
      const committedTurn = res.unit.snapshot.chat.turns.slice(-1)[0];
      const shouldAskNext =
        res.learner_turn_count < res.unit.snapshot.chat.goal && res.learner_turn_count < MAX_CHAT_TURNS;
      const shouldRequestClosing = !shouldAskNext && committedTurn?.turn_mode === "ask";
      if (committedTurn && (shouldAskNext || shouldRequestClosing)) {
        setFetchingCoach(true);
        try {
          const nextU = await topicsApi.createQuestion(
            unit.id,
            committedTurn.id,
            res.unit.revision,
            undefined,
            chatMode,
            shouldRequestClosing
          );
          onUnitUpdated(nextU);
          const nextQ = nextU.snapshot.chat.turns.filter((t) => t.role === "coach").slice(-1)[0];
          if (nextQ && nextU.capabilities?.coach_auto_play) {
            playCoachTurn(nextQ.id, nextQ.text || "");
          }
        } catch (qErr) {
          onError(qErr);
        } finally {
          setFetchingCoach(false);
        }
      }
      window.setTimeout(() => tailRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
    } catch (err) {
      onError(err);
    } finally {
      setSending(false);
    }
  };

  const handleRequestHint = async () => {
    if (!latestCoach || hintLoading) return;
    setHintLoading(true);
    try {
      const res = await topicsApi.requestHint(unit.id, {
        question_id: latestCoach.id,
        type: "starter",
      });
      setActiveHint({ starter: res.starter, note_zh: res.note_zh });
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
    } catch (err) {
      onError(err);
    } finally {
      setHintLoading(false);
    }
  };

  const handleTogglePeekReading = async () => {
    const next = !peekReading;
    setPeekReading(next);
    if (next) {
      try {
        await topicsApi.recordExposure(unit.id, {
          view: "reading_peek",
          question_id: latestCoach?.id,
        });
      } catch {
        // non-blocking
      }
    }
  };

  const handleEndAndReview = async () => {
    if (learnerTurns.length === 0 || reviewLoading) return;
    setReviewLoading(true);
    try {
      const updated = await topicsApi.generateReview(unit.id, unit.revision);
      onUnitUpdated(updated);
      onGoReview();
    } catch (err) {
      onError(err);
    } finally {
      setReviewLoading(false);
    }
  };

  const handleChangeGoal = async (newGoal: number) => {
    try {
      const updated = await topicsApi.patchTopic(unit.id, { goal: newGoal }, unit.revision);
      onUnitUpdated(updated);
    } catch (err) {
      onError(err);
    }
  };

  // F03 fix: if unit was finished as read-only (locked with 0 turns), never show a dead blank chat!
  if ((chat.locked || unit.stage === "done") && learnerTurns.length === 0) {
    return (
      <div className="studio-card mx-auto max-w-2xl p-6 text-center">
        <h2 className="text-lg font-semibold text-slate-900">该主题已以「只读输入」完结</h2>
        <p className="mt-2 text-xs text-slate-600">
          为了保护已完成记录不被改写，你可以基于这篇文章立即新开一轮独立对话（完整保留原文与出处）。
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2.5">
          <button type="button" onClick={onBackReading} className="studio-action min-h-[44px]">
            ← 返回回看阅读
          </button>
          {onStartNewUnitFromReading && (
            <button
              type="button"
              onClick={onStartNewUnitFromReading}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              基于这篇另开对话
              <ArrowRight className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1152px] pb-28 lg:pb-10">
      {/* Top trail */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <div className="flex items-center gap-2">
          {learnerTurns.length === 0 ? (
            <button type="button" onClick={onBackReading} className="min-h-[36px] font-medium text-sky-700 hover:underline">
              ← 返回阅读
            </button>
          ) : (
            <button
              type="button"
              onClick={handleTogglePeekReading}
              className="inline-flex min-h-[36px] items-center gap-1 font-medium text-sky-700 hover:underline"
            >
              <BookOpen className="h-3.5 w-3.5" />
              {peekReading ? "收起原文" : "回看原文（计入提示曝光）"}
            </button>
          )}
          <span>/</span>
          <span className="font-medium text-slate-700">{unit.title}</span>
        </div>
        <div className="flex items-center gap-2">
          <span>
            已答 <strong className="text-slate-800">{answerTurnCount}</strong> · 已问{" "}
            <strong className="text-indigo-700">{askTurnCount}</strong>（{learnerTurns.length} / {chat.goal} 轮）
          </span>
          {!chat.locked && (
            <select
              value={chat.goal}
              onChange={(e) => handleChangeGoal(Number(e.target.value))}
              aria-label="调整目标轮数"
              className="studio-input px-2 py-1 text-xs"
            >
              {[4, 5, 6, 8].map((n) => (
                <option key={n} value={n}>
                  {n === 4 ? "默认 4 轮 (2答2问)" : `目标 ${n} 轮`}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Optional Reading Peek */}
      {peekReading && unit.snapshot.reading && (
        <div className="studio-card mb-4 border-sky-200 bg-sky-50/40 p-4 text-sm leading-relaxed text-slate-700">
          <div className="mb-1 text-xs font-semibold text-sky-800">原文参考（已记曝光）</div>
          <p lang="en" className="whitespace-pre-line">{unit.snapshot.reading.text}</p>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
        {/* Left: Focused Conversation Stream */}
        <article className="studio-card p-5 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-sky-700">
              Step 3 · 双轨对话 · {SKILL_LABELS[unit.skill]} · 对话期间不打断，结束后逐句严改
            </div>
            {!chat.locked && (
              <div className="studio-segments text-[11px]">
                {([
                  ["mixed", "自动混合（先答后问）"],
                  ["ask", "全程角色反转（你来发问）"],
                  ["answer", "仅回答模式"],
                ] as const).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={chatMode === m}
                    onClick={() => setChatMode(m)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <h1 tabIndex={-1} className="mt-1.5 text-xl font-bold text-slate-900 sm:text-2xl">
            {latestCoach?.turn_mode === "ask"
              ? "角色反转：现在轮到你向对方发问"
              : "先用自己的话把意思说出来"}
          </h1>

          {/* Turn bubbles */}
          <div className="mt-5 space-y-3.5">
            {turns.length === 0 && fetchingCoach && (
              <div className="flex items-center gap-2 rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                正在准备第一个问题…
              </div>
            )}

            {turns.map((t) => {
              if (t.excluded) return null;
              if (t.role === "coach") {
                const isPlaying = audioFocus.playingKey === `coach:${t.id}`;
                const isAskTurn = t.turn_mode === "ask";
                return (
                  <div
                    key={t.id}
                    className={`rounded-2xl p-4 sm:p-5 ${
                      isAskTurn ? "border border-indigo-200 bg-indigo-50/50" : "bg-[#f4f6f9]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-700">
                          {t.is_closing_reply ? "受访者 · 收尾回答" : isAskTurn ? "受访者 / 对方" : "教练"}
                        </span>
                        {isAskTurn && !t.is_closing_reply && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                            角色反转 · 轮到你发问
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => playCoachTurn(t.id, t.text || "")}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded px-2 font-medium text-sky-700 hover:bg-sky-50"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        {isPlaying ? "停止" : "重播"}
                      </button>
                    </div>
                    <p lang="en" className="mt-1.5 text-lg leading-relaxed text-slate-900">
                      {t.text}
                    </p>
                    {isAskTurn && t.ask_mission_zh && (
                      <div className="mt-3 rounded-xl border border-indigo-200 bg-white px-3.5 py-2.5 text-xs text-indigo-950">
                        <strong className="text-indigo-700">你的发问任务（脱稿用英文问出来）：</strong>
                        {t.ask_mission_zh}
                      </div>
                    )}
                  </div>
                );
              }
              const display = t.edited || t.raw || "";
              return (
                <div key={t.id} className="ml-6 rounded-2xl bg-[#edf5ff] p-4 sm:ml-10 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sky-800">我</span>
                      <span>· {t.mode === "voice" ? "语音" : "打字"}</span>
                      {t.turn_mode === "ask" && (
                        <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-800">
                          主动发问
                        </span>
                      )}
                      {t.help_requested && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">求助</span>
                      )}
                      {t.edited && (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600">已改字</span>
                      )}
                    </div>
                    {t.audio_url && !t.audio_cleared && (
                      <button
                        type="button"
                        onClick={() => audioFocus.playUrl(`turn:${t.id}`, t.audio_url!)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded px-2 font-medium text-sky-700 hover:bg-sky-100"
                      >
                        <Play className="h-3 w-3" />
                        {audioFocus.playingKey === `turn:${t.id}` ? "停止" : "回听"}
                      </button>
                    )}
                  </div>
                  <p className="mt-1.5 text-lg leading-relaxed text-slate-900">{display}</p>
                </div>
              );
            })}

            {fetchingCoach && turns.length > 0 && (
              <div className="flex items-center gap-2 rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                教练正在组织下一句追问…
              </div>
            )}

            {needsClosingReply && !fetchingCoach && lastTurn && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 p-3.5 text-xs text-indigo-950">
                <span>你刚问完最后一题，正在等待对方完整回答你的问题。</span>
                <button
                  type="button"
                  onClick={() => fetchNextCoachQuestion(lastTurn.id, undefined, true)}
                  className="studio-action min-h-[36px] text-indigo-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  获取对方回答
                </button>
              </div>
            )}

            {/* F01 & Upgrade #2: Goal completion / 8-turn cap with inline Review CTA (discoverable on 390px mobile!) */}
            {reachedMax && !needsClosingReply && !chat.locked && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
                <span>已聊满本次上限（{MAX_CHAT_TURNS} 轮）。现在进入严格逐句复盘吧。</span>
                <button
                  type="button"
                  disabled={reviewLoading}
                  onClick={handleEndAndReview}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {reviewLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  查看严格逐句复盘
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {canAskExtraRound && !fetchingCoach && lastTurn && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/70 p-3.5 text-xs text-sky-900">
                <span>已完成目标 {chat.goal} 轮（答 {answerTurnCount} · 问 {askTurnCount}）！可直接复盘，或再多聊一轮。</span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const anchorLearner = learnerTurns[learnerTurns.length - 1];
                      if (anchorLearner) void fetchNextCoachQuestion(anchorLearner.id);
                    }}
                    className="studio-action min-h-[36px] text-sky-700"
                  >
                    继续多聊一轮
                  </button>
                  <button
                    type="button"
                    disabled={reviewLoading}
                    onClick={handleEndAndReview}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {reviewLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    查看复盘
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {waitingForCoach && !fetchingCoach && lastTurn && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <span>你的回答已保存，但教练追问刚才未能返回。</span>
                <button
                  type="button"
                  onClick={() => fetchNextCoachQuestion(lastTurn.id)}
                  className="studio-action min-h-[36px] text-sky-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  仅重试教练回复
                </button>
              </div>
            )}

            {/* Starter Hint Block */}
            {activeHint && (
              <div className="border-l-[3px] border-sky-400 bg-sky-50/40 py-2 pl-3.5 text-sm">
                <strong className="block text-xs text-sky-800">起手式 · 本轮已看提示</strong>
                <p lang="en" className="mt-0.5 font-medium text-slate-900">{activeHint.starter}</p>
                {activeHint.note_zh && <p className="mt-0.5 text-xs text-slate-600">{activeHint.note_zh}</p>}
              </div>
            )}

            {/* Audio Draft Verification Card (NEVER auto-sent!) */}
            {draft && !chat.locked && (
              <div className="rounded-2xl border border-sky-300 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-sky-800">
                    语音草稿 · {(draft.duration_ms / 1000).toFixed(1)}s（确认后再发送）
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => audioFocus.playUrl(`draft:${draft.draft_id}`, draft.audio_url)}
                      className="inline-flex min-h-[36px] items-center gap-1 font-medium text-sky-700 hover:underline"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {audioFocus.playingKey === `draft:${draft.draft_id}` ? "停止" : "回听录音"}
                    </button>
                    <button
                      type="button"
                      onClick={handleRetryTranscribe}
                      disabled={transcribing}
                      className="min-h-[36px] text-slate-600 hover:text-sky-700"
                    >
                      重新识别
                    </button>
                    <button
                      type="button"
                      onClick={handleDiscardDraft}
                      className="inline-flex min-h-[36px] items-center gap-0.5 text-rose-600 hover:underline"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      丢弃重录
                    </button>
                  </div>
                </div>

                {(draft.transcribe_status === "uncertain" || draft.has_chinese) && (
                  <p className="mt-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
                    这句可能没听准或夹了中文，请核对后再发送（若夹中文求助可直接点「作为求助发送」）。
                  </p>
                )}

                {transcribing ? (
                  <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                    正在识别语音…
                  </div>
                ) : (
                  <>
                    <textarea
                      rows={2}
                      value={draftEditText}
                      onChange={(e) => setDraftEditText(e.target.value)}
                      placeholder="可核对或修正识别文本…"
                      className="studio-input mt-2.5 w-full px-3 py-2 text-base"
                    />
                    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                      {draft.has_chinese && (
                        <button
                          type="button"
                          disabled={sending || !draftEditText.trim() || !canAnswerCurrentQuestion}
                          onClick={() => handleSendAnswer({ isDraft: true, helpRequested: true })}
                          className="studio-action min-h-[42px] text-amber-800"
                        >
                          作为中文求助发送
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={sending || !draftEditText.trim() || !canAnswerCurrentQuestion}
                        onClick={() => handleSendAnswer({ isDraft: true })}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                      >
                        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        {latestCoach?.turn_mode === "ask" ? "发送问题" : "发送回答"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            <div ref={tailRef} />
          </div>

          {/* Input Console (only active when answering the latest coach question) */}
          {canAnswerCurrentQuestion && !draft && (
            <div className="mt-6 border-t border-slate-200 pt-5">
              {voice.error && (
                <div role="alert" className="mb-3 rounded-xl bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
                  {voice.error}
                </div>
              )}

              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  disabled={hintLoading || !latestCoach}
                  onClick={handleRequestHint}
                  className="inline-flex min-h-[38px] items-center gap-1 text-sky-700 hover:underline disabled:opacity-50"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  {hintLoading ? "生成起手式…" : "想不出怎么开头？"}
                </button>
                <div className="flex items-center gap-2">
                  {inputMode === "voice" && (
                    <button
                      type="button"
                      onClick={() => {
                        if (voice.recordingOrRequesting) voice.stop(true);
                        setTapMode((v) => !v);
                      }}
                      className="min-h-[38px] px-1 text-slate-600 underline hover:text-slate-900"
                    >
                      {tapMode ? "切回按住说话" : "改为点按开始/停止"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setInputMode((m) => (m === "voice" ? "text" : "voice"))}
                    className="studio-action min-h-[40px] text-xs"
                  >
                    {inputMode === "voice" ? (
                      <>
                        <Keyboard className="h-3.5 w-3.5" />
                        改打字
                      </>
                    ) : (
                      <>
                        <Mic className="h-3.5 w-3.5" />
                        改语音
                      </>
                    )}
                  </button>
                </div>
              </div>

              {inputMode === "voice" ? (
                <div className="flex flex-col items-center gap-3 rounded-2xl bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    {voice.permission === "unknown" && !voice.recording && (
                      <button
                        type="button"
                        onClick={() => void voice.requestPermissionOnly()}
                        className="studio-action min-h-[44px] px-4 text-xs"
                      >
                        启用麦克风权限
                      </button>
                    )}

                    {/* Single stable voice button — pointer capture & P0-2 requesting-phase release guard */}
                    <button
                      type="button"
                      disabled={!latestCoach || fetchingCoach || uploadingDraft}
                      onPointerDown={(e) => {
                        if (tapMode || voice.recordingOrRequesting) return;
                        try {
                          e.currentTarget.setPointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                        void voice.start();
                      }}
                      onPointerUp={(e) => {
                        if (tapMode || !voice.recordingOrRequesting) return;
                        try {
                          e.currentTarget.releasePointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                        voice.stop(false);
                      }}
                      onPointerCancel={() => {
                        if (!tapMode && voice.recordingOrRequesting) voice.stop(true);
                      }}
                      onLostPointerCapture={() => {
                        if (!tapMode && voice.recordingOrRequesting) voice.stop(true);
                      }}
                      onKeyDown={(e) => {
                        if (!tapMode && e.code === "Space") {
                          e.preventDefault();
                          if (!e.repeat && !voice.recordingOrRequesting) void voice.start();
                        }
                      }}
                      onKeyUp={(e) => {
                        if (!tapMode && e.code === "Space" && voice.recordingOrRequesting) {
                          e.preventDefault();
                          voice.stop(false);
                        }
                      }}
                      onClick={() => {
                        if (!tapMode) return;
                        if (voice.recordingOrRequesting) voice.stop(false);
                        else void voice.start();
                      }}
                      className={`inline-flex min-h-[48px] select-none items-center gap-2 rounded-xl px-7 py-2.5 text-sm font-semibold text-white shadow-sm disabled:opacity-50 ${
                        voice.recordingOrRequesting ? "bg-rose-600 hover:bg-rose-700" : "bg-sky-600 hover:bg-sky-700"
                      }`}
                    >
                      {uploadingDraft ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : voice.recordingOrRequesting ? (
                        <>
                          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" />
                          <Square className="h-3.5 w-3.5 fill-current" />
                        </>
                      ) : (
                        <Mic className="h-4 w-4" />
                      )}
                      {uploadingDraft
                        ? "正在处理录音…"
                        : voice.requesting
                        ? "请求麦克风中…（松开取消）"
                        : voice.recording
                        ? `${tapMode ? "点击停止" : "松开结束"} (${voice.seconds}s / 60s)`
                        : tapMode
                        ? "点击开始录音"
                        : "按住说话（或聚焦按住 Space）"}
                    </button>

                    {voice.recording && (
                      <>
                        <button
                          type="button"
                          onClick={() => voice.stop(true)}
                          className="studio-action min-h-[44px]"
                        >
                          取消 (Esc)
                        </button>
                        <div className="flex h-7 items-center gap-[3px] rounded-lg bg-white px-2.5 ring-1 ring-slate-200">
                          {Array.from({ length: 12 }).map((_, i) => (
                            <span
                              key={i}
                              className={`w-[3px] rounded-full transition-all duration-75 ${
                                voice.level >= ((i + 1) / 12) * 85 ? "h-4 bg-emerald-500" : "h-1.5 bg-slate-300"
                              }`}
                            />
                          ))}
                        </div>
                      </>
                    )}
                  </div>

                  {voice.recording && voice.seconds >= 50 && (
                    <span className="text-center text-xs font-medium text-amber-700">
                      还剩 {voice.maxSeconds - voice.seconds} 秒自动结束本次录音
                    </span>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={() => setComposing(false)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !composing) {
                        e.preventDefault();
                        void handleSendAnswer({ isDraft: false });
                      }
                    }}
                    placeholder="输入你的英文回答（夹中文求助也可以；Enter 发送，Shift+Enter 换行）"
                    className="studio-input w-full px-3.5 py-2.5 text-base"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={sending || !textInput.trim() || !latestCoach}
                      onClick={() => handleSendAnswer({ isDraft: false })}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                      {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      {latestCoach?.turn_mode === "ask" ? "发送问题" : "发送回答"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </article>

        {/* Right Aside */}
        <aside className="studio-card p-5 lg:sticky lg:top-[72px]">
          <h2 className="text-base font-semibold text-slate-900">先把意思说出来</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            卡壳时可以夹中文求助，聊完后再一起回听原话并挑 0–3 句精修。
          </p>

          <div className="my-4 h-px bg-slate-100" />
          <div className="text-xs text-slate-500">本次沟通目标</div>
          <div className="mt-1 text-sm font-semibold text-slate-900">{SKILL_LABELS[unit.skill]}</div>

          <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
            进度：<strong>{learnerTurns.length}</strong> / {chat.goal} 轮
            {reachedGoal && (
              <span className="ml-1.5 font-medium text-emerald-700">· 已达目标</span>
            )}
          </div>

          <div className="mt-5 space-y-2">
            {learnerTurns.length > 0 && (
              <button
                type="button"
                disabled={reviewLoading}
                onClick={handleEndAndReview}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {reviewLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {reviewLoading ? "正在生成复盘…" : reachedGoal ? "查看复盘" : "结束对话并复盘"}
                {!reviewLoading && <ArrowRight className="h-4 w-4" />}
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
