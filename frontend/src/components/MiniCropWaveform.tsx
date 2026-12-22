import React, { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import TimelinePlugin from "wavesurfer.js/dist/plugins/timeline.esm.js";
import { Play, Square, ZoomIn, ZoomOut } from "lucide-react";

interface MiniCropWaveformProps {
  audioUrl: string;
  playbackBlocked?: boolean;
  startSec: number;
  endSec: number;
  onRangeChange: (start: number, end: number) => void;
  onPlayheadChange?: (sec: number | null) => void;
}

const ZOOM_LEVELS = [0, 30, 60, 110, 180]; // pxPerSec (0 = fit container)

export const MiniCropWaveform: React.FC<MiniCropWaveformProps> = ({
  audioUrl,
  playbackBlocked,
  startSec,
  endSec,
  onRangeChange,
  onPlayheadChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsPlugin | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const internalUpdateRef = useRef<boolean>(false);
  const onRangeChangeRef = useRef(onRangeChange);
  const onPlayheadChangeRef = useRef(onPlayheadChange);
  onRangeChangeRef.current = onRangeChange;
  onPlayheadChangeRef.current = onPlayheadChange;
  const [playing, setPlaying] = useState(false);
  const [zoomIdx, setZoomIdx] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!containerRef.current) return;
    const rPlugin = RegionsPlugin.create();
    regionsRef.current = rPlugin;

    const timeline = TimelinePlugin.create({
      height: 18,
      timeInterval: 5,
      primaryLabelInterval: 10,
      style: {
        fontSize: "10px",
        color: "#64748b",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      },
    });

    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "rgba(49, 115, 202, 0.55)",
      progressColor: "#2363c6",
      cursorColor: "#194e9f",
      cursorWidth: 2,
      height: 76,
      barWidth: 2,
      barGap: 1.5,
      barRadius: 2,
      normalize: true,
      autoScroll: true,
      url: audioUrl,
      plugins: [rPlugin, timeline],
    });

    rPlugin.enableDragSelection({ color: "rgba(251, 191, 36, 0.22)" });
    rPlugin.on("region-created", (region) => {
      rPlugin.getRegions().forEach((r) => {
        if (r.id !== region.id) r.remove();
      });
      if (!internalUpdateRef.current) {
        onRangeChangeRef.current(Number(region.start.toFixed(2)), Number(region.end.toFixed(2)));
      }
    });
    rPlugin.on("region-updated", (region) => {
      if (!internalUpdateRef.current) {
        onRangeChangeRef.current(Number(region.start.toFixed(2)), Number(region.end.toFixed(2)));
      }
    });
    ws.on("timeupdate", (t) => {
      onPlayheadChangeRef.current?.(Number(t.toFixed(2)));
    });
    ws.on("finish", () => {
      setPlaying(false);
      onPlayheadChangeRef.current?.(null);
    });
    ws.on("ready", () => {
      const dur = ws.getDuration();
      setDuration(dur);
      // Auto-zoom slightly on long recordings (> 90s) so sentences are legible
      if (dur > 90) {
        setZoomIdx(1);
        try {
          ws.zoom(ZOOM_LEVELS[1]);
        } catch {
          // ignore
        }
      }
      if (endSec > startSec && endSec <= dur + 0.5) {
        internalUpdateRef.current = true;
        rPlugin.clearRegions();
        rPlugin.addRegion({
          start: Math.max(0, startSec),
          end: Math.min(dur, endSec),
          color: "rgba(251, 191, 36, 0.22)",
        });
        internalUpdateRef.current = false;
      }
    });

    wsRef.current = ws;
    return () => {
      if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
      ws.destroy();
    };
  }, [audioUrl]);

  // Reflect external start/end changes (e.g. clicking sentence cards or word boundaries)
  useEffect(() => {
    const ws = wsRef.current;
    const rPlugin = regionsRef.current;
    if (!ws || !rPlugin || endSec <= startSec) return;
    const dur = ws.getDuration();
    if (!dur) return;
    const s = Math.max(0, startSec);
    const e = Math.min(dur, endSec);
    const existing = rPlugin.getRegions()[0];
    if (existing && Math.abs(existing.start - s) < 0.03 && Math.abs(existing.end - e) < 0.03) {
      return;
    }
    internalUpdateRef.current = true;
    rPlugin.clearRegions();
    rPlugin.addRegion({
      start: s,
      end: e,
      color: "rgba(251, 191, 36, 0.22)",
    });
    internalUpdateRef.current = false;
    // Scroll selection into view when zoomed
    if (zoomIdx > 0 && dur > 0) {
      ws.seekTo(Math.max(0, Math.min(1, s / dur)));
    }
  }, [startSec, endSec]);

  const applyZoom = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, nextIdx));
    setZoomIdx(clamped);
    const ws = wsRef.current;
    if (!ws) return;
    try {
      ws.zoom(ZOOM_LEVELS[clamped]);
    } catch {
      // ignore if audio not ready
    }
  };

  useEffect(() => {
    if (!playbackBlocked) return;
    wsRef.current?.pause();
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    setPlaying(false);
  }, [playbackBlocked]);

  const previewSelection = () => {
    const ws = wsRef.current;
    if (!ws) return;
    if (stopTimerRef.current) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (playing) {
      ws.pause();
      setPlaying(false);
      return;
    }
    const dur = ws.getDuration() || 1;
    const s = Math.max(0, startSec);
    const e = Math.min(dur, endSec > s ? endSec : dur);
    ws.seekTo(Math.max(0, Math.min(1, s / dur)));
    ws.play();
    setPlaying(true);
    stopTimerRef.current = window.setTimeout(() => {
      ws.pause();
      setPlaying(false);
    }, Math.max(200, (e - s) * 1000 + 80));
  };

  const fmtTime = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };

  return (
    <div className="mb-2.5 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xs">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span className="flex items-center gap-1.5">
          <span>拖动波形框选</span>
          {duration > 0 && (
            <span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 tabular-nums">
              {fmtTime(startSec)}–{fmtTime(endSec)}
            </span>
          )}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => applyZoom(zoomIdx - 1)}
            disabled={zoomIdx <= 0}
            title="缩小波形"
            className="rounded-md border border-slate-200 bg-slate-50 p-2 text-slate-600 hover:border-sky-300 hover:text-sky-700 disabled:opacity-35"
          >
            <ZoomOut className="h-3 w-3" />
          </button>
          <span className="min-w-[44px] text-center font-mono text-[10px] text-slate-500 tabular-nums">
            {zoomIdx === 0 ? "全览" : `${ZOOM_LEVELS[zoomIdx]}px/s`}
          </span>
          <button
            type="button"
            onClick={() => applyZoom(zoomIdx + 1)}
            disabled={zoomIdx >= ZOOM_LEVELS.length - 1}
            title="放大波形（长音频精修）"
            className="rounded-md border border-slate-200 bg-slate-50 p-2 text-slate-600 hover:border-sky-300 hover:text-sky-700 disabled:opacity-35"
          >
            <ZoomIn className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={playbackBlocked}
            onClick={previewSelection}
            className="studio-action ml-1 bg-sky-50 text-sky-700"
          >
            {playing ? <Square className="h-2.5 w-2.5 fill-current" /> : <Play className="h-2.5 w-2.5" />}
            {playing ? "停止" : "试听选区"}
          </button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-100 bg-slate-50/40 px-1 py-1">
        <div ref={containerRef} className="w-full min-w-[240px]" />
      </div>
    </div>
  );
};
