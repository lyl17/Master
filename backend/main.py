from __future__ import annotations

import json
import shutil
import tempfile
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.core.audio_utils import (
    convert_to_wav16k,
    detect_speech_segments,
    ensure_ffmpeg,
    get_audio_duration,
    is_video_filename,
    snap_clip_boundaries,
    trim_wav_segment,
    validate_audio_quality,
)
from backend.core.prompt_builder import (
    build_coaching_prompt,
    build_next_story_prompt,
    build_siyuan_chapter_header,
    build_siyuan_drill_section,
    build_siyuan_markdown,
    filter_top_issues,
)
from backend.core.prosody_analyzer import (
    align_and_diagnose_word_prosody,
    analyze_dual_tracks,
    extract_word_prosody_features,
)
from backend.core import gemini_coach
from backend.core.study_guide import (
    apply_ai_intonation_calibration,
    build_deterministic_guide,
    generate_ai_reading_guide,
)
from backend.db import storage
from backend.plugins import article_search, azure_eval, azure_tts, elevenlabs_tts, gemini_tts, groq_asr, llm_client, media_resolver, siyuan_exporter
from backend.topics import service as topic_service
from backend.topics.router import router as topics_router
from backend.epub_reader import db as epub_db
from backend.epub_reader.router import router as epub_router

ROOT_DIR = Path(__file__).resolve().parents[1]
load_dotenv(ROOT_DIR / ".env")

app = FastAPI(title="English Mimic Studio API", version="1.1.1")

LOCAL_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=LOCAL_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "Idempotency-Key", "If-Match"],
)


def _cleanup_stale_tmp_files(max_age_sec: int = 86400) -> int:
    if not storage.AUDIO_DIR.exists():
        return 0
    now = time.time()
    removed = 0
    for p in storage.AUDIO_DIR.iterdir():
        if not p.is_file():
            continue
        if p.name.startswith(("tmp_", "asr_")) and (now - p.stat().st_mtime) > max_age_sec:
            try:
                p.unlink(missing_ok=True)
                removed += 1
            except OSError:
                pass
    return removed


@app.on_event("startup")
def on_startup() -> None:
    storage.init_db()
    epub_db.init_db()
    _cleanup_stale_tmp_files()


def _save_upload_as_wav(upload: UploadFile, prefix: str) -> tuple[str, float]:
    suffix = Path(upload.filename or "audio.webm").suffix or ".webm"
    raw_name = f"{prefix}_{uuid.uuid4().hex[:10]}_raw{suffix}"
    wav_name = f"{prefix}_{uuid.uuid4().hex[:10]}.wav"
    raw_path = storage.AUDIO_DIR / raw_name
    wav_path = storage.AUDIO_DIR / wav_name

    storage.AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    with raw_path.open("wb") as f:
        shutil.copyfileobj(upload.file, f)

    try:
        convert_to_wav16k(raw_path, wav_path)
        duration = get_audio_duration(wav_path)
    finally:
        raw_path.unlink(missing_ok=True)

    return wav_name, duration


def _auto_transcribe_if_empty(material_id: int, wav_path: Path, duration: float) -> dict[str, Any] | None:
    """If a short reference clip was saved without transcript, auto-transcribe via Groq (fallback: Gemini native audio)."""
    mat = storage.get_material(material_id)
    if not mat or (mat.get("transcript") or "").strip():
        return mat
    if duration <= 0 or duration > 120.0 or not wav_path.exists():
        return mat
    settings = storage.get_all_settings()
    groq_key = settings.get("groq_api_key", "")
    groq_model = settings.get("groq_model", "whisper-large-v3-turbo")

    if groq_key:
        try:
            res = groq_asr.transcribe_audio(wav_path, api_key=groq_key, model=groq_model, language="en")
            text = (res.get("text") or "").strip() if res.get("ok") else ""
            if text:
                storage.update_material(material_id, transcript=text)
                storage.save_material_asr_raw(
                    material_id,
                    {
                        "text": text,
                        "model": res.get("model", groq_model),
                        "words": res.get("words") or [],
                        "segments": res.get("segments") or [],
                    },
                )
                return storage.get_material(material_id)
        except Exception:
            pass

    # Fallback to Gemini native audio transcription when Groq is missing or unreachable
    if settings.get("gemini_api_key"):
        try:
            audio_bytes = wav_path.read_bytes()
            gem_res = llm_client.generate_text(
                prompt="Transcribe this English audio verbatim with natural punctuation. Output ONLY the plain English transcript, with no explanations, markdown, or timestamps.",
                settings=settings,
                audio_parts=[(audio_bytes, "audio/wav", "reference_clip")],
            )
            text = (gem_res.get("text") or "").strip().strip('"').strip("'") if gem_res.get("ok") else ""
            if text:
                storage.update_material(material_id, transcript=text)
                return storage.get_material(material_id)
        except Exception:
            pass

    return mat


def _analyze_and_cache_reference(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")

    settings = storage.get_all_settings()
    ref_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
    expected_transcript = mat.get("transcript", "")
    if not ref_wav.exists() or not expected_transcript.strip():
        return mat

    # Never call Azure on silent/corrupt/too-short reference audio
    if not validate_audio_quality(ref_wav)["ok"]:
        return mat

    if not (settings.get("azure_speech_key") and settings.get("azure_speech_region")):
        return mat

    ref_azure = azure_eval.evaluate_pronunciation(
        wav_path=ref_wav,
        reference_text=expected_transcript,
        speech_key=settings["azure_speech_key"],
        speech_region=settings["azure_speech_region"],
    )
    # Only cache COMPLETED results AND guard against stale transcript overwrites
    if ref_azure.get("enabled") and ref_azure.get("completion_reason") == "completed" and ref_azure.get("words"):
        ref_words = extract_word_prosody_features(ref_wav, ref_azure["words"])
        updated = storage.save_material_ref_cache(
            material_id, ref_words, ref_azure, expected_transcript=expected_transcript
        )
        return updated or mat

    return mat


def _filter_non_false_positive_issues(session: dict[str, Any]) -> list[dict[str, Any]]:
    verdicts = session.get("issue_verdicts") or {}
    return [i for i in session["top_issues"] if verdicts.get(i.get("id", "")) != "false_positive"]


# ---- Pydantic Schemas ----

class MaterialUpdate(BaseModel):
    title: str | None = None
    transcript: str | None = None
    tags: str | None = None


class CropRequest(BaseModel):
    start_sec: float
    end_sec: float


class SessionTextUpdate(BaseModel):
    feedback_md: str | None = None
    next_story_md: str | None = None
    notes: str | None = None


class IssueVerdictUpdate(BaseModel):
    issue_id: str
    verdict: str | None = None  # improved | retry | false_positive | null


class GuideRefreshRequest(BaseModel):
    with_ai: bool = False


class ImportResolveRequest(BaseModel):
    url: str


class ImportFetchEpisodeRequest(BaseModel):
    audio_url: str
    title: str
    transcript_url: str | None = None
    source_url: str | None = None


class ImportClipRequest(BaseModel):
    asset_id: str
    start_sec: float
    end_sec: float
    title: str | None = None
    transcript: str = ""
    create_material: bool = True


class ImportTranscribeClipRequest(BaseModel):
    asset_id: str
    start_sec: float
    end_sec: float


class ImportSnapRequest(BaseModel):
    asset_id: str
    start_sec: float
    end_sec: float | None = None
    max_duration: float = 29.5
    snap_start: bool = True


class ImportTranscribeWindowRequest(BaseModel):
    asset_id: str
    start_sec: float = 0.0
    window_sec: float = 120.0


class ImportRecommendClipRequest(BaseModel):
    asset_id: str


class ImportBookmarkRequest(BaseModel):
    url: str
    title: str
    kind: str = "feed"


class ReanalyzeRequest(BaseModel):
    refresh_azure: bool = False


class SettingsUpdate(BaseModel):
    values: dict[str, str]


class TestConnectionRequest(BaseModel):
    provider: str


class PromptRequest(BaseModel):
    kind: str = "coaching"


class GenerateAIRequest(BaseModel):
    kind: str = "coaching"
    attach_audio: bool = False
    focus_user_indices: list[int] | None = None


class TTSPairRequest(BaseModel):
    a: str
    b: str | None = None
    voice: str = "en-US-AriaNeural"


# ---- Health & Audio Serving ----

@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "version": "1.1.1",
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "plugins": storage.get_public_settings()["configured"],
    }


@app.get("/api/audio/{filename}")
def serve_audio(filename: str) -> FileResponse:
    safe_name = Path(filename).name
    path = storage.AUDIO_DIR / safe_name
    if not path.exists():
        raise HTTPException(status_code=404, detail="音频文件不存在")
    return FileResponse(path, media_type="audio/wav", filename=safe_name)


# ---- V1.1.1 Audio Take Splitting & Groq ASR (sync def -> FastAPI threadpool) ----

@app.post("/api/audio/detect-segments")
def detect_audio_segments(
    audio: UploadFile = File(...),
    ref_duration: float = Form(0.0),
) -> dict[str, Any]:
    extracted_from_video = is_video_filename(audio.filename)
    try:
        wav_name, duration = _save_upload_as_wav(audio, prefix="tmp")
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    wav_path = storage.AUDIO_DIR / wav_name
    segments = detect_speech_segments(wav_path, min_silence_sec=1.0, ref_duration=ref_duration)

    recommended_index = 1
    if segments and ref_duration > 0:
        best = min(segments, key=lambda s: abs(s["duration"] - ref_duration))
        recommended_index = best["index"]

    return {
        "audio_file": wav_name,
        "audio_url": f"/api/audio/{wav_name}",
        "total_duration": duration,
        "multi_take": len(segments) > 1,
        "segments": segments,
        "recommended_index": recommended_index,
        "extracted_from_video": extracted_from_video,
    }


@app.post("/api/audio/transcribe")
def transcribe_audio_endpoint(
    start_sec: float = Form(-1.0),
    end_sec: float = Form(-1.0),
    audio_file: str = Form(""),
    audio: UploadFile | None = File(None),
) -> dict[str, Any]:
    settings = storage.get_all_settings()
    groq_key = settings.get("groq_api_key", "")
    groq_model = settings.get("groq_model", "whisper-large-v3-turbo")
    if not groq_key:
        raise HTTPException(status_code=400, detail="未配置 Groq API Key，请先前往「插件设置」填写。")

    cleanup_paths: list[Path] = []
    try:
        if audio_file:
            src_path = storage.AUDIO_DIR / Path(audio_file).name
            if not src_path.exists():
                raise HTTPException(status_code=404, detail="音频文件不存在，请重新选择")
            target_wav = src_path
        elif audio is not None:
            tmp_name, _ = _save_upload_as_wav(audio, prefix="asr")
            target_wav = storage.AUDIO_DIR / tmp_name
            cleanup_paths.append(target_wav)
        else:
            raise HTTPException(status_code=400, detail="请先上传音频文件")

        if start_sec >= 0 and end_sec > start_sec:
            crop_name = f"asr_crop_{uuid.uuid4().hex[:8]}.wav"
            crop_path = storage.AUDIO_DIR / crop_name
            trim_wav_segment(target_wav, crop_path, start_sec, end_sec, pad_sec=0.0)
            cleanup_paths.append(crop_path)
            target_wav = crop_path

        res = groq_asr.transcribe_audio(target_wav, api_key=groq_key, model=groq_model, language="en")
        if not res.get("ok"):
            raise HTTPException(status_code=400, detail=res.get("message", "Groq 转写失败"))
        return res
    finally:
        for p in cleanup_paths:
            p.unlink(missing_ok=True)


# ---- Materials ----

@app.get("/api/materials")
def list_materials() -> list[dict[str, Any]]:
    return storage.list_materials()


@app.post("/api/materials")
def create_material(
    title: str = Form(...),
    transcript: str = Form(""),
    tags: str = Form(""),
    start_sec: float = Form(-1.0),
    end_sec: float = Form(-1.0),
    audio_file: str = Form(""),
    asr_raw_json: str = Form(""),
    keep_temp: bool = Form(False),
    audio: UploadFile | None = File(None),
) -> dict[str, Any]:
    if not title.strip():
        raise HTTPException(status_code=400, detail="请填写材料标题")

    src_tmp_to_clean: Path | None = None
    if audio_file:
        src_path = storage.AUDIO_DIR / Path(audio_file).name
        if not src_path.exists():
            raise HTTPException(status_code=404, detail="已提取的临时音频不存在，请重新选择文件")
        if src_path.name.startswith("tmp_"):
            src_tmp_to_clean = src_path
        wav_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
        wav_path = storage.AUDIO_DIR / wav_name
        shutil.copy2(src_path, wav_path)
        duration = get_audio_duration(wav_path)
    elif audio is not None:
        try:
            wav_name, duration = _save_upload_as_wav(audio, prefix="ref")
        except RuntimeError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        wav_path = storage.AUDIO_DIR / wav_name
    else:
        raise HTTPException(status_code=400, detail="请先上传参考音频或视频文件")

    if start_sec >= 0 and end_sec > start_sec:
        cropped_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
        cropped_path = storage.AUDIO_DIR / cropped_name
        try:
            trim_wav_segment(wav_path, cropped_path, start_sec, end_sec, pad_sec=0.0)
        except (ValueError, RuntimeError) as exc:
            wav_path.unlink(missing_ok=True)
            cropped_path.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=str(exc))
        wav_path.unlink(missing_ok=True)
        wav_name = cropped_name
        duration = get_audio_duration(cropped_path)

    mat = storage.create_material(
        title=title.strip(),
        transcript=transcript.strip(),
        ref_audio_file=wav_name,
        duration=duration,
        tags=tags.strip(),
    )
    if src_tmp_to_clean is not None and src_tmp_to_clean.exists() and not keep_temp:
        src_tmp_to_clean.unlink(missing_ok=True)

    # Persist cropped raw Groq ASR payload (words/segments timestamps relative to clip start)
    if asr_raw_json.strip():
        try:
            asr_obj = json.loads(asr_raw_json)
            if isinstance(asr_obj, dict):
                crop_s = start_sec if (start_sec >= 0 and end_sec > start_sec) else 0.0
                crop_e = end_sec if (start_sec >= 0 and end_sec > start_sec) else duration + crop_s
                raw_words = []
                for w in (asr_obj.get("words") or []):
                    ws = float(w.get("start", 0.0))
                    we = float(w.get("end", ws))
                    mid = 0.5 * (ws + we)
                    if mid >= crop_s - 0.06 and mid <= crop_e + 0.06:
                        raw_words.append(
                            {
                                "word": w.get("word", ""),
                                "start": round(max(0.0, ws - crop_s), 3),
                                "end": round(max(0.0, we - crop_s), 3),
                            }
                        )
                raw_segs = []
                for seg in (asr_obj.get("segments") or []):
                    ss = float(seg.get("start", 0.0))
                    se = float(seg.get("end", ss))
                    if se >= crop_s and ss <= crop_e:
                        raw_segs.append(
                            {
                                "text": seg.get("text", ""),
                                "start": round(max(0.0, ss - crop_s), 3),
                                "end": round(max(0.0, min(se, crop_e) - crop_s), 3),
                            }
                        )
                storage.save_material_asr_raw(
                    mat["id"],
                    {
                        "text": transcript.strip() or asr_obj.get("text", ""),
                        "model": asr_obj.get("model", ""),
                        "words": raw_words,
                        "segments": raw_segs,
                        "source_crop": {"start_sec": round(crop_s, 3), "end_sec": round(crop_e, 3)},
                    },
                )
        except Exception:
            pass

    try:
        ref_p = storage.AUDIO_DIR / wav_name
        mat = _auto_transcribe_if_empty(mat["id"], ref_p, duration) or mat
    except Exception:
        pass

    try:
        mat = _analyze_and_cache_reference(mat["id"])
    except Exception:
        pass

    # Build Layer 1 deterministic study guide (0 API cost) immediately upon import
    try:
        fresh = storage.get_material(mat["id"])
        if fresh:
            ref_p = storage.AUDIO_DIR / fresh["ref_audio_file"]
            guide = build_deterministic_guide(
                wav_path=ref_p if ref_p.exists() else None,
                transcript=fresh.get("transcript", ""),
                ref_words=fresh.get("ref_words"),
                ref_azure=fresh.get("ref_azure"),
                ref_asr_raw=fresh.get("ref_asr_raw"),
            )
            mat = storage.save_material_guide(mat["id"], guide) or fresh
    except Exception:
        pass
    return mat


@app.get("/api/materials/{material_id}")
def get_material(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    return mat


@app.get("/api/materials/{material_id}/guide")
def get_material_guide(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    if mat.get("ref_guide"):
        return mat["ref_guide"]
    ref_p = storage.AUDIO_DIR / mat["ref_audio_file"]
    guide = build_deterministic_guide(
        wav_path=ref_p if ref_p.exists() else None,
        transcript=mat.get("transcript", ""),
        ref_words=mat.get("ref_words"),
        ref_azure=mat.get("ref_azure"),
        ref_asr_raw=mat.get("ref_asr_raw"),
    )
    storage.save_material_guide(material_id, guide)
    return guide


@app.post("/api/materials/{material_id}/guide/refresh")
def refresh_material_guide(material_id: int, body: GuideRefreshRequest | None = None) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    with_ai = bool(body.with_ai) if body else False
    prev_ai = (mat.get("ref_guide") or {}).get("ai_guide")
    ref_p = storage.AUDIO_DIR / mat["ref_audio_file"]

    # If transcript is missing (e.g. older imported clip), auto-transcribe via Groq first
    if not (mat.get("transcript") or "").strip():
        mat = _auto_transcribe_if_empty(material_id, ref_p, mat.get("duration", 0.0)) or mat
        if not (mat.get("transcript") or "").strip():
            raise HTTPException(
                status_code=400,
                detail="该材料暂无英文原稿，且未配置 Groq API Key 或转写失败，请先配置 Groq Key 或在材料库补充原稿。",
            )

    # Ensure Azure + Parselmouth reference cache is populated if Azure is configured AND external consent granted (P0-3)
    settings_check = storage.get_all_settings()
    if not mat.get("ref_words") and topic_service.has_external_consent(settings_check, "tts"):
        try:
            mat = _analyze_and_cache_reference(material_id)
        except Exception:
            pass

    guide = build_deterministic_guide(
        wav_path=ref_p if ref_p.exists() else None,
        transcript=mat.get("transcript", ""),
        ref_words=mat.get("ref_words"),
        ref_azure=mat.get("ref_azure"),
        ref_asr_raw=mat.get("ref_asr_raw"),
    )
    if with_ai:
        settings = storage.get_all_settings()
        # R06 fix: never send reference audio/text to Gemini for background guide unless external consent is granted!
        if settings.get("gemini_api_key") and topic_service.has_external_consent(settings, "llm"):
            ai_res = generate_ai_reading_guide(
                wav_path=ref_p,
                title=mat["title"],
                transcript=mat.get("transcript", ""),
                guide=guide,
                settings=settings,
            )
            if ai_res.get("ok"):
                guide["ai_guide"] = ai_res
                apply_ai_intonation_calibration(guide, ai_res)
            elif not guide.get("groups"):
                raise HTTPException(status_code=400, detail=ai_res.get("message", "生成原声导读失败"))
    elif prev_ai:
        guide["ai_guide"] = prev_ai
        apply_ai_intonation_calibration(guide, prev_ai)
    storage.save_material_guide(material_id, guide)
    return guide


@app.post("/api/materials/{material_id}/drill-compare")
def drill_compare_phrase(
    material_id: int,
    start_sec: float = Form(...),
    end_sec: float = Form(...),
    reference_text: str = Form(...),
    use_azure: bool = Form(True),
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    """
    Lightweight sentence / thought-group drill comparison (no DB session clutter):
    Slices the reference material to [start_sec, end_sec], runs local prosody + Azure word/phoneme scoring,
    and returns instant playable A/B audio URLs + per-word IPA scores + top 3 issues.
    """
    from backend.core.ipa_dict import enrich_azure_words_with_ipa

    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="参考材料不存在")
    ref_src = storage.AUDIO_DIR / mat["ref_audio_file"]
    if not ref_src.exists():
        raise HTTPException(status_code=404, detail="参考音频文件丢失")
    if end_sec <= start_sec or start_sec < 0:
        raise HTTPException(status_code=400, detail="无效的句段起止时间")

    pad_s = max(0.0, start_sec - 0.10)
    pad_e = min(float(mat.get("duration") or end_sec + 0.15), end_sec + 0.14)
    ref_slice_name = f"tmp_drill_ref_{uuid.uuid4().hex[:10]}.wav"
    ref_slice_wav = storage.AUDIO_DIR / ref_slice_name
    try:
        trim_wav_segment(ref_src, ref_slice_wav, pad_s, pad_e, pad_sec=0.0)
        ref_dur = get_audio_duration(ref_slice_wav)
    except (ValueError, RuntimeError) as exc:
        ref_slice_wav.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"截取参考句段失败：{exc}")

    try:
        usr_wav_name, usr_dur = _save_upload_as_wav(audio, prefix="tmp_drill_usr")
    except RuntimeError as exc:
        ref_slice_wav.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc))
    usr_wav = storage.AUDIO_DIR / usr_wav_name

    # Validate user recording quality only (do NOT block short-sentence Azure scoring on 1.5x duration ratio,
    # because 0.7s of leading/trailing silence on a 2.5s phrase easily exceeds 1.5x!)
    usr_quality = validate_audio_quality(usr_wav)
    prosody = analyze_dual_tracks(ref_slice_wav, usr_wav)
    summary = prosody["summary"]

    settings = storage.get_all_settings()
    azure_ready = bool(settings.get("azure_speech_key") and settings.get("azure_speech_region"))
    azure_result: dict[str, Any] | None = None
    word_alignment: list[dict[str, Any]] = []
    word_prosody_issues: list[dict[str, Any]] = []

    if not usr_quality["ok"]:
        azure_result = {
            "enabled": False,
            "reason": usr_quality.get("message") or "未检测到有效人声，请靠近麦克风重录。",
        }
    elif use_azure and azure_ready and reference_text.strip():
        azure_result = azure_eval.evaluate_pronunciation(
            wav_path=usr_wav,
            reference_text=reference_text.strip(),
            speech_key=settings["azure_speech_key"],
            speech_region=settings["azure_speech_region"],
        )
        # Reuse cached ref_words inside [start_sec, end_sec] (zero extra Azure quota on reference!)
        cached_ref_words = [
            w for w in (mat.get("ref_words") or [])
            if float(w.get("offset_sec", 0.0)) >= start_sec - 0.15
            and float(w.get("offset_sec", 0.0)) <= end_sec + 0.15
        ]
        if azure_result.get("enabled") and azure_result.get("words") and cached_ref_words:
            shifted_ref = [
                {
                    **rw,
                    "offset_sec": max(0.0, round(float(rw.get("offset_sec", 0.0)) - pad_s, 3)),
                    "end_sec": max(0.0, round(float(rw.get("end_sec", 0.0)) - pad_s, 3)),
                }
                for rw in cached_ref_words
            ]
            user_words = extract_word_prosody_features(usr_wav, azure_result["words"])
            word_alignment, word_prosody_issues = align_and_diagnose_word_prosody(shifted_ref, user_words)

        azure_result = enrich_azure_words_with_ipa(azure_result, ref_azure=mat.get("ref_azure"), word_alignment=word_alignment)
    elif use_azure:
        azure_result = {
            "enabled": False,
            "reason": "未配置 Azure Speech Key，当前仅显示 Gemini 听音点评。",
        }

    top_issues = filter_top_issues(
        prosody_issues=prosody["prosody_issues"],
        azure_result=azure_result,
        word_alignment=word_alignment,
        word_prosody_issues=word_prosody_issues,
        ref_azure=mat.get("ref_azure"),
        prosody_summary=summary,
        top_k=5,
        focus_k=3,
    )

    # Also run fast Gemini single-sentence native-audio coaching when Gemini key is configured
    gemini_feedback: dict[str, Any] | None = None
    if usr_quality["ok"] and settings.get("gemini_api_key"):
        try:
            gemini_feedback = gemini_coach.drill_sentence_audio_coach(
                ref_wav=ref_slice_wav,
                user_wav=usr_wav,
                reference_text=reference_text.strip(),
                azure_result=azure_result,
                settings=settings,
            )
        except Exception:
            gemini_feedback = None

    return {
        "ok": True,
        "ref_audio_url": f"/api/audio/{ref_slice_name}",
        "user_audio_url": f"/api/audio/{usr_wav_name}",
        "ref_duration": ref_dur,
        "user_duration": usr_dur,
        "reference_text": reference_text.strip(),
        "prosody_summary": summary,
        "azure": azure_result,
        "top_issues": top_issues,
        "gemini_feedback": gemini_feedback,
    }


@app.post("/api/materials/{material_id}/transfer-challenge")
def material_transfer_challenge(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    if not (mat.get("transcript") or "").strip():
        raise HTTPException(status_code=400, detail="该材料缺少英文原稿，无法生成迁移挑战")
    settings = storage.get_all_settings()
    res = gemini_coach.generate_transfer_challenge(mat["title"], mat["transcript"], settings)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "生成迁移挑战失败"))
    return res


@app.post("/api/materials/{material_id}/transfer-eval")
def material_transfer_eval(
    material_id: int,
    scenario_cn: str = Form(...),
    target_chunks: str = Form("[]"),
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    try:
        chunks = json.loads(target_chunks) if target_chunks else []
        if not isinstance(chunks, list):
            chunks = []
    except Exception:
        chunks = []

    wav_name, _ = _save_upload_as_wav(audio, prefix="tmp_tx")
    wav_path = storage.AUDIO_DIR / wav_name
    try:
        settings = storage.get_all_settings()
        res = gemini_coach.evaluate_transfer_speech(
            user_wav=wav_path,
            scenario_cn=scenario_cn,
            target_chunks=[str(c) for c in chunks],
            settings=settings,
        )
        if not res.get("ok"):
            raise HTTPException(status_code=400, detail=res.get("message", "口语点评失败"))
        return res
    finally:
        wav_path.unlink(missing_ok=True)


@app.patch("/api/materials/{material_id}")
def update_material(material_id: int, body: MaterialUpdate) -> dict[str, Any]:
    old = storage.get_material(material_id)
    if not old:
        raise HTTPException(status_code=404, detail="材料不存在")

    transcript_changed = (
        body.transcript is not None
        and body.transcript.strip() != old.get("transcript", "").strip()
    )
    # V1.2.1 fix: if historical sessions exist and transcript changed, FORK a new material
    # so existing sessions' transcripts and word alignments remain immutable!
    if transcript_changed and storage.count_sessions_for_material(material_id) > 0:
        new_title = (body.title.strip() if body.title is not None and body.title.strip() else f"{old['title']} (修订稿)")
        created = storage.create_material(
            title=new_title,
            transcript=body.transcript.strip(),  # type: ignore[union-attr]
            ref_audio_file=old["ref_audio_file"],
            duration=old["duration"],
            tags=body.tags.strip() if body.tags is not None else old["tags"],
        )
        try:
            created = _analyze_and_cache_reference(created["id"])
        except Exception:
            pass
        created["forked_from_id"] = material_id
        return created

    mat = storage.update_material(material_id, body.title, body.transcript, body.tags)
    if mat and transcript_changed:
        storage.save_material_ref_cache(material_id, None, None)
        try:
            mat = _analyze_and_cache_reference(material_id)
        except Exception:
            pass
    return mat  # type: ignore[return-value]


@app.get("/api/materials/{material_id}/segments")
def get_material_segments(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    ref_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
    if not ref_wav.exists():
        raise HTTPException(status_code=404, detail="参考音频文件不存在")
    segments = detect_speech_segments(ref_wav, min_silence_sec=1.0)
    return {
        "material_id": material_id,
        "total_duration": mat["duration"],
        "multi_take": len(segments) > 1,
        "segments": segments,
    }


@app.post("/api/materials/{material_id}/crop")
def crop_material(material_id: int, body: CropRequest) -> dict[str, Any]:
    """
    V1.1.1 version protection: if the material already has practice sessions,
    create a NEW cropped material instead of mutating old sessions' reference audio!
    """
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    if body.end_sec <= body.start_sec or body.start_sec < 0:
        raise HTTPException(status_code=400, detail="无效的裁剪时间区间")

    old_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
    if not old_wav.exists():
        raise HTTPException(status_code=404, detail="参考音频文件不存在")

    new_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
    new_wav = storage.AUDIO_DIR / new_name
    try:
        trim_wav_segment(old_wav, new_wav, body.start_sec, body.end_sec, pad_sec=0.0)
    except (ValueError, RuntimeError) as exc:
        new_wav.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc))
    new_dur = get_audio_duration(new_wav)

    existing_sessions = storage.count_sessions_for_material(material_id)
    if existing_sessions > 0:
        new_title = f"{mat['title']} (单遍 {new_dur:.1f}s)"
        created = storage.create_material(
            title=new_title,
            transcript=mat["transcript"],
            ref_audio_file=new_name,
            duration=new_dur,
            tags=mat["tags"],
        )
        try:
            created = _analyze_and_cache_reference(created["id"])
        except Exception:
            pass
        created["forked_from_id"] = material_id
        return created

    # No historical sessions: safe to replace in place and unlink old wav
    storage.update_material(material_id, ref_audio_file=new_name, duration=new_dur)
    storage.save_material_ref_cache(material_id, None, None)
    old_wav.unlink(missing_ok=True)
    try:
        updated = _analyze_and_cache_reference(material_id)
    except Exception:
        updated = storage.get_material(material_id)
    return updated  # type: ignore[return-value]


@app.post("/api/materials/{material_id}/analyze-ref")
def analyze_material_ref(material_id: int) -> dict[str, Any]:
    return _analyze_and_cache_reference(material_id)


@app.delete("/api/materials/{material_id}")
def delete_material(material_id: int) -> dict[str, Any]:
    ok = storage.delete_material(material_id)
    if not ok:
        raise HTTPException(status_code=404, detail="材料不存在")
    return {"ok": True}


# ---- Sessions & Comparison ----

@app.get("/api/sessions")
def list_sessions(material_id: int | None = None, limit: int = 50) -> list[dict[str, Any]]:
    return storage.list_sessions(material_id=material_id, limit=limit)


@app.get("/api/sessions/{session_id}")
def get_session(session_id: int) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    return s


@app.delete("/api/sessions/{session_id}")
def delete_session(session_id: int) -> dict[str, Any]:
    ok = storage.delete_session(session_id)
    if not ok:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    return {"ok": True}


@app.post("/api/compare")
def compare_recording(
    material_id: int = Form(...),
    use_azure: bool = Form(True),
    start_sec: float = Form(-1.0),
    end_sec: float = Form(-1.0),
    audio_file: str = Form(""),
    unit_id: str = Form(""),
    drill_id: str = Form(""),
    attempt_id: str = Form(""),
    audio: UploadFile | None = File(None),
) -> dict[str, Any]:
    # R04 fix: topic mode MUST validate ownership + atomically reserve attempt_id BEFORE processing audio/Azure!
    topic_mode = bool(unit_id or drill_id)
    attempt_reserved = False
    if topic_mode:
        if not (unit_id and drill_id):
            raise HTTPException(status_code=400, detail="主题模式对比需要同时提供 unit_id 与 drill_id")
        if not attempt_id:
            raise HTTPException(status_code=400, detail="主题模式对比必须提供 attempt_id")
        from backend.db import topics as topics_db
        u_check = topics_db.get_unit(unit_id)
        if not u_check:
            raise HTTPException(status_code=404, detail="主题单元不存在")
        drills = (u_check.get("snapshot") or {}).get("drills") or []
        if not any(d.get("id") == drill_id and int(d.get("material_id", -1)) == int(material_id) for d in drills):
            raise HTTPException(status_code=400, detail="该材料不属于当前主题精修任务")

        res_state, existing_sid = topic_service.reserve_compare_attempt(
            attempt_id=attempt_id,
            unit_id=unit_id,
            drill_id=drill_id,
            material_id=material_id,
        )
        if res_state == "conflict":
            raise HTTPException(status_code=409, detail="相同的 attempt_id 被用于不同的主题或材料，请重新提交")
        if res_state == "in_progress":
            raise HTTPException(status_code=409, detail="相同的对比请求正在处理中，请稍候刷新")
        if res_state == "hit" and existing_sid is not None:
            existing_sess = storage.get_session(existing_sid)
            if existing_sess:
                return existing_sess
        attempt_reserved = True

    user_wav: Path | None = None
    try:
        mat = storage.get_material(material_id)
        if not mat:
            raise HTTPException(status_code=404, detail="所选参考材料不存在")

        ref_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
        if not ref_wav.exists():
            raise HTTPException(status_code=404, detail="参考音频文件丢失")

        src_tmp_to_clean: Path | None = None
        if audio_file:
            src_path = storage.AUDIO_DIR / Path(audio_file).name
            if not src_path.exists():
                raise HTTPException(status_code=404, detail="待对比的临时录音不存在，请重新上传")
            if src_path.name.startswith("tmp_"):
                src_tmp_to_clean = src_path
            user_wav_name = f"usr_{uuid.uuid4().hex[:10]}.wav"
            user_wav = storage.AUDIO_DIR / user_wav_name
            if start_sec >= 0 and end_sec > start_sec:
                trim_wav_segment(src_path, user_wav, start_sec, end_sec, pad_sec=0.0)
            else:
                shutil.copy2(src_path, user_wav)
            user_dur = get_audio_duration(user_wav)
        elif audio is not None:
            try:
                raw_wav_name, raw_dur = _save_upload_as_wav(audio, prefix="usr")
            except RuntimeError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            raw_wav = storage.AUDIO_DIR / raw_wav_name
            if start_sec >= 0 and end_sec > start_sec:
                user_wav_name = f"usr_{uuid.uuid4().hex[:10]}.wav"
                user_wav = storage.AUDIO_DIR / user_wav_name
                trim_wav_segment(raw_wav, user_wav, start_sec, end_sec, pad_sec=0.0)
                raw_wav.unlink(missing_ok=True)
                user_dur = get_audio_duration(user_wav)
            else:
                user_wav_name = raw_wav_name
                user_wav = raw_wav
                user_dur = raw_dur
        else:
            raise HTTPException(status_code=400, detail="请先录制或上传模仿音频")

        # 1. Local quality validation + prosody analysis + unrounded [0.65x, 1.50x] circuit breaker
        prosody = analyze_dual_tracks(ref_wav, user_wav)
        summary = prosody["summary"]
        comparable = bool(summary.get("can_compare_global", True))

        # 2. Optional Azure Speech ONLY when audio quality & duration ratio are comparable!
        settings = storage.get_all_settings()
        azure_result: dict[str, Any] | None = None
        word_alignment: list[dict[str, Any]] = []
        word_prosody_issues: list[dict[str, Any]] = []

        azure_ready = bool(settings.get("azure_speech_key") and settings.get("azure_speech_region"))
        if not comparable:
            azure_result = {
                "enabled": False,
                "reason": summary.get("duration_warning") or "音频不可比，已自动跳过云端评估以避免误诊与额度浪费。",
            }
        elif use_azure and azure_ready:
            if not mat.get("ref_words") and mat.get("transcript", "").strip():
                mat = _analyze_and_cache_reference(material_id)

            azure_result = azure_eval.evaluate_pronunciation(
                wav_path=user_wav,
                reference_text=mat["transcript"],
                speech_key=settings["azure_speech_key"],
                speech_region=settings["azure_speech_region"],
            )

            if azure_result.get("enabled") and azure_result.get("words") and mat.get("ref_words"):
                user_words = extract_word_prosody_features(user_wav, azure_result["words"])
                word_alignment, word_prosody_issues = align_and_diagnose_word_prosody(
                    mat["ref_words"], user_words
                )
        elif use_azure:
            azure_result = {
                "enabled": False,
                "reason": "未配置 Azure Speech Key，当前为纯本地韵律对比模式。",
            }

        # Return all actionable issues (up to 30), with top 5 diverse items marked is_focus=True
        top_issues = filter_top_issues(
            prosody_issues=prosody["prosody_issues"],
            azure_result=azure_result,
            word_alignment=word_alignment,
            word_prosody_issues=word_prosody_issues,
            ref_azure=mat.get("ref_azure"),
            prosody_summary=summary,
            top_k=30,
            focus_k=5,
        )

        if unit_id and drill_id:
            conn = storage.get_conn()
            try:
                session = storage.create_session_in_conn(
                    conn=conn,
                    material_id=material_id,
                    user_audio_file=user_wav_name,
                    user_duration=user_dur,
                    prosody=prosody,
                    azure=azure_result,
                    top_issues=top_issues,
                    word_alignment=word_alignment,
                )
                topic_service.attach_compare_session_in_conn(
                    conn=conn,
                    unit_id=unit_id,
                    drill_id=drill_id,
                    material_id=material_id,
                    attempt_id=attempt_id,
                    session_id=int(session["id"]),
                )
                conn.commit()
                attempt_reserved = False
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
        else:
            session = storage.create_session(
                material_id=material_id,
                user_audio_file=user_wav_name,
                user_duration=user_dur,
                prosody=prosody,
                azure=azure_result,
                top_issues=top_issues,
                word_alignment=word_alignment,
            )

        # Clean up temporary detect-segments file once persisted
        if src_tmp_to_clean is not None and src_tmp_to_clean.exists():
            src_tmp_to_clean.unlink(missing_ok=True)

        return session
    except Exception:
        if attempt_reserved:
            topic_service.release_compare_attempt(attempt_id)
        if user_wav is not None and user_wav.exists():
            user_wav.unlink(missing_ok=True)
        raise


@app.patch("/api/sessions/{session_id}")
def update_session(session_id: int, body: SessionTextUpdate) -> dict[str, Any]:
    s = storage.update_session_text(
        session_id,
        feedback_md=body.feedback_md,
        next_story_md=body.next_story_md,
        notes=body.notes,
    )
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    return s


@app.patch("/api/sessions/{session_id}/verdict")
def update_session_verdict(session_id: int, body: IssueVerdictUpdate) -> dict[str, Any]:
    s = storage.update_session_verdict(session_id, body.issue_id, body.verdict)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    return s


@app.post("/api/sessions/{session_id}/reanalyze")
def reanalyze_session(session_id: int, body: ReanalyzeRequest | None = None) -> dict[str, Any]:
    """Re-run local prosody, word alignment, and Top 5 ranking on an existing session.
    Defaults to refresh_azure=False so it reuses cached Azure results (zero extra quota!)."""
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    mat = storage.get_material(s["material_id"])
    if not mat:
        raise HTTPException(status_code=404, detail="对应参考材料不存在")

    user_audio_name = Path(s.get("user_audio_url") or "").name
    ref_wav = (storage.AUDIO_DIR / Path(mat["ref_audio_file"]).name).resolve()
    user_wav = (storage.AUDIO_DIR / user_audio_name).resolve()
    audio_root = storage.AUDIO_DIR.resolve()
    if (
        not user_audio_name
        or audio_root not in ref_wav.parents
        or audio_root not in user_wav.parents
        or not ref_wav.exists()
        or not user_wav.exists()
    ):
        raise HTTPException(status_code=404, detail="音频文件缺失，无法重跑诊断")

    refresh_azure = bool(body.refresh_azure) if body else False
    prosody = analyze_dual_tracks(ref_wav, user_wav)
    summary = prosody["summary"]
    comparable = bool(summary.get("can_compare_global", True))

    settings = storage.get_all_settings()
    azure_ready = bool(settings.get("azure_speech_key") and settings.get("azure_speech_region"))
    azure_result: dict[str, Any] | None = s.get("azure")
    word_alignment: list[dict[str, Any]] = []
    word_prosody_issues: list[dict[str, Any]] = []

    if not comparable:
        azure_result = {
            "enabled": False,
            "reason": summary.get("duration_warning") or "音频不可比，已跳过诊断。",
        }
    elif refresh_azure:
        if not azure_ready:
            raise HTTPException(status_code=400, detail="未配置 Azure Speech Key，无法刷新云端打分")
        if not mat.get("transcript", "").strip():
            raise HTTPException(status_code=400, detail="参考材料缺少英文原稿，无法刷新 Azure 打分")
        if not mat.get("ref_words"):
            mat = _analyze_and_cache_reference(mat["id"])
        azure_result = azure_eval.evaluate_pronunciation(
            wav_path=user_wav,
            reference_text=mat["transcript"],
            speech_key=settings["azure_speech_key"],
            speech_region=settings["azure_speech_region"],
        )
    elif azure_result and azure_result.get("enabled") and not mat.get("ref_words") and mat.get("transcript", "").strip() and azure_ready:
        # Opportunistically cache ref_words if missing while keeping cached user Azure
        mat = _analyze_and_cache_reference(mat["id"])

    if comparable and azure_result and azure_result.get("enabled") and azure_result.get("words") and mat.get("ref_words"):
        user_words = extract_word_prosody_features(user_wav, azure_result["words"])
        word_alignment, word_prosody_issues = align_and_diagnose_word_prosody(
            mat["ref_words"], user_words
        )

    top_issues = filter_top_issues(
        prosody_issues=prosody["prosody_issues"],
        azure_result=azure_result,
        word_alignment=word_alignment,
        word_prosody_issues=word_prosody_issues,
        ref_azure=mat.get("ref_azure"),
        prosody_summary=summary,
        top_k=30,
        focus_k=5,
    )

    updated = storage.update_session_analysis(
        session_id=session_id,
        prosody=prosody,
        azure=azure_result,
        top_issues=top_issues,
        word_alignment=word_alignment,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    return updated


@app.post("/api/sessions/{session_id}/prompt")
def get_session_prompt(session_id: int, body: PromptRequest) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    if body.kind == "next_story":
        filtered_issues = _filter_non_false_positive_issues(s)
        recent = [m["label"] for m in storage.get_frequent_mistakes(limit=6)]
        text = build_next_story_prompt(
            transcript=s["material_transcript"],
            top_issues=filtered_issues,
            recent_mistakes=recent,
        )
    elif body.kind == "siyuan_md":
        mat = storage.get_material(s["material_id"])
        habits = storage.get_phoneme_habit_stats(limit=6).get("habits", [])
        mistakes = storage.get_frequent_mistakes(limit=8)
        date_str = datetime.now().strftime("%Y-%m-%d")
        header_md = build_siyuan_chapter_header(
            date_str=date_str,
            title=s["material_title"],
            transcript=s["material_transcript"],
            common_habits=habits,
            frequent_mistakes=mistakes,
            guide=mat.get("study_guide") if mat else None,
        )
        section_md = build_siyuan_markdown(
            title=s["material_title"],
            transcript=s["material_transcript"],
            prosody_summary=s["prosody"]["summary"],
            top_issues=_filter_non_false_positive_issues(s),
            feedback_markdown=s["feedback_md"],
            next_story_markdown=s["next_story_md"],
            azure_result=s["azure"],
            time_label=datetime.now().strftime("%H:%M"),
        )
        text = header_md + "\n\n---\n\n" + section_md
    else:
        mat = storage.get_material(s["material_id"])
        text = build_coaching_prompt(
            title=s["material_title"],
            transcript=s["material_transcript"],
            prosody_summary=s["prosody"]["summary"],
            top_issues=s["top_issues"],
            azure_result=s["azure"],
            word_alignment=s.get("word_alignment"),
            ref_azure=mat.get("ref_azure") if mat else None,
        )
    return {"kind": body.kind, "text": text}


@app.post("/api/sessions/{session_id}/ai-generate")
def ai_generate(session_id: int, body: GenerateAIRequest) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    settings = storage.get_all_settings()
    audio_parts: list[tuple[bytes, str, str]] | None = None
    audio_clip_labels: list[str] | None = None

    def _build_and_call(parts: list[tuple[bytes, str, str]] | None, labels: list[str] | None) -> dict[str, Any]:
        if body.kind == "next_story":
            filtered_issues = _filter_non_false_positive_issues(s)
            recent = [m["label"] for m in storage.get_frequent_mistakes(limit=6)]
            prompt = build_next_story_prompt(
                transcript=s["material_transcript"],
                top_issues=filtered_issues,
                recent_mistakes=recent,
            )
            return llm_client.generate_text(prompt, settings)

        mat = storage.get_material(s["material_id"])
        prompt = build_coaching_prompt(
            title=s["material_title"],
            transcript=s["material_transcript"],
            prosody_summary=s["prosody"]["summary"],
            top_issues=s["top_issues"],
            azure_result=s["azure"],
            word_alignment=s.get("word_alignment"),
            ref_azure=mat.get("ref_azure") if mat else None,
            audio_clip_labels=labels,
        )
        return llm_client.generate_text(prompt, settings, audio_parts=parts)

    if body.kind == "coaching" and body.attach_audio:
        if not settings.get("gemini_api_key"):
            raise HTTPException(status_code=400, detail="音频双锚定诊断需要配置 Gemini API Key（支持原生音频输入）")
        mat = storage.get_material(s["material_id"])
        user_audio_name = Path(s.get("user_audio_url") or "").name
        ref_wav = (storage.AUDIO_DIR / Path(mat["ref_audio_file"]).name).resolve() if mat else None
        user_wav = (storage.AUDIO_DIR / user_audio_name).resolve()
        audio_root = storage.AUDIO_DIR.resolve()
        if not (
            ref_wav
            and audio_root in ref_wav.parents
            and audio_root in user_wav.parents
            and ref_wav.exists()
            and user_wav.exists()
        ):
            raise HTTPException(status_code=404, detail="音频文件缺失，无法切片发送")

        # Determine up to 2 target words/boundaries to clip
        align_by_u = {
            int(p["user_idx"]): p
            for p in (s.get("word_alignment") or [])
            if p.get("user_idx") is not None
        }
        az_words = ((s.get("azure") or {}).get("words") or [])
        targets: list[dict[str, Any]] = []
        if body.focus_user_indices:
            for raw_idx in body.focus_user_indices[:2]:
                u_idx = int(raw_idx)
                pair = align_by_u.get(u_idx)
                w = az_words[u_idx] if 0 <= u_idx < len(az_words) else None
                if pair:
                    targets.append(
                        {
                            "label": pair.get("word") or (w.get("word") if w else f"#{u_idx}"),
                            "rs": pair["ref_start_sec"],
                            "re": pair["ref_end_sec"],
                            "us": pair["user_start_sec"],
                            "ue": pair["user_end_sec"],
                        }
                    )
                elif w:
                    us = float(w.get("offset_sec", 0.0))
                    ue = us + float(w.get("duration_sec", 0.4))
                    targets.append({"label": w.get("word", f"#{u_idx}"), "rs": us, "re": ue, "us": us, "ue": ue})
        else:
            focus_list = [i for i in (s.get("top_issues") or []) if i.get("is_focus", True)] or (s.get("top_issues") or [])
            for item in focus_list:
                if len(targets) >= 2:
                    break
                if item.get("category") == "epenthesis_stop" and item.get("occurrences"):
                    o = item["occurrences"][0]
                    targets.append(
                        {
                            "label": o["phrase"],
                            "rs": o["start_sec"],
                            "re": o["end_sec"],
                            "us": o["user_start_sec"],
                            "ue": o["user_end_sec"],
                        }
                    )
                elif item.get("word"):
                    targets.append(
                        {
                            "label": item["word"],
                            "rs": item["start_sec"],
                            "re": item["end_sec"],
                            "us": item.get("user_start_sec", item["start_sec"]),
                            "ue": item.get("user_end_sec", item["end_sec"]),
                        }
                    )

        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            audio_parts = []
            audio_clip_labels = []
            pad = 0.25
            for idx, tgt in enumerate(targets, 1):
                r_clip = td_path / f"ref_{idx}.wav"
                u_clip = td_path / f"usr_{idx}.wav"
                try:
                    trim_wav_segment(ref_wav, r_clip, max(0.0, tgt["rs"] - pad), tgt["re"] + pad, pad_sec=0.0)
                    trim_wav_segment(user_wav, u_clip, max(0.0, tgt["us"] - pad), tgt["ue"] + pad, pad_sec=0.0)
                    r_label = f"片段{idx}-标准原声：{tgt['label']}"
                    u_label = f"片段{idx}-我的模仿：{tgt['label']}"
                    audio_parts.append((r_clip.read_bytes(), "audio/wav", r_label))
                    audio_parts.append((u_clip.read_bytes(), "audio/wav", u_label))
                    audio_clip_labels.append(f"{r_label} ↔ {u_label}")
                except Exception:
                    continue
            res = _build_and_call(audio_parts or None, audio_clip_labels or None)
    else:
        res = _build_and_call(None, None)

    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "AI 生成失败"))

    if body.kind == "next_story":
        updated = storage.update_session_text(session_id, next_story_md=res["text"])
    else:
        updated = storage.update_session_text(session_id, feedback_md=res["text"])

    return {
        "ok": True,
        "provider": res["provider"],
        "model": res["model"],
        "audio_attached": bool(res.get("audio_attached")),
        "text": res["text"],
        "session": updated,
    }


class VoiceReviewRequest(BaseModel):
    provider: str = "auto"  # "openai" | "gemini" | "auto"
    voice: str | None = None
    force: bool = False


class VoiceReviewStarUpdate(BaseModel):
    starred: bool


def _sync_voice_review_to_archive(s: dict[str, Any], rev: dict[str, Any]) -> dict[str, Any]:
    if not rev or not rev.get("audio_url"):
        return rev
    try:
        note = storage.upsert_voice_review_note(
            session_id=int(s["id"]),
            material_id=int(s["material_id"]),
            material_title=str(s.get("material_title") or ""),
            provider=str(rev.get("provider") or "openai"),
            llm_model=str(rev.get("llm_model") or ""),
            tts_voice=str(rev.get("tts_voice") or ""),
            audio_url=str(rev["audio_url"]),
            duration_sec=float(rev.get("duration_sec") or 0.0),
            headline_zh=str(rev.get("headline_zh") or ""),
            strength_zh=str(rev.get("strength_zh") or ""),
            focus_points=rev.get("focus_points") if isinstance(rev.get("focus_points"), list) else [],
            skip_note_zh=str(rev.get("skip_note_zh") or ""),
            spoken_script=str(rev.get("spoken_script") or ""),
        )
        rev["note_id"] = note["id"]
        rev["starred"] = note["starred"]
    except Exception:
        pass
    return rev


@app.get("/api/voice-reviews")
def list_voice_review_archives(starred_only: bool = False, limit: int = 80) -> dict[str, Any]:
    items = storage.list_voice_review_notes(starred_only=starred_only, limit=max(1, min(200, limit)))
    return {"ok": True, "items": items}


@app.patch("/api/voice-reviews/{note_id}")
def patch_voice_review_archive(note_id: int, body: VoiceReviewStarUpdate) -> dict[str, Any]:
    updated = storage.toggle_voice_review_star(note_id, body.starred)
    if not updated:
        raise HTTPException(status_code=404, detail="该条语音点评存档不存在")
    return {"ok": True, "item": updated}


@app.delete("/api/voice-reviews/{note_id}")
def delete_voice_review_archive(note_id: int) -> dict[str, Any]:
    ok = storage.delete_voice_review_note(note_id)
    if not ok:
        raise HTTPException(status_code=404, detail="该条语音点评存档不存在")
    return {"ok": True}


@app.get("/api/sessions/{session_id}/voice-review")
def get_session_voice_review(session_id: int) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    settings = storage.get_all_settings()
    default_provider = (
        "openai"
        if (settings.get("openai_api_key") or "").strip()
        else ("gemini" if (settings.get("gemini_api_key") or "").strip() else "openai")
    )
    reviews = gemini_coach.get_all_cached_session_voice_reviews(
        session_id=session_id,
        out_dir=storage.AUDIO_DIR,
    )
    for k in ("openai", "gemini"):
        if reviews.get(k):
            reviews[k] = _sync_voice_review_to_archive(s, reviews[k])
    active = reviews.get(default_provider) or reviews.get("openai") or reviews.get("gemini")
    resp: dict[str, Any] = {
        "ok": True,
        "exists": bool(active),
        "default_provider": default_provider,
        "reviews": reviews,
    }
    if active:
        resp.update(active)
        resp["reviews"] = reviews
        resp["default_provider"] = default_provider
    return resp


@app.post("/api/sessions/{session_id}/voice-review")
def session_voice_review(session_id: int, body: VoiceReviewRequest | None = None) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    mat = storage.get_material(s["material_id"])
    if not mat:
        raise HTTPException(status_code=404, detail="对应参考材料不存在")

    audio_root = storage.AUDIO_DIR.resolve()
    ref_wav = (storage.AUDIO_DIR / Path(mat["ref_audio_file"]).name).resolve()
    usr_wav = (storage.AUDIO_DIR / Path(s["user_audio_url"]).name).resolve()
    if not (
        audio_root in ref_wav.parents
        and audio_root in usr_wav.parents
        and ref_wav.exists()
        and usr_wav.exists()
    ):
        raise HTTPException(status_code=404, detail="音频文件缺失，无法生成语音点评")

    settings = storage.get_all_settings()
    phoneme_habits = storage.get_phoneme_habit_stats(limit=6)
    res = gemini_coach.generate_session_voice_review(
        session_id=session_id,
        ref_wav=ref_wav,
        user_wav=usr_wav,
        title=s["material_title"],
        transcript=s["material_transcript"],
        prosody_summary=(s.get("prosody") or {}).get("summary"),
        top_issues=_filter_non_false_positive_issues(s),
        azure_result=s.get("azure"),
        phoneme_habits=phoneme_habits,
        settings=settings,
        out_dir=storage.AUDIO_DIR,
        provider=body.provider if body else "auto",
        voice=body.voice if body else None,
        force=bool(body.force) if body else False,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "私教语音点评失败"))
    return _sync_voice_review_to_archive(s, res)


@app.get("/api/progress/time-machine")
def get_progress_time_machine() -> dict[str, Any]:
    return storage.get_voice_time_machine_data()


class AudioLessonRequest(BaseModel):
    provider: str = "auto"  # "openai" | "gemini" | "auto"
    voice: str | None = None
    force: bool = False


@app.get("/api/materials/{material_id}/audio-lesson")
def get_material_audio_lesson(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="参考材料不存在")
    settings = storage.get_all_settings()
    default_provider = (
        "openai"
        if (settings.get("openai_api_key") or "").strip()
        else ("gemini" if (settings.get("gemini_api_key") or "").strip() else "openai")
    )
    lessons = storage.get_material_audio_lessons(material_id)
    active = lessons.get(default_provider) or lessons.get("openai") or lessons.get("gemini")
    return {
        "ok": True,
        "exists": bool(active),
        "default_provider": default_provider,
        "lessons": lessons,
    }


@app.post("/api/materials/{material_id}/audio-lesson")
def create_material_audio_lesson(material_id: int, body: AudioLessonRequest | None = None) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="参考材料不存在")

    audio_root = storage.AUDIO_DIR.resolve()
    ref_wav = (storage.AUDIO_DIR / Path(mat["ref_audio_file"]).name).resolve()
    if not (audio_root in ref_wav.parents and ref_wav.exists()):
        raise HTTPException(status_code=404, detail="参考原声音频文件缺失，无法生成精讲课")

    settings = storage.get_all_settings()
    req_p = (body.provider if body else "auto").strip().lower()
    if req_p not in ("openai", "gemini"):
        req_p = "openai" if (settings.get("openai_api_key") or "").strip() else "gemini"

    force = bool(body.force) if body else False
    req_voice = (body.voice if body else None) or None
    if not force:
        cached_map = storage.get_material_audio_lessons(material_id)
        existing = cached_map.get(req_p)
        if existing and (not req_voice or existing.get("tts_voice", "").lower() == req_voice.strip().lower()):
            return existing

    phoneme_habits = storage.get_phoneme_habit_stats(limit=6)
    res = gemini_coach.generate_material_audio_lesson(
        material_id=material_id,
        ref_wav=ref_wav,
        title=mat["title"],
        transcript=mat["transcript"],
        study_guide=mat.get("ref_guide"),
        phoneme_habits=phoneme_habits,
        settings=settings,
        out_dir=storage.AUDIO_DIR,
        provider=req_p,
        voice=req_voice,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "私教语音精讲课生成失败"))

    saved = storage.upsert_material_audio_lesson(
        material_id=material_id,
        provider=res["provider"],
        llm_model=res["llm_model"],
        tts_model=res["tts_model"],
        tts_voice=res["tts_voice"],
        audio_url=res["audio_url"],
        duration_sec=res["duration_sec"],
        title_zh=res["title_zh"],
        overview_zh=res["overview_zh"],
        chapters=res["chapters"],
        full_script=res["full_script"],
    )
    saved["ok"] = True
    saved["cached"] = False
    return saved


@app.post("/api/sessions/{session_id}/full-audio-review")
def session_full_audio_review(session_id: int) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    mat = storage.get_material(s["material_id"])
    if not mat:
        raise HTTPException(status_code=404, detail="对应参考材料不存在")

    ref_wav = storage.AUDIO_DIR / Path(mat["ref_audio_file"]).name
    usr_wav = storage.AUDIO_DIR / Path(s["user_audio_url"]).name
    if not ref_wav.exists() or not usr_wav.exists():
        raise HTTPException(status_code=404, detail="音频文件缺失，无法双轨直听")

    settings = storage.get_all_settings()
    res = gemini_coach.full_audio_blindspot_review(
        ref_wav=ref_wav,
        user_wav=usr_wav,
        title=s["material_title"],
        transcript=s["material_transcript"],
        top_issues=s.get("top_issues") or [],
        settings=settings,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "整段双轨直听失败"))
    return res


@app.post("/api/sessions/{session_id}/progress-judge")
def session_progress_judge(session_id: int) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")
    mat = storage.get_material(s["material_id"])
    if not mat:
        raise HTTPException(status_code=404, detail="对应参考材料不存在")

    all_for_mat = storage.list_sessions(material_id=s["material_id"], limit=20)
    older = [x for x in all_for_mat if x["id"] < session_id]
    if not older:
        raise HTTPException(status_code=400, detail="这是该材料的第 1 遍录音，请再重录一遍后再进行三轨进步验收。")
    prev_s = older[0]

    ref_wav = storage.AUDIO_DIR / Path(mat["ref_audio_file"]).name
    prev_wav = storage.AUDIO_DIR / Path(prev_s["user_audio_url"]).name
    curr_wav = storage.AUDIO_DIR / Path(s["user_audio_url"]).name
    if not (ref_wav.exists() and prev_wav.exists() and curr_wav.exists()):
        raise HTTPException(status_code=404, detail="历史录音或原声文件缺失，无法对比")

    settings = storage.get_all_settings()
    res = gemini_coach.judge_retake_progress(
        ref_wav=ref_wav,
        prev_wav=prev_wav,
        curr_wav=curr_wav,
        title=s["material_title"],
        transcript=s["material_transcript"],
        settings=settings,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "三轨进步验收失败"))
    res["prev_session_id"] = prev_s["id"]
    return res


@app.post("/api/sessions/{session_id}/push-siyuan")
def push_siyuan(session_id: int) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    settings = storage.get_all_settings()
    mat = storage.get_material(s["material_id"])
    habits = storage.get_phoneme_habit_stats(limit=6).get("habits", [])
    mistakes = storage.get_frequent_mistakes(limit=8)
    now = datetime.now()
    date_str = now.strftime("%Y-%m-%d")
    time_str = now.strftime("%H:%M")

    header_md = build_siyuan_chapter_header(
        date_str=date_str,
        title=s["material_title"],
        transcript=s["material_transcript"],
        common_habits=habits,
        frequent_mistakes=mistakes,
        guide=mat.get("study_guide") if mat else None,
    )
    section_md = build_siyuan_markdown(
        title=s["material_title"],
        transcript=s["material_transcript"],
        prosody_summary=s["prosody"]["summary"],
        top_issues=_filter_non_false_positive_issues(s),
        feedback_markdown=s["feedback_md"],
        next_story_markdown=s["next_story_md"],
        azure_result=s["azure"],
        time_label=time_str,
    )
    safe_title = s["material_title"].replace("/", "-").strip()
    doc_path = f"/英语模仿纠音/{date_str} {safe_title}"
    res = siyuan_exporter.upsert_section_to_siyuan(
        base_url=settings.get("siyuan_url", ""),
        token=settings.get("siyuan_token", ""),
        notebook_id=settings.get("siyuan_notebook_id", ""),
        doc_path=doc_path,
        header_markdown=header_md,
        section_markdown=section_md,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "推送思源笔记失败"))
    return res


class PushDrillSiYuanRequest(BaseModel):
    sentence_text: str
    azure_result: dict[str, Any] | None = None
    top_issues: list[dict[str, Any]] = []
    gemini_verdict: str = ""
    gemini_fixes: list[str] = []
    lip_shape: str = ""
    tongue_pos: str = ""
    coach_script: str = ""


@app.post("/api/materials/{material_id}/push-siyuan-drill")
def push_siyuan_drill(material_id: int, body: PushDrillSiYuanRequest) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="参考材料不存在")

    settings = storage.get_all_settings()
    habits = storage.get_phoneme_habit_stats(limit=6).get("habits", [])
    mistakes = storage.get_frequent_mistakes(limit=8)
    now = datetime.now()
    date_str = now.strftime("%Y-%m-%d")
    time_str = now.strftime("%H:%M")

    header_md = build_siyuan_chapter_header(
        date_str=date_str,
        title=mat["title"],
        transcript=mat.get("transcript", ""),
        common_habits=habits,
        frequent_mistakes=mistakes,
        guide=mat.get("study_guide"),
    )
    section_md = build_siyuan_drill_section(
        sentence_text=body.sentence_text,
        azure_result=body.azure_result,
        top_issues=body.top_issues,
        gemini_verdict=body.gemini_verdict,
        gemini_fixes=body.gemini_fixes,
        lip_shape=body.lip_shape,
        tongue_pos=body.tongue_pos,
        coach_script=body.coach_script,
        time_label=time_str,
    )
    safe_title = mat["title"].replace("/", "-").strip()
    doc_path = f"/英语模仿纠音/{date_str} {safe_title}"
    res = siyuan_exporter.upsert_section_to_siyuan(
        base_url=settings.get("siyuan_url", ""),
        token=settings.get("siyuan_token", ""),
        notebook_id=settings.get("siyuan_notebook_id", ""),
        doc_path=doc_path,
        header_markdown=header_md,
        section_markdown=section_md,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "同步思源笔记失败"))
    return res


@app.get("/api/mistakes")
def list_mistakes(limit: int = 12) -> list[dict[str, Any]]:
    return storage.get_frequent_mistakes(limit=limit)


@app.get("/api/habits")
def list_habits(limit: int = 16) -> dict[str, Any]:
    return storage.get_phoneme_habit_stats(limit=limit)


@app.post("/api/tts/pair")
def tts_minimal_pair(body: TTSPairRequest) -> dict[str, Any]:
    settings = storage.get_all_settings()
    res = azure_tts.synthesize_minimal_pair(
        a=body.a,
        b=body.b,
        speech_key=settings.get("azure_speech_key", ""),
        speech_region=settings.get("azure_speech_region", ""),
        output_dir=storage.AUDIO_DIR,
        voice=body.voice,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "TTS 合成失败"))
    return {
        "ok": True,
        "audio_url": f"/api/audio/{res['filename']}",
        "cached": res["cached"],
        "voice": res["voice"],
    }


@app.get("/api/dictionary/lookup")
def dictionary_lookup(word: str, context: str = "") -> dict[str, Any]:
    """
    Fast American English dictionary lookup with SQLite caching:
    - Authoritative Cambridge-style US IPA from local CMUdict
    - Concise Chinese meaning & pronunciation tip via Gemini (fallback: free dictionaryapi.dev)
    - Optional pre-cached Azure US TTS audio URL when Azure is configured
    """
    import re
    import httpx
    from backend.core.ipa_dict import word_to_ipa

    clean = re.sub(r"^[^a-zA-Z']+|[^a-zA-Z']+$", "", (word or "").strip())
    if not clean:
        raise HTTPException(status_code=400, detail="请提供有效的英文单词")
    key = clean.lower()
    local_ipa = word_to_ipa(clean) or ""
    settings = storage.get_all_settings()

    cached = storage.get_cached_word_dict(key)
    if cached and cached.get("meaning_cn"):
        result = {
            "word": clean,
            "ipa": local_ipa or cached.get("ipa") or "",
            "pos": cached.get("pos") or "",
            "meaning_cn": cached.get("meaning_cn") or "",
            "tip": cached.get("tip") or "",
            "cached": True,
        }
    else:
        pos = ""
        meaning_cn = ""
        tip = ""
        # 1. Try Gemini (fast, accurate Chinese meaning + US pronunciation tip)
        if settings.get("gemini_api_key") or settings.get("openai_api_key"):
            ctx_line = f"\n语境句：{context.strip()[:240]}" if context.strip() else ""
            prompt = (
                f"请给出英文单词 \"{clean}\" 的简明中文释义和美音发音小贴士。{ctx_line}\n"
                "严格只输出一个 JSON 对象，不要其他文字：\n"
                '{"pos":"词性缩写如 adj./v./n.","meaning_cn":"1-3个最常用中文义项（如有语境句把语境义放第一）","tip":"15字以内美音重音/连读/易错提醒，无坑可留空"}'
            )
            ai_res = llm_client.generate_text(prompt, settings)
            if ai_res.get("ok"):
                parsed = gemini_coach._extract_json(ai_res.get("text", ""))
                if parsed:
                    pos = str(parsed.get("pos") or "").strip()
                    meaning_cn = str(parsed.get("meaning_cn") or "").strip()
                    tip = str(parsed.get("tip") or "").strip()

        # 2. Free fallback (dictionaryapi.dev) if LLM not configured or failed
        if not meaning_cn:
            try:
                resp = httpx.get(
                    f"https://api.dictionaryapi.dev/api/v2/entries/en/{key}",
                    timeout=6.0,
                )
                if resp.status_code == 200:
                    arr = resp.json()
                    if isinstance(arr, list) and arr:
                        meanings = arr[0].get("meanings") or []
                        if meanings:
                            pos = str(meanings[0].get("partOfSpeech") or "")
                            defs = meanings[0].get("definitions") or []
                            if defs:
                                meaning_cn = str(defs[0].get("definition") or "")
            except Exception:
                pass

        if meaning_cn:
            storage.save_cached_word_dict(key, clean, local_ipa, pos, meaning_cn, tip)

        result = {
            "word": clean,
            "ipa": local_ipa,
            "pos": pos,
            "meaning_cn": meaning_cn or "暂无释义（配置 Gemini API Key 可获得精准中文释义）",
            "tip": tip,
            "cached": False,
        }

    # Attach instant cached Azure US TTS URL if Azure Speech is configured
    audio_url: str | None = None
    if settings.get("azure_speech_key") and settings.get("azure_speech_region"):
        try:
            tts = azure_tts.synthesize_minimal_pair(
                a=clean,
                b=None,
                speech_key=settings["azure_speech_key"],
                speech_region=settings["azure_speech_region"],
                output_dir=storage.AUDIO_DIR,
            )
            if tts.get("ok") and tts.get("filename"):
                audio_url = f"/api/audio/{tts['filename']}"
        except Exception:
            pass

    result["audio_url"] = audio_url
    return result


# ---- Settings & Plugin Diagnostics ----

@app.get("/api/settings")
def get_settings() -> dict[str, Any]:
    return storage.get_public_settings()


@app.put("/api/settings")
def update_settings(body: SettingsUpdate) -> dict[str, Any]:
    return storage.save_settings(body.values)


@app.get("/api/settings/gemini-models")
def get_gemini_models() -> dict[str, Any]:
    settings = storage.get_all_settings()
    return llm_client.list_gemini_models(settings.get("gemini_api_key", ""))


@app.get("/api/settings/openai-models")
def get_openai_models() -> dict[str, Any]:
    settings = storage.get_all_settings()
    return llm_client.list_openai_models(
        settings.get("openai_api_key", ""),
        settings.get("openai_base_url", ""),
    )


@app.get("/api/settings/openai-usage")
def get_openai_usage() -> dict[str, Any]:
    settings = storage.get_all_settings()
    return llm_client.get_openai_quota_and_usage(settings)


@app.post("/api/settings/test")
def test_connection(body: TestConnectionRequest) -> dict[str, Any]:
    settings = storage.get_all_settings()
    p = body.provider.lower()
    if p in ("gemini", "openai"):
        return llm_client.test_llm_connection(settings, provider=p)
    if p == "azure":
        return azure_eval.test_azure_connection(
            settings.get("azure_speech_key", ""),
            settings.get("azure_speech_region", ""),
        )
    if p == "groq":
        return groq_asr.test_groq_connection(settings.get("groq_api_key", ""))
    if p == "siyuan":
        return siyuan_exporter.test_siyuan_connection(
            settings.get("siyuan_url", ""),
            settings.get("siyuan_token", ""),
        )
    if p == "search":
        return article_search.test_search_connection(settings)
    if p == "gemini_tts":
        res = gemini_tts.synthesize_speech(
            text="Honestly, I'd rather keep a few close friends than spend all my time making small talk.",
            api_key=settings.get("gemini_api_key", ""),
            output_dir=storage.AUDIO_DIR,
            voice=settings.get("gemini_tts_voice") or gemini_tts.DEFAULT_VOICE,
            model_id=settings.get("gemini_tts_model") or gemini_tts.DEFAULT_MODEL,
        )
        if res.get("ok"):
            return {
                "ok": True,
                "message": f"Gemini 3.8 美音试听合成成功（{res['model_id']} · {res['voice']}，{res['duration_sec']}s）",
                "audio_url": f"/api/audio/{res['filename']}",
                "voice": res["voice"],
            }
        return {"ok": False, "message": res.get("message", "Gemini 3.8 合成失败")}
    if p == "elevenlabs":
        res = elevenlabs_tts.synthesize_speech(
            text="Earlier today I read an interesting story, and I wanted to share my quick take with you.",
            api_key=settings.get("elevenlabs_api_key", ""),
            output_dir=storage.AUDIO_DIR,
            voice_id=settings.get("elevenlabs_voice_id") or elevenlabs_tts.DEFAULT_VOICE_ID,
            model_id=settings.get("elevenlabs_model_id") or elevenlabs_tts.DEFAULT_MODEL_ID,
            rate=1.0,
        )
        if res.get("ok"):
            return {
                "ok": True,
                "message": f"ElevenLabs 美音试听合成成功（{res['model_id']}，{res['duration_sec']}s，词级时间戳 {len(res.get('word_timings') or [])} 词）",
                "audio_url": f"/api/audio/{res['filename']}",
                "voice": res["voice"],
            }
        return {"ok": False, "message": res.get("message", "ElevenLabs 合成失败")}
    if p == "tts_sentence":
        voice = settings.get("tts_voice") or azure_tts.DEFAULT_VOICE
        res = azure_tts.synthesize_sentence(
            text="I find myself checking every line twice before I ship a change.",
            speech_key=settings.get("azure_speech_key", ""),
            speech_region=settings.get("azure_speech_region", ""),
            output_dir=storage.AUDIO_DIR,
            voice=voice,
            rate=1.0,
        )
        if res.get("ok"):
            return {
                "ok": True,
                "message": f"美音整句示范合成成功（{res['voice']}，{res['duration_sec']}s）",
                "audio_url": f"/api/audio/{res['filename']}",
                "voice": res["voice"],
            }
        return {"ok": False, "message": res.get("message", "整句合成失败")}
    raise HTTPException(status_code=400, detail=f"未知插件类型: {body.provider}")


# ---- Multi-Source Link Import (Apple Podcasts / RSS / Direct Audio / YouTube & Web) ----

def _get_import_proxy_and_cookies() -> tuple[str, str]:
    settings = storage.get_all_settings()
    return (
        (settings.get("ytdlp_proxy") or "").strip(),
        (settings.get("ytdlp_cookies_from_browser") or "").strip(),
    )


def _persist_downloaded_asset(
    source_url: str,
    cache_key_url: str,
    audio_path: Path,
    audio_file: str,
    title: str,
    subtitle_source: str,
    segments: list[dict[str, Any]],
) -> dict[str, Any]:
    digest = media_resolver.hash_url(cache_key_url)
    duration = get_audio_duration(audio_path)
    return storage.upsert_import_asset(
        asset_id=f"imp_{digest}",
        source_url=source_url,
        audio_url_hash=digest,
        title=title,
        audio_file=audio_file,
        duration=duration,
        subtitle_source=subtitle_source,
        segments=segments,
    )


@app.get("/api/import/bookmarks")
def list_import_bookmarks() -> dict[str, Any]:
    return {
        "sources": storage.list_saved_import_sources(),
        "recent_assets": storage.list_import_assets(limit=15),
    }


@app.post("/api/import/bookmarks")
def save_import_bookmark(body: ImportBookmarkRequest) -> dict[str, Any]:
    try:
        safe_url = media_resolver.validate_http_url(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return storage.upsert_saved_import_source(safe_url, body.title, body.kind)


@app.delete("/api/import/bookmarks/{source_id}")
def delete_import_bookmark(source_id: int) -> dict[str, Any]:
    ok = storage.delete_saved_import_source(source_id)
    if not ok:
        raise HTTPException(status_code=404, detail="收藏记录不存在")
    return {"ok": True}


@app.get("/api/import/assets/{asset_id}")
def get_import_asset_detail(asset_id: str) -> dict[str, Any]:
    asset = storage.get_import_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")
    path = (storage.CACHE_DIR / Path(asset["audio_file"]).name).resolve()
    if storage.CACHE_DIR.resolve() not in path.parents or not path.exists():
        raise HTTPException(status_code=404, detail="缓存音频文件已丢失")
    return {"type": "asset", "cached": True, **asset}


@app.get("/api/import/audio/{asset_id}")
def serve_import_audio(asset_id: str) -> FileResponse:
    asset = storage.get_import_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")
    path = (storage.CACHE_DIR / Path(asset["audio_file"]).name).resolve()
    if storage.CACHE_DIR.resolve() not in path.parents or not path.exists():
        raise HTTPException(status_code=404, detail="缓存音频文件已丢失")
    return FileResponse(path)


@app.post("/api/import/resolve")
def import_resolve(body: ImportResolveRequest) -> dict[str, Any]:
    try:
        safe_url = media_resolver.validate_http_url(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    proxy, cookies = _get_import_proxy_and_cookies()
    kind = media_resolver.route_url_kind(safe_url, proxy=proxy)

    try:
        if kind == "apple":
            feed_res = media_resolver.resolve_apple_podcasts(safe_url, proxy=proxy)
            return feed_res

        if kind == "rss":
            return media_resolver.resolve_rss_url(safe_url, proxy=proxy)

        if kind == "direct_audio":
            audio_path, audio_file = media_resolver.download_audio_url(
                safe_url, storage.CACHE_DIR, proxy=proxy
            )
            title = Path(safe_url.split("?", 1)[0]).stem or "Audio Track"
            asset = _persist_downloaded_asset(
                source_url=safe_url,
                cache_key_url=safe_url,
                audio_path=audio_path,
                audio_file=audio_file,
                title=title,
                subtitle_source="none",
                segments=[],
            )
            return {"type": "asset", **asset}

        # web: primary yt-dlp, fallback HTML <audio>/<source>/og:audio extractor
        yt_err: str | None = None
        try:
            res = media_resolver.resolve_with_ytdlp(
                safe_url,
                storage.CACHE_DIR,
                proxy=proxy,
                cookies_from_browser=cookies,
            )
            asset = _persist_downloaded_asset(
                source_url=safe_url,
                cache_key_url=safe_url,
                audio_path=res["audio_path"],
                audio_file=res["audio_file"],
                title=res["title"],
                subtitle_source=res["subtitle_source"],
                segments=res["segments"],
            )
            return {"type": "asset", "cached": res["cached"], **asset}
        except Exception as exc:
            yt_err = str(exc)

        fallback = media_resolver.resolve_html_audio_fallback(safe_url, proxy=proxy)
        if fallback:
            if fallback["type"] == "feed":
                return fallback
            audio_path, audio_file = media_resolver.download_audio_url(
                fallback["audio_url"], storage.CACHE_DIR, proxy=proxy
            )
            asset = _persist_downloaded_asset(
                source_url=safe_url,
                cache_key_url=fallback["audio_url"],
                audio_path=audio_path,
                audio_file=audio_file,
                title=fallback["title"],
                subtitle_source="none",
                segments=[],
            )
            return {"type": "asset", **asset}

        raise HTTPException(
            status_code=400,
            detail=f"未能解析该链接音频（yt-dlp: {yt_err}；网页中也未检测到 <audio> 直链）。",
        )
    except HTTPException:
        raise
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"解析链接失败：{exc}")


@app.post("/api/import/fetch_episode")
def import_fetch_episode(body: ImportFetchEpisodeRequest) -> dict[str, Any]:
    try:
        audio_url = media_resolver.validate_http_url(body.audio_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    proxy, _ = _get_import_proxy_and_cookies()
    digest = media_resolver.hash_url(audio_url)
    existing = storage.get_import_asset(f"imp_{digest}")
    if existing:
        cached_path = storage.CACHE_DIR / Path(existing["audio_file"]).name
        if cached_path.exists():
            # If caller newly provides a transcript_url and we had none, try enriching once
            if body.transcript_url and not existing.get("segments"):
                segs, sub_src = media_resolver.fetch_and_parse_transcript(body.transcript_url, proxy=proxy)
                if segs:
                    existing = storage.upsert_import_asset(
                        asset_id=existing["asset_id"],
                        source_url=existing["source_url"],
                        audio_url_hash=digest,
                        title=existing["title"],
                        audio_file=existing["audio_file"],
                        duration=existing["duration"],
                        subtitle_source=sub_src,
                        segments=segs,
                    )
            return {"type": "asset", "cached": True, **existing}

    try:
        audio_path, audio_file = media_resolver.download_audio_url(
            audio_url, storage.CACHE_DIR, proxy=proxy
        )
        segs, sub_src = (
            media_resolver.fetch_and_parse_transcript(body.transcript_url, proxy=proxy)
            if body.transcript_url
            else ([], "none")
        )
        asset = _persist_downloaded_asset(
            source_url=body.source_url or audio_url,
            cache_key_url=audio_url,
            audio_path=audio_path,
            audio_file=audio_file,
            title=body.title.strip() or "Podcast Episode",
            subtitle_source=sub_src,
            segments=segs,
        )
        return {"type": "asset", "cached": False, **asset}
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"拉取播客单集失败：{exc}")


@app.post("/api/import/snap")
def import_snap_boundaries(body: ImportSnapRequest) -> dict[str, Any]:
    """
    Snap a proposed clip window to complete sentence boundaries / natural pauses,
    STRICTLY capped at <= max_duration (default 29.5s) for optimal Azure & study length.
    """
    asset = storage.get_import_asset(body.asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")
    src_path = (storage.CACHE_DIR / Path(asset["audio_file"]).name).resolve()
    if storage.CACHE_DIR.resolve() not in src_path.parents or not src_path.exists():
        raise HTTPException(status_code=404, detail="缓存音频文件已丢失")

    total_dur = float(asset.get("duration") or 0.0)
    if total_dur <= 0:
        total_dur = get_audio_duration(src_path)

    max_dur = max(10.0, min(30.0, float(body.max_duration or 29.5)))
    t_start = max(0.0, min(float(body.start_sec), max(0.0, total_dur - 1.0)))
    t_end = float(body.end_sec) if body.end_sec is not None else min(total_dur, t_start + max_dur)
    if t_end <= t_start:
        t_end = min(total_dur, t_start + max_dur)

    # 1. If asset has timestamped segments (YouTube / podcast transcript), snap to sentence boundaries first
    segments = asset.get("segments") or []
    if segments:
        new_start = t_start
        snapped = False
        if body.snap_start:
            # Prefer a segment start near [t_start - 2.0, t_start + 2.5]
            near_starts = [
                seg for seg in segments if (t_start - 2.0) <= float(seg["start"]) <= (t_start + 2.5)
            ]
            if near_starts:
                best_seg = min(near_starts, key=lambda s: abs(float(s["start"]) - t_start))
                new_start = max(0.0, float(best_seg["start"]) - 0.08)
                snapped = True

        hard_max_end = min(total_dur, new_start + max_dur)
        min_end = new_start + min(12.0, max(4.0, (t_end - new_start) * 0.5))
        cand_ends = [
            seg for seg in segments if min_end <= float(seg["end"]) <= hard_max_end
        ]
        if cand_ends:
            # Strongly prefer segments ending with sentence punctuation (. ? !)
            punct_ends = [
                seg for seg in cand_ends if str(seg.get("text", "")).strip().endswith((".", "?", "!", ".”", "?”", "!”"))
            ]
            pool = punct_ends if punct_ends else cand_ends
            desired_end = min(hard_max_end, t_end)
            best_end_seg = min(pool, key=lambda s: abs(desired_end - float(s["end"])))
            new_end = min(hard_max_end, float(best_end_seg["end"]) + 0.12)
            if new_end > new_start + 1.0:
                return {
                    "start_sec": round(new_start, 2),
                    "end_sec": round(new_end, 2),
                    "duration": round(new_end - new_start, 2),
                    "snapped": True,
                    "method": "subtitle",
                }

    # 2. Fallback: fast local FFmpeg + RMS silence-valley snap (<=30s window)
    return snap_clip_boundaries(
        audio_path=src_path,
        target_start=t_start,
        target_end=t_end,
        total_duration=total_dur,
        max_duration=max_dur,
        snap_start=body.snap_start,
    )


def _build_sentences_from_groq(
    asr_res: dict[str, Any],
    offset_sec: float,
    total_duration: float,
) -> list[dict[str, Any]]:
    """
    Convert Groq verbose_json (segments + words) into clean sentence-level
    [{start, end, text}] items with absolute timestamps (+offset_sec).
    """
    import re
    import subprocess as _sp  # noqa: F401

    raw_segs = asr_res.get("segments") or []
    raw_words = asr_res.get("words") or []

    # Build punctuated tokens from segments, pairing each with exact word timestamp when aligned
    punct_tokens: list[tuple[str, float, float]] = []
    if raw_segs and raw_words:
        w_idx = 0
        n_words = len(raw_words)
        for seg in raw_segs:
            s_text = (seg.get("text") or "").strip()
            if not s_text:
                continue
            seg_s = float(seg.get("start", 0.0))
            seg_e = float(seg.get("end", seg_s + 1.0))
            toks = s_text.split()
            for ti, tok in enumerate(toks):
                norm_tok = re.sub(r"[^a-z0-9']", "", tok.lower())
                matched_s: float | None = None
                matched_e: float | None = None
                # Look ahead up to 4 words to match token
                for look in range(w_idx, min(n_words, w_idx + 5)):
                    w_norm = re.sub(r"[^a-z0-9']", "", str(raw_words[look].get("word", "")).lower())
                    if norm_tok and (w_norm == norm_tok or norm_tok.startswith(w_norm) or w_norm.startswith(norm_tok)):
                        matched_s = float(raw_words[look].get("start", seg_s))
                        matched_e = float(raw_words[look].get("end", matched_s + 0.2))
                        w_idx = look + 1
                        break
                if matched_s is None:
                    frac = ti / max(1, len(toks))
                    matched_s = seg_s + frac * max(0.1, seg_e - seg_s)
                    matched_e = seg_s + ((ti + 1) / max(1, len(toks))) * max(0.1, seg_e - seg_s)
                punct_tokens.append((tok, matched_s, matched_e))

    sentences: list[dict[str, Any]] = []
    if punct_tokens:
        cur_toks: list[str] = []
        cur_s: float | None = None
        cur_e: float = 0.0
        for idx, (tok, ts, te) in enumerate(punct_tokens):
            if cur_s is None:
                cur_s = ts
            cur_toks.append(tok)
            cur_e = max(cur_e, te)
            next_s = punct_tokens[idx + 1][1] if idx + 1 < len(punct_tokens) else None
            gap = (next_s - cur_e) if next_s is not None else 0.0
            ends_sentence = bool(re.search(r'[.?!]["”’\')\]]*$', tok)) and not re.match(
                r"^(Mr|Mrs|Ms|Dr|Prof|St|U\.S|e\.g|i\.e)\.$", tok, re.I
            )
            too_long = (cur_e - cur_s) >= 12.0 and (tok.endswith(",") or gap >= 0.45)
            if ends_sentence or (gap >= 0.85 and len(cur_toks) >= 4) or too_long or idx == len(punct_tokens) - 1:
                txt = " ".join(cur_toks).strip()
                if txt:
                    abs_s = round(max(0.0, offset_sec + cur_s), 2)
                    abs_e = round(min(total_duration, max(abs_s + 0.2, offset_sec + cur_e)), 2)
                    sentences.append({"start": abs_s, "end": abs_e, "text": txt})
                cur_toks = []
                cur_s = None
                cur_e = 0.0
        return sentences

    # Fallback: use raw Groq segments directly
    for seg in raw_segs:
        txt = (seg.get("text") or "").strip()
        if not txt:
            continue
        abs_s = round(max(0.0, offset_sec + float(seg.get("start", 0.0))), 2)
        abs_e = round(min(total_duration, max(abs_s + 0.2, offset_sec + float(seg.get("end", 0.0)))), 2)
        sentences.append({"start": abs_s, "end": abs_e, "text": txt})
    return sentences


@app.post("/api/import/transcribe_window")
def import_transcribe_window(body: ImportTranscribeWindowRequest) -> dict[str, Any]:
    """
    Transcribe a 2-minute window around start_sec using Groq Whisper (~1-2s),
    produce sentence-level timestamps, and incrementally cache them into import_assets.
    """
    import subprocess as sp

    settings = storage.get_all_settings()
    groq_key = settings.get("groq_api_key", "")
    groq_model = settings.get("groq_model", "whisper-large-v3-turbo")
    if not groq_key:
        raise HTTPException(status_code=400, detail="未配置 Groq API Key，请前往「插件设置」填写。")

    asset = storage.get_import_asset(body.asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")
    src_path = (storage.CACHE_DIR / Path(asset["audio_file"]).name).resolve()
    if storage.CACHE_DIR.resolve() not in src_path.parents or not src_path.exists():
        raise HTTPException(status_code=404, detail="缓存音频文件不存在")

    total_dur = float(asset.get("duration") or 0.0)
    if total_dur <= 0:
        total_dur = get_audio_duration(src_path)

    win_len = max(30.0, min(180.0, float(body.window_sec or 120.0)))
    win_start = max(0.0, min(float(body.start_sec or 0.0), max(0.0, total_dur - 2.0)))
    win_end = min(total_dur, win_start + win_len)
    actual_dur = max(1.0, win_end - win_start)

    ffmpeg = ensure_ffmpeg()
    with tempfile.TemporaryDirectory() as td:
        # Encode 2-min window as 16kHz mono 32kbps MP3 (~480KB) for ultra-fast Groq upload
        clip_mp3 = Path(td) / "win_asr.mp3"
        cmd = [
            ffmpeg,
            "-y",
            "-ss",
            f"{win_start:.3f}",
            "-i",
            str(src_path),
            "-t",
            f"{actual_dur:.3f}",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "32k",
            str(clip_mp3),
        ]
        proc = sp.run(cmd, capture_output=True, text=True, timeout=30)
        if proc.returncode != 0 or not clip_mp3.exists():
            # Fallback to WAV if libmp3lame unavailable
            clip_wav = Path(td) / "win_asr.wav"
            trim_wav_segment(src_path, clip_wav, win_start, win_end, pad_sec=0.0)
            target_file = clip_wav
        else:
            target_file = clip_mp3

        res = groq_asr.transcribe_audio(target_file, api_key=groq_key, model=groq_model, language="en")
        if not res.get("ok"):
            raise HTTPException(status_code=400, detail=res.get("message", "Groq 窗口转写失败"))

    new_sentences = _build_sentences_from_groq(res, offset_sec=win_start, total_duration=total_dur)
    updated_asset = storage.merge_import_asset_segments(
        asset_id=body.asset_id,
        new_segments=new_sentences,
        window_start=win_start,
        window_end=win_end,
        subtitle_source="groq_window",
    )
    if not updated_asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")

    return {
        "ok": True,
        "window_start": round(win_start, 2),
        "window_end": round(win_end, 2),
        "added_count": len(new_sentences),
        "model": res.get("model", groq_model),
        "asset": {"type": "asset", "cached": True, **updated_asset},
    }


@app.post("/api/import/recommend_clip")
def import_recommend_clip(body: ImportRecommendClipRequest) -> dict[str, Any]:
    asset = storage.get_import_asset(body.asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")
    segs = asset.get("segments") or []
    if not segs:
        raise HTTPException(status_code=400, detail="请先点击「识别 2 分钟逐字稿」后再让 AI 挑段。")
    settings = storage.get_all_settings()
    res = gemini_coach.recommend_best_clips(asset["title"], segs, settings)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "AI 挑段失败"))
    return res


@app.post("/api/import/transcribe_clip")
def import_transcribe_clip(body: ImportTranscribeClipRequest) -> dict[str, Any]:
    """Transcribe ONLY the selected short clip (~30s) via Groq Whisper (avoids transcribing full podcast!)."""
    if body.end_sec <= body.start_sec:
        raise HTTPException(status_code=400, detail="结束时间必须大于开始时间")
    if (body.end_sec - body.start_sec) > 120.0:
        raise HTTPException(status_code=400, detail="单次仅支持转写 ≤120 秒片段，请先缩短区间。")

    settings = storage.get_all_settings()
    groq_key = settings.get("groq_api_key", "")
    groq_model = settings.get("groq_model", "whisper-large-v3-turbo")
    if not groq_key:
        raise HTTPException(status_code=400, detail="未配置 Groq API Key，请前往「插件设置」填写。")

    asset = storage.get_import_asset(body.asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在")
    src_path = (storage.CACHE_DIR / Path(asset["audio_file"]).name).resolve()
    if storage.CACHE_DIR.resolve() not in src_path.parents or not src_path.exists():
        raise HTTPException(status_code=404, detail="缓存音频文件不存在")

    with tempfile.TemporaryDirectory() as td:
        clip_wav = Path(td) / "clip_asr.wav"
        try:
            trim_wav_segment(src_path, clip_wav, body.start_sec, body.end_sec, pad_sec=0.0)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        res = groq_asr.transcribe_audio(clip_wav, api_key=groq_key, model=groq_model, language="en")
        if not res.get("ok"):
            raise HTTPException(status_code=400, detail=res.get("message", "转写失败"))
        return res


@app.post("/api/import/clip")
def import_clip(body: ImportClipRequest) -> dict[str, Any]:
    if body.start_sec < 0 or body.end_sec <= body.start_sec:
        raise HTTPException(status_code=400, detail="请提供有效的起止时间（结束时间须大于开始时间）")
    if (body.end_sec - body.start_sec) > 180.0:
        raise HTTPException(status_code=400, detail="单次切片不能超过 180 秒，建议控制在 30 秒内以获得最佳评估效果。")

    asset = storage.get_import_asset(body.asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="缓存音频不存在，请重新解析链接")
    src_path = (storage.CACHE_DIR / Path(asset["audio_file"]).name).resolve()
    if storage.CACHE_DIR.resolve() not in src_path.parents or not src_path.exists():
        raise HTTPException(status_code=404, detail="缓存音频文件已丢失，请重新拉取单集")

    wav_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
    out_wav = storage.AUDIO_DIR / wav_name
    try:
        trim_wav_segment(src_path, out_wav, body.start_sec, body.end_sec, pad_sec=0.0)
        duration = get_audio_duration(out_wav)
    except (ValueError, RuntimeError) as exc:
        out_wav.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc))

    # Persist progress so next day user can click "接着上次进度切下一段 (+30s)"
    storage.update_import_asset_progress(body.asset_id, body.end_sec)

    mm = int(body.start_sec // 60)
    ss = int(body.start_sec % 60)
    default_title = f"{asset['title'][:36]} · {mm:02d}:{ss:02d}"
    final_title = (body.title or "").strip() or default_title

    mat = None
    if body.create_material:
        mat = storage.create_material(
            title=final_title,
            transcript=(body.transcript or "").strip(),
            ref_audio_file=wav_name,
            duration=duration,
            tags="link-import",
        )
        try:
            mat = _auto_transcribe_if_empty(mat["id"], out_wav, duration) or mat
        except Exception:
            pass
        try:
            mat = _analyze_and_cache_reference(mat["id"])
        except Exception:
            pass
        try:
            fresh = storage.get_material(mat["id"])
            if fresh:
                guide = build_deterministic_guide(
                    wav_path=out_wav,
                    transcript=fresh.get("transcript", ""),
                    ref_words=fresh.get("ref_words"),
                    ref_azure=fresh.get("ref_azure"),
                    ref_asr_raw=fresh.get("ref_asr_raw"),
                )
                mat = storage.save_material_guide(mat["id"], guide) or fresh
        except Exception:
            pass

    return {
        "ok": True,
        "asset_id": body.asset_id,
        "start_sec": round(body.start_sec, 2),
        "end_sec": round(body.end_sec, 2),
        "last_end_sec": round(body.end_sec, 2),
        "duration": duration,
        "audio_file": wav_name,
        "audio_url": f"/api/audio/{wav_name}",
        "material": mat,
    }


# ---- Gemini Native TTS Voice Coach Demo (Bilingual / English-only) ----
class VoiceCoachDemoRequest(BaseModel):
    mode: str = "bilingual"  # "bilingual" | "english"
    target_kind: str = "sentence"  # "sentence" | "word"
    text: str
    context: str = ""
    diagnosis_summary: str = ""
    tips: list[str] = []
    phoneme_issues: list[str] = []


@app.post("/api/coach/voice-demo")
def api_coach_voice_demo(body: VoiceCoachDemoRequest) -> dict[str, Any]:
    from backend.core.gemini_coach import generate_voice_coach_demo
    from backend.topics.service import require_external_consent

    settings = storage.get_all_settings()
    require_external_consent(settings, "llm")
    require_external_consent(settings, "tts")
    res = generate_voice_coach_demo(
        mode=body.mode,
        target_kind=body.target_kind,
        text=body.text,
        context=body.context,
        diagnosis_summary=body.diagnosis_summary,
        tips=body.tips,
        settings=settings,
        out_dir=storage.AUDIO_DIR,
        phoneme_issues=body.phoneme_issues,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message") or "语音示范生成失败")
    return res


# ---- Register Master V2 Topics & Expressions Router + EPUB Listen-Read Router BEFORE SPA fallback ----
app.include_router(topics_router)
app.include_router(epub_router)


# ---- Serve built frontend statically for fast single-process daily usage ----
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str) -> FileResponse:
    if full_path == "api" or full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")
    candidate = (FRONTEND_DIST / full_path).resolve()
    if full_path and candidate.is_file() and FRONTEND_DIST.resolve() in candidate.parents:
        return FileResponse(candidate)
    index_file = FRONTEND_DIST / "index.html"
    if index_file.exists():
        return FileResponse(
            index_file,
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
    raise HTTPException(status_code=404, detail="Frontend build not found. Run npm run build in frontend/.")
