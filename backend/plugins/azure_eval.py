from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any


def evaluate_pronunciation(
    wav_path: Path,
    reference_text: str,
    speech_key: str,
    speech_region: str,
) -> dict[str, Any]:
    """
    Run Azure Speech Pronunciation Assessment on a 16kHz mono PCM WAV file.
    Distinguishes normal end-of-stream vs cancellation/timeout and preserves nulls for missing scores.
    """
    if not speech_key or not speech_region:
        return {"enabled": False, "reason": "未配置 Azure Speech Key 或 Region，已自动降级为纯本地韵律模式。"}

    if not reference_text.strip():
        return {"enabled": False, "reason": "材料未填写英文原稿，已跳过 Azure 音素评估。"}

    try:
        import azure.cognitiveservices.speech as speechsdk
    except ImportError:
        return {"enabled": False, "reason": "未安装 azure-cognitiveservices-speech 依赖包。"}

    recognizer = None
    try:
        speech_config = speechsdk.SpeechConfig(subscription=speech_key, region=speech_region)
        speech_config.speech_recognition_language = "en-US"

        pron_config = speechsdk.PronunciationAssessmentConfig(
            reference_text=reference_text.strip(),
            grading_system=speechsdk.PronunciationAssessmentGradingSystem.HundredMark,
            granularity=speechsdk.PronunciationAssessmentGranularity.Phoneme,
            enable_miscue=True,
        )
        pron_config.phoneme_alphabet = "IPA"
        pron_config.nbest_phoneme_count = 5
        pron_config.enable_prosody_assessment()

        audio_config = speechsdk.audio.AudioConfig(filename=str(wav_path))
        recognizer = speechsdk.SpeechRecognizer(speech_config=speech_config, audio_config=audio_config)
        pron_config.apply_to(recognizer)

        raw_results: list[dict[str, Any]] = []
        done = False
        completion_reason = "running"
        cancel_detail = ""

        def on_recognized(evt: Any) -> None:
            if evt.result.reason == speechsdk.ResultReason.RecognizedSpeech:
                raw_json = evt.result.properties.get(
                    speechsdk.PropertyId.SpeechServiceResponse_JsonResult
                )
                if raw_json:
                    try:
                        raw_results.append(json.loads(raw_json))
                    except json.JSONDecodeError:
                        pass

        def on_stopped(_evt: Any) -> None:
            nonlocal done, completion_reason
            if completion_reason == "running":
                completion_reason = "completed"
            done = True

        def on_canceled(evt: Any) -> None:
            nonlocal done, completion_reason, cancel_detail
            details = getattr(evt, "cancellation_details", None)
            reason = getattr(details, "reason", None)
            if reason == speechsdk.CancellationReason.EndOfStream:
                completion_reason = "completed"
            else:
                completion_reason = "canceled_error"
                cancel_detail = str(getattr(details, "error_details", "") or reason)
            done = True

        recognizer.recognized.connect(on_recognized)
        recognizer.session_stopped.connect(on_stopped)
        recognizer.canceled.connect(on_canceled)

        recognizer.start_continuous_recognition()
        timeout_sec = 50.0
        start_mono = time.monotonic()
        while not done and (time.monotonic() - start_mono) < timeout_sec:
            time.sleep(0.15)
        if not done:
            completion_reason = "timeout"

        if completion_reason == "canceled_error":
            return {
                "enabled": False,
                "completion_reason": completion_reason,
                "reason": f"Azure 评估被中断：{cancel_detail or '未知错误'}",
            }
        if completion_reason == "timeout":
            return {
                "enabled": False,
                "completion_reason": completion_reason,
                "reason": "Azure 评估超时，请检查网络连接或缩短音频长度后重试。",
            }
        if not raw_results:
            return {
                "enabled": False,
                "completion_reason": "no_speech",
                "reason": "Azure 未识别到有效语音内容，请检查录音音量或区域配置。",
            }

        words: list[dict[str, Any]] = []
        acc_list: list[float] = []
        flu_list: list[float] = []
        pro_list: list[float] = []
        comp_list: list[float] = []
        recognized_text_parts: list[str] = []

        for chunk in raw_results:
            nbest_list = chunk.get("NBest") or []
            if not nbest_list:
                continue
            best = nbest_list[0]
            if best.get("Display"):
                recognized_text_parts.append(best["Display"])
            pa = best.get("PronunciationAssessment") or {}
            if pa.get("AccuracyScore") is not None:
                acc_list.append(float(pa["AccuracyScore"]))
            if pa.get("FluencyScore") is not None:
                flu_list.append(float(pa["FluencyScore"]))
            if pa.get("ProsodyScore") is not None:
                pro_list.append(float(pa["ProsodyScore"]))
            if pa.get("CompletenessScore") is not None:
                comp_list.append(float(pa["CompletenessScore"]))

            for w in best.get("Words") or []:
                wpa = w.get("PronunciationAssessment") or {}
                offset_ticks = float(w.get("Offset") or 0)
                dur_ticks = float(w.get("Duration") or 0)
                phonemes = []
                for p in w.get("Phonemes") or []:
                    ppa = p.get("PronunciationAssessment") or {}
                    raw_ph_score = ppa.get("AccuracyScore")
                    nbest_ph = []
                    for np_item in (ppa.get("NBestPhonemes") or []):
                        raw_ns = np_item.get("Score")
                        nbest_ph.append(
                            {
                                "phoneme": np_item.get("Phoneme", ""),
                                "score": round(float(raw_ns), 1) if raw_ns is not None else None,
                            }
                        )
                    phonemes.append(
                        {
                            "phoneme": p.get("Phoneme", ""),
                            "accuracy_score": round(float(raw_ph_score), 1) if raw_ph_score is not None else None,
                            "nbest_phonemes": nbest_ph,
                        }
                    )
                raw_w_score = wpa.get("AccuracyScore")
                words.append(
                    {
                        "idx": len(words),
                        "word": w.get("Word", ""),
                        "offset_ms": round(offset_ticks / 10_000.0, 1),
                        "duration_ms": round(dur_ticks / 10_000.0, 1),
                        "offset_sec": round(offset_ticks / 10_000_000.0, 3),
                        "duration_sec": round(dur_ticks / 10_000_000.0, 3),
                        "accuracy_score": round(float(raw_w_score), 1) if raw_w_score is not None else None,
                        "error_type": wpa.get("ErrorType", "None"),
                        "phonemes": phonemes,
                    }
                )

        def avg(vals: list[float]) -> float | None:
            return round(sum(vals) / len(vals), 1) if vals else None

        return {
            "enabled": True,
            "completion_reason": "completed",
            "miscue_note": "continuous_mode",
            "phoneme_alphabet": "IPA",
            "sdk_version": getattr(speechsdk, "__version__", ""),
            "recognized_text": " ".join(recognized_text_parts).strip(),
            "accuracy_score": avg(acc_list),
            "fluency_score": avg(flu_list),
            "prosody_score": avg(pro_list),
            "completeness_score": avg(comp_list),
            "words": words,
        }
    except Exception as exc:
        return {"enabled": False, "completion_reason": "exception", "reason": f"Azure 评估调用失败：{exc}"}
    finally:
        if recognizer is not None:
            try:
                recognizer.stop_continuous_recognition()
            except Exception:
                pass


def test_azure_connection(speech_key: str, speech_region: str) -> dict[str, Any]:
    """Quickly verify Azure Speech key & region by requesting an auth token."""
    if not speech_key or not speech_region:
        return {"ok": False, "message": "请先填写 Azure Speech Key 和 Region。"}
    import httpx

    url = f"https://{speech_region}.api.cognitive.microsoft.com/sts/v1.0/issueToken"
    try:
        resp = httpx.post(
            url,
            headers={"Ocp-Apim-Subscription-Key": speech_key},
            timeout=10.0,
        )
        if resp.status_code == 200 and resp.text:
            return {"ok": True, "message": f"Azure Speech 鉴权成功（区域：{speech_region}）。"}
        return {"ok": False, "message": f"鉴权失败（HTTP {resp.status_code}）：请检查 Key 与 Region 是否匹配。"}
    except Exception as exc:
        return {"ok": False, "message": f"连接 Azure 失败：{exc}"}
