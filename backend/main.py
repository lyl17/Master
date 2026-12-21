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

from backend.core.audio_utils import convert_to_wav16k, get_audio_duration
from backend.core.prompt_builder import (
    build_coaching_prompt,
    build_next_story_prompt,
    build_siyuan_markdown,
    filter_top_issues,
)
from backend.core.prosody_analyzer import analyze_dual_tracks
from backend.db import storage
from backend.plugins import azure_eval, llm_client, siyuan_exporter

ROOT_DIR = Path(__file__).resolve().parents[1]
load_dotenv(ROOT_DIR / ".env")

app = FastAPI(title="English Mimic Studio API", version="0.1.0")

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


# ---- Pydantic Schemas ----

class MaterialUpdate(BaseModel):
    title: str | None = None
    transcript: str | None = None
    tags: str | None = None


class SessionTextUpdate(BaseModel):
    feedback_md: str | None = None
    next_story_md: str | None = None
    notes: str | None = None


class SettingsUpdate(BaseModel):
    values: dict[str, str]


class TestConnectionRequest(BaseModel):
    provider: str  # gemini | openai | azure | siyuan


class PromptRequest(BaseModel):
    kind: str = "coaching"  # coaching | next_story | siyuan_md


class GenerateAIRequest(BaseModel):
    kind: str = "coaching"  # coaching | next_story


# ---- Health & Audio Serving ----

@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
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


# ---- Materials ----

@app.get("/api/materials")
def list_materials() -> list[dict[str, Any]]:
    return storage.list_materials()


@app.post("/api/materials")
async def create_material(
    title: str = Form(...),
    transcript: str = Form(""),
    tags: str = Form(""),
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    if not title.strip():
        raise HTTPException(status_code=400, detail="请填写材料标题")
    wav_name, duration = _save_upload_as_wav(audio, prefix="ref")
    return storage.create_material(
        title=title.strip(),
        transcript=transcript.strip(),
        ref_audio_file=wav_name,
        duration=duration,
        tags=tags.strip(),
    )


@app.get("/api/materials/{material_id}")
def get_material(material_id: int) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    return mat


@app.patch("/api/materials/{material_id}")
def update_material(material_id: int, body: MaterialUpdate) -> dict[str, Any]:
    mat = storage.update_material(material_id, body.title, body.transcript, body.tags)
    if not mat:
        raise HTTPException(status_code=404, detail="材料不存在")
    return mat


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


@app.post("/api/compare")
async def compare_recording(
    material_id: int = Form(...),
    use_azure: bool = Form(True),
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    mat = storage.get_material(material_id)
    if not mat:
        raise HTTPException(status_code=404, detail="所选参考材料不存在")

    ref_wav = storage.AUDIO_DIR / mat["ref_audio_file"]
    if not ref_wav.exists():
        raise HTTPException(status_code=404, detail="参考音频文件丢失")

    user_wav_name, user_dur = _save_upload_as_wav(audio, prefix="usr")
    user_wav = storage.AUDIO_DIR / user_wav_name

    # 1. Pure local deterministic prosody analysis (F0 + Intensity + DTW)
    prosody = analyze_dual_tracks(ref_wav, user_wav)

    # 2. Optional Azure Speech pronunciation assessment
    settings = storage.get_all_settings()
    azure_result: dict[str, Any] | None = None
    if use_azure and settings.get("azure_speech_key") and settings.get("azure_speech_region"):
        azure_result = azure_eval.evaluate_pronunciation(
            wav_path=user_wav,
            reference_text=mat["transcript"],
            speech_key=settings["azure_speech_key"],
            speech_region=settings["azure_speech_region"],
        )
    elif use_azure:
        azure_result = {
            "enabled": False,
            "reason": "未配置 Azure Speech Key，当前为纯本地韵律对比模式。",
        }

    # 3. Filter Top 5 most salient issues
    top_issues = filter_top_issues(prosody["prosody_issues"], azure_result, top_k=5)

    return storage.create_session(
        material_id=material_id,
        user_audio_file=user_wav_name,
        user_duration=user_dur,
        prosody=prosody,
        azure=azure_result,
        top_issues=top_issues,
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
    if p == "siyuan":
        return siyuan_exporter.test_siyuan_connection(
            settings.get("siyuan_url", ""),
            settings.get("siyuan_token", ""),
        )
    raise HTTPException(status_code=400, detail=f"未知插件类型: {body.provider}")
