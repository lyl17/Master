import React, { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Download,
  Headphones,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import type { MaterialAudioLesson, VoiceReviewProvider } from "../types";
import { PronunciationDiagramSvg } from "./PronunciationDiagramSvg";

interface PreRecordingLessonCardProps {
  materialId: number;
  materialTitle: string;
  openaiReady: boolean;
  geminiReady: boolean;
  activeProvider: VoiceReviewProvider;
  openaiVoice: string;
  lessons: {
    openai: MaterialAudioLesson | null;
    gemini: MaterialAudioLesson | null;
  };
  loadingProvider: VoiceReviewProvider | null;
  error: string | null;
  isRecording: boolean;
  stopSignal?: number;
  onPlaybackStart?: () => void;
  onSelectProvider: (provider: VoiceReviewProvider) => void;
  onSelectOpenaiVoice: (voice: string) => void;
  onGenerate: (provider: VoiceReviewProvider, force?: boolean, voiceOverride?: string) => void;
}

const SPEED_OPTIONS = [0.9, 1.0, 1.15] as const;

const OPENAI_VOICE_OPTIONS = [
  { id: "cedar", label: "Cedar · 沉稳男声" },
  { id: "marin", label: "Marin · 自然女声" },
  { id: "coral", label: "Coral · 温和女声" },
  { id: "sage", label: "Sage · 清晰中性" },
] as const;

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? "0" : ""}${r}`;
}

export const PreRecordingLessonCard: React.FC<PreRecordingLessonCardProps> = ({
  materialId,
  materialTitle,
  openaiReady,
  geminiReady,
  activeProvider,
  openaiVoice,
  lessons,
  loadingProvider,
  error,
  isRecording,
  stopSignal = 0,
  onPlaybackStart,
  onSelectProvider,
  onSelectOpenaiVoice,
  onGenerate,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [expanded, setExpanded] = useState(true);
  const [showFullScript, setShowFullScript] = useState(false);

  const lesson = lessons[activeProvider];
  const loading = loadingProvider === activeProvider;
  const anyLoading = loadingProvider !== null;
  const anyReady = openaiReady || geminiReady;
  const speed = SPEED_OPTIONS[speedIdx];
  const providerLabel = activeProvider === "openai" ? "GPT 私教课" : "Gemini 私教课";

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.ontimeupdate = null;
      audioRef.current.onloadedmetadata = null;
      audioRef.current.onplay = null;
      audioRef.current.onpause = null;
      audioRef.current = null;
    }
    setPlaying(false);
  };

  useEffect(() => {
    stopAudio();
    setCurrentTime(0);
    setDuration(lesson?.duration_sec || 0);
    setShowFullScript(false);
    return () => stopAudio();
  }, [materialId, activeProvider, lesson?.audio_url]);

  useEffect(() => {
    if (isRecording && playing) {
      audioRef.current?.pause();
    }
  }, [isRecording, playing]);

  useEffect(() => {
    if (stopSignal > 0 && audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
  }, [stopSignal]);

  if (!anyReady) return null;

  const ensureAudio = (): HTMLAudioElement | null => {
    if (!lesson?.audio_url) return null;
    if (audioRef.current) return audioRef.current;
    const audio = new Audio(lesson.audio_url);
    audio.playbackRate = speed;
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
    };
    audio.ontimeupdate = () => setCurrentTime(audio.currentTime || 0);
    audio.onplay = () => setPlaying(true);
    audio.onpause = () => setPlaying(false);
    audio.onended = () => {
      setPlaying(false);
      setCurrentTime(0);
    };
    audioRef.current = audio;
    return audio;
  };

  const togglePlay = () => {
    if (isRecording) return;
    const audio = ensureAudio();
    if (!audio) return;
    if (!audio.paused) audio.pause();
    else {
      onPlaybackStart?.();
      audio.playbackRate = speed;
      audio.play().catch(() => {});
    }
  };

  const jumpToSec = (sec: number) => {
    if (isRecording) return;
    const audio = ensureAudio();
    if (!audio) return;
    onPlaybackStart?.();
    audio.currentTime = Math.max(0, sec);
    setCurrentTime(Math.max(0, sec));
    audio.playbackRate = speed;
    audio.play().catch(() => {});
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const total = duration || lesson?.duration_sec || 0;
    if (!total) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const target = ratio * total;
    const audio = ensureAudio();
    if (audio) {
      audio.currentTime = target;
      setCurrentTime(target);
    }
  };

  const providerSwitcher = (
    <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-[11px]">
      <button
        type="button"
        disabled={isRecording || !openaiReady}
        onClick={() => {
          stopAudio();
          onSelectProvider("openai");
        }}
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition disabled:opacity-40 ${
          activeProvider === "openai"
            ? "bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80"
            : "text-slate-600 hover:text-slate-900"
        }`}
      >
        <span>GPT</span>
        {lessons.openai && <span className="size-1.5 rounded-full bg-emerald-500" />}
      </button>
      <button
        type="button"
        disabled={isRecording || !geminiReady}
        onClick={() => {
          stopAudio();
          onSelectProvider("gemini");
        }}
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition disabled:opacity-40 ${
          activeProvider === "gemini"
            ? "bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80"
            : "text-slate-600 hover:text-slate-900"
        }`}
      >
        <span>Gemini</span>
        {lessons.gemini && <span className="size-1.5 rounded-full bg-emerald-500" />}
      </button>
    </div>
  );

  // Loading state
  if (loading && !lesson) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#174eb0]/20 bg-[#f6f9ff] px-4 py-3.5 shadow-2xs"
      >
        <div className="flex items-center gap-2.5">
          <Loader2 className="size-4 shrink-0 animate-spin text-[#174eb0]" />
          <div>
            <div className="text-[13px] font-semibold text-slate-900">
              {providerLabel}正在听原声并录制 3 分钟录前语音精讲课…
            </div>
            <div className="mt-0.5 text-[11.5px] text-slate-500">
              逐意群拆解语调起伏、连读失爆、弱读节奏与个人易错音标，合成完可随时戴耳机碎片化磨耳朵（约 15–30 秒）
            </div>
          </div>
        </div>
        {providerSwitcher}
      </div>
    );
  }

  // Compact invitation banner when not generated yet
  if (!lesson) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-2xs">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[#eef4ff] text-[#174eb0]">
            <Headphones className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-slate-900">
                录前私教语音精讲课（3 分钟碎片听）
              </span>
              {providerSwitcher}
              {activeProvider === "openai" && openaiReady && (
                <select
                  aria-label="精讲课音色"
                  disabled={anyLoading || isRecording}
                  value={openaiVoice}
                  onChange={(e) => onSelectOpenaiVoice(e.target.value)}
                  className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600"
                >
                  {OPENAI_VOICE_OPTIONS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="mt-0.5 text-[11.5px] text-slate-500">
              录音前先听一遍私教拆解这段原声的语调高低、连读失爆与易错音标；白天通勤/散步戴耳机听完，晚上直接轻松开口
            </div>
            {error && <div className="mt-1 text-[11.5px] text-rose-600">{error}</div>}
          </div>
        </div>
        <button
          type="button"
          disabled={anyLoading || isRecording}
          onClick={() => onGenerate(activeProvider, false)}
          className="btn-secondary !border-[#bfd7fe] !bg-[#eef4ff] !text-[#174eb0] hover:!bg-[#dce9ff] !text-xs shrink-0"
        >
          <Sparkles className="size-3.5" />
          生成 3 分钟精讲课
        </button>
      </div>
    );
  }

  const totalSec = duration || lesson.duration_sec || 0;
  const pct = totalSec > 0 ? Math.min(100, (currentTime / totalSec) * 100) : 0;
  const activeChapter =
    lesson.chapters.find(
      (ch) =>
        typeof ch.start_sec === "number" &&
        typeof ch.end_sec === "number" &&
        currentTime >= ch.start_sec &&
        currentTime <= ch.end_sec + 0.65
    ) || lesson.chapters[0];

  return (
    <div className="overflow-hidden rounded-2xl border border-[#bfd7fe] bg-white shadow-2xs">
      {/* Header & Player Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 bg-[#f6f9ff] px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isRecording}
            onClick={togglePlay}
            className="btn-primary !min-h-[36px] !rounded-full !px-4 !text-xs shrink-0"
          >
            {playing ? <Pause className="size-3.5 fill-current" /> : <Play className="size-3.5 fill-current" />}
            {playing ? "暂停精讲课" : "听录前私教精讲课"}
          </button>

          <div className="flex min-w-[140px] flex-1 items-center gap-2">
            <div
              role="slider"
              aria-label="精讲课进度"
              aria-valuemin={0}
              aria-valuemax={Math.round(totalSec)}
              aria-valuenow={Math.round(currentTime)}
              tabIndex={0}
              onClick={handleSeek}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const delta = e.key === "ArrowRight" ? 5 : -5;
                  const audio = ensureAudio();
                  if (audio) {
                    const nextT = Math.min(totalSec, Math.max(0, (audio.currentTime || 0) + delta));
                    audio.currentTime = nextT;
                    setCurrentTime(nextT);
                  }
                }
              }}
              className="relative h-2 flex-1 cursor-pointer overflow-hidden rounded-full bg-slate-200/90"
            >
              <div
                className="h-full rounded-full bg-[#174eb0] transition-[width] duration-100"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
              {fmtSec(currentTime)} / {fmtSec(totalSec)}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isRecording}
              onClick={() => jumpToSec(0)}
              title="从头播放"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:text-slate-900"
            >
              <RotateCcw className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                const next = (speedIdx + 1) % SPEED_OPTIONS.length;
                setSpeedIdx(next);
                if (audioRef.current) audioRef.current.playbackRate = SPEED_OPTIONS[next];
              }}
              className="inline-flex h-7 min-w-[40px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2 font-mono text-[11px] font-medium text-slate-600 hover:text-slate-900"
            >
              {speed.toFixed(speed === 1.15 ? 2 : 1)}x
            </button>
            <a
              href={lesson.audio_url}
              download={`${(materialTitle || "lesson").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60)}_私教精讲课.wav`}
              title="下载音频，白天戴耳机随时磨耳朵"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-[#bfd7fe] hover:text-[#174eb0]"
            >
              <Download className="size-3" />
              <span className="hidden sm:inline">下载</span>
            </a>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {providerSwitcher}
          <button
            type="button"
            disabled={anyLoading || isRecording}
            onClick={() => onGenerate(activeProvider, true)}
            title="重新生成精讲课"
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:text-slate-900 disabled:opacity-40"
          >
            {loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
            重录
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            {expanded ? "收起章节" : `展开 ${lesson.chapters.length} 节`}
          </button>
        </div>
      </div>

      {error && (
        <div className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700">{error}</div>
      )}

      {expanded && (
        <div className="space-y-3 p-4">
          <div>
            <div className="text-[14px] font-semibold text-slate-900">{lesson.title_zh}</div>
            {lesson.overview_zh && (
              <p className="mt-0.5 text-[12px] leading-relaxed text-slate-600">{lesson.overview_zh}</p>
            )}
          </div>

          {/* Clickable Chapter Timeline Pills */}
          <div className="flex flex-wrap gap-1.5">
            {lesson.chapters.map((ch) => {
              const isCur = activeChapter?.index === ch.index;
              return (
                <button
                  key={ch.index}
                  type="button"
                  disabled={isRecording}
                  onClick={() => jumpToSec(ch.start_sec || 0)}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
                    isCur
                      ? "bg-[#174eb0] text-white shadow-2xs"
                      : "bg-slate-100/90 text-slate-700 hover:bg-[#eef4ff] hover:text-[#174eb0]"
                  }`}
                >
                  <span className={`font-mono text-[10.5px] ${isCur ? "text-blue-100" : "text-slate-400"}`}>
                    {fmtSec(ch.start_sec || 0)}
                  </span>
                  <span>
                    {ch.index}. {ch.title_zh}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Active Chapter Visual Card */}
          {activeChapter && (
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-[#eef4ff] px-2 py-0.5 text-[11px] font-semibold text-[#174eb0]">
                    {activeChapter.tag_zh}
                  </span>
                  <span className="text-[13px] font-semibold text-slate-900">
                    第 {activeChapter.index} 节 · {activeChapter.title_zh}
                  </span>
                </div>
                {typeof activeChapter.start_sec === "number" && (
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => jumpToSec(activeChapter.start_sec!)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#174eb0] hover:underline"
                  >
                    <Play className="size-3 fill-current" />
                    从本节听 ({fmtSec(activeChapter.start_sec)})
                  </button>
                )}
              </div>

              {activeChapter.focus_en && (
                <div
                  lang="en"
                  className="rounded-lg bg-white px-3 py-2 text-[13.5px] font-medium text-[#142037] ring-1 ring-slate-200/80"
                >
                  “{activeChapter.focus_en}”
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
                {activeChapter.key_points_zh && activeChapter.key_points_zh.length > 0 && (
                  <ul className="space-y-1 text-[12.5px] leading-relaxed text-slate-700">
                    {activeChapter.key_points_zh.map((kp, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#174eb0]" />
                        <span>{kp}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {activeChapter.diagram_kind && (
                  <PronunciationDiagramSvg kind={activeChapter.diagram_kind} compact />
                )}
              </div>
            </div>
          )}

          {/* Collapsible Full Transcript */}
          <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-[11.5px]">
            <span className="text-slate-400">
              已永久缓存 · 下次打开直接听，可下载到手机碎片磨耳朵
            </span>
            <button
              type="button"
              onClick={() => setShowFullScript((v) => !v)}
              className="font-medium text-slate-500 hover:text-[#174eb0]"
            >
              {showFullScript ? "收起完整讲稿 ▲" : "查看完整讲稿 ▼"}
            </button>
          </div>
          {showFullScript && lesson.full_script && (
            <div className="max-h-[260px] overflow-y-auto whitespace-pre-wrap rounded-xl bg-slate-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-slate-700 ring-1 ring-slate-200/70">
              {lesson.full_script}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
