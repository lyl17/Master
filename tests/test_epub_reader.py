from __future__ import annotations

import io
import json
import math
import os
import shutil
import struct
import tempfile
import unittest
import wave
import zipfile
from pathlib import Path
from typing import Any
from unittest import mock

from fastapi.testclient import TestClient

from backend import main as app_main
from backend.epub_reader import audio_pipeline, db as epub_db, service as epub_service
from backend.epub_reader.providers import explain_provider, tts_provider


def _make_pcm_wav_bytes(duration_sec: float = 0.25, freq: float = 330.0, sr: int = 24000) -> bytes:
    n_samples = int(sr * duration_sec)
    buf = bytearray()
    for i in range(n_samples):
        val = int(10000 * math.sin(2 * math.pi * freq * i / sr))
        buf.extend(struct.pack("<h", val))
    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(bytes(buf))
    return out.getvalue()


def _build_sample_loneliness_epub() -> bytes:
    """Create a realistic EPUB3 fixture named like the user's sample book."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>The Deep Roots of Modern Loneliness</dc:title>
    <dc:creator>Sample Author</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="copyright" href="copyright.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch1" href="ch01.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch02.xhtml" media-type="application/xhtml+xml"/>
    <item id="glossary" href="glossary.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="cover"/>
    <itemref idref="copyright"/>
    <itemref idref="nav"/>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="glossary"/>
  </spine>
</package>""",
        )
        zf.writestr(
            "OEBPS/nav.xhtml",
            """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Table of Contents</title></head>
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="ch01.xhtml">Chapter 1: Why Connection Feels Harder</a>
        <ol>
          <li><a href="ch02.xhtml">Section 1.1: Everyday Spaces</a></li>
        </ol>
      </li>
    </ol>
  </nav>
</body>
</html>""",
        )
        zf.writestr(
            "OEBPS/cover.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Cover</title></head>
<body epub:type="cover"><img src="cover.jpg" alt="Book Cover"/></body></html>""",
        )
        zf.writestr(
            "OEBPS/copyright.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Copyright</title></head>
<body><p>Copyright © 2026 Sample Press. All rights reserved. ISBN 978-0-00-000000-0.</p></body></html>""",
        )
        zf.writestr(
            "OEBPS/ch01.xhtml",
            """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Chapter 1</title></head>
<body>
  <nav role="navigation"><a href="ch02.xhtml">Next Chapter</a></nav>
  <h1>Chapter 1: Why Connection Feels Harder</h1>
  <p>Modern loneliness often grows quietly even in crowded cities.<a epub:type="noteref" href="#fn1">1</a></p>
  <figure>
    <img src="fig1.png" alt="Quiet street"/>
    <figcaption>Figure 1.1: Suburban layouts often separate homes from shared public squares.</figcaption>
  </figure>
  <hr/>
  <p>When daily habits shift indoors, small casual conversations slowly disappear.</p>
  <aside id="fn1" epub:type="footnote">Third place: A familiar public gathering spot outside home and work.</aside>
  <section epub:type="bibliography">
    <p>https://example.org/loneliness-report</p>
  </section>
</body>
</html>""",
        )
        zf.writestr(
            "OEBPS/ch02.xhtml",
            """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Section 1.1</title></head>
<body>
  <h2>Section 1.1: Everyday Spaces</h2>
  <p>Neighborhood libraries and local parks lower the social threshold for meeting people.</p>
</body>
</html>""",
        )
        zf.writestr(
            "OEBPS/glossary.xhtml",
            """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Glossary</title></head>
<body>
  <h1>Glossary</h1>
  <dl>
    <dt>social fabric</dt>
    <dd>The network of everyday relationships and shared trust holding a community together.</dd>
  </dl>
</body>
</html>""",
        )
    return buf.getvalue()


class _FakeTTSProvider(tts_provider.TTSProvider):
    provider_name = "gemini"

    def __init__(self, *, allow_access: bool = True, fail_substring: str | None = None) -> None:
        self.allow_access = allow_access
        self.fail_substring = fail_substring
        self.calls: list[dict[str, str]] = []

    def is_configured(self) -> bool:
        return True

    def default_model(self) -> str:
        return "gemini-3.8-flash-tts"

    def default_voice(self) -> str:
        return "Kore"

    def list_voices(self) -> list[dict[str, str]]:
        return list(tts_provider.GEMINI_AUDIOBOOK_VOICES)

    def check_model_access(self, model: str | None = None) -> dict[str, Any]:
        m = model or self.default_model()
        if not self.allow_access:
            return {
                "ok": False,
                "provider": self.provider_name,
                "model": m,
                "code": "GEMINI_TTS_MODEL_UNAVAILABLE",
                "message": f"模型 {m} 未授权访问（不会静默替换模型）。",
                "available_tts_models": ["gemini-3.8-flash-lite-tts"],
                "setup_steps": ["1. 检查 GEMINI_API_KEY", "2. 在 .env 设置 GEMINI_TTS_MODEL"],
            }
        return {
            "ok": True,
            "provider": self.provider_name,
            "model": m,
            "code": "OK",
            "message": "OK",
            "available_tts_models": [m],
            "setup_steps": [],
        }

    def synthesize_wav(
        self,
        text: str,
        *,
        voice: str,
        style_prompt: str,
        model: str | None = None,
    ) -> tts_provider.TTSResult:
        self.calls.append({"text": text, "voice": voice, "model": model or self.default_model()})
        if self.fail_substring and self.fail_substring in text:
            raise tts_provider.TTSProviderError("Simulated transient 503", code="GEMINI_TTS_REQUEST_FAILED", retryable=True)
        wav_bytes = _make_pcm_wav_bytes(0.22)
        dur, rate = tts_provider.wav_duration_and_rate(wav_bytes)
        return tts_provider.TTSResult(
            wav_bytes=wav_bytes,
            duration_sec=dur,
            sample_rate=rate,
            provider=self.provider_name,
            model=model or self.default_model(),
            voice=voice,
        )


class _FakeExplainProvider(explain_provider.ExplainProvider):
    provider_name = "openai"

    def __init__(self) -> None:
        self.calls: list[dict[str, str]] = []

    def is_configured(self) -> bool:
        return True

    def default_model(self) -> str:
        return "gpt-4o-mini"

    def explain(
        self,
        *,
        target: str,
        target_kind: str,
        sentence: str,
        book_title: str = "",
        chapter_title: str = "",
        model: str | None = None,
    ) -> dict[str, Any]:
        self.calls.append({"target": target, "kind": target_kind, "sentence": sentence})
        return {
            "target": target,
            "target_kind": target_kind,
            "ipa": "/ˈtest/" if target_kind == "word" else "",
            "english_def": f"Simple B1-B2 definition for {target}.",
            "chinese_meaning": f"{target} 的简明中文意思",
            "context_explanation": f"在原句「{sentence}」中，表达特定语境含义。",
            "example_en": f"People often use {target} in everyday conversation.",
            "example_zh": f"人们在日常对话中常常用到 {target}。",
            "source_type": "gpt",
            "provider": self.provider_name,
            "model": model or self.default_model(),
        }


class EpubReaderTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = Path(tempfile.mkdtemp(prefix="epub_reader_test_"))
        self._orig_paths = (
            epub_db.DATA_DIR,
            epub_db.EPUB_ROOT_DIR,
            epub_db.EPUB_ORIGINALS_DIR,
            epub_db.EPUB_AUDIO_DIR,
            epub_db.EPUB_EXPORTS_DIR,
            epub_db.EPUB_DB_PATH,
        )
        epub_db.DATA_DIR = self.tmpdir
        epub_db.EPUB_ROOT_DIR = self.tmpdir / "epub"
        epub_db.EPUB_ORIGINALS_DIR = epub_db.EPUB_ROOT_DIR / "originals"
        epub_db.EPUB_AUDIO_DIR = epub_db.EPUB_ROOT_DIR / "audio"
        epub_db.EPUB_EXPORTS_DIR = epub_db.EPUB_ROOT_DIR / "exports"
        epub_db.EPUB_DB_PATH = self.tmpdir / "epub_reader.db"
        epub_db.init_db()

        self._orig_tts = tts_provider.get_tts_provider()
        self._orig_expl = explain_provider.get_explain_provider()
        self.fake_tts = _FakeTTSProvider()
        self.fake_expl = _FakeExplainProvider()
        tts_provider.set_tts_provider(self.fake_tts)
        explain_provider.set_explain_provider(self.fake_expl)

        self.client = TestClient(app_main.app)
        self.sample_epub = _build_sample_loneliness_epub()

    def tearDown(self) -> None:
        tts_provider.set_tts_provider(self._orig_tts)
        explain_provider.set_explain_provider(self._orig_expl)
        (
            epub_db.DATA_DIR,
            epub_db.EPUB_ROOT_DIR,
            epub_db.EPUB_ORIGINALS_DIR,
            epub_db.EPUB_AUDIO_DIR,
            epub_db.EPUB_EXPORTS_DIR,
            epub_db.EPUB_DB_PATH,
        ) = self._orig_paths
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _import_sample(self) -> dict[str, Any]:
        resp = self.client.post(
            "/api/epub/books/import",
            files={"file": ("the_deep_roots_of_modern_loneliness_kindle.epub", self.sample_epub, "application/epub+zip")},
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def test_01_epub_parsing_filters_and_preserves_reading_order(self) -> None:
        book = self._import_sample()
        self.assertEqual(book["title"], "The Deep Roots of Modern Loneliness")
        self.assertEqual(book["author"], "Sample Author")
        # Cover, copyright, nav, and glossary dump skipped -> exactly 2 readable chapters in spine order!
        self.assertEqual(len(book["chapters"]), 2)
        self.assertEqual(book["chapters"][0]["title"], "Chapter 1: Why Connection Feels Harder")
        self.assertEqual(book["chapters"][0]["depth"], 1)
        self.assertEqual(book["chapters"][1]["title"], "Section 1.1: Everyday Spaces")
        self.assertEqual(book["chapters"][1]["depth"], 2)

        # Glossary terms extracted from both <aside epub:type="footnote"> and <dl><dt>/<dd>
        gl_keys = {g["term_key"] for g in book["glossary"]}
        self.assertIn("social fabric", gl_keys)
        self.assertIn("third place", gl_keys)

        ch1 = self.client.get(f"/api/epub/books/{book['id']}/chapters/{book['chapters'][0]['id']}").json()
        kinds = [p["kind"] for p in ch1["paragraphs"]]
        self.assertIn("heading", kinds)
        self.assertIn("paragraph", kinds)
        self.assertIn("caption", kinds)
        self.assertIn("reference", kinds)

        # Superscript footnote marker "1" removed from spoken paragraph, note attached in annotations!
        first_body = next(p for p in ch1["paragraphs"] if p["kind"] == "paragraph")
        self.assertEqual(first_body["text"], "Modern loneliness often grows quietly even in crowded cities.")
        self.assertEqual(len(first_body["annotations"]), 1)
        self.assertIn("Third place", first_body["annotations"][0]["text"])

        # Reference URL line defaults to non-speakable; caption defaults to non-speakable (configurable)
        ref_para = next(p for p in ch1["paragraphs"] if p["kind"] == "reference")
        cap_para = next(p for p in ch1["paragraphs"] if p["kind"] == "caption")
        self.assertFalse(ref_para["speakable_default"])
        self.assertFalse(cap_para["speakable_default"])

    def test_02_sentence_boundary_chunking_preserves_verbatim_text(self) -> None:
        long_para = (
            "Dr. Smith argued in the U.S. report that everyday rituals matter deeply. "
            "For example, e.g. greeting a neighbor at the corner store builds quiet trust over years. "
            "When those small routines vanish, people feel untethered even while messaging friends constantly. "
            "Rebuilding community starts with regular, low-pressure spaces where people meet repeatedly."
        )
        chunks = audio_pipeline.chunk_text_for_tts(long_para, max_chars=150)
        self.assertGreaterEqual(len(chunks), 3)
        self.assertTrue(all(len(c) <= 150 for c in chunks))
        # Verbatim preservation: rejoining chunks equals original paragraph 100%!
        self.assertEqual(" ".join(chunks), long_para)
        # Abbreviations like Dr. and U.S. were NOT broken mid-sentence
        self.assertTrue(chunks[0].startswith("Dr. Smith argued in the U.S. report"))

    def test_03_preview_chapter_caching_mp3_and_zero_duplicate_billing(self) -> None:
        book = self._import_sample()
        ch1_id = book["chapters"][0]["id"]

        # 1. Audition preview works and caches
        r_prev1 = self.client.post(f"/api/epub/books/{book['id']}/preview", json={"chapter_id": ch1_id, "voice": "Kore"})
        self.assertEqual(r_prev1.status_code, 200, r_prev1.text)
        self.assertFalse(r_prev1.json()["cached"])
        calls_after_prev = len(self.fake_tts.calls)
        self.assertEqual(calls_after_prev, 1)

        r_prev2 = self.client.post(f"/api/epub/books/{book['id']}/preview", json={"chapter_id": ch1_id, "voice": "Kore"})
        self.assertTrue(r_prev2.json()["cached"])
        self.assertEqual(len(self.fake_tts.calls), calls_after_prev)

        # 2. Generate chapter synchronously (headings=True, captions=False, convert_mp3=True)
        job1 = epub_service.start_narration_job(
            book_id=book["id"],
            scope="chapter",
            chapter_id=ch1_id,
            voice="Kore",
            style_prompt=tts_provider.DEFAULT_NARRATION_STYLE,
            include_headings=True,
            include_captions=False,
            convert_mp3=True,
            run_sync=True,
            provider=self.fake_tts,
        )
        self.assertEqual(job1["status"], "completed")
        # Chapter 1 has 1 heading + 2 body paragraphs = 3 items (caption & reference skipped!)
        self.assertEqual(job1["total_items"], 3)
        self.assertEqual(job1["completed_items"], 3)
        # Paragraph 1 was identical to the audition preview, so cache hit saved 1 API call (1 preview + 2 new = 3 total)!
        self.assertEqual(job1["cached_items"], 1)
        calls_after_first_gen = len(self.fake_tts.calls)
        self.assertEqual(calls_after_first_gen, 3)

        # 3. Re-running same chapter MUST reuse cache with 0 new TTS API calls!
        job2 = epub_service.start_narration_job(
            book_id=book["id"],
            scope="chapter",
            chapter_id=ch1_id,
            voice="Kore",
            style_prompt=tts_provider.DEFAULT_NARRATION_STYLE,
            include_headings=True,
            include_captions=False,
            convert_mp3=False,
            run_sync=True,
            provider=self.fake_tts,
        )
        self.assertEqual(job2["cached_items"], 3)
        self.assertEqual(len(self.fake_tts.calls), calls_after_first_gen)

        # 4. Audio endpoint serves valid WAV (and MP3 if ffmpeg is available)
        ch1 = self.client.get(f"/api/epub/books/{book['id']}/chapters/{ch1_id}").json()
        body_para = next(p for p in ch1["paragraphs"] if p["kind"] == "paragraph")
        self.assertIsNotNone(body_para["audio"])
        wav_resp = self.client.get(body_para["audio"]["audio_url"])
        self.assertEqual(wav_resp.status_code, 200)
        self.assertEqual(wav_resp.content[:4], b"RIFF")

    def test_04_failure_and_resume_skips_already_generated_paragraphs(self) -> None:
        book = self._import_sample()
        ch1_id = book["chapters"][0]["id"]

        flaky_tts = _FakeTTSProvider(fail_substring="daily habits shift indoors")
        tts_provider.set_tts_provider(flaky_tts)

        job = audio_pipeline.JOB_MANAGER.start_job(
            book_id=book["id"],
            scope="chapter",
            chapter_id=ch1_id,
            voice="Kore",
            style_prompt=tts_provider.DEFAULT_NARRATION_STYLE,
            model="gemini-3.8-flash-tts",
            include_headings=True,
            include_captions=False,
            convert_mp3=False,
            run_sync=True,
            retry_backoff_sec=0.0,
            provider=flaky_tts,
        )
        self.assertEqual(job["status"], "failed")
        self.assertEqual(job["completed_items"], 2)
        self.assertEqual(job["failed_items"], 1)

        # Fix failure and resume -> ONLY the 1 failed paragraph is synthesized!
        flaky_tts.fail_substring = None
        calls_before_resume = len(flaky_tts.calls)
        resumed = audio_pipeline.JOB_MANAGER.resume_job(
            job["id"],
            run_sync=True,
            retry_backoff_sec=0.0,
            provider=flaky_tts,
        )
        self.assertEqual(resumed["status"], "completed")
        self.assertEqual(resumed["completed_items"], 3)
        self.assertEqual(resumed["cached_items"], 2)
        self.assertEqual(resumed["failed_items"], 0)
        self.assertEqual(len(flaky_tts.calls), calls_before_resume + 1)

    def test_05_model_access_check_never_silently_switches_model(self) -> None:
        book = self._import_sample()
        denied_tts = _FakeTTSProvider(allow_access=False)
        tts_provider.set_tts_provider(denied_tts)

        r_chk = self.client.post("/api/epub/tts/check", json={"model": "gemini-3.8-flash-tts"})
        self.assertEqual(r_chk.status_code, 200)
        self.assertFalse(r_chk.json()["ok"])
        self.assertIn("gemini-3.8-flash-lite-tts", r_chk.json()["available_tts_models"])

        r_prev = self.client.post(f"/api/epub/books/{book['id']}/preview", json={"voice": "Kore"})
        self.assertEqual(r_prev.status_code, 403)
        self.assertEqual(r_prev.json()["detail"]["code"], "GEMINI_TTS_MODEL_UNAVAILABLE")
        self.assertGreaterEqual(len(r_prev.json()["detail"]["setup_steps"]), 2)
        self.assertEqual(len(denied_tts.calls), 0)

    def test_06_vocab_priority_gpt_explain_cache_and_csv_md_export(self) -> None:
        book = self._import_sample()
        bid = book["id"]

        # 1) Book's own extracted glossary takes priority #1 (0 GPT calls)
        r_gl = self.client.post(
            f"/api/epub/books/{bid}/explain",
            json={"target": "social fabric", "target_kind": "phrase", "sentence": "The social fabric weakens."},
        )
        self.assertEqual(r_gl.status_code, 200)
        self.assertEqual(r_gl.json()["source_type"], "book_glossary")
        self.assertEqual(len(self.fake_expl.calls), 0)

        # 2) Built-in B1-B2 vocabulary + cmudict IPA takes priority #2 (0 GPT calls)
        r_bi = self.client.post(
            f"/api/epub/books/{bid}/explain",
            json={"target": "loneliness", "target_kind": "word", "sentence": "Modern loneliness grows quietly."},
        )
        self.assertEqual(r_bi.status_code, 200)
        self.assertEqual(r_bi.json()["source_type"], "builtin")
        self.assertTrue(r_bi.json()["ipa"].startswith("/"))
        self.assertEqual(len(self.fake_expl.calls), 0)

        # 3) Unlisted word calls GPT once, then hits SQLite cache
        r_gpt1 = self.client.post(
            f"/api/epub/books/{bid}/explain",
            json={"target": "untethered", "target_kind": "word", "sentence": "People feel untethered in big cities."},
        )
        self.assertEqual(r_gpt1.status_code, 200)
        self.assertEqual(r_gpt1.json()["source_type"], "gpt")
        self.assertEqual(len(self.fake_expl.calls), 1)

        r_gpt2 = self.client.post(
            f"/api/epub/books/{bid}/explain",
            json={"target": "untethered", "target_kind": "word", "sentence": "People feel untethered in big cities."},
        )
        self.assertTrue(r_gpt2.json()["cached"])
        self.assertEqual(len(self.fake_expl.calls), 1)

        # 4) Save vocab & export CSV + Markdown
        r_save = self.client.post(
            "/api/epub/vocab",
            json={
                "book_id": bid,
                "term": "loneliness",
                "target_kind": "word",
                "ipa": r_bi.json()["ipa"],
                "english_def": r_bi.json()["english_def"],
                "chinese_meaning": r_bi.json()["chinese_meaning"],
                "source_sentence": "Modern loneliness grows quietly.",
            },
        )
        self.assertEqual(r_save.status_code, 200)
        csv_resp = self.client.get(f"/api/epub/vocab/export?format=csv&book_id={bid}")
        md_resp = self.client.get(f"/api/epub/vocab/export?format=md&book_id={bid}")
        self.assertEqual(csv_resp.status_code, 200)
        self.assertIn("loneliness", csv_resp.text)
        self.assertEqual(md_resp.status_code, 200)
        self.assertIn("## loneliness", md_resp.text)

    def test_07_portable_pack_export_and_secret_redaction(self) -> None:
        secret_gemini = "AIzaSy-TEST-DO-NOT-LEAK-99999"
        secret_openai = "sk-proj-TEST-DO-NOT-LEAK-88888"
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": secret_gemini, "OPENAI_API_KEY": secret_openai}):
            cfg_resp = self.client.get("/api/epub/config")
            self.assertEqual(cfg_resp.status_code, 200)
            self.assertNotIn(secret_gemini, cfg_resp.text)
            self.assertNotIn(secret_openai, cfg_resp.text)

            book = self._import_sample()
            ch1_id = book["chapters"][0]["id"]
            epub_service.start_narration_job(
                book_id=book["id"],
                scope="chapter",
                chapter_id=ch1_id,
                voice="Kore",
                style_prompt=tts_provider.DEFAULT_NARRATION_STYLE,
                run_sync=True,
                provider=self.fake_tts,
            )

            r_exp = self.client.post(
                f"/api/epub/books/{book['id']}/export-pack",
                json={"voice": "Kore", "style_prompt": tts_provider.DEFAULT_NARRATION_STYLE, "prefer_mp3": False},
            )
            self.assertEqual(r_exp.status_code, 200, r_exp.text)
            exp = r_exp.json()
            self.assertGreaterEqual(exp["exported_audio_files"], 3)

            dl = self.client.get(exp["download_url"])
            self.assertEqual(dl.status_code, 200)
            with zipfile.ZipFile(io.BytesIO(dl.content), "r") as zf:
                names = zf.namelist()
                self.assertTrue(any(n.endswith("/index.html") for n in names))
                self.assertTrue(any(n.endswith("/README.md") for n in names))
                self.assertTrue(any(n.endswith("/vocab.csv") for n in names))
                self.assertTrue(any(n.endswith("/vocab.md") for n in names))
                self.assertTrue(any(n.endswith("/audio/chapter_01_full.wav") for n in names))
                html_name = next(n for n in names if n.endswith("/index.html"))
                html_txt = zf.read(html_name).decode("utf-8")
                self.assertNotIn(secret_gemini, html_txt)
                self.assertNotIn(secret_openai, html_txt)

    def test_08_gemini_tts_separates_style_metadata_from_verbatim_text(self) -> None:
        """Ensure GeminiTTSProvider puts ONLY verbatim book text in Part.text and style in speech_metadata."""
        wav_bytes = _make_pcm_wav_bytes(0.2)
        captured: dict[str, Any] = {}

        class _FakeInlineData:
            data = wav_bytes
            mime_type = "audio/wav"

        class _FakePart:
            inline_data = _FakeInlineData()

        class _FakeContent:
            parts = [_FakePart()]

        class _FakeCandidate:
            content = _FakeContent()

        class _FakeResp:
            candidates = [_FakeCandidate()]

        class _FakeModels:
            def generate_content(self, **kwargs: Any) -> Any:
                captured.update(kwargs)
                return _FakeResp()

        class _FakeClient:
            models = _FakeModels()

        prov = tts_provider.GeminiTTSProvider()
        book_sentence = "Modern loneliness often grows quietly even in crowded cities."
        with mock.patch.object(prov, "_make_client", return_value=_FakeClient()):
            res = prov.synthesize_wav(
                book_sentence,
                voice="Kore",
                style_prompt=tts_provider.DEFAULT_NARRATION_STYLE,
                model="gemini-3.8-flash-tts",
            )
        self.assertGreater(res.duration_sec, 0)
        contents = captured["contents"]
        self.assertEqual(len(contents), 1)
        part0 = contents[0].parts[0]
        # Text MUST be strictly verbatim book text, NEVER containing style instructions!
        self.assertEqual(part0.text, book_sentence)
        self.assertNotIn("Read the supplied English text", part0.text)
        # Style MUST live strictly in speech_metadata.style!
        self.assertEqual(part0.speech_metadata.style, tts_provider.DEFAULT_NARRATION_STYLE)

    def test_09_cost_estimation_flash_lite_default_and_azure_provider(self) -> None:
        book = self._import_sample()
        bid = book["id"]
        ch1_id = book["chapters"][0]["id"]

        # 1) Default Gemini model is flash-lite-tts ($12/1M audio tokens) and default voice is Schedar
        self.assertEqual(tts_provider.DEFAULT_GEMINI_TTS_MODEL, "gemini-3.8-flash-lite-tts")
        self.assertEqual(tts_provider.DEFAULT_GEMINI_TTS_VOICE, "Schedar")

        # 2) Pre-generation estimate endpoint computes remaining paragraphs/words/USD accurately
        r_est = self.client.post(
            f"/api/epub/books/{bid}/estimate",
            json={"provider": "gemini", "scope": "book", "voice": "Schedar", "model": "gemini-3.8-flash-lite-tts"},
        )
        self.assertEqual(r_est.status_code, 200, r_est.text)
        est = r_est.json()
        self.assertEqual(est["remaining_paragraphs"], 5)
        self.assertEqual(est["cached_paragraphs"], 0)
        self.assertGreater(est["remaining_words"], 20)
        self.assertGreater(est["est_cost_usd"], 0)

        # After caching Chapter 1 (3 items), book estimate MUST drop remaining_paragraphs from 5 -> 2!
        epub_service.start_narration_job(
            book_id=bid,
            scope="chapter",
            chapter_id=ch1_id,
            voice="Schedar",
            model="gemini-3.8-flash-lite-tts",
            style_prompt=tts_provider.DEFAULT_NARRATION_STYLE,
            run_sync=True,
            provider=self.fake_tts,
        )
        r_est2 = self.client.post(
            f"/api/epub/books/{bid}/estimate",
            json={"provider": "gemini", "scope": "book", "voice": "Schedar", "model": "gemini-3.8-flash-lite-tts"},
        )
        self.assertEqual(r_est2.json()["cached_paragraphs"], 3)
        self.assertEqual(r_est2.json()["remaining_paragraphs"], 2)

        # Direct merged MP3 export produces a downloadable audio file (with optional ffmpeg speed)!
        r_mp3 = self.client.post(
            f"/api/epub/books/{bid}/export-mp3",
            json={
                "provider": "gemini",
                "scope": "book",
                "voice": "Schedar",
                "model": "gemini-3.8-flash-lite-tts",
                "speed": 1.15,
            },
        )
        self.assertEqual(r_mp3.status_code, 200, r_mp3.text)
        mp3_meta = r_mp3.json()
        self.assertEqual(mp3_meta["paragraph_count"], 3)
        self.assertTrue(mp3_meta["filename"].endswith((".mp3", ".wav")))
        if mp3_meta["format"] == "mp3":
            self.assertIn("1.15x", mp3_meta["filename"])
        r_dl = self.client.get(mp3_meta["download_url"])
        self.assertEqual(r_dl.status_code, 200)
        self.assertGreater(len(r_dl.content), 1000)

        # 3) Azure provider math: 10,000 words (~60k chars) reports $0 in F0 free tier & ~$0.96 overage
        az_cost = tts_provider.estimate_tts_cost(
            provider_name="azure", model="azure-neural-tts", remaining_words=10000, remaining_chars=60000
        )
        self.assertEqual(az_cost["est_cost_usd"], 0.0)
        self.assertAlmostEqual(az_cost["est_overage_usd"], 0.96, places=2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
