from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import numpy as np
import parselmouth

from backend.core.ipa_dict import word_to_ipa
from backend.core.prosody_analyzer import FUNCTION_WORDS, extract_word_prosody_features
from backend.plugins import llm_client

_STOP_FINAL = {"t", "d", "p", "b", "k", "g"}
_VOWEL_INITIAL_CHARS = set("aeiou")
_VOWEL_IPA_CHARS = set("iɪeɛæɑɒɔʊuʌəɜɚɝo")
_STRONG_PUNCT = re.compile(r"[,.;:?!—–]+$")
_SILENT_LETTER_WORDS: dict[str, tuple[int, int, str]] = {
    "know": (0, 1, "词首 kn- 的 k 不发音"),
    "knew": (0, 1, "词首 kn- 的 k 不发音"),
    "known": (0, 1, "词首 kn- 的 k 不发音"),
    "knowledge": (0, 1, "词首 kn- 的 k 不发音"),
    "write": (0, 1, "词首 wr- 的 w 不发音"),
    "written": (0, 1, "词首 wr- 的 w 不发音"),
    "wrong": (0, 1, "词首 wr- 的 w 不发音"),
    "could": (3, 4, "could 里的 l 不发音"),
    "should": (4, 5, "should 里的 l 不发音"),
    "would": (3, 4, "would 里的 l 不发音"),
    "couldn't": (3, 4, "couldn't 里的 l 不发音"),
    "shouldn't": (4, 5, "shouldn't 里的 l 不发音"),
    "wouldn't": (3, 4, "wouldn't 里的 l 不发音"),
    "hour": (0, 1, "hour 词首 h 不发音"),
    "hours": (0, 1, "hours 词首 h 不发音"),
    "honest": (0, 1, "honest 词首 h 不发音"),
    "doubt": (3, 4, "doubt 里的 b 不发音"),
    "subtle": (2, 3, "subtle 里的 b 不发音"),
    "listen": (3, 4, "listen 里的 t 不发音"),
    "often": (2, 3, "often 里的 t 常不发音"),
    "castle": (3, 4, "castle 里的 t 不发音"),
    "muscle": (3, 4, "muscle 里的 c 不发音"),
    "wednesday": (2, 3, "Wednesday 第一个 d 不发音"),
    "island": (2, 3, "island 里的 s 不发音"),
    "answer": (3, 4, "answer 里的 w 不发音"),
    "talk": (2, 3, "talk 里的 l 不发音"),
    "walk": (2, 3, "walk 里的 l 不发音"),
    "half": (2, 3, "half 里的 l 不发音"),
    "calm": (2, 3, "calm 里的 l 不发音"),
}
_WEAK_H_WORDS = {"have", "has", "had", "he", "him", "his", "her", "here"}


def _detect_word_letter_marks(
    word: str,
    ipa: str | None,
    link_after: dict[str, str] | None,
    prev_word: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """
    Generate teacher-style letter-level red-pen marks for a single word:
      - lp  (strikethrough): unreleased plosive (失去爆破)
      - ft  (wavy underline): Flap T (美音闪音 /t̬/)
      - sil (faded grey): silent letter or weak-h drop
    """
    marks: list[dict[str, Any]] = []
    if not word:
        return marks
    low = word.lower()
    base_low = re.sub(r"[^a-z']+", "", low)
    clean_ipa = (ipa or "").replace("/", "")

    def _overlaps(s: int, e: int) -> bool:
        return any(not (e <= m["start"] or s >= m["end"]) for m in marks)

    # 1. Known silent letters (e.g. know, hours, doubt, could, listen)
    if base_low in _SILENT_LETTER_WORDS:
        s, e, tip = _SILENT_LETTER_WORDS[base_low]
        if e <= len(word):
            marks.append({"start": s, "end": e, "kind": "sil", "tip": tip})

    # 2. Weak-h drop after a consonant-ending word with small gap (e.g. "what have", "is he", "been here")
    if (
        low in _WEAK_H_WORDS
        and low.startswith("h")
        and prev_word is not None
        and (prev_word.get("gap_after_ms") is None or prev_word["gap_after_ms"] <= 140.0)
        and not prev_word.get("punct")
    ):
        prev_ipa = re.sub(r"[ˈˌː/]", "", prev_word.get("ipa") or "")
        if prev_ipa and prev_ipa[-1] not in _VOWEL_IPA_CHARS:
            if not _overlaps(0, 1):
                marks.append({"start": 0, "end": 1, "kind": "sil", "tip": f"弱读 h 消失：{prev_word['word']}‿{word} 连读时 h 常不发音"})

    # 3. Cross-word boundary Flap T or Unreleased Stop on word-final letter
    if link_after:
        kind = link_after.get("kind")
        if kind == "flap_t" and low[-1] in ("t", "d"):
            s, e = len(word) - 1, len(word)
            if not _overlaps(s, e):
                marks.append({"start": s, "end": e, "kind": "ft", "tip": link_after.get("label", "Flap T 闪音")})
        elif kind == "stop_unreleased" and low[-1] in _STOP_FINAL:
            s, e = len(word) - 1, len(word)
            if not _overlaps(s, e):
                marks.append({"start": s, "end": e, "kind": "lp", "tip": link_after.get("label", "失去爆破：摆好口型不放气")})

    # 4. Word-internal Flap T: vowel + (t|tt) + unstressed vowel (e.g. getting, water, better, little, later, matter, pretty, city)
    # Guard: never mark if primary stress ˈ falls directly before this t (e.g. particular /pərˈtɪk/)
    if "t" in low[1:-1]:
        for m in re.finditer(r"(?<=[aeiouy])(tt|t)(?=[aeiouy])", low):
            s, e = m.start(), m.end()
            if _overlaps(s, e):
                continue
            # Skip if IPA shows primary stress right on this t (ˈt)
            if "ˈt" in clean_ipa and clean_ipa.index("ˈt") > 0:
                continue
            # Skip -tion / -tial / -ture where t is /ʃ/ or /tʃ/
            after_chunk = low[e:]
            if after_chunk.startswith(("ion", "ial", "ian", "ious", "ure")):
                continue
            # Verify the following vowel is not clearly stressed (common unstressed endings: -ing, -er, -ed, -y, -le, -al, -en)
            if re.match(r"^(ing|er|ers|ed|y|ie|ies|le|al|ic|ish|or|ar|en|el|on|es|a|o)\b", after_chunk):
                marks.append({"start": s, "end": e, "kind": "ft", "tip": f"词内 Flap T：{word} 里的 {word[s:e]} 舌尖轻弹一下近似轻 d"})
                break

    # 5. Word-internal unreleased stop before another consonant (e.g. countless, football, output, laptop, doctor, actually)
    for m in re.finditer(r"(?<=[aeiouynlr])([tdpkbg])(?=[bcdfghjklmnpqrstvwxz])", low):
        s, e = m.start(), m.end()
        if _overlaps(s, e):
            continue
        ch = m.group(1)
        nxt = low[e]
        # Skip digraphs/blends: th, tr, dr, pr, br, kr, gr, pl, bl, cl, gl, ph, gh, ck, ch, sh, ng
        if (ch + nxt) in ("th", "tr", "dr", "pr", "br", "kr", "gr", "pl", "bl", "cl", "gl", "ph", "gh", "ck", "ch", "dg", "ts", "ds"):
            continue
        if nxt == ch:  # doubled letter like tt, dd, pp
            continue
        if s == 0:
            continue
        marks.append({"start": s, "end": e, "kind": "lp", "tip": f"词内失去爆破：{word} 里的 {word[s:e]} 舌位/唇位到位即停，不送气"})
        break

    marks.sort(key=lambda x: x["start"])
    return marks


def _build_personal_alerts(words_out: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Scan ONLY the words actually present in this clip and build targeted self-check cards:
    - ⭐ User's top 3 recurring personal traps (R-coloring, /z/ vs /dz/, Light/Dark L)
    - High-value General American vowel & consonant traps (including /ɪr/ -> tense /iːr/, w, th, v, /s/+stop, nasal plosion)
    """
    seen_by_cat: dict[str, dict[str, dict[str, Any]]] = {}

    def _add(cat: str, w: dict[str, Any]) -> None:
        nw = _norm(w["word"])
        if not nw:
            return
        bucket = seen_by_cat.setdefault(cat, {})
        if nw not in bucket:
            bucket[nw] = {
                "word": w["word"],
                "word_idx": w["idx"],
                "start_sec": w["start_sec"],
                "end_sec": w["end_sec"],
                "ipa": w.get("ipa") or "",
            }

    for w in words_out:
        nw = _norm(w["word"])
        ipa = (w.get("ipa") or "").replace("/", "")
        if not nw or not ipa:
            continue
        clean = re.sub(r"[ˈˌ]", "", ipa)

        # ⭐ 1. R-colored vowels (including weak /ər/ like for, particular, hours, working, toward)
        if re.search(r"(?:ər|ɜːr|ɑːr|ɔːr|ɪr|ɛr|ʊr|aʊər|aɪər)", clean):
            _add("r_coloring", w)

        # ⭐ 2. /z/ vs /dz/ (flag true /z/ words, and track /dz/ exceptions separately!)
        if "dz" in clean:
            _add("dz_valid", w)
        elif "z" in clean and "dʒ" not in clean.replace("dʒ", ""):
            # True /z/ sound (not just part of /dʒ/)
            if re.search(r"z", clean.replace("dʒ", "")):
                _add("z_not_dz", w)

        # ⭐ 3. Light L (before vowel) vs Dark L (after vowel / coda)
        if "l" in clean:
            if re.search(r"l(?=[iɪeɛæɑɔoʊuʌə])", clean):
                _add("light_l", w)
            if re.search(r"l(?![iɪeɛæɑɔoʊuʌə])", clean):
                _add("dark_l", w)

        # ⭐ 4. Diphthong /aɪ/ (user's personal focus: open /a/ -> glide /ɪ/, avoid flat Chinese "爱")
        if "aɪ" in clean:
            _add("ai_diphthong", w)

        # 5. Other diphthongs /eɪ/ /oʊ/ /aʊ/ glide movement
        if any(d in clean for d in ("eɪ", "oʊ", "aʊ")) and nw not in ("so", "no", "go", "how", "now", "out"):
            _add("diphthongs_glide", w)

        # 6. American /ɪr/ -> tense /iːr/ (here, near, clear, year, weird, period, experience, serious)
        if "ɪr" in clean or re.search(r"iː?r", clean):
            if "ɪr" in clean or nw in ("here", "near", "clear", "year", "years", "weird", "fear", "hear", "dear", "career", "experience", "period", "serious", "real", "really"):
                _add("ir_tense", w)

        # 7. Open-mouth /æ/ vs narrow /ɛ/ (happening, maddening, landing, matter, bad, man)
        if "æ" in clean and nw not in ("and", "at", "as", "an", "am", "that", "have", "has", "had", "can"):
            _add("ae_open", w)

        # 8. Lax short /ɪ/ vs tense /iː/
        if "ɪ" in clean and "aɪ" not in clean and "eɪ" not in clean and "ɔɪ" not in clean and nw not in ("in", "is", "it", "if", "it's"):
            _add("short_i_lax", w)

        # 9. Lax short /ʊ/ vs long /uː/ (good, could, would, should, look, book, full, put)
        if "ʊ" in clean and "aʊ" not in clean and "oʊ" not in clean:
            _add("short_u_lax", w)

        # 10. Velar nasal /ŋ/ vs /n/ (getting, working, finding, landing, something, everything)
        if "ŋ" in clean:
            _add("ng_velar", w)

        # 11. w / wh lip rounding
        if clean.startswith("w") and nw not in ("was", "with", "we"):
            _add("w_round", w)

        # 12. th (/θ/ /ð/) tongue tip between teeth
        if ("θ" in clean or "ð" in clean) and nw not in ("the", "that", "this", "they", "them"):
            _add("th_tongue", w)

        # 13. v upper teeth on lower lip
        if "v" in clean and nw not in ("of",):
            _add("v_bite", w)

        # 14. Unaspirated stop after /s/ (spent, stand, speak, school, struggling, start, stop)
        if re.search(r"^s[ptk]", clean):
            _add("s_unaspirated", w)

        # 15. Nasal plosion /t.ən/ /d.ən/ (maddening, certain, button, written, important, didn't, couldn't)
        if re.search(r"[td]ən", clean) or nw in ("didn't", "couldn't", "wouldn't", "shouldn't", "button", "written", "certain", "maddening", "important"):
            _add("nasal_plosion", w)

        # 16. Word-final voiced consonant devoicing (job, love, need, find, live, have)
        if re.search(r"[bdɡv]$", clean) and nw not in ("and", "had", "did", "could", "would", "should", "have", "of"):
            _add("final_voiced", w)

        # 17. Word-final stop epenthesis (adding extra /ə/ like "梅克/伊特/道特")
        if re.search(r"[ptk]$", clean) and nw not in ("it", "at", "out", "up", "not", "but", "that", "what", "get", "got"):
            _add("final_stop_clean", w)

    catalog = [
        (
            "r_coloring",
            True,
            "⭐ R 化元音卷舌到底",
            "元音一发出舌尖就向后卷起悬空（不碰上颚），保持卷着直到音节结束；弱读的 /ər/（如 for）也要轻轻卷，别吞掉 r。",
            "🎙 录完听结尾别像中文“打/佛”；🪞 读完停住，舌尖应卷起悬空。",
        ),
        (
            "z_not_dz",
            True,
            "⭐ /z/ 保持纯摩擦，别读成 /dz/",
            "舌尖靠近上齿龈但不碰、留缝持续摩擦并振动声带（先拉长 ssss，舌头不动打开声带变成 zzzz）。",
            "✋ 摸喉结持续震动 2 秒；开头有“舌尖顶一下”的感觉就是读成了 dz。",
        ),
        (
            "dark_l",
            True,
            "⭐ 词尾 Dark L 别读成“欧”或丢掉",
            "舌后抬起发闷，最后舌尖一定要轻顶上齿龈收尾，不能只靠嘴唇收圆发“欧”。",
            "🪞 读完保持嘴型，舌尖应贴在上门牙后的硬坎上。",
        ),
        (
            "light_l",
            True,
            "⭐ 元音前 Light L 舌尖顶实",
            "舌尖结实顶住上齿龈（上门牙后硬坎），气流从舌两侧出，停一下再放开滑入元音，别扫一下就过或读成 n。",
            "👃 捏住鼻子照样能发出来才是 l；发不出来就是读成了 n。",
        ),
        (
            "ai_diphthong",
            True,
            "⭐ 双元音 /aɪ/ 开口度做满再滑向 /ɪ/",
            "起点 /a/ 下巴必须明显往下张开（别读成中文扁平、挤在一起的“爱”），然后下巴自然上抬流畅滑向 /ɪ/，保证滑音动程和饱满时长。",
            "🪞 照镜子看发开头瞬间下巴明显下掉、嘴张开，再慢慢收拢；🎙 对比原声听元音是否够饱满。",
        ),
        (
            "ir_tense",
            False,
            "美音 /ɪr/ 实际偏紧长 /iːr/",
            "美音里 ir / ear / eer 组合（如 here / clear / experience）前面的短 /ɪ/ 实际发得非常接近紧长 /iː/ 再顺滑卷舌 /r/（接近“衣儿”而非松短的“一儿”）。",
            "🪞 嘴角先略微向两边拉开、舌面抬高发紧，再向后卷舌过渡到 r。",
        ),
        (
            "diphthongs_glide",
            False,
            "双元音 /eɪ/ /oʊ/ /aʊ/ 滑到位，别读成单元音",
            "/eɪ/ 从“诶”滑向“衣”；/oʊ/ 嘴唇从半圆收成更紧的小圆；/aʊ/ 大开口 /a/ 滑向撅嘴收圆 /ʊ/，嘴型必须有明显的动态变化。",
            "🪞 照镜子看发 /oʊ/ 和 /aʊ/ 时嘴唇必须越来越圆，不能从头到尾定格一个口型。",
        ),
        (
            "ae_open",
            False,
            "大口音 /æ/ 别偷懒读成窄 /ɛ/",
            "下巴明显往下拉，上下牙之间大约能竖塞两根手指，嘴角略向两边撑开，舌尖抵下齿背。",
            "🪞 镜子里能看到明显的张口度，对比 bed (/ɛ/) ↔ bad (/æ/) 的下巴位置差。",
        ),
        (
            "short_i_lax",
            False,
            "短松 /ɪ/ 别咧嘴读成长 /iː/",
            "嘴角完全放松不向两边拉，声音短促松垮，听感介于“衣”和“呃”之间，别发成中文“一”。",
            "🪞 发 /ɪ/ 时嘴角完全不往两边扯；🎙 录完听是否足够短松。",
        ),
        (
            "short_u_lax",
            False,
            "短松 /ʊ/ 放松靠向央元音 /ə/，别撅嘴读成 /uː/",
            "美音里短松 /ʊ/（如 good / could / would / look / book）非常放松，可以直接朝中央元音 /ə/ 的位置去发，嘴唇几乎不用刻意撅圆，千万别读成紧长“乌”。",
            "🪞 照镜子看嘴唇完全放松、不向前嘟起；🎙 录完对比 good 和 goose，元音应明显短松偏央。",
        ),
        (
            "ng_velar",
            False,
            "后鼻音 /ŋ/ 舌尖放平、结尾不蹦 /ɡ/",
            "发 -ing / -ng 时舌尖放平不碰上齿龈，舌后部抬起抵住软腭让气流从鼻腔出，收尾直接停住不要多加“哥”。",
            "🪞 镜子里看结尾时舌尖稳稳待在下方；顶到上门牙后就是读成了 /n/。",
        ),
        (
            "nasal_plosion",
            False,
            "鼻腔除阻 /tən/ /dən/",
            "发 t/d 时舌尖顶住上齿龈不放开，气流直接从鼻腔冲出成 n，中间不要多垫一个饱满的“腾/登”。",
            "👃 舌尖顶住时捏住鼻子会立刻憋住出不来气。",
        ),
        (
            "s_unaspirated",
            False,
            "/s/ 后 p/t/k 不送气",
            "紧跟在 s 后的清塞音（如 spent / stand / speak）不要猛喷气，听感更接近轻柔的 b/d/g。",
            "🧻 手背或纸巾放嘴前 5 cm，读该词时几乎感觉不到强气流。",
        ),
        (
            "w_round",
            False,
            "w / wh 先撅嘴成小圆孔",
            "发音前先把双唇向前撅成小圆孔（像吹蜡烛），再迅速张开滑向后面的元音，别咧嘴读成“哇/我”。",
            "🪞 照镜子看发 w 的瞬间嘴唇必须向前突出，嘴角不往两边拉。",
        ),
        (
            "th_tongue",
            False,
            "th 露舌尖轻咬摩擦",
            "舌尖轻放在上下齿之间，气流从舌齿缝出（/ð/ 震动声带，/θ/ 只出气不震），别缩回去读成 s/z/d。",
            "🪞 镜子里能看到一点舌尖；✋ 摸喉结区分清浊。",
        ),
        (
            "v_bite",
            False,
            "v 上齿轻搭下唇内侧",
            "上齿轻碰下唇内侧摩擦并振动声带，千万别像中文“我”那样撅嘴圆唇读成 w。",
            "🪞 看到上齿碰下唇；✋ 喉结有持续震动。",
        ),
        (
            "final_voiced",
            False,
            "词尾浊辅音别清化、前面元音略拉长",
            "以 /b d ɡ v/ 结尾的词，前面的元音要稍微拉长一点，结尾声带保持轻轻振动，别读成硬邦邦的 /p t k f/。",
            "✋ 手指摸喉结，结尾能感觉到轻微余震，不要收得过短过急。",
        ),
        (
            "final_stop_clean",
            False,
            "词尾辅音后别多加中文“特/克/普”",
            "以 /p t k/ 结尾的词，舌位或唇位做完轻轻放气或停住即可，千万不要顺嘴再张嘴吐出一个元音 /ə/。",
            "🎙 录音回听：单音节词不能听起来变成两个音节，结尾嘴型不再张开。",
        ),
    ]

    alerts: list[dict[str, Any]] = []
    dz_valid = list(seen_by_cat.get("dz_valid", {}).values())[:4]

    for key, is_star, title, fix, check in catalog:
        items = list(seen_by_cat.get(key, {}).values())
        if not items:
            continue
        entry: dict[str, Any] = {
            "id": key,
            "star": is_star,
            "title": title,
            "words": items[:6],
            "fix": fix,
            "self_check": check,
        }
        if key == "z_not_dz" and dz_valid:
            entry["note"] = f"例外：{', '.join(x['word'] for x in dz_valid)} 拼写自带 d，读 /dz/ 是对的，不用去掉 d。"
        alerts.append(entry)

    # Return all ⭐ alerts first, followed by up to 8 matched Chinese-learner alerts (frontend collapses overflow cleanly)
    star_alerts = [a for a in alerts if a["star"]]
    other_alerts = [a for a in alerts if not a["star"]][:8]
    return star_alerts + other_alerts


def _norm(word: str) -> str:
    return re.sub(r"[^a-z0-9']+", "", (word or "").lower()).strip()


def _detect_boundary_link(
    w_tok: str,
    w_ipa: str | None,
    nxt_tok: str,
    nxt_ipa: str | None,
    gap_ms: float | None,
) -> dict[str, str] | None:
    """Rule-based American connected-speech boundary hints (explicitly labeled as rule hints)."""
    if gap_ms is not None and gap_ms > 220.0:
        return None
    nw = _norm(w_tok)
    nn = _norm(nxt_tok)
    if not nw or not nn:
        return None

    clean_w_ipa = re.sub(r"[ˈˌː]", "", w_ipa or "")
    clean_n_ipa = re.sub(r"[ˈˌː]", "", nxt_ipa or "")

    # 1. Flap T candidate: vowel + t/d + vowel across boundary (e.g. "lot of", "sort of", "not a")
    if (
        len(clean_w_ipa) >= 2
        and clean_w_ipa[-1] in ("t", "d")
        and clean_w_ipa[-2] in _VOWEL_IPA_CHARS
        and (
            (clean_n_ipa and clean_n_ipa[0] in _VOWEL_IPA_CHARS)
            or (not clean_n_ipa and nn[0] in _VOWEL_INITIAL_CHARS)
        )
    ):
        return {"kind": "flap_t", "badge": "ɾ", "label": f"闪音/连读候选：{nw}‿{nn}（美音常轻弹成近似 /d/ 并连读）"}

    # 2. Unreleased stop candidate: word-final stop + next initial consonant (e.g. "fact that", "development jobs")
    last_is_stop = (clean_w_ipa and clean_w_ipa[-1] in _STOP_FINAL) or (not clean_w_ipa and nw[-1] in _STOP_FINAL)
    nxt_is_cons = (clean_n_ipa and clean_n_ipa[0] not in _VOWEL_IPA_CHARS) or (
        not clean_n_ipa and nn[0] not in _VOWEL_INITIAL_CHARS
    )
    if last_is_stop and nxt_is_cons and nw not in ("and", "of", "the", "a"):
        return {"kind": "stop_unreleased", "badge": "‿", "label": f"失去爆破候选：{nw}‿{nn}（停住口型不释放气流）"}

    # 3. C+V linking candidate
    last_is_cons = clean_w_ipa and clean_w_ipa[-1] not in _VOWEL_IPA_CHARS and clean_w_ipa[-1] not in ("h", "w", "j")
    nxt_is_vowel = clean_n_ipa and clean_n_ipa[0] in _VOWEL_IPA_CHARS
    if last_is_cons and nxt_is_vowel:
        return {"kind": "cv_link", "badge": "‿", "label": f"辅元连读：{nw}‿{nn}"}

    return None


def _reject_pitch_outliers(st_arr: np.ndarray, max_jump_st: float = 8.0) -> np.ndarray:
    """Filter isolated octave jumps / vocal-fry glitches without smoothing real intonation turns."""
    out = st_arr.copy()
    valid_idx = np.where(np.isfinite(out))[0]
    if len(valid_idx) < 5:
        return out
    for k in range(1, len(valid_idx) - 1):
        i_prev, i_cur, i_next = valid_idx[k - 1], valid_idx[k], valid_idx[k + 1]
        if i_cur - i_prev <= 3 and i_next - i_cur <= 3:
            neigh_med = 0.5 * (out[i_prev] + out[i_next])
            if abs(out[i_cur] - neigh_med) > max_jump_st:
                out[i_cur] = np.nan
    return out


def _compute_group_intonation(
    times: np.ndarray | None,
    st_arr: np.ndarray | None,
    g_start: float,
    g_end: float,
    nucleus_start: float,
    nucleus_end: float,
) -> dict[str, Any]:
    """Measure real F0 intonation contour (rise / fall / level) from nucleus to end of thought group."""
    if times is None or st_arr is None or len(times) == 0 or g_end <= g_start:
        return {
            "tone": "unknown",
            "arrow": "·",
            "delta_st": None,
            "confidence": "low",
            "sparkline": [],
        }

    g_mask = (times >= g_start) & (times <= g_end)
    g_t = times[g_mask]
    g_st = st_arr[g_mask]
    valid_mask = np.isfinite(g_st)
    if np.sum(valid_mask) < 4:
        return {
            "tone": "level",
            "arrow": "→",
            "delta_st": 0.0,
            "confidence": "low",
            "sparkline": [],
        }

    # Build compact sparkline (~20 samples across the group duration)
    span = max(0.05, g_end - g_start)
    vt = g_t[valid_mask]
    vs = g_st[valid_mask]
    s_lo = float(np.percentile(vs, 5))
    s_hi = float(np.percentile(vs, 95))
    s_range = max(3.0, s_hi - s_lo)
    s_mid = 0.5 * (s_lo + s_hi)

    n_bins = min(20, max(6, int(round(span / 0.12))))
    sparkline: list[dict[str, float | None]] = []
    edges = np.linspace(g_start, g_end, n_bins + 1)
    for b in range(n_bins):
        bm = (g_t >= edges[b]) & (g_t < edges[b + 1]) & np.isfinite(g_st)
        tx = round((b + 0.5) / n_bins, 3)
        if np.any(bm):
            val = float(np.median(g_st[bm]))
            norm_y = float(np.clip((val - s_mid) / (s_range * 0.6), -1.0, 1.0))
            sparkline.append({"t": tx, "y": round(norm_y, 3), "st": round(val, 2)})
        else:
            sparkline.append({"t": tx, "y": None, "st": None})

    # Measure trajectory from nucleus anchor to tail of the group
    nuc_mask = (vt >= nucleus_start - 0.05) & (vt <= nucleus_end + 0.08)
    tail_mask = vt >= max(nucleus_start, g_end - max(0.45, span * 0.35))
    if np.sum(nuc_mask) >= 2 and np.sum(tail_mask) >= 2:
        anchor_st = float(np.median(vs[nuc_mask][: max(2, int(np.sum(nuc_mask) * 0.6))]))
        tail_vals = vs[tail_mask]
        end_st = float(np.median(tail_vals[-min(6, len(tail_vals)) :]))
    else:
        k = max(2, len(vs) // 3)
        anchor_st = float(np.median(vs[:k]))
        end_st = float(np.median(vs[-k:]))

    delta_st = round(end_st - anchor_st, 2)
    voiced_ms = int(np.sum(tail_mask) * 15)
    conf = "high" if voiced_ms >= 140 else ("medium" if voiced_ms >= 75 else "low")

    if delta_st >= 2.0:
        tone, arrow = "rise", "↗"
    elif delta_st <= -2.0:
        tone, arrow = "fall", "↘"
    else:
        tone, arrow = "level", "→"

    return {
        "tone": tone,
        "arrow": arrow,
        "delta_st": delta_st,
        "confidence": conf,
        "sparkline": sparkline,
    }


def _match_punctuation_tokens(transcript: str, word_count: int) -> list[str]:
    """Attach original trailing punctuation from transcript onto word items when lengths roughly match."""
    raw_tokens = (transcript or "").split()
    if not raw_tokens or word_count == 0:
        return [""] * word_count
    out = [""] * word_count
    if len(raw_tokens) == word_count:
        for i, rt in enumerate(raw_tokens):
            m = _STRONG_PUNCT.search(rt)
            if m:
                out[i] = m.group(0)
    return out


def build_deterministic_guide(
    wav_path: Path | None,
    transcript: str,
    ref_words: list[dict[str, Any]] | None = None,
    ref_azure: dict[str, Any] | None = None,
    ref_asr_raw: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Build Layer 1 deterministic preview score (0 API cost):
      - Authoritative Cambridge-style American IPA (CMUdict)
      - Real pause-based + punctuation Thought Groups (/)
      - Acoustic prominence (primary/secondary stress from real reference WAV)
      - Real F0 intonation arrow (↗ / ↘ / →) + nucleus word + sparkline
      - Rule-based connected-speech hints (flap T / unreleased stop / C+V link)
    """
    raw_word_source: list[dict[str, Any]] = []
    source_mode = "transcript_only"

    if ref_words:
        raw_word_source = [dict(w) for w in ref_words if (w.get("word") or "").strip()]
        source_mode = "azure_prosody"
    elif ref_asr_raw and ref_asr_raw.get("words") and wav_path and wav_path.exists():
        asr_words = [
            {
                "word": w["word"],
                "offset_sec": float(w.get("start", 0.0)),
                "duration_sec": max(0.05, float(w.get("end", 0.0)) - float(w.get("start", 0.0))),
                "error_type": "None",
            }
            for w in ref_asr_raw["words"]
            if (w.get("word") or "").strip()
        ]
        try:
            raw_word_source = extract_word_prosody_features(wav_path, asr_words)
            source_mode = "groq_prosody"
        except Exception:
            raw_word_source = asr_words
            source_mode = "groq_timestamps"
    else:
        for idx, tok in enumerate((transcript or "").split()):
            clean = tok.strip()
            if clean:
                raw_word_source.append(
                    {
                        "idx": idx,
                        "word": clean,
                        "norm": _norm(clean),
                        "offset_sec": 0.0,
                        "duration_sec": 0.0,
                        "end_sec": 0.0,
                        "rel_db": None,
                        "rel_st": None,
                        "rel_dur": 0.0,
                    }
                )

    puncts = _match_punctuation_tokens(transcript, len(raw_word_source))
    has_timing = source_mode in ("azure_prosody", "groq_prosody", "groq_timestamps")

    # Extract clean F0 semitone contour once for the whole reference WAV
    times: np.ndarray | None = None
    st_arr: np.ndarray | None = None
    total_duration = 0.0
    if has_timing and wav_path and wav_path.exists():
        try:
            sound = parselmouth.Sound(str(wav_path))
            total_duration = round(float(sound.get_total_duration()), 3)
            pitch = sound.to_pitch_ac(time_step=0.015, pitch_floor=75.0, pitch_ceiling=500.0)
            times = np.arange(0.0, total_duration, 0.015)
            if len(times) > 0:
                f0 = np.array([pitch.get_value_at_time(float(t)) for t in times], dtype=float)
                voiced = np.isfinite(f0) & (f0 > 0)
                st_arr = np.full_like(f0, np.nan, dtype=float)
                if np.any(voiced):
                    med = float(np.median(f0[voiced]))
                    st_arr[voiced] = np.clip(12.0 * np.log2(f0[voiced] / med), -14.0, 14.0)
                    st_arr = _reject_pitch_outliers(st_arr, max_jump_st=8.0)
        except Exception:
            times = None
            st_arr = None

    # Build enriched word entries
    words_out: list[dict[str, Any]] = []
    for i, w in enumerate(raw_word_source):
        tok = (w.get("word") or "").strip()
        norm = _norm(tok)
        ipa = word_to_ipa(tok)
        start_sec = round(float(w.get("offset_sec", 0.0)), 3)
        dur_sec = float(w.get("duration_sec", 0.0))
        end_sec = round(float(w.get("end_sec", start_sec + dur_sec)), 3)
        gap_ms: float | None = None
        if has_timing and i + 1 < len(raw_word_source):
            nxt_s = float(raw_word_source[i + 1].get("offset_sec", end_sec))
            gap_ms = round(max(0.0, (nxt_s - end_sec) * 1000.0), 1)

        rel_db = w.get("rel_db")
        rel_st = w.get("rel_st")
        is_func = norm in FUNCTION_WORDS
        if rel_db is not None:
            if rel_db >= 2.0 or (rel_db >= 1.0 and (rel_st or 0.0) >= 2.0):
                stress = "primary"
            elif rel_db >= 0.4 and not is_func:
                stress = "secondary"
            elif is_func or rel_db <= -1.5:
                stress = "weak"
            else:
                stress = "neutral"
        else:
            stress = "weak" if is_func else "neutral"

        words_out.append(
            {
                "idx": i,
                "word": tok,
                "punct": puncts[i] if i < len(puncts) else "",
                "ipa": ipa,
                "is_function_word": is_func,
                "start_sec": start_sec,
                "end_sec": end_sec,
                "gap_after_ms": gap_ms,
                "rel_db": rel_db,
                "rel_st": rel_st,
                "stress_level": stress,
                "is_nucleus": False,
                "link_after": None,
            }
        )

    # Detect connected-speech hints across word boundaries
    for i in range(len(words_out) - 1):
        link = _detect_boundary_link(
            words_out[i]["word"],
            words_out[i]["ipa"],
            words_out[i + 1]["word"],
            words_out[i + 1]["ipa"],
            words_out[i]["gap_after_ms"],
        )
        # Never link across strong sentence break punctuation
        if words_out[i]["punct"] and re.search(r"[.?!;—]", words_out[i]["punct"]):
            link = None
        words_out[i]["link_after"] = link

    # Detect teacher-style letter-level red-pen marks (失去爆破删除线 / Flap T 波浪线 / 不发音字母淡灰)
    for i, w in enumerate(words_out):
        prev_w = words_out[i - 1] if i > 0 else None
        w["letter_marks"] = _detect_word_letter_marks(w["word"], w.get("ipa"), w.get("link_after"), prev_w)

    # Segment into natural Thought Groups using real pauses + punctuation + max length
    groups_raw: list[list[int]] = []
    cur: list[int] = []
    for i, w in enumerate(words_out):
        cur.append(i)
        is_last = i == len(words_out) - 1
        gap = w["gap_after_ms"]
        punct = w["punct"] or ""
        strong_break = bool(re.search(r"[.?!;:,—–]", punct))
        pause_break = gap is not None and gap >= 220.0
        soft_pause = gap is not None and gap >= 140.0 and len(cur) >= 5
        too_long = len(cur) >= 9 and (w["is_function_word"] is False and i + 1 < len(words_out) and words_out[i + 1]["is_function_word"])

        if is_last:
            groups_raw.append(cur)
            cur = []
        elif pause_break or (strong_break and len(cur) >= 2) or soft_pause or (too_long and not has_timing):
            groups_raw.append(cur)
            cur = []

    # Merge tiny 1-word trailing/orphan groups unless separated by a genuine long pause
    merged_groups: list[list[int]] = []
    for g in groups_raw:
        if (
            merged_groups
            and len(g) == 1
            and (words_out[merged_groups[-1][-1]]["gap_after_ms"] or 0.0) < 420.0
            and len(merged_groups[-1]) <= 9
        ):
            merged_groups[-1].extend(g)
        else:
            merged_groups.append(g)

    # Build final Thought Group objects with nucleus word + real intonation contour
    groups_out: list[dict[str, Any]] = []
    for g_idx, indices in enumerate(merged_groups):
        if not indices:
            continue
        g_words = [words_out[i] for i in indices]
        g_start = g_words[0]["start_sec"]
        g_end = g_words[-1]["end_sec"]

        # Choose nucleus word: prefer last primary-stressed CONTENT word in tail 65% of group
        tail_cutoff = max(0, len(g_words) - max(2, int(round(len(g_words) * 0.65))))
        nuc_local_idx = len(g_words) - 1
        prim_content = [
            k for k in range(tail_cutoff, len(g_words))
            if g_words[k]["stress_level"] == "primary" and not g_words[k]["is_function_word"]
        ]
        prim_candidates = prim_content or [
            k for k in range(tail_cutoff, len(g_words)) if g_words[k]["stress_level"] == "primary"
        ]
        if prim_candidates:
            nuc_local_idx = prim_candidates[-1]
        else:
            content_cands = [k for k in range(len(g_words)) if not g_words[k]["is_function_word"]]
            if content_cands:
                # Pick highest rel_db among tail content words when acoustic data exists
                tail_content = [k for k in content_cands if k >= tail_cutoff] or content_cands
                if has_timing and any(g_words[k]["rel_db"] is not None for k in tail_content):
                    nuc_local_idx = max(tail_content, key=lambda k: g_words[k]["rel_db"] if g_words[k]["rel_db"] is not None else -99.0)
                else:
                    nuc_local_idx = tail_content[-1]

        nuc_word = g_words[nuc_local_idx]
        words_out[nuc_word["idx"]]["is_nucleus"] = True

        intonation = _compute_group_intonation(
            times=times,
            st_arr=st_arr,
            g_start=g_start,
            g_end=g_end,
            nucleus_start=nuc_word["start_sec"],
            nucleus_end=nuc_word["end_sec"],
        )

        # Quick summary label like "从 judgment 降调" / "从 right 上扬"
        if intonation["tone"] == "rise":
            tone_label = f"从 {nuc_word['word']} 上扬"
        elif intonation["tone"] == "fall":
            tone_label = f"从 {nuc_word['word']} 降调"
        elif intonation["tone"] == "level":
            tone_label = "平稳延续"
        else:
            tone_label = "待加载原声测调"

        group_links = [
            w["link_after"]
            for w in g_words[:-1]
            if w.get("link_after") is not None
        ]

        groups_out.append(
            {
                "index": g_idx,
                "word_indices": indices,
                "text": " ".join(f"{w['word']}{w['punct']}" for w in g_words),
                "start_sec": g_start,
                "end_sec": g_end,
                "pause_after_ms": g_words[-1]["gap_after_ms"],
                "nucleus_word_idx": nuc_word["idx"],
                "nucleus_word": nuc_word["word"],
                "intonation": intonation,
                "tone_label": tone_label,
                "links": group_links,
            }
        )

    personal_alerts = _build_personal_alerts(words_out)

    return {
        "version": 2,
        "source_mode": source_mode,
        "has_timing": has_timing,
        "total_duration": total_duration,
        "words": words_out,
        "groups": groups_out,
        "personal_alerts": personal_alerts,
        "ai_guide": None,
    }


def generate_ai_reading_guide(
    wav_path: Path,
    title: str,
    transcript: str,
    guide: dict[str, Any],
    settings: dict[str, str],
) -> dict[str, Any]:
    """
    Layer 2: Ask Gemini (with native reference audio!) to produce a concise,
    practical American-accent reading guide layered on top of the deterministic score.
    """
    if not settings.get("gemini_api_key"):
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}
    if not wav_path.exists():
        return {"ok": False, "message": "参考音频文件不存在。"}

    compact_groups = [
        {
            "group": g["index"] + 1,
            "text": g["text"],
            "nucleus": g["nucleus_word"],
            "measured_tone": f"{g['intonation']['arrow']} ({g['intonation']['delta_st']} st)",
            "rule_links": [l["label"] for l in g.get("links", [])[:3]],
        }
        for g in (guide.get("groups") or [])[:16]
    ]

    prompt = f"""你是一位极其克制、实事求是的美音教练。请**亲耳听附带的参考原声音频**，并对照下面已经通过声学测出的意群与语调数据，写一份让学习者在跟读前 30 秒看完就能照着模仿的「美音预习导读」。

### 材料：{title}
> {transcript.strip() or "（无文本）"}

### 声学实测意群（已由 Parselmouth 测出调核与升降方向）：
```json
{json.dumps(compact_groups, ensure_ascii=False, indent=2)}
```

### 要求（请严格遵守）：
1. **只用本段原稿里实际出现的词举例**，禁止生造段外无关例词（如不要拿段外词对比）。
2. **语调与调核实听校准（核心！）**：Parselmouth 只看 F0 斜率，经常把列举/未完结时的“高位悬挂升调”（如 `getting pregnant↗, finding love↗, landing a new job↘`）误标成降调 `↘`。请以你**亲耳听到的真实语调**为准，在 `group_notes` 中为每个意群明确给出：
   - `tone`: `"rise"`（升调/悬停上扬） / `"fall"`（降调落地） / `"level"`（平稳延续）
   - `nucleus_word`: 该意群中真正承担语调转折或最核心强调的那个单词（必须是该意群里的原词）
3. 明确区分 **「原声里确实这样读」** 和 **「一般美音规则提醒」**，不要瞎编原声里不存在的缩读。
4. **重点盯防学习者的 4 大高频弱点**（如本段出现对应词，请在 `key_traps` 或 `focus_words` 里点出来）：
   - ⭐ 元音后 R 化不卷舌（含弱读 `/ər/` 如 `for`，以及美音 `/ɪr/` 实际偏紧长 `/iːr/`）
   - ⭐ `/z/` 容易读成 `/dz/`（但拼写自带 d 如 `words/needs` 读 `/dz/` 是对的）
   - ⭐ Light L 舌尖不到位 / Dark L 读成“欧”或丢掉
   - ⭐ 双元音 `/aɪ/` 开口度与滑音不够（以及 `/eɪ/ /oʊ/ /aʊ/` 滑音到位、`/æ/` 张口度、短松 `/ʊ/` 放松偏央元音 `/ə/` 不撅嘴）
5. 音标严格使用剑桥美音规范：卷舌元音用 `ər / ɜːr / ɑːr / ɔːr`（不用 `ɚ / ɝ`），Flap T 用 `/t̬/`（不用 `ɾ`）。
6. 禁止堆砌纯语言学黑话，用可感知的口腔动作大白话（如“停住不爆破”“轻弹成 d”“舌尖顶住上齿龈”“捏鼻子自查”）。
7. 如果原声里有自然思考填充词（如 `and uh`、`um`），请明确标注「不用刻意模仿」。
8. 严格只输出一个 ```json 代码块，格式如下：
```json
{{
  "overall_feel": "一句话概括原声的整体语气、语速和起伏特征",
  "group_notes": [
    {{"group": 1, "tone": "rise|fall|level", "nucleus_word": "本意群核心调核词", "tip": "这个意群怎么读才像原声（1 句大白话）", "source": "heard"}}
  ],
  "key_traps": [
    {{"phrase": "词组或单词", "type": "失爆/连读/闪音/易错元音/无需模仿", "tip": "具体做法（1 句）"}}
  ],
  "focus_words": [
    {{"word": "单词", "ipa": "/ˈɪpə/", "drill": "练习提示"}}
  ]
}}
```
"""

    audio_parts: list[tuple[bytes, str, str]] | None = None
    try:
        audio_bytes = wav_path.read_bytes()
        if len(audio_bytes) <= 8 * 1024 * 1024:
            audio_parts = [(audio_bytes, "audio/wav", f"参考原声：{title}")]
    except Exception:
        audio_parts = None

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是专业美音教练，擅长用听觉与体感大白话帮学生拆解参考原声。",
        audio_parts=audio_parts,
    )
    if not res.get("ok"):
        return res

    raw_text = res.get("text", "")
    parsed: dict[str, Any] | None = None
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw_text, re.I)
    candidate = m.group(1).strip() if m else (raw_text.strip() if raw_text.strip().startswith("{") else "")
    if candidate:
        try:
            obj = json.loads(candidate)
            if isinstance(obj, dict):
                # Normalize focus_words IPA using authoritative local CMUdict
                if isinstance(obj.get("focus_words"), list):
                    for fw in obj["focus_words"]:
                        if isinstance(fw, dict) and fw.get("word"):
                            c_ipa = word_to_ipa(str(fw["word"]))
                            if c_ipa:
                                fw["ipa"] = f"/{c_ipa}/"
                parsed = obj
        except Exception:
            parsed = None

    return {
        "ok": True,
        "provider": res.get("provider"),
        "model": res.get("model"),
        "audio_attached": bool(res.get("audio_attached")),
        "raw_text": raw_text,
        "parsed": parsed,
    }


def apply_ai_intonation_calibration(
    guide: dict[str, Any],
    ai_guide: dict[str, Any] | None,
) -> dict[str, Any]:
    """
    Use Gemini's native-audio perceived `tone` (rise/fall/level) and `nucleus_word`
    per thought group to calibrate Parselmouth's raw F0 slope arrows — fixing classic
    acoustic false negatives like listing rise-rise-fall (`pregnant↗, love↗, job↘`).
    """
    if not guide or not ai_guide or not ai_guide.get("ok"):
        return guide
    parsed = ai_guide.get("parsed")
    if not isinstance(parsed, dict):
        return guide
    notes = parsed.get("group_notes")
    if not isinstance(notes, list):
        return guide

    groups = guide.get("groups") or []
    words = guide.get("words") or []
    tone_map = {
        "rise": ("rise", "↗", "升调上扬"),
        "fall": ("fall", "↘", "降调落地"),
        "level": ("level", "→", "平稳延续"),
    }

    for item in notes:
        if not isinstance(item, dict):
            continue
        try:
            g_idx = int(item.get("group", 0)) - 1
        except Exception:
            continue
        if not (0 <= g_idx < len(groups)):
            continue
        grp = groups[g_idx]
        w_indices = grp.get("word_indices") or []

        # 1. Calibrate nucleus word if Gemini identified a word inside this group
        raw_nuc = _norm(str(item.get("nucleus_word") or ""))
        if raw_nuc and w_indices:
            matched_idx = None
            for wi in w_indices:
                if 0 <= wi < len(words) and _norm(str(words[wi].get("word") or "")) == raw_nuc:
                    matched_idx = wi
            if matched_idx is not None:
                for wi in w_indices:
                    if 0 <= wi < len(words):
                        words[wi]["is_nucleus"] = wi == matched_idx
                grp["nucleus_word_idx"] = matched_idx
                grp["nucleus_word"] = words[matched_idx].get("word", grp.get("nucleus_word", ""))

        # 2. Calibrate intonation arrow & label using Gemini's perceived tone
        raw_tone = str(item.get("tone") or "").strip().lower()
        if raw_tone in tone_map:
            t_key, arrow, label = tone_map[raw_tone]
            inton = dict(grp.get("intonation") or {})
            inton["tone"] = t_key
            inton["arrow"] = arrow
            inton["label"] = f"{label}（Gemini 实听校准）"
            inton["source"] = "gemini_heard"
            grp["intonation"] = inton
            nuc_w = grp.get("nucleus_word") or ""
            if t_key == "rise":
                grp["tone_label"] = f"从 {nuc_w} 上扬" if nuc_w else "升调上扬"
            elif t_key == "fall":
                grp["tone_label"] = f"从 {nuc_w} 降调" if nuc_w else "降调落地"
            else:
                grp["tone_label"] = "平稳延续"

    return guide
