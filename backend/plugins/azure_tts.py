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
