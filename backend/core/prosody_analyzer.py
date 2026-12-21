from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import parselmouth
from scipy.ndimage import median_filter


def _extract_contour(
    wav_path: Path,
    time_step: float = 0.02,
    pitch_floor: float = 75.0,
    pitch_ceiling: float = 500.0,
) -> dict[str, Any]:
    sound = parselmouth.Sound(str(wav_path))
    duration = float(sound.get_total_duration())

    # Extract Pitch (F0) with autocorrelation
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

    # Convert F0 to semitones relative to each speaker's median F0
    # This removes gender/register differences so contours compare cleanly.
    semitones = np.full_like(f0_raw, np.nan, dtype=float)
    median_f0 = 0.0
    if np.any(voiced_mask):
        voiced_vals = f0_raw[voiced_mask]
        median_f0 = float(np.median(voiced_vals))
        st_voiced = 12.0 * np.log2(voiced_vals / median_f0)
        # Clip extreme octave jump outliers to [-14, +14] semitones
        st_voiced = np.clip(st_voiced, -14.0, 14.0)
        if len(st_voiced) >= 5:
            st_voiced = median_filter(st_voiced, size=3)
        semitones[voiced_mask] = st_voiced

    # Extract Intensity (dB), normalized relative to speaker's active speech median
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

    # Build a dense envelope (0..1) for DTW alignment using normalized intensity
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


def _dtw_align_indices(ref_env: np.ndarray, user_env: np.ndarray, band_ratio: float = 0.28) -> np.ndarray:
    """
    Compute classic Sakoe-Chiba banded DTW path aligning user frames onto each ref frame.
    Returns an array of length len(ref_env) mapping ref_idx -> matched user_idx.
    """
    n = len(ref_env)
    m = len(user_env)
    if n == 0 or m == 0:
        return np.zeros(n, dtype=int)

    # Downsample slightly if very long so DTW stays instant (< 50ms)
    max_len = 400
    step_n = max(1, int(np.ceil(n / max_len)))
    step_m = max(1, int(np.ceil(m / max_len)))
    r = ref_env[::step_n]
    u = user_env[::step_m]
    rn, um = len(r), len(u)

    band = max(12, int(max(rn, um) * band_ratio))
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

    # Backtrack from (rn, um)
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

    # Map each downsampled ref index to average matched user index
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

    # Upsample back to original ref frame indices
    orig_ref_pos = np.linspace(0, rn - 1, n)
    ds_mapped = np.interp(orig_ref_pos, np.arange(rn), mapped_u)
    user_indices = np.clip(np.round(ds_mapped * step_m).astype(int), 0, m - 1)
    return user_indices


def _safe_float(val: float) -> float | None:
    if val is None or not np.isfinite(val):
        return None
    return round(float(val), 2)


def _detect_prosody_issues(
    ref_times: np.ndarray,
    ref_st: np.ndarray,
    aligned_user_st: np.ndarray,
    ref_int: np.ndarray,
    aligned_user_int: np.ndarray,
    ref_duration: float,
    user_duration: float,
    max_issues: int = 5,
) -> list[dict[str, Any]]:
    """
    Find top salient prosody mismatches (pitch flatness/miss or intensity drop/over-stress)
    so pure-local mode produces actionable cards even without Azure.
    """
    issues: list[dict[str, Any]] = []
    window_sec = 0.45
    step_sec = 0.02
    win_len = max(5, int(window_sec / step_sec))
    n = len(ref_times)

    candidates: list[tuple[float, dict[str, Any]]] = []
    idx = 0
    while idx < n:
        end = min(n, idx + win_len)
        r_p = ref_st[idx:end]
        u_p = aligned_user_st[idx:end]
        r_i = ref_int[idx:end]
        u_i = aligned_user_int[idx:end]

        both_voiced = np.isfinite(r_p) & np.isfinite(u_p)
        pitch_diff = float(np.mean(np.abs(r_p[both_voiced] - u_p[both_voiced]))) if np.sum(both_voiced) >= 4 else 0.0
        pitch_signed = float(np.mean(u_p[both_voiced] - r_p[both_voiced])) if np.sum(both_voiced) >= 4 else 0.0

        both_int = np.isfinite(r_i) & np.isfinite(u_i) & ((r_i > -18) | (u_i > -18))
        int_diff = float(np.mean(np.abs(r_i[both_int] - u_i[both_int]))) if np.sum(both_int) >= 5 else 0.0
        int_signed = float(np.mean(u_i[both_int] - r_i[both_int])) if np.sum(both_int) >= 5 else 0.0

        score = pitch_diff * 1.4 + int_diff * 0.65
        if score > 5.0:
            t_start = round(float(ref_times[idx]), 2)
            t_end = round(float(ref_times[min(end - 1, n - 1)]), 2)

            if pitch_diff >= int_diff * 0.7 and pitch_diff >= 2.8:
                direction = "偏低" if pitch_signed < 0 else "偏高"
                title = f"语调{direction}（约 {t_start:.1f}s – {t_end:.1f}s）"
                detail = f"参考音与你的音高差约 {pitch_diff:.1f} 半音（{direction}），重点核对重音词是否拉到位、功能词是否过度用力。"
                category = "pitch"
            else:
                direction = "偏弱" if int_signed < 0 else "偏响"
                title = f"力度{direction}（约 {t_start:.1f}s – {t_end:.1f}s）"
                detail = f"相对响度差约 {int_diff:.1f} dB（{direction}），检查重读/弱读对比是否足够鲜明。"
                category = "intensity"

            candidates.append(
                (
                    score,
                    {
                        "id": f"prosody-{len(candidates) + 1}",
                        "source": "prosody",
                        "category": category,
                        "severity": "high" if score >= 9.0 else "medium",
                        "score": round(score, 1),
                        "start_sec": t_start,
                        "end_sec": t_end,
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

    # Add a global pacing note if duration differs noticeably
    if ref_duration > 0 and len(issues) < max_issues:
        ratio = user_duration / ref_duration
        if ratio > 1.28:
            issues.append(
                {
                    "id": "prosody-pace",
                    "source": "prosody",
                    "category": "pace",
                    "severity": "medium",
                    "score": round((ratio - 1.0) * 10, 1),
                    "start_sec": 0.0,
                    "end_sec": round(ref_duration, 2),
                    "title": f"整体语速偏慢（{ratio:.2f}x）",
                    "detail": f"参考音 {ref_duration:.1f}s，你的录音 {user_duration:.1f}s，可适当收紧弱读词与停顿。",
                    "word": None,
                    "error_type": None,
                    "accuracy_score": None,
                }
            )
        elif ratio < 0.78:
            issues.append(
                {
                    "id": "prosody-pace",
                    "source": "prosody",
                    "category": "pace",
                    "severity": "medium",
                    "score": round((1.0 - ratio) * 10, 1),
                    "start_sec": 0.0,
                    "end_sec": round(ref_duration, 2),
                    "title": f"整体语速偏快（{ratio:.2f}x）",
                    "detail": f"参考音 {ref_duration:.1f}s，你的录音 {user_duration:.1f}s，注意给核心重音词留出时长。",
                    "word": None,
                    "error_type": None,
                    "accuracy_score": None,
                }
            )

    issues.sort(key=lambda x: x["start_sec"])
    return issues


def analyze_dual_tracks(ref_wav: Path, user_wav: Path) -> dict[str, Any]:
    """Extract normalized F0/Intensity curves in both raw and DTW-aligned coordinates."""
    ref = _extract_contour(ref_wav)
    user = _extract_contour(user_wav)

    aligned_idx = _dtw_align_indices(ref["envelope"], user["envelope"])
    aligned_user_st = user["f0_st"][aligned_idx]
    aligned_user_int = user["intensity_db"][aligned_idx]

    # Downsample chart payload to ~260 points max for silky-smooth rendering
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

    # Raw timeline union (up to ~260 evenly spaced ticks covering max duration)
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

    # Summary correlation metrics (aligned)
    both_v = np.isfinite(ref["f0_st"]) & np.isfinite(aligned_user_st)
    pitch_corr = None
    pitch_mae = None
    if np.sum(both_v) >= 8:
        corr = np.corrcoef(ref["f0_st"][both_v], aligned_user_st[both_v])[0, 1]
        if np.isfinite(corr):
            pitch_corr = round(float(corr), 3)
        pitch_mae = round(float(np.mean(np.abs(ref["f0_st"][both_v] - aligned_user_st[both_v]))), 2)

    prosody_issues = _detect_prosody_issues(
        ref_times=ref["times"],
        ref_st=ref["f0_st"],
        aligned_user_st=aligned_user_st,
        ref_int=ref["intensity_db"],
        aligned_user_int=aligned_user_int,
        ref_duration=ref["duration"],
        user_duration=user["duration"],
        max_issues=5,
    )

    return {
        "summary": {
            "ref_duration": ref["duration"],
            "user_duration": user["duration"],
            "duration_ratio": round(user["duration"] / ref["duration"], 2) if ref["duration"] > 0 else 1.0,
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
