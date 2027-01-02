from __future__ import annotations

import json
import re
import uuid
from pathlib import Path
from typing import Any

from backend.epub_reader import db as epub_db
from backend.epub_reader.audio_pipeline import (
    JOB_MANAGER,
    _select_target_paragraphs,
    build_audio_cache_key,
    compute_style_hash,
    sha256_str,
    synthesize_or_get_cached_audio,
)
from backend.epub_reader.builtin_vocab import lookup_builtin_vocab, lookup_ipa
from backend.epub_reader.exporter import build_portable_pack, export_merged_mp3, export_vocab_csv, export_vocab_markdown
from backend.epub_reader.parser import parse_epub_bytes, sha256_text
from backend.epub_reader.providers.explain_provider import ExplainProvider, ExplainProviderError, get_explain_provider
from backend.epub_reader.providers.tts_provider import (
    AZURE_AUDIOBOOK_VOICES,
    AZURE_TTS_MODELS,
    DEFAULT_AZURE_TTS_MODEL,
    DEFAULT_AZURE_TTS_VOICE,
    DEFAULT_GEMINI_TTS_VOICE,
    DEFAULT_NARRATION_STYLE,
    GEMINI_AUDIOBOOK_VOICES,
    GEMINI_TTS_MODELS,
    TTSProvider,
    TTSProviderError,
    estimate_tts_cost,
    get_tts_provider,
)


def get_runtime_config() -> dict[str, Any]:
    """Return environment configuration status WITHOUT ever exposing or printing API keys."""
    gem = get_tts_provider("gemini")
    az = get_tts_provider("azure")
    expl = get_explain_provider()
    default_voice = getattr(gem, "default_voice", lambda: DEFAULT_GEMINI_TTS_VOICE)()
    return {
        "gemini_configured": gem.is_configured(),
        "azure_configured": az.is_configured(),
        "openai_configured": expl.is_configured(),
        "tts_provider": gem.provider_name,
        "tts_model": gem.default_model(),
        "tts_voice": default_voice,
        "voices": gem.list_voices(),
        "tts_providers": [
            {
                "id": "gemini",
                "label": "Google Gemini TTS（最像真人有声书）",
                "configured": gem.is_configured(),
                "default_model": gem.default_model(),
                "models": GEMINI_TTS_MODELS,
                "default_voice": default_voice,
                "voices": GEMINI_AUDIOBOOK_VOICES,
                "pricing_note": "Flash-Lite 约 $1.22/万词（省 33%）；Flash 约 $1.83/万词。",
            },
            {
                "id": "azure",
                "label": "Azure Speech Neural（F0 每月免费 8.3 万词）",
                "configured": az.is_configured(),
                "default_model": DEFAULT_AZURE_TTS_MODEL,
                "models": AZURE_TTS_MODELS,
                "default_voice": DEFAULT_AZURE_TTS_VOICE,
                "voices": AZURE_AUDIOBOOK_VOICES,
                "pricing_note": "F0 免费层每月 50 万字符免费（约 8.3 万词），超出约 $0.96/万词。",
            },
        ],
        "default_style_prompt": DEFAULT_NARRATION_STYLE,
        "explain_provider": expl.provider_name,
        "explain_model": expl.default_model(),
    }


def import_epub_file(data: bytes, filename: str) -> dict[str, Any]:
    """Import an EPUB read-only (never mutating the original archive) and persist chapters/paragraphs/glossary."""
    parsed = parse_epub_bytes(data, filename=filename)
    epub_db.init_db()

    conn = epub_db.get_conn()
    try:
        existing = conn.execute(
            "SELECT id FROM epub_books WHERE epub_hash = ?",
            (parsed.epub_hash,),
        ).fetchone()
        if existing:
            return get_book_detail(str(existing["id"]))

        # Store original EPUB untouched in data/epub/originals/<hash>.epub
        orig_path = epub_db.EPUB_ORIGINALS_DIR / f"{parsed.epub_hash[:16]}.epub"
        if not orig_path.exists():
            orig_path.write_bytes(data)

        book_id = f"epub_{uuid.uuid4().hex[:10]}"
        now_iso = epub_db.utc_now_iso()
        total_paras = sum(len(c.paragraphs) for c in parsed.chapters)

        conn.execute(
            """
            INSERT INTO epub_books (
                id, epub_hash, filename, original_path, title, author, language,
                chapter_count, paragraph_count, glossary_count, metadata_json,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                book_id,
                parsed.epub_hash,
                filename,
                str(orig_path),
                parsed.title,
                parsed.author,
                parsed.language,
                len(parsed.chapters),
                total_paras,
                len(parsed.glossary),
                json.dumps(parsed.metadata, ensure_ascii=False),
                now_iso,
                now_iso,
            ),
        )

        href_to_ch_id: dict[str, str] = {}
        global_para_seq = 0
        for ch_idx, ch in enumerate(parsed.chapters, start=1):
            ch_id = f"ch_{uuid.uuid4().hex[:10]}"
            href_to_ch_id[ch.href] = ch_id
            w_count = sum(len(p.text.split()) for p in ch.paragraphs)
            conn.execute(
                """
                INSERT INTO epub_chapters (
                    id, book_id, chapter_index, title, depth, href, paragraph_count, word_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (ch_id, book_id, ch_idx, ch.title, ch.depth, ch.href, len(ch.paragraphs), w_count),
            )
            for local_idx, para in enumerate(ch.paragraphs, start=1):
                global_para_seq += 1
                pid = f"p_{ch_idx:03d}_{local_idx:04d}_{uuid.uuid4().hex[:6]}"
                conn.execute(
                    """
                    INSERT INTO epub_paragraphs (
                        id, book_id, chapter_id, para_index, kind, heading_level,
                        text, text_hash, speakable_default, annotations_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        pid,
                        book_id,
                        ch_id,
                        local_idx,
                        para.kind,
                        para.heading_level,
                        para.text,
                        para.text_hash,
                        1 if para.speakable_default else 0,
                        json.dumps(para.annotations, ensure_ascii=False),
                    ),
                )

        for g in parsed.glossary:
            gid = f"gl_{uuid.uuid4().hex[:10]}"
            conn.execute(
                """
                INSERT INTO epub_book_glossary (
                    id, book_id, term, term_key, definition, source_chapter_id, note_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    gid,
                    book_id,
                    g.term,
                    g.term_key,
                    g.definition,
                    href_to_ch_id.get(g.source_chapter_href, ""),
                    g.note_id,
                ),
            )
        conn.commit()
    finally:
        conn.close()

    return get_book_detail(book_id)


def list_books() -> list[dict[str, Any]]:
    epub_db.init_db()
    conn = epub_db.get_conn()
    try:
        rows = conn.execute("SELECT * FROM epub_books ORDER BY updated_at DESC").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["metadata"] = epub_db.parse_json_col(d.pop("metadata_json", "{}"), {})
            out.append(d)
        return out
    finally:
        conn.close()


def delete_book(book_id: str) -> bool:
    conn = epub_db.get_conn()
    try:
        cur = conn.execute("DELETE FROM epub_books WHERE id = ?", (book_id,))
        conn.execute("DELETE FROM epub_audio_cache WHERE book_id = ?", (book_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def get_book_detail(
    book_id: str,
    *,
    model: str | None = None,
    voice: str | None = None,
    style_prompt: str | None = None,
) -> dict[str, Any]:
    tts = get_tts_provider()
    eff_model = (model or tts.default_model()).strip()
    eff_voice = (voice or getattr(tts, "default_voice", lambda: DEFAULT_GEMINI_TTS_VOICE)()).strip()
    eff_style = re.sub(r"\s+", " ", (style_prompt or DEFAULT_NARRATION_STYLE)).strip()
    style_hash = compute_style_hash(eff_style)

    conn = epub_db.get_conn()
    try:
        book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        if not book:
            raise ValueError("未找到对应的 EPUB 书籍。")
        chapters = conn.execute(
            "SELECT * FROM epub_chapters WHERE book_id = ? ORDER BY chapter_index ASC",
            (book_id,),
        ).fetchall()
        cached_counts = conn.execute(
            """
            SELECT chapter_id, COUNT(*) AS cnt
            FROM epub_audio_cache
            WHERE book_id = ? AND kind IN ('paragraph', 'heading', 'caption')
              AND model = ? AND voice = ? AND style_hash = ?
            GROUP BY chapter_id
            """,
            (book_id, eff_model, eff_voice, style_hash),
        ).fetchall()
        cnt_map = {str(r["chapter_id"]): int(r["cnt"]) for r in cached_counts}
        glossary_rows = conn.execute(
            "SELECT * FROM epub_book_glossary WHERE book_id = ? ORDER BY term ASC",
            (book_id,),
        ).fetchall()
    finally:
        conn.close()

    book_d = dict(book)
    book_d["metadata"] = epub_db.parse_json_col(book_d.pop("metadata_json", "{}"), {})
    book_d["chapters"] = [
        {
            **dict(ch),
            "cached_audio_count": cnt_map.get(str(ch["id"]), 0),
        }
        for ch in chapters
    ]
    book_d["glossary"] = [dict(g) for g in glossary_rows]
    book_d["active_audio_profile"] = {
        "model": eff_model,
        "voice": eff_voice,
        "style_hash": style_hash,
    }
    return book_d


def get_chapter_detail(
    book_id: str,
    chapter_id: str,
    *,
    model: str | None = None,
    voice: str | None = None,
    style_prompt: str | None = None,
) -> dict[str, Any]:
    tts = get_tts_provider()
    eff_model = (model or tts.default_model()).strip()
    eff_voice = (voice or getattr(tts, "default_voice", lambda: DEFAULT_GEMINI_TTS_VOICE)()).strip()
    eff_style = re.sub(r"\s+", " ", (style_prompt or DEFAULT_NARRATION_STYLE)).strip()
    style_hash = compute_style_hash(eff_style)

    conn = epub_db.get_conn()
    try:
        ch = conn.execute(
            "SELECT * FROM epub_chapters WHERE id = ? AND book_id = ?",
            (chapter_id, book_id),
        ).fetchone()
        if not ch:
            raise ValueError("未找到该章节。")
        paras = conn.execute(
            "SELECT * FROM epub_paragraphs WHERE chapter_id = ? ORDER BY para_index ASC",
            (chapter_id,),
        ).fetchall()
        audio_rows = conn.execute(
            """
            SELECT paragraph_id, cache_key, duration_sec, wav_path, mp3_path, chunk_count
            FROM epub_audio_cache
            WHERE book_id = ? AND chapter_id = ? AND model = ? AND voice = ? AND style_hash = ?
            """,
            (book_id, chapter_id, eff_model, eff_voice, style_hash),
        ).fetchall()
    finally:
        conn.close()

    audio_map: dict[str, dict[str, Any]] = {}
    for ar in audio_rows:
        wp = Path(ar["wav_path"])
        if wp.exists() and wp.stat().st_size > 44:
            mp3_exists = bool(ar["mp3_path"] and Path(ar["mp3_path"]).exists())
            audio_map[str(ar["paragraph_id"])] = {
                "cache_key": ar["cache_key"],
                "audio_url": f"/api/epub/audio/{ar['cache_key']}",
                "mp3_url": f"/api/epub/audio/{ar['cache_key']}?format=mp3" if mp3_exists else None,
                "duration_sec": float(ar["duration_sec"] or 0),
                "chunk_count": int(ar["chunk_count"] or 1),
            }

    out_paras = []
    for p in paras:
        pd = dict(p)
        pd["speakable_default"] = bool(pd["speakable_default"])
        pd["annotations"] = epub_db.parse_json_col(pd.pop("annotations_json", "[]"), [])
        pd["audio"] = audio_map.get(str(p["id"]))
        out_paras.append(pd)

    return {
        **dict(ch),
        "paragraphs": out_paras,
    }


def synthesize_preview(
    *,
    book_id: str,
    chapter_id: str | None = None,
    paragraph_id: str | None = None,
    voice: str,
    style_prompt: str,
    model: str | None = None,
    tts_provider_name: str | None = None,
    provider: TTSProvider | None = None,
) -> dict[str, Any]:
    """Synthesize a short audition sample (capped to first ~2 sentences) so the user can confirm voice/style."""
    tts = provider or get_tts_provider(tts_provider_name)
    eff_model = (model or tts.default_model()).strip()

    access = tts.check_model_access(eff_model)
    if not access.get("ok"):
        raise TTSProviderError(
            access.get("message") or "无法访问指定 Gemini TTS 模型。",
            code=str(access.get("code") or "GEMINI_TTS_MODEL_UNAVAILABLE"),
            setup_steps=access.get("setup_steps") or [],
            available_models=access.get("available_tts_models") or [],
        )

    conn = epub_db.get_conn()
    try:
        book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        if not book:
            raise ValueError("未找到对应的 EPUB 书籍。")
        para = None
        if paragraph_id:
            para = conn.execute(
                "SELECT p.*, c.chapter_index FROM epub_paragraphs p JOIN epub_chapters c ON c.id=p.chapter_id WHERE p.id=? AND p.book_id=?",
                (paragraph_id, book_id),
            ).fetchone()
        if not para and chapter_id:
            para = conn.execute(
                "SELECT p.*, c.chapter_index FROM epub_paragraphs p JOIN epub_chapters c ON c.id=p.chapter_id WHERE p.chapter_id=? AND p.kind='paragraph' ORDER BY p.para_index ASC LIMIT 1",
                (chapter_id,),
            ).fetchone()
        if not para:
            para = conn.execute(
                "SELECT p.*, c.chapter_index FROM epub_paragraphs p JOIN epub_chapters c ON c.id=p.chapter_id WHERE p.book_id=? AND p.kind='paragraph' ORDER BY c.chapter_index ASC, p.para_index ASC LIMIT 1",
                (book_id,),
            ).fetchone()
        if not para:
            raise ValueError("该书没有可供试听的正文段落。")
        epub_hash = str(book["epub_hash"])
        para_d = dict(para)
    finally:
        conn.close()

    # Use first 1–2 sentences verbatim for fast, low-cost voice audition
    from backend.epub_reader.audio_pipeline import split_sentences_preserving_text

    sents = split_sentences_preserving_text(str(para_d["text"]))
    sample_text = " ".join(sents[:2]).strip() if sents else str(para_d["text"])[:280]
    if len(sample_text) > 340 and len(sents) > 1:
        sample_text = sents[0]

    res = synthesize_or_get_cached_audio(
        book_id=book_id,
        chapter_id=str(para_d["chapter_id"]),
        chapter_index=int(para_d["chapter_index"]),
        paragraph_id=f"preview_{para_d['id']}",
        kind="preview",
        epub_hash=epub_hash,
        text=sample_text,
        text_hash=sha256_text(sample_text),
        voice=voice,
        style_prompt=style_prompt,
        model=eff_model,
        provider=tts,
    )
    return {
        **res,
        "sample_text": sample_text,
        "paragraph_id": para_d["id"],
    }


def synthesize_snippet(
    *,
    book_id: str,
    text: str,
    voice: str,
    style_prompt: str,
    model: str | None = None,
    tts_provider_name: str | None = None,
    provider: TTSProvider | None = None,
) -> dict[str, Any]:
    """Synthesize and cache standalone audio for a clicked word, phrase, or sentence."""
    clean = re.sub(r"\s+", " ", (text or "")).strip()
    if not clean:
        raise ValueError("朗读内容不能为空。")
    if len(clean) > 1200:
        raise ValueError("单次选区朗读请控制在 1200 字符以内。")

    tts = provider or get_tts_provider(tts_provider_name)
    eff_model = (model or tts.default_model()).strip()

    conn = epub_db.get_conn()
    try:
        book = conn.execute("SELECT epub_hash FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        epub_hash = str(book["epub_hash"]) if book else "snippet_global"
    finally:
        conn.close()

    snippet_style = (
        "Read this English word, phrase, or sentence clearly and naturally with clean American pronunciation. "
        "Read it exactly as written without adding extra commentary."
    )
    return synthesize_or_get_cached_audio(
        book_id=book_id,
        chapter_id="snippets",
        chapter_index=0,
        paragraph_id=f"snip_{sha256_text(clean)[:12]}",
        kind="snippet",
        epub_hash=epub_hash,
        text=clean,
        text_hash=sha256_text(clean),
        voice=voice,
        style_prompt=snippet_style if len(clean.split()) <= 4 else style_prompt,
        model=eff_model,
        provider=tts,
    )


def explain_selection(
    *,
    book_id: str,
    target: str,
    target_kind: str,
    sentence: str = "",
    chapter_title: str = "",
    force_gpt: bool = False,
    model: str | None = None,
    provider: ExplainProvider | None = None,
) -> dict[str, Any]:
    """
    Explain a word, phrase, or sentence following priority order:
    1. Book's own extracted glossary/annotations (unless force_gpt=True)
    2. Built-in B1-B2 learner glossary + cmudict IPA (unless force_gpt=True)
    3. Local SQLite explain cache
    4. OpenAI GPT Structured Output (grounded strictly in the original sentence)
    """
    clean_target = re.sub(r"\s+", " ", (target or "")).strip()
    if target_kind == "word":
        clean_target = re.sub(r"^[^A-Za-z'-]+|[^A-Za-z'-]+$", "", clean_target)
    if not clean_target:
        raise ValueError("请选择有效的英文单词、短语或句子。")

    term_key = clean_target.lower()
    sent_clean = re.sub(r"\s+", " ", (sentence or "")).strip()
    sent_hash = sha256_text(sent_clean)

    conn = epub_db.get_conn()
    try:
        book_row = conn.execute("SELECT title FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        book_title = str(book_row["title"]) if book_row else ""

        # Priority 1: Book's own extracted glossary/notes
        if not force_gpt and book_id:
            gl = conn.execute(
                "SELECT * FROM epub_book_glossary WHERE book_id = ? AND term_key = ? LIMIT 1",
                (book_id, term_key),
            ).fetchone()
            if gl:
                return {
                    "target": clean_target,
                    "target_kind": target_kind,
                    "ipa": lookup_ipa(clean_target) if target_kind == "word" else "",
                    "english_def": gl["definition"],
                    "chinese_meaning": "",
                    "context_explanation": f"原书自带词汇注释：{gl['definition']}",
                    "example_en": sent_clean[:200],
                    "example_zh": "",
                    "source_type": "book_glossary",
                    "cached": True,
                }
    finally:
        conn.close()

    # Priority 2: Built-in B1-B2 glossary for single words
    if not force_gpt and target_kind == "word":
        builtin_hit = lookup_builtin_vocab(clean_target, sent_clean)
        if builtin_hit:
            return {
                **builtin_hit,
                "target_kind": "word",
                "cached": True,
            }

    # Priority 3: Local GPT explain cache
    expl = provider or get_explain_provider()
    eff_model = (model or expl.default_model()).strip()
    cache_key = sha256_str(f"{term_key}|{target_kind}|{sent_hash}|{expl.provider_name}|{eff_model}")

    conn = epub_db.get_conn()
    try:
        cached = conn.execute("SELECT payload_json FROM epub_explain_cache WHERE cache_key = ?", (cache_key,)).fetchone()
    finally:
        conn.close()

    if cached:
        payload = epub_db.parse_json_col(cached["payload_json"], None)
        if isinstance(payload, dict):
            return {**payload, "cached": True}

    # Priority 4: Call GPT API
    result = expl.explain(
        target=clean_target,
        target_kind=target_kind,
        sentence=sent_clean,
        book_title=book_title,
        chapter_title=chapter_title,
        model=eff_model,
    )

    conn = epub_db.get_conn()
    try:
        conn.execute(
            """
            INSERT INTO epub_explain_cache (
                cache_key, target_text, target_kind, sentence_hash,
                provider, model, payload_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json
            """,
            (
                cache_key,
                clean_target,
                target_kind,
                sent_hash,
                expl.provider_name,
                eff_model,
                json.dumps(result, ensure_ascii=False),
                epub_db.utc_now_iso(),
            ),
        )
        conn.commit()
    finally:
        conn.close()

    return {**result, "cached": False}


def save_vocab_item(payload: dict[str, Any]) -> dict[str, Any]:
    epub_db.init_db()
    term = re.sub(r"\s+", " ", str(payload.get("term") or "")).strip()
    if not term:
        raise ValueError("词汇不能为空。")
    term_key = term.lower()
    book_id = str(payload.get("book_id") or "").strip()
    now_iso = epub_db.utc_now_iso()
    vid = f"ev_{uuid.uuid4().hex[:10]}"

    conn = epub_db.get_conn()
    try:
        book_title = str(payload.get("book_title") or "").strip()
        if book_id and not book_title:
            row = conn.execute("SELECT title FROM epub_books WHERE id = ?", (book_id,)).fetchone()
            if row:
                book_title = str(row["title"])

        conn.execute(
            """
            INSERT INTO epub_saved_vocab (
                id, book_id, book_title, chapter_title, term, term_key, target_kind,
                ipa, english_def, chinese_meaning, context_explanation,
                example_en, example_zh, source_sentence, source_type,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(book_id, term_key) DO UPDATE SET
                chapter_title = excluded.chapter_title,
                ipa = excluded.ipa,
                english_def = excluded.english_def,
                chinese_meaning = excluded.chinese_meaning,
                context_explanation = excluded.context_explanation,
                example_en = excluded.example_en,
                example_zh = excluded.example_zh,
                source_sentence = excluded.source_sentence,
                source_type = excluded.source_type,
                updated_at = excluded.updated_at
            """,
            (
                vid,
                book_id,
                book_title,
                str(payload.get("chapter_title") or ""),
                term,
                term_key,
                str(payload.get("target_kind") or "word"),
                str(payload.get("ipa") or ""),
                str(payload.get("english_def") or ""),
                str(payload.get("chinese_meaning") or ""),
                str(payload.get("context_explanation") or ""),
                str(payload.get("example_en") or ""),
                str(payload.get("example_zh") or ""),
                str(payload.get("source_sentence") or ""),
                str(payload.get("source_type") or "builtin"),
                now_iso,
                now_iso,
            ),
        )
        conn.commit()
        saved = conn.execute(
            "SELECT * FROM epub_saved_vocab WHERE book_id = ? AND term_key = ?",
            (book_id, term_key),
        ).fetchone()
        return dict(saved) if saved else {}
    finally:
        conn.close()


def list_saved_vocab(book_id: str | None = None, q: str | None = None) -> list[dict[str, Any]]:
    epub_db.init_db()
    conn = epub_db.get_conn()
    try:
        clauses: list[str] = []
        params: list[Any] = []
        if book_id:
            clauses.append("book_id = ?")
            params.append(book_id)
        if q and q.strip():
            like = f"%{q.strip()}%"
            clauses.append("(term LIKE ? OR chinese_meaning LIKE ? OR english_def LIKE ?)")
            params.extend([like, like, like])
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = conn.execute(
            f"SELECT * FROM epub_saved_vocab {where} ORDER BY updated_at DESC",
            tuple(params),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def delete_saved_vocab(vocab_id: str) -> bool:
    conn = epub_db.get_conn()
    try:
        cur = conn.execute("DELETE FROM epub_saved_vocab WHERE id = ?", (vocab_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def estimate_narration(
    *,
    book_id: str,
    scope: str,
    chapter_id: str = "",
    voice: str,
    style_prompt: str,
    model: str | None = None,
    tts_provider_name: str | None = None,
    include_headings: bool = True,
    include_captions: bool = False,
) -> dict[str, Any]:
    """Compute exact remaining word/char counts and estimated USD cost before bulk synthesis."""
    tts = get_tts_provider(tts_provider_name)
    eff_model = (model or tts.default_model()).strip()
    eff_voice = (voice or tts.default_voice()).strip()

    conn = epub_db.get_conn()
    try:
        book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        if not book:
            raise ValueError("未找到对应的 EPUB 书籍。")
        epub_hash = str(book["epub_hash"])
        targets = _select_target_paragraphs(
            conn,
            book_id=book_id,
            scope=scope,
            chapter_id=chapter_id,
            include_headings=include_headings,
            include_captions=include_captions,
        )
        cached_keys: set[str] = set()
        for row in conn.execute(
            "SELECT cache_key, wav_path FROM epub_audio_cache WHERE book_id = ?",
            (book_id,),
        ).fetchall():
            if row["wav_path"] and Path(row["wav_path"]).exists():
                cached_keys.add(str(row["cache_key"]))
    finally:
        conn.close()

    total_paras = len(targets)
    cached_paras = 0
    remaining_paras = 0
    remaining_words = 0
    remaining_chars = 0

    for p in targets:
        ck, _ = build_audio_cache_key(
            epub_hash=epub_hash,
            text_hash=str(p["text_hash"]),
            model=eff_model,
            voice=eff_voice,
            style_prompt=style_prompt,
        )
        if ck in cached_keys:
            cached_paras += 1
        else:
            remaining_paras += 1
            txt = str(p["text"] or "")
            remaining_words += len(txt.split())
            remaining_chars += len(txt)

    cost = estimate_tts_cost(
        provider_name=tts.provider_name,
        model=eff_model,
        remaining_words=remaining_words,
        remaining_chars=remaining_chars,
    )
    return {
        "scope": scope,
        "provider": tts.provider_name,
        "model": eff_model,
        "voice": eff_voice,
        "total_paragraphs": total_paras,
        "cached_paragraphs": cached_paras,
        "remaining_paragraphs": remaining_paras,
        "remaining_words": remaining_words,
        "remaining_chars": remaining_chars,
        **cost,
    }


def start_narration_job(
    *,
    book_id: str,
    scope: str,
    chapter_id: str = "",
    voice: str,
    style_prompt: str,
    model: str | None = None,
    tts_provider_name: str | None = None,
    include_headings: bool = True,
    include_captions: bool = False,
    convert_mp3: bool = False,
    run_sync: bool = False,
    provider: TTSProvider | None = None,
) -> dict[str, Any]:
    tts = provider or get_tts_provider(tts_provider_name)
    eff_model = (model or tts.default_model()).strip()

    access = tts.check_model_access(eff_model)
    if not access.get("ok"):
        raise TTSProviderError(
            access.get("message") or "无法访问指定 Gemini TTS 模型。",
            code=str(access.get("code") or "GEMINI_TTS_MODEL_UNAVAILABLE"),
            setup_steps=access.get("setup_steps") or [],
            available_models=access.get("available_tts_models") or [],
        )

    return JOB_MANAGER.start_job(
        book_id=book_id,
        scope=scope,
        chapter_id=chapter_id,
        voice=voice,
        style_prompt=style_prompt,
        model=eff_model,
        include_headings=include_headings,
        include_captions=include_captions,
        convert_mp3=convert_mp3,
        run_sync=run_sync,
        provider=tts,
    )


def export_book_pack(
    *,
    book_id: str,
    voice: str,
    style_prompt: str,
    model: str | None = None,
    prefer_mp3: bool = False,
) -> dict[str, Any]:
    tts = get_tts_provider()
    eff_model = (model or tts.default_model()).strip()
    norm_style = re.sub(r"\s+", " ", (style_prompt or DEFAULT_NARRATION_STYLE)).strip()
    style_hash = compute_style_hash(norm_style)
    return build_portable_pack(
        book_id=book_id,
        model=eff_model,
        voice=voice,
        style_hash=style_hash,
        prefer_mp3=prefer_mp3,
    )


def export_book_mp3(
    *,
    book_id: str,
    scope: str = "book",
    chapter_id: str = "",
    voice: str,
    style_prompt: str,
    model: str | None = None,
    tts_provider_name: str | None = None,
    speed: float = 1.0,
) -> dict[str, Any]:
    tts = get_tts_provider(tts_provider_name)
    eff_model = (model or tts.default_model()).strip()
    norm_style = re.sub(r"\s+", " ", (style_prompt or DEFAULT_NARRATION_STYLE)).strip()
    style_hash = compute_style_hash(norm_style)
    return export_merged_mp3(
        book_id=book_id,
        scope=scope,
        chapter_id=chapter_id,
        model=eff_model,
        voice=voice,
        style_hash=style_hash,
        speed=speed,
    )
