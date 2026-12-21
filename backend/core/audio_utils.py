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


VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".flv", ".wmv"}


def has_audio_stream(input_path: Path) -> bool:
    """Check via ffprobe whether an audio/video file actually contains an audio track."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return True
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        str(input_path),
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if result.returncode == 0:
            return bool(result.stdout.strip())
    except Exception:
        pass
    return True


def is_video_filename(filename: str | None) -> bool:
    if not filename:
        return False
    return Path(filename).suffix.lower() in VIDEO_EXTENSIONS


def get_default_audio_stream_spec(input_path: Path) -> str:
    """Return ffmpeg map spec preferring a stream marked default, else first audio stream."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return "0:a:0"
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index:stream_disposition=default",
        "-of",
        "csv=p=0",
        str(input_path),
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if result.returncode == 0 and result.stdout.strip():
            lines = [ln.strip() for ln in result.stdout.strip().splitlines() if ln.strip()]
            for line in lines:
                parts = line.split(",")
                if len(parts) >= 2 and parts[1].strip() == "1":
                    return f"0:{parts[0].strip()}"
    except Exception:
        pass
    return "0:a:0"


def convert_to_wav16k(input_path: Path, output_path: Path) -> Path:
    """Convert any audio OR video file to 16kHz, 16-bit, Mono WAV (auto-extracts audio track)."""
    ffmpeg = ensure_ffmpeg()
    if not has_audio_stream(input_path):
        raise RuntimeError("该文件不包含音轨（可能是无声视频），请换一个带声音的视频或音频文件。")
    stream_spec = get_default_audio_stream_spec(input_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_path),
        "-map",
        stream_spec,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        "-vn",
        str(output_path),
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
    except subprocess.TimeoutExpired as exc:
        output_path.unlink(missing_ok=True)
        raise RuntimeError("音视频转码超时，请尝试先截取较短片段后上传。") from exc
    if result.returncode != 0:
        output_path.unlink(missing_ok=True)
        raise RuntimeError(f"FFmpeg 音轨提取/转码失败: {result.stderr.strip()[-300:]}")
    return output_path


def trim_wav_segment(
    input_wav: Path,
    output_wav: Path,
    start_sec: float,
    end_sec: float,
    pad_sec: float = 0.0,
) -> Path:
    """
    Crop a WAV file to [start_sec - pad_sec, end_sec + pad_sec] as 16kHz mono PCM WAV.
    Validates bounds strictly and cleans up partial files on error/timeout.
    """
    ffmpeg = ensure_ffmpeg()
    dur = get_audio_duration(input_wav)
    if not np.isfinite(start_sec) or not np.isfinite(end_sec):
        raise ValueError("裁剪时间参数无效。")
    s = max(0.0, float(start_sec) - pad_sec)
    e = min(dur, float(end_sec) + pad_sec) if end_sec > start_sec else dur
    if s >= dur or e <= s or (e - s) < 0.05:
        raise ValueError(f"裁剪区间越界（源时长 {dur:.2f}s，请求 {start_sec:.2f}s–{end_sec:.2f}s）。")
    seg_dur = e - s

    output_wav.parent.mkdir(parents=True, exist_ok=True)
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
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired as exc:
        output_wav.unlink(missing_ok=True)
        raise RuntimeError("FFmpeg 裁剪超时，请重试。") from exc
    if result.returncode != 0 or not output_wav.exists() or output_wav.stat().st_size <= 44:
        output_wav.unlink(missing_ok=True)
        raise RuntimeError(f"FFmpeg 裁剪失败: {result.stderr.strip()[-240:]}")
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
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if result.returncode == 0 and result.stdout.strip():
            try:
                return round(float(result.stdout.strip()), 3)
            except ValueError:
                pass

    import parselmouth

    sound = parselmouth.Sound(str(wav_path))
    return round(float(sound.get_total_duration()), 3)


def validate_audio_quality(
    wav_path: Path,
    min_total_sec: float = 0.30,
    min_active_sec: float = 0.20,
) -> dict[str, Any]:
    """
    Validate raw audio samples BEFORE running Praat/DTW/Azure.
    Rejects empty, silent, too-short, or non-finite inputs so silence never produces fake diagnoses.
    """
    from scipy.io import wavfile

    try:
        sr, data = wavfile.read(str(wav_path))
    except Exception as exc:
        return {
            "ok": False,
            "quality_status": "invalid",
            "reason_codes": ["decode_failed"],
            "message": f"音频解码失败：{exc}",
            "duration": 0.0,
            "active_sec": 0.0,
            "peak": 0.0,
            "clip_ratio": 0.0,
        }

    if data.ndim > 1:
        data = data.mean(axis=1)
    samples = data.astype(np.float32)
    if samples.size == 0 or sr <= 0:
        return {
            "ok": False,
            "quality_status": "invalid",
            "reason_codes": ["empty_audio"],
            "message": "音频为空，请重新录制或上传。",
            "duration": 0.0,
            "active_sec": 0.0,
            "peak": 0.0,
            "clip_ratio": 0.0,
        }

    if not np.all(np.isfinite(samples)):
        return {
            "ok": False,
            "quality_status": "invalid",
            "reason_codes": ["non_finite_samples"],
            "message": "音频包含异常采样值，请重新录制或上传。",
            "duration": 0.0,
            "active_sec": 0.0,
            "peak": 0.0,
            "clip_ratio": 0.0,
        }

    max_abs = float(np.max(np.abs(samples)))
    norm = samples / 32768.0 if data.dtype == np.int16 or max_abs > 1.0 else samples
    peak = float(np.max(np.abs(norm)))
    duration = float(norm.size / sr)
    clip_ratio = float(np.mean(np.abs(norm) >= 0.995))

    reason_codes: list[str] = []
    if duration < min_total_sec:
        reason_codes.append("too_short")

    # Estimate active speech duration using 20ms RMS frames (> -48 dBFS and above peak-35dB)
    frame_sec = 0.02
    frame_len = max(1, int(sr * frame_sec))
    num_frames = norm.size // frame_len
    if num_frames > 0:
        frames = norm[: num_frames * frame_len].reshape(num_frames, frame_len)
        rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
        rms_db = 20.0 * np.log10(rms + 1e-12)
        active_thresh = max(-48.0, float(np.percentile(rms_db, 95)) - 35.0)
        active_sec = float(np.sum(rms_db > active_thresh) * frame_sec)
    else:
        active_sec = 0.0

    if peak < 1e-4 or active_sec < min_active_sec:
        reason_codes.append("silent_or_no_speech")

    warnings: list[str] = []
    if clip_ratio > 0.005:
        warnings.append("clipping_detected")

    if reason_codes:
        msgs = []
        if "too_short" in reason_codes:
            msgs.append(f"音频过短（{duration:.2f}s）")
        if "silent_or_no_speech" in reason_codes:
            msgs.append("未检测到有效语音（可能是静音或麦克风音量过低）")
        return {
            "ok": False,
            "quality_status": "invalid",
            "reason_codes": reason_codes,
            "warnings": warnings,
            "message": "，".join(msgs) + "，请检查麦克风后重试。",
            "duration": round(duration, 3),
            "active_sec": round(active_sec, 3),
            "peak": round(peak, 4),
            "clip_ratio": round(clip_ratio, 4),
        }

    return {
        "ok": True,
        "quality_status": "warn" if warnings else "ok",
        "reason_codes": [],
        "warnings": warnings,
        "message": "检测到轻微爆麦/削波，建议适当调低麦克风距离后重录。" if warnings else "",
        "duration": round(duration, 3),
        "active_sec": round(active_sec, 3),
        "peak": round(peak, 4),
        "clip_ratio": round(clip_ratio, 4),
    }


def detect_speech_segments(
    wav_path: Path,
    min_silence_sec: float = 1.0,
    min_speech_sec: float | None = None,
    ref_duration: float = 0.0,
    pad_sec: float = 0.12,
) -> list[dict[str, Any]]:
    """
    Detect candidate takes inside an audio file using 25ms/10ms adaptive RMS hysteresis.
    If ref_duration is provided and min_speech_sec is None, adapts min speech duration to
    clamp(0.35 * ref_duration, 0.8, 3.0) so short 2-second phrase drills also split cleanly.
    """
    from scipy.io import wavfile

    sr, data = wavfile.read(str(wav_path))
    if data.ndim > 1:
        data = data.mean(axis=1)
    samples = data.astype(np.float32)
    if samples.size == 0 or sr <= 0:
        return []

    max_abs = float(np.max(np.abs(samples)))
    if data.dtype == np.int16 or max_abs > 1.0:
        samples = samples / 32768.0
    total_dur = float(samples.size / sr)

    if min_speech_sec is None:
        if ref_duration > 0:
            min_speech_sec = max(0.8, min(3.0, ref_duration * 0.35))
        else:
            min_speech_sec = 1.5

    # 25ms window, 10ms hop computed via O(N) prefix sums (zero 2D index allocation!)
    win_len = max(1, int(sr * 0.025))
    hop_sec = 0.01
    hop_len = max(1, int(sr * hop_sec))
    if samples.size < win_len:
        return [{"index": 1, "start_sec": 0.0, "end_sec": round(total_dur, 2), "duration": round(total_dur, 2)}]

    num_frames = 1 + (samples.size - win_len) // hop_len
    sq = samples.astype(np.float64) ** 2
    csum = np.empty(sq.size + 1, dtype=np.float64)
    csum[0] = 0.0
    np.cumsum(sq, out=csum[1:])
    starts = np.arange(num_frames, dtype=np.int64) * hop_len
    win_energy = (csum[starts + win_len] - csum[starts]) / float(win_len)
    rms_db = 10.0 * np.log10(np.maximum(win_energy, 1e-12))

    noise_floor = float(np.percentile(rms_db, 10))
    speech_peak = float(np.percentile(rms_db, 90))
    if speech_peak - noise_floor < 6.0:
        # Low dynamic range: avoid blind splitting
        return [{"index": 1, "start_sec": 0.0, "end_sec": round(total_dur, 2), "duration": round(total_dur, 2)}]

    enter_db = min(-20.0, max(noise_floor + 9.0, speech_peak - 28.0))
    exit_db = enter_db - 4.0

    # Hysteresis VAD
    is_speech = np.zeros(num_frames, dtype=bool)
    active = False
    for k in range(num_frames):
        if not active and rms_db[k] >= enter_db:
            active = True
        elif active and rms_db[k] <= exit_db:
            active = False
        is_speech[k] = active

    # Close pauses shorter than min_silence_sec
    min_sil_frames = max(1, int(np.ceil(min_silence_sec / hop_sec)))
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

    segments: list[dict[str, Any]] = []
    i = 0
    while i < num_frames:
        if filled[i]:
            j = i
            while j < num_frames and filled[j]:
                j += 1
            raw_s = i * hop_sec
            raw_e = j * hop_sec
            raw_dur = raw_e - raw_s
            # Filter on raw active duration BEFORE adding pad_sec so padding never fakes length
            if raw_dur >= min_speech_sec:
                s = max(0.0, raw_s - pad_sec)
                e = min(total_dur, raw_e + pad_sec)
                segments.append(
                    {
                        "index": len(segments) + 1,
                        "start_sec": round(s, 2),
                        "end_sec": round(e, 2),
                        "duration": round(e - s, 2),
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
