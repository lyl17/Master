from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field

from backend.epub_reader import db as epub_db
from backend.epub_reader import service as epub_service
from backend.epub_reader.audio_pipeline import JOB_MANAGER
from backend.epub_reader.exporter import export_vocab_csv, export_vocab_markdown
from backend.epub_reader.providers.explain_provider import ExplainProviderError
from backend.epub_reader.providers.tts_provider import DEFAULT_NARRATION_STYLE, TTSProviderError, get_tts_provider

router = APIRouter(prefix="/api/epub", tags=["epub-reader"])


class ModelAccessCheckRequest(BaseModel):
    provider: Literal["gemini", "azure"] = "gemini"
    model: str | None = None


class PreviewAudioRequest(BaseModel):
    provider: Literal["gemini", "azure"] = "gemini"
    chapter_id: str | None = None
    paragraph_id: str | None = None
    voice: str = "Schedar"
    model: str | None = None
    style_prompt: str = DEFAULT_NARRATION_STYLE


class EstimateNarrationRequest(BaseModel):
    provider: Literal["gemini", "azure"] = "gemini"
    scope: Literal["chapter", "book"] = "chapter"
    chapter_id: str = ""
    voice: str = "Schedar"
    model: str | None = None
    style_prompt: str = DEFAULT_NARRATION_STYLE
    include_headings: bool = True
    include_captions: bool = False


class GenerateNarrationRequest(BaseModel):
    provider: Literal["gemini", "azure"] = "gemini"
    scope: Literal["chapter", "book"] = "chapter"
    chapter_id: str = ""
    voice: str = "Schedar"
    model: str | None = None
    style_prompt: str = DEFAULT_NARRATION_STYLE
    include_headings: bool = True
    include_captions: bool = False
    convert_mp3: bool = False


class SpeakSnippetRequest(BaseModel):
    provider: Literal["gemini", "azure"] = "gemini"
    text: str = Field(..., min_length=1, max_length=1200)
    voice: str = "Schedar"
    model: str | None = None
    style_prompt: str = DEFAULT_NARRATION_STYLE


class ExplainRequest(BaseModel):
    target: str = Field(..., min_length=1, max_length=1200)
    target_kind: Literal["word", "phrase", "sentence"] = "word"
    sentence: str = ""
    chapter_title: str = ""
    force_gpt: bool = False
    model: str | None = None


class SaveVocabRequest(BaseModel):
    book_id: str = ""
    book_title: str = ""
    chapter_title: str = ""
    term: str = Field(..., min_length=1, max_length=500)
    target_kind: Literal["word", "phrase", "sentence"] = "word"
    ipa: str = ""
    english_def: str = ""
    chinese_meaning: str = ""
    context_explanation: str = ""
    example_en: str = ""
    example_zh: str = ""
    source_sentence: str = ""
    source_type: str = "builtin"


class ExportPackRequest(BaseModel):
    voice: str = "Schedar"
    model: str | None = None
    style_prompt: str = DEFAULT_NARRATION_STYLE
    prefer_mp3: bool = False


class ExportMp3Request(BaseModel):
    provider: Literal["gemini", "azure"] = "gemini"
    scope: Literal["book", "chapter"] = "book"
    chapter_id: str = ""
    voice: str = "Schedar"
    model: str | None = None
    style_prompt: str = DEFAULT_NARRATION_STYLE
    speed: float = Field(default=1.0, ge=0.75, le=1.5)


def _raise_tts_http(exc: TTSProviderError) -> None:
    status = 400 if exc.code in ("EMPTY_TEXT",) else 403 if exc.code == "GEMINI_TTS_MODEL_UNAVAILABLE" else 503
    raise HTTPException(
        status_code=status,
        detail={
            "code": exc.code,
            "message": str(exc),
            "retryable": exc.retryable,
            "setup_steps": exc.setup_steps,
            "available_models": exc.available_models,
        },
    )


@router.get("/config")
def api_epub_config() -> dict[str, Any]:
    return epub_service.get_runtime_config()


@router.post("/tts/check")
def api_epub_check_tts(body: ModelAccessCheckRequest) -> dict[str, Any]:
    return get_tts_provider(body.provider).check_model_access(body.model)


@router.get("/books")
def api_epub_list_books() -> dict[str, Any]:
    return {"items": epub_service.list_books()}


@router.post("/books/import")
async def api_epub_import_book(file: UploadFile = File(...)) -> dict[str, Any]:
    fname = (file.filename or "book.epub").strip()
    if not fname.lower().endswith(".epub"):
        raise HTTPException(status_code=400, detail={"code": "INVALID_FILE", "message": "请选择 .epub 格式的电子书文件。"})
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail={"code": "EMPTY_FILE", "message": "上传的 EPUB 文件为空。"})
    if len(raw) > 120 * 1024 * 1024:
        raise HTTPException(status_code=413, detail={"code": "FILE_TOO_LARGE", "message": "单个 EPUB 文件请小于 120 MB。"})
    try:
        return epub_service.import_epub_file(raw, filename=fname)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "EPUB_PARSE_ERROR", "message": str(exc)}) from exc


@router.get("/books/{book_id}")
def api_epub_get_book(
    book_id: str,
    model: str | None = Query(default=None),
    voice: str | None = Query(default=None),
    style_prompt: str | None = Query(default=None),
) -> dict[str, Any]:
    try:
        return epub_service.get_book_detail(book_id, model=model, voice=voice, style_prompt=style_prompt)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "BOOK_NOT_FOUND", "message": str(exc)}) from exc


@router.delete("/books/{book_id}")
def api_epub_delete_book(book_id: str) -> dict[str, Any]:
    ok = epub_service.delete_book(book_id)
    if not ok:
        raise HTTPException(status_code=404, detail={"code": "BOOK_NOT_FOUND", "message": "书籍不存在。"})
    return {"deleted": True, "id": book_id}


@router.get("/books/{book_id}/chapters/{chapter_id}")
def api_epub_get_chapter(
    book_id: str,
    chapter_id: str,
    model: str | None = Query(default=None),
    voice: str | None = Query(default=None),
    style_prompt: str | None = Query(default=None),
) -> dict[str, Any]:
    try:
        return epub_service.get_chapter_detail(
            book_id, chapter_id, model=model, voice=voice, style_prompt=style_prompt
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "CHAPTER_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/books/{book_id}/preview")
def api_epub_preview(book_id: str, body: PreviewAudioRequest) -> dict[str, Any]:
    try:
        return epub_service.synthesize_preview(
            book_id=book_id,
            chapter_id=body.chapter_id,
            paragraph_id=body.paragraph_id,
            voice=body.voice,
            style_prompt=body.style_prompt,
            model=body.model,
            tts_provider_name=body.provider,
        )
    except TTSProviderError as exc:
        _raise_tts_http(exc)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "PREVIEW_ERROR", "message": str(exc)}) from exc
    return {}


@router.post("/books/{book_id}/estimate")
def api_epub_estimate(book_id: str, body: EstimateNarrationRequest) -> dict[str, Any]:
    if body.scope == "chapter" and not body.chapter_id:
        raise HTTPException(status_code=422, detail={"code": "CHAPTER_REQUIRED", "message": "预估单章费用时必须指定章节。"})
    try:
        return epub_service.estimate_narration(
            book_id=book_id,
            scope=body.scope,
            chapter_id=body.chapter_id,
            voice=body.voice,
            style_prompt=body.style_prompt,
            model=body.model,
            tts_provider_name=body.provider,
            include_headings=body.include_headings,
            include_captions=body.include_captions,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "BOOK_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/books/{book_id}/generate")
def api_epub_generate(book_id: str, body: GenerateNarrationRequest) -> dict[str, Any]:
    if body.scope == "chapter" and not body.chapter_id:
        raise HTTPException(status_code=422, detail={"code": "CHAPTER_REQUIRED", "message": "生成单章旁白时必须指定章节。"})
    try:
        return epub_service.start_narration_job(
            book_id=book_id,
            scope=body.scope,
            chapter_id=body.chapter_id,
            voice=body.voice,
            style_prompt=body.style_prompt,
            model=body.model,
            tts_provider_name=body.provider,
            include_headings=body.include_headings,
            include_captions=body.include_captions,
            convert_mp3=body.convert_mp3,
            run_sync=False,
        )
    except TTSProviderError as exc:
        _raise_tts_http(exc)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "BOOK_NOT_FOUND", "message": str(exc)}) from exc
    return {}


@router.get("/books/{book_id}/jobs")
def api_epub_list_jobs(book_id: str) -> dict[str, Any]:
    return {"items": JOB_MANAGER.list_jobs(book_id)}


@router.get("/jobs/{job_id}")
def api_epub_get_job(job_id: str) -> dict[str, Any]:
    job = JOB_MANAGER.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "JOB_NOT_FOUND", "message": "任务不存在。"})
    return job


@router.post("/jobs/{job_id}/cancel")
def api_epub_cancel_job(job_id: str) -> dict[str, Any]:
    job = JOB_MANAGER.cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "JOB_NOT_FOUND", "message": "任务不存在。"})
    return job


@router.post("/jobs/{job_id}/resume")
def api_epub_resume_job(job_id: str) -> dict[str, Any]:
    existing = JOB_MANAGER.get_job(job_id)
    if not existing:
        raise HTTPException(status_code=404, detail={"code": "JOB_NOT_FOUND", "message": "任务不存在。"})
    job_prov = "azure" if str(existing.get("model") or "").startswith("azure") else "gemini"
    tts = get_tts_provider(job_prov)
    access = tts.check_model_access(existing.get("model"))
    if not access.get("ok"):
        raise HTTPException(
            status_code=403,
            detail={
                "code": access.get("code") or "GEMINI_TTS_MODEL_UNAVAILABLE",
                "message": access.get("message") or "无法访问指定 TTS 模型。",
                "setup_steps": access.get("setup_steps") or [],
                "available_models": access.get("available_tts_models") or [],
            },
        )
    return JOB_MANAGER.resume_job(job_id, run_sync=False, provider=tts)


@router.post("/books/{book_id}/speak-snippet")
def api_epub_speak_snippet(book_id: str, body: SpeakSnippetRequest) -> dict[str, Any]:
    try:
        return epub_service.synthesize_snippet(
            book_id=book_id,
            text=body.text,
            voice=body.voice,
            style_prompt=body.style_prompt,
            model=body.model,
            tts_provider_name=body.provider,
        )
    except TTSProviderError as exc:
        _raise_tts_http(exc)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_SNIPPET", "message": str(exc)}) from exc
    return {}


@router.get("/audio/{cache_key}")
def api_epub_get_audio(
    cache_key: str,
    format: Literal["wav", "mp3"] = Query(default="wav"),
) -> FileResponse:
    conn = epub_db.get_conn()
    try:
        row = conn.execute(
            "SELECT wav_path, mp3_path FROM epub_audio_cache WHERE cache_key = ?",
            (cache_key,),
        ).fetchone()
    finally:
        conn.close()
    if not row:
        raise HTTPException(status_code=404, detail={"code": "AUDIO_NOT_FOUND", "message": "音频缓存不存在。"})

    if format == "mp3" and row["mp3_path"]:
        mp3_file = Path(row["mp3_path"])
        if mp3_file.is_file():
            return FileResponse(mp3_file, media_type="audio/mpeg", filename=mp3_file.name)

    wav_file = Path(row["wav_path"])
    if not wav_file.is_file():
        raise HTTPException(status_code=404, detail={"code": "AUDIO_FILE_MISSING", "message": "本地音频文件已丢失，请重新生成。"})
    return FileResponse(wav_file, media_type="audio/wav", filename=wav_file.name)


@router.post("/books/{book_id}/explain")
def api_epub_explain(book_id: str, body: ExplainRequest) -> dict[str, Any]:
    try:
        return epub_service.explain_selection(
            book_id=book_id,
            target=body.target,
            target_kind=body.target_kind,
            sentence=body.sentence,
            chapter_title=body.chapter_title,
            force_gpt=body.force_gpt,
            model=body.model,
        )
    except ExplainProviderError as exc:
        raise HTTPException(
            status_code=503 if exc.code == "OPENAI_API_KEY_MISSING" else 502,
            detail={
                "code": exc.code,
                "message": str(exc),
                "setup_steps": exc.setup_steps,
            },
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_TARGET", "message": str(exc)}) from exc


@router.get("/vocab")
def api_epub_list_vocab(
    book_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
) -> dict[str, Any]:
    items = epub_service.list_saved_vocab(book_id=book_id, q=q)
    return {"items": items, "count": len(items)}


@router.post("/vocab")
def api_epub_save_vocab(body: SaveVocabRequest) -> dict[str, Any]:
    try:
        item = epub_service.save_vocab_item(body.model_dump())
        return {"ok": True, "item": item}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_VOCAB", "message": str(exc)}) from exc


@router.delete("/vocab/{vocab_id}")
def api_epub_delete_vocab(vocab_id: str) -> dict[str, Any]:
    ok = epub_service.delete_saved_vocab(vocab_id)
    if not ok:
        raise HTTPException(status_code=404, detail={"code": "VOCAB_NOT_FOUND", "message": "生词不存在。"})
    return {"deleted": True, "id": vocab_id}


@router.get("/vocab/export")
def api_epub_export_vocab(
    format: Literal["csv", "md"] = Query(default="csv"),
    book_id: str | None = Query(default=None),
) -> PlainTextResponse:
    items = epub_service.list_saved_vocab(book_id=book_id)
    if format == "md":
        content = export_vocab_markdown(items)
        return PlainTextResponse(
            content=content,
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="epub_vocab.md"'},
        )
    content = export_vocab_csv(items)
    return PlainTextResponse(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="epub_vocab.csv"'},
    )


@router.post("/books/{book_id}/export-pack")
def api_epub_export_pack(book_id: str, body: ExportPackRequest) -> dict[str, Any]:
    try:
        return epub_service.export_book_pack(
            book_id=book_id,
            voice=body.voice,
            style_prompt=body.style_prompt,
            model=body.model,
            prefer_mp3=body.prefer_mp3,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "BOOK_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/books/{book_id}/export-mp3")
def api_epub_export_mp3(book_id: str, body: ExportMp3Request) -> dict[str, Any]:
    try:
        return epub_service.export_book_mp3(
            book_id=book_id,
            scope=body.scope,
            chapter_id=body.chapter_id,
            voice=body.voice,
            style_prompt=body.style_prompt,
            model=body.model,
            tts_provider_name=body.provider,
            speed=body.speed,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "EXPORT_MP3_ERROR", "message": str(exc)}) from exc


@router.get("/exports/{filename}")
def api_epub_download_export(filename: str) -> FileResponse:
    safe_name = Path(filename).name
    target = (epub_db.EPUB_EXPORTS_DIR / safe_name).resolve()
    if not target.is_file() or epub_db.EPUB_EXPORTS_DIR.resolve() not in target.parents:
        raise HTTPException(status_code=404, detail={"code": "EXPORT_NOT_FOUND", "message": "导出文件不存在。"})
    ext = target.suffix.lower()
    mtype = "audio/mpeg" if ext == ".mp3" else "audio/wav" if ext == ".wav" else "application/zip"
    return FileResponse(target, media_type=mtype, filename=safe_name)
