from __future__ import annotations

import json
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from backend.core.audio_utils import ensure_ffmpeg
from backend.plugins import gemini_tts, llm_client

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


def drill_sentence_audio_coach(
    ref_wav: Path,
    user_wav: Path,
    reference_text: str,
    azure_result: dict[str, Any] | None,
    settings: dict[str, str],
) -> dict[str, Any] | None:
    """
    Fast single-sentence / thought-group native-audio coaching from Gemini,
    anchored on Azure word/phoneme scores + both 2-8s audio slices.
    """
    if not settings.get("gemini_api_key"):
        return None

    ref_bytes, ref_mime = _encode_compact_audio(ref_wav, max_sec=20.0)
    usr_bytes, usr_mime = _encode_compact_audio(user_wav, max_sec=25.0)

    az_summary = ""
    if azure_result and azure_result.get("enabled"):
        low_words = []
        for w in (azure_result.get("words") or []):
            sc = w.get("accuracy_score")
            if w.get("error_type") == "Omission" or (sc is not None and sc < 85):
                low_words.append(f"{w.get('word')}({sc if sc is not None else w.get('error_type')})")
        az_summary = (
            f"Azure 总分：准确 {azure_result.get('accuracy_score')}, "
            f"流利 {azure_result.get('fluency_score')}, 韵律 {azure_result.get('prosody_score')}；"
            f"偏低词：{', '.join(low_words) or '无明显低分词'}"
        )

    prompt = f"""你是严格务实的美音教练。请亲耳听完这两段短句音频（音频1 = 标准原声，音频2 = 学习者单句跟读），结合 Azure 线索给出**极精炼、直接可改**的单句点评。

### 目标短句：
> {reference_text}

### Azure 线索：
{az_summary or "（无 Azure 数据，请纯靠听觉判断）"}

### {PERSONAL_PROFILE_TEXT}

### 要求：
1. 不客套，直接说真话；只用上面这句里的词举例。
2. 严格只输出一个 ```json 代码块：
```json
{{
  "verdict": "一句话总评这句像不像原声（语气/连读/清晰度）",
  "fixes": [
    "具体到某个词或连读的 1 句口腔/节奏改法（最多 2 条）"
  ],
  "pass_ready": true
}}
```
"""

    res = llm_client.generate_text(
        prompt,
        settings,
        system_instruction="你是顶尖美音单句私教，用大白话在 20 秒内帮学生改准这一句。",
        audio_parts=[
            (ref_bytes, ref_mime, "音频1-这句原声"),
            (usr_bytes, usr_mime, "音频2-学习者这句跟读"),
        ],
    )
    if not res.get("ok"):
        return {"ok": False, "message": res.get("message", "Gemini 单句点评失败")}
    return {
        "ok": True,
        "model": res.get("model"),
        "parsed": _extract_json(res.get("text", "")),
        "raw_text": res.get("text", ""),
    }


def generate_voice_coach_demo(
    mode: str,
    target_kind: str,
    text: str,
    context: str,
    diagnosis_summary: str,
    tips: list[str],
    settings: dict[str, str],
    out_dir: Path,
    phoneme_issues: list[str] | None = None,
) -> dict[str, Any]:
    """
    Generate a human-like spoken coaching demonstration using Gemini native TTS
    (`gemini-3.8-flash-tts`), combining concrete visualizable lip-shape + tongue-position
    cues for mispronounced words/phonemes in `bilingual` or `english` mode.
    """
    import hashlib
    import wave

    api_key = (settings.get("gemini_api_key") or "").strip()
    if not api_key:
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    norm_mode = "english" if mode == "english" else "bilingual"
    norm_kind = "word" if target_kind == "word" else "sentence"
    clean_text = (text or "").strip()
    if not clean_text:
        return {"ok": False, "message": "缺少需要示范的英文内容。"}

    clean_ctx = (context or "").strip()
    clean_diag = (diagnosis_summary or "").strip()
    clean_tips = [str(t).strip() for t in (tips or []) if str(t).strip()][:3]
    clean_ph = [str(p).strip() for p in (phoneme_issues or []) if str(p).strip()][:4]

    cache_payload = json.dumps(
        {
            "v": 2,
            "mode": norm_mode,
            "kind": norm_kind,
            "text": clean_text,
            "context": clean_ctx[:160],
            "diag": clean_diag[:240],
            "tips": clean_tips,
            "ph": clean_ph,
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    digest = hashlib.sha256(cache_payload.encode("utf-8")).hexdigest()[:16]
    wav_name = f"coach_tts_{digest}.wav"
    wav_path = out_dir / wav_name
    meta_path = out_dir / f"coach_tts_{digest}.json"

    if wav_path.exists() and wav_path.stat().st_size > 1000 and meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            return {
                "ok": True,
                "audio_url": f"/api/audio/{wav_name}",
                "script": meta.get("script", ""),
                "lip_shape": meta.get("lip_shape", ""),
                "tongue_pos": meta.get("tongue_pos", ""),
                "model": meta.get("model", "gemini-3.8-flash-tts"),
                "mode": norm_mode,
                "cached": True,
            }
        except Exception:
            pass

    # Step 1: Generate concrete lip-shape + tongue-position cues AND a TTS-ready spoken script
    tips_text = "\n".join(f"- {t}" for t in clean_tips) if clean_tips else "无"
    ph_text = "\n".join(f"- {p}" for p in clean_ph) if clean_ph else "无"

    if norm_kind == "word":
        if norm_mode == "bilingual":
            script_prompt = f"""你是一位极擅长用“唇形 + 舌位 + 体感画面”教中国人纠音的美式英语私教。请针对单词 "{clean_text}" 给出**形象的唇形和舌位指导**，并写一段 **14~22 秒的直接口播稿**。
原句上下文：{clean_ctx or "无"}
学生读错的线索：{clean_diag or ph_text}
补充提示：{tips_text}

严格只输出一个 ```json 代码块：
```json
{{
  "lip_shape": "1 句极形象的唇形与下巴动作（例如：先张大嘴竖塞两指，再迅速收圆往前噘）",
  "tongue_pos": "1 句极形象的舌位与触点（例如：舌尖轻抵下门牙后，结尾舌尖稳稳顶住上门牙后牙龈）",
  "spoken_script": "纯口语朗读稿（95字以内）：先指出学生哪里读偏了 -> 用画面感大白话讲清嘴唇和舌头怎么摆 -> 慢速夸张拆解读一遍这个词 -> 再用自然美音读两遍{('并带入原句短语读一遍' if clean_ctx else '')}。严禁出现任何音标斜杠 /.../、星号或括号动作说明！"
}}
```"""
        else:
            script_prompt = f"""You are an American English pronunciation coach famous for vivid, physical lip-shape and tongue-position coaching. Coach the word "{clean_text}".
Context: {clean_ctx or "None"}
Error clues: {clean_diag or ph_text}
Notes: {tips_text}

Output ONLY a ```json block:
```json
{{
  "lip_shape": "1 crisp vivid cue for lips/jaw (in concise Chinese or English)",
  "tongue_pos": "1 crisp vivid cue for tongue placement/contact",
  "spoken_script": "Pure natural American English spoken script (under 55 words): briefly name what to adjust in lips and tongue using vivid everyday imagery -> demonstrate the word slowly with exaggerated mouth movement -> say it naturally twice{(' and once in the short phrase' if clean_ctx else '')}. NO IPA symbols, NO slashes, NO markdown, NO brackets."
}}
```"""
    else:
        if norm_mode == "bilingual":
            script_prompt = f"""你是一位极擅长用“唇形 + 舌位 + 体感画面”教中国人纠音的美式英语私教。请结合下面这句的真实错音线索，给出最关键的**唇形与舌位纠偏**，并写一段 **16~26 秒的直接口播稿**。
目标句子："{clean_text}"
听音总评：{clean_diag or "注意核心词口型、弱读和连读"}
音素与错词线索：
{ph_text}
重点改法：
{tips_text}

严格只输出一个 ```json 代码块：
```json
{{
  "lip_shape": "针对本句最容易读偏的词，用 1 句形象大白话说明嘴唇/下巴怎么动",
  "tongue_pos": "针对本句最容易读偏的音，用 1 句形象大白话说明舌尖/舌根放哪儿",
  "spoken_script": "纯口语朗读稿（130字以内）：先挑出最需要改的 1 个错词或弱读，用极形象的唇形和舌位画面讲清怎么摆口型 -> 慢速夸张示范那个词/短语一遍 -> 最后说“来，按这个口型跟我完整读一遍地道美音：”然后用自然松弛的美音完整读一遍目标句子。严禁出现任何音标斜杠 /.../、星号或括号动作说明！"
}}
```"""
        else:
            script_prompt = f"""You are an American English pronunciation coach famous for vivid lip-shape and tongue-position coaching. Coach this sentence using the learner's real error clues:
Target sentence: "{clean_text}"
Diagnosis: {clean_diag or "Focus on vowel mouth shape, tongue placement, weak forms, and smooth linking."}
Error clues:
{ph_text}
Key fixes:
{tips_text}

Output ONLY a ```json block:
```json
{{
  "lip_shape": "1 vivid lip/jaw cue for the key trouble word",
  "tongue_pos": "1 vivid tongue-position cue for the key trouble sound",
  "spoken_script": "Pure natural American English spoken script (under 70 words): pinpoint the #1 trouble word or linking spot with a vivid lip-and-tongue cue -> demonstrate that phrase slowly -> say 'Now put it into the whole sentence naturally:' followed by the full sentence. NO IPA symbols, NO slashes, NO markdown, NO brackets."
}}
```"""

    # Use fast text model for script generation so total latency stays crisp
    script_settings = dict(settings)
    script_settings["llm_provider"] = "gemini"
    if not script_settings.get("gemini_model"):
        script_settings["gemini_model"] = "gemini-3.8-flash"
    script_res = llm_client.generate_text(
        script_prompt,
        script_settings,
        system_instruction="你只输出严格合法的 JSON，spoken_script 里绝对不能出现任何音标符号、Markdown 或括号舞台指示。",
    )
    if not script_res.get("ok") or not (script_res.get("text") or "").strip():
        return {"ok": False, "message": script_res.get("message") or "生成私教示范脚本失败"}

    parsed_meta = _extract_json(script_res["text"]) or {}
    lip_shape = str(parsed_meta.get("lip_shape") or "").strip()
    tongue_pos = str(parsed_meta.get("tongue_pos") or "").strip()
    raw_script = str(parsed_meta.get("spoken_script") or script_res["text"]).strip()

    spoken_script = re.sub(r"[`*#_~]+", "", raw_script).strip()
    spoken_script = re.sub(r"/[^/\s]{1,24}/", "", spoken_script).strip()

    # Step 2: Synthesize with Gemini 3.8 TTS using official v1beta SpeechMetadata contract
    # (NEVER concatenate style instructions into Part.text or Gemini 3.8 TTS will speak them aloud!)
    style_prompt = (
        "Speak as a warm, clear, authentic General American English pronunciation coach. "
        "Switch smoothly between natural Mandarin Chinese explanations and crisp, idiomatic American English demonstrations, "
        "slowing down clearly when demonstrating mouth shape and pausing briefly before each English demonstration."
        if norm_mode == "bilingual"
        else "Speak as a warm, clear, authentic General American English pronunciation coach with natural rhythm, "
        "exaggerated clarity during slow breakdowns, and smooth authentic American flow on full demonstrations."
    )

    configured_tts_model = (settings.get("gemini_tts_model") or "").strip()
    configured_tts_voice = (settings.get("gemini_tts_voice") or "").strip() or "Kore"
    tts_models: list[str] = []
    for m in [configured_tts_model, "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]:
        if m and m not in tts_models:
            tts_models.append(m)

    last_err = ""
    used_model = ""
    tts_res: dict[str, Any] | None = None
    for cand in tts_models:
        res = gemini_tts.synthesize_speech(
            text=spoken_script,
            api_key=api_key,
            output_dir=out_dir,
            voice=configured_tts_voice,
            model_id=cand,
            style_prompt=style_prompt,
        )
        if res.get("ok") and res.get("filename"):
            tts_res = res
            used_model = str(res.get("model_id") or cand)
            break
        last_err = str(res.get("message") or "unknown error")

    if not tts_res:
        return {"ok": False, "message": f"Gemini 语音合成失败：{last_err[:200]}"}

    out_dir.mkdir(parents=True, exist_ok=True)
    src_wav = Path(tts_res["path"])
    if src_wav.exists() and src_wav.resolve() != wav_path.resolve():
        wav_path.write_bytes(src_wav.read_bytes())
    meta_path.write_text(
        json.dumps(
            {
                "script": spoken_script,
                "lip_shape": lip_shape,
                "tongue_pos": tongue_pos,
                "model": used_model,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    return {
        "ok": True,
        "audio_url": f"/api/audio/{wav_name}",
        "script": spoken_script,
        "lip_shape": lip_shape,
        "tongue_pos": tongue_pos,
        "model": used_model,
        "mode": norm_mode,
        "cached": False,
    }


VOICE_REVIEW_STYLE_PROMPT = (
    "Speak as a warm, encouraging, sharp American English pronunciation private coach sending a natural voice memo to a friend. "
    "Use fluent, relaxed Mandarin Chinese for explanations, and switch seamlessly to authentic, natural General American English "
    "whenever demonstrating English words or phrases—slowing down slightly on key English demos so the learner can hear the rhythm and sounds clearly. "
    "Keep the tone calm, supportive, and genuinely conversational with brief natural breaths between points. Never sound robotic or like a news anchor."
)


DEFAULT_OPENAI_AUDIO_MODEL = "gpt-audio-1.5"
DEFAULT_OPENAI_AUDIO_VOICE = "cedar"
OPENAI_AUDIO_VOICES = ("cedar", "marin", "coral", "sage", "alloy", "ash", "ballad", "echo", "shimmer", "verse")


def _voice_review_cache_path(out_dir: Path, session_id: int, provider: str = "gemini") -> Path:
    norm_p = "openai" if provider == "openai" else "gemini"
    return out_dir / f"voice_review_s{int(session_id)}_{norm_p}.json"


def _legacy_voice_review_cache_path(out_dir: Path, session_id: int) -> Path:
    return out_dir / f"voice_review_s{int(session_id)}.json"


def _sanitize_spoken_script(raw: str) -> str:
    text = (raw or "").strip()
    text = re.sub(r"[`*#_~]+", "", text)
    text = re.sub(r"/[^/\s]{1,28}/", "", text)
    text = re.sub(r"\[[^\]]{1,40}\]", "", text)
    text = re.sub(r"（(?:停顿|慢速|示范|微笑|语气)[^）]{0,20}）", "", text)
    text = re.sub(r"\((?:pause|slowly|smile|demo)[^)]{0,24}\)", "", text, flags=re.I)
    text = re.sub(r"\s{2,}", " ", text)
    return text.strip()


def _wav_duration_sec(wav_bytes: bytes) -> float:
    import io
    import wave

    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate() or 24000
            return round(frames / float(rate), 3)
    except Exception:
        return 0.0


def _build_voice_review_clues(
    prosody_summary: dict[str, Any] | None,
    top_issues: list[dict[str, Any]] | None,
    azure_result: dict[str, Any] | None,
    phoneme_habits: dict[str, Any] | None = None,
) -> str:
    sections: list[str] = []

    # 1. Overall scores & prosody
    overview: list[str] = []
    if azure_result and azure_result.get("enabled"):
        overview.append(
            f"Azure 四维得分：准确 {azure_result.get('accuracy_score')}, "
            f"流利 {azure_result.get('fluency_score')}, "
            f"韵律 {azure_result.get('prosody_score')}, "
            f"完整 {azure_result.get('completeness_score')}"
        )
    if prosody_summary:
        dr = prosody_summary.get("duration_ratio")
        ref_pr = prosody_summary.get("ref_pitch_range_st")
        usr_pr = prosody_summary.get("user_pitch_range_st")
        mae = prosody_summary.get("pitch_mae_st")
        parts = []
        if dr is not None:
            parts.append(f"时长比 {dr}x")
        if ref_pr is not None and usr_pr is not None:
            parts.append(f"语调起伏 原声 {ref_pr} st vs 学习者 {usr_pr} st")
        if mae is not None:
            parts.append(f"音高平均偏差 {mae} st")
        if parts:
            overview.append("声学韵律：" + "，".join(parts))
    if overview:
        sections.append("【整体打分与韵律】\n" + "\n".join(overview))

    # 2. Full Azure word & phoneme deviations + recurring phonemes in THIS recording
    if azure_result and azure_result.get("enabled") and azure_result.get("words"):
        word_ph_lines: list[str] = []
        phoneme_hits: dict[str, list[str]] = {}
        for w in azure_result.get("words") or []:
            word_txt = str(w.get("word") or "").strip()
            if not word_txt:
                continue
            err_type = str(w.get("error_type") or "")
            w_score = w.get("accuracy_score")
            ipa_full = str(w.get("canonical_ipa") or "").strip()
            weak_phs: list[str] = []
            for p in w.get("phonemes") or []:
                ph = str(p.get("phoneme") or "").strip()
                sc = p.get("accuracy_score")
                ref_sc = p.get("ref_score")
                # Ignore Azure dictionary bias when reference speaker also scored low on this phoneme
                if ref_sc is not None and float(ref_sc) < 65:
                    continue
                if ph and sc is not None and float(sc) < 78:
                    alt_note = ""
                    nbest = p.get("nbest_phonemes") or []
                    if nbest:
                        top_nb = nbest[0]
                        top_ph = str(top_nb.get("phoneme") or "").strip()
                        if top_ph and top_ph != ph:
                            alt_note = f", 疑似偏近 /{top_ph}/"
                    weak_phs.append(f"/{ph}/({int(round(float(sc)))}{alt_note})")
                    phoneme_hits.setdefault(ph, []).append(f"{word_txt}({int(round(float(sc)))})")

            is_low_word = err_type in ("Omission", "Mispronunciation") or (
                w_score is not None and float(w_score) < 84
            )
            if is_low_word or weak_phs:
                ipa_tag = f" /{ipa_full}/" if ipa_full else ""
                sc_tag = err_type if err_type == "Omission" else f"{w_score}分"
                ph_str = "；薄弱音素：" + "、".join(weak_phs) if weak_phs else ""
                word_ph_lines.append(f"- {word_txt}{ipa_tag} ({sc_tag}){ph_str}")

        recurring_in_take = [
            f"/{ph}/ 共出现 {len(hits)} 处偏低（{', '.join(hits[:5])}）"
            for ph, hits in sorted(phoneme_hits.items(), key=lambda kv: -len(kv[1]))
            if len(hits) >= 2
        ]
        if recurring_in_take:
            sections.append("【本次反复读偏的共性音标（优先归类讲透）】\n" + "\n".join(f"- {x}" for x in recurring_in_take[:8]))
        if word_ph_lines:
            sections.append("【微软 Azure 逐词与音标实测明细】\n" + "\n".join(word_ph_lines[:20]))

    # 3. Diagnostic issues (epenthesis, over/under stress, pronunciation, prosody)
    issue_lines: list[str] = []
    for it in (top_issues or [])[:15]:
        lbl = it.get("title") or it.get("word") or it.get("category") or ""
        det = (it.get("detail") or "").strip()
        if lbl:
            focus_tag = "[重点] " if it.get("is_focus") else ""
            issue_lines.append(f"- {focus_tag}{lbl}：{det[:140]}")
    if issue_lines:
        sections.append("【本地声学与失爆/重音诊断列表】\n" + "\n".join(issue_lines))

    # 4. Learner's historical recurring phoneme habits across previous sessions
    if phoneme_habits and isinstance(phoneme_habits, dict):
        hist_lines: list[str] = []
        for h in (phoneme_habits.get("habits") or [])[:2]:
            if h.get("fossilized"):
                ex = "、".join((h.get("examples") or [])[:4])
                hist_lines.append(
                    f"- 历史高频习惯：{h.get('label')}（累计 {h.get('count')} 次 / {h.get('distinct_days')} 天；曾出现在 {ex}）"
                )
        for pv in (phoneme_habits.get("phoneme_vectors") or [])[:5]:
            if pv.get("count", 0) >= 2:
                ws = "、".join((pv.get("words") or [])[:4])
                hist_lines.append(
                    f"- 历史反复偏音：{pv.get('vector')}（累计 {pv.get('count')} 次，例词：{ws}）"
                )
        if hist_lines:
            sections.append("【学习者近期历史高频顽固音标（若本次再次踩中请重点点拨）】\n" + "\n".join(hist_lines))

    return "\n\n".join(sections) or "（无机器线索，请完全以你亲耳听到的为准）"


VALID_DIAGRAM_KINDS = (
    "u_lax",
    "ae_open",
    "th_tongue",
    "r_curl",
    "dark_l",
    "unreleased_stop",
    "flap_t",
    "pitch_wave",
    "weak_form",
)


def _normalize_focus_points(raw_points: Any, max_points: int = 8) -> list[dict[str, Any]]:
    if not isinstance(raw_points, list):
        return []
    focus_points: list[dict[str, Any]] = []
    for item in raw_points[:max_points]:
        if not isinstance(item, dict):
            continue
        t_zh = str(item.get("title_zh") or "").strip()
        h_zh = str(item.get("how_zh") or "").strip()
        if not t_zh and not h_zh:
            continue
        dk = str(item.get("diagram_kind") or "").strip().lower()
        if dk not in VALID_DIAGRAM_KINDS:
            dk = ""
        raw_pw = item.get("practice_words")
        p_words = [str(w).strip()[:40] for w in raw_pw if str(w).strip()][:4] if isinstance(raw_pw, list) else []
        focus_points.append(
            {
                "tag_zh": str(item.get("tag_zh") or "重点").strip()[:12],
                "title_zh": t_zh,
                "how_zh": h_zh,
                "demo_en": str(item.get("demo_en") or "").strip()[:80],
                "diagram_kind": dk,
                "l1_trap_zh": str(item.get("l1_trap_zh") or "").strip()[:140],
                "practice_words": p_words,
                "mnemonic_zh": str(item.get("mnemonic_zh") or "").strip()[:80],
            }
        )
    return focus_points


def get_cached_session_voice_review(
    *,
    session_id: int,
    out_dir: Path,
    provider: str = "gemini",
) -> dict[str, Any] | None:
    norm_p = "openai" if provider == "openai" else "gemini"
    candidates = [_voice_review_cache_path(out_dir, session_id, norm_p)]
    if norm_p == "gemini":
        candidates.append(_legacy_voice_review_cache_path(out_dir, session_id))
    for meta_path in candidates:
        if not meta_path.exists():
            continue
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            audio_url = str(data.get("audio_url") or "")
            audio_name = Path(audio_url).name if audio_url else ""
            if not audio_name or not (out_dir / audio_name).exists():
                continue
            data["provider"] = data.get("provider") or norm_p
            data["ok"] = True
            data["exists"] = True
            data["cached"] = True
            return data
        except Exception:
            continue
    return None


def get_all_cached_session_voice_reviews(
    *,
    session_id: int,
    out_dir: Path,
) -> dict[str, dict[str, Any] | None]:
    return {
        "openai": get_cached_session_voice_review(session_id=session_id, out_dir=out_dir, provider="openai"),
        "gemini": get_cached_session_voice_review(session_id=session_id, out_dir=out_dir, provider="gemini"),
    }


def _call_openai_audio_coach(
    *,
    api_key: str,
    base_url: str | None,
    model_candidates: list[str],
    voice: str,
    system_prompt: str,
    user_prompt: str,
    ref_bytes: bytes,
    ref_fmt: str,
    usr_bytes: bytes,
    usr_fmt: str,
) -> dict[str, Any]:
    import base64
    from openai import OpenAI

    client_kwargs: dict[str, Any] = {"api_key": api_key, "timeout": 90.0}
    if base_url and base_url.strip():
        client_kwargs["base_url"] = base_url.strip()
    client = OpenAI(**client_kwargs)

    ref_b64 = base64.b64encode(ref_bytes).decode("ascii")
    usr_b64 = base64.b64encode(usr_bytes).decode("ascii")

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "音频1：标准参考原声"},
                {"type": "input_audio", "input_audio": {"data": ref_b64, "format": ref_fmt}},
                {"type": "text", "text": "音频2：学习者的整段模仿录音"},
                {"type": "input_audio", "input_audio": {"data": usr_b64, "format": usr_fmt}},
                {"type": "text", "text": user_prompt},
            ],
        },
    ]

    last_err = ""
    for cand in model_candidates:
        try:
            completion = client.chat.completions.create(
                model=cand,
                modalities=["text", "audio"],
                audio={"voice": voice, "format": "wav"},
                messages=messages,
            )
            msg = completion.choices[0].message if completion.choices else None
            audio_obj = getattr(msg, "audio", None) if msg else None
            audio_b64 = getattr(audio_obj, "data", None) if audio_obj else None
            if not audio_b64:
                last_err = f"{cand} 未返回音频数据"
                continue
            wav_bytes = base64.b64decode(audio_b64)
            transcript = str(getattr(audio_obj, "transcript", "") or getattr(msg, "content", "") or "").strip()
            return {
                "ok": True,
                "model": cand,
                "wav_bytes": wav_bytes,
                "transcript": transcript,
            }
        except Exception as exc:
            last_err = str(exc)
            continue

    return {"ok": False, "message": f"OpenAI Audio 语音点评失败：{last_err[:240]}"}


def _generate_openai_session_voice_review(
    *,
    session_id: int,
    ref_wav: Path,
    user_wav: Path,
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any] | None,
    top_issues: list[dict[str, Any]] | None,
    azure_result: dict[str, Any] | None,
    phoneme_habits: dict[str, Any] | None,
    settings: dict[str, str],
    out_dir: Path,
    voice: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    import hashlib

    api_key = (settings.get("openai_api_key") or "").strip()
    if not api_key:
        return {"ok": False, "message": "请先在「插件设置」配置 OpenAI API Key。"}

    audio_model = (settings.get("openai_audio_model") or "").strip() or DEFAULT_OPENAI_AUDIO_MODEL
    raw_voice = (voice or settings.get("openai_audio_voice") or DEFAULT_OPENAI_AUDIO_VOICE).strip().lower()
    chosen_voice = raw_voice if raw_voice in OPENAI_AUDIO_VOICES else DEFAULT_OPENAI_AUDIO_VOICE

    cache_sig = f"v2_oai|{ref_wav.name}|{user_wav.name}|{audio_model}|{chosen_voice}"
    if not force:
        cached = get_cached_session_voice_review(session_id=session_id, out_dir=out_dir, provider="openai")
        if cached and cached.get("cache_sig") == cache_sig:
            return cached

    ref_bytes, ref_mime = _encode_compact_audio(ref_wav, max_sec=50.0)
    usr_bytes, usr_mime = _encode_compact_audio(user_wav, max_sec=50.0)
    ref_fmt = "mp3" if "mp3" in ref_mime else "wav"
    usr_fmt = "mp3" if "mp3" in usr_mime else "wav"
    clues_block = _build_voice_review_clues(prosody_summary, top_issues, azure_result, phoneme_habits)

    system_prompt = (
        "你是一位专业、温和、洞察力极强的美式英语发音私教，母语为标准流畅的中文普通话，同时拥有地道自然的美式英语发音。"
        "你现在要给刚练完一段模仿的学习者发一条真人语音点评。"
        "请直接自然地开口说话，千万不要输出 JSON、列表编号、Markdown 符号或音标斜杠符号（提到具体音标时用嘴直接发出来示范，或用通俗口腔动作描述，不要生硬念出斜杠）。"
        "中文讲解要地道自然、像朋友面对面辅导一样轻松；"
        "示范英文单词或短语时自然切换为地道美式英语，并先慢速放大口型示范，再自然带读对比。"
    )

    user_prompt = f"""请完整听完上面两段音频（音频1是标准参考原声，音频2是学习者的整段模仿），结合下面微软 Azure 检出的完整音标与诊断证据，给学习者做一次扎实、听感直观的私教语音点评。

练习原稿（{title}）：
{transcript.strip()}

{clues_block}

{PERSONAL_PROFILE_TEXT}

语音点评原则（不硬性限制时长和条数，以“真正重要、讲透、有用”为准）：
1. **先真诚肯定真实亮点**：用 1 句话点出这段录音里你亲耳听到做得不错的地方（如流利度、某些词的清晰度或节奏）。
2. **以亲耳听感为主 + 结合微软音标证据，凡是重要的值得这次纠正的点都可以讲透**：
   - 不必强行压缩到 2–3 条，也不用强行凑数；如果这次有 3–6 处真正影响地道度或清晰度的问题（如整体语调起伏偏平、弱读虚词太用力、词尾失爆多带元音、个别核心词读偏），就从容地把每一处讲清楚。
   - **重点关注反复读错的共性音标**：如果上面微软音标明细或历史习惯里显示某个音标（比如某个元音、辅音、爆破音或双元音）在这次录音里反复读偏，一定要专门归类拿出来讲清唇形和舌位怎么摆，并串起原稿里对应的 2–3 个词一起示范对比（你刚读成什么感觉 vs 地道美音怎么发）。
   - 如果微软机器标出的某些点你亲耳听其实没问题（机器误报或无伤大雅的极细微偏差），直接过滤掉，不要拿琐碎小毛病折磨学习者。
3. **轻松减压收尾**：最后用 1 句温暖务实的话收尾，提醒学习者发音是慢功夫，今天先把这几个核心感觉带进下一遍就行，不用为了完美死磕。
4. **自然语音节奏**：像真人私教发一条 45 秒到 90 秒左右的高质量语音（视本次实际问题多少自然伸缩），口语流畅、示范清晰。"""

    model_candidates: list[str] = []
    for cand in [audio_model, "gpt-audio-1.5", "gpt-audio"]:
        if cand and cand not in model_candidates:
            model_candidates.append(cand)

    oai_res = _call_openai_audio_coach(
        api_key=api_key,
        base_url=settings.get("openai_base_url"),
        model_candidates=model_candidates,
        voice=chosen_voice,
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        ref_bytes=ref_bytes,
        ref_fmt=ref_fmt,
        usr_bytes=usr_bytes,
        usr_fmt=usr_fmt,
    )
    if not oai_res.get("ok"):
        return oai_res

    wav_bytes: bytes = oai_res["wav_bytes"]
    used_audio_model = str(oai_res.get("model") or audio_model)
    spoken_script = _sanitize_spoken_script(str(oai_res.get("transcript") or ""))

    out_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(wav_bytes[:4096] + cache_sig.encode("utf-8")).hexdigest()[:14]
    wav_name = f"tts_oai_vr_s{int(session_id)}_{digest}.wav"
    wav_path = out_dir / wav_name
    tmp_path = wav_path.with_suffix(".tmp.wav")
    tmp_path.write_bytes(wav_bytes)
    tmp_path.replace(wav_path)
    duration_sec = _wav_duration_sec(wav_bytes)

    # Step 2: Structure the coach's exact spoken transcript into matching visual focus cards
    headline_zh = "私教语音已生成，先听语音再对照下方重点逐个微调"
    strength_zh = "整段跟读连贯度不错，已经具备清晰可懂的表达底子。"
    skip_note_zh = "发音是慢功夫，今天先把语音里提到的核心感觉带出来就行，不用一口气死磕。"
    focus_points: list[dict[str, str]] = []

    if spoken_script:
        extract_prompt = f"""下面是一位美音私教刚刚对学习者说的一段语音点评逐字稿。请忠实根据这段逐字稿的内容，把私教实际讲到的每一个纠正重点（无论是 2 个、4 个还是 6 个，全部如实提炼出来，不要遗漏也不要编造语音里没提到的新问题）整理成界面要点卡。

练习原稿：
> {transcript.strip()}

私教刚才说的语音逐字稿：
> {spoken_script}

严格只输出一个 ```json 代码块：
```json
{{
  "headline_zh": "一句话总结私教这次的核心判断（32字以内）",
  "strength_zh": "私教肯定的亮点（40字以内）",
  "focus_points": [
    {{
      "tag_zh": "2-6字标签，如 语调起伏 / 弱读节奏 / 音标纠偏 / 关键词音 / 词尾失爆",
      "title_zh": "私教点出的核心问题或反复偏错的音标（1句话）",
      "how_zh": "私教给出的具体口腔动作或节奏改法（1-2句）",
      "demo_en": "原稿里对应的英文词或短语（2-7词，从练习原稿原样截取）",
      "diagram_kind": "从 u_lax / ae_open / th_tongue / r_curl / dark_l / unreleased_stop / flap_t / pitch_wave / weak_form 中挑 1 个最贴合的示意图类型，不适用可留空",
      "l1_trap_zh": "1句大白话讲清为什么中文母语者容易在这里读偏（展开详讲时用）",
      "practice_words": ["举一反三同音素/同规律日常高频词或短语1", "例词2", "例词3"],
      "mnemonic_zh": "1句超好记的口腔或节奏体感口诀（18字以内）"
    }}
  ],
  "skip_note_zh": "私教结尾的轻松减压提醒（45字以内）"
}}
```"""
        text_settings = dict(settings)
        text_settings["llm_provider"] = "openai"
        ext_res = llm_client.generate_text(
            extract_prompt,
            text_settings,
            system_instruction="你是忠实的结构化摘要助手，严格只输出合法 JSON，把语音逐字稿里提到的全部重点如实整理成 focus_points（最多 8 条）。",
        )
        if ext_res.get("ok"):
            parsed = _extract_json(ext_res.get("text", "")) or {}
            if parsed.get("headline_zh"):
                headline_zh = str(parsed["headline_zh"]).strip()
            if parsed.get("strength_zh"):
                strength_zh = str(parsed["strength_zh"]).strip()
            if parsed.get("skip_note_zh"):
                skip_note_zh = str(parsed["skip_note_zh"]).strip()
            focus_points = _normalize_focus_points(parsed.get("focus_points"), max_points=8)

    payload = {
        "ok": True,
        "exists": True,
        "cached": False,
        "provider": "openai",
        "cache_sig": cache_sig,
        "audio_url": f"/api/audio/{wav_name}",
        "duration_sec": duration_sec,
        "llm_model": used_audio_model,
        "tts_model": used_audio_model,
        "tts_voice": chosen_voice,
        "headline_zh": headline_zh,
        "strength_zh": strength_zh,
        "focus_points": focus_points,
        "skip_note_zh": skip_note_zh,
        "spoken_script": spoken_script,
    }
    try:
        _voice_review_cache_path(out_dir, session_id, "openai").write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass
    return payload


def _generate_gemini_session_voice_review(
    *,
    session_id: int,
    ref_wav: Path,
    user_wav: Path,
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any] | None,
    top_issues: list[dict[str, Any]] | None,
    azure_result: dict[str, Any] | None,
    phoneme_habits: dict[str, Any] | None,
    settings: dict[str, str],
    out_dir: Path,
    voice: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    api_key = (settings.get("gemini_api_key") or "").strip()
    if not api_key:
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    llm_model = (settings.get("gemini_model") or "").strip() or "gemini-3.8-flash"
    tts_model = (settings.get("gemini_tts_model") or "").strip() or gemini_tts.DEFAULT_MODEL
    tts_voice = (voice or settings.get("gemini_tts_voice") or "").strip() or gemini_tts.DEFAULT_VOICE

    cache_sig = f"v2_gem|{ref_wav.name}|{user_wav.name}|{llm_model}|{tts_model}|{tts_voice}"
    if not force:
        cached = get_cached_session_voice_review(session_id=session_id, out_dir=out_dir, provider="gemini")
        if cached and cached.get("cache_sig") == cache_sig:
            return cached

    ref_bytes, ref_mime = _encode_compact_audio(ref_wav, max_sec=50.0)
    usr_bytes, usr_mime = _encode_compact_audio(user_wav, max_sec=50.0)
    clues_block = _build_voice_review_clues(prosody_summary, top_issues, azure_result, phoneme_habits)

    prompt = f"""你是一位极有洞察力、说话温和务实的美音私教。请**亲耳听完附带的两段完整音频**（音频1 = 标准参考原声，音频2 = 学习者的整段模仿），并结合下面微软 Azure 检出的完整音标与诊断证据，把这次录音里真正重要、值得纠正的问题以及反复读错的共性音标一次讲透，同时写一段自然流畅的双语语音私教口播稿。

### 练习原稿（{title}）：
> {transcript.strip()}

### 微软 Azure 完整音标与声学诊断证据（结合你亲耳听感综合判断，自动忽略机器误报）：
{clues_block}

### {PERSONAL_PROFILE_TEXT}

### 教练铁律：
1. **不硬限条数与时长，以“真正重要、讲透”为准**：不必强行卡死在 2–3 条，也不用强行凑数；凡是你亲耳确认这次值得改的核心节奏、语调、失爆、关键词，以及在微软音标明细/历史习惯里**反复读错的共性音标**（请归类合并讲清唇形和舌位，串起原稿里的例词示范），都可以大方讲透（通常 3–6 个重点）。
2. **先肯定真实优点**：先用 1 句话真诚说出你在这段录音里真实听到的亮点。
3. **减压陪伴感**：明确过滤掉无伤大雅的小细节，结尾轻松提醒学习者发音是慢功夫，今天顺手改这几个重点就行。
4. **所有例子必须来自上面原稿里真实出现的词或短语**。
5. **spoken_script 口播稿规则**：
   - 不限死在 30 秒，按实际重点多少自然展开（通常 **220~480 中文字含英文示范，约 45~90 秒**），确保每个重点都能讲清“听起来哪儿偏 + 口型怎么摆 + 原稿短语示范”。
   - **严禁出现任何音标斜杠 /.../、星号、井号、编号“1. 2. 3.”、方括号或括号动作说明**，保证 TTS 读出来 100% 像真人私教发语音！

严格只输出一个 ```json 代码块：
```json
{{
  "headline_zh": "一句话总结整段听感与本次最核心的突破口（32字以内）",
  "strength_zh": "1 句结合实听的真诚肯定（40字以内）",
  "focus_points": [
    {{
      "tag_zh": "2-6字标签，如 语调起伏 / 弱读节奏 / 音标纠偏 / 关键词音 / 词尾失爆",
      "title_zh": "一句大白话点出核心问题或反复偏错的音标（锚定原稿具体词或短语）",
      "how_zh": "1-2 句具体可执行的唇形、舌位或节奏改法",
      "demo_en": "原稿里对应的英文词或短语（2-7词）",
      "diagram_kind": "从 u_lax / ae_open / th_tongue / r_curl / dark_l / unreleased_stop / flap_t / pitch_wave / weak_form 中挑 1 个最贴合的示意图类型，不适用可留空",
      "l1_trap_zh": "1句大白话讲清为什么中文母语者容易在这里读偏",
      "practice_words": ["举一反三同音素/同规律日常高频词或短语1", "例词2", "例词3"],
      "mnemonic_zh": "1句超好记的口腔或节奏体感口诀（18字以内）"
    }}
  ],
  "skip_note_zh": "1 句轻松减压提示，说明发音是慢功夫，其他零碎小问题留给后面慢慢磨（45字以内）",
  "spoken_script": "完整自然的双语私教口播稿，绝不含音标斜杠、Markdown 或括号舞台说明"
}}
```"""

    llm_settings = dict(settings)
    llm_settings["llm_provider"] = "gemini"
    llm_settings["gemini_model"] = llm_model

    llm_res = llm_client.generate_text(
        prompt,
        llm_settings,
        system_instruction=(
            "你是顶尖美音私教，擅长结合原生听觉与微软音标实测证据，把学习者本次真正重要的问题和反复偏错的共性音标讲深讲透，"
            "用温暖松弛的口语帮学习者轻松进步。严格只输出合法 JSON。"
        ),
        audio_parts=[
            (ref_bytes, ref_mime, "音频1-标准参考原声"),
            (usr_bytes, usr_mime, "音频2-学习者整段模仿"),
        ],
    )
    if not llm_res.get("ok"):
        return {"ok": False, "message": llm_res.get("message") or "Gemini 听音分析失败"}

    parsed = _extract_json(llm_res.get("text", "")) or {}
    headline_zh = str(parsed.get("headline_zh") or "整体表达清晰，重点微调下方几处节奏与常偏音标").strip()
    strength_zh = str(parsed.get("strength_zh") or "整段流畅度和完整度都不错，已经能顺利跟下来。").strip()
    skip_note_zh = str(
        parsed.get("skip_note_zh")
        or "发音是慢功夫，其他零碎小音素今天先放过，每天进步一点点就行。"
    ).strip()
    focus_points = _normalize_focus_points(parsed.get("focus_points"), max_points=8)

    spoken_script = _sanitize_spoken_script(str(parsed.get("spoken_script") or ""))
    if not spoken_script:
        parts_fallback = [strength_zh]
        for fp in focus_points:
            seg = f"{fp['title_zh']}。{fp['how_zh']}"
            if fp.get("demo_en"):
                seg += f"，比如 {fp['demo_en']}。"
            parts_fallback.append(seg)
        parts_fallback.append(skip_note_zh)
        spoken_script = " ".join(p for p in parts_fallback if p).strip()

    # Step 2: Synthesize the voice memo with Gemini 3.8 TTS (v1beta SpeechMetadata contract)
    tts_candidates: list[str] = []
    for m in [tts_model, "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]:
        if m and m not in tts_candidates:
            tts_candidates.append(m)

    tts_res: dict[str, Any] | None = None
    last_tts_err = ""
    for cand in tts_candidates:
        res = gemini_tts.synthesize_speech(
            text=spoken_script,
            api_key=api_key,
            output_dir=out_dir,
            voice=tts_voice,
            model_id=cand,
            style_prompt=VOICE_REVIEW_STYLE_PROMPT,
            max_chars=2600,
        )
        if res.get("ok") and res.get("filename"):
            tts_res = res
            break
        last_tts_err = str(res.get("message") or "")

    if not tts_res:
        return {"ok": False, "message": f"Gemini 语音点评合成失败：{last_tts_err[:220]}"}

    payload = {
        "ok": True,
        "exists": True,
        "cached": False,
        "provider": "gemini",
        "cache_sig": cache_sig,
        "audio_url": f"/api/audio/{tts_res['filename']}",
        "duration_sec": float(tts_res.get("duration_sec") or 0.0),
        "llm_model": str(llm_res.get("model") or llm_model),
        "tts_model": str(tts_res.get("model_id") or tts_model),
        "tts_voice": str(tts_res.get("voice") or tts_voice),
        "headline_zh": headline_zh,
        "strength_zh": strength_zh,
        "focus_points": focus_points,
        "skip_note_zh": skip_note_zh,
        "spoken_script": spoken_script,
    }
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
        _voice_review_cache_path(out_dir, session_id, "gemini").write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass
    return payload


def generate_session_voice_review(
    *,
    session_id: int,
    ref_wav: Path,
    user_wav: Path,
    title: str,
    transcript: str,
    prosody_summary: dict[str, Any] | None,
    top_issues: list[dict[str, Any]] | None,
    azure_result: dict[str, Any] | None,
    phoneme_habits: dict[str, Any] | None = None,
    settings: dict[str, str],
    out_dir: Path,
    provider: str = "auto",
    voice: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """
    Unified dual-engine full-audio spoken private-coach review:
    - `openai` (default when configured): OpenAI `gpt-audio-1.5` native end-to-end audio-in + audio-out
      receiving BOTH full audio tracks + full Azure word/phoneme evidence + recurring phoneme habits,
      followed by fast structured extraction of matching focus cards.
    - `gemini`: Gemini 3.8 native-audio listening + Gemini 3.8 TTS (`v1beta` SpeechMetadata).
    Each provider caches independently per session so switching back and forth is instant.
    """
    req_p = (provider or "auto").strip().lower()
    if req_p not in ("openai", "gemini"):
        req_p = "openai" if (settings.get("openai_api_key") or "").strip() else "gemini"

    if req_p == "openai":
        return _generate_openai_session_voice_review(
            session_id=session_id,
            ref_wav=ref_wav,
            user_wav=user_wav,
            title=title,
            transcript=transcript,
            prosody_summary=prosody_summary,
            top_issues=top_issues,
            azure_result=azure_result,
            phoneme_habits=phoneme_habits,
            settings=settings,
            out_dir=out_dir,
            voice=voice,
            force=force,
        )
    return _generate_gemini_session_voice_review(
        session_id=session_id,
        ref_wav=ref_wav,
        user_wav=user_wav,
        title=title,
        transcript=transcript,
        prosody_summary=prosody_summary,
        top_issues=top_issues,
        azure_result=azure_result,
        phoneme_habits=phoneme_habits,
        settings=settings,
        out_dir=out_dir,
        voice=voice,
        force=force,
    )


# ---------------------------------------------------------------------------
# Pre-Recording Private-Coach Audio Masterclass (2.5 - 4.5 min chaptered audio)
# ---------------------------------------------------------------------------

LESSON_TTS_INSTRUCTIONS = (
    "You are a warm, charismatic, deeply knowledgeable American English pronunciation private coach "
    "recording a personal audio lesson for a Chinese adult learner to listen to on headphones during breaks. "
    "Speak natural, fluent, standard Mandarin Chinese for explanations (zero foreign accent in Chinese), "
    "and switch seamlessly to authentic, crystal-clear General American English whenever demonstrating English words, "
    "linking, weak forms, or sentences—slowing down gently on breakdowns and then reading smoothly at natural speed. "
    "Keep a calm, friendly, encouraging podcast-tutor cadence with natural breaths between points."
)


def _extract_pcm24k_mono(wav_bytes: bytes) -> bytes:
    """Normalize any WAV payload into 24kHz 16-bit mono PCM for seamless multi-chapter stitching."""
    import io
    import wave

    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            if wf.getnchannels() == 1 and wf.getsampwidth() == 2 and wf.getframerate() == 24000:
                return wf.readframes(wf.getnframes())
    except Exception:
        pass

    ffmpeg = ensure_ffmpeg()
    with tempfile.TemporaryDirectory() as td:
        in_p = Path(td) / "in.wav"
        out_p = Path(td) / "out.wav"
        in_p.write_bytes(wav_bytes)
        proc = subprocess.run(
            [ffmpeg, "-y", "-i", str(in_p), "-ac", "1", "-ar", "24000", "-sample_fmt", "s16", str(out_p)],
            capture_output=True,
            timeout=20,
        )
        if proc.returncode == 0 and out_p.exists():
            with wave.open(str(out_p), "rb") as wf:
                return wf.readframes(wf.getnframes())
    return b""


def _stitch_chapter_wavs(chapter_wavs: list[bytes], pause_sec: float = 0.65) -> tuple[bytes, list[tuple[float, float]], float]:
    """Stitch multiple chapter WAV blobs into one seamless 24kHz WAV and return exact (start_sec, end_sec) per chapter."""
    import io
    import wave

    sr = 24000
    silence = b"\x00\x00" * int(sr * pause_sec)
    pcm_chunks: list[bytes] = []
    spans: list[tuple[float, float]] = []
    cursor_frames = 0

    for idx, wb in enumerate(chapter_wavs):
        pcm = _extract_pcm24k_mono(wb)
        n_frames = len(pcm) // 2
        start_s = round(cursor_frames / float(sr), 2)
        end_s = round((cursor_frames + n_frames) / float(sr), 2)
        spans.append((start_s, end_s))
        pcm_chunks.append(pcm)
        cursor_frames += n_frames
        if idx < len(chapter_wavs) - 1 and n_frames > 0:
            pcm_chunks.append(silence)
            cursor_frames += len(silence) // 2

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(b"".join(pcm_chunks))
    total_sec = round(cursor_frames / float(sr), 2)
    return buf.getvalue(), spans, total_sec


def _synthesize_openai_tts_wav(
    *,
    text: str,
    api_key: str,
    base_url: str | None,
    voice: str,
    instructions: str,
) -> dict[str, Any]:
    from openai import OpenAI

    client_kwargs: dict[str, Any] = {"api_key": api_key, "timeout": 60.0}
    if base_url and base_url.strip():
        client_kwargs["base_url"] = base_url.strip()
    client = OpenAI(**client_kwargs)

    legacy_voices = {"alloy", "echo", "fable", "onyx", "nova", "shimmer"}
    last_err = ""
    for model_id in ("gpt-4o-mini-tts", "tts-1-hd"):
        try:
            chosen_v = voice if (model_id == "gpt-4o-mini-tts" or voice in legacy_voices) else "alloy"
            kwargs: dict[str, Any] = {
                "model": model_id,
                "voice": chosen_v,
                "input": text,
                "response_format": "wav",
            }
            if model_id == "gpt-4o-mini-tts":
                kwargs["instructions"] = instructions
            resp = client.audio.speech.create(**kwargs)
            wav_bytes = resp.read() if hasattr(resp, "read") else bytes(resp.content)
            if wav_bytes and len(wav_bytes) > 100:
                return {"ok": True, "model": model_id, "wav_bytes": wav_bytes}
        except Exception as exc:
            last_err = str(exc)
            continue
    return {"ok": False, "message": f"OpenAI TTS 章节合成失败：{last_err[:200]}"}


def _call_openai_audio_lesson_script(
    *,
    api_key: str,
    base_url: str | None,
    model_candidates: list[str],
    system_prompt: str,
    user_prompt: str,
    ref_bytes: bytes,
    ref_fmt: str,
) -> dict[str, Any]:
    import base64
    from openai import OpenAI

    client_kwargs: dict[str, Any] = {"api_key": api_key, "timeout": 90.0}
    if base_url and base_url.strip():
        client_kwargs["base_url"] = base_url.strip()
    client = OpenAI(**client_kwargs)

    ref_b64 = base64.b64encode(ref_bytes).decode("ascii")
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "标准参考原声："},
                {"type": "input_audio", "input_audio": {"data": ref_b64, "format": ref_fmt}},
                {"type": "text", "text": user_prompt},
            ],
        },
    ]

    last_err = ""
    for cand in model_candidates:
        try:
            completion = client.chat.completions.create(
                model=cand,
                modalities=["text"],
                messages=messages,
            )
            msg = completion.choices[0].message if completion.choices else None
            txt = str(getattr(msg, "content", "") or "").strip()
            if txt:
                return {"ok": True, "model": cand, "text": txt}
        except Exception as exc:
            last_err = str(exc)
            continue
    return {"ok": False, "message": f"OpenAI 听原声生成精讲课脚本失败：{last_err[:220]}"}


def _summarize_study_guide_for_lesson(study_guide: dict[str, Any] | None) -> str:
    if not study_guide or not isinstance(study_guide, dict):
        return "（暂无预习总谱数据，请完全依据亲耳听到的原声节奏与语调拆解）"
    lines: list[str] = []
    groups = study_guide.get("groups") or []
    for idx, g in enumerate(groups[:12], 1):
        txt = str(g.get("text") or "").strip()
        tone = str(g.get("intonation") or "").strip()
        stress_words = [
            str(w.get("word"))
            for w in (g.get("words") or [])
            if w.get("stress") in ("primary", "focus") or w.get("is_focus")
        ]
        weak_words = [
            str(w.get("word"))
            for w in (g.get("words") or [])
            if w.get("stress") == "weak" or w.get("is_weak")
        ]
        phenomena = []
        for w in g.get("words") or []:
            if w.get("flap_t"):
                phenomena.append(f"FlapT:{w.get('word')}")
            if w.get("unreleased") or w.get("elided_stop"):
                phenomena.append(f"失爆:{w.get('word')}")
            if w.get("link_next"):
                phenomena.append(f"连读:{w.get('word')}")
        line = f"意群{idx}：{txt}"
        meta = []
        if tone:
            meta.append(f"语调={tone}")
        if stress_words:
            meta.append("重读=" + "/".join(stress_words[:5]))
        if weak_words:
            meta.append("弱读=" + "/".join(weak_words[:5]))
        if phenomena:
            meta.append("技巧=" + "、".join(phenomena[:6]))
        if meta:
            line += f" （{'；'.join(meta)}）"
        lines.append(line)
    return "\n".join(lines) or "（暂无意群数据）"


def generate_material_audio_lesson(
    *,
    material_id: int,
    ref_wav: Path,
    title: str,
    transcript: str,
    study_guide: dict[str, Any] | None,
    phoneme_habits: dict[str, Any] | None,
    settings: dict[str, str],
    out_dir: Path,
    provider: str = "auto",
    voice: str | None = None,
) -> dict[str, Any]:
    """
    Generate a 2.5 - 4.5 minute chaptered Pre-Recording Private-Coach Audio Masterclass:
    1. Native audio model (`gpt-audio-1.5` on OpenAI, or `gemini-3.8-flash` on Gemini) listens directly
       to the reference WAV + acoustic rhythm sheet + learner's recurring phoneme habits, and writes
       a detailed 4-6 chapter private-coach audio lesson script.
    2. Each chapter is synthesized cleanly (`gpt-4o-mini-tts` on OpenAI or `gemini-3.8-flash-lite-tts` on Gemini)
       and stitched into one seamless WAV with exact per-chapter timestamps for instant chapter jumping
       and offline/commute listening!
    """
    import hashlib

    req_p = (provider or "auto").strip().lower()
    if req_p not in ("openai", "gemini"):
        req_p = "openai" if (settings.get("openai_api_key") or "").strip() else "gemini"

    if req_p == "openai" and not (settings.get("openai_api_key") or "").strip():
        return {"ok": False, "message": "请先在「插件设置」配置 OpenAI API Key。"}
    if req_p == "gemini" and not (settings.get("gemini_api_key") or "").strip():
        return {"ok": False, "message": "请先在「插件设置」配置 Gemini API Key。"}

    ref_bytes, ref_mime = _encode_compact_audio(ref_wav, max_sec=60.0)
    ref_fmt = "mp3" if "mp3" in ref_mime else "wav"
    guide_block = _summarize_study_guide_for_lesson(study_guide)

    hist_lines: list[str] = []
    if phoneme_habits and isinstance(phoneme_habits, dict):
        for h in (phoneme_habits.get("habits") or [])[:2]:
            if h.get("fossilized"):
                hist_lines.append(f"- 历史习惯：{h.get('label')}（累计 {h.get('count')} 次）")
        for pv in (phoneme_habits.get("phoneme_vectors") or [])[:5]:
            if pv.get("count", 0) >= 2:
                hist_lines.append(f"- 历史易偏音标：{pv.get('vector')}（曾出现在 {'、'.join((pv.get('words') or [])[:4])}）")
    hist_block = "\n".join(hist_lines) or "（暂无历史习惯记录，结合下方 4 大常见中国学习者弱点即可）"

    lesson_prompt = f"""你是一位顶级、声音温和、极其擅长拆解美式英语发音细节的真人私教。
学习者准备练习下面这段英文原声，希望在**正式开口录音之前**，能在白天通勤、散步或午休时戴上耳机，先听一段 **2.5 到 4 分钟的“私教语音精讲课”**，把这段原声的语音语调、节奏起伏、连读弱读、失爆和易错音标提前彻底听懂，晚上录音就能事半功倍！

### 原稿（{title}）：
> {transcript.strip()}

### 声学预习总谱线索（供辅助参考，请以你亲耳听到的原声为准）：
{guide_block}

### 学习者个人高频弱点档案（如果原稿里踩中了这些音，务必重点提前预警）：
{hist_block}
{PERSONAL_PROFILE_TEXT}

### 精讲课编排要求（4 到 6 个循序渐进的章节，总口播字数控制在 650–1050 中文字含英文示范，播出来约 2.5–4 分钟）：
- **第 1 章（整体听感与语调地图）**：先亲耳描述这段原声的整体语气情绪、语速节奏感、整段最重要的 2–3 个声音高点（重读/抬高）和低谷（轻带过的虚词），帮学习者先建立全局画面感。
- **第 2–4 章（逐句/逐意群深度拆解与领读）**：把原稿按自然语义分成 2 到 3 组，**不跳过任何关键句**，逐一讲透：
  1. 哪些词连读、哪里失去爆破（讲清舌头/嘴唇停住不送气的体感）、哪里有 Flap T 或弱读；
  2. 重点难词怎么摆唇形和舌位；
  3. 每讲完一个短语，在 `spoken_script` 里自然慢速拆读一遍，再常速顺读一遍，像真人带着跟读！
- **最后一章（个人避坑清单 & 开口前心法）**：针对这段原稿最容易让中国学习者读平/读硬的 2–3 个雷区，结合学习者历史弱点再敲一次黑板，用温暖鼓励收尾，告诉他听完这遍已经把坑排完了，晚上轻松张嘴录就行。

### 口播稿绝对铁律（每章 `spoken_script`）：
- 像真人播客私教聊天一样自然、松弛、有呼吸感，中文地道、英文示范清晰。
- **严禁出现任何音标斜杠 /.../、星号、井号、编号“1. 2. 3.”、方括号或括号舞台指示**！提到某个音时直接用嘴巴示范或说大白话口型动作。

严格只输出一个 ```json 代码块：
```json
{{
  "title_zh": "本节私教精讲课标题（22字以内，例如：把重读抬起来，弱读轻滑过去）",
  "overview_zh": "2 句话概括这节 3 分钟语音课将帮你解决哪几个最核心的读法难点",
  "chapters": [
    {{
      "title_zh": "章节标题（14字以内）",
      "tag_zh": "2-5字标签，如 语调地图 / 连读失爆 / 弱读节奏 / 音标避坑 / 开口心法",
      "focus_en": "本章核心拆解的英文句子或短语（原样取自原稿）",
      "key_points_zh": [
        "本节要点 1（简洁清晰，方便边听边扫一眼）",
        "本节要点 2"
      ],
      "diagram_kind": "从 u_lax / ae_open / th_tongue / r_curl / dark_l / unreleased_stop / flap_t / pitch_wave / weak_form 中选最贴合的 1 个，无则留空",
      "spoken_script": "这一章完整的自然双语口播稿（130–220字含英文示范，严禁音标斜杠和Markdown）"
    }}
  ]
}}
```"""

    # Step 1: Generate chaptered masterclass script by actually listening to ref_wav
    if req_p == "openai":
        audio_model = (settings.get("openai_audio_model") or "").strip() or DEFAULT_OPENAI_AUDIO_MODEL
        raw_voice = (voice or settings.get("openai_audio_voice") or DEFAULT_OPENAI_AUDIO_VOICE).strip().lower()
        chosen_voice = raw_voice if raw_voice in OPENAI_AUDIO_VOICES else DEFAULT_OPENAI_AUDIO_VOICE
        model_cands: list[str] = []
        for cand in [audio_model, "gpt-audio-1.5", "gpt-audio"]:
            if cand and cand not in model_cands:
                model_cands.append(cand)
        script_res = _call_openai_audio_lesson_script(
            api_key=settings["openai_api_key"].strip(),
            base_url=settings.get("openai_base_url"),
            model_candidates=model_cands,
            system_prompt="你是顶级美式发音私教，亲耳听完标准原声后设计极具画面感、详实又轻松的分章节语音精讲课。严格只输出合法 JSON。",
            user_prompt=lesson_prompt,
            ref_bytes=ref_bytes,
            ref_fmt=ref_fmt,
        )
        if not script_res.get("ok"):
            return script_res
        used_llm_model = str(script_res.get("model") or audio_model)
        raw_text = str(script_res.get("text") or "")
    else:
        llm_model = (settings.get("gemini_model") or "").strip() or "gemini-3.8-flash"
        chosen_voice = (voice or settings.get("gemini_tts_voice") or "").strip() or gemini_tts.DEFAULT_VOICE
        gem_settings = dict(settings)
        gem_settings["llm_provider"] = "gemini"
        gem_settings["gemini_model"] = llm_model
        script_res = llm_client.generate_text(
            lesson_prompt,
            gem_settings,
            system_instruction="你是顶级美式发音私教，亲耳听完标准原声后设计详实又轻松的分章节语音精讲课。严格只输出合法 JSON。",
            audio_parts=[(ref_bytes, ref_mime, "标准参考原声")],
        )
        if not script_res.get("ok"):
            return {"ok": False, "message": script_res.get("message") or "Gemini 生成精讲课脚本失败"}
        used_llm_model = str(script_res.get("model") or llm_model)
        raw_text = str(script_res.get("text") or "")

    parsed = _extract_json(raw_text) or {}
    title_zh = str(parsed.get("title_zh") or f"《{title}》私教录前精讲课").strip()
    overview_zh = str(parsed.get("overview_zh") or "先听懂整段的语调高低、连读弱读与高频音标雷区，再开口模仿事半功倍。").strip()
    raw_chapters = parsed.get("chapters") if isinstance(parsed.get("chapters"), list) else []

    chapters: list[dict[str, Any]] = []
    for idx, ch in enumerate(raw_chapters[:7], 1):
        if not isinstance(ch, dict):
            continue
        sp = _sanitize_spoken_script(str(ch.get("spoken_script") or ""))
        if not sp:
            continue
        dk = str(ch.get("diagram_kind") or "").strip().lower()
        if dk not in VALID_DIAGRAM_KINDS:
            dk = ""
        kps = [str(x).strip() for x in (ch.get("key_points_zh") or []) if str(x).strip()][:4]
        chapters.append(
            {
                "index": idx,
                "title_zh": str(ch.get("title_zh") or f"第 {idx} 节").strip(),
                "tag_zh": str(ch.get("tag_zh") or "精讲").strip()[:12],
                "focus_en": str(ch.get("focus_en") or "").strip()[:160],
                "key_points_zh": kps,
                "diagram_kind": dk,
                "spoken_script": sp,
            }
        )

    if not chapters:
        return {"ok": False, "message": "生成的精讲课章节为空，请重试。"}

    # Step 2: Synthesize each chapter cleanly & stitch into one seamless WAV with exact chapter timestamps
    chapter_wavs: list[bytes] = []
    used_tts_model = ""
    if req_p == "openai":
        oai_key = settings["openai_api_key"].strip()
        oai_base = settings.get("openai_base_url")
        for ch in chapters:
            t_res = _synthesize_openai_tts_wav(
                text=ch["spoken_script"],
                api_key=oai_key,
                base_url=oai_base,
                voice=chosen_voice,
                instructions=LESSON_TTS_INSTRUCTIONS,
            )
            if not t_res.get("ok"):
                return t_res
            used_tts_model = str(t_res.get("model") or "gpt-4o-mini-tts")
            chapter_wavs.append(t_res["wav_bytes"])
    else:
        gem_key = settings["gemini_api_key"].strip()
        gem_tts_model = (settings.get("gemini_tts_model") or "").strip() or gemini_tts.DEFAULT_MODEL
        for ch in chapters:
            t_res = gemini_tts.synthesize_speech(
                text=ch["spoken_script"],
                api_key=gem_key,
                output_dir=out_dir,
                voice=chosen_voice,
                model_id=gem_tts_model,
                style_prompt=LESSON_TTS_INSTRUCTIONS,
                max_chars=1800,
            )
            if not t_res.get("ok") or not t_res.get("path"):
                return {"ok": False, "message": t_res.get("message") or "Gemini TTS 章节合成失败"}
            used_tts_model = str(t_res.get("model_id") or gem_tts_model)
            chapter_wavs.append(Path(t_res["path"]).read_bytes())

    stitched_wav, spans, total_sec = _stitch_chapter_wavs(chapter_wavs, pause_sec=0.65)
    for ch, (s_sec, e_sec) in zip(chapters, spans):
        ch["start_sec"] = s_sec
        ch["end_sec"] = e_sec

    out_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(stitched_wav[:4096] + f"{material_id}|{req_p}|{chosen_voice}".encode("utf-8")).hexdigest()[:14]
    wav_name = f"audio_lesson_m{int(material_id)}_{req_p}_{digest}.wav"
    wav_path = out_dir / wav_name
    tmp_path = wav_path.with_suffix(".tmp.wav")
    tmp_path.write_bytes(stitched_wav)
    tmp_path.replace(wav_path)

    full_script = "\n\n".join(f"【{ch['title_zh']}】\n{ch['spoken_script']}" for ch in chapters)

    return {
        "ok": True,
        "cached": False,
        "material_id": int(material_id),
        "provider": req_p,
        "llm_model": used_llm_model,
        "tts_model": used_tts_model,
        "tts_voice": chosen_voice,
        "audio_url": f"/api/audio/{wav_name}",
        "duration_sec": total_sec,
        "title_zh": title_zh,
        "overview_zh": overview_zh,
        "chapters": chapters,
        "full_script": full_script,
    }
