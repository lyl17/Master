from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models"


def transcribe_audio(
    wav_path: Path,
    api_key: str,
    model: str = "whisper-large-v3-turbo",
    language: str = "en",
) -> dict[str, Any]:
    """
    Transcribe an audio file using Groq's OpenAI-compatible Whisper API.
    """
    if not api_key:
        return {"ok": False, "message": "未配置 Groq API Key，请前往「插件设置」填写。"}
    if not wav_path.exists():
        return {"ok": False, "message": "待转写的音频文件不存在。"}

    try:
        mime = "audio/mpeg" if wav_path.suffix.lower() == ".mp3" else "audio/wav"
        with wav_path.open("rb") as f:
            # httpx requires repeated multipart fields as a dict with list value (not list of tuples)
            files = {"file": (wav_path.name, f, mime)}
            data = {
                "model": model or "whisper-large-v3-turbo",
                "language": language,
                "response_format": "verbose_json",
                "timestamp_granularities[]": ["word", "segment"],
            }
            resp = httpx.post(
                GROQ_TRANSCRIBE_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                files=files,
                data=data,
                timeout=45.0,
            )

        if resp.status_code != 200:
            err_msg = resp.text[:240]
            return {"ok": False, "message": f"Groq 转写失败（HTTP {resp.status_code}）：{err_msg}"}

        payload = resp.json()
        text = (payload.get("text") or "").strip()
        if not text:
            return {"ok": False, "message": "Groq 未识别到有效英文内容。"}

        words = []
        for w in (payload.get("words") or []):
            w_text = (w.get("word") or "").strip()
            if not w_text:
                continue
            words.append(
                {
                    "word": w_text,
                    "start": round(float(w.get("start", 0.0)), 2),
                    "end": round(float(w.get("end", 0.0)), 2),
                }
            )

        segments = []
        for s in (payload.get("segments") or []):
            s_text = (s.get("text") or "").strip()
            if not s_text:
                continue
            segments.append(
                {
                    "text": s_text,
                    "start": round(float(s.get("start", 0.0)), 2),
                    "end": round(float(s.get("end", 0.0)), 2),
                }
            )

        return {
            "ok": True,
            "text": text,
            "model": model or "whisper-large-v3-turbo",
            "words": words,
            "segments": segments,
            "raw_payload": payload,
        }
    except Exception as exc:
        return {"ok": False, "message": f"调用 Groq Whisper API 失败：{exc}"}


def transcribe_conversation_audio(
    wav_path: Path,
    api_key: str,
    model: str = "whisper-large-v3-turbo",
    language_mode: str = "auto",
) -> dict[str, Any]:
    """
    V2 conversation ASR adapter:
    - Does NOT force language="en" when language_mode is "auto"/"mixed" so Chinese help requests
      (e.g. "那个瓶颈怎么说") are preserved instead of hallucinated into garbled English.
    - Never polishes grammar; returns raw transcript + uncertain_spans for user verification.
    """
    import re

    if not api_key:
        return {
            "ok": False,
            "code": "ASR_UNCONFIGURED",
            "retryable": False,
            "message": "未配置 Groq API Key，请前往「插件设置」填写或改为打字输入。",
        }
    if not wav_path.exists():
        return {
            "ok": False,
            "code": "AUDIO_NOT_FOUND",
            "retryable": False,
            "message": "待转写的录音文件不存在。",
        }

    try:
        mime = "audio/mpeg" if wav_path.suffix.lower() == ".mp3" else "audio/wav"
        with wav_path.open("rb") as f:
            files = {"file": (wav_path.name, f, mime)}
            data: dict[str, Any] = {
                "model": model or "whisper-large-v3-turbo",
                "response_format": "verbose_json",
                "timestamp_granularities[]": ["word", "segment"],
                "temperature": "0",
            }
            if language_mode == "en":
                data["language"] = "en"
            elif language_mode == "zh":
                data["language"] = "zh"
            else:
                # Multilingual prompt hint encourages faithful code-switching without rewriting
                data["prompt"] = "English conversation with occasional Chinese words or questions like 那个怎么说."

            resp = httpx.post(
                GROQ_TRANSCRIBE_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                files=files,
                data=data,
                timeout=45.0,
            )

        if resp.status_code != 200:
            return {
                "ok": False,
                "code": "ASR_FAILED",
                "retryable": resp.status_code >= 500 or resp.status_code == 429,
                "message": f"语音识别失败（HTTP {resp.status_code}）：{resp.text[:200]}",
            }

        payload = resp.json()
        raw_text = (payload.get("text") or "").strip()
        if not raw_text:
            return {
                "ok": True,
                "raw": "",
                "model": model or "whisper-large-v3-turbo",
                "uncertain_spans": [],
                "has_chinese": False,
                "status": "empty",
                "words": [],
                "segments": [],
            }

        uncertain_spans: list[dict[str, Any]] = []
        segments: list[dict[str, Any]] = []
        for seg in (payload.get("segments") or []):
            s_text = (seg.get("text") or "").strip()
            if not s_text:
                continue
            avg_lp = seg.get("avg_logprob")
            no_sp = seg.get("no_speech_prob")
            seg_item = {
                "text": s_text,
                "start": round(float(seg.get("start", 0.0)), 2),
                "end": round(float(seg.get("end", 0.0)), 2),
            }
            segments.append(seg_item)
            if (avg_lp is not None and float(avg_lp) < -0.75) or (no_sp is not None and float(no_sp) > 0.55):
                uncertain_spans.append(
                    {
                        "text": s_text,
                        "start": seg_item["start"],
                        "end": seg_item["end"],
                        "reason": "low_confidence",
                    }
                )

        words = [
            {
                "word": (w.get("word") or "").strip(),
                "start": round(float(w.get("start", 0.0)), 2),
                "end": round(float(w.get("end", 0.0)), 2),
            }
            for w in (payload.get("words") or [])
            if (w.get("word") or "").strip()
        ]

        has_chinese = bool(re.search(r"[\u4e00-\u9fff]", raw_text))
        status = "uncertain" if (uncertain_spans or has_chinese) else "ok"
        return {
            "ok": True,
            "raw": raw_text,
            "model": model or "whisper-large-v3-turbo",
            "uncertain_spans": uncertain_spans,
            "has_chinese": has_chinese,
            "status": status,
            "words": words,
            "segments": segments,
        }
    except httpx.TimeoutException:
        return {
            "ok": False,
            "code": "ASR_TIMEOUT",
            "retryable": True,
            "message": "语音识别超时，录音已保留，可重试或改打字。",
        }
    except Exception as exc:
        return {
            "ok": False,
            "code": "ASR_FAILED",
            "retryable": True,
            "message": f"调用 Groq Whisper 识别失败：{exc}",
        }


def test_groq_connection(api_key: str) -> dict[str, Any]:
    """Verify Groq API key cheaply via GET /models."""
    if not api_key:
        return {"ok": False, "message": "请先填写 Groq API Key。"}
    try:
        resp = httpx.get(
            GROQ_MODELS_URL,
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=10.0,
        )
        if resp.status_code == 200:
            return {"ok": True, "message": "Groq API Key 验证成功，已解锁高速免费英文转写。"}
        return {"ok": False, "message": f"鉴权失败（HTTP {resp.status_code}）：请检查 Groq API Key。"}
    except Exception as exc:
        return {"ok": False, "message": f"连接 Groq 失败：{exc}"}
