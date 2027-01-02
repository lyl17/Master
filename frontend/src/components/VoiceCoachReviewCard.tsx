import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Headphones,
  KeyRound,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Star,
  Volume2,
} from "lucide-react";
import type { SessionVoiceReview, VoiceReviewProvider } from "../types";
import { PronunciationDiagramSvg } from "./PronunciationDiagramSvg";

interface VoiceCoachReviewCardProps {
  sessionId: number;
  openaiReady: boolean;
  geminiReady: boolean;
  activeProvider: VoiceReviewProvider;
  openaiVoice: string;
  reviews: {
    openai: SessionVoiceReview | null;
    gemini: SessionVoiceReview | null;
  };
  loadingProvider: VoiceReviewProvider | null;
  error: string | null;
  isRecording: boolean;
  stopSignal?: number;
  onPlaybackStart?: () => void;
  onSelectProvider: (provider: VoiceReviewProvider) => void;
  onSelectOpenaiVoice: (voice: string) => void;
  onGenerate: (provider: VoiceReviewProvider, force?: boolean, voiceOverride?: string) => void;
  onToggleStar?: (noteId: number, starred: boolean, provider: VoiceReviewProvider) => void;
  onGoSettings: () => void;
  onLocatePhrase?: (phrase: string) => void;
  onTripleReplayPhrase?: (phrase: string) => void;
}

const SPEED_OPTIONS = [0.9, 1.0, 1.15] as const;

const OPENAI_VOICE_OPTIONS = [
  { id: "cedar", label: "Cedar · 沉稳男声" },
  { id: "marin", label: "Marin · 自然女声" },
  { id: "coral", label: "Coral · 温和女声" },
  { id: "sage", label: "Sage · 清晰中性" },
] as const;

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? "0" : ""}${r}`;
}

export const VoiceCoachReviewCard: React.FC<VoiceCoachReviewCardProps> = ({
  sessionId,
  openaiReady,
  geminiReady,
  activeProvider,
  openaiVoice,
  reviews,
  loadingProvider,
  error,
  isRecording,
  stopSignal = 0,
  onPlaybackStart,
  onSelectProvider,
  onSelectOpenaiVoice,
  onGenerate,
  onToggleStar,
  onGoSettings,
  onLocatePhrase,
  onTripleReplayPhrase,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(1); // 1.0x default
  const [showScript, setShowScript] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Record<number, boolean>>({});

  const review = reviews[activeProvider];
  const loading = loadingProvider === activeProvider;
  const anyLoading = loadingProvider !== null;
  const anyReady = openaiReady || geminiReady;
  const providerLabel = activeProvider === "openai" ? "GPT Audio 1.5" : "Gemini 3.8";
  const speed = SPEED_OPTIONS[speedIdx];

  const stopAudio = () => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      el.onended = null;
      el.ontimeupdate = null;
      el.onloadedmetadata = null;
      el.onpause = null;
      el.onplay = null;
      audioRef.current = null;
    }
    setPlaying(false);
  };

  useEffect(() => {
    stopAudio();
    setCurrentTime(0);
    setDuration(review?.duration_sec || 0);
    setShowScript(false);
    setExpandedCards({});
    return () => {
      stopAudio();
    };
  }, [sessionId, activeProvider, review?.audio_url]);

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

  const ensureAudio = (): HTMLAudioElement | null => {
    if (!review?.audio_url) return null;
    if (audioRef.current) return audioRef.current;
    const audio = new Audio(review.audio_url);
    audio.playbackRate = speed;
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    audio.ontimeupdate = () => {
      setCurrentTime(audio.currentTime || 0);
    };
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
    if (!audio.paused) {
      audio.pause();
    } else {
      onPlaybackStart?.();
      audio.playbackRate = speed;
      audio.play().catch(() => {});
    }
  };

  const replayFromStart = () => {
    if (isRecording) return;
    const audio = ensureAudio();
    if (!audio) return;
    onPlaybackStart?.();
    audio.currentTime = 0;
    audio.playbackRate = speed;
    audio.play().catch(() => {});
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const total = duration || review?.duration_sec || 0;
    if (!total) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const targetTime = ratio * total;
    const audio = ensureAudio();
    if (audio) {
      audio.currentTime = targetTime;
      setCurrentTime(targetTime);
    }
  };

  const handleProviderClick = (target: VoiceReviewProvider) => {
    if (target === activeProvider) return;
    if (target === "openai" && !openaiReady) {
      onGoSettings();
      return;
    }
    if (target === "gemini" && !geminiReady) {
      onGoSettings();
      return;
    }
    stopAudio();
    onSelectProvider(target);
    // If another engine already has a review on this session and the target doesn't yet,
    // immediately generate it for seamless one-click comparison!
    if ((reviews.openai || reviews.gemini) && !reviews[target] && !anyLoading && !isRecording) {
      onGenerate(target, false);
    }
  };

  const providerSwitcher = (
    <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-[11px]">
      <button
        type="button"
        disabled={isRecording}
        onClick={() => handleProviderClick("openai")}
        title={openaiReady ? "切换到 OpenAI GPT Audio 1.5（默认 · 消耗 OpenAI 额度）" : "先配置 OpenAI API Key"}
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
          activeProvider === "openai"
            ? "bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80"
            : openaiReady
            ? "text-slate-600 hover:text-slate-900"
            : "text-slate-400"
        }`}
      >
        <span>GPT Audio 1.5</span>
        {reviews.openai && (
          <span className="size-1.5 rounded-full bg-emerald-500" title="已缓存，切换即听" />
        )}
      </button>
      <button
        type="button"
        disabled={isRecording}
        onClick={() => handleProviderClick("gemini")}
        title={geminiReady ? "一键切换到 Gemini 3.8 对比听感" : "先配置 Gemini API Key"}
        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
          activeProvider === "gemini"
            ? "bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80"
            : geminiReady
            ? "text-slate-600 hover:text-slate-900"
            : "text-slate-400"
        }`}
      >
        <span>Gemini 3.8</span>
        {reviews.gemini && (
          <span className="size-1.5 rounded-full bg-emerald-500" title="已缓存，切换即听" />
        )}
      </button>
    </div>
  );

  const openaiVoiceSelect =
    activeProvider === "openai" && openaiReady ? (
      <select
        aria-label="OpenAI 私教音色"
        disabled={isRecording || anyLoading}
        value={openaiVoice}
        onChange={(e) => {
          const nextV = e.target.value;
          onSelectOpenaiVoice(nextV);
          if (reviews.openai) {
            onGenerate("openai", true, nextV);
          }
        }}
        className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-slate-300 focus:border-[#174eb0] focus:outline-none disabled:opacity-50"
      >
        {OPENAI_VOICE_OPTIONS.map((v) => (
          <option key={v.id} value={v.id}>
            {v.label}
          </option>
        ))}
      </select>
    ) : null;

  if (!anyReady) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 text-xs text-slate-600 shadow-2xs">
        <div className="flex items-center gap-2">
          <Headphones className="size-4 text-[#174eb0]" />
          <span>配置 OpenAI 或 Gemini API Key 后，可让 AI 亲耳听完你的录音并用语音点出 2–3 个核心重点。</span>
        </div>
        <button type="button" onClick={onGoSettings} className="btn-secondary !min-h-[32px] !px-3 !text-xs">
          <KeyRound className="size-3.5" />
          去配置 Key
        </button>
      </div>
    );
  }

  // Loading state
  if (loading && !review) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#174eb0]/20 bg-[#f6f9ff] px-4 py-3.5 shadow-2xs"
      >
        <div className="flex items-center gap-2.5">
          <Loader2 className="size-4 shrink-0 animate-spin text-[#174eb0]" />
          <div>
            <div className="text-[13px] font-semibold text-slate-900">
              {providerLabel} 正在亲耳听完你的整段录音，并录制私教语音点评…
            </div>
            <div className="mt-0.5 text-[11.5px] text-slate-500">
              结合原声、你的录音和微软音标实测证据，把本次值得改的重点和反复偏错的音标讲透
            </div>
          </div>
        </div>
        {providerSwitcher}
      </div>
    );
  }

  // Empty / not yet generated state for activeProvider
  if (!review) {
    const canRunActive = activeProvider === "openai" ? openaiReady : geminiReady;
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-2xs">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[#eef4ff] text-[#174eb0]">
            <Headphones className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-slate-900">私教语音点评</span>
              {providerSwitcher}
              {openaiVoiceSelect}
            </div>
            <div className="mt-0.5 text-[11.5px] text-slate-500">
              同时喂给私教原声、你的录音和微软音标实测数据，把本次重要问题和反复读偏的音标直接语音讲透
            </div>
            {error && <div className="mt-1 text-[11.5px] text-rose-600">{error}</div>}
          </div>
        </div>
        <button
          type="button"
          disabled={!canRunActive || anyLoading || isRecording}
          onClick={() => onGenerate(activeProvider, false)}
          className="btn-primary !min-h-[36px] !px-4 !text-xs shrink-0"
        >
          <Volume2 className="size-3.5" />
          听 {providerLabel} 语音点评
        </button>
      </div>
    );
  }

  const totalSec = duration || review.duration_sec || 0;
  const pct = totalSec > 0 ? Math.min(100, (currentTime / totalSec) * 100) : 0;

  return (
    <div className="overflow-hidden rounded-2xl border border-[#174eb0]/20 bg-white shadow-2xs">
      {/* Top Player Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 bg-[#f8faff] px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isRecording}
            onClick={togglePlay}
            className="btn-primary !min-h-[36px] !rounded-full !px-4 !text-xs shrink-0"
          >
            {playing ? <Pause className="size-3.5 fill-current" /> : <Play className="size-3.5 fill-current" />}
            {playing ? "暂停语音" : "播放私教语音"}
          </button>

          {/* Scrub bar + timer */}
          <div className="flex min-w-[140px] flex-1 items-center gap-2.5">
            <div
              role="slider"
              aria-label="语音点评进度"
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
              {formatTime(currentTime)} / {formatTime(totalSec)}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isRecording}
              onClick={replayFromStart}
              title="从头重听"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 disabled:opacity-40"
            >
              <RotateCcw className="size-3" />
              重听
            </button>
            <button
              type="button"
              onClick={cycleSpeed}
              title="切换语速"
              className="inline-flex h-7 min-w-[40px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2 font-mono text-[11px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900"
            >
              {speed.toFixed(speed === 1.15 ? 2 : 1)}x
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {providerSwitcher}
          {openaiVoiceSelect}
          {review.note_id && onToggleStar && (
            <button
              type="button"
              onClick={() => onToggleStar(review.note_id!, !review.starred, activeProvider)}
              title={review.starred ? "已收藏到「记录 → 私教点评」" : "收藏到「记录 → 私教点评」作为重点学习资料"}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition ${
                review.starred
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-slate-200 bg-white text-slate-600 hover:border-amber-300 hover:text-amber-700"
              }`}
            >
              <Star className={`size-3 ${review.starred ? "fill-amber-400 text-amber-500" : ""}`} />
              {review.starred ? "已收藏" : "收藏"}
            </button>
          )}
          <button
            type="button"
            disabled={anyLoading || isRecording}
            onClick={() => onGenerate(activeProvider, true)}
            title={`让 ${providerLabel} 重新听音并生成新的语音点评`}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 disabled:opacity-40"
          >
            {loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
            重评
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            {collapsed ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
            {collapsed ? "展开" : "收起"}
          </button>
        </div>
      </div>

      {error && (
        <div className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {!collapsed && (
        <div className="space-y-3 p-4">
          {/* Headline + Genuine Strength */}
          <div className="space-y-1">
            <div className="text-[14px] font-semibold leading-snug text-slate-900">
              {review.headline_zh}
            </div>
            {review.strength_zh && (
              <div className="flex items-start gap-1.5 text-[12.5px] leading-relaxed text-emerald-700">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
                <span>{review.strength_zh}</span>
              </div>
            )}
          </div>

          {/* Matching Focus Cards (flexible count matching what the coach actually covered) */}
          {review.focus_points && review.focus_points.length > 0 && (
            <div
              className={`grid grid-cols-1 gap-2.5 ${
                review.focus_points.length === 2
                  ? "md:grid-cols-2"
                  : review.focus_points.length >= 3
                  ? "md:grid-cols-2 xl:grid-cols-3"
                  : ""
              }`}
            >
              {review.focus_points.map((fp, idx) => {
                const hasRichDetail = Boolean(
                  fp.diagram_kind ||
                    fp.l1_trap_zh ||
                    (fp.practice_words && fp.practice_words.length > 0) ||
                    fp.mnemonic_zh
                );
                const cardExpanded = Boolean(expandedCards[idx]);
                return (
                <div
                  key={`${fp.title_zh}-${idx}`}
                  className="flex flex-col justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex h-5 items-center rounded-md bg-[#174eb0]/10 px-1.5 text-[10.5px] font-semibold text-[#174eb0]">
                          重点 {idx + 1}
                        </span>
                        {fp.tag_zh && (
                          <span className="rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 ring-1 ring-slate-200/80">
                            {fp.tag_zh}
                          </span>
                        )}
                      </div>
                      {hasRichDetail && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCards((prev) => ({ ...prev, [idx]: !prev[idx] }))
                          }
                          className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#174eb0] hover:underline"
                        >
                          {cardExpanded
                            ? "收起详讲"
                            : fp.diagram_kind
                            ? "口型图解 · 详讲"
                            : "私教详讲"}
                          {cardExpanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                        </button>
                      )}
                    </div>
                    <div className="text-[13px] font-semibold leading-snug text-slate-900">
                      {fp.title_zh}
                    </div>
                    <p className="text-[12px] leading-relaxed text-slate-600">{fp.how_zh}</p>

                    {fp.mnemonic_zh && !cardExpanded && (
                      <div className="rounded-lg bg-white/90 px-2 py-1 text-[11px] font-medium text-[#174eb0] ring-1 ring-[#d8e3f8]">
                        口诀：{fp.mnemonic_zh}
                      </div>
                    )}

                    {cardExpanded && hasRichDetail && (
                      <div className="mt-2 space-y-2 border-t border-slate-200/70 pt-2">
                        {fp.diagram_kind && (
                          <PronunciationDiagramSvg kind={fp.diagram_kind} compact />
                        )}
                        {fp.mnemonic_zh && (
                          <div className="rounded-lg bg-[#eef4ff]/80 px-2.5 py-1.5 text-[11.5px] font-medium text-[#174eb0]">
                            体感口诀：{fp.mnemonic_zh}
                          </div>
                        )}
                        {fp.l1_trap_zh && (
                          <div className="text-[11.5px] leading-relaxed text-slate-600">
                            <span className="font-semibold text-slate-700">为什么容易偏：</span>
                            {fp.l1_trap_zh}
                          </div>
                        )}
                        {fp.practice_words && fp.practice_words.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[10.5px] font-semibold text-slate-500">举一反三 · 同类高频词</div>
                            <div className="flex flex-wrap gap-1">
                              {fp.practice_words.map((pw, pi) => (
                                <span
                                  key={pi}
                                  lang="en"
                                  className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200/80"
                                >
                                  {pw}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {fp.demo_en && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {onLocatePhrase ? (
                        <button
                          type="button"
                          disabled={isRecording}
                          onClick={() => onLocatePhrase(fp.demo_en!)}
                          title="点击在原声与你的录音中 A/B 对照听这处短语"
                          className="inline-flex max-w-full items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#174eb0] ring-1 ring-[#174eb0]/20 transition hover:bg-[#eef4ff] disabled:opacity-40"
                        >
                          <Volume2 className="size-3 shrink-0" />
                          <span className="truncate">{fp.demo_en}</span>
                        </button>
                      ) : (
                        <span className="inline-block rounded-lg bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 ring-1 ring-slate-200">
                          {fp.demo_en}
                        </span>
                      )}
                      {onTripleReplayPhrase && (
                        <button
                          type="button"
                          disabled={isRecording}
                          onClick={() => onTripleReplayPhrase(fp.demo_en!)}
                          title="三连慢速对照：你的录音 0.85x → 原声慢速 0.85x → 原声常速 1.0x"
                          className="inline-flex items-center gap-1 rounded-lg bg-[#eef4ff] px-2 py-1 text-[11px] font-semibold text-[#174eb0] ring-1 ring-[#bfd7fe] transition hover:bg-[#dce9ff] disabled:opacity-40"
                        >
                          <Headphones className="size-3 shrink-0" />
                          三连慢听
                        </button>
                      )}
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          )}

          {/* Footer Reassurance + Auto-archive Note + Collapsible Spoken Script */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11.5px]">
            <span className="text-slate-500">
              {review.skip_note_zh || "其他细碎小毛病今天先放过，发音习惯慢慢磨就行。"}
              {review.note_id ? " · 已自动存档至「记录 → 私教点评」" : ""}
            </span>
            {review.spoken_script && (
              <button
                type="button"
                onClick={() => setShowScript((v) => !v)}
                className="shrink-0 font-medium text-slate-500 hover:text-[#174eb0]"
              >
                {showScript ? "收起语音逐字稿 ▲" : "查看语音逐字稿 ▼"}
              </button>
            )}
          </div>

          {showScript && review.spoken_script && (
            <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-slate-700 ring-1 ring-slate-200/70">
              {review.spoken_script}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
