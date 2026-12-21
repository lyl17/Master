from __future__ import annotations

import shutil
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
    get_audio_duration,
    is_video_filename,
    trim_wav_segment,
    validate_audio_quality,
)
from backend.core.prompt_builder import (
    build_coaching_prompt,
    build_next_story_prompt,
    build_siyuan_markdown,
    filter_top_issues,
)
from backend.core.prosody_analyzer import (
    align_and_diagnose_word_prosody,
    analyze_dual_tracks,
    extract_word_prosody_features,
)
from backend.db import storage
from backend.plugins import azure_eval, groq_asr, llm_client, siyuan_exporter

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
    allow_headers=["Content-Type", "Authorization"],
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


class SettingsUpdate(BaseModel):
    values: dict[str, str]


class TestConnectionRequest(BaseModel):
    provider: str


class PromptRequest(BaseModel):
    kind: str = "coaching"


class GenerateAIRequest(BaseModel):
    kind: str = "coaching"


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
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    if not title.strip():
        raise HTTPException(status_code=400, detail="请填写材料标题")
    try:
        wav_name, duration = _save_upload_as_wav(audio, prefix="ref")
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    wav_path = storage.AUDIO_DIR / wav_name

    if start_sec >= 0 and end_sec > start_sec:
        cropped_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
        cropped_path = storage.AUDIO_DIR / cropped_name
        trim_wav_segment(wav_path, cropped_path, start_sec, end_sec, pad_sec=0.0)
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
    try:
        mat = _analyze_and_cache_reference(mat["id"])
    except Exception:
        pass
    return mat


@app.get("/api/materials/{material_id}")
def get_material(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    return mat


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
    audio: UploadFile | None = File(None),
) -> dict[str, Any]:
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

    # 3. Unified Top 5 with relative NBest against ref_azure & circuit breaker enforcement
    top_issues = filter_top_issues(
        prosody_issues=prosody["prosody_issues"],
        azure_result=azure_result,
        word_alignment=word_alignment,
        word_prosody_issues=word_prosody_issues,
        ref_azure=mat.get("ref_azure"),
        prosody_summary=summary,
        top_k=5,
    )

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
        text = build_siyuan_markdown(
            title=s["material_title"],
            transcript=s["material_transcript"],
            prosody_summary=s["prosody"]["summary"],
            top_issues=s["top_issues"],
            feedback_markdown=s["feedback_md"],
            next_story_markdown=s["next_story_md"],
            azure_result=s["azure"],
        )
    else:
        text = build_coaching_prompt(
            title=s["material_title"],
            transcript=s["material_transcript"],
            prosody_summary=s["prosody"]["summary"],
            top_issues=s["top_issues"],
            azure_result=s["azure"],
            word_alignment=s.get("word_alignment"),
        )
    return {"kind": body.kind, "text": text}


@app.post("/api/sessions/{session_id}/ai-generate")
def ai_generate(session_id: int, body: GenerateAIRequest) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    settings = storage.get_all_settings()
    if body.kind == "next_story":
        filtered_issues = _filter_non_false_positive_issues(s)
        recent = [m["label"] for m in storage.get_frequent_mistakes(limit=6)]
        prompt = build_next_story_prompt(
            transcript=s["material_transcript"],
            top_issues=filtered_issues,
            recent_mistakes=recent,
        )
    else:
        prompt = build_coaching_prompt(
            title=s["material_title"],
            transcript=s["material_transcript"],
            prosody_summary=s["prosody"]["summary"],
            top_issues=s["top_issues"],
            azure_result=s["azure"],
            word_alignment=s.get("word_alignment"),
        )

    res = llm_client.generate_text(prompt, settings)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "AI 生成失败"))

    if body.kind == "next_story":
        updated = storage.update_session_text(session_id, next_story_md=res["text"])
    else:
        updated = storage.update_session_text(session_id, feedback_md=res["text"])

    return {"ok": True, "provider": res["provider"], "model": res["model"], "text": res["text"], "session": updated}


@app.post("/api/sessions/{session_id}/push-siyuan")
def push_siyuan(session_id: int) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    settings = storage.get_all_settings()
    md = build_siyuan_markdown(
        title=s["material_title"],
        transcript=s["material_transcript"],
        prosody_summary=s["prosody"]["summary"],
        top_issues=s["top_issues"],
        feedback_markdown=s["feedback_md"],
        next_story_markdown=s["next_story_md"],
        azure_result=s["azure"],
    )
    date_str = datetime.now().strftime("%Y-%m-%d")
    safe_title = s["material_title"].replace("/", "-").strip()
    doc_path = f"/英语模仿纠音/{date_str} {safe_title}"
    res = siyuan_exporter.push_markdown_to_siyuan(
        base_url=settings.get("siyuan_url", ""),
        token=settings.get("siyuan_token", ""),
        notebook_id=settings.get("siyuan_notebook_id", ""),
        doc_path=doc_path,
        markdown=md,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("message", "推送思源笔记失败"))
    return res


@app.get("/api/mistakes")
def list_mistakes(limit: int = 12) -> list[dict[str, Any]]:
    return storage.get_frequent_mistakes(limit=limit)


# ---- Settings & Plugin Diagnostics ----

@app.get("/api/settings")
def get_settings() -> dict[str, Any]:
    return storage.get_public_settings()


@app.put("/api/settings")
def update_settings(body: SettingsUpdate) -> dict[str, Any]:
    return storage.save_settings(body.values)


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
    raise HTTPException(status_code=400, detail=f"未知插件类型: {body.provider}")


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
        return FileResponse(index_file)
    raise HTTPException(status_code=404, detail="Frontend build not found. Run npm run build in frontend/.")
