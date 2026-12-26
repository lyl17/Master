import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioFocusController } from "./useAudioFocus";

export interface UseVoiceCaptureOptions {
  audioFocus: AudioFocusController;
  maxSeconds?: number;
  minMs?: number;
  filePrefix?: string;
  onCaptured: (file: File) => void;
}

type CapturePhase = "idle" | "requesting" | "recording" | "stopping";

/**
 * Shared microphone capture controller for Topic Chat, Rehearsal Retell & Blind Transfer.
 * Guarantees:
 * - Explicit phase state machine: idle -> requesting -> recording -> stopping -> idle.
 * - Releasing or cancelling during delayed getUserMedia ("requesting") immediately stops
 *   tracks once the stream resolves and never leaks the microphone.
 * - MediaRecorder constructor/start/onerror failures stop local stream tracks immediately.
 * - Stale generation callbacks never clobber a newer capture gesture or release its mic claim.
 * - Esc, window blur, visibilitychange (hidden), and component unmount cancel with ZERO uploads.
 * - Enforces >= 300ms minimum duration and <= maxSeconds maximum duration outside React updaters.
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
  const [requesting, setRequesting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const phaseRef = useRef<CapturePhase>("idle");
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

  const stopTracks = (stream: MediaStream | null) => {
    if (!stream) return;
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
  };

  const teardownHardware = useCallback((expectedGen?: number, localStream?: MediaStream | null) => {
    if (localStream && localStream !== streamRef.current) {
      stopTracks(localStream);
    }
    const isStale = expectedGen !== undefined && genRef.current !== expectedGen;
    if (isStale) {
      return;
    }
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
      stopTracks(streamRef.current);
      streamRef.current = null;
    }
    recorderRef.current = null;
    phaseRef.current = "idle";
    setLevel(0);
    setRequesting(false);
    setRecording(false);
    audioFocusRef.current.releaseMic();
  }, []);

  const stop = useCallback(
    (cancel = false) => {
      if (cancel) {
        genRef.current += 1;
        cancelledRef.current = true;
      }

      // If still waiting for getUserMedia, cancel immediately so the resolved stream is stopped on arrival
      if (phaseRef.current === "requesting") {
        genRef.current += 1;
        cancelledRef.current = true;
        teardownHardware();
        return;
      }

      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        phaseRef.current = "stopping";
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        try {
          rec.stop();
          return;
        } catch {
          // fall through to direct hardware teardown
        }
      }
      if (phaseRef.current !== "idle" || streamRef.current) {
        teardownHardware();
      }
    },
    [teardownHardware]
  );

  // Single mount-only lifecycle effect: handles Esc, window blur, page hide, and true unmount
  useEffect(() => {
    const cancelIfActive = () => {
      if (phaseRef.current !== "idle" || streamRef.current) {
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
      genRef.current += 1;
      cancelledRef.current = true;
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        try {
          rec.ondataavailable = null;
          rec.onstop = null;
          rec.onerror = null;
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
      stopTracks(s);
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
    if (phaseRef.current !== "idle") return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermission("denied");
      setError("当前浏览器不支持麦克风录音，请改用打字。");
      return;
    }

    const myGen = ++genRef.current;
    phaseRef.current = "requesting";
    setRequesting(true);
    cancelledRef.current = false;
    audioFocusRef.current.claimMic();

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      });

      // If cancelled, released, or unmounted while waiting for getUserMedia, stop tracks immediately!
      if (genRef.current !== myGen || cancelledRef.current || phaseRef.current !== "requesting") {
        stopTracks(stream);
        if (genRef.current === myGen) {
          teardownHardware(myGen);
        }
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
        if (ev.data && ev.data.size > 0 && genRef.current === myGen) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        stopTracks(stream);
        if (genRef.current === myGen) {
          teardownHardware(myGen, stream);
          setError("录音过程发生异常，请重试或改用打字。");
        }
      };

      recorder.onstop = () => {
        const elapsedMs = performance.now() - startMsRef.current;
        const wasCancelled = cancelledRef.current || genRef.current !== myGen;
        const blobs = genRef.current === myGen ? [...chunksRef.current] : [];
        const finalMime = recorder.mimeType || "audio/webm";
        if (genRef.current === myGen) {
          chunksRef.current = [];
        }
        stopTracks(stream);
        teardownHardware(myGen, stream);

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
          if (phaseRef.current !== "recording" || genRef.current !== myGen) return;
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
      phaseRef.current = "recording";
      recorder.start();
      setRequesting(false);
      setRecording(true);
      setSeconds(0);

      timerRef.current = window.setInterval(() => {
        if (phaseRef.current !== "recording" || genRef.current !== myGen) return;
        const elapsed = Math.floor((performance.now() - startMsRef.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= maxSeconds) {
          stop(false);
        }
      }, 250);
    } catch (err) {
      stopTracks(stream);
      if (genRef.current === myGen) {
        teardownHardware(myGen, stream);
        const isNotAllowed = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "NotFoundError");
        if (isNotAllowed) {
          setPermission("denied");
          setError("无法访问麦克风，请检查浏览器权限或改用打字。");
        } else {
          setError("当前浏览器录音启动失败，请重试或改用打字。");
        }
      }
    }
  }, [filePrefix, maxSeconds, minMs, stop, teardownHardware]);

  return {
    permission,
    recording,
    requesting,
    recordingOrRequesting: recording || requesting,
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
