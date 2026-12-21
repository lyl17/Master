import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import { Play, Pause, Repeat, ArrowLeftRight, Gauge } from "lucide-react";

export interface DualWaveformHandle {
  seekAndPlayRef: (startSec: number, endSec?: number) => void;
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
      refRegions.current = rPlugin;

      const ws1 = WaveSurfer.create({
        container: refContainer.current,
        waveColor: "rgba(34, 211, 238, 0.42)",
        progressColor: "#22d3ee",
        cursorColor: "#67e8f9",
        cursorWidth: 2,
        height: 76,
        barWidth: 2,
        barGap: 2,
        barRadius: 2,
        normalize: true,
        url: refUrl,
        plugins: [rPlugin],
      });

      const ws2 = WaveSurfer.create({
        container: userContainer.current,
        waveColor: "rgba(251, 191, 36, 0.42)",
        progressColor: "#fbbf24",
        cursorColor: "#fde68a",
        cursorWidth: 2,
        height: 76,
        barWidth: 2,
        barGap: 2,
        barRadius: 2,
        normalize: true,
        url: userUrl,
      });

      rPlugin.enableDragSelection({
        color: "rgba(34, 211, 238, 0.16)",
      });

      rPlugin.on("region-created", (region) => {
        // Keep only one active selection region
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
      seekBoth: (timeSec: number) => {
        const d1 = refWs.current?.getDuration() || refDuration || 1;
        const d2 = userWs.current?.getDuration() || userDuration || 1;
        refWs.current?.seekTo(Math.max(0, Math.min(1, timeSec / d1)));
        userWs.current?.seekTo(Math.max(0, Math.min(1, timeSec / d2)));
      },
    }));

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

    const playABCompare = () => {
      stopAll();
      const ws1 = refWs.current;
      const ws2 = userWs.current;
      if (!ws1 || !ws2) return;

      const d1 = ws1.getDuration() || refDuration || 1;
      const d2 = ws2.getDuration() || userDuration || 1;
      const start = abRange ? abRange.start : 0;
      const end = abRange ? Math.min(abRange.end, d1) : d1;
      const segDur = Math.max(0.4, end - start);

      // Proportional range for user audio so different speaking speeds stay roughly aligned
      const uStart = Math.min(d2 * (start / d1), Math.max(0, d2 - 0.3));
      const uEnd = Math.min(d2, Math.max(uStart + 0.4, d2 * (end / d1)));
      const uSegDur = uEnd - uStart;

      setPlayingTrack("ab");
      ws1.seekTo(Math.max(0, Math.min(1, start / d1)));
      ws1.play();

      abStopRef.current = window.setTimeout(() => {
        ws1.pause();
        abStopRef.current = window.setTimeout(() => {
          ws2.seekTo(Math.max(0, Math.min(1, uStart / d2)));
          ws2.play();
          abStopRef.current = window.setTimeout(() => {
            ws2.pause();
            setPlayingTrack(null);
          }, (uSegDur / playbackRate) * 1000 + 80);
        }, 250);
      }, (segDur / playbackRate) * 1000 + 80);
    };

    const clearRegion = () => {
      refRegions.current?.clearRegions();
      setAbRange(null);
    };

    const fmt = (s: number) => `${s.toFixed(2)}s`;

    return (
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">双轨联动波形工作台</h3>
            <p className="mt-0.5 text-xs text-slate-400">
              在参考波形上拖拽可框选任意句段，点击「A/B 交替对比」先听原声再听自己
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setPlaybackRate((r) => (r === 1 ? 0.8 : r === 0.8 ? 0.7 : 1))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-cyan-300"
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
                  ? "bg-cyan-400 text-slate-950"
                  : "bg-cyan-500/15 text-cyan-300 border border-cyan-500/40 hover:bg-cyan-500/25"
              }`}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              {abRange ? `A/B 对比 (${abRange.start.toFixed(1)}–${abRange.end.toFixed(1)}s)` : "A/B 对比整句"}
            </button>

            {abRange && (
              <button
                type="button"
                onClick={clearRegion}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200"
              >
                <Repeat className="h-3 w-3" />
                清除框选
              </button>
            )}
          </div>
        </div>

        <div className="space-y-3">
          {/* Reference track */}
          <div className="rounded-xl border border-cyan-500/20 bg-slate-950/60 p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleTrack("ref")}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-cyan-500/20 text-cyan-300 transition hover:bg-cyan-500/35"
                >
                  {playingTrack === "ref" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
                </button>
                <span className="text-xs font-semibold text-cyan-300">参考原声 (Ref)</span>
              </div>
              <span className="font-mono text-xs text-slate-400">
                {fmt(refTime)} / {fmt(refDuration)}
              </span>
            </div>
            <div ref={refContainer} className="w-full" />
          </div>

          {/* User track */}
          <div className="rounded-xl border border-amber-500/20 bg-slate-950/60 p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleTrack("user")}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-500/20 text-amber-300 transition hover:bg-amber-500/35"
                >
                  {playingTrack === "user" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
                </button>
                <span className="text-xs font-semibold text-amber-300">我的模仿 (Mine)</span>
              </div>
              <span className="font-mono text-xs text-slate-400">
                {fmt(userTime)} / {fmt(userDuration)}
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
