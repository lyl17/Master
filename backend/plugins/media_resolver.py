from __future__ import annotations

import hashlib
import html
import json
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urljoin, urlparse

import httpx

AUDIO_EXTENSIONS = {".mp3", ".m4a", ".wav", ".ogg", ".aac", ".opus", ".flac"}
MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024  # 250 MB safety cap
DOWNLOAD_TIMEOUT_SEC = 120.0
API_TIMEOUT_SEC = 20.0
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def validate_http_url(url: str) -> str:
    raw = (url or "").strip()
    if not raw:
        raise ValueError("请输入有效的链接 URL")
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("仅支持 http:// 或 https:// 协议的有效链接")
    return raw


def hash_url(url: str) -> str:
    return hashlib.sha1((url or "").strip().encode("utf-8")).hexdigest()[:16]


def ensure_ytdlp() -> str:
    path = shutil.which("yt-dlp")
    if not path:
        raise RuntimeError(
            "未检测到 yt-dlp。请先安装（macOS: brew install yt-dlp 或 pip install yt-dlp）。"
        )
    return path


def _httpx_client(proxy: str = "", timeout: float = API_TIMEOUT_SEC) -> httpx.Client:
    kwargs: dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": True,
        "headers": {"User-Agent": USER_AGENT},
    }
    if proxy and proxy.strip():
        kwargs["proxy"] = proxy.strip()
    return httpx.Client(**kwargs)


def _format_duration_value(val: str | int | float | None) -> float:
    if val is None:
        return 0.0
    if isinstance(val, (int, float)):
        return round(float(val), 2)
    s = str(val).strip()
    if not s:
        return 0.0
    if s.isdigit():
        return float(s)
    parts = s.split(":")
    try:
        nums = [float(p) for p in parts]
        if len(nums) == 3:
            return nums[0] * 3600 + nums[1] * 60 + nums[2]
        if len(nums) == 2:
            return nums[0] * 60 + nums[1]
        if len(nums) == 1:
            return nums[0]
    except ValueError:
        pass
    return 0.0


def _ts_to_sec(ts: str) -> float:
    s = (ts or "").strip().replace(",", ".")
    parts = s.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        return float(parts[0])
    except ValueError:
        return 0.0


def _clean_cue_text(text: str) -> str:
    # Strip VTT/HTML tags like <00:00:01.000><c>word</c>
    t = re.sub(r"<[^>]+>", "", text or "")
    t = html.unescape(t)
    t = re.sub(r"\s+", " ", t).strip()
    return t


def parse_vtt_or_srt(raw: str) -> list[dict[str, Any]]:
    """Parse WebVTT or SRT subtitle text into deduplicated [{start, end, text}] segments."""
    if not raw or not raw.strip():
        return []
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    blocks = re.split(r"\n{2,}", text)
    segments: list[dict[str, Any]] = []
    time_re = re.compile(r"(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3})")

    for block in blocks:
        lines = [ln.strip() for ln in block.split("\n") if ln.strip()]
        if not lines:
            continue
        if lines[0].startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
            continue
        t_idx = -1
        m = None
        for i, ln in enumerate(lines[:3]):
            mm = time_re.search(ln)
            if mm:
                t_idx = i
                m = mm
                break
        if t_idx < 0 or m is None:
            continue
        start = round(_ts_to_sec(m.group(1)), 2)
        end = round(_ts_to_sec(m.group(2)), 2)
        if end <= start:
            continue
        cue = _clean_cue_text(" ".join(lines[t_idx + 1 :]))
        if not cue:
            continue
        # Deduplicate rolling YouTube auto-caption repeats
        if segments:
            prev = segments[-1]
            if cue == prev["text"] and start <= prev["end"] + 1.0:
                prev["end"] = max(prev["end"], end)
                continue
            if cue.startswith(prev["text"]) and (end - prev["start"]) <= 8.0 and (start - prev["start"]) <= 2.5:
                prev["text"] = cue
                prev["end"] = max(prev["end"], end)
                continue
            if prev["text"].endswith(cue) and start <= prev["end"] + 0.5:
                prev["end"] = max(prev["end"], end)
                continue
        segments.append({"start": start, "end": end, "text": cue})

    return segments


def parse_podcast_json_transcript(raw: str) -> list[dict[str, Any]]:
    """Parse Podcasting 2.0 JSON transcript format into [{start, end, text}]."""
    try:
        data = json.loads(raw)
    except Exception:
        return []
    items = data.get("segments") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    if not isinstance(items, list):
        return []
    out: list[dict[str, Any]] = []
    for it in items:
        if not isinstance(it, dict):
            continue
        body = _clean_cue_text(str(it.get("body") or it.get("text") or ""))
        st = it.get("startTime") if "startTime" in it else it.get("start")
        en = it.get("endTime") if "endTime" in it else it.get("end")
        if body and st is not None:
            start = round(float(st), 2)
            end = round(float(en), 2) if en is not None else round(start + 3.0, 2)
            out.append({"start": start, "end": max(start + 0.2, end), "text": body})
    return out


def fetch_and_parse_transcript(transcript_url: str, proxy: str = "") -> tuple[list[dict[str, Any]], str]:
    """Download an optional transcript URL and parse SRT/VTT/JSON. Returns (segments, source_label)."""
    if not transcript_url:
        return [], "none"
    try:
        safe_url = validate_http_url(transcript_url)
        with _httpx_client(proxy=proxy, timeout=20.0) as client:
            resp = client.get(safe_url)
            if resp.status_code != 200:
                return [], "none"
            raw = resp.text
            ctype = (resp.headers.get("content-type") or "").lower()
            low_url = safe_url.lower()
            if "json" in ctype or low_url.endswith(".json"):
                segs = parse_podcast_json_transcript(raw)
                return segs, ("podcast_transcript_json" if segs else "none")
            if "vtt" in ctype or "srt" in ctype or low_url.endswith((".vtt", ".srt")) or "-->" in raw[:400]:
                segs = parse_vtt_or_srt(raw)
                return segs, ("podcast_transcript" if segs else "none")
            return [], "none"
    except Exception:
        return [], "none"


def download_audio_url(audio_url: str, dest_dir: Path, proxy: str = "") -> tuple[Path, str]:
    """Stream-download an audio URL into dest_dir with size & timeout guards. Cached by URL hash."""
    safe_url = validate_http_url(audio_url)
    dest_dir.mkdir(parents=True, exist_ok=True)
    digest = hash_url(safe_url)
    parsed = urlparse(safe_url)
    ext = Path(parsed.path).suffix.lower()
    if ext not in AUDIO_EXTENSIONS:
        ext = ".mp3"
    filename = f"src_{digest}{ext}"
    out_path = dest_dir / filename

    if out_path.exists() and out_path.stat().st_size > 1024:
        return out_path, filename

    tmp_path = dest_dir / f".{filename}.part"
    total = 0
    try:
        with _httpx_client(proxy=proxy, timeout=DOWNLOAD_TIMEOUT_SEC) as client:
            with client.stream("GET", safe_url) as resp:
                if resp.status_code != 200:
                    raise RuntimeError(f"下载音频失败（HTTP {resp.status_code}）")
                ctype = (resp.headers.get("content-type") or "").lower()
                if "m4a" in ctype or "mp4" in ctype:
                    ext = ".m4a"
                elif "wav" in ctype:
                    ext = ".wav"
                elif "ogg" in ctype:
                    ext = ".ogg"
                elif "aac" in ctype:
                    ext = ".aac"
                elif "mpeg" in ctype or "mp3" in ctype:
                    ext = ".mp3"
                filename = f"src_{digest}{ext}"
                out_path = dest_dir / filename
                tmp_path = dest_dir / f".{filename}.part"
                if out_path.exists() and out_path.stat().st_size > 1024:
                    return out_path, filename

                with tmp_path.open("wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        total += len(chunk)
                        if total > MAX_DOWNLOAD_BYTES:
                            raise RuntimeError("音频文件超过 250MB 安全上限，请换用更短单集。")
                        f.write(chunk)
        if total < 512:
            raise RuntimeError("下载到的音频内容为空或过短。")
        tmp_path.replace(out_path)
        return out_path, filename
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _local_tag(tag: str) -> str:
    return tag.split("}", 1)[-1].lower() if "}" in tag else tag.lower()


def parse_rss_feed(xml_text: str, limit: int = 30) -> dict[str, Any]:
    """Parse standard Podcast RSS XML (including Podcasting 2.0 <podcast:transcript>)."""
    root = ET.fromstring(xml_text)
    channel = None
    for el in root.iter():
        if _local_tag(el.tag) == "channel":
            channel = el
            break
    if channel is None:
        raise ValueError("不是有效的播客 RSS Feed（缺少 <channel>）")

    show_title = ""
    for child in channel:
        if _local_tag(child.tag) == "title" and (child.text or "").strip():
            show_title = html.unescape(child.text.strip())
            break

    episodes: list[dict[str, Any]] = []
    for child in channel:
        if _local_tag(child.tag) != "item":
            continue
        title = ""
        pub_date = ""
        duration_val = ""
        guid = ""
        audio_url = ""
        transcript_url = ""

        for el in child:
            lt = _local_tag(el.tag)
            if lt == "title" and (el.text or "").strip():
                title = html.unescape(el.text.strip())
            elif lt == "pubdate" and (el.text or "").strip():
                pub_date = el.text.strip()
            elif lt == "duration" and (el.text or "").strip():
                duration_val = el.text.strip()
            elif lt == "guid" and (el.text or "").strip():
                guid = el.text.strip()
            elif lt == "enclosure" and not audio_url:
                u = (el.attrib.get("url") or "").strip()
                if u.startswith(("http://", "https://")):
                    audio_url = u
            elif lt == "transcript":
                tu = (el.attrib.get("url") or "").strip()
                ttype = (el.attrib.get("type") or "").lower()
                if tu.startswith(("http://", "https://")):
                    # Prefer timestamped VTT/SRT over plain text
                    if not transcript_url or any(k in ttype or k in tu.lower() for k in ("vtt", "srt")):
                        transcript_url = tu

        if not audio_url:
            continue
        ep_id = hash_url(guid or audio_url)
        episodes.append(
            {
                "id": ep_id,
                "title": title or "Untitled Episode",
                "pub_date": pub_date,
                "duration": _format_duration_value(duration_val),
                "audio_url": audio_url,
                "transcript_url": transcript_url or None,
            }
        )
        if len(episodes) >= limit:
            break

    if not episodes:
        raise ValueError("该 RSS 中没有找到可下载的音频单集（<enclosure>）")

    return {"show_title": show_title or "Podcast Feed", "episodes": episodes}


def resolve_apple_podcasts(url: str, proxy: str = "") -> dict[str, Any]:
    """Resolve podcasts.apple.com/.../id<show_id> via iTunes Lookup API."""
    m = re.search(r"/id(\d+)", url)
    if not m:
        raise ValueError("未能从 Apple Podcasts 链接中提取节目 ID（idXXXX）")
    show_id = m.group(1)
    qs = parse_qs(urlparse(url).query)
    episode_id = (qs.get("i") or [None])[0]

    lookup_url = f"https://itunes.apple.com/lookup?id={show_id}&entity=podcast"
    with _httpx_client(proxy=proxy, timeout=API_TIMEOUT_SEC) as client:
        resp = client.get(lookup_url)
        if resp.status_code != 200:
            raise RuntimeError(f"iTunes Lookup API 返回 HTTP {resp.status_code}")
        data = resp.json()
        results = data.get("results") or []
        if not results:
            raise ValueError("Apple Podcasts 未找到该节目（可能是已下架或地区限制）")
        feed_url = (results[0].get("feedUrl") or "").strip()
        if not feed_url:
            raise ValueError("该 Apple Podcasts 节目未公开 RSS 地址，无法直接拉取音频")

        target_ep_title = ""
        target_ep_audio = ""
        if episode_id:
            try:
                ep_resp = client.get(f"https://itunes.apple.com/lookup?id={show_id}&entity=podcastEpisode&limit=100")
                if ep_resp.status_code == 200:
                    for it in (ep_resp.json().get("results") or []):
                        if str(it.get("trackId")) == str(episode_id):
                            target_ep_title = (it.get("trackName") or "").strip()
                            target_ep_audio = (it.get("episodeUrl") or "").strip()
                            break
            except Exception:
                pass

        rss_resp = client.get(feed_url)
        if rss_resp.status_code != 200:
            raise RuntimeError(f"获取 RSS 失败（HTTP {rss_resp.status_code}）")
        feed = parse_rss_feed(rss_resp.text, limit=30)

    selected_ep = None
    if episode_id:
        for ep in feed["episodes"]:
            if (target_ep_audio and ep["audio_url"] == target_ep_audio) or (
                target_ep_title and ep["title"].strip().lower() == target_ep_title.lower()
            ):
                selected_ep = ep
                break
        if selected_ep is None and target_ep_audio:
            selected_ep = {
                "id": hash_url(target_ep_audio),
                "title": target_ep_title or feed["show_title"],
                "pub_date": "",
                "duration": 0.0,
                "audio_url": target_ep_audio,
                "transcript_url": None,
            }

    return {
        "type": "feed",
        "show_title": feed["show_title"],
        "feed_url": feed_url,
        "selected_episode": selected_ep,
        "episodes": feed["episodes"],
    }


def resolve_rss_url(url: str, proxy: str = "") -> dict[str, Any]:
    with _httpx_client(proxy=proxy, timeout=API_TIMEOUT_SEC) as client:
        resp = client.get(url)
        if resp.status_code != 200:
            raise RuntimeError(f"获取 RSS 失败（HTTP {resp.status_code}）")
        feed = parse_rss_feed(resp.text, limit=30)
    return {
        "type": "feed",
        "show_title": feed["show_title"],
        "feed_url": url,
        "selected_episode": None,
        "episodes": feed["episodes"],
    }


class _AudioLinkHTMLParser(HTMLParser):
    def __init__(self, base_url: str) -> None:
        super().__init__()
        self.base_url = base_url
        self.audio_urls: list[str] = []
        self.title: str = ""
        self._in_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "").strip() for k, v in attrs}
        if t == "title":
            self._in_title = True
        elif t in ("audio", "source"):
            src = attr_map.get("src")
            if src:
                self.audio_urls.append(urljoin(self.base_url, src))
        elif t == "meta":
            prop = (attr_map.get("property") or attr_map.get("name") or "").lower()
            if prop in ("og:audio", "og:audio:secure_url", "twitter:player:stream"):
                content = attr_map.get("content")
                if content:
                    self.audio_urls.append(urljoin(self.base_url, content))
            elif prop == "og:title" and not self.title:
                self.title = attr_map.get("content", "")

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_title and not self.title:
            self.title = data.strip()


def resolve_html_audio_fallback(url: str, proxy: str = "") -> dict[str, Any] | None:
    """Fallback HTML parser extracting <audio>, <source>, or og:audio from lightweight podcast pages."""
    with _httpx_client(proxy=proxy, timeout=API_TIMEOUT_SEC) as client:
        resp = client.get(url)
        if resp.status_code != 200:
            return None
        ctype = (resp.headers.get("content-type") or "").lower()
        # What if the URL itself redirected to an XML/RSS feed?
        if "xml" in ctype or "rss" in ctype or resp.text.lstrip()[:100].startswith("<?xml"):
            try:
                feed = parse_rss_feed(resp.text, limit=30)
                return {
                    "type": "feed",
                    "show_title": feed["show_title"],
                    "feed_url": url,
                    "selected_episode": None,
                    "episodes": feed["episodes"],
                }
            except Exception:
                pass
        parser = _AudioLinkHTMLParser(str(resp.url))
        parser.feed(resp.text)
        # Prefer explicit audio extensions
        candidates = [u for u in parser.audio_urls if u.startswith(("http://", "https://"))]
        if not candidates:
            # Also regex-scan for raw mp3/m4a URLs inside inline JSON/scripts
            raw_matches = re.findall(r"https?://[^\s\"'<>]+\.(?:mp3|m4a)(?:\?[^\s\"'<>]*)?", resp.text, re.I)
            candidates = raw_matches
        if not candidates:
            return None
        return {
            "type": "direct_audio",
            "title": html.unescape(parser.title or "").strip() or urlparse(url).netloc,
            "audio_url": candidates[0],
        }


def resolve_with_ytdlp(
    url: str,
    dest_dir: Path,
    proxy: str = "",
    cookies_from_browser: str = "",
) -> dict[str, Any]:
    """Download bestaudio + English subtitles (prefer manual en/en-US, fallback auto) via yt-dlp."""
    ytdlp = ensure_ytdlp()
    safe_url = validate_http_url(url)
    dest_dir.mkdir(parents=True, exist_ok=True)
    digest = hash_url(safe_url)

    # Return cached asset if already downloaded
    existing_audio = next(
        (p for p in dest_dir.glob(f"yt_{digest}.*") if p.suffix.lower() in AUDIO_EXTENSIONS | {".webm", ".mp4", ".mkv"}),
        None,
    )
    existing_meta = dest_dir / f"yt_{digest}.meta.json"
    if existing_audio and existing_audio.exists() and existing_meta.exists():
        meta = json.loads(existing_meta.read_text(encoding="utf-8"))
        return {
            "audio_path": existing_audio,
            "audio_file": existing_audio.name,
            "title": meta.get("title") or "Media Asset",
            "subtitle_source": meta.get("subtitle_source", "none"),
            "segments": meta.get("segments") or [],
            "cached": True,
        }

    common_args = ["--no-playlist", "--no-warnings"]
    if proxy and proxy.strip():
        common_args.extend(["--proxy", proxy.strip()])
    if cookies_from_browser and cookies_from_browser.strip():
        common_args.extend(["--cookies-from-browser", cookies_from_browser.strip()])

    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        out_tmpl = str(td_path / f"yt_{digest}.%(ext)s")
        cmd = [
            ytdlp,
            *common_args,
            "-f",
            "bestaudio/best",
            "--write-info-json",
            "--write-subs",
            "--write-auto-subs",
            "--sub-langs",
            "en,en-US,en-GB,en-orig",
            "--sub-format",
            "vtt/srt",
            "--max-filesize",
            "250M",
            "-o",
            out_tmpl,
            safe_url,
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=DOWNLOAD_TIMEOUT_SEC)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("yt-dlp 下载超时（超过 120 秒），请检查网络或代理。") from exc

        audio_candidates = [
            p
            for p in td_path.glob(f"yt_{digest}.*")
            if p.suffix.lower() in (AUDIO_EXTENSIONS | {".webm", ".mp4", ".mkv"})
            and not p.name.endswith(".info.json")
        ]
        if proc.returncode != 0 or not audio_candidates:
            err_tail = (proc.stderr or proc.stdout or "").strip()[-320:]
            raise RuntimeError(f"yt-dlp 拉取失败：{err_tail or '未能获取音频轨'}")

        src_audio = audio_candidates[0]
        final_audio = dest_dir / src_audio.name
        shutil.move(str(src_audio), str(final_audio))

        # Parse title from info.json
        title = ""
        info_file = next(iter(td_path.glob(f"yt_{digest}*.info.json")), None)
        auto_subs_keys: set[str] = set()
        manual_subs_keys: set[str] = set()
        if info_file and info_file.exists():
            try:
                info = json.loads(info_file.read_text(encoding="utf-8"))
                title = (info.get("title") or "").strip()
                manual_subs_keys = set((info.get("subtitles") or {}).keys())
                auto_subs_keys = set((info.get("automatic_captions") or {}).keys())
            except Exception:
                pass

        # Pick best subtitle file: prefer manual English over auto-generated
        sub_files = sorted(td_path.glob(f"yt_{digest}.*.vtt")) + sorted(td_path.glob(f"yt_{digest}.*.srt"))
        chosen_sub: Path | None = None
        sub_source = "none"

        def _lang_of(p: Path) -> str:
            parts = p.name.split(".")
            return parts[-2] if len(parts) >= 3 else ""

        manual_matches = [p for p in sub_files if _lang_of(p) in manual_subs_keys]
        if manual_matches:
            chosen_sub = manual_matches[0]
            sub_source = "youtube_manual"
        elif sub_files:
            chosen_sub = sub_files[0]
            lang = _lang_of(chosen_sub)
            sub_source = "youtube_auto" if (lang in auto_subs_keys or not manual_subs_keys) else "youtube_manual"

        segments: list[dict[str, Any]] = []
        if chosen_sub and chosen_sub.exists():
            try:
                segments = parse_vtt_or_srt(chosen_sub.read_text(encoding="utf-8", errors="ignore"))
                if not segments:
                    sub_source = "none"
            except Exception:
                segments = []
                sub_source = "none"

        existing_meta.write_text(
            json.dumps(
                {"title": title or safe_url, "subtitle_source": sub_source, "segments": segments},
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        return {
            "audio_path": final_audio,
            "audio_file": final_audio.name,
            "title": title or safe_url,
            "subtitle_source": sub_source,
            "segments": segments,
            "cached": False,
        }


def route_url_kind(url: str, proxy: str = "") -> str:
    """Classify an http/https URL into: apple | rss | direct_audio | web."""
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    path = parsed.path.lower()

    if "podcasts.apple.com" in host and re.search(r"/id\d+", path):
        return "apple"

    ext = Path(path).suffix.lower()
    if ext in AUDIO_EXTENSIONS:
        return "direct_audio"

    if ext in (".xml", ".rss", ".atom") or any(tok in path for tok in ("/rss", "/feed", "feed.xml", "rss.xml")):
        return "rss"

    # Quick HEAD check for direct audio or XML feeds without obvious extensions
    try:
        with _httpx_client(proxy=proxy, timeout=8.0) as client:
            head = client.head(url)
            ctype = (head.headers.get("content-type") or "").lower()
            if ctype.startswith("audio/"):
                return "direct_audio"
            if any(k in ctype for k in ("application/rss+xml", "application/atom+xml", "text/xml", "application/xml")):
                return "rss"
    except Exception:
        pass

    return "web"
