from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np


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


def trim_wav_segment(
    input_wav: Path,
    output_wav: Path,
    start_sec: float,
    end_sec: float,
    pad_sec: float = 0.08,
) -> Path:
    """Crop a WAV file to [start_sec - pad, end_sec + pad] as 16kHz mono PCM WAV."""
    ffmpeg = ensure_ffmpeg()
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    dur = get_audio_duration(input_wav)
    s = max(0.0, start_sec - pad_sec)
    e = min(dur, end_sec + pad_sec) if end_sec > start_sec else dur
    seg_dur = max(0.1, e - s)
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_wav),
        "-ss",
        f"{s:.3f}",
        "-t",
        f"{seg_dur:.3f}",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        str(output_wav),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"FFmpeg 裁剪失败: {result.stderr.strip()}")
    return output_wav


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


def detect_speech_segments(
    wav_path: Path,
    min_silence_sec: float = 1.0,
    min_speech_sec: float = 3.0,
    pad_sec: float = 0.15,
) -> list[dict[str, Any]]:
    """
    Detect repeated passes / takes inside an audio file using adaptive RMS energy
    silence detection. A split occurs where continuous silence > min_silence_sec
    and each resulting valid speech segment has duration > min_speech_sec.
    """
    from scipy.io import wavfile

    sr, data = wavfile.read(str(wav_path))
    if data.ndim > 1:
        data = data.mean(axis=1)
    samples = data.astype(np.float32)
    if samples.size == 0:
        return []

    max_abs = float(np.max(np.abs(samples)))
    if max_abs > 1.0:
        samples = samples / 32768.0
    total_dur = float(samples.size / sr)

    frame_sec = 0.05
    frame_len = max(1, int(sr * frame_sec))
    num_frames = samples.size // frame_len
    if num_frames == 0:
        return [{"index": 1, "start_sec": 0.0, "end_sec": round(total_dur, 2), "duration": round(total_dur, 2)}]

    trimmed = samples[: num_frames * frame_len].reshape(num_frames, frame_len)
    rms = np.sqrt(np.mean(trimmed ** 2, axis=1) + 1e-12)
    rms_db = 20.0 * np.log10(rms + 1e-12)

    noise_floor = float(np.percentile(rms_db, 10))
    speech_peak = float(np.percentile(rms_db, 90))
    # Adaptive threshold sits cleanly between noise floor and speech level
    threshold_db = max(noise_floor + 8.0, speech_peak - 24.0)
    threshold_db = min(threshold_db, -22.0)

    is_speech = rms_db > threshold_db

    # Close short internal pauses (<= min_silence_sec) so intra-sentence breaths stay in the same take
    min_sil_frames = max(1, int(np.ceil(min_silence_sec / frame_sec)))
    filled = is_speech.copy()
    i = 0
    while i < num_frames:
        if not filled[i]:
            j = i
            while j < num_frames and not filled[j]:
                j += 1
            if i > 0 and j < num_frames and (j - i) < min_sil_frames:
                filled[i:j] = True
            i = j
        else:
            i += 1

    # Extract contiguous speech intervals
    segments: list[dict[str, Any]] = []
    i = 0
    while i < num_frames:
        if filled[i]:
            j = i
            while j < num_frames and filled[j]:
                j += 1
            s = max(0.0, i * frame_sec - pad_sec)
            e = min(total_dur, j * frame_sec + pad_sec)
            seg_dur = e - s
            if seg_dur >= min_speech_sec:
                segments.append(
                    {
                        "index": len(segments) + 1,
                        "start_sec": round(s, 2),
                        "end_sec": round(e, 2),
                        "duration": round(seg_dur, 2),
                    }
                )
            i = j
        else:
            i += 1

    if not segments:
        return [
            {
                "index": 1,
                "start_sec": 0.0,
                "end_sec": round(total_dur, 2),
                "duration": round(total_dur, 2),
            }
        ]
    return segments
