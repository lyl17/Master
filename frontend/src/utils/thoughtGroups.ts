import type { AzureWord } from "../types";

export type FadeLevel = "full" | "groups" | "cloze" | "hidden";

export const FADE_LEVEL_ORDER: FadeLevel[] = ["full", "groups", "cloze", "hidden"];

export const FADE_LEVEL_LABELS: Record<FadeLevel, string> = {
  full: "完整",
  groups: "意群",
  cloze: "填空",
  hidden: "盲听",
};

const WEAK_CLOZE_WORDS = new Set([
  "a", "an", "the", "to", "of", "in", "on", "at", "for", "with", "from",
  "by", "as", "into", "about", "that", "this", "it", "is", "are", "was",
  "were", "be", "been", "am", "do", "does", "did", "have", "has", "had",
  "will", "would", "can", "could", "should", "may", "might", "and", "or",
  "but", "if", "so", "than", "then", "you", "your", "i", "me", "my", "we",
  "us", "our", "he", "him", "his", "she", "her", "they", "them", "their",
  "gonna", "wanna", "gotta", "just",
]);

export interface ThoughtGroup {
  index: number;
  startWordIdx: number;
  endWordIdx: number;
  startSec: number;
  endSec: number;
  text: string;
}

export function isWeakClozeWord(word: string): boolean {
  const clean = (word || "").toLowerCase().replace(/[^a-z0-9']+/g, "");
  return WEAK_CLOZE_WORDS.has(clean);
}

/**
 * Split Azure timestamped words into natural Thought Groups (意群)
 * using punctuation boundaries OR inter-word pauses >= 0.25s.
 */
export function buildThoughtGroups(
  words: AzureWord[] | undefined,
  transcript: string,
  refDuration: number
): ThoughtGroup[] {
  if (!words || words.length === 0) {
    // Fallback: split transcript text roughly by punctuation so Echo / fading still works
    const chunks = transcript
      .split(/(?<=[,.;!?—])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (chunks.length === 0) return [];
    const perDur = refDuration > 0 ? refDuration / chunks.length : 3;
    return chunks.map((text, idx) => ({
      index: idx,
      startWordIdx: 0,
      endWordIdx: 0,
      startSec: Number((idx * perDur).toFixed(2)),
      endSec: Number(((idx + 1) * perDur).toFixed(2)),
      text,
    }));
  }

  const groups: ThoughtGroup[] = [];
  let startIdx = 0;

  for (let i = 0; i < words.length; i++) {
    const cur = words[i];
    const next = words[i + 1];
    const curEnd = cur.offset_sec + cur.duration_sec;
    const gap = next ? next.offset_sec - curEnd : 999;
    const len = i - startIdx + 1;
    const endsWithPunct = /[,.;!?:—]$/.test(cur.word);

    // Split on punctuation, pause >= 0.25s, or overly long run (> 8 words)
    if (!next || endsWithPunct || (gap >= 0.25 && len >= 2) || len >= 8) {
      const slice = words.slice(startIdx, i + 1);
      groups.push({
        index: groups.length,
        startWordIdx: startIdx,
        endWordIdx: i,
        startSec: Number(slice[0].offset_sec.toFixed(2)),
        endSec: Number(
          Math.max(
            slice[0].offset_sec + 0.25,
            slice[slice.length - 1].offset_sec + slice[slice.length - 1].duration_sec
          ).toFixed(2)
        ),
        text: slice.map((w) => w.word).join(" "),
      });
      startIdx = i + 1;
    }
  }

  return groups;
}

/**
 * Format plain text according to progressive fade level (for Echo modal & fallback transcript).
 */
export function formatTextByFadeLevel(text: string, level: FadeLevel): string {
  if (level === "hidden") return "";
  if (level === "cloze") {
    return text
      .split(/\s+/)
      .map((token) => (isWeakClozeWord(token) ? "___" : token))
      .join(" ");
  }
  return text;
}
