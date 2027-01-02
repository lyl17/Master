from __future__ import annotations

import base64
import hashlib
import io
import wave
from pathlib import Path
from typing import Any

DEFAULT_MODEL = "gemini-3.8-flash-lite-tts"
DEFAULT_VOICE = "Schedar"
MAX_CHARS = 1500

CONVERSATIONAL_STYLE_PROMPT = (
    "Speak as a warm, relaxed native American English speaker chatting naturally with a friend. "
    "Keep the flow smooth and continuous with natural linking, clean pronunciation, and everyday conversational rhythm. "
    "Avoid stiff reading, choppy pauses, or dramatic acting."
)

VOICES: list[dict[str, str]] = [
    {"id": "Schedar", "label": "Schedar（清晰沉稳自然美音 · 默认）"},
    {"id": "Kore", "label": "Kore（自然知性女声）"},
    {"id": "Puck", "label": "Puck（轻快自然男声）"},
    {"id": "Fenrir", "label": "Fenrir（低沉磁性男声）"},
    {"id": "Aoede", "label": "Aoede（温和柔和女声）"},
    {"id": "Zephyr", "label": "Zephyr（清亮明快女声）"},
    {"id": "Leda", "label": "Leda（松弛日常女声）"},
    {"id": "Orus", "label": "Orus（稳重叙事男声）"},
]


def _pcm24k_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1, sampwidth: int = 2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sampwidth)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _wav_duration(wav_bytes: bytes) -> float:
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate() or 24000
        return round(frames / float(rate), 3)


def synthesize_speech(
    *,
    text: str,
    api_key: str,
    output_dir: Path,
    voice: str = DEFAULT_VOICE,
    model_id: str = DEFAULT_MODEL,
    style_prompt: str = CONVERSATIONAL_STYLE_PROMPT,
    max_chars: int = MAX_CHARS,
) -> dict[str, Any]:
    """
    Synthesize natural, fluid General American English speech using official Google Gemini 3.8 TTS
    (`v1beta` SpeechMetadata contract so the delivery style prompt is NEVER spoken aloud).
    Caches deterministically by SHA-256 of (model, voice, style, text).
    """
    key = (api_key or "").strip()
    if not key:
        return {
            "ok": False,
            "code": "TTS_UNCONFIGURED",
            "retryable": False,
            "message": "尚未配置 Gemini API Key，无法使用 Gemini 3.8 TTS。",
        }

    clean_text = " ".join((text or "").strip().split())
    if not clean_text:
        return {"ok": False, "code": "EMPTY_TEXT", "retryable": False, "message": "待合成文本为空。"}
    if len(clean_text) > max_chars:
        return {
            "ok": False,
            "code": "TEXT_TOO_LONG",
            "retryable": False,
            "message": f"文本过长（{len(clean_text)} 字符），请控制在 {max_chars} 字符以内。",
        }

    chosen_model = (model_id or DEFAULT_MODEL).strip() or DEFAULT_MODEL
    chosen_voice = (voice or DEFAULT_VOICE).strip() or DEFAULT_VOICE
    chosen_style = (style_prompt or CONVERSATIONAL_STYLE_PROMPT).strip()

    digest = hashlib.sha256(
        f"v2_gem_tts|{chosen_model}|{chosen_voice}|{chosen_style}|{clean_text}".encode("utf-8")
    ).hexdigest()[:18]
    output_dir.mkdir(parents=True, exist_ok=True)
    filename = f"tts_gem_{digest}.wav"
    out_path = output_dir / filename

    if out_path.exists() and out_path.stat().st_size > 44:
        try:
            dur = _wav_duration(out_path.read_bytes())
            return {
                "ok": True,
                "provider": "gemini_tts",
                "model_id": chosen_model,
                "voice": chosen_voice,
                "filename": filename,
                "path": str(out_path),
                "duration_sec": dur,
                "rate": 1.0,
                "cached": True,
                "word_timings": [],
            }
        except Exception:
            pass

    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=key, http_options={"api_version": "v1beta"})
        part = types.Part(
            text=clean_text,
            speech_metadata=types.SpeechMetadata(style=chosen_style),
        )
        resp = client.models.generate_content(
            model=chosen_model,
            contents=types.Content(role="user", parts=[part]),
            config=types.GenerateContentConfig(
                response_modalities=["AUDIO"],
                speech_config=types.SpeechConfig(
                    voice_config=types.VoiceConfig(
                        prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=chosen_voice)
                    )
                ),
            ),
        )

        audio_bytes: bytes | None = None
        audio_mime = ""
        for cand in getattr(resp, "candidates", None) or []:
            content = getattr(cand, "content", None)
            for p in getattr(content, "parts", None) or []:
                inline = getattr(p, "inline_data", None)
                if inline and getattr(inline, "data", None):
                    raw = inline.data
                    audio_bytes = base64.b64decode(raw) if isinstance(raw, str) else bytes(raw)
                    audio_mime = str(getattr(inline, "mime_type", "") or "").lower()
                    break
            if audio_bytes:
                break

        if not audio_bytes:
            return {
                "ok": False,
                "code": "TTS_EMPTY_AUDIO",
                "retryable": True,
                "message": f"Gemini TTS（{chosen_model}）未返回音频数据。",
            }

        if audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
            wav_bytes = audio_bytes
        else:
            sr = 24000
            if "rate=" in audio_mime:
                try:
                    sr = int(audio_mime.split("rate=", 1)[1].split(";", 1)[0].strip())
                except Exception:
                    sr = 24000
            wav_bytes = _pcm24k_to_wav_bytes(audio_bytes, sample_rate=sr)

        tmp_path = out_path.with_suffix(".tmp.wav")
        tmp_path.write_bytes(wav_bytes)
        tmp_path.replace(out_path)
        dur = _wav_duration(wav_bytes)
        return {
            "ok": True,
            "provider": "gemini_tts",
            "model_id": chosen_model,
            "voice": chosen_voice,
            "filename": filename,
            "path": str(out_path),
            "duration_sec": dur,
            "rate": 1.0,
            "cached": False,
            "word_timings": [],
        }
    except Exception as exc:
        err_s = str(exc)
        retryable = "429" in err_s or "RESOURCE_EXHAUSTED" in err_s or "timeout" in err_s.lower()
        return {
            "ok": False,
            "code": "TTS_RATE_LIMITED" if "429" in err_s or "RESOURCE_EXHAUSTED" in err_s else "TTS_UNAVAILABLE",
            "retryable": retryable,
            "message": f"Gemini 3.8 TTS 合成失败：{err_s[:220]}",
        }
