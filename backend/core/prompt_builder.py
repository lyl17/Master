from __future__ import annotations

from typing import Any


def filter_top_issues(
    prosody_issues: list[dict[str, Any]],
    azure_result: dict[str, Any] | None = None,
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """
    Combine optional Azure phoneme/word evaluation with local prosody issues,
    keeping only the top K most salient issues ("抓大放小").
    """
    combined: list[dict[str, Any]] = []

    if azure_result and azure_result.get("enabled") and azure_result.get("words"):
        for w in azure_result["words"]:
            err = w.get("error_type") or "None"
            acc = w.get("accuracy_score")
            word = w.get("word", "")
            start_sec = round(float(w.get("offset_sec", 0.0)), 2)
            end_sec = round(start_sec + float(w.get("duration_sec", 0.3)), 2)

            if err == "Omission":
                combined.append(
                    {
                        "id": f"az-omit-{word}-{start_sec}",
                        "source": "azure",
                        "category": "omission",
                        "severity": "high",
                        "score": 100.0,
                        "start_sec": start_sec,
                        "end_sec": end_sec,
                        "title": f"漏词：{word}",
                        "detail": "Azure 检测到该单词可能被吞掉或未读出，建议结合波形回听确认。",
                        "word": word,
                        "error_type": err,
                        "accuracy_score": acc,
                    }
                )
            elif err == "Insertion":
                combined.append(
                    {
                        "id": f"az-ins-{word}-{start_sec}",
                        "source": "azure",
                        "category": "insertion",
                        "severity": "medium",
                        "score": 82.0,
                        "start_sec": start_sec,
                        "end_sec": end_sec,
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
                weak_str = ", ".join(
                    f"/{p['phoneme']}/ ({int(p['accuracy_score'])})"
                    for p in weak_phonemes[:3]
                )
                detail = f"单词发音得分 {int(acc)}。"
                if weak_str:
                    detail += f" 薄弱音素：{weak_str}。"
                combined.append(
                    {
                        "id": f"az-word-{word}-{start_sec}",
                        "source": "azure",
                        "category": "pronunciation",
                        "severity": "high" if acc < 60 else "medium",
                        "score": round(100.0 - float(acc), 1),
                        "start_sec": start_sec,
                        "end_sec": end_sec,
                        "title": f"发音待优化：{word}（{int(acc)}分）",
                        "detail": detail,
                        "word": word,
                        "error_type": err,
                        "accuracy_score": acc,
                    }
                )

        # Rank Azure issues highest first, leave up to 2 slots for standout prosody issues
        combined.sort(key=lambda x: x["score"], reverse=True)
        azure_top = combined[: max(3, top_k - 2)]
        prosody_top = sorted(prosody_issues, key=lambda x: x.get("score", 0), reverse=True)[: max(1, top_k - len(azure_top))]
        merged = azure_top + prosody_top
        merged.sort(key=lambda x: x.get("start_sec", 0.0))
        return merged[:top_k]

    # Pure local mode
    return sorted(prosody_issues, key=lambda x: x.get("start_sec", 0.0))[:top_k]


def build_coaching_prompt(
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any],
    top_issues: list[dict[str, Any]],
    azure_result: dict[str, Any] | None = None,
) -> str:
    issue_lines = []
    for i, item in enumerate(top_issues, 1):
        tag = "Azure音素" if item.get("source") == "azure" else "韵律曲线"
        issue_lines.append(
            f"{i}. [{tag}] {item['title']}（{item['start_sec']:.2f}s–{item['end_sec']:.2f}s）：{item['detail']}"
        )
    issues_block = "\n".join(issue_lines) if issue_lines else "（暂未检测到显著异常点，请重点关注整体连读与节奏。）"

    azure_block = ""
    if azure_result and azure_result.get("enabled"):
        azure_block = (
            f"\n- Azure 总体得分：准确度 {azure_result.get('accuracy_score', 'N/A')} / "
            f"流利度 {azure_result.get('fluency_score', 'N/A')} / "
            f"韵律度 {azure_result.get('prosody_score', 'N/A')} / "
            f"完整度 {azure_result.get('completeness_score', 'N/A')}"
        )

    return f"""你是一位经验丰富的美音教练，擅长用简单直白、抓大放小的方法帮中文母语者快速纠音。

请根据以下【材料原稿】与【客观声学对比数据】，为我输出一份精炼、可立刻照着练的纠音点评（不要吹毛求疵，只抓最影响听感的 3–5 个核心点）。

### 练习材料：{title}
> {transcript.strip() or "（未填写原稿，请仅依据韵律指标给出建议）"}

### 声学对比摘要
- 参考时长：{prosody_summary.get('ref_duration', 0):.2f}s | 我的时长：{prosody_summary.get('user_duration', 0):.2f}s（比例 {prosody_summary.get('duration_ratio', 1.0):.2f}x）
- 音高波动范围：参考 {prosody_summary.get('ref_pitch_range_st', 0):.1f} 半音 vs 我 {prosody_summary.get('user_pitch_range_st', 0):.1f} 半音
- DTW 对齐后音高趋势相关系数：{prosody_summary.get('pitch_correlation', 'N/A')} | 平均绝对偏差：{prosody_summary.get('pitch_mae_st', 'N/A')} 半音{azure_block}

### 系统筛出的 Top 核心问题
{issues_block}

### 请按以下结构输出 Markdown：
1. **一句话总评**（先肯定做得好的地方，再点出最核心的 1 个差距）
2. **Top 3–5 优先纠音点**（说明：具体怎么错的 → 正确的嘴型/重音/弱读感觉 → 1 个 5 秒钟就能跟读的对比小口诀）
3. **重音与连读标注重排**（把原稿抄一遍，用**大写加粗**标出核心重音词，用 `_` 标出关键连读/弱读位置）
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
        f"- **[{ 'Azure' if i.get('source') == 'azure' else '韵律' }] {i['title']}** ({i['start_sec']:.2f}s–{i['end_sec']:.2f}s)：{i['detail']}"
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
