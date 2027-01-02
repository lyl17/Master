from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import httpx

from backend.db import storage

OFFICIAL_OPENAI_BASE_URL = "https://api.openai.com/v1"
OPENAI_BILLING_URL = "https://platform.openai.com/settings/organization/billing/overview"

# Approximate official USD pricing per 1M tokens (input, output) for local cost estimation.
_OPENAI_PRICE_PER_1M: list[tuple[str, tuple[float, float]]] = [
    ("gpt-6", (1.25, 10.00)),
    ("gpt-5-nano", (0.05, 0.40)),
    ("gpt-5-mini", (0.25, 2.00)),
    ("gpt-5", (1.25, 10.00)),
    ("gpt-4.1-nano", (0.10, 0.40)),
    ("gpt-4.1-mini", (0.40, 1.60)),
    ("gpt-4.1", (2.00, 8.00)),
    ("gpt-4o-mini", (0.15, 0.60)),
    ("gpt-4o", (2.50, 10.00)),
    ("o4-mini", (1.10, 4.40)),
    ("o3-mini", (1.10, 4.40)),
    ("o3", (2.00, 8.00)),
    ("o1-mini", (1.10, 4.40)),
    ("o1", (15.00, 60.00)),
]

_GEMINI_PRICE_PER_1M: list[tuple[str, tuple[float, float]]] = [
    ("flash-lite", (0.10, 0.40)),
    ("flash", (0.30, 2.50)),
    ("pro", (1.25, 10.00)),
]


def _estimate_cost_usd(provider: str, model: str, prompt_tokens: int, completion_tokens: int) -> float:
    low = (model or "").lower()
    if provider == "openai":
        if "nano" in low and ("gpt-6" in low or "gpt-5" in low):
            in_price, out_price = (0.05, 0.40)
        elif "mini" in low and ("gpt-6" in low or "gpt-5" in low):
            in_price, out_price = (0.25, 2.00)
        else:
            in_price, out_price = (0.40, 1.60)
            for prefix, prices in _OPENAI_PRICE_PER_1M:
                if prefix in low:
                    in_price, out_price = prices
                    break
    else:
        in_price, out_price = (0.15, 0.60)
        for prefix, prices in _GEMINI_PRICE_PER_1M:
            if prefix in low:
                in_price, out_price = prices
                break
    return (max(0, prompt_tokens) * in_price + max(0, completion_tokens) * out_price) / 1_000_000.0


def _is_openai_reasoning_model(model: str) -> bool:
    import re

    low = (model or "").strip().lower()
    if re.match(r"^o[1-9]", low):
        return True
    m = re.match(r"^gpt-(\d+)", low)
    if m and int(m.group(1)) >= 5:
        return True
    return False


def _openai_chat_create(client: Any, req_kwargs: dict[str, Any], raw: bool = False) -> Any:
    """Call chat.completions.create with automatic retry without temperature if a newer model rejects it."""
    target = client.chat.completions.with_raw_response if raw else client.chat.completions
    try:
        return target.create(**req_kwargs)
    except Exception as exc:
        if "temperature" in req_kwargs and "temperature" in str(exc).lower():
            retry_kwargs = dict(req_kwargs)
            retry_kwargs.pop("temperature", None)
            return target.create(**retry_kwargs)
        raise


def _build_openai_client(api_key: str, base_url: str = "") -> Any:
    from openai import OpenAI

    cleaned_url = (base_url or "").strip().rstrip("/")
    if not cleaned_url or cleaned_url == OFFICIAL_OPENAI_BASE_URL:
        return OpenAI(api_key=api_key)
    return OpenAI(api_key=api_key, base_url=cleaned_url)


def generate_text(
    prompt: str,
    settings: dict[str, str],
    system_instruction: str = "你是专业的美音纠音与口语模仿教练，回答简洁清晰、抓大放小，优先使用可直接执行的体感动作语言。",
    allow_fallback: bool = True,
    audio_parts: list[tuple[bytes, str, str]] | None = None,
) -> dict[str, Any]:
    """
    Generate text using configured LLM provider (Gemini via google-genai or official OpenAI SDK).
    When allow_fallback=False (e.g. connectivity tests), strictly tests the requested provider.
    Optional `audio_parts`: list of (wav_bytes, mime_type, label) tuples for Gemini native audio diagnosis.
    """
    provider = (settings.get("llm_provider") or "openai").lower()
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
            um = getattr(resp, "usage_metadata", None)
            if um is not None:
                p_tok = int(getattr(um, "prompt_token_count", 0) or 0)
                c_tok = int(getattr(um, "candidates_token_count", 0) or 0)
                storage.record_llm_usage("gemini", model, p_tok, c_tok, _estimate_cost_usd("gemini", model, p_tok, c_tok))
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
            return {"ok": False, "message": "未配置 OpenAI API Key，请前往设置页填写。"}
        base_url = (settings.get("openai_base_url") or "").strip()
        model = (settings.get("openai_model") or "gpt-4o-mini").strip()
        try:
            client = _build_openai_client(openai_key, base_url)
            req_kwargs: dict[str, Any] = {
                "model": model,
                "messages": [
                    {"role": "system", "content": system_instruction},
                    {"role": "user", "content": prompt},
                ],
            }
            if not _is_openai_reasoning_model(model):
                req_kwargs["temperature"] = 0.5
            resp = _openai_chat_create(client, req_kwargs, raw=False)
            text = (resp.choices[0].message.content or "").strip()
            if not text:
                return {"ok": False, "message": "OpenAI 返回内容为空。"}
            usage = getattr(resp, "usage", None)
            p_tok = int(getattr(usage, "prompt_tokens", 0) or 0) if usage is not None else 0
            c_tok = int(getattr(usage, "completion_tokens", 0) or 0) if usage is not None else 0
            storage.record_llm_usage("openai", model, p_tok, c_tok, _estimate_cost_usd("openai", model, p_tok, c_tok))
            return {
                "ok": True,
                "provider": "openai",
                "model": model,
                "text": text,
                "usage": {"prompt_tokens": p_tok, "completion_tokens": c_tok, "total_tokens": p_tok + c_tok},
            }
        except Exception as exc:
            return {"ok": False, "message": f"OpenAI API 调用失败：{exc}"}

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


def _parse_openai_model_rank(model_id: str, created: int = 0) -> tuple[tuple[int, int, int, int, int], str]:
    """Dynamically rank OpenAI models so newest major/minor versions (e.g. gpt-6.x, gpt-5.x, o5)
    always float to the top without hardcoding stale version numbers."""
    import re

    low = model_id.lower()
    is_snapshot = bool(
        re.search(r"-20\d{2}-\d{2}-\d{2}$", low) or re.search(r"-\d{4}$", low)
    )
    # 0 = non-snapshot alias (preferred), 1 = dated snapshot
    snap_group = 1 if is_snapshot else 0

    m_gpt = re.match(r"^gpt-(\d+)(?:\.(\d+))?", low)
    m_o = re.match(r"^o(\d+)(?:\.(\d+))?", low)

    if m_gpt:
        major = int(m_gpt.group(1))
        minor = int(m_gpt.group(2) or 0)
        # Prefer base/mini/nano aliases cleanly within the same generation
        if "mini" in low:
            tier_ord = 0
            note = "推荐 · 轻量高性价比" if major >= 5 and not is_snapshot else "轻量版"
        elif "nano" in low:
            tier_ord = 1
            note = "极速省钱" if not is_snapshot else "轻量快照"
        elif "pro" in low:
            tier_ord = 3
            note = "高阶旗舰"
        else:
            tier_ord = 2
            note = "最新旗舰" if major >= 6 and not is_snapshot else ("旗舰对话" if major >= 5 else "经典对话")
        if is_snapshot:
            note = "日期快照"
        return ((snap_group, -major, -minor, tier_ord, -int(created or 0)), note)

    if m_o:
        major = int(m_o.group(1))
        minor = int(m_o.group(2) or 0)
        tier_ord = 0 if "mini" in low else 1
        note = "日期快照" if is_snapshot else ("轻量推理模型" if "mini" in low else "深度推理模型")
        # Place o-series right below the top GPT generation unless newer
        return ((snap_group, -major, -minor, 5 + tier_ord, -int(created or 0)), note)

    return ((snap_group + 1, 0, 0, 9, -int(created or 0)), "对话模型")


def list_openai_models(api_key: str, base_url: str = "") -> dict[str, Any]:
    """List live chat-capable official OpenAI models available to the user's API key,
    automatically sorted newest-version-first (e.g. gpt-6.x -> gpt-5.x -> gpt-4.x)."""
    if not api_key:
        return {"ok": False, "models": [], "message": "请先填写并保存 OpenAI API Key，再刷新模型列表。"}
    try:
        client = _build_openai_client(api_key, base_url)
        skip_tokens = (
            "embedding",
            "whisper",
            "tts",
            "dall-e",
            "moderation",
            "babbage",
            "davinci",
            "realtime",
            "audio",
            "transcribe",
            "image",
            "sora",
            "codex",
            "search-preview",
            "computer-use",
            "instruct",
        )
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        for m in client.models.list():
            model_id = (getattr(m, "id", "") or "").strip()
            low = model_id.lower()
            if not model_id or model_id in seen:
                continue
            if not (low.startswith("gpt-") or low.startswith("chatgpt-") or (len(low) >= 2 and low[0] == "o" and low[1].isdigit())):
                continue
            if any(tok in low for tok in skip_tokens):
                continue
            seen.add(model_id)
            created = int(getattr(m, "created", 0) or 0)
            sort_key, note = _parse_openai_model_rank(model_id, created)
            is_snapshot = sort_key[0] == 1
            items.append(
                {
                    "id": model_id,
                    "display_name": model_id,
                    "recommended": (not is_snapshot and sort_key[1] <= -5 and sort_key[3] <= 2),
                    "reasoning": _is_openai_reasoning_model(model_id),
                    "snapshot": is_snapshot,
                    "note": note,
                    "_sort_key": sort_key,
                }
            )
        items.sort(key=lambda x: (x["_sort_key"], x["id"]))
        for it in items:
            it.pop("_sort_key", None)
        return {"ok": True, "models": items, "message": f"已获取 {len(items)} 个可用 OpenAI 对话模型（按最新版本排序）"}
    except Exception as exc:
        return {"ok": False, "models": [], "message": f"获取 OpenAI 模型列表失败：{exc}"}


def get_openai_quota_and_usage(settings: dict[str, str]) -> dict[str, Any]:
    """Return local tracked OpenAI usage + optional official Organization Costs (requires Admin Key)."""
    local_usage = storage.get_llm_usage_summary("openai")
    admin_key = (settings.get("openai_admin_key") or "").strip()
    api_key = (settings.get("openai_api_key") or "").strip()
    effective_admin = admin_key or (api_key if api_key.startswith("sk-admin-") else "")

    org_month_cost_usd: float | None = None
    org_status = "admin_key_required"
    org_message = "普通项目 API Key 无法直查官方账户余额（OpenAI 官方限制），以下为本机实时记录的精确 Token 与预估花费；如需查看账户剩余额度请前往 OpenAI 账单页，或在高级选项填入 Admin Key。"

    if effective_admin:
        now_utc = datetime.now(timezone.utc)
        month_start = int(datetime(now_utc.year, now_utc.month, 1, tzinfo=timezone.utc).timestamp())
        try:
            r = httpx.get(
                f"{OFFICIAL_OPENAI_BASE_URL}/organization/costs",
                params={"start_time": month_start, "bucket_width": "1d", "limit": 31},
                headers={"Authorization": f"Bearer {effective_admin}"},
                timeout=8.0,
            )
            if r.status_code == 200:
                payload = r.json()
                total_usd = 0.0
                for bucket in payload.get("data") or []:
                    for item in bucket.get("results") or []:
                        amt = item.get("amount") or {}
                        val = amt.get("value")
                        if val is not None:
                            total_usd += float(val)
                org_month_cost_usd = round(total_usd, 4)
                org_status = "ok"
                org_message = f"已同步 OpenAI 官方本月账单：${org_month_cost_usd:.4f} USD"
            elif r.status_code in (401, 403):
                org_status = "forbidden"
                org_message = "Admin Key 权限不足（需具有 organization.costs.read 权限的 Admin API Key）。"
            else:
                org_status = "error"
                org_message = f"查询官方账单失败（HTTP {r.status_code}）。"
        except Exception as exc:
            org_status = "error"
            org_message = f"查询官方账单网络异常：{exc}"

    return {
        "ok": True,
        "local_usage": local_usage,
        "org_month_cost_usd": org_month_cost_usd,
        "org_status": org_status,
        "org_message": org_message,
        "billing_url": OPENAI_BILLING_URL,
    }


def _extract_rate_limits(headers: Any) -> dict[str, str]:
    if not headers:
        return {}
    keys = (
        "x-ratelimit-limit-requests",
        "x-ratelimit-remaining-requests",
        "x-ratelimit-limit-tokens",
        "x-ratelimit-remaining-tokens",
    )
    out: dict[str, str] = {}
    for k in keys:
        val = headers.get(k)
        if val:
            out[k] = str(val)
    return out


def test_llm_connection(settings: dict[str, str], provider: str = "gemini") -> dict[str, Any]:
    if provider == "openai":
        openai_key = (settings.get("openai_api_key") or "").strip()
        if not openai_key:
            return {"ok": False, "message": "未配置 OpenAI API Key，请先填写。"}
        base_url = (settings.get("openai_base_url") or "").strip()
        model = (settings.get("openai_model") or "gpt-4o-mini").strip()
        try:
            client = _build_openai_client(openai_key, base_url)
            req_kwargs: dict[str, Any] = {
                "model": model,
                "messages": [
                    {"role": "system", "content": "你是一个连通性测试助手。"},
                    {"role": "user", "content": "请只回复两个字：已通"},
                ],
            }
            if not _is_openai_reasoning_model(model):
                req_kwargs["temperature"] = 0.2
            raw_resp = _openai_chat_create(client, req_kwargs, raw=True)
            resp = raw_resp.parse()
            text = (resp.choices[0].message.content or "").strip()
            usage = getattr(resp, "usage", None)
            if usage is not None:
                p_tok = int(getattr(usage, "prompt_tokens", 0) or 0)
                c_tok = int(getattr(usage, "completion_tokens", 0) or 0)
                storage.record_llm_usage("openai", model, p_tok, c_tok, _estimate_cost_usd("openai", model, p_tok, c_tok))
            rl = _extract_rate_limits(getattr(raw_resp, "headers", None))
            rl_parts: list[str] = []
            if rl.get("x-ratelimit-limit-requests"):
                rem_r = rl.get("x-ratelimit-remaining-requests", "?")
                rl_parts.append(f"RPM {rem_r}/{rl['x-ratelimit-limit-requests']}")
            if rl.get("x-ratelimit-limit-tokens"):
                rem_t = rl.get("x-ratelimit-remaining-tokens", "?")
                rl_parts.append(f"TPM {rem_t}/{rl['x-ratelimit-limit-tokens']}")
            rl_suffix = f" · 配额 {'，'.join(rl_parts)}" if rl_parts else ""
            return {
                "ok": True,
                "message": f"连接成功（openai / {model}）：{text[:30]}{rl_suffix}",
                "rate_limits": rl,
            }
        except Exception as exc:
            return {"ok": False, "message": f"OpenAI 连接失败：{exc}"}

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
