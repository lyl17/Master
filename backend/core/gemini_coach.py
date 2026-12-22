from __future__ import annotations

import json
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from backend.core.audio_utils import ensure_ffmpeg
from backend.plugins import llm_client

PERSONAL_PROFILE_TEXT = """学习者的 4 大个人高频弱点（请重点听辨并如实反馈）：
1. ⭐ 元音后 R 化容易不卷舌（含弱读 /ər/ 如 for，以及美音 /ɪr/ 实际偏紧长 /iːr/）
2. ⭐ /z/ 容易读成 /dz/（但拼写本身带 d 如 words/needs 读 /dz/ 是对的）
3. ⭐ Light L 舌尖不到位 / Dark L 读成“欧”或丢掉
4. ⭐ 双元音 /aɪ/ 开口度与滑音不够（以及 /eɪ/ /oʊ/ /aʊ/ 滑音、/æ/ 张口度、短松 /ʊ/ 放松偏央元音 /ə/ 不撅嘴）"""


def _extract_json(raw: str) -> dict[str, Any] | None:
    text = (raw or "").strip()
    if not text:
        return None
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.I)
    cand = m.group(1).strip() if m else (text if text.startswith("{") else "")
    if not cand:
        return None
    try:
        obj = json.loads(cand)
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def _encode_compact_audio(wav_path: Path, max_sec: float = 45.0) -> tuple[bytes, str]:
    """Encode WAV/audio to compact 16kHz mono 32kbps MP3 (~120KB per 30s) for fast Gemini upload."""
    ffmpeg = ensure_ffmpeg()
    with tempfile.TemporaryDirectory() as td:
        out_mp3 = Path(td) / "clip.mp3"
        cmd = [
            ffmpeg,
            "-y",
            "-i",
            str(wav_path),
            "-t",
            f"{max_sec:.2f}",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "32k",
            str(out_mp3),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
        if proc.returncode == 0 and out_mp3.exists() and out_mp3.stat().st_size > 256:
            return out_mp3.read_bytes(), "audio/mp3"
    return wav_path.read_bytes(), "audio/wav"


def full_audio_blindspot_review(
    ref_wav: Path,
    user_wav: Path,
    title: str,
    transcript: str,
    top_issues: list[dict[str, Any]],
    settings: dict[str, str],
) -> dict[str, Any]:
    """
    Feature 1: Send BOTH full <=45s reference audio AND full user imitation to Gemini native audio
    specifically to catch Azure blindspots (epenthesis, stiff rhythm, flat emotion, natural flow).
    """
    if not settings.get("gemini_api_key"):
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    ref_bytes, ref_mime = _encode_compact_audio(ref_wav, max_sec=45.0)
    usr_bytes, usr_mime = _encode_compact_audio(user_wav, max_sec=45.0)

    issue_hints = [
        f"- {it.get('word') or it.get('label')}: {it.get('detail', '')}"
        for it in (top_issues or [])[:6]
    ]
    hints_block = "\n".join(issue_hints) or "（无）"

    prompt = f"""你是一位严厉但极其务实的美音私教。请**完整听完附带的两段音频**（音频1 = 参考原声，音频2 = 学习者的整段模仿），专门找出 **Azure 机器打分听不出来的整体听感问题**。

### 原稿（{title}）：
> {transcript.strip()}

### 机器已检出的局部线索（仅供参考，不要照抄）：
{hints_block}

### {PERSONAL_PROFILE_TEXT}

### 铁律：
1. **严禁客套夸奖**（不要说“整体已经很清晰自然”这种废话），直接说真话。
2. 只用上面原稿里真实出现的词和句子举例。
3. 重点听 Azure 测不出的 4 件事：词尾是否多加中文元音（如“特/克/得”）、意群是否僵硬断开、情绪与升降调是否发平、连读与弱读是否像母语者。
4. 严格只输出一个 ```json 代码块：
```json
{{
  "overall_verdict": "2 句话直击整段模仿和原声最大的听感差距（洋味/节奏/情绪）",
  "azure_blindspots": [
    {{
      "phrase": "原稿里的具体词或短语",
      "issue": "听出来的真实毛病（1 句大白话）",
      "fix": "具体口腔或节奏改法（1 句可立即执行的动作）"
    }}
  ],
  "personal_radar": [
    {{
      "target": "R化 / z≠dz / L / 双元音aɪ",
      "status": "稳住了 / 有漏网 / 需重点改",
      "note": "结合本段具体词的实听评价"
    }}
  ],
  "next_take_focus": "下一遍录音只盯死这 1 件事，就能立刻脱胎换骨"
}}
```
"""

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是顶尖美音教练，直接对比两段完整录音给出不客套、可执行的听感诊断。",
        audio_parts=[
            (ref_bytes, ref_mime, "音频1-标准参考原声"),
            (usr_bytes, usr_mime, "音频2-学习者整段模仿"),
        ],
    )
    if not res.get("ok"):
        return res
    return {
        "ok": True,
        "provider": res.get("provider"),
        "model": res.get("model"),
        "raw_text": res.get("text", ""),
        "parsed": _extract_json(res.get("text", "")),
    }


def judge_retake_progress(
    ref_wav: Path,
    prev_wav: Path,
    curr_wav: Path,
    title: str,
    transcript: str,
    settings: dict[str, str],
) -> dict[str, Any]:
    """
    Feature 2: 3-track audio comparison (Reference + Previous Take + Current Take)
    so Gemini hears genuine audible improvement vs remaining habits.
    """
    if not settings.get("gemini_api_key"):
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    ref_bytes, ref_mime = _encode_compact_audio(ref_wav, max_sec=45.0)
    prev_bytes, prev_mime = _encode_compact_audio(prev_wav, max_sec=45.0)
    curr_bytes, curr_mime = _encode_compact_audio(curr_wav, max_sec=45.0)

    prompt = f"""你是美音教练，现在要做**三轨进步验收**。请亲耳听完三段音频：
- 音频1：标准参考原声
- 音频2：学习者【上一遍】录音
- 音频3：学习者【这一遍最新】录音

### 原稿（{title}）：
> {transcript.strip()}

### {PERSONAL_PROFILE_TEXT}

### 要求：
1. 必须基于**真实听到的两遍差异**做判断，不要瞎夸；如果没进步就直说“这遍和上遍差不多”。
2. 每条结论都锚定到原稿里的具体词或短语。
3. 严格只输出一个 ```json 代码块：
```json
{{
  "verdict_level": "improved | partial | flat",
  "headline": "一句话总结这一遍相比上一遍的变化",
  "improved": [
    "具体哪些词/节奏/语调这一遍明显比上一遍更好（结合具体词）"
  ],
  "still_needs_work": [
    "这一遍里仍然听得出的 1-2 个顽固毛病（结合具体词）"
  ],
  "coach_next_step": "给下一遍的 1 条极简行动指令（或建议直接进入自由表达迁移）"
}}
```
"""

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是严苛客观的美音验收教练，擅长对比前后两遍录音给出精准进步反馈。",
        audio_parts=[
            (ref_bytes, ref_mime, "音频1-参考原声"),
            (prev_bytes, prev_mime, "音频2-上一遍录音"),
            (curr_bytes, curr_mime, "音频3-最新这一遍录音"),
        ],
    )
    if not res.get("ok"):
        return res
    return {
        "ok": True,
        "provider": res.get("provider"),
        "model": res.get("model"),
        "raw_text": res.get("text", ""),
        "parsed": _extract_json(res.get("text", "")),
    }


def generate_transfer_challenge(
    title: str,
    transcript: str,
    settings: dict[str, str],
) -> dict[str, Any]:
    """
    Feature 3a: Pick 2 idiomatic chunks from the current material and create a 20s
    spontaneous speaking challenge to move from mimicry -> real active expression.
    """
    if not settings.get("gemini_api_key"):
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    prompt = f"""你是美式口语教练。学习者刚刚模仿完下面这段 30 秒原声，请帮他设计一个 **20 秒脱稿自由表达迁移挑战**，让他把这段里最地道的表达真正用进自己的生活里。

### 刚练完的原稿（{title}）：
> {transcript.strip()}

### 要求：
1. 从这段原稿里挑出 **2 个最实用、高频的英语语块**（原样取自原稿，不要编造）。
2. 设计一个贴近日常生活的中文情景任务，要求学习者用英语自由说 2–3 句话（约 15–25 秒），并自然用上这 2 个语块。
3. 给出 1 句很短的英文开口提示（不超过 5 个词），降低开口阻力。
4. 严格只输出一个 ```json 代码块：
```json
{{
  "target_chunks": [
    {{"chunk": "原稿里的地道语块", "meaning_cn": "中文意思"}}
  ],
  "scenario_cn": "具体的 20 秒中文表达任务（贴近生活，让人马上有话可说）",
  "sample_opener": "简短英文开口示例（3-5词）"
}}
```
"""

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是美式口语迁移教练，擅长设计自然、低阻力的 20 秒自由表达任务。",
    )
    if not res.get("ok"):
        return res
    return {
        "ok": True,
        "provider": res.get("provider"),
        "model": res.get("model"),
        "raw_text": res.get("text", ""),
        "parsed": _extract_json(res.get("text", "")),
    }


def evaluate_transfer_speech(
    user_wav: Path,
    scenario_cn: str,
    target_chunks: list[str],
    settings: dict[str, str],
) -> dict[str, Any]:
    """
    Feature 3b: Listen to the user's spontaneous 15-30s English recording and evaluate
    both idiomatic expression AND whether their pronunciation habits carried over!
    """
    if not settings.get("gemini_api_key"):
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    usr_bytes, usr_mime = _encode_compact_audio(user_wav, max_sec=60.0)
    chunks_str = " / ".join(target_chunks) if target_chunks else "（无指定语块）"

    prompt = f"""你是美式口语与发音教练。学习者刚完成了下面这个自由表达任务，请**亲耳听附带的自由口语录音**并给出实用点评。

### 任务情景：
{scenario_cn}

### 目标语块：
{chunks_str}

### {PERSONAL_PROFILE_TEXT}

### 要求：
1. 先忠实转写出学习者实际说出的英文。
2. 点评目标语块用得是否自然、有没有语法或中式表达。
3. **重点听发音迁移**：脱稿自由说的时候，他的 R 化、/z/≠/dz/、L、双元音 /aɪ/ 以及节奏断句有没有“打回原形”？结合他刚说出的具体词点评。
4. 给一个 **更地道的美式母语改写版**（保留他的原意，2–3 句，适合再跟读巩固）。
5. 严格只输出一个 ```json 代码块：
```json
{{
  "transcript": "学习者实际说出的英文",
  "chunk_feedback": "目标语块运用与表达自然度点评（1-2 句）",
  "pronunciation_carryover": "脱稿状态下的发音迁移点评，点出具体词（1-2 句）",
  "more_native_version": "保留原意的地道美式母语改写版（2-3 句英文）"
}}
```
"""

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是美式口语与发音双料教练，擅长在自由表达中同时抓地道度与发音习惯迁移。",
        audio_parts=[(usr_bytes, usr_mime, "学习者自由表达录音")],
    )
    if not res.get("ok"):
        return res
    return {
        "ok": True,
        "provider": res.get("provider"),
        "model": res.get("model"),
        "raw_text": res.get("text", ""),
        "parsed": _extract_json(res.get("text", "")),
    }


def recommend_best_clips(
    title: str,
    segments: list[dict[str, Any]],
    settings: dict[str, str],
) -> dict[str, Any]:
    """
    Feature 4: Scan timestamped podcast/YouTube sentences and recommend 1-2 best <=29.5s
    continuous sentence ranges tailored to idiomatic value & user's 4 personal focus sounds.
    """
    if not settings.get("gemini_api_key"):
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}
    if not segments:
        return {"ok": False, "message": "当前还没有逐字稿句子，请先识别 2 分钟逐字稿。"}

    numbered = [
        f"[{i}] ({float(s['start']):.1f}s-{float(s['end']):.1f}s) {str(s['text']).strip()}"
        for i, s in enumerate(segments[:80])
    ]

    prompt = f"""你是美音选材教练。下面是一段播客/视频（{title}）带序号和时间戳的逐字稿句子，请帮学习者挑出 **2 个最适合做 20–29 秒精听模仿的连续句子区间**。

### {PERSONAL_PROFILE_TEXT}

### 逐字稿句子列表：
{chr(10).join(numbered)}

### 选段硬性要求：
1. 每个推荐区间的总时长（`segments[end_idx].end - segments[start_idx].start`）必须 **严格 ≤ 29.5 秒**（理想 18–28 秒），且开头和结尾都是完整语义。
2. 优先挑选：① 口语语块地道自然；② 语调有起伏、连读丰富；③ 命中学习者 4 大弱点（R 化、/z/、L、/aɪ/）的段落。
3. 严格只输出一个 ```json 代码块：
```json
{{
  "picks": [
    {{
      "start_idx": 0,
      "end_idx": 3,
      "title_tag": "简短卖点标签（如：连读密集 · 含 4 处 R 化）",
      "reason": "为什么这段最值得练（1 句大白话，点出本段里的具体词或语块）"
    }}
  ]
}}
```
"""

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是美音选材专家，擅长从长播客中精准挑选 <=29 秒的高价值模仿片段。",
    )
    if not res.get("ok"):
        return res

    parsed = _extract_json(res.get("text", ""))
    picks: list[dict[str, Any]] = []
    n = len(segments)
    for item in (parsed or {}).get("picks", [])[:3]:
        try:
            lo = max(0, min(n - 1, int(item["start_idx"])))
            hi = max(lo, min(n - 1, int(item["end_idx"])))
            # Enforce <= 29.5s hard cap by trimming end_idx if model slightly overshot
            while hi > lo and (float(segments[hi]["end"]) - float(segments[lo]["start"])) > 29.5:
                hi -= 1
            dur = round(float(segments[hi]["end"]) - float(segments[lo]["start"]), 1)
            picks.append(
                {
                    "start_idx": lo,
                    "end_idx": hi,
                    "start_sec": round(float(segments[lo]["start"]), 2),
                    "end_sec": round(float(segments[hi]["end"]), 2),
                    "duration": dur,
                    "title_tag": str(item.get("title_tag") or f"第 {lo + 1}–{hi + 1} 句"),
                    "reason": str(item.get("reason") or ""),
                }
            )
        except Exception:
            continue

    return {
        "ok": True,
        "provider": res.get("provider"),
        "model": res.get("model"),
        "picks": picks,
    }
