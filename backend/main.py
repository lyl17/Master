from __future__ import annotations

import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

from backend.core.audio_utils import (
    convert_to_wav16k,
    detect_speech_segments,
    get_audio_duration,
    trim_wav_segment,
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

app = FastAPI(title="English Mimic Studio API", version="1.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    storage.init_db()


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
    """Run Azure word-level alignment + Parselmouth features ONCE on a reference material and cache in SQLite."""
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")

    settings = storage.get_all_settings()
    ref_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
    if not ref_wav.exists() or not mat.get("transcript", "").strip():
        return mat

    if not (settings.get("azure_speech_key") and settings.get("azure_speech_region")):
        return mat

    ref_azure = azure_eval.evaluate_pronunciation(
        wav_path=ref_wav,
        reference_text=mat["transcript"],
        speech_key=settings["azure_speech_key"],
        speech_region=settings["azure_speech_region"],
    )
    if ref_azure.get("enabled") and ref_azure.get("words"):
        ref_words = extract_word_prosody_features(ref_wav, ref_azure["words"])
        updated = storage.save_material_ref_cache(material_id, ref_words, ref_azure)
        return updated or mat

    return mat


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
        "version": "1.1.0",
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


# ---- V1.1 Audio Take Splitting & Pre-analysis ----

@app.post("/api/audio/detect-segments")
async def detect_audio_segments(
    audio: UploadFile = File(...),
    ref_duration: float = Form(0.0),
) -> dict[str, Any]:
    """
    Upload a temporary audio file, detect repeated passes via silence detection
    (>1.0s silence, >3.0s speech), and recommend the take closest to ref_duration.
    """
    wav_name, duration = _save_upload_as_wav(audio, prefix="tmp")
    wav_path = storage.AUDIO_DIR / wav_name
    segments = detect_speech_segments(wav_path, min_silence_sec=1.0, min_speech_sec=3.0)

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
    }


@app.post("/api/audio/transcribe")
async def transcribe_audio_endpoint(
    start_sec: float = Form(-1.0),
    end_sec: float = Form(-1.0),
    audio_file: str = Form(""),
    audio: UploadFile | None = File(None),
) -> dict[str, Any]:
    """Transcribe an uploaded or previously detected audio segment using Groq Whisper."""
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
            trim_wav_segment(target_wav, crop_path, start_sec, end_sec)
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
async def create_material(
    title: str = Form(...),
    transcript: str = Form(""),
    tags: str = Form(""),
    start_sec: float = Form(-1.0),
    end_sec: float = Form(-1.0),
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    if not title.strip():
        raise HTTPException(status_code=400, detail="请填写材料标题")
    wav_name, duration = _save_upload_as_wav(audio, prefix="ref")
    wav_path = storage.AUDIO_DIR / wav_name

    # Optional single-pass crop during creation
    if start_sec >= 0 and end_sec > start_sec:
        cropped_name = f"ref_{uuid.uuid4().hex[:10]}.wav"
        cropped_path = storage.AUDIO_DIR / cropped_name
        trim_wav_segment(wav_path, cropped_path, start_sec, end_sec)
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
    # V1.1: One-time reference word timestamp & prosody cache if Azure is configured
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
    mat = storage.update_material(material_id, body.title, body.transcript, body.tags)
    if mat and body.transcript is not None and body.transcript.strip() != old.get("transcript", "").strip():
        # Clear stale word cache when transcript changed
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
    segments = detect_speech_segments(ref_wav, min_silence_sec=1.0, min_speech_sec=3.0)
    return {"material_id": material_id, "total_duration": mat["duration"], "multi_take": len(segments) > 1, "segments": segments}


@app.post("/api/materials/{material_id}/crop")
def crop_material(material_id: int, body: CropRequest) -> dict[str, Any]:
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
    trim_wav_segment(old_wav, new_wav, body.start_sec, body.end_sec)
    new_dur = get_audio_duration(new_wav)

    storage.update_material(material_id, ref_audio_file=new_name, duration=new_dur)
    storage.save_material_ref_cache(material_id, None, None)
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
async def compare_recording(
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

    # Obtain user audio either from previously split tmp file or fresh upload
    if audio_file:
        src_path = storage.AUDIO_DIR / Path(audio_file).name
        if not src_path.exists():
            raise HTTPException(status_code=404, detail="待对比的临时录音不存在，请重新上传")
        if start_sec >= 0 and end_sec > start_sec:
            user_wav_name = f"usr_{uuid.uuid4().hex[:10]}.wav"
            user_wav = storage.AUDIO_DIR / user_wav_name
            trim_wav_segment(src_path, user_wav, start_sec, end_sec)
            user_dur = get_audio_duration(user_wav)
        else:
            user_wav_name = f"usr_{uuid.uuid4().hex[:10]}.wav"
            user_wav = storage.AUDIO_DIR / user_wav_name
            shutil.copy2(src_path, user_wav)
            user_dur = get_audio_duration(user_wav)
    elif audio is not None:
        raw_wav_name, raw_dur = _save_upload_as_wav(audio, prefix="usr")
        raw_wav = storage.AUDIO_DIR / raw_wav_name
        if start_sec >= 0 and end_sec > start_sec:
            user_wav_name = f"usr_{uuid.uuid4().hex[:10]}.wav"
            user_wav = storage.AUDIO_DIR / user_wav_name
            trim_wav_segment(raw_wav, user_wav, start_sec, end_sec)
            raw_wav.unlink(missing_ok=True)
            user_dur = get_audio_duration(user_wav)
        else:
            user_wav_name = raw_wav_name
            user_wav = raw_wav
            user_dur = raw_dur
    else:
        raise HTTPException(status_code=400, detail="请先录制或上传模仿音频")

    # 1. Local prosody analysis with V1.1 duration circuit breaker [0.65x, 1.50x]
    prosody = analyze_dual_tracks(ref_wav, user_wav)

    # 2. Optional Azure Speech pronunciation assessment (IPA + NBest=5 + Prosody)
    settings = storage.get_all_settings()
    azure_result: dict[str, Any] | None = None
    word_alignment: list[dict[str, Any]] = []
    word_prosody_issues: list[dict[str, Any]] = []

    azure_ready = bool(settings.get("azure_speech_key") and settings.get("azure_speech_region"))
    if use_azure and azure_ready:
        # Ensure reference word timestamps + prosody are cached ONCE
        if not mat.get("ref_words") and mat.get("transcript", "").strip():
            mat = _analyze_and_cache_reference(material_id)

        azure_result = azure_eval.evaluate_pronunciation(
            wav_path=user_wav,
            reference_text=mat["transcript"],
            speech_key=settings["azure_speech_key"],
            speech_region=settings["azure_speech_region"],
        )

        # V1.1 Task 2: Word-level prosody alignment replacing blind interval alerts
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

    # 3. V1.1 Task 3: Unified Top 5 ranking with strict deduplication
    top_issues = filter_top_issues(
        prosody_issues=prosody["prosody_issues"],
        azure_result=azure_result,
        word_alignment=word_alignment,
        word_prosody_issues=word_prosody_issues,
        top_k=5,
    )

    return storage.create_session(
        material_id=material_id,
        user_audio_file=user_wav_name,
        user_duration=user_dur,
        prosody=prosody,
        azure=azure_result,
        top_issues=top_issues,
        word_alignment=word_alignment,
    )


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


@app.post("/api/sessions/{session_id}/prompt")
def get_session_prompt(session_id: int, body: PromptRequest) -> dict[str, Any]:
    s = storage.get_session(session_id)
    if not s:
        raise HTTPException(status_code=404, detail="练习记录不存在")

    if body.kind == "next_story":
        recent = [m["label"] for m in storage.get_frequent_mistakes(limit=6)]
        text = build_next_story_prompt(
            transcript=s["material_transcript"],
            top_issues=s["top_issues"],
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
        recent = [m["label"] for m in storage.get_frequent_mistakes(limit=6)]
        prompt = build_next_story_prompt(
            transcript=s["material_transcript"],
            top_issues=s["top_issues"],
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
