export interface StressSplit {
  before: string;
  stressed: string;
  after: string;
  syllableCount: number;
  stressedIndex: number;
}

// Match multi-character IPA diphthongs / r-colored / long vowels before single vowels
const IPA_VOWEL_RE =
  /(?:eɪ|aɪ|ɔɪ|aʊ|oʊ|ɪr|ɛr|ʊr|ɔːr|ɑːr|ɜːr|ər|ɝ|ɚ|iː|uː|ɑː|ɔː|ɜː|[iɪeɛæɑɔoʊuʌə])/g;

/**
 * Split a multi-syllable IPA string around its primary stressed syllable (`ˈ`).
 * Returns null for single-syllable words or IPA without `ˈ`.
 */
export function splitIpaPrimaryStress(rawIpa: string): StressSplit | null {
  const ipa = (rawIpa || "").replace(/^\/|\/$/g, "").trim();
  if (!ipa) return null;
  const markIdx = ipa.indexOf("ˈ");
  if (markIdx < 0) return null;

  const vowels: { start: number; end: number }[] = [];
  IPA_VOWEL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IPA_VOWEL_RE.exec(ipa)) !== null) {
    vowels.push({ start: m.index, end: m.index + m[0].length });
  }
  if (vowels.length < 2) return null;

  const stressedIndex = vowels.findIndex((v) => v.start >= markIdx);
  if (stressedIndex < 0) return null;

  const stressedVowel = vowels[stressedIndex];
  const nextVowel = vowels[stressedIndex + 1];

  let endPos = ipa.length;
  if (nextVowel) {
    const gap = ipa.slice(stressedVowel.end, nextVowel.start);
    const sepIdx = gap.search(/[ˌ.]/);
    if (sepIdx >= 0) {
      endPos = stressedVowel.end + sepIdx;
    } else if (gap.length >= 2) {
      // Keep coda consonants with stressed syllable, leave 1 onset consonant for next syllable
      // Keep common digraphs (tʃ, dʒ) intact as onset when possible
      const tail2 = gap.slice(-2);
      const onsetLen = tail2 === "tʃ" || tail2 === "dʒ" ? 2 : 1;
      endPos = Math.max(stressedVowel.end, nextVowel.start - onsetLen);
    } else if (gap.length === 1) {
      // Short lax vowel (ɪ, ɛ, æ, ʌ, ʊ) usually pulls a single consonant into its coda (e.g. ˈhæpənɪŋ -> hæp)
      const vText = ipa.slice(stressedVowel.start, stressedVowel.end);
      const isLax = ["ɪ", "ɛ", "æ", "ʌ", "ʊ"].includes(vText);
      endPos = isLax ? nextVowel.start : stressedVowel.end;
    } else {
      endPos = stressedVowel.end;
    }
  }

  const before = ipa.slice(0, markIdx).replace(/[ˈ]/g, "");
  const stressed = ipa.slice(markIdx + 1, endPos).replace(/[ˈ]/g, "");
  const after = ipa.slice(endPos).replace(/[ˈ]/g, "");
  if (!stressed) return null;

  return {
    before,
    stressed,
    after,
    syllableCount: vowels.length,
    stressedIndex,
  };
}

/**
 * Find orthography vowel nuclei in an English word (handling silent final -e and -le).
 */
function findSpellingVowelGroups(word: string): { start: number; end: number }[] {
  const lower = word.toLowerCase();
  const raw: { start: number; end: number }[] = [];
  const re = /[aeiouy]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lower)) !== null) {
    // Leading 'y' before a vowel is a consonant (e.g. "yellow", "you")
    if (m.index === 0 && m[0].startsWith("y") && m[0].length > 1) {
      raw.push({ start: m.index + 1, end: m.index + m[0].length });
    } else if (m.index === 0 && m[0] === "y") {
      continue;
    } else {
      raw.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  if (raw.length <= 1) return raw;

  // Drop silent trailing 'e' unless preceded by consonant + 'l' (e.g. "little", "possible")
  const last = raw[raw.length - 1];
  if (
    last.end === lower.length &&
    lower.slice(last.start, last.end) === "e" &&
    last.start >= 2
  ) {
    const prevChar = lower[last.start - 1];
    const prev2 = lower[last.start - 2];
    const isSyllabicLe = prevChar === "l" && !/[aeiouy]/.test(prev2);
    if (!isSyllabicLe) {
      raw.pop();
    }
  }
  return raw;
}

/**
 * Split a multi-syllable English word around its primary stressed syllable,
 * cross-checked strictly against the word's IPA syllable count.
 * Returns null whenever orthography doesn't cleanly match IPA (safety-first: never mis-underline!).
 */
export function splitWordPrimaryStress(word: string, rawIpa: string): StressSplit | null {
  const cleanWord = (word || "").trim();
  if (!cleanWord || cleanWord.length < 4 || /[^a-zA-Z]/.test(cleanWord)) return null;

  const ipaSplit = splitIpaPrimaryStress(rawIpa);
  if (!ipaSplit || ipaSplit.syllableCount < 2) return null;

  const groups = findSpellingVowelGroups(cleanWord);
  // Strict safety check: only underline English spelling when syllable counts match exactly!
  if (groups.length !== ipaSplit.syllableCount) return null;

  const k = ipaSplit.stressedIndex;
  if (k < 0 || k >= groups.length) return null;

  const cur = groups[k];
  const prev = k > 0 ? groups[k - 1] : null;
  const next = k + 1 < groups.length ? groups[k + 1] : null;

  // Determine syllable start
  let sylStart = 0;
  if (prev) {
    const gap = cur.start - prev.end;
    if (gap <= 1) {
      sylStart = prev.end;
    } else {
      // Leave 1 onset consonant (or 2 for common blends like th/sh/ch/ph/tr/pr/cr/gr/st)
      const tail2 = cleanWord.slice(cur.start - 2, cur.start).toLowerCase();
      const onset = /^(th|sh|ch|ph|wh|tr|dr|pr|br|cr|gr|fr|pl|bl|cl|gl|fl|st|sp|sk)$/.test(tail2)
        ? 2
        : 1;
      sylStart = Math.max(prev.end, cur.start - onset);
    }
  }

  // Determine syllable end
  let sylEnd = cleanWord.length;
  if (next) {
    const gap = next.start - cur.end;
    if (gap === 0) {
      sylEnd = cur.end;
    } else if (gap === 1) {
      // Keep single consonant if followed by suffix like -ing / -en / -er / -al or short vowel
      const vLen = cur.end - cur.start;
      sylEnd = vLen === 1 ? next.start : cur.end;
    } else {
      const tail2 = cleanWord.slice(next.start - 2, next.start).toLowerCase();
      const onset = /^(th|sh|ch|ph|wh|tr|dr|pr|br|cr|gr|fr|pl|bl|cl|gl|fl|st|sp|sk)$/.test(tail2)
        ? 2
        : 1;
      sylEnd = Math.max(cur.end, next.start - onset);
    }
  }

  const before = cleanWord.slice(0, sylStart);
  const stressed = cleanWord.slice(sylStart, sylEnd);
  const after = cleanWord.slice(sylEnd);
  if (!stressed || stressed === cleanWord) return null;

  return {
    before,
    stressed,
    after,
    syllableCount: ipaSplit.syllableCount,
    stressedIndex: k,
  };
}
