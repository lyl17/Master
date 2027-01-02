from __future__ import annotations

import csv
import io
import json
import re
import shutil
import zipfile
from pathlib import Path
from typing import Any

from backend.epub_reader import db as epub_db
from backend.epub_reader.audio_pipeline import convert_wav_to_mp3, stitch_wav_chunks


def _safe_slug(name: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9_-]+", "_", (name or "book").strip()).strip("_")
    return (slug[:48] or "epub_pack").lower()


def export_vocab_csv(items: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "term",
            "kind",
            "ipa",
            "english_def",
            "chinese_meaning",
            "context_explanation",
            "example_en",
            "example_zh",
            "source_sentence",
            "book_title",
            "chapter_title",
            "source_type",
            "created_at",
        ]
    )
    for it in items:
        writer.writerow(
            [
                it.get("term", ""),
                it.get("target_kind", "word"),
                it.get("ipa", ""),
                it.get("english_def", ""),
                it.get("chinese_meaning", ""),
                it.get("context_explanation", ""),
                it.get("example_en", ""),
                it.get("example_zh", ""),
                it.get("source_sentence", ""),
                it.get("book_title", ""),
                it.get("chapter_title", ""),
                it.get("source_type", ""),
                it.get("created_at", ""),
            ]
        )
    return buf.getvalue()


def export_vocab_markdown(items: list[dict[str, Any]], title: str = "EPUB Reading Vocabulary") -> str:
    lines = [f"# {title}", "", f"共收录 {len(items)} 条词汇/表达。", ""]
    for it in items:
        ipa_part = f" `{it['ipa']}`" if it.get("ipa") else ""
        lines.append(f"## {it.get('term', '')}{ipa_part}")
        if it.get("chinese_meaning"):
            lines.append(f"- **中文意思**：{it['chinese_meaning']}")
        if it.get("english_def"):
            lines.append(f"- **English (B1–B2)**：{it['english_def']}")
        if it.get("context_explanation"):
            lines.append(f"- **语境解释**：{it['context_explanation']}")
        if it.get("example_en"):
            ex_zh = f"（{it['example_zh']}）" if it.get("example_zh") else ""
            lines.append(f"- **例句**：{it['example_en']} {ex_zh}".strip())
        if it.get("source_sentence"):
            lines.append(f"- **原书例句**：> {it['source_sentence']}")
        if it.get("book_title") or it.get("chapter_title"):
            lines.append(f"- **来源**：{it.get('book_title', '')} · {it.get('chapter_title', '')}".strip(" ·"))
        lines.append("")
    return "\n".join(lines)


def _render_offline_html(book_payload: dict[str, Any], vocab_items: list[dict[str, Any]]) -> str:
    """
    Generate a completely self-contained offline HTML5 listen-and-read page.
    Zero API keys, zero external network dependencies, playable directly in browser.
    """
    safe_book_json = json.dumps(book_payload, ensure_ascii=False).replace("</", "<\\/")
    safe_vocab_json = json.dumps(vocab_items, ensure_ascii=False).replace("</", "<\\/")
    title_html = (book_payload.get("title") or "EPUB Listen & Read Pack").replace("<", "&lt;").replace(">", "&gt;")

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{title_html} — Offline Listen &amp; Read</title>
  <style>
    :root {{ --bg:#f8fafc; --card:#fff; --ink:#0f172a; --muted:#64748b; --accent:#0284c7; --line:#e2e8f0; }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--ink); }}
    .layout {{ display:grid; grid-template-columns:260px minmax(0,1fr) 300px; min-height:100vh; padding-bottom:84px; }}
    @media (max-width:960px) {{ .layout {{ grid-template-columns:1fr; }} .sidebar,.vocab {{ border:none; }} }}
    .sidebar,.vocab {{ background:var(--card); border-right:1px solid var(--line); padding:16px; overflow:auto; }}
    .vocab {{ border-right:none; border-left:1px solid var(--line); }}
    .main {{ padding:28px 32px; max-width:820px; margin:0 auto; width:100%; }}
    h1 {{ font-size:1.35rem; margin:0 0 6px; }}
    .meta {{ color:var(--muted); font-size:12px; margin-bottom:16px; }}
    .ch-btn {{ display:block; width:100%; text-align:left; border:none; background:none; padding:8px 10px; border-radius:10px; cursor:pointer; font-size:13px; color:#334155; }}
    .ch-btn.active {{ background:#e0f2fe; color:#0369a1; font-weight:600; }}
    .para {{ padding:12px 14px; border-radius:12px; margin:8px 0; line-height:1.8; font-size:17px; cursor:pointer; border:1px solid transparent; transition:all .15s; }}
    .para:hover {{ background:#f1f5f9; }}
    .para.active {{ background:#e0f2fe; border-color:#7dd3fc; }}
    .para.heading {{ font-weight:700; font-size:1.15rem; }}
    .para.caption {{ font-size:14px; color:#475569; font-style:italic; }}
    .para .badge {{ display:inline-block; font-size:11px; color:var(--accent); margin-right:6px; }}
    .player {{ position:fixed; left:0; right:0; bottom:0; background:rgba(255,255,255,.96); border-top:1px solid var(--line); padding:12px 20px; display:flex; flex-wrap:wrap; align-items:center; gap:12px; backdrop-filter:blur(8px); }}
    button.ctrl {{ border:1px solid var(--line); background:#fff; padding:6px 12px; border-radius:10px; cursor:pointer; font-size:13px; }}
    button.ctrl.primary {{ background:var(--accent); color:#fff; border-color:var(--accent); font-weight:600; }}
    button.ctrl.on {{ background:#e0f2fe; color:#0369a1; border-color:#7dd3fc; }}
    .v-item {{ border:1px solid var(--line); border-radius:10px; padding:10px; margin-bottom:8px; font-size:13px; }}
    .v-term {{ font-weight:700; }}
    .v-ipa {{ color:var(--accent); font-family:monospace; font-size:12px; margin-left:4px; }}
    .ch-audio {{ display:inline-block; margin-bottom:14px; font-size:12px; color:var(--accent); }}
  </style>
</head>
<body>
  <div class="layout">
    <aside class="sidebar">
      <h2 style="font-size:14px;margin:0 0 8px;">Chapters</h2>
      <div id="toc"></div>
    </aside>
    <main class="main">
      <h1 id="book-title"></h1>
      <div class="meta" id="book-meta"></div>
      <div id="chapter-full-link"></div>
      <div id="reader"></div>
    </main>
    <aside class="vocab">
      <h2 style="font-size:14px;margin:0 0 8px;">Vocabulary &amp; Glossary</h2>
      <div id="vocab-list"></div>
    </aside>
  </div>
  <div class="player">
    <button class="ctrl" id="prev-btn">上一段</button>
    <button class="ctrl primary" id="play-btn">播放</button>
    <button class="ctrl" id="next-btn">下一段</button>
    <button class="ctrl" id="loop-btn">循环当前段</button>
    <select class="ctrl" id="rate-sel">
      <option value="0.75">0.75x</option>
      <option value="0.85">0.85x</option>
      <option value="1" selected>1.0x</option>
      <option value="1.15">1.15x</option>
      <option value="1.25">1.25x</option>
      <option value="1.5">1.5x</option>
    </select>
    <label style="font-size:12px;color:#475569;">音量 <input id="vol-rng" type="range" min="0" max="1" step="0.05" value="1" /></label>
    <span id="status" style="font-size:12px;color:#475569;margin-left:auto;"></span>
    <audio id="audio"></audio>
  </div>
  <script>
    const BOOK = {safe_book_json};
    const VOCAB = {safe_vocab_json};
    let chIdx = 0;
    let pIdx = 0;
    let loopPara = false;
    const audio = document.getElementById("audio");
    const tocEl = document.getElementById("toc");
    const readerEl = document.getElementById("reader");
    const statusEl = document.getElementById("status");
    const playBtn = document.getElementById("play-btn");

    document.getElementById("book-title").textContent = BOOK.title;
    document.getElementById("book-meta").textContent = (BOOK.author ? BOOK.author + " · " : "") + "Offline Listen & Read Pack";

    function renderVocab() {{
      const el = document.getElementById("vocab-list");
      if (!VOCAB.length) {{ el.innerHTML = '<div style="font-size:12px;color:#94a3b8;">暂无收藏词汇。</div>'; return; }}
      el.innerHTML = VOCAB.map(v => `
        <div class="v-item">
          <div><span class="v-term">${{v.term}}</span><span class="v-ipa">${{v.ipa || ""}}</span></div>
          ${{v.chinese_meaning ? `<div style="margin-top:4px;color:#0f172a;">${{v.chinese_meaning}}</div>` : ""}}
          ${{v.english_def ? `<div style="margin-top:3px;color:#475569;font-size:12px;">${{v.english_def}}</div>` : ""}}
          ${{v.example_en ? `<div style="margin-top:4px;color:#0369a1;font-size:12px;">${{v.example_en}}</div>` : ""}}
        </div>`).join("");
    }}

    function renderToc() {{
      tocEl.innerHTML = BOOK.chapters.map((c, i) => `
        <button class="ch-btn ${{i === chIdx ? "active" : ""}}" style="padding-left:${{8 + (c.depth - 1) * 12}}px" onclick="selectChapter(${{i}})">
          ${{c.title}}
        </button>`).join("");
    }}

    function renderChapter() {{
      const ch = BOOK.chapters[chIdx];
      const linkBox = document.getElementById("chapter-full-link");
      linkBox.innerHTML = ch.chapter_audio ? `<a class="ch-audio" href="${{ch.chapter_audio}}" download>下载本章合并音频 (${{ch.chapter_audio}})</a>` : "";
      readerEl.innerHTML = ch.paragraphs.map((p, i) => `
        <div id="p-${{i}}" class="para ${{p.kind}} ${{i === pIdx ? "active" : ""}}" onclick="playParagraph(${{i}})">
          ${{p.audio ? '<span class="badge">▶</span>' : ''}}${{p.text}}
        </div>`).join("");
      updateStatus();
    }}

    function updateStatus() {{
      const ch = BOOK.chapters[chIdx];
      statusEl.textContent = `${{ch.title}} · 第 ${{pIdx + 1}} / ${{ch.paragraphs.length}} 段`;
    }}

    window.selectChapter = function(idx) {{
      chIdx = idx; pIdx = 0; audio.pause(); playBtn.textContent = "播放";
      renderToc(); renderChapter();
    }};

    window.playParagraph = function(idx) {{
      const ch = BOOK.chapters[chIdx];
      if (idx < 0 || idx >= ch.paragraphs.length) return;
      pIdx = idx;
      document.querySelectorAll(".para").forEach((el, i) => el.classList.toggle("active", i === pIdx));
      const cur = ch.paragraphs[pIdx];
      const node = document.getElementById("p-" + pIdx);
      if (node) node.scrollIntoView({{ behavior: "smooth", block: "center" }});
      updateStatus();
      if (!cur.audio) {{
        statusEl.textContent += "（该段暂无音频）";
        return;
      }}
      audio.src = cur.audio;
      audio.playbackRate = Number(document.getElementById("rate-sel").value || 1);
      audio.play().then(() => {{ playBtn.textContent = "暂停"; }}).catch(() => {{}});
    }};

    audio.addEventListener("ended", () => {{
      if (loopPara) {{ playParagraph(pIdx); return; }}
      const ch = BOOK.chapters[chIdx];
      for (let i = pIdx + 1; i < ch.paragraphs.length; i++) {{
        if (ch.paragraphs[i].audio) {{ playParagraph(i); return; }}
      }}
      playBtn.textContent = "播放";
    }});

    playBtn.onclick = () => {{
      if (audio.paused) {{
        if (!audio.src) playParagraph(pIdx);
        else audio.play().then(() => {{ playBtn.textContent = "暂停"; }});
      }} else {{
        audio.pause(); playBtn.textContent = "播放";
      }}
    }};
    document.getElementById("prev-btn").onclick = () => playParagraph(Math.max(0, pIdx - 1));
    document.getElementById("next-btn").onclick = () => playParagraph(Math.min(BOOK.chapters[chIdx].paragraphs.length - 1, pIdx + 1));
    document.getElementById("loop-btn").onclick = (e) => {{ loopPara = !loopPara; e.target.classList.toggle("on", loopPara); }};
    document.getElementById("rate-sel").onchange = (e) => {{ audio.playbackRate = Number(e.target.value); }};
    document.getElementById("vol-rng").oninput = (e) => {{ audio.volume = Number(e.target.value); }};

    renderVocab(); renderToc(); renderChapter();
  </script>
</body>
</html>
"""


def build_portable_pack(
    *,
    book_id: str,
    model: str,
    voice: str,
    style_hash: str,
    prefer_mp3: bool = False,
) -> dict[str, Any]:
    """
    Build a portable, offline listen-and-read package (directory + ZIP) containing:
    - index.html (self-contained webpage, ZERO API keys)
    - audio/chXX_pYYY.wav (or .mp3) + audio/chapter_XX_full.wav (or .mp3)
    - book.json, vocab.json, vocab.csv, vocab.md, README.md
    """
    conn = epub_db.get_conn()
    try:
        book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        if not book:
            raise ValueError("未找到对应的 EPUB 书籍。")
        chapters = conn.execute(
            "SELECT * FROM epub_chapters WHERE book_id = ? ORDER BY chapter_index ASC",
            (book_id,),
        ).fetchall()
        paras = conn.execute(
            "SELECT * FROM epub_paragraphs WHERE book_id = ? ORDER BY para_index ASC",
            (book_id,),
        ).fetchall()
        audio_rows = conn.execute(
            """
            SELECT * FROM epub_audio_cache
            WHERE book_id = ? AND model = ? AND voice = ? AND style_hash = ?
            """,
            (book_id, model, voice, style_hash),
        ).fetchall()
        saved_vocab = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM epub_saved_vocab WHERE book_id = ? ORDER BY created_at DESC",
                (book_id,),
            ).fetchall()
        ]
        book_glossary = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM epub_book_glossary WHERE book_id = ? ORDER BY term ASC",
                (book_id,),
            ).fetchall()
        ]
    finally:
        conn.close()

    audio_by_pid = {str(r["paragraph_id"]): dict(r) for r in audio_rows}
    paras_by_ch: dict[str, list[dict[str, Any]]] = {}
    for p in paras:
        paras_by_ch.setdefault(str(p["chapter_id"]), []).append(dict(p))

    slug = f"{_safe_slug(book['title'])}_{book['id'][-6:]}"
    pack_dir = epub_db.EPUB_EXPORTS_DIR / slug
    if pack_dir.exists():
        shutil.rmtree(pack_dir)
    audio_dir = pack_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)

    exported_chapters: list[dict[str, Any]] = []
    exported_audio_files = 0

    for ch in chapters:
        ch_idx = int(ch["chapter_index"])
        ch_paras = paras_by_ch.get(str(ch["id"]), [])
        out_paras: list[dict[str, Any]] = []
        chapter_wav_blobs: list[bytes] = []

        for p in ch_paras:
            pid = str(p["id"])
            p_num = int(p["para_index"])
            a_rec = audio_by_pid.get(pid)
            rel_audio = ""
            if a_rec:
                wav_src = Path(a_rec["wav_path"])
                mp3_src = Path(a_rec["mp3_path"]) if a_rec.get("mp3_path") else None
                if wav_src.exists():
                    chapter_wav_blobs.append(wav_src.read_bytes())
                    if prefer_mp3 and mp3_src and mp3_src.exists():
                        dest_name = f"ch{ch_idx:02d}_p{p_num:04d}.mp3"
                        shutil.copy2(mp3_src, audio_dir / dest_name)
                        rel_audio = f"audio/{dest_name}"
                        exported_audio_files += 1
                    else:
                        dest_name = f"ch{ch_idx:02d}_p{p_num:04d}.wav"
                        shutil.copy2(wav_src, audio_dir / dest_name)
                        rel_audio = f"audio/{dest_name}"
                        exported_audio_files += 1

            out_paras.append(
                {
                    "id": pid,
                    "kind": p["kind"],
                    "text": p["text"],
                    "audio": rel_audio,
                }
            )

        chapter_full_rel = ""
        if chapter_wav_blobs:
            merged_wav, _, _ = stitch_wav_chunks(chapter_wav_blobs, intra_pause_ms=320, tail_pause_ms=450)
            full_wav_path = audio_dir / f"chapter_{ch_idx:02d}_full.wav"
            full_wav_path.write_bytes(merged_wav)
            if prefer_mp3:
                full_mp3 = convert_wav_to_mp3(full_wav_path, full_wav_path.with_suffix(".mp3"))
                if full_mp3:
                    full_wav_path.unlink(missing_ok=True)
                    chapter_full_rel = f"audio/{full_mp3.name}"
                else:
                    chapter_full_rel = f"audio/{full_wav_path.name}"
            else:
                chapter_full_rel = f"audio/{full_wav_path.name}"

        exported_chapters.append(
            {
                "id": ch["id"],
                "chapter_index": ch_idx,
                "title": ch["title"],
                "depth": int(ch["depth"] or 1),
                "chapter_audio": chapter_full_rel,
                "paragraphs": out_paras,
            }
        )

    # Combine saved vocab + extracted book glossary
    combined_vocab: list[dict[str, Any]] = list(saved_vocab)
    seen_keys = {str(v.get("term_key", "")).lower() for v in combined_vocab}
    for g in book_glossary:
        tk = str(g.get("term_key", "")).lower()
        if tk and tk not in seen_keys:
            seen_keys.add(tk)
            combined_vocab.append(
                {
                    "term": g["term"],
                    "term_key": tk,
                    "target_kind": "word",
                    "ipa": "",
                    "english_def": g["definition"],
                    "chinese_meaning": "",
                    "context_explanation": "原书自带词汇注释",
                    "example_en": "",
                    "example_zh": "",
                    "source_sentence": "",
                    "book_title": book["title"],
                    "chapter_title": "",
                    "source_type": "book_glossary",
                    "created_at": "",
                }
            )

    book_payload = {
        "title": book["title"],
        "author": book["author"],
        "language": book["language"],
        "voice": voice,
        "model": model,
        "chapters": exported_chapters,
    }

    (pack_dir / "book.json").write_text(json.dumps(book_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (pack_dir / "vocab.json").write_text(json.dumps(combined_vocab, ensure_ascii=False, indent=2), encoding="utf-8")
    (pack_dir / "vocab.csv").write_text(export_vocab_csv(combined_vocab), encoding="utf-8")
    (pack_dir / "vocab.md").write_text(export_vocab_markdown(combined_vocab, title=f"{book['title']} — 词汇本"), encoding="utf-8")
    (pack_dir / "index.html").write_text(_render_offline_html(book_payload, combined_vocab), encoding="utf-8")
    (pack_dir / "README.md").write_text(
        f"""# {book['title']} — 便携英语听读包

本听读包由本地 EPUB 听读学习工具离线导出，**不包含任何 API Key**。

## 使用方式

1. **网页同步听读**：直接用浏览器打开本目录里的 `index.html`（若浏览器限制本地音频加载，可在当前目录运行 `python3 -m http.server 8080` 后访问 `http://localhost:8080`）。
2. **手机 / 常规播放器听读**：`audio/chapter_01_full.wav`（或 `.mp3`）为按章节合并好的完整音频，可直接拖入 Apple Music、VLC、手机文件 App 播放。
3. **词汇复习**：
   - `vocab.csv`：可直接导入 Anki / Excel / Notion。
   - `vocab.md`：Markdown 词汇笔记。
   - `vocab.json`：结构化词汇数据。

## 生成信息
- 朗读模型：{model}
- 声音：{voice}
- 已包含段落音频数：{exported_audio_files}
""",
        encoding="utf-8",
    )

    zip_path = epub_db.EPUB_EXPORTS_DIR / f"{slug}.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(pack_dir.rglob("*")):
            if file_path.is_file():
                zf.write(file_path, arcname=f"{slug}/{file_path.relative_to(pack_dir).as_posix()}")

    return {
        "ok": True,
        "slug": slug,
        "pack_dir": str(pack_dir),
        "zip_path": str(zip_path),
        "download_url": f"/api/epub/exports/{slug}.zip",
        "exported_audio_files": exported_audio_files,
        "vocab_count": len(combined_vocab),
    }


def export_merged_mp3(
    *,
    book_id: str,
    scope: str = "book",
    chapter_id: str = "",
    model: str,
    voice: str,
    style_hash: str,
    speed: float = 1.0,
) -> dict[str, Any]:
    """
    Merge all cached paragraph WAVs for the current chapter or entire book into a single
    high-quality MP3 audiobook file ready for direct download and playback anywhere.
    """
    conn = epub_db.get_conn()
    try:
        book = conn.execute("SELECT * FROM epub_books WHERE id = ?", (book_id,)).fetchone()
        if not book:
            raise ValueError("未找到对应的 EPUB 书籍。")

        if scope == "chapter":
            chapters = conn.execute(
                "SELECT * FROM epub_chapters WHERE book_id = ? AND id = ?",
                (book_id, chapter_id),
            ).fetchall()
            if not chapters:
                raise ValueError("未找到要导出的章节。")
        else:
            chapters = conn.execute(
                "SELECT * FROM epub_chapters WHERE book_id = ? ORDER BY chapter_index ASC",
                (book_id,),
            ).fetchall()

        paras = conn.execute(
            "SELECT * FROM epub_paragraphs WHERE book_id = ? ORDER BY para_index ASC",
            (book_id,),
        ).fetchall()
        audio_rows = conn.execute(
            """
            SELECT paragraph_id, wav_path FROM epub_audio_cache
            WHERE book_id = ? AND model = ? AND voice = ? AND style_hash = ?
            """,
            (book_id, model, voice, style_hash),
        ).fetchall()
    finally:
        conn.close()

    wav_by_pid = {str(r["paragraph_id"]): Path(r["wav_path"]) for r in audio_rows if r["wav_path"]}
    paras_by_ch: dict[str, list[dict[str, Any]]] = {}
    for p in paras:
        paras_by_ch.setdefault(str(p["chapter_id"]), []).append(dict(p))

    chapter_blobs: list[bytes] = []
    para_count = 0
    for ch in chapters:
        ch_paras = paras_by_ch.get(str(ch["id"]), [])
        blobs_in_ch: list[bytes] = []
        for p in ch_paras:
            wp = wav_by_pid.get(str(p["id"]))
            if wp and wp.is_file() and wp.stat().st_size > 44:
                blobs_in_ch.append(wp.read_bytes())
                para_count += 1
        if blobs_in_ch:
            merged_ch, _, _ = stitch_wav_chunks(blobs_in_ch, intra_pause_ms=320, tail_pause_ms=750)
            chapter_blobs.append(merged_ch)

    if not chapter_blobs:
        raise ValueError("当前所选范围内还没有已生成的旁白音频，请先生成本章或整本旁白后再导出 MP3。")

    safe_speed = max(0.75, min(1.5, round(float(speed or 1.0), 2)))
    final_wav, total_dur_sec, _ = stitch_wav_chunks(chapter_blobs, intra_pause_ms=500, tail_pause_ms=500)
    epub_db.EPUB_EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    base_slug = _safe_slug(book["title"])
    suffix = f"ch{int(chapters[0]['chapter_index']):02d}" if scope == "chapter" else "full"
    speed_tag = f"_{safe_speed:.2f}x".replace(".00x", "x") if abs(safe_speed - 1.0) >= 0.01 else ""
    out_stem = f"{base_slug}_{suffix}_{_safe_slug(voice)}{speed_tag}"
    tmp_wav = epub_db.EPUB_EXPORTS_DIR / f"{out_stem}.tmp.wav"
    out_mp3 = epub_db.EPUB_EXPORTS_DIR / f"{out_stem}.mp3"

    tmp_wav.write_bytes(final_wav)
    try:
        mp3_res = convert_wav_to_mp3(tmp_wav, out_mp3, speed=safe_speed)
        if not mp3_res or not mp3_res.is_file():
            # Fallback to WAV if ffmpeg is missing
            fallback_wav = epub_db.EPUB_EXPORTS_DIR / f"{out_stem}.wav"
            tmp_wav.replace(fallback_wav)
            return {
                "ok": True,
                "format": "wav",
                "filename": fallback_wav.name,
                "download_url": f"/api/epub/exports/{fallback_wav.name}",
                "duration_sec": total_dur_sec,
                "paragraph_count": para_count,
                "size_bytes": fallback_wav.stat().st_size,
                "speed": 1.0,
            }
    finally:
        tmp_wav.unlink(missing_ok=True)

    return {
        "ok": True,
        "format": "mp3",
        "filename": out_mp3.name,
        "download_url": f"/api/epub/exports/{out_mp3.name}",
        "duration_sec": round(total_dur_sec / safe_speed, 2),
        "paragraph_count": para_count,
        "size_bytes": out_mp3.stat().st_size,
        "speed": safe_speed,
    }
