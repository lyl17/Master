"""
可选扩展插件接口：语音生成 / 声音转换（如未来挂载 Seed-VC 或第三方 TTS API）。
Phase 1/2 默认通过前端直接上传或拖入课程原声 / ElevenLabs 网页端导出的音频。
"""

from __future__ import annotations

from pathlib import Path
from typing import Protocol


class VoiceGeneratorPlugin(Protocol):
    name: str

    def is_available(self) -> bool:
        ...

    def generate_reference_audio(self, text: str, output_path: Path, **kwargs) -> Path:
        ...


class DisabledVoiceGenerator:
    name = "manual_upload"

    def is_available(self) -> bool:
        return False

    def generate_reference_audio(self, text: str, output_path: Path, **kwargs) -> Path:
        raise NotImplementedError("当前未启用语音生成插件，请直接上传参考音频。")
