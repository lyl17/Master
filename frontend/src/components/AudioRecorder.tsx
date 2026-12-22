import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Mic, Square, Trash2 } from "lucide-react";

export interface AudioRecorderHandle {
  toggleRecording: () => void;
  stopRecording: () => void;
}

interface AudioRecorderProps {
  onRecorded: (file: File) => void;
  onCleared?: () => void;
  onRecordingStateChange?: (recording: boolean) => void;
  disabled?: boolean;
  hidePreview?: boolean;
}

export const AudioRecorder = forwardRef<AudioRecorderHandle, AudioRecorderProps>(({
  onRecorded,
  onCleared,
  onRecordingStateChange,
  disabled,
  hidePreview = false,
}, ref) => {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const previewRef = useRef<HTMLAudioElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const discardedRef = useRef<boolean>(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const cleanupMeter = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setLevel(0);
  };

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      discardedRef.current = true;
      if (timerRef.current) window.clearInterval(timerRef.current);
      cleanupMeter();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const startLevelMeter = (stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      audioCtxRef.current = ctx;

      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        setLevel(Math.min(100, Math.round((avg / 95) * 100)));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // ignore if Web Audio not available
    }
  };

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("当前浏览器不支持麦克风录音，请使用 Chrome/Safari 或直接上传音频文件。");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      streamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      discardedRef.current = false;
      recorder.ondataavailable = (evt) => {
        if (evt.data.size > 0) chunksRef.current.push(evt.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        cleanupMeter();
        // Guard: if unmounted/cancelled while recording, never emit a bogus file!
        if (discardedRef.current) {
          chunksRef.current = [];
          return;
        }
        const finalMime = recorder.mimeType || "audio/webm";
        const ext = finalMime.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(chunksRef.current, { type: finalMime });
        const file = new File([blob], `mic_recording_${Date.now()}.${ext}`, { type: finalMime });
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setPreviewUrl(URL.createObjectURL(blob));
        onRecorded(file);
      };

      mediaRecorderRef.current = recorder;
      previewRef.current?.pause();
      recorder.start();
      startLevelMeter(stream);
      setRecording(true);
      onRecordingStateChange?.(true);
      setSeconds(0);
      timerRef.current = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    } catch {
      setError("无法访问麦克风，请检查浏览器麦克风权限。");
    }
  };

  const stopRecording = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    onRecordingStateChange?.(false);
    cleanupMeter();
  };

  const clearPreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSeconds(0);
    onCleared?.();
  };

  useImperativeHandle(ref, () => ({
    toggleRecording: () => {
      if (recording) {
        stopRecording();
      } else if (!disabled) {
        void startRecording();
      }
    },
    stopRecording: () => {
      if (recording) stopRecording();
    },
  }));

  const formatTime = (s: number) => {
    const mm = Math.floor(s / 60).toString().padStart(2, "0");
    const ss = (s % 60).toString().padStart(2, "0");
    return `${mm}:${ss}`;
  };

  const barCount = 14;
  return (
    <div className="audio-recorder flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2.5">
        {!recording ? (
          <button
            type="button"
            disabled={disabled}
            onClick={startRecording}
            className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm shadow-rose-500/20 transition hover:bg-rose-500 disabled:opacity-50"
          >
            <Mic className="h-3.5 w-3.5" />
            开始录音
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={stopRecording}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-rose-400" />
              <Square className="h-3 w-3 fill-current" />
              停止 ({formatTime(seconds)})
            </button>

            {/* Live mic level meter */}
            <div className="flex h-7 items-center gap-[2.5px] rounded-lg border border-slate-200 bg-slate-100 px-2.5" title="实时麦克风音量">
              {Array.from({ length: barCount }).map((_, idx) => {
                const threshold = ((idx + 1) / barCount) * 100;
                const active = level >= threshold * 0.85;
                const color =
                  idx >= 11 ? "bg-rose-500" : idx >= 8 ? "bg-amber-500" : "bg-emerald-500";
                return (
                  <span
                    key={idx}
                    className={`w-[3px] rounded-full transition-all duration-75 ${
                      active ? `${color} h-4` : "bg-slate-300 h-1.5"
                    }`}
                  />
                );
              })}
            </div>
          </div>
        )}

        {previewUrl && !recording && !hidePreview && (
          <div className="recording-preview flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1">
            <audio aria-label="试听我的录音" ref={previewRef} src={previewUrl} controls className="h-7 w-44" />
            <button
              type="button"
              onClick={clearPreview}
              title="清除预览"
              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
    </div>
  );
});
AudioRecorder.displayName = "AudioRecorder";
