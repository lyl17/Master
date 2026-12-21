import React, { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import { Play, Square } from "lucide-react";

interface MiniCropWaveformProps {
  audioUrl: string;
  startSec: number;
  endSec: number;
  onRangeChange: (start: number, end: number) => void;
  onPlayheadChange?: (sec: number | null) => void;
}

export const MiniCropWaveform: React.FC<MiniCropWaveformProps> = ({
  audioUrl,
  startSec,
  endSec,
  onRangeChange,
  onPlayheadChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsPlugin | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;
    const rPlugin = RegionsPlugin.create();
    regionsRef.current = rPlugin;

    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "rgba(217, 119, 6, 0.30)",
      progressColor: "#d97706",
      cursorColor: "#b45309",
      height: 54,
      barWidth: 2,
      barGap: 2,
      barRadius: 2,
      normalize: true,
      url: audioUrl,
      plugins: [rPlugin],
    });

    rPlugin.enableDragSelection({ color: "rgba(251, 191, 36, 0.18)" });
    rPlugin.on("region-created", (region) => {
      rPlugin.getRegions().forEach((r) => {
        if (r.id !== region.id) r.remove();
      });
      onRangeChange(Number(region.start.toFixed(2)), Number(region.end.toFixed(2)));
    });
    rPlugin.on("region-updated", (region) => {
      onRangeChange(Number(region.start.toFixed(2)), Number(region.end.toFixed(2)));
    });
    ws.on("timeupdate", (t) => {
      onPlayheadChange?.(Number(t.toFixed(2)));
    });
    ws.on("finish", () => {
      setPlaying(false);
      onPlayheadChange?.(null);
    });
    ws.on("ready", () => {
      const dur = ws.getDuration();
      if (endSec > startSec && endSec <= dur + 0.5) {
        rPlugin.clearRegions();
        rPlugin.addRegion({
          start: Math.max(0, startSec),
          end: Math.min(dur, endSec),
          color: "rgba(251, 191, 36, 0.2)",
        });
      }
    });

    wsRef.current = ws;
    return () => {
      if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
      ws.destroy();
    };
  }, [audioUrl]);

  // Reflect external start/end changes (e.g. clicking detected segment pills)
  useEffect(() => {
    const ws = wsRef.current;
    const rPlugin = regionsRef.current;
    if (!ws || !rPlugin || endSec <= startSec) return;
    const dur = ws.getDuration();
    if (!dur) return;
    rPlugin.clearRegions();
    rPlugin.addRegion({
      start: Math.max(0, startSec),
      end: Math.min(dur, endSec),
      color: "rgba(251, 191, 36, 0.2)",
    });
  }, [startSec, endSec]);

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

  return (
    <div className="mb-2.5 rounded-lg border border-slate-200 bg-white p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[10px] text-slate-500">
        <span>在波形上拖拽选区即可精准定位裁剪范围</span>
        <button
          type="button"
          onClick={previewSelection}
          className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-700 ring-1 ring-amber-200 hover:bg-amber-100"
        >
          {playing ? <Square className="h-2.5 w-2.5 fill-current" /> : <Play className="h-2.5 w-2.5" />}
          {playing ? "停止" : "试听选区"}
        </button>
      </div>
      <div ref={containerRef} className="w-full" />
    </div>
  );
};
