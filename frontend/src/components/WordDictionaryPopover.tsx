import React, { useEffect, useRef, useState } from "react";
import { Loader2, Play, Sparkles, Square, Volume2, X } from "lucide-react";
import { api } from "../api";
import type { VoiceCoachDemoResponse, WordDictLookupResponse } from "../types";

export interface WordPopoverTarget {
  word: string;
  initialIpa?: string | null;
  context?: string;
  anchorRect: DOMRect;
  onPlayNativeWord?: () => void;
  onPlayGroup?: () => void;
}

interface WordDictionaryPopoverProps {
  target: WordPopoverTarget | null;
  onClose: () => void;
}

// In-memory session cache so clicking the same word twice is 0ms instant
const clientDictCache = new Map<string, WordDictLookupResponse>();

function speakBrowserUS(word: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(word);
    utter.lang = "en-US";
    utter.rate = 0.92;
    const voices = window.speechSynthesis.getVoices();
    const usVoice =
      voices.find((v) => /en[-_]US/i.test(v.lang) && /samantha|ava|allison|google us/i.test(v.name)) ||
      voices.find((v) => /en[-_]US/i.test(v.lang));
    if (usVoice) utter.voice = usVoice;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore
  }
}

export const WordDictionaryPopover: React.FC<WordDictionaryPopoverProps> = ({
  target,
  onClose,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<WordDictLookupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playingUs, setPlayingUs] = useState(false);
  const [coachBusyMode, setCoachBusyMode] = useState<"bilingual" | "english" | null>(null);
  const [coachDemo, setCoachDemo] = useState<VoiceCoachDemoResponse | null>(null);
  const [coachPlaying, setCoachPlaying] = useState(false);
  const [coachError, setCoachError] = useState<string | null>(null);

  const handleWordVoiceCoach = async (mode: "bilingual" | "english") => {
    if (!target) return;
    if (coachDemo && coachDemo.mode === mode && coachPlaying && audioRef.current) {
      audioRef.current.pause();
      setCoachPlaying(false);
      return;
    }
    setCoachError(null);
    setCoachBusyMode(mode);
    try {
      const res = await api.generateVoiceCoachDemo({
        mode,
        target_kind: "word",
        text: data?.word || target.word,
        context: target.context || "",
        diagnosis_summary: data?.tip || "",
      });
      setCoachDemo(res);
      if (audioRef.current) audioRef.current.pause();
      const a = new Audio(res.audio_url);
      audioRef.current = a;
      setCoachPlaying(true);
      a.onended = () => setCoachPlaying(false);
      a.onpause = () => setCoachPlaying(false);
      await a.play();
    } catch (err) {
      setCoachError(err instanceof Error ? err.message : "私教语音示范失败");
    } finally {
      setCoachBusyMode(null);
    }
  };

  const playUsAudio = (audioUrl: string | null | undefined, word: string) => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrl) {
      setPlayingUs(true);
      const a = new Audio(audioUrl);
      audioRef.current = a;
      a.onended = () => setPlayingUs(false);
      a.onerror = () => {
        setPlayingUs(false);
        speakBrowserUS(word);
      };
      a.play().catch(() => {
        setPlayingUs(false);
        speakBrowserUS(word);
      });
    } else {
      speakBrowserUS(word);
    }
  };

  useEffect(() => {
    if (!target) return;
    setCoachDemo(null);
    setCoachError(null);
    setCoachPlaying(false);
    let cancelled = false;
    const key = target.word.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, "");
    const cached = clientDictCache.get(key);
    if (cached) {
      setData(cached);
      setError(null);
      setLoading(false);
      return;
    }

    setData(null);
    setError(null);
    setLoading(true);
    api
      .lookupWord(target.word, target.context)
      .then((res) => {
        if (cancelled) return;
        clientDictCache.set(key, res);
        setData(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "查询释义失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target?.word, target?.context]);

  useEffect(() => {
    if (!target) return;
    const onPointerDown = (e: MouseEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      if (audioRef.current) audioRef.current.pause();
    };
  }, [target, onClose]);

  if (!target) return null;

  // Smart viewport-clamped positioning
  const POP_W = 288;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const rawLeft = target.anchorRect.left + target.anchorRect.width / 2 - POP_W / 2;
  const left = Math.max(12, Math.min(vw - POP_W - 12, rawLeft));
  const showAbove = target.anchorRect.bottom + 210 > vh && target.anchorRect.top > 200;
  const top = showAbove ? target.anchorRect.top - 10 : target.anchorRect.bottom + 8;

  const ipaText = data?.ipa || target.initialIpa || "";

  return (
    <div
      ref={cardRef}
      style={{
        position: "fixed",
        left: `${left}px`,
        top: `${top}px`,
        width: `${POP_W}px`,
        transform: showAbove ? "translateY(-100%)" : undefined,
      }}
      className="z-50 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xl shadow-slate-900/10"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-1.5">
            <span className="text-base font-bold text-slate-950">{data?.word || target.word}</span>
            {data?.pos && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                {data.pos}
              </span>
            )}
          </div>
          {ipaText && (
            <div className="font-ipa mt-0.5 text-xs text-blue-600">
              /{ipaText.replace(/^\/|\/$/g, "")}/
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Pronunciation action row */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => playUsAudio(data?.audio_url, data?.word || target.word)}
          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
            playingUs
              ? "bg-blue-700 text-white"
              : "bg-blue-600 text-white hover:bg-blue-500"
          }`}
        >
          <Volume2 className="h-3 w-3" />
          美式发音
        </button>
        {target.onPlayNativeWord && (
          <button
            type="button"
            onClick={target.onPlayNativeWord}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
          >
            <Play className="h-2.5 w-2.5" />
            原声此词
          </button>
        )}
        {target.onPlayGroup && (
          <button
            type="button"
            onClick={target.onPlayGroup}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-sky-300 hover:text-sky-700"
          >
            听本意群
          </button>
        )}
      </div>

      {/* Meaning & Tip */}
      <div className="mt-2.5 border-t border-slate-100 pt-2 text-xs">
        {loading ? (
          <div className="inline-flex items-center gap-1.5 text-slate-400">
            <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
            正在查词释义…
          </div>
        ) : error ? (
          <p className="text-rose-600">{error}</p>
        ) : data ? (
          <div className="space-y-1.5">
            <p className="leading-relaxed text-slate-800">{data.meaning_cn}</p>
            {data.tip && (
              <p className="rounded-lg bg-amber-50/80 px-2 py-1 text-[11px] leading-snug text-amber-900">
                💡 {data.tip}
              </p>
            )}
          </div>
        ) : null}
      </div>

      {/* Gemini Native TTS Word Coach (Bilingual & English-only) */}
      <div className="mt-2.5 border-t border-slate-100 pt-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-violet-700">
            <Sparkles className="h-3 w-3" />
            AI 私教教读
          </span>
          <button
            type="button"
            disabled={coachBusyMode !== null}
            onClick={() => void handleWordVoiceCoach("bilingual")}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
              coachPlaying && coachDemo?.mode === "bilingual"
                ? "border-violet-500 bg-violet-600 text-white"
                : "border-violet-200 bg-violet-50/70 text-violet-700 hover:bg-violet-100"
            }`}
          >
            {coachBusyMode === "bilingual" ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
            ) : coachPlaying && coachDemo?.mode === "bilingual" ? (
              <Square className="h-2.5 w-2.5 fill-current" />
            ) : (
              <Volume2 className="h-2.5 w-2.5" />
            )}
            中英
          </button>
          <button
            type="button"
            disabled={coachBusyMode !== null}
            onClick={() => void handleWordVoiceCoach("english")}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
              coachPlaying && coachDemo?.mode === "english"
                ? "border-sky-500 bg-sky-600 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:border-sky-300 hover:text-sky-700"
            }`}
          >
            {coachBusyMode === "english" ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
            ) : coachPlaying && coachDemo?.mode === "english" ? (
              <Square className="h-2.5 w-2.5 fill-current" />
            ) : (
              <Volume2 className="h-2.5 w-2.5" />
            )}
            纯英
          </button>
        </div>
        {coachError && <p className="mt-1 text-[10.5px] text-rose-600">{coachError}</p>}
        {coachDemo && (
          <div className="mt-1.5 space-y-1 rounded-lg bg-violet-50/70 px-2.5 py-2 text-[11px] leading-relaxed text-slate-700">
            {coachDemo.lip_shape && (
              <div>
                <span className="font-semibold text-rose-700">👄 唇形：</span>
                {coachDemo.lip_shape}
              </div>
            )}
            {coachDemo.tongue_pos && (
              <div>
                <span className="font-semibold text-violet-700">👅 舌位：</span>
                {coachDemo.tongue_pos}
              </div>
            )}
            {coachDemo.script && <p className="pt-0.5 text-slate-600">{coachDemo.script}</p>}
          </div>
        )}
      </div>
    </div>
  );
};
