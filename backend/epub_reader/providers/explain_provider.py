from __future__ import annotations

import json
import os
import re
from abc import ABC, abstractmethod
from typing import Any

from backend.epub_reader.builtin_vocab import lookup_ipa

DEFAULT_OPENAI_EXPLAIN_MODEL = "gpt-4o-mini"
OFFICIAL_OPENAI_BASE_URL = "https://api.openai.com/v1"


class ExplainProviderError(RuntimeError):
    def __init__(self, message: str, *, code: str = "EXPLAIN_ERROR", setup_steps: list[str] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.setup_steps = setup_steps or []


class ExplainProvider(ABC):
    provider_name: str = "base"

    @abstractmethod
    def is_configured(self) -> bool:
        raise NotImplementedError

    @abstractmethod
    def default_model(self) -> str:
        raise NotImplementedError

    @abstractmethod
    def explain(
        self,
        *,
        target: str,
        target_kind: str,  # "word" | "phrase" | "sentence"
        sentence: str,
        book_title: str = "",
        chapter_title: str = "",
        model: str | None = None,
    ) -> dict[str, Any]:
        raise NotImplementedError


def _is_reasoning_model(model: str) -> bool:
    low = (model or "").strip().lower()
    if re.match(r"^o[1-9]", low):
        return True
    m = re.match(r"^gpt-(\d+)", low)
    return bool(m and int(m.group(1)) >= 5)


_EXPLAIN_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "ipa": {
            "type": "string",
            "description": "Reliable General American IPA for a single word (e.g. /ˈloʊnlinəs/), or empty string if a phrase/sentence or uncertain.",
        },
        "english_def": {
            "type": "string",
            "description": "Clear, concise English explanation in everyday B1-B2 English.",
        },
        "chinese_meaning": {
            "type": "string",
            "description": "Accurate Simplified Chinese meaning.",
        },
        "context_explanation": {
            "type": "string",
            "description": "Brief Simplified Chinese explanation of what this word/phrase/sentence means specifically inside the given sentence, grounded strictly in the text without fabricating unstated facts.",
        },
        "example_en": {
            "type": "string",
            "description": "One short, natural everyday English example sentence at B1-B2 level.",
        },
        "example_zh": {
            "type": "string",
            "description": "Natural Simplified Chinese translation of example_en.",
        },
    },
    "required": [
        "ipa",
        "english_def",
        "chinese_meaning",
        "context_explanation",
        "example_en",
        "example_zh",
    ],
    "additionalProperties": False,
}


class OpenAIExplainProvider(ExplainProvider):
    """
    OpenAI GPT provider for explaining words, phrases, and sentences with Structured Outputs.
    Strictly reads `OPENAI_API_KEY` from local environment variables only.
    """

    provider_name = "openai"

    def _api_key(self) -> str:
        env_key = (os.environ.get("OPENAI_API_KEY") or "").strip()
        if env_key:
            return env_key
        try:
            from backend.db import storage

            return (storage.get_all_settings().get("openai_api_key") or "").strip()
        except Exception:
            return ""

    def _base_url(self) -> str:
        env_url = (os.environ.get("OPENAI_BASE_URL") or "").strip().rstrip("/")
        if env_url:
            return env_url
        try:
            from backend.db import storage

            return (storage.get_all_settings().get("openai_base_url") or "").strip().rstrip("/")
        except Exception:
            return ""

    def is_configured(self) -> bool:
        return bool(self._api_key())

    def default_model(self) -> str:
        return (
            os.environ.get("OPENAI_EXPLAIN_MODEL")
            or os.environ.get("OPENAI_MODEL")
            or DEFAULT_OPENAI_EXPLAIN_MODEL
        ).strip() or DEFAULT_OPENAI_EXPLAIN_MODEL

    def _make_client(self) -> Any:
        key = self._api_key()
        if not key:
            raise ExplainProviderError(
                "未检测到本机环境变量 OPENAI_API_KEY，无法调用 GPT 解释未收录词汇或句子。",
                code="OPENAI_API_KEY_MISSING",
                setup_steps=[
                    "1. 在项目根目录的 `.env` 文件（或本机环境变量）中配置 `OPENAI_API_KEY=...`。",
                    "2. 可选设置 `OPENAI_EXPLAIN_MODEL=gpt-4o-mini`（或 `gpt-5-mini`）。",
                    "3. 重启本机服务后即可点击任意未收录单词、短语或句子获取语境解析。",
                ],
            )
        from openai import OpenAI

        base = self._base_url()
        if base and base != OFFICIAL_OPENAI_BASE_URL:
            return OpenAI(api_key=key, base_url=base)
        return OpenAI(api_key=key)

    def explain(
        self,
        *,
        target: str,
        target_kind: str,
        sentence: str,
        book_title: str = "",
        chapter_title: str = "",
        model: str | None = None,
    ) -> dict[str, Any]:
        target_clean = (target or "").strip()
        if not target_clean:
            raise ExplainProviderError("解释目标不能为空。", code="EMPTY_TARGET")
        target_model = (model or self.default_model()).strip()
        client = self._make_client()

        sys_prompt = (
            "You are a precise, grounded English reading tutor for an adult B1-B2 learner.\n"
            "Rules:\n"
            "1. Keep `english_def` concise and written in natural B1-B2 everyday English.\n"
            "2. Write `chinese_meaning` and `context_explanation` in clear Simplified Chinese.\n"
            "3. Respect the supplied original sentence strictly. Never state guesses or outside speculation as facts. "
            "If the sentence gives limited context, explain the literal meaning and note what depends on broader context.\n"
            "4. For `ipa`, provide General American IPA only for a single English word when you are confident; "
            "otherwise return an empty string.\n"
            "5. Provide one short, practical B1-B2 example sentence (`example_en`) and its Chinese translation (`example_zh`)."
        )

        user_prompt = (
            f"Target ({target_kind}): {target_clean}\n"
            f"Original sentence: {sentence.strip() or '(not provided)'}\n"
            f"Book: {book_title or 'Unknown'} | Chapter: {chapter_title or 'Unknown'}\n"
            "Return valid JSON matching the required schema."
        )

        req_kwargs: dict[str, Any] = {
            "model": target_model,
            "messages": [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "epub_explain_result",
                    "strict": True,
                    "schema": _EXPLAIN_JSON_SCHEMA,
                },
            },
        }
        if not _is_reasoning_model(target_model):
            req_kwargs["temperature"] = 0.2

        try:
            try:
                resp = client.chat.completions.create(**req_kwargs)
            except Exception as inner_exc:
                # Graceful fallback if a compatible endpoint rejects strict json_schema or temperature
                low = str(inner_exc).lower()
                retry_kwargs = dict(req_kwargs)
                if "temperature" in low and "temperature" in retry_kwargs:
                    retry_kwargs.pop("temperature", None)
                    resp = client.chat.completions.create(**retry_kwargs)
                elif "json_schema" in low or "response_format" in low:
                    retry_kwargs["response_format"] = {"type": "json_object"}
                    resp = client.chat.completions.create(**retry_kwargs)
                else:
                    raise
        except Exception as exc:
            err_str = str(exc)
            if self._api_key():
                err_str = err_str.replace(self._api_key(), "[REDACTED]")
            raise ExplainProviderError(
                f"GPT 解释调用失败（{target_model}）：{err_str[:220]}",
                code="OPENAI_EXPLAIN_FAILED",
            ) from exc

        raw_content = (resp.choices[0].message.content or "").strip() if resp.choices else ""
        try:
            data = json.loads(raw_content)
        except Exception as exc:
            raise ExplainProviderError("GPT 返回的解释格式无效，请重试。", code="OPENAI_INVALID_JSON") from exc

        local_ipa = lookup_ipa(target_clean) if target_kind == "word" else ""
        model_ipa = str(data.get("ipa") or "").strip()
        final_ipa = local_ipa or (model_ipa if target_kind == "word" else "")

        return {
            "target": target_clean,
            "target_kind": target_kind,
            "ipa": final_ipa,
            "english_def": str(data.get("english_def") or "").strip(),
            "chinese_meaning": str(data.get("chinese_meaning") or "").strip(),
            "context_explanation": str(data.get("context_explanation") or "").strip(),
            "example_en": str(data.get("example_en") or "").strip(),
            "example_zh": str(data.get("example_zh") or "").strip(),
            "source_type": "gpt",
            "provider": self.provider_name,
            "model": target_model,
        }


_ACTIVE_EXPLAIN_PROVIDER: ExplainProvider = OpenAIExplainProvider()


def get_explain_provider() -> ExplainProvider:
    return _ACTIVE_EXPLAIN_PROVIDER


def set_explain_provider(provider: ExplainProvider) -> None:
    """Allow swapping explanation provider cleanly (for tests or alternate backends)."""
    global _ACTIVE_EXPLAIN_PROVIDER
    _ACTIVE_EXPLAIN_PROVIDER = provider
