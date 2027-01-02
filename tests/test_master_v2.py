from __future__ import annotations

import hashlib
import json
import math
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import threading
import unittest
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from backend import main as app_main
from backend.db import storage, topics as topics_db
from backend.plugins import article_search, azure_tts, groq_asr, llm_client
from backend.topics import coach, reading, scheduler, service as topic_service


def _make_wav_bytes(duration_sec: float = 1.2, freq: float = 220.0, sr: int = 16000) -> bytes:
    """Create a real decodable 16kHz 16-bit mono PCM WAV with an audible tone."""
    n_samples = int(sr * duration_sec)
    buf = bytearray()
    for i in range(n_samples):
        val = int(12000 * math.sin(2 * math.pi * freq * i / sr))
        buf.extend(struct.pack("<h", val))
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        path = Path(tf.name)
    try:
        with wave.open(str(path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(bytes(buf))
        return path.read_bytes()
    finally:
        path.unlink(missing_ok=True)


def _write_wav_file(path: Path, duration_sec: float = 1.2, freq: float = 220.0) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_make_wav_bytes(duration_sec=duration_sec, freq=freq))
    return path


class MasterV2TestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.root = Path(self._td.name)
        self._orig_data = storage.DATA_DIR
        self._orig_db = storage.DB_PATH
        self._orig_audio = storage.AUDIO_DIR
        self._orig_cache = storage.CACHE_DIR

        storage.DATA_DIR = self.root
        storage.DB_PATH = self.root / "studio.db"
        storage.AUDIO_DIR = self.root / "audio"
        storage.CACHE_DIR = self.root / "cache" / "import"
        storage.init_db()
        # Ensure clean env overrides don't leak real keys into isolated tests
        self._env_patch = mock.patch.dict(
            "os.environ",
            {
                "GEMINI_API_KEY": "",
                "OPENAI_API_KEY": "",
                "AZURE_SPEECH_KEY": "",
                "GROQ_API_KEY": "",
                "TAVILY_API_KEY": "",
                "BRAVE_API_KEY": "",
                "SERPER_API_KEY": "",
                "SEARCH_PROVIDER": "none",
            },
            clear=False,
        )
        self._env_patch.start()
        self.client = TestClient(app_main.app)

    def tearDown(self) -> None:
        self._env_patch.stop()
        storage.DATA_DIR = self._orig_data
        storage.DB_PATH = self._orig_db
        storage.AUDIO_DIR = self._orig_audio
        storage.CACHE_DIR = self._orig_cache
        self._td.cleanup()

    def _enable_mock_keys(self, with_consent: bool = True) -> None:
        payload = {
            "gemini_api_key": "test_gem_key",
            "azure_speech_key": "test_az_key",
            "azure_speech_region": "eastus",
            "groq_api_key": "test_groq_key",
        }
        if with_consent:
            payload["external_consent_ack"] = "1"
            payload["external_consent_scopes"] = "llm,asr,tts,search"
        storage.save_settings(payload)

    # ---- A01: Idempotent V1 -> V2 migration preserves V1 rows, audio checksums, verdicts, settings ----
    def test_A01_idempotent_migration_preserves_v1_data(self) -> None:
        wav_path = _write_wav_file(storage.AUDIO_DIR / "ref_v1_legacy.wav", 1.5)
        usr_path = _write_wav_file(storage.AUDIO_DIR / "usr_v1_legacy.wav", 1.5)
        ref_hash_before = hashlib.sha256(wav_path.read_bytes()).hexdigest()

        storage.save_settings({"gemini_model": "gemini-3.8-flash"})
        mat = storage.create_material("V1 Legacy", "Hello world test sentence.", "ref_v1_legacy.wav", 1.5, "legacy")
        sess = storage.create_session(
            material_id=mat["id"],
            user_audio_file="usr_v1_legacy.wav",
            user_duration=1.5,
            prosody={"summary": {"can_compare_global": True}, "aligned_series": [], "raw_series": [], "prosody_issues": []},
            azure={"enabled": False},
            top_issues=[{"id": "iss_1", "title": "test", "detail": "d"}],
        )
        storage.update_session_text(sess["id"], feedback_md="Keep steady rhythm.")
        storage.update_session_verdict(sess["id"], "iss_1", "false_positive")

        # Run migration twice
        storage.init_db()
        storage.init_db()

        self.assertEqual(hashlib.sha256(wav_path.read_bytes()).hexdigest(), ref_hash_before)
        got_mat = storage.get_material(mat["id"])
        got_sess = storage.get_session(sess["id"])
        self.assertIsNotNone(got_mat)
        self.assertEqual(got_mat["transcript"], "Hello world test sentence.")
        self.assertEqual(got_sess["feedback_md"], "Keep steady rhythm.")
        self.assertEqual(got_sess["issue_verdicts"].get("iss_1"), "false_positive")
        self.assertEqual(storage.get_all_settings()["gemini_model"], "gemini-3.8-flash")

        # Verify V2 indexes and FK integrity
        conn = storage.get_conn()
        try:
            idxs = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()}
            self.assertIn("topic_recent", idxs)
            self.assertIn("expr_due", idxs)
            self.assertIn("expr_history", idxs)
            fk_check = conn.execute("PRAGMA foreign_key_check").fetchall()
            self.assertEqual(fk_check, [])
        finally:
            conn.close()

    # ---- A02: Optimistic concurrency 409 conflict & Idempotency-Key behavior ----
    def test_A02_optimistic_concurrency_and_idempotency(self) -> None:
        r = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Short English passage about mountain hiking and weather changes.", "title": "Mountain Hiking"},
            headers={"Idempotency-Key": "create-key-1"},
        )
        self.assertEqual(r.status_code, 201)
        u = r.json()

        # Exact same key + payload returns same unit
        r_dup = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Short English passage about mountain hiking and weather changes.", "title": "Mountain Hiking"},
            headers={"Idempotency-Key": "create-key-1"},
        )
        self.assertEqual(r_dup.status_code, 201)
        self.assertEqual(r_dup.json()["id"], u["id"])

        # Same key + different payload -> 409
        r_conf = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Different passage", "title": "Other"},
            headers={"Idempotency-Key": "create-key-1"},
        )
        self.assertEqual(r_conf.status_code, 409)

        # Window A updates rev 1 -> rev 2
        r_a = self.client.patch(
            f"/api/topics/{u['id']}",
            json={"title": "Window A Title"},
            headers={"If-Match": f'"{u["revision"]}"'},
        )
        self.assertEqual(r_a.status_code, 200)
        self.assertEqual(r_a.json()["revision"], 2)

        # Window B writes with stale rev 1 -> 409 with current snapshot, cannot overwrite A
        r_b = self.client.patch(
            f"/api/topics/{u['id']}",
            json={"title": "Window B Stale"},
            headers={"If-Match": '"1"'},
        )
        self.assertEqual(r_b.status_code, 409)
        self.assertEqual(r_b.json()["detail"]["code"], "VERSION_CONFLICT")
        self.assertEqual(r_b.json()["detail"]["current"]["title"], "Window A Title")

        fresh = self.client.get(f"/api/topics/{u['id']}").json()
        self.assertEqual(fresh["title"], "Window A Title")

    # ---- A03, A10, A12, A13: Full sentence TTS (>60 chars), drill dedup, voice cache, compare attempt dedup, deleted material handling ----
    def test_A03_A10_A12_A13_drill_synthesis_and_compare_ownership(self) -> None:
        self._enable_mock_keys()
        # Create an unrelated V1 Material B with a newer global session B
        _write_wav_file(storage.AUDIO_DIR / "ref_matB.wav", 1.2)
        _write_wav_file(storage.AUDIO_DIR / "usr_matB.wav", 1.2)
        mat_b = storage.create_material("Material B", "Unrelated sentence B.", "ref_matB.wav", 1.2)
        storage.create_session(
            material_id=mat_b["id"],
            user_audio_file="usr_matB.wav",
            user_duration=1.2,
            prosody={"summary": {"can_compare_global": True}, "aligned_series": [], "raw_series": [], "prosody_issues": []},
            azure=None,
            top_issues=[],
        )

        # Create Topic Unit with a >60-char sentence in a review card
        long_sentence = (
            "I spend way too much time reviewing every single line of code after the assistant finishes writing it."
        )
        self.assertGreater(len(long_sentence), 60)

        u_resp = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Testing long sentence drilling without truncation.", "title": "Code Review"},
        )
        u = u_resp.json()
        # Inject a review card directly via DB snapshot (simulating completed review with minimal + confirmed_alt)
        conn = storage.get_conn()
        try:
            unit_row = topics_db.get_unit_in_conn(conn, u["id"])
            snap = unit_row["snapshot"]
            snap["review"] = {
                "chat_version": 1,
                "cards": [
                    {
                        "id": "k1",
                        "turn_id": "t1",
                        "turn_revision": 1,
                        "quote": "I spend too much time to review code.",
                        "category": "grammar",
                        "intent_zh": "审代码太费时间",
                        "minimal": long_sentence,
                        "natural": "I end up spending hours double-checking every single line of generated code.",
                        "confirmed_alt": "I find myself spending way too much time double-checking every generated line.",
                        "point": "spend time doing",
                        "tag": "verb_pattern",
                    }
                ],
                "praise_turns": [],
                "focus_feedback": [],
            }
            topics_db.update_unit_in_conn(conn, u["id"], None, stage="review", snapshot=snap)
            conn.commit()
        finally:
            conn.close()

        # Unconfirmed confirmed_alt MUST be rejected (422)
        r_unconf = self.client.post(
            f"/api/topics/{u['id']}/drills",
            json={"source_id": "k1", "variant": "confirmed_alt", "confirmed": False},
        )
        self.assertEqual(r_unconf.status_code, 422)
        self.assertEqual(r_unconf.json()["detail"]["code"], "ALT_NOT_CONFIRMED")

        # Mock Azure TTS HTTP response with real 16kHz WAV bytes
        wav_bytes = _make_wav_bytes(1.6)
        fake_resp = mock.MagicMock(status_code=200, content=wav_bytes)
        with mock.patch("backend.plugins.azure_tts.httpx.post", return_value=fake_resp) as m_tts, \
             mock.patch("backend.topics.service.analyze_material_reference_safe", side_effect=lambda mid: (storage.get_material(mid), "ready")):
            # Double-click synthesis with same key -> same material!
            d1 = self.client.post(
                f"/api/topics/{u['id']}/drills",
                json={"source_id": "k1", "variant": "minimal", "voice": "en-US-AriaNeural"},
                headers={"Idempotency-Key": "drill-k1-min"},
            )
            self.assertEqual(d1.status_code, 200, d1.text)
            d1_data = d1.json()
            self.assertEqual(d1_data["material"]["transcript"], long_sentence)  # NO 60-char truncation!
            self.assertNotEqual(d1_data["material"]["id"], mat_b["id"])

            d2 = self.client.post(
                f"/api/topics/{u['id']}/drills",
                json={"source_id": "k1", "variant": "minimal", "voice": "en-US-AriaNeural"},
                headers={"Idempotency-Key": "drill-k1-min"},
            )
            self.assertEqual(d2.status_code, 200)
            self.assertEqual(d2.json()["material"]["id"], d1_data["material"]["id"])
            self.assertEqual(m_tts.call_count, 1)  # Cached!

            # Switching voice -> new synthesis call & new cache file
            d3 = self.client.post(
                f"/api/topics/{u['id']}/drills",
                json={"source_id": "k1", "variant": "minimal", "voice": "en-US-AndrewNeural"},
            )
            self.assertEqual(d3.status_code, 200)
            self.assertEqual(m_tts.call_count, 2)

        # A12: TTS failure leaves NO empty material behind
        fail_resp = mock.MagicMock(status_code=503, text="service unavailable")
        mat_count_before = len(storage.list_materials())
        with mock.patch("backend.plugins.azure_tts.httpx.post", return_value=fail_resp):
            r_fail = self.client.post(
                f"/api/topics/{u['id']}/drills",
                json={"source_id": "k1", "variant": "natural", "voice": "en-US-AriaNeural"},
            )
            self.assertEqual(r_fail.status_code, 502)
            self.assertEqual(len(storage.list_materials()), mat_count_before)

        # A13: Topic-mode /api/compare deduplicates by attempt_id & rejects mismatched material
        drill_id = d1_data["drill_id"]
        mat_a_id = d1_data["material"]["id"]

        # Mismatched material_id -> 400
        bad_cmp = self.client.post(
            "/api/compare",
            data={"material_id": str(mat_b["id"]), "use_azure": "false", "unit_id": u["id"], "drill_id": drill_id, "attempt_id": "att_bad"},
            files={"audio": ("u.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(bad_cmp.status_code, 400)

        # Valid compare twice with same attempt_id -> single session!
        c1 = self.client.post(
            "/api/compare",
            data={"material_id": str(mat_a_id), "use_azure": "false", "unit_id": u["id"], "drill_id": drill_id, "attempt_id": "att_1"},
            files={"audio": ("u.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(c1.status_code, 200, c1.text)
        c2 = self.client.post(
            "/api/compare",
            data={"material_id": str(mat_a_id), "use_azure": "false", "unit_id": u["id"], "drill_id": drill_id, "attempt_id": "att_1"},
            files={"audio": ("u.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(c2.status_code, 200)
        self.assertEqual(c1.json()["id"], c2.json()["id"])

        # Delete material A -> unit snapshot flags material_missing without crashing!
        storage.delete_material(mat_a_id)
        u_after = self.client.get(f"/api/topics/{u['id']}").json()
        d_item = next(d for d in u_after["snapshot"]["drills"] if d["id"] == drill_id)
        self.assertTrue(d_item["material_missing"])

    # ---- A04, A05, A29, A31: Reading creation, paste, material snapshot isolation, difficulty switching, chunks provenance ----
    def test_A04_A05_A29_A31_reading_versions_and_provenance(self) -> None:
        self._enable_mock_keys()
        # Material snapshot isolation: editing V1 material later must NOT mutate existing topic unit!
        _write_wav_file(storage.AUDIO_DIR / "ref_iso.wav", 1.2)
        mat = storage.create_material("Podcast Clip", "Original clip transcript stays frozen.", "ref_iso.wav", 1.2)
        u_mat = self.client.post("/api/topics", json={"kind": "material", "material_id": mat["id"]}).json()
        storage.update_material(mat["id"], transcript="Modified later in V1 library.")
        u_mat_fresh = self.client.get(f"/api/topics/{u_mat['id']}").json()
        self.assertEqual(u_mat_fresh["snapshot"]["reading"]["text"], "Original clip transcript stays frozen.")

        # Mock authored B1+ and B1 readings + verbatim & adapted chunks on a non-prototype topic ("urban cycling")
        authored_b1p = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_en": "Why Commuters Switch Back to Bicycles",
                "title_zh": "为什么通勤族重新骑上自行车",
                "topic_key": "urban_cycling",
                "passage": (
                    "Every weekday morning, Maya watches cars crawl down Main Street while she rolls past them on her old commuter bike. "
                    "Her ride takes twenty-two minutes rain or shine, whereas the bus can take anywhere from twenty to fifty minutes. "
                    "People often ask whether biking to work actually saves energy. It depends on the route and how safe the bike lanes feel. "
                    "When Maya started last spring, she expected the hills to wear her out. Instead, she noticed her mood lifted before her first meeting. "
                    "The catch is that storing a wet bike in a tiny apartment hallway annoys her roommate on rainy weeks. "
                    "Still, her coworker Sam refuses to give up his train pass because he reads two novels a month on the commute. "
                    "Last Tuesday they compared notes over lunch and realized neither choice is universally better. "
                    "One option gives you predictable movement and fresh air, while the other gives you quiet reading time and dry shoes. "
                    "As cities add protected lanes and secure racks, more office workers are rethinking how they want the first half hour of their day to feel. "
                    "Would you rather arrive awake from a short ride or relaxed after reading on a train? "
                    "Choosing a commute shapes how your entire workday begins and ends, even when the distance on the map looks identical."
                ),
                "discussion": "What matters most to you during your daily commute?",
            }),
        }
        chunks_resp = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "skill": "compare",
                "discussion": "What matters most to you during your daily commute?",
                "chunks": [
                    {
                        "pattern": "It depends on ...",
                        "anchor_text": "It depends on the route",
                        "meaning_zh": "这要看情况",
                        "intent_zh": "说明条件影响结果",
                        "why_zh": "回答开放问题时先给条件更自然",
                        "when_zh": "结果受多个因素影响时",
                        "register_zh": "日常口语",
                        "avoid_zh": "已有明确结论时不适合",
                        "mode": "verbatim",
                        "source_ids": ["s4"],
                        "example": "It depends on the route and how safe the lanes feel.",
                        "transfer_domain_zh": "旅行",
                        "transfer_example": "It depends on the weather that weekend.",
                        "alternative": "It really varies by route.",
                    },
                    {
                        "pattern": "wear someone out",
                        "anchor_text": "not actually verbatim phrase xyz",
                        "meaning_zh": "让人精疲力竭",
                        "intent_zh": "表达耗费体力",
                        "why_zh": "比 make tired 更地道",
                        "when_zh": "说某事很累人时",
                        "register_zh": "口语",
                        "avoid_zh": "正式报告慎用",
                        "mode": "verbatim",  # Deliberately bogus verbatim -> validator must downgrade to adapted!
                        "source_ids": ["s5"],
                        "example": "I expected the steep hills to wear me out.",
                        "transfer_domain_zh": "工作",
                        "transfer_example": "Back-to-back meetings really wear me out.",
                        "alternative": "make me tired",
                    },
                ],
            }),
        }
        u_topic = self.client.post("/api/topics", json={"kind": "topic", "input": "写一篇关于城市骑行通勤的故事", "level": "B1+"}).json()
        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=[authored_b1p, chunks_resp]):
            prep = self.client.post(f"/api/topics/{u_topic['id']}/prepare", json={"level": "B1+"}).json()

        self.assertEqual(prep["stage"], "reading")
        self.assertGreaterEqual(prep["snapshot"]["reading"]["word_count"], 180)
        ch0, ch1 = prep["snapshot"]["chunks"][0], prep["snapshot"]["chunks"][1]
        self.assertEqual(ch0["mode"], "verbatim")
        self.assertEqual(ch1["mode"], "adapted")  # Honesty guard downgraded non-verbatim claim!

        # Save expression from v1 -> switch to B1 -> v1 stays in reading_history, default pref unchanged!
        self.client.post(f"/api/topics/{u_topic['id']}/expressions", json={"source_id": ch0["id"], "intent": "save"})
        self.assertEqual(topics_db.get_topic_preferences()["default_level"], "B1+")

        authored_b1 = dict(authored_b1p)
        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=[authored_b1, chunks_resp]):
            prep2 = self.client.post(f"/api/topics/{u_topic['id']}/prepare", json={"level": "B1", "simplify": True}).json()
        self.assertEqual(prep2["snapshot"]["reading"]["version"], 2)
        self.assertEqual(len(prep2["snapshot"]["reading_history"]), 2)
        self.assertEqual(topics_db.get_topic_preferences()["default_level"], "B1+")  # Global pref NOT silently altered!

        # Switch back to v1
        back_v1 = self.client.post(f"/api/topics/{u_topic['id']}/prepare", json={"reading_version": 1}).json()
        self.assertEqual(back_v1["snapshot"]["reading"]["version"], 1)
        self.assertEqual(len(back_v1["snapshot"]["saved_items"]), 1)
        self.assertEqual(back_v1["snapshot"]["saved_items"][0]["reading_version"], 1)

    # ---- A06, A07, A08, A09, A11, A14, A15, A16: Chat drafts, Chinese help, Review validation, Turn edit, Transfer, Delete preview ----
    def test_A06_to_A16_chat_review_transfer_and_cleanup(self) -> None:
        self._enable_mock_keys()
        u = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Urban cycling saves money and builds daily exercise into your commute.", "title": "Cycling Commute"},
        ).json()

        # Opening question (deduplicated on same after_turn_id=None)
        q1_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "Do you prefer biking or taking the train?", "purpose": "opening", "opportunity_candidates": []})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q1_llm) as m_q:
            r_q1 = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": None})
            self.assertEqual(r_q1.status_code, 200)
            r_q1_dup = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": None})
            self.assertEqual(r_q1_dup.status_code, 200)
            self.assertEqual(m_q.call_count, 1)  # One question per round!

        u = r_q1.json()
        q1_id = u["snapshot"]["chat"]["turns"][0]["id"]

        # Review before any learner turn -> 422!
        r_early_rev = self.client.post(f"/api/topics/{u['id']}/review", json={})
        self.assertEqual(r_early_rev.status_code, 422)

        # Short <300ms audio draft rejected (A06)
        short_wav = _make_wav_bytes(0.1)
        r_short = self.client.post(
            f"/api/topics/{u['id']}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("short.wav", short_wav, "audio/wav")},
        )
        self.assertEqual(r_short.status_code, 422)

        # Valid audio draft upload + Chinese-mixed ASR (A07)
        good_wav = _make_wav_bytes(1.1)
        drf = self.client.post(
            f"/api/topics/{u['id']}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("ans.wav", good_wav, "audio/wav")},
        ).json()
        with mock.patch(
            "backend.plugins.groq_asr.transcribe_conversation_audio",
            return_value={
                "ok": True,
                "raw": "I like biking, 那个瓶颈怎么说?",
                "model": "whisper-large-v3-turbo",
                "uncertain_spans": [],
                "has_chinese": True,
                "status": "uncertain",
            },
        ):
            asr_res = self.client.post(f"/api/topics/{u['id']}/drafts/{drf['draft_id']}/transcribe", json={"language_mode": "auto"}).json()
        self.assertTrue(asr_res["has_chinese"])

        # Commit turn with user edit & help_requested=True
        t1_res = self.client.post(
            f"/api/topics/{u['id']}/turns",
            json={"question_id": q1_id, "draft_id": drf["draft_id"], "edited": "I spend too much time to wait for the bus.", "help_requested": False},
        ).json()
        t1_id = t1_res["turn"]["id"]
        self.assertEqual(t1_res["learner_turn_count"], 1)

        # A09: Review rejects fabricated quote & merges duplicate grammar tags, caps at 3 cards
        fake_review_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "cards": [
                    {
                        "turn_id": t1_id,
                        "quote": "I spend too much time to wait for the bus.",
                        "category": "grammar",
                        "intent_zh": "等公交太花时间",
                        "minimal": "I spend too much time waiting for the bus.",
                        "natural": "I waste way too much time waiting around for the bus.",
                        "nuance_zh": "waste 语气更强",
                        "point": "spend time 后用动词 -ing。",
                        "tag": "verb_pattern",
                    },
                    {
                        "turn_id": "nonexistent_turn",
                        "quote": "Fabricated quote never said.",
                        "category": "grammar",
                        "minimal": "Fake fix.",
                        "natural": "Fake nat.",
                        "point": "Fake.",
                        "tag": "fake",
                    },
                ],
                "praise_turns": [],
                "focus_feedback": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=fake_review_llm):
            rev = self.client.post(f"/api/topics/{u['id']}/review", json={}).json()
        self.assertEqual(len(rev["snapshot"]["review"]["cards"]), 1)
        self.assertEqual(rev["snapshot"]["review"]["cards"][0]["quote"], "I spend too much time to wait for the bus.")

        # A11: Patch turn transcript marks review stale without losing turn raw audio
        patched = self.client.patch(
            f"/api/topics/{u['id']}/turns/{t1_id}",
            json={"edited": "I spend too much time waiting for the bus.", "reason": "misheard"},
        ).json()
        self.assertTrue(patched["snapshot"]["review"]["stale"])
        self.assertEqual(patched["snapshot"]["chat"]["turns"][1]["raw"], "I like biking, 那个瓶颈怎么说?")

        # A14: Blind Transfer prompt & answer
        tr_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"question": "What weekend errand always takes longer than you plan?", "scenario_zh": "周末琐事", "hint_starter": "On weekends I usually..."})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=tr_llm):
            tr = self.client.post(f"/api/topics/{u['id']}/transfers", json={}).json()
        eval_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"clear": True, "verdict_zh": "意思清楚", "evidence_span": "waiting in line", "suggestion_zh": ""})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=eval_llm):
            ans = self.client.post(
                f"/api/topics/{u['id']}/transfers/{tr['transfer_id']}/answer",
                json={"text": "I always end up waiting in line at the grocery store.", "used_hint": False},
            ).json()
        self.assertTrue(ans["attempt"]["feedback"]["clear"])

        # A16: Preview delete & clear-audio have zero side effects; confirmed clear-audio removes audio file but preserves text
        pre_aud = self.client.delete(f"/api/topics/{u['id']}/audio?preview=true").json()
        self.assertTrue(pre_aud["preview"])
        self.assertEqual(pre_aud["impact"]["audio_files_count"], 1)
        conf_aud = self.client.delete(f"/api/topics/{u['id']}/audio?preview=false").json()
        self.assertTrue(conf_aud["cleared"])
        after_clear = self.client.get(f"/api/topics/{u['id']}").json()
        self.assertTrue(after_clear["snapshot"]["chat"]["turns"][1]["audio_cleared"])
        self.assertEqual(after_clear["snapshot"]["chat"]["turns"][1]["edited"], "I spend too much time waiting for the bus.")

        pre_del = self.client.delete(f"/api/topics/{u['id']}?preview=true").json()
        self.assertTrue(pre_del["preview"])
        self.assertEqual(self.client.get(f"/api/topics/{u['id']}").status_code, 200)  # Preview had zero side effects!
        conf_del = self.client.delete(f"/api/topics/{u['id']}?preview=false").json()
        self.assertTrue(conf_del["deleted"])
        self.assertEqual(self.client.get(f"/api/topics/{u['id']}").status_code, 404)

    # ---- A26, A27, A28, A32: Search intent, timezone midnight boundary, event vs published date, reprint dedupe, unavailable/empty ----
    def test_A26_A27_A28_A32_search_date_window_dedupe_and_degradation(self) -> None:
        # Unconfigured search -> unavailable, NEVER fabricates sources!
        storage.save_settings({"external_consent_ack": "1", "external_consent_scopes": "llm,asr,tts,search"})
        r_unconf = self.client.post("/api/topics/discover", json={"query": "今天科技圈有什么热点新闻？", "mode": "auto"})
        self.assertEqual(r_unconf.status_code, 200)
        self.assertEqual(r_unconf.json()["status"], "unavailable")
        self.assertEqual(r_unconf.json()["candidates"], [])

        # Intent differentiation: story vs news vs research
        self.assertEqual(reading.detect_query_intent("写一篇动物故事")["resolved_mode"], "create")
        self.assertEqual(reading.detect_query_intent("今天发生的新闻")["resolved_mode"], "discover")
        self.assertEqual(reading.detect_query_intent("找 AI 相关研究")["resolved_mode"], "discover")
        self.assertEqual(reading.detect_query_intent("想读点滑雪的")["resolved_mode"], "choose_mode")

        # A27: Midnight timezone boundary + yesterday event updated today + 3 reprints collapsed into 1
        # Fixed clock: 2026-12-23 00:30 Asia/Shanghai == 2026-12-22 16:30 UTC
        fixed_now = datetime(2026, 12, 22, 16, 30, tzinfo=timezone.utc)
        win = article_search.compute_time_window("today_published", "Asia/Shanghai", now_utc=fixed_now)
        self.assertEqual(win["local_day"], "2026-12-23")

        raw_items = [
            # Published at 2026-12-22 15:50 UTC -> 23:50 on Dec 22 Shanghai (yesterday -> MUST be excluded!)
            {"url": "https://a.com/old", "title": "Old Midnight Story", "published_on": "2026-12-22T15:50:00Z", "content": "word " * 100},
            # Published at 2026-12-22 16:10 UTC -> 00:10 on Dec 23 Shanghai (today -> included!)
            {"url": "https://primary.org/ai-code-study?utm_source=x", "title": "METR Study Finds AI Coding Tools Slowed Developers", "published_on": "2026-12-22T16:10:00Z", "event_on": "2026-12-22", "content": "word " * 120, "is_primary": True},
            # Two reprints of the same story -> must collapse into 1 candidate with source_count=3
            {"url": "https://reprint1.com/ai-study", "title": "Report: METR Study Finds AI Coding Tools Slowed Developers", "published_on": "2026-12-22T16:15:00Z", "event_on": "2026-12-22", "content": "short snippet"},
            {"url": "https://reprint2.com/ai-study", "title": "METR Study Finds AI Coding Tools Slowed Developers Update", "published_on": "2026-12-22T16:20:00Z", "event_on": "2026-12-22", "content": "short snippet"},
            # Missing date -> must NOT be inferred as today!
            {"url": "https://nodate.com/story", "title": "Undated Mystery Article", "published_on": None, "content": "word " * 100},
        ]
        deduped = article_search.filter_and_dedupe_candidates(raw_items, window=win)
        self.assertEqual(len(deduped), 1)
        self.assertEqual(deduped[0]["publisher"], "primary.org")
        self.assertEqual(deduped[0]["source_count"], 3)
        self.assertIn("2026-12-22", deduped[0]["date_note"])  # Distinguishes yesterday event vs today update!

    # ---- A19, A20, A21, A22: V2.2 Cross-topic mastery D0-D11 replay, exposure/typing/same-topic guards, backlog control ----
    def test_A19_A20_A21_A22_mastery_rules_and_scheduler(self) -> None:
        conn = storage.get_conn()
        try:
            def _mk_unit(uid: str, topic_key: str) -> None:
                topics_db.create_unit_in_conn(conn, uid, uid, topic_key, "compare", "done", {"schema_version": 1})

            _mk_unit("u0", "coding")
            _mk_unit("u1", "movies")
            _mk_unit("u3", "skiing")
            _mk_unit("u6", "commute")
            _mk_unit("u10", "travel")

            expr = topics_db.upsert_expression_in_conn(conn, "spend time doing", "花时间做某事", kind="chunk", state="active", next_due_at="2026-12-02T00:00:00Z")
            eid = expr["id"]
            topics_db.record_expression_event_in_conn(
                conn, eid, "u0", "source", "u0/src",
                {"initial_topic_key": "coding", "initial_day": "2026-12-01", "activated": True},
                local_day="2026-12-01", occurred_at="2026-12-01T10:00:00Z",
            )
            # D0 transfer -> 0 independent days
            topics_db.record_expression_event_in_conn(
                conn, eid, "u0", "transfer", "u0/tr", {"clear": True},
                local_day="2026-12-01", occurred_at="2026-12-01T10:15:00Z",
            )
            self.assertEqual(scheduler.recompute_expression_state_in_conn(conn, eid)["evidence_summary"]["independent_days"], 0)

            # D1 movies: saw hint exposure BEFORE speaking -> 0
            topics_db.record_expression_event_in_conn(
                conn, eid, "u1", "exposure", "u1/exp", {"hint_type": "starter"},
                local_day="2026-12-02", occurred_at="2026-12-02T09:59:00Z",
            )
            topics_db.record_expression_event_in_conn(
                conn, eid, "u1", "use", "u1/use1",
                {"mode": "voice", "span": "spend time watching", "quote": "I spend time watching films", "fits_context": True, "pattern_used": True, "topic_key": "movies"},
                local_day="2026-12-02", turn_id="t1", verdict="independent", occurred_at="2026-12-02T10:00:00Z",
            )
            self.assertEqual(scheduler.recompute_expression_state_in_conn(conn, eid)["evidence_summary"]["independent_days"], 0)

            # D3 skiing: spoken 3 times same day -> counts as 1!
            for idx in range(3):
                topics_db.record_expression_event_in_conn(
                    conn, eid, "u3", "use", f"u3/use{idx}",
                    {"mode": "voice", "span": "spend hours comparing", "quote": "I spend hours comparing boards", "fits_context": True, "pattern_used": True, "topic_key": "skiing"},
                    local_day="2026-12-04", turn_id=f"t3_{idx}", verdict="independent", occurred_at=f"2026-12-04T10:0{idx}:00Z",
                )
            self.assertEqual(scheduler.recompute_expression_state_in_conn(conn, eid)["evidence_summary"]["independent_days"], 1)

            # A21: Typing-only use does NOT count; exposure AFTER speaking does NOT retroactively cancel!
            _mk_unit("u4_text", "cooking")
            topics_db.record_expression_event_in_conn(
                conn, eid, "u4_text", "use", "u4/use",
                {"mode": "text", "span": "spend time cooking", "quote": "I spend time cooking", "fits_context": True, "pattern_used": True, "topic_key": "cooking"},
                local_day="2026-12-05", turn_id="t4", verdict="independent", occurred_at="2026-12-05T10:00:00Z",
            )
            self.assertEqual(scheduler.recompute_expression_state_in_conn(conn, eid)["evidence_summary"]["independent_days"], 1)

            # D6 commute -> 2 (and exposure AFTER turn at 10:05 does NOT invalidate 10:00 turn)
            ev_d6 = topics_db.record_expression_event_in_conn(
                conn, eid, "u6", "use", "u6/use",
                {"mode": "voice", "span": "spent an hour waiting", "quote": "I spent an hour waiting for the bus", "fits_context": True, "pattern_used": True, "topic_key": "commute"},
                local_day="2026-12-07", turn_id="t6", verdict="independent", occurred_at="2026-12-07T10:00:00Z",
            )
            topics_db.record_expression_event_in_conn(
                conn, eid, "u6", "exposure", "u6/exp_after", {"view": "review"},
                local_day="2026-12-07", occurred_at="2026-12-07T10:05:00Z",
            )
            self.assertEqual(scheduler.recompute_expression_state_in_conn(conn, eid)["evidence_summary"]["independent_days"], 2)

            # D10 travel -> 3 -> mastered!
            topics_db.record_expression_event_in_conn(
                conn, eid, "u10", "use", "u10/use",
                {"mode": "voice", "span": "spend a day planning", "quote": "I usually spend a day planning the trip", "fits_context": True, "pattern_used": True, "topic_key": "travel"},
                local_day="2026-12-11", turn_id="t10", verdict="independent", occurred_at="2026-12-11T10:00:00Z",
            )
            rec_d10 = scheduler.recompute_expression_state_in_conn(conn, eid)
            self.assertEqual(rec_d10["evidence_summary"]["independent_days"], 3)
            self.assertEqual(rec_d10["state"], "mastered")
            conn.commit()

            # D11: User dismisses D6 -> drops to 2 and returns to active!
            dis = self.client.post(f"/api/expressions/{eid}/events/{ev_d6['event_id']}/dismiss", json={"reason": "misheard"}).json()
            self.assertEqual(dis["expression"]["evidence_summary"]["independent_days"], 2)
            self.assertEqual(dis["expression"]["state"], "active")

            # Undo dismiss -> back to 3 and mastered!
            undo = self.client.post(f"/api/expressions/{eid}/events/{ev_d6['event_id']}/dismiss", json={"undo": True}).json()
            self.assertEqual(undo["expression"]["evidence_summary"]["independent_days"], 3)
            self.assertEqual(undo["expression"]["state"], "mastered")

            # A20: 3 distinct days ALL in same topic ("coding") CANNOT master!
            expr_same = topics_db.upsert_expression_in_conn(conn, "the catch is that", "问题在于", kind="chunk", state="active")
            topics_db.record_expression_event_in_conn(
                conn, expr_same["id"], "u0", "source", "u0/same_src",
                {"initial_topic_key": "coding", "initial_day": "2026-12-01", "activated": True},
                local_day="2026-12-01", occurred_at="2026-12-01T10:00:00Z",
            )
            for idx, day in enumerate(["2026-12-02", "2026-12-04", "2026-12-06"], start=1):
                uid = f"u_same_{idx}"
                _mk_unit(uid, "coding")
                topics_db.record_expression_event_in_conn(
                    conn, expr_same["id"], uid, "use", f"{uid}/use",
                    {"mode": "voice", "span": "the catch is that", "quote": "The catch is that it is slow", "fits_context": True, "pattern_used": True, "topic_key": "coding"},
                    local_day=day, turn_id=f"ts_{idx}", verdict="independent", occurred_at=f"{day}T10:00:00Z",
                )
            rec_same = scheduler.recompute_expression_state_in_conn(conn, expr_same["id"])
            self.assertEqual(rec_same["state"], "active")
            self.assertTrue(rec_same["evidence_summary"]["needs_cross_topic"])

            # A22: Backlog > 4 pauses default new recommendation, selection capped at 2
            now_dt = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)
            for i in range(5):
                topics_db.upsert_expression_in_conn(
                    conn, f"pattern number {i} ...", f"意思 {i}", kind="chunk", state="active",
                    next_due_at="2026-12-10T00:00:00Z",
                )
            sel = scheduler.select_due_expressions_in_conn(conn, unit_id="u_new", topic_key="sports", skill="compare", now_utc=now_dt)
            self.assertLessEqual(len(sel["selected"]), 2)
            self.assertTrue(sel["backlog"]["pause_new_recommended"])
            conn.commit()
        finally:
            conn.close()

    # ---- A23: V2.2 SSRF-safe link preview rejects private/loopback/redirect-to-private ----
    def test_A23_link_preview_ssrf_and_public_extraction(self) -> None:
        for bad_url in [
            "http://127.0.0.1:8000/api/settings",
            "http://localhost/admin",
            "http://169.254.169.254/latest/meta-data/",
            "file:///etc/passwd",
            "http://192.168.1.1/",
        ]:
            r = self.client.post("/api/topics/link-preview", json={"url": bad_url})
            self.assertEqual(r.status_code, 422, f"Expected 422 for {bad_url}, got {r.status_code}")

        # Redirect to loopback must also be rejected!
        redirect_resp = mock.MagicMock()
        redirect_resp.status_code = 302
        redirect_resp.headers = {"location": "http://127.0.0.1:8000/secret"}
        cm = mock.MagicMock()
        cm.__enter__.return_value = redirect_resp

        with mock.patch("backend.plugins.article_search.validate_public_http_url", side_effect=[(True, "https://public.example/go"), (True, "https://public.example/go"), (False, "不允许访问私有或回环 IP 地址。")]), \
             mock.patch("backend.plugins.article_search.httpx.Client.stream", return_value=cm):
            r_redir = self.client.post("/api/topics/link-preview", json={"url": "https://public.example/go"})
            self.assertEqual(r_redir.status_code, 422)
            self.assertEqual(r_redir.json()["detail"]["code"], "REDIRECT_BLOCKED")

    # ---- A24, A25: V2.3 Weekly report scans >80 sessions, excludes false positives, enforces >=3 units & >=2 struggles ----
    def test_A24_A25_weekly_report_accuracy_and_thresholds(self) -> None:
        conn = storage.get_conn()
        try:
            _write_wav_file(storage.AUDIO_DIR / "ref_w.wav", 1.0)
            _write_wav_file(storage.AUDIO_DIR / "usr_w.wav", 1.0)
            mat = storage.create_material_in_conn(conn, "Drill W", "world germans", "ref_w.wav", 1.0)
            # Insert 85 newer sessions on Dec 23 (with a false_positive verdict on issue fp) + 2 sessions on Dec 20 & Dec 21 with real /z/ issue
            for i in range(85):
                conn.execute(
                    """
                    INSERT INTO sessions (material_id, user_audio_file, user_duration, prosody_json, azure_json, word_alignment_json, top_issues_json, issue_verdicts_json, created_at)
                    VALUES (?, 'usr_w.wav', 1.0, '{"summary":{}}', NULL, '[]', ?, ?, ?)
                    """,
                    (
                        mat["id"],
                        json.dumps([{"id": f"fp_{i}", "word": "fake", "phoneme_deviation": {"target": "θ", "actual": "s"}}]),
                        json.dumps({f"fp_{i}": "false_positive"}),
                        f"2026-12-23T08:{i // 60:02d}:{i % 60:02d}+08:00",
                    ),
                )
            for idx, (day, word) in enumerate([("2026-12-20", "germans"), ("2026-12-21", "hours")]):
                conn.execute(
                    """
                    INSERT INTO sessions (material_id, user_audio_file, user_duration, prosody_json, azure_json, word_alignment_json, top_issues_json, issue_verdicts_json, created_at)
                    VALUES (?, 'usr_w.wav', 1.0, '{"summary":{}}', NULL, '[]', ?, '{}', ?)
                    """,
                    (
                        mat["id"],
                        json.dumps([{"id": f"real_{idx}", "word": word, "phoneme_deviation": {"target": "z", "actual": "s"}}]),
                        f"{day}T10:00:00+08:00",
                    ),
                )
            conn.commit()
        finally:
            conn.close()

        rep = self.client.get("/api/topics/report/weekly?end_day=2026-12-23&timezone=Asia/Shanghai").json()
        self.assertEqual(rep["counts"]["sessions_this_week"], 87)  # NOT capped at 80!
        top_ph = rep["recurring_patterns"]["top_phoneme"]
        self.assertIsNotNone(top_ph)
        self.assertEqual(top_ph["target_ipa"], "z")  # False positives on θ excluded!
        self.assertEqual(top_ph["distinct_days"], 2)
        self.assertEqual(top_ph["distinct_word_count"], 2)
        # Sparse skill sample -> MUST NOT falsely claim weak area!
        self.assertFalse(rep["next_recommendation"]["has_sufficient_evidence"])

    # ---- True V1 DDL (from git HEAD) -> V2 upgrade migration test ----
    def test_V1_HEAD_DDL_upgrade_migration(self) -> None:
        # Build a genuine pre-V2 SQLite DB directly using exact HEAD V1 DDL
        storage.DB_PATH.unlink(missing_ok=True)
        conn = sqlite3.connect(str(storage.DB_PATH))
        conn.executescript(
            """
            CREATE TABLE materials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                transcript TEXT NOT NULL DEFAULT '',
                ref_audio_file TEXT NOT NULL,
                duration REAL NOT NULL DEFAULT 0,
                tags TEXT NOT NULL DEFAULT '',
                ref_words_json TEXT,
                ref_azure_json TEXT,
                ref_guide_json TEXT,
                ref_asr_raw_json TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                material_id INTEGER NOT NULL,
                user_audio_file TEXT NOT NULL,
                user_duration REAL NOT NULL DEFAULT 0,
                prosody_json TEXT NOT NULL,
                azure_json TEXT,
                word_alignment_json TEXT,
                top_issues_json TEXT NOT NULL,
                feedback_md TEXT NOT NULL DEFAULT '',
                next_story_md TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                issue_verdicts_json TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
            );
            CREATE TABLE settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            INSERT INTO settings (key, value) VALUES ('gemini_model', 'gemini-3.8-flash');
            INSERT INTO materials (title, transcript, ref_audio_file, duration, created_at)
            VALUES ('V1 Pre', 'Hello V1.', 'v1.wav', 1.0, '2026-12-01T00:00:00+08:00');
            INSERT INTO sessions (material_id, user_audio_file, user_duration, prosody_json, word_alignment_json, top_issues_json, issue_verdicts_json, created_at)
            VALUES (1, 'u1.wav', 1.0, '{"summary":{}}', '[]', '[]', '{"x":"confirmed"}', '2026-12-01T00:00:00+08:00');
            """
        )
        conn.commit()
        conn.close()

        storage.init_db()
        storage.init_db()

        self.assertEqual(storage.get_material(1)["transcript"], "Hello V1.")
        self.assertEqual(storage.get_session(1)["issue_verdicts"], {"x": "confirmed"})
        conn = storage.get_conn()
        try:
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            for tbl in ("topic_units", "expression_bank", "expression_events", "topic_idempotency", "topic_compare_attempts"):
                self.assertIn(tbl, tables)
        finally:
            conn.close()

    # ---- R03: Deleting a unit purges idempotency cache & compare attempts ----
    def test_R03_delete_purges_idempotency_and_allows_clean_recreate(self) -> None:
        r1 = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Secret personal note to be deleted.", "title": "Secret"},
            headers={"Idempotency-Key": "r03-del-key"},
        )
        self.assertEqual(r1.status_code, 201)
        uid1 = r1.json()["id"]

        d = self.client.delete(f"/api/topics/{uid1}?preview=false")
        self.assertEqual(d.status_code, 200)

        # Replaying the exact same Idempotency-Key MUST NOT return deleted unit or deleted text
        r2 = self.client.post(
            "/api/topics",
            json={"kind": "paste", "input": "Brand new clean text.", "title": "Fresh"},
            headers={"Idempotency-Key": "r03-del-key"},
        )
        self.assertEqual(r2.status_code, 201)
        self.assertNotEqual(r2.json()["id"], uid1)
        self.assertEqual(r2.json()["snapshot"]["reading"]["text"], "Brand new clean text.")

    # ---- R04: Concurrent /api/compare with same attempt_id + cross-unit reuse 409 ----
    def test_R04_compare_concurrency_and_cross_unit_attempt_guard(self) -> None:
        self._enable_mock_keys()
        wav_bytes = _make_wav_bytes(1.2)
        fake_resp = mock.MagicMock(status_code=200, content=wav_bytes)

        u1 = self.client.post("/api/topics", json={"kind": "paste", "input": "Unit one text.", "title": "U1"}).json()
        u2 = self.client.post("/api/topics", json={"kind": "paste", "input": "Unit two text.", "title": "U2"}).json()
        conn = storage.get_conn()
        try:
            for uid in (u1["id"], u2["id"]):
                row = topics_db.get_unit_in_conn(conn, uid)
                snap = row["snapshot"]
                snap["review"] = {
                    "chat_version": 1,
                    "cards": [
                        {
                            "id": "k1",
                            "turn_id": "t1",
                            "turn_revision": 1,
                            "quote": "Test quote",
                            "category": "grammar",
                            "intent_zh": "测试",
                            "minimal": "This is a clean test sentence.",
                            "natural": "This is a clean natural sentence.",
                            "point": "test",
                            "tag": "tense",
                        }
                    ],
                    "praise_turns": [],
                    "focus_feedback": [],
                }
                topics_db.update_unit_in_conn(conn, uid, None, stage="review", snapshot=snap)
            conn.commit()
        finally:
            conn.close()

        with mock.patch("backend.plugins.azure_tts.httpx.post", return_value=fake_resp), \
             mock.patch("backend.topics.service.analyze_material_reference_safe", side_effect=lambda mid: (storage.get_material(mid), "ready")):
            d1 = self.client.post(f"/api/topics/{u1['id']}/drills", json={"source_id": "k1", "variant": "minimal"}).json()
            d2 = self.client.post(f"/api/topics/{u2['id']}/drills", json={"source_id": "k1", "variant": "minimal"}).json()

        # Concurrent compare on u1 with identical attempt_id
        barrier = threading.Barrier(2)
        results: list[tuple[int, dict]] = []

        def _worker() -> None:
            barrier.wait()
            res = self.client.post(
                "/api/compare",
                data={
                    "material_id": str(d1["material"]["id"]),
                    "use_azure": "false",
                    "unit_id": u1["id"],
                    "drill_id": d1["drill_id"],
                    "attempt_id": "att_shared_concurrent",
                },
                files={"audio": ("u.wav", wav_bytes, "audio/wav")},
            )
            results.append((res.status_code, res.json()))

        t1 = threading.Thread(target=_worker)
        t2 = threading.Thread(target=_worker)
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        ok_sessions = {body["id"] for code, body in results if code == 200}
        self.assertEqual(len(ok_sessions), 1)
        for code, _ in results:
            self.assertIn(code, (200, 409))

        # Reusing the same attempt_id on a DIFFERENT unit (u2) MUST return 409!
        r_cross = self.client.post(
            "/api/compare",
            data={
                "material_id": str(d2["material"]["id"]),
                "use_azure": "false",
                "unit_id": u2["id"],
                "drill_id": d2["drill_id"],
                "attempt_id": "att_shared_concurrent",
            },
            files={"audio": ("u.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(r_cross.status_code, 409)
        self.assertIn("attempt_id", str(r_cross.json()["detail"]))

    # ---- R05: chat.version bumps on edit; done unit refuses review; mid-flight edit aborts review ----
    def test_R05_chat_version_race_and_done_unit_review_guard(self) -> None:
        self._enable_mock_keys()
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Short reading text.", "title": "R05"}).json()
        q1_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "What do you think?", "purpose": "opening", "opportunity_candidates": []})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q1_llm):
            u = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": None}).json()
        q1_id = u["snapshot"]["chat"]["turns"][0]["id"]
        t1 = self.client.post(
            f"/api/topics/{u['id']}/turns",
            json={"question_id": q1_id, "text": "I think it is good."},
        ).json()["turn"]

        # Simulate concurrent turn edit happening WHILE generate_review_report LLM call is in flight
        def _llm_with_concurrent_edit(*args, **kwargs):
            self.client.patch(
                f"/api/topics/{u['id']}/turns/{t1['id']}",
                json={"edited": "I think it is actually great.", "reason": "edited_mid_review"},
            )
            return {
                "ok": True,
                "provider": "gemini",
                "model": "gemini-3.8-flash",
                "text": json.dumps({
                    "cards": [{
                        "turn_id": t1["id"],
                        "quote": "I think it is good.",
                        "category": "naturalness",
                        "intent_zh": "表达觉得不错",
                        "minimal": "I think it is really good.",
                        "natural": "I think it works really well.",
                        "point": "更自然",
                        "tag": "word_choice",
                    }],
                    "praise_turns": [],
                    "focus_feedback": [],
                }),
            }

        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=_llm_with_concurrent_edit):
            r_race = self.client.post(f"/api/topics/{u['id']}/review", json={})
        self.assertEqual(r_race.status_code, 409)
        self.assertEqual(r_race.json()["detail"]["code"], "CHAT_VERSION_CHANGED")

        # Transition unit to done via settle -> calling /review MUST return 409 UNIT_ALREADY_DONE
        conn = storage.get_conn()
        try:
            topics_db.update_unit_in_conn(conn, u["id"], None, stage="done")
            conn.commit()
        finally:
            conn.close()
        r_done = self.client.post(f"/api/topics/{u['id']}/review", json={})
        self.assertEqual(r_done.status_code, 409)
        self.assertEqual(r_done.json()["detail"]["code"], "UNIT_ALREADY_DONE")

    # ---- R06: External consent gate blocks LLM/ASR/TTS/search/guide until acknowledged ----
    def test_R06_external_consent_gate(self) -> None:
        self._enable_mock_keys(with_consent=False)
        storage.save_settings({"search_provider": "tavily", "tavily_api_key": "tvly_test"})

        # 1. Discover without consent returns consent_required=True & makes 0 search calls
        with mock.patch("backend.plugins.article_search.search_articles") as m_search:
            r_disc = self.client.post("/api/topics/discover", json={"query": "today tech news", "mode": "discover"})
            self.assertEqual(r_disc.status_code, 200)
            self.assertTrue(r_disc.json().get("consent_required"))
            self.assertEqual(m_search.call_count, 0)

        # 2. Topic prepare (LLM) without consent returns 403 CONSENT_REQUIRED
        u = self.client.post("/api/topics", json={"kind": "topic", "input": "Urban biking", "level": "B1+"}).json()
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_prep = self.client.post(f"/api/topics/{u['id']}/prepare", json={"level": "B1+"})
            self.assertEqual(r_prep.status_code, 403)
            self.assertEqual(r_prep.json()["detail"]["code"], "CONSENT_REQUIRED")
            self.assertEqual(m_llm.call_count, 0)

        # 3. Draft transcribe (ASR) without consent returns 403
        good_wav = _make_wav_bytes(1.0)
        drf = self.client.post(
            f"/api/topics/{u['id']}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("a.wav", good_wav, "audio/wav")},
        ).json()
        with mock.patch("backend.plugins.groq_asr.transcribe_conversation_audio") as m_asr:
            r_asr = self.client.post(f"/api/topics/{u['id']}/drafts/{drf['draft_id']}/transcribe", json={})
            self.assertEqual(r_asr.status_code, 403)
            self.assertEqual(m_asr.call_count, 0)

        # 4. V1 material AI guide refresh without consent skips Gemini AI call (0 external calls)
        _write_wav_file(storage.AUDIO_DIR / "ref_r06.wav", 1.0)
        mat = storage.create_material("R06 Mat", "Hello world.", "ref_r06.wav", 1.0)
        with mock.patch("backend.main.generate_ai_reading_guide") as m_guide:
            r_guide = self.client.post(f"/api/materials/{mat['id']}/guide/refresh", json={"with_ai": True})
            self.assertEqual(r_guide.status_code, 200)
            self.assertEqual(m_guide.call_count, 0)
            self.assertIsNone(r_guide.json().get("ai_guide"))

        # 5. Grant consent via PATCH /api/topics/consent -> now allowed!
        r_ack = self.client.patch("/api/topics/consent", json={"acknowledged": True, "scopes": ["llm", "asr", "tts", "search"]})
        self.assertEqual(r_ack.status_code, 200)
        self.assertTrue(r_ack.json()["acknowledged"])

    # ---- R07: Strict bools, chunk >=2 words, pre-activation ignored, excluded-turn undo blocked ----
    def test_R07_mastery_guards_and_turn_excluded_undo_blocked(self) -> None:
        self._enable_mock_keys()
        # "false" string must NOT evaluate truthy, and single-word "I" must NOT qualify a chunk
        bad_reuse_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "judgments": [
                    {
                        "expression_id": "ex1",
                        "turn_id": "t1",
                        "pattern_used": "false",
                        "fits_context": True,
                        "span": "spend time waiting",
                        "reason_zh": "string false should be rejected",
                    },
                    {
                        "expression_id": "ex2",
                        "turn_id": "t1",
                        "pattern_used": True,
                        "fits_context": True,
                        "span": "I",
                        "reason_zh": "single word span should be rejected for chunk",
                    },
                ]
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bad_reuse_llm):
            res = coach.judge_expression_reuse(
                turns=[{"id": "t1", "role": "learner", "revision": 1, "raw": "I spend time waiting."}],
                candidate_expressions=[
                    {"id": "ex1", "pattern": "spend time doing", "meaning_zh": "花时间", "kind": "chunk"},
                    {"id": "ex2", "pattern": "it depends on ...", "meaning_zh": "看情况", "kind": "chunk"},
                ],
                settings={"gemini_api_key": "k"},
            )
        self.assertTrue(res["ok"])
        self.assertEqual(res["data"]["judgments"], [])

        # Pre-activation use ignored + turn_excluded cannot be undone via dismiss(undo=True)
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Commute text.", "title": "R07"}).json()
        q_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "Tell me more?", "purpose": "opening", "opportunity_candidates": []})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": None}).json()
        q1_id = u["snapshot"]["chat"]["turns"][0]["id"]
        t1 = self.client.post(f"/api/topics/{u['id']}/turns", json={"question_id": q1_id, "text": "I spend hours reading."}).json()["turn"]

        conn = storage.get_conn()
        try:
            expr = topics_db.upsert_expression_in_conn(conn, "spend hours doing", "花几小时做", kind="chunk", state="active")
            conn.execute("UPDATE expression_bank SET activated_at='2026-12-10T00:00:00Z' WHERE id=?", (expr["id"],))
            # Pre-activation event on Dec 05 -> MUST be ignored!
            topics_db.record_expression_event_in_conn(
                conn, expr["id"], u["id"], "use", f"{u['id']}/pre_act",
                {"mode": "voice", "span": "spend hours reading", "quote": "I spend hours reading.", "fits_context": True, "pattern_used": True, "topic_key": "other"},
                local_day="2026-12-05", turn_id="t_old", verdict="independent", occurred_at="2026-12-05T10:00:00Z",
            )
            self.assertEqual(scheduler.recompute_expression_state_in_conn(conn, expr["id"])["evidence_summary"]["independent_days"], 0)

            # Valid post-activation event tied to t1
            ev_t1 = topics_db.record_expression_event_in_conn(
                conn, expr["id"], u["id"], "use", f"{u['id']}/t1_use",
                {"mode": "voice", "span": "spend hours reading", "quote": "I spend hours reading.", "fits_context": True, "pattern_used": True, "topic_key": "other"},
                local_day="2026-12-12", turn_id=t1["id"], verdict="independent", occurred_at="2026-12-12T10:00:00Z",
            )
            conn.commit()
        finally:
            conn.close()

        # Edit turn t1 -> invalidates ev_t1 with invalidation_reason='turn_excluded'
        self.client.patch(f"/api/topics/{u['id']}/turns/{t1['id']}", json={"edited": "I never read.", "reason": "changed"})
        r_undo = self.client.post(f"/api/expressions/{expr['id']}/events/{ev_t1['event_id']}/dismiss", json={"undo": True})
        self.assertEqual(r_undo.status_code, 409)
        self.assertEqual(r_undo.json()["detail"]["code"], "CANNOT_UNDO_EXCLUDED_TURN")

    # ---- R08: 95-word snippet stays snippet; adapted reading rejects p999 and fabricated 99% ----
    def test_R08_snippet_access_and_adapted_reading_validation(self) -> None:
        win = article_search.compute_time_window("last_7d", "Asia/Shanghai", now_utc=datetime(2026, 12, 23, 4, 0, tzinfo=timezone.utc))
        long_snippet = " ".join(["word"] * 95)
        items = article_search.filter_and_dedupe_candidates(
            [{"url": "https://news.example/s1", "title": "AI Coding Report", "published_on": "2026-12-23", "content": long_snippet, "body_fetched": False}],
            window=win,
        )
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["access"], "snippet")  # NEVER promoted to full without real body fetch!

        source_text = (
            "In 2025, researchers observed sixteen developers completing routine tasks.\n\n"
            "Participants expected a twenty percent speedup on familiar codebases."
        )
        # Case 1: fabricated evidence_id p999
        bad_id_resp = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_en": "AI Study",
                "title_zh": "标题",
                "topic_key": "ai_coding",
                "paragraphs": [{"text": "In 2025, researchers observed sixteen experienced developers completing routine tasks on familiar open source codebases and carefully measured how long each task actually took from start to finish.", "evidence_ids": ["p999"]}],
                "discussion": "What do you think?",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bad_id_resp):
            r_bad_id = coach.generate_adapted_reading(source_text, "AI", "B1+", "compare", {"gemini_api_key": "k"})
        self.assertFalse(r_bad_id["ok"])

        # Case 2: fabricated percentage 99% not in source_text
        bad_num_resp = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_en": "AI Study",
                "title_zh": "标题",
                "topic_key": "ai_coding",
                "paragraphs": [{"text": "In 2025, researchers observed sixteen experienced developers completing routine tasks on familiar open source codebases and claimed participants got 99% faster overall compared with their baseline speed.", "evidence_ids": ["p1"]}],
                "discussion": "What do you think?",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bad_num_resp):
            r_bad_num = coach.generate_adapted_reading(source_text, "AI", "B1+", "compare", {"gemini_api_key": "k"})
        self.assertFalse(r_bad_num["ok"])

    # ---- R09: Concurrent create & concurrent drill deduplication ----
    def test_R09_concurrent_create_and_concurrent_drill_dedup(self) -> None:
        self._enable_mock_keys()
        barrier = threading.Barrier(2)
        create_res: list[tuple[int, dict]] = []

        def _create_worker() -> None:
            barrier.wait()
            r = self.client.post(
                "/api/topics",
                json={"kind": "paste", "input": "Concurrent creation test text.", "title": "Conc"},
                headers={"Idempotency-Key": "r09-conc-create"},
            )
            create_res.append((r.status_code, r.json()))

        t1 = threading.Thread(target=_create_worker)
        t2 = threading.Thread(target=_create_worker)
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        ok_ids = {b["id"] for c, b in create_res if c == 201}
        self.assertEqual(len(ok_ids), 1)
        uid = next(iter(ok_ids))

        # Inject review card & run concurrent drills
        conn = storage.get_conn()
        try:
            row = topics_db.get_unit_in_conn(conn, uid)
            snap = row["snapshot"]
            snap["review"] = {
                "chat_version": 1,
                "cards": [{
                    "id": "k1", "turn_id": "t1", "turn_revision": 1, "quote": "q",
                    "category": "grammar", "intent_zh": "测", "minimal": "Concurrent drill sentence test.",
                    "natural": "Concurrent drill natural test.", "point": "p", "tag": "t",
                }],
                "praise_turns": [],
                "focus_feedback": [],
            }
            topics_db.update_unit_in_conn(conn, uid, None, stage="review", snapshot=snap)
            conn.commit()
        finally:
            conn.close()

        wav_bytes = _make_wav_bytes(1.1)
        fake_resp = mock.MagicMock(status_code=200, content=wav_bytes)
        d_barrier = threading.Barrier(2)
        drill_res: list[tuple[int, dict]] = []

        def _drill_worker() -> None:
            d_barrier.wait()
            r = self.client.post(
                f"/api/topics/{uid}/drills",
                json={"source_id": "k1", "variant": "minimal", "voice": "en-US-AriaNeural"},
            )
            drill_res.append((r.status_code, r.json()))

        with mock.patch("backend.plugins.azure_tts.httpx.post", return_value=fake_resp), \
             mock.patch("backend.topics.service.analyze_material_reference_safe", side_effect=lambda mid: (storage.get_material(mid), "ready")):
            dt1 = threading.Thread(target=_drill_worker)
            dt2 = threading.Thread(target=_drill_worker)
            dt1.start()
            dt2.start()
            dt1.join()
            dt2.join()

        drill_ids = {b["drill_id"] for c, b in drill_res if c == 200}
        mat_ids = {b["material"]["id"] for c, b in drill_res if c == 200}
        self.assertEqual(len(drill_ids), 1)
        self.assertEqual(len(mat_ids), 1)

    # ---- F01, F07, F08, F09, F10: 8-turn cap, fake quote review, failed transfer clear=None, 8kHz WAV, 409 wav cleanup ----
    def test_F01_F07_F08_F09_F10_core_edge_cases(self) -> None:
        self._enable_mock_keys()
        # F09: 8kHz WAV rejected by _is_valid_wav16k
        wav_8k = self.root / "bad_8k.wav"
        wav_8k.write_bytes(_make_wav_bytes(1.0, sr=8000))
        self.assertFalse(azure_tts._is_valid_wav16k(wav_8k)[0])
        wav_16k = self.root / "good_16k.wav"
        wav_16k.write_bytes(_make_wav_bytes(1.0, sr=16000))
        self.assertTrue(azure_tts._is_valid_wav16k(wav_16k)[0])

        # F07: Review with ONLY fabricated quotes must NOT silently succeed as fake praise
        fake_only_review = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "cards": [{
                    "turn_id": "t1",
                    "quote": "I spend time waiting and appended fake words.",
                    "category": "grammar", "intent_zh": "x", "minimal": "y", "natural": "z", "point": "p", "tag": "t",
                }],
                "praise_turns": [],
                "focus_feedback": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=fake_only_review):
            rev_res = coach.generate_review_report(
                topic_title="Short reading",
                skill="compare",
                turns=[{"id": "t1", "role": "learner", "revision": 1, "raw": "I spend time waiting.", "edited": "I spend time waiting."}],
                focus_chunks=[],
                settings={"gemini_api_key": "k"},
            )
        self.assertFalse(rev_res["ok"])

        # F01: 8-turn hard cap + mismatched reply 409
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Short reading.", "title": "F01"}).json()
        last_turn_id = None
        first_q_id = None
        for idx in range(8):
            q_resp = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": f"Question {idx + 1}?", "purpose": "followup", "opportunity_candidates": []})}
            with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_resp):
                u = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": last_turn_id, "chat_mode": "answer"}).json()
            q_id = u["snapshot"]["chat"]["turns"][-1]["id"]
            if first_q_id is None:
                first_q_id = q_id
            t_res = self.client.post(f"/api/topics/{u['id']}/turns", json={"question_id": q_id, "text": f"Answer number {idx + 1}."})
            self.assertEqual(t_res.status_code, 200, t_res.text)
            last_turn_id = t_res.json()["turn"]["id"]

        # Re-answering an old question with different text -> 409
        r_mismatch = self.client.post(f"/api/topics/{u['id']}/turns", json={"question_id": first_q_id, "text": "Completely different text"})
        self.assertEqual(r_mismatch.status_code, 409)

        # 9th question beyond MAX_CHAT_TURNS (8) -> 409
        r_9th = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": last_turn_id})
        self.assertEqual(r_9th.status_code, 409)

        # F08: Failed transfer evaluation returns clear=None, status="unevaluated"
        tr_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"question": "How do you plan a trip?", "scenario_zh": "旅行计划", "hint_starter": "When I plan..."})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=tr_llm):
            tr = self.client.post(f"/api/topics/{u['id']}/transfers", json={}).json()
        with mock.patch("backend.plugins.llm_client.generate_text", return_value={"ok": False, "error": "timeout"}):
            ans = self.client.post(f"/api/topics/{u['id']}/transfers/{tr['transfer_id']}/answer", json={"text": "I usually make a checklist first."}).json()
        self.assertIsNone(ans["attempt"]["feedback"]["clear"])
        self.assertEqual(ans["attempt"]["feedback"]["status"], "unevaluated")

        # F10: 290ms draft rejected; stale If-Match 409 cleans up uploaded wav file
        r_290 = self.client.post(
            f"/api/topics/{u['id']}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("s.wav", _make_wav_bytes(0.29), "audio/wav")},
        )
        self.assertEqual(r_290.status_code, 422)

        files_before = set(storage.AUDIO_DIR.glob("*.wav"))
        r_stale_drf = self.client.post(
            f"/api/topics/{u['id']}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("ok.wav", _make_wav_bytes(1.0), "audio/wav")},
            headers={"If-Match": '"1"'},
        )
        self.assertEqual(r_stale_drf.status_code, 409)
        self.assertEqual(set(storage.AUDIO_DIR.glob("*.wav")), files_before)

    # ---- F11, F12, F14, F18, F22: Intent combo, HTML TZ, expiry, same-day cross-topic, weekly report hygiene ----
    def test_F11_F12_F14_F18_F22_search_scheduler_and_report_fixes(self) -> None:
        self._enable_mock_keys()
        # F11: News + writing combo resolves to discover; "今天发生" -> today_event
        det = reading.detect_query_intent("根据今天真实新闻写一篇短文")
        self.assertEqual(det["resolved_mode"], "discover")
        self.assertEqual(reading.detect_query_intent("今天发生了什么大事")["time_filter"], "today_event")

        # F12: HTML ISO UTC timestamp converts to Shanghai date + future date excluded from last_7d
        fixed_now = datetime(2026, 12, 23, 4, 0, tzinfo=timezone.utc)
        win_7d = article_search.compute_time_window("last_7d", "Asia/Shanghai", now_utc=fixed_now)
        filtered = article_search.filter_and_dedupe_candidates(
            [
                {"url": "https://a.org/tz", "title": "UTC Midnight Shift Story", "published_on": "2026-12-22T17:00:00Z", "content": "text"},
                {"url": "https://b.org/future", "title": "Future Dated Story", "published_on": "2026-12-25", "content": "text"},
            ],
            window=win_7d,
        )
        self.assertEqual(len(filtered), 1)
        self.assertEqual(filtered[0]["published_on"], "2026-12-23")

        # F14: Expired candidate_id rejected; snippet-only source rejects view_original
        conn = storage.get_conn()
        try:
            topics_db.save_discovery_candidates(
                conn, "qh_old", "2026-12-20",
                [{"candidate_id": "cand_expired", "url": "https://example.org/old", "title": "Old", "access": "full", "expires_day": "2026-12-20"}],
            )
            conn.commit()
        finally:
            conn.close()
        r_exp = self.client.post("/api/topics", json={"kind": "search", "candidate_id": "cand_expired"})
        self.assertEqual(r_exp.status_code, 410)
        self.assertEqual(r_exp.json()["detail"]["code"], "CANDIDATE_EXPIRED")

        u_snip = self.client.post("/api/topics", json={"kind": "paste", "input": "Snippet text.", "title": "Snip"}).json()
        conn = storage.get_conn()
        try:
            row = topics_db.get_unit_in_conn(conn, u_snip["id"])
            snap = row["snapshot"]
            snap["source"]["access"] = "snippet"
            topics_db.update_unit_in_conn(conn, u_snip["id"], None, snapshot=snap)
            conn.commit()
        finally:
            conn.close()
        r_vo = self.client.post(f"/api/topics/{u_snip['id']}/prepare", json={"view_original": True})
        self.assertEqual(r_vo.status_code, 422)

        # F18: Same-day cross-topic use (coding + travel on Dec 02) satisfies cross_topic_met while counting as 1 day
        conn = storage.get_conn()
        try:
            for uid, tk in [("u18_0", "coding"), ("u18_1", "coding"), ("u18_2", "travel")]:
                topics_db.create_unit_in_conn(conn, uid, uid, tk, "compare", "done", {"schema_version": 1})
            ex = topics_db.upsert_expression_in_conn(conn, "end up doing", "最终变成", kind="chunk", state="active")
            conn.execute("UPDATE expression_bank SET activated_at='2026-12-01T00:00:00Z' WHERE id=?", (ex["id"],))
            topics_db.record_expression_event_in_conn(
                conn, ex["id"], "u18_0", "source", "u18_0/src",
                {"initial_topic_key": "coding", "initial_day": "2026-12-01", "activated": True},
                local_day="2026-12-01", occurred_at="2026-12-01T09:00:00Z",
            )
            topics_db.record_expression_event_in_conn(
                conn, ex["id"], "u18_1", "use", "u18_1/u",
                {"mode": "voice", "span": "end up coding", "quote": "I end up coding late", "fits_context": True, "pattern_used": True, "topic_key": "coding"},
                local_day="2026-12-02", turn_id="t1", verdict="independent", occurred_at="2026-12-02T09:00:00Z",
            )
            topics_db.record_expression_event_in_conn(
                conn, ex["id"], "u18_2", "use", "u18_2/u",
                {"mode": "voice", "span": "end up walking", "quote": "We end up walking back", "fits_context": True, "pattern_used": True, "topic_key": "travel"},
                local_day="2026-12-02", turn_id="t2", verdict="independent", occurred_at="2026-12-02T11:00:00Z",
            )
            rec = scheduler.recompute_expression_state_in_conn(conn, ex["id"])
            self.assertEqual(rec["evidence_summary"]["independent_days"], 1)
            self.assertTrue(rec["evidence_summary"]["cross_topic_met"])

            # F22: Archived unit still counted in weekly report; stale review & naturalness cards excluded from recurring grammar
            snap_arch = {
                "schema_version": 1,
                "review": {
                    "chat_version": 1,
                    "stale": False,
                    "created_at": "2026-12-22T10:00:00+08:00",
                    "cards": [
                        {"id": "c1", "category": "grammar", "tag": "verb_pattern", "point": "spend time doing"},
                        {"id": "c2", "category": "naturalness", "tag": "word_choice", "point": "nat only"},
                    ],
                },
            }
            topics_db.create_unit_in_conn(conn, "u_arch", "Archived Unit", "arch", "compare", "done", snap_arch)
            conn.execute("UPDATE topic_units SET created_at='2026-12-22T09:00:00+08:00', archived_at='2026-12-22T12:00:00+08:00' WHERE id='u_arch'")

            snap_arch_2 = {
                "schema_version": 1,
                "review": {
                    "chat_version": 1,
                    "stale": False,
                    "created_at": "2026-12-23T10:00:00+08:00",
                    "cards": [
                        {"id": "c1b", "category": "grammar", "tag": "verb_pattern", "point": "spend time doing"},
                        {"id": "c2b", "category": "naturalness", "tag": "word_choice", "point": "nat only"},
                    ],
                },
            }
            topics_db.create_unit_in_conn(conn, "u_arch2", "Archived Unit 2", "arch2", "compare", "done", snap_arch_2)
            conn.execute("UPDATE topic_units SET created_at='2026-12-23T09:00:00+08:00', archived_at='2026-12-23T11:00:00+08:00' WHERE id='u_arch2'")

            snap_stale = {
                "schema_version": 1,
                "review": {
                    "chat_version": 1,
                    "stale": True,
                    "created_at": "2026-12-22T10:00:00+08:00",
                    "cards": [{"id": "c3", "category": "grammar", "tag": "tense_stale", "point": "stale"}],
                },
            }
            topics_db.create_unit_in_conn(conn, "u_stale", "Stale Unit", "st", "compare", "review", snap_stale)
            conn.execute("UPDATE topic_units SET created_at='2026-12-22T09:00:00+08:00' WHERE id='u_stale'")
            conn.commit()
        finally:
            conn.close()

        rep = self.client.get("/api/topics/report/weekly?end_day=2026-12-23&timezone=Asia/Shanghai").json()
        self.assertGreaterEqual(rep["counts"]["units_this_week"], 3)  # Includes archived units!
        g_tags = [g["tag"] for g in rep["recurring_patterns"]["grammar_list"]]
        self.assertIn("verb_pattern", g_tags)
        self.assertNotIn("word_choice", g_tags)
        self.assertNotIn("tense_stale", g_tags)

    # ---- V2.4 P0 + P1: Dual-track skeletons, Rehearsal Write+Blind Retell, Role-Reversal Ask, Strict Audit (>3 cards) ----
    def test_V24_P0_P1_rehearsal_role_reversal_and_strict_audit(self) -> None:
        self._enable_mock_keys()
        _write_wav_file(storage.AUDIO_DIR / "ref_costco.wav", 2.0)
        mat = storage.create_material(
            "Costco Moat Clip",
            "Costco keeps its markup capped at fourteen percent and relies on membership renewals for most of its operating profit. Many competitors try to copy low prices, but few can match its warehouse discipline.",
            "ref_costco.wav",
            2.0,
        )
        u = self.client.post("/api/topics", json={"kind": "material", "material_id": mat["id"], "skill": "ask"}).json()
        uid = u["id"]

        # Prepare reading -> dual-track telling + asking skeletons + retell_cues
        dual_chunks_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "skill": "ask",
                "discussion": "Why do you think Costco's membership model is hard to copy?",
                "retell_cues": ["14% markup cap", "membership renewals", "operating profit", "warehouse discipline"],
                "chunks": [
                    {
                        "track": "telling",
                        "pattern": "rely on ... for ...",
                        "anchor_text": "relies on membership renewals",
                        "meaning_zh": "依靠……获得……",
                        "intent_zh": "解释商业核心来源",
                        "why_zh": "高频工作与投资讲述骨架",
                        "when_zh": "解释核心驱动因素时",
                        "register_zh": "日常/职场口语",
                        "avoid_zh": "后面接名词或动名词",
                        "mode": "verbatim",
                        "source_ids": ["s1"],
                        "example": "Costco relies on membership renewals for most of its profit.",
                        "transfer_domain_zh": "职场",
                        "transfer_example": "Our team relies on automated tests for fast releases.",
                        "alternative": "depends on",
                    },
                    {
                        "track": "asking",
                        "pattern": "What makes it hard to ...?",
                        "anchor_text": "",
                        "meaning_zh": "是什么让……很难做到？",
                        "intent_zh": "追问竞争壁垒或困难原因",
                        "why_zh": "避免中式直译 Why is it hard",
                        "when_zh": "向别人追问核心难点时",
                        "register_zh": "访谈/工作发问",
                        "avoid_zh": "不要说 How makes it hard",
                        "mode": "generated",
                        "source_ids": ["s2"],
                        "example": "What makes it hard for competitors to match Costco's model?",
                        "transfer_domain_zh": "投资",
                        "transfer_example": "What makes it hard to scale this hardware product?",
                        "alternative": "Why can't competitors easily copy it?",
                    },
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=dual_chunks_llm):
            prep = self.client.post(f"/api/topics/{uid}/prepare", json={"level": "B1+"}).json()
        self.assertEqual([c["track"] for c in prep["snapshot"]["chunks"]], ["telling", "asking"])
        self.assertEqual(len(prep["snapshot"]["retell_cues"]), 4)

        # Step 2A: Rehearsal controlled short-writing prompts + strict red-pen audit
        prompts_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "prompts": [
                    {"id": "p1", "task_type": "telling", "situation_en": "Explain in one sentence where Costco gets most of its profit.", "intent_zh": "说清利润核心来源", "suggested_skeleton": "rely on ... for ...", "target_weakness_id": ""},
                    {"id": "p2", "task_type": "telling", "situation_en": "Contrast Costco with regular supermarkets.", "intent_zh": "对比普通超市", "suggested_skeleton": "", "target_weakness_id": ""},
                    {"id": "p3", "task_type": "asking", "situation_en": "Ask an analyst what makes this model hard to copy.", "intent_zh": "向分析师追问壁垒原因", "suggested_skeleton": "What makes it hard to ...?", "target_weakness_id": ""},
                ]
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=prompts_llm):
            u_pr = self.client.post(
                f"/api/topics/{uid}/rehearsal/prompts",
                json={},
                headers={"If-Match": f'"{prep["revision"]}"'},
            ).json()
        self.assertEqual(len(u_pr["snapshot"]["rehearsal"]["prompts"]), 3)
        pset_id = u_pr["snapshot"]["rehearsal"]["prompt_set_id"]

        write_audit_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "summary_zh": "主要问题：问看法误用 How，且漏用不定冠词。",
                "items": [
                    {
                        "prompt_id": "p3",
                        "passed": False,
                        "error_tags": ["question_form", "article"],
                        "issues_zh": ["问看法不应说 How do you think", "big moat 前缺少冠词 a"],
                        "concise_spoken": "What do you think gives Costco a big moat?",
                    }
                ],
                "detected_weaknesses": [
                    {
                        "category": "question_form",
                        "pattern_key": "how_vs_what_think",
                        "label_zh": "问看法误用 How（应用 What do you think）",
                        "quote": "How do you think Costco has big moat?",
                        "fix": "What do you think gives Costco a big moat?",
                    }
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=write_audit_llm):
            u_wr = self.client.post(
                f"/api/topics/{uid}/rehearsal/write",
                json={
                    "prompt_set_id": pset_id,
                    "answers": [{"prompt_id": "p3", "answer": "How do you think Costco has big moat?"}],
                },
                headers={"If-Match": f'"{u_pr["revision"]}"'},
            ).json()
        self.assertEqual(len(u_wr["snapshot"]["rehearsal"]["write_audit"]["items"]), 1)

        # Verify weakness persisted with canonical normalized key in /api/weaknesses
        wk_list = self.client.get("/api/weaknesses").json()
        self.assertEqual(wk_list["counts"]["active"], 1)
        wk_id = wk_list["items"][0]["id"]
        self.assertEqual(wk_list["items"][0]["pattern_key"], "question_form:opinion_wh")

        # Step 2B (NEGATIVE TEST per V2.4-REVIEW §6.4):
        # Real If-Match upload -> transcribe -> retell submit with a NON-QUESTION statement on the SAME DAY
        # MUST yield 0 clean_streak_days (never falsely credit question_form on a statement or same day!)
        retell_wav = _make_wav_bytes(1.5)
        drf = self.client.post(
            f"/api/topics/{uid}/drafts",
            data={"purpose": "retell"},
            files={"audio": ("retell.wav", retell_wav, "audio/wav")},
            headers={"If-Match": f'"{u_wr["revision"]}"'},
        ).json()
        self.assertIn("unit", drf)
        self.assertEqual(drf["revision"], u_wr["revision"] + 1)

        with mock.patch(
            "backend.plugins.groq_asr.transcribe_conversation_audio",
            return_value={
                "ok": True,
                "raw": "Costco caps its markup at 14 percent and relies on membership renewals.",
                "uncertain_spans": [],
                "has_chinese": False,
                "status": "ok",
            },
        ):
            asr = self.client.post(f"/api/topics/{uid}/drafts/{drf['draft_id']}/transcribe", json={}).json()
        self.assertIn("unit", asr)
        self.assertEqual(asr["revision"], drf["revision"] + 1)

        retell_audit_neg_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "verdict_zh": "核心点覆盖完整，句式清晰。",
                "covered_cues": ["14% markup cap", "membership renewals"],
                "missed_cues": ["warehouse discipline"],
                "contradicted_facts": [],
                "sentence_audits": [],
                "detected_weaknesses": [],
                "clean_pass_evidence": [
                    {
                        "weakness_id": wk_id,
                        "span": "Costco caps its markup at 14 percent",
                        "reason_zh": "Statement should NOT pass question_form!",
                    }
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=retell_audit_neg_llm):
            r_rt = self.client.post(
                f"/api/topics/{uid}/rehearsal/retell",
                json={
                    "draft_id": drf["draft_id"],
                    "edited": "Costco caps its markup at 14 percent and relies on membership renewals.",
                    "attempt_no": 1,
                    "used_cues": True,
                },
                headers={"If-Match": f'"{asr["revision"]}"'},
            )
        self.assertEqual(r_rt.status_code, 200, r_rt.text)
        u_rt = r_rt.json()
        self.assertEqual(u_rt["snapshot"]["rehearsal"]["retell_audit"]["passed_weaknesses"], [])
        self.assertEqual(self.client.get("/api/weaknesses").json()["items"][0]["clean_streak_days"], 0)

        # POSITIVE TEST: On a subsequent due day (backdate error to yesterday), an unedited voice QUESTION
        # with verbatim clean_pass_evidence DOES earn clean_streak_days == 1!
        conn = storage.get_conn()
        try:
            conn.execute("UPDATE weakness_events SET local_day='2026-12-01', occurred_at='2026-12-01T08:00:00Z' WHERE weakness_id=?", (wk_id,))
            scheduler.recompute_weakness_state_in_conn(conn, wk_id, now_utc=datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc))
            conn.commit()
        finally:
            conn.close()

        drf2 = self.client.post(
            f"/api/topics/{uid}/drafts",
            data={"purpose": "retell"},
            files={"audio": ("retell2.wav", _make_wav_bytes(1.4), "audio/wav")},
            headers={"If-Match": f'"{u_rt["revision"]}"'},
        ).json()
        q_retell_text = "Costco relies on renewals, and what do you think makes its warehouse discipline hard to copy?"
        with mock.patch(
            "backend.plugins.groq_asr.transcribe_conversation_audio",
            return_value={"ok": True, "raw": q_retell_text, "uncertain_spans": [], "has_chinese": False, "status": "ok"},
        ):
            asr2 = self.client.post(f"/api/topics/{uid}/drafts/{drf2['draft_id']}/transcribe", json={}).json()
        retell_audit_pos_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "verdict_zh": "第 2 遍 40s 压缩盲讲流畅且准确发问。",
                "covered_cues": ["membership renewals", "warehouse discipline"],
                "missed_cues": [],
                "contradicted_facts": [],
                "sentence_audits": [],
                "detected_weaknesses": [],
                "clean_pass_evidence": [
                    {
                        "weakness_id": wk_id,
                        "span": "what do you think makes its warehouse discipline hard to copy?",
                        "reason_zh": "正确使用 What do you think 发问",
                    }
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=retell_audit_pos_llm):
            u_rt2 = self.client.post(
                f"/api/topics/{uid}/rehearsal/retell",
                json={"draft_id": drf2["draft_id"], "attempt_no": 2, "used_cues": False},
                headers={"If-Match": f'"{asr2["revision"]}"'},
            ).json()
        self.assertEqual(len(u_rt2["snapshot"]["rehearsal"]["retell_attempts"]), 2)
        self.assertEqual(len(u_rt2["snapshot"]["rehearsal"]["retell_audit"]["passed_weaknesses"]), 1)
        self.assertEqual(u_rt2["snapshot"]["rehearsal"]["retell_audit"]["passed_weaknesses"][0]["clean_streak_days"], 1)

        # Step 3: Role-Reversal Q&A (chat_mode='ask') + 4 learner turns (with 2 sentences in turn #1!)
        # + closing_reply=True so final ask turn gets answered!
        last_tid = None
        learner_tids = []
        sentences_4 = [
            "How do you think Costco keeps price low? Does membership cover all cost?",
            "Why people pay fee every year?",
            "What is name of this business strategy?",
            "Can other store copy it in short time?",
        ]
        for idx, s_txt in enumerate(sentences_4):
            q_llm = {
                "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
                "text": json.dumps({
                    "reply": f"Short interviewee response #{idx + 1}.",
                    "ask_mission_zh": f"追问第 {idx + 1} 个商业细节。",
                    "ask_mission_type": "probe_detail",
                    "purpose": "role_reversal_reply",
                    "opportunity_candidates": [],
                }),
            }
            with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
                u_q = self.client.post(
                    f"/api/topics/{uid}/questions",
                    json={"after_turn_id": last_tid, "chat_mode": "ask"},
                ).json()
            c_turn = u_q["snapshot"]["chat"]["turns"][-1]
            self.assertEqual(c_turn["turn_mode"], "ask")
            self.assertTrue(c_turn["ask_mission_zh"])

            t_res = self.client.post(
                f"/api/topics/{uid}/turns",
                json={"question_id": c_turn["id"], "text": s_txt},
            ).json()
            self.assertEqual(t_res["turn"]["turn_mode"], "ask")
            last_tid = t_res["turn"]["id"]
            learner_tids.append(last_tid)

        # Closing reply on the final ask turn (must succeed with no '?' and mark is_closing_reply=True)
        closing_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "reply": "Most rivals cannot copy it quickly because building warehouse scale and member trust takes years.",
                "purpose": "closing_reply",
                "opportunity_candidates": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=closing_llm):
            u_close = self.client.post(
                f"/api/topics/{uid}/questions",
                json={"after_turn_id": last_tid, "chat_mode": "ask", "closing_reply": True},
            ).json()
        self.assertTrue(u_close["snapshot"]["chat"]["turns"][-1]["is_closing_reply"])

        # Strict Audit: turn #1 has TWO sentences -> MUST produce TWO separate cards (total 5 cards across 4 turns!)
        strict_review_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "cards": [
                    {
                        "sentence_id": f"{learner_tids[0]}_s1",
                        "turn_id": learner_tids[0],
                        "quote": "How do you think Costco keeps price low?",
                        "category": "grammar",
                        "error_tags": ["question_form", "article"],
                        "error_details_zh": ["问看法误用 How"],
                        "intent_zh": "问低价原因",
                        "concise_spoken": "How does Costco keep prices so low?",
                        "minimal": "Different minimal should be unified to concise_spoken",
                        "natural": "Different natural",
                        "point": "直接问方式用 How does。",
                        "tag": "question_form",
                    },
                    {
                        "sentence_id": f"{learner_tids[0]}_s2",
                        "turn_id": learner_tids[0],
                        "quote": "Does membership cover all cost?",
                        "category": "grammar",
                        "error_tags": ["tense_number"],
                        "error_details_zh": ["all 后可数名词用复数 costs"],
                        "intent_zh": "问会员费覆盖成本",
                        "concise_spoken": "Does the membership fee cover all the costs?",
                        "minimal": "Does the membership fee cover all the costs?",
                        "natural": "Does the membership fee cover all the costs?",
                        "point": "all + 复数名词。",
                        "tag": "tense_number",
                    },
                    {
                        "sentence_id": f"{learner_tids[1]}_s1",
                        "turn_id": learner_tids[1],
                        "quote": sentences_4[1],
                        "category": "grammar",
                        "error_tags": ["question_form"],
                        "error_details_zh": ["缺助动词 do"],
                        "intent_zh": "问年费动机",
                        "concise_spoken": "Why do people pay the fee every year?",
                        "minimal": "Why do people pay the fee every year?",
                        "natural": "Why do people pay the fee every year?",
                        "point": "一般现在时疑问句加 do。",
                        "tag": "question_form",
                    },
                    {
                        "sentence_id": f"{learner_tids[2]}_s1",
                        "turn_id": learner_tids[2],
                        "quote": sentences_4[2],
                        "category": "grammar",
                        "error_tags": ["article"],
                        "error_details_zh": ["特指名称前加 the"],
                        "intent_zh": "确认策略名称",
                        "concise_spoken": "What's the name of this business strategy?",
                        "minimal": "What's the name of this business strategy?",
                        "natural": "What's the name of this business strategy?",
                        "point": "the name of。",
                        "tag": "article",
                    },
                    {
                        "sentence_id": f"{learner_tids[3]}_s1",
                        "turn_id": learner_tids[3],
                        "quote": sentences_4[3],
                        "category": "grammar",
                        "error_tags": ["tense_number"],
                        "error_details_zh": ["other 后用复数 stores"],
                        "intent_zh": "问竞争者模仿",
                        "concise_spoken": "Can other stores copy it quickly?",
                        "minimal": "Can other stores copy it quickly?",
                        "natural": "Can other stores copy it quickly?",
                        "point": "other + 复数名词。",
                        "tag": "tense_number",
                    },
                ],
                "praise_turns": [],
                "focus_feedback": [],
                "detected_weaknesses": [],
                "clean_pass_evidence": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=strict_review_llm):
            rev = self.client.post(f"/api/topics/{uid}/review", json={"strict_audit": True}).json()
        # Strict audit MUST return all 5 sentence cards (2 from turn #1!) and unify minimal == concise_spoken!
        cards = rev["snapshot"]["review"]["cards"]
        self.assertEqual(len(cards), 5)
        self.assertEqual(cards[0]["minimal"], "How does Costco keep prices so low?")
        self.assertEqual(cards[0]["concise_spoken"], "How does Costco keep prices so low?")
        self.assertEqual(rev["snapshot"]["review"]["audit_coverage"]["total_sentences"], 5)
        self.assertEqual(rev["snapshot"]["review"]["audit_coverage"]["missed_sentences"], 0)
        self.assertTrue(rev["snapshot"]["review"]["strict_audit"])
        self.assertEqual(cards[0]["turn_mode"], "ask")
        self.assertIn("question_form", cards[0]["error_tags"])

    # ---- V2.4 P2: Weakness queue relative D+1/D+3/D+7 cadence, same-day guard, canonical aliases & CRUD ----
    def test_V24_P2_weakness_scheduler_stabilization_and_crud(self) -> None:
        conn = storage.get_conn()
        try:
            # Canonical alias normalization: all variants collapse into ONE pattern key!
            for raw_k in ("missing_a", "missing_indefinite_article", "omit_a_an", "article:missing_a", "missing-a"):
                self.assertEqual(
                    topics_db.normalize_weakness_key("article", raw_k),
                    "article:missing_indefinite_singular",
                )

            d1 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            wk = scheduler.record_weakness_error_in_conn(
                conn,
                unit_id="u_w1",
                category="article",
                pattern_key="missing_indefinite_article",
                label_zh="单数可数名词漏用 a/an",
                quote="I bought new laptop.",
                fix="I bought a new laptop.",
                local_day="2026-12-01",
                evidence_suffix="e1",
                now_utc=d1,
            )
            wid = wk["id"]
            self.assertEqual(wk["state"], "active")
            self.assertEqual(wk["clean_streak_days"], 0)
            self.assertEqual(wk["occurrences"], 1)
            self.assertTrue(str(wk["next_due_at"]).startswith("2026-12-02"))  # D+1 relative to error!

            # Duplicate evidence_suffix MUST NOT double-count occurrences!
            wk_dup = scheduler.record_weakness_error_in_conn(
                conn,
                unit_id="u_w1",
                category="article",
                pattern_key="omit_a_an",
                label_zh="单数可数名词漏用 a/an",
                quote="I bought new laptop.",
                fix="I bought a new laptop.",
                local_day="2026-12-01",
                evidence_suffix="e1",
                now_utc=d1,
            )
            self.assertEqual(wk_dup["id"], wid)
            self.assertEqual(wk_dup["occurrences"], 1)

            # Same-day clean pass MUST NOT advance clean_streak_days!
            wk_same = scheduler.record_weakness_clean_pass_in_conn(
                conn, weakness_id=wid, unit_id="u_w1", local_day="2026-12-01",
                evidence_suffix="p_same", now_utc=datetime(2026, 12, 1, 18, 0, tzinfo=timezone.utc),
            )
            self.assertEqual(wk_same["clean_streak_days"], 0)

            # Day 2 (D+1) clean pass -> 1/3, next_due_at = D+3 (2026-12-04)!
            wk = scheduler.record_weakness_clean_pass_in_conn(
                conn, weakness_id=wid, unit_id="u_w2", local_day="2026-12-02",
                evidence_suffix="p1", now_utc=datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc),
            )
            self.assertEqual(wk["clean_streak_days"], 1)
            self.assertEqual(wk["state"], "active")
            self.assertTrue(str(wk["next_due_at"]).startswith("2026-12-04"))

            # Day 4 (D+3) clean pass -> 2/3, next_due_at = D+7 (2026-12-08)!
            wk = scheduler.record_weakness_clean_pass_in_conn(
                conn, weakness_id=wid, unit_id="u_w3", local_day="2026-12-04",
                evidence_suffix="p2", now_utc=datetime(2026, 12, 4, 10, 0, tzinfo=timezone.utc),
            )
            self.assertEqual(wk["clean_streak_days"], 2)
            self.assertTrue(str(wk["next_due_at"]).startswith("2026-12-08"))

            # Day 5 regression error -> resets streak to 0, next_due_at = D+1 (2026-12-06)!
            wk = scheduler.record_weakness_error_in_conn(
                conn, unit_id="u_w4", category="article", pattern_key="missing_indefinite_article",
                label_zh="单数可数名词漏用 a/an", quote="He is good manager.", fix="He is a good manager.",
                local_day="2026-12-05", evidence_suffix="e2", now_utc=datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc),
            )
            self.assertEqual(wk["clean_streak_days"], 0)
            self.assertEqual(wk["occurrences"], 2)
            self.assertTrue(str(wk["next_due_at"]).startswith("2026-12-06"))

            # 3 subsequent clean days -> stabilizes at 3/3!
            for idx, day_num in enumerate([6, 8, 12], start=1):
                wk = scheduler.record_weakness_clean_pass_in_conn(
                    conn, weakness_id=wid, unit_id=f"u_w_{day_num}", local_day=f"2026-12-{day_num:02d}",
                    evidence_suffix=f"p_after_{idx}", now_utc=datetime(2026, 12, day_num, 10, 0, tzinfo=timezone.utc),
                )
            self.assertEqual(wk["clean_streak_days"], 3)
            self.assertEqual(wk["state"], "stabilized")
            self.assertIsNone(wk["next_due_at"])
            conn.commit()
        finally:
            conn.close()

        # Verify CRUD API & Weekly Report summary
        rep = self.client.get("/api/topics/report/weekly?end_day=2026-12-12&timezone=Asia/Shanghai").json()
        self.assertEqual(rep["weakness_summary"]["stabilized_count"], 1)

        r_pause = self.client.patch(f"/api/weaknesses/{wid}", json={"state": "paused"})
        self.assertEqual(r_pause.status_code, 200)
        self.assertEqual(r_pause.json()["state"], "paused")

        r_resume = self.client.patch(f"/api/weaknesses/{wid}", json={"state": "active"})
        self.assertEqual(r_resume.status_code, 200)
        self.assertEqual(r_resume.json()["state"], "active")

        r_reset = self.client.patch(f"/api/weaknesses/{wid}", json={"state": "active", "reset_streak": True})
        self.assertEqual(r_reset.status_code, 200)
        self.assertEqual(r_reset.json()["clean_streak_days"], 0)

        r_del = self.client.delete(f"/api/weaknesses/{wid}")
        self.assertEqual(r_del.status_code, 200)
        self.assertEqual(self.client.get("/api/weaknesses").json()["items"], [])

    # ---- V2.4-REVIEW §6: P0-1 stale 409, P0-3 consent revocation & view_original, P0-4 delete purge & audio clear ----
    def test_V24R_P0_consent_revocation_view_original_and_delete_purge(self) -> None:
        self._enable_mock_keys()
        # 1. P0-3: Revoking consent via PUT /api/settings immediately clears scopes & blocks LLM/search/ASR/TTS!
        r_save = self.client.put("/api/settings", json={"values": {"external_consent_ack": "0"}})
        self.assertEqual(r_save.status_code, 200)
        c_state = self.client.get("/api/topics/consent").json()
        self.assertFalse(c_state["acknowledged"])
        self.assertEqual(c_state["scopes"], [])

        # Incremental consent grant: granting ONLY 'llm' MUST NOT auto-grant 'search' or 'asr'!
        self.client.patch("/api/topics/consent", json={"scopes": ["llm"]})
        c_inc = self.client.get("/api/topics/consent").json()
        self.assertEqual(c_inc["scopes"], ["llm"])

        # Revoke again -> test view_original=True does ZERO LLM calls!
        self.client.patch("/api/topics/consent", json={"revoke": True})
        u_orig = self.client.post("/api/topics", json={"kind": "paste", "input": "Original English paragraph for offline read.", "title": "Orig"}).json()
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_vo = self.client.post(f"/api/topics/{u_orig['id']}/prepare", json={"view_original": True})
            self.assertEqual(r_vo.status_code, 200)
            self.assertEqual(m_llm.call_count, 0)

        # 2. P0-4: Deleting a unit purges its weakness_events & orphan patterns, keeps shared pattern intact!
        self.client.patch("/api/topics/consent", json={"scopes": ["llm", "asr", "tts", "search"]})
        u1 = self.client.post("/api/topics", json={"kind": "paste", "input": "Work standup discussion.", "title": "U1"}).json()
        u2 = self.client.post("/api/topics", json={"kind": "paste", "input": "Travel budget planning.", "title": "U2"}).json()
        conn = storage.get_conn()
        try:
            # Pattern A belongs ONLY to u1 (should be deleted when u1 is deleted)
            wk_orphan = scheduler.record_weakness_error_in_conn(
                conn, unit_id=u1["id"], category="prep", pattern_key="depend_on",
                label_zh="depend 漏用介词 on", quote="It depends the weather.", fix="It depends on the weather.",
                local_day="2026-12-10", evidence_suffix="orph1",
            )
            # Pattern B belongs to BOTH u1 and u2 (should survive with u2's example after u1 is deleted!)
            wk_shared = scheduler.record_weakness_error_in_conn(
                conn, unit_id=u1["id"], category="article", pattern_key="missing_a",
                label_zh="单数可数名词漏用 a/an", quote="I wrote secret quote in U1.", fix="I wrote a secret quote in U1.",
                local_day="2026-12-10", evidence_suffix="sh1",
            )
            scheduler.record_weakness_error_in_conn(
                conn, unit_id=u2["id"], category="article", pattern_key="missing_a",
                label_zh="单数可数名词漏用 a/an", quote="I booked cheap hotel in U2.", fix="I booked a cheap hotel in U2.",
                local_day="2026-12-11", evidence_suffix="sh2",
            )
            conn.commit()
        finally:
            conn.close()

        # Also test clearTopicAudio clears rehearsal.retell_audit.audio_url!
        drf = self.client.post(
            f"/api/topics/{u2['id']}/drafts",
            data={"purpose": "retell"},
            files={"audio": ("r.wav", _make_wav_bytes(1.1), "audio/wav")},
        ).json()
        with mock.patch(
            "backend.plugins.llm_client.generate_text",
            return_value={
                "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
                "text": json.dumps({
                    "verdict_zh": "好", "covered_cues": [], "missed_cues": [],
                    "contradicted_facts": [], "sentence_audits": [], "detected_weaknesses": [], "clean_pass_evidence": [],
                }),
            },
        ):
            u2_rt = self.client.post(
                f"/api/topics/{u2['id']}/rehearsal/retell",
                json={"draft_id": drf["draft_id"], "edited": "I planned my trip budget carefully."},
            ).json()
        self.assertTrue(u2_rt["snapshot"]["rehearsal"]["retell_audit"]["audio_url"])
        pre_clr = self.client.delete(f"/api/topics/{u2['id']}/audio?preview=true").json()
        self.client.delete(f"/api/topics/{u2['id']}/audio?preview=false&confirm_revision={pre_clr['impact']['revision']}")
        u2_after_clr = self.client.get(f"/api/topics/{u2['id']}").json()
        self.assertIsNone(u2_after_clr["snapshot"]["rehearsal"]["retell_audit"]["audio_url"])

        # Delete u1 -> preview reports weakness_events_count=2; confirm deletes orphan & scrubs u1 quote from shared!
        pre_del = self.client.delete(f"/api/topics/{u1['id']}?preview=true").json()
        self.assertEqual(pre_del["impact"]["weakness_events_count"], 2)
        self.client.delete(f"/api/topics/{u1['id']}?preview=false&confirm_revision={pre_del['impact']['revision']}")

        wks_after = self.client.get("/api/weaknesses").json()["items"]
        self.assertEqual(len(wks_after), 1)
        self.assertEqual(wks_after[0]["id"], wk_shared["id"])
        self.assertEqual(wks_after[0]["occurrences"], 1)
        self.assertNotIn("secret quote in U1", wks_after[0]["example_wrong"])
        self.assertIn("cheap hotel in U2", wks_after[0]["example_wrong"])
        self.assertNotEqual(wks_after[0]["id"], wk_orphan["id"])

    # ---- V2.4-REVIEW §6: Draft isolation, prompt_set_id, transfer reveal-hint, blind-test, counts > 50 ----
    def test_V24R_P1_draft_isolation_prompt_set_transfer_hint_and_counts(self) -> None:
        self._enable_mock_keys()
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Investment risk and return tradeoffs.", "title": "Inv"}).json()
        uid = u["id"]

        # 1. Cross-purpose draft isolation: chat draft MUST be rejected by retell with 409 DRAFT_MISMATCH!
        chat_drf = self.client.post(
            f"/api/topics/{uid}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("c.wav", _make_wav_bytes(1.0), "audio/wav")},
        ).json()
        r_cross = self.client.post(
            f"/api/topics/{uid}/rehearsal/retell",
            json={"draft_id": chat_drf["draft_id"], "edited": "Trying to reuse chat draft."},
        )
        self.assertEqual(r_cross.status_code, 409)
        self.assertEqual(r_cross.json()["detail"]["code"], "DRAFT_MISMATCH")

        # 2. Stale If-Match on retell returns 409 WITH `current` snapshot and ZERO LLM calls!
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_stale = self.client.post(
                f"/api/topics/{uid}/rehearsal/retell",
                json={"text": "Risk and return always go together."},
                headers={"If-Match": '"1"'},
            )
            self.assertEqual(r_stale.status_code, 409)
            self.assertIn("current", r_stale.json()["detail"])
            self.assertEqual(m_llm.call_count, 0)

        # 3. prompt_set_id mismatch returns 409 before LLM call; refresh prompts clears old write_audit!
        prompts_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "prompts": [
                    {"id": "p1", "task_type": "telling", "situation_en": "Explain risk versus return clearly.", "intent_zh": "讲清风险收益", "suggested_skeleton": "", "target_weakness_id": ""},
                    {"id": "p2", "task_type": "telling", "situation_en": "Describe how diversification lowers risk.", "intent_zh": "讲清分散投资", "suggested_skeleton": "", "target_weakness_id": ""},
                    {"id": "p3", "task_type": "asking", "situation_en": "Ask an investor how they hedge risk.", "intent_zh": "追问对冲方式", "suggested_skeleton": "", "target_weakness_id": ""},
                ]
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=prompts_llm):
            u_p = self.client.post(f"/api/topics/{uid}/rehearsal/prompts", json={}).json()
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_bad_pset = self.client.post(
                f"/api/topics/{uid}/rehearsal/write",
                json={"prompt_set_id": "stale_set_id", "answers": [{"prompt_id": "p1", "answer": "Risk is high."}]},
            )
            self.assertEqual(r_bad_pset.status_code, 409)
            self.assertEqual(m_llm.call_count, 0)

        # 4. Transfer reveal-hint persists server-side: client passing used_hint=False STILL records used_hint=True!
        tr_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"question": "How do you manage risk?", "scenario_zh": "风险管理", "hint_starter": "I usually diversify..."})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=tr_llm):
            tr = self.client.post(f"/api/topics/{uid}/transfers", json={}).json()
        r_rev = self.client.post(f"/api/topics/{uid}/transfers/{tr['transfer_id']}/reveal-hint", json={})
        self.assertEqual(r_rev.status_code, 200)
        self.assertTrue(r_rev.json()["transfer"]["hint_revealed"])

        eval_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"clear": True, "verdict_zh": "清楚", "evidence_span": "diversify my funds", "suggestion_zh": ""})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=eval_llm):
            ans = self.client.post(
                f"/api/topics/{uid}/transfers/{tr['transfer_id']}/answer",
                json={"text": "I usually diversify my funds across index ETFs.", "used_hint": False},
            ).json()
        self.assertTrue(ans["attempt"]["used_hint"])
        self.assertTrue(ans["transfer"]["used_hint"])

        # 5. Finishing unit blocks subsequent rehearsal writes (409 UNIT_DONE)
        u_done = self.client.post(f"/api/topics/{uid}/finish", json={"outcome": "practice"}).json()
        self.assertEqual(u_done["stage"], "done")
        r_done_wr = self.client.post(
            f"/api/topics/{uid}/rehearsal/write",
            json={"answers": [{"prompt_id": "p1", "answer": "Late write"}]},
        )
        self.assertEqual(r_done_wr.status_code, 409)

        # 6. Global counts in /api/weaknesses aggregate ALL rows even when > 50 patterns!
        conn = storage.get_conn()
        try:
            for i in range(55):
                topics_db.upsert_weakness_in_conn(
                    conn, category="collocation", pattern_key=f"custom_pattern_{i}",
                    label_zh=f"搭配 {i}", example_wrong="x", example_fix="y",
                )
            conn.commit()
        finally:
            conn.close()
        wk_all = self.client.get("/api/weaknesses").json()
        self.assertEqual(wk_all["counts"]["active"], 55)

    # ---- V2.4-REVIEW §6.3: Bad LLM outputs rejected + turn edit invalidates weakness_events + 301-char TTS ----
    def test_V24R_S4_bad_llm_outputs_invalidation_and_tts_limit(self) -> None:
        self._enable_mock_keys()
        settings = {"gemini_api_key": "k"}

        # 1. Duplicate prompt_id rejected; missing asking prompt rejected
        dup_prompts = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "prompts": [
                    {"id": "p1", "task_type": "telling", "situation_en": "Explain this concept to a colleague.", "intent_zh": "a"},
                    {"id": "p1", "task_type": "telling", "situation_en": "Describe another practical use case.", "intent_zh": "b"},
                    {"id": "p3", "task_type": "asking", "situation_en": "Ask a colleague about the tradeoff.", "intent_zh": "c"},
                ]
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=dup_prompts):
            self.assertFalse(
                coach.generate_rehearsal_prompts(
                    topic_title="T", reading_summary="text", chunks=[], due_weaknesses=[], settings=settings
                )["ok"]
            )

        no_ask_prompts = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "prompts": [
                    {"id": "p1", "task_type": "telling", "situation_en": "Explain this concept to a colleague.", "intent_zh": "a"},
                    {"id": "p2", "task_type": "telling", "situation_en": "Describe another practical use case.", "intent_zh": "b"},
                    {"id": "p3", "task_type": "telling", "situation_en": "Summarize the main tradeoff briefly.", "intent_zh": "c"},
                ]
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=no_ask_prompts):
            self.assertFalse(
                coach.generate_rehearsal_prompts(
                    topic_title="T", reading_summary="text", chunks=[], due_weaknesses=[], settings=settings
                )["ok"]
            )

        # 2. Write audit: string "false" / contradictory passed=True with error_tags / missing submitted prompt_id rejected!
        bad_write_str_bool = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "summary_zh": "s",
                "items": [{"prompt_id": "p1", "passed": "false", "error_tags": [], "issues_zh": [], "concise_spoken": "Good."}],
                "detected_weaknesses": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bad_write_str_bool):
            self.assertFalse(
                coach.audit_rehearsal_writing(
                    topic_title="T",
                    prompts_and_answers=[{"prompt_id": "p1", "answer": "Bad."}],
                    due_weaknesses=[],
                    settings=settings,
                )["ok"]
            )

        bad_write_missing = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "summary_zh": "s",
                "items": [{"prompt_id": "p1", "passed": True, "error_tags": [], "issues_zh": [], "concise_spoken": "Good."}],
                "detected_weaknesses": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bad_write_missing):
            self.assertFalse(
                coach.audit_rehearsal_writing(
                    topic_title="T",
                    prompts_and_answers=[
                        {"prompt_id": "p1", "answer": "Good."},
                        {"prompt_id": "p2", "answer": "Also submitted."},
                    ],
                    due_weaknesses=[],
                    settings=settings,
                )["ok"]
            )

        # 3. Retell audit: fabricated-only sentence_audits rejected (never silently 0 errors!)
        fake_retell = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "verdict_zh": "v",
                "covered_cues": ["cue1"],
                "missed_cues": ["cue1"],
                "sentence_audits": [
                    {"quote": "Fabricated sentence never spoken.", "error_tags": ["article"], "issues_zh": ["x"], "concise_spoken": "Fix."}
                ],
                "detected_weaknesses": [],
                "clean_pass_evidence": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=fake_retell):
            self.assertFalse(
                coach.audit_blind_retell(
                    topic_title="T",
                    retell_cues=["cue1"],
                    retell_text="I actually said something else.",
                    due_weaknesses=[],
                    settings=settings,
                )["ok"]
            )

        # 4. Ask-mode coach question: English question leak in ask_mission_zh OR non-clarify '?' hijack rejected!
        leak_ask_q = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "reply": "We cut delivery times last quarter.",
                "ask_mission_zh": "你可以问 What makes it hard to cut delivery times?",
                "ask_mission_type": "probe_reason",
                "purpose": "role_reversal_reply",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=leak_ask_q):
            self.assertFalse(
                coach.generate_coach_question(
                    topic_title="T", reading_summary="text", skill="ask", goal=4, turns=[],
                    focus_chunks=[], due_expressions=[], settings=settings, turn_mode="ask",
                )["ok"]
            )

        hijack_ask_q = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "reply": "We cut delivery times. What do you think about our team?",
                "ask_mission_zh": "追问对方是如何缩短交付时间的。",
                "ask_mission_type": "probe_reason",
                "purpose": "role_reversal_reply",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=hijack_ask_q):
            self.assertFalse(
                coach.generate_coach_question(
                    topic_title="T", reading_summary="text", skill="ask", goal=4, turns=[],
                    focus_chunks=[], due_expressions=[], settings=settings, turn_mode="ask",
                )["ok"]
            )

        # 5. Same-audit error+pass conflict rejected + turn edit invalidates weakness_events + 301-char TTS 422!
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Daily commute habits.", "title": "Commute"}).json()
        q_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "How do you commute?", "purpose": "opening", "opportunity_candidates": []})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": None, "chat_mode": "answer"}).json()
        q1_id = u["snapshot"]["chat"]["turns"][0]["id"]
        drf = self.client.post(
            f"/api/topics/{u['id']}/drafts",
            data={"purpose": "chat"},
            files={"audio": ("c1.wav", _make_wav_bytes(1.1), "audio/wav")},
        ).json()
        with mock.patch(
            "backend.plugins.groq_asr.transcribe_conversation_audio",
            return_value={"ok": True, "raw": "I take bus to office every day.", "uncertain_spans": [], "has_chinese": False, "status": "ok"},
        ):
            self.client.post(f"/api/topics/{u['id']}/drafts/{drf['draft_id']}/transcribe", json={})
        t1 = self.client.post(
            f"/api/topics/{u['id']}/turns",
            json={"question_id": q1_id, "draft_id": drf["draft_id"]},
        ).json()["turn"]

        # Create pre-existing weakness from yesterday
        conn = storage.get_conn()
        try:
            wk_art = scheduler.record_weakness_error_in_conn(
                conn, unit_id="other_u", category="article", pattern_key="missing_a",
                label_zh="单数可数名词漏用 a/an", quote="I saw dog.", fix="I saw a dog.",
                local_day="2026-12-01", evidence_suffix="pre1",
                now_utc=datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc),
            )
            conn.commit()
        finally:
            conn.close()

        # Review simultaneously detects article:missing_a error AND claims clean_pass for wk_art -> pass MUST be rejected!
        long_301 = "I usually take the bus to the office every single weekday morning " + ("very carefully " * 18)
        self.assertGreater(len(long_301), 300)
        conflict_review_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "cards": [{
                    "sentence_id": f"{t1['id']}_s1",
                    "turn_id": t1["id"],
                    "quote": "I take bus to office every day.",
                    "category": "grammar",
                    "error_tags": ["article"],
                    "error_details_zh": ["bus 前缺少冠词"],
                    "intent_zh": "坐公交上班",
                    "concise_spoken": long_301,
                    "minimal": long_301,
                    "natural": long_301,
                    "point": "加冠词",
                    "tag": "article",
                }],
                "praise_turns": [],
                "focus_feedback": [],
                "detected_weaknesses": [{
                    "category": "article",
                    "pattern_key": "missing_a",
                    "label_zh": "单数可数名词漏用 a/an",
                    "quote": "I take bus to office every day.",
                    "fix": "I take the bus to the office every day.",
                }],
                "clean_pass_evidence": [{
                    "weakness_id": wk_art["id"],
                    "turn_id": t1["id"],
                    "span": "I take bus to office",
                    "reason_zh": "Conflicting pass",
                }],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=conflict_review_llm):
            rev = self.client.post(f"/api/topics/{u['id']}/review", json={"strict_audit": True}).json()
        # Conflict blocked clean pass, 301-char flagged tts_too_long, /speech returns 422 TEXT_TOO_LONG!
        self.assertEqual(rev["snapshot"]["review"]["weakness_updates"]["passed"], [])
        c0 = rev["snapshot"]["review"]["cards"][0]
        self.assertTrue(c0["tts_too_long"])
        r_tts_long = self.client.post(
            f"/api/topics/{u['id']}/speech",
            json={"source_id": c0["id"], "variant": "minimal"},
        )
        self.assertEqual(r_tts_long.status_code, 422)
        self.assertEqual(r_tts_long.json()["detail"]["code"], "TEXT_TOO_LONG")

        # Editing learner turn t1 MUST invalidate weakness_events recorded from t1 and recompute occurrences back to 1!
        wk_before_edit = next(w for w in self.client.get("/api/weaknesses").json()["items"] if w["id"] == wk_art["id"])
        self.assertEqual(wk_before_edit["occurrences"], 2)
        self.client.patch(
            f"/api/topics/{u['id']}/turns/{t1['id']}",
            json={"edited": "I take the bus to the office every day.", "reason": "asr_fix"},
        )
        wk_after_edit = next(w for w in self.client.get("/api/weaknesses").json()["items"] if w["id"] == wk_art["id"])
        self.assertEqual(wk_after_edit["occurrences"], 1)

    # ---- V2.5 Batch 0: Consent revoke, blind-test contract, per-sentence coverage, verified question_evidence ----
    def test_V25_batch0_consent_blindtest_coverage_and_question_evidence(self) -> None:
        self._enable_mock_keys()

        # 1) Create an instant chat unit first
        u = self.client.post(
            "/api/topics",
            json={
                "kind": "topic",
                "input": "Dentist reschedule",
                "opening_id": "open_dentist_v1",
                "daily_entry": "instant",
            },
        ).json()
        uid = u["id"]
        q1_id = u["snapshot"]["chat"]["turns"][0]["id"]

        # Add 3 turns: turn1 has 2 sentences, turn2 is declarative ("I like shopping."), turn3 is a real question
        t1 = self.client.post(
            f"/api/topics/{uid}/turns",
            json={"question_id": q1_id, "text": "I took a train. I bought ticket."},
        ).json()["turn"]
        q_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({"reply": "Got it. What else happened?", "purpose": "followup", "opportunity_candidates": []}),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u2 = self.client.post(f"/api/topics/{uid}/questions", json={"after_turn_id": t1["id"], "daily_mode": True}).json()
        q2_id = u2["snapshot"]["chat"]["turns"][-1]["id"]
        t2 = self.client.post(
            f"/api/topics/{uid}/turns",
            json={"question_id": q2_id, "text": "I like shopping."},
        ).json()["turn"]
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u3 = self.client.post(f"/api/topics/{uid}/questions", json={"after_turn_id": t2["id"], "daily_mode": True}).json()
        q3_id = u3["snapshot"]["chat"]["turns"][-1]["id"]
        t3 = self.client.post(
            f"/api/topics/{uid}/turns",
            json={"question_id": q3_id, "text": "What time do you have to leave?"},
        ).json()["turn"]

        # Review: turn1 has 2 sentences but LLM only praised s1; fake question_evidence for declarative t2 must be dropped!
        rev_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "cards": [],
                "praise_turns": [
                    {"turn_id": t1["id"], "sentence_id": f"{t1['id']}_s1", "quote": "I took a train.", "reason_zh": "时态自然"},
                ],
                "question_evidence": [
                    {"turn_id": t2["id"], "span": "I like shopping."},
                    {"turn_id": t3["id"], "span": "What time do you have to leave?"},
                ],
                "focus_feedback": [],
                "detected_weaknesses": [],
                "clean_pass_evidence": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=rev_llm):
            u_rev = self.client.post(f"/api/topics/{uid}/review", json={"strict_audit": True}).json()
        cov = u_rev["snapshot"]["review"]["audit_coverage"]
        # 4 total sentences across 3 turns, only 1 sentence praised -> missed_sentences MUST be >= 3 (never collapse turn1!)
        self.assertEqual(cov["total_sentences"], 4)
        self.assertEqual(cov["audited_sentences"], 1)
        self.assertEqual(cov["missed_sentences"], 3)
        q_ev = u_rev["snapshot"]["review"].get("question_evidence") or []
        self.assertEqual(len(q_ev), 1)
        self.assertEqual(q_ev[0]["turn_id"], t3["id"])

        # 2) Blind test contract: {answer, used_voice: True} returns 200, never credits spoken voice streak
        conn = storage.get_conn()
        try:
            wk = scheduler.record_weakness_error_in_conn(
                conn, unit_id="wk_u", category="article", pattern_key="missing_a",
                label_zh="单数可数名词漏用 a/an", quote="I booked appointment.", fix="I booked an appointment.",
                local_day="2026-12-01", evidence_suffix="bt1",
                now_utc=datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc),
            )
            conn.commit()
        finally:
            conn.close()
        bt_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "clear": True,
                "verdict_zh": "冠词使用正确。",
                "evidence_span": "an appointment",
                "concise_spoken": "I booked an appointment for Friday.",
                "suggestion_zh": "继续保持。",
                "detected_weaknesses": [],
                "clean_pass_evidence": [
                    {"weakness_id": wk["id"], "span": "an appointment", "reason_zh": "冠词 an 使用准确"}
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bt_llm):
            r_bt = self.client.post(
                f"/api/weaknesses/{wk['id']}/blind-test",
                json={"answer": "I booked an appointment for Friday.", "used_voice": True},
            )
        self.assertEqual(r_bt.status_code, 200, r_bt.text)
        bt_data = r_bt.json()
        self.assertFalse(bt_data["credited_voice_day"])
        self.assertTrue(bt_data["passed"])
        self.assertTrue(bt_data["feedback"]["clear"])
        wk_after = next(w for w in self.client.get("/api/weaknesses").json()["items"] if w["id"] == wk["id"])
        self.assertEqual(wk_after["clean_streak_days"], 0)

        # 3) Revoke all external consent -> hints, transfers, and /api/coach/voice-demo make ZERO external LLM/TTS calls!
        r_rev = self.client.patch(
            "/api/topics/consent",
            json={"scopes": ["llm", "asr", "tts", "search"], "revoke": True},
        )
        self.assertEqual(r_rev.status_code, 200)
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm, \
             mock.patch("backend.plugins.azure_tts.httpx.post") as m_tts:
            r_hint = self.client.post(f"/api/topics/{uid}/hints", json={"question_id": q3_id, "type": "starter"})
            self.assertEqual(r_hint.status_code, 200)
            self.assertTrue(r_hint.json()["ok"])

            r_tr = self.client.post(f"/api/topics/{uid}/transfers", json={})
            self.assertEqual(r_tr.status_code, 200)
            self.assertIn("transfer", r_tr.json())

            r_vd = self.client.post("/api/coach/voice-demo", json={"text": "Hello there."})
            self.assertEqual(r_vd.status_code, 403)
            self.assertEqual(r_vd.json()["detail"]["code"], "CONSENT_REQUIRED")

            self.assertEqual(m_llm.call_count, 0)
            self.assertEqual(m_tts.call_count, 0)

    # ---- V2.5 Batches 1-3: Day-Night dual difficulty, contact tracking, instant openings, unexposed due weakness ----
    def test_V25_day_night_pack_contact_instant_opening_and_unexposed_weakness(self) -> None:
        import copy
        from backend.topics.coach import detect_possible_recitation, validate_day_pack

        self._enable_mock_keys()

        # 1) Deterministic validate_day_pack unit checks against §5.2 fixture & §5.3 rejection rules
        src_sents = [
            {"id": "s1", "text": "A mid-size software company moved its weekly team meetings from Friday mornings to Thursday afternoons to give employees an uninterrupted block of time for focused work."},
            {"id": "s2", "text": "Employees can still answer urgent client calls on Friday, but internal check-ins are off the calendar."},
            {"id": "s3", "text": "Several managers noticed that people stopped putting off tricky projects until the following week."},
        ]
        valid_pack = {
            "status": "ok",
            "writing": {
                "sid": "s1",
                "quote": "an uninterrupted block of time",
                "meaning_zh": "一整段不被打断的时间",
                "intent_zh": "用自己的话说说你需要一段不被打断的时间做什么。",
            },
            "spoken": [
                {"role": "change", "text": "They moved their Friday morning meetings to Thursday afternoons.", "refs": ["s1"], "action": "moved"},
                {"role": "impact", "text": "Now people can focus on work, but they can still take urgent calls from clients.", "refs": ["s1", "s2"], "action": "take"},
                {"role": "take", "text": "I'd use that time to catch up on paperwork.", "refs": [], "action": "catch up on"},
                {"role": "ask", "text": "What would you do with a quiet morning like that?", "refs": []},
            ],
            "frame": "catch up on",
            "opening": {
                "refs": ["s1", "s2"],
                "scene_zh": "你负责排会，新同事想把例会改回周五上午。",
                "line": "Can we move our team meeting back to Friday morning?",
            },
        }
        ok, reason = validate_day_pack(valid_pack, src_sents)
        self.assertTrue(ok, f"Expected valid pack, got rejected: {reason}")

        # Stiff phrasing rejected
        bad_stiff = copy.deepcopy(valid_pack)
        bad_stiff["spoken"][0]["text"] = "While Friday defines quiet work, Thursday focuses on meetings."
        self.assertFalse(validate_day_pack(bad_stiff, src_sents)[0])

        # Bare "What do you think?" rejected
        bad_ask = copy.deepcopy(valid_pack)
        bad_ask["spoken"][3]["text"] = "What do you think?"
        self.assertFalse(validate_day_pack(bad_ask, src_sents)[0])

        # >300 chars rejected
        bad_long = copy.deepcopy(valid_pack)
        bad_long["spoken"][1]["text"] = "Now people can really focus on deep software engineering work while still taking very urgent customer phone calls all afternoon."
        self.assertFalse(validate_day_pack(bad_long, src_sents)[0])

        # Opening leaking `frame` rejected
        bad_leak = copy.deepcopy(valid_pack)
        bad_leak["opening"]["line"] = "Can I catch up on my meetings on Friday morning?"
        self.assertFalse(validate_day_pack(bad_leak, src_sents)[0])

        # Recitation detector: >=2 sentences with >=8 consecutive words -> True; short phrase reuse -> False
        self.assertTrue(
            detect_possible_recitation(
                "They moved their Friday morning meetings to Thursday afternoons. Now people can focus on work, but they can still take urgent calls from clients.",
                valid_pack["spoken"],
            )
        )
        self.assertFalse(
            detect_possible_recitation(
                "Actually I would rather keep Friday free so I can catch up on paperwork and finish reports.",
                valid_pack["spoken"],
            )
        )

        # 2) Daily catalog & curated daytime article (zero LLM latency)
        cat = self.client.get("/api/topics/daily-catalog").json()
        self.assertGreaterEqual(len(cat["openings"]), 6)
        self.assertGreaterEqual(len(cat["curated_articles"]), 3)
        art_id = cat["curated_articles"][0]["article_id"]

        u_day = self.client.post(
            "/api/topics",
            json={"kind": "topic", "curated_article_id": art_id, "daily_entry": "article"},
        ).json()
        uid_day = u_day["id"]
        pack = u_day["snapshot"]["daily"]["pack"]
        self.assertEqual(pack["status"], "ok")
        self.assertEqual(len(pack["spoken"]), 4)

        # Before daytime contact, list_units daily_summary has no contact_day
        listed_before = next(x for x in self.client.get("/api/topics").json()["items"] if x["id"] == uid_day)
        self.assertIsNone(listed_before["daily_summary"]["contact_day"])

        # Record real daytime contact (read + played ended + transcript seen)
        sids = [s["id"] for s in u_day["snapshot"]["reading"]["sentences"]]
        r_exp = self.client.post(
            f"/api/topics/{uid_day}/exposures",
            json={
                "view": "day_read",
                "source_ids": sids,
                "source_hash": pack["source_hash"],
                "played": "ended",
                "transcript_seen": True,
            },
        )
        self.assertEqual(r_exp.status_code, 200)
        listed_after = next(x for x in self.client.get("/api/topics").json()["items"] if x["id"] == uid_day)
        self.assertTrue(listed_after["daily_summary"]["contact_day"])
        self.assertEqual(listed_after["daily_summary"]["played"], "ended")
        self.assertEqual(listed_after["daily_summary"]["opening_id"], f"pack_{pack['id']}")

        # Synthesize day_demo full 4-sentence audio & single sentence s0
        fake_tts_resp = mock.MagicMock(status_code=200, content=_make_wav_bytes(1.5))
        with mock.patch("backend.plugins.azure_tts.httpx.post", return_value=fake_tts_resp):
            r_sp_full = self.client.post(
                f"/api/topics/{uid_day}/speech",
                json={"source_id": f"day_{pack['id']}", "variant": "day_demo"},
            )
            self.assertEqual(r_sp_full.status_code, 200, r_sp_full.text)
            self.assertIn(pack["spoken"][0]["text"], r_sp_full.json()["text"])

            r_sp_s0 = self.client.post(
                f"/api/topics/{uid_day}/speech",
                json={"source_id": f"day_{pack['id']}_s0", "variant": "day_demo"},
            )
            self.assertEqual(r_sp_s0.status_code, 200, r_sp_s0.text)
            self.assertEqual(r_sp_s0.json()["text"], pack["spoken"][0]["text"])

        # Optional daytime 1-sentence writing (scope="day") does NOT touch rehearsal or spoken streaks!
        day_write_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "summary_zh": "表达自然清晰。",
                "items": [{
                    "prompt_id": "w1",
                    "passed": True,
                    "error_tags": [],
                    "issues_zh": [],
                    "minimal_written": "I need an uninterrupted block of time to finish my report.",
                    "concise_spoken": "I need an uninterrupted block of time to finish my report.",
                }],
                "detected_weaknesses": [],
            }),
        }
        cur_day = self.client.get(f"/api/topics/{uid_day}").json()
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=day_write_llm):
            u_dw = self.client.post(
                f"/api/topics/{uid_day}/rehearsal/write",
                json={
                    "scope": "day",
                    "prompt_set_id": pack["id"],
                    "answers": [{"prompt_id": "w1", "answer": "I need an uninterrupted block of time to finish my report."}],
                },
                headers={"If-Match": f'"{cur_day["revision"]}"'},
            ).json()
        self.assertEqual(u_dw["snapshot"]["daily"]["write_audit"]["pack_id"], pack["id"])
        self.assertNotIn("write_audit", u_dw["snapshot"].get("rehearsal") or {})

        # Evening B: open same-article role-play with pack opening_id (zero LLM calls!)
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm_open:
            u_ev_b = self.client.post(
                f"/api/topics/{uid_day}/questions",
                json={"opening_id": f"pack_{pack['id']}", "daily_mode": True},
                headers={"If-Match": f'"{u_dw["revision"]}"'},
            ).json()
            self.assertEqual(m_llm_open.call_count, 0)
        self.assertEqual(u_ev_b["stage"], "chat")
        self.assertEqual(u_ev_b["snapshot"]["chat"]["turns"][0]["text"], pack["opening"]["line"])

        # 3) Evening C: unknown opening_id -> 422; valid Busuu instant opening hides target phrase & due_weakness_id!
        r_bad_open = self.client.post(
            "/api/topics",
            json={"kind": "topic", "input": "test", "opening_id": "nonexistent_opening_999"},
        )
        self.assertEqual(r_bad_open.status_code, 422)

        # Create 2 due weaknesses (preposition exposed today, article unexposed today) -> scheduler MUST pick article!
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        conn = storage.get_conn()
        try:
            wk_prep = scheduler.record_weakness_error_in_conn(
                conn, unit_id="old_p", category="preposition", pattern_key="prep_in_on",
                label_zh="时间介词 in/on 混用", quote="in Friday", fix="on Friday",
                local_day="2026-12-01", evidence_suffix="p1",
                now_utc=datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc),
            )
            # Mark preposition exposed today so daily chat avoids repeating same category!
            scheduler.record_weakness_error_in_conn(
                conn, unit_id="day_w", category="preposition", pattern_key="prep_in_on",
                label_zh="时间介词 in/on 混用", quote="in Monday", fix="on Monday",
                local_day=today_str, evidence_suffix="p2",
                now_utc=datetime.now(timezone.utc),
            )
            wk_art = scheduler.record_weakness_error_in_conn(
                conn, unit_id="old_a", category="article", pattern_key="missing_a",
                label_zh="单数可数名词漏用 a/an", quote="I have meeting.", fix="I have a meeting.",
                local_day="2026-12-01", evidence_suffix="a1",
                now_utc=datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc),
            )
            conn.commit()
            picked = scheduler.select_one_unexposed_due_weakness_in_conn(conn, local_day=today_str)
            self.assertIsNotNone(picked)
            self.assertEqual(picked["id"], wk_art["id"])
        finally:
            conn.close()

        u_busuu = self.client.post(
            "/api/topics",
            json={
                "kind": "topic",
                "input": "改牙医预约",
                "opening_id": "open_dentist_v1",
                "daily_entry": "busuu",
                "busuu_target_phrase": "push back the appointment",
            },
        ).json()
        self.assertEqual(u_busuu["stage"], "chat")
        self.assertNotIn("push back", u_busuu["title"].lower())
        # Client response MUST NOT leak hidden due_weakness_id while chat is active!
        self.assertNotIn("due_weakness_id", (u_busuu["snapshot"]["chat"].get("daily_context") or {}))
        # Verify it IS frozen server-side in DB
        raw_u = topics_db.get_unit(u_busuu["id"])
        self.assertEqual(raw_u["snapshot"]["chat"]["daily_context"]["due_weakness_id"], wk_art["id"])

    # ---- V2.5+: Daily real RSS picks (investing/business/tech), CEFR A1-C2 levels, draggable duration range ----
    def test_V25_daily_picks_cefr_levels_and_duration_range(self) -> None:
        from backend.topics import coach, daily_feeds

        # 1) CEFR A1..C2 word range scaling
        lo_a1, hi_a1, _, _, _ = coach.target_word_range_for_duration("A1", "normal", 4, 6)
        lo_c1, hi_c1, _, _, _ = coach.target_word_range_for_duration("C1", "normal", 4, 6)
        self.assertLess(lo_a1, lo_c1)
        self.assertLess(hi_a1, hi_c1)
        self.assertGreater(coach.estimate_reading_minutes(500, "A2"), coach.estimate_reading_minutes(500, "C1"))

        # 2) Daily picks with mocked RSS feed parses, caches by local_day, rotates via exclude_ids, and opens real unit
        fake_rss = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
          <channel>
            <title>Value Investing Feed</title>
            <item>
              <title>Why Economic Moats Compound Quietly Over Decades</title>
              <link>https://example.com/moats-compound</link>
              <pubDate>Sun, 27 Dec 2026 08:00:00 +0000</pubDate>
              <description>Long-term investors focus on durable reinvestment runways and disciplined capital allocation.</description>
              <content:encoded><![CDATA[<p>""" + ("Durable competitive advantages allow businesses to reinvest cash at high returns on capital for many years. " * 25) + """</p>]]></content:encoded>
            </item>
            <item>
              <title>Capital Allocation Lessons From Berkshire Hathaway</title>
              <link>https://example.com/berkshire-capital</link>
              <pubDate>Sat, 26 Dec 2026 08:00:00 +0000</pubDate>
              <description>How decentralized management and patient balance sheets create asymmetric returns.</description>
              <content:encoded><![CDATA[<p>""" + ("Patient capital allocation separates great compounders from average companies across full market cycles. " * 20) + """</p>]]></content:encoded>
            </item>
          </channel>
        </rss>"""

        fake_resp = mock.MagicMock(status_code=200, text=fake_rss)
        with mock.patch("backend.topics.daily_feeds.httpx.Client") as m_client:
            m_client.return_value.__enter__.return_value.get.return_value = fake_resp
            r1 = self.client.get(
                "/api/topics/daily-picks?category=investing&level=C1&min_minutes=3&max_minutes=6"
            )
            self.assertEqual(r1.status_code, 200, r1.text)
            d1 = r1.json()
            self.assertFalse(d1["offline_fallback"])
            self.assertEqual(d1["level"], "C1")
            self.assertEqual(len(d1["items"]), 2)
            cid0 = d1["items"][0]["candidate_id"]

            # Second call same day hits SQLite cache without network!
            r2 = self.client.get(
                f"/api/topics/daily-picks?category=investing&level=B2&min_minutes=3&max_minutes=6&exclude_ids={cid0}"
            )
            self.assertEqual(r2.status_code, 200)
            d2 = r2.json()
            self.assertEqual(len(d2["items"]), 1)
            self.assertNotEqual(d2["items"][0]["candidate_id"], cid0)

        # Pick item into a real search unit at level C1 -> full text already populated!
        r_create = self.client.post(
            "/api/topics",
            json={"kind": "search", "candidate_id": cid0, "level": "C1"},
        )
        self.assertEqual(r_create.status_code, 201, r_create.text)
        u_real = r_create.json()
        self.assertEqual(u_real["snapshot"]["source"]["access"], "full")
        self.assertIn("Durable competitive advantages", u_real["snapshot"]["source"]["raw_text"])

        # 3) Offline fallback returns curated stories gracefully when feeds fail
        with mock.patch("backend.topics.daily_feeds._fetch_one_feed", return_value=[]):
            r_off = self.client.get("/api/topics/daily-picks?category=tech&level=A2&refresh=true")
            self.assertEqual(r_off.status_code, 200)
            self.assertTrue(r_off.json()["offline_fallback"])
            self.assertGreaterEqual(len(r_off.json()["items"]), 3)

        # 4) Contextual unfamiliar vocab auto-highlight + POST /word-explain caching
        self._enable_mock_keys()
        u_cur = self.client.post(
            "/api/topics",
            json={"kind": "topic", "curated_article_id": "curated_fewer_choices_v1", "daily_entry": "article"},
        ).json()
        uid_c = u_cur["id"]
        pre_vocab = u_cur["snapshot"]["daily"]["pack"].get("vocab") or []
        self.assertGreaterEqual(len(pre_vocab), 4)

        # Pre-annotated word returns immediately with 0 LLM calls!
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_pre = self.client.post(
                f"/api/topics/{uid_c}/word-explain",
                json={"word": "negotiate", "sid": "s2", "level": "B1+"},
            )
            self.assertEqual(r_pre.status_code, 200, r_pre.text)
            self.assertTrue(r_pre.json()["cached"])
            self.assertEqual(m_llm.call_count, 0)

        # Arbitrary non-pre-annotated word calls LLM once, then hits vocab_cache on 2nd tap!
        explain_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "word": "pallets",
                "ipa": "/ˈpælɪts/",
                "pos": "noun",
                "simple_en": "Flat wooden platforms used to move big stacks of boxes in a warehouse.",
                "example_en": "Workers rolled two heavy pallets of water bottles onto the floor.",
                "zh": "货盘、托盘",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=explain_llm) as m_llm2:
            r_w1 = self.client.post(
                f"/api/topics/{uid_c}/word-explain",
                json={"word": "pallets", "sid": "s7", "level": "B1+"},
            )
            self.assertEqual(r_w1.status_code, 200, r_w1.text)
            self.assertFalse(r_w1.json()["cached"])
            self.assertIn("Flat wooden platforms", r_w1.json()["item"]["simple_en"])
            self.assertEqual(m_llm2.call_count, 1)

            r_w2 = self.client.post(
                f"/api/topics/{uid_c}/word-explain",
                json={"word": "pallets", "sid": "s7", "level": "B1+"},
            )
            self.assertEqual(r_w2.status_code, 200)
            self.assertTrue(r_w2.json()["cached"])
            self.assertEqual(m_llm2.call_count, 1)

        # 5) Unknown vocabulary notebook: mark single + batch unknown, verify source/date, toggle mastered, delete
        r_add = self.client.post(
            f"/api/topics/{uid_c}/unknown-words",
            json={
                "items": [
                    {
                        "word": "pallets",
                        "sid": "s7",
                        "ipa": "/ˈpælɪts/",
                        "simple_en": "Flat wooden platforms used to move stacks of boxes.",
                        "zh": "货盘",
                    },
                    {
                        "word": "negotiate",
                        "sid": "s2",
                        "simple_en": "Talk with a seller to get a better price.",
                        "zh": "议价",
                    },
                ]
            },
        )
        self.assertEqual(r_add.status_code, 200, r_add.text)
        self.assertEqual(len(r_add.json()["unit_unknown_words"]), 2)
        first_vid = r_add.json()["unit_unknown_words"][0]["id"]
        self.assertTrue(r_add.json()["unit_unknown_words"][0]["added_day"])
        self.assertTrue(r_add.json()["unit_unknown_words"][0]["source_title"])
        self.assertTrue(r_add.json()["unit_unknown_words"][0]["context_sentence"])

        v_list = self.client.get("/api/vocab?status=to_learn").json()
        self.assertEqual(v_list["counts"]["to_learn"], 2)
        self.assertEqual(len(v_list["items"]), 2)

        # Mark first word mastered -> drops to 1 to_learn, 1 mastered
        r_patch = self.client.patch(f"/api/vocab/{first_vid}", json={"status": "mastered"})
        self.assertEqual(r_patch.status_code, 200)
        v_after = self.client.get(f"/api/vocab?unit_id={uid_c}&status=to_learn").json()
        self.assertEqual(len(v_after["items"]), 1)
        self.assertEqual(v_after["counts"]["mastered"], 1)

        # Delete second word
        second_vid = v_after["items"][0]["id"]
        r_del = self.client.delete(f"/api/vocab/{second_vid}")
        self.assertEqual(r_del.status_code, 200)
        self.assertEqual(self.client.get("/api/vocab?status=to_learn").json()["counts"]["to_learn"], 0)

    # ---- V2.6: RPG 2-part pure-reference turn scaffold, surgical micro-polish, vocab reuse, free turns ----
    def test_V26_rpg_scaffold_micro_polish_and_vocab_reuse(self) -> None:
        self._enable_mock_keys()
        u = self.client.post(
            "/api/topics",
            json={"kind": "topic", "curated_article_id": "curated_fewer_choices_v1", "daily_entry": "article"},
        ).json()
        uid = u["id"]
        # Mark an article word as unknown so it flows into chat scaffold & reuse detection
        r_unk = self.client.post(
            f"/api/topics/{uid}/unknown-words",
            json={"items": [{"word": "trade-off", "sid": "s4", "simple_en": "Giving up one thing to get another.", "zh": "权衡取舍"}]},
        )
        self.assertEqual(r_unk.status_code, 200)
        unk_id = r_unk.json()["unit_unknown_words"][0]["id"]

        # Open Turn 0
        u_open = self.client.post(
            f"/api/topics/{uid}/questions",
            json={"opening_id": "open_article_generic_v1", "daily_mode": True},
        ).json()
        q0_id = u_open["snapshot"]["chat"]["turns"][0]["id"]

        # 1) Turn 0 scaffold generation + caching
        sc_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "chunks": [
                    {"tag_zh": "提方案", "phrase": "What if we ...?", "meaning_zh": "要是我们……怎么样"},
                    {"tag_zh": "转折", "phrase": "That makes sense, though ...", "meaning_zh": "有道理，不过……"},
                    {"tag_zh": "加条件", "phrase": "as long as ...", "meaning_zh": "只要……"},
                ],
                "words": [
                    {"word": "trade-off", "zh": "权衡取舍", "from_article": True},
                    {"word": "gift card", "zh": "礼品卡", "from_article": False},
                    {"word": "cash-only", "zh": "只收现金", "from_article": False},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=sc_llm) as m_sc:
            r_sc1 = self.client.post(f"/api/topics/{uid}/scaffold", json={"turn_id": q0_id})
            self.assertEqual(r_sc1.status_code, 200, r_sc1.text)
            self.assertFalse(r_sc1.json()["cached"])
            self.assertEqual(len(r_sc1.json()["scaffold"]["chunks"]), 3)
            self.assertTrue(r_sc1.json()["scaffold"]["words"][0]["from_article"])

            r_sc2 = self.client.post(f"/api/topics/{uid}/scaffold", json={"turn_id": q0_id})
            self.assertTrue(r_sc2.json()["cached"])
            self.assertEqual(m_sc.call_count, 1)

        # 2) Submit learner turn using the article unknown word ("trade-off") + scaffold_visible=True
        r_turn = self.client.post(
            f"/api/topics/{uid}/turns",
            json={
                "question_id": q0_id,
                "text": "What if we accept that trade-off as long as customer save time?",
                "scaffold_visible": True,
            },
        )
        self.assertEqual(r_turn.status_code, 200, r_turn.text)
        t_obj = r_turn.json()["turn"]
        self.assertTrue(t_obj["scaffold_visible"])
        self.assertEqual([w["id"] for w in t_obj["used_vocab_words"]], [unk_id])

        # 3) Surgical micro-polish on that turn (preserves skeleton, cached on 2nd call)
        pol_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "already_clean": False,
                "minimal_fix": "What if we accept that trade-off as long as customers save time?",
                "note_zh": "customer 泛指顾客，改为复数 customers 即可。",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=pol_llm) as m_pol:
            r_p1 = self.client.post(f"/api/topics/{uid}/turns/{t_obj['id']}/polish")
            self.assertEqual(r_p1.status_code, 200, r_p1.text)
            self.assertFalse(r_p1.json()["cached"])
            self.assertIn("customers", r_p1.json()["polish"]["minimal_fix"])
            self.assertTrue(r_p1.json()["polish"]["diff"])

            r_p2 = self.client.post(f"/api/topics/{uid}/turns/{t_obj['id']}/polish")
            self.assertTrue(r_p2.json()["cached"])
            self.assertEqual(m_pol.call_count, 1)

        # 4) Follow-up daily question returns fresh refreshed scaffold in the SAME LLM call
        next_q_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "reply": "Fair point, though some regulars might still miss their favorite brands.",
                "purpose": "daily_info_gap",
                "opportunity_candidates": [],
                "scaffold": {
                    "chunks": [
                        {"tag_zh": "补充", "phrase": "In that case, ...", "meaning_zh": "那样的话……"},
                        {"tag_zh": "追问", "phrase": "How many people actually ...?", "meaning_zh": "到底有多少人真的……"},
                    ],
                    "words": [
                        {"word": "regulars", "zh": "老顾客", "from_article": False},
                        {"word": "renewal rate", "zh": "续费率", "from_article": False},
                    ],
                },
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=next_q_llm):
            u_next = self.client.post(
                f"/api/topics/{uid}/questions",
                json={"after_turn_id": t_obj["id"], "daily_mode": True},
            ).json()
        latest_c = u_next["snapshot"]["chat"]["turns"][-1]
        self.assertEqual(len(latest_c["scaffold"]["chunks"]), 2)
        self.assertEqual(latest_c["scaffold"]["words"][0]["word"], "regulars")

        # 5) Universal plot-free spoken blocks (schema_v=2) + combo_tip_zh + force=True refresh + carry_over
        v2_sc_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "combo_tip_zh": "可以先用「接话转折」回应对方，再接「加条件」或直接「追问后果」。",
                "chunk_ids": ["makes_sense_but", "what_if_we", "as_long_as", "what_happens_if", "nonexistent_id"],
                "words": [
                    {"word": "backup plan", "zh": "备用方案", "from_article": False},
                    {"word": "trade-off", "zh": "权衡取舍", "from_article": True},
                    {"word": "run out of", "zh": "用完", "from_article": False},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=v2_sc_llm):
            r_v2 = self.client.post(f"/api/topics/{uid}/scaffold", json={"turn_id": q0_id, "force": True})
        self.assertEqual(r_v2.status_code, 200, r_v2.text)
        self.assertFalse(r_v2.json()["cached"])
        sc_v2 = r_v2.json()["scaffold"]
        self.assertEqual(sc_v2["schema_v"], 2)
        self.assertIn("接话转折", sc_v2["combo_tip_zh"])
        # Invalid id ignored + topped up to >= 5 curated universal blocks, each with tip_zh & speak
        self.assertGreaterEqual(len(sc_v2["chunks"]), 5)
        self.assertTrue(all(c.get("id") and c.get("tip_zh") and c.get("speak") for c in sc_v2["chunks"]))
        # Article unknown word sorted first
        self.assertTrue(sc_v2["words"][0]["from_article"])
        self.assertEqual(sc_v2["words"][0]["word"], "trade-off")

    def test_v26_progressive_targeted_practice_and_evening_script(self):
        """V2.6: Chat mistake mining -> Stage-1 fill/fix + infinite more -> Stage-2 scene make-sentence -> Evening spoken script."""
        self._enable_mock_keys()
        u = self.client.post("/api/topics", json={"kind": "topic", "input": "Shop cash backup", "level": "B1+"}).json()
        uid = u["id"]
        u_open = self.client.post(
            f"/api/topics/{uid}/questions",
            json={"opening_id": "open_dentist_v1", "daily_mode": True},
        ).json()
        q0_id = u_open["snapshot"]["chat"]["turns"][-1]["id"]
        self.client.post(
            f"/api/topics/{uid}/turns",
            json={"question_id": q0_id, "text": "Do we have coupons for sell? We can exchange coupon to cash."},
        )

        # 1) Start targeted practice -> mines real errors into targets + Stage 1 (5) + Stage 2 (3)
        start_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "targets": [
                    {
                        "id": "t_1",
                        "wrong_example": "for sell",
                        "correct_form": "for sale",
                        "category": "collocation",
                        "rule_zh": "表示出售中固定用 for sale",
                        "source_quote": "Do we have coupons for sell?",
                        "source_fix": "Do we have coupons for sale?",
                    },
                    {
                        "id": "t_2",
                        "wrong_example": "exchange coupon to cash",
                        "correct_form": "exchange ... for ...",
                        "category": "prep",
                        "rule_zh": "用 A 换 B 用介词 for",
                        "source_quote": "We can exchange coupon to cash.",
                        "source_fix": "We can exchange coupons for cash.",
                    },
                ],
                "stage1_items": [
                    {
                        "target_id": "t_1",
                        "kind": "fill",
                        "scene_zh": "你在二手店看到一台相机，问卖不卖。",
                        "prompt_en": "Excuse me, is this camera ______?",
                        "wrong_word": "",
                        "hint_zh": "出售中（2个词）",
                        "answer": "for sale",
                        "acceptable_answers": ["for sale"],
                        "full_sentence": "Excuse me, is this camera for sale?",
                        "explanation_zh": "表示在售用 for sale。",
                    },
                    {
                        "target_id": "t_2",
                        "kind": "spot",
                        "scene_zh": "我想把这张卡换成现金。",
                        "prompt_en": "I want to exchange this card [to] cash.",
                        "wrong_word": "to",
                        "hint_zh": "注意介词搭配",
                        "answer": "for",
                        "acceptable_answers": ["for"],
                        "full_sentence": "I want to exchange this card for cash.",
                        "explanation_zh": "exchange A for B 固定用 for。",
                    },
                    {
                        "target_id": "t_2",
                        "kind": "spot",
                        "scene_zh": "你知道怎么处理旧手机吗？",
                        "prompt_en": "Do you know old phones how to deal?",
                        "wrong_word": "old phones how to deal",
                        "hint_zh": "问怎么处理",
                        "answer": "how to deal with old phones",
                        "acceptable_answers": ["how to deal with old phones"],
                        "full_sentence": "Do you know how to deal with old phones?",
                        "explanation_zh": "宾语从句疑问词放前面，deal 后加 with。",
                    },
                ],
                "stage2_items": [
                    {
                        "target_id": "t_1",
                        "target_phrase": "for sale",
                        "scene_zh": "在咖啡店看到架子上的杯子，问店员卖不卖。",
                        "helper_words": [{"word": "mug", "zh": "马克杯"}],
                        "model_example": "Are those mugs on the shelf for sale?",
                    },
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=start_llm) as m_start:
            r_st = self.client.post(f"/api/topics/{uid}/practice/start", json={})
            self.assertEqual(r_st.status_code, 200, r_st.text)
            self.assertFalse(r_st.json()["cached"])
            prac = r_st.json()["practice"]
            self.assertEqual(prac["schema_v"], 2)
            self.assertEqual(len(prac["targets"]), 2)
            self.assertEqual(len(prac["stage1_items"]), 3)
            self.assertEqual(len(prac["stage2_items"]), 1)
            # 'spot' strips accidental [brackets] & computes exact prompt_diff marking ONLY the 2nd 'to'!
            spot_item = next(x for x in prac["stage1_items"] if x["kind"] == "spot")
            self.assertNotIn("[to]", spot_item["prompt_en"])
            self.assertEqual(spot_item["wrong_word"], "to")
            self.assertEqual(spot_item["prompt_diff"][0]["op"], "eq")
            self.assertIn("I want to exchange this card", spot_item["prompt_diff"][0]["text"])
            self.assertEqual(spot_item["prompt_diff"][1], {"op": "del", "text": "to"})
            # Multi-word garbled spot ('old phones how to deal') is auto-converted to clean 'fill' blank!
            converted_fill = [x for x in prac["stage1_items"] if "Do you know" in x["prompt_en"]][0]
            self.assertEqual(converted_fill["kind"], "fill")
            self.assertIn("______", converted_fill["prompt_en"])

            # Cached on 2nd call
            r_st2 = self.client.post(f"/api/topics/{uid}/practice/start", json={})
            self.assertTrue(r_st2.json()["cached"])
            self.assertEqual(m_start.call_count, 1)

        # 2) Stage-1 LLM-powered check analyzes the learner's ACTUAL input (with diff & tailored feedback)
        s1_id = prac["stage1_items"][0]["id"]
        llm_s1_bad = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "passed": False,
                "corrected_sentence": "Excuse me, is this camera for sale?",
                "feedback_zh": "你写了 for sell：for 后接名词 sale，不能接动词 sell。",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=llm_s1_bad):
            r_bad = self.client.post(
                f"/api/topics/{uid}/practice/check",
                json={"stage": "stage1", "item_id": s1_id, "answer": "for sell"},
            )
        self.assertEqual(r_bad.status_code, 200)
        self.assertFalse(r_bad.json()["passed"])
        self.assertIn("for sell", r_bad.json()["feedback"]["feedback_zh"])
        self.assertTrue(r_bad.json()["feedback"]["diff"])

        llm_s1_ok = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "passed": True,
                "corrected_sentence": "Excuse me, is this camera for sale?",
                "feedback_zh": "for sale 用得很准确！",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=llm_s1_ok):
            r_ok = self.client.post(
                f"/api/topics/{uid}/practice/check",
                json={"stage": "stage1", "item_id": s1_id, "answer": "for sale"},
            )
        self.assertEqual(r_ok.status_code, 200)
        self.assertTrue(r_ok.json()["passed"])

        llm_spot_ok = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "passed": True,
                "corrected_sentence": "I want to exchange this card for cash.",
                "feedback_zh": "把 to 改成 for 完全正确！",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=llm_spot_ok):
            r_spot = self.client.post(
                f"/api/topics/{uid}/practice/check",
                json={"stage": "stage1", "item_id": spot_item["id"], "answer": "to -> for"},
            )
        self.assertEqual(r_spot.status_code, 200)
        self.assertTrue(r_spot.json()["passed"])

        # 3) Infinite more Stage-1 items on demand
        more_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "items": [
                    {
                        "target_id": "t_1",
                        "kind": "fill",
                        "scene_zh": "路过邻居门口看到一辆自行车。",
                        "prompt_en": "Is that old bike ______?",
                        "wrong_word": "",
                        "hint_zh": "出售中",
                        "answer": "for sale",
                        "acceptable_answers": ["for sale"],
                        "full_sentence": "Is that old bike for sale?",
                        "explanation_zh": "固定搭配 for sale。",
                    }
                ]
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=more_llm):
            r_more = self.client.post(
                f"/api/topics/{uid}/practice/more",
                json={"stage": "stage1", "target_id": "t_1", "count": 1},
            )
        self.assertEqual(r_more.status_code, 200, r_more.text)
        self.assertEqual(len(r_more.json()["practice"]["stage1_items"]), 4)

        # 4) Stage-2 blind translation check: NEVER fails a clean valid translation just for used_target=False!
        s2_id = prac["stage2_items"][0]["id"]
        s2_check_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "used_target": False,
                "grammar_clean": True,
                "passed": True,
                "minimal_fix": "Excuse me, are you selling those mugs?",
                "feedback_zh": "这句语法自然且意思完全准确；顺便也可以用 for sale 表达。",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=s2_check_llm):
            r_s2 = self.client.post(
                f"/api/topics/{uid}/practice/check",
                json={"stage": "stage2", "item_id": s2_id, "answer": "Excuse me, are you selling those mugs?"},
            )
        self.assertEqual(r_s2.status_code, 200, r_s2.text)
        self.assertTrue(r_s2.json()["passed"])

        # 5) Evening spoken script weaves practiced collocations into ~25-30s (~70-95w, <=600c) monologue + ElevenLabs routing!
        ev_llm = {
            "ok": True,
            "provider": "gemini",
            "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_zh": "今晚 30 秒开口练：门店现金备荒",
                "context_zh": "紧贴今天读的文章与对话，把 for sale 和 exchange...for... 串成 30 秒大白话。",
                "used_phrases": ["for sale", "exchange ... for ..."],
                "sentences": [
                    {"en": "Earlier today I read that many shops in Canada ran low on cash after a cyber warning.", "zh": "今天看到新闻说加拿大很多店在网络警告后缺现金。", "highlight": ""},
                    {"en": "In our chat, we tried to think of a quick backup plan for a small store.", "zh": "对话里我们在想小店怎么快速备个应急方案。", "highlight": ""},
                    {"en": "One easy idea is putting simple gift cards for sale at the counter.", "zh": "一个简单办法是在柜台卖礼品卡。", "highlight": "for sale"},
                    {"en": "Customers can always exchange those cards for cash later if they want.", "zh": "顾客以后随时可以把卡换成现金。", "highlight": "exchange those cards for cash"},
                    {"en": "What would you do if your favorite coffee shop only took cash tomorrow?", "zh": "如果明天你常去的咖啡店只收现金，你会怎么办？", "highlight": ""},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ev_llm):
            r_ev = self.client.post(f"/api/topics/{uid}/practice/evening-script", json={})
        self.assertEqual(r_ev.status_code, 200, r_ev.text)
        es = r_ev.json()["evening_script"]
        self.assertGreaterEqual(es["schema_v"], 3)
        self.assertEqual(len(es["sentences"]), 5)
        self.assertGreater(len(es["full_text"]), 300)
        self.assertLessEqual(len(es["full_text"]), 600)
        self.assertGreaterEqual(es["word_count"], 60)
        self.assertGreaterEqual(es["est_seconds"], 20)

        # Verify _resolve_speakable_text resolves both full evening script & individual sentence!
        snap_latest = self.client.get(f"/api/topics/{uid}").json()["snapshot"]
        from backend.topics import service as topic_service
        full_txt, _ = topic_service._resolve_speakable_text(snap_latest, "evening_full", "evening_script")
        self.assertIn("for sale", full_txt)
        s1_txt, _ = topic_service._resolve_speakable_text(snap_latest, "es_1", "evening_script")
        self.assertIn("Canada", s1_txt)

        # 6) ElevenLabs settings masking + word alignment conversion + evening_script routing
        from backend.plugins import elevenlabs_tts

        timings = elevenlabs_tts.alignment_to_word_timings({
            "characters": list("Hi there!"),
            "character_start_times_seconds": [0.0, 0.1, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5],
            "character_end_times_seconds": [0.1, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55],
        })
        self.assertEqual(len(timings), 2)
        self.assertEqual(timings[0]["word"], "Hi")
        self.assertEqual(timings[0]["start_ms"], 0)
        self.assertEqual(timings[1]["word"], "there!")
        self.assertEqual(timings[1]["char_start"], 3)

        r_set = self.client.put(
            "/api/settings",
            json={"values": {"elevenlabs_api_key": "sk_test_1234567890abcdef", "tts_provider": "auto"}},
        )
        self.assertEqual(r_set.status_code, 200)
        pub = r_set.json()
        self.assertTrue(pub["configured"]["elevenlabs"])
        self.assertTrue(pub["configured"]["tts_ready"])
        self.assertIn("••••", pub["values"]["elevenlabs_api_key"])

        fake_wav = storage.AUDIO_DIR / "tts_el_mocktest.wav"
        fake_wav.write_bytes(_make_wav_bytes(2.0))
        mock_el = {
            "ok": True,
            "provider": "elevenlabs",
            "filename": "tts_el_mocktest.wav",
            "path": str(fake_wav),
            "voice": elevenlabs_tts.DEFAULT_VOICE_ID,
            "model_id": elevenlabs_tts.DEFAULT_MODEL_ID,
            "rate": 1.0,
            "duration_sec": 27.4,
            "cached": False,
            "text": full_txt,
            "word_timings": timings,
        }
        with mock.patch("backend.plugins.elevenlabs_tts.synthesize_speech", return_value=mock_el) as m_el:
            r_sp = self.client.post(
                f"/api/topics/{uid}/speech",
                json={"source_id": "evening_full", "variant": "evening_script"},
            )
        self.assertEqual(r_sp.status_code, 200, r_sp.text)
        self.assertEqual(m_el.call_count, 1)
        sp_data = r_sp.json()
        self.assertEqual(sp_data["provider"], "elevenlabs")
        self.assertEqual(len(sp_data["word_timings"]), 2)

    # ---- V2.6 Regression 1: P0-01 + P1-08 + P1-09 TTS Consent, Provider Routing, Drill Cache Key, Alignment Hardening ----
    def test_V26_P0_01_P1_08_P1_09_tts_consent_routing_and_alignment_hardening(self) -> None:
        from backend.plugins import elevenlabs_tts

        # P1-09: alignment_to_word_timings must safely handle None / NaN / negative timestamps
        bad_timings = elevenlabs_tts.alignment_to_word_timings({
            "characters": list("Hi ok"),
            "character_start_times_seconds": [None, float("nan"), 0.2, -0.5, 0.4],
            "character_end_times_seconds": [0.1, 0.2, None, 0.3, float("inf")],
        })
        self.assertIsInstance(bad_timings, list)

        # Configure ElevenLabs ONLY (no Azure key)
        self.client.put(
            "/api/settings",
            json={
                "values": {
                    "gemini_api_key": "k_test",
                    "elevenlabs_api_key": "sk_test_el_only_123456",
                    "azure_speech_key": "",
                    "tts_provider": "azure",
                    "external_consent_ack": "0",
                    "external_consent_scopes": "",
                }
            },
        )
        # P1-08: When tts_provider=azure and Azure key is empty, tts_ready MUST be False!
        pub_az = self.client.get("/api/settings").json()
        self.assertFalse(pub_az["configured"]["tts_ready"])

        # Switch to tts_provider=elevenlabs -> tts_ready is True
        pub_el = self.client.put("/api/settings", json={"values": {"tts_provider": "elevenlabs"}}).json()
        self.assertTrue(pub_el["configured"]["tts_ready"])

        # Create a unit with an evening script injected so we can test P0-01 consent disclosure
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Short cash test.", "title": "TTS Test"}).json()
        uid = u["id"]
        conn = storage.get_conn()
        try:
            row = topics_db.get_unit_in_conn(conn, uid)
            snap = row["snapshot"]
            snap["practice"] = {
                "schema_v": 2,
                "pack_id": "pk_tts_1",
                "pack_version": 1,
                "targets": [],
                "stage1_items": [],
                "stage2_items": [],
                "evening_script": {
                    "schema_v": 2,
                    "title_zh": "测试晚稿",
                    "context_zh": "上下文",
                    "used_phrases": [],
                    "sentences": [{"id": "es_1", "en": "This is a thirty second spoken test sentence for evening practice, and we keep it long enough to exceed one hundred and twenty characters cleanly.", "zh": "测试", "highlight": ""}],
                    "full_text": "This is a thirty second spoken test sentence for evening practice, and we keep it long enough to exceed one hundred and twenty characters cleanly.",
                },
            }
            topics_db.update_unit_in_conn(conn, uid, None, snapshot=snap)
            conn.commit()
        finally:
            conn.close()

        # P0-01: Consent 403 MUST disclose ElevenLabs TTS (NOT Azure Speech TTS) and 30s evening script!
        r_consent = self.client.post(
            f"/api/topics/{uid}/speech",
            json={"source_id": "evening_full", "variant": "evening_script"},
        )
        self.assertEqual(r_consent.status_code, 403)
        detail = r_consent.json()["detail"]
        self.assertEqual(detail["code"], "CONSENT_REQUIRED")
        self.assertIn("ElevenLabs", detail["consent_target"])
        self.assertNotIn("Azure", detail["consent_target"])
        self.assertIn("30 秒", detail["consent_data"])

        # P1-08: Drill cache key includes provider + model_id (switching Azure -> ElevenLabs creates a new drill)
        self.client.put(
            "/api/settings",
            json={
                "values": {
                    "azure_speech_key": "az_test_key",
                    "azure_speech_region": "eastus",
                    "tts_provider": "azure",
                    "external_consent_ack": "1",
                    "external_consent_scopes": "llm,asr,tts,search",
                }
            },
        )
        wav_bytes = _make_wav_bytes(1.2)
        fake_az_resp = mock.MagicMock(status_code=200, content=wav_bytes)
        with mock.patch("backend.plugins.azure_tts.httpx.post", return_value=fake_az_resp), \
             mock.patch("backend.topics.service.analyze_material_reference_safe", side_effect=lambda mid: (storage.get_material(mid), "ready")):
            d1 = self.client.post(
                f"/api/topics/{uid}/drills",
                json={"source_id": "evening_full", "variant": "evening_script"},
            )
        self.assertEqual(d1.status_code, 200, d1.text)
        d1_id = d1.json()["drill_id"]

        # Switch to ElevenLabs -> MUST NOT reuse Azure drill!
        self.client.put("/api/settings", json={"values": {"tts_provider": "elevenlabs"}})
        el_wav = storage.AUDIO_DIR / "tts_el_drill_switch.wav"
        el_wav.write_bytes(_make_wav_bytes(1.3))
        mock_el = {
            "ok": True, "provider": "elevenlabs", "filename": el_wav.name, "path": str(el_wav),
            "voice": elevenlabs_tts.DEFAULT_VOICE_ID, "model_id": elevenlabs_tts.DEFAULT_MODEL_ID,
            "rate": 1.0, "duration_sec": 1.3, "cached": False, "text": "This is a thirty second spoken test sentence for evening practice.", "word_timings": [],
        }
        with mock.patch("backend.plugins.elevenlabs_tts.synthesize_speech", return_value=mock_el), \
             mock.patch("backend.topics.service.analyze_material_reference_safe", side_effect=lambda mid: (storage.get_material(mid), "ready")):
            d2 = self.client.post(
                f"/api/topics/{uid}/drills",
                json={"source_id": "evening_full", "variant": "evening_script"},
            )
        self.assertEqual(d2.status_code, 200, d2.text)
        self.assertNotEqual(d2.json()["drill_id"], d1_id)

    # ---- V2.6 Regression 2: P0-04 + P1-10 Practice Pack Identity, Incremental Merge, Fast-Path 3A, Invalid List Guard ----
    def test_V26_P0_04_P1_10_practice_pack_identity_incremental_merge_and_fastpath(self) -> None:
        self._enable_mock_keys()
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Shops need cash.", "title": "P04"}).json()
        uid = u["id"]
        # Seed 1 coach + 1 learner turn
        q_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "What is your plan?", "purpose": "followup"})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u = self.client.post(f"/api/topics/{uid}/questions", json={}).json()
        q_id = u["snapshot"]["chat"]["turns"][-1]["id"]
        self.client.post(f"/api/topics/{uid}/turns", json={"question_id": q_id, "text": "We have coupons for sell at our shop."})

        # P1-10: Non-list stage1_items (int 17) must NOT raise 500 TypeError
        bad_pack_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({"targets": [{"id": "t1", "wrong_example": "for sell", "correct_form": "for sale", "rule_zh": "r", "category": "collocation"}], "stage1_items": 17, "stage2_items": []}),
        }
        good_pack_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "targets": [{"id": "t1", "wrong_example": "for sell", "correct_form": "for sale", "rule_zh": "出售用 for sale", "category": "collocation"}],
                "stage1_items": [
                    {"id": "s1_1", "target_id": "t1", "kind": "fill", "scene_zh": "这些卡在卖。", "prompt_en": "These cards are ____.", "answer": "for sale", "full_sentence": "These cards are for sale.", "hint_zh": "介词+名词"},
                    {"id": "s1_2", "target_id": "t1", "kind": "fill", "scene_zh": "旧车也在卖。", "prompt_en": "That old car is ____.", "answer": "for sale", "full_sentence": "That old car is for sale.", "hint_zh": "介词+名词"},
                ],
                "stage2_items": [
                    {"id": "s2_1", "target_id": "t1", "target_phrase": "for sale", "scene_zh": "这辆车在卖。", "model_example": "This car is for sale.", "helper_words": []},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=[bad_pack_llm, good_pack_llm]):
            r_start = self.client.post(f"/api/topics/{uid}/practice/start", json={"force": False})
        self.assertEqual(r_start.status_code, 200, r_start.text)
        prac = r_start.json()["practice"]
        pack_id = prac["pack_id"]
        self.assertTrue(pack_id)
        s1_id = prac["stage1_items"][0]["id"]

        # P1-10: Exact Stage-1 match passes in 0ms WITHOUT calling LLM!
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_chk = self.client.post(
                f"/api/topics/{uid}/practice/check",
                json={"stage": "stage1", "item_id": s1_id, "answer": "for sale", "pack_id": pack_id, "attempt_id": "att_exact_1"},
            )
        self.assertEqual(r_chk.status_code, 200, r_chk.text)
        self.assertTrue(r_chk.json()["passed"])
        self.assertEqual(m_llm.call_count, 0)

        # P0-04: Stale pack_id returns 409 STALE_PRACTICE_PACK (never ok=True, item=None)
        r_stale = self.client.post(
            f"/api/topics/{uid}/practice/check",
            json={"stage": "stage1", "item_id": s1_id, "answer": "for sale", "pack_id": "wrong_pack_id"},
        )
        self.assertEqual(r_stale.status_code, 409)
        self.assertEqual(r_stale.json()["detail"]["code"], "STALE_PRACTICE_PACK")

        # P0-04: Incremental re-extract (force=True, reset=False) MUST preserve answered Stage-1 progress!
        merge_pack_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "targets": [{"id": "t2", "wrong_example": "at our shop", "correct_form": "in our shop", "rule_zh": "在店里常用 in", "category": "preposition"}],
                "stage1_items": [
                    {"id": "s1_new", "target_id": "t2", "kind": "fill", "scene_zh": "在我们店里。", "prompt_en": "We sell tea ____.", "answer": "in our shop", "full_sentence": "We sell tea in our shop.", "hint_zh": "in"},
                    {"id": "s1_new2", "target_id": "t2", "kind": "fill", "scene_zh": "在店里买。", "prompt_en": "You can buy it ____.", "answer": "in our shop", "full_sentence": "You can buy it in our shop.", "hint_zh": "in"},
                ],
                "stage2_items": [
                    {"id": "s2_new", "target_id": "t2", "target_phrase": "in our shop", "scene_zh": "在我们店里可以刷卡。", "model_example": "You can pay by card in our shop.", "helper_words": []},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=merge_pack_llm):
            r_inc = self.client.post(f"/api/topics/{uid}/practice/start", json={"force": True, "reset": False})
        self.assertEqual(r_inc.status_code, 200, r_inc.text)
        inc_prac = r_inc.json()["practice"]
        self.assertEqual(inc_prac["pack_id"], pack_id)
        self.assertGreaterEqual(len(inc_prac["targets"]), 2)
        orig_item = next(it for it in inc_prac["stage1_items"] if it["id"] == s1_id)
        self.assertTrue(orig_item["passed"])

    # ---- V2.6 Regression 3: P0-05 + P1-02 Zero-Mistake Flow, Fabricated Mistake Guard, Strict Stage-2 ----
    def test_V26_P0_05_P1_02_zero_mistake_evidence_guard_and_strict_stage2(self) -> None:
        self._enable_mock_keys()
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Value investing basics.", "title": "P05"}).json()
        uid = u["id"]
        q_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "Why do you like moats?", "purpose": "followup"})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u = self.client.post(f"/api/topics/{uid}/questions", json={}).json()
        q_id = u["snapshot"]["chat"]["turns"][-1]["id"]
        self.client.post(f"/api/topics/{uid}/turns", json={"question_id": q_id, "text": "A strong moat helps a business protect its profits over time."})

        # P0-05 (a): Zero-mistake pack returns 200 no_mistakes=True AND allows generating evening script!
        zero_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({"targets": [], "stage1_items": [], "stage2_items": []}),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=zero_llm):
            r_zero = self.client.post(f"/api/topics/{uid}/practice/start", json={"force": False})
        self.assertEqual(r_zero.status_code, 200, r_zero.text)
        self.assertTrue(r_zero.json()["practice"]["no_mistakes"])

        ev_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_zh": "聊聊商业护城河",
                "context_zh": "承接刚才对话",
                "used_phrases": [],
                "sentences": [
                    {"en": "Earlier today I was reading about why long-term investors care so much about business moats.", "zh": "今天读到长期投资者为什么看重护城河。", "highlight": ""},
                    {"en": "In our chat, I said a strong moat helps a company protect its profits over time.", "zh": "刚才聊到强护城河能帮公司长期守住利润。", "highlight": ""},
                    {"en": "Without that kind of edge, competitors usually show up fast and squeeze the margins.", "zh": "没有这种优势，竞争对手很快就会进来压低利润率。", "highlight": ""},
                    {"en": "Which company do you think has the strongest moat right now?", "zh": "你觉得现在哪家公司护城河最深？", "highlight": ""},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ev_llm):
            r_ev = self.client.post(f"/api/topics/{uid}/practice/evening-script", json={})
        self.assertEqual(r_ev.status_code, 200, r_ev.text)
        self.assertGreaterEqual(r_ev.json()["evening_script"]["word_count"], 28)

        # P0-05 (b): Fabricated wrong_example NOT in learner turns must NOT pollute weakness_events!
        fab_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "targets": [{
                    "id": "t_fab",
                    "wrong_example": "I go to school yesterday by feets",
                    "correct_form": "went on foot",
                    "rule_zh": "虚构的错误",
                    "category": "grammar",
                }],
                "stage1_items": [
                    {"id": "s1_fab", "target_id": "t_fab", "kind": "fill", "scene_zh": "走路去。", "prompt_en": "I ____.", "answer": "went on foot", "full_sentence": "I went on foot.", "hint_zh": "步行"},
                    {"id": "s1_fab2", "target_id": "t_fab", "kind": "fill", "scene_zh": "昨天走路去。", "prompt_en": "She ____ yesterday.", "answer": "went on foot", "full_sentence": "She went on foot yesterday.", "hint_zh": "步行"},
                ],
                "stage2_items": [
                    {"id": "s2_fab", "target_id": "t_fab", "target_phrase": "went on foot", "scene_zh": "我走路去学校。", "model_example": "I went to school on foot.", "helper_words": []},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=fab_llm):
            r_fab = self.client.post(f"/api/topics/{uid}/practice/start", json={"force": True, "reset": True})
        self.assertEqual(r_fab.status_code, 200, r_fab.text)
        fab_t = r_fab.json()["practice"]["targets"][0]
        self.assertFalse(fab_t.get("verified_mistake"))
        conn = storage.get_conn()
        try:
            ev_rows = conn.execute("SELECT * FROM weakness_events WHERE unit_id = ?", (uid,)).fetchall()
        finally:
            conn.close()
        self.assertEqual(len(ev_rows), 0)

        # P1-02: Stage-2 missing explicit `passed` / `grammar_clean` boolean MUST be rejected!
        bad_s2_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({"feedback_zh": "looks fine"}),  # missing passed & grammar_clean booleans!
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=bad_s2_llm):
            s2_res = coach.check_stage2_drill_sentence(
                target_phrase="for sale",
                target_rule_zh="出售用 for sale",
                scene_zh="这辆车在卖。",
                learner_answer="I like tea.",
                level="B1+",
                settings={"gemini_api_key": "k"},
            )
        self.assertFalse(s2_res["ok"])

    # ---- V2.6 Regression 4: P1-05 + P1-06 Vocab Word-Boundary Matching & Offline Feed Honesty ----
    def test_V26_P1_05_P1_06_vocab_boundary_and_offline_feed_honesty(self) -> None:
        self._enable_mock_keys()
        from backend.topics import daily_feeds

        # P1-05 (a): `store` must NOT falsely match `"I love this story."`, while `"stores"` DOES match!
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "A local store closed.", "title": "P105"}).json()
        uid = u["id"]
        q_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "What did you think?", "purpose": "followup"})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u = self.client.post(f"/api/topics/{uid}/questions", json={}).json()
        q_id = u["snapshot"]["chat"]["turns"][-1]["id"]

        # Add `store` to reading_vocab
        vid = "v_test_store_1"
        conn = storage.get_conn()
        try:
            conn.execute(
                """
                INSERT INTO reading_vocab (id, word, word_key, zh, unit_id, added_day, status, created_at, updated_at)
                VALUES (?, 'store', 'store', '商店', ?, '2026-12-28', 'to_learn', '2026-12-28T00:00:00Z', '2026-12-28T00:00:00Z')
                """,
                (vid, uid),
            )
            conn.commit()
        finally:
            conn.close()

        # Learner says "story" -> must NOT count as using "store"!
        t1 = self.client.post(f"/api/topics/{uid}/turns", json={"question_id": q_id, "text": "I love this story."})
        self.assertEqual(t1.status_code, 200)
        self.assertEqual(t1.json()["turn"].get("used_vocab_words", []), [])

        # Next turn learner says "stores" -> SHOULD match "store"!
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u2 = self.client.post(f"/api/topics/{uid}/questions", json={"after_turn_id": t1.json()["turn"]["id"]}).json()
        q2_id = u2["snapshot"]["chat"]["turns"][-1]["id"]
        t2 = self.client.post(f"/api/topics/{uid}/turns", json={"question_id": q2_id, "text": "Many local stores stayed open."})
        self.assertEqual(t2.status_code, 200)
        matched_ids = [v["id"] for v in t2.json()["turn"].get("used_vocab_words", [])]
        self.assertIn(vid, matched_ids)

        # P1-05 (b): Unverified from_article=True in scaffold is stripped
        san = coach._sanitize_turn_scaffold(
            {
                "chunks": [{"phrase": "In my view, ...", "meaning_zh": "在我看来……", "tag_zh": "观点"}],
                "words": [
                    {"word": "store", "zh": "商店", "from_article": True},
                    {"word": "unicorn", "zh": "独角兽", "from_article": True},
                ],
            },
            article_unknown_words=[{"word": "store", "zh": "商店"}],
        )
        self.assertIsNotNone(san)
        by_w = {v["word"]: v["from_article"] for v in san["words"]}
        self.assertTrue(by_w["store"])
        self.assertFalse(by_w["unicorn"])

        # P1-06: Offline curated fallback sets published_on=None (honest date, not fake today)
        with mock.patch("backend.topics.daily_feeds._fetch_one_feed", return_value=[]):
            fb = daily_feeds.get_daily_picks(level="B1+", min_minutes=4, max_minutes=6, refresh=True)
        self.assertTrue(fb["offline_fallback"])
        self.assertGreater(len(fb["items"]), 0)
        self.assertIsNone(fb["items"][0]["published_on"])

    # ---- Official OpenAI SDK: model listing, reasoning model compatibility, rate-limit test, local token/cost tracking ----
    def test_official_openai_models_usage_and_rate_limits(self) -> None:
        from types import SimpleNamespace
        from backend.plugins import llm_client

        # Save OpenAI API key + Admin key and verify masking
        r_set = self.client.put(
            "/api/settings",
            json={
                "values": {
                    "llm_provider": "openai",
                    "openai_api_key": "sk-proj-test1234567890",
                    "openai_admin_key": "sk-admin-test9876543210",
                    "openai_model": "gpt-6.3-mini",
                }
            },
        )
        self.assertEqual(r_set.status_code, 200)
        pub = r_set.json()
        self.assertTrue(pub["configured"]["openai"])
        self.assertTrue(pub["configured"]["openai_admin"])
        self.assertIn("••••", pub["values"]["openai_api_key"])
        self.assertIn("••••", pub["values"]["openai_admin_key"])

        # 1) Model listing filters out non-chat models and dynamically sorts newest versions (gpt-6.x > gpt-5.x > gpt-4.x) first
        fake_models = [
            SimpleNamespace(id="text-embedding-3-small"),
            SimpleNamespace(id="whisper-1"),
            SimpleNamespace(id="tts-1-hd"),
            SimpleNamespace(id="gpt-4o-2024-08-06"),
            SimpleNamespace(id="gpt-4.1-mini"),
            SimpleNamespace(id="gpt-5-mini"),
            SimpleNamespace(id="gpt-6.3"),
            SimpleNamespace(id="gpt-6.3-mini"),
            SimpleNamespace(id="o4-mini"),
        ]
        fake_client = mock.MagicMock()
        fake_client.models.list.return_value = fake_models
        with mock.patch("backend.plugins.llm_client._build_openai_client", return_value=fake_client):
            r_models = self.client.get("/api/settings/openai-models")
        self.assertEqual(r_models.status_code, 200)
        md = r_models.json()
        self.assertTrue(md["ok"])
        ids = [m["id"] for m in md["models"]]
        self.assertEqual(ids[0], "gpt-6.3-mini")
        self.assertEqual(ids[1], "gpt-6.3")
        self.assertIn("gpt-5-mini", ids)
        self.assertIn("o4-mini", ids)
        self.assertNotIn("text-embedding-3-small", ids)
        self.assertNotIn("whisper-1", ids)
        self.assertNotIn("tts-1-hd", ids)

        # 2) Reasoning model omits temperature and records real token usage; test endpoint returns rate limits
        fake_parsed = SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="已通"))],
            usage=SimpleNamespace(prompt_tokens=120, completion_tokens=30),
        )
        fake_raw = mock.MagicMock()
        fake_raw.parse.return_value = fake_parsed
        fake_raw.headers = {
            "x-ratelimit-limit-requests": "500",
            "x-ratelimit-remaining-requests": "499",
            "x-ratelimit-limit-tokens": "200000",
            "x-ratelimit-remaining-tokens": "199850",
        }
        fake_client.chat.completions.with_raw_response.create.return_value = fake_raw
        with mock.patch("backend.plugins.llm_client._build_openai_client", return_value=fake_client):
            r_test = self.client.post("/api/settings/test", json={"provider": "openai"})
        self.assertEqual(r_test.status_code, 200)
        td = r_test.json()
        self.assertTrue(td["ok"])
        self.assertIn("RPM 499/500", td["message"])
        # Verify temperature was NOT sent for gpt-5-mini reasoning model
        called_kwargs = fake_client.chat.completions.with_raw_response.create.call_args.kwargs
        self.assertNotIn("temperature", called_kwargs)

        # 3) Usage endpoint reports local tokens/cost + official org monthly cost when Admin Key is set
        fake_org_resp = mock.MagicMock(
            status_code=200,
            json=lambda: {"data": [{"results": [{"amount": {"value": 1.2345}}]}]},
        )
        with mock.patch("backend.plugins.llm_client.httpx.get", return_value=fake_org_resp):
            r_usage = self.client.get("/api/settings/openai-usage")
        self.assertEqual(r_usage.status_code, 200)
        ud = r_usage.json()
        self.assertTrue(ud["ok"])
        self.assertEqual(ud["local_usage"]["today"]["total_tokens"], 150)
        self.assertGreater(ud["local_usage"]["today"]["est_cost_usd"], 0)
        self.assertEqual(ud["org_status"], "ok")
        self.assertAlmostEqual(ud["org_month_cost_usd"], 1.2345, places=4)

    # ---- V2.8 Spoken Blocks Credible Mastery, Personal Blocks, Want-Speak Vocab & ④ Tonight Speak ----
    def test_spoken_blocks_intent_favorites_and_proficiency(self) -> None:
        self._enable_mock_keys()

        # 1) GET /api/spoken-blocks returns categorized blocks with micro-examples
        r0 = self.client.get("/api/spoken-blocks")
        self.assertEqual(r0.status_code, 200)
        d0 = r0.json()
        self.assertTrue(d0["ok"])
        self.assertGreaterEqual(len(d0["items"]), 30)
        self.assertEqual(len(d0["moves"]), 5)
        self.assertTrue(all(it.get("example_en") for it in d0["items"]))

        # 2) Toggle favorite & create personal block
        rf = self.client.post("/api/spoken-blocks/boils_down_to/favorite")
        self.assertEqual(rf.status_code, 200)
        self.assertTrue(rf.json()["is_favorite"])
        self.assertIn("boils_down_to", topics_db.list_favorite_unmastered_block_ids(limit=4))

        rp = self.client.post(
            "/api/spoken-blocks/personal",
            json={"phrase": "I'm not sure it's worth ...", "meaning_zh": "不确定值不值得", "source_note": "对话收藏"},
        )
        self.assertEqual(rp.status_code, 200)
        pb_id = rp.json()["item"]["id"]

        # 3) Incomplete fragment "It depends on." MUST be rejected!
        self.assertEqual(coach.match_spoken_blocks_in_text("It depends on."), [])
        self.assertIn("how_does_work", coach.match_spoken_blocks_in_text("How does the new plan work for teams?"))

        # 4) Assisted typing with prompt visible across 3 days NEVER promotes past 'assisted' (会借用)
        u = self.client.post("/api/topics", json={"kind": "paste", "input": "Moat discussion.", "title": "Blocks"}).json()
        uid = u["id"]
        q_llm = {"ok": True, "provider": "gemini", "model": "gemini-3.8-flash", "text": json.dumps({"reply": "What matters most here?", "purpose": "followup"})}
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_llm):
            u = self.client.post(f"/api/topics/{uid}/questions", json={}).json()
        q_id = u["snapshot"]["chat"]["turns"][-1]["id"]

        t_res = self.client.post(
            f"/api/topics/{uid}/turns",
            json={
                "question_id": q_id,
                "text": "To be honest, it really boils down to trust and execution.",
                "scaffold_visible": True,
                "revealed_block_ids": ["boils_down_to", "to_be_honest"],
            },
        )
        self.assertEqual(t_res.status_code, 200, t_res.text)
        used_ids = t_res.json()["turn"].get("used_block_ids", [])
        self.assertIn("to_be_honest", used_ids)
        self.assertIn("boils_down_to", used_ids)

        conn = storage.get_conn()
        try:
            # Even 2 more assisted days MUST stay at 'assisted'
            topics_db.record_spoken_block_uses_in_conn(conn, ["boils_down_to"], "2026-12-29", unit_id=uid, independent=False, is_voice=False)
            topics_db.record_spoken_block_uses_in_conn(conn, ["boils_down_to"], "2026-12-30", unit_id=uid, independent=False, is_voice=False)
            conn.commit()
        finally:
            conn.close()
        r1 = self.client.get("/api/spoken-blocks").json()
        by_id = {b["id"]: b for b in r1["items"]}
        self.assertEqual(by_id["boils_down_to"]["mastery_level"], "assisted")
        self.assertIn(pb_id, by_id)

        # 5) Independent voice usage across 3 distinct days & 2 topics promotes to 'mastered' (已内化)
        conn = storage.get_conn()
        try:
            topics_db.record_spoken_block_uses_in_conn(conn, ["boils_down_to"], "2026-12-29", unit_id=uid, independent=True, is_voice=True)
            topics_db.record_spoken_block_uses_in_conn(conn, ["boils_down_to"], "2026-12-30", unit_id="u_other_topic", independent=True, is_voice=True)
            topics_db.record_spoken_block_uses_in_conn(conn, ["boils_down_to"], "2026-12-31", unit_id="u_other_topic", independent=True, is_voice=True)
            conn.commit()
        finally:
            conn.close()
        r2 = self.client.get("/api/spoken-blocks").json()
        by_id2 = {b["id"]: b for b in r2["items"]}
        self.assertEqual(by_id2["boils_down_to"]["mastery_level"], "mastered")

        # 6) ④ Tonight Speak works on a read-only unit (0 chat turns!)
        u_read = self.client.post("/api/topics", json={"kind": "paste", "input": "Netflix raised prices again after strong growth.", "title": "Netflix"}).json()
        ruid = u_read["id"]
        ts_start_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_zh": "今晚开口 · Netflix 涨价",
                "prompt_zh": "如果你是 Netflix 的长期股东，你支持它再次涨价吗？说说你的判断和理由。",
                "help_layers": {
                    "idea_zh": "想想涨价后多少老用户会流失。",
                    "frame_zh": "可以说「我觉得可以，但这取决于……」",
                    "starter_en": "It really depends on ...",
                },
                "twist_en": "Actually, a cheaper rival just launched a similar plan, and our survey last week had surprising results.",
                "twist_zh": "对手刚推出更便宜方案，上周调研结果挺意外。",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ts_start_llm):
            r_ts = self.client.post(f"/api/topics/{ruid}/tonight/start", json={"force": False})
        self.assertEqual(r_ts.status_code, 200, r_ts.text)
        self.assertIn("Netflix", r_ts.json()["tonight_speak"]["prompt_zh"])

        ts_eval_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "clear": True, "has_fix": True, "verdict_zh": "观点很清楚。",
                "original_span": "depends of", "fixed_span": "depends on",
                "reason_zh": "depend 固定搭配 on。", "asked_followup": True,
                "partner_reply_en": "Over 40% of respondents said they would stay if ad-free quality stays high.",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ts_eval_llm):
            r_ev1 = self.client.post(
                f"/api/topics/{ruid}/tonight/evaluate",
                json={"phase": "initial", "text": "I think it depends of how many users leave.", "used_voice": True, "help_level": 0},
            )
            r_ev2 = self.client.post(
                f"/api/topics/{ruid}/tonight/evaluate",
                json={"phase": "followup", "text": "In that case, what did the survey actually find?", "used_voice": True, "help_level": 0},
            )
        self.assertEqual(r_ev1.status_code, 200, r_ev1.text)
        self.assertEqual(r_ev2.status_code, 200, r_ev2.text)
        self.assertTrue(r_ev2.json()["attempt"]["feedback"]["asked_followup"])
        self.assertIn("40%", r_ev2.json()["attempt"]["feedback"]["partner_reply_en"])

    # ---- V2.8.1 Regression Suite: All P0/P1 Learning-Loop Fixes ----
    def test_V281_learning_loop_fixes(self) -> None:
        self._enable_mock_keys()

        # 1) ALL 35 UNIVERSAL_SPOKEN_BLOCKS self-examples MUST match their own ID!
        unmatched = []
        for blk in coach.UNIVERSAL_SPOKEN_BLOCKS:
            hits = coach.match_spoken_blocks_in_text(blk["example_en"])
            if blk["id"] not in hits:
                unmatched.append((blk["id"], blk["example_en"], hits))
        self.assertEqual(unmatched, [], f"Self-examples failed to match: {unmatched}")

        # Short natural spoken utterances match; incomplete / malformed collocations rejected!
        self.assertIn("how_does_work", coach.match_spoken_blocks_in_text("How does it work?"))
        self.assertIn("depends_on", coach.match_spoken_blocks_in_text("It depends on the price."))
        self.assertEqual(coach.match_spoken_blocks_in_text("It depends on."), [])
        self.assertNotIn("depends_on", coach.match_spoken_blocks_in_text("It depends on to our customers."))

        # 2) Topic A (3 voice days) + Topic B (typed only) MUST stay at 'spoken', NOT 'mastered'!
        conn = storage.get_conn()
        try:
            topics_db.record_spoken_block_uses_in_conn(conn, ["depends_on"], "2026-12-28", unit_id="u_A", independent=True, is_voice=True)
            topics_db.record_spoken_block_uses_in_conn(conn, ["depends_on"], "2026-12-29", unit_id="u_A", independent=True, is_voice=True)
            topics_db.record_spoken_block_uses_in_conn(conn, ["depends_on"], "2026-12-30", unit_id="u_A", independent=True, is_voice=True)
            # Topic B typed only!
            topics_db.record_spoken_block_uses_in_conn(conn, ["depends_on"], "2026-12-31", unit_id="u_B", independent=True, is_voice=False)
            conn.commit()
        finally:
            conn.close()
        st_map = topics_db.get_all_spoken_block_stats()
        self.assertEqual(st_map["depends_on"]["mastery_level"], "spoken")

        # 3) Evening script includes tonight_speak.initial_attempt even with 0 daytime chat turns,
        #    AND tonight mistake records into weakness_events, AND stale session_id returns 409, AND phase='reaction' works!
        u_read = self.client.post("/api/topics", json={"kind": "paste", "input": "A software company wants to raise prices again.", "title": "Price Hike"}).json()
        ruid = u_read["id"]
        ts1_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_zh": "今晚开口 · 涨价判断",
                "prompt_zh": "你支持这家公司现在涨价吗？",
                "help_layers": {"idea_zh": "想想客户流失", "frame_zh": "取决于……", "starter_en": "It depends on ..."},
                "twist_en": "We ran a quick survey last week and the results were surprising.",
                "twist_zh": "上周调研结果很意外。",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ts1_llm):
            r_ts1 = self.client.post(f"/api/topics/{ruid}/tonight/start", json={"force": False})
        self.assertEqual(r_ts1.status_code, 200)
        ts1_id = r_ts1.json()["tonight_speak"]["id"]

        ev_err_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "clear": True, "has_fix": True, "verdict_zh": "大意清楚，改一处介词。",
                "original_span": "depends on to", "fixed_span": "depends on",
                "reason_zh": "depend on 后直接接名词或从句，不加 to。", "asked_followup": True,
                "partner_reply_en": "Half of our users said they might switch.",
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ev_err_llm):
            r_init = self.client.post(
                f"/api/topics/{ruid}/tonight/evaluate",
                json={
                    "phase": "initial",
                    "session_id": ts1_id,
                    "text": "I would wait until September because retail sales are stronger and it depends on to users.",
                    "used_voice": True,
                    "help_level": 0,
                    "saw_demo": False,
                },
            )
        self.assertEqual(r_init.status_code, 200, r_init.text)
        # Error span 'depends on to' must NOT award depends_on credit!
        self.assertNotIn("depends_on", r_init.json()["attempt"]["used_block_ids"])
        # Verified tonight mistake MUST enter weakness_events!
        conn = storage.get_conn()
        try:
            wk_ev = conn.execute("SELECT * FROM weakness_events WHERE unit_id = ?", (ruid,)).fetchall()
        finally:
            conn.close()
        self.assertGreaterEqual(len(wk_ev), 1)

        # Evening script generation MUST receive the September opinion from tonight_speak.initial_attempt!
        captured_prompts: list[str] = []
        ev_script_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "title_zh": "今晚 30 秒口语示范",
                "context_zh": "基于你的 September 观点",
                "used_phrases": [],
                "sentences": [
                    {"en": "I would actually wait until September before raising prices again.", "zh": "我会等到九月再涨价。", "highlight": ""},
                    {"en": "Retail sales are usually much stronger then, so fewer customers will leave.", "zh": "九月零售旺季，客户流失会少很多。", "highlight": ""},
                    {"en": "It really depends on how sensitive users are right now.", "zh": "主要看用户现在对价格有多敏感。", "highlight": ""},
                ],
            }),
        }
        def _capture_ev(prompt: str, *args, **kwargs):
            captured_prompts.append(prompt)
            return ev_script_llm

        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=_capture_ev):
            r_es = self.client.post(f"/api/topics/{ruid}/practice/evening-script", json={"force": True})
        self.assertEqual(r_es.status_code, 200, r_es.text)
        self.assertTrue(any("September" in p for p in captured_prompts))

        # Reaction 3rd step works!
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ev_err_llm):
            r_react = self.client.post(
                f"/api/topics/{ruid}/tonight/evaluate",
                json={"phase": "reaction", "session_id": ts1_id, "text": "In that case, I would hold off for now.", "used_voice": True, "help_level": 0},
            )
        self.assertEqual(r_react.status_code, 200, r_react.text)
        self.assertIsNotNone(r_react.json()["tonight_speak"].get("reaction_attempt"))

        # Force new prompt archives previous session into tonight_history AND rejects stale session_id with 409!
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ts1_llm):
            r_ts2 = self.client.post(f"/api/topics/{ruid}/tonight/start", json={"force": True})
        self.assertEqual(r_ts2.status_code, 200)
        self.assertGreaterEqual(len(r_ts2.json()["unit"]["snapshot"]["practice"].get("tonight_history") or []), 1)
        r_stale = self.client.post(
            f"/api/topics/{ruid}/tonight/evaluate",
            json={"phase": "initial", "session_id": ts1_id, "text": "Late stale answer.", "used_voice": True, "help_level": 0},
        )
        self.assertEqual(r_stale.status_code, 409)
        self.assertEqual(r_stale.json()["detail"]["code"], "STALE_TONIGHT_SESSION")

        # 4) Personal favorite block enters new-topic scaffold AND cross-topic want_speak=1 vocab increments recall!
        rp = self.client.post("/api/spoken-blocks/personal", json={"phrase": "I would hold off on ...", "meaning_zh": "先观望"}).json()
        pb_id = rp["item"]["id"]
        conn = storage.get_conn()
        try:
            conn.execute(
                """
                INSERT INTO reading_vocab (id, word, word_key, zh, unit_id, added_day, status, want_speak, created_at, updated_at)
                VALUES ('v_switch_1', 'switch', 'switch', '切换', ?, '2026-12-30', 'to_learn', 1, '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')
                """,
                (ruid,),
            )
            conn.commit()
        finally:
            conn.close()

        u_new = self.client.post("/api/topics", json={"kind": "paste", "input": "AI data center capex debate.", "title": "AI Capex"}).json()
        nuid = u_new["id"]
        q_new_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "reply": "Would you invest in AI infrastructure now?",
                "purpose": "followup",
                "scaffold": {"chunk_ids": ["to_be_honest", "my_worry_is"], "words": [{"word": "switch", "zh": "切换", "from_article": True}]},
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=q_new_llm):
            u_q = self.client.post(f"/api/topics/{nuid}/questions", json={"daily_mode": True}).json()
        last_coach = u_q["snapshot"]["chat"]["turns"][-1]
        sc_chunk_ids = [c.get("id") for c in (last_coach.get("scaffold") or {}).get("chunks") or []]
        self.assertIn(pb_id, sc_chunk_ids)

        # Learner uses `switch` in new topic -> increments recalled_count!
        t_sw = self.client.post(
            f"/api/topics/{nuid}/turns",
            json={"question_id": last_coach["id"], "text": "I would hold off on buying because users might switch fast."},
        )
        self.assertEqual(t_sw.status_code, 200)
        conn = storage.get_conn()
        try:
            rc = conn.execute("SELECT recalled_count FROM reading_vocab WHERE id='v_switch_1'").fetchone()["recalled_count"]
        finally:
            conn.close()
        self.assertEqual(rc, 1)

    # ---- V2.8.1 Workflow Connectors: Custom 30s Spoken Script Paste + Direct Paste-to-Chat ----
    def test_V281_custom_evening_script_and_direct_paste_chat(self) -> None:
        self._enable_mock_keys()

        # 1) Direct paste-to-chat (Chinese + English Gemini summary, 0 LLM calls on create & NO /prepare call!)
        gemini_summary = "今天看了 Gemini 总结的微软云业务分析：Azure AI capex is surging, raising margin questions."
        with mock.patch("backend.plugins.llm_client.generate_text") as m_create_llm:
            u_direct = self.client.post(
                "/api/topics",
                json={"kind": "paste", "input": gemini_summary, "title": "微软云业务分析", "daily_entry": "article"},
            ).json()
            self.assertEqual(m_create_llm.call_count, 0)
        duid = u_direct["id"]
        self.assertEqual(u_direct["snapshot"]["source"]["raw_text"], gemini_summary)

        captured_q_prompts: list[str] = []
        q_open_llm = {
            "ok": True, "provider": "gemini", "model": "gemini-3.8-flash",
            "text": json.dumps({
                "reply": "You just read about Azure's AI spending surge. Are you worried about margins?",
                "purpose": "opening",
                "scaffold": {"chunk_ids": ["my_worry_is", "depends_on"], "words": [{"word": "margin", "zh": "利润率"}]},
            }),
        }
        def _cap_q(prompt: str, *args, **kwargs):
            captured_q_prompts.append(prompt)
            return q_open_llm

        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=_cap_q):
            r_open = self.client.post(f"/api/topics/{duid}/questions", json={"daily_mode": True})
        self.assertEqual(r_open.status_code, 200, r_open.text)
        # Verbatim pasted Gemini summary MUST reach the LLM prompt even without reading!
        self.assertTrue(any("Azure AI capex is surging" in p for p in captured_q_prompts))

        # 2) Custom 30s spoken English script paste (0 LLM calls!)
        custom_30s = (
            "To be honest, I'm not worried about the short-term margin dip. "
            "It really depends on whether enterprise customers keep renewing their AI contracts. "
            "If switching costs stay high, the spending should pay off."
        )
        with mock.patch("backend.plugins.llm_client.generate_text") as m_llm:
            r_custom = self.client.put(
                f"/api/topics/{duid}/practice/evening-script/custom",
                json={"text": custom_30s, "title_zh": "我的微软 30s 观点"},
            )
            self.assertEqual(m_llm.call_count, 0)
        self.assertEqual(r_custom.status_code, 200, r_custom.text)
        es = r_custom.json()["evening_script"]
        self.assertEqual(es["source"], "custom")
        self.assertEqual(len(es["sentences"]), 3)
        self.assertEqual(es["sentences"][0]["id"], "es_1")
        self.assertGreaterEqual(es["word_count"], 25)

        # Speakable text resolver resolves both full script & single sentence for TTS/Studio!
        fresh_u = topics_db.get_unit(duid)
        full_resolved, _ = topic_service._resolve_speakable_text(fresh_u["snapshot"], "evening_full", "evening_script")
        sent1_resolved, _ = topic_service._resolve_speakable_text(fresh_u["snapshot"], "es_1", "evening_script")
        self.assertIn("switching costs", full_resolved)
        self.assertIn("margin dip", sent1_resolved)

        # Validation guards: >700 chars -> 422, <5 words -> 422, stale pack_id -> 409
        r_long = self.client.put(
            f"/api/topics/{duid}/practice/evening-script/custom",
            json={"text": "word " * 160},
        )
        self.assertEqual(r_long.status_code, 422)
        self.assertEqual(r_long.json()["detail"]["code"], "CUSTOM_SCRIPT_TOO_LONG")

        r_short = self.client.put(
            f"/api/topics/{duid}/practice/evening-script/custom",
            json={"text": "Too short."},
        )
        self.assertEqual(r_short.status_code, 422)
        self.assertEqual(r_short.json()["detail"]["code"], "CUSTOM_SCRIPT_TOO_SHORT")

        r_stale_pk = self.client.put(
            f"/api/topics/{duid}/practice/evening-script/custom",
            json={"text": custom_30s, "pack_id": "pk_wrong_stale"},
        )
        self.assertEqual(r_stale_pk.status_code, 409)
        self.assertEqual(r_stale_pk.json()["detail"]["code"], "STALE_PRACTICE_PACK")

        # 3) Always-on Help Me live chat co-pilot prefers OpenAI when configured, supports mixed drafts,
        #    and surfaces surgical `inline_fix` ONLY when wrong_span actually exists in the user's draft!
        storage.save_settings({"openai_api_key": "sk-test-key", "openai_model": "gpt-6.2-sol", "llm_provider": "gemini"})
        seen_providers: list[str] = []
        assist_llm = {
            "ok": True,
            "provider": "openai",
            "model": "gpt-6.2-sol",
            "text": json.dumps({
                "mode": "mixed_rescue",
                "quick_tip_zh": "表达「挑剔地选朋友」地道说法是 be picky about choosing friends。",
                "inline_fix": {
                    "wrong_span": "we 挑剔选朋友",
                    "fixed_span": "we are picky about choosing friends",
                    "reason_zh": "直接把中文片段换成地道搭配",
                },
                "phrases": [
                    {"en": "be picky about choosing friends", "zh": "在交朋友上挑剔", "how_zh": "接在 we are 后面"},
                    {"en": "save emotional energy", "zh": "节省情绪精力", "how_zh": "动词短语"},
                ],
                "natural_sentence": "What happens if we are picky about choosing friends to save emotional energy?",
                "natural_zh": "如果我们在交朋友上挑剔一点来节省情绪精力会怎样？",
                "alt_angles": [{"label_zh": "反问对方", "en": "Where do you draw the line?"}],
            }),
        }
        def _cap_assist(prompt: str, settings: dict, **kwargs):
            seen_providers.append(str(settings.get("llm_provider")))
            return assist_llm

        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=_cap_assist):
            r_hlp = self.client.post(
                f"/api/topics/{duid}/chat-assist",
                json={"draft": "What happens if we 挑剔选朋友"},
            )
        self.assertEqual(r_hlp.status_code, 200, r_hlp.text)
        self.assertEqual(seen_providers, ["openai"])
        hlp = r_hlp.json()["assist"]
        self.assertEqual(hlp["mode"], "mixed_rescue")
        self.assertEqual(len(hlp["phrases"]), 2)
        self.assertIn("picky about choosing friends", hlp["natural_sentence"])
        self.assertIsNotNone(hlp.get("inline_fix"))
        self.assertEqual(hlp["inline_fix"]["wrong_span"], "we 挑剔选朋友")
        self.assertEqual(hlp["inline_fix"]["fixed_span"], "we are picky about choosing friends")

        # Fabricated wrong_span NOT present in draft MUST be rejected (inline_fix -> None)
        hallucinated_llm = {
            "ok": True,
            "provider": "openai",
            "model": "gpt-6.2-sol",
            "text": json.dumps({
                "mode": "polish_draft",
                "quick_tip_zh": "这句已经很自然。",
                "inline_fix": {
                    "wrong_span": "nonexistent typo span",
                    "fixed_span": "fixed span",
                    "reason_zh": "幻觉片段",
                },
                "phrases": [{"en": "in the long run", "zh": "从长期看", "how_zh": "放句首或句尾"}],
                "natural_sentence": "In the long run, high switching costs protect margins.",
                "natural_zh": "从长期看，高切换成本能保护利润率。",
                "alt_angles": [],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=hallucinated_llm):
            r_hlp2 = self.client.post(
                f"/api/topics/{duid}/chat-assist",
                json={"draft": "High switching costs protect margins."},
            )
        self.assertEqual(r_hlp2.status_code, 200, r_hlp2.text)
        self.assertIsNone(r_hlp2.json()["assist"].get("inline_fix"))

        # 4) Tab assist rescues flow into POST /turns AND surface as verified `from_tab_assist` targets in 3A/3B
        #    even when the learner's final sent sentence is 100% spotless English!
        u_now = topics_db.get_unit(duid)
        last_q_id = [t for t in u_now["snapshot"]["chat"]["turns"] if t.get("role") == "coach"][-1]["id"]
        r_turn_rescue = self.client.post(
            f"/api/topics/{duid}/turns",
            json={
                "question_id": last_q_id,
                "text": "I'm used to seeing the same restaurant owner every week, so I'm just a regular.",
                "assist_rescues": [
                    {
                        "kind": "inline_fix",
                        "before": "used to see",
                        "after": "used to seeing",
                        "reason_zh": "习惯做某事用 be used to + doing",
                    },
                    {
                        "kind": "phrase_rescue",
                        "before": "",
                        "after": "just a regular",
                        "reason_zh": "只是个常客",
                    },
                ],
            },
        )
        self.assertEqual(r_turn_rescue.status_code, 200, r_turn_rescue.text)
        saved_turn = r_turn_rescue.json()["turn"]
        self.assertEqual(len(saved_turn.get("assist_rescues") or []), 2)

        prac_prompts: list[str] = []
        prac_llm = {
            "ok": True,
            "provider": "openai",
            "model": "gpt-6.2-sol",
            "text": json.dumps({
                "targets": [
                    {
                        "id": "t_1",
                        "turn_id": saved_turn["id"],
                        "from_tab_assist": True,
                        "wrong_example": "used to see",
                        "correct_form": "be used to + -ing",
                        "category": "pattern",
                        "rule_zh": "习惯做某事用 be used to doing。",
                        "source_quote": saved_turn["raw"],
                        "source_fix": saved_turn["raw"],
                    },
                    {
                        "id": "t_2",
                        "turn_id": saved_turn["id"],
                        "from_tab_assist": True,
                        "wrong_example": "",
                        "correct_form": "just a regular",
                        "category": "collocation",
                        "rule_zh": "常客、老主顾直接说 a regular。",
                        "source_quote": saved_turn["raw"],
                        "source_fix": saved_turn["raw"],
                    },
                ],
                "stage1_items": [
                    {
                        "target_id": "t_1",
                        "kind": "fill",
                        "scene_zh": "我习惯每天早上喝咖啡。",
                        "prompt_en": "I'm ______ coffee every morning.",
                        "wrong_word": "",
                        "hint_zh": "be used to 后面接动词 -ing",
                        "answer": "used to drinking",
                        "acceptable_answers": ["used to drinking"],
                        "full_sentence": "I'm used to drinking coffee every morning.",
                        "explanation_zh": "习惯做某事用 be used to + doing。",
                    },
                    {
                        "target_id": "t_2",
                        "kind": "fill",
                        "scene_zh": "我只是这家店的常客。",
                        "prompt_en": "I'm ______ at this cafe.",
                        "wrong_word": "",
                        "hint_zh": "常客",
                        "answer": "just a regular",
                        "acceptable_answers": ["just a regular", "a regular"],
                        "full_sentence": "I'm just a regular at this cafe.",
                        "explanation_zh": "a regular 表示常客。",
                    },
                ],
                "stage2_items": [
                    {
                        "target_id": "t_1",
                        "target_phrase": "be used to + -ing",
                        "scene_zh": "我习惯早起上班。",
                        "helper_words": [],
                        "model_example": "I'm used to waking up early for work.",
                    },
                    {
                        "target_id": "t_2",
                        "target_phrase": "just a regular",
                        "scene_zh": "我只是那家餐厅的常客。",
                        "helper_words": [],
                        "model_example": "I'm just a regular at that restaurant.",
                    },
                ],
            }),
        }
        def _cap_prac(prompt: str, *args, **kwargs):
            prac_prompts.append(prompt)
            return prac_llm

        with mock.patch("backend.plugins.llm_client.generate_text", side_effect=_cap_prac):
            r_prac = self.client.post(f"/api/topics/{duid}/practice/start", json={"force": True, "reset": True})
        self.assertEqual(r_prac.status_code, 200, r_prac.text)
        self.assertTrue(any("<tab_assist_rescues>" in p and "used to seeing" in p for p in prac_prompts))
        ptargets = r_prac.json()["practice"]["targets"]
        self.assertEqual(len(ptargets), 2)
        self.assertTrue(all(t.get("from_tab_assist") for t in ptargets))
        self.assertTrue(all(t.get("verified_mistake") for t in ptargets))
        self.assertEqual(ptargets[0]["source_turn_id"], saved_turn["id"])

        # 5) Progressive transferable Evening Blueprint: 30s -> 45s rotates away from previous framework_id!
        ev_bp_30 = {
            "ok": True,
            "provider": "openai",
            "model": "gpt-6.2-sol",
            "text": json.dumps({
                "title_zh": "熟面孔的边界感",
                "context_zh": "用 4 步可迁移大纲组织观点。",
                "transfer_example_zh": "同样适合聊：投资估值、换工作或职场边界。",
                "used_phrases": ["To be honest", "used to seeing", "just a regular"],
                "sentences": [
                    {"step_zh": "亮立场", "frame_en": "To be honest, I don't think ...", "en": "To be honest, I don't think seeing someone often makes them a close friend.", "zh": "坦白说常见面不等于真朋友", "highlight": "To be honest"},
                    {"step_zh": "举例子", "frame_en": "For example, I'm used to ...", "en": "For example, I'm used to seeing the same restaurant owner every week as just a regular.", "zh": "比如习惯每周见餐馆老板", "highlight": "used to seeing"},
                    {"step_zh": "转折补充", "frame_en": "That said, ...", "en": "That said, I'd still miss his familiar face if the shop closed.", "zh": "话虽如此关门了还是会想念", "highlight": "That said"},
                    {"step_zh": "收束落点", "frame_en": "At the end of the day, ...", "en": "At the end of the day, as long as both sides feel comfortable, that boundary works fine.", "zh": "说到底双方舒服就够了", "highlight": "At the end of the day"},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ev_bp_30):
            r_ev1 = self.client.post(f"/api/topics/{duid}/practice/evening-script", json={"force": True, "duration_tier": "30s"})
        self.assertEqual(r_ev1.status_code, 200, r_ev1.text)
        ev1 = r_ev1.json()["evening_script"]
        self.assertEqual(ev1["duration_tier"], "30s")
        self.assertTrue(ev1.get("framework_id"))
        self.assertGreaterEqual(len(ev1.get("reusable_frames") or []), 3)

        ev_bp_45 = {
            "ok": True,
            "provider": "openai",
            "model": "gpt-6.2-sol",
            "text": json.dumps({
                "title_zh": "进阶 45 秒分析框架",
                "context_zh": "多加一层原因与顾虑，练习更饱满的 45 秒表达。",
                "transfer_example_zh": "同样适合聊：科技股估值、AI 资本开支或新产品评估。",
                "used_phrases": ["On the one hand", "The downside is that", "used to seeing"],
                "sentences": [
                    {"step_zh": "点出两难", "frame_en": "On the one hand, ...", "en": "On the one hand, modern city life gives us plenty of privacy and freedom to choose our circle.", "zh": "一方面现代生活给了隐私和自由", "highlight": "On the one hand"},
                    {"step_zh": "一边好处", "frame_en": "What I like about it is ...", "en": "What I like about it is that I can just be a regular at a local diner without awkward small talk.", "zh": "我喜欢当常客不用尴尬寒暄", "highlight": "What I like about it is"},
                    {"step_zh": "日常表现", "frame_en": "Usually, I'm used to ...", "en": "Usually, I'm used to seeing the same faces every week and simply nodding hello on my way out.", "zh": "平时习惯每周见熟面孔点点头", "highlight": "used to seeing"},
                    {"step_zh": "隐藏代价", "frame_en": "The downside is that ...", "en": "The downside is that when everyone keeps a polite wall up, it gets much harder to build deeper ties.", "zh": "代价是很难建立深层关系", "highlight": "The downside is that"},
                    {"step_zh": "个人取舍", "frame_en": "Personally, I'd rather ...", "en": "Personally, I'd rather keep a few real friends and stay politely distant with everyone else.", "zh": "个人宁可留几个真朋友", "highlight": "Personally, I'd rather"},
                ],
            }),
        }
        with mock.patch("backend.plugins.llm_client.generate_text", return_value=ev_bp_45):
            r_ev2 = self.client.post(f"/api/topics/{duid}/practice/evening-script", json={"force": True, "duration_tier": "45s"})
        self.assertEqual(r_ev2.status_code, 200, r_ev2.text)
        ev2 = r_ev2.json()["evening_script"]
        self.assertEqual(ev2["duration_tier"], "45s")
        self.assertNotEqual(ev2["framework_id"], ev1["framework_id"])

        # 6) Explicit provider='gemini_tts' routes evening speech directly to Gemini 3.8 TTS (Schedar)
        gem_wav = storage.AUDIO_DIR / "tts_gem_test.wav"
        gem_wav.parent.mkdir(parents=True, exist_ok=True)
        gem_wav.write_bytes(_make_wav_bytes(1.6))
        mock_gem_tts = {
            "ok": True,
            "provider": "gemini_tts",
            "model_id": "gemini-3.8-flash-lite-tts",
            "voice": "Schedar",
            "filename": gem_wav.name,
            "path": str(gem_wav),
            "duration_sec": 1.6,
            "rate": 1.0,
            "cached": False,
            "word_timings": [],
        }
        with mock.patch("backend.plugins.gemini_tts.synthesize_speech", return_value=mock_gem_tts) as m_gtts:
            r_gsp = self.client.post(
                f"/api/topics/{duid}/speech",
                json={"source_id": "evening_full", "variant": "evening_script", "provider": "gemini_tts"},
            )
        self.assertEqual(r_gsp.status_code, 200, r_gsp.text)
        m_gtts.assert_called_once()
        gsp = r_gsp.json()
        self.assertEqual(gsp["provider"], "gemini_tts")
        self.assertEqual(gsp["voice"], "Schedar")


if __name__ == "__main__":
    unittest.main(verbosity=2)
