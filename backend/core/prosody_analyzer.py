from __future__ import annotations

import difflib
import re
from pathlib import Path
from typing import Any

import numpy as np
import parselmouth
from scipy.ndimage import median_filter

# Common function / weak-form words for stress/reduction diagnostics
FUNCTION_WORDS = {
    "a", "an", "the", "to", "of", "in", "on", "at", "for", "with", "from",
    "by", "as", "into", "about", "that", "this", "it", "is", "are", "was",
    "were", "be", "been", "am", "do", "does", "did", "have", "has", "had",
    "will", "would", "can", "could", "should", "may", "might", "and", "or",
    "but", "if", "so", "than", "then", "you", "your", "i", "me", "my", "we",
    "us", "our", "he", "him", "his", "she", "her", "they", "them", "their",
    "gonna", "wanna", "gotta", "just", "even", "really",
}


def _normalize_word(word: str) -> str:
    return re.sub(r"[^a-z0-9']+", "", (word or "").lower()).strip()


def _extract_contour(
    wav_path: Path,
    time_step: float = 0.02,
    pitch_floor: float = 75.0,
    pitch_ceiling: float = 500.0,
) -> dict[str, Any]:
    sound = parselmouth.Sound(str(wav_path))
    duration = float(sound.get_total_duration())

    pitch = sound.to_pitch_ac(
        time_step=time_step,
        pitch_floor=pitch_floor,
        pitch_ceiling=pitch_ceiling,
    )
    times = np.arange(0.0, duration, time_step)
    if len(times) == 0:
        times = np.array([0.0])

    f0_raw = np.array([pitch.get_value_at_time(float(t)) for t in times], dtype=float)
    voiced_mask = np.isfinite(f0_raw) & (f0_raw > 0)

    semitones = np.full_like(f0_raw, np.nan, dtype=float)
    median_f0 = 0.0
    if np.any(voiced_mask):
        voiced_vals = f0_raw[voiced_mask]
        median_f0 = float(np.median(voiced_vals))
        st_voiced = 12.0 * np.log2(voiced_vals / median_f0)
        st_voiced = np.clip(st_voiced, -14.0, 14.0)
        if len(st_voiced) >= 5:
            st_voiced = median_filter(st_voiced, size=3)
        semitones[voiced_mask] = st_voiced

    intensity = sound.to_intensity(minimum_pitch=pitch_floor, time_step=time_step)
    int_raw = np.array([intensity.get_value(float(t)) for t in times], dtype=float)
    int_valid = np.isfinite(int_raw)
    int_norm = np.full_like(int_raw, np.nan, dtype=float)
    if np.any(int_valid):
        active_vals = int_raw[int_valid]
        floor_db = float(np.percentile(active_vals, 15))
        speech_mask = int_valid & (int_raw > floor_db + 3.0)
        ref_db = float(np.median(int_raw[speech_mask])) if np.any(speech_mask) else float(np.median(active_vals))
        norm_vals = np.clip(int_raw[int_valid] - ref_db, -30.0, 18.0)
        int_norm[int_valid] = norm_vals

    env = np.nan_to_num(int_norm, nan=-30.0)
    env = np.clip((env + 30.0) / 48.0, 0.0, 1.0)
    if len(env) >= 5:
        kernel = np.ones(5) / 5.0
        env = np.convolve(env, kernel, mode="same")

    return {
        "duration": round(duration, 3),
        "times": times,
        "f0_st": semitones,
        "intensity_db": int_norm,
        "envelope": env,
        "median_f0_hz": round(median_f0, 1),
        "voiced_ratio": round(float(np.mean(voiced_mask)), 3),
        "pitch_range_st": round(
            float(np.nanpercentile(semitones, 95) - np.nanpercentile(semitones, 5))
            if np.any(voiced_mask)
            else 0.0,
            2,
        ),
    }


def extract_word_prosody_features(
    wav_path: Path,
    words: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Compute word-level normalized prosody features anchored to Azure word timestamps:
      - rel_db: mean voiced/active intensity (dB) of the word minus whole-utterance active mean (dB)
      - rel_st: mean pitch (semitones) of the word minus speaker median pitch (semitones)
      - rel_dur: word duration / sum of active word durations
    """
    if not words:
        return []

    sound = parselmouth.Sound(str(wav_path))
    duration = float(sound.get_total_duration())
    time_step = 0.01
    pitch = sound.to_pitch_ac(time_step=time_step, pitch_floor=75.0, pitch_ceiling=500.0)
    intensity = sound.to_intensity(minimum_pitch=75.0, time_step=time_step)

    times = np.arange(0.0, duration, time_step)
    if len(times) == 0:
        return []

    f0_raw = np.array([pitch.get_value_at_time(float(t)) for t in times], dtype=float)
    voiced = np.isfinite(f0_raw) & (f0_raw > 0)
    median_f0 = float(np.median(f0_raw[voiced])) if np.any(voiced) else 0.0
    st_arr = np.full_like(f0_raw, np.nan, dtype=float)
    if median_f0 > 0:
        st_v = np.clip(12.0 * np.log2(f0_raw[voiced] / median_f0), -14.0, 14.0)
        st_arr[voiced] = st_v

    int_raw = np.array([intensity.get_value(float(t)) for t in times], dtype=float)
    int_valid = np.isfinite(int_raw)
    if np.any(int_valid):
        floor_db = float(np.percentile(int_raw[int_valid], 15))
        active_mask = int_valid & (int_raw > floor_db + 3.0)
        utt_mean_db = float(np.mean(int_raw[active_mask])) if np.any(active_mask) else float(np.mean(int_raw[int_valid]))
    else:
        floor_db = -60.0
        utt_mean_db = 0.0

    # Active total word duration (excluding omissions / zero-duration)
    total_word_dur = sum(
        max(0.0, float(w.get("duration_sec", 0.0)))
        for w in words
        if (w.get("error_type") or "None") != "Omission"
    )
    if total_word_dur <= 0:
        total_word_dur = max(duration, 0.01)

    enriched: list[dict[str, Any]] = []
    for w in words:
        start_sec = float(w.get("offset_sec", 0.0))
        dur_sec = float(w.get("duration_sec", 0.0))
        end_sec = start_sec + dur_sec
        err_type = w.get("error_type") or "None"

        if err_type == "Omission" or dur_sec <= 0.01:
            enriched.append(
                {
                    "word": w.get("word", ""),
                    "norm": _normalize_word(w.get("word", "")),
                    "offset_ms": round(start_sec * 1000.0, 1),
                    "duration_ms": round(dur_sec * 1000.0, 1),
                    "offset_sec": round(start_sec, 3),
                    "duration_sec": round(dur_sec, 3),
                    "end_sec": round(end_sec, 3),
                    "rel_db": None,
                    "rel_st": None,
                    "rel_dur": 0.0,
                    "error_type": err_type,
                    "accuracy_score": w.get("accuracy_score"),
                }
            )
            continue

        mask = (times >= start_sec) & (times <= end_sec)
        if not np.any(mask):
            idx = int(np.clip(round(start_sec / time_step), 0, len(times) - 1))
            mask[idx] = True

        w_int = int_raw[mask]
        w_int_valid = np.isfinite(w_int)
        w_active = w_int_valid & (w_int > floor_db + 2.0)
        if np.any(w_active):
            rel_db = round(float(np.mean(w_int[w_active]) - utt_mean_db), 2)
        elif np.any(w_int_valid):
            rel_db = round(float(np.mean(w_int[w_int_valid]) - utt_mean_db), 2)
        else:
            rel_db = None

        w_st = st_arr[mask]
        w_st_valid = np.isfinite(w_st)
        rel_st = round(float(np.mean(w_st[w_st_valid])), 2) if np.any(w_st_valid) else None
        rel_dur = round(dur_sec / total_word_dur, 4)

        enriched.append(
            {
                "word": w.get("word", ""),
                "norm": _normalize_word(w.get("word", "")),
                "offset_ms": round(start_sec * 1000.0, 1),
                "duration_ms": round(dur_sec * 1000.0, 1),
                "offset_sec": round(start_sec, 3),
                "duration_sec": round(dur_sec, 3),
                "end_sec": round(end_sec, 3),
                "rel_db": rel_db,
                "rel_st": rel_st,
                "rel_dur": rel_dur,
                "error_type": err_type,
                "accuracy_score": w.get("accuracy_score"),
            }
        )

    return enriched


def align_and_diagnose_word_prosody(
    ref_words: list[dict[str, Any]],
    user_words: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Align reference words and user words using difflib.SequenceMatcher on normalized tokens.
    Returns (aligned_word_pairs, word_prosody_issues).
    """
    if not ref_words or not user_words:
        return [], []

    ref_tokens = [w.get("norm") or _normalize_word(w.get("word", "")) for w in ref_words]
    usr_tokens = [w.get("norm") or _normalize_word(w.get("word", "")) for w in user_words]

    sm = difflib.SequenceMatcher(None, ref_tokens, usr_tokens, autojunk=False)
    aligned: list[dict[str, Any]] = []
    issues: list[dict[str, Any]] = []

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag != "equal":
            continue
        for k in range(i2 - i1):
            rw = ref_words[i1 + k]
            uw = user_words[j1 + k]
            norm = ref_tokens[i1 + k]
            if not norm:
                continue

            r_db = rw.get("rel_db")
            u_db = uw.get("rel_db")
            r_st = rw.get("rel_st")
            u_st = uw.get("rel_st")
            r_dur = rw.get("rel_dur") or 0.0
            u_dur = uw.get("rel_dur") or 0.0

            delta_db = round(u_db - r_db, 2) if (r_db is not None and u_db is not None) else None
            delta_st = round(u_st - r_st, 2) if (r_st is not None and u_st is not None) else None
            dur_ratio = round(u_dur / r_dur, 2) if r_dur > 0.001 and u_dur > 0 else None

            pair = {
                "word": rw.get("word") or uw.get("word") or "",
                "norm": norm,
                "is_function_word": norm in FUNCTION_WORDS,
                "ref_start_sec": rw.get("offset_sec", 0.0),
                "ref_end_sec": rw.get("end_sec", rw.get("offset_sec", 0.0) + rw.get("duration_sec", 0.3)),
                "user_start_sec": uw.get("offset_sec", 0.0),
                "user_end_sec": uw.get("end_sec", uw.get("offset_sec", 0.0) + uw.get("duration_sec", 0.3)),
                "ref_rel_db": r_db,
                "user_rel_db": u_db,
                "ref_rel_st": r_st,
                "user_rel_st": u_st,
                "ref_rel_dur": r_dur,
                "user_rel_dur": u_dur,
                "delta_db": delta_db,
                "delta_st": delta_st,
                "dur_ratio": dur_ratio,
                "diagnosis": None,
            }

            # Rule 1: 过度重读 / 弱读不足
            is_weak_slot = (r_db is not None and r_db <= -1.5) or (norm in FUNCTION_WORDS)
            over_stressed = False
            if is_weak_slot and delta_db is not None:
                if delta_db >= 3.5:
                    over_stressed = True
                elif delta_db >= 2.5 and (
                    (delta_st is not None and delta_st >= 2.5)
                    or (dur_ratio is not None and dur_ratio >= 1.45)
                ):
                    over_stressed = True

            # Rule 2: 核心重音发平 / 不够突出
            under_stressed = (
                r_db is not None
                and r_db >= 2.0
                and delta_db is not None
                and delta_db <= -3.5
                and delta_st is not None
                and delta_st <= -2.5
            )

            if over_stressed:
                pair["diagnosis"] = "over_stress"
                extras = []
                if delta_db is not None:
                    extras.append(f"比原声响 {delta_db:+.1f} dB")
                if delta_st is not None and delta_st >= 2.0:
                    extras.append(f"音高高 {delta_st:+.1f} 半音")
                if dur_ratio is not None and dur_ratio >= 1.35:
                    extras.append(f"时长 {dur_ratio:.2f}x")
                detail = f"该词在参考原声中处于弱读位（{'，'.join(extras)}），建议轻带而过、检查词组重音是否放反。"
                score = abs(delta_db or 0) * 11.0 + max(0.0, (delta_st or 0)) * 5.0
                issues.append(
                    {
                        "id": f"wpro-over-{norm}-{pair['ref_start_sec']}",
                        "source": "prosody",
                        "category": "word_over_stress",
                        "severity": "high" if (delta_db or 0) >= 4.5 else "medium",
                        "score": round(min(92.0, 50.0 + score), 1),
                        "start_sec": pair["ref_start_sec"],
                        "end_sec": pair["ref_end_sec"],
                        "user_start_sec": pair["user_start_sec"],
                        "user_end_sec": pair["user_end_sec"],
                        "title": f"重读过度：{pair['word']}（{delta_db:+.1f} dB）",
                        "detail": detail,
                        "word": pair["word"],
                        "error_type": None,
                        "accuracy_score": uw.get("accuracy_score"),
                        "metrics": {
                            "delta_db": delta_db,
                            "delta_st": delta_st,
                            "dur_ratio": dur_ratio,
                            "ref_rel_db": r_db,
                            "user_rel_db": u_db,
                        },
                    }
                )
            elif under_stressed:
                pair["diagnosis"] = "under_stress"
                detail = (
                    f"该词是原声中的核心重音词（比原声低 {delta_db:.1f} dB，"
                    f"音高差 {delta_st:+.1f} 半音），建议把音高和力度再拉起来。"
                )
                score = abs(delta_db or 0) * 11.0 + abs(delta_st or 0) * 5.0
                issues.append(
                    {
                        "id": f"wpro-under-{norm}-{pair['ref_start_sec']}",
                        "source": "prosody",
                        "category": "word_under_stress",
                        "severity": "high" if (delta_db or 0) <= -5.0 else "medium",
                        "score": round(min(92.0, 50.0 + score), 1),
                        "start_sec": pair["ref_start_sec"],
                        "end_sec": pair["ref_end_sec"],
                        "user_start_sec": pair["user_start_sec"],
                        "user_end_sec": pair["user_end_sec"],
                        "title": f"重音不够突出：{pair['word']}（{delta_db:+.1f} dB）",
                        "detail": detail,
                        "word": pair["word"],
                        "error_type": None,
                        "accuracy_score": uw.get("accuracy_score"),
                        "metrics": {
                            "delta_db": delta_db,
                            "delta_st": delta_st,
                            "dur_ratio": dur_ratio,
                            "ref_rel_db": r_db,
                            "user_rel_db": u_db,
                        },
                    }
                )

            aligned.append(pair)

    issues.sort(key=lambda x: x["score"], reverse=True)
    return aligned, issues


def _dtw_align_indices(ref_env: np.ndarray, user_env: np.ndarray, band_ratio: float | None = None) -> np.ndarray:
    n = len(ref_env)
    m = len(user_env)
    if n == 0 or m == 0:
        return np.zeros(n, dtype=int)

    if band_ratio is None:
        ratio = m / n
        band_ratio = max(0.30, min(0.80, abs(1.0 - ratio) + 0.28))

    max_len = 420
    step_n = max(1, int(np.ceil(n / max_len)))
    step_m = max(1, int(np.ceil(m / max_len)))
    r = ref_env[::step_n]
    u = user_env[::step_m]
    rn, um = len(r), len(u)

    band = max(18, int(max(rn, um) * band_ratio))
    inf = 1e18
    cost = np.full((rn + 1, um + 1), inf, dtype=np.float64)
    cost[0, 0] = 0.0

    for i in range(1, rn + 1):
        j_center = int(i * um / rn)
        j_start = max(1, j_center - band)
        j_end = min(um, j_center + band)
        ri = r[i - 1]
        for j in range(j_start, j_end + 1):
            d = abs(ri - u[j - 1])
            best_prev = min(cost[i - 1, j], cost[i, j - 1], cost[i - 1, j - 1])
            cost[i, j] = d + best_prev

    i, j = rn, um
    pairs: list[tuple[int, int]] = []
    while i > 0 and j > 0:
        pairs.append((i - 1, j - 1))
        prevs = [
            (cost[i - 1, j - 1], i - 1, j - 1),
            (cost[i - 1, j], i - 1, j),
            (cost[i, j - 1], i, j - 1),
        ]
        _, i, j = min(prevs, key=lambda x: x[0])
    pairs.reverse()

    mapped_u = np.zeros(rn, dtype=float)
    counts = np.zeros(rn, dtype=float)
    for ri, uj in pairs:
        mapped_u[ri] += uj
        counts[ri] += 1.0
    valid = counts > 0
    mapped_u[valid] /= counts[valid]
    if not np.all(valid):
        xp = np.where(valid)[0]
        if len(xp) > 0:
            mapped_u = np.interp(np.arange(rn), xp, mapped_u[xp])

    orig_ref_pos = np.linspace(0, rn - 1, n)
    ds_mapped = np.interp(orig_ref_pos, np.arange(rn), mapped_u)
    return np.clip(np.round(ds_mapped * step_m).astype(int), 0, m - 1)


def _safe_float(val: float) -> float | None:
    if val is None or not np.isfinite(val):
        return None
    return round(float(val), 2)


def _detect_fallback_prosody_issues(
    ref_times: np.ndarray,
    ref_st: np.ndarray,
    aligned_user_st: np.ndarray,
    ref_int: np.ndarray,
    aligned_user_int: np.ndarray,
    max_issues: int = 5,
) -> list[dict[str, Any]]:
    """Fallback interval-based prosody alerts ONLY when word-level timestamps are unavailable."""
    issues: list[dict[str, Any]] = []
    win_len = max(5, int(0.45 / 0.02))
    n = len(ref_times)
    candidates: list[tuple[float, dict[str, Any]]] = []
    idx = 0
    while idx < n:
        end = min(n, idx + win_len)
        r_p, u_p = ref_st[idx:end], aligned_user_st[idx:end]
        r_i, u_i = ref_int[idx:end], aligned_user_int[idx:end]

        both_v = np.isfinite(r_p) & np.isfinite(u_p)
        pitch_diff = float(np.mean(np.abs(r_p[both_v] - u_p[both_v]))) if np.sum(both_v) >= 4 else 0.0
        pitch_signed = float(np.mean(u_p[both_v] - r_p[both_v])) if np.sum(both_v) >= 4 else 0.0

        both_i = np.isfinite(r_i) & np.isfinite(u_i) & ((r_i > -18) | (u_i > -18))
        int_diff = float(np.mean(np.abs(r_i[both_i] - u_i[both_i]))) if np.sum(both_i) >= 5 else 0.0
        int_signed = float(np.mean(u_i[both_i] - r_i[both_i])) if np.sum(both_i) >= 5 else 0.0

        score = pitch_diff * 1.4 + int_diff * 0.65
        if score > 5.0:
            t_start = round(float(ref_times[idx]), 2)
            t_end = round(float(ref_times[min(end - 1, n - 1)]), 2)
            if pitch_diff >= int_diff * 0.7 and pitch_diff >= 2.8:
                direction = "偏低" if pitch_signed < 0 else "偏高"
                title = f"语调{direction}（约 {t_start:.1f}s–{t_end:.1f}s）"
                detail = f"音高差约 {pitch_diff:.1f} 半音（{direction}），开启 Azure 后可精确锚定到单词。"
            else:
                direction = "偏弱" if int_signed < 0 else "偏响"
                title = f"力度{direction}（约 {t_start:.1f}s–{t_end:.1f}s）"
                detail = f"相对响度差约 {int_diff:.1f} dB（{direction}），开启 Azure 后可精确锚定到单词。"
            candidates.append(
                (
                    score,
                    {
                        "id": f"prosody-{len(candidates) + 1}",
                        "source": "prosody",
                        "category": "prosody_interval",
                        "severity": "high" if score >= 9.0 else "medium",
                        "score": round(score, 1),
                        "start_sec": t_start,
                        "end_sec": t_end,
                        "user_start_sec": t_start,
                        "user_end_sec": t_end,
                        "title": title,
                        "detail": detail,
                        "word": None,
                        "error_type": None,
                        "accuracy_score": None,
                    },
                )
            )
            idx += int(win_len * 0.85)
        else:
            idx += max(3, win_len // 3)
    candidates.sort(key=lambda x: x[0], reverse=True)
    issues = [item for _, item in candidates[:max_issues]]
    issues.sort(key=lambda x: x["start_sec"])
    return issues


def analyze_dual_tracks(ref_wav: Path, user_wav: Path) -> dict[str, Any]:
    """
    Extract normalized F0/Intensity curves in both raw and DTW-aligned coordinates.
    Applies V1.1 duration circuit breaker when ratio is outside [0.65x, 1.50x].
    """
    ref = _extract_contour(ref_wav)
    user = _extract_contour(user_wav)

    duration_ratio = round(user["duration"] / ref["duration"], 2) if ref["duration"] > 0 else 1.0
    duration_mismatch = duration_ratio < 0.65 or duration_ratio > 1.50
    duration_warning = None
    if duration_mismatch:
        duration_warning = (
            f"音频遍数或文本长度不匹配（当前时长比 {duration_ratio:.2f}x："
            f"参考 {ref['duration']:.1f}s vs 我的 {user['duration']:.1f}s，合理范围 0.65x ~ 1.50x）。"
            "请先截取单遍后再比对，已自动熔断全局 DTW 对齐曲线。"
        )

    if duration_mismatch:
        return {
            "summary": {
                "ref_duration": ref["duration"],
                "user_duration": user["duration"],
                "duration_ratio": duration_ratio,
                "duration_mismatch": True,
                "duration_warning": duration_warning,
                "ref_median_f0_hz": ref["median_f0_hz"],
                "user_median_f0_hz": user["median_f0_hz"],
                "ref_pitch_range_st": ref["pitch_range_st"],
                "user_pitch_range_st": user["pitch_range_st"],
                "pitch_correlation": None,
                "pitch_mae_st": None,
            },
            "aligned_series": [],
            "raw_series": [],
            "prosody_issues": [],
        }

    aligned_idx = _dtw_align_indices(ref["envelope"], user["envelope"])
    aligned_user_st = user["f0_st"][aligned_idx]
    aligned_user_int = user["intensity_db"][aligned_idx]

    n_ref = len(ref["times"])
    stride_aligned = max(1, int(np.ceil(n_ref / 260)))
    aligned_points: list[dict[str, Any]] = []
    for i in range(0, n_ref, stride_aligned):
        aligned_points.append(
            {
                "t": round(float(ref["times"][i]), 3),
                "user_t": round(float(user["times"][aligned_idx[i]]), 3),
                "ref_pitch": _safe_float(ref["f0_st"][i]),
                "user_pitch": _safe_float(aligned_user_st[i]),
                "ref_intensity": _safe_float(ref["intensity_db"][i]),
                "user_intensity": _safe_float(aligned_user_int[i]),
            }
        )

    max_dur = max(ref["duration"], user["duration"], 0.1)
    raw_grid = np.linspace(0.0, max_dur, min(260, max(len(ref["times"]), len(user["times"]))))
    raw_points: list[dict[str, Any]] = []
    for t in raw_grid:
        ri = int(np.searchsorted(ref["times"], t))
        ui = int(np.searchsorted(user["times"], t))
        r_p = ref["f0_st"][ri] if ri < len(ref["times"]) else np.nan
        u_p = user["f0_st"][ui] if ui < len(user["times"]) else np.nan
        r_i = ref["intensity_db"][ri] if ri < len(ref["times"]) else np.nan
        u_i = user["intensity_db"][ui] if ui < len(user["times"]) else np.nan
        raw_points.append(
            {
                "t": round(float(t), 3),
                "ref_pitch": _safe_float(r_p),
                "user_pitch": _safe_float(u_p),
                "ref_intensity": _safe_float(r_i),
                "user_intensity": _safe_float(u_i),
            }
        )

    both_v = np.isfinite(ref["f0_st"]) & np.isfinite(aligned_user_st)
    pitch_corr = None
    pitch_mae = None
    if np.sum(both_v) >= 8:
        corr = np.corrcoef(ref["f0_st"][both_v], aligned_user_st[both_v])[0, 1]
        if np.isfinite(corr):
            pitch_corr = round(float(corr), 3)
        pitch_mae = round(float(np.mean(np.abs(ref["f0_st"][both_v] - aligned_user_st[both_v]))), 2)

    prosody_issues = _detect_fallback_prosody_issues(
        ref_times=ref["times"],
        ref_st=ref["f0_st"],
        aligned_user_st=aligned_user_st,
        ref_int=ref["intensity_db"],
        aligned_user_int=aligned_user_int,
        max_issues=5,
    )

    return {
        "summary": {
            "ref_duration": ref["duration"],
            "user_duration": user["duration"],
            "duration_ratio": duration_ratio,
            "duration_mismatch": False,
            "duration_warning": None,
            "ref_median_f0_hz": ref["median_f0_hz"],
            "user_median_f0_hz": user["median_f0_hz"],
            "ref_pitch_range_st": ref["pitch_range_st"],
            "user_pitch_range_st": user["pitch_range_st"],
            "pitch_correlation": pitch_corr,
            "pitch_mae_st": pitch_mae,
        },
        "aligned_series": aligned_points,
        "raw_series": raw_points,
        "prosody_issues": prosody_issues,
    }
