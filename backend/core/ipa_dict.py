from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

# Legal English two- and three-consonant syllable onsets (Maximal Onset Principle)
_VALID_ONSETS_2 = {
    "pl", "pr", "bl", "br", "tr", "dr", "kl", "kr", "gl", "gr",
    "fl", "fr", "θr", "ʃr", "tw", "dw", "kw", "gw", "sw", "θw",
    "sp", "st", "sk", "sm", "sn", "sf", "sl",
    "pj", "bj", "tj", "dj", "kj", "gj", "fj", "vj", "mj", "nj", "hj",
}
_VALID_ONSETS_3 = {"spl", "spr", "str", "skr", "skw", "spj", "stj", "skj"}

# Colloquial contractions / overrides not reliably listed in CMUdict
_OVERRIDES: dict[str, str] = {
    "a": "ə",
    "an": "ən",
    "and": "ənd",
    "the": "ðə",
    "of": "əv",
    "to": "tuː",
    "gonna": "ˈɡʌnə",
    "wanna": "ˈwɑːnə",
    "gotta": "ˈɡɑːtə",
    "kinda": "ˈkaɪndə",
    "sorta": "ˈsɔːrtə",
    "lotsa": "ˈlɑːtsə",
    "there's": "ðɛrz",
    "can't": "kænt",
    "grandfather": "ˈɡrændˌfɑːðər",
    "grandmother": "ˈɡrændˌmʌðər",
    "father": "ˈfɑːðər",
    "mother": "ˈmʌðər",
    "brother": "ˈbrʌðər",
    "office": "ˈɑːfɪs",
    "around": "əˈraʊnd",
}

_VOWEL_BASES = {"AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW"}

_CONS_MAP = {
    "B": "b",
    "CH": "tʃ",
    "D": "d",
    "DH": "ð",
    "F": "f",
    "G": "ɡ",  # IPA U+0261
    "HH": "h",
    "JH": "dʒ",
    "K": "k",
    "L": "l",
    "M": "m",
    "N": "n",
    "NG": "ŋ",
    "P": "p",
    "R": "r",
    "S": "s",
    "SH": "ʃ",
    "T": "t",
    "TH": "θ",
    "V": "v",
    "W": "w",
    "Y": "j",
    "Z": "z",
    "ZH": "ʒ",
}


@lru_cache(maxsize=1)
def _load_cmu() -> dict[str, list[list[str]]]:
    try:
        import cmudict
        return cmudict.dict()
    except Exception:
        return {}


def _arpabet_vowel_to_ipa(base: str, stress: str) -> str:
    stressed = stress in ("1", "2")
    if base == "AA":
        return "ɑː" if stressed else "ɑ"
    if base == "AE":
        return "æ"
    if base == "AH":
        return "ʌ" if stressed else "ə"
    if base == "AO":
        return "ɔː" if stressed else "ɔ"
    if base == "AW":
        return "aʊ"
    if base == "AY":
        return "aɪ"
    if base == "EH":
        return "ɛ"
    if base == "ER":
        return "ɜːr" if stressed else "ər"
    if base == "EY":
        return "eɪ"
    if base == "IH":
        return "ɪ"
    if base == "IY":
        return "iː" if stressed else "i"
    if base == "OW":
        return "oʊ"
    if base == "OY":
        return "ɔɪ"
    if base == "UH":
        return "ʊ"
    if base == "UW":
        return "uː" if stressed else "u"
    return base.lower()


def _arpabet_to_ipa(phones: list[str]) -> str:
    """Convert a CMUdict ARPAbet phoneme list into Cambridge-style American IPA with stress marks."""
    # Parse into (ipa, is_vowel, stress)
    tokens: list[tuple[str, bool, str]] = []
    vowel_count = 0
    for p in phones:
        m = re.match(r"^([A-Z]+)([012]?)$", p)
        if not m:
            continue
        base, stress = m.group(1), m.group(2)
        if base in _VOWEL_BASES:
            vowel_count += 1
            tokens.append((_arpabet_vowel_to_ipa(base, stress), True, stress))
        else:
            tokens.append((_CONS_MAP.get(base, base.lower()), False, ""))

    if not tokens:
        return ""

    # Single-syllable words omit stress marks (Cambridge Dictionary convention)
    if vowel_count <= 1:
        return "".join(tok for tok, _, _ in tokens)

    # Locate syllable boundaries using Maximal Onset Principle
    vowel_indices = [i for i, (_, is_v, _) in enumerate(tokens) if is_v]
    stress_marks: dict[int, str] = {}

    for v_pos, v_idx in enumerate(vowel_indices):
        stress = tokens[v_idx][2]
        if stress not in ("1", "2"):
            continue
        mark = "ˈ" if stress == "1" else "ˌ"
        if v_pos == 0:
            stress_marks[0] = mark
            continue
        prev_v = vowel_indices[v_pos - 1]
        cluster = [tokens[i][0] for i in range(prev_v + 1, v_idx)]
        onset_len = 0
        if len(cluster) >= 3 and "".join(cluster[-3:]) in _VALID_ONSETS_3:
            onset_len = 3
        elif len(cluster) >= 2 and "".join(cluster[-2:]) in _VALID_ONSETS_2:
            onset_len = 2
        elif len(cluster) >= 1:
            # Avoid putting /ŋ/ as an onset consonant
            onset_len = 0 if cluster[-1] == "ŋ" else 1
        mark_idx = v_idx - onset_len
        stress_marks[mark_idx] = mark

    out: list[str] = []
    for i, (ipa, _, _) in enumerate(tokens):
        if i in stress_marks:
            out.append(stress_marks[i])
        out.append(ipa)
    return "".join(out)


def _norm_key(word: str) -> str:
    return re.sub(r"^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$", "", (word or "").lower())


@lru_cache(maxsize=8192)
def word_to_ipa(word: str) -> str | None:
    """Return authoritative Cambridge-style American IPA for a word, or None if unknown."""
    key = _norm_key(word)
    if not key:
        return None
    if key in _OVERRIDES:
        return _OVERRIDES[key]

    cmu = _load_cmu()
    entries = cmu.get(key)
    if entries:
        return _arpabet_to_ipa(entries[0])

    # Try hyphenated / apostrophe fallback (e.g. "decision-making")
    if "-" in key:
        parts = [word_to_ipa(p) for p in key.split("-") if p]
        if parts and all(parts):
            return "-".join(parts)  # type: ignore[arg-type]
    if key.endswith("'s") and key[:-2] in cmu:
        base_ipa = _arpabet_to_ipa(cmu[key[:-2]][0])
        return f"{base_ipa}z"
    return None


def enrich_azure_words_with_ipa(
    azure: dict[str, Any] | None,
    ref_azure: dict[str, Any] | None = None,
    word_alignment: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """
    Attach:
      1. `canonical_ipa` (authoritative CMUdict -> Cambridge-style US IPA with ˈ/ˌ and ː)
      2. `phonemes[p].ref_score` (from cached ref_azure) so UI never falsely paints
         a word red when Azure's own dictionary gave the native speaker a low score
         (e.g. grandfather /ɔ/ = 22 on REF!).
    """
    if not azure or not azure.get("enabled") or not azure.get("words"):
        return azure

    ref_words = (ref_azure.get("words") or []) if (ref_azure and ref_azure.get("enabled")) else []
    align_by_u = {
        int(p["user_idx"]): p
        for p in (word_alignment or [])
        if p.get("user_idx") is not None
    }

    for u_idx, w in enumerate(azure["words"]):
        c_ipa = word_to_ipa(w.get("word", ""))
        if c_ipa:
            w["canonical_ipa"] = c_ipa

        # Attach ref_score per aligned phoneme when reference Azure cache exists
        pair = align_by_u.get(u_idx)
        r_idx = pair["ref_idx"] if pair else None
        if r_idx is not None and 0 <= r_idx < len(ref_words):
            rw = ref_words[r_idx]
            r_phs = rw.get("phonemes") or []
            u_phs = w.get("phonemes") or []
            w["ref_word_score"] = rw.get("accuracy_score")
            for p_idx, up in enumerate(u_phs):
                if p_idx < len(r_phs):
                    rp = r_phs[p_idx]
                    if (rp.get("phoneme") or "").strip() == (up.get("phoneme") or "").strip():
                        up["ref_score"] = rp.get("accuracy_score")

    return azure
