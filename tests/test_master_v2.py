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
from backend.topics import coach, reading, scheduler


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
                u = self.client.post(f"/api/topics/{u['id']}/questions", json={"after_turn_id": last_turn_id}).json()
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
