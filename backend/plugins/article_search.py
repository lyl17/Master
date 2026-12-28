from __future__ import annotations

import hashlib
import html
import ipaddress
import re
import socket
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse
from zoneinfo import ZoneInfo

import httpx

MAX_REDIRECTS = 5
FETCH_TIMEOUT = 12.0
MAX_HTML_BYTES = 2 * 1024 * 1024  # 2 MB
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) EnglishMimicStudio/2.0"

TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "fbclid",
    "gclid",
    "ref",
    "source",
    "mc_cid",
    "mc_eid",
}


# ---- URL & SSRF Validation ----

def canonicalize_url(raw_url: str) -> str:
    parsed = urlparse((raw_url or "").strip())
    scheme = parsed.scheme.lower()
    netloc = parsed.netloc.lower()
    if netloc.startswith("www."):
        netloc = netloc[4:]
    path = parsed.path.rstrip("/") or "/"
    filtered_q = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in TRACKING_PARAMS
    ]
    query = urlencode(sorted(filtered_q))
    return urlunparse((scheme, netloc, path, "", query, ""))


_FAKE_IP_TUN_NET = ipaddress.ip_network("198.18.0.0/15")


def _is_fake_ip_tun(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return isinstance(ip, ipaddress.IPv4Address) and ip in _FAKE_IP_TUN_NET


def _is_public_ip(ip_str: str, *, allow_fake_ip_tun: bool = False) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    # F15 fix: unwrap IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1) and require is_global
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if allow_fake_ip_tun and isinstance(ip, ipaddress.IPv4Address) and ip in _FAKE_IP_TUN_NET:
        return True
    return bool(ip.is_global) and not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_public_http_url(url: str) -> tuple[bool, str]:
    """
    Strictly allow only public http:// or https:// URLs.
    Resolves DNS and rejects loopback, RFC1918 private, link-local, metadata, and reserved IPs.
    Allows DNS-resolved 198.18.0.0/15 (Fake-IP TUN mode used by local Clash/Surge proxies)
    ONLY for public domain names (never for literal IP URLs or local hostnames).
    """
    clean = (url or "").strip()
    if not clean:
        return False, "请提供文章链接。"
    parsed = urlparse(clean)
    if parsed.scheme.lower() not in ("http", "https"):
        return False, "仅支持 http:// 或 https:// 公开网页链接。"
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "链接缺少有效域名。"
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local") or host.endswith(".internal") or "." not in host:
        return False, "不允许访问本地或内网地址。"

    # If hostname is a literal IP (strictly block 198.18.x.x too!)
    try:
        ipaddress.ip_address(host)
        if not _is_public_ip(host, allow_fake_ip_tun=False):
            return False, "不允许访问私有或回环 IP 地址。"
        return True, clean
    except ValueError:
        pass

    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror:
        return False, f"无法解析域名：{host}"

    ips = {info[4][0] for info in infos if info and info[4]}
    if not ips:
        return False, f"域名未返回有效地址：{host}"
    for ip_str in ips:
        if not _is_public_ip(ip_str, allow_fake_ip_tun=True):
            return False, "目标地址解析到非公开网络，已拒绝访问。"
    return True, clean


# ---- HTML Article Extractor (stdlib only, strips scripts/styles/nav/forms) ----

class _ArticleHTMLParser(HTMLParser):
    SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "header", "footer", "aside", "form", "iframe", "button"}
    BLOCK_TAGS = {"p", "h1", "h2", "h3", "h4", "li", "blockquote"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.skip_depth = 0
        self.in_title = False
        self.in_article = 0
        self.in_main = 0
        self.current_tag: str | None = None
        self.current_buf: list[str] = []
        self.title_buf: list[str] = []
        self.meta: dict[str, str] = {}
        self.article_blocks: list[str] = []
        self.all_blocks: list[str] = []
        self.has_login_hint = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t == "meta":
            name = (attr_map.get("property") or attr_map.get("name") or "").lower().strip()
            content = (attr_map.get("content") or "").strip()
            if name and content and name not in self.meta:
                self.meta[name] = content
            return
        if t == "time":
            dt = attr_map.get("datetime", "").strip()
            if dt and "time:datetime" not in self.meta:
                self.meta["time:datetime"] = dt
        if t in self.SKIP_TAGS:
            self.skip_depth += 1
            return
        if t == "title":
            self.in_title = True
            return
        if t == "article":
            self.in_article += 1
        elif t == "main":
            self.in_main += 1
        if self.skip_depth == 0 and t in self.BLOCK_TAGS:
            self._flush_block()
            self.current_tag = t

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self.SKIP_TAGS:
            self.skip_depth = max(0, self.skip_depth - 1)
            return
        if t == "title":
            self.in_title = False
            return
        if t in self.BLOCK_TAGS and self.current_tag == t:
            self._flush_block()
            self.current_tag = None
        if t == "article":
            self.in_article = max(0, self.in_article - 1)
        elif t == "main":
            self.in_main = max(0, self.in_main - 1)

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.title_buf.append(data)
            return
        if self.skip_depth > 0:
            return
        if self.current_tag:
            self.current_buf.append(data)

    def _flush_block(self) -> None:
        if not self.current_buf:
            return
        text = " ".join("".join(self.current_buf).split()).strip()
        self.current_buf = []
        if len(text) < 25:
            return
        low = text.lower()
        if any(tok in low for tok in ("sign in to continue", "subscribe to read", "create a free account to continue")):
            self.has_login_hint = True
            return
        if self.in_article > 0 or self.in_main > 0:
            self.article_blocks.append(text)
        self.all_blocks.append(text)


def _extract_date_yyyy_mm_dd(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    m = re.search(r"(20\d{2})[-/](\d{1,2})[-/](\d{1,2})", s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return None


def _domain_publisher(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    return host or "web"


def fetch_public_article(url: str, proxy: str = "") -> dict[str, Any]:
    """
    SSRF-safe public HTML article reader (shared by V2.1 search result reading and V2.2 link-preview).
    Verifies every redirect hop against private/non-public IPs, strips scripts/nav, never sends credentials.
    """
    ok, res_or_err = validate_public_http_url(url)
    if not ok:
        return {
            "ok": False,
            "access": "unavailable",
            "error_code": "INVALID_OR_BLOCKED_URL",
            "message": res_or_err,
            "url": url,
            "final_url": url,
        }

    current_url = res_or_err
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5",
        "Accept-Language": "en-US,en;q=0.9",
    }

    client_kwargs: dict[str, Any] = {
        "timeout": FETCH_TIMEOUT,
        "follow_redirects": False,
    }
    if proxy:
        client_kwargs["proxy"] = proxy

    try:
        with httpx.Client(**client_kwargs) as client:
            resp: httpx.Response | None = None
            for _ in range(MAX_REDIRECTS + 1):
                hop_ok, hop_msg = validate_public_http_url(current_url)
                if not hop_ok:
                    return {
                        "ok": False,
                        "access": "unavailable",
                        "error_code": "REDIRECT_BLOCKED",
                        "message": f"重定向目标被拒绝：{hop_msg}",
                        "url": url,
                        "final_url": current_url,
                    }
                with client.stream("GET", current_url, headers=headers) as stream_resp:
                    if stream_resp.status_code in (301, 302, 303, 307, 308):
                        loc = stream_resp.headers.get("location")
                        if not loc:
                            return {
                                "ok": False,
                                "access": "unavailable",
                                "error_code": "BAD_REDIRECT",
                                "message": "网页重定向缺少目标地址。",
                                "url": url,
                                "final_url": current_url,
                            }
                        current_url = urljoin(current_url, loc.strip())
                        continue
                    if stream_resp.status_code in (401, 403):
                        return {
                            "ok": False,
                            "access": "unavailable",
                            "error_code": "AUTH_OR_PAYWALL",
                            "message": "该页面需要登录或限制公开访问，请打开原网页后手动粘贴正文。",
                            "url": url,
                            "final_url": current_url,
                        }
                    if stream_resp.status_code >= 400:
                        return {
                            "ok": False,
                            "access": "unavailable",
                            "error_code": "HTTP_ERROR",
                            "message": f"无法读取该网页（HTTP {stream_resp.status_code}）。",
                            "url": url,
                            "final_url": current_url,
                        }
                    ctype = (stream_resp.headers.get("content-type") or "").lower()
                    if ctype and not any(x in ctype for x in ("text/html", "application/xhtml", "text/plain")):
                        return {
                            "ok": False,
                            "access": "unavailable",
                            "error_code": "UNSUPPORTED_CONTENT_TYPE",
                            "message": f"该链接不是网页正文（Content-Type: {ctype[:60]}）。",
                            "url": url,
                            "final_url": current_url,
                        }
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in stream_resp.iter_bytes():
                        total += len(chunk)
                        if total > MAX_HTML_BYTES:
                            break
                        chunks.append(chunk)
                    raw_bytes = b"".join(chunks)
                    encoding = stream_resp.encoding or "utf-8"
                    resp = stream_resp
                    break
            else:
                return {
                    "ok": False,
                    "access": "unavailable",
                    "error_code": "TOO_MANY_REDIRECTS",
                    "message": "网页重定向次数过多。",
                    "url": url,
                    "final_url": current_url,
                }

        if resp is None:
            return {
                "ok": False,
                "access": "unavailable",
                "error_code": "FETCH_FAILED",
                "message": "未能获取网页响应。",
                "url": url,
                "final_url": current_url,
            }

        raw_text = raw_bytes.decode(encoding, errors="replace")
        if "text/plain" in (resp.headers.get("content-type") or "").lower():
            paras = [p.strip() for p in re.split(r"\n{2,}", raw_text) if len(p.strip()) >= 20]
            full_text = "\n\n".join(paras)
            word_count = len(full_text.split())
            return {
                "ok": True,
                "url": url,
                "final_url": current_url,
                "title": _domain_publisher(current_url),
                "publisher": _domain_publisher(current_url),
                "published_on": None,
                "access": "full" if word_count >= 80 else "snippet",
                "paragraphs": paras[:40],
                "text": full_text[:20000],
                "snippet": full_text[:360],
            }

        parser = _ArticleHTMLParser()
        parser.feed(raw_text)
        blocks = parser.article_blocks if len(parser.article_blocks) >= 3 else parser.all_blocks
        # Fallback for legacy HTML essays (e.g., paulgraham.com) that use <br><br> inside <font>/<td> instead of <p>
        if len(blocks) < 2:
            cleaned_html = re.sub(r"<(script|style|noscript|nav|header|footer)[^>]*>[\s\S]*?</\1>", " ", raw_text, flags=re.I)
            br_parts = re.split(r"(?:<br\s*/?>\s*){2,}|</(?:p|div|td|tr)\s*>", cleaned_html, flags=re.I)
            legacy_blocks = []
            for part in br_parts:
                txt_p = html.unescape(re.sub(r"<[^>]+>", " ", part))
                txt_p = " ".join(txt_p.split()).strip()
                if len(txt_p) >= 60 and len(txt_p.split()) >= 10:
                    legacy_blocks.append(txt_p)
            if len(legacy_blocks) >= 2:
                blocks = legacy_blocks
        # Deduplicate consecutive identical blocks
        deduped: list[str] = []
        seen_b: set[str] = set()
        for b in blocks:
            if b not in seen_b:
                seen_b.add(b)
                deduped.append(b)
        title = (
            parser.meta.get("og:title")
            or parser.meta.get("twitter:title")
            or " ".join("".join(parser.title_buf).split()).strip()
            or _domain_publisher(current_url)
        )
        title = html.unescape(title).strip()
        publisher = (
            parser.meta.get("og:site_name")
            or parser.meta.get("application-name")
            or _domain_publisher(current_url)
        )
        pub_raw = (
            parser.meta.get("article:published_time")
            or parser.meta.get("og:published_time")
            or parser.meta.get("pubdate")
            or parser.meta.get("date")
            or parser.meta.get("dc.date.issued")
            or parser.meta.get("time:datetime")
        )
        # F12 fix: preserve full ISO timestamp (including UTC offset) so caller converts in user's local timezone!
        published_on = (pub_raw.strip() if pub_raw and ("T" in pub_raw or ":" in pub_raw) else _extract_date_yyyy_mm_dd(pub_raw))
        desc = parser.meta.get("og:description") or parser.meta.get("description") or ""
        full_text = "\n\n".join(deduped[:40]).strip()
        word_count = len(full_text.split())

        if parser.has_login_hint and word_count < 120:
            return {
                "ok": False,
                "access": "snippet" if desc else "unavailable",
                "body_fetched": False,
                "error_code": "AUTH_OR_PAYWALL",
                "message": "该文章可能需要登录或订阅才能阅读全文，可打开原文后手动粘贴。",
                "url": url,
                "final_url": current_url,
                "title": title,
                "publisher": publisher,
                "published_on": published_on,
                "snippet": desc[:360],
            }

        if word_count >= 80:
            access = "full"
            body_fetched = True
        elif full_text or desc:
            access = "snippet"
            body_fetched = False
        else:
            access = "unavailable"
            body_fetched = False

        return {
            "ok": access != "unavailable",
            "url": url,
            "final_url": current_url,
            "title": title,
            "publisher": publisher,
            "published_on": published_on,
            "access": access,
            "body_fetched": body_fetched,
            "paragraphs": deduped[:40],
            "text": full_text[:20000] if body_fetched else "",
            "snippet": (desc or full_text)[:360],
            "message": "" if access == "full" else "仅获取到文章摘要，未取得完整正文。",
        }
    except httpx.TimeoutException:
        return {
            "ok": False,
            "access": "unavailable",
            "error_code": "FETCH_TIMEOUT",
            "message": "读取文章超时，请重试或直接粘贴正文。",
            "url": url,
            "final_url": current_url,
        }
    except Exception as exc:
        return {
            "ok": False,
            "access": "unavailable",
            "error_code": "FETCH_FAILED",
            "message": f"读取网页失败：{exc}",
            "url": url,
            "final_url": current_url,
        }


# ---- Timezone Window & Candidate Deduplication ----

def compute_time_window(
    time_filter: str,
    tz_name: str = "Asia/Shanghai",
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    try:
        tz = ZoneInfo(tz_name or "Asia/Shanghai")
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")
        tz_name = "Asia/Shanghai"

    utc_now = now_utc or datetime.now(timezone.utc)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=timezone.utc)
    local_now = utc_now.astimezone(tz)
    local_day = local_now.strftime("%Y-%m-%d")
    start_of_today = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    end_of_today = start_of_today + timedelta(days=1)

    tf = time_filter if time_filter in ("today_event", "today_published", "last_24h", "last_7d", "any") else "any"
    start_dt: datetime | None = None
    end_dt: datetime | None = end_of_today
    if tf in ("today_event", "today_published"):
        start_dt = start_of_today
    elif tf == "last_24h":
        start_dt = local_now - timedelta(hours=24)
        end_dt = local_now + timedelta(minutes=5)
    elif tf == "last_7d":
        start_dt = start_of_today - timedelta(days=6)
    else:
        start_dt = None
        end_dt = None

    return {
        "timezone": tz_name,
        "filter": tf,
        "local_day": local_day,
        "start_iso": start_dt.isoformat() if start_dt else None,
        "end_iso": end_dt.isoformat() if end_dt else None,
        "start_day": start_dt.strftime("%Y-%m-%d") if start_dt else None,
        "end_day": (end_dt - timedelta(seconds=1)).strftime("%Y-%m-%d") if end_dt else None,
    }


def parse_item_local_date(raw_date: str | None, tz_name: str = "Asia/Shanghai") -> tuple[str | None, datetime | None]:
    if not raw_date:
        return None, None
    s = raw_date.strip()
    try:
        tz = ZoneInfo(tz_name or "Asia/Shanghai")
    except Exception:
        tz = ZoneInfo("Asia/Shanghai")

    # Full ISO timestamp
    if "T" in s or (" " in s and ":" in s):
        try:
            iso = s.replace("Z", "+00:00")
            dt = datetime.fromisoformat(iso)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            local_dt = dt.astimezone(tz)
            return local_dt.strftime("%Y-%m-%d"), local_dt
        except Exception:
            pass

    d = _extract_date_yyyy_mm_dd(s)
    if d:
        return d, None
    return None, None


def filter_and_dedupe_candidates(
    raw_items: list[dict[str, Any]],
    window: dict[str, Any],
    exclude_urls: set[str] | None = None,
    muted_topics: list[str] | None = None,
) -> list[dict[str, Any]]:
    """
    Strictly enforce time window, separate event_on vs published_on, canonicalize URLs,
    and collapse syndicated/reprinted copies of the same event.
    """
    tz_name = window["timezone"]
    tf = window["filter"]
    local_day = window["local_day"]
    start_iso = window.get("start_iso")
    end_iso = window.get("end_iso")
    start_dt = datetime.fromisoformat(start_iso) if start_iso else None
    end_dt = datetime.fromisoformat(end_iso) if end_iso else None
    start_day = window.get("start_day")
    end_day = window.get("end_day")

    excluded = {canonicalize_url(u) for u in (exclude_urls or set()) if u}
    muted_low = [m.lower() for m in (muted_topics or []) if m.strip()]

    by_url: dict[str, dict[str, Any]] = {}
    by_event_sig: dict[str, dict[str, Any]] = {}

    for item in raw_items:
        raw_url = (item.get("url") or "").strip()
        title = (item.get("title") or "").strip()
        if not raw_url or not title:
            continue
        if not raw_url.startswith(("http://", "https://")):
            continue
        canon = canonicalize_url(raw_url)
        if canon in excluded:
            continue

        title_low = title.lower()
        if any(m in title_low for m in muted_low):
            continue

        pub_day, pub_dt = parse_item_local_date(item.get("published_on") or item.get("published_date"), tz_name)
        ev_day, ev_dt = parse_item_local_date(item.get("event_on"), tz_name)

        # Strict half-open date window filtering (F12 fix: enforce upper bound too so future dates never leak into last_7d!)
        if tf == "today_event":
            if ev_day:
                if ev_day != local_day:
                    continue
            else:
                if not (pub_day == local_day and item.get("is_today_update")):
                    continue
        elif tf == "today_published":
            if pub_dt is not None and start_dt and end_dt:
                if not (start_dt <= pub_dt < end_dt):
                    continue
            elif pub_day != local_day:
                continue
        elif tf == "last_24h":
            if pub_dt is not None and start_dt and end_dt:
                if not (start_dt <= pub_dt <= end_dt):
                    continue
            elif not pub_day or (start_day and pub_day < start_day) or (end_day and pub_day > end_day):
                continue
        elif tf == "last_7d":
            if pub_dt is not None and start_dt and end_dt:
                if not (start_dt <= pub_dt < end_dt):
                    continue
            elif not pub_day or (start_day and pub_day < start_day) or (end_day and pub_day > end_day):
                continue

        # Normalized event signature to collapse reprints; F13 fix: fall back to canonical URL if no ASCII tokens!
        sig_tokens = [
            tok for tok in re.findall(r"[a-z0-9]{3,}", title_low)
            if tok not in {"the", "and", "for", "with", "from", "that", "this", "says", "report", "news", "update", "after"}
        ][:7]
        event_sig = f"{' '.join(sorted(set(sig_tokens)))}|{ev_day or pub_day or 'nodate'}" if sig_tokens else f"url:{canon}"

        # R08 fix: NEVER promote search descriptions/snippets to access='full' just by word count!
        # Only explicitly fetched full article bodies (`body_fetched=True`) qualify as access='full'.
        body_fetched = bool(item.get("body_fetched"))
        content = (item.get("content") or "").strip() if body_fetched else ""
        snippet = (item.get("snippet") or item.get("content") or "")[:360].strip()
        if body_fetched and len(content.split()) >= 80:
            access = "full"
        elif snippet:
            access = "snippet"
        else:
            access = "unavailable"

        publisher = (item.get("publisher") or _domain_publisher(raw_url)).strip()
        is_primary = bool(item.get("is_primary"))
        cid = item.get("candidate_id") or f"cand_{hashlib.sha256(canon.encode('utf-8')).hexdigest()[:10]}"

        # Explicitly describe date basis without pretending an old event happened today
        date_note = ""
        if ev_day and pub_day and ev_day != pub_day:
            date_note = f"事件发生于 {ev_day}，最新进展发布于 {pub_day}"
        elif pub_day:
            date_note = f"发布于 {pub_day}"
        elif ev_day:
            date_note = f"事件日期 {ev_day}"
        else:
            date_note = "日期未标注"

        normalized = {
            "candidate_id": cid,
            "publisher": publisher,
            "url": raw_url,
            "canonical_url": canon,
            "published_on": pub_day,
            "event_on": ev_day,
            "date_note": date_note,
            "title": title,
            "access": access,
            "snippet": snippet,
            "content": content,
            "why_zh": item.get("why_zh") or "",
            "is_primary": is_primary,
            "source_count": 1,
            "also_covered_by": [],
        }

        if canon in by_url:
            continue
        if event_sig in by_event_sig and sig_tokens:
            existing = by_event_sig[event_sig]
            existing["source_count"] += 1
            if publisher not in existing["also_covered_by"] and publisher != existing["publisher"]:
                existing["also_covered_by"].append(publisher)
            # Prefer full-access or primary source
            if (normalized["access"] == "full" and existing["access"] != "full") or (
                normalized["is_primary"] and not existing["is_primary"]
            ):
                normalized["source_count"] = existing["source_count"]
                normalized["also_covered_by"] = [existing["publisher"], *existing["also_covered_by"]]
                by_event_sig[event_sig] = normalized
                by_url[canon] = normalized
            continue

        by_url[canon] = normalized
        by_event_sig[event_sig] = normalized

    results = list(by_event_sig.values())
    # Rank: full access > primary > newer published date > multi-source coverage
    results.sort(
        key=lambda x: (
            1 if x["access"] == "full" else 0,
            1 if x["is_primary"] else 0,
            x["published_on"] or "",
            x["source_count"],
        ),
        reverse=True,
    )
    return results


# ---- Real Search Provider Adapters ----

def _search_tavily(query: str, api_key: str, time_filter: str, proxy: str = "") -> dict[str, Any]:
    payload: dict[str, Any] = {
        "api_key": api_key,
        "query": query,
        "search_depth": "advanced",
        "max_results": 8,
        "include_raw_content": False,
    }
    if time_filter in ("today_event", "today_published", "last_24h"):
        payload["topic"] = "news"
        payload["days"] = 2
    elif time_filter == "last_7d":
        payload["topic"] = "news"
        payload["days"] = 7

    kwargs: dict[str, Any] = {"timeout": 18.0}
    if proxy:
        kwargs["proxy"] = proxy

    with httpx.Client(**kwargs) as client:
        resp = client.post("https://api.tavily.com/search", json=payload)
        if resp.status_code != 200:
            return {"ok": False, "code": "SEARCH_FAILED", "message": f"Tavily 检索失败（HTTP {resp.status_code}）：{resp.text[:160]}"}
        data = resp.json()
        items = []
        for r in data.get("results") or []:
            raw_body = (r.get("raw_content") or "").strip()
            items.append(
                {
                    "url": r.get("url", ""),
                    "title": r.get("title", ""),
                    "published_on": r.get("published_date"),
                    "snippet": (r.get("content") or "")[:360],
                    "content": raw_body,
                    "body_fetched": bool(raw_body and len(raw_body.split()) >= 80),
                    "publisher": _domain_publisher(r.get("url", "")),
                }
            )
        return {"ok": True, "provider": "tavily", "items": items}


def _search_brave(query: str, api_key: str, time_filter: str, proxy: str = "") -> dict[str, Any]:
    params: dict[str, Any] = {"q": query, "count": 8, "search_lang": "en"}
    if time_filter in ("today_event", "today_published", "last_24h"):
        params["freshness"] = "pd"
    elif time_filter == "last_7d":
        params["freshness"] = "pw"

    headers = {
        "Accept": "application/json",
        "X-Subscription-Token": api_key,
    }
    kwargs: dict[str, Any] = {"timeout": 18.0}
    if proxy:
        kwargs["proxy"] = proxy

    endpoint = (
        "https://api.search.brave.com/res/v1/news/search"
        if time_filter in ("today_event", "today_published", "last_24h", "last_7d")
        else "https://api.search.brave.com/res/v1/web/search"
    )
    with httpx.Client(**kwargs) as client:
        resp = client.get(endpoint, params=params, headers=headers)
        if resp.status_code != 200:
            return {"ok": False, "code": "SEARCH_FAILED", "message": f"Brave 检索失败（HTTP {resp.status_code}）：{resp.text[:160]}"}
        data = resp.json()
        raw_results = data.get("results") or (data.get("web") or {}).get("results") or []
        items = []
        for r in raw_results:
            items.append(
                {
                    "url": r.get("url", ""),
                    "title": r.get("title", ""),
                    "published_on": r.get("page_age") or r.get("age"),
                    "snippet": r.get("description", "")[:360],
                    "content": "",
                    "body_fetched": False,
                    "publisher": (r.get("meta_url") or {}).get("hostname") or _domain_publisher(r.get("url", "")),
                }
            )
        return {"ok": True, "provider": "brave", "items": items}


def _search_serper(query: str, api_key: str, time_filter: str, proxy: str = "") -> dict[str, Any]:
    is_news = time_filter in ("today_event", "today_published", "last_24h", "last_7d")
    endpoint = "https://google.serper.dev/news" if is_news else "https://google.serper.dev/search"
    payload: dict[str, Any] = {"q": query, "num": 8, "hl": "en"}
    if time_filter in ("today_event", "today_published", "last_24h"):
        payload["tbs"] = "qdr:d"
    elif time_filter == "last_7d":
        payload["tbs"] = "qdr:w"

    kwargs: dict[str, Any] = {"timeout": 18.0}
    if proxy:
        kwargs["proxy"] = proxy

    with httpx.Client(**kwargs) as client:
        resp = client.post(endpoint, headers={"X-API-KEY": api_key, "Content-Type": "application/json"}, json=payload)
        if resp.status_code != 200:
            return {"ok": False, "code": "SEARCH_FAILED", "message": f"Serper 检索失败（HTTP {resp.status_code}）：{resp.text[:160]}"}
        data = resp.json()
        raw_results = data.get("news") or data.get("organic") or []
        items = []
        for r in raw_results:
            items.append(
                {
                    "url": r.get("link", ""),
                    "title": r.get("title", ""),
                    "published_on": r.get("date"),
                    "snippet": r.get("snippet", "")[:360],
                    "content": "",
                    "body_fetched": False,
                    "publisher": r.get("source") or _domain_publisher(r.get("link", "")),
                }
            )
        return {"ok": True, "provider": "serper", "items": items}


def _search_gemini_grounding(query: str, settings: dict[str, str], time_filter: str) -> dict[str, Any]:
    """
    Real web search via Gemini Google Search Grounding.
    Strictly extracts ONLY verified URLs from `grounding_metadata.grounding_chunks` (never fabricated text URLs).
    """
    api_key = settings.get("gemini_api_key", "")
    model = settings.get("gemini_model") or "gemini-3.5-flash-lite"
    if not api_key:
        return {"ok": False, "code": "SEARCH_UNCONFIGURED", "message": "未配置 Gemini API Key。"}
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)
        time_hint = {
            "today_event": "published or updated today",
            "today_published": "published today",
            "last_24h": "from the last 24 hours",
            "last_7d": "from the past 7 days",
        }.get(time_filter, "")
        prompt = f"Find reliable English articles or primary reports about: {query}. {time_hint}. Briefly summarize the top 3 sources."
        resp = client.models.generate_content(
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(
                tools=[types.Tool(google_search=types.GoogleSearch())],
                temperature=0.1,
            ),
        )
        items: list[dict[str, Any]] = []
        seen_urls: set[str] = set()
        candidates = getattr(resp, "candidates", None) or []
        for cand in candidates:
            gm = getattr(cand, "grounding_metadata", None)
            chunks = getattr(gm, "grounding_chunks", None) or []
            supports = getattr(gm, "grounding_supports", None) or []
            snippet_by_idx: dict[int, list[str]] = {}
            for sup in supports:
                seg = getattr(sup, "segment", None)
                seg_txt = (getattr(seg, "text", None) or "").strip() if seg else ""
                for ci in (getattr(sup, "grounding_chunk_indices", None) or []):
                    if seg_txt:
                        snippet_by_idx.setdefault(int(ci), []).append(seg_txt)

            for idx, ch in enumerate(chunks):
                web = getattr(ch, "web", None)
                if not web:
                    continue
                uri = (getattr(web, "uri", None) or "").strip()
                title = (getattr(web, "title", None) or "").strip()
                if not uri or uri in seen_urls or not uri.startswith(("http://", "https://")):
                    continue
                seen_urls.add(uri)
                snip = " ".join(snippet_by_idx.get(idx, []))[:360].strip()
                items.append(
                    {
                        "url": uri,
                        "title": title or _domain_publisher(uri),
                        "published_on": None,
                        "snippet": snip,
                        "content": "",
                        "publisher": title if ("." in title and " " not in title) else _domain_publisher(uri),
                    }
                )
        return {"ok": True, "provider": "gemini_search", "items": items[:8]}
    except Exception as exc:
        return {"ok": False, "code": "SEARCH_FAILED", "message": f"Gemini 联网检索失败：{exc}"}


def search_articles(
    query: str,
    settings: dict[str, str],
    time_filter: str = "any",
    timezone_name: str = "Asia/Shanghai",
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """
    Execute a real web search using the explicitly configured search adapter.
    NEVER fabricates results when unconfigured or when the search service returns nothing.
    """
    provider = (settings.get("search_provider") or "none").strip().lower()
    proxy = (settings.get("ytdlp_proxy") or "").strip()
    window = compute_time_window(time_filter, timezone_name, now_utc=now_utc)

    if provider == "none" or not provider:
        return {
            "ok": False,
            "code": "SEARCH_UNCONFIGURED",
            "status": "unavailable",
            "window": window,
            "items": [],
            "message": "本次没有联网检索（尚未在「插件设置」配置检索服务），已保留你的问题。",
        }

    try:
        if provider == "tavily":
            key = settings.get("tavily_api_key", "")
            if not key:
                return {"ok": False, "code": "SEARCH_UNCONFIGURED", "status": "unavailable", "window": window, "items": [], "message": "未填写 Tavily API Key。"}
            raw = _search_tavily(query, key, time_filter, proxy=proxy)
        elif provider == "brave":
            key = settings.get("brave_api_key", "")
            if not key:
                return {"ok": False, "code": "SEARCH_UNCONFIGURED", "status": "unavailable", "window": window, "items": [], "message": "未填写 Brave Search API Key。"}
            raw = _search_brave(query, key, time_filter, proxy=proxy)
        elif provider == "serper":
            key = settings.get("serper_api_key", "")
            if not key:
                return {"ok": False, "code": "SEARCH_UNCONFIGURED", "status": "unavailable", "window": window, "items": [], "message": "未填写 Serper API Key。"}
            raw = _search_serper(query, key, time_filter, proxy=proxy)
        elif provider == "gemini_search":
            raw = _search_gemini_grounding(query, settings, time_filter)
        else:
            return {
                "ok": False,
                "code": "SEARCH_UNCONFIGURED",
                "status": "unavailable",
                "window": window,
                "items": [],
                "message": f"不支持的搜索服务：{provider}",
            }
    except httpx.TimeoutException:
        return {
            "ok": False,
            "code": "SEARCH_TIMEOUT",
            "status": "unavailable",
            "window": window,
            "items": [],
            "message": "联网检索超时，已保留你的问题，可重试或改选其他方式。",
        }
    except Exception as exc:
        return {
            "ok": False,
            "code": "SEARCH_FAILED",
            "status": "unavailable",
            "window": window,
            "items": [],
            "message": f"联网检索失败：{exc}",
        }

    if not raw.get("ok"):
        return {
            "ok": False,
            "code": raw.get("code", "SEARCH_FAILED"),
            "status": "unavailable",
            "window": window,
            "items": [],
            "message": raw.get("message", "联网检索失败。"),
        }

    return {
        "ok": True,
        "provider": raw.get("provider", provider),
        "window": window,
        "items": raw.get("items") or [],
    }


def test_search_connection(settings: dict[str, str]) -> dict[str, Any]:
    res = search_articles("AI developer productivity study", settings, time_filter="any")
    if res.get("ok"):
        cnt = len(res.get("items") or [])
        return {"ok": True, "message": f"检索服务（{res.get('provider')}）连接成功，返回 {cnt} 条真实候选项。"}
    return {"ok": False, "message": res.get("message", "检索连接失败")}
