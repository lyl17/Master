import React, { useState } from "react";
import {
  FileAudio,
  Film,
  Loader2,
  Play,
  Scissors,
  Sparkles,
  Upload,
} from "lucide-react";
import { api } from "../api";
import type {
  AsrSegmentTimestamp,
  AsrWordTimestamp,
  DetectSegmentsResponse,
  Material,
} from "../types";
import { MiniCropWaveform } from "./MiniCropWaveform";

interface LocalImportPanelProps {
  groqReady: boolean;
  playbackBlocked: boolean;
  hasExistingMaterials: boolean;
  onMaterialLoaded: (created: Material, keepCutting: boolean) => void;
  onPreviewSegment: (url: string, startSec: number, endSec: number, key?: string) => void;
  onGoSettings: () => void;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
  onCancel?: () => void;
}

function fmtShortClock(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, "0")}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
}

export const LocalImportPanel: React.FC<LocalImportPanelProps> = ({
  groqReady,
  playbackBlocked,
  hasExistingMaterials,
  onMaterialLoaded,
  onPreviewSegment,
  onGoSettings,
  onToast,
  onError,
  onCancel,
}) => {
  const [newTitle, setNewTitle] = useState("");
  const [newTranscript, setNewTranscript] = useState("");
  const [newRefFile, setNewRefFile] = useState<File | null>(null);
  const [refDetect, setRefDetect] = useState<DetectSegmentsResponse | null>(null);
  const [selectedRefSegIdx, setSelectedRefSegIdx] = useState<number>(1);
  const [refCropStart, setRefCropStart] = useState<number>(0);
  const [refCropEnd, setRefCropEnd] = useState<number>(0);
  const [refAsrWords, setRefAsrWords] = useState<AsrWordTimestamp[]>([]);
  const [refAsrSegments, setRefAsrSegments] = useState<AsrSegmentTimestamp[]>([]);
  const [refAsrRawPayload, setRefAsrRawPayload] = useState<Record<string, unknown> | null>(null);
  const [refCropMode, setRefCropMode] = useState<"sentences" | "words">("sentences");
  const [refRangeAnchorSegIdx, setRefRangeAnchorSegIdx] = useState<number | null>(null);
  const [refRangeAnchorWordIdx, setRefRangeAnchorWordIdx] = useState<number | null>(null);
  const [keepCuttingAfterSave, setKeepCuttingAfterSave] = useState<boolean>(false);
  const [refCropPlayhead, setRefCropPlayhead] = useState<number | null>(null);
  const [refTranscriptEdited, setRefTranscriptEdited] = useState<boolean>(false);
  const [detectingRef, setDetectingRef] = useState(false);
  const [transcribingRef, setTranscribingRef] = useState(false);
  const [creatingMat, setCreatingMat] = useState(false);
  const [dragRefActive, setDragRefActive] = useState(false);

  const syncTranscriptToCrop = (words: AsrWordTimestamp[], startSec: number, endSec: number) => {
    if (!words.length) return;
    const inside = words.filter((w) => {
      const mid = (w.start + w.end) / 2;
      return mid >= startSec - 0.05 && mid <= endSec + 0.05;
    });
    if (inside.length > 0) {
      setNewTranscript(inside.map((w) => w.word).join(" "));
    }
  };

  const applyCropFromRange = (startSec: number, endSec: number, respectManual = true) => {
    const maxDur = refDetect?.total_duration ?? endSec;
    const s = Number(Math.max(0, startSec).toFixed(2));
    const e = Number(Math.min(maxDur, Math.max(s + 0.05, endSec)).toFixed(2));
    setRefCropStart(s);
    setRefCropEnd(e);
    if (!respectManual || !refTranscriptEdited) {
      if (refAsrWords.length > 0) {
        syncTranscriptToCrop(refAsrWords, s, e);
      }
      if (!respectManual) setRefTranscriptEdited(false);
    }
  };

  const handleClickSentence = (segIdx: number, shiftKey: boolean) => {
    const seg = refAsrSegments[segIdx];
    if (!seg) return;
    if (shiftKey && refRangeAnchorSegIdx !== null) {
      const lo = Math.min(refRangeAnchorSegIdx, segIdx);
      const hi = Math.max(refRangeAnchorSegIdx, segIdx);
      const start = Math.max(0, refAsrSegments[lo].start - 0.08);
      const end = refAsrSegments[hi].end + 0.12;
      applyCropFromRange(start, end);
      onToast(`已连选第 ${lo + 1}–${hi + 1} 句`);
    } else {
      setRefRangeAnchorSegIdx(segIdx);
      applyCropFromRange(Math.max(0, seg.start - 0.08), seg.end + 0.12);
    }
  };

  const handleClickAsrWord = (wordIdx: number, shiftKey: boolean) => {
    const w = refAsrWords[wordIdx];
    if (!w) return;
    if (shiftKey && refRangeAnchorWordIdx !== null) {
      const lo = Math.min(refRangeAnchorWordIdx, wordIdx);
      const hi = Math.max(refRangeAnchorWordIdx, wordIdx);
      applyCropFromRange(Math.max(0, refAsrWords[lo].start - 0.06), refAsrWords[hi].end + 0.1);
      onToast(`已框选第 ${lo + 1}–${hi + 1} 词`);
    } else {
      setRefRangeAnchorWordIdx(wordIdx);
      if (refDetect) {
        onPreviewSegment(refDetect.audio_url, w.start, Math.max(w.end + 0.25, w.start + 0.5), `rw-${wordIdx}`);
      }
      onToast(`已设起点「${w.word}」(${w.start.toFixed(1)}s)，Shift+点击终点词即可框选`);
    }
  };

  const runTranscribeRefFull = async (
    detectRes: DetectSegmentsResponse,
    cropStart: number,
    cropEnd: number,
    silent = false
  ) => {
    setTranscribingRef(true);
    try {
      const form = new FormData();
      form.append("audio_file", detectRes.audio_file);
      const res = await api.transcribeAudio(form);
      const words = res.words || [];
      const segs = res.segments || [];
      setRefAsrWords(words);
      setRefAsrSegments(segs);
      setRefAsrRawPayload({
        text: res.text,
        model: res.model,
        words,
        segments: segs,
        raw_payload: res.raw_payload,
      });
      setRefCropMode(segs.length > 0 ? "sentences" : "words");
      setRefRangeAnchorSegIdx(null);
      setRefRangeAnchorWordIdx(null);
      setRefTranscriptEdited(false);
      if (words.length > 0 && cropEnd > cropStart) {
        syncTranscriptToCrop(words, cropStart, cropEnd);
      } else {
        setNewTranscript(res.text);
      }
      if (!silent) {
        onToast(`已对齐 ${segs.length} 句 / ${words.length} 词，点句或 Shift+点词即可精准截取`);
      } else {
        onToast(`已自动对齐 ${segs.length} 句 / ${words.length} 词的时间戳`);
      }
    } catch (err) {
      if (!silent) {
        onError(err instanceof Error ? err.message : "自动转写失败");
      }
    } finally {
      setTranscribingRef(false);
    }
  };

  const handleSelectNewRefFile = async (file: File | null) => {
    setNewRefFile(file);
    setRefDetect(null);
    setRefAsrWords([]);
    setRefAsrSegments([]);
    setRefAsrRawPayload(null);
    setRefRangeAnchorSegIdx(null);
    setRefRangeAnchorWordIdx(null);
    setRefCropPlayhead(null);
    setRefTranscriptEdited(false);
    setSelectedRefSegIdx(1);
    setRefCropStart(0);
    setRefCropEnd(0);
    if (!file) return;
    if (!newTitle.trim()) {
      const base = file.name.replace(/\.[^.]+$/, "").trim();
      if (base) setNewTitle(base);
    }
    setDetectingRef(true);
    try {
      const form = new FormData();
      form.append("audio", file);
      const res = await api.detectAudioSegments(form);
      setRefDetect(res);
      const longSegs = res.segments.filter((s) => s.duration >= 5.0);
      const defaultSeg = longSegs.length > 0 ? longSegs[0] : res.segments[0];
      const initIdx = defaultSeg ? defaultSeg.index : 0;
      const initStart = defaultSeg ? defaultSeg.start_sec : 0;
      const initEnd = defaultSeg ? defaultSeg.end_sec : res.total_duration;
      setSelectedRefSegIdx(initIdx);
      setRefCropStart(initStart);
      setRefCropEnd(initEnd);

      if (groqReady) {
        runTranscribeRefFull(res, initStart, initEnd, true);
      }
    } catch {
      // ignore fallback
    } finally {
      setDetectingRef(false);
    }
  };

  const handleAutoTranscribeRef = async () => {
    if (refDetect?.audio_file) {
      await runTranscribeRefFull(refDetect, refCropStart, refCropEnd, false);
      return;
    }
    if (!newRefFile) {
      onError("请先选择参考音频或视频文件。");
      return;
    }
    onError(null);
    setTranscribingRef(true);
    try {
      const form = new FormData();
      form.append("audio", newRefFile);
      const res = await api.transcribeAudio(form);
      setNewTranscript(res.text);
      onToast(`已通过 Groq (${res.model}) 自动识别英文原稿`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "自动转写失败");
    } finally {
      setTranscribingRef(false);
    }
  };

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || (!newRefFile && !refDetect?.audio_file)) {
      onError("请填写材料标题并上传参考音频或视频。");
      return;
    }
    if (refDetect?.audio_file && refCropEnd <= refCropStart) {
      onError("截取结束时间必须大于开始时间。");
      return;
    }
    onError(null);
    setCreatingMat(true);
    try {
      const form = new FormData();
      form.append("title", newTitle.trim());
      form.append("transcript", newTranscript.trim());
      if (refDetect?.audio_file) {
        form.append("audio_file", refDetect.audio_file);
        const isCropped =
          refCropEnd > refCropStart &&
          (refCropStart > 0.05 || refCropEnd < refDetect.total_duration - 0.05);
        if (isCropped) {
          form.append("start_sec", String(refCropStart));
          form.append("end_sec", String(refCropEnd));
        }
        if (keepCuttingAfterSave) {
          form.append("keep_temp", "true");
        }
      } else if (newRefFile) {
        form.append("audio", newRefFile);
      }
      if (refAsrRawPayload) {
        form.append("asr_raw_json", JSON.stringify(refAsrRawPayload));
      }
      const created = await api.createMaterial(form);
      const stayOpen = Boolean(keepCuttingAfterSave && refDetect?.audio_file);
      onMaterialLoaded(created, stayOpen);
      if (stayOpen) {
        setNewTitle("");
        setRefTranscriptEdited(false);
        onToast(`已保存片段「${created.title}」，可继续在当前长音频里切下一段`);
      } else {
        setNewTitle("");
        setNewTranscript("");
        setNewRefFile(null);
        setRefDetect(null);
        setRefAsrWords([]);
        setRefAsrSegments([]);
        setRefAsrRawPayload(null);
        setRefRangeAnchorSegIdx(null);
        setRefRangeAnchorWordIdx(null);
        setRefCropPlayhead(null);
        setRefTranscriptEdited(false);
        setRefCropStart(0);
        setRefCropEnd(0);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setCreatingMat(false);
    }
  };

  return (
    <form onSubmit={handleCreateMaterial}>
      <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex h-7 items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">音频 / 视频文件</span>
            {detectingRef && (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-sky-600">
                <Loader2 className="h-3 w-3 animate-spin" /> 检测中...
              </span>
            )}
          </div>
          <input
            type="text"
            placeholder="材料标题（例如：Day 83 美音模仿 · 单遍）"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            className="studio-input h-9 w-full px-3 text-sm"
          />
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragRefActive(true);
            }}
            onDragLeave={() => setDragRefActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragRefActive(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleSelectNewRefFile(f);
            }}
            className={`flex min-h-[108px] flex-1 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-4 text-center text-xs transition sm:min-h-[132px] ${
              dragRefActive
                ? "border-sky-500 bg-sky-50 text-sky-700"
                : "border-slate-300 bg-slate-50/80 text-slate-600 hover:border-sky-400 hover:bg-sky-50/40 hover:text-sky-700"
            }`}
          >
            <div className="flex max-w-full items-center gap-1.5">
              <Upload className="size-4 shrink-0 text-sky-600" />
              <span className="truncate font-medium" title={newRefFile?.name}>
                {newRefFile ? newRefFile.name : "拖拽或点击上传音频 / 视频"}
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-400">
              <Film className="h-3 w-3" /> 支持 mp3 / wav / m4a / mp4 / mov / mkv（视频自动提取音轨）
            </span>
            <input
              type="file"
              accept="audio/*,video/*,.mp4,.mov,.mkv,.m4v,.avi"
              className="hidden"
              onChange={(e) => handleSelectNewRefFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {refDetect?.extracted_from_video && (
            <div className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
              <Film className="h-3 w-3" /> 视频已自动提取为 16kHz 单声道音轨
            </div>
          )}

          {refDetect && (
            <div className="space-y-2 rounded-xl bg-slate-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                  <Scissors className="h-3.5 w-3.5 text-sky-600" />
                  截取参考片段
                </span>
                <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                  总长 {refDetect.total_duration.toFixed(1)}s
                </span>
              </div>

              <MiniCropWaveform
                playbackBlocked={playbackBlocked}
                audioUrl={refDetect.audio_url}
                startSec={refCropStart}
                endSec={refCropEnd}
                onPlayheadChange={setRefCropPlayhead}
                onRangeChange={(s, e) => {
                  setSelectedRefSegIdx(-1);
                  setRefCropStart(s);
                  setRefCropEnd(e);
                  if (refAsrWords.length > 0 && !refTranscriptEdited) {
                    syncTranscriptToCrop(refAsrWords, s, e);
                  }
                }}
              />

              {refDetect.multi_take && (
                <div className="flex flex-wrap gap-1.5">
                  {refDetect.segments.map((seg) => {
                    const isShort = seg.duration < 5.0;
                    const isActive = selectedRefSegIdx === seg.index;
                    return (
                      <button
                        key={seg.index}
                        type="button"
                        onClick={() => {
                          setSelectedRefSegIdx(seg.index);
                          setRefCropStart(seg.start_sec);
                          setRefCropEnd(seg.end_sec);
                          if (refAsrWords.length > 0 && !refTranscriptEdited) {
                            syncTranscriptToCrop(refAsrWords, seg.start_sec, seg.end_sec);
                          }
                        }}
                        className={`rounded-md border px-2 py-1 text-[11px] tabular-nums transition ${
                          isActive
                            ? "border-sky-500 bg-white font-semibold text-slate-700 shadow-sm"
                            : isShort
                            ? "border-sky-200 bg-sky-50/60 text-sky-700/75 hover:bg-white"
                            : "border-sky-200 bg-sky-100/60 text-slate-700 hover:bg-white"
                        }`}
                      >
                        第 {seg.index} 遍 ({seg.duration.toFixed(1)}s){isShort ? " · 短" : ""}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      const endD = Number(refDetect.total_duration.toFixed(2));
                      setSelectedRefSegIdx(0);
                      setRefCropStart(0);
                      setRefCropEnd(endD);
                      if (refAsrWords.length > 0 && !refTranscriptEdited) {
                        syncTranscriptToCrop(refAsrWords, 0, endD);
                      }
                    }}
                    className={`rounded-md border px-2 py-1 text-[11px] tabular-nums transition ${
                      selectedRefSegIdx === 0
                        ? "border-emerald-500 bg-white font-semibold text-emerald-800 shadow-sm"
                        : "border-dashed border-sky-300 bg-white/70 text-slate-600 hover:border-emerald-400"
                    }`}
                  >
                    整段 ({refDetect.total_duration.toFixed(1)}s)
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-700">
                <span>截取区间：</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max={refDetect.total_duration}
                  value={refCropStart}
                  onChange={(e) => {
                    setSelectedRefSegIdx(-1);
                    const nextS = Math.max(0, parseFloat(e.target.value) || 0);
                    setRefCropStart(nextS);
                    if (!refTranscriptEdited && refAsrWords.length > 0 && refCropEnd > nextS) {
                      syncTranscriptToCrop(refAsrWords, nextS, refCropEnd);
                    }
                  }}
                  className="studio-input w-20 px-2 py-1 font-mono text-xs tabular-nums"
                />
                <span>s —</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max={refDetect.total_duration}
                  value={refCropEnd}
                  onChange={(e) => {
                    setSelectedRefSegIdx(-1);
                    const nextE = Math.min(refDetect.total_duration, parseFloat(e.target.value) || 0);
                    setRefCropEnd(nextE);
                    if (!refTranscriptEdited && refAsrWords.length > 0 && nextE > refCropStart) {
                      syncTranscriptToCrop(refAsrWords, refCropStart, nextE);
                    }
                  }}
                  className="studio-input w-20 px-2 py-1 font-mono text-xs tabular-nums"
                />
                {refCropEnd > refCropStart ? (
                  <span className="font-mono text-slate-600 tabular-nums">
                    s（共 {(refCropEnd - refCropStart).toFixed(2)}s）
                  </span>
                ) : (
                  <span className="font-semibold text-rose-600">结束时间需大于开始时间</span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex h-7 items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">英文原稿</span>
            {groqReady ? (
              <button
                type="button"
                disabled={transcribingRef || !newRefFile}
                onClick={handleAutoTranscribeRef}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-45"
              >
                {transcribingRef ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3" />
                )}
                {transcribingRef ? "识别中..." : "识别当前选区原稿"}
              </button>
            ) : (
              <button
                type="button"
                onClick={onGoSettings}
                className="text-[11px] font-medium text-emerald-700 hover:underline"
              >
                配 Groq Key 解锁自动转写 →
              </button>
            )}
          </div>

          {(refAsrWords.length > 0 || refAsrSegments.length > 0) && refDetect && (
            <div className="rounded-xl bg-slate-50 p-2.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <div className="studio-segments">
                  {refAsrSegments.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRefCropMode("sentences")}
                      aria-pressed={refCropMode === "sentences"}
                      className="text-slate-600 hover:text-sky-700"
                    >
                      按句快选 ({refAsrSegments.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRefCropMode("words")}
                    aria-pressed={refCropMode === "words"}
                    className="text-slate-600 hover:text-sky-700"
                  >
                    逐词精切 ({refAsrWords.length})
                  </button>
                </div>
                <div className="flex items-center gap-2 text-slate-500">
                  <span>
                    {refCropMode === "sentences"
                      ? "点击选单句 · Shift+点连选多句"
                      : "点击设起点 · Shift+点设终点"}
                  </span>
                  {refTranscriptEdited && (
                    <button
                      type="button"
                      onClick={() => {
                        setRefTranscriptEdited(false);
                        syncTranscriptToCrop(refAsrWords, refCropStart, refCropEnd);
                      }}
                      className="font-medium text-sky-600 hover:underline"
                    >
                      恢复同步
                    </button>
                  )}
                </div>
              </div>

              {refCropMode === "sentences" && refAsrSegments.length > 0 ? (
                <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                  {refAsrSegments.map((seg, sIdx) => {
                    const mid = (seg.start + seg.end) / 2;
                    const inCrop =
                      seg.end > refCropStart + 0.05 && seg.start < refCropEnd - 0.05;
                    const isSpeaking =
                      refCropPlayhead !== null &&
                      refCropPlayhead >= seg.start &&
                      refCropPlayhead <= seg.end;
                    const isAnchor = refRangeAnchorSegIdx === sIdx;
                    return (
                      <div
                        key={`${sIdx}-${seg.start}`}
                        onClick={(e) => handleClickSentence(sIdx, e.shiftKey)}
                        className={`group flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                          isSpeaking
                            ? "border-amber-300 bg-amber-50/90"
                            : inCrop
                            ? "border-sky-300 bg-white shadow-2xs"
                            : isAnchor
                            ? "border-sky-200 bg-sky-50"
                            : "border-transparent bg-white/70 hover:border-slate-200 hover:bg-white"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPreviewSegment(refDetect.audio_url, seg.start, seg.end, `seg-${sIdx}`);
                          }}
                          title="试听这句"
                          className="mt-0.5 shrink-0 rounded p-0.5 text-sky-600 hover:bg-sky-100"
                        >
                          <Play className="h-3 w-3" />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 font-mono text-[9.5px] text-slate-400 tabular-nums">
                            <span>
                              {fmtShortClock(seg.start)}–{fmtShortClock(seg.end)}
                            </span>
                            <span className="text-slate-300">·</span>
                            <span>{(seg.end - seg.start).toFixed(1)}s</span>
                            {inCrop && mid >= refCropStart && mid <= refCropEnd && (
                              <span className="rounded bg-sky-100 px-1 font-sans text-[9px] font-semibold text-sky-700">
                                已选
                              </span>
                            )}
                          </div>
                          <p className={`mt-0.5 leading-snug ${inCrop ? "font-medium text-slate-900" : "text-slate-600"}`}>
                            {seg.text}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="max-h-36 overflow-y-auto">
                  <div className="flex flex-wrap gap-1 text-xs leading-relaxed">
                    {refAsrWords.map((w, idx) => {
                      const mid = (w.start + w.end) / 2;
                      const inCrop = mid >= refCropStart - 0.05 && mid <= refCropEnd + 0.05;
                      const isAnchor = refRangeAnchorWordIdx === idx;
                      const isSpoken =
                        refCropPlayhead !== null &&
                        refCropPlayhead >= w.start - 0.04 &&
                        refCropPlayhead <= w.end + 0.04;
                      return (
                        <button
                          key={`${idx}-${w.word}`}
                          type="button"
                          onClick={(e) => handleClickAsrWord(idx, e.shiftKey)}
                          title={`${w.start.toFixed(2)}s – ${w.end.toFixed(2)}s | 点击设起点并试听 · Shift+点设终点`}
                          className={`rounded px-1 py-0.5 transition ${
                            isSpoken
                              ? "bg-amber-400 font-semibold text-slate-950 shadow-sm"
                              : isAnchor
                              ? "bg-sky-600 font-semibold text-white"
                              : inCrop
                              ? "bg-white text-slate-800 ring-1 ring-sky-200/70 hover:ring-sky-400"
                              : "text-slate-400/70 hover:text-slate-600"
                          }`}
                        >
                          {w.word}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <textarea
            placeholder="粘贴或用 Groq 一键识别单遍英文原稿..."
            value={newTranscript}
            onChange={(e) => {
              setNewTranscript(e.target.value);
              setRefTranscriptEdited(true);
            }}
            rows={refAsrWords.length > 0 ? 3 : 6}
            className="studio-input min-h-[110px] w-full flex-1 resize-y px-3 py-2.5 text-sm leading-relaxed md:min-h-[176px]"
          />
        </div>
      </div>

      <div className="sticky bottom-2 z-10 mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white py-2">
        <div className="flex flex-wrap items-center gap-3">
          <p className="hidden text-xs text-slate-500 sm:block">
            口语缩读按实际发音填写（如 <code className="rounded bg-slate-100 px-1 text-sky-700">gonna</code> 而非{" "}
            <code className="rounded bg-slate-100 px-1 text-slate-600">going to</code>），对齐更准。
          </p>
          {refDetect && refDetect.total_duration >= 35 && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
              <input
                type="checkbox"
                checked={keepCuttingAfterSave}
                onChange={(e) => setKeepCuttingAfterSave(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600"
              />
              保存后继续切下一段
            </label>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          {hasExistingMaterials && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600 hover:bg-slate-50"
            >
              取消
            </button>
          )}
          <button
            type="submit"
            disabled={creatingMat || transcribingRef || Boolean(refDetect?.audio_file && refCropEnd <= refCropStart)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
          >
            {creatingMat || transcribingRef ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileAudio className="h-3.5 w-3.5" />
            )}
            {transcribingRef
              ? "正在自动识别原稿..."
              : refDetect && refCropEnd > refCropStart && (refCropStart > 0.05 || refCropEnd < refDetect.total_duration - 0.05)
              ? `保存选区 · ${(refCropEnd - refCropStart).toFixed(2)}s`
              : "转码并存入材料库"}
          </button>
        </div>
      </div>
    </form>
  );
};
