from __future__ import annotations

import hashlib
import html as html_lib
import re
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from backend.db import storage, topics as topics_db
from backend.plugins import article_search
from backend.topics import coach, daily_catalog, scheduler


# Verified public English RSS feeds (zero extra API keys, updates daily!)
# Tailored for adult value-investing, business/macro, and tech strategy reading.
DAILY_FEED_SOURCES: list[dict[str, Any]] = [
    {
        "id": "awocs",
        "publisher": "A Wealth of Common Sense",
        "category": "investing",
        "category_zh": "价值投资",
        "url": "https://awealthofcommonsense.com/feed/",
        "why_zh": "Ben Carlson 的价值投资与行为金融专栏，美语平实清晰，适合积累商业与投资表达。",
    },
    {
        "id": "fs_blog",
        "publisher": "Farnam Street",
        "category": "investing",
        "category_zh": "价值投资",
        "url": "https://fs.blog/feed/",
        "why_zh": "聚焦巴菲特/芒格式思维模型、商业护城河与长期决策，含完整深度长文。",
    },
    {
        "id": "abnormal_returns",
        "publisher": "Abnormal Returns",
        "category": "investing",
        "category_zh": "价值投资",
        "url": "https://abnormalreturns.com/feed/",
        "why_zh": "机构投资与价值投资每日精选评论，紧跟真实市场议题。",
    },
    {
        "id": "npr_business",
        "publisher": "NPR Business",
        "category": "business",
        "category_zh": "商业宏观",
        "url": "https://feeds.npr.org/1006/rss.xml",
        "why_zh": "地道现代美语商业报道，叙述自然、信息密度高。",
    },
    {
        "id": "npr_economy",
        "publisher": "NPR Economy",
        "category": "business",
        "category_zh": "商业宏观",
        "url": "https://feeds.npr.org/1017/rss.xml",
        "why_zh": "宏观经济、消费与通胀真实美语报道，适合练观点讲述。",
    },
    {
        "id": "bbc_business",
        "publisher": "BBC Business",
        "category": "business",
        "category_zh": "商业宏观",
        "url": "https://feeds.bbci.co.uk/news/business/rss.xml",
        "why_zh": "全球商业与公司财报快讯，结构清晰易读。",
    },
    {
        "id": "stratechery",
        "publisher": "Stratechery",
        "category": "tech",
        "category_zh": "科技战略",
        "url": "https://stratechery.com/feed/",
        "why_zh": "Ben Thompson 科技商业模式与护城河分析，投资视角极强。",
    },
    {
        "id": "npr_tech",
        "publisher": "NPR Technology",
        "category": "tech",
        "category_zh": "科技战略",
        "url": "https://feeds.npr.org/1019/rss.xml",
        "why_zh": "AI 与科技公司最新动态，地道现代美语。",
    },
    {
        "id": "paul_graham",
        "publisher": "Paul Graham Essays",
        "category": "tech",
        "category_zh": "科技战略",
        "url": "http://www.aaronsw.com/2002/feeds/pgessays.rss",
        "why_zh": "硅谷经典商业与创业思考随笔，句式简洁有力。",
    },
]

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _strip_html(raw: str) -> str:
    if not raw:
        return ""
    # Preserve paragraph breaks before stripping tags
    text = re.sub(r"</(?:p|div|br|li|h[1-6]|blockquote)\s*>", "\n\n", raw, flags=re.I)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = _HTML_TAG_RE.sub(" ", text)
    text = html_lib.unescape(text)
    paras = []
    for p in re.split(r"\n{2,}", text):
        cleaned = _WS_RE.sub(" ", p).strip()
        if len(cleaned) >= 20:
            paras.append(cleaned)
    return "\n\n".join(paras).strip()


def _parse_rss_date(raw_date: str | None, tz_name: str) -> str | None:
    if not raw_date:
        return None
    s = raw_date.strip()
    try:
        dt = parsedate_to_datetime(s)
        if dt is not None:
            iso = dt.isoformat()
            d, _ = article_search.parse_item_local_date(iso, tz_name)
            return d
    except Exception:
        pass
    d, _ = article_search.parse_item_local_date(s, tz_name)
    return d


def _fetch_one_feed(source: dict[str, Any], tz_name: str, proxy: str = "") -> list[dict[str, Any]]:
    kwargs: dict[str, Any] = {
        "timeout": 5.5,
        "follow_redirects": True,
        "headers": {"User-Agent": article_search.USER_AGENT},
    }
    if proxy:
        kwargs["proxy"] = proxy
    try:
        with httpx.Client(**kwargs) as client:
            resp = client.get(source["url"])
            if resp.status_code != 200 or not resp.text:
                return []
            xml_text = resp.text
    except Exception:
        return []

    try:
        root = ET.fromstring(xml_text)
    except Exception:
        return []

    items_out: list[dict[str, Any]] = []
    # Support both RSS <item> and Atom <entry>
    nodes = root.findall(".//item")
    if not nodes:
        nodes = root.findall(".//{http://www.w3.org/2005/Atom}entry")

    for node in nodes[:12]:
        def _child_text(*tags: str) -> str:
            for t in tags:
                el = node.find(t)
                if el is not None and (el.text or "").strip():
                    return (el.text or "").strip()
            return ""

        title = html_lib.unescape(_child_text("title", "{http://www.w3.org/2005/Atom}title")).strip()
        link = _child_text("link", "{http://www.w3.org/2005/Atom}link")
        if not link:
            el_link = node.find("{http://www.w3.org/2005/Atom}link")
            if el_link is not None:
                link = (el_link.attrib.get("href") or "").strip()
        if not title or not link or not link.startswith(("http://", "https://")):
            continue
        # Skip podcast-only/video-only links
        if any(ext in link.lower() for ext in (".mp3", ".m4a", "/video/", "youtube.com")):
            continue

        pub_raw = _child_text(
            "pubDate",
            "published",
            "updated",
            "{http://purl.org/dc/elements/1.1/}date",
            "{http://www.w3.org/2005/Atom}published",
            "{http://www.w3.org/2005/Atom}updated",
        )
        pub_day = _parse_rss_date(pub_raw, tz_name)

        content_encoded = _child_text(
            "{http://purl.org/rss/1.0/modules/content/}encoded",
            "{http://www.w3.org/2005/Atom}content",
        )
        desc_raw = _child_text(
            "description",
            "{http://www.w3.org/2005/Atom}summary",
        )

        full_text = _strip_html(content_encoded)
        desc_text = _strip_html(desc_raw)
        wc_full = coach.count_english_words(full_text)
        wc_desc = coach.count_english_words(desc_text)

        # If RSS gave >= 120 words of real body text, treat as full directly!
        # Otherwise mark lazy_fetch=True so clicking "读这篇" fetches the full public article on-demand.
        if wc_full >= 120:
            body_text = full_text[:18000]
            access = "full"
            lazy_fetch = False
            word_count = wc_full
        elif wc_desc >= 120:
            body_text = desc_text[:18000]
            access = "full"
            lazy_fetch = False
            word_count = wc_desc
        else:
            body_text = ""
            access = "full"  # Public article fetched lazily on user selection
            lazy_fetch = True
            # Typical news/essay estimate when RSS only includes headline+summary
            word_count = 450 if source["category"] == "business" else 680

        snippet = (desc_text or full_text or title)[:240].strip()
        canon = article_search.canonicalize_url(link)
        items_out.append(
            {
                "feed_id": source["id"],
                "publisher": source["publisher"],
                "category": source["category"],
                "category_zh": source["category_zh"],
                "url": link,
                "canonical_url": canon,
                "title": title,
                "published_on": pub_day,
                "event_on": None,
                "date_note": f"发布于 {pub_day}" if pub_day else "近期真实文章",
                "access": access,
                "lazy_fetch": lazy_fetch,
                "content": body_text,
                "snippet": snippet,
                "word_count": word_count,
                "why_zh": source["why_zh"],
                "source_type": "real_feed",
            }
        )
    return items_out


def get_daily_picks(
    *,
    category: str = "all",
    level: str = "B1+",
    min_minutes: int = 3,
    max_minutes: int = 6,
    exclude_ids: list[str] | None = None,
    refresh: bool = False,
    tz_name: str = "Asia/Shanghai",
    limit: int = 6,
) -> dict[str, Any]:
    """
    Returns today's real, daily-updating English article recommendations filtered & ranked
    by category (investing/business/tech/all), CEFR level (A1–C2), and reading time range.
    Cached per (category, local_day) in SQLite `discovery_candidates` so repeat loads are instant
    and automatically refresh whenever the date changes.
    """
    cat = category if category in ("all", "investing", "business", "tech") else "all"
    local_day = scheduler.local_day_for_tz(tz_name)
    query_hash = f"daily_picks_{cat}"
    excl = set(exclude_ids or [])

    min_m = max(1, min(20, int(min_minutes or 3)))
    max_m = max(min_m, min(25, int(max_minutes or max(min_m + 1, 5))))

    cached_items = [] if refresh else topics_db.get_cached_discovery_list(query_hash, local_day)

    if not cached_items:
        settings = storage.get_all_settings()
        proxy = (settings.get("ytdlp_proxy") or "").strip()
        sources = (
            DAILY_FEED_SOURCES
            if cat == "all"
            else [s for s in DAILY_FEED_SOURCES if s["category"] == cat]
        )

        fetched_all: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=min(6, max(1, len(sources)))) as pool:
            futs = [pool.submit(_fetch_one_feed, s, tz_name, proxy) for s in sources]
            for fut in as_completed(futs):
                try:
                    fetched_all.extend(fut.result() or [])
                except Exception:
                    continue

        # Deduplicate by canonical URL and assign date-scoped candidate_id
        seen_urls: set[str] = set()
        deduped: list[dict[str, Any]] = []
        for item in fetched_all:
            canon = item["canonical_url"]
            if canon in seen_urls:
                continue
            seen_urls.add(canon)
            cid = f"cand_{hashlib.sha256(f'{query_hash}|{local_day}|{canon}'.encode('utf-8')).hexdigest()[:12]}"
            item["candidate_id"] = cid
            item["query_hash"] = query_hash
            item["expires_day"] = local_day
            deduped.append(item)

        if deduped:
            conn = storage.get_conn()
            try:
                topics_db.save_discovery_candidates(conn, query_hash, local_day, deduped[:45])
                conn.commit()
            finally:
                conn.close()
            cached_items = deduped[:45]

    # Graceful offline fallback if network unavailable (keeps UI working 100% offline/in tests!)
    if not cached_items:
        fallback_items = []
        for art in daily_catalog.list_curated_articles():
            wc = coach.count_english_words(art["text"])
            est = coach.estimate_reading_minutes(wc, level)
            fallback_items.append(
                {
                    "candidate_id": f"curated:{art['article_id']}",
                    "curated_article_id": art["article_id"],
                    "publisher": art["source_label"],
                    "category": art.get("category", "investing"),
                    "category_zh": "精选直读",
                    "url": "",
                    "title": art["title_en"],
                    "title_zh": art["title_zh"],
                    "published_on": None,
                    "date_note": "离线内置短文",
                    "access": "full",
                    "snippet": art["text"][:220],
                    "word_count": wc,
                    "est_minutes": est,
                    "target_level": art.get("level") or "B1+",
                    "why_zh": "当前处于离线或网络受限状态，已展示内置精选短文。",
                    "source_type": "curated_fallback",
                }
            )
        return {
            "local_day": local_day,
            "category": cat,
            "level": level,
            "min_minutes": min_m,
            "max_minutes": max_m,
            "offline_fallback": True,
            "total_pool": len(fallback_items),
            "items": fallback_items,
        }

    # Score & diversify by date seed, duration fit, freshness, and investing priority
    target_mid = (min_m + max_m) / 2.0
    scored: list[tuple[float, dict[str, Any]]] = []
    for raw in cached_items:
        cid = raw.get("candidate_id", "")
        if cid in excl:
            continue
        wc = int(raw.get("word_count") or 0)
        if wc <= 0:
            wc = coach.count_english_words(raw.get("content") or raw.get("snippet") or "") or 450
        est_m = coach.estimate_reading_minutes(wc, level)
        # Duration fit bonus: real articles whose natural length is inside or can supply [min_m, max_m]
        if min_m <= est_m <= max_m:
            dur_score = 3.0
        elif est_m >= min_m:
            # Longer real articles can easily be adapted to [min_m, max_m] without losing substance!
            dur_score = max(1.0, 2.5 - abs(est_m - max_m) * 0.15)
        else:
            dur_score = max(0.0, 1.5 - (min_m - est_m) * 0.5)

        cat_bonus = 0.8 if (cat == "all" and raw.get("category") == "investing") else 0.0
        full_bonus = 0.6 if not raw.get("lazy_fetch") else 0.0
        # P1-06: gently deprioritize pure link-roundup posts (e.g. "Friday links", "Weekend reading")
        t_low = str(raw.get("title") or "").lower()
        roundup_penalty = -1.2 if any(k in t_low for k in ("links", "roundup", "weekend reading", "reading list", "digest")) else 0.0
        # Deterministic daily jitter so each day rotates fresh picks from the pool
        day_hash = int(hashlib.sha256(f"{local_day}|{cid}".encode("utf-8")).hexdigest()[:6], 16) / 16777215.0
        fresh_score = 1.0 if (raw.get("published_on") or "") >= local_day[:7] else 0.3
        total_score = dur_score + cat_bonus + full_bonus + fresh_score + roundup_penalty + (day_hash * 0.45) - (abs(est_m - target_mid) * 0.05)

        out_item = {
            "candidate_id": cid,
            "publisher": raw.get("publisher", ""),
            "category": raw.get("category", "business"),
            "category_zh": raw.get("category_zh", "商业宏观"),
            "url": raw.get("url", ""),
            "title": raw.get("title", ""),
            "published_on": raw.get("published_on"),
            "date_note": raw.get("date_note") or (f"发布于 {raw['published_on']}" if raw.get("published_on") else "近期真实文章"),
            "access": "snippet_only" if raw.get("lazy_fetch") else raw.get("access", "full"),
            "needs_fetch": bool(raw.get("lazy_fetch")),
            "snippet": (raw.get("snippet") or "")[:220],
            "word_count": wc,
            "est_minutes": est_m,
            "target_level": level,
            "why_zh": raw.get("why_zh", ""),
            "source_type": "real_feed",
        }
        scored.append((total_score, out_item))

    scored.sort(key=lambda pair: pair[0], reverse=True)

    # Diversify publishers so the user gets variety across sources (max 2 per publisher in one batch)
    picked: list[dict[str, Any]] = []
    pub_counts: dict[str, int] = {}
    for _, item in scored:
        pub = item["publisher"]
        if pub_counts.get(pub, 0) >= 2:
            continue
        pub_counts[pub] = pub_counts.get(pub, 0) + 1
        picked.append(item)
        if len(picked) >= limit:
            break

    # If exclude_ids exhausted the pool, wrap cleanly by letting caller reset exclude_ids
    return {
        "local_day": local_day,
        "category": cat,
        "level": level,
        "min_minutes": min_m,
        "max_minutes": max_m,
        "offline_fallback": False,
        "total_pool": len(cached_items),
        "remaining_in_pool": max(0, len(scored) - len(picked)),
        "items": picked,
    }
