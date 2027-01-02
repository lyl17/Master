from __future__ import annotations

import hashlib
import posixpath
import re
import zipfile
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import unquote
import xml.etree.ElementTree as ET


CONTAINER_NS = {"c": "urn:oasis:names:tc:opendocument:xmlns:container"}

# Structural front/back-matter tokens to skip from reading body
SKIP_EPUB_TYPES = {
    "cover",
    "toc",
    "landmarks",
    "page-list",
    "loi",
    "lot",
    "copyright-page",
    "colophon",
    "imprint",
    "titlepage",
    "halftitlepage",
    "navigation",
    "index",
}

SKIP_HREF_PATTERNS = re.compile(
    r"(?:^|/)(?:cover|title[-_]?page|half[-_]?title|copyright|colophon|imprint|toc|nav|navigation|contents|frontmatter|dedication|also[-_]?by|about[-_]?publisher|license|credits)[^/]*\.x?html?$",
    re.IGNORECASE,
)

SKIP_TITLE_PATTERNS = re.compile(
    r"^(?:cover|title\s*page|copyright(?:\s*page|\s*notice)?|table\s+of\s+contents|contents|navigation|colophon|imprint|also\s+by|books\s+by|praise\s+for|about\s+the\s+publisher)$",
    re.IGNORECASE,
)

REFERENCE_SECTION_RE = re.compile(
    r"\b(?:references|bibliography|sources|works\s+cited|further\s+reading|endnotes|notes\s+and\s+sources)\b",
    re.IGNORECASE,
)

GLOSSARY_SECTION_RE = re.compile(
    r"\b(?:glossary|vocabulary|word\s+list|key\s+terms)\b",
    re.IGNORECASE,
)

COPYRIGHT_TEXT_RE = re.compile(
    r"(?:copyright\s*©|all\s+rights\s+reserved|isbn[\s:-]*\d|library\s+of\s+congress|published\s+by|first\s+edition|printed\s+in)",
    re.IGNORECASE,
)

URL_ONLY_RE = re.compile(r"^(?:https?://\S+|www\.\S+|\[\d+\]\s*https?://\S+)$", re.IGNORECASE)
DECORATIVE_ONLY_RE = re.compile(r"^[\s*•·▪▫—–\-_=~#§†‡◊◆★☆♦♣♠♠\dIVXivx.]+$")


@dataclass
class ParsedParagraph:
    kind: str  # heading | paragraph | caption | reference
    text: str
    text_hash: str
    heading_level: int = 0
    speakable_default: bool = True
    annotations: list[dict[str, str]] = field(default_factory=list)


@dataclass
class ParsedChapter:
    title: str
    depth: int
    href: str
    paragraphs: list[ParsedParagraph] = field(default_factory=list)


@dataclass
class ParsedGlossaryItem:
    term: str
    term_key: str
    definition: str
    source_chapter_href: str = ""
    note_id: str = ""


@dataclass
class ParsedEpub:
    epub_hash: str
    title: str
    author: str
    language: str
    chapters: list[ParsedChapter]
    glossary: list[ParsedGlossaryItem]
    metadata: dict[str, Any] = field(default_factory=dict)


def normalize_space(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _local_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1].lower()
    return tag.lower()


def _resolve_zip_path(base_dir: str, href: str) -> str:
    clean_href = unquote(href.split("#", 1)[0].strip())
    if not base_dir:
        return posixpath.normpath(clean_href).lstrip("/")
    return posixpath.normpath(posixpath.join(base_dir, clean_href)).lstrip("/")


def _parse_nav_toc(nav_bytes: bytes, nav_dir: str) -> dict[str, tuple[str, int]]:
    """Parse EPUB 3 nav document (<nav epub:type="toc">) -> {normalized_href: (title, depth)}."""
    toc_map: dict[str, tuple[str, int]] = {}
    try:
        root = ET.fromstring(nav_bytes)
    except ET.ParseError:
        return toc_map

    toc_nav = None
    for elem in root.iter():
        if _local_name(elem.tag) == "nav":
            etypes = " ".join(
                v for k, v in elem.attrib.items() if k.endswith("type") or k in ("role", "id", "class")
            ).lower()
            if "toc" in etypes:
                toc_nav = elem
                break
    if toc_nav is None:
        return toc_map

    def _walk_ol(ol_elem: ET.Element, depth: int) -> None:
        for child in ol_elem:
            if _local_name(child.tag) != "li":
                continue
            for sub in child:
                lname = _local_name(sub.tag)
                if lname == "a" and sub.attrib.get("href"):
                    href = _resolve_zip_path(nav_dir, sub.attrib["href"])
                    label = normalize_space("".join(sub.itertext()))
                    if href and label and href not in toc_map:
                        toc_map[href] = (label, depth)
                elif lname in ("ol", "ul"):
                    _walk_ol(sub, depth + 1)

    for child in toc_nav:
        if _local_name(child.tag) in ("ol", "ul"):
            _walk_ol(child, 1)
    return toc_map


def _parse_ncx_toc(ncx_bytes: bytes, ncx_dir: str) -> dict[str, tuple[str, int]]:
    """Parse EPUB 2 toc.ncx -> {normalized_href: (title, depth)}."""
    toc_map: dict[str, tuple[str, int]] = {}
    try:
        root = ET.fromstring(ncx_bytes)
    except ET.ParseError:
        return toc_map

    def _walk_np(elem: ET.Element, depth: int) -> None:
        label = ""
        src = ""
        sub_points: list[ET.Element] = []
        for child in elem:
            lname = _local_name(child.tag)
            if lname == "navlabel":
                label = normalize_space("".join(child.itertext()))
            elif lname == "content" and child.attrib.get("src"):
                src = _resolve_zip_path(ncx_dir, child.attrib["src"])
            elif lname == "navpoint":
                sub_points.append(child)
        if src and label and src not in toc_map:
            toc_map[src] = (label, depth)
        for sp in sub_points:
            _walk_np(sp, depth + 1)

    for elem in root.iter():
        if _local_name(elem.tag) == "navmap":
            for child in elem:
                if _local_name(child.tag) == "navpoint":
                    _walk_np(child, 1)
            break
    return toc_map


class _XhtmlBlockExtractor(HTMLParser):
    """
    Lightweight, resilient XHTML/HTML5 extractor that preserves reading order,
    headings, paragraphs, figcaptions, inline/footnote glossary notes,
    and filters out navigation, scripts, decorative elements, and source lists.
    """

    VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
    HEADING_TAGS = {"h1": 1, "h2": 2, "h3": 3, "h4": 4, "h5": 5, "h6": 6}
    BLOCK_TAGS = {"p", "blockquote", "li", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6", "dt", "dd"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.in_body = False
        self.doc_title = ""
        self._in_title = False
        self.body_epub_types: set[str] = set()

        # Nesting stacks
        self._skip_depth = 0
        self._ref_section_depth = 0
        self._glossary_section_depth = 0
        self._aside_stack: list[tuple[str, str]] = []  # (note_id, epub_type)
        self._aside_buf: list[str] = []

        # Current block state
        self._block_tag: str | None = None
        self._block_kind: str = "paragraph"
        self._block_heading_level: int = 0
        self._block_buf: list[str] = []
        self._block_noterefs: list[str] = []
        self._block_inline_notes: list[dict[str, str]] = []
        self._block_link_chars = 0
        self._in_link_depth = 0

        # Glossary <dl><dt>/<dd> state
        self._last_dt: str = ""

        # Collected outputs
        self.blocks: list[dict[str, Any]] = []
        self.notes_by_id: dict[str, str] = {}
        self.glossary_entries: list[tuple[str, str, str]] = []  # (term, def, note_id)

    def _attr_map(self, attrs: list[tuple[str, str | None]]) -> dict[str, str]:
        return {k.lower(): (v or "") for k, v in attrs}

    def _epub_types(self, amap: dict[str, str]) -> set[str]:
        raw = amap.get("epub:type", "") or amap.get("data-epub-type", "")
        return {tok.strip().lower() for tok in raw.split() if tok.strip()}

    def _should_skip_element(self, tag: str, amap: dict[str, str]) -> bool:
        if tag in {"script", "style", "svg", "nav", "button", "header", "footer"}:
            return True
        if amap.get("aria-hidden", "").lower() == "true" or "hidden" in amap:
            return True
        role = amap.get("role", "").lower()
        if role in {"navigation", "doc-toc", "doc-pagelist", "doc-pagebreak", "button"}:
            return True
        etypes = self._epub_types(amap)
        if etypes & {"toc", "landmarks", "page-list", "pagebreak", "navigation"}:
            return True
        cls = amap.get("class", "").lower()
        if re.search(r"\b(?:nav|navbar|toc|pagebreak|page-num|pagenum|running-head|breadcrumb|decoration|ornament|divider)\b", cls):
            return True
        return False

    def _flush_block(self) -> None:
        if not self._block_tag:
            return
        raw_text = normalize_space("".join(self._block_buf))
        tag = self._block_tag
        kind = self._block_kind
        h_level = self._block_heading_level
        noterefs = list(self._block_noterefs)
        inline_notes = list(self._block_inline_notes)
        link_chars = self._block_link_chars

        self._block_tag = None
        self._block_kind = "paragraph"
        self._block_heading_level = 0
        self._block_buf = []
        self._block_noterefs = []
        self._block_inline_notes = []
        self._block_link_chars = 0

        if not raw_text:
            return
        if DECORATIVE_ONLY_RE.match(raw_text) and kind != "heading":
            return

        # Glossary <dt> / <dd> pair handling
        if tag == "dt":
            self._last_dt = raw_text
            return
        if tag == "dd":
            if self._last_dt:
                self.glossary_entries.append((self._last_dt, raw_text, ""))
                self._last_dt = ""
            return

        # Detect reference / URL-only items
        if self._ref_section_depth > 0 or URL_ONLY_RE.match(raw_text):
            kind = "reference"
        elif link_chars > 0 and len(raw_text) > 0 and (link_chars / len(raw_text)) >= 0.85 and len(raw_text.split()) <= 10 and kind != "heading":
            # Mostly navigation link / reference link
            kind = "reference"

        # If inside a glossary section, try splitting "term — definition" or "term: definition"
        if self._glossary_section_depth > 0 and kind == "paragraph":
            m = re.match(r"^([A-Za-z][A-Za-z\s'-]{1,40})\s*(?:[:—–-]|(?:\s+-\s+))\s*(.{6,})$", raw_text)
            if m:
                self.glossary_entries.append((m.group(1).strip(), m.group(2).strip(), ""))
                return

        self.blocks.append(
            {
                "kind": kind,
                "heading_level": h_level,
                "text": raw_text,
                "noterefs": noterefs,
                "inline_notes": inline_notes,
            }
        )

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        amap = self._attr_map(attrs)
        is_void = t in self.VOID_TAGS

        if t == "title" and not self.in_body:
            self._in_title = True
            return
        if t == "body":
            self.in_body = True
            self.body_epub_types = self._epub_types(amap)
            return
        if not self.in_body:
            return

        if self._skip_depth > 0:
            if not is_void:
                self._skip_depth += 1
            return

        if self._should_skip_element(t, amap):
            if not is_void:
                self._skip_depth = 1
            return

        etypes = self._epub_types(amap)
        cls = amap.get("class", "").lower()
        elem_id = amap.get("id", "")

        # Detect footnote / glossary asides (store as annotations, do NOT narrate as main body)
        if not is_void and (
            t == "aside"
            or (etypes & {"footnote", "endnote", "rearnote", "glossary", "glossdef"})
            or re.search(r"\b(?:footnote|endnote|vocab-note|glossary-note)\b", cls)
        ):
            self._flush_block()
            note_type = "glossary" if ("glossary" in etypes or "vocab" in cls or "glossary" in cls) else "footnote"
            self._aside_stack.append((elem_id, note_type))
            self._aside_buf = []
            return

        if self._aside_stack:
            return

        # Detect reference / bibliography sections
        if not is_void and (
            (etypes & {"bibliography", "endnotes", "notes"})
            or re.search(r"\b(?:references|bibliography|sources|endnotes|citations)\b", cls + " " + elem_id)
        ):
            self._ref_section_depth += 1
        elif self._ref_section_depth > 0 and not is_void:
            self._ref_section_depth += 1

        # Detect glossary sections
        if not is_void and (
            ("glossary" in etypes)
            or re.search(r"\b(?:glossary|vocabulary-list|word-list)\b", cls + " " + elem_id)
        ):
            self._glossary_section_depth += 1
        elif self._glossary_section_depth > 0 and not is_void:
            self._glossary_section_depth += 1

        # Track inline note references & hyperlinks
        if t == "a":
            href = amap.get("href", "")
            if ("noteref" in etypes or "footnote" in cls or amap.get("role", "").lower() == "doc-noteref") and "#" in href:
                ref_id = href.rsplit("#", 1)[1].strip()
                if ref_id:
                    self._block_noterefs.append(ref_id)
                # Skip superscript footnote markers like [1] or 1 from spoken text!
                if not is_void:
                    self._skip_depth = 1
                return
            if not is_void:
                self._in_link_depth += 1

        if t == "sup" and ("noteref" in cls or "footnote" in cls):
            if not is_void:
                self._skip_depth = 1
            return

        # Inline glossary annotation via title / data-definition attribute
        inline_def = amap.get("data-definition") or amap.get("data-gloss") or (
            amap.get("title") if ("vocab" in cls or "gloss" in cls or t == "dfn") else ""
        )
        if inline_def and self._block_tag:
            self._block_inline_notes.append({"term": "", "definition": normalize_space(inline_def)})

        if t == "br":
            if self._block_tag:
                self._block_buf.append(" ")
            return

        if t in self.BLOCK_TAGS:
            self._flush_block()
            self._block_tag = t
            if t in self.HEADING_TAGS:
                self._block_kind = "heading"
                self._block_heading_level = self.HEADING_TAGS[t]
            elif t == "figcaption" or re.search(r"\b(?:caption|figcaption|img-caption|figure-caption)\b", cls):
                self._block_kind = "caption"
                self._block_heading_level = 0
            else:
                self._block_kind = "paragraph"
                self._block_heading_level = 0

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self.VOID_TAGS:
            return
        if t == "title":
            self._in_title = False
            return
        if t == "body":
            self._flush_block()
            self.in_body = False
            return
        if not self.in_body:
            return

        if self._skip_depth > 0:
            self._skip_depth -= 1
            return

        if self._aside_stack:
            if t in {"aside", "div", "section", "li", "p"} and len(self._aside_stack) > 0:
                note_id, note_type = self._aside_stack.pop()
                note_text = normalize_space("".join(self._aside_buf))
                self._aside_buf = []
                if note_text:
                    if note_id:
                        self.notes_by_id[note_id] = note_text
                    m = re.match(r"^([A-Za-z][A-Za-z\s'-]{1,40})\s*[:—–-]\s*(.{6,})$", note_text)
                    if m:
                        self.glossary_entries.append((m.group(1).strip(), m.group(2).strip(), note_id))
                    elif note_type == "glossary":
                        self.glossary_entries.append((note_id or note_text.split()[0], note_text, note_id))
            return

        if t == "a" and self._in_link_depth > 0:
            self._in_link_depth -= 1

        if t == self._block_tag:
            self._flush_block()

        if self._ref_section_depth > 0:
            self._ref_section_depth -= 1
        if self._glossary_section_depth > 0:
            self._glossary_section_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.doc_title += data
            return
        if not self.in_body or self._skip_depth > 0:
            return
        if self._aside_stack:
            self._aside_buf.append(data)
            return
        if self._block_tag:
            self._block_buf.append(data)
            if self._in_link_depth > 0:
                self._block_link_chars += len(data.strip())


def _is_skippable_spine_doc(
    href: str,
    manifest_props: str,
    toc_title: str,
    doc_title: str,
    body_epub_types: set[str],
    blocks: list[dict[str, Any]],
) -> bool:
    if "nav" in manifest_props.lower().split():
        return True
    if body_epub_types & SKIP_EPUB_TYPES:
        return True
    if SKIP_HREF_PATTERNS.search(href):
        return True

    candidate_title = normalize_space(toc_title or doc_title)
    if candidate_title and SKIP_TITLE_PATTERNS.match(candidate_title):
        return True

    body_paras = [b for b in blocks if b["kind"] == "paragraph"]
    if not body_paras:
        # Pure cover image or empty decorative page
        return True

    # Detect copyright page even if filename is generic (e.g. part0002.xhtml)
    joined_head = " ".join(b["text"] for b in blocks[:6])
    if len(body_paras) <= 10 and COPYRIGHT_TEXT_RE.search(joined_head):
        total_words = sum(len(b["text"].split()) for b in body_paras)
        if total_words < 220:
            return True

    # Detect standalone TOC page (mostly reference/link lines and short lines)
    ref_blocks = [b for b in blocks if b["kind"] == "reference"]
    if len(ref_blocks) >= 5 and len(ref_blocks) >= len(body_paras) * 2:
        return True

    return False


def parse_epub_bytes(data: bytes, filename: str = "book.epub") -> ParsedEpub:
    """
    Parse an EPUB archive strictly read-only from bytes:
    container.xml -> OPF -> manifest/spine/TOC -> XHTML chapters, paragraphs, captions, and glossary notes.
    """
    epub_hash = sha256_bytes(data)

    import io

    try:
        zf = zipfile.ZipFile(io.BytesIO(data), "r")
    except zipfile.BadZipFile as exc:
        raise ValueError("该文件不是有效的 EPUB（ZIP）压缩包。") from exc

    with zf:
        names = set(zf.namelist())
        if "META-INF/container.xml" not in names:
            raise ValueError("EPUB 缺少 META-INF/container.xml，无法解析。")

        container_root = ET.fromstring(zf.read("META-INF/container.xml"))
        rootfile_path = ""
        for elem in container_root.iter():
            if _local_name(elem.tag) == "rootfile" and elem.attrib.get("full-path"):
                rootfile_path = elem.attrib["full-path"].lstrip("/")
                break
        if not rootfile_path or rootfile_path not in names:
            raise ValueError("无法从 container.xml 定位 OPF 文件。")

        opf_dir = posixpath.dirname(rootfile_path)
        opf_root = ET.fromstring(zf.read(rootfile_path))

        # 1. Metadata
        title = Path(filename).stem.replace("_", " ").strip() or "Untitled Book"
        author = ""
        language = "en"
        for elem in opf_root.iter():
            lname = _local_name(elem.tag)
            txt = normalize_space("".join(elem.itertext()))
            if lname == "title" and txt:
                title = txt
                break
        for elem in opf_root.iter():
            lname = _local_name(elem.tag)
            txt = normalize_space("".join(elem.itertext()))
            if lname == "creator" and txt and not author:
                author = txt
            elif lname == "language" and txt:
                language = txt

        # 2. Manifest
        manifest: dict[str, dict[str, str]] = {}
        nav_href = ""
        ncx_href = ""
        for elem in opf_root.iter():
            if _local_name(elem.tag) == "item":
                item_id = elem.attrib.get("id", "")
                href = elem.attrib.get("href", "")
                mtype = elem.attrib.get("media-type", "")
                props = elem.attrib.get("properties", "")
                full_href = _resolve_zip_path(opf_dir, href)
                if item_id:
                    manifest[item_id] = {
                        "href": full_href,
                        "media_type": mtype,
                        "properties": props,
                    }
                if "nav" in props.lower().split():
                    nav_href = full_href
                if mtype == "application/x-dtbncx+xml" or full_href.lower().endswith(".ncx"):
                    ncx_href = full_href

        # 3. TOC (prefer EPUB 3 nav, fallback to EPUB 2 NCX)
        toc_map: dict[str, tuple[str, int]] = {}
        if nav_href and nav_href in names:
            toc_map = _parse_nav_toc(zf.read(nav_href), posixpath.dirname(nav_href))
        if not toc_map and ncx_href and ncx_href in names:
            toc_map = _parse_ncx_toc(zf.read(ncx_href), posixpath.dirname(ncx_href))

        # 4. Guide landmarks (skip cover/toc/copyright marked in OPF guide)
        skip_guide_hrefs: set[str] = set()
        for elem in opf_root.iter():
            if _local_name(elem.tag) == "reference":
                rtype = (elem.attrib.get("type") or "").lower()
                rhref = elem.attrib.get("href") or ""
                if rtype in {"cover", "toc", "copyright-page", "colophon", "title-page"} and rhref:
                    skip_guide_hrefs.add(_resolve_zip_path(opf_dir, rhref))

        # 5. Spine reading order
        spine_items: list[tuple[str, bool]] = []
        for elem in opf_root.iter():
            if _local_name(elem.tag) == "itemref":
                idref = elem.attrib.get("idref", "")
                linear = (elem.attrib.get("linear") or "yes").lower() != "no"
                if idref in manifest:
                    spine_items.append((idref, linear))

        # First pass: parse all spine XHTML docs so cross-file footnotes/glossaries can be resolved
        raw_docs: list[dict[str, Any]] = []
        global_notes_by_id: dict[str, str] = {}
        all_glossary: list[ParsedGlossaryItem] = []
        seen_glossary_keys: set[str] = set()

        for idref, linear in spine_items:
            if not linear:
                continue
            item = manifest[idref]
            href = item["href"]
            mtype = item["media_type"].lower()
            if "html" not in mtype and not href.lower().endswith((".xhtml", ".html", ".htm")):
                continue
            if href not in names:
                continue

            raw_bytes = zf.read(href)
            try:
                html_str = raw_bytes.decode("utf-8")
            except UnicodeDecodeError:
                html_str = raw_bytes.decode("latin-1", errors="replace")

            extractor = _XhtmlBlockExtractor()
            extractor.feed(html_str)
            extractor.close()

            for nid, ntxt in extractor.notes_by_id.items():
                global_notes_by_id[nid] = ntxt
            for term, defn, nid in extractor.glossary_entries:
                tkey = term.strip().lower()
                if tkey and tkey not in seen_glossary_keys:
                    seen_glossary_keys.add(tkey)
                    all_glossary.append(
                        ParsedGlossaryItem(
                            term=term.strip(),
                            term_key=tkey,
                            definition=defn.strip(),
                            source_chapter_href=href,
                            note_id=nid,
                        )
                    )

            toc_title, toc_depth = toc_map.get(href, ("", 1))
            raw_docs.append(
                {
                    "href": href,
                    "props": item["properties"],
                    "toc_title": toc_title,
                    "toc_depth": toc_depth,
                    "doc_title": normalize_space(extractor.doc_title),
                    "body_epub_types": extractor.body_epub_types,
                    "blocks": extractor.blocks,
                    "local_notes": extractor.notes_by_id,
                }
            )

        # Second pass: filter non-content pages & build clean chapters in reading order
        chapters: list[ParsedChapter] = []
        chapter_seq = 0
        for doc in raw_docs:
            href = doc["href"]
            if href in skip_guide_hrefs:
                continue
            if _is_skippable_spine_doc(
                href=href,
                manifest_props=doc["props"],
                toc_title=doc["toc_title"],
                doc_title=doc["doc_title"],
                body_epub_types=doc["body_epub_types"],
                blocks=doc["blocks"],
            ):
                continue

            # Determine chapter title & hierarchy depth
            first_heading = next((b["text"] for b in doc["blocks"] if b["kind"] == "heading"), "")
            ch_title = doc["toc_title"] or first_heading or doc["doc_title"] or f"Chapter {chapter_seq + 1}"
            if REFERENCE_SECTION_RE.search(ch_title) or GLOSSARY_SECTION_RE.search(ch_title):
                # Glossary terms were already extracted above; skip narrating raw bibliography/glossary dumps
                if GLOSSARY_SECTION_RE.search(ch_title):
                    for blk in doc["blocks"]:
                        if blk["kind"] == "paragraph":
                            m = re.match(r"^([A-Za-z][A-Za-z\s'-]{1,40})\s*(?:[:—–-]|(?:\s+-\s+))\s*(.{6,})$", blk["text"])
                            if m:
                                tkey = m.group(1).strip().lower()
                                if tkey not in seen_glossary_keys:
                                    seen_glossary_keys.add(tkey)
                                    all_glossary.append(
                                        ParsedGlossaryItem(
                                            term=m.group(1).strip(),
                                            term_key=tkey,
                                            definition=m.group(2).strip(),
                                            source_chapter_href=href,
                                        )
                                    )
                continue

            chapter_seq += 1
            parsed_paras: list[ParsedParagraph] = []
            seen_first_heading_dup = False
            for blk in doc["blocks"]:
                txt = blk["text"]
                kind = blk["kind"]
                # Avoid repeating identical running title right above main heading
                if kind == "heading" and txt == ch_title and seen_first_heading_dup:
                    continue
                if kind == "heading" and txt == ch_title:
                    seen_first_heading_dup = True

                # Resolve attached footnote/glossary annotations
                anns: list[dict[str, str]] = list(blk.get("inline_notes") or [])
                for ref_id in blk.get("noterefs") or []:
                    note_txt = doc["local_notes"].get(ref_id) or global_notes_by_id.get(ref_id)
                    if note_txt:
                        anns.append({"id": ref_id, "text": note_txt})

                speakable_default = kind in {"paragraph", "heading"}
                parsed_paras.append(
                    ParsedParagraph(
                        kind=kind,
                        text=txt,
                        text_hash=sha256_text(txt),
                        heading_level=int(blk.get("heading_level") or 0),
                        speakable_default=speakable_default,
                        annotations=anns,
                    )
                )

            if not any(p.kind == "paragraph" for p in parsed_paras):
                continue

            chapters.append(
                ParsedChapter(
                    title=ch_title,
                    depth=max(1, int(doc["toc_depth"] or 1)),
                    href=href,
                    paragraphs=parsed_paras,
                )
            )

        if not chapters:
            raise ValueError("未能从该 EPUB 中提取到可读的正文章节，请确认文件未加密（无 DRM）。")

        return ParsedEpub(
            epub_hash=epub_hash,
            title=title,
            author=author,
            language=language,
            chapters=chapters,
            glossary=all_glossary,
            metadata={
                "opf_path": rootfile_path,
                "spine_count": len(spine_items),
                "extracted_chapters": len(chapters),
            },
        )
