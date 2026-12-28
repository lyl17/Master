from __future__ import annotations

import base64
import hashlib
import json
import math
import subprocess
from pathlib import Path
from typing import Any

import httpx

DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM"  # Rachel (natural American female)
DEFAULT_MODEL_ID = "eleven_flash_v2_5"

CURATED_US_VOICES: dict[str, str] = {
    "21m00Tcm4TlvDq8ikWAM": "Rachel（自然亲切美音女声）",
    "EXAVITQu4vr4xnSDxMaL": "Sarah（清晰柔和美音女声）",
    "pNInz6obpgDQGcFmaJgB": "Adam（沉稳播客美音男声）",
    "ErXwobaYiN019PkySvjV": "Antoni（轻松日常美音男声）",
    "TxGEqnHWrfWFTfGW9XjX": "Josh（自然聊天美音男声）",
    "2EiwWnXFnvU5JabPnv8n": "Clyde（低沉成熟美音男声）",
}

ALLOWED_MODELS = {
    "eleven_flash_v2_5",
    "eleven_multilingual_v2",
    "eleven_turbo_v2_5",
}

MAX_PASSAGE_CHARS = 1200
CACHE_VERSION = "el_v1"


def _is_valid_wav16k(path: Path) -> tuple[bool, float]:
    import wave

    try:
        with wave.open(str(path), "rb") as wf:
            frames = wf.getnframes()
            sr = wf.getframerate()
            ch = wf.getnchannels()
            sw = wf.getsampwidth()
            comp = wf.getcomptype()
            if sr != 16000 or ch != 1 or sw != 2 or comp != "NONE" or frames <= 0:
                return False, 0.0
            sample = wf.readframes(min(frames, 160))
            if not sample:
                return False, 0.0
            dur = round(frames / float(sr), 3)
            return dur >= 0.15, dur
    except Exception:
        return False, 0.0


def alignment_to_word_timings(
    alignment: dict[str, Any] | None,
    duration_sec: float | None = None,
) -> list[dict[str, Any]]:
    """
    Convert ElevenLabs character-level `alignment` arrays into validated word-level timing entries:
    [{word, start_ms, end_ms, char_start, char_end}, ...]
    Defends against None / NaN / negative / non-monotonic values so malformed payloads never crash.
    """
    if not isinstance(alignment, dict):
        return []
    chars = alignment.get("characters") or []
    starts = alignment.get("character_start_times_seconds") or []
    ends = alignment.get("character_end_times_seconds") or []
    n = min(len(chars), len(starts), len(ends))
    if n == 0:
        return []

    max_ms = int(round(duration_sec * 1000)) + 500 if duration_sec and duration_sec > 0 else None
    words: list[dict[str, Any]] = []
    buf: list[str] = []
    w_start_sec: float | None = None
    w_end_sec: float | None = None
    c_start = 0

    def _safe_sec(v: Any) -> float | None:
        if v is None or isinstance(v, bool):
            return None
        try:
            f = float(v)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(f) or f < 0:
            return None
        return f

    def _flush(c_end: int) -> None:
        nonlocal buf, w_start_sec, w_end_sec
        if not buf or w_start_sec is None or w_end_sec is None:
            buf = []
            w_start_sec = None
            w_end_sec = None
            return
        token = "".join(buf).strip()
        if token:
            st_ms = max(0, int(round(w_start_sec * 1000)))
            en_ms = max(st_ms, int(round(w_end_sec * 1000)))
            if words and st_ms < words[-1]["start_ms"]:
                st_ms = words[-1]["start_ms"]
                en_ms = max(st_ms, en_ms)
            if max_ms is not None and st_ms > max_ms:
                buf = []
                w_start_sec = None
                w_end_sec = None
                return
            words.append(
                {
                    "word": token,
                    "start_ms": st_ms,
                    "end_ms": en_ms,
                    "char_start": c_start,
                    "char_end": c_end,
                }
            )
        buf = []
        w_start_sec = None
        w_end_sec = None

    for i in range(n):
        ch = str(chars[i]) if chars[i] is not None else ""
        if not ch or ch.isspace():
            _flush(i)
            continue
        st = _safe_sec(starts[i])
        en = _safe_sec(ends[i])
        if st is None or en is None:
            continue
        if not buf:
            c_start = i
            w_start_sec = st
        buf.append(ch)
        w_end_sec = max(st, en)
    _flush(n)
    return words


def _mp3_bytes_to_wav16k(mp3_bytes: bytes, out_path: Path) -> tuple[bool, str]:
    tmp_path = out_path.with_suffix(".tmp.wav")
    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "mp3",
                "-i",
                "pipe:0",
                "-ar",
                "16000",
                "-ac",
                "1",
                "-sample_fmt",
                "s16",
                str(tmp_path),
            ],
            input=mp3_bytes,
            capture_output=True,
            timeout=25,
        )
        if proc.returncode != 0 or not tmp_path.exists():
            err = (proc.stderr or b"").decode("utf-8", errors="ignore").strip()
            return False, f"ffmpeg 转码 WAV 失败：{err[:160]}"
        tmp_path.replace(out_path)
        return True, ""
    except FileNotFoundError:
        return False, "系统未找到 ffmpeg，无法将 ElevenLabs 音频转为 16kHz WAV。"
    except Exception as exc:
        return False, f"音频转码异常：{exc}"
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except Exception:
                pass


def synthesize_speech(
    *,
    text: str,
    api_key: str,
    output_dir: Path,
    voice_id: str = DEFAULT_VOICE_ID,
    model_id: str = DEFAULT_MODEL_ID,
    rate: float = 1.0,
) -> dict[str, Any]:
    """
    Synthesize natural General American speech using ElevenLabs `/with-timestamps`,
    converting to 16kHz 16-bit mono PCM WAV + companion `.words.json` with deterministic disk caching.
    """
    key = (api_key or "").strip()
    if not key:
        return {
            "ok": False,
            "code": "TTS_UNCONFIGURED",
            "retryable": False,
            "message": "未配置 ElevenLabs API Key，请前往「插件设置」填写。",
        }

    clean = " ".join((text or "").strip().split())
    if not clean:
        return {
            "ok": False,
            "code": "INVALID_TEXT",
            "retryable": False,
            "message": "待合成的英文文本不能为空。",
        }
    if len(clean) > MAX_PASSAGE_CHARS:
        return {
            "ok": False,
            "code": "TEXT_TOO_LONG",
            "retryable": False,
            "message": f"ElevenLabs 单次合成上限为 {MAX_PASSAGE_CHARS} 字符（当前 {len(clean)} 字符）。",
        }

    vid = (voice_id or DEFAULT_VOICE_ID).strip()
    mid = (model_id or DEFAULT_MODEL_ID).strip()
    if mid not in ALLOWED_MODELS:
        mid = DEFAULT_MODEL_ID

    try:
        safe_rate = round(float(rate), 2)
    except (TypeError, ValueError):
        safe_rate = 1.0
    safe_rate = max(0.75, min(1.2, safe_rate))

    cache_src = f"{CACHE_VERSION}|{vid}|{mid}|{safe_rate:.2f}|{clean}".encode("utf-8")
    digest = hashlib.sha256(cache_src).hexdigest()[:16]
    filename = f"tts_el_{digest}.wav"
    output_dir.mkdir(parents=True, exist_ok=True)
    out_path = output_dir / filename
    words_path = output_dir / f"{filename}.words.json"

    if out_path.exists():
        valid, dur = _is_valid_wav16k(out_path)
        if valid:
            cached_words: list[dict[str, Any]] = []
            if words_path.exists():
                try:
                    cached_words = json.loads(words_path.read_text(encoding="utf-8"))
                except Exception:
                    cached_words = []
            return {
                "ok": True,
                "provider": "elevenlabs",
                "filename": filename,
                "path": str(out_path),
                "voice": vid,
                "model_id": mid,
                "rate": safe_rate,
                "duration_sec": dur,
                "cached": True,
                "text": clean,
                "word_timings": cached_words,
            }
        try:
            out_path.unlink()
        except Exception:
            pass

    url = f"https://api.elevenlabs.io/v1/text-to-speech/{vid}/with-timestamps"
    headers = {
        "xi-api-key": key,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    payload = {
        "text": clean,
        "model_id": mid,
        "voice_settings": {
            "stability": 0.48,
            "similarity_boost": 0.78,
            "style": 0.15,
            "use_speaker_boost": True,
            "speed": safe_rate,
        },
    }

    try:
        with httpx.Client(timeout=35.0) as client:
            resp = client.post(
                url,
                params={"output_format": "mp3_44100_128"},
                headers=headers,
                json=payload,
            )
    except httpx.TimeoutException:
        return {
            "ok": False,
            "code": "TTS_TIMEOUT",
            "retryable": True,
            "message": "ElevenLabs 语音合成超时，请稍后重试。",
        }
    except Exception as exc:
        return {
            "ok": False,
            "code": "TTS_UNAVAILABLE",
            "retryable": True,
            "message": f"ElevenLabs 请求失败：{exc}",
        }

    if resp.status_code in (401, 403):
        return {
            "ok": False,
            "code": "TTS_AUTH_ERROR",
            "retryable": False,
            "message": "ElevenLabs API Key 无效或额度不足，请检查设置。",
        }
    if resp.status_code == 404:
        return {
            "ok": False,
            "code": "INVALID_VOICE",
            "retryable": False,
            "message": f"未找到指定的 ElevenLabs Voice ID（{vid}），请核对音色 ID。",
        }
    if resp.status_code >= 400:
        detail = ""
        try:
            j = resp.json()
            d = j.get("detail")
            if isinstance(d, dict):
                detail = str(d.get("message") or d.get("status") or "")
            elif d:
                detail = str(d)
        except Exception:
            detail = (resp.text or "")[:160]
        return {
            "ok": False,
            "code": "TTS_UNAVAILABLE",
            "retryable": resp.status_code >= 500 or resp.status_code == 429,
            "message": f"ElevenLabs 合成失败（HTTP {resp.status_code}）{('：' + detail) if detail else ''}",
        }

    try:
        data = resp.json()
        audio_b64 = data.get("audio_base64") or ""
        mp3_bytes = base64.b64decode(audio_b64)
        if not mp3_bytes or len(mp3_bytes) < 256:
            raise ValueError("音频数据为空")
    except Exception as exc:
        return {
            "ok": False,
            "code": "TTS_INVALID_AUDIO",
            "retryable": True,
            "message": f"ElevenLabs 返回音频解析失败：{exc}",
        }

    # Transcode into temporary WAV first, parse & validate timestamps, then publish pair atomically!
    tmp_wav = out_path.with_suffix(".staging.wav")
    tmp_words = out_path.with_suffix(".staging.words.json")
    ok_wav, wav_err = _mp3_bytes_to_wav16k(mp3_bytes, tmp_wav)
    if not ok_wav:
        return {
            "ok": False,
            "code": "TTS_CONVERT_ERROR",
            "retryable": False,
            "message": wav_err,
        }

    valid, dur = _is_valid_wav16k(tmp_wav)
    if not valid:
        tmp_wav.unlink(missing_ok=True)
        return {
            "ok": False,
            "code": "TTS_INVALID_AUDIO",
            "retryable": True,
            "message": "ElevenLabs 转换后的 WAV 音频校验失败，请重试。",
        }

    # Prefer `alignment` (maps directly to original display text) with fallback to `normalized_alignment`
    word_timings = alignment_to_word_timings(
        data.get("alignment") or data.get("normalized_alignment"),
        duration_sec=dur,
    )
    try:
        tmp_words.write_text(json.dumps(word_timings, ensure_ascii=False), encoding="utf-8")
        tmp_words.replace(words_path)
        tmp_wav.replace(out_path)
    except Exception:
        tmp_wav.unlink(missing_ok=True)
        tmp_words.unlink(missing_ok=True)
        return {
            "ok": False,
            "code": "TTS_IO_ERROR",
            "retryable": True,
            "message": "保存 ElevenLabs 音频缓存失败，请重试。",
        }

    return {
        "ok": True,
        "provider": "elevenlabs",
        "filename": filename,
        "path": str(out_path),
        "voice": vid,
        "model_id": mid,
        "rate": safe_rate,
        "duration_sec": dur,
        "cached": False,
        "text": clean,
        "word_timings": word_timings,
    }
