from __future__ import annotations

import base64
import io
import os
import wave
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any
from xml.sax.saxutils import escape

import httpx

DEFAULT_NARRATION_STYLE = (
    "Read the supplied English text exactly as written. Use a clear, warm, natural audiobook voice "
    "for an adult English learner. Speak at a calm but not slow pace, with clean pronunciation, "
    "natural sentence stress, and short pauses between paragraphs. Avoid dramatic acting, "
    "exaggerated emotion, and a sales-like tone. Keep the same voice and delivery throughout the book."
)

# Default to Flash-Lite TTS ($12/1M audio tokens, 33% cheaper than Flash TTS while keeping audiobook stability)
DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts"
DEFAULT_GEMINI_TTS_VOICE = "Schedar"

GEMINI_TTS_MODELS: list[dict[str, str]] = [
    {"id": "gemini-3.8-flash-lite-tts", "label": "gemini-3.8-flash-lite-tts（省钱推荐 · 约 $1.22/万词）"},
    {"id": "gemini-3.8-flash-tts", "label": "gemini-3.8-flash-tts（旗舰质感 · 约 $1.83/万词）"},
]

# Curated subset of the 30 official Gemini TTS prebuilt voices suited for calm audiobook narration
GEMINI_AUDIOBOOK_VOICES: list[dict[str, str]] = [
    {"id": "Schedar", "label": "Schedar（平稳克制 · 默认推荐）", "tone": "Even, composed"},
    {"id": "Kore", "label": "Kore（沉稳清晰 · 均衡自然）", "tone": "Firm, clear, balanced"},
    {"id": "Charon", "label": "Charon（温和知性 · 纪录片感）", "tone": "Informative, calm"},
    {"id": "Aoede", "label": "Aoede（柔和自然 · 舒缓耐听）", "tone": "Breezy, warm"},
    {"id": "Sulafat", "label": "Sulafat（温暖娓娓道来）", "tone": "Warm, steady"},
    {"id": "Enceladus", "label": "Enceladus（轻柔松弛 · 晚间听读）", "tone": "Breathy, relaxed"},
    {"id": "Vindemiatrix", "label": "Vindemiatrix（温和优雅 · 节奏平缓）", "tone": "Gentle, articulate"},
    {"id": "Fenrir", "label": "Fenrir（饱满有力 · 朗读感强）", "tone": "Rich, engaging"},
    {"id": "Puck", "label": "Puck（明快自然 · 现代口语感）", "tone": "Upbeat, crisp"},
    {"id": "Gacrux", "label": "Gacrux（成熟稳重 · 深度评论感）", "tone": "Mature, measured"},
    {"id": "Zephyr", "label": "Zephyr（清亮利落 · 发音干脆）", "tone": "Bright, clear"},
    {"id": "Orus", "label": "Orus（厚实沉着 · 男声旁白）", "tone": "Firm, grounded"},
]

DEFAULT_AZURE_TTS_MODEL = "azure-neural-tts"
DEFAULT_AZURE_TTS_VOICE = "en-US-AndrewMultilingualNeural"

AZURE_TTS_MODELS: list[dict[str, str]] = [
    {"id": "azure-neural-tts", "label": "Azure Neural TTS（F0 每月免费 50 万字符 ≈ 8.3 万词）"},
]

AZURE_AUDIOBOOK_VOICES: list[dict[str, str]] = [
    {"id": "en-US-AndrewMultilingualNeural", "label": "Andrew Multilingual（温暖自然美音男声 · 推荐）", "tone": "Warm, audiobook"},
    {"id": "en-US-AvaMultilingualNeural", "label": "Ava Multilingual（柔和清晰美音女声 · 推荐）", "tone": "Expressive, clear"},
    {"id": "en-US-AriaNeural", "label": "Aria（标准美音女声 · 清晰干脆）", "tone": "Clear, neutral"},
    {"id": "en-US-AndrewNeural", "label": "Andrew（平稳知性男声）", "tone": "Calm, steady"},
    {"id": "en-US-JennyNeural", "label": "Jenny（亲切日常女声）", "tone": "Friendly, conversational"},
    {"id": "en-US-GuyNeural", "label": "Guy（新闻播报男声）", "tone": "Broadcast, crisp"},
]


class TTSProviderError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        code: str = "TTS_ERROR",
        retryable: bool = False,
        setup_steps: list[str] | None = None,
        available_models: list[str] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.setup_steps = setup_steps or []
        self.available_models = available_models or []


@dataclass
class TTSResult:
    wav_bytes: bytes
    duration_sec: float
    sample_rate: int
    provider: str
    model: str
    voice: str


class TTSProvider(ABC):
    provider_name: str = "base"

    @abstractmethod
    def is_configured(self) -> bool:
        raise NotImplementedError

    @abstractmethod
    def default_model(self) -> str:
        raise NotImplementedError

    def default_voice(self) -> str:
        voices = self.list_voices()
        return voices[0]["id"] if voices else ""

    @abstractmethod
    def list_voices(self) -> list[dict[str, str]]:
        raise NotImplementedError

    @abstractmethod
    def check_model_access(self, model: str | None = None) -> dict[str, Any]:
        raise NotImplementedError

    @abstractmethod
    def synthesize_wav(
        self,
        text: str,
        *,
        voice: str,
        style_prompt: str,
        model: str | None = None,
    ) -> TTSResult:
        raise NotImplementedError


def pcm24k_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1, sampwidth: int = 2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sampwidth)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def wav_duration_and_rate(wav_bytes: bytes) -> tuple[float, int]:
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate() or 24000
        return round(frames / float(rate), 3), rate


def estimate_tts_cost(
    *,
    provider_name: str,
    model: str,
    remaining_words: int,
    remaining_chars: int,
) -> dict[str, Any]:
    """
    Estimate narration audio duration and USD cost BEFORE running synthesis.
    Assumes calm audiobook pace (~150 words/min) and 25 Gemini audio tokens/sec.
    """
    words = max(0, int(remaining_words))
    chars = max(0, int(remaining_chars))
    est_sec = (words / 150.0) * 60.0 if words > 0 else 0.0
    est_min = round(est_sec / 60.0, 2)
    prov = (provider_name or "gemini").strip().lower()
    low_model = (model or "").strip().lower()

    if prov == "azure":
        overage_usd = round((chars / 1_000_000.0) * 16.0, 4)
        return {
            "est_duration_min": est_min,
            "est_cost_usd": 0.0,
            "est_overage_usd": overage_usd,
            "est_cny": 0.0,
            "billing_note": (
                f"Azure Speech F0 免费层每月含 50 万字符（约 8.3 万词）免费额度，本次待合成 {chars:,} 字符；"
                f"若超出免费层，按标准价约 ${overage_usd:.3f}。"
            ),
        }

    # Gemini TTS pricing (2027-01 standard rates, 25 audio tokens/sec)
    audio_tokens = est_sec * 25.0
    text_tokens = words * 1.4
    if "lite" in low_model:
        audio_rate = 12.0
        text_rate = 0.50
        tier_label = "Flash-Lite ($12/1M audio tokens)"
    elif "2.5" in low_model:
        audio_rate = 10.0
        text_rate = 0.50
        tier_label = "2.5 Flash Preview ($10/1M audio tokens)"
    else:
        audio_rate = 18.0
        text_rate = 1.00
        tier_label = "Flash ($18/1M audio tokens)"

    est_usd = round((audio_tokens / 1_000_000.0) * audio_rate + (text_tokens / 1_000_000.0) * text_rate, 4)
    est_cny = round(est_usd * 7.2, 2)
    return {
        "est_duration_min": est_min,
        "est_cost_usd": est_usd,
        "est_overage_usd": est_usd,
        "est_cny": est_cny,
        "billing_note": f"按 {tier_label} 估算（约 150 词/分钟、25 audio tokens/秒）；已缓存段落自动跳过不重复计费。",
    }


def _is_retryable_error(exc: Exception) -> bool:
    low = str(exc).lower()
    return any(
        tok in low
        for tok in (
            "429",
            "rate limit",
            "resource_exhausted",
            "quota",
            "500",
            "502",
            "503",
            "504",
            "unavailable",
            "timeout",
            "timed out",
            "connection reset",
            "temporarily",
        )
    )


def _setup_steps_for_gemini(requested_model: str, available_tts_models: list[str] | None = None) -> list[str]:
    steps = [
        "1. 在项目根目录的 `.env` 文件（或本机终端环境变量）中设置 `GEMINI_API_KEY=...`（或前往本机「设置与隐私」保存，不要提交到 Git）。",
        f"2. 确认当前 Google AI Studio / Gemini API 项目已开通 `{requested_model}` 访问权限。",
        "3. 如果你的账号开通的是其他 Gemini TTS 模型，请显式选择或设置 `GEMINI_TTS_MODEL=<模型名>`；本工具不会静默替换模型。",
    ]
    if available_tts_models:
        steps.append(f"4. 当前 API Key 可见的 TTS 模型：{', '.join(available_tts_models)}")
    return steps


class GeminiTTSProvider(TTSProvider):
    """
    Google Gemini API TTS provider using the official google-genai SDK (`v1beta`, `response_modalities=["AUDIO"]`).
    Strictly puts verbatim text in `Part.text` and style in `Part.speech_metadata.style` so instructions are NEVER read aloud.
    """

    provider_name = "gemini"

    def _api_key(self) -> str:
        env_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
        if env_key:
            return env_key
        try:
            from backend.db import storage

            return (storage.get_all_settings().get("gemini_api_key") or "").strip()
        except Exception:
            return ""

    def is_configured(self) -> bool:
        return bool(self._api_key())

    def default_model(self) -> str:
        return (os.environ.get("GEMINI_TTS_MODEL") or DEFAULT_GEMINI_TTS_MODEL).strip() or DEFAULT_GEMINI_TTS_MODEL

    def default_voice(self) -> str:
        return (os.environ.get("GEMINI_TTS_VOICE") or DEFAULT_GEMINI_TTS_VOICE).strip() or DEFAULT_GEMINI_TTS_VOICE

    def list_voices(self) -> list[dict[str, str]]:
        return list(GEMINI_AUDIOBOOK_VOICES)

    def _make_client(self) -> Any:
        key = self._api_key()
        if not key:
            raise TTSProviderError(
                "未检测到本机环境变量 GEMINI_API_KEY（或本机设置中的 Gemini Key）。",
                code="GEMINI_API_KEY_MISSING",
                retryable=False,
                setup_steps=_setup_steps_for_gemini(self.default_model()),
            )
        from google import genai

        return genai.Client(api_key=key, http_options={"api_version": "v1beta"})

    def check_model_access(self, model: str | None = None) -> dict[str, Any]:
        target_model = (model or self.default_model()).strip()
        if not self.is_configured():
            return {
                "ok": False,
                "provider": self.provider_name,
                "model": target_model,
                "code": "GEMINI_API_KEY_MISSING",
                "message": "未检测到 GEMINI_API_KEY，无法访问 Gemini TTS。",
                "available_tts_models": [],
                "setup_steps": _setup_steps_for_gemini(target_model),
            }

        client = self._make_client()
        available_tts: list[str] = []
        try:
            for m in client.models.list():
                raw_name = str(getattr(m, "name", "") or "")
                short = raw_name.replace("models/", "").strip()
                if "tts" in short.lower():
                    available_tts.append(short)
        except Exception:
            pass

        try:
            info = client.models.get(model=target_model)
            resolved_name = str(getattr(info, "name", target_model) or target_model).replace("models/", "")
            return {
                "ok": True,
                "provider": self.provider_name,
                "model": resolved_name,
                "code": "OK",
                "message": f"已确认当前 GEMINI_API_KEY 拥有模型 {resolved_name} 的访问权限。",
                "available_tts_models": sorted(set(available_tts)),
                "setup_steps": [],
            }
        except Exception as exc:
            err_msg = str(exc)
            if self._api_key():
                err_msg = err_msg.replace(self._api_key(), "[REDACTED]")
            return {
                "ok": False,
                "provider": self.provider_name,
                "model": target_model,
                "code": "GEMINI_TTS_MODEL_UNAVAILABLE",
                "message": (
                    f"当前 GEMINI_API_KEY 无法访问指定 TTS 模型 `{target_model}`（不会静默更换模型）。"
                    f" 原因：{err_msg[:220]}"
                ),
                "available_tts_models": sorted(set(available_tts)),
                "setup_steps": _setup_steps_for_gemini(target_model, sorted(set(available_tts))),
            }

    def synthesize_wav(
        self,
        text: str,
        *,
        voice: str,
        style_prompt: str,
        model: str | None = None,
    ) -> TTSResult:
        from google.genai import types

        target_model = (model or self.default_model()).strip()
        target_voice = (voice or self.default_voice()).strip()
        clean_text = (text or "").strip()
        if not clean_text:
            raise TTSProviderError("朗读文本不能为空。", code="EMPTY_TEXT", retryable=False)

        client = self._make_client()
        style = (style_prompt or DEFAULT_NARRATION_STYLE).strip()

        structured_contents = [
            types.Content(
                role="user",
                parts=[
                    types.Part(
                        text=clean_text,
                        speech_metadata=types.SpeechMetadata(style=style),
                    )
                ],
            )
        ]

        cfg = types.GenerateContentConfig(
            response_modalities=["AUDIO"],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=target_voice)
                )
            ),
        )

        try:
            try:
                resp = client.models.generate_content(
                    model=target_model,
                    contents=structured_contents,
                    config=cfg,
                )
            except Exception as inner_exc:
                if "speech_metadata" in str(inner_exc).lower():
                    resp = client.models.generate_content(
                        model=target_model,
                        contents=clean_text,
                        config=cfg,
                    )
                else:
                    raise
        except Exception as exc:
            err_str = str(exc)
            if self._api_key():
                err_str = err_str.replace(self._api_key(), "[REDACTED]")
            low = err_str.lower()
            if any(tok in low for tok in ("404", "not found", "permission", "403", "unauthorized", "401")):
                raise TTSProviderError(
                    f"Gemini TTS 模型 `{target_model}` 不可访问或鉴权失败：{err_str[:220]}",
                    code="GEMINI_TTS_MODEL_UNAVAILABLE",
                    retryable=False,
                    setup_steps=_setup_steps_for_gemini(target_model),
                ) from exc
            raise TTSProviderError(
                f"Gemini TTS 合成请求失败：{err_str[:220]}",
                code="GEMINI_TTS_REQUEST_FAILED",
                retryable=_is_retryable_error(exc),
            ) from exc

        audio_raw: bytes = b""
        audio_mime = ""
        candidates = getattr(resp, "candidates", None) or []
        if candidates:
            content = getattr(candidates[0], "content", None)
            parts = getattr(content, "parts", None) or []
            for p in parts:
                inline = getattr(p, "inline_data", None)
                if inline and getattr(inline, "data", None):
                    raw_val = inline.data
                    audio_raw = base64.b64decode(raw_val) if isinstance(raw_val, str) else bytes(raw_val)
                    audio_mime = str(getattr(inline, "mime_type", "") or "").lower()
                    break

        if not audio_raw:
            raise TTSProviderError(
                "Gemini TTS 未返回音频数据，请稍后重试。",
                code="GEMINI_TTS_EMPTY_AUDIO",
                retryable=True,
            )

        if "wav" in audio_mime or audio_raw[:4] == b"RIFF":
            wav_bytes = audio_raw
        else:
            sample_rate = 24000
            if "rate=" in audio_mime:
                try:
                    rate_str = audio_mime.split("rate=", 1)[1].split(";", 1)[0].strip()
                    sample_rate = int(rate_str)
                except ValueError:
                    sample_rate = 24000
            wav_bytes = pcm24k_to_wav_bytes(audio_raw, sample_rate=sample_rate)

        dur, rate = wav_duration_and_rate(wav_bytes)
        return TTSResult(
            wav_bytes=wav_bytes,
            duration_sec=dur,
            sample_rate=rate,
            provider=self.provider_name,
            model=target_model,
            voice=target_voice,
        )


class AzureTTSProvider(TTSProvider):
    """
    Azure AI Speech Neural TTS provider (F0 Free Tier: 500,000 chars/month ≈ 83,000 English words free).
    Outputs lossless 24kHz 16-bit mono PCM WAV directly from Microsoft Cognitive Services REST API.
    """

    provider_name = "azure"

    def _creds(self) -> tuple[str, str]:
        env_key = (os.environ.get("AZURE_SPEECH_KEY") or "").strip()
        env_region = (os.environ.get("AZURE_SPEECH_REGION") or "").strip()
        if env_key and env_region:
            return env_key, env_region
        try:
            from backend.db import storage

            s = storage.get_all_settings()
            return (
                env_key or (s.get("azure_speech_key") or "").strip(),
                env_region or (s.get("azure_speech_region") or "").strip(),
            )
        except Exception:
            return env_key, env_region

    def is_configured(self) -> bool:
        k, r = self._creds()
        return bool(k and r)

    def default_model(self) -> str:
        return DEFAULT_AZURE_TTS_MODEL

    def default_voice(self) -> str:
        return DEFAULT_AZURE_TTS_VOICE

    def list_voices(self) -> list[dict[str, str]]:
        return list(AZURE_AUDIOBOOK_VOICES)

    def check_model_access(self, model: str | None = None) -> dict[str, Any]:
        target_model = (model or self.default_model()).strip()
        key, region = self._creds()
        if not key or not region:
            return {
                "ok": False,
                "provider": self.provider_name,
                "model": target_model,
                "code": "AZURE_TTS_UNCONFIGURED",
                "message": "未检测到 Azure Speech Key / Region。",
                "available_tts_models": [],
                "setup_steps": [
                    "1. 在 `.env` 中设置 `AZURE_SPEECH_KEY` 与 `AZURE_SPEECH_REGION`（如 `eastus`），或在「设置与隐私」中保存。",
                    "2. Azure Speech F0 免费层每月赠送 50 万字符（约 8.3 万英文词）。",
                ],
            }
        url = f"https://{region}.tts.speech.microsoft.com/cognitiveservices/voices/list"
        try:
            resp = httpx.get(url, headers={"Ocp-Apim-Subscription-Key": key}, timeout=12.0)
            if resp.status_code == 200:
                return {
                    "ok": True,
                    "provider": self.provider_name,
                    "model": target_model,
                    "code": "OK",
                    "message": f"已确认 Azure Speech（{region}）连通可用，每月 F0 免费额度 50 万字符。",
                    "available_tts_models": [DEFAULT_AZURE_TTS_MODEL],
                    "setup_steps": [],
                }
            return {
                "ok": False,
                "provider": self.provider_name,
                "model": target_model,
                "code": "AZURE_TTS_AUTH_FAILED",
                "message": f"Azure Speech 鉴权失败（HTTP {resp.status_code}），请核对 Key 与 Region。",
                "available_tts_models": [],
                "setup_steps": ["1. 检查 AZURE_SPEECH_KEY 与 AZURE_SPEECH_REGION 是否匹配。"],
            }
        except Exception as exc:
            return {
                "ok": False,
                "provider": self.provider_name,
                "model": target_model,
                "code": "AZURE_TTS_NETWORK_ERROR",
                "message": f"连接 Azure Speech 失败：{str(exc)[:180]}",
                "available_tts_models": [],
                "setup_steps": ["1. 检查本机网络或代理设置后重试。"],
            }

    def synthesize_wav(
        self,
        text: str,
        *,
        voice: str,
        style_prompt: str,
        model: str | None = None,
    ) -> TTSResult:
        key, region = self._creds()
        target_model = (model or self.default_model()).strip()
        target_voice = (voice or self.default_voice()).strip()
        clean_text = (text or "").strip()
        if not clean_text:
            raise TTSProviderError("朗读文本不能为空。", code="EMPTY_TEXT", retryable=False)
        if not key or not region:
            raise TTSProviderError(
                "未配置 Azure Speech Key / Region。",
                code="AZURE_TTS_UNCONFIGURED",
                retryable=False,
                setup_steps=["1. 在 `.env` 或「设置与隐私」中填写 AZURE_SPEECH_KEY 与 AZURE_SPEECH_REGION。"],
            )

        ssml = (
            '<speak version="1.0" xml:lang="en-US">'
            f'<voice name="{escape(target_voice)}">{escape(clean_text)}</voice>'
            "</speak>"
        )
        url = f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1"
        headers = {
            "Ocp-Apim-Subscription-Key": key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
            "User-Agent": "EnglishMimicStudio-EpubReader/1.0",
        }
        try:
            resp = httpx.post(url, headers=headers, content=ssml.encode("utf-8"), timeout=30.0)
        except Exception as exc:
            raise TTSProviderError(
                f"Azure TTS 网络请求失败：{str(exc)[:200]}",
                code="AZURE_TTS_REQUEST_FAILED",
                retryable=True,
            ) from exc

        if resp.status_code != 200 or not resp.content or resp.content[:4] != b"RIFF":
            retryable = resp.status_code in (429, 500, 502, 503, 504)
            raise TTSProviderError(
                f"Azure TTS 合成失败（HTTP {resp.status_code}）。",
                code="AZURE_TTS_REQUEST_FAILED",
                retryable=retryable,
            )

        dur, rate = wav_duration_and_rate(resp.content)
        return TTSResult(
            wav_bytes=resp.content,
            duration_sec=dur,
            sample_rate=rate,
            provider=self.provider_name,
            model=target_model,
            voice=target_voice,
        )


_GEMINI_PROVIDER = GeminiTTSProvider()
_AZURE_PROVIDER = AzureTTSProvider()
_TTS_OVERRIDE: TTSProvider | None = None


def get_tts_provider(provider_name: str | None = None) -> TTSProvider:
    if _TTS_OVERRIDE is not None:
        return _TTS_OVERRIDE
    if (provider_name or "").strip().lower() == "azure":
        return _AZURE_PROVIDER
    return _GEMINI_PROVIDER


def set_tts_provider(provider: TTSProvider | None) -> None:
    """Allow swapping TTS provider module cleanly (for tests or alternate backends)."""
    global _TTS_OVERRIDE
    _TTS_OVERRIDE = provider
