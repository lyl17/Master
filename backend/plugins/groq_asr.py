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
        with wav_path.open("rb") as f:
            files = {"file": (wav_path.name, f, "audio/wav")}
            data = {
                "model": model or "whisper-large-v3-turbo",
                "language": language,
                "response_format": "json",
            }
            resp = httpx.post(
                GROQ_TRANSCRIBE_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                files=files,
                data=data,
                timeout=30.0,
            )

        if resp.status_code != 200:
            err_msg = resp.text[:240]
            return {"ok": False, "message": f"Groq 转写失败（HTTP {resp.status_code}）：{err_msg}"}

        payload = resp.json()
        text = (payload.get("text") or "").strip()
        if not text:
            return {"ok": False, "message": "Groq 未识别到有效英文内容。"}

        return {"ok": True, "text": text, "model": model or "whisper-large-v3-turbo"}
    except Exception as exc:
        return {"ok": False, "message": f"调用 Groq Whisper API 失败：{exc}"}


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
