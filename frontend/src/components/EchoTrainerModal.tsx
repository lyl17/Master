import React, { useEffect, useRef, useState } from "react";
import { X, Play, Pause, RotateCcw, Volume2, Mic } from "lucide-react";
import { formatTextByFadeLevel } from "../utils/thoughtGroups";

interface EchoTrainerModalProps {
  open: boolean;
  title: string;
  audioUrl: string;
  text: string;
  startSec?: number;
  endSec?: number;
  durationSec: number;
  onClose: () => void;
}

type Phase = "idle" | "listening" | "echo" | "done";

export const EchoTrainerModal: React.FC<EchoTrainerModalProps> = ({
  open,
  title,
  audioUrl,
  text,
  startSec = 0,
  endSec,
  durationSec,
  onClose,
}) => {
  const [repeats, setRepeats] = useState<number>(5);
  const [gapRatio, setGapRatio] = useState<number>(1.5);
  const [autoHideAfterFirst, setAutoHideAfterFirst] = useState<boolean>(true);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);

  const [phase, setPhase] = useState<Phase>("idle");
  const [round, setRound] = useState<number>(1);
  const [paused, setPaused] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const seqRef = useRef<number>(0);

  const effectiveEnd = endSec && endSec > startSec ? endSec : Math.max(0.5, durationSec);
  const clipDur = Math.max(0.6, effectiveEnd - startSec);

  const cleanupPlayback = () => {
    seqRef.current += 1;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
    }
  };

  useEffect(() => {
    if (!open) {
      cleanupPlayback();
      setPhase("idle");
      setRound(1);
      setPaused(false);
      setProgress(0);
    }
    return () => cleanupPlayback();
  }, [open]);

  const startProgressLoop = (totalMs: number, seq: number) => {
    const startTs = performance.now();
    const tick = () => {
      if (seqRef.current !== seq) return;
      const pct = Math.min(100, ((performance.now() - startTs) / totalMs) * 100);
      setProgress(pct);
      if (pct < 100) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const runRound = (currentRound: number) => {
    cleanupPlayback();
    const seq = seqRef.current;
    setRound(currentRound);
    setPhase("listening");
    setPaused(false);
    setProgress(0);

    const audio = new Audio(audioUrl);
    audio.preload = "auto";
    audio.playbackRate = playbackRate;
    audioRef.current = audio;

    const listenMs = (clipDur / playbackRate) * 1000;
    const echoMs = Math.max(1200, listenMs * gapRatio);
    let enteredEcho = false;

    const enterEchoPhase = () => {
      if (seqRef.current !== seq || enteredEcho) return;
      enteredEcho = true;
      audio.pause();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      setPhase("echo");
      setProgress(0);
      startProgressLoop(echoMs, seq);
      timerRef.current = window.setTimeout(() => {
        if (seqRef.current !== seq) return;
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        if (currentRound < repeats) {
          runRound(currentRound + 1);
        } else {
          setPhase("done");
          setProgress(100);
        }
      }, echoMs);
    };

    const beginMedia = () => {
      if (seqRef.current !== seq) return;
      try {
        audio.currentTime = Math.max(0, startSec);
      } catch {
        // ignore if metadata not yet seekable
      }
      audio.play().then(() => {
        if (seqRef.current !== seq) {
          audio.pause();
          return;
        }
        // Only start progress bar AFTER playback actually begins!
        startProgressLoop(listenMs, seq);
        const onTime = () => {
          if (seqRef.current !== seq) return;
          if (audio.currentTime >= effectiveEnd - 0.03) {
            audio.removeEventListener("timeupdate", onTime);
            enterEchoPhase();
          }
        };
        audio.addEventListener("timeupdate", onTime);
        audio.addEventListener("ended", enterEchoPhase, { once: true });
      }).catch(() => {
        if (seqRef.current === seq) enterEchoPhase();
      });
    };

    if (audio.readyState >= 1) {
      beginMedia();
    } else {
      audio.addEventListener("loadedmetadata", beginMedia, { once: true });
      audio.load();
    }
  };

  const handleStop = () => {
    cleanupPlayback();
    setPhase("idle");
    setPaused(true);
    setProgress(0);
  };

  // Keyboard shortcuts inside Echo focus mode
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        if (phase === "idle" || phase === "done" || paused) {
          runRound(phase === "done" ? 1 : round);
        } else {
          handleStop();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!open) return null;

  const hideTextThisRound = autoHideAfterFirst && phase !== "idle" && round > 1 && phase !== "done";
  const displayedText =
    hideTextThisRound
      ? ""
      : round === 2 && !autoHideAfterFirst
      ? formatTextByFadeLevel(text, "full")
      : text;

  return (
    <div role="dialog" aria-modal="true" aria-label="Echo 自动留白跟读" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 p-3 backdrop-blur-sm sm:p-5">
      <div className="relative flex max-h-[calc(100dvh-32px)] w-full max-w-3xl flex-col overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/10">
        {/* Top bar */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <span className="shrink-0 text-sm font-semibold text-sky-700">
              Echo 自动留白跟读
            </span>
            <span className="truncate text-xs text-slate-500" title={title}>{title}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
              第 {round} / {repeats} 遍
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              title="退出 (Esc)"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Center Pure Focus Stage */}
        <div className="flex min-h-48 flex-col items-center justify-center px-4 py-5 text-center sm:px-8 sm:py-8">
          {/* Phase indicator */}
          <div role="status" className="mb-5 shrink-0">
            {phase === "listening" && (
              <span className="inline-flex items-center gap-2 rounded-full bg-sky-50 px-4 py-1.5 text-sm font-semibold text-sky-700 ring-1 ring-sky-200">
                <Volume2 className="h-4 w-4 animate-pulse" />
                认真听原声...
              </span>
            )}
            {phase === "echo" && (
              <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-4 py-1.5 text-sm font-semibold text-amber-700 ring-1 ring-amber-200">
                <Mic className="h-4 w-4 animate-pulse" />
                留白时间 · 请大声模仿！
              </span>
            )}
            {phase === "done" && (
              <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-4 py-1.5 text-sm font-semibold text-emerald-700 ring-1 ring-emerald-200">
                已完成 {repeats} 遍跟读
              </span>
            )}
            {phase === "idle" && (
              <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-4 py-1.5 text-xs font-medium text-slate-600">
                先听原声，在留白时跟读 · Space 开始
              </span>
            )}
          </div>

          {/* Main text */}
          <div className="min-h-0 w-full max-w-2xl overflow-y-auto overscroll-contain px-1">
            {hideTextThisRound ? (
              <div className="flex flex-col items-center gap-2 text-slate-400">
                <div className="text-lg font-medium tracking-wide">（第 {round} 遍已自动隐藏文本 · 凭耳朵与节奏模仿）</div>
                <div className="text-xs text-slate-400">不用看字，尽量还原刚才听到的重音与起伏</div>
              </div>
            ) : (
              <p className="text-pretty text-lg font-medium leading-relaxed text-slate-900 sm:text-2xl">
                {displayedText || "（未填写文本 · 纯听辨模仿）"}
              </p>
            )}
          </div>

          {/* Smooth progress bar */}
          <div className="mt-5 h-1.5 shrink-0 w-full max-w-lg overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all duration-75 ${
                phase === "echo"
                  ? "bg-amber-500"
                  : phase === "done"
                  ? "bg-emerald-500"
                  : "bg-sky-500"
              }`}
              style={{ width: `${progress}%` }}
            />
          </div>
          <div className="mt-2 font-mono text-[11px] text-slate-400 tabular-nums">
            片段 {clipDur.toFixed(1)}s · 留白 {(clipDur * gapRatio).toFixed(1)}s ({gapRatio}x)
          </div>
        </div>

        {/* Bottom Controls */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50 px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <label className="inline-flex items-center gap-1.5">
              <span>重复</span>
              <select
                value={repeats}
                onChange={(e) => setRepeats(Number(e.target.value))}
                disabled={phase === "listening" || phase === "echo"}
                className="studio-input px-2 py-1 text-xs"
              >
                <option value={3}>3 遍</option>
                <option value={5}>5 遍</option>
                <option value={10}>10 遍</option>
              </select>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>留白</span>
              <select
                value={gapRatio}
                onChange={(e) => setGapRatio(Number(e.target.value))}
                disabled={phase === "listening" || phase === "echo"}
                className="studio-input px-2 py-1 text-xs"
              >
                <option value={1.2}>1.2x</option>
                <option value={1.5}>1.5x</option>
                <option value={2.0}>2.0x</option>
              </select>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>语速</span>
              <select
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
                disabled={phase === "listening" || phase === "echo"}
                className="studio-input px-2 py-1 text-xs"
              >
                <option value={0.8}>0.8x</option>
                <option value={1.0}>1.0x</option>
              </select>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={autoHideAfterFirst}
                onChange={(e) => setAutoHideAfterFirst(e.target.checked)}
                className="rounded border-slate-300 accent-sky-600"
              />
              <span>第 1 遍后隐藏文本</span>
            </label>
          </div>

          <div className="flex w-full justify-end sm:w-auto">
            {phase === "listening" || phase === "echo" ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Pause className="h-3.5 w-3.5" />
                暂停
              </button>
            ) : (
              <button
                type="button"
                onClick={() => runRound(phase === "done" ? 1 : round)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-500"
              >
                {phase === "done" ? <RotateCcw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {phase === "done" ? "再来一轮" : "开始跟读"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
