from __future__ import annotations

import io
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from backend import main as main_mod
from backend.core import gemini_coach
from backend.db import storage


def _make_dummy_wav_bytes(seconds: float = 0.5, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    n_frames = int(seconds * rate)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(b"\x00\x00" * n_frames)
    return buf.getvalue()


def _make_dummy_wav(path: Path, seconds: float = 0.5, rate: int = 16000) -> Path:
    path.write_bytes(_make_dummy_wav_bytes(seconds=seconds, rate=rate))
    return path


class TestDualEngineVoiceReview(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.root = Path(self._td.name)
        self.db_path = self.root / "test_studio.db"
        self.audio_dir = self.root / "audio"
        self.audio_dir.mkdir(parents=True, exist_ok=True)

        self._orig_db = storage.DB_PATH
        self._orig_audio = storage.AUDIO_DIR
        storage.DB_PATH = self.db_path
        storage.AUDIO_DIR = self.audio_dir
        storage.init_db()
        storage.save_settings(
            {
                "openai_api_key": "fake-oai-key",
                "openai_model": "gpt-6.2-sol",
                "gemini_api_key": "fake-gem-key",
                "gemini_model": "gemini-3.8-flash",
                "gemini_tts_model": "gemini-3.8-flash-lite-tts",
                "gemini_tts_voice": "Schedar",
                "llm_provider": "openai",
            }
        )

        self.ref_wav = _make_dummy_wav(self.audio_dir / "ref_demo.wav")
        self.usr_wav = _make_dummy_wav(self.audio_dir / "usr_demo.wav")

        self.mat = storage.create_material(
            title="Familiar Face",
            transcript="You can see a familiar face every day and still feel alone.",
            ref_audio_file=self.ref_wav.name,
            duration=4.2,
        )
        self.sess = storage.create_session(
            material_id=self.mat["id"],
            user_audio_file=self.usr_wav.name,
            user_duration=4.8,
            prosody={"summary": {"duration_ratio": 1.14, "ref_pitch_range_st": 12.8, "user_pitch_range_st": 5.6}},
            azure={
                "enabled": True,
                "accuracy_score": 95,
                "fluency_score": 92,
                "prosody_score": 80.2,
                "completeness_score": 98,
                "words": [
                    {
                        "word": "doesn't",
                        "canonical_ipa": "ˈdʌzənt",
                        "accuracy_score": 52,
                        "error_type": "Mispronunciation",
                        "phonemes": [
                            {
                                "phoneme": "d",
                                "accuracy_score": 26,
                                "ref_score": 95,
                                "nbest_phonemes": [{"phoneme": "ð", "score": 82}],
                            },
                            {"phoneme": "ʌ", "accuracy_score": 20, "ref_score": 92},
                        ],
                    },
                    {
                        "word": "could",
                        "canonical_ipa": "kʊd",
                        "accuracy_score": 74,
                        "error_type": "None",
                        "phonemes": [
                            {
                                "phoneme": "ʊ",
                                "accuracy_score": 67,
                                "ref_score": 90,
                                "nbest_phonemes": [{"phoneme": "u", "score": 78}],
                            },
                        ],
                    },
                    {
                        "word": "good",
                        "canonical_ipa": "ɡʊd",
                        "accuracy_score": 76,
                        "error_type": "None",
                        "phonemes": [
                            {"phoneme": "ʊ", "accuracy_score": 64, "ref_score": 91},
                        ],
                    },
                ],
            },
            top_issues=[
                {"id": "i1", "title": "发音待优化: doesn't", "detail": "薄弱音素 /d/ /ʌ/", "is_focus": True}
            ],
        )
        self.client = TestClient(main_mod.app)

    def tearDown(self) -> None:
        storage.DB_PATH = self._orig_db
        storage.AUDIO_DIR = self._orig_audio
        self._td.cleanup()

    def test_openai_default_and_gemini_side_by_side_cache(self) -> None:
        # 1. GET before generation reports default_provider="openai" and empty reviews
        r0 = self.client.get(f"/api/sessions/{self.sess['id']}/voice-review")
        self.assertEqual(r0.status_code, 200)
        b0 = r0.json()
        self.assertTrue(b0["ok"])
        self.assertFalse(b0["exists"])
        self.assertEqual(b0["default_provider"], "openai")
        self.assertEqual(b0["reviews"], {"openai": None, "gemini": None})

        oai_audio_calls: list[dict] = []
        llm_calls: list[dict] = []
        gem_tts_calls: list[dict] = []

        def fake_openai_audio_coach(**kwargs):
            oai_audio_calls.append(dict(kwargs))
            return {
                "ok": True,
                "model": "gpt-audio-1.5",
                "wav_bytes": _make_dummy_wav_bytes(seconds=1.5, rate=24000),
                "transcript": "你这段读得挺流畅的，今天只改两处：第一是 familiar face 的语调稍微抬起来一点，第二是 you can see 里的 can 轻轻带过去就行。其他小细节今天先放过，慢慢磨。",
            }

        def fake_generate_text(prompt, settings, system_instruction=None, audio_parts=None):
            llm_calls.append({"settings": dict(settings), "audio_parts": audio_parts})
            payload = {
                "headline_zh": "整体流畅清晰，今天先抓语调起伏和弱读节奏就行",
                "strength_zh": "整段顺下来很自然，准确度和完整度都稳住了。",
                "focus_points": [
                    {
                        "tag_zh": "语调起伏",
                        "title_zh": "高音和低音对比稍微偏平",
                        "how_zh": "在 familiar 和 alone 轻轻抬高一点，其余虚词带过。",
                        "demo_en": "familiar face every day",
                    },
                    {
                        "tag_zh": "弱读节奏",
                        "title_zh": "you can 里的 can 读得稍微用力",
                        "how_zh": "把 can 轻读成弱音，贴着后面的 see 滑过去。",
                        "demo_en": "you can see",
                    },
                    {
                        "tag_zh": "句尾收音",
                        "title_zh": "alone 结尾可以再松弛拖半拍",
                        "how_zh": "双元音收圆滑向鼻音，不要急着掐断。",
                        "demo_en": "still feel alone",
                    },
                    {
                        "tag_zh": "音标纠偏",
                        "title_zh": "短松元音 /ʊ/ 这次在 could 和 good 里反复读偏",
                        "how_zh": "嘴唇放松不要往前撅，偏轻短松弛即可。",
                        "demo_en": "could stick around",
                    },
                ],
                "skip_note_zh": "其他细碎音素今天先放过，慢慢磨就会顺。",
                "spoken_script": "**听完你的录音**，整体很流畅！注意 /ə/ 弱读，把 you can see 轻轻带过去。",
            }
            return {
                "ok": True,
                "provider": settings.get("llm_provider", "openai"),
                "model": "gpt-6.2-sol" if settings.get("llm_provider") == "openai" else "gemini-3.8-flash",
                "text": "```json\n" + json.dumps(payload, ensure_ascii=False) + "\n```",
            }

        def fake_gemini_tts(*, text, api_key, output_dir, voice, model_id, style_prompt, max_chars=1500):
            gem_tts_calls.append({"text": text, "voice": voice, "model_id": model_id, "style_prompt": style_prompt})
            out_file = Path(output_dir) / "tts_gem_mock_review.wav"
            _make_dummy_wav(out_file, seconds=1.2, rate=24000)
            return {
                "ok": True,
                "provider": "gemini_tts",
                "model_id": model_id,
                "voice": voice,
                "filename": out_file.name,
                "path": str(out_file),
                "duration_sec": 1.2,
                "rate": 1.0,
                "cached": False,
                "word_timings": [],
            }

        with (
            mock.patch.object(gemini_coach, "_encode_compact_audio", return_value=(b"FAKEAUDIO", "audio/mp3")),
            mock.patch.object(gemini_coach, "_call_openai_audio_coach", side_effect=fake_openai_audio_coach),
            mock.patch.object(gemini_coach.llm_client, "generate_text", side_effect=fake_generate_text),
            mock.patch.object(gemini_coach.gemini_tts, "synthesize_speech", side_effect=fake_gemini_tts),
        ):
            # 2. Default POST (provider="auto") routes to OpenAI gpt-audio-1.5!
            r1 = self.client.post(f"/api/sessions/{self.sess['id']}/voice-review")
            self.assertEqual(r1.status_code, 200, r1.text)
            b1 = r1.json()
            self.assertTrue(b1["ok"])
            self.assertEqual(b1["provider"], "openai")
            self.assertEqual(b1["llm_model"], "gpt-audio-1.5")
            self.assertEqual(b1["tts_voice"], "cedar")
            self.assertAlmostEqual(b1["duration_sec"], 1.5, places=1)
            self.assertEqual(len(b1["focus_points"]), 4)
            self.assertEqual(len(oai_audio_calls), 1)
            self.assertEqual(oai_audio_calls[0]["ref_fmt"], "mp3")
            self.assertEqual(oai_audio_calls[0]["usr_fmt"], "mp3")
            # Verify full Azure word/phoneme details & recurring phoneme aggregation reached the prompt
            sent_prompt = oai_audio_calls[0]["user_prompt"]
            self.assertIn("微软 Azure 逐词与音标实测明细", sent_prompt)
            self.assertIn("疑似偏近 /ð/", sent_prompt)
            self.assertIn("本次反复读偏的共性音标", sent_prompt)
            self.assertIn("/ʊ/ 共出现 2 处偏低", sent_prompt)

            # 3. Switching to Gemini generates & caches Gemini independently
            r2 = self.client.post(
                f"/api/sessions/{self.sess['id']}/voice-review",
                json={"provider": "gemini"},
            )
            self.assertEqual(r2.status_code, 200, r2.text)
            b2 = r2.json()
            self.assertEqual(b2["provider"], "gemini")
            self.assertEqual(b2["tts_voice"], "Schedar")
            self.assertEqual(len(gem_tts_calls), 1)
            self.assertNotIn("**", gem_tts_calls[0]["text"])
            self.assertNotIn("/ə/", gem_tts_calls[0]["text"])
            self.assertIn("Mandarin Chinese", gem_tts_calls[0]["style_prompt"])

            # 4. GET now returns BOTH cached reviews side by side with zero extra API calls!
            r3 = self.client.get(f"/api/sessions/{self.sess['id']}/voice-review")
            self.assertEqual(r3.status_code, 200)
            b3 = r3.json()
            self.assertTrue(b3["exists"])
            self.assertIsNotNone(b3["reviews"]["openai"])
            self.assertIsNotNone(b3["reviews"]["gemini"])
            self.assertTrue(b3["reviews"]["openai"]["cached"])
            self.assertTrue(b3["reviews"]["gemini"]["cached"])

            # 5. Re-requesting OpenAI with same voice hits cache; changing voice to marin regenerates
            r4 = self.client.post(
                f"/api/sessions/{self.sess['id']}/voice-review",
                json={"provider": "openai", "voice": "cedar", "force": False},
            )
            self.assertTrue(r4.json()["cached"])
            self.assertEqual(len(oai_audio_calls), 1)

            r5 = self.client.post(
                f"/api/sessions/{self.sess['id']}/voice-review",
                json={"provider": "openai", "voice": "marin", "force": False},
            )
            self.assertEqual(r5.status_code, 200)
            self.assertFalse(r5.json()["cached"])
            self.assertEqual(r5.json()["tts_voice"], "marin")
            self.assertEqual(len(oai_audio_calls), 2)

            # 6. Verify automatic SQLite archiving + star/bookmark + filter + delete
            note_id = b1.get("note_id")
            self.assertIsNotNone(note_id)
            list_all = self.client.get("/api/voice-reviews")
            self.assertEqual(list_all.status_code, 200)
            self.assertGreaterEqual(len(list_all.json()["items"]), 2)

            star_res = self.client.patch(f"/api/voice-reviews/{note_id}", json={"starred": True})
            self.assertEqual(star_res.status_code, 200)
            self.assertTrue(star_res.json()["item"]["starred"])

            list_starred = self.client.get("/api/voice-reviews?starred_only=true")
            self.assertEqual(list_starred.status_code, 200)
            self.assertEqual(len(list_starred.json()["items"]), 1)
            self.assertEqual(list_starred.json()["items"][0]["id"], note_id)

            del_res = self.client.delete(f"/api/voice-reviews/{note_id}")
            self.assertEqual(del_res.status_code, 200)
            list_starred_after = self.client.get("/api/voice-reviews?starred_only=true")
            self.assertEqual(len(list_starred_after.json()["items"]), 0)

    def test_pre_recording_audio_lesson_and_time_machine(self) -> None:
        # 1. GET before generation
        g0 = self.client.get(f"/api/materials/{self.mat['id']}/audio-lesson")
        self.assertEqual(g0.status_code, 200)
        self.assertFalse(g0.json()["exists"])

        script_calls: list[dict] = []
        tts_calls: list[str] = []

        def fake_lesson_script(**kwargs):
            script_calls.append(dict(kwargs))
            payload = {
                "title_zh": "把重读抬高，虚词轻滑过去",
                "overview_zh": "三分钟提前听懂整段的语调起伏与易错音标。",
                "chapters": [
                    {
                        "title_zh": "整体语调地图",
                        "tag_zh": "语调地图",
                        "focus_en": "familiar face every day",
                        "key_points_zh": ["核心实词抬高", "虚词轻带过"],
                        "diagram_kind": "pitch_wave",
                        "spoken_script": "先听一遍整体感觉，这段重音要放在 familiar face 上。",
                    },
                    {
                        "title_zh": "短松元音避坑",
                        "tag_zh": "音标避坑",
                        "focus_en": "could stick around",
                        "key_points_zh": ["嘴唇放松不要撅嘴"],
                        "diagram_kind": "u_lax",
                        "spoken_script": "注意 could 里的短松元音，嘴唇放松短促即可。",
                    },
                ],
            }
            return {
                "ok": True,
                "model": "gpt-audio-1.5",
                "text": "```json\n" + json.dumps(payload, ensure_ascii=False) + "\n```",
            }

        def fake_oai_tts(*, text, api_key, base_url, voice, instructions):
            tts_calls.append(text)
            return {
                "ok": True,
                "model": "gpt-4o-mini-tts",
                "wav_bytes": _make_dummy_wav_bytes(seconds=1.0, rate=24000),
            }

        with (
            mock.patch.object(gemini_coach, "_encode_compact_audio", return_value=(b"FAKEAUDIO", "audio/mp3")),
            mock.patch.object(gemini_coach, "_call_openai_audio_lesson_script", side_effect=fake_lesson_script),
            mock.patch.object(gemini_coach, "_synthesize_openai_tts_wav", side_effect=fake_oai_tts),
        ):
            r1 = self.client.post(f"/api/materials/{self.mat['id']}/audio-lesson", json={"provider": "openai"})
            self.assertEqual(r1.status_code, 200, r1.text)
            b1 = r1.json()
            self.assertTrue(b1["ok"])
            self.assertFalse(b1["cached"])
            self.assertEqual(len(b1["chapters"]), 2)
            self.assertAlmostEqual(b1["chapters"][0]["start_sec"], 0.0, places=1)
            self.assertGreater(b1["chapters"][1]["start_sec"], 1.0)
            self.assertGreater(b1["duration_sec"], 2.0)
            self.assertEqual(len(script_calls), 1)
            self.assertEqual(len(tts_calls), 2)

            # Cached on second non-forced call
            r2 = self.client.post(f"/api/materials/{self.mat['id']}/audio-lesson", json={"provider": "openai"})
            self.assertEqual(r2.status_code, 200)
            self.assertTrue(r2.json()["cached"])
            self.assertEqual(len(script_calls), 1)

        # 2. Time machine with 2 takes on same material
        usr2 = _make_dummy_wav(self.audio_dir / "usr_demo_2.wav")
        storage.create_session(
            material_id=self.mat["id"],
            user_audio_file=usr2.name,
            user_duration=4.5,
            prosody={"summary": {"duration_ratio": 1.07, "ref_pitch_range_st": 12.8, "user_pitch_range_st": 9.1}},
            azure={
                "enabled": True,
                "accuracy_score": 97,
                "fluency_score": 95,
                "prosody_score": 88.0,
                "completeness_score": 99,
                "words": [],
            },
            top_issues=[],
        )
        tm = self.client.get("/api/progress/time-machine")
        self.assertEqual(tm.status_code, 200)
        tm_body = tm.json()
        self.assertTrue(tm_body["ready"])
        self.assertEqual(tm_body["total_takes"], 2)
        self.assertEqual(tm_body["pair"]["kind"], "same_material")
        self.assertAlmostEqual(tm_body["pair"]["delta_accuracy"], 2.0, places=1)
        self.assertAlmostEqual(tm_body["pair"]["delta_prosody"], 7.8, places=1)

    def test_voice_coach_demo_uses_speech_metadata_provider(self) -> None:
        tts_calls: list[dict] = []

        def fake_generate_text(prompt, settings, system_instruction=None, audio_parts=None):
            return {
                "ok": True,
                "provider": "gemini",
                "model": "gemini-3.8-flash",
                "text": json.dumps(
                    {
                        "lip_shape": "嘴唇微收放松",
                        "tongue_pos": "舌尖轻触上齿龈",
                        "spoken_script": "这个词先把节奏放慢，跟我读一遍 doesn't，再来一遍 doesn't。",
                    },
                    ensure_ascii=False,
                ),
            }

        def fake_synthesize_speech(*, text, api_key, output_dir, voice, model_id, style_prompt, max_chars=1500):
            tts_calls.append({"text": text, "style_prompt": style_prompt, "voice": voice, "model_id": model_id})
            out_file = Path(output_dir) / "tts_gem_demo.wav"
            _make_dummy_wav(out_file, seconds=0.8, rate=24000)
            return {
                "ok": True,
                "provider": "gemini_tts",
                "model_id": model_id,
                "voice": voice,
                "filename": out_file.name,
                "path": str(out_file),
                "duration_sec": 0.8,
                "rate": 1.0,
                "cached": False,
                "word_timings": [],
            }

        with (
            mock.patch.object(gemini_coach.llm_client, "generate_text", side_effect=fake_generate_text),
            mock.patch.object(gemini_coach.gemini_tts, "synthesize_speech", side_effect=fake_synthesize_speech),
        ):
            res = gemini_coach.generate_voice_coach_demo(
                mode="bilingual",
                target_kind="word",
                text="doesn't",
                context="saying hi doesn't change why we're there",
                diagnosis_summary="薄弱音素 /d/ /ʌ/",
                tips=[],
                settings={
                    "gemini_api_key": "fake-gem-key",
                    "gemini_model": "gemini-3.8-flash",
                    "gemini_tts_model": "gemini-3.8-flash-lite-tts",
                    "gemini_tts_voice": "Schedar",
                },
                out_dir=self.audio_dir,
            )

        self.assertTrue(res["ok"])
        self.assertEqual(len(tts_calls), 1)
        self.assertNotIn("Speak as a warm", tts_calls[0]["text"])
        self.assertIn("Speak as a warm", tts_calls[0]["style_prompt"])


if __name__ == "__main__":
    unittest.main()
