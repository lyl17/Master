from __future__ import annotations

import hashlib
import re
from datetime import datetime
from typing import Any

from backend.db import storage, topics as topics_db
from backend.plugins import article_search
from backend.topics import coach


URL_RE = re.compile(r"https?://\S+", re.I)
AUDIO_VIDEO_HOST_RE = re.compile(
    r"(youtube\.com|youtu\.be|podcasts\.apple\.com|xiaoyuzhoufm\.com|\.mp3($|\?)|\.m4a($|\?)|\.wav($|\?)|rss|feed|\.xml($|\?))",
    re.I,
)
REAL_NEWS_RE = re.compile(
    r"(今天|今日|热点|新闻|最新|近期|最近|报道|研究|论文|原文|真实|检索|搜索|查一下|找一篇|找篇|today|news|latest|recent|study|research|article|report)",
    re.I,
)
TODAY_RE = re.compile(r"(今天|今日|today|热点|今日热点)", re.I)
CREATE_RE = re.compile(
    r"(写一篇|写个|创作|编一个|编个|故事|小说|虚构|对话剧本|科普一篇|write a|story about|make up)",
    re.I,
)
EASY_RE = re.compile(r"(简单一点|简单点|容易点|易懂|简明|easy|simpler|simple english)", re.I)
HARD_RE = re.compile(r"(难一点|更有挑战|地道一点|进阶|advanced|challenging|B2)", re.I)


def detect_query_intent(
    query: str,
    explicit_mode: str = "auto",
    explicit_time_filter: str = "any",
    default_level: str = "B1+",
) -> dict[str, Any]:
    q = (query or "").strip()
    valid_levels = ("A1", "A2", "B1", "B1+", "B2", "C1", "C2")
    level = default_level if default_level in valid_levels else "B1+"
    if EASY_RE.search(q) and level not in ("A1", "A2"):
        level = "B1"
    elif HARD_RE.search(q) and level not in ("C1", "C2"):
        level = "B2"

    # Detect pasted URL
    url_match = URL_RE.search(q)
    if url_match:
        found_url = url_match.group(0).rstrip(".,);")
        if AUDIO_VIDEO_HOST_RE.search(found_url):
            return {
                "resolved_mode": "media_url",
                "url": found_url,
                "time_filter": "any",
                "level": level,
                "message": "检测到音视频/播客链接，可直接使用「对比工作台 → 链接导入」提取原声切片。",
            }
        return {
            "resolved_mode": "article_url",
            "url": found_url,
            "time_filter": "any",
            "level": level,
            "message": "检测到文章链接，可预览正文后载入阅读，或直接粘贴正文。",
        }

    # Explicit user mode wins unless user explicitly asks for news/facts in create mode
    time_filter = explicit_time_filter
    if explicit_mode == "discover":
        if time_filter == "any" and TODAY_RE.search(q):
            time_filter = "today_published"
        return {
            "resolved_mode": "discover",
            "time_filter": time_filter,
            "level": level,
            "search_query": _build_search_query(q),
        }
    if explicit_mode == "create":
        return {
            "resolved_mode": "create",
            "time_filter": "any",
            "level": level,
            "search_query": q,
        }

    # Auto intent detection (F11 fix: real news/fact/research requests ALWAYS take priority over "write" phrasing!)
    wants_news = bool(REAL_NEWS_RE.search(q))
    wants_create = bool(CREATE_RE.search(q))
    if wants_news:
        if time_filter == "any":
            if re.search(r"(今天发生|今日发生|今天发生了什么)", q):
                time_filter = "today_event"
            elif re.search(r"(今天|今日|today|热点|今日热点)", q, re.I):
                time_filter = "today_published"
            elif re.search(r"(24小时|24h|昨天到今天)", q, re.I):
                time_filter = "last_24h"
            elif re.search(r"(这周|本周|近一周|最近几天|past week)", q, re.I):
                time_filter = "last_7d"
        return {
            "resolved_mode": "discover",
            "time_filter": time_filter,
            "level": level,
            "search_query": _build_search_query(q),
        }

    if wants_create:
        return {
            "resolved_mode": "create",
            "time_filter": "any",
            "level": level,
            "search_query": q,
        }

    # Long English pasted directly (>= 35 English words, mostly ASCII)
    en_words = coach.count_english_words(q)
    cjk_chars = len(re.findall(r"[\u4e00-\u9fff]", q))
    if en_words >= 35 and cjk_chars < 10:
        return {
            "resolved_mode": "supplied",
            "time_filter": "any",
            "level": level,
            "search_query": q,
        }

    # Ambiguous short topic (e.g., "想读点滑雪的"): offer lightweight choose_mode!
    if len(q) <= 28 and not wants_create and not wants_news:
        return {
            "resolved_mode": "choose_mode",
            "time_filter": time_filter,
            "level": level,
            "search_query": _build_search_query(q),
            "suggestions": [
                {"mode": "discover", "label": "找真实英文文章 / 报道", "desc": "联网检索真实来源与出处，支持生成适读版"},
                {"mode": "create", "label": "按这个兴趣直接写一篇", "desc": "立即生成 250–350 词美式英语短文（标明 AI 创作）"},
            ],
        }

    return {
        "resolved_mode": "create",
        "time_filter": "any",
        "level": level,
        "search_query": q,
    }


def _build_search_query(user_query: str) -> str:
    """Keep ONLY minimal topic keywords for external search — never send user history or personal notes."""
    q = (user_query or "").strip()
    # Strip boilerplate Chinese filler phrases
    noise = [
        "帮我找一篇", "帮我找篇", "找一篇", "找篇", "英语简单一点", "英语简单点",
        "写简单点", "简单一点", "给我挑一个值得聊的", "有什么值得聊的", "有什么热点",
        "我想读原报道", "我想读", "帮我搜一下", "搜一下", "查一下",
    ]
    cleaned = q
    for n in noise:
        cleaned = cleaned.replace(n, " ")
    cleaned = re.sub(r"[，。？！、,.?!]+", " ", cleaned)
    cleaned = " ".join(cleaned.split()).strip()
    if not cleaned or cleaned in ("今天", "今日", "热点", "新闻"):
        return "technology science culture top stories today"
    return cleaned[:120]


def discover_articles(
    *,
    query: str,
    mode: str = "auto",
    time_filter: str = "any",
    tz_name: str = "Asia/Shanghai",
    level: str = "B1+",
    min_minutes: int | None = None,
    max_minutes: int | None = None,
    exclude_ids: list[str] | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """
    Unified natural-language reading intake:
    - Classifies intent.
    - When `discover`, calls the real configured search adapter, filters by timezone window,
      deduplicates reprints, optionally fetches article body for top candidates, and caches candidates
      WITHOUT creating a TopicUnit until the user explicitly chooses one.
    """
    prefs = topics_db.get_topic_preferences()
    intent = detect_query_intent(
        query,
        explicit_mode=mode,
        explicit_time_filter=time_filter,
        default_level=level or prefs.get("default_level", "B1+"),
    )
    resolved = intent["resolved_mode"]
    window = article_search.compute_time_window(intent["time_filter"], tz_name, now_utc=now_utc)

    if resolved in ("create", "supplied", "choose_mode", "media_url", "article_url"):
        return {
            "resolved_mode": resolved,
            "window": window,
            "level": intent["level"],
            "status": "choose_mode" if resolved == "choose_mode" else "ready",
            "candidates": [],
            "message": intent.get("message", ""),
            "suggestions": intent.get("suggestions", []),
            "detected_url": intent.get("url"),
        }

    settings = storage.get_all_settings()
    if not storage.is_search_ready(settings):
        return {
            "resolved_mode": "discover",
            "window": window,
            "level": intent["level"],
            "status": "unavailable",
            "candidates": [],
            "message": "本次没有联网检索（尚未在「插件设置」启用搜索服务），已保留你的问题。可先配置搜索、粘贴原文或改选创作。",
            "search_ready": False,
        }

    # R06 fix: require explicit external consent before sending query keywords to search service
    from backend.topics.service import has_external_consent

    if not has_external_consent(settings, "search"):
        return {
            "resolved_mode": "discover",
            "window": window,
            "level": intent["level"],
            "status": "unavailable",
            "consent_required": True,
            "consent_scope": "search",
            "search_query_preview": intent["search_query"],
            "candidates": [],
            "message": f"首次联网检索前需要你的授权。将仅向 {settings.get('search_provider')} 发送精简关键词「{intent['search_query']}」，不会发送个人录音或学习记录。",
        }

    search_q = intent["search_query"]
    query_hash = hashlib.sha256(
        f"{search_q.lower()}|{window['filter']}|{window['timezone']}|{window['local_day']}".encode("utf-8")
    ).hexdigest()[:16]

    # Check same-day query cache first
    cached_list = topics_db.get_cached_discovery_list(query_hash, window["local_day"])
    excl = set(exclude_ids or [])

    if cached_list:
        filtered = [c for c in cached_list if c["candidate_id"] not in excl]
        return {
            "resolved_mode": "discover",
            "window": window,
            "level": intent["level"],
            "status": "ready" if filtered else "empty",
            "candidates": filtered[:3],
            "total_candidates": len(filtered),
            "cached": True,
            "message": "" if filtered else "当前条件下没有更多未看过的候选文章，可放宽时间范围或换个关键词。",
        }

    res = article_search.search_articles(
        search_q,
        settings=settings,
        time_filter=window["filter"],
        timezone_name=window["timezone"],
        now_utc=now_utc,
    )
    if not res.get("ok"):
        return {
            "resolved_mode": "discover",
            "window": window,
            "level": intent["level"],
            "status": "unavailable",
            "candidates": [],
            "message": res.get("message", "本次没有联网检索，已保留你的问题。"),
        }

    raw_items = res.get("items") or []
    proxy = (settings.get("ytdlp_proxy") or "").strip()

    # R08 fix: always attempt real public body fetch for top 4 candidates lacking fetched body;
    # NEVER treat search description snippets as full fetched body!
    enriched_raw: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_items[:6]):
        copy_item = dict(item)
        if idx < 4 and (not copy_item.get("body_fetched") or not copy_item.get("published_on")):
            fetched = article_search.fetch_public_article(copy_item.get("url", ""), proxy=proxy)
            if fetched.get("ok"):
                copy_item["access"] = fetched["access"]
                copy_item["body_fetched"] = bool(fetched.get("body_fetched"))
                if fetched.get("text"):
                    copy_item["content"] = fetched["text"]
                if fetched.get("snippet") and not copy_item.get("snippet"):
                    copy_item["snippet"] = fetched["snippet"]
                if fetched.get("published_on") and not copy_item.get("published_on"):
                    copy_item["published_on"] = fetched["published_on"]
                if fetched.get("publisher"):
                    copy_item["publisher"] = fetched["publisher"]
                if fetched.get("title") and ("." in (copy_item.get("title") or "") and " " not in (copy_item.get("title") or "")):
                    copy_item["title"] = fetched["title"]
                if fetched.get("final_url"):
                    copy_item["url"] = fetched["final_url"]
        enriched_raw.append(copy_item)

    deduped = article_search.filter_and_dedupe_candidates(
        enriched_raw,
        window=window,
        muted_topics=prefs.get("muted_topics") or [],
    )

    if not deduped:
        empty_msg = (
            "今天暂时没有找到符合条件的报道。可以扩到近一周、换个领域，或主动选择按这个话题创作一篇。"
            if window["filter"] in ("today_event", "today_published")
            else "暂时没有找到符合条件的真实来源，可换个关键词、粘贴原文或主动选择创作。"
        )
        return {
            "resolved_mode": "discover",
            "window": window,
            "level": intent["level"],
            "status": "empty",
            "candidates": [],
            "message": empty_msg,
        }

    # F14 fix: scope candidate_id to (query_hash, local_day, canonical_url) so batches never clobber each other
    for c in deduped:
        scoped_cid = hashlib.sha256(
            f"{query_hash}|{window['local_day']}|{c.get('canonical_url', c['url'])}".encode("utf-8")
        ).hexdigest()[:12]
        c["candidate_id"] = f"cand_{scoped_cid}"
        c["query_hash"] = query_hash
        c["expires_day"] = window["local_day"]
        wc = coach.count_english_words(c.get("content") or c.get("snippet") or "")
        c["word_count"] = wc
        c["est_minutes"] = coach.estimate_reading_minutes(max(180, wc), intent["level"])
        c["recommended_level"] = intent["level"]
        c["query"] = query
        if not c.get("why_zh"):
            if c["access"] == "full":
                c["why_zh"] = f"来自 {c['publisher']} 的公开英文报道，可按 {intent['level']} 适读并保留出处。"
            else:
                c["why_zh"] = f"来自 {c['publisher']}（当前仅拿到摘要，可直接打开原文阅读）。"

    # When caller specifies a target reading duration window, prefer articles whose length fits or supports it
    if min_minutes is not None or max_minutes is not None:
        lo_m = max(1, int(min_minutes or max_minutes or 3))
        hi_m = max(lo_m, int(max_minutes or max(lo_m + 1, 6)))
        deduped.sort(
            key=lambda x: (
                1 if x["access"] == "full" else 0,
                2 if lo_m <= x["est_minutes"] <= hi_m else (1 if x["est_minutes"] >= lo_m else 0),
                x["published_on"] or "",
            ),
            reverse=True,
        )

    conn = storage.get_conn()
    try:
        topics_db.save_discovery_candidates(conn, query_hash, window["local_day"], deduped[:8])
        conn.commit()
    finally:
        conn.close()

    visible = [c for c in deduped if c["candidate_id"] not in excl][:3]
    return {
        "resolved_mode": "discover",
        "window": window,
        "level": intent["level"],
        "status": "ready" if visible else "empty",
        "candidates": visible,
        "total_candidates": len(deduped),
        "cached": False,
        "message": "",
    }


def make_topic_slug(text: str) -> str:
    tokens = re.findall(r"[a-zA-Z0-9]+", (text or "").lower())
    if tokens:
        return "_".join(tokens[:4])[:40]
    digest = hashlib.md5((text or "topic").encode("utf-8")).hexdigest()[:8]
    return f"topic_{digest}"
