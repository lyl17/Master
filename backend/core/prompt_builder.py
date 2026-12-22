from __future__ import annotations

import json
import re
from typing import Any

IPA_VOWEL_CHARS = set("iɪeɛæɑɒɔʊuʌəɜɚɝɐɨʉɯɤoœøa")
STOP_CONSONANTS = {"t", "d", "p", "b", "k", "g"}
EPENTHETIC_VOWELS = {"ə", "ɪ", "ʌ", "i", "ɛ"}
FILLER_WORDS = {"uh", "um", "er", "ah", "hmm", "mm"}

REDUCTION_HINT_WORDS = {
    "towards": "美音常省去 /əw/ 读作 /tɔːrdz/，Azure 易按全音严判",
    "toward": "美音常省去 /əw/ 读作 /tɔːrd/，Azure 易按全音严判",
    "gonna": "口语弱读缩略，注意连读流畅度即可",
    "going": "口语常弱读为 gonna，核对听感是否自然",
    "to": "功能词常弱读为 /tə/，并非漏读",
    "of": "功能词常弱读为 /əv/ 或 /ə/",
    "a": "冠词弱读 /ə/，属自然语流现象",
    "the": "冠词弱读 /ðə/，属自然语流现象",
    "and": "连接词常弱读为 /ən/，核对是否影响清晰度",
    "that": "功能词常弱读，重点检查重音词是否突出",
}


def _norm(word: str) -> str:
    return re.sub(r"[^a-z0-9']+", "", (word or "").lower()).strip()


def _is_vowel_phoneme(ph: str) -> bool:
    if not ph:
        return False
    return any(ch in IPA_VOWEL_CHARS for ch in ph.lower())


def _extract_vowel_micro_issues(
    words: list[dict[str, Any]],
    pair_by_user_idx: dict[int, dict[str, Any]],
    ref_azure: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """
    V1.1.1 hardened rule:
      - Removed the buggy `top_sc >= 20` shortcut!
      - If ref_azure is available on the exact aligned ref_idx, compute RELATIVE margin:
          delta_m = (user_alt - user_target) - (ref_alt - ref_target)
          delta_a = ref_ph_score - user_ph_score
        Only flag when ref is solid (>= 80), delta_a >= 15, user margin >= 10, delta_m >= 15.
      - Without ref_azure, require genuine vowel score < 72 OR (alt_score - ph_score >= 12).
    """
    ref_words_raw = (ref_azure.get("words") or []) if (ref_azure and ref_azure.get("enabled")) else []
    issues: list[dict[str, Any]] = []

    for u_idx, w in enumerate(words):
        err = w.get("error_type") or "None"
        if err in ("Omission", "Insertion"):
            continue
        acc = w.get("accuracy_score")
        if acc is None or acc < 75:
            continue

        word_str = w.get("word", "")
        norm = _norm(word_str)
        if norm in FILLER_WORDS:
            continue
        u_start = round(float(w.get("offset_sec", 0.0)), 3)
        u_end = round(u_start + float(w.get("duration_sec", 0.3)), 3)
        pair = pair_by_user_idx.get(u_idx)
        r_idx = pair["ref_idx"] if pair else None
        r_start = pair["ref_start_sec"] if pair else u_start
        r_end = pair["ref_end_sec"] if pair else u_end
        pair_id = pair["pair_id"] if pair else f"u-{u_idx}"

        ref_w = ref_words_raw[r_idx] if (r_idx is not None and 0 <= r_idx < len(ref_words_raw)) else None
        ref_phonemes = (ref_w.get("phonemes") or []) if ref_w else []

        best_deviation: dict[str, Any] | None = None
        for p_idx, p in enumerate(w.get("phonemes") or []):
            target_ph = (p.get("phoneme") or "").strip()
            ph_score = p.get("accuracy_score")
            nbest = p.get("nbest_phonemes") or []
            if not target_ph or ph_score is None or not _is_vowel_phoneme(target_ph):
                continue

            # Find strongest non-target alternative AND target score INSIDE NBest (same scale!)
            alt_item = next(
                (item for item in nbest if item.get("phoneme") and item["phoneme"] != target_ph and item.get("score") is not None),
                None,
            )
            tgt_nbest_item = next(
                (item for item in nbest if item.get("phoneme") == target_ph and item.get("score") is not None),
                None,
            )
            alt_ph = alt_item["phoneme"].strip() if alt_item else None
            alt_sc = float(alt_item["score"]) if alt_item else None
            # Only compute margin between two NBest confidence scores (never alt_sc - accuracy_score!)
            user_margin = (
                round(alt_sc - float(tgt_nbest_item["score"]), 1)
                if (alt_sc is not None and tgt_nbest_item is not None)
                else None
            )

            # Relative comparison against reference phoneme if aligned cleanly
            use_relative = False
            delta_m = None
            delta_a = None
            ref_ph_score: float | None = None
            if ref_phonemes and p_idx < len(ref_phonemes):
                rp = ref_phonemes[p_idx]
                if (rp.get("phoneme") or "").strip() == target_ph and rp.get("accuracy_score") is not None:
                    ref_ph_score = float(rp["accuracy_score"])
                    delta_a = round(ref_ph_score - float(ph_score), 1)
                    if alt_ph and user_margin is not None:
                        r_nbest = rp.get("nbest_phonemes") or []
                        r_alt = next((x for x in r_nbest if x.get("phoneme") == alt_ph and x.get("score") is not None), None)
                        r_tgt = next((x for x in r_nbest if x.get("phoneme") == target_ph and x.get("score") is not None), None)
                        if r_alt is not None and r_tgt is not None:
                            ref_margin = float(r_alt["score"]) - float(r_tgt["score"])
                            delta_m = round(user_margin - ref_margin, 1)
                            use_relative = True

            # Skip if the reference speaker herself scored very low on this exact phoneme
            # (e.g. speaker-specific accent variant like grandfather's /ɔ/)
            if ref_ph_score is not None and ref_ph_score < 60.0:
                continue

            flagged = False
            alt_is_vowel = bool(alt_ph and _is_vowel_phoneme(alt_ph))
            vowel_flip_qualified = (
                ref_ph_score is not None
                and ref_ph_score >= 85.0
                and delta_a is not None
                and delta_a >= 18.0
                and alt_is_vowel
                and user_margin is not None
                and user_margin >= 0.0
            )
            if use_relative and delta_m is not None and delta_a is not None:
                if (ref_ph_score or 0.0) >= 80.0 and delta_a >= 15.0 and (
                    ((user_margin or 0) >= 10.0 and delta_m >= 15.0)
                    or (vowel_flip_qualified and delta_m >= 30.0)
                ):
                    flagged = True
            elif vowel_flip_qualified:
                # Relative flip: e.g. tailing /eɪ/ 100->74 where /ɛ/ flips to #1 in user NBest
                if float(ph_score) < 85.0:
                    flagged = True
            else:
                low_vowel = float(ph_score) < 72.0
                strong_shift = (user_margin is not None and user_margin >= 12.0 and float(ph_score) < 82.0)
                if low_vowel or strong_shift:
                    flagged = True

            if flagged:
                bonus = 14.0 if ((delta_m or 0) >= 15 or vowel_flip_qualified) else 0.0
                rank_val = (100.0 - float(ph_score)) + bonus
                show_actual = bool((user_margin is not None and user_margin >= 10.0) or vowel_flip_qualified)
                if best_deviation is None or rank_val > best_deviation["rank"]:
                    best_deviation = {
                        "rank": rank_val,
                        "target": target_ph,
                        "score": ph_score,
                        "actual": alt_ph if show_actual else None,
                        "actual_score": alt_sc if show_actual else None,
                        "delta_m": delta_m,
                        "delta_a": delta_a,
                        "nbest": nbest[:3],
                    }

        if best_deviation:
            target = best_deviation["target"]
            p_score = int(best_deviation["score"])
            actual = best_deviation["actual"]
            if actual:
                title = f"元音微偏：{word_str}（/{target}/ {p_score}，疑似偏近 /{actual}/）"
                detail = (
                    f"单词总分 {int(acc)} 及格，但元音 /{target}/ 得分 {p_score}，"
                    f"候选置信分偏向 /{actual}/（仅作假设，请结合双轨 A/B 试听确认）。"
                )
            else:
                title = f"元音待回听：{word_str}（/{target}/ 得分 {p_score}）"
                detail = f"单词总分 {int(acc)} 及格，但元音 /{target}/ 仅 {p_score} 分，建议对比原声试听。"

            issues.append(
                {
                    "id": f"ph-micro-{pair_id}",
                    "pair_id": pair_id,
                    "ref_idx": r_idx,
                    "user_idx": u_idx,
                    "source": "phoneme",
                    "category": "phoneme_micro",
                    "severity": "medium",
                    "score": round(min(84.0, 54.0 + best_deviation["rank"] * 0.45), 1),
                    "start_sec": r_start,
                    "end_sec": r_end,
                    "user_start_sec": u_start,
                    "user_end_sec": u_end,
                    "title": title,
                    "detail": detail,
                    "word": word_str,
                    "error_type": None,
                    "accuracy_score": acc,
                    "phoneme_deviation": {
                        "target": target,
                        "score": best_deviation["score"],
                        "actual": actual,
                        "actual_score": best_deviation["actual_score"],
                        "delta_m": best_deviation["delta_m"],
                        "delta_a": best_deviation["delta_a"],
                        "nbest": best_deviation["nbest"],
                    },
                }
            )

    return issues


def _extract_epenthetic_stop_issues(
    words: list[dict[str, Any]],
    pair_by_user_idx: dict[int, dict[str, Any]],
    ref_azure: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """
    Detect unreleased-stop errors (未失去爆破 / 词尾爆破音后多余插音),
    e.g. "fact-ə that", "development-ə jobs", "judgment-ə calls".

    Aggregates all qualifying stop + consonant word-boundary occurrences into ONE
    teacher-style pattern card so it doesn't monopolize multiple Top 5 slots.
    """
    ref_words_raw = (ref_azure.get("words") or []) if (ref_azure and ref_azure.get("enabled")) else []
    occurrences: list[dict[str, Any]] = []

    for u_idx in range(len(words) - 1):
        w = words[u_idx]
        nxt = words[u_idx + 1]
        if (w.get("error_type") or "None") in ("Omission", "Insertion"):
            continue
        if (nxt.get("error_type") or "None") in ("Omission", "Insertion"):
            continue

        norm_w = _norm(w.get("word", ""))
        norm_nxt = _norm(nxt.get("word", ""))
        if not norm_w or not norm_nxt or norm_w in FILLER_WORDS or norm_nxt in FILLER_WORDS:
            continue

        w_dur_ms = float(w.get("duration_ms", w.get("duration_sec", 0.0) * 1000.0))
        # Skip abnormally stretched function words that likely absorbed a hesitation filler (e.g. "and uh")
        if norm_w in {"and", "but", "that", "it", "at", "to"} and w_dur_ms > 800.0:
            continue

        u_end_ms = float(w.get("offset_ms", w.get("offset_sec", 0.0) * 1000.0)) + float(
            w.get("duration_ms", w.get("duration_sec", 0.0) * 1000.0)
        )
        nxt_start_ms = float(nxt.get("offset_ms", nxt.get("offset_sec", 0.0) * 1000.0))
        gap_ms = nxt_start_ms - u_end_ms
        # Only inspect connected word boundaries, not long phrase pauses
        if gap_ms > 220.0:
            continue

        w_phs = w.get("phonemes") or []
        nxt_phs = nxt.get("phonemes") or []
        if not w_phs or not nxt_phs:
            continue

        last_ph = w_phs[-1]
        stop_ipa = (last_ph.get("phoneme") or "").strip()
        if stop_ipa not in STOP_CONSONANTS:
            continue

        nxt_first_ipa = (nxt_phs[0].get("phoneme") or "").strip()
        if not nxt_first_ipa or _is_vowel_phoneme(nxt_first_ipa):
            # Stop + vowel naturally links/releases; only check stop + consonant
            continue

        stop_score = last_ph.get("accuracy_score")
        nbest = last_ph.get("nbest_phonemes") or []
        if not nbest:
            continue

        top_sc = float(nbest[0].get("score") or 0.0)
        vowel_cand = next(
            (
                item
                for item in nbest[:3]
                if (item.get("phoneme") or "").strip() in EPENTHETIC_VOWELS
                and item.get("score") is not None
                and float(item["score"]) >= 60.0
                and (top_sc - float(item["score"])) <= 30.0
            ),
            None,
        )
        if not vowel_cand:
            continue

        vowel_ipa = (vowel_cand["phoneme"] or "").strip()
        vowel_score = float(vowel_cand["score"])
        stop_nbest_item = next(
            (item for item in nbest if (item.get("phoneme") or "").strip() == stop_ipa and item.get("score") is not None),
            None,
        )
        vowel_beats_stop = stop_nbest_item is not None and vowel_score >= float(stop_nbest_item["score"])
        if not (vowel_beats_stop or (stop_score is not None and float(stop_score) < 85.0)):
            continue

        pair = pair_by_user_idx.get(u_idx)
        nxt_pair = pair_by_user_idx.get(u_idx + 1)
        r_idx = pair["ref_idx"] if pair else None

        # Verify against reference speaker if cached: skip if REF also showed an epenthetic vowel
        if r_idx is not None and 0 <= r_idx < len(ref_words_raw):
            ref_w = ref_words_raw[r_idx]
            ref_phs = ref_w.get("phonemes") or []
            if ref_phs and (ref_phs[-1].get("phoneme") or "").strip() == stop_ipa:
                ref_last = ref_phs[-1]
                ref_nbest = ref_last.get("nbest_phonemes") or []
                ref_has_vowel = any(
                    (x.get("phoneme") or "").strip() in EPENTHETIC_VOWELS and float(x.get("score") or 0.0) >= 60.0
                    for x in ref_nbest[:2]
                )
                if ref_has_vowel:
                    continue

        u_start = round(float(w.get("offset_sec", 0.0)), 3)
        u_end = round(float(nxt.get("offset_sec", u_start)) + float(nxt.get("duration_sec", 0.3)), 3)
        r_start = pair["ref_start_sec"] if pair else u_start
        r_end = nxt_pair["ref_end_sec"] if nxt_pair else (pair["ref_end_sec"] if pair else u_end)

        occurrences.append(
            {
                "pair_id": pair["pair_id"] if pair else f"u-{u_idx}",
                "ref_idx": r_idx,
                "user_idx": u_idx,
                "word": w.get("word", ""),
                "next_word": nxt.get("word", ""),
                "phrase": f"{w.get('word', '')} {nxt.get('word', '')}".strip(),
                "start_sec": round(r_start, 3),
                "end_sec": round(r_end, 3),
                "user_start_sec": u_start,
                "user_end_sec": round(u_end, 3),
                "stop_ipa": stop_ipa,
                "vowel_ipa": vowel_ipa,
                "stop_score": round(float(stop_score), 1) if stop_score is not None else None,
                "vowel_score": round(vowel_score, 1),
            }
        )

    if not occurrences:
        return []

    first = occurrences[0]
    count = len(occurrences)
    phrase_summary = " · ".join(o["phrase"] for o in occurrences[:3])
    if count > 3:
        phrase_summary += f" 等"

    evidence_parts = []
    for o in occurrences[:4]:
        st_txt = f"{int(o['stop_score'])}" if o["stop_score"] is not None else "-"
        evidence_parts.append(f"{o['phrase']}（/{o['stop_ipa']}/ {st_txt} → /{o['vowel_ipa']}/ {int(o['vowel_score'])}）")

    if count >= 2:
        title = f"未失去爆破 / 多余插音（{count} 处）：{phrase_summary}"
        detail = (
            f"词尾爆破音后紧跟辅音时，疑似多带出元音：{'；'.join(evidence_parts)}。"
            "建议舌尖/双唇做口型停住不送气爆破，直接切入下一词辅音（点击下方词组可逐处 A/B 试听）。"
        )
        score = 89.0
        severity = "high"
    else:
        title = f"疑似未失去爆破：{first['phrase']}"
        detail = (
            f"词尾爆破音后疑似带出多余元音：{evidence_parts[0]}。"
            "紧跟辅音时请停住口型不释放气流，仅作试听提示。"
        )
        score = 77.0
        severity = "medium"

    return [
        {
            "id": f"ep-stop-{first['pair_id']}",
            "pair_id": first["pair_id"],
            "ref_idx": first["ref_idx"],
            "user_idx": first["user_idx"],
            "source": "phoneme",
            "category": "epenthesis_stop",
            "severity": severity,
            "score": score,
            "start_sec": first["start_sec"],
            "end_sec": first["end_sec"],
            "user_start_sec": first["user_start_sec"],
            "user_end_sec": first["user_end_sec"],
            "title": title,
            "detail": detail,
            "word": None,
            "error_type": None,
            "accuracy_score": first["stop_score"],
            "occurrences": occurrences,
        }
    ]


def _extract_relative_nbest_shifts(
    words: list[dict[str, Any]],
    pair_by_user_idx: dict[int, dict[str, Any]],
    ref_azure: dict[str, Any] | None = None,
    limit: int = 8,
) -> list[dict[str, Any]]:
    """
    Surface the largest REF-vs-USR NBest candidate jumps across ALL phonemes
    (including rhotic vowels like /ɪɹ/ and consonants), strictly labeled as
    unconfirmed listening hypotheses for the coaching LLM.
    """
    ref_words_raw = (ref_azure.get("words") or []) if (ref_azure and ref_azure.get("enabled")) else []
    if not ref_words_raw:
        return []

    shifts: list[dict[str, Any]] = []
    for u_idx, w in enumerate(words):
        if (w.get("error_type") or "None") in ("Omission", "Insertion"):
            continue
        if _norm(w.get("word", "")) in FILLER_WORDS:
            continue
        pair = pair_by_user_idx.get(u_idx)
        r_idx = pair["ref_idx"] if pair else None
        if r_idx is None or not (0 <= r_idx < len(ref_words_raw)):
            continue
        ref_w = ref_words_raw[r_idx]
        ref_phs = ref_w.get("phonemes") or []
        usr_phs = w.get("phonemes") or []
        for p_idx, up in enumerate(usr_phs):
            if p_idx >= len(ref_phs):
                break
            rp = ref_phs[p_idx]
            target = (up.get("phoneme") or "").strip()
            if not target or (rp.get("phoneme") or "").strip() != target:
                continue
            r_sc = rp.get("accuracy_score")
            u_sc = up.get("accuracy_score")
            if r_sc is None or float(r_sc) < 75.0:
                continue
            if u_sc is not None and float(u_sc) >= 90.0:
                continue
            r_map = {
                (x.get("phoneme") or "").strip(): float(x["score"])
                for x in (rp.get("nbest_phonemes") or [])
                if x.get("phoneme") and x.get("score") is not None
            }
            for x in (up.get("nbest_phonemes") or [])[:3]:
                alt = (x.get("phoneme") or "").strip()
                if not alt or alt == target or x.get("score") is None:
                    continue
                u_alt = float(x["score"])
                r_alt = r_map.get(alt, 0.0)
                jump = round(u_alt - r_alt, 1)
                if u_alt >= 60.0 and jump >= 45.0:
                    shifts.append(
                        {
                            "word": w.get("word", ""),
                            "target_ipa": target,
                            "alt_ipa": alt,
                            "ref_alt_score": round(r_alt, 1),
                            "user_alt_score": round(u_alt, 1),
                            "jump": jump,
                            "user_ph_score": up.get("accuracy_score"),
                        }
                    )
                    break

    shifts.sort(key=lambda s: s["jump"], reverse=True)
    return shifts[:limit]


def filter_top_issues(
    prosody_issues: list[dict[str, Any]],
    azure_result: dict[str, Any] | None = None,
    word_alignment: list[dict[str, Any]] | None = None,
    word_prosody_issues: list[dict[str, Any]] | None = None,
    ref_azure: dict[str, Any] | None = None,
    prosody_summary: dict[str, Any] | None = None,
    top_k: int = 30,
    focus_k: int = 5,
) -> list[dict[str, Any]]:
    """
    Unified issue ranking (returns ALL deduplicated issues up to top_k, with the
    top focus_k diverse items flagged `is_focus=True`):
      - Returns [] immediately when quality_status == 'invalid' or duration_mismatch == True
      - Indexes EVERY card by exact pair_id / ref_idx / user_idx (fixes repeated word bug!)
      - Uses relative NBest comparison against ref_azure when cached
      - Diversity quota guarantees real phoneme/word/epenthesis errors occupy focus slots
    """
    if prosody_summary:
        if prosody_summary.get("duration_mismatch") or prosody_summary.get("quality_status") == "invalid":
            return []

    pair_by_user_idx: dict[int, dict[str, Any]] = {}
    for pair in (word_alignment or []):
        u_idx = pair.get("user_idx")
        if u_idx is not None:
            pair_by_user_idx[int(u_idx)] = pair

    candidates: list[dict[str, Any]] = []

    if azure_result and azure_result.get("enabled") and azure_result.get("words"):
        for u_idx, w in enumerate(azure_result["words"]):
            err = w.get("error_type") or "None"
            acc = w.get("accuracy_score")
            word = w.get("word", "")
            norm = _norm(word)
            if norm in FILLER_WORDS:
                continue
            u_start = round(float(w.get("offset_sec", 0.0)), 3)
            u_end = round(u_start + float(w.get("duration_sec", 0.3)), 3)
            pair = pair_by_user_idx.get(u_idx)
            r_idx = pair["ref_idx"] if pair else None
            r_start = pair["ref_start_sec"] if pair else u_start
            r_end = pair["ref_end_sec"] if pair else u_end
            pair_id = pair["pair_id"] if pair else f"u-{u_idx}"

            if err == "Omission":
                candidates.append(
                    {
                        "id": f"az-omit-{pair_id}",
                        "pair_id": pair_id,
                        "ref_idx": r_idx,
                        "user_idx": u_idx,
                        "source": "azure",
                        "category": "omission",
                        "severity": "medium",
                        "score": 86.0,
                        "start_sec": r_start,
                        "end_sec": r_end,
                        "user_start_sec": u_start,
                        "user_end_sec": u_end,
                        "title": f"疑似漏词：{word}",
                        "detail": "连续识别模式下漏词检测仅供参考，请点击回听前后上下文确认。",
                        "word": word,
                        "error_type": err,
                        "accuracy_score": acc,
                    }
                )
            elif err == "Insertion":
                candidates.append(
                    {
                        "id": f"az-ins-{pair_id}",
                        "pair_id": pair_id,
                        "ref_idx": r_idx,
                        "user_idx": u_idx,
                        "source": "azure",
                        "category": "insertion",
                        "severity": "medium",
                        "score": 82.0,
                        "start_sec": r_start,
                        "end_sec": r_end,
                        "user_start_sec": u_start,
                        "user_end_sec": u_end,
                        "title": f"疑似多读：{word}",
                        "detail": "检测到原稿之外的音节或单词，请点击回听确认。",
                        "word": word,
                        "error_type": err,
                        "accuracy_score": acc,
                    }
                )
            elif acc is not None and acc < 78:
                weak_phonemes = [
                    p
                    for p in (w.get("phonemes") or [])
                    if p.get("accuracy_score") is not None and p["accuracy_score"] < 72
                ]
                ph_desc_parts = []
                for p in weak_phonemes[:3]:
                    nbest = p.get("nbest_phonemes") or []
                    ph_name = (p.get("phoneme") or "").strip()
                    alt = next((x for x in nbest if x.get("phoneme") and x["phoneme"] != ph_name and x.get("score") is not None), None)
                    tgt_nb = next((x for x in nbest if (x.get("phoneme") or "").strip() == ph_name and x.get("score") is not None), None)
                    if alt and tgt_nb and float(alt["score"]) - float(tgt_nb["score"]) >= 10.0:
                        ph_desc_parts.append(f"/{ph_name}/ ({int(p['accuracy_score'])}, 疑似偏近/{alt['phoneme']}/)")
                    else:
                        ph_desc_parts.append(f"/{ph_name}/ ({int(p['accuracy_score'])})")
                detail = f"单词发音得分 {int(acc)}。"
                if ph_desc_parts:
                    detail += f" 薄弱音素：{', '.join(ph_desc_parts)}。"
                hint = REDUCTION_HINT_WORDS.get(norm)
                if hint:
                    detail += f"（提示：{hint}）"
                # Smooth curve: avoid the old 55-point cliff between acc=59 (95.0) and acc=60 (40.0)
                base_score = 95.0 if acc < 60 else max(68.0, 90.0 - (float(acc) - 60.0) * 0.9)
                if hint:
                    base_score *= 0.65
                candidates.append(
                    {
                        "id": f"az-word-{pair_id}",
                        "pair_id": pair_id,
                        "ref_idx": r_idx,
                        "user_idx": u_idx,
                        "source": "azure",
                        "category": "pronunciation_severe" if (acc < 60 and not hint) else "pronunciation",
                        "severity": "medium" if hint else ("high" if acc < 60 else "medium"),
                        "score": round(base_score, 1),
                        "start_sec": r_start,
                        "end_sec": r_end,
                        "user_start_sec": u_start,
                        "user_end_sec": u_end,
                        "title": f"发音待优化：{word}（{int(acc)}分）" + (" · 常见弱读" if hint else ""),
                        "detail": detail,
                        "word": word,
                        "error_type": err,
                        "accuracy_score": acc,
                        "is_reduction_hint": bool(hint),
                    }
                )

        candidates.extend(_extract_epenthetic_stop_issues(azure_result["words"], pair_by_user_idx, ref_azure=ref_azure))
        candidates.extend(_extract_vowel_micro_issues(azure_result["words"], pair_by_user_idx, ref_azure=ref_azure))

    if word_prosody_issues:
        candidates.extend(word_prosody_issues)
    elif not (azure_result and azure_result.get("enabled")):
        candidates.extend(prosody_issues)

    candidates.sort(key=lambda x: x.get("score", 0.0), reverse=True)

    # Diversity quota: prevent one prosody category (e.g. function-word over_stress)
    # from monopolizing all 5 slots and burying real phoneme/word issues.
    max_per_category = {
        "word_over_stress": 2,
        "word_under_stress": 2,
    }
    cat_counts: dict[str, int] = {}
    seen_pair: set[tuple[str, str]] = set()
    seen_word: set[str] = set()
    seen_ids: set[str] = set()
    selected: list[dict[str, Any]] = []

    def _try_add(item: dict[str, Any], enforce_quota: bool, is_focus: bool, allow_same_word: bool = False) -> bool:
        item_id = item.get("id") or ""
        if item_id in seen_ids:
            return False
        word_key = _norm(item.get("word") or "")
        cat_key = item.get("category") or ""
        if enforce_quota and cat_key in max_per_category:
            if cat_counts.get(cat_key, 0) >= max_per_category[cat_key]:
                return False
        if word_key:
            if (word_key, cat_key) in seen_pair:
                return False
            if not allow_same_word and word_key in seen_word:
                return False
            seen_pair.add((word_key, cat_key))
            seen_word.add(word_key)
        seen_ids.add(item_id)
        cat_counts[cat_key] = cat_counts.get(cat_key, 0) + 1
        enriched = dict(item)
        enriched["is_focus"] = is_focus
        selected.append(enriched)
        return True

    # Pass 1: select up to focus_k diverse high-priority items
    for item in candidates:
        _try_add(item, enforce_quota=True, is_focus=True)
        if len(selected) >= focus_k:
            break

    # Pass 2: backfill focus_k if fewer than focus_k diverse items exist
    if len(selected) < focus_k:
        for item in candidates:
            _try_add(item, enforce_quota=False, is_focus=True)
            if len(selected) >= focus_k:
                break

    # Pass 3: include all remaining actionable issues (marked is_focus=False) up to top_k
    if len(selected) < top_k:
        for item in candidates:
            _try_add(item, enforce_quota=False, is_focus=False, allow_same_word=True)
            if len(selected) >= top_k:
                break

    selected.sort(key=lambda x: x.get("start_sec", 0.0))
    return selected


def build_coaching_prompt(
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any],
    top_issues: list[dict[str, Any]],
    azure_result: dict[str, Any] | None = None,
    word_alignment: list[dict[str, Any]] | None = None,
    ref_azure: dict[str, Any] | None = None,
    audio_clip_labels: list[str] | None = None,
) -> str:
    """V1.1.1 coaching prompt with quality status, duration mismatch flags, and strict evidence rules."""
    word_prosody_evidence = []
    for p in (word_alignment or []):
        if p.get("diagnosis") or (p.get("delta_db") is not None and abs(p["delta_db"]) >= 2.5):
            word_prosody_evidence.append(
                {
                    "pair_id": p.get("pair_id"),
                    "word": p.get("word"),
                    "is_function_word": p.get("is_function_word"),
                    "ref_rel_db": p.get("ref_rel_db"),
                    "user_rel_db": p.get("user_rel_db"),
                    "delta_db": p.get("delta_db"),
                    "delta_st": p.get("delta_st"),
                    "dur_ratio": p.get("dur_ratio"),
                    "diagnosis": p.get("diagnosis"),
                }
            )

    phoneme_evidence = []
    if azure_result and azure_result.get("enabled"):
        for w in (azure_result.get("words") or []):
            dev_list = []
            for ph in (w.get("phonemes") or []):
                nbest = ph.get("nbest_phonemes") or []
                target = ph.get("phoneme", "")
                sc = ph.get("accuracy_score")
                top_alt = next((x for x in nbest if x.get("phoneme") and x["phoneme"] != target and x.get("score") is not None), None)
                tgt_nb = next((x for x in nbest if (x.get("phoneme") or "").strip() == target and x.get("score") is not None), None)
                margin_ok = bool(top_alt and tgt_nb and float(top_alt["score"]) - float(tgt_nb["score"]) >= 10.0)
                if (sc is not None and sc < 72) or margin_ok:
                    dev_list.append(
                        {
                            "target_ipa": target,
                            "score": sc,
                            "nbest": nbest[:3],
                        }
                    )
            if dev_list:
                phoneme_evidence.append(
                    {
                        "word": w.get("word"),
                        "word_score": w.get("accuracy_score"),
                        "error_type": w.get("error_type"),
                        "phoneme_deviations": dev_list,
                    }
                )

    pair_by_user_idx = {
        int(p["user_idx"]): p
        for p in (word_alignment or [])
        if p.get("user_idx") is not None
    }
    epenthesis_patterns = [
        {
            "title": i.get("title"),
            "occurrences": i.get("occurrences"),
        }
        for i in top_issues
        if i.get("category") == "epenthesis_stop" and i.get("occurrences")
    ]
    relative_nbest_shifts = (
        _extract_relative_nbest_shifts(azure_result.get("words") or [], pair_by_user_idx, ref_azure=ref_azure)
        if (azure_result and azure_result.get("enabled"))
        else []
    )

    focus_issues = [i for i in top_issues if i.get("is_focus", True)][:6] or top_issues[:6]
    diagnostic_payload = {
        "material": title,
        "quality_status": prosody_summary.get("quality_status", "ok"),
        "duration_mismatch": bool(prosody_summary.get("duration_mismatch")),
        "duration_ratio": prosody_summary.get("duration_ratio"),
        "duration_warning": prosody_summary.get("duration_warning"),
        "pitch_range_st": {
            "ref": prosody_summary.get("ref_pitch_range_st"),
            "user": prosody_summary.get("user_pitch_range_st"),
        },
        "azure_overall": {
            "accuracy": azure_result.get("accuracy_score") if azure_result else None,
            "fluency": azure_result.get("fluency_score") if azure_result else None,
            "prosody": azure_result.get("prosody_score") if azure_result else None,
            "completeness": azure_result.get("completeness_score") if azure_result else None,
        }
        if azure_result and azure_result.get("enabled")
        else None,
        "total_detected_issues": len(top_issues),
        "top_issues": [
            {
                "pair_id": i.get("pair_id"),
                "source": i.get("source"),
                "category": i.get("category"),
                "word": i.get("word"),
                "title": i.get("title"),
                "metrics": i.get("metrics"),
                "phoneme_deviation": i.get("phoneme_deviation"),
            }
            for i in focus_issues
        ],
        "epenthesis_patterns": epenthesis_patterns,
        "relative_nbest_shifts_hypothesis": relative_nbest_shifts,
        "word_prosody_deltas": word_prosody_evidence[:12],
        "azure_nbest_phonemes": phoneme_evidence[:12],
    }

    payload_json = json.dumps(diagnostic_payload, ensure_ascii=False, indent=2)

    audio_section = ""
    if audio_clip_labels:
        joined = "\n".join(f"- {lbl}" for lbl in audio_clip_labels)
        audio_section = (
            "\n### 本次附带的 1–2 秒原声/模仿切片（必须亲耳细听对比）\n"
            f"{joined}\n"
            "**反客套铁律**：禁止因为“大体能听懂”就夸奖“发音清晰自然”。请直接带着下方的 Azure 偏移线索去听切片，"
            "判断说话人是下巴没张开、少卷舌、多加了 /ə/ 拖音、喉部紧张，还是语速太快滑过去；"
            "如果**亲耳听感与 Azure 分数明显冲突**（例如 Azure 给了 95+ 但你明显听到少卷舌/读歪，或 Azure 给了低分但听感完全自然），"
            "请在对应卡片的 `disagreement` 字段诚实注明分歧。\n"
        )

    mode_note = (
        "注意：你同时收到了 **1–2 秒双轨音频切片 + 客观声学/音素 JSON**。"
        if audio_clip_labels
        else "注意：你只读到了文字和客观声学/音素 JSON，并没有直接听到录音，所有 NBest 偏移必须作为“试听假设”表达。"
    )

    return f"""你是一位经验丰富、极其克制、说话像真人私教的美音教练。{mode_note}

请严格遵守以下规则：
1. 若 `quality_status` 为 `invalid` 或 `duration_mismatch` 为 `true`，`cards` 返回空数组 `[]`，在 `summary` 里提示重录或截取单遍。
2. **抓大放小**：只选 **0–3 个最优先的可行动问题**（优先抓跨词重复出现的习惯，如 `epenthesis_patterns` 里的未失去爆破/多余插音），宁缺毋滥。
3. **禁止纯学术语言学黑话**（如“舌前部抬高至硬腭”“清齿龈擦音”“圆唇后高松元音”），必须翻译成**手指 / 牙缝 / 嘴唇 / 喉结震动 / 手背气流**等普通人立刻能自检的体感锚点。
4. 忽略自然思考填充词（`uh` / `um` / `and uh`）及常见自然弱读（`towards` / `gonna`）。
5. 把 Azure 的偏移向量当**首要听诊线索**（禁止无脑夸“读得很清晰”），但不要把 `NBestPhonemes` 吹成“绝对证实的舌位错误”。
{audio_section}
### 练习材料：{title}
> {transcript.strip() or "（未填写原稿，请仅依据韵律指标给出建议）"}

### 声学与音素诊断 JSON 载荷
```json
{payload_json}
```

### 请严格只输出一个 ```json 代码块（不要夹杂长篇客套话），格式如下：
```json
{{
  "summary": "一句话总评（当前最值得改的 1 个核心重点）",
  "cards": [
    {{
      "word": "单词或词组（如 development jobs 或 tailing）",
      "vector": "偏移向量或现象（如 /eɪ/ → /ɛ/ 或 /t/ → ‿/ə/）",
      "perceived_error": "① 听感偏差：一句话说人话（例：你把 tailing 里的 /eɪ/ 读窄成 /ɛ/，听起来像 telling）",
      "physical_anchor": "② 体感触点锚点：必须可自我验证（例：两根手指竖放嘴前 / 手指贴喉结感受震动 / 手背感受冷风）",
      "l1_trap": "③ 汉语母语排雷：点破具体哪个中文习惯在捣乱",
      "minimal_pairs": [
        {{"a": "tell", "b": "tail", "tip": "夸大对比第二个音的滑动"}},
        {{"a": "sell", "b": "sale", "tip": "保持嘴角向两边拉开收紧"}}
      ],
      "disagreement": "（可选）若亲耳听感与 Azure 判定有明显分歧才写，否则留空字符串"
    }}
  ]
}}
```
"""


def build_next_story_prompt(
    transcript: str,
    top_issues: list[dict[str, Any]],
    recent_mistakes: list[str] | None = None,
) -> str:
    focus_issues = [i for i in top_issues if i.get("is_focus", True)][:5] or top_issues[:5]
    weak_points = [item["title"] for item in focus_issues]
    if recent_mistakes:
        for m in recent_mistakes:
            if m not in weak_points:
                weak_points.append(m)
    weak_text = "\n".join(f"- {w}" for w in weak_points[:4]) or "- 重音起伏、功能词弱读、连读节奏"

    return f"""你是一位美音口语私教。请根据我最近练习中暴露的薄弱点，为我写一段**适合朗读模仿的 30 秒微故事（约 65–85 个英文词）**。

### 参考风格（上一篇材料）：
> {transcript.strip() or "（无）"}

### 需要重点埋入的 1–2 个训练目标：
{weak_text}

### 要求：
1. 地道美式日常口语风格，情绪自然有起伏，方便我练重音和语调。
2. 自然融入核心训练目标（复现 2 次即可，不要硬塞）。
3. 输出格式：
   - **微故事正文**（纯英文，方便导入 ElevenLabs 或找参考音）
   - **中文大意**
   - **刻意埋点说明**
"""


def _render_coaching_feedback_md(feedback_markdown: str) -> str:
    """Convert structured 4-field Gemini coaching JSON into clean readable Markdown for SiYuan."""
    raw = (feedback_markdown or "").strip()
    if not raw:
        return "_（尚未生成 AI 点评）_"
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, re.I)
    cand = m.group(1).strip() if m else (raw if raw.startswith("{") else "")
    if cand:
        try:
            obj = json.loads(cand)
            if isinstance(obj, dict) and isinstance(obj.get("cards"), list):
                lines: list[str] = []
                summary = str(obj.get("summary") or "").strip()
                if summary:
                    lines.append(f"> **总评**：{summary}")
                    lines.append("")
                for idx, card in enumerate(obj["cards"], 1):
                    if not isinstance(card, dict):
                        continue
                    target = str(card.get("target") or f"要点 {idx}").strip()
                    lines.append(f"#### {idx}. `{target}`")
                    if card.get("auditory_gap"):
                        lines.append(f"- **听感偏差**：{card['auditory_gap']}")
                    if card.get("physical_anchor"):
                        lines.append(f"- **👄 唇舌与体感动作**：{card['physical_anchor']}")
                    if card.get("l1_pitfall"):
                        lines.append(f"- **🇨🇳 中文习惯排雷**：{card['l1_pitfall']}")
                    pairs = card.get("minimal_pairs") or []
                    if pairs:
                        pair_txts = []
                        for p in pairs:
                            if isinstance(p, dict):
                                a = str(p.get("a") or "").strip()
                                b = str(p.get("b") or "").strip()
                                contrast = str(p.get("contrast") or "").strip()
                                if a and b:
                                    pair_txts.append(f"`{a}` ↔ `{b}`" + (f"（{contrast}）" if contrast else ""))
                            elif isinstance(p, str) and p.strip():
                                pair_txts.append(f"`{p.strip()}`")
                        if pair_txts:
                            lines.append(f"- **🔁 最小对立词自测**：{' ； '.join(pair_txts)}")
                    if card.get("disagreement"):
                        lines.append(f"- **补充说明**：{card['disagreement']}")
                    lines.append("")
                return "\n".join(lines).strip()
        except Exception:
            pass
    return raw


def _format_phoneme_and_word_issues(
    top_issues: list[dict[str, Any]],
    azure_result: dict[str, Any] | None = None,
) -> list[str]:
    """
    Extract ONLY phoneme/pronunciation/word issues (explicitly excluding prosody/DTW noise).
    """
    lines: list[str] = []
    # 1. Explicit phoneme & pronunciation issues (excluding prosody)
    non_prosody = [
        i for i in (top_issues or [])
        if i.get("source") in ("azure", "phoneme") or i.get("category") in ("epenthesis_stop", "phoneme_micro", "pronunciation", "pronunciation_severe")
    ]
    for it in non_prosody[:10]:
        lines.append(f"- **{it.get('title', '发音问题')}**：{it.get('detail', '')}")

    # 2. Low-scoring words & phonemes directly from Azure if not already covered
    if azure_result and azure_result.get("enabled"):
        low_word_items: list[str] = []
        for w in (azure_result.get("words") or []):
            word = str(w.get("word") or "").strip()
            if not word:
                continue
            sc = w.get("accuracy_score")
            err = w.get("error_type") or "None"
            low_phs = [
                f"`/{p.get('phoneme')}/` ({int(round(float(p['accuracy_score'])))}分)"
                for p in (w.get("phonemes") or [])
                if p.get("accuracy_score") is not None and float(p["accuracy_score"]) < 80
            ]
            if err == "Omission":
                low_word_items.append(f"`{word}`（漏读）")
            elif (sc is not None and float(sc) < 85) or low_phs:
                ipa = f" `/{w['canonical_ipa'].strip('/')}/`" if w.get("canonical_ipa") else ""
                sc_str = f" {int(round(float(sc)))}分" if sc is not None else ""
                ph_str = f" · 偏低音标：{'、'.join(low_phs)}" if low_phs else ""
                low_word_items.append(f"`{word}`{ipa}{sc_str}{ph_str}")
        if low_word_items:
            lines.append("- **低分词与音标明细**：" + " ； ".join(low_word_items[:12]))

    return lines


def build_siyuan_chapter_header(
    date_str: str,
    title: str,
    transcript: str,
    common_habits: list[dict[str, Any]] | None = None,
    frequent_mistakes: list[dict[str, Any]] | None = None,
    guide: dict[str, Any] | None = None,
) -> str:
    """
    Top section of a daily chapter note:
    1) Cross-section common phoneme/word weaknesses (front and center!)
    2) Original passage transcript
    3) Native reading guide key traps (if available)
    """
    parts = [f"# {date_str} · {title}", ""]

    # Cross-section common issues FIRST so learner sees recurring patterns across chapters
    common_lines: list[str] = []
    for h in (common_habits or [])[:5]:
        t_ipa = h.get("target_ipa") or ""
        a_ipa = h.get("actual_ipa") or ""
        cnt = h.get("count") or 0
        examples = h.get("examples") or []
        ex_str = f"（常见词：{', '.join(f'`{e}`' for e in examples[:4])}）" if examples else ""
        if t_ipa and a_ipa:
            common_lines.append(f"- **音标偏移 `/{t_ipa}/ → /{a_ipa}/`**（近期 {cnt} 次）{ex_str}")
        elif t_ipa:
            common_lines.append(f"- **薄弱音标 `/{t_ipa}/`**（近期 {cnt} 次）{ex_str}")

    for m in (frequent_mistakes or [])[:5]:
        cat = str(m.get("category") or "")
        if "stress" in cat or "pitch" in cat or "prosody" in cat:
            continue
        label = str(m.get("label") or "").strip()
        cnt = m.get("count") or 0
        if label:
            common_lines.append(f"- **高频问题**：{label}（累计 {cnt} 次）")

    if common_lines:
        parts.extend(["## 跨部分共性问题（优先盯死）", *common_lines, ""])

    parts.extend(
        [
            "## 原稿片段",
            f"> {transcript.strip() or '（未填写）'}",
            "",
        ]
    )

    # Optional Study Guide native overview & key pronunciation traps
    ai_parsed = ((guide or {}).get("ai_guide") or {}).get("parsed") or {}
    if isinstance(ai_parsed, dict):
        traps = ai_parsed.get("key_traps") or []
        focus_words = ai_parsed.get("focus_words") or []
        if traps or focus_words:
            parts.append("## 本段重点词汇与发音陷阱")
            for t in traps[:5]:
                if isinstance(t, dict) and t.get("phrase"):
                    tp = t.get("type") or "要点"
                    parts.append(f"- **[{tp}] `{t['phrase']}`**：{t.get('tip', '')}")
            if focus_words:
                fw_txts = [
                    f"`{fw.get('word', '')}` {fw.get('ipa', '')}" + (f"（{fw.get('drill', '')}）" if fw.get("drill") else "")
                    for fw in focus_words[:5]
                    if isinstance(fw, dict) and fw.get("word")
                ]
                if fw_txts:
                    parts.append("- **先练难词**：" + " ； ".join(fw_txts))
            parts.append("")

    return "\n".join(parts).strip()


def build_siyuan_drill_section(
    sentence_text: str,
    azure_result: dict[str, Any] | None,
    top_issues: list[dict[str, Any]],
    gemini_verdict: str = "",
    gemini_fixes: list[str] | None = None,
    lip_shape: str = "",
    tongue_pos: str = "",
    coach_script: str = "",
    time_label: str = "",
) -> str:
    """Clean Markdown section for a single-sentence drill synced to SiYuan (no prosody metrics)."""
    snippet = sentence_text.strip()
    short_head = snippet[:42] + ("..." if len(snippet) > 42 else "")
    stamp = f"（{time_label}）" if time_label else ""
    parts = [f"### 句句精练 · {short_head}{stamp}", "", f"> {snippet}", ""]

    if azure_result and azure_result.get("enabled"):
        acc = azure_result.get("accuracy_score", "-")
        flu = azure_result.get("fluency_score", "-")
        parts.append(f"- **词级准确 / 流利**：准确 `{acc}` · 流利 `{flu}`")

    pw_lines = _format_phoneme_and_word_issues(top_issues, azure_result)
    if pw_lines:
        parts.extend(["", "#### 音标与单词问题", *pw_lines])

    if gemini_verdict or (gemini_fixes and len(gemini_fixes) > 0):
        parts.extend(["", "#### AI 听音点评与改法"])
        if gemini_verdict:
            parts.append(f"- **总评**：{gemini_verdict.strip()}")
        for fx in (gemini_fixes or []):
            if str(fx).strip():
                parts.append(f"- **改进动作**：{str(fx).strip()}")

    if lip_shape or tongue_pos or coach_script:
        parts.extend(["", "#### 唇形与舌位指导"])
        if lip_shape:
            parts.append(f"- **👄 唇形**：{lip_shape.strip()}")
        if tongue_pos:
            parts.append(f"- **👅 舌位**：{tongue_pos.strip()}")
        if coach_script:
            parts.append(f"- **🎙️ 私教示范要点**：{coach_script.strip()}")

    return "\n".join(parts).strip()


def build_siyuan_markdown(
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any],
    top_issues: list[dict[str, Any]],
    feedback_markdown: str,
    next_story_markdown: str = "",
    azure_result: dict[str, Any] | None = None,
    time_label: str = "",
) -> str:
    """
    Clean full-take review section for SiYuan:
    - Excludes DTW/prosody metrics & prosody-only items.
    - Focuses on phoneme/word issues + full structured AI coaching feedback.
    """
    stamp = f" · {time_label}" if time_label else ""
    parts = [f"### 整段复盘{stamp}", ""]

    if azure_result and azure_result.get("enabled"):
        parts.append(
            f"- **词级评分**：准确 `{azure_result.get('accuracy_score', '-')}` · "
            f"流利 `{azure_result.get('fluency_score', '-')}` · "
            f"完整 `{azure_result.get('completeness_score', '-')}`"
        )
        parts.append("")

    pw_lines = _format_phoneme_and_word_issues(top_issues, azure_result)
    parts.append("#### 音标与单词问题")
    parts.extend(pw_lines if pw_lines else ["- 本次无明显音标或单词错误"])
    parts.append("")

    parts.append("#### AI 教练深度点评")
    parts.append(_render_coaching_feedback_md(feedback_markdown))

    if next_story_markdown.strip():
        parts.extend(["", "#### 下期定制练习稿", next_story_markdown.strip()])

    return "\n".join(parts).strip() + "\n"
