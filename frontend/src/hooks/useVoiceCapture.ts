import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioFocusController } from "./useAudioFocus";

export interface UseVoiceCaptureOptions {
  audioFocus: AudioFocusController;
  maxSeconds?: number;
  minMs?: number;
  filePrefix?: string;
  onCaptured: (file: File) => void;
}

/**
 * Shared microphone capture controller for Topic Chat & Blind Transfer (fixes R01 & R02).
 * Guarantees:
 * - Unmount cleanup is decoupled from `recording` state changes (never kills recorder on start!).
 * - Pending getUserMedia promises check generation tokens and stop leaked tracks if cancelled/unmounted.
 * - Esc, window blur, visibilitychange (hidden), and component unmount immediately cancel & stop all tracks
 *   with ZERO uploads emitted.
 * - Enforces >= 300ms minimum duration and <= 60s maximum duration.
 */
export function useVoiceCapture({
  audioFocus,
  maxSeconds = 60,
  minMs = 300,
  filePrefix = "voice",
  onCaptured,
}: UseVoiceCaptureOptions) {
  const [permission, setPermission] = useState<"unknown" | "granted" | "denied">("unknown");
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recordingRef = useRef(false);
  const startingRef = useRef(false);
  const genRef = useRef(0);
  const cancelledRef = useRef(false);
  const startMsRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const onCapturedRef = useRef(onCaptured);
  const audioFocusRef = useRef(audioFocus);

  useEffect(() => {
    onCapturedRef.current = onCaptured;
  }, [onCaptured]);
  useEffect(() => {
    audioFocusRef.current = audioFocus;
  }, [audioFocus]);

  const teardownHardware = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    recorderRef.current = null;
    recordingRef.current = false;
    startingRef.current = false;
    setLevel(0);
    setRecording(false);
    audioFocusRef.current.releaseMic();
  }, []);

  const stop = useCallback(
    (cancel = false) => {
      if (cancel) {
        genRef.current += 1;
        cancelledRef.current = true;
      }
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
          return;
        } catch {
          // fall through to direct hardware teardown
        }
      }
      if (recordingRef.current || startingRef.current || streamRef.current) {
        teardownHardware();
      }
    },
    [teardownHardware]
  );

  // Single mount-only lifecycle effect: handles Esc, window blur, page hide, and true unmount!
  useEffect(() => {
    const cancelIfActive = () => {
      if (recordingRef.current || startingRef.current || streamRef.current) {
        stop(true);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        cancelIfActive();
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === "hidden") {
        cancelIfActive();
      }
    };
    window.addEventListener("blur", cancelIfActive);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      window.removeEventListener("blur", cancelIfActive);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVisChange);
      // Force cancel & release all tracks on unmount (R02 fix!)
      genRef.current += 1;
      cancelledRef.current = true;
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        try {
          rec.ondataavailable = null;
          rec.onstop = null;
          rec.stop();
        } catch {
          // ignore
        }
      }
      teardownHardware();
    };
  }, [stop, teardownHardware]);

  const requestPermissionOnly = useCallback(async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermission("denied");
      setError("当前浏览器不支持麦克风，已为你保留打字输入。");
      return false;
    }
    const myGen = ++genRef.current;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      if (genRef.current === myGen) {
        setPermission("granted");
      }
      return true;
    } catch {
      if (genRef.current === myGen) {
        setPermission("denied");
        setError("未获得麦克风权限，你可以重试授权或直接使用打字交流。");
      }
      return false;
    }
  }, []);

  const start = useCallback(async () => {
    if (recordingRef.current || startingRef.current) return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermission("denied");
      setError("当前浏览器不支持麦克风录音，请改用打字。");
      return;
    }

    const myGen = ++genRef.current;
    startingRef.current = true;
    cancelledRef.current = false;
    audioFocusRef.current.claimMic();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      });

      // If cancelled or unmounted while waiting for getUserMedia, stop tracks immediately!
      if (genRef.current !== myGen || cancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        startingRef.current = false;
        audioFocusRef.current.releaseMic();
        return;
      }

      setPermission("granted");
      streamRef.current = stream;

      const mimeType =
        typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      startMsRef.current = performance.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const elapsedMs = performance.now() - startMsRef.current;
        const wasCancelled = cancelledRef.current || genRef.current !== myGen;
        const blobs = [...chunksRef.current];
        const finalMime = recorder.mimeType || "audio/webm";
        chunksRef.current = [];
        teardownHardware();

        if (wasCancelled) return;
        if (elapsedMs < minMs || blobs.length === 0) {
          setError("按住时间太短（不足 0.3 秒），请说完再松开。");
          return;
        }
        const ext = finalMime.includes("mp4") ? "m4a" : "webm";
        const file = new File([new Blob(blobs, { type: finalMime })], `${filePrefix}_${Date.now()}.${ext}`, {
          type: finalMime,
        });
        onCapturedRef.current(file);
      };

      // Optional live volume meter
      try {
        const AudioCtx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        audioCtxRef.current = ctx;
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (!recordingRef.current) return;
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          setLevel(Math.min(100, Math.round((sum / data.length / 90) * 100)));
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch {
        // ignore if WebAudio unavailable
      }

      recorderRef.current = recorder;
      recordingRef.current = true;
      startingRef.current = false;
      recorder.start();
      setRecording(true);
      setSeconds(0);

      timerRef.current = window.setInterval(() => {
        setSeconds((s) => {
          const next = s + 1;
          if (next >= maxSeconds) {
            stop(false);
          }
          return next;
        });
      }, 1000);
    } catch {
      startingRef.current = false;
      audioFocusRef.current.releaseMic();
      if (genRef.current === myGen) {
        setPermission("denied");
        setError("无法访问麦克风，请检查浏览器权限或改用打字。");
      }
    }
  }, [filePrefix, maxSeconds, minMs, stop, teardownHardware]);

  return {
    permission,
    recording,
    seconds,
    level,
    error,
    setError,
    maxSeconds,
    requestPermissionOnly,
    start,
    stop,
  };
}
