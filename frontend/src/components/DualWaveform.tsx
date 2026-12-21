import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import { Play, Pause, Square, Repeat, ArrowLeftRight, Gauge } from "lucide-react";

export interface DualWaveformHandle {
  seekAndPlayRef: (startSec: number, endSec?: number) => void;
  playABWordPair: (
    refStart: number,
    refEnd: number,
    userStart: number,
    userEnd: number,
    contextPad?: number
  ) => void;
  seekBoth: (timeSec: number) => void;
}

interface DualWaveformProps {
  refUrl: string;
  userUrl: string;
  refDuration: number;
  userDuration: number;
  onTimeUpdate?: (track: "ref" | "user", time: number) => void;
}

export const DualWaveform = React.forwardRef<DualWaveformHandle, DualWaveformProps>(
  ({ refUrl, userUrl, refDuration, userDuration, onTimeUpdate }, ref) => {
    const refContainer = useRef<HTMLDivElement | null>(null);
    const userContainer = useRef<HTMLDivElement | null>(null);
    const refWs = useRef<WaveSurfer | null>(null);
    const userWs = useRef<WaveSurfer | null>(null);
    const refRegions = useRef<RegionsPlugin | null>(null);
    const userRegions = useRef<RegionsPlugin | null>(null);

    const [playingTrack, setPlayingTrack] = useState<"ref" | "user" | "ab" | null>(null);
    const [playbackRate, setPlaybackRate] = useState<number>(1.0);
    const [refTime, setRefTime] = useState(0);
    const [userTime, setUserTime] = useState(0);
    const [abRange, setAbRange] = useState<{ start: number; end: number } | null>(null);
    const abStopRef = useRef<number | null>(null);

    const clearAbTimer = () => {
      if (abStopRef.current) {
        window.clearTimeout(abStopRef.current);
        abStopRef.current = null;
      }
    };

    const stopAll = () => {
      clearAbTimer();
      refWs.current?.pause();
      userWs.current?.pause();
      setPlayingTrack(null);
    };

    useEffect(() => {
      if (!refContainer.current || !userContainer.current) return;

      const rPlugin = RegionsPlugin.create();
      const uPlugin = RegionsPlugin.create();
      refRegions.current = rPlugin;
      userRegions.current = uPlugin;

      const ws1 = WaveSurfer.create({
        container: refContainer.current,
        waveColor: "rgba(34, 211, 238, 0.34)",
        progressColor: "#22d3ee",
        cursorColor: "#a5f3fc",
        cursorWidth: 2,
        height: 68,
        barWidth: 2,
        barGap: 2,
        barRadius: 2,
        normalize: true,
        url: refUrl,
        plugins: [rPlugin],
      });

      const ws2 = WaveSurfer.create({
        container: userContainer.current,
        waveColor: "rgba(251, 191, 36, 0.34)",
        progressColor: "#fbbf24",
        cursorColor: "#fde68a",
        cursorWidth: 2,
        height: 68,
        barWidth: 2,
        barGap: 2,
        barRadius: 2,
        normalize: true,
        url: userUrl,
        plugins: [uPlugin],
      });

      rPlugin.enableDragSelection({
        color: "rgba(34, 211, 238, 0.14)",
      });

      rPlugin.on("region-created", (region) => {
        rPlugin.getRegions().forEach((r) => {
          if (r.id !== region.id) r.remove();
        });
        setAbRange({ start: region.start, end: region.end });
      });

      rPlugin.on("region-updated", (region) => {
        setAbRange({ start: region.start, end: region.end });
      });

      ws1.on("timeupdate", (t) => {
        setRefTime(t);
        onTimeUpdate?.("ref", t);
      });
      ws2.on("timeupdate", (t) => {
        setUserTime(t);
        onTimeUpdate?.("user", t);
      });

      ws1.on("finish", () => {
        setPlayingTrack((cur) => (cur === "ref" ? null : cur));
      });
      ws2.on("finish", () => {
        setPlayingTrack((cur) => (cur === "user" ? null : cur));
      });

      refWs.current = ws1;
      userWs.current = ws2;

      return () => {
        clearAbTimer();
        ws1.destroy();
        ws2.destroy();
      };
    }, [refUrl, userUrl]);

    useEffect(() => {
      refWs.current?.setPlaybackRate(playbackRate);
      userWs.current?.setPlaybackRate(playbackRate);
    }, [playbackRate]);

    const toggleTrack = (track: "ref" | "user") => {
      clearAbTimer();
      const target = track === "ref" ? refWs.current : userWs.current;
      const other = track === "ref" ? userWs.current : refWs.current;
      if (!target) return;

      if (playingTrack === track) {
        target.pause();
        setPlayingTrack(null);
      } else {
        other?.pause();
        target.play();
        setPlayingTrack(track);
      }
    };

    const playABSegmentPair = (rStart: number, rEnd: number, uStart: number, uEnd: number) => {
      stopAll();
      const ws1 = refWs.current;
      const ws2 = userWs.current;
      if (!ws1 || !ws2) return;

      const d1 = ws1.getDuration() || refDuration || 1;
      const d2 = ws2.getDuration() || userDuration || 1;

      const rs = Math.max(0, Math.min(d1 - 0.1, rStart));
      const re = Math.min(d1, Math.max(rs + 0.25, rEnd));
      const us = Math.max(0, Math.min(d2 - 0.1, uStart));
      const ue = Math.min(d2, Math.max(us + 0.25, uEnd));

      refRegions.current?.clearRegions();
      userRegions.current?.clearRegions();
      refRegions.current?.addRegion({ start: rs, end: re, color: "rgba(34, 211, 238, 0.2)" });
      userRegions.current?.addRegion({ start: us, end: ue, color: "rgba(251, 191, 36, 0.2)" });
      setAbRange({ start: rs, end: re });

      setPlayingTrack("ab");
      ws1.seekTo(Math.max(0, Math.min(1, rs / d1)));
      ws1.play();

      abStopRef.current = window.setTimeout(() => {
        ws1.pause();
        abStopRef.current = window.setTimeout(() => {
          ws2.seekTo(Math.max(0, Math.min(1, us / d2)));
          ws2.play();
          abStopRef.current = window.setTimeout(() => {
            ws2.pause();
            setPlayingTrack(null);
          }, ((ue - us) / playbackRate) * 1000 + 80);
        }, 260);
      }, ((re - rs) / playbackRate) * 1000 + 80);
    };

    const playABCompare = () => {
      const d1 = refWs.current?.getDuration() || refDuration || 1;
      const d2 = userWs.current?.getDuration() || userDuration || 1;
      const start = abRange ? abRange.start : 0;
      const end = abRange ? Math.min(abRange.end, d1) : d1;
      const uStart = Math.min(d2 * (start / d1), Math.max(0, d2 - 0.3));
      const uEnd = Math.min(d2, Math.max(uStart + 0.4, d2 * (end / d1)));
      playABSegmentPair(start, end, uStart, uEnd);
    };

    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.code === "Space") {
          e.preventDefault();
          toggleTrack("ref");
        } else if (e.key.toLowerCase() === "a" && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          playABCompare();
        } else if (e.key === "Escape") {
          stopAll();
        }
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    });

    useImperativeHandle(ref, () => ({
      seekAndPlayRef: (startSec: number, endSec?: number) => {
        stopAll();
        const ws = refWs.current;
        if (!ws) return;
        const dur = ws.getDuration() || refDuration || 1;
        ws.seekTo(Math.max(0, Math.min(1, startSec / dur)));
        if (endSec && endSec > startSec && refRegions.current) {
          refRegions.current.clearRegions();
          refRegions.current.addRegion({
            start: startSec,
            end: Math.min(endSec, dur),
            color: "rgba(34, 211, 238, 0.18)",
          });
          setAbRange({ start: startSec, end: Math.min(endSec, dur) });
          ws.play();
          setPlayingTrack("ref");
          abStopRef.current = window.setTimeout(() => {
            ws.pause();
            setPlayingTrack(null);
          }, ((endSec - startSec) / playbackRate) * 1000 + 80);
        } else {
          ws.play();
          setPlayingTrack("ref");
        }
      },
      playABWordPair: (
        refStart: number,
        refEnd: number,
        userStart: number,
        userEnd: number,
        contextPad = 0.4
      ) => {
        playABSegmentPair(
          refStart - contextPad,
          refEnd + contextPad,
          userStart - contextPad,
          userEnd + contextPad
        );
      },
      seekBoth: (timeSec: number) => {
        const d1 = refWs.current?.getDuration() || refDuration || 1;
        const d2 = userWs.current?.getDuration() || userDuration || 1;
        refWs.current?.seekTo(Math.max(0, Math.min(1, timeSec / d1)));
        userWs.current?.seekTo(Math.max(0, Math.min(1, timeSec / d2)));
      },
    }));

    const clearRegion = () => {
      refRegions.current?.clearRegions();
      userRegions.current?.clearRegions();
      setAbRange(null);
    };

    const fmt = (s: number) => `${s.toFixed(2)}s`;

    return (
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-100">双轨联动波形</h3>
              <span className="hidden items-center gap-1 text-[11px] text-slate-500 sm:inline-flex">
                <span className="kbd">Space</span> 播参考
                <span className="kbd ml-1">A</span> A/B对比
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500">
              点击原稿单词或问题卡片，双轨将精准跳转到该词前后 0.4s 上下文进行 A/B 点读
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPlaybackRate((r) => (r === 1 ? 0.8 : r === 0.8 ? 0.7 : 1))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-200 tabular-nums transition hover:border-cyan-400/40 hover:text-cyan-300"
              title="切换倍速"
            >
              <Gauge className="h-3.5 w-3.5 text-cyan-400" />
              {playbackRate.toFixed(1)}x
            </button>

            <button
              type="button"
              onClick={playABCompare}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                playingTrack === "ab"
                  ? "bg-cyan-400 text-slate-950 shadow-sm shadow-cyan-400/30"
                  : "border border-cyan-400/35 bg-cyan-500/12 text-cyan-300 hover:bg-cyan-500/20"
              }`}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              {abRange ? `A/B (${abRange.start.toFixed(1)}–${abRange.end.toFixed(1)}s)` : "A/B 对比"}
            </button>

            {playingTrack && (
              <button
                type="button"
                onClick={stopAll}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-white/[0.08]"
              >
                <Square className="h-3 w-3 fill-current" />
                停止
              </button>
            )}

            {abRange && (
              <button
                type="button"
                onClick={clearRegion}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200"
              >
                <Repeat className="h-3 w-3" />
                清除框选
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5">
          <div
            className={`studio-subcard p-3 transition ${
              playingTrack === "ref" || playingTrack === "ab"
                ? "border-cyan-400/45 ring-1 ring-cyan-400/20"
                : "border-cyan-500/15"
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleTrack("ref")}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-cyan-400/15 text-cyan-300 transition hover:bg-cyan-400/30"
                >
                  {playingTrack === "ref" ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3 ml-0.5" />}
                </button>
                <span className="text-[11px] font-semibold tracking-wide text-cyan-300">REF · 参考原声</span>
              </div>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {fmt(refTime)} <span className="text-slate-600">/</span> {fmt(refDuration)}
              </span>
            </div>
            <div ref={refContainer} className="w-full" />
          </div>

          <div
            className={`studio-subcard p-3 transition ${
              playingTrack === "user" || playingTrack === "ab"
                ? "border-amber-400/45 ring-1 ring-amber-400/20"
                : "border-amber-500/15"
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleTrack("user")}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-400/15 text-amber-300 transition hover:bg-amber-400/30"
                >
                  {playingTrack === "user" ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3 ml-0.5" />}
                </button>
                <span className="text-[11px] font-semibold tracking-wide text-amber-300">MINE · 我的模仿</span>
              </div>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {fmt(userTime)} <span className="text-slate-600">/</span> {fmt(userDuration)}
              </span>
            </div>
            <div ref={userContainer} className="w-full" />
          </div>
        </div>
      </div>
    );
  }
);

DualWaveform.displayName = "DualWaveform";
