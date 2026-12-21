from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


def ensure_ffmpeg() -> str:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(
            "未检测到 ffmpeg。请先安装 ffmpeg（macOS: brew install ffmpeg）。"
        )
    return ffmpeg


def convert_to_wav16k(input_path: Path, output_path: Path) -> Path:
    """Convert any browser-recorded or uploaded audio file to 16kHz, 16-bit, Mono WAV."""
    ffmpeg = ensure_ffmpeg()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_path),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        "-vn",
        str(output_path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"FFmpeg 转码失败: {result.stderr.strip()}")
    return output_path


def get_audio_duration(wav_path: Path) -> float:
    """Return audio duration in seconds using ffprobe/parselmouth fallback."""
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        cmd = [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(wav_path),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode == 0 and result.stdout.strip():
            try:
                return round(float(result.stdout.strip()), 3)
            except ValueError:
                pass

    import parselmouth

    sound = parselmouth.Sound(str(wav_path))
    return round(float(sound.get_total_duration()), 3)
