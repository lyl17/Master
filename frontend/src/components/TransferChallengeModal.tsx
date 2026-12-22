import React, { useEffect, useState } from "react";
import { Loader2, MessageSquareText, RefreshCw, Sparkles, X } from "lucide-react";
import { api } from "../api";
import type { TransferChallengeParsed, TransferEvalParsed } from "../types";
import { AudioRecorder } from "./AudioRecorder";

interface TransferChallengeModalProps {
  open: boolean;
  materialId: number;
  materialTitle: string;
  onClose: () => void;
}

export const TransferChallengeModal: React.FC<TransferChallengeModalProps> = ({
  open,
  materialId,
  materialTitle,
  onClose,
}) => {
  const [loadingChallenge, setLoadingChallenge] = useState(false);
  const [challenge, setChallenge] = useState<TransferChallengeParsed | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [evalRes, setEvalRes] = useState<TransferEvalParsed | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadChallenge = async () => {
    setError(null);
    setEvalRes(null);
    setLoadingChallenge(true);
    try {
      const res = await api.transferChallenge(materialId);
      setChallenge(res.parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成迁移挑战失败");
    } finally {
      setLoadingChallenge(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadChallenge();
    }
  }, [open, materialId]);

  if (!open) return null;

  const handleRecorded = async (file: File) => {
    if (!challenge?.scenario_cn) return;
    setError(null);
    setEvaluating(true);
    try {
      const form = new FormData();
      form.append("audio", file);
      form.append("scenario_cn", challenge.scenario_cn);
      form.append(
        "target_chunks",
        JSON.stringify((challenge.target_chunks || []).map((c) => c.chunk))
      );
      const res = await api.transferEval(materialId, form);
      setEvalRes(res.parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "口语点评失败");
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
              <MessageSquareText className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-bold text-slate-900">
                30 秒脱稿迁移挑战 · Gemini 直听点评
              </h3>
              <p className="truncate text-[11px] text-slate-500">取材自：{materialTitle}</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loadingChallenge || evaluating}
              onClick={() => void loadChallenge()}
              title="换一个情景题"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loadingChallenge ? "animate-spin" : ""}`} />
              换题
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              {error}
            </div>
          )}

          {loadingChallenge ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
              Gemini 正在从本段原稿提炼地道语块并出题…
            </div>
          ) : challenge ? (
            <>
              <div className="space-y-2.5 rounded-xl border border-violet-200/80 bg-violet-50/40 p-4">
                <div className="text-[11px] font-semibold text-violet-700">
                  本次目标语块（尽量自然用进你的表达里）
                </div>
                <div className="flex flex-wrap gap-2">
                  {(challenge.target_chunks || []).map((tc, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-xs ring-1 ring-violet-200"
                    >
                      <span className="font-semibold text-slate-900">{tc.chunk}</span>
                      <span className="text-[11px] text-slate-500">{tc.meaning_cn}</span>
                    </span>
                  ))}
                </div>
                <div className="pt-1 text-sm font-semibold leading-relaxed text-slate-900">
                  {challenge.scenario_cn}
                </div>
                {challenge.sample_opener && (
                  <p className="text-[11.5px] text-slate-500">
                    开口提示：<span className="font-mono text-sky-700">“{challenge.sample_opener} …”</span>
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                <div className="mb-2 text-[11px] font-semibold text-slate-700">
                  直接脱稿说 15–25 秒，停止录音后 Gemini 自动听音点评：
                </div>
                <AudioRecorder
                  onRecorded={(f) => void handleRecorded(f)}
                  disabled={evaluating}
                />
                {evaluating && (
                  <div className="mt-2.5 inline-flex items-center gap-1.5 text-violet-700">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Gemini 正在亲耳听你的自由口语并检查发音迁移…
                  </div>
                )}
              </div>

              {evalRes && (
                <div className="space-y-3 rounded-xl border border-emerald-200/80 bg-emerald-50/30 p-4">
                  <div className="inline-flex items-center gap-1 text-xs font-bold text-emerald-900">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                    Gemini 自由口语点评
                  </div>
                  {evalRes.transcript && (
                    <div className="rounded-lg bg-white p-2.5 ring-1 ring-slate-200/80">
                      <div className="text-[10.5px] font-semibold text-slate-400">你刚才说的</div>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-slate-800">
                        {evalRes.transcript}
                      </p>
                    </div>
                  )}
                  {evalRes.chunk_feedback && (
                    <div>
                      <div className="text-[11px] font-semibold text-slate-600">语块运用与地道度</div>
                      <p className="mt-0.5 text-[12.5px] leading-relaxed text-slate-800">
                        {evalRes.chunk_feedback}
                      </p>
                    </div>
                  )}
                  {evalRes.pronunciation_carryover && (
                    <div>
                      <div className="text-[11px] font-semibold text-amber-800">
                        ⭐ 脱稿发音习惯迁移（R化 / z≠dz / L / /aɪ/）
                      </div>
                      <p className="mt-0.5 text-[12.5px] leading-relaxed text-slate-800">
                        {evalRes.pronunciation_carryover}
                      </p>
                    </div>
                  )}
                  {evalRes.more_native_version && (
                    <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-3">
                      <div className="text-[11px] font-semibold text-sky-800">更地道的美式母语改写版</div>
                      <p className="mt-1 text-[13px] font-medium leading-relaxed text-slate-900">
                        {evalRes.more_native_version}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
