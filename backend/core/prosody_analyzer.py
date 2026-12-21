from __future__ import annotations

import difflib
import re
from pathlib import Path
from typing import Any

import numpy as np
import parselmouth
from scipy.ndimage import median_filter

from backend.core.audio_utils import validate_audio_quality

# Prior weak-form words; actual reference prominence ALWAYS overrides this prior
FUNCTION_WORDS = {
    "a", "an", "the", "to", "of", "in", "on", "at", "for", "with", "from",
    "by", "as", "into", "about", "that", "this", "it", "is", "are", "was",
    "were", "be", "been", "am", "do", "does", "did", "have", "has", "had",
    "will", "would", "can", "could", "should", "may", "might", "and", "or",
    "but", "if", "so", "than", "then", "you", "your", "i", "me", "my", "we",
    "us", "our", "he", "him", "his", "she", "her", "they", "them", "their",
    "gonna", "wanna", "gotta", "just", "even", "really",
}

FILLER_WORDS = {"uh", "um", "er", "ah", "hmm", "mm"}


def _normalize_word(word: str) -> str:
    return re.sub(r"[^a-z0-9']+", "", (word or "").lower()).strip()


def _smooth_voiced_islands(st: np.ndarray, size: int = 3) -> np.ndarray:
    """Apply median smoothing independently inside each contiguous voiced island."""
    out = st.copy()
    n = len(out)
    i = 0
    while i < n:
        if np.isfinite(out[i]):
            j = i
            while j < n and np.isfinite(out[j]):
                j += 1
            if j - i >= 5:
                out[i:j] = median_filter(out[i:j], size=size)
            i = j
        else:
            i += 1
    return out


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
        st_voiced = np.clip(12.0 * np.log2(voiced_vals / median_f0), -14.0, 14.0)
        semitones[voiced_mask] = st_voiced
        semitones = _smooth_voiced_islands(semitones, size=3)

    intensity = sound.to_intensity(minimum_pitch=pitch_floor, time_step=time_step)
    int_raw = np.array([intensity.get_value(float(t)) for t in times], dtype=float)
    int_valid = np.isfinite(int_raw)
    int_norm = np.full_like(int_raw, np.nan, dtype=float)
    if np.any(int_valid):
        active_vals = int_raw[int_valid]
        floor_db = float(np.percentile(active_vals, 15))
        speech_mask = int_valid & (int_raw > floor_db + 3.0)
        ref_db = float(np.median(int_raw[speech_mask])) if np.any(speech_mask) else float(np.median(active_vals))
        int_norm[int_valid] = np.clip(int_raw[int_valid] - ref_db, -30.0, 18.0)

    env = np.nan_to_num(int_norm, nan=-30.0)
    env = np.clip((env + 30.0) / 48.0, 0.0, 1.0)
    if len(env) >= 5:
        kernel = np.ones(5) / 5.0
        env = np.convolve(env, kernel, mode="same")

    return {
        "duration": round(duration, 3),
        "raw_duration": duration,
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
    Compute word-level normalized prosody features anchored to word timestamps:
      - rel_db: median active intensity (dB) of the word minus utterance active median (dB)
      - rel_st: mean pitch (semitones) minus speaker median (ONLY when voiced >= 60ms)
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
        st_arr[voiced] = np.clip(12.0 * np.log2(f0_raw[voiced] / median_f0), -14.0, 14.0)

    int_raw = np.array([intensity.get_value(float(t)) for t in times], dtype=float)
    int_valid = np.isfinite(int_raw)
    if np.any(int_valid):
        floor_db = float(np.percentile(int_raw[int_valid], 15))
        active_mask = int_valid & (int_raw > floor_db + 3.0)
        utt_ref_db = float(np.median(int_raw[active_mask])) if np.any(active_mask) else float(np.median(int_raw[int_valid]))
    else:
        floor_db = -60.0
        utt_ref_db = 0.0

    total_word_dur = sum(
        max(0.0, float(w.get("duration_sec", 0.0)))
        for w in words
        if (w.get("error_type") or "None") != "Omission"
    )
    if total_word_dur <= 0:
        total_word_dur = max(duration, 0.01)

    enriched: list[dict[str, Any]] = []
    for idx, w in enumerate(words):
        start_sec = float(w.get("offset_sec", 0.0))
        dur_sec = float(w.get("duration_sec", 0.0))
        end_sec = start_sec + dur_sec
        err_type = w.get("error_type") or "None"

        if err_type == "Omission" or dur_sec <= 0.01:
            enriched.append(
                {
                    "idx": idx,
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
                    "voiced_ms": 0.0,
                    "error_type": err_type,
                    "accuracy_score": w.get("accuracy_score"),
                }
            )
            continue

        # Half-open interval [start_sec, end_sec) so a 50ms word yields 50ms, not 60ms
        mask = (times >= start_sec) & (times < end_sec)
        if not np.any(mask):
            nearest = int(np.clip(round(start_sec / time_step), 0, len(times) - 1))
            mask[nearest] = True

        w_int = int_raw[mask]
        w_int_valid = np.isfinite(w_int)
        w_active = w_int_valid & (w_int > floor_db + 2.0)
        if np.any(w_active):
            rel_db = round(float(np.median(w_int[w_active]) - utt_ref_db), 2)
        elif np.any(w_int_valid):
            rel_db = round(float(np.median(w_int[w_int_valid]) - utt_ref_db), 2)
        else:
            rel_db = None

        w_st = st_arr[mask]
        w_st_valid = np.isfinite(w_st)
        voiced_ms = float(np.sum(w_st_valid) * time_step * 1000.0)
        # Quality gate: require at least 60ms of voiced frames before reporting word pitch
        rel_st = round(float(np.mean(w_st[w_st_valid])), 2) if voiced_ms >= 60.0 else None
        rel_dur = round(dur_sec / total_word_dur, 4)

        enriched.append(
            {
                "idx": idx,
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
                "voiced_ms": round(voiced_ms, 1),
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
    Every pair carries a stable pair_id + exact ref_idx / user_idx so repeated words
    (e.g. "to go to work") never collide.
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
            r_idx = i1 + k
            u_idx = j1 + k
            rw = ref_words[r_idx]
            uw = user_words[u_idx]
            norm = ref_tokens[r_idx]
            if not norm:
                continue
            # Never compare against omissions
            if (rw.get("error_type") or "None") == "Omission" or (uw.get("error_type") or "None") == "Omission":
                continue

            pair_id = f"p-{r_idx}-{u_idx}"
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
                "pair_id": pair_id,
                "ref_idx": r_idx,
                "user_idx": u_idx,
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

            # Natural thinking fillers ("uh", "um", etc.) should not be penalized
            if norm in FILLER_WORDS:
                aligned.append(pair)
                continue

            # V1.1.1 fix: Reference actual prominence ALWAYS overrides function-word prior!
            # e.g., contrastive "I CAN do it" where ref "can" is +3 dB must NOT be flagged as weak-slot.
            ref_is_prominent = r_db is not None and r_db >= 1.5
            is_weak_slot = (not ref_is_prominent) and (
                (r_db is not None and r_db <= -1.5) or (norm in FUNCTION_WORDS)
            )

            over_stressed = False
            if is_weak_slot and delta_db is not None:
                support_count = 0
                if delta_db >= 3.0:
                    support_count += 1
                if delta_st is not None and delta_st >= 2.0:
                    support_count += 1
                if dur_ratio is not None and dur_ratio >= 1.35:
                    support_count += 1
                # Require strong evidence: >= 2 supporting cues OR very large dB spike
                if support_count >= 2 or delta_db >= 4.5:
                    over_stressed = True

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
                        "id": f"wpro-over-{pair_id}",
                        "pair_id": pair_id,
                        "ref_idx": r_idx,
                        "user_idx": u_idx,
                        "source": "prosody",
                        "category": "word_over_stress",
                        "severity": "high" if (delta_db or 0) >= 4.5 else "medium",
                        "score": round(min(82.0, 48.0 + score * 0.72), 1),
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
                        "id": f"wpro-under-{pair_id}",
                        "pair_id": pair_id,
                        "ref_idx": r_idx,
                        "user_idx": u_idx,
                        "source": "prosody",
                        "category": "word_under_stress",
                        "severity": "high" if (delta_db or 0) <= -5.0 else "medium",
                        "score": round(min(82.0, 48.0 + score * 0.72), 1),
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


def _downsample_indices(length: int, max_len: int = 420) -> np.ndarray:
    """Return strictly increasing sample indices that ALWAYS include 0 and length - 1."""
    if length <= 0:
        return np.array([], dtype=int)
    if length <= max_len:
        return np.arange(length, dtype=int)
    step = int(np.ceil(length / max_len))
    ix = np.arange(0, length, step, dtype=int)
    if ix[-1] != length - 1:
        ix = np.append(ix, length - 1)
    return ix


def _dtw_align_indices(ref_env: np.ndarray, user_env: np.ndarray, band_ratio: float | None = None) -> np.ndarray:
    """
    Sakoe-Chiba banded DTW using REAL original sample indices (ix, jx) with forced endpoints.
    Guarantees exact identity mapping when ref_env == user_env (0 frame drift).
    """
    n = len(ref_env)
    m = len(user_env)
    if n == 0 or m == 0:
        return np.zeros(n, dtype=int)

    ix = _downsample_indices(n, max_len=420)
    jx = _downsample_indices(m, max_len=420)
    r = ref_env[ix]
    u = user_env[jx]
    rn, um = len(r), len(u)

    if band_ratio is None:
        ratio = m / n
        band_ratio = max(0.30, min(0.80, abs(1.0 - ratio) + 0.28))

    band = max(18, int(max(rn, um) * band_ratio))
    inf = 1e18
    cost = np.full((rn + 1, um + 1), inf, dtype=np.float64)
    cost[0, 0] = 0.0

    for i in range(1, rn + 1):
        j_center = int(round((i - 1) * (um - 1) / max(1, rn - 1))) + 1
        j_start = max(1, j_center - band)
        j_end = min(um, j_center + band)
        ri = r[i - 1]
        for j in range(j_start, j_end + 1):
            d = abs(ri - u[j - 1])
            best_prev = min(cost[i - 1, j - 1], cost[i - 1, j], cost[i, j - 1])
            cost[i, j] = d + best_prev

    i, j = rn, um
    pairs: list[tuple[int, int]] = []
    while i > 0 and j > 0:
        pairs.append((i - 1, j - 1))
        # Prefer diagonal on ties so identical signals stay exact identity
        prevs = [
            (cost[i - 1, j - 1], 0, i - 1, j - 1),
            (cost[i - 1, j], 1, i - 1, j),
            (cost[i, j - 1], 2, i, j - 1),
        ]
        _, _, i, j = min(prevs, key=lambda x: (x[0], x[1]))
    pairs.reverse()

    mapped_u_orig = np.zeros(rn, dtype=float)
    counts = np.zeros(rn, dtype=float)
    for ri_idx, uj_idx in pairs:
        mapped_u_orig[ri_idx] += float(jx[uj_idx])
        counts[ri_idx] += 1.0
    valid = counts > 0
    mapped_u_orig[valid] /= counts[valid]
    if not np.all(valid):
        xp = np.where(valid)[0]
        if len(xp) > 0:
            mapped_u_orig = np.interp(np.arange(rn), xp, mapped_u_orig[xp])

    # Interpolate using the REAL original indices ix (including exact last frame n - 1)
    interp_u = np.interp(np.arange(n), ix, mapped_u_orig)
    return np.clip(np.round(interp_u).astype(int), 0, m - 1)


def _safe_float(val: float) -> float | None:
    if val is None or not np.isfinite(val):
        return None
    return round(float(val), 2)


def _detect_fallback_prosody_issues(
    ref_times: np.ndarray,
    user_times: np.ndarray,
    aligned_idx: np.ndarray,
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
            u_start = round(float(user_times[aligned_idx[idx]]), 2)
            u_end = round(float(user_times[aligned_idx[min(end - 1, n - 1)]]), 2)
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
                        "user_start_sec": u_start,
                        "user_end_sec": u_end,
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
    Validate raw audio quality, then extract normalized F0/Intensity curves
    in raw and DTW-aligned coordinates. Applies unrounded [0.65x, 1.50x] circuit breaker.
    """
    ref_q = validate_audio_quality(ref_wav)
    user_q = validate_audio_quality(user_wav)
    if not ref_q["ok"] or not user_q["ok"]:
        reasons = list(dict.fromkeys([*ref_q["reason_codes"], *user_q["reason_codes"]]))
        msg = user_q["message"] if not user_q["ok"] else f"参考音频异常：{ref_q['message']}"
        return {
            "summary": {
                "ref_duration": ref_q["duration"],
                "user_duration": user_q["duration"],
                "duration_ratio": round(user_q["duration"] / ref_q["duration"], 2) if ref_q["duration"] > 0 else 0.0,
                "duration_mismatch": False,
                "duration_warning": msg,
                "quality_status": "invalid",
                "reason_codes": reasons,
                "can_compare_global": False,
                "can_compare_words": False,
                "ref_median_f0_hz": 0.0,
                "user_median_f0_hz": 0.0,
                "ref_pitch_range_st": 0.0,
                "user_pitch_range_st": 0.0,
                "pitch_correlation": None,
                "pitch_mae_st": None,
            },
            "aligned_series": [],
            "raw_series": [],
            "prosody_issues": [],
        }

    ref = _extract_contour(ref_wav)
    user = _extract_contour(user_wav)

    # Use UNROUNDED duration ratio for circuit breaker
    raw_ratio = user["raw_duration"] / ref["raw_duration"] if ref["raw_duration"] > 0 else 1.0
    duration_ratio = round(raw_ratio, 2)
    duration_mismatch = raw_ratio < 0.65 or raw_ratio > 1.50
    warnings = list(dict.fromkeys([*ref_q.get("warnings", []), *user_q.get("warnings", [])]))

    if duration_mismatch:
        duration_warning = (
            f"音频遍数或文本长度不匹配（当前时长比 {duration_ratio:.2f}x："
            f"参考 {ref['duration']:.1f}s vs 我的 {user['duration']:.1f}s，合理范围 0.65x ~ 1.50x）。"
            "请先截取单遍后再比对，已自动熔断全局 DTW 与云端打分。"
        )
        return {
            "summary": {
                "ref_duration": ref["duration"],
                "user_duration": user["duration"],
                "duration_ratio": duration_ratio,
                "duration_mismatch": True,
                "duration_warning": duration_warning,
                "quality_status": "duration_mismatch",
                "reason_codes": ["duration_mismatch", *warnings],
                "can_compare_global": False,
                "can_compare_words": False,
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
    if np.sum(both_v) >= 25:
        r_std = float(np.std(ref["f0_st"][both_v]))
        u_std = float(np.std(aligned_user_st[both_v]))
        if r_std > 1e-4 and u_std > 1e-4:
            corr = np.corrcoef(ref["f0_st"][both_v], aligned_user_st[both_v])[0, 1]
            if np.isfinite(corr):
                pitch_corr = round(float(corr), 3)
        pitch_mae = round(float(np.mean(np.abs(ref["f0_st"][both_v] - aligned_user_st[both_v]))), 2)

    prosody_issues = _detect_fallback_prosody_issues(
        ref_times=ref["times"],
        user_times=user["times"],
        aligned_idx=aligned_idx,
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
            "duration_warning": "检测到轻微爆麦/削波，建议适当调低麦克风距离。" if warnings else None,
            "quality_status": "warn" if warnings else "ok",
            "reason_codes": warnings,
            "can_compare_global": True,
            "can_compare_words": True,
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
