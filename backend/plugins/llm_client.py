from __future__ import annotations

from typing import Any


def generate_text(
    prompt: str,
    settings: dict[str, str],
    system_instruction: str = "你是专业的美音纠音与口语模仿教练，回答简洁清晰、抓大放小，优先使用可直接执行的体感动作语言。",
    allow_fallback: bool = True,
    audio_parts: list[tuple[bytes, str, str]] | None = None,
) -> dict[str, Any]:
    """
    Generate text using configured LLM provider (Gemini via google-genai or OpenAI-compatible).
    When allow_fallback=False (e.g. connectivity tests), strictly tests the requested provider.
    Optional `audio_parts`: list of (wav_bytes, mime_type, label) tuples for Gemini native audio diagnosis.
    """
    provider = (settings.get("llm_provider") or "gemini").lower()
    gemini_key = settings.get("gemini_api_key") or ""
    openai_key = settings.get("openai_api_key") or ""

    if allow_fallback:
        if provider == "gemini" and not gemini_key and openai_key:
            provider = "openai"
        elif provider == "openai" and not openai_key and gemini_key:
            provider = "gemini"
        # Prefer Gemini automatically when audio slices are attached and Gemini key exists
        if audio_parts and gemini_key:
            provider = "gemini"

    if provider == "gemini":
        if not gemini_key:
            return {"ok": False, "message": "未配置 Gemini API Key，请前往设置页填写，或直接使用「复制 Prompt」到网页版。"}
        model = settings.get("gemini_model") or "gemini-3.5-flash-lite"
        try:
            from google import genai
            from google.genai import types

            client = genai.Client(api_key=gemini_key)
            contents: Any
            if audio_parts:
                parts: list[Any] = [prompt]
                for data_bytes, mime_type, label in audio_parts:
                    parts.append(f"\n[音频切片] {label}：")
                    parts.append(types.Part.from_bytes(data=data_bytes, mime_type=mime_type))
                contents = parts
            else:
                contents = prompt

            resp = client.models.generate_content(
                model=model,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=system_instruction,
                    temperature=0.45,
                ),
            )
            text = (resp.text or "").strip()
            if not text:
                return {"ok": False, "message": "Gemini 返回内容为空。"}
            return {
                "ok": True,
                "provider": "gemini",
                "model": model,
                "text": text,
                "audio_attached": bool(audio_parts),
            }
        except Exception as exc:
            return {"ok": False, "message": f"Gemini API 调用失败：{exc}"}

    if provider == "openai":
        if not openai_key:
            return {"ok": False, "message": "未配置 OpenAI 兼容 API Key，请前往设置页填写。"}
        base_url = settings.get("openai_base_url") or "https://api.openai.com/v1"
        model = settings.get("openai_model") or "gpt-4o-mini"
        try:
            from openai import OpenAI

            client = OpenAI(api_key=openai_key, base_url=base_url)
            resp = client.chat.completions.create(
                model=model,
                messages=[
                    {"role": "system", "content": system_instruction},
                    {"role": "user", "content": prompt},
                ],
                temperature=0.6,
            )
            text = (resp.choices[0].message.content or "").strip()
            return {"ok": True, "provider": "openai", "model": model, "text": text}
        except Exception as exc:
            return {"ok": False, "message": f"OpenAI 兼容接口调用失败：{exc}"}

    return {"ok": False, "message": f"不支持的 LLM 提供方：{provider}"}


def list_gemini_models(api_key: str) -> dict[str, Any]:
    """List live generateContent-capable Gemini models for the user's API key,
    filtering out image-only models and tagging native audio support."""
    if not api_key:
        return {"ok": False, "models": [], "message": "请先填写并保存 Gemini API Key，再刷新模型列表。"}
    try:
        from google import genai

        client = genai.Client(api_key=api_key)
        skip_tokens = ("image", "nano-banana", "embedding", "imagen", "veo", "tts", "aqa")
        priority = {
            "gemini-3.5-flash-lite": (0, "推荐 · 快且省钱 · 原生音频"),
            "gemini-3.5-flash": (1, "推荐 · 听音更细 · 原生音频"),
            "gemini-3.8-flash": (2, "最新 Flash · 原生音频"),
            "gemini-3.7-flash": (3, "原生音频"),
            "gemini-3.6-flash": (4, "原生音频"),
            "gemini-omni-1.2-flash": (5, "原生全模态/音频"),
            "gemini-3.1-flash-lite": (6, "轻量 · 原生音频"),
        }
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        for m in client.models.list():
            raw_name = getattr(m, "name", "") or ""
            model_id = raw_name.replace("models/", "").strip()
            low = model_id.lower()
            if not model_id or not low.startswith("gemini-") or model_id in seen:
                continue
            if any(tok in low for tok in skip_tokens):
                continue
            actions = getattr(m, "supported_actions", None) or getattr(m, "supported_generation_methods", None) or []
            if actions and "generateContent" not in actions:
                continue
            seen.add(model_id)
            is_legacy_25 = low.startswith("gemini-2.5")
            rank, note = priority.get(
                model_id,
                (90, "旧版（新账号可能不可用）") if is_legacy_25 else (20, "原生多模态/音频"),
            )
            items.append(
                {
                    "id": model_id,
                    "display_name": getattr(m, "display_name", "") or model_id,
                    "audio_native": not is_legacy_25 or "flash" in low or "pro" in low,
                    "recommended": rank <= 2,
                    "legacy": is_legacy_25,
                    "note": note,
                    "_rank": rank,
                }
            )
        items.sort(key=lambda x: (x["_rank"], x["id"]))
        for it in items:
            it.pop("_rank", None)
        return {"ok": True, "models": items, "message": f"已获取 {len(items)} 个可用文本/音频模型"}
    except Exception as exc:
        return {"ok": False, "models": [], "message": f"获取 Gemini 模型列表失败：{exc}"}


def test_llm_connection(settings: dict[str, str], provider: str = "gemini") -> dict[str, Any]:
    test_cfg = dict(settings)
    test_cfg["llm_provider"] = provider
    res = generate_text(
        "请只回复两个字：已通",
        test_cfg,
        system_instruction="你是一个连通性测试助手。",
        allow_fallback=False,
    )
    if res.get("ok"):
        return {
            "ok": True,
            "message": f"连接成功（{res.get('provider')} / {res.get('model')}）：{res.get('text', '')[:30]}",
        }
    return {"ok": False, "message": res.get("message", "连接失败")}
