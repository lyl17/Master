import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Mic,
  PenLine,
  Play,
  RefreshCw,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import { useVoiceCapture } from "../../hooks/useVoiceCapture";
import {
  WEAKNESS_CATEGORY_LABELS,
  type ReadingChunk,
  type RehearsalRetellAudit,
  type TopicUnit,
  type WeaknessCategory,
} from "../../types/topics";

interface TopicRehearsalViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  consentTick?: number;
  onUnitUpdated: (u: TopicUnit) => void;
  onBackReading: () => void;
  onProceedChat: (preferredMode?: "mixed" | "ask" | "answer") => void;
  onError: (err: unknown) => void;
}

export const TopicRehearsalView: React.FC<TopicRehearsalViewProps> = ({
  unit,
  audioFocus,
  consentTick = 0,
  onUnitUpdated,
  onBackReading,
  onProceedChat,
  onError,
}) => {
  const rehearsal = unit.snapshot.rehearsal;
  const promptSetId = rehearsal?.prompt_set_id || "default";
  const prompts = rehearsal?.prompts || [];
  const writeAudit = rehearsal?.write_audit;
  const retellAttempts: RehearsalRetellAudit[] = useMemo(() => {
    if (rehearsal?.retell_attempts && rehearsal.retell_attempts.length > 0) {
      return rehearsal.retell_attempts;
    }
    return rehearsal?.retell_audit ? [rehearsal.retell_audit] : [];
  }, [rehearsal?.retell_attempts, rehearsal?.retell_audit]);
  const attempt1 = retellAttempts.find((a) => (a.attempt_no || 1) === 1) || retellAttempts[0] || null;
  const attempt2 = retellAttempts.find((a) => a.attempt_no === 2) || null;
  const retellAudit = attempt2 || attempt1;
  const retellCues = unit.snapshot.retell_cues || unit.snapshot.reading?.retell_cues || [];
  const dueWeaknesses = rehearsal?.due_weaknesses || unit.snapshot.due_weaknesses || [];
  const chunks = unit.snapshot.reading?.chunks || unit.snapshot.chunks || [];
  const focusIds = unit.snapshot.focus_ids || [];

  const unitRef = useRef(unit);
  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  // Pending server draft for retell (survives refresh — P0-1 / P1-1!)
  const serverRetellDraft =
    unit.snapshot.drafts_by_purpose?.retell ||
    (unit.snapshot.draft?.purpose === "retell" ? unit.snapshot.draft : null);

  const [subStep, setSubStep] = useState<"write" | "retell">(writeAudit && !retellAudit ? "retell" : "write");
  const [loadingPrompts, setLoadingPrompts] = useState(false);
  const [submittingWrite, setSubmittingWrite] = useState(false);
  const [submittingRetell, setSubmittingRetell] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [showExtraPrompts, setShowExtraPrompts] = useState(false);
  const [revealedSkeletons, setRevealedSkeletons] = useState<Record<string, boolean>>({});

  // Upgrade #1 (zero-friction): concrete everyday oral warm-up drills (NEVER abstract dictionary `when_zh`!)
  const [oralDone, setOralDone] = useState<Record<string, boolean>>({});
  const [oralRevealed, setOralRevealed] = useState<Record<string, boolean>>({});
  const [showOralDrill, setShowOralDrill] = useState(true);

  const oralItems = useMemo(() => {
    if (rehearsal?.oral_drills && rehearsal.oral_drills.length > 0) {
      return rehearsal.oral_drills.slice(0, 3).map((d) => ({
        id: d.id,
        track: d.track,
        cueZh: d.cue_zh,
        skeletonEn: d.skeleton_en,
        exampleEn: d.example_en,
      }));
    }
    // Clean fallback for older units: show concrete spoken examples from today's 1 telling + 1 asking skeleton
    const pinnedTelling =
      chunks.find((c) => focusIds.includes(c.id) && c.track !== "asking") ||
      chunks.find((c) => c.track !== "asking");
    const pinnedAsking =
      chunks.find((c) => focusIds.includes(c.id) && c.track === "asking") ||
      chunks.find((c) => c.track === "asking");
    const list: { id: string; track: "telling" | "asking"; cueZh: string; skeletonEn: string; exampleEn: string }[] = [];
    const pushFromChunk = (ch: ReadingChunk, track: "telling" | "asking") => {
      list.push({
        id: `${ch.id}_ex`,
        track,
        cueZh: `先听一遍下面这句示范，再按自己的话换个词说出来（${ch.meaning_zh || (track === "asking" ? "发问" : "讲述")}）`,
        skeletonEn: ch.pattern,
        exampleEn: ch.transfer_example || ch.example,
      });
    };
    if (pinnedTelling) pushFromChunk(pinnedTelling, "telling");
    if (pinnedAsking) pushFromChunk(pinnedAsking, "asking");
    return list;
  }, [rehearsal?.oral_drills, chunks, focusIds]);

  // Upgrade #3: 2-pass blind retell (Round 1: 60s with cues -> fix 1 point -> Round 2: 40s compressed blind without cues/old transcript!)
  const [retellRound, setRetellRound] = useState<1 | 2>(attempt1 && !attempt2 ? 1 : attempt2 ? 2 : 1);
  const [viewingAttemptNo, setViewingAttemptNo] = useState<1 | 2>(attempt2 ? 2 : 1);
  const [retellDraftId, setRetellDraftId] = useState<string | null>(serverRetellDraft?.draft_id || null);
  const [retellAudioUrl, setRetellAudioUrl] = useState<string | null>(serverRetellDraft?.audio_url || null);
  const [retellText, setRetellText] = useState(serverRetellDraft?.raw || "");
  const [transcribing, setTranscribing] = useState(false);
  const [localMsg, setLocalMsg] = useState<string | null>(null);

  const storageKey = `master_v2_rehearsal_answers:${unit.id}:${promptSetId}`;

  // Hydrate unsent short-writing answers from sessionStorage + audited answers (P1-1!)
  useEffect(() => {
    let savedDraft: Record<string, string> = {};
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) savedDraft = JSON.parse(raw) as Record<string, string>;
    } catch {
      // ignore
    }
    const audited: Record<string, string> = {};
    if (writeAudit?.items?.length) {
      for (const it of writeAudit.items) audited[it.prompt_id] = it.original;
    }
    setAnswers({ ...audited, ...savedDraft });
    if (writeAudit?.items && writeAudit.items.length > 1) {
      setShowExtraPrompts(true);
    }
  }, [storageKey, writeAudit?.submitted_at]);

  // Persist unsent answers to sessionStorage on change
  const updateAnswer = (pid: string, val: string) => {
    setAnswers((prev) => {
      const next = { ...prev, [pid]: val };
      try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Hydrate pending server retell draft on refresh (P1-1!)
  useEffect(() => {
    if (serverRetellDraft) {
      setRetellDraftId(serverRetellDraft.draft_id);
      setRetellAudioUrl(serverRetellDraft.audio_url);
      if (serverRetellDraft.raw && !retellText) {
        setRetellText(serverRetellDraft.raw);
      }
    }
  }, [serverRetellDraft?.draft_id, serverRetellDraft?.raw]);

  // Auto-generate 3 scenario short-writing prompts on first entry or after consent approval
  useEffect(() => {
    if (prompts.length > 0 || loadingPrompts) return;
    setLoadingPrompts(true);
    topicsApi
      .prepareRehearsalPrompts(unitRef.current.id, false, unitRef.current.revision)
      .then((u) => onUnitUpdated(u))
      .catch((err) => onError(err))
      .finally(() => setLoadingPrompts(false));
  }, [unit.id, prompts.length, consentTick]);

  const voice = useVoiceCapture({
    audioFocus,
    maxSeconds: retellRound === 2 ? 40 : 60,
    minMs: 300,
    filePrefix: `retell_r${retellRound}`,
    onCaptured: async (file) => {
      const curUnit = unitRef.current;
      setLocalMsg(null);
      setTranscribing(true);
      try {
        // P0-1 fix: sync returned unit revision immediately after upload AND transcribe!
        const drf = await topicsApi.uploadDraft(curUnit.id, file, "retell", curUnit.revision);
        if (drf.unit) {
          onUnitUpdated(drf.unit);
        } else {
          const fresh1 = await topicsApi.getTopic(curUnit.id);
          onUnitUpdated(fresh1);
        }
        setRetellDraftId(drf.draft_id);
        setRetellAudioUrl(drf.audio_url);
        if (curUnit.capabilities?.asr_ready) {
          const asr = await topicsApi.transcribeDraft(curUnit.id, drf.draft_id, "auto");
          if (asr.unit) {
            onUnitUpdated(asr.unit);
          } else {
            const fresh2 = await topicsApi.getTopic(curUnit.id);
            onUnitUpdated(fresh2);
          }
          setRetellText(asr.raw || "");
        } else {
          setLocalMsg("录音已保存（未配置 Groq 识别），可直接补充文字后提交严改。");
        }
      } catch (err) {
        onError(err);
      } finally {
        setTranscribing(false);
      }
    },
  });

  // P0-2 fix: immediately stop/cancel mic when switching away from 2B retell tab!
  useEffect(() => {
    if (subStep !== "retell" && voice.recordingOrRequesting) {
      voice.stop(true);
    }
  }, [subStep, voice.recordingOrRequesting, voice.stop]);

  const handleRefreshPrompts = async () => {
    setLoadingPrompts(true);
    setLocalMsg(null);
    try {
      const cur = unitRef.current;
      const u = await topicsApi.prepareRehearsalPrompts(cur.id, true, cur.revision);
      onUnitUpdated(u);
      setAnswers({});
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoadingPrompts(false);
    }
  };

  const handleSubmitWriting = async () => {
    const payload = prompts
      .map((p) => ({ prompt_id: p.id, answer: (answers[p.id] || "").trim() }))
      .filter((x) => x.answer.length > 0);
    if (payload.length === 0) {
      setLocalMsg("至少先写一句英文再提交批改。");
      return;
    }
    setLocalMsg(null);
    setSubmittingWrite(true);
    try {
      const cur = unitRef.current;
      const updated = await topicsApi.submitRehearsalWriting(
        cur.id,
        payload,
        cur.revision,
        cur.snapshot.rehearsal?.prompt_set_id
      );
      onUnitUpdated(updated);
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
    } catch (err) {
      onError(err);
    } finally {
      setSubmittingWrite(false);
    }
  };

  const handleSubmitRetell = async () => {
    const txt = retellText.trim();
    if (!txt) {
      setLocalMsg("请先录音（或输入文字）完成脱稿复述再提交。");
      return;
    }
    setLocalMsg(null);
    setSubmittingRetell(true);
    try {
      const cur = unitRef.current;
      const updated = await topicsApi.submitRehearsalRetell(
        cur.id,
        {
          draft_id: retellDraftId,
          text: txt,
          edited: txt,
          attempt_no: retellRound,
          used_cues: retellRound === 1,
        },
        cur.revision
      );
      onUnitUpdated(updated);
      setRetellDraftId(null);
      setRetellAudioUrl(null);
      setViewingAttemptNo(retellRound);
    } catch (err) {
      onError(err);
    } finally {
      setSubmittingRetell(false);
    }
  };

  const handleStartRound2 = () => {
    voice.stop(true);
    setRetellRound(2);
    setRetellDraftId(null);
    setRetellAudioUrl(null);
    setRetellText("");
    setLocalMsg(null);
  };

  const speakSentence = async (sourceId: string, fallbackText: string) => {
    const key = `reh-tts:${sourceId}`;
    if (unit.capabilities?.tts_ready) {
      await audioFocus.playAsync(
        key,
        async () => {
          try {
            const res = await topicsApi.synthesizeSpeech(unit.id, {
              source_id: sourceId,
              variant: "minimal",
              voice: unit.capabilities?.default_voice,
            });
            return res.audio_url;
          } catch {
            return null;
          }
        },
        { browserFallbackText: fallbackText }
      );
    } else {
      audioFocus.speakBrowser(key, fallbackText);
    }
  };

  // Pick 1 primary prompt (preferring due weakness injection) to keep daily 2A lean; other 2 expandable
  const primaryPromptId = useMemo(() => {
    const wkPrompt = prompts.find((p) => p.target_weakness_id);
    return wkPrompt?.id || prompts[0]?.id || null;
  }, [prompts]);
  const primaryPrompt = prompts.find((p) => p.id === primaryPromptId) || prompts[0] || null;
  const extraPrompts = prompts.filter((p) => p.id !== primaryPrompt?.id);
  const answeredCount = prompts.filter((p) => (answers[p.id] || "").trim().length > 0).length;

  const activeAuditToDisplay =
    retellRound === 2 && !attempt2
      ? null // Hide Attempt 1 transcript & fixes during live Round 2 blind retell!
      : viewingAttemptNo === 2 && attempt2
      ? attempt2
      : attempt1;

  const appendWordBrick = (pid: string, word: string) => {
    const cur = (answers[pid] || "").trimEnd();
    const next = cur ? `${cur} ${word}` : word;
    updateAnswer(pid, next);
  };

  const renderPromptCard = (p: (typeof prompts)[number], idx: number) => {
    const auditItem = writeAudit?.items.find((x) => x.prompt_id === p.id);
    const isAsk = p.task_type === "asking";
    const starterShown = Boolean(revealedSkeletons[p.id]);
    const keyWords = p.key_words || [];
    return (
      <div key={p.id} className="studio-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-md px-2 py-0.5 font-semibold ${
                isAsk ? "bg-indigo-50 text-indigo-700" : "bg-sky-50 text-sky-700"
              }`}
            >
              {idx + 1}. {isAsk ? "随便问一句" : "随便说一句"}
            </span>
            {p.target_weakness_id && (
              <span className="rounded-md bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                顺便练个旧卡壳点
              </span>
            )}
          </div>
          {p.starter_en && (
            <button
              type="button"
              onClick={() => setRevealedSkeletons((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 hover:underline"
            >
              {starterShown ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              {starterShown ? "收起开头词" : "卡住了？看开头词"}
            </button>
          )}
        </div>

        {/* Friendly plain-Chinese chat intent FIRST so learner grasps it in 2 seconds */}
        <p className="mt-2.5 text-[15px] font-semibold leading-snug text-slate-900">
          {p.intent_zh || p.situation_en}
        </p>
        {p.intent_zh && p.situation_en && (
          <p lang="en" className="mt-1 text-xs leading-relaxed text-slate-500">
            {p.situation_en}
          </p>
        )}

        {/* Controlled practice scaffolding ON: show skeleton & clickable word bricks directly! */}
        {(p.suggested_skeleton || keyWords.length > 0 || (starterShown && p.starter_en)) && (
          <div className="mt-3 space-y-2 rounded-xl bg-slate-50/90 px-3 py-2.5 text-xs">
            {p.suggested_skeleton && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500">可直接套用骨架：</span>
                <span lang="en" className="rounded-md bg-white px-2 py-0.5 font-medium text-sky-800 ring-1 ring-sky-200/80">
                  {p.suggested_skeleton}
                </span>
              </div>
            )}
            {keyWords.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500">可用词砖（点一下填入）：</span>
                {keyWords.map((kw, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => appendWordBrick(p.id, kw)}
                    className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-sky-50 hover:text-sky-800 hover:ring-sky-300"
                  >
                    + {kw}
                  </button>
                ))}
              </div>
            )}
            {starterShown && p.starter_en && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500">起手词：</span>
                <button
                  type="button"
                  onClick={() => appendWordBrick(p.id, p.starter_en!)}
                  className="rounded-md bg-sky-50 px-2 py-0.5 font-medium text-sky-800 hover:bg-sky-100"
                >
                  {p.starter_en}（点击填入）
                </button>
              </div>
            )}
          </div>
        )}

        <textarea
          rows={2}
          value={answers[p.id] ?? ""}
          onChange={(e) => updateAnswer(p.id, e.target.value)}
          placeholder={isAsk ? "像跟朋友聊天一样，写出 1 句简单英文问句即可…" : "像跟朋友聊天一样，写出 1 句大白话英文即可，不用追求高级词…"}
          className="studio-input mt-3 w-full px-3.5 py-2.5 text-sm"
        />

        {auditItem && (
          <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {auditItem.passed ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    准确自然
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 font-semibold text-rose-800">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    需修正
                  </span>
                )}
                {auditItem.error_tags.map((tag: WeaknessCategory) => (
                  <span key={tag} className="rounded bg-rose-50 px-2 py-0.5 font-medium text-rose-700 ring-1 ring-rose-200">
                    {WEAKNESS_CATEGORY_LABELS[tag] || tag}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void speakSentence(`rw_${p.id}`, auditItem.concise_spoken)}
                className="inline-flex items-center gap-1 text-sky-700 hover:underline"
              >
                <Volume2 className="h-3.5 w-3.5" />
                听最简洁口语版
              </button>
            </div>

            {auditItem.issues_zh.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-slate-700">
                {auditItem.issues_zh.map((iss, i) => (
                  <li key={i}>{iss}</li>
                ))}
              </ul>
            )}

            <div className="rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200">
              <span className="text-[11px] font-semibold text-slate-500">最简洁口语版：</span>
              <p lang="en" className="mt-0.5 text-sm font-medium text-slate-900">
                {auditItem.concise_spoken}
              </p>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-[1152px] space-y-4 pb-12">
      {/* Top breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <div className="flex items-center gap-2">
          <button type="button" onClick={onBackReading} className="font-medium text-sky-700 hover:underline">
            ← 回看原文与骨架
          </button>
          <span>/</span>
          <span className="font-medium text-slate-700">{unit.title}</span>
        </div>
        <button
          type="button"
          onClick={() => {
            voice.stop(true);
            onProceedChat("mixed");
          }}
          className="text-slate-500 hover:text-sky-700 hover:underline"
        >
          跳过热身，直接进入 2 答 2 问对话 →
        </button>
      </div>

      {/* Main 2-column Daylight Studio frame matching Reading / Chat / Review / Transfer */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
        <div className="space-y-4">
          {/* Sub-step switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="studio-segments">
              <button type="button" aria-pressed={subStep === "write"} onClick={() => setSubStep("write")}>
                <PenLine className="mr-1 inline h-3.5 w-3.5" />
                2A · 骨架快换与短写{writeAudit ? " ✓" : ""}
              </button>
              <button type="button" aria-pressed={subStep === "retell"} onClick={() => setSubStep("retell")}>
                <EyeOff className="mr-1 inline h-3.5 w-3.5" />
                2B · 60s→40s 脱稿复述{attempt2 ? " ✓✓" : attempt1 ? " ✓" : ""}
              </button>
            </div>
            {subStep === "write" && (
              <button
                type="button"
                disabled={loadingPrompts}
                onClick={() => void handleRefreshPrompts()}
                className="studio-action text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingPrompts ? "animate-spin" : ""}`} />
                换一组情景题
              </button>
            )}
          </div>

          {(localMsg || voice.error) && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
              {localMsg || voice.error}
            </div>
          )}

      {/* Step 2A: Effortless Oral Warm-up + 1 Casual Short Sentence */}
      {subStep === "write" && (
        <div className="space-y-4">
          {/* Zero-friction Oral Skeleton Warm-up: concrete facts given + skeleton visible + 1-tap audio! */}
          {oralItems.length > 0 && (
            <div className="studio-card p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-sky-700">
                    热身（1–2 分钟）· 照着骨架开口套用（已完成 {Object.values(oralDone).filter(Boolean).length}/{oralItems.length}）
                  </span>
                  <p className="mt-0.5 text-xs text-slate-500">
                    现成意思已备好，不用自己编内容——顺着骨架张嘴说一遍，拿不准就点「听示范」跟着念。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowOralDrill((v) => !v)}
                  className="text-xs font-medium text-slate-500 hover:text-sky-700"
                >
                  {showOralDrill ? "收起热身" : "展开热身"}
                </button>
              </div>
              {showOralDrill && (
                <div className="mt-3 space-y-2.5">
                  {oralItems.map((it) => {
                    const done = Boolean(oralDone[it.id]);
                    const shown = Boolean(oralRevealed[it.id]);
                    return (
                      <div
                        key={it.id}
                        className={`rounded-xl border p-3.5 text-xs transition ${
                          done ? "border-emerald-200 bg-emerald-50/50" : "border-slate-200/90 bg-slate-50/50"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                it.track === "asking"
                                  ? "bg-indigo-50 text-indigo-700"
                                  : "bg-sky-50 text-sky-700"
                              }`}
                            >
                              {it.track === "asking" ? "口头提问" : "口头讲述"}
                            </span>
                            {it.skeletonEn && (
                              <span lang="en" className="rounded bg-white px-2 py-0.5 font-medium text-sky-800 ring-1 ring-slate-200">
                                {it.skeletonEn}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void speakSentence(`oral_${it.id}`, it.exampleEn)}
                              className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-medium text-sky-700 ring-1 ring-slate-200 hover:bg-sky-50"
                            >
                              <Volume2 className="h-3 w-3" />
                              听示范
                            </button>
                            <button
                              type="button"
                              onClick={() => setOralDone((p) => ({ ...p, [it.id]: !p[it.id] }))}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                                done ? "bg-emerald-600 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                              }`}
                            >
                              <Check className="h-3 w-3" />
                              {done ? "已说出" : "说出打卡"}
                            </button>
                          </div>
                        </div>
                        <p className="mt-2 text-[13px] font-medium text-slate-900">{it.cueZh}</p>
                        <div className="mt-2">
                          {shown ? (
                            <p lang="en" className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 ring-1 ring-slate-200">
                              参考说法：{it.exampleEn}
                            </p>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setOralRevealed((p) => ({ ...p, [it.id]: true }))}
                              className="text-[11px] font-medium text-sky-700 hover:underline"
                            >
                              想不出来？看一句参考说法
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
            <span>
              <strong>轻松造 1 句：</strong>先写下面展开的 <strong>1 题</strong> 就够了（已写 {answeredCount}/{prompts.length}），用最简单的大白话写，提交看看哪几个小词容易错。
            </span>
            {prompts.length > 0 && !rehearsal?.oral_drills?.length && (
              <button
                type="button"
                disabled={loadingPrompts}
                onClick={() => void handleRefreshPrompts()}
                className="shrink-0 font-semibold text-sky-700 hover:underline"
              >
                刷新为新版大白话题 →
              </button>
            )}
          </div>

          {loadingPrompts ? (
            <div className="studio-card flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
              正在按今日双轨骨架与历史卡壳点出题…
            </div>
          ) : (
            <>
              <div className="space-y-4">
                {primaryPrompt && renderPromptCard(primaryPrompt, prompts.findIndex((p) => p.id === primaryPrompt.id))}

                {extraPrompts.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowExtraPrompts((v) => !v)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:underline"
                    >
                      {showExtraPrompts ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      {showExtraPrompts
                        ? "收起另 2 道选做短写"
                        : `展开另 ${extraPrompts.length} 道选做短写（可只写上面 1 题省时间）`}
                    </button>
                    {showExtraPrompts && (
                      <div className="mt-3 space-y-4">
                        {extraPrompts.map((p) => renderPromptCard(p, prompts.findIndex((x) => x.id === p.id)))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {writeAudit?.summary_zh && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 text-xs text-slate-800">
                  <strong>本次短写直评：</strong>
                  {writeAudit.summary_zh}
                  {writeAudit.recorded_weaknesses && writeAudit.recorded_weaknesses.length > 0 && (
                    <span className="ml-2 text-amber-800">
                      （已记录 {writeAudit.recorded_weaknesses.length} 项卡壳点进入回炉库）
                    </span>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={submittingWrite || prompts.length === 0}
                  onClick={() => void handleSubmitWriting()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {submittingWrite ? <Loader2 className="h-4 w-4 animate-spin" /> : <PenLine className="h-4 w-4" />}
                  {writeAudit ? "重新提交严格批改" : "提交并逐句红笔严改"}
                </button>
                <button
                  type="button"
                  onClick={() => setSubStep("retell")}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  下一步：60秒脱稿复述
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Step 2B: 60s -> Top-1 Fix -> 40s Blind Compressed Retell (Upgrade #3) */}
      {subStep === "retell" && (
        <div className="space-y-4">
          <div className="studio-card border-sky-200 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-800">
                  <EyeOff className="h-4 w-4" />
                  {retellRound === 1
                    ? "第 1 遍（60 秒）· 原文已隐藏，仅看 3 个关键词复述"
                    : "第 2 遍（40 秒压缩盲讲）· 关键词与第 1 遍纠错已全部隐藏！"}
                </span>
              </div>
              <div className="studio-segments text-[11px]">
                <button
                  type="button"
                  aria-pressed={retellRound === 1}
                  onClick={() => {
                    voice.stop(true);
                    setRetellRound(1);
                    setViewingAttemptNo(1);
                  }}
                >
                  第 1 遍 60s{attempt1 ? " ✓" : ""}
                </button>
                <button
                  type="button"
                  aria-pressed={retellRound === 2}
                  onClick={() => handleStartRound2()}
                >
                  第 2 遍 40s 盲讲{attempt2 ? " ✓" : ""}
                </button>
              </div>
            </div>

            {retellRound === 1 ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {retellCues.map((cue, i) => (
                  <span
                    key={i}
                    lang="en"
                    className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-sm font-semibold text-sky-900"
                  >
                    {i + 1}. {cue}
                  </span>
                ))}
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/50 px-4 py-3 text-xs text-indigo-950">
                <strong>4/3/2 压缩复述法：</strong>刚改完第 1 遍的关键问题，现在把所有提示和旧稿收起，在 <strong>40 秒</strong> 内把核心意思更流畅地脱口再讲一遍！
              </div>
            )}

            {/* Voice capture bar */}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              {!voice.recordingOrRequesting ? (
                <button
                  type="button"
                  disabled={transcribing || submittingRetell}
                  onClick={() => void voice.start()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  <Mic className="h-4 w-4" />
                  {retellRound === 1 ? "开始第 1 遍复述录音（60s）" : "开始第 2 遍压缩盲讲（40s）"}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => voice.stop(false)}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    {voice.requesting
                      ? "正在请求麦克风…（点此取消）"
                      : `说完停止（${voice.seconds}s / ${voice.maxSeconds}s）`}
                  </button>
                  <button
                    type="button"
                    onClick={() => voice.stop(true)}
                    className="studio-action text-xs text-slate-600"
                  >
                    <X className="h-3.5 w-3.5" />
                    取消重录
                  </button>
                </>
              )}

              {retellAudioUrl && !voice.recordingOrRequesting && (
                <button
                  type="button"
                  onClick={() => audioFocus.playUrl(`retell-draft:${unit.id}`, retellAudioUrl)}
                  className="studio-action text-xs text-sky-700"
                >
                  <Play className="h-3.5 w-3.5" />
                  回听刚才录音
                </button>
              )}
              {transcribing && (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                  正在转写你的复述…
                </span>
              )}
            </div>

            <textarea
              rows={4}
              value={retellText}
              onChange={(e) => setRetellText(e.target.value)}
              placeholder={
                retellRound === 1
                  ? "录音完成后会自动填入转写文本；若当前不便开口，也可以先脱稿键入 3–5 句复述…"
                  : "第 2 遍无提示压缩复述：录音后自动填入，或脱稿键入更紧凑的版本…"
              }
              className="studio-input mt-4 w-full px-3.5 py-2.5 text-sm leading-relaxed"
            />

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={submittingRetell || transcribing || !retellText.trim()}
                onClick={() => void handleSubmitRetell()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submittingRetell ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {retellRound === 1
                  ? attempt1
                    ? "重新提交第 1 遍严改"
                    : "提交第 1 遍并逐句严改"
                  : attempt2
                  ? "重新提交第 2 遍盲讲"
                  : "提交第 2 遍 40s 盲讲严改"}
              </button>

              {attempt1 && retellRound === 1 && !attempt2 ? (
                <button
                  type="button"
                  onClick={handleStartRound2}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  看清上面 1 处重点后 → 40s 隐藏提示再讲一遍
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    voice.stop(true);
                    onProceedChat("mixed");
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  进入 Step 3 · 2 答 2 问角色反转对话
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Blind Retell Audit Result (hidden while actively preparing Round 2!) */}
          {activeAuditToDisplay && (
            <div className="studio-card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    脱稿复述严格审计 · 第 {activeAuditToDisplay.attempt_no || 1} 遍
                    {activeAuditToDisplay.used_cues === false ? "（无提示 40s 盲讲）" : "（看词 60s）"}
                  </h2>
                  <p className="mt-1 text-xs text-slate-700">{activeAuditToDisplay.verdict_zh}</p>
                </div>
                {attempt1 && attempt2 && (
                  <div className="studio-segments text-[11px]">
                    <button
                      type="button"
                      aria-pressed={viewingAttemptNo === 1}
                      onClick={() => setViewingAttemptNo(1)}
                    >
                      看第 1 遍
                    </button>
                    <button
                      type="button"
                      aria-pressed={viewingAttemptNo === 2}
                      onClick={() => setViewingAttemptNo(2)}
                    >
                      看第 2 遍
                    </button>
                  </div>
                )}
              </div>

              {(activeAuditToDisplay.covered_cues.length > 0 || activeAuditToDisplay.missed_cues.length > 0) && (
                <div className="flex flex-wrap gap-2 text-xs">
                  {activeAuditToDisplay.covered_cues.map((c, i) => (
                    <span key={`cov_${i}`} className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-emerald-800 ring-1 ring-emerald-200">
                      ✓ {c}
                    </span>
                  ))}
                  {activeAuditToDisplay.missed_cues.map((c, i) => (
                    <span key={`mis_${i}`} className="rounded-full bg-amber-50 px-2.5 py-0.5 text-amber-800 ring-1 ring-amber-200">
                      漏掉：{c}
                    </span>
                  ))}
                </div>
              )}

              {activeAuditToDisplay.contradicted_facts && activeAuditToDisplay.contradicted_facts.length > 0 && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
                  <strong>与原文事实不符：</strong>
                  {activeAuditToDisplay.contradicted_facts.join("；")}
                </div>
              )}

              {activeAuditToDisplay.passed_weaknesses && activeAuditToDisplay.passed_weaknesses.length > 0 && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                  <strong>跨日脱稿过关（回炉进度 +1）：</strong>
                  {activeAuditToDisplay.passed_weaknesses
                    .map((w) => `${w.label_zh}（${w.clean_streak_days}/${w.target_clean_days}天${w.state === "stabilized" ? " · 已稳固" : ""}）`)
                    .join("、")}
                </div>
              )}

              {activeAuditToDisplay.sentence_audits.length === 0 ? (
                <p className="rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                  本次复述未检出明显基础语法或中式骨架硬错。
                </p>
              ) : (
                <div className="space-y-3">
                  {activeAuditToDisplay.sentence_audits.map((sa, idx) => (
                    <div
                      key={idx}
                      className={`rounded-xl border p-3.5 text-xs space-y-2 ${
                        idx === 0 ? "border-rose-200 bg-rose-50/40" : "border-slate-200 bg-slate-50"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {idx === 0 && (
                            <span className="rounded bg-rose-600 px-2 py-0.5 font-semibold text-white">
                              最先改这 1 处
                            </span>
                          )}
                          {sa.error_tags.map((tag) => (
                            <span key={tag} className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-800">
                              {WEAKNESS_CATEGORY_LABELS[tag] || tag}
                            </span>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => void speakSentence(`rr_${idx}`, sa.concise_spoken)}
                          className="inline-flex items-center gap-1 text-sky-700 hover:underline"
                        >
                          <Volume2 className="h-3.5 w-3.5" />
                          听最简洁口语版
                        </button>
                      </div>
                      <p lang="en" className="text-slate-600 line-through decoration-rose-400">
                        {sa.quote}
                      </p>
                      <ul className="list-disc space-y-0.5 pl-4 text-slate-700">
                        {sa.issues_zh.map((iss, j) => (
                          <li key={j}>{iss}</li>
                        ))}
                      </ul>
                      <p lang="en" className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-slate-900 ring-1 ring-slate-200">
                        {sa.concise_spoken}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
        </div>

        {/* Right Aside: Step 2 Rhythm Guide & Due Weaknesses */}
        <aside className="studio-card p-5 lg:sticky lg:top-[72px]">
          <div className="text-xs font-semibold text-sky-700">第 2 步 · 从看懂过渡到脱稿说</div>
          <h1 tabIndex={-1} className="mt-1 text-base font-bold text-slate-900 outline-none">
            {subStep === "write" ? "先热身，再写 1 题揪硬错" : "藏起原文，60s→40s 脱稿复述"}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
            {subStep === "write"
              ? "先口头快换 4 句把骨架热起来，再写展开的那 1 题短写暴露冠词、介词、时态与提问语序问题。"
              : "第 1 遍看 3 个关键词讲 60 秒；看完最关键的 1 处修改后，隐藏全部提示 40 秒压缩再讲一遍。"}
          </p>

          <div className="mt-4 space-y-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
            <div className="flex items-center justify-between">
              <span>口头骨架快换</span>
              <span className="font-semibold text-slate-800">
                {Object.values(oralDone).filter(Boolean).length} / {oralItems.length || 0}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>情景短写批改</span>
              <span className={writeAudit ? "font-semibold text-emerald-700" : "text-slate-500"}>
                {writeAudit ? "已完成 ✓" : `已写 ${answeredCount} 题`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>脱稿复述</span>
              <span className={attempt1 ? "font-semibold text-emerald-700" : "text-slate-500"}>
                {attempt2 ? "双遍完成 ✓✓" : attempt1 ? "第 1 遍 ✓" : "待开始"}
              </span>
            </div>
          </div>

          {dueWeaknesses.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950">
              <div className="font-semibold">今日自动回炉卡壳点</div>
              <ul className="mt-1.5 space-y-1">
                {dueWeaknesses.map((w) => (
                  <li key={w.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      {WEAKNESS_CATEGORY_LABELS[w.category] || w.category} · {w.label_zh}
                    </span>
                    <span className="shrink-0 text-[10px] text-amber-800">
                      {w.clean_streak_days}/{w.target_clean_days}天
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-5 space-y-2">
            {subStep === "write" ? (
              <button
                type="button"
                onClick={() => setSubStep("retell")}
                className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
              >
                去 2B · 脱稿复述
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  voice.stop(true);
                  onProceedChat("mixed");
                }}
                className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
              >
                下一步 · 2 答 2 问对话
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onBackReading}
              className="studio-action min-h-[40px] w-full text-xs"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              回看第 1 步原文与骨架
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};
