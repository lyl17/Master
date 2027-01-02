import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookMarked,
  BookOpen,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Download,
  FileAudio,
  Headphones,
  Loader2,
  Package,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Search,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { EpubApiError, epubApi } from "../api/epub";
import type {
  EpubBookDetail,
  EpubBookSummary,
  EpubChapterDetail,
  EpubExplainResult,
  EpubExportMp3Result,
  EpubExportPackResult,
  EpubJob,
  EpubModelAccessResult,
  EpubNarrationEstimate,
  EpubParagraph,
  EpubPreviewResponse,
  EpubRuntimeConfig,
  EpubSavedVocabItem,
} from "../types/epub";

const SPEED_OPTIONS = [0.75, 0.85, 1.0, 1.15, 1.25, 1.5];

function extractEnclosingSentence(paragraphText: string, target: string): string {
  const cleanPara = paragraphText.trim();
  if (!cleanPara) return "";
  const sentences = cleanPara.split(/(?<=[.!?])\s+/);
  const lowTarget = target.trim().toLowerCase();
  const hit = sentences.find((s) => s.toLowerCase().includes(lowTarget));
  return (hit || cleanPara).trim();
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const EpubReaderPage: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const snippetAudioRef = useRef<HTMLAudioElement | null>(null);
  const paraRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Runtime env config (booleans only, never keys!)
  const [config, setConfig] = useState<EpubRuntimeConfig | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<"gemini" | "azure">("gemini");
  const [selectedModel, setSelectedModel] = useState("gemini-3.8-flash-lite-tts");
  const [selectedVoice, setSelectedVoice] = useState("Schedar");
  const [stylePrompt, setStylePrompt] = useState("");
  const [includeHeadings, setIncludeHeadings] = useState(true);
  const [includeCaptions, setIncludeCaptions] = useState(false);
  const [convertMp3, setConvertMp3] = useState(false);
  const [pauseOnLookup, setPauseOnLookup] = useState(true);
  const [showStyleEditor, setShowStyleEditor] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    scope: "chapter" | "book";
    estimate: EpubNarrationEstimate;
  } | null>(null);
  const [estimatingScope, setEstimatingScope] = useState<"chapter" | "book" | null>(null);

  // Books & chapters
  const [books, setBooks] = useState<EpubBookSummary[]>([]);
  const [activeBook, setActiveBook] = useState<EpubBookDetail | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string>("");
  const [chapter, setChapter] = useState<EpubChapterDetail | null>(null);
  const [loadingBook, setLoadingBook] = useState(false);
  const [importing, setImporting] = useState(false);

  // Errors & model access status
  const [pageError, setPageError] = useState<{
    message: string;
    setupSteps?: string[];
    availableModels?: string[];
  } | null>(null);
  const [accessCheck, setAccessCheck] = useState<EpubModelAccessResult | null>(null);
  const [checkingAccess, setCheckingAccess] = useState(false);

  // Right inspector tab
  const [rightTab, setRightTab] = useState<"lookup" | "audio" | "vocab">("lookup");

  // Audition preview & narration jobs
  const [previewing, setPreviewing] = useState(false);
  const [previewData, setPreviewData] = useState<EpubPreviewResponse | null>(null);
  const [previewConfirmed, setPreviewConfirmed] = useState(false);
  const [jobs, setJobs] = useState<EpubJob[]>([]);
  const [activeJob, setActiveJob] = useState<EpubJob | null>(null);
  const [startingJob, setStartingJob] = useState(false);

  // Portable pack & direct MP3 export
  const [exportingPack, setExportingPack] = useState(false);
  const [exportResult, setExportResult] = useState<EpubExportPackResult | null>(null);
  const [exportingMp3Scope, setExportingMp3Scope] = useState<"book" | "chapter" | null>(null);
  const [exportMp3Result, setExportMp3Result] = useState<EpubExportMp3Result | null>(null);
  const [exportSpeed, setExportSpeed] = useState<number>(1.0);

  // Audio playback state (paragraph-level sync)
  const [activeParaId, setActiveParaId] = useState<string>("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [loopParagraph, setLoopParagraph] = useState(false);
  const [volume, setVolume] = useState(1.0);
  const [muted, setMuted] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);

  // Word / phrase / sentence lookup state
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState<EpubExplainResult | null>(null);
  const [lookupSentence, setLookupSentence] = useState("");
  const [lookupError, setLookupError] = useState<{ message: string; setupSteps?: string[] } | null>(null);
  const [speakingSnippet, setSpeakingSnippet] = useState(false);
  const [selectionPopup, setSelectionPopup] = useState<{
    paraId: string;
    text: string;
    sentence: string;
    kind: "phrase" | "sentence";
  } | null>(null);

  // Saved vocabulary
  const [savedVocab, setSavedVocab] = useState<EpubSavedVocabItem[]>([]);
  const [vocabSearch, setVocabSearch] = useState("");
  const [savingVocab, setSavingVocab] = useState(false);

  const audioProfile = useMemo(
    () => ({
      model: selectedModel,
      voice: selectedVoice,
      style_prompt: stylePrompt,
    }),
    [selectedModel, selectedVoice, stylePrompt]
  );

  // Initial boot: config + books + saved vocab
  useEffect(() => {
    void (async () => {
      try {
        const [cfg, bookList, vocabList] = await Promise.all([
          epubApi.getConfig(),
          epubApi.listBooks(),
          epubApi.listVocab(),
        ]);
        setConfig(cfg);
        setSelectedModel(cfg.tts_model);
        setSelectedVoice(cfg.tts_voice);
        setStylePrompt(cfg.default_style_prompt);
        setBooks(bookList.items);
        setSavedVocab(vocabList.items);
        if (bookList.items.length > 0) {
          await openBook(bookList.items[0].id, {
            model: cfg.tts_model,
            voice: cfg.tts_voice,
            style_prompt: cfg.default_style_prompt,
          });
        }
      } catch (err) {
        setPageError({ message: err instanceof Error ? err.message : "加载 EPUB 模块失败。" });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshVocab = useCallback(async (bookId?: string, q?: string) => {
    try {
      const res = await epubApi.listVocab({ book_id: bookId, q });
      setSavedVocab(res.items);
    } catch {
      // ignore
    }
  }, []);

  const openBook = useCallback(
    async (bookId: string, profileOverride?: { model?: string; voice?: string; style_prompt?: string }) => {
      setLoadingBook(true);
      setPageError(null);
      setExportResult(null);
      const prof = profileOverride || audioProfile;
      try {
        const [detail, jobList] = await Promise.all([
          epubApi.getBook(bookId, prof),
          epubApi.listJobs(bookId),
        ]);
        setActiveBook(detail);
        setJobs(jobList.items);
        const runningOrLatest = jobList.items.find((j) => j.status === "running" || j.status === "queued") || jobList.items[0] || null;
        setActiveJob(runningOrLatest);
        if (detail.chapters.length > 0) {
          const firstCh = detail.chapters[0].id;
          setActiveChapterId(firstCh);
          const chDetail = await epubApi.getChapter(bookId, firstCh, prof);
          setChapter(chDetail);
          setActiveParaId(chDetail.paragraphs.find((p) => p.audio)?.id || chDetail.paragraphs[0]?.id || "");
        } else {
          setActiveChapterId("");
          setChapter(null);
        }
        void refreshVocab(bookId);
      } catch (err) {
        setPageError({ message: err instanceof Error ? err.message : "打开书籍失败。" });
      } finally {
        setLoadingBook(false);
      }
    },
    [audioProfile, refreshVocab]
  );

  const loadChapter = useCallback(
    async (bookId: string, chapterId: string) => {
      setActiveChapterId(chapterId);
      setSelectionPopup(null);
      if (audioRef.current) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
      try {
        const ch = await epubApi.getChapter(bookId, chapterId, audioProfile);
        setChapter(ch);
        setActiveParaId(ch.paragraphs.find((p) => p.audio)?.id || ch.paragraphs[0]?.id || "");
      } catch (err) {
        setPageError({ message: err instanceof Error ? err.message : "加载章节失败。" });
      }
    },
    [audioProfile]
  );

  const currentProviderCfg = useMemo(
    () => (config?.tts_providers || []).find((p) => p.id === selectedProvider) || null,
    [config, selectedProvider]
  );

  const handleSelectProvider = (nextProv: "gemini" | "azure") => {
    setSelectedProvider(nextProv);
    setAccessCheck(null);
    setPreviewData(null);
    setPreviewConfirmed(false);
    const meta = (config?.tts_providers || []).find((p) => p.id === nextProv);
    if (meta) {
      setSelectedModel(meta.default_model);
      setSelectedVoice(meta.default_voice);
    }
  };

  // Refresh chapter & book audio coverage whenever provider/voice/model changes
  useEffect(() => {
    if (!activeBook || !activeChapterId || !stylePrompt) return;
    setPreviewData(null);
    setPreviewConfirmed(false);
    void (async () => {
      try {
        const [b, ch] = await Promise.all([
          epubApi.getBook(activeBook.id, audioProfile),
          epubApi.getChapter(activeBook.id, activeChapterId, audioProfile),
        ]);
        setActiveBook(b);
        setChapter(ch);
      } catch {
        // ignore
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProvider, selectedModel, selectedVoice]);

  // Poll active generation job while queued/running
  useEffect(() => {
    if (!activeJob || !activeBook) return;
    if (activeJob.status !== "queued" && activeJob.status !== "running") return;

    const timer = window.setInterval(async () => {
      try {
        const fresh = await epubApi.getJob(activeJob.id);
        setActiveJob(fresh);
        setJobs((prev) => prev.map((j) => (j.id === fresh.id ? fresh : j)));
        const [b, ch] = await Promise.all([
          epubApi.getBook(activeBook.id, audioProfile),
          activeChapterId ? epubApi.getChapter(activeBook.id, activeChapterId, audioProfile) : Promise.resolve(null),
        ]);
        setActiveBook(b);
        if (ch) setChapter(ch);
      } catch {
        // keep polling
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [activeJob, activeBook, activeChapterId, audioProfile]);

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setPageError(null);
    try {
      const imported = await epubApi.importBook(file);
      const listRes = await epubApi.listBooks();
      setBooks(listRes.items);
      await openBook(imported.id);
    } catch (err) {
      setPageError({ message: err instanceof Error ? err.message : "导入 EPUB 失败。" });
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteBook = async (bookId: string) => {
    if (!window.confirm("确定从本地移除这本书及其缓存吗？（不会删除你电脑原目录里的原始 EPUB 文件）")) return;
    try {
      await epubApi.deleteBook(bookId);
      const listRes = await epubApi.listBooks();
      setBooks(listRes.items);
      if (activeBook?.id === bookId) {
        if (listRes.items.length > 0) {
          await openBook(listRes.items[0].id);
        } else {
          setActiveBook(null);
          setChapter(null);
          setActiveChapterId("");
        }
      }
    } catch (err) {
      setPageError({ message: err instanceof Error ? err.message : "删除书籍失败。" });
    }
  };

  const handleCheckTtsAccess = async () => {
    setCheckingAccess(true);
    setPageError(null);
    try {
      const res = await epubApi.checkTtsAccess(selectedModel, selectedProvider);
      setAccessCheck(res);
    } catch (err) {
      setPageError({ message: err instanceof Error ? err.message : "检测 TTS 权限失败。" });
    } finally {
      setCheckingAccess(false);
    }
  };

  const handlePreviewVoice = async () => {
    if (!activeBook) return;
    setPreviewing(true);
    setPageError(null);
    try {
      const res = await epubApi.previewAudio(activeBook.id, {
        provider: selectedProvider,
        chapter_id: activeChapterId || null,
        voice: selectedVoice,
        model: selectedModel,
        style_prompt: stylePrompt,
      });
      setPreviewData(res);
      setPreviewConfirmed(true);
    } catch (err) {
      if (err instanceof EpubApiError) {
        setPageError({ message: err.message, setupSteps: err.setupSteps, availableModels: err.availableModels });
      } else {
        setPageError({ message: err instanceof Error ? err.message : "试听生成失败。" });
      }
    } finally {
      setPreviewing(false);
    }
  };

  const handleRequestGenerate = async (scope: "chapter" | "book") => {
    if (!activeBook) return;
    if (scope === "chapter" && !activeChapterId) return;
    if (scope === "book" && !previewConfirmed) {
      setPageError({ message: "防误烧钱护栏：请先点击「1. 生成并试听当前声音」确认听感无误后，再解锁整本生成。" });
      return;
    }
    setEstimatingScope(scope);
    setPageError(null);
    try {
      const est = await epubApi.estimateNarration(activeBook.id, {
        provider: selectedProvider,
        scope,
        chapter_id: scope === "chapter" ? activeChapterId : "",
        voice: selectedVoice,
        model: selectedModel,
        style_prompt: stylePrompt,
        include_headings: includeHeadings,
        include_captions: includeCaptions,
      });
      setPendingConfirm({ scope, estimate: est });
    } catch (err) {
      setPageError({ message: err instanceof Error ? err.message : "计算预估费用失败。" });
    } finally {
      setEstimatingScope(null);
    }
  };

  const handleConfirmStartJob = async () => {
    if (!activeBook || !pendingConfirm) return;
    const { scope } = pendingConfirm;
    setPendingConfirm(null);
    setStartingJob(true);
    setPageError(null);
    try {
      const job = await epubApi.generateNarration(activeBook.id, {
        provider: selectedProvider,
        scope,
        chapter_id: scope === "chapter" ? activeChapterId : "",
        voice: selectedVoice,
        model: selectedModel,
        style_prompt: stylePrompt,
        include_headings: includeHeadings,
        include_captions: includeCaptions,
        convert_mp3: convertMp3,
      });
      setActiveJob(job);
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
    } catch (err) {
      if (err instanceof EpubApiError) {
        setPageError({ message: err.message, setupSteps: err.setupSteps, availableModels: err.availableModels });
      } else {
        setPageError({ message: err instanceof Error ? err.message : "启动旁白生成失败。" });
      }
    } finally {
      setStartingJob(false);
    }
  };

  const handleResumeJob = async (jobId: string) => {
    setPageError(null);
    try {
      const job = await epubApi.resumeJob(jobId);
      setActiveJob(job);
      setJobs((prev) => prev.map((j) => (j.id === job.id ? job : j)));
    } catch (err) {
      if (err instanceof EpubApiError) {
        setPageError({ message: err.message, setupSteps: err.setupSteps, availableModels: err.availableModels });
      } else {
        setPageError({ message: err instanceof Error ? err.message : "断点续跑失败。" });
      }
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const job = await epubApi.cancelJob(jobId);
      setActiveJob(job);
      setJobs((prev) => prev.map((j) => (j.id === job.id ? job : j)));
    } catch {
      // ignore
    }
  };

  const handleExportPack = async () => {
    if (!activeBook) return;
    setExportingPack(true);
    setPageError(null);
    try {
      const res = await epubApi.exportPack(activeBook.id, {
        voice: selectedVoice,
        model: selectedModel,
        style_prompt: stylePrompt,
        prefer_mp3: convertMp3,
      });
      setExportResult(res);
    } catch (err) {
      setPageError({ message: err instanceof Error ? err.message : "导出听读包失败。" });
    } finally {
      setExportingPack(false);
    }
  };

  const handleExportMp3 = async (scope: "book" | "chapter") => {
    if (!activeBook) return;
    if (scope === "chapter" && !activeChapterId) return;
    setExportingMp3Scope(scope);
    setPageError(null);
    try {
      const res = await epubApi.exportMp3(activeBook.id, {
        provider: selectedProvider,
        scope,
        chapter_id: scope === "chapter" ? activeChapterId : "",
        voice: selectedVoice,
        model: selectedModel,
        style_prompt: stylePrompt,
        speed: exportSpeed,
      });
      setExportMp3Result(res);
      // Trigger direct browser download immediately
      const a = document.createElement("a");
      a.href = res.download_url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setPageError({ message: err instanceof Error ? err.message : "导出 MP3 失败。" });
    } finally {
      setExportingMp3Scope(null);
    }
  };

  // ==================== Paragraph Playback Controller ====================
  const playableParas = useMemo(
    () => (chapter?.paragraphs || []).filter((p) => Boolean(p.audio)),
    [chapter]
  );

  const activeParaIndexInChapter = useMemo(() => {
    if (!chapter || !activeParaId) return -1;
    return chapter.paragraphs.findIndex((p) => p.id === activeParaId);
  }, [chapter, activeParaId]);

  const playParagraphById = useCallback(
    (paraId: string) => {
      if (!chapter || !audioRef.current) return;
      const target = chapter.paragraphs.find((p) => p.id === paraId);
      if (!target || !target.audio) return;

      setActiveParaId(target.id);
      const node = paraRefs.current[target.id];
      if (node) {
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      const el = audioRef.current;
      const nextSrc = target.audio.audio_url;
      if (!el.src.endsWith(nextSrc)) {
        el.src = nextSrc;
      }
      el.playbackRate = playbackRate;
      el.volume = muted ? 0 : volume;
      el.play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    },
    [chapter, muted, playbackRate, volume]
  );

  const togglePlayPause = () => {
    const el = audioRef.current;
    if (!el || !chapter) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
      return;
    }
    const currentPara = chapter.paragraphs.find((p) => p.id === activeParaId);
    if (currentPara?.audio && el.src.endsWith(currentPara.audio.audio_url) && el.currentTime > 0) {
      el.playbackRate = playbackRate;
      el.play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
      return;
    }
    const target = currentPara?.audio ? currentPara : playableParas[0];
    if (target) {
      playParagraphById(target.id);
    } else {
      setRightTab("audio");
      setPageError({ message: "当前章节还没有生成音频。请先在右侧「旁白与导出」试听并生成本章旁白。" });
    }
  };

  const stepParagraph = (delta: -1 | 1) => {
    if (!chapter || playableParas.length === 0) return;
    const curPlayableIdx = playableParas.findIndex((p) => p.id === activeParaId);
    if (curPlayableIdx < 0) {
      playParagraphById(playableParas[0].id);
      return;
    }
    const nextIdx = Math.max(0, Math.min(playableParas.length - 1, curPlayableIdx + delta));
    playParagraphById(playableParas[nextIdx].id);
  };

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [volume, muted]);

  const handleAudioEnded = () => {
    if (loopParagraph && activeParaId) {
      playParagraphById(activeParaId);
      return;
    }
    const curIdx = playableParas.findIndex((p) => p.id === activeParaId);
    if (curIdx >= 0 && curIdx + 1 < playableParas.length) {
      playParagraphById(playableParas[curIdx + 1].id);
    } else {
      setIsPlaying(false);
    }
  };

  // ==================== Word / Phrase / Sentence Lookup ====================
  const triggerExplain = async (
    target: string,
    targetKind: "word" | "phrase" | "sentence",
    sentence: string,
    forceGpt = false
  ) => {
    if (!activeBook) return;
    if (pauseOnLookup && isPlaying && audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    setRightTab("lookup");
    setLookupLoading(true);
    setLookupError(null);
    setLookupSentence(sentence);
    setSelectionPopup(null);
    try {
      const res = await epubApi.explain(activeBook.id, {
        target,
        target_kind: targetKind,
        sentence,
        chapter_title: chapter?.title || "",
        force_gpt: forceGpt,
      });
      setLookupResult(res);
    } catch (err) {
      if (err instanceof EpubApiError) {
        setLookupError({ message: err.message, setupSteps: err.setupSteps });
      } else {
        setLookupError({ message: err instanceof Error ? err.message : "解释请求失败。" });
      }
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSpeakSnippet = async (text: string) => {
    if (!text.trim()) return;
    if (isPlaying && audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    const providerReady =
      selectedProvider === "azure" ? Boolean(config?.azure_configured) : Boolean(config?.gemini_configured);
    if (!activeBook || !providerReady) {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "en-US";
        u.rate = 0.95;
        window.speechSynthesis.speak(u);
      }
      return;
    }
    setSpeakingSnippet(true);
    try {
      const res = await epubApi.speakSnippet(activeBook.id, {
        provider: selectedProvider,
        text,
        voice: selectedVoice,
        model: selectedModel,
        style_prompt: stylePrompt,
      });
      if (snippetAudioRef.current) {
        snippetAudioRef.current.src = res.audio_url;
        await snippetAudioRef.current.play();
      }
    } catch {
      // Graceful local speech fallback for single-word audition if Gemini TTS fails
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "en-US";
        u.rate = 0.95;
        window.speechSynthesis.speak(u);
      }
    } finally {
      setSpeakingSnippet(false);
    }
  };

  const handleSaveCurrentLookup = async () => {
    if (!lookupResult || !activeBook || savingVocab) return;
    setSavingVocab(true);
    try {
      await epubApi.saveVocab({
        book_id: activeBook.id,
        book_title: activeBook.title,
        chapter_title: chapter?.title || "",
        term: lookupResult.target,
        target_kind: lookupResult.target_kind,
        ipa: lookupResult.ipa,
        english_def: lookupResult.english_def,
        chinese_meaning: lookupResult.chinese_meaning,
        context_explanation: lookupResult.context_explanation,
        example_en: lookupResult.example_en,
        example_zh: lookupResult.example_zh,
        source_sentence: lookupSentence,
        source_type: lookupResult.source_type,
      });
      await refreshVocab(activeBook.id, vocabSearch);
    } finally {
      setSavingVocab(false);
    }
  };

  const handleParagraphMouseUp = (para: EpubParagraph) => {
    const sel = window.getSelection();
    const raw = (sel?.toString() || "").replace(/\s+/g, " ").trim();
    if (!raw || raw.length < 3) {
      setSelectionPopup(null);
      return;
    }
    const words = raw.split(/\s+/).filter(Boolean);
    if (words.length < 2) {
      // Single click word is handled directly by token button
      setSelectionPopup(null);
      return;
    }
    const kind: "phrase" | "sentence" = words.length >= 7 || /[.!?]$/.test(raw) ? "sentence" : "phrase";
    setSelectionPopup({
      paraId: para.id,
      text: raw,
      sentence: extractEnclosingSentence(para.text, raw),
      kind,
    });
  };

  const isCurrentLookupSaved = useMemo(() => {
    if (!lookupResult) return false;
    const key = lookupResult.target.trim().toLowerCase();
    return savedVocab.some((v) => v.term_key === key);
  }, [lookupResult, savedVocab]);

  const renderClickableTokens = (para: EpubParagraph) => {
    const tokens = para.text.split(/([A-Za-z][A-Za-z'-]*)/g);
    return tokens.map((tok, idx) => {
      if (/^[A-Za-z][A-Za-z'-]*$/.test(tok)) {
        const isLookedUp =
          lookupResult && lookupResult.target_kind === "word" && lookupResult.target.toLowerCase() === tok.toLowerCase();
        return (
          <span
            key={idx}
            role="button"
            tabIndex={0}
            onClick={(e) => {
              const selText = (window.getSelection()?.toString() || "").trim();
              if (selText.includes(" ")) return;
              e.stopPropagation();
              void triggerExplain(tok, "word", extractEnclosingSentence(para.text, tok), false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void triggerExplain(tok, "word", extractEnclosingSentence(para.text, tok), false);
              }
            }}
            className={`cursor-pointer rounded px-0.5 transition hover:bg-sky-100 hover:text-sky-900 ${
              isLookedUp ? "bg-amber-100 text-amber-950 underline decoration-amber-400" : ""
            }`}
          >
            {tok}
          </span>
        );
      }
      return <React.Fragment key={idx}>{tok}</React.Fragment>;
    });
  };

  const chapterAudioReadyCount = playableParas.length;
  const chapterTotalSpeakable = (chapter?.paragraphs || []).filter(
    (p) => p.kind === "paragraph" || (includeHeadings && p.kind === "heading") || (includeCaptions && p.kind === "caption")
  ).length;
  const chapterProgressPct =
    chapter && chapter.paragraphs.length > 0 && activeParaIndexInChapter >= 0
      ? Math.round(((activeParaIndexInChapter + 1) / chapter.paragraphs.length) * 100)
      : 0;

  return (
    <div className="mx-auto max-w-[1360px] pb-28">
      <input
        ref={fileInputRef}
        type="file"
        accept=".epub"
        className="hidden"
        onChange={(e) => void handleImportFile(e)}
      />
      <audio
        ref={audioRef}
        onEnded={handleAudioEnded}
        onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration || 0)}
      />
      <audio ref={snippetAudioRef} />

      {/* Top Error / Model Access Guidance Banner */}
      {pageError && (
        <div role="alert" className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{pageError.message}</span>
              </div>
              {pageError.setupSteps && pageError.setupSteps.length > 0 && (
                <ul className="space-y-0.5 pl-5 text-[11px] text-rose-900 list-disc">
                  {pageError.setupSteps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              )}
              {pageError.availableModels && pageError.availableModels.length > 0 && (
                <div className="pt-1 text-[11px] text-rose-900">
                  当前 Key 可见 TTS 模型：
                  {pageError.availableModels.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setSelectedModel(m);
                        setPageError(null);
                      }}
                      className="ml-1.5 rounded bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-sky-700 ring-1 ring-sky-200 hover:bg-sky-50"
                    >
                      切换为 {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" onClick={() => setPageError(null)} className="text-rose-500 hover:text-rose-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main 3-Column Reading & Listening Workspace */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)_360px]">
        {/* ==================== LEFT SIDEBAR: IMPORT + BOOKS + TOC ==================== */}
        <aside className="space-y-4 lg:sticky lg:top-16 lg:max-h-[calc(100vh-148px)] lg:overflow-y-auto lg:pr-1 lg:pb-4">
          <div className="studio-card space-y-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Headphones className="h-4 w-4 text-sky-600" />
                EPUB 听读书架
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="btn-primary !min-h-[34px] !px-3 !text-xs"
              >
                {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                {importing ? "导入中…" : "导入 EPUB"}
              </button>
            </div>

            {books.length === 0 ? (
              <p className="text-xs leading-relaxed text-slate-500">
                点击右上角选择本地 <code className="font-mono">.epub</code> 文件（如{" "}
                <span className="font-mono">the_deep_roots_of_modern_loneliness_kindle.epub</span>
                ），不会修改原文件。
              </p>
            ) : (
              <div className="space-y-1.5">
                {books.map((b) => {
                  const active = activeBook?.id === b.id;
                  return (
                    <div
                      key={b.id}
                      className={`group flex items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 text-xs transition ${
                        active ? "bg-sky-50 text-sky-900 ring-1 ring-sky-200" : "hover:bg-slate-50 text-slate-700"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void openBook(b.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate font-semibold">{b.title}</div>
                        <div className="mt-0.5 truncate text-[11px] text-slate-400">
                          {b.chapter_count} 章 · {b.paragraph_count} 段
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteBook(b.id)}
                        title="移除本地导入记录"
                        className="rounded p-1 text-slate-300 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Chapter Table of Contents */}
          {activeBook && (
            <div className="studio-card p-4">
              <div className="mb-2.5 flex items-center justify-between text-xs font-bold text-slate-800">
                <span>章节目录（{activeBook.chapters.length}）</span>
                <span className="text-[11px] font-normal text-slate-400">阅读顺序</span>
              </div>
              <div className="max-h-[58vh] space-y-1 overflow-y-auto pr-1">
                {activeBook.chapters.map((ch) => {
                  const isCur = ch.id === activeChapterId;
                  const pct =
                    ch.paragraph_count > 0
                      ? Math.min(100, Math.round((ch.cached_audio_count / ch.paragraph_count) * 100))
                      : 0;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => void loadChapter(activeBook.id, ch.id)}
                      style={{ paddingLeft: `${10 + Math.max(0, ch.depth - 1) * 12}px` }}
                      className={`block w-full rounded-xl py-2 pr-2.5 text-left transition ${
                        isCur ? "bg-[#eaf2ff] text-[#174eb0] ring-1 ring-[#bfd7fe]" : "text-slate-700 hover:bg-[#f1f4f8]"
                      }`}
                    >
                      <div className="line-clamp-2 text-xs font-semibold leading-snug">{ch.title}</div>
                      <div className="mt-1 flex items-center gap-2">
                        <div className={`h-1 flex-1 overflow-hidden rounded-full ${isCur ? "bg-white/90" : "bg-slate-100"}`}>
                          <div
                            className={`h-full rounded-full ${isCur ? "bg-[#1d5fd1]" : "bg-emerald-500"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className={`font-mono text-[11px] ${isCur ? "text-[#174eb0]" : "text-slate-400"}`}>
                          {ch.cached_audio_count}/{ch.paragraph_count}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* ==================== CENTER: READING CANVAS ==================== */}
        <section className="min-w-0">
          {loadingBook ? (
            <div className="studio-card flex items-center justify-center gap-2 py-20 text-sm text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin text-sky-600" />
              正在加载书籍内容…
            </div>
          ) : !activeBook || !chapter ? (
            <div className="studio-card flex flex-col items-center justify-center gap-4 px-6 py-20 text-center">
              <div className="grid h-14 w-14 place-items-center rounded-2xl bg-sky-50 text-sky-600">
                <BookOpen className="h-7 w-7" />
              </div>
              <div className="max-w-md space-y-1.5">
                <h1 className="text-lg font-bold text-slate-900">本地英语 EPUB 听读学习工具</h1>
                <p className="text-xs leading-relaxed text-slate-500">
                  导入英文 EPUB 后，可按章节试听并缓存 Gemini TTS 自然旁白，边听边高亮当前段落，点击任意单词或划选句子即刻查 B1–B2 释义、IPA 与单句发音。
                </p>
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-600 px-6 text-sm font-semibold text-white shadow-sm hover:bg-sky-700"
              >
                <Upload className="h-4 w-4" />
                选择 EPUB 文件开始听读
              </button>
            </div>
          ) : (
            <div className="studio-card p-6 sm:p-8">
              {/* Book & Chapter Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="text-xs font-medium text-sky-700">
                    {activeBook.title}
                    {activeBook.author ? ` · ${activeBook.author}` : ""}
                  </div>
                  <h1 className="mt-1 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
                    {chapter.title}
                  </h1>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                    <span>{chapter.word_count} 词</span>
                    <span>
                      音频已缓存：{chapterAudioReadyCount} / {chapterTotalSpeakable} 段
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600">
                      <input
                        type="checkbox"
                        checked={pauseOnLookup}
                        onChange={(e) => setPauseOnLookup(e.target.checked)}
                        className="rounded border-slate-300 text-sky-600"
                      />
                      点词查释义时暂停播放
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setRightTab("audio")}
                    className="studio-action min-h-[36px] text-xs"
                  >
                    <FileAudio className="h-3.5 w-3.5 text-sky-600" />
                    {chapterAudioReadyCount === 0 ? "生成本章旁白" : "旁白设置 / 导出"}
                  </button>
                </div>
              </div>

              <div className="mt-3 rounded-xl bg-slate-50/90 px-3.5 py-2 text-[11px] text-slate-500">
                提示：点击任意英文单词查看音标与 B1–B2 释义；鼠标划选短语或整句可进行语境解释与单独朗读；点击段落左侧 ▶ 从该段起播。
              </div>

              {/* Paragraphs List */}
              <div className="mt-5 space-y-3">
                {chapter.paragraphs.map((para) => {
                  const isActive = para.id === activeParaId;
                  const hasAudio = Boolean(para.audio);
                  const isRef = para.kind === "reference";
                  const isCaption = para.kind === "caption";
                  const isHeading = para.kind === "heading";

                  return (
                    <div
                      key={para.id}
                      ref={(el) => {
                        paraRefs.current[para.id] = el;
                      }}
                      onMouseUp={() => handleParagraphMouseUp(para)}
                      className={`group relative rounded-2xl border px-4 py-3.5 transition ${
                        isActive
                          ? "border-sky-300 bg-sky-50/75 shadow-xs ring-1 ring-sky-200/70"
                          : isRef
                          ? "border-slate-100 bg-slate-50/60 opacity-75"
                          : "border-transparent bg-white hover:border-slate-200/80 hover:bg-slate-50/40"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            if (hasAudio) {
                              playParagraphById(para.id);
                            } else {
                              setActiveParaId(para.id);
                              setRightTab("audio");
                            }
                          }}
                          title={
                            hasAudio
                              ? "从这一段开始播放"
                              : isRef
                              ? "引用/来源行默认不口播"
                              : "该段尚未生成音频，点击去右侧生成"
                          }
                          className={`mt-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition ${
                            isActive && isPlaying
                              ? "bg-sky-600 text-white"
                              : hasAudio
                              ? "bg-sky-50 text-sky-700 hover:bg-sky-600 hover:text-white"
                              : "bg-slate-100 text-slate-300 hover:text-slate-500"
                          }`}
                        >
                          {isActive && isPlaying ? (
                            <Pause className="h-3.5 w-3.5" />
                          ) : (
                            <Play className="h-3.5 w-3.5 translate-x-[1px]" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1">
                          {(isCaption || isRef) && (
                            <div className="mb-1 flex items-center gap-1.5">
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                                {isCaption ? "图注（可配置是否朗读）" : "引用 / 来源（默认不口播）"}
                              </span>
                            </div>
                          )}

                          <p
                            lang="en"
                            className={
                              isHeading
                                ? "text-lg font-bold leading-snug text-slate-900"
                                : isCaption
                                ? "text-sm italic leading-relaxed text-slate-600"
                                : isRef
                                ? "text-xs leading-relaxed text-slate-500"
                                : "text-[17px] leading-[1.85] text-slate-900"
                            }
                          >
                            {renderClickableTokens(para)}
                          </p>

                          {/* Existing EPUB footnote / glossary annotations */}
                          {para.annotations && para.annotations.length > 0 && (
                            <div className="mt-2 space-y-1 rounded-xl bg-amber-50/70 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200/70">
                              {para.annotations.map((ann, idx) => (
                                <div key={idx}>
                                  <span className="font-semibold">原书注释：</span>
                                  {ann.text || ann.definition}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Phrase / Sentence Selection Floating Action Bar */}
                          {selectionPopup && selectionPopup.paraId === para.id && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-white px-3 py-2 shadow-sm">
                              <span className="max-w-[260px] truncate text-xs font-medium text-slate-700">
                                已选：{selectionPopup.text}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void triggerExplain(
                                    selectionPopup.text,
                                    selectionPopup.kind,
                                    selectionPopup.sentence,
                                    true
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700"
                              >
                                <Sparkles className="h-3 w-3" />
                                解释选区
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSpeakSnippet(selectionPopup.text)}
                                className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200"
                              >
                                <Volume2 className="h-3 w-3" />
                                单独重播
                              </button>
                              <button
                                type="button"
                                onClick={() => setSelectionPopup(null)}
                                className="ml-auto text-slate-400 hover:text-slate-600"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* ==================== RIGHT INSPECTOR: LOOKUP | AUDIO & EXPORT | VOCAB ==================== */}
        <aside className="space-y-3 lg:sticky lg:top-16 lg:max-h-[calc(100vh-148px)] lg:overflow-y-auto lg:pr-1 lg:pb-6">
          <div className="sticky top-0 z-10 grid grid-cols-3 gap-1 rounded-2xl border border-[#e5e8ee] bg-white/95 p-1 backdrop-blur">
            <button
              type="button"
              onClick={() => setRightTab("lookup")}
              className={`rounded-xl py-2 text-xs font-semibold transition ${
                rightTab === "lookup" ? "bg-[#eaf2ff] text-[#174eb0]" : "text-slate-600 hover:bg-[#f1f4f8]"
              }`}
            >
              查词解释
            </button>
            <button
              type="button"
              onClick={() => setRightTab("audio")}
              className={`rounded-xl py-2 text-xs font-semibold transition ${
                rightTab === "audio" ? "bg-[#eaf2ff] text-[#174eb0]" : "text-slate-600 hover:bg-[#f1f4f8]"
              }`}
            >
              旁白与导出
            </button>
            <button
              type="button"
              onClick={() => setRightTab("vocab")}
              className={`rounded-xl py-2 text-xs font-semibold transition ${
                rightTab === "vocab" ? "bg-[#eaf2ff] text-[#174eb0]" : "text-slate-600 hover:bg-[#f1f4f8]"
              }`}
            >
              词汇本 ({savedVocab.length})
            </button>
          </div>

          {/* ---------- TAB 1: INSTANT WORD / PHRASE / SENTENCE LOOKUP ---------- */}
          {rightTab === "lookup" && (
            <div className="studio-card space-y-4 p-4">
              {lookupLoading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                  正在结合当前句子解析…
                </div>
              ) : lookupError ? (
                <div className="space-y-2 rounded-xl bg-rose-50 p-3.5 text-xs text-rose-800">
                  <div className="font-semibold">{lookupError.message}</div>
                  {lookupError.setupSteps && lookupError.setupSteps.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px]">
                      {lookupError.setupSteps.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : lookupResult ? (
                <div className="space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 lang="en" className="text-lg font-bold text-slate-900">
                          {lookupResult.target}
                        </h2>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                            lookupResult.source_type === "book_glossary"
                              ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                              : lookupResult.source_type === "builtin"
                              ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                              : "bg-sky-50 text-sky-700 ring-1 ring-sky-200"
                          }`}
                        >
                          {lookupResult.source_type === "book_glossary"
                            ? "原书注释"
                            : lookupResult.source_type === "builtin"
                            ? "内置词表"
                            : "GPT 语境"}
                        </span>
                      </div>
                      {lookupResult.ipa && (
                        <div className="mt-0.5 font-mono text-xs text-sky-700">{lookupResult.ipa}</div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={speakingSnippet}
                        onClick={() => void handleSpeakSnippet(lookupResult.target)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-sky-50 text-sky-700 hover:bg-sky-100"
                        title="单独朗读该词/短语"
                      >
                        {speakingSnippet ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Volume2 className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={savingVocab}
                        onClick={() => void handleSaveCurrentLookup()}
                        className={`inline-flex h-8 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold transition ${
                          isCurrentLookupSaved
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                            : "bg-slate-900 text-white hover:bg-slate-800"
                        }`}
                      >
                        {isCurrentLookupSaved ? (
                          <>
                            <BookmarkCheck className="h-3.5 w-3.5" />
                            已收藏
                          </>
                        ) : (
                          <>
                            <Bookmark className="h-3.5 w-3.5" />
                            收藏
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {lookupResult.chinese_meaning && (
                    <div className="rounded-xl bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-900">
                      {lookupResult.chinese_meaning}
                    </div>
                  )}

                  {lookupResult.english_def && (
                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-400">简明英文释义 (B1–B2)</div>
                      <p lang="en" className="text-xs leading-relaxed text-slate-700">
                        {lookupResult.english_def}
                      </p>
                    </div>
                  )}

                  {lookupResult.context_explanation && (
                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-400">结合本句的语境解释</div>
                      <p className="text-xs leading-relaxed text-slate-700">{lookupResult.context_explanation}</p>
                    </div>
                  )}

                  {lookupResult.example_en && (
                    <div className="rounded-xl border border-slate-100 bg-sky-50/40 p-3 text-xs">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="font-semibold text-sky-800">例句</span>
                        <button
                          type="button"
                          onClick={() => void handleSpeakSnippet(lookupResult.example_en)}
                          className="text-sky-700 hover:underline"
                        >
                          听例句
                        </button>
                      </div>
                      <p lang="en" className="font-medium text-slate-800">
                        {lookupResult.example_en}
                      </p>
                      {lookupResult.example_zh && (
                        <p className="mt-1 text-slate-500">{lookupResult.example_zh}</p>
                      )}
                    </div>
                  )}

                  {lookupResult.source_type !== "gpt" && lookupSentence && (
                    <button
                      type="button"
                      onClick={() =>
                        void triggerExplain(lookupResult.target, lookupResult.target_kind, lookupSentence, true)
                      }
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white py-2 text-xs font-semibold text-sky-700 hover:bg-sky-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      用 GPT 结合本句深入解析
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3 py-4 text-center">
                  <BookMarked className="mx-auto h-7 w-7 text-slate-300" />
                  <p className="text-xs leading-relaxed text-slate-500">
                    点击左侧正文中的任意英文单词，或划选一个短语/句子，即可在此查看 IPA、B1–B2 释义、中文意思与单句语境解析。
                  </p>
                  {activeBook && activeBook.glossary.length > 0 && (
                    <div className="border-t border-slate-100 pt-3 text-left">
                      <div className="mb-2 text-[11px] font-semibold text-slate-500">
                        原书自带词汇注释（{activeBook.glossary.length}）
                      </div>
                      <div className="max-h-48 space-y-1.5 overflow-y-auto">
                        {activeBook.glossary.slice(0, 12).map((g) => (
                          <div key={g.id} className="rounded-lg bg-slate-50 p-2 text-xs">
                            <span className="font-semibold text-slate-800">{g.term}</span>
                            <span className="ml-1.5 text-slate-500">{g.definition}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ---------- TAB 2: GEMINI TTS GENERATION, AUDITION & PORTABLE PACK ---------- */}
          {rightTab === "audio" && (
            <div className="studio-card space-y-4 p-4 text-xs">
              {/* Env Variable Status (Booleans only, NEVER prints keys!) */}
              <div className="space-y-2 rounded-xl bg-slate-50 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">环境变量状态（仅本机读取）</span>
                  <button
                    type="button"
                    disabled={checkingAccess}
                    onClick={() => void handleCheckTtsAccess()}
                    className="inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline"
                  >
                    {checkingAccess ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    检测模型权限
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                      config?.gemini_configured
                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                        : "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                    }`}
                  >
                    Gemini: {config?.gemini_configured ? "已配置" : "未配置"}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                      config?.azure_configured
                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                        : "bg-slate-100 text-slate-500 ring-1 ring-slate-200"
                    }`}
                  >
                    Azure F0: {config?.azure_configured ? "已配置" : "未配置"}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                      config?.openai_configured
                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                        : "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                    }`}
                  >
                    OpenAI: {config?.openai_configured ? "已配置" : "未配置"}
                  </span>
                </div>

                {accessCheck && (
                  <div
                    className={`mt-1.5 rounded-lg p-2 text-[11px] ${
                      accessCheck.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"
                    }`}
                  >
                    <div className="font-semibold">{accessCheck.message}</div>
                    {!accessCheck.ok && accessCheck.setup_steps.length > 0 && (
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {accessCheck.setup_steps.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* TTS Provider, Model & Voice Selector */}
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">旁白引擎（可随时切换）</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleSelectProvider("gemini")}
                      className={`rounded-xl border px-2.5 py-2 text-left text-[11px] font-semibold transition ${
                        selectedProvider === "gemini"
                          ? "border-sky-300 bg-sky-50 text-sky-900"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <div>Gemini TTS</div>
                      <div className="mt-0.5 text-[10px] font-normal text-slate-500">最像真人 · $1.22/万词起</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectProvider("azure")}
                      className={`rounded-xl border px-2.5 py-2 text-left text-[11px] font-semibold transition ${
                        selectedProvider === "azure"
                          ? "border-sky-300 bg-sky-50 text-sky-900"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <div>Azure F0 Neural</div>
                      <div className="mt-0.5 text-[10px] font-normal text-slate-500">每月免费 8.3 万词</div>
                    </button>
                  </div>
                </div>

                {selectedProvider === "gemini" ? (
                  <div>
                    <label className="mb-1 block font-semibold text-slate-700">Gemini TTS 模型（不静默更换）</label>
                    <select
                      value={
                        (currentProviderCfg?.models || []).some((m) => m.id === selectedModel)
                          ? selectedModel
                          : "__custom__"
                      }
                      onChange={(e) => {
                        if (e.target.value !== "__custom__") {
                          setSelectedModel(e.target.value);
                        }
                      }}
                      className="studio-input w-full px-3 py-1.5 text-xs"
                    >
                      {(currentProviderCfg?.models || [
                        { id: "gemini-3.8-flash-lite-tts", label: "gemini-3.8-flash-lite-tts（省钱推荐 · 约 $1.22/万词）" },
                        { id: "gemini-3.8-flash-tts", label: "gemini-3.8-flash-tts（旗舰质感 · 约 $1.83/万词）" },
                      ]).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                      <option value="__custom__">自定义模型名…</option>
                    </select>
                    <input
                      type="text"
                      value={selectedModel}
                      onChange={(e) => setSelectedModel(e.target.value)}
                      className="studio-input mt-1.5 w-full px-3 py-1.5 font-mono text-[11px]"
                      placeholder="输入具体 Gemini TTS 模型 ID"
                    />
                  </div>
                ) : (
                  <div className="rounded-xl bg-sky-50/60 px-3 py-2 text-[11px] text-sky-900 ring-1 ring-sky-200/70">
                    Azure Speech Neural（24kHz 无损 WAV）。F0 免费层每月赠送 50 万字符（约 8.3 万英文词），超出后约 $0.96/万词。
                  </div>
                )}

                <div>
                  <label className="mb-1 block font-semibold text-slate-700">旁白音色</label>
                  <select
                    value={selectedVoice}
                    onChange={(e) => setSelectedVoice(e.target.value)}
                    className="studio-input w-full px-3 py-1.5 text-xs"
                  >
                    {(
                      currentProviderCfg?.voices ||
                      config?.voices || [{ id: "Kore", label: "Kore（沉稳清晰 · 默认推荐）", tone: "" }]
                    ).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <label className="inline-flex items-center gap-1.5 text-slate-600">
                    <input
                      type="checkbox"
                      checked={includeHeadings}
                      onChange={(e) => setIncludeHeadings(e.target.checked)}
                    />
                    朗读章节标题
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-slate-600">
                    <input
                      type="checkbox"
                      checked={includeCaptions}
                      onChange={(e) => setIncludeCaptions(e.target.checked)}
                    />
                    朗读图注
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-slate-600">
                    <input
                      type="checkbox"
                      checked={convertMp3}
                      onChange={(e) => setConvertMp3(e.target.checked)}
                    />
                    同时转 MP3
                  </label>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setShowStyleEditor((v) => !v)}
                    className="text-[11px] font-medium text-sky-700 hover:underline"
                  >
                    {showStyleEditor ? "收起旁白风格提示词" : "查看 / 调整旁白风格提示词"}
                  </button>
                  {showStyleEditor && (
                    <textarea
                      rows={4}
                      value={stylePrompt}
                      onChange={(e) => {
                        setStylePrompt(e.target.value);
                        setPreviewConfirmed(false);
                      }}
                      className="studio-input mt-1.5 w-full p-2.5 text-[11px] leading-relaxed"
                    />
                  )}
                </div>
              </div>

              {/* Step 1: Audition Sample */}
              <div className="space-y-2 border-t border-[#e5e8ee] pt-3">
                <div className="font-semibold text-[#142037]">1. 先试听并确认声音</div>
                <button
                  type="button"
                  disabled={!activeBook || previewing}
                  onClick={() => void handlePreviewVoice()}
                  className="btn-secondary w-full"
                >
                  {previewing ? <Loader2 className="h-4 w-4 animate-spin text-[#1d5fd1]" /> : <Volume2 className="h-4 w-4 text-[#1d5fd1]" />}
                  {previewing ? "正在合成试听片段…" : "生成并试听当前声音"}
                </button>

                {previewData && (
                  <div className="space-y-2 rounded-xl bg-emerald-50/70 p-2.5 ring-1 ring-emerald-200">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-800">
                      <span className="flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        试听就绪（{previewData.voice} · {previewData.cached ? "命中缓存" : "新合成"}）
                      </span>
                      <span>{previewData.duration_sec.toFixed(1)}s</span>
                    </div>
                    <audio controls src={previewData.audio_url} className="h-8 w-full" />
                    <p lang="en" className="line-clamp-2 text-[11px] text-slate-600">
                      “{previewData.sample_text}”
                    </p>
                  </div>
                )}
              </div>

              {/* Step 2: Generate Current Chapter OR Whole Book (Cost Guard + Audition Lock) */}
              <div className="space-y-2 border-t border-[#e5e8ee] pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#142037]">2. 批量生成与缓存旁白</span>
                  {!previewConfirmed ? (
                    <span className="text-[11px] font-medium text-amber-700">先试听确认再解锁整本</span>
                  ) : (
                    <span className="text-[11px] font-medium text-emerald-700">✓ 已试听确认</span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!activeBook || !activeChapterId || startingJob || Boolean(estimatingScope)}
                    onClick={() => void handleRequestGenerate("chapter")}
                    className="btn-secondary !min-h-[38px] !px-2.5 !text-xs"
                  >
                    {estimatingScope === "chapter" && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1d5fd1]" />}
                    只生成当前章节
                  </button>
                  <button
                    type="button"
                    disabled={!activeBook || !previewConfirmed || startingJob || Boolean(estimatingScope)}
                    title={previewConfirmed ? "先查看整本预估字数与费用后再确认生成" : "请先完成第 1 步试听确认声音"}
                    onClick={() => void handleRequestGenerate("book")}
                    className="btn-primary !min-h-[38px] !px-2.5 !text-xs"
                  >
                    {estimatingScope === "book" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    生成整本旁白
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  点击后会先弹出词数与预估费用确认框，确认后才开始扣费合成。
                </p>
              </div>

              {/* Active / Recent Job Progress & Resume */}
              {activeJob && (
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">
                      {activeJob.scope === "book" ? "整本生成任务" : "单章生成任务"} ·{" "}
                      <span
                        className={
                          activeJob.status === "completed"
                            ? "text-emerald-700"
                            : activeJob.status === "failed"
                            ? "text-rose-700"
                            : "text-sky-700"
                        }
                      >
                        {activeJob.status}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {activeJob.completed_items}/{activeJob.total_items}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full rounded-full transition-all ${
                        activeJob.status === "failed" ? "bg-rose-500" : "bg-sky-600"
                      }`}
                      style={{ width: `${activeJob.progress_pct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      缓存复用 {activeJob.cached_items} 段 · 失败 {activeJob.failed_items} 段
                    </span>
                    <div className="flex items-center gap-1.5">
                      {(activeJob.status === "running" || activeJob.status === "queued") && (
                        <button
                          type="button"
                          onClick={() => void handleCancelJob(activeJob.id)}
                          className="rounded-lg bg-white px-2 py-1 font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                        >
                          暂停
                        </button>
                      )}
                      {(activeJob.status === "paused" || activeJob.status === "failed") && (
                        <button
                          type="button"
                          onClick={() => void handleResumeJob(activeJob.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 font-semibold text-white hover:bg-sky-700"
                        >
                          <RefreshCw className="h-3 w-3" />
                          断点续跑
                        </button>
                      )}
                    </div>
                  </div>
                  {activeJob.errors.length > 0 && (
                    <div className="max-h-24 overflow-y-auto rounded-lg bg-rose-50 p-2 text-[11px] text-rose-700">
                      {activeJob.errors[activeJob.errors.length - 1].message}
                    </div>
                  )}
                </div>
              )}

              {/* Step 3: Direct MP3 Export + Optional Full Offline Pack */}
              <div className="space-y-2 border-t border-[#e5e8ee] pt-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#142037]">3. 导出音频</span>
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] text-slate-500">语速</span>
                    {[0.85, 1.0, 1.15, 1.25].map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setExportSpeed(sp)}
                        className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold transition ${
                          exportSpeed === sp
                            ? "bg-[#eaf2ff] text-[#174eb0] ring-1 ring-[#bfd7fe]"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        {sp === 1.0 ? "1.0x" : `${sp}x`}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!activeBook || Boolean(exportingMp3Scope)}
                    onClick={() => void handleExportMp3("book")}
                    className="btn-secondary !min-h-[38px] !px-2.5 !text-xs"
                  >
                    {exportingMp3Scope === "book" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1d5fd1]" />
                    ) : (
                      <Download className="h-3.5 w-3.5 text-[#1d5fd1]" />
                    )}
                    导出整本 MP3
                  </button>
                  <button
                    type="button"
                    disabled={!activeBook || !activeChapterId || Boolean(exportingMp3Scope)}
                    onClick={() => void handleExportMp3("chapter")}
                    className="btn-secondary !min-h-[38px] !px-2.5 !text-xs"
                  >
                    {exportingMp3Scope === "chapter" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1d5fd1]" />
                    ) : (
                      <FileAudio className="h-3.5 w-3.5 text-[#1d5fd1]" />
                    )}
                    导出当前章 MP3
                  </button>
                </div>

                {exportMp3Result && (
                  <div className="rounded-xl bg-emerald-50/70 p-2.5 text-[12px] text-emerald-900 ring-1 ring-emerald-200">
                    <div>
                      已合并 {exportMp3Result.paragraph_count} 段（{formatSec(exportMp3Result.duration_sec)} ·{" "}
                      {(exportMp3Result.size_bytes / (1024 * 1024)).toFixed(1)} MB）
                    </div>
                    <a
                      href={exportMp3Result.download_url}
                      download={exportMp3Result.filename}
                      className="mt-1 inline-flex items-center gap-1 font-semibold text-[#174eb0] underline"
                    >
                      <Download className="h-3.5 w-3.5" />
                      再次下载 {exportMp3Result.filename}
                    </a>
                  </div>
                )}

                <button
                  type="button"
                  disabled={!activeBook || exportingPack}
                  onClick={() => void handleExportPack()}
                  className="btn-tertiary w-full"
                >
                  {exportingPack ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Package className="h-3.5 w-3.5 text-slate-500" />}
                  {exportingPack ? "正在打包…" : "另存完整离线听读包（网页 + 词汇 .zip）"}
                </button>
                {exportResult && (
                  <div className="rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-700 ring-1 ring-slate-200">
                    <div>
                      已打包 {exportResult.exported_audio_files} 段音频与 {exportResult.vocab_count} 条词汇。
                    </div>
                    <a
                      href={exportResult.download_url}
                      download
                      className="mt-1 inline-flex items-center gap-1 font-semibold text-sky-700 underline"
                    >
                      <Download className="h-3.5 w-3.5" />
                      下载 {exportResult.slug}.zip
                    </a>
                  </div>
                )}
              </div>

              {jobs.length > 1 && (
                <div className="text-[11px] text-slate-400">
                  历史生成任务：{jobs.length} 条（所有已生成段落均按哈希永久本地缓存，不会重复计费）
                </div>
              )}
            </div>
          )}

          {/* ---------- TAB 3: SAVED VOCABULARY + CSV / MARKDOWN EXPORT ---------- */}
          {rightTab === "vocab" && (
            <div className="studio-card space-y-3 p-4 text-xs">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={vocabSearch}
                    onChange={(e) => {
                      const v = e.target.value;
                      setVocabSearch(v);
                      void refreshVocab(activeBook?.id, v);
                    }}
                    placeholder="搜索收藏词汇…"
                    className="studio-input w-full py-1.5 pl-8 pr-3 text-xs"
                  />
                </div>
                <a
                  href={epubApi.vocabExportUrl("csv", activeBook?.id)}
                  download
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3 w-3" />
                  CSV
                </a>
                <a
                  href={epubApi.vocabExportUrl("md", activeBook?.id)}
                  download
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3 w-3" />
                  MD
                </a>
              </div>

              {savedVocab.length === 0 ? (
                <p className="py-8 text-center text-slate-400">
                  暂无收藏词汇。点击正文单词查看解释后点击「收藏」即可沉淀到这里。
                </p>
              ) : (
                <div className="max-h-[58vh] space-y-2 overflow-y-auto pr-0.5">
                  {savedVocab.map((v) => (
                    <div key={v.id} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span lang="en" className="font-bold text-slate-900">
                            {v.term}
                          </span>
                          {v.ipa && <span className="ml-1.5 font-mono text-[11px] text-sky-700">{v.ipa}</span>}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleSpeakSnippet(v.term)}
                            className="rounded p-1 text-slate-400 hover:bg-white hover:text-sky-700"
                            title="播放发音"
                          >
                            <Volume2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await epubApi.deleteVocab(v.id);
                              await refreshVocab(activeBook?.id, vocabSearch);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-white hover:text-rose-600"
                            title="删除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      {v.chinese_meaning && <div className="font-medium text-slate-800">{v.chinese_meaning}</div>}
                      {v.english_def && <div className="text-[11px] text-slate-600">{v.english_def}</div>}
                      {v.source_sentence && (
                        <div lang="en" className="line-clamp-2 text-[11px] italic text-slate-400">
                          “{v.source_sentence}”
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* ==================== PRE-GENERATION COST GUARD CONFIRMATION MODAL ==================== */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="旁白生成费用预估确认"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
        >
          <div className="studio-card w-full max-w-md space-y-4 p-6 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">
                {pendingConfirm.scope === "book" ? "确认生成整本旁白" : "确认生成当前章节旁白"}
              </h2>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 rounded-2xl bg-slate-50 p-4 text-xs text-slate-700">
              <div className="flex justify-between">
                <span className="text-slate-500">引擎与模型</span>
                <span className="font-mono font-semibold text-slate-900">
                  {pendingConfirm.estimate.provider} / {pendingConfirm.estimate.model}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">音色</span>
                <span className="font-semibold text-slate-900">{pendingConfirm.estimate.voice}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">本次需新合成段落</span>
                <span className="font-semibold text-slate-900">
                  {pendingConfirm.estimate.remaining_paragraphs} 段
                  {pendingConfirm.estimate.cached_paragraphs > 0
                    ? `（已缓存跳过 ${pendingConfirm.estimate.cached_paragraphs} 段）`
                    : ""}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">待合成词数 / 预计时长</span>
                <span className="font-semibold text-slate-900">
                  {pendingConfirm.estimate.remaining_words.toLocaleString()} 词 · 约{" "}
                  {pendingConfirm.estimate.est_duration_min.toFixed(1)} 分钟
                </span>
              </div>
              <div className="flex items-baseline justify-between border-t border-slate-200 pt-2">
                <span className="font-semibold text-slate-800">预估本次费用</span>
                <span className="font-mono text-base font-bold text-sky-700">
                  {pendingConfirm.estimate.remaining_paragraphs === 0
                    ? "$0.00（全部命中缓存）"
                    : pendingConfirm.estimate.provider === "azure"
                    ? "$0.00（F0 免费额度内）"
                    : `约 $${pendingConfirm.estimate.est_cost_usd.toFixed(3)}（≈ ¥${pendingConfirm.estimate.est_cny.toFixed(2)}）`}
                </span>
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-slate-500">{pendingConfirm.estimate.billing_note}</p>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="btn-secondary"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmStartJob()}
                className="btn-primary"
              >
                {pendingConfirm.estimate.remaining_paragraphs === 0 ? "复用缓存完成" : "确认并开始生成"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== STICKY BOTTOM AUDIO PLAYER BAR ==================== */}
      {chapter && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#e5e8ee] bg-white/95 backdrop-blur-xl">
          <div className="mx-auto flex max-w-[1360px] flex-wrap items-center gap-3 px-4 py-2.5 sm:px-6">
            {/* Primary playback controls */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepParagraph(-1)}
                disabled={playableParas.length === 0}
                aria-label="上一段"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={togglePlayPause}
                aria-label={isPlaying ? "暂停" : "播放"}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm hover:bg-sky-700"
              >
                {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 translate-x-[1px]" />}
              </button>
              <button
                type="button"
                onClick={() => stepParagraph(1)}
                disabled={playableParas.length === 0}
                aria-label="下一段"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <SkipForward className="h-4 w-4" />
              </button>
            </div>

            {/* Chapter & Paragraph Progress */}
            <div className="min-w-[180px] flex-1">
              <div className="flex items-center justify-between text-[11px] text-slate-600">
                <span className="truncate font-semibold text-slate-800">
                  {chapter.title} · 第 {Math.max(1, activeParaIndexInChapter + 1)} / {chapter.paragraphs.length} 段
                </span>
                <span className="font-mono tabular-nums text-slate-400">
                  {formatSec(currentTimeSec)} / {formatSec(durationSec)} · 章节 {chapterProgressPct}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-sky-600 transition-all"
                  style={{ width: `${chapterProgressPct}%` }}
                />
              </div>
            </div>

            {/* Speed, Loop, Volume */}
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="播放语速"
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
                className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp.toFixed(2).replace(/\.00$/, ".0")}x
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setLoopParagraph((v) => !v)}
                aria-pressed={loopParagraph}
                className={`inline-flex h-9 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition ${
                  loopParagraph
                    ? "border-sky-300 bg-sky-50 text-sky-800"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Repeat className="h-3.5 w-3.5" />
                循环当前段
              </button>

              <div className="hidden items-center gap-1.5 sm:flex">
                <button
                  type="button"
                  onClick={() => setMuted((v) => !v)}
                  aria-label={muted ? "取消静音" : "静音"}
                  className="text-slate-500 hover:text-slate-900"
                >
                  {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
                <input
                  type="range"
                  aria-label="音量"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    setMuted(false);
                    setVolume(Number(e.target.value));
                  }}
                  className="w-20 accent-sky-600"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
