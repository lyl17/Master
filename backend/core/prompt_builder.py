from __future__ import annotations

import json
import re
from typing import Any

IPA_VOWEL_CHARS = set("iɪeɛæɑɒɔʊuʌəɜɚɝɐɨʉɯɤoœøa")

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

            flagged = False
            if use_relative and delta_m is not None and delta_a is not None:
                if float(ref_phonemes[p_idx]["accuracy_score"]) >= 80.0 and delta_a >= 15.0 and (user_margin or 0) >= 10.0 and delta_m >= 15.0:
                    flagged = True
            else:
                low_vowel = float(ph_score) < 72.0
                strong_shift = (user_margin is not None and user_margin >= 12.0 and float(ph_score) < 82.0)
                if low_vowel or strong_shift:
                    flagged = True

            if flagged:
                rank_val = (100.0 - float(ph_score)) + (12.0 if (delta_m or 0) >= 15 else 0.0)
                if best_deviation is None or rank_val > best_deviation["rank"]:
                    best_deviation = {
                        "rank": rank_val,
                        "target": target_ph,
                        "score": ph_score,
                        "actual": alt_ph if (user_margin is not None and user_margin >= 10.0) else None,
                        "actual_score": alt_sc if (user_margin is not None and user_margin >= 10.0) else None,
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
                    "score": round(min(74.0, 38.0 + best_deviation["rank"] * 0.65), 1),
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


def filter_top_issues(
    prosody_issues: list[dict[str, Any]],
    azure_result: dict[str, Any] | None = None,
    word_alignment: list[dict[str, Any]] | None = None,
    word_prosody_issues: list[dict[str, Any]] | None = None,
    ref_azure: dict[str, Any] | None = None,
    prosody_summary: dict[str, Any] | None = None,
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """
    V1.1.1 unified Top 5 ranking:
      - Returns [] immediately when quality_status == 'invalid' or duration_mismatch == True
      - Indexes EVERY card by exact pair_id / ref_idx / user_idx (fixes repeated word bug!)
      - Uses relative NBest comparison against ref_azure when cached
      - Strict deduplication by (word.lower(), category) and avoids duplicate words in Top 5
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
                    alt = next((x for x in nbest if x.get("phoneme") and x["phoneme"] != p.get("phoneme") and x.get("score") is not None), None)
                    if alt and float(alt["score"]) - float(p["accuracy_score"]) >= 10.0:
                        ph_desc_parts.append(f"/{p['phoneme']}/ ({int(p['accuracy_score'])}, 疑似偏近/{alt['phoneme']}/)")
                    else:
                        ph_desc_parts.append(f"/{p['phoneme']}/ ({int(p['accuracy_score'])})")
                detail = f"单词发音得分 {int(acc)}。"
                if ph_desc_parts:
                    detail += f" 薄弱音素：{', '.join(ph_desc_parts)}。"
                hint = REDUCTION_HINT_WORDS.get(norm)
                if hint:
                    detail += f"（提示：{hint}）"
                base_score = 95.0 if acc < 60 else (100.0 - float(acc))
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

        candidates.extend(_extract_vowel_micro_issues(azure_result["words"], pair_by_user_idx, ref_azure=ref_azure))

    if word_prosody_issues:
        candidates.extend(word_prosody_issues)
    elif not (azure_result and azure_result.get("enabled")):
        candidates.extend(prosody_issues)

    candidates.sort(key=lambda x: x.get("score", 0.0), reverse=True)

    seen_pair: set[tuple[str, str]] = set()
    seen_word: set[str] = set()
    selected: list[dict[str, Any]] = []

    for item in candidates:
        word_key = _norm(item.get("word") or "")
        cat_key = item.get("category") or ""
        if word_key:
            if (word_key, cat_key) in seen_pair or word_key in seen_word:
                continue
            seen_pair.add((word_key, cat_key))
            seen_word.add(word_key)
        selected.append(item)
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
                margin_ok = bool(top_alt and sc is not None and float(top_alt["score"]) - float(sc) >= 10.0)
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
            for i in top_issues
        ],
        "word_prosody_deltas": word_prosody_evidence[:12],
        "azure_nbest_phonemes": phoneme_evidence[:12],
    }

    payload_json = json.dumps(diagnostic_payload, ensure_ascii=False, indent=2)

    return f"""你是一位经验丰富且非常克制的美音教练。注意：你只读到了文字和客观声学 JSON，并没有直接听到录音。

请严格遵守以下规则：
1. 若 `quality_status` 为 `invalid` 或 `duration_mismatch` 为 `true`，**不要给出具体纠音结论**，只提示需要重录或截取单遍。
2. 只依据可行动证据给 **0–2 个最优先的练习点**（允许 0 个），不要吹毛求疵。
3. `NBestPhonemes` 只是候选置信分，**不要把它断言为已证实的舌位错误**；只作试听假设。
4. 常见美音弱读/省略（如 `towards`、`gonna`）请客观说明而非误判为错误。

### 练习材料：{title}
> {transcript.strip() or "（未填写原稿，请仅依据韵律指标给出建议）"}

### 声学与音素诊断 JSON 载荷
```json
{payload_json}
```

### 请按以下结构输出 Markdown：
1. **一句话总评**（证据是否充分 + 当前最值得抓的 1 个重点）
2. **0–2 个优先纠音点**（引用 JSON 中的 `delta_db`/`delta_st` 或 `target_ipa → nbest` 假设 → 一个 5 秒练法 → 一次复测标准）
3. **重音与弱读标注重排**（区分「建议重音」与「实测偏差」）
"""


def build_next_story_prompt(
    transcript: str,
    top_issues: list[dict[str, Any]],
    recent_mistakes: list[str] | None = None,
) -> str:
    weak_points = [item["title"] for item in top_issues]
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


def build_siyuan_markdown(
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any],
    top_issues: list[dict[str, Any]],
    feedback_markdown: str,
    next_story_markdown: str = "",
    azure_result: dict[str, Any] | None = None,
) -> str:
    issue_lines = "\n".join(
        f"- **[{i.get('source', 'prosody').upper()}] {i['title']}** ({i['start_sec']:.2f}s–{i['end_sec']:.2f}s)：{i['detail']}"
        for i in top_issues
    ) or "- 暂无显著异常点"

    azure_line = ""
    if azure_result and azure_result.get("enabled"):
        azure_line = (
            f"\n- **Azure 评分**：准确度 `{azure_result.get('accuracy_score', '-')}` / "
            f"流利度 `{azure_result.get('fluency_score', '-')}` / "
            f"韵律度 `{azure_result.get('prosody_score', '-')}` / "
            f"完整度 `{azure_result.get('completeness_score', '-')}`"
        )

    parts = [
        f"# 英语模仿纠音记录：{title}",
        "",
        "## 原稿",
        f"> {transcript.strip() or '（未填写）'}",
        "",
        "## 声学对比摘要",
        f"- **质量状态**：`{prosody_summary.get('quality_status', 'ok')}`",
        f"- **时长对比**：参考 `{prosody_summary.get('ref_duration', 0):.2f}s` vs 我 `{prosody_summary.get('user_duration', 0):.2f}s`（`{prosody_summary.get('duration_ratio', 1.0):.2f}x`）",
        f"- **音高动态范围**：参考 `{prosody_summary.get('ref_pitch_range_st', 0):.1f}` 半音 vs 我 `{prosody_summary.get('user_pitch_range_st', 0):.1f}` 半音",
        f"- **DTW 音高相关性**：`{prosody_summary.get('pitch_correlation', 'N/A')}`（MAE `{prosody_summary.get('pitch_mae_st', 'N/A')}` 半音）{azure_line}",
        "",
        "## 核心问题 Top 5",
        issue_lines,
        "",
        "## 深度点评与复盘",
        feedback_markdown.strip() or "_（尚未填写点评）_",
    ]

    if next_story_markdown.strip():
        parts.extend(["", "## 下期定制练习稿", next_story_markdown.strip()])

    return "\n".join(parts).strip() + "\n"
