from __future__ import annotations

import shutil
import sqlite3
import uuid
from pathlib import Path
from typing import Any

from backend.core.audio_utils import get_audio_duration, validate_audio_quality
from backend.core.prosody_analyzer import extract_word_prosody_features
from backend.core.study_guide import build_deterministic_guide
from backend.db import storage
from backend.plugins import azure_eval


def create_material_from_wav_in_conn(
    conn: sqlite3.Connection,
    title: str,
    transcript: str,
    source_wav: Path,
    tags: str = "topic-drill",
) -> tuple[dict[str, Any], Path]:
    """
    Validate a 16kHz PCM WAV file, copy it atomically into an independent `ref_*.wav`
    owned by the new material, and insert the material row using the caller's transaction.
    Returns (material_dict, dest_wav_path).
    """
    if not source_wav.exists():
        raise ValueError("参考音频文件不存在")
    quality = validate_audio_quality(source_wav, min_total_sec=0.25, min_active_sec=0.12)
    if not quality["ok"]:
        raise ValueError(quality.get("message") or "参考音频质量无效，无法建档")

    storage.AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    wav_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
    dest_wav = storage.AUDIO_DIR / wav_name
    tmp_wav = storage.AUDIO_DIR / f".{wav_name}.tmp"
    try:
        shutil.copy2(source_wav, tmp_wav)
        tmp_wav.replace(dest_wav)
    except Exception:
        tmp_wav.unlink(missing_ok=True)
        raise

    duration = get_audio_duration(dest_wav)
    mat = storage.create_material_in_conn(
        conn=conn,
        title=title,
        transcript=transcript,
        ref_audio_file=wav_name,
        duration=duration,
        tags=tags,
    )
    return mat, dest_wav


def analyze_material_reference_safe(material_id: int) -> tuple[dict[str, Any] | None, str]:
    """
    Post-commit retryable reference analysis (Azure ref words + deterministic study guide).
    Never raises — returns (updated_material, ref_status) where ref_status is 'ready' | 'pending' | 'failed'.
    """
    mat = storage.get_material(material_id)
    if not mat:
        return None, "failed"

    ref_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
    expected_transcript = (mat.get("transcript") or "").strip()
    if not ref_wav.exists() or not expected_transcript:
        return mat, "pending"

    settings = storage.get_all_settings()
    ref_status = "ready"

    # 1. Optional Azure reference analysis for word timestamps & prosody baseline
    if settings.get("azure_speech_key") and settings.get("azure_speech_region"):
        try:
            if validate_audio_quality(ref_wav)["ok"]:
                ref_azure = azure_eval.evaluate_pronunciation(
                    wav_path=ref_wav,
                    reference_text=expected_transcript,
                    speech_key=settings["azure_speech_key"],
                    speech_region=settings["azure_speech_region"],
                )
                if (
                    ref_azure.get("enabled")
                    and ref_azure.get("completion_reason") == "completed"
                    and ref_azure.get("words")
                ):
                    ref_words = extract_word_prosody_features(ref_wav, ref_azure["words"])
                    mat = (
                        storage.save_material_ref_cache(
                            material_id,
                            ref_words,
                            ref_azure,
                            expected_transcript=expected_transcript,
                        )
                        or mat
                    )
                else:
                    ref_status = "pending"
        except Exception:
            ref_status = "pending"
    else:
        ref_status = "pending"

    # 2. Deterministic study guide (works with or without Azure!)
    try:
        fresh = storage.get_material(material_id) or mat
        guide = build_deterministic_guide(
            wav_path=ref_wav,
            transcript=fresh.get("transcript", ""),
            ref_words=fresh.get("ref_words"),
            ref_azure=fresh.get("ref_azure"),
            ref_asr_raw=fresh.get("ref_asr_raw"),
        )
        mat = storage.save_material_guide(material_id, guide) or fresh
    except Exception:
        pass

    return mat, ref_status
