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
  loopUserThenRefPair: (
    refStart: number,
    refEnd: number,
    userStart: number,
    userEnd: number,
    contextPad?: number
  ) => void;
  stopAll: () => void;
  seekBoth: (refTimeSec: number, userTimeSec?: number) => void;
}

interface DualWaveformProps {
  refUrl: string;
  userUrl: string;
  refDuration: number;
  userDuration: number;
  shortcutsDisabled?: boolean;
  onTimeUpdate?: (track: "ref" | "user", time: number) => void;
  onTightLoopChange?: (active: boolean) => void;
}

export const DualWaveform = React.forwardRef<DualWaveformHandle, DualWaveformProps>(
  ({ refUrl, userUrl, refDuration, userDuration, shortcutsDisabled = false, onTimeUpdate, onTightLoopChange }, ref) => {
    const refContainer = useRef<HTMLDivElement | null>(null);
    const userContainer = useRef<HTMLDivElement | null>(null);
    const refWs = useRef<WaveSurfer | null>(null);
    const userWs = useRef<WaveSurfer | null>(null);
    const refRegions = useRef<RegionsPlugin | null>(null);
    const userRegions = useRef<RegionsPlugin | null>(null);

    const [playingTrack, setPlayingTrack] = useState<"ref" | "user" | "ab" | null>(null);
    const [playbackRate, setPlaybackRate] = useState<number>(1.0);
    const [loopAb, setLoopAb] = useState<boolean>(false);
    const loopAbRef = useRef<boolean>(false);
    const tightLoopActiveRef = useRef<boolean>(false);
    const [refTime, setRefTime] = useState(0);
    const [userTime, setUserTime] = useState(0);
    const [abRange, setAbRange] = useState<{ start: number; end: number } | null>(null);
    const abStopRef = useRef<number | null>(null);
    const playSeqRef = useRef(0);
    const lastExactPairRef = useRef<{ rs: number; re: number; us: number; ue: number } | null>(null);

    useEffect(() => {
      loopAbRef.current = loopAb;
    }, [loopAb]);

    const clearAbTimer = () => {
      if (abStopRef.current) {
        window.clearTimeout(abStopRef.current);
        abStopRef.current = null;
      }
    };

    const stopAll = () => {
      playSeqRef.current += 1;
      clearAbTimer();
      if (tightLoopActiveRef.current) {
        tightLoopActiveRef.current = false;
        onTightLoopChange?.(false);
      }
      refWs.current?.pause();
      userWs.current?.pause();
      setPlayingTrack(null);
    };

    const isInternalRegionRef = useRef(false);

    useEffect(() => {
      if (!refContainer.current || !userContainer.current) return;

      // Reset stale exact pair & selection when switching sessions/tracks!
      lastExactPairRef.current = null;
      setAbRange(null);
      setPlayingTrack(null);

      const rPlugin = RegionsPlugin.create();
      const uPlugin = RegionsPlugin.create();
      refRegions.current = rPlugin;
      userRegions.current = uPlugin;

      const ws1 = WaveSurfer.create({
        container: refContainer.current,
        waveColor: "rgba(49, 115, 202, 0.54)",
        progressColor: "#2363c6",
        cursorColor: "#194e9f",
        cursorWidth: 2,
        height: 50,
        barWidth: 2,
        barGap: 2,
        barRadius: 2,
        normalize: true,
        url: refUrl,
        plugins: [rPlugin],
      });

      const ws2 = WaveSurfer.create({
        container: userContainer.current,
        waveColor: "rgba(14, 142, 143, 0.52)",
        progressColor: "#087d80",
        cursorColor: "#106566",
        cursorWidth: 2,
        height: 50,
        barWidth: 2,
        barGap: 2,
        barRadius: 2,
        normalize: true,
        url: userUrl,
        plugins: [uPlugin],
      });

      rPlugin.enableDragSelection({
        color: "rgba(2, 132, 199, 0.14)",
      });

      rPlugin.on("region-created", (region) => {
        rPlugin.getRegions().forEach((r) => {
          if (r.id !== region.id) r.remove();
        });
        if (!isInternalRegionRef.current) {
          // User manually dragged a new region: drop old exact pair endpoints!
          lastExactPairRef.current = null;
        }
        setAbRange({ start: region.start, end: region.end });
      });

      rPlugin.on("region-updated", (region) => {
        if (!isInternalRegionRef.current) {
          lastExactPairRef.current = null;
        }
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
        tightLoopActiveRef.current = false;
        onTightLoopChange?.(false);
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

    const playABSegmentPair = (rStart: number, rEnd: number, uStart: number, uEnd: number, exact = false) => {
      stopAll();
      const seq = playSeqRef.current;
      const ws1 = refWs.current;
      const ws2 = userWs.current;
      if (!ws1 || !ws2) return;

      const d1 = ws1.getDuration() || refDuration || 1;
      const d2 = ws2.getDuration() || userDuration || 1;

      const rs = Math.max(0, Math.min(d1 - 0.1, rStart));
      const re = Math.min(d1, Math.max(rs + 0.25, rEnd));
      const us = Math.max(0, Math.min(d2 - 0.1, uStart));
      const ue = Math.min(d2, Math.max(us + 0.25, uEnd));

      if (exact) {
        lastExactPairRef.current = { rs, re, us, ue };
      }

      isInternalRegionRef.current = true;
      refRegions.current?.clearRegions();
      userRegions.current?.clearRegions();
      refRegions.current?.addRegion({ start: rs, end: re, color: "rgba(2, 132, 199, 0.16)" });
      userRegions.current?.addRegion({ start: us, end: ue, color: "rgba(217, 119, 6, 0.16)" });
      isInternalRegionRef.current = false;
      setAbRange({ start: rs, end: re });

      setPlayingTrack("ab");
      ws1.seekTo(Math.max(0, Math.min(1, rs / d1)));
      ws1.play().catch(() => {});

      abStopRef.current = window.setTimeout(() => {
        if (playSeqRef.current !== seq) return;
        ws1.pause();
        abStopRef.current = window.setTimeout(() => {
          if (playSeqRef.current !== seq) return;
          ws2.seekTo(Math.max(0, Math.min(1, us / d2)));
          ws2.play().catch(() => {});
          abStopRef.current = window.setTimeout(() => {
            if (playSeqRef.current !== seq) return;
            ws2.pause();
            if (loopAbRef.current) {
              abStopRef.current = window.setTimeout(() => {
                if (playSeqRef.current !== seq || !loopAbRef.current) return;
                playABSegmentPair(rs, re, us, ue, exact);
              }, 320);
            } else {
              setPlayingTrack(null);
            }
          }, ((ue - us) / playbackRate) * 1000 + 80);
        }, 260);
      }, ((re - rs) / playbackRate) * 1000 + 80);
    };

    const playTightLoopCycle = (rStart: number, rEnd: number, uStart: number, uEnd: number) => {
      const ws1 = refWs.current;
      const ws2 = userWs.current;
      if (!ws1 || !ws2) return;

      const d1 = ws1.getDuration() || refDuration || 1;
      const d2 = ws2.getDuration() || userDuration || 1;
      const rs = Math.max(0, Math.min(d1 - 0.1, rStart));
      const re = Math.min(d1, Math.max(rs + 0.18, rEnd));
      const us = Math.max(0, Math.min(d2 - 0.1, uStart));
      const ue = Math.min(d2, Math.max(us + 0.18, uEnd));

      const seq = playSeqRef.current;
      isInternalRegionRef.current = true;
      refRegions.current?.clearRegions();
      userRegions.current?.clearRegions();
      refRegions.current?.addRegion({ start: rs, end: re, color: "rgba(2, 132, 199, 0.22)" });
      userRegions.current?.addRegion({ start: us, end: ue, color: "rgba(217, 119, 6, 0.22)" });
      isInternalRegionRef.current = false;
      lastExactPairRef.current = { rs, re, us, ue };
      setAbRange({ start: rs, end: re });
      setPlayingTrack("ab");

      // Tight ear-contrast order: [MINE: word] -> 300ms pause -> [REF: word] -> repeat
      ws2.seekTo(Math.max(0, Math.min(1, us / d2)));
      ws2.play().catch(() => {});
      abStopRef.current = window.setTimeout(() => {
        if (playSeqRef.current !== seq || !tightLoopActiveRef.current) return;
        ws2.pause();
        abStopRef.current = window.setTimeout(() => {
          if (playSeqRef.current !== seq || !tightLoopActiveRef.current) return;
          ws1.seekTo(Math.max(0, Math.min(1, rs / d1)));
          ws1.play().catch(() => {});
          abStopRef.current = window.setTimeout(() => {
            if (playSeqRef.current !== seq || !tightLoopActiveRef.current) return;
            ws1.pause();
            abStopRef.current = window.setTimeout(() => {
              if (playSeqRef.current !== seq || !tightLoopActiveRef.current) return;
              playTightLoopCycle(rs, re, us, ue);
            }, 340);
          }, ((re - rs) / playbackRate) * 1000 + 60);
        }, 300);
      }, ((ue - us) / playbackRate) * 1000 + 60);
    };

    const playABCompare = () => {
      // Reuse exact word/issue endpoints when available instead of global ratio guess!
      if (lastExactPairRef.current) {
        const { rs, re, us, ue } = lastExactPairRef.current;
        playABSegmentPair(rs, re, us, ue, true);
        return;
      }
      const d1 = refWs.current?.getDuration() || refDuration || 1;
      const d2 = userWs.current?.getDuration() || userDuration || 1;
      const start = abRange ? abRange.start : 0;
      const end = abRange ? Math.min(abRange.end, d1) : d1;
      const uStart = Math.min(d2 * (start / d1), Math.max(0, d2 - 0.3));
      const uEnd = Math.min(d2, Math.max(uStart + 0.4, d2 * (end / d1)));
      playABSegmentPair(start, end, uStart, uEnd, false);
    };

    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (shortcutsDisabled) return;
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.code === "Space" && e.shiftKey) {
          e.preventDefault();
          toggleTrack("user");
        } else if (e.code === "Space") {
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
          userEnd + contextPad,
          true
        );
      },
      loopUserThenRefPair: (
        refStart: number,
        refEnd: number,
        userStart: number,
        userEnd: number,
        contextPad = 0.1
      ) => {
        stopAll();
        tightLoopActiveRef.current = true;
        onTightLoopChange?.(true);
        playTightLoopCycle(
          refStart - contextPad,
          refEnd + contextPad,
          userStart - contextPad,
          userEnd + contextPad
        );
      },
      stopAll,
      seekBoth: (refTimeSec: number, userTimeSec?: number) => {
        const d1 = refWs.current?.getDuration() || refDuration || 1;
        const d2 = userWs.current?.getDuration() || userDuration || 1;
        const targetU = userTimeSec !== undefined ? userTimeSec : refTimeSec;
        refWs.current?.seekTo(Math.max(0, Math.min(1, refTimeSec / d1)));
        userWs.current?.seekTo(Math.max(0, Math.min(1, targetU / d2)));
      },
    }));

    const clearRegion = () => {
      refRegions.current?.clearRegions();
      userRegions.current?.clearRegions();
      lastExactPairRef.current = null;
      setAbRange(null);
    };

    const fmt = (s: number) => `${s.toFixed(2)}s`;

    return (
      <div className="studio-card p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">双轨联动波形</h3>
              <span className="hidden items-center gap-1 text-[10px] text-slate-500 xl:inline-flex">
                <span className="kbd">Space</span> 参考
                <span className="kbd ml-1">⇧Space</span> 我
                <span className="kbd ml-1">A</span> A/B
                <span className="kbd ml-1">1–5</span> 问题
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPlaybackRate((r) => (r === 1 ? 0.8 : r === 0.8 ? 0.7 : 1))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 tabular-nums transition hover:border-sky-300 hover:text-sky-700"
              title="切换倍速"
            >
              <Gauge className="h-3.5 w-3.5 text-sky-600" />
              {playbackRate.toFixed(1)}x
            </button>

            <button
              type="button"
              onClick={playABCompare}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                playingTrack === "ab"
                  ? "bg-sky-600 text-white shadow-sm"
                  : "border border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100"
              }`}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              {abRange ? `A/B (${abRange.start.toFixed(1)}–${abRange.end.toFixed(1)}s)` : "A/B 对比"}
            </button>

            <button
              type="button"
              aria-pressed={loopAb}
              onClick={() => setLoopAb((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                loopAb
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-slate-200 bg-white text-slate-600 hover:text-slate-900"
              }`}
              title="开启后 A/B 会循环连播，直到点击停止或按 Esc"
            >
              <Repeat className="h-3.5 w-3.5" />
              循环：{loopAb ? "开" : "关"}
            </button>

            {playingTrack && (
              <button
                type="button"
                onClick={stopAll}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
              >
                <Square className="h-3 w-3 fill-current" />
                停止
              </button>
            )}

            {abRange && (
              <button
                type="button"
                onClick={clearRegion}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800"
              >
                <Repeat className="h-3 w-3" />
                清除框选
              </button>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div
            className={`studio-subcard px-3 py-2 transition ${
              playingTrack === "ref" || playingTrack === "ab"
                ? "border-sky-400 bg-sky-50/40 ring-1 ring-sky-200"
                : "border-transparent"
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={playingTrack === "ref" ? "暂停参考原声" : "播放参考原声"}
                  onClick={() => toggleTrack("ref")}
                  className="flex size-8 items-center justify-center rounded-full bg-sky-100 text-sky-700 transition hover:bg-sky-200"
                >
                  {playingTrack === "ref" ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3 ml-0.5" />}
                </button>
                <span className="text-xs font-semibold text-sky-700">REF · 参考原声</span>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {fmt(refTime)} <span className="text-slate-300">/</span> {fmt(refDuration)}
              </span>
            </div>
            <div ref={refContainer} className="w-full" />
          </div>

          <div
            className={`studio-subcard px-3 py-2 transition ${
              playingTrack === "user" || playingTrack === "ab"
                ? "border-teal-400 bg-teal-50/40 ring-1 ring-teal-200"
                : "border-transparent"
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={playingTrack === "user" ? "暂停我的模仿" : "播放我的模仿"}
                  onClick={() => toggleTrack("user")}
                  className="flex size-8 items-center justify-center rounded-full bg-teal-100 text-teal-700 transition hover:bg-teal-200"
                >
                  {playingTrack === "user" ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3 ml-0.5" />}
                </button>
                <span className="text-xs font-semibold text-teal-700">MINE · 我的模仿</span>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                {fmt(userTime)} <span className="text-slate-300">/</span> {fmt(userDuration)}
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
