import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, History, Pause, Play, Sparkles, TrendingUp } from "lucide-react";
import { api } from "../api";
import type { TimeMachinePair, TimeMachineResponse } from "../types";

interface TimeMachineCardProps {
  onOpenSessionById?: (sessionId: number) => void;
}

export const TimeMachineCard: React.FC<TimeMachineCardProps> = ({ onOpenSessionById }) => {
  const [data, setData] = useState<TimeMachineResponse | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [playingPhase, setPlayingPhase] = useState<null | "before" | "after" | "seq_before" | "seq_after">(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const genRef = useRef(0);

  const stopAll = () => {
    genRef.current += 1;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onpause = null;
      audioRef.current = null;
    }
    setPlayingPhase(null);
  };

  useEffect(() => {
    let active = true;
    api
      .getTimeMachine()
      .then((res) => {
        if (active) setData(res);
      })
      .catch(() => {});
    return () => {
      active = false;
      stopAll();
    };
  }, []);

  if (!data || !data.ready || !data.pair) return null;

  const pairs: TimeMachinePair[] =
    data.same_material_pairs.length > 0 ? data.same_material_pairs : [data.pair];
  const pair = pairs[selectedIdx] || data.pair;

  const playSingle = (which: "before" | "after") => {
    if (playingPhase === which) {
      stopAll();
      return;
    }
    stopAll();
    const myGen = genRef.current;
    const url = which === "before" ? pair.before.audio_url : pair.after.audio_url;
    const audio = new Audio(url);
    audioRef.current = audio;
    setPlayingPhase(which);
    audio.onended = () => {
      if (genRef.current === myGen) setPlayingPhase(null);
    };
    audio.play().catch(() => {
      if (genRef.current === myGen) setPlayingPhase(null);
    });
  };

  const playSequential = () => {
    if (playingPhase === "seq_before" || playingPhase === "seq_after") {
      stopAll();
      return;
    }
    stopAll();
    const myGen = genRef.current;
    const first = new Audio(pair.before.audio_url);
    audioRef.current = first;
    setPlayingPhase("seq_before");
    first.onended = () => {
      if (genRef.current !== myGen) return;
      timerRef.current = window.setTimeout(() => {
        if (genRef.current !== myGen) return;
        const second = new Audio(pair.after.audio_url);
        audioRef.current = second;
        setPlayingPhase("seq_after");
        second.onended = () => {
          if (genRef.current === myGen) setPlayingPhase(null);
        };
        second.play().catch(() => {
          if (genRef.current === myGen) setPlayingPhase(null);
        });
      }, 650);
    };
    first.play().catch(() => {
      if (genRef.current === myGen) setPlayingPhase(null);
    });
  };

  const fmtDate = (iso: string) => (iso || "").replace("T", " ").slice(5, 16);
  const seqActive = playingPhase === "seq_before" || playingPhase === "seq_after";

  return (
    <div className="studio-card overflow-hidden border-[#bfd7fe] bg-gradient-to-br from-[#f8fbff] via-white to-[#f6f9ff] p-4 sm:p-5 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex size-8 items-center justify-center rounded-xl bg-[#eef4ff] text-[#174eb0]">
            <History className="size-4" />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">声音时光机 · 听见自己的进步</div>
            <div className="text-[11.5px] text-slate-500">
              已累计开口精修 {data.total_takes} 遍（跨越 {data.distinct_days} 天），别只看今天的错题，听听前后对比
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={playSequential}
          className="btn-primary !min-h-[36px] !rounded-full !px-4 !text-xs"
        >
          {seqActive ? <Pause className="size-3.5 fill-current" /> : <Play className="size-3.5 fill-current" />}
          {playingPhase === "seq_before"
            ? "正在播：以前的你…"
            : playingPhase === "seq_after"
            ? "正在播：最近的你…"
            : "连播对比：以前 → 现在"}
        </button>
      </div>

      {data.highlights_zh.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {data.highlights_zh.map((h, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-[11.5px] font-medium text-emerald-800 ring-1 ring-emerald-200/80"
            >
              <TrendingUp className="size-3 shrink-0" />
              {h}
            </span>
          ))}
        </div>
      )}

      {pairs.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-400">同材料多遍对比：</span>
          {pairs.map((p, idx) => (
            <button
              key={`${p.material_id}-${idx}`}
              type="button"
              onClick={() => {
                stopAll();
                setSelectedIdx(idx);
              }}
              className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                selectedIdx === idx
                  ? "bg-[#174eb0] text-white"
                  : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900"
              }`}
            >
              {p.material_title.slice(0, 18)}
              {p.material_title.length > 18 ? "…" : ""} ({p.takes_count}遍)
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
        {/* Before */}
        <div
          className={`rounded-xl border p-3 transition ${
            playingPhase === "before" || playingPhase === "seq_before"
              ? "border-[#174eb0] bg-[#eef4ff]/60"
              : "border-slate-200/80 bg-white"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600">
              早期录音 · {fmtDate(pair.before.created_at)}
            </span>
            <button
              type="button"
              onClick={() => playSingle("before")}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#174eb0] hover:underline"
            >
              {playingPhase === "before" ? <Pause className="size-3" /> : <Play className="size-3 fill-current" />}
              {playingPhase === "before" ? "暂停" : "单独听"}
            </button>
          </div>
          <div className="mt-1.5 truncate text-xs font-medium text-slate-800">{pair.before.material_title}</div>
          <div className="mt-1 flex flex-wrap gap-2 font-mono text-[11px] text-slate-500 tabular-nums">
            {pair.before.accuracy !== null && <span>准确 {pair.before.accuracy}</span>}
            {pair.before.prosody !== null && <span>韵律 {pair.before.prosody}</span>}
            <span>{pair.before.duration_sec}s</span>
          </div>
        </div>

        <div className="hidden justify-center text-slate-400 md:flex">
          <ArrowRight className="size-4" />
        </div>

        {/* After */}
        <div
          className={`rounded-xl border p-3 transition ${
            playingPhase === "after" || playingPhase === "seq_after"
              ? "border-emerald-500 bg-emerald-50/50"
              : "border-emerald-200/80 bg-white"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700">
              <Sparkles className="size-2.5" />
              最近录音 · {fmtDate(pair.after.created_at)}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => playSingle("after")}
                className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
              >
                {playingPhase === "after" ? <Pause className="size-3" /> : <Play className="size-3 fill-current" />}
                {playingPhase === "after" ? "暂停" : "单独听"}
              </button>
              {onOpenSessionById && (
                <button
                  type="button"
                  onClick={() => {
                    stopAll();
                    onOpenSessionById(pair.after.session_id);
                  }}
                  className="text-[11px] text-slate-400 hover:text-[#174eb0]"
                >
                  打开
                </button>
              )}
            </div>
          </div>
          <div className="mt-1.5 truncate text-xs font-medium text-slate-800">{pair.after.material_title}</div>
          <div className="mt-1 flex flex-wrap gap-2 font-mono text-[11px] text-slate-600 tabular-nums">
            {pair.after.accuracy !== null && (
              <span>
                准确 <strong className="text-slate-900">{pair.after.accuracy}</strong>
                {pair.delta_accuracy !== null && pair.delta_accuracy !== 0 && (
                  <span className={pair.delta_accuracy > 0 ? "ml-0.5 text-emerald-600" : "ml-0.5 text-slate-400"}>
                    ({pair.delta_accuracy > 0 ? "+" : ""}{pair.delta_accuracy})
                  </span>
                )}
              </span>
            )}
            {pair.after.prosody !== null && (
              <span>
                韵律 <strong className="text-slate-900">{pair.after.prosody}</strong>
                {pair.delta_prosody !== null && pair.delta_prosody !== 0 && (
                  <span className={pair.delta_prosody > 0 ? "ml-0.5 text-emerald-600" : "ml-0.5 text-slate-400"}>
                    ({pair.delta_prosody > 0 ? "+" : ""}{pair.delta_prosody})
                  </span>
                )}
              </span>
            )}
            <span>{pair.after.duration_sec}s</span>
          </div>
        </div>
      </div>
    </div>
  );
};
