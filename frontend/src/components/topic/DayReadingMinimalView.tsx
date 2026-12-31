import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  MoreHorizontal,
  Pause,
  PenLine,
  Play,
  PlusCircle,
  Volume2,
  X,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { AudioFocusController } from "../../hooks/useAudioFocus";
import type { DayPackVocabItem, ReadingSentence, ReadingVocabItem, TopicUnit } from "../../types/topics";

interface DayReadingMinimalViewProps {
  unit: TopicUnit;
  audioFocus: AudioFocusController;
  hideTopBar?: boolean;
  onUnitUpdated: (u: TopicUnit) => void;
  onBackToday: () => void;
  onTalkAboutThis: () => void;
  onOpenFullReading: () => void;
  onError: (err: unknown, retry?: () => Promise<void> | void) => void;
}

type ActiveSheet = null | "writing" | "transcript" | "vocab";

interface TextSpan {
  start: number;
  end: number;
  kind: "writing" | "unknown" | "vocab";
  vocab?: DayPackVocabItem;
  unknownItem?: ReadingVocabItem;
}

export const DayReadingMinimalView: React.FC<DayReadingMinimalViewProps> = ({
  unit,
  audioFocus,
  hideTopBar = false,
  onUnitUpdated,
  onBackToday,
  onTalkAboutThis,
  onOpenFullReading,
  onError,
}) => {
  const reading = unit.snapshot.reading;
  const daily = unit.snapshot.daily;
  const pack = daily?.pack;
  const writingHighlight = pack?.writing || null;
  const vocabList = pack?.vocab || [];
  const spokenList = pack?.spoken || [];
  const writeAudit = daily?.write_audit;
  const savedItems = unit.snapshot.saved_items || [];

  const [sheet, setSheet] = useState<ActiveSheet>(null);
  const [showVocabHints, setShowVocabHints] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loadingPack, setLoadingPack] = useState(false);
  const [writingInputOpen, setWritingInputOpen] = useState(false);
  const [writingDraft, setWritingDraft] = useState("");
  const [submittingWrite, setSubmittingWrite] = useState(false);
  const [savingExpr, setSavingExpr] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [playingNotice, setPlayingNotice] = useState<string | null>(null);

  // User-marked unknown words for this article (synced with reading_vocab table!)
  const [unitUnknowns, setUnitUnknowns] = useState<ReadingVocabItem[]>([]);
  const [markingUnknown, setMarkingUnknown] = useState(false);
  const [batchAddingAi, setBatchAddingAi] = useState(false);

  // Active tapped vocab state (either pre-annotated, user-marked, or on-demand lookup)
  const [activeVocab, setActiveVocab] = useState<DayPackVocabItem | null>(null);
  const [activeVocabSentence, setActiveVocabSentence] = useState("");
  const [vocabLoading, setVocabLoading] = useState(false);
  const [vocabErr, setVocabErr] = useState<string | null>(null);
  const [localVocabCache, setLocalVocabCache] = useState<Record<string, DayPackVocabItem>>({});

  const contactSentRef = useRef<string | null>(null);
  const seenSidsRef = useRef<Set<string>>(new Set());
  const articleBodyRef = useRef<HTMLDivElement | null>(null);
  const explainReqIdRef = useRef(0);
  const autoPackAttemptedRef = useRef<string | null>(null);
  const unitRef = useRef(unit);
  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  // Load user's saved unknown words for this unit so underlines & count persist across sessions
  useEffect(() => {
    let active = true;
    topicsApi
      .listVocab({ unit_id: unit.id, status: "to_learn" })
      .then((res) => {
        if (active) setUnitUnknowns(res.items || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [unit.id]);

  // Quietly pre-generate daytime dual-difficulty pack (+ vocab underlines) in background
  useEffect(() => {
    if (!reading?.sentences?.length) return;
    if (pack && pack.status !== "insufficient" && (pack.spoken?.length || 0) === 4 && pack.vocab !== undefined) return;
    const key = `${unit.id}:${reading.version}:v2`;
    if (autoPackAttemptedRef.current === key) return;
    autoPackAttemptedRef.current = key;
    setLoadingPack(true);
    const sids = reading.sentences.slice(0, 16).map((s) => s.id);
    topicsApi
      .generateDayPack(unit.id, { reading_version: reading.version || 1, source_ids: sids }, unit.revision)
      .then((updated) => onUnitUpdated(updated))
      .catch(() => {})
      .finally(() => setLoadingPack(false));
  }, [unit.id, reading?.version, pack?.id, pack?.vocab]);

  useEffect(() => {
    return () => {
      audioFocus.stopPlayback();
    };
  }, [audioFocus.stopPlayback]);

  // P1-07 fix: track ONLY sentences actually visible in viewport via IntersectionObserver!
  useEffect(() => {
    if (!reading?.sentences?.length || !articleBodyRef.current) return;
    seenSidsRef.current = new Set();
    const sentSet = new Set<string>();
    const flushVisible = () => {
      const pending = Array.from(seenSidsRef.current).filter((id) => !sentSet.has(id));
      if (pending.length === 0) return;
      pending.forEach((id) => sentSet.add(id));
      topicsApi
        .recordExposure(unit.id, {
          view: "day_read",
          source_ids: pending,
          source_hash: pack?.source_hash,
        })
        .catch(() => {});
    };

    let flushTimer: number | null = null;
    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              let added = false;
              for (const ent of entries) {
                if (ent.isIntersecting) {
                  const sid = (ent.target as HTMLElement).dataset.sid;
                  if (sid && !seenSidsRef.current.has(sid)) {
                    seenSidsRef.current.add(sid);
                    added = true;
                  }
                }
              }
              if (added && flushTimer === null) {
                flushTimer = window.setTimeout(() => {
                  flushTimer = null;
                  flushVisible();
                }, 1200);
              }
            },
            { threshold: 0.35 }
          )
        : null;

    if (observer) {
      const nodes = articleBodyRef.current.querySelectorAll<HTMLElement>("[data-sid]");
      nodes.forEach((el) => observer.observe(el));
    }

    return () => {
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      observer?.disconnect();
      flushVisible();
    };
  }, [unit.id, reading?.version, pack?.source_hash]);

  const paragraphs = useMemo(() => {
    const map = new Map<number, ReadingSentence[]>();
    for (const s of reading?.sentences || []) {
      const list = map.get(s.paragraph) || [];
      list.push(s);
      map.set(s.paragraph, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [reading?.sentences]);

  const showToast = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2600);
  };

  const ensureDayPack = async (): Promise<TopicUnit | null> => {
    if (pack && pack.status !== "insufficient" && spokenList.length === 4) return unitRef.current;
    if (loadingPack) return null;
    setLoadingPack(true);
    try {
      const cur = unitRef.current;
      const sids = (cur.snapshot.reading?.sentences || []).slice(0, 16).map((s) => s.id);
      const updated = await topicsApi.generateDayPack(
        cur.id,
        { reading_version: cur.snapshot.reading?.version || 1, source_ids: sids },
        cur.revision
      );
      onUnitUpdated(updated);
      return updated;
    } catch (err) {
      onError(err, () => void ensureDayPack());
      return null;
    } finally {
      setLoadingPack(false);
    }
  };

  const demoKey = pack?.id ? `day-demo:${pack.id}` : `day-demo:${unit.id}`;
  const isDemoPlaying = audioFocus.playingKey === demoKey;

  const handleTogglePlayDemo = async () => {
    setPlayingNotice(null);
    if (isDemoPlaying) {
      audioFocus.stopPlayback();
      return;
    }
    if (sheet === "writing" || sheet === "vocab") setSheet(null);

    const readyUnit = await ensureDayPack();
    const activePack = readyUnit?.snapshot.daily?.pack;
    if (!activePack || activePack.status === "insufficient" || !activePack.spoken?.length) {
      setPlayingNotice("这篇文章暂未生成聊天示范。");
      return;
    }
    const fullDemoText = activePack.spoken.map((x) => x.text).join(" ");
    const playKey = `day-demo:${activePack.id}`;

    topicsApi
      .recordExposure(readyUnit.id, {
        view: "day_play",
        source_hash: activePack.source_hash,
        played: "started",
      })
      .catch(() => {});

    if (readyUnit.capabilities?.tts_ready) {
      await audioFocus.playAsync(
        playKey,
        async () => {
          try {
            const res = await topicsApi.synthesizeSpeech(readyUnit.id, {
              source_id: `day_${activePack.id}`,
              variant: "day_demo",
              voice: readyUnit.capabilities?.default_voice,
            });
            return res.audio_url;
          } catch {
            setPlayingNotice("设备朗读（未启用云端美音或暂不可用）");
            return null;
          }
        },
        { browserFallbackText: fullDemoText }
      );
    } else {
      setPlayingNotice("设备朗读");
      audioFocus.speakBrowser(playKey, fullDemoText);
    }

    topicsApi
      .recordExposure(readyUnit.id, {
        view: "day_play",
        source_hash: activePack.source_hash,
        played: "ended",
      })
      .catch(() => {});
  };

  const handleOpenTranscript = async () => {
    if (sheet === "transcript") {
      setSheet(null);
      return;
    }
    const readyUnit = await ensureDayPack();
    if (!readyUnit?.snapshot.daily?.pack?.spoken?.length) return;
    setSheet("transcript");
    topicsApi
      .recordExposure(readyUnit.id, {
        view: "day_transcript",
        source_hash: readyUnit.snapshot.daily.pack.source_hash,
        transcript_seen: true,
      })
      .catch(() => {});
  };

  const handlePlaySingleDemoSentence = (idx: number, text: string) => {
    if (!pack?.id) return;
    const key = `day-demo:${pack.id}:s${idx}`;
    if (unit.capabilities?.tts_ready) {
      void audioFocus.playAsync(
        key,
        async () => {
          try {
            const res = await topicsApi.synthesizeSpeech(unit.id, {
              source_id: `day_${pack.id}_s${idx}`,
              variant: "day_demo",
              voice: unit.capabilities?.default_voice,
            });
            return res.audio_url;
          } catch {
            return null;
          }
        },
        { browserFallbackText: text }
      );
    } else {
      audioFocus.speakBrowser(key, text);
    }
  };

  const handleOpenPreVocab = (v: DayPackVocabItem, sentText: string) => {
    explainReqIdRef.current += 1;
    setVocabErr(null);
    setVocabLoading(false);
    setActiveVocab(v);
    setActiveVocabSentence(sentText);
    setSheet("vocab");
  };

  const handleLookupAnyWord = async (rawWord: string, sent: ReadingSentence) => {
    const clean = rawWord.replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, "").trim();
    if (!clean || clean.length < 2) return;

    const cacheKey = `${clean.toLowerCase()}|${sent.id}`;
    // Check user-marked unknown words first
    const unk = unitUnknowns.find((u) => u.word_key === clean.toLowerCase() && (!u.sid || u.sid === sent.id));
    if (unk && unk.simple_en) {
      handleOpenPreVocab(
        {
          sid: unk.sid || sent.id,
          word: unk.word,
          ipa: unk.ipa,
          pos: unk.pos,
          simple_en: unk.simple_en,
          example_en: unk.example_en,
          zh: unk.zh,
        },
        unk.context_sentence || sent.text
      );
      return;
    }

    const pre = vocabList.find((v) => v.word.toLowerCase() === clean.toLowerCase() && v.sid === sent.id);
    if (pre) {
      handleOpenPreVocab(pre, sent.text);
      return;
    }
    if (localVocabCache[cacheKey]) {
      handleOpenPreVocab(localVocabCache[cacheKey], sent.text);
      return;
    }

    // P1-07 fix: monotonically increasing request token prevents slow word-A response from overwriting word-B!
    const reqId = ++explainReqIdRef.current;
    setVocabErr(null);
    setActiveVocab({
      sid: sent.id,
      word: clean,
      simple_en: "",
    });
    setActiveVocabSentence(sent.text);
    setSheet("vocab");
    setVocabLoading(true);
    try {
      const res = await topicsApi.explainWord(unit.id, {
        word: clean,
        sentence: sent.text,
        sid: sent.id,
        level: reading?.level || "B1+",
      });
      setLocalVocabCache((prev) => ({ ...prev, [cacheKey]: res.item }));
      if (explainReqIdRef.current === reqId) {
        setActiveVocab(res.item);
        setActiveVocabSentence(sent.text);
      }
    } catch (err) {
      if (explainReqIdRef.current === reqId) {
        setVocabErr(err instanceof Error ? err.message : "暂时无法获取语境释义，请稍后重试。");
      }
    } finally {
      if (explainReqIdRef.current === reqId) {
        setVocabLoading(false);
      }
    }
  };

  // Find matching unknown record for currently open vocab word
  const activeUnknownRecord = useMemo(() => {
    if (!activeVocab) return null;
    const key = activeVocab.word.trim().toLowerCase();
    return unitUnknowns.find((u) => u.word_key === key && (!activeVocab.sid || !u.sid || u.sid === activeVocab.sid)) || null;
  }, [activeVocab, unitUnknowns]);

  const handleMarkActiveUnknown = async () => {
    if (!activeVocab || markingUnknown) return;
    setMarkingUnknown(true);
    try {
      const res = await topicsApi.addUnknownWords(unit.id, [
        {
          word: activeVocab.word,
          sid: activeVocab.sid,
          ipa: activeVocab.ipa || "",
          pos: activeVocab.pos || "",
          simple_en: activeVocab.simple_en || "",
          example_en: activeVocab.example_en || "",
          zh: activeVocab.zh || "",
          context_sentence: activeVocabSentence,
        },
      ]);
      setUnitUnknowns(res.unit_unknown_words);
      showToast(`已将「${activeVocab.word}」标为不认识并加入待学生词本`);
    } catch (err) {
      onError(err);
    } finally {
      setMarkingUnknown(false);
    }
  };

  const handleMarkActiveKnown = async () => {
    if (!activeUnknownRecord || markingUnknown) return;
    setMarkingUnknown(true);
    try {
      await topicsApi.patchVocab(activeUnknownRecord.id, "mastered");
      setUnitUnknowns((prev) => prev.filter((u) => u.id !== activeUnknownRecord.id));
      showToast(`已将「${activeUnknownRecord.word}」标为认识，已取消红线`);
    } catch (err) {
      onError(err);
    } finally {
      setMarkingUnknown(false);
    }
  };

  // 1-click batch add all AI-underlined words in this article that aren't in unitUnknowns yet
  const unaddedAiVocabs = useMemo(() => {
    const knownKeys = new Set(unitUnknowns.map((u) => u.word_key));
    return vocabList.filter((v) => !knownKeys.has(v.word.trim().toLowerCase()));
  }, [vocabList, unitUnknowns]);

  const handleBatchAddAiVocabs = async () => {
    if (unaddedAiVocabs.length === 0 || batchAddingAi) return;
    setBatchAddingAi(true);
    try {
      const sentMap = new Map((reading?.sentences || []).map((s) => [s.id, s.text]));
      const res = await topicsApi.addUnknownWords(
        unit.id,
        unaddedAiVocabs.map((v) => ({
          word: v.word,
          sid: v.sid,
          ipa: v.ipa || "",
          pos: v.pos || "",
          simple_en: v.simple_en || "",
          example_en: v.example_en || "",
          zh: v.zh || "",
          context_sentence: sentMap.get(v.sid) || "",
        }))
      );
      setUnitUnknowns(res.unit_unknown_words);
      showToast(`已将本篇 ${unaddedAiVocabs.length} 个划线词全部加入待学生词本`);
    } catch (err) {
      onError(err);
    } finally {
      setBatchAddingAi(false);
    }
  };

  const handleSaveHighlight = async (pattern: string, meaningZh: string, sid: string, contextSentence: string) => {
    if (savingExpr) return;
    setSavingExpr(true);
    try {
      await topicsApi.saveExpression(unit.id, {
        source_id: sid || "s1",
        intent: "save",
        pattern,
        meaning_zh: meaningZh,
        kind: "chunk",
        context_sentence: contextSentence || pattern,
      });
      const fresh = await topicsApi.getTopic(unit.id);
      onUnitUpdated(fresh);
      showToast("已收藏到记录（不增加额外复习任务）");
    } catch (err) {
      onError(err);
    } finally {
      setSavingExpr(false);
    }
  };

  const handleSubmitDayWrite = async () => {
    if (!pack?.id || !writingDraft.trim() || submittingWrite) return;
    setSubmittingWrite(true);
    try {
      const cur = unitRef.current;
      const updated = await topicsApi.submitRehearsalWriting(
        cur.id,
        [{ prompt_id: "w1", answer: writingDraft.trim() }],
        cur.revision,
        pack.id,
        "day"
      );
      onUnitUpdated(updated);
      setWritingInputOpen(false);
    } catch (err) {
      onError(err);
    } finally {
      setSubmittingWrite(false);
    }
  };

  const renderClickablePlainSegment = (text: string, sent: ReadingSentence, keyPrefix: string) => {
    const tokens = text.split(/([A-Za-z][A-Za-z'-]*)/g);
    return tokens.map((tok, idx) => {
      if (/^[A-Za-z][A-Za-z'-]{1,}$/.test(tok)) {
        return (
          <span
            key={`${keyPrefix}-${idx}`}
            onClick={() => void handleLookupAnyWord(tok, sent)}
            className="cursor-pointer rounded transition hover:bg-slate-100"
            title="点看简单英文解释 / 标为不认识"
          >
            {tok}
          </span>
        );
      }
      return <React.Fragment key={`${keyPrefix}-${idx}`}>{tok}</React.Fragment>;
    });
  };

  // Render sentence with clear non-overlapping priority:
  // 1) Blue solid = 1 writing highlight
  // 2) Rose solid = user-marked unknown words ("不认识" in 待学生词本) — ALWAYS visible!
  // 3) Amber dotted = AI-predicted unfamiliar words (when showVocabHints is ON)
  // 4) Plain clickable words = tap any word for instant simple English lookup & marking
  const renderSentence = (s: ReadingSentence) => {
    const spans: TextSpan[] = [];
    const lowText = s.text.toLowerCase();

    if (writingHighlight && writingHighlight.sid === s.id) {
      const pos = lowText.indexOf(writingHighlight.quote.toLowerCase());
      if (pos >= 0) {
        spans.push({ start: pos, end: pos + writingHighlight.quote.length, kind: "writing" });
      }
    }

    // 2. User-marked unknown words (rose solid underline — clear visual inventory of how many words you don't know!)
    for (const u of unitUnknowns) {
      if (u.sid && u.sid !== s.id) continue;
      const needle = u.word_key;
      if (!needle) continue;
      const pos = lowText.indexOf(needle);
      if (pos < 0) continue;
      const end = pos + u.word.length;
      const overlaps = spans.some((sp) => !(end <= sp.start || pos >= sp.end));
      if (!overlaps) {
        spans.push({ start: pos, end, kind: "unknown", unknownItem: u });
      }
    }

    // 3. AI-predicted unfamiliar vocab words (amber dotted underline)
    if (showVocabHints && vocabList.length > 0) {
      const sentVocabs = vocabList.filter((v) => v.sid === s.id);
      for (const v of sentVocabs) {
        const needle = v.word.toLowerCase();
        if (!needle) continue;
        const pos = lowText.indexOf(needle);
        if (pos < 0) continue;
        const end = pos + v.word.length;
        const overlaps = spans.some((sp) => !(end <= sp.start || pos >= sp.end));
        if (!overlaps) {
          spans.push({ start: pos, end, kind: "vocab", vocab: v });
        }
      }
    }

    spans.sort((a, b) => a.start - b.start);

    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    spans.forEach((sp, idx) => {
      if (sp.start > cursor) {
        nodes.push(
          <React.Fragment key={`${s.id}-p-${idx}`}>
            {renderClickablePlainSegment(s.text.slice(cursor, sp.start), s, `${s.id}-t-${idx}`)}
          </React.Fragment>
        );
      }
      const chunkText = s.text.slice(sp.start, sp.end);
      if (sp.kind === "writing") {
        nodes.push(
          <button
            key={`${s.id}-w-${idx}`}
            type="button"
            onClick={() => {
              setSheet(sheet === "writing" ? null : "writing");
              topicsApi
                .recordExposure(unit.id, {
                  view: "day_writing",
                  source_ids: [s.id],
                  source_hash: pack?.source_hash,
                  writing_seen: true,
                })
                .catch(() => {});
            }}
            className="inline rounded bg-sky-50/90 px-1 py-0.5 text-left text-[#124889] underline decoration-sky-400 decoration-2 underline-offset-4 transition hover:bg-sky-100"
            title="点开看这处原文好句"
          >
            {chunkText}
          </button>
        );
      } else if (sp.kind === "unknown" && sp.unknownItem) {
        const uObj = sp.unknownItem;
        const isActive = sheet === "vocab" && activeVocab?.word.toLowerCase() === uObj.word_key;
        nodes.push(
          <button
            key={`${s.id}-u-${idx}`}
            type="button"
            onClick={() =>
              handleOpenPreVocab(
                {
                  sid: uObj.sid || s.id,
                  word: uObj.word,
                  ipa: uObj.ipa,
                  pos: uObj.pos,
                  simple_en: uObj.simple_en || "Marked as unfamiliar — tap to review.",
                  example_en: uObj.example_en,
                  zh: uObj.zh,
                },
                uObj.context_sentence || s.text
              )
            }
            className={`inline rounded px-0.5 text-left transition border-b-2 border-rose-500 ${
              isActive ? "bg-rose-100 text-rose-950" : "bg-rose-50/75 text-rose-950 hover:bg-rose-100/80"
            }`}
            title="已标为不认识（在待学生词本中）· 点看解释或取消"
          >
            {chunkText}
          </button>
        );
      } else if (sp.kind === "vocab" && sp.vocab) {
        const vObj = sp.vocab;
        const isActive = sheet === "vocab" && activeVocab?.word.toLowerCase() === vObj.word.toLowerCase() && activeVocab?.sid === vObj.sid;
        nodes.push(
          <button
            key={`${s.id}-v-${idx}`}
            type="button"
            onClick={() => handleOpenPreVocab(vObj, s.text)}
            className={`inline rounded px-0.5 text-left transition border-b-2 border-dotted ${
              isActive
                ? "border-amber-600 bg-amber-100/90 text-slate-950"
                : "border-amber-500/80 hover:bg-amber-50/90"
            }`}
            title="AI 预判生词 · 点看简单英文解释并可标为不认识"
          >
            {chunkText}
          </button>
        );
      }
      cursor = sp.end;
    });

    if (cursor < s.text.length) {
      nodes.push(
        <React.Fragment key={`${s.id}-tail`}>
          {renderClickablePlainSegment(s.text.slice(cursor), s, `${s.id}-tail`)}
        </React.Fragment>
      );
    }

    return <span key={s.id}>{nodes} </span>;
  };

  if (!reading) {
    return (
      <div className="mx-auto max-w-[680px] pt-8 text-center text-sm text-slate-500">
        当前材料暂无正文。
        <button type="button" onClick={onBackToday} className="ml-2 text-sky-700 underline">
          返回今天
        </button>
      </div>
    );
  }

  const dayAuditItem = writeAudit?.pack_id === pack?.id ? writeAudit?.items?.[0] : null;
  const isHighlightSaved = Boolean(
    writingHighlight && savedItems.some((it) => it.pattern.toLowerCase() === writingHighlight.quote.toLowerCase())
  );

  // Total unfamiliar count in this article (user-marked + remaining AI-predicted)
  const totalUnfamiliarHint = unitUnknowns.length + unaddedAiVocabs.length;

  return (
    <div className="mx-auto max-w-[1160px] pb-28 lg:pb-12">
      {notice && (
        <div role="status" className="studio-toast rounded-xl border border-sky-200 bg-white px-4 py-2 text-xs font-medium text-sky-800 shadow-lg">
          {notice}
        </div>
      )}

      {/* Minimal immersive header (hidden when unified workspace bar is shown above) */}
      {!hideTopBar && (
        <div className="mb-4 flex items-center justify-between gap-2 text-xs text-slate-500">
          <button
            type="button"
            onClick={() => {
              audioFocus.stopPlayback();
              onBackToday();
            }}
            className="inline-flex min-h-[36px] items-center gap-1 font-medium text-slate-700 hover:text-sky-700"
          >
            <ChevronLeft className="h-4 w-4" />
            今天
          </button>
          <span className="truncate font-medium text-slate-600">{reading.title_zh || unit.title}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowVocabHints((v) => !v)}
              className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition ${
                showVocabHints
                  ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80"
                  : "text-slate-500 hover:bg-slate-200/70"
              }`}
              title={showVocabHints ? "隐藏 AI 虚线提示（你自己标的红线仍保留）" : "显示 AI 虚线提示"}
            >
              {showVocabHints ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              AI 提示
            </button>

            <div className="relative">
              <button
                type="button"
                aria-label="阅读更多选项"
                onClick={() => setMenuOpen((v) => !v)}
                className="grid h-9 w-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-200/70"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-10 z-30 w-44 rounded-xl border border-slate-200 bg-white p-1.5 text-xs shadow-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onTalkAboutThis();
                    }}
                    className="block w-full rounded-lg px-3 py-2 text-left font-medium text-slate-800 hover:bg-slate-50"
                  >
                    现在就聊这篇
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenFullReading();
                    }}
                    className="block w-full rounded-lg px-3 py-2 text-left text-slate-600 hover:bg-slate-50"
                  >
                    切到完整阅读模式
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Desktop 2-column reading workbench: Left comfortable article (~760px) + Right sticky companion (360px) */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Clean reading canvas */}
        <article className="studio-card min-w-0 p-6 sm:p-9">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {unit.snapshot.source.publisher || (reading.origin === "original" ? "原文" : "AI 短文")} ·{" "}
              {reading.level} · 约 {Math.max(1, Math.round((reading.word_count || 0) / 100))} 分钟 · {reading.word_count} 词
            </span>
            {loadingPack && (
              <span className="inline-flex items-center gap-1 text-[11px] text-sky-600">
                <Loader2 className="h-3 w-3 animate-spin" />
                标注生词与示范中…
              </span>
            )}
          </div>

          {/* Live unknown-word counter & 1-click batch add */}
          <div className="flex flex-wrap items-center gap-2">
            {hideTopBar && (
              <button
                type="button"
                onClick={() => setShowVocabHints((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium transition ${
                  showVocabHints
                    ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200/80"
                    : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                }`}
                title={showVocabHints ? "隐藏 AI 虚线提示（你自己标的红线仍保留）" : "显示 AI 虚线提示"}
              >
                {showVocabHints ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                AI 提示
              </button>
            )}
            {(unitUnknowns.length > 0 || unaddedAiVocabs.length > 0) && (
              <>
                <span className="rounded-lg bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200/80">
                  本篇待学 {unitUnknowns.length} 词
                  {unaddedAiVocabs.length > 0 ? ` · 另 ${unaddedAiVocabs.length} 处 AI 提示` : ""}
                </span>
                {unaddedAiVocabs.length > 0 && (
                  <button
                    type="button"
                    disabled={batchAddingAi}
                    onClick={() => void handleBatchAddAiVocabs()}
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50 disabled:opacity-50"
                    title="把 AI 虚线标出的词一次性全部标为不认识并加入待学生词本"
                  >
                    {batchAddingAi ? <Loader2 className="h-3 w-3 animate-spin" /> : <PlusCircle className="h-3 w-3" />}
                    全部加入待学
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <h1 tabIndex={-1} className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900 outline-none sm:text-[28px] sm:leading-tight">
          {reading.title_en || unit.title}
        </h1>

        <div
          ref={articleBodyRef}
          lang="en"
          className="mt-6 space-y-4 text-[18px] leading-[1.85] text-[#23334a]"
          style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}
        >
          {paragraphs.map(([pNum, sents]) => (
            <p key={pNum}>
              {sents.map((s) => (
                <span key={s.id} data-sid={s.id}>
                  {renderSentence(s)}
                </span>
              ))}
            </p>
          ))}
        </div>

        <p className="mt-6 border-t border-slate-100 pt-3.5 text-[11px] text-slate-400">
          <span className="border-b-2 border-rose-500 bg-rose-50/75 px-0.5 text-rose-900">红线词</span>
          {" = "}你标的不认识（已入待学生词本，本篇共 {totalUnfamiliarHint} 处生词线索） ·{" "}
          <span className="border-b-2 border-dotted border-amber-500/80 pb-0.5 text-slate-500">虚线</span>
          {" = "}AI 预判生词 ·{" "}
          <span className="text-sky-700 underline decoration-sky-400">蓝线</span>
          {" = "}原文好句 · 点任意单词在右侧看简单英文解释并标为不认识
        </p>
      </article>

      {/* ==================== DESKTOP RIGHT STICKY COMPANION RAIL ==================== */}
      <aside className="hidden space-y-4 lg:sticky lg:top-20 lg:block">
        {/* Primary Audio Demo + Next Step Controls */}
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs space-y-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingPack}
              onClick={() => void handleTogglePlayDemo()}
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-sky-700 disabled:opacity-50"
            >
              {loadingPack ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : isDemoPlaying ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              {loadingPack ? "准备示范…" : isDemoPlaying ? "暂停示范" : "听人怎么聊"}
            </button>
            <button
              type="button"
              disabled={loadingPack}
              onClick={() => {
                if (sheet === "transcript") setSheet(null);
                else void handleOpenTranscript();
              }}
              className={`inline-flex min-h-[40px] items-center gap-1 rounded-xl px-3 text-xs font-semibold transition ${
                sheet === "transcript"
                  ? "bg-sky-50 text-sky-800 ring-1 ring-sky-200"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              听稿
            </button>
          </div>

          {playingNotice && <p className="text-[11px] text-slate-500">{playingNotice}</p>}

          <button
            type="button"
            onClick={() => {
              audioFocus.stopPlayback();
              onTalkAboutThis();
            }}
            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/70 px-4 text-xs font-semibold text-sky-800 transition hover:bg-sky-100"
          >
            读完了，去聊这篇 →
          </button>
        </div>

        {/* Dynamic Context Panel: Vocab Lookup OR Good Sentence OR Demo Transcript OR Word List */}
        {sheet === "vocab" && activeVocab ? (
          <div className="rounded-2xl border border-amber-200/90 bg-white p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <span lang="en" className="text-lg font-bold text-slate-900">
                  {activeVocab.word}
                </span>
                {activeVocab.pos && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                    {activeVocab.pos}
                  </span>
                )}
                {activeVocab.ipa && <span className="font-ipa text-xs text-slate-500">{activeVocab.ipa}</span>}
              </div>
              <button
                type="button"
                aria-label="返回生词列表"
                onClick={() => setSheet(null)}
                className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => audioFocus.speakBrowser(`vocab:${activeVocab.word}`, activeVocab.word)}
              className="mt-2 inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100"
            >
              <Volume2 className="h-3.5 w-3.5" />
              听发音
            </button>

            {vocabLoading ? (
              <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                正在用简单英文解释语境含义…
              </div>
            ) : vocabErr ? (
              <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{vocabErr}</p>
            ) : (
              <div className="mt-3 space-y-2.5">
                <div className="rounded-xl bg-amber-50/60 px-3.5 py-2.5 ring-1 ring-amber-200/70">
                  <div className="text-[10px] font-semibold text-amber-800">In this context</div>
                  <p lang="en" className="mt-1 text-sm font-medium leading-relaxed text-slate-900">
                    {activeVocab.simple_en}
                  </p>
                </div>
                {activeVocab.example_en && (
                  <p lang="en" className="text-xs leading-relaxed text-slate-600">
                    <span className="font-semibold text-slate-500">e.g. </span>
                    {activeVocab.example_en}
                  </p>
                )}
                {activeVocab.zh && <div className="text-xs text-slate-500">参考中文：{activeVocab.zh}</div>}

                <div className="pt-1.5">
                  {activeUnknownRecord ? (
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200">
                        <Check className="h-3.5 w-3.5" />
                        已标为不认识（已入待学）
                      </div>
                      <button
                        type="button"
                        disabled={markingUnknown}
                        onClick={() => void handleMarkActiveKnown()}
                        className="studio-action w-full justify-center text-xs"
                      >
                        我认识了（取消划线）
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={markingUnknown}
                      onClick={() => void handleMarkActiveUnknown()}
                      className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
                    >
                      {markingUnknown ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlusCircle className="h-3.5 w-3.5" />}
                      标为不认识 · 加入待学并划线
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : sheet === "writing" && writingHighlight ? (
          <div className="rounded-2xl border border-sky-200/90 bg-white p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[11px] font-semibold text-sky-700">
                  {reading.origin === "original" ? "原文好句" : "本文好句"}
                </div>
                <div lang="en" className="mt-1 text-base font-bold text-slate-900">
                  {writingHighlight.quote}
                </div>
                <p className="mt-1 text-xs text-slate-600">{writingHighlight.meaning_zh}</p>
              </div>
              <button
                type="button"
                aria-label="收起"
                onClick={() => setSheet(null)}
                className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {dayAuditItem ? (
              <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <CheckCircle2 className={`h-4 w-4 ${dayAuditItem.passed ? "text-emerald-600" : "text-sky-600"}`} />
                  {dayAuditItem.passed ? "这句写得很自然" : "微调一下更地道"}
                </div>
                <p lang="en" className="text-slate-500">{dayAuditItem.original}</p>
                {dayAuditItem.issues_zh.length > 0 && (
                  <p className="text-slate-700">{dayAuditItem.issues_zh.join("；")}</p>
                )}
                <p lang="en" className="rounded-lg bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 ring-1 ring-slate-200">
                  {dayAuditItem.minimal_written || dayAuditItem.concise_spoken}
                </p>
              </div>
            ) : writingInputOpen ? (
              <div className="mt-3 space-y-2">
                <p className="text-xs font-medium text-slate-700">{writingHighlight.intent_zh}</p>
                <input
                  value={writingDraft}
                  onChange={(e) => setWritingDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleSubmitDayWrite()}
                  placeholder="用自己的话写 1 句英文…"
                  className="studio-input w-full px-3 py-2 text-xs"
                  autoFocus
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setWritingInputOpen(false)} className="studio-action text-xs">
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={submittingWrite || !writingDraft.trim()}
                    onClick={() => void handleSubmitDayWrite()}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-xl bg-sky-600 px-3.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {submittingWrite ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    提交看改写
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWritingInputOpen(true)}
                  className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 text-xs font-semibold text-white hover:bg-sky-700"
                >
                  <PenLine className="h-3.5 w-3.5" />
                  试写一句（可选）
                </button>
                <button
                  type="button"
                  disabled={savingExpr || isHighlightSaved}
                  onClick={() => {
                    const sentObj = reading.sentences.find((s) => s.id === writingHighlight.sid);
                    void handleSaveHighlight(
                      writingHighlight.quote,
                      writingHighlight.meaning_zh,
                      writingHighlight.sid,
                      sentObj?.text || writingHighlight.quote
                    );
                  }}
                  className="studio-action min-h-[36px] text-xs"
                >
                  {isHighlightSaved ? <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" /> : <Bookmark className="h-3.5 w-3.5" />}
                  {isHighlightSaved ? "已收藏" : "收藏"}
                </button>
              </div>
            )}
          </div>
        ) : sheet === "transcript" && spokenList.length > 0 ? (
          <div className="rounded-2xl border border-sky-200/90 bg-white p-4 shadow-xs">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-sky-800">聊天版口语示范（点句重听）</div>
                {pack?.frame && (
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    顺耳带走：<span lang="en" className="font-semibold text-sky-800">{pack.frame} …</span>
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label="收起听稿"
                onClick={() => setSheet(null)}
                className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-0.5">
              {spokenList.map((sp, i) => {
                const sKey = pack?.id ? `day-demo:${pack.id}:s${i}` : "";
                const active = audioFocus.playingKey === sKey;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => handlePlaySingleDemoSentence(i, sp.text)}
                    className={`flex w-full items-start justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition ${
                      active ? "bg-sky-50 text-sky-950 ring-1 ring-sky-200" : "bg-slate-50 text-slate-800 hover:bg-slate-100"
                    }`}
                  >
                    <span lang="en" className="leading-relaxed">
                      {sp.text}
                    </span>
                    <Volume2 className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${active ? "text-sky-600" : "text-slate-400"}`} />
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-200/80 bg-white/95 p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800">本篇生词与笔记</span>
              <span className="text-[11px] text-slate-400">点正文任意词查释义</span>
            </div>

            {writingHighlight && (
              <button
                type="button"
                onClick={() => setSheet("writing")}
                className="mt-3 block w-full rounded-xl border border-sky-200/80 bg-sky-50/50 p-3 text-left transition hover:bg-sky-50"
              >
                <div className="text-[10px] font-semibold text-sky-700">本文好句 · 点此看解析/仿写</div>
                <div lang="en" className="mt-0.5 text-xs font-bold text-slate-900">
                  {writingHighlight.quote}
                </div>
                <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">{writingHighlight.meaning_zh}</div>
              </button>
            )}

            {unitUnknowns.length > 0 && (
              <div className="mt-3">
                <div className="mb-1.5 text-[11px] font-semibold text-rose-700">
                  已标待学（{unitUnknowns.length}）
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-[220px] overflow-y-auto">
                  {unitUnknowns.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setActiveVocab({
                          word: u.word,
                          ipa: u.ipa,
                          pos: u.pos,
                          simple_en: u.simple_en,
                          example_en: u.example_en,
                          zh: u.zh,
                          sid: u.sid,
                        });
                        setSheet("vocab");
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-50/80 px-2 py-1 text-xs text-rose-900 ring-1 ring-rose-200/80 hover:bg-rose-100"
                    >
                      <span lang="en" className="font-semibold">{u.word}</span>
                      {u.zh && <span className="max-w-[90px] truncate text-[10px] text-rose-700/80">{u.zh}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {unaddedAiVocabs.length > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-amber-800">
                    AI 预判生词（{unaddedAiVocabs.length}）
                  </span>
                  <button
                    type="button"
                    disabled={batchAddingAi}
                    onClick={() => void handleBatchAddAiVocabs()}
                    className="text-[11px] font-medium text-rose-700 hover:underline disabled:opacity-50"
                  >
                    {batchAddingAi ? "加入中…" : "全部加入待学"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-[180px] overflow-y-auto">
                  {unaddedAiVocabs.map((v, idx) => (
                    <button
                      key={`${v.word}-${idx}`}
                      type="button"
                      onClick={() => {
                        setActiveVocab({
                          word: v.word,
                          ipa: v.ipa,
                          pos: v.pos,
                          simple_en: v.simple_en,
                          example_en: v.example_en,
                          zh: v.zh,
                          sid: v.sid,
                        });
                        setSheet("vocab");
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-50/70 px-2 py-1 text-xs text-slate-800 ring-1 ring-amber-200/70 hover:bg-amber-100/70"
                    >
                      <span lang="en" className="font-medium">{v.word}</span>
                      {v.zh && <span className="max-w-[84px] truncate text-[10px] text-slate-500">{v.zh}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {unitUnknowns.length === 0 && unaddedAiVocabs.length === 0 && !writingHighlight && (
              <p className="mt-3 text-xs leading-relaxed text-slate-400">
                阅读时点击正文里的任意英文单词，右侧会立刻显示简明英文释义、音标和发音，并可一键加入待学生词本。
              </p>
            )}
          </div>
        )}
      </aside>
      </div>

      {/* Mobile-only bottom sheets (desktop uses right sticky rail above!) */}
      {sheet === "vocab" && activeVocab && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="生词语境释义"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[680px] rounded-t-2xl border border-slate-200 bg-white p-5 shadow-2xl lg:hidden"
          style={{ paddingBottom: "calc(20px + env(safe-area-inset-bottom))" }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <span lang="en" className="text-xl font-bold text-slate-900">
                {activeVocab.word}
              </span>
              {activeVocab.pos && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                  {activeVocab.pos}
                </span>
              )}
              {activeVocab.ipa && (
                <span className="font-ipa text-sm text-slate-500">{activeVocab.ipa}</span>
              )}
              <button
                type="button"
                onClick={() => audioFocus.speakBrowser(`vocab:${activeVocab.word}`, activeVocab.word)}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100"
              >
                <Volume2 className="h-3.5 w-3.5" />
                听发音
              </button>
            </div>
            <button
              type="button"
              aria-label="收起释义"
              onClick={() => setSheet(null)}
              className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {vocabLoading ? (
            <div className="mt-4 flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
              正在用简单英文解释它在这句话里的意思…
            </div>
          ) : vocabErr ? (
            <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{vocabErr}</p>
          ) : (
            <div className="mt-3.5 space-y-2.5">
              <div className="rounded-xl bg-amber-50/60 px-4 py-3 ring-1 ring-amber-200/70">
                <div className="text-[11px] font-semibold text-amber-800">In this context</div>
                <p lang="en" className="mt-1 text-[15px] font-medium leading-relaxed text-slate-900">
                  {activeVocab.simple_en}
                </p>
              </div>

              {activeVocab.example_en && (
                <p lang="en" className="text-xs leading-relaxed text-slate-600">
                  <span className="font-semibold text-slate-500">e.g. </span>
                  {activeVocab.example_en}
                </p>
              )}

              {activeVocab.zh && (
                <div className="text-xs text-slate-500">参考中文：{activeVocab.zh}</div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                {activeUnknownRecord ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-xl bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200">
                      <Check className="h-3.5 w-3.5" />
                      已标为不认识（在待学列表中）
                    </span>
                    <button
                      type="button"
                      disabled={markingUnknown}
                      onClick={() => void handleMarkActiveKnown()}
                      className="studio-action min-h-[36px] text-xs"
                    >
                      我认识了（取消划线）
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={markingUnknown}
                    onClick={() => void handleMarkActiveUnknown()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-700 disabled:opacity-50"
                  >
                    {markingUnknown ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlusCircle className="h-3.5 w-3.5" />}
                    标为不认识 · 加入待学并划线
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setSheet(null)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900"
                >
                  继续读
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {sheet === "writing" && writingHighlight && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="原文好句"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[680px] rounded-t-2xl border border-slate-200 bg-white p-5 shadow-2xl lg:hidden"
          style={{ paddingBottom: "calc(20px + env(safe-area-inset-bottom))" }}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[11px] font-semibold text-sky-700">
                {reading.origin === "original" ? "原文好句" : "本文好句"}
              </div>
              <div lang="en" className="mt-1 text-lg font-bold text-slate-900">
                {writingHighlight.quote}
              </div>
              <p className="mt-1 text-sm text-slate-600">{writingHighlight.meaning_zh}</p>
            </div>
            <button
              type="button"
              aria-label="收起"
              onClick={() => setSheet(null)}
              className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {dayAuditItem ? (
            <div className="mt-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                <CheckCircle2 className={`h-4 w-4 ${dayAuditItem.passed ? "text-emerald-600" : "text-sky-600"}`} />
                {dayAuditItem.passed ? "这句写得很自然" : "微调一下更地道"}
              </div>
              <p lang="en" className="text-slate-500">{dayAuditItem.original}</p>
              {dayAuditItem.issues_zh.length > 0 && (
                <p className="text-slate-700">{dayAuditItem.issues_zh.join("；")}</p>
              )}
              <p lang="en" className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900 ring-1 ring-slate-200">
                {dayAuditItem.minimal_written || dayAuditItem.concise_spoken}
              </p>
              <div className="flex justify-end pt-1">
                <button type="button" onClick={() => setSheet(null)} className="studio-action">
                  收起
                </button>
              </div>
            </div>
          ) : writingInputOpen ? (
            <div className="mt-4 space-y-2.5">
              <p className="text-xs font-medium text-slate-700">{writingHighlight.intent_zh}</p>
              <input
                value={writingDraft}
                onChange={(e) => setWritingDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleSubmitDayWrite()}
                placeholder="用自己的话写 1 句英文即可，不必硬套原词…"
                className="studio-input w-full px-3.5 py-2.5 text-sm"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setWritingInputOpen(false)} className="studio-action">
                  收起
                </button>
                <button
                  type="button"
                  disabled={submittingWrite || !writingDraft.trim()}
                  onClick={() => void handleSubmitDayWrite()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {submittingWrite ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  提交看改写
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setWritingInputOpen(true)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
              >
                <PenLine className="h-3.5 w-3.5" />
                试写一句（可选）
              </button>
              <button
                type="button"
                disabled={savingExpr || isHighlightSaved}
                onClick={() => {
                  const sentObj = reading.sentences.find((s) => s.id === writingHighlight.sid);
                  void handleSaveHighlight(
                    writingHighlight.quote,
                    writingHighlight.meaning_zh,
                    writingHighlight.sid,
                    sentObj?.text || writingHighlight.quote
                  );
                }}
                className="studio-action min-h-[40px]"
              >
                {isHighlightSaved ? <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" /> : <Bookmark className="h-3.5 w-3.5" />}
                {isHighlightSaved ? "已收藏" : "收藏"}
              </button>
              <button type="button" onClick={() => setSheet(null)} className="ml-auto text-xs text-slate-500 hover:text-slate-800">
                收起
              </button>
            </div>
          )}
        </div>
      )}

      {sheet === "transcript" && spokenList.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="聊天示范听稿"
          className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[680px] rounded-t-2xl border border-slate-200 bg-white p-5 shadow-2xl lg:hidden"
          style={{ paddingBottom: "calc(20px + env(safe-area-inset-bottom))" }}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-sky-700">美国同事聊天版示范（点任意一句可重听）</div>
              {pack?.frame && (
                <div className="mt-0.5 text-[11px] text-slate-500">
                  顺耳带走：<span lang="en" className="font-semibold text-sky-800">{pack.frame} …</span>
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="收起听稿"
              onClick={() => setSheet(null)}
              className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-2">
            {spokenList.map((sp, i) => {
              const sKey = pack?.id ? `day-demo:${pack.id}:s${i}` : "";
              const active = audioFocus.playingKey === sKey;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => handlePlaySingleDemoSentence(i, sp.text)}
                  className={`flex w-full items-start justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition ${
                    active ? "bg-sky-50 text-sky-950 ring-1 ring-sky-200" : "bg-slate-50 text-slate-800 hover:bg-slate-100"
                  }`}
                >
                  <span lang="en" className="leading-relaxed">
                    {sp.text}
                  </span>
                  <Volume2 className={`mt-0.5 h-4 w-4 shrink-0 ${active ? "text-sky-600" : "text-slate-400"}`} />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Mobile-only fixed compact single-row bottom player bar (desktop has it in right rail!) */}
      {!sheet && (
        <div
          className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur lg:hidden"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <div className="mx-auto flex h-[64px] max-w-[680px] items-center justify-between gap-2 px-4">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                disabled={loadingPack}
                onClick={() => void handleTogglePlayDemo()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {loadingPack ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isDemoPlaying ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4 fill-current" />
                )}
                {loadingPack ? "准备示范…" : isDemoPlaying ? "暂停" : "听人怎么聊"}
              </button>
              <button
                type="button"
                disabled={loadingPack}
                onClick={() => void handleOpenTranscript()}
                className="studio-action min-h-[40px] text-xs"
              >
                <FileText className="h-3.5 w-3.5" />
                看听稿
              </button>
              {playingNotice && <span className="hidden truncate text-[11px] text-slate-500 sm:inline">{playingNotice}</span>}
            </div>
            <button
              type="button"
              onClick={() => {
                audioFocus.stopPlayback();
                onTalkAboutThis();
              }}
              className="min-h-[40px] shrink-0 rounded-xl px-3 text-xs font-semibold text-sky-700 hover:bg-sky-50"
            >
              聊这篇 →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
