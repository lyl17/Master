from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

import httpx

DEFAULT_VOICE = "en-US-AriaNeural"
ALLOWED_VOICES = {
    "en-US-AriaNeural",
    "en-US-JennyNeural",
    "en-US-GuyNeural",
    "en-US-AndrewNeural",
}

SENTENCE_VOICES = {
    "en-US-AriaNeural",
    "en-US-JennyNeural",
    "en-US-GuyNeural",
    "en-US-AndrewNeural",
    "en-US-AvaNeural",
    "en-US-AndrewMultilingualNeural",
    "en-US-AvaMultilingualNeural",
}

MAX_SENTENCE_CHARS = 300
TTS_SENTENCE_VERSION = "v2"


def _is_valid_wav16k(path: Path) -> tuple[bool, float]:
    import wave

    try:
        with wave.open(str(path), "rb") as wf:
            frames = wf.getnframes()
            sr = wf.getframerate()
            ch = wf.getnchannels()
            sw = wf.getsampwidth()
            comp = wf.getcomptype()
            # F09 fix: strictly verify 16kHz, mono, 16-bit uncompressed PCM with readable frames!
            if sr != 16000 or ch != 1 or sw != 2 or comp != "NONE" or frames <= 0:
                return False, 0.0
            sample = wf.readframes(min(frames, 160))
            if not sample:
                return False, 0.0
            dur = round(frames / float(sr), 3)
            return dur >= 0.15, dur
    except Exception:
        return False, 0.0


def synthesize_sentence(
    text: str,
    speech_key: str,
    speech_region: str,
    output_dir: Path,
    voice: str = DEFAULT_VOICE,
    rate: float = 1.0,
    max_chars: int = MAX_SENTENCE_CHARS,
) -> dict[str, Any]:
    """
    Synthesize a complete General American English sentence (up to 300 chars, NO truncation,
    NO silent voice fallback) directly to 16kHz 16-bit mono PCM WAV with deterministic cache.
    """
    if not speech_key or not speech_region:
        return {
            "ok": False,
            "code": "TTS_UNCONFIGURED",
            "retryable": False,
            "message": "未配置 Azure Speech Key / Region，请前往「插件设置」填写。",
        }

    clean = " ".join((text or "").strip().split())
    if not clean:
        return {
            "ok": False,
            "code": "INVALID_TEXT",
            "retryable": False,
            "message": "待合成的英文句子不能为空。",
        }
    if len(clean) > max_chars:
        return {
            "ok": False,
            "code": "TEXT_TOO_LONG",
            "retryable": False,
            "message": f"单句合成上限为 {max_chars} 字符（当前 {len(clean)} 字符），请先分句后再合成。",
        }

    req_voice = (voice or DEFAULT_VOICE).strip()
    if req_voice not in SENTENCE_VOICES:
        return {
            "ok": False,
            "code": "INVALID_VOICE",
            "retryable": False,
            "message": f"不支持的音色：{req_voice}。请选择已验证的美语音色。",
        }

    try:
        safe_rate = round(float(rate), 2)
    except (TypeError, ValueError):
        safe_rate = 1.0
    if safe_rate < 0.75 or safe_rate > 1.25:
        return {
            "ok": False,
            "code": "INVALID_RATE",
            "retryable": False,
            "message": "语速范围须在 0.75 至 1.25 之间。",
        }

    # Cache key preserves exact casing, punctuation, voice, rate, format, and version
    cache_src = f"{TTS_SENTENCE_VERSION}|en-US|{req_voice}|{safe_rate:.2f}|riff-16khz-16bit-mono-pcm|{clean}".encode("utf-8")
    digest = hashlib.sha256(cache_src).hexdigest()[:16]
    filename = f"tts_sent_{digest}.wav"
    output_dir.mkdir(parents=True, exist_ok=True)
    out_path = output_dir / filename

    if out_path.exists():
        valid, dur = _is_valid_wav16k(out_path)
        if valid:
            return {
                "ok": True,
                "filename": filename,
                "path": str(out_path),
                "cached": True,
                "voice": req_voice,
                "rate": safe_rate,
                "duration_sec": dur,
                "format": "wav",
            }
        out_path.unlink(missing_ok=True)

    pct = int(round((safe_rate - 1.0) * 100))
    rate_attr = f"{pct:+d}%" if pct != 0 else "0%"
    ssml = (
        '<speak version="1.0" xml:lang="en-US">'
        f'<voice name="{req_voice}">'
        f'<prosody rate="{rate_attr}">{escape(clean)}</prosody>'
        "</voice>"
        "</speak>"
    )

    url = f"https://{speech_region.strip()}.tts.speech.microsoft.com/cognitiveservices/v1"
    headers = {
        "Ocp-Apim-Subscription-Key": speech_key.strip(),
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "riff-16khz-16bit-mono-pcm",
        "User-Agent": "EnglishMimicStudio/2.0",
    }

    import uuid as _uuid

    tmp_path = output_dir / f".{filename}.{_uuid.uuid4().hex[:8]}.tmp"
    try:
        resp = httpx.post(url, headers=headers, content=ssml.encode("utf-8"), timeout=20.0)
        if resp.status_code != 200:
            return {
                "ok": False,
                "code": "TTS_UNAVAILABLE",
                "retryable": resp.status_code >= 500 or resp.status_code == 429,
                "message": f"Azure TTS 合成失败（HTTP {resp.status_code}），请稍后重试或检查密钥配置。",
            }
        audio_bytes = resp.content
        if len(audio_bytes) < 512:
            return {
                "ok": False,
                "code": "TTS_INVALID_AUDIO",
                "retryable": True,
                "message": "Azure TTS 返回的音频数据过短。",
            }

        tmp_path.write_bytes(audio_bytes)
        valid, dur = _is_valid_wav16k(tmp_path)
        if not valid:
            tmp_path.unlink(missing_ok=True)
            return {
                "ok": False,
                "code": "TTS_INVALID_AUDIO",
                "retryable": True,
                "message": "合成结果不是有效的 16kHz WAV 音频，请重试。",
            }
        tmp_path.replace(out_path)
        return {
            "ok": True,
            "filename": filename,
            "path": str(out_path),
            "cached": False,
            "voice": req_voice,
            "rate": safe_rate,
            "duration_sec": dur,
            "format": "wav",
        }
    except httpx.TimeoutException:
        tmp_path.unlink(missing_ok=True)
        return {
            "ok": False,
            "code": "TTS_TIMEOUT",
            "retryable": True,
            "message": "Azure TTS 合成超时，请重试。",
        }
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        return {
            "ok": False,
            "code": "TTS_UNAVAILABLE",
            "retryable": True,
            "message": f"Azure TTS 调用失败：{exc}",
        }


def _clean_phrase(text: str) -> str:
    return " ".join((text or "").strip().split())[:60]


def synthesize_minimal_pair(
    a: str,
    b: str | None,
    speech_key: str,
    speech_region: str,
    output_dir: Path,
    voice: str = DEFAULT_VOICE,
    break_ms: int = 380,
) -> dict[str, Any]:
    """
    Synthesize a single word or minimal pair (a — pause — b) using Azure Speech
    REST TTS (reuses existing Azure Speech F0 key, 500k chars/mo free).
    Caches MP3 files deterministically by hash so repeated plays cost 0ms & 0 quota.
    """
    if not speech_key or not speech_region:
        return {"ok": False, "message": "未配置 Azure Speech Key / Region，请前往设置页填写。"}

    pa = _clean_phrase(a)
    pb = _clean_phrase(b or "")
    if not pa:
        return {"ok": False, "message": "请提供至少一个英文单词或短语。"}

    safe_voice = voice if voice in ALLOWED_VOICES else DEFAULT_VOICE
    safe_break = max(150, min(900, int(break_ms)))

    digest_src = f"{safe_voice}|{safe_break}|{pa.lower()}|{pb.lower()}".encode("utf-8")
    digest = hashlib.sha1(digest_src).hexdigest()[:12]
    filename = f"tts_{digest}.mp3"
    output_dir.mkdir(parents=True, exist_ok=True)
    out_path = output_dir / filename

    if out_path.exists() and out_path.stat().st_size > 200:
        return {"ok": True, "filename": filename, "cached": True, "voice": safe_voice}

    if pb:
        inner = (
            f"{escape(pa)}"
            f'<break time="{safe_break}ms"/>'
            f"{escape(pb)}"
        )
    else:
        inner = escape(pa)

    ssml = (
        '<speak version="1.0" xml:lang="en-US">'
        f'<voice name="{safe_voice}">'
        f'<prosody rate="-8%">{inner}</prosody>'
        "</voice>"
        "</speak>"
    )

    url = f"https://{speech_region.strip()}.tts.speech.microsoft.com/cognitiveservices/v1"
    headers = {
        "Ocp-Apim-Subscription-Key": speech_key.strip(),
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-16khz-64kbitrate-mono-mp3",
        "User-Agent": "EnglishMimicStudio/1.2",
    }

    try:
        resp = httpx.post(url, headers=headers, content=ssml.encode("utf-8"), timeout=15.0)
        if resp.status_code != 200:
            return {
                "ok": False,
                "message": f"Azure TTS 返回 HTTP {resp.status_code}：{(resp.text or '')[:160]}",
            }
        audio_bytes = resp.content
        if len(audio_bytes) < 200:
            return {"ok": False, "message": "Azure TTS 返回的音频数据过短。"}

        tmp_path = output_dir / f".{filename}.tmp"
        tmp_path.write_bytes(audio_bytes)
        tmp_path.replace(out_path)
        return {"ok": True, "filename": filename, "cached": False, "voice": safe_voice}
    except Exception as exc:
        return {"ok": False, "message": f"Azure TTS 调用失败：{exc}"}
