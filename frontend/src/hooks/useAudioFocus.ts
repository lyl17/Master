import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Single-active audio & microphone focus coordinator (03-architecture.md §2, F02 fix).
 * Guarantees:
 * - Only one audio playback or mic capture can be active at a time.
 * - Any in-flight async TTS/playback request — INCLUDING browser TTS fallback on failure —
 *   checks its generation token and mic state before speaking, so delayed responses after
 *   navigation or recording NEVER leak sound.
 */
export function useAudioFocus() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const tokenRef = useRef(0);
  const micActiveRef = useRef(false);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [micActive, setMicActive] = useState(false);

  const stopPlayback = useCallback(() => {
    tokenRef.current += 1;
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setPlayingKey(null);
    setLoadingKey(null);
  }, []);

  const claimMic = useCallback(() => {
    stopPlayback();
    micActiveRef.current = true;
    setMicActive(true);
  }, [stopPlayback]);

  const releaseMic = useCallback(() => {
    micActiveRef.current = false;
    setMicActive(false);
  }, []);

  const _speakWithToken = useCallback((myToken: number, key: string, text: string, rate = 0.96) => {
    if (tokenRef.current !== myToken || micActiveRef.current) return false;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.rate = rate;
    setPlayingKey(key);
    u.onend = () => {
      if (tokenRef.current === myToken) setPlayingKey(null);
    };
    u.onerror = () => {
      if (tokenRef.current === myToken) setPlayingKey(null);
    };
    window.speechSynthesis.speak(u);
    return true;
  }, []);

  const playUrl = useCallback(
    async (key: string, url: string, rate = 1.0): Promise<boolean> => {
      if (micActiveRef.current) return false;
      if (playingKey === key && audioRef.current) {
        stopPlayback();
        return false;
      }
      stopPlayback();
      const myToken = ++tokenRef.current;
      const audio = new Audio(url);
      audio.playbackRate = rate;
      audioRef.current = audio;
      setPlayingKey(key);
      audio.onended = () => {
        if (tokenRef.current === myToken) {
          setPlayingKey(null);
          audioRef.current = null;
        }
      };
      audio.onerror = () => {
        if (tokenRef.current === myToken) {
          setPlayingKey(null);
          audioRef.current = null;
        }
      };
      try {
        await audio.play();
        if (tokenRef.current !== myToken || micActiveRef.current) {
          audio.pause();
          return false;
        }
        return true;
      } catch {
        if (tokenRef.current === myToken) {
          setPlayingKey(null);
          audioRef.current = null;
        }
        return false;
      }
    },
    [playingKey, stopPlayback]
  );

  const playAsync = useCallback(
    async (
      key: string,
      fetcher: () => Promise<string | null>,
      options?: number | { rate?: number; browserFallbackText?: string }
    ): Promise<boolean> => {
      if (micActiveRef.current) return false;
      if (playingKey === key) {
        stopPlayback();
        return false;
      }
      stopPlayback();
      const rate = typeof options === "number" ? options : options?.rate ?? 1.0;
      const fallbackText = typeof options === "object" ? options?.browserFallbackText : undefined;
      const myToken = ++tokenRef.current;
      setLoadingKey(key);

      let url: string | null = null;
      try {
        url = await fetcher();
      } catch {
        url = null;
      }

      // F02 fix: check token & mic state BEFORE both audio playback AND browser fallback!
      if (tokenRef.current !== myToken || micActiveRef.current) {
        if (tokenRef.current === myToken) setLoadingKey(null);
        return false;
      }
      setLoadingKey(null);

      if (!url) {
        if (fallbackText) {
          return _speakWithToken(myToken, key, fallbackText, Math.min(1.0, rate));
        }
        return false;
      }

      try {
        const audio = new Audio(url);
        audio.playbackRate = rate;
        audioRef.current = audio;
        setPlayingKey(key);
        audio.onended = () => {
          if (tokenRef.current === myToken) {
            setPlayingKey(null);
            audioRef.current = null;
          }
        };
        audio.onerror = () => {
          if (tokenRef.current === myToken) {
            setPlayingKey(null);
            audioRef.current = null;
          }
        };
        await audio.play();
        if (tokenRef.current !== myToken || micActiveRef.current) {
          audio.pause();
          return false;
        }
        return true;
      } catch {
        if (tokenRef.current === myToken) {
          setPlayingKey(null);
          audioRef.current = null;
        }
        return false;
      }
    },
    [_speakWithToken, playingKey, stopPlayback]
  );

  const speakBrowser = useCallback(
    (key: string, text: string, rate = 0.96) => {
      if (micActiveRef.current) return;
      if (playingKey === key) {
        stopPlayback();
        return;
      }
      stopPlayback();
      const myToken = ++tokenRef.current;
      _speakWithToken(myToken, key, text, rate);
    },
    [_speakWithToken, playingKey, stopPlayback]
  );

  useEffect(() => {
    return () => stopPlayback();
  }, [stopPlayback]);

  return {
    playingKey,
    loadingKey,
    micActive,
    stopPlayback,
    claimMic,
    releaseMic,
    playUrl,
    playAsync,
    speakBrowser,
  };
}

export type AudioFocusController = ReturnType<typeof useAudioFocus>;
