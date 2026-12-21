from __future__ import annotations

import json
import re
from typing import Any

# Common American English vowel IPA symbols (for vowel micro-deviation detection)
IPA_VOWEL_CHARS = set("iɪeɛæɑɒɔʊuʌəɜɚɝɐɨʉɯɤoœøa")

# Common American English reduction / dialect variants where Azure lexicon often over-penalizes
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
    ref_word_map: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    V1.1 rule: Even when a word's total score >= 75, flag it if any vowel phoneme
    scores < 72 OR if NBestPhonemes[0] deviates from the target phoneme.
    """
    issues: list[dict[str, Any]] = []
    for w in words:
        err = w.get("error_type") or "None"
        if err in ("Omission", "Insertion"):
            continue
        acc = w.get("accuracy_score")
        if acc is None or acc < 75:
            # Already captured as a word-level pronunciation issue
            continue

        word_str = w.get("word", "")
        norm = _norm(word_str)
        u_start = round(float(w.get("offset_sec", 0.0)), 3)
        u_end = round(u_start + float(w.get("duration_sec", 0.3)), 3)
        rw = ref_word_map.get(norm)
        r_start = rw["ref_start_sec"] if rw else u_start
        r_end = rw["ref_end_sec"] if rw else u_end

        best_deviation: dict[str, Any] | None = None
        for p in (w.get("phonemes") or []):
            target_ph = (p.get("phoneme") or "").strip()
            ph_score = p.get("accuracy_score")
            nbest = p.get("nbest_phonemes") or []
            if not target_ph or ph_score is None:
                continue

            is_vowel = _is_vowel_phoneme(target_ph)
            top_cand = nbest[0] if nbest else None
            top_ph = (top_cand.get("phoneme") or "").strip() if top_cand else ""
            top_sc = float(top_cand.get("score", 0)) if top_cand else 0.0

            deviated = bool(top_ph and top_ph != target_ph and (top_sc > float(ph_score) or top_sc >= 20))
            low_vowel = is_vowel and float(ph_score) < 72.0

            if low_vowel or (is_vowel and deviated):
                severity_score = (100.0 - float(ph_score)) + (12.0 if deviated else 0.0)
                if best_deviation is None or severity_score > best_deviation["rank"]:
                    best_deviation = {
                        "rank": severity_score,
                        "target": target_ph,
                        "score": ph_score,
                        "actual": top_ph if (top_ph and top_ph != target_ph) else None,
                        "actual_score": top_sc if (top_ph and top_ph != target_ph) else None,
                        "nbest": nbest[:3],
                    }

        if best_deviation:
            target = best_deviation["target"]
            p_score = int(best_deviation["score"])
            actual = best_deviation["actual"]
            if actual:
                title = f"元音微偏：{word_str}（/{target}/ 得分 {p_score}，偏近 /{actual}/）"
                detail = (
                    f"单词总分 {int(acc)} 及格，但核心元音 /{target}/ 仅 {p_score} 分，"
                    f"NBest 第一候选实际偏向 /{actual}/。建议重点对比舌位与口型。"
                )
            else:
                title = f"元音微偏：{word_str}（/{target}/ 得分 {p_score}）"
                detail = f"单词总分 {int(acc)} 及格，但元音 /{target}/ 仅 {p_score} 分，建议对比原声把元音发饱满。"

            issues.append(
                {
                    "id": f"ph-micro-{norm}-{u_start}",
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
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """
    V1.1 unified Top 5 ranking & strict deduplication across 4 categories:
      1. Omission / Insertion / severe mispronunciation (word score < 60)
      2. Word-level stress / weak-form prosody deviation (anchored via Parselmouth + Azure)
      3. Word pronunciation needing polish (60 <= score < 78)
      4. Vowel / single-phoneme micro-deviation (word score >= 75, vowel < 72 or NBest shifted)
    Deduplicates strictly by (word.lower(), category) AND avoids duplicate words in Top 5.
    """
    ref_word_map: dict[str, dict[str, Any]] = {}
    for pair in (word_alignment or []):
        k = pair.get("norm") or _norm(pair.get("word", ""))
        if k and k not in ref_word_map:
            ref_word_map[k] = pair

    candidates: list[dict[str, Any]] = []

    if azure_result and azure_result.get("enabled") and azure_result.get("words"):
        for w in azure_result["words"]:
            err = w.get("error_type") or "None"
            acc = w.get("accuracy_score")
            word = w.get("word", "")
            norm = _norm(word)
            u_start = round(float(w.get("offset_sec", 0.0)), 3)
            u_end = round(u_start + float(w.get("duration_sec", 0.3)), 3)
            rw = ref_word_map.get(norm)
            r_start = rw["ref_start_sec"] if rw else u_start
            r_end = rw["ref_end_sec"] if rw else u_end

            if err == "Omission":
                candidates.append(
                    {
                        "id": f"az-omit-{norm}-{u_start}",
                        "source": "azure",
                        "category": "omission",
                        "severity": "high",
                        "score": 100.0,
                        "start_sec": r_start,
                        "end_sec": r_end,
                        "user_start_sec": u_start,
                        "user_end_sec": u_end,
                        "title": f"漏词：{word}",
                        "detail": "Azure 检测到该单词可能被吞掉或未读出，点击回听前后上下文确认。",
                        "word": word,
                        "error_type": err,
                        "accuracy_score": acc,
                    }
                )
            elif err == "Insertion":
                candidates.append(
                    {
                        "id": f"az-ins-{norm}-{u_start}",
                        "source": "azure",
                        "category": "insertion",
                        "severity": "medium",
                        "score": 88.0,
                        "start_sec": r_start,
                        "end_sec": r_end,
                        "user_start_sec": u_start,
                        "user_end_sec": u_end,
                        "title": f"多读/加音：{word}",
                        "detail": "Azure 检测到原稿中不存在的音节或单词。",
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
                    top_alt = nbest[0]["phoneme"] if nbest and nbest[0].get("phoneme") != p.get("phoneme") else None
                    if top_alt:
                        ph_desc_parts.append(f"/{p['phoneme']}/ ({int(p['accuracy_score'])}, 偏近/{top_alt}/)")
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
                        "id": f"az-word-{norm}-{u_start}",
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

        # Category 4: Vowel / phoneme micro-deviation even when word score >= 75
        candidates.extend(_extract_vowel_micro_issues(azure_result["words"], ref_word_map))

    # Category 2: Word-level stress / weak-form prosody deviations
    if word_prosody_issues:
        candidates.extend(word_prosody_issues)
    elif not (azure_result and azure_result.get("enabled")):
        # Pure-local fallback when Azure is not active
        candidates.extend(prosody_issues)

    # Sort highest priority first, then strictly deduplicate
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
    """
    V1.1 upgraded coaching prompt: embeds structured JSON diagnostic payload containing
    word-level delta_db / delta_st / dur_ratio and Azure NBestPhonemes substitutions.
    """
    # Collect word-level prosody evidence for flagged or high-delta words
    word_prosody_evidence = []
    for p in (word_alignment or []):
        if p.get("diagnosis") or (p.get("delta_db") is not None and abs(p["delta_db"]) >= 2.5):
            word_prosody_evidence.append(
                {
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

    # Collect NBest phoneme deviations
    phoneme_evidence = []
    if azure_result and azure_result.get("enabled"):
        for w in (azure_result.get("words") or []):
            dev_list = []
            for ph in (w.get("phonemes") or []):
                nbest = ph.get("nbest_phonemes") or []
                target = ph.get("phoneme", "")
                sc = ph.get("accuracy_score")
                if (sc is not None and sc < 75) or (nbest and nbest[0].get("phoneme") != target):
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
        "duration_ratio": prosody_summary.get("duration_ratio"),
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
        "top_5_issues": [
            {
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

    return f"""你是一位经验丰富的美音教练，擅长用简单直白、抓大放小的方法帮中文母语者快速纠音。

请严格基于以下【材料原稿】与【客观声学对比 JSON 证据】（包含词级 `delta_db` / `delta_st` / `dur_ratio` 与 Azure IPA `NBestPhonemes` 实际替代音素），为我输出一份精炼、可立刻照着练的纠音点评。不要凭空猜测，若属于常见美音弱读/省略（如 `towards`、`gonna`），请客观说明而非误判为错误。

### 练习材料：{title}
> {transcript.strip() or "（未填写原稿，请仅依据韵律指标给出建议）"}

### 声学与音素诊断 JSON 载荷
```json
{payload_json}
```

### 请按以下结构输出 Markdown：
1. **一句话总评**（先肯定优势，再点出最影响听感的 1 个核心差距）
2. **Top 3–5 优先纠音点**（引用 JSON 中的 `delta_db`/`delta_st` 或 `target_ipa -> nbest` 实际偏差 → 给出正确嘴型/重音/弱读感觉 → 1 个 5 秒钟就能跟读的对比小口诀）
3. **重音与弱读标注重排**（把原稿抄一遍，用**大写加粗**标出核心重音词，用 `_` 标出关键连读/弱读位置）
4. **下一轮录音前的 1 个唯一目标**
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
    weak_text = "\n".join(f"- {w}" for w in weak_points[:8]) or "- 重音起伏、功能词弱读、连读节奏"

    return f"""你是一位美音口语私教。请根据我最近练习中暴露的薄弱点，为我写一段**适合朗读模仿的 30 秒微故事（约 65–85 个英文词）**。

### 参考风格（上一篇材料）：
> {transcript.strip() or "（无）"}

### 需要重点埋入并反复训练的薄弱点：
{weak_text}

### 要求：
1. 地道美式日常口语风格，情绪自然有起伏，方便我练重音和语调。
2. 自然融入上述薄弱发音/词组/弱读节奏，每个重点至少出现 2 次。
3. 输出格式：
   - **微故事正文**（纯英文，方便我直接丢进 ElevenLabs 或找参考音）
   - **中文大意**
   - **刻意埋点说明**（列出你埋了哪些训练目标及朗读提示）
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
