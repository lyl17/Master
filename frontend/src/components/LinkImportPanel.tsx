import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Link2,
  Loader2,
  AlertTriangle,
  Scissors,
  Sparkles,
  Play,
  ArrowRight,
  FileText,
  Radio,
  Search,
  Check,
  Star,
  Clock,
  Trash2,
  SlidersHorizontal,
} from "lucide-react";
import { api } from "../api";
import type {
  ImportAssetResponse,
  ImportEpisode,
  ImportFeedResponse,
  Material,
  RecentImportAsset,
  RecommendedClipPick,
  SavedImportSource,
} from "../types";

interface LinkImportPanelProps {
  playbackBlocked?: boolean;
  groqReady: boolean;
  geminiReady?: boolean;
  onMaterialLoaded: (mat: Material) => void;
  onGoSettings: () => void;
  onCancel?: () => void;
}

const RATES = [0.8, 1.0, 1.2, 1.5];

function formatMMSS(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function formatMMSSFine(sec: number): string {
  const clamped = Math.max(0, Math.round(sec * 10) / 10);
  const whole = Math.floor(clamped);
  const frac = Math.round((clamped - whole) * 10);
  const base = formatMMSS(whole);
  return frac > 0 ? `${base}.${frac}` : base;
}

function parseMMSS(raw: string): number | null {
  const s = (raw || "").trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export const LinkImportPanel: React.FC<LinkImportPanelProps> = ({
  playbackBlocked,
  groqReady,
  geminiReady = false,
  onMaterialLoaded,
  onGoSettings,
  onCancel,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const edgeTimerRef = useRef<number | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [resolving, setResolving] = useState(false);
  const [fetchingEpId, setFetchingEpId] = useState<string | null>(null);
  const [feed, setFeed] = useState<ImportFeedResponse | null>(null);
  const [epFilter, setEpFilter] = useState("");
  const [asset, setAsset] = useState<ImportAssetResponse | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1.0);

  const [startText, setStartText] = useState("00:00");
  const [endText, setEndText] = useState("00:30");
  const [clipTitle, setClipTitle] = useState("");
  const [transcript, setTranscript] = useState("");
  const [transcriptLocked, setTranscriptLocked] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribingWindow, setTranscribingWindow] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const [clipping, setClipping] = useState(false);
  const [curPlaySec, setCurPlaySec] = useState<number | null>(null);
  const [selectedSegRange, setSelectedSegRange] = useState<[number, number] | null>(null);
  const [showManualTime, setShowManualTime] = useState(false);
  const [aiPicks, setAiPicks] = useState<RecommendedClipPick[]>([]);
  const [recommending, setRecommending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hintMsg, setHintMsg] = useState<string | null>(null);
  const [savedSources, setSavedSources] = useState<SavedImportSource[]>([]);
  const [recentAssets, setRecentAssets] = useState<RecentImportAsset[]>([]);
  const [openingAssetId, setOpeningAssetId] = useState<string | null>(null);
  const [savingBookmark, setSavingBookmark] = useState(false);

  const loadBookmarks = async () => {
    try {
      const res = await api.listImportBookmarks();
      setSavedSources(res.sources || []);
      setRecentAssets(res.recent_assets || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadBookmarks();
  }, []);

  const startSec = parseMMSS(startText) ?? 0;
  const endSec = parseMMSS(endText) ?? 0;
  const clipDuration = endSec - startSec;
  const isRangeInvalid = startSec < 0 || endSec <= startSec || (asset ? startSec >= asset.duration : false);
  const isOver30s = clipDuration > 30;

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, asset?.audio_url]);

  useEffect(() => {
    if (playbackBlocked) audioRef.current?.pause();
  }, [playbackBlocked]);

  const syncTranscriptFromSegments = (a: ImportAssetResponse, s: number, e: number) => {
    if (!a.segments || a.segments.length === 0) return;
    const matched = a.segments.filter((seg) => seg.end > s + 0.05 && seg.start < e - 0.05);
    setTranscript(matched.map((m) => m.text).join(" ").trim());
  };

  const applyRange = (a: ImportAssetResponse, s: number, e: number, forceSync = false) => {
    const clampedS = Math.max(0, Math.min(a.duration, s));
    const clampedE = Math.max(clampedS + 1, Math.min(a.duration, e));
    setStartText(formatMMSS(clampedS));
    setEndText(formatMMSS(clampedE));
    if (audioRef.current) {
      audioRef.current.currentTime = clampedS;
    }
    if (forceSync || !transcriptLocked) {
      if (a.segments.length > 0) {
        syncTranscriptFromSegments(a, clampedS, clampedE);
      }
      if (forceSync) setTranscriptLocked(false);
    }
  };

  const selectSentenceRange = (
    a: ImportAssetResponse,
    lo: number,
    hi: number,
    autoSeek = true
  ) => {
    if (!a.segments || a.segments.length === 0) return;
    const clampedLo = Math.max(0, Math.min(a.segments.length - 1, lo));
    const clampedHi = Math.max(clampedLo, Math.min(a.segments.length - 1, hi));
    setSelectedSegRange([clampedLo, clampedHi]);
    const s = Math.max(0, a.segments[clampedLo].start - 0.08);
    const e = Math.min(a.duration, a.segments[clampedHi].end + 0.12);
    setStartText(formatMMSSFine(s));
    setEndText(formatMMSSFine(e));
    setClipTitle(`${a.title.slice(0, 38)} · ${formatMMSS(s)}`);
    setTranscript(
      a.segments
        .slice(clampedLo, clampedHi + 1)
        .map((seg) => seg.text.trim())
        .join(" ")
        .trim()
    );
    setTranscriptLocked(false);
    if (autoSeek && audioRef.current) {
      audioRef.current.currentTime = s;
    }
  };

  const pickAuto30sFromSentence = (a: ImportAssetResponse, startIdx: number, autoSeek = true) => {
    if (!a.segments || !a.segments[startIdx]) return;
    const baseStart = a.segments[startIdx].start;
    let endIdx = startIdx;
    for (let i = startIdx + 1; i < a.segments.length; i++) {
      const candidateDur = a.segments[i].end - baseStart;
      if (candidateDur <= 29.5) {
        endIdx = i;
      } else {
        break;
      }
    }
    selectSentenceRange(a, startIdx, endIdx, autoSeek);
  };

  const handleClickSentence = (idx: number, shiftKey: boolean) => {
    if (!asset) return;
    if (shiftKey && selectedSegRange) {
      const anchor = selectedSegRange[0];
      selectSentenceRange(asset, Math.min(anchor, idx), Math.max(anchor, idx), false);
    } else {
      pickAuto30sFromSentence(asset, idx, true);
    }
  };

  const handleSetSentenceEnd = (idx: number) => {
    if (!asset) return;
    const startIdx = selectedSegRange ? Math.min(selectedSegRange[0], idx) : idx;
    selectSentenceRange(asset, startIdx, Math.max(startIdx, idx), false);
  };

  const handleTranscribeWindow = async (explicitStart?: number) => {
    if (!asset || transcribingWindow) return;
    setError(null);
    setTranscribingWindow(true);
    const anchor =
      explicitStart !== undefined
        ? explicitStart
        : Math.max(0, (audioRef.current?.currentTime ?? startSec) - 2.0);
    try {
      const res = await api.importTranscribeWindow({
        asset_id: asset.asset_id,
        start_sec: anchor,
        window_sec: 120,
      });
      const updated = res.asset;
      setAsset(updated);
      setShowManualTime(false);
      // Auto-select the first complete <=30s sentence chunk inside the newly transcribed window
      const firstInWin = updated.segments.findIndex((seg) => seg.end >= res.window_start + 0.1);
      if (firstInWin >= 0) {
        pickAuto30sFromSentence(updated, firstInWin, false);
      }
      setHintMsg(
        `已识别 ${formatMMSS(res.window_start)}–${formatMMSS(res.window_end)} 共 ${res.added_count} 句，点击任意句子即可按完整句切片`
      );
      loadBookmarks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "窗口转写失败");
    } finally {
      setTranscribingWindow(false);
    }
  };

  const handleRecommendClips = async () => {
    if (!asset || recommending) return;
    setError(null);
    setRecommending(true);
    try {
      const res = await api.importRecommendClip(asset.asset_id);
      setAiPicks(res.picks || []);
      if (res.picks && res.picks.length > 0) {
        selectSentenceRange(asset, res.picks[0].start_idx, res.picks[0].end_idx, true);
        setHintMsg(`Gemini 已精选 ${res.picks.length} 个高价值 ≤30s 片段，已自动选中第 1 个`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI 挑段失败");
    } finally {
      setRecommending(false);
    }
  };

  const activateAsset = (res: ImportAssetResponse) => {
    setAsset(res);
    setAiPicks([]);
    setError(null);
    setTranscriptLocked(false);
    setSelectedSegRange(null);
    setCurPlaySec(null);
    const resumeS = res.last_end_sec > 0 && res.last_end_sec < res.duration - 2 ? res.last_end_sec : 0;
    if (res.segments.length > 0) {
      setShowManualTime(false);
      const idx = res.segments.findIndex((seg) => seg.end > resumeS + 0.1);
      pickAuto30sFromSentence(res, idx >= 0 ? idx : 0, false);
    } else {
      setShowManualTime(false);
      const initE = Math.min(res.duration, resumeS + 29.5);
      setStartText(formatMMSSFine(resumeS));
      setEndText(formatMMSSFine(initE));
      setClipTitle(`${res.title.slice(0, 38)} · ${formatMMSS(resumeS)}`);
      setTranscript("");
    }
    setHintMsg(
      res.cached
        ? "已命中本地缓存，无需重复下载"
        : `音频已缓存（${formatMMSS(res.duration)}）`
    );
  };

  const handleFetchEpisode = async (ep: ImportEpisode) => {
    setError(null);
    setHintMsg(null);
    setFetchingEpId(ep.id);
    try {
      const res = await api.importFetchEpisode({
        audio_url: ep.audio_url,
        title: ep.title,
        transcript_url: ep.transcript_url,
        source_url: feed?.feed_url,
      });
      activateAsset(res);
      loadBookmarks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "拉取单集失败");
    } finally {
      setFetchingEpId(null);
    }
  };

  const resolveUrlDirect = async (targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setError("请粘贴 YouTube、Apple Podcasts、RSS 或音频直链。");
      return;
    }
    setUrlInput(trimmed);
    setError(null);
    setHintMsg(null);
    setResolving(true);
    setFeed(null);
    setAsset(null);
    try {
      const res = await api.importResolve(trimmed);
      if (res.type === "feed") {
        setFeed(res);
        setEpFilter("");
        if (res.selected_episode) {
          await handleFetchEpisode(res.selected_episode);
        }
      } else {
        activateAsset(res);
        loadBookmarks();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "解析链接失败");
    } finally {
      setResolving(false);
    }
  };

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    await resolveUrlDirect(urlInput);
  };

  const handleOpenRecentAsset = async (assetId: string) => {
    setError(null);
    setOpeningAssetId(assetId);
    try {
      const res = await api.getImportAsset(assetId);
      setFeed(null);
      activateAsset(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载缓存音频失败");
    } finally {
      setOpeningAssetId(null);
    }
  };

  const isUrlBookmarked = (url?: string | null) =>
    Boolean(url && savedSources.some((s) => s.url === url.trim()));

  const handleToggleBookmark = async (url: string, title: string, kind: "feed" | "asset") => {
    const cleanUrl = url.trim();
    if (!cleanUrl || savingBookmark) return;
    setSavingBookmark(true);
    try {
      const existing = savedSources.find((s) => s.url === cleanUrl);
      if (existing) {
        await api.deleteImportBookmark(existing.id);
        setSavedSources((prev) => prev.filter((s) => s.id !== existing.id));
        setHintMsg("已取消收藏该链接");
      } else {
        const saved = await api.saveImportBookmark({ url: cleanUrl, title, kind });
        setSavedSources((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)]);
        setHintMsg(`已收藏「${saved.title}」，下次可直接一键打开`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作收藏失败");
    } finally {
      setSavingBookmark(false);
    }
  };

  const handleDeleteBookmark = async (id: number) => {
    try {
      await api.deleteImportBookmark(id);
      setSavedSources((prev) => prev.filter((s) => s.id !== id));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    return () => {
      if (edgeTimerRef.current) window.clearTimeout(edgeTimerRef.current);
    };
  }, []);

  const applyRangeFine = (a: ImportAssetResponse, s: number, e: number, forceSync = false) => {
    const clampedS = Math.max(0, Math.min(a.duration, s));
    const clampedE = Math.max(clampedS + 0.5, Math.min(a.duration, e));
    setStartText(formatMMSSFine(clampedS));
    setEndText(formatMMSSFine(clampedE));
    if (audioRef.current) {
      audioRef.current.currentTime = clampedS;
    }
    if (forceSync || !transcriptLocked) {
      if (a.segments.length > 0) {
        syncTranscriptFromSegments(a, clampedS, clampedE);
      }
      if (forceSync) setTranscriptLocked(false);
    }
  };

  const runSmartSnap = async (
    targetStart: number,
    targetEnd: number | undefined,
    snapStart: boolean
  ) => {
    if (!asset || snapping) return;
    setError(null);
    setSnapping(true);
    try {
      const res = await api.importSnap({
        asset_id: asset.asset_id,
        start_sec: targetStart,
        end_sec: targetEnd,
        max_duration: 29.5,
        snap_start: snapStart,
      });
      applyRangeFine(asset, res.start_sec, res.end_sec, false);
      setClipTitle(`${asset.title.slice(0, 38)} · ${formatMMSS(res.start_sec)}`);
      setHintMsg(
        res.snapped
          ? `已自动吸附${res.method === "subtitle" ? "完整句尾" : "自然停顿"}（${res.duration.toFixed(1)}s，≤30s）`
          : `已定位区间（${res.duration.toFixed(1)}s），可点「听结尾」微调`
      );
    } catch {
      const fallbackE = Math.min(asset.duration, targetStart + 29.5);
      applyRange(asset, targetStart, fallbackE, false);
      setClipTitle(`${asset.title.slice(0, 38)} · ${formatMMSS(targetStart)}`);
    } finally {
      setSnapping(false);
    }
  };

  const handleCutFromCurrent = () => {
    if (!asset) return;
    const cur = audioRef.current?.currentTime ?? 0;
    const s = Math.max(0, cur);
    void runSmartSnap(s, Math.min(asset.duration, s + 29.5), true);
  };

  const handleCutNextFromLast = () => {
    if (!asset) return;
    const base = asset.last_end_sec > 0 ? asset.last_end_sec : endSec;
    if (base >= asset.duration - 1) {
      setHintMsg("已到本期播客末尾，可从头开始或换下一期。");
      return;
    }
    const s = Math.max(0, base);
    void runSmartSnap(s, Math.min(asset.duration, s + 29.5), false);
  };

  const nudgeStart = (delta: number) => {
    if (!asset) return;
    const nextS = Math.max(0, Math.min(endSec - 0.5, startSec + delta));
    applyRangeFine(asset, nextS, endSec, false);
  };

  const nudgeEnd = (delta: number) => {
    if (!asset) return;
    const nextE = Math.max(startSec + 0.5, Math.min(asset.duration, endSec + delta));
    applyRangeFine(asset, startSec, nextE, false);
  };

  const previewEdge = (edge: "start" | "end" | "full") => {
    if (!asset || !audioRef.current || playbackBlocked || isRangeInvalid) return;
    if (edgeTimerRef.current) {
      window.clearTimeout(edgeTimerRef.current);
      edgeTimerRef.current = null;
    }
    const playFrom =
      edge === "start" || edge === "full" ? startSec : Math.max(startSec, endSec - 3.0);
    const playUntil =
      edge === "start" ? Math.min(endSec, startSec + 3.0) : endSec;
    const durSec = Math.max(0.4, playUntil - playFrom);
    audioRef.current.currentTime = playFrom;
    audioRef.current.playbackRate = playbackRate;
    audioRef.current.play().catch(() => {});
    edgeTimerRef.current = window.setTimeout(() => {
      audioRef.current?.pause();
      edgeTimerRef.current = null;
    }, (durSec / Math.max(0.5, playbackRate)) * 1000 + 80);
  };

  const handleTranscribeClip = async () => {
    if (!asset || isRangeInvalid) return;
    setError(null);
    setTranscribing(true);
    try {
      const res = await api.importTranscribeClip({
        asset_id: asset.asset_id,
        start_sec: startSec,
        end_sec: endSec,
      });
      setTranscript(res.text);
      setTranscriptLocked(true);
      setHintMsg(`已用 Groq (${res.model}) 转写当前 ${Math.round(clipDuration)}s 片段`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "转写片段失败");
    } finally {
      setTranscribing(false);
    }
  };

  const handleLoadClip = async () => {
    if (!asset || isRangeInvalid) return;
    setError(null);
    setClipping(true);
    try {
      const res = await api.importClip({
        asset_id: asset.asset_id,
        start_sec: startSec,
        end_sec: Math.min(asset.duration, endSec),
        title: clipTitle.trim() || `${asset.title.slice(0, 38)} · ${formatMMSS(startSec)}`,
        transcript: transcript.trim(),
        create_material: true,
      });
      setAsset((prev) => (prev ? { ...prev, last_end_sec: res.last_end_sec } : prev));
      loadBookmarks();
      if (res.material) {
        onMaterialLoaded(res.material);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "裁剪片段失败");
    } finally {
      setClipping(false);
    }
  };

  const filteredEpisodes = useMemo(() => {
    if (!feed) return [];
    const q = epFilter.trim().toLowerCase();
    if (!q) return feed.episodes;
    return feed.episodes.filter((ep) => ep.title.toLowerCase().includes(q));
  }, [feed, epFilter]);

  return (
    <div className="min-w-0 space-y-3">
      {/* Unified URL Input Bar */}
      <form onSubmit={handleResolve} className={asset ? "hidden" : "flex items-center gap-2"}>
        <div className="relative min-w-0 flex-1">
          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="粘贴节目、单集或音频链接"
            className="studio-input h-10 w-full pl-9 pr-3 text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={resolving}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
        >
          {resolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
          {resolving ? "解析中…" : "解析链接"}
        </button>
      </form>

      {!asset && !feed && (
        <p className="text-xs leading-relaxed text-slate-500">
          支持 Apple Podcasts 节目与单集、RSS、YouTube 字幕和 MP3 / M4A / WAV 直链
        </p>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {hintMsg && !error && (
        <div role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
          <Check className="h-3 w-3" />
          {hintMsg}
        </div>
      )}

      {/* Bookmarked Sources & Recent Cached Episodes (Resume Clipping) */}
      {!feed && !asset && (savedSources.length > 0 || recentAssets.length > 0) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {savedSources.length > 0 && (
            <div className="studio-subcard p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-slate-800">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                <span>收藏节目与链接 ({savedSources.length})</span>
              </div>
              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
                {savedSources.map((src) => (
                  <div
                    key={src.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white hover:bg-sky-50 px-2.5 py-1.5"
                  >
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={() => resolveUrlDirect(src.url)}
                      className="min-w-0 flex-1 text-left transition hover:text-sky-700"
                    >
                      <div className="truncate text-xs font-semibold text-slate-800">{src.title}</div>
                      <div className="truncate text-[11px] text-slate-500">
                        {src.kind === "feed" ? "播客节目源" : "单期/视频"} · {src.url}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteBookmark(src.id)}
                      title="取消收藏"
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {recentAssets.length > 0 && (
            <div className="studio-subcard p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-slate-700">
                <Clock className="h-3.5 w-3.5 text-sky-600" />
                <span>最近缓存</span>
              </div>
              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
                {recentAssets.map((ra) => {
                  const busy = openingAssetId === ra.asset_id;
                  return (
                    <button
                      key={ra.asset_id}
                      type="button"
                      disabled={!!openingAssetId}
                      onClick={() => handleOpenRecentAsset(ra.asset_id)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-left transition hover:border-sky-300 hover:bg-sky-50/40"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-slate-800">{ra.title}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-500 tabular-nums">
                          <span>总长 {formatMMSS(ra.duration)}</span>
                          {ra.last_end_sec > 0 ? (
                            <span className="rounded bg-amber-50 px-1 py-0.5 font-semibold text-amber-800 ring-1 ring-amber-200">
                              已练到 {formatMMSS(ra.last_end_sec)}
                            </span>
                          ) : (
                            <span className="text-slate-400">尚未切片</span>
                          )}
                        </div>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sky-50 px-2 py-1 text-[10.5px] font-medium text-sky-700 ring-1 ring-sky-200">
                        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Scissors className="h-3 w-3" />}
                        {ra.last_end_sec > 0 ? "接着切" : "去切片"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Episode Picker (for Apple Podcasts / RSS feeds) */}
      {feed && !asset && (
        <div className="studio-subcard p-3.5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Radio className="h-3.5 w-3.5 text-sky-600" />
                <span>{feed.show_title}</span>
                <span className="font-normal text-slate-400">· 最近 {feed.episodes.length} 期</span>
              </div>
              <button
                type="button"
                disabled={savingBookmark}
                onClick={() => handleToggleBookmark(feed.feed_url, feed.show_title, "feed")}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                  isUrlBookmarked(feed.feed_url)
                    ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300"
                    : "bg-white text-slate-600 ring-1 ring-slate-200 hover:border-amber-300 hover:text-amber-700"
                }`}
              >
                <Star className={`h-3 w-3 ${isUrlBookmarked(feed.feed_url) ? "fill-amber-400 text-amber-500" : ""}`} />
                {isUrlBookmarked(feed.feed_url) ? "已收藏节目" : "收藏节目"}
              </button>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={epFilter}
                onChange={(e) => setEpFilter(e.target.value)}
                placeholder="筛选单集标题..."
                className="studio-input h-7 w-44 pl-7 pr-2 text-xs"
              />
            </div>
          </div>

          {filteredEpisodes.length === 0 && <p role="status" className="py-6 text-center text-xs text-slate-500">
            {epFilter ? "没有匹配的单集，请更换关键词。" : "该节目没有可选单集。"}
          </p>}
          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
            {filteredEpisodes.map((ep) => {
              const isBusy = fetchingEpId === ep.id;
              return (
                <button
                  key={ep.id}
                  type="button"
                  disabled={!!fetchingEpId}
                  onClick={() => handleFetchEpisode(ep)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 text-left transition hover:border-sky-300 hover:bg-sky-50/40 disabled:opacity-60"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-slate-900">{ep.title}</span>
                      {ep.transcript_url && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                          <FileText className="h-2.5 w-2.5" />
                          含逐字稿
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-slate-500 tabular-nums">
                      {ep.pub_date && <span>{ep.pub_date.slice(0, 16)}</span>}
                      {ep.duration > 0 && <span>· {formatMMSS(ep.duration)}</span>}
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-700 ring-1 ring-sky-200">
                    {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                    {isBusy ? "拉取中" : "选择"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Podcast / Video 30s Clip Workbench */}
      {asset && (
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold text-slate-900" title={asset.title}>{asset.title}</span>
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600 ring-1 ring-slate-200 tabular-nums">
                  总长 {formatMMSS(asset.duration)}
                </span>
                {asset.last_end_sec > 0 && (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200 tabular-nums">
                    上次练到 {formatMMSS(asset.last_end_sec)}
                  </span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={savingBookmark}
                onClick={() => handleToggleBookmark(asset.source_url, asset.title, "asset")}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                  isUrlBookmarked(asset.source_url)
                    ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300"
                    : "bg-white text-slate-600 ring-1 ring-slate-200 hover:border-amber-300 hover:text-amber-700"
                }`}
              >
                <Star className={`h-3 w-3 ${isUrlBookmarked(asset.source_url) ? "fill-amber-400 text-amber-500" : ""}`} />
                {isUrlBookmarked(asset.source_url) ? "已收藏" : "收藏链接"}
              </button>
              {feed ? (
                <button
                  type="button"
                  onClick={() => { setAsset(null); setHintMsg(null); }}
                  className="text-[11px] font-medium text-sky-700 hover:underline"
                >
                  ← 换一期
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => { setAsset(null); setHintMsg(null); }}
                  className="text-[11px] font-medium text-slate-500 hover:text-slate-800"
                >
                  ← 返回收藏
                </button>
              )}
            </div>
          </div>

          {/* Native Audio Player + Speed */}
          <div className="flex flex-col items-center gap-1 rounded-xl bg-slate-50 p-2 sm:flex-row sm:gap-3">
            <audio
              ref={audioRef}
              src={asset.audio_url}
              controls={!playbackBlocked}
              onTimeUpdate={() => {
                if (audioRef.current) setCurPlaySec(audioRef.current.currentTime);
              }}
              className="h-10 w-full shrink-0 sm:flex-1"
            />
            <div className="flex shrink-0 items-center gap-1">
              {RATES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setPlaybackRate(r)}
                  className={`rounded-md px-2 py-1 font-mono text-[10.5px] font-medium transition ${
                    playbackRate === r
                      ? "bg-sky-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {r}x
                </button>
              ))}
            </div>
          </div>

          {/* Transcript-Driven Sentence Picker (No More Blind Cutting!) */}
          {asset.segments.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-sky-200/80 bg-sky-50/50 px-3.5 py-3">
              <div className="min-w-0 flex-1 text-xs text-slate-700">
                <div className="font-semibold text-slate-900">先出逐字稿，再按完整句子选切（不截断）</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  自动识别当前播放位置后 2 分钟（约 1–2 秒，自动缓存），点一下句子就自动凑满 ≤30s 的完整段落。
                </div>
              </div>
              {groqReady ? (
                <button
                  type="button"
                  disabled={transcribingWindow}
                  onClick={() => void handleTranscribeWindow()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-sky-500 disabled:opacity-50"
                >
                  {transcribingWindow ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {transcribingWindow
                    ? "正在识别 2 分钟逐字稿…"
                    : `识别 ${formatMMSS(curPlaySec ?? startSec)} 后 2 分钟`}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onGoSettings}
                  className="shrink-0 rounded-lg border border-sky-200 bg-white px-3 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50"
                >
                  配置免费 Groq Key 解锁按句切片 →
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-800">
                    逐字稿选句（共 {asset.segments.length} 句）
                  </span>
                  {selectedSegRange && (
                    <span className="rounded-full bg-sky-100 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-sky-800 tabular-nums">
                      已选 {selectedSegRange[1] - selectedSegRange[0] + 1} 句 · {clipDuration.toFixed(1)}s
                    </span>
                  )}
                  <span className="hidden text-[11px] text-slate-400 sm:inline">
                    单击一句自动选满 ≤30s · Shift+点选调整终点
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {geminiReady && (
                    <button
                      type="button"
                      disabled={recommending}
                      onClick={() => void handleRecommendClips()}
                      title="让 Gemini 从逐字稿里挑选最适合练你 4 大弱点（R化/z≠dz/L/aɪ）的 ≤30s 精华段落"
                      className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
                    >
                      {recommending ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      {recommending ? "AI 挑段中…" : "AI 挑 30s 精华"}
                    </button>
                  )}
                  {groqReady && (
                  <>
                    {curPlaySec !== null &&
                      !asset.segments.some(
                        (s) => curPlaySec >= s.start - 1 && curPlaySec <= s.end + 1
                      ) && (
                        <button
                          type="button"
                          disabled={transcribingWindow}
                          onClick={() => void handleTranscribeWindow(Math.max(0, curPlaySec - 2))}
                          className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-white px-2 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-50"
                        >
                          {transcribingWindow ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          识别 {formatMMSS(curPlaySec)} 附近 2 分钟
                        </button>
                      )}
                    {asset.segments[asset.segments.length - 1].end < asset.duration - 2 && (
                      <button
                        type="button"
                        disabled={transcribingWindow}
                        onClick={() =>
                          void handleTranscribeWindow(
                            Math.max(0, asset.segments[asset.segments.length - 1].end - 1)
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        {transcribingWindow ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        续识下 2 分钟
                      </button>
                    )}
                  </>
                  )}
                </div>
              </div>

              {aiPicks.length > 0 && (
                <div className="mb-2 grid gap-1.5 sm:grid-cols-2">
                  {aiPicks.map((pk, pIdx) => (
                    <button
                      key={`${pk.start_idx}-${pk.end_idx}-${pIdx}`}
                      type="button"
                      onClick={() => selectSentenceRange(asset, pk.start_idx, pk.end_idx, true)}
                      className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition ${
                        selectedSegRange?.[0] === pk.start_idx && selectedSegRange?.[1] === pk.end_idx
                          ? "border-violet-400 bg-violet-50 ring-1 ring-violet-200"
                          : "border-violet-200/80 bg-white hover:border-violet-300 hover:bg-violet-50/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-violet-900">
                          ✨ 推荐 {pIdx + 1} · {pk.title_tag}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-violet-700 tabular-nums">
                          {pk.duration.toFixed(1)}s
                        </span>
                      </div>
                      {pk.reason && (
                        <p className="mt-0.5 line-clamp-2 text-[10.5px] text-slate-600">{pk.reason}</p>
                      )}
                    </button>
                  ))}
                </div>
              )}

              <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
                {asset.segments.map((seg, idx) => {
                  const inSel =
                    selectedSegRange !== null &&
                    idx >= selectedSegRange[0] &&
                    idx <= selectedSegRange[1];
                  const isStart = selectedSegRange?.[0] === idx;
                  const isEnd = selectedSegRange?.[1] === idx;
                  const isPlayingNow =
                    curPlaySec !== null &&
                    curPlaySec >= seg.start - 0.1 &&
                    curPlaySec <= seg.end + 0.1;
                  return (
                    <div
                      key={`${idx}-${seg.start}`}
                      onClick={(e) => handleClickSentence(idx, e.shiftKey)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleClickSentence(idx, e.shiftKey);
                        }
                      }}
                      className={`group flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                        isPlayingNow
                          ? "border-amber-300 bg-amber-50/90"
                          : inSel
                          ? "border-sky-300 bg-sky-50/90"
                          : "border-transparent bg-white hover:border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <span
                        className={`mt-0.5 shrink-0 font-mono text-[10.5px] tabular-nums ${
                          isPlayingNow
                            ? "font-semibold text-amber-700"
                            : inSel
                            ? "font-semibold text-sky-700"
                            : "text-slate-400"
                        }`}
                      >
                        {formatMMSS(seg.start)}
                      </span>
                      <span
                        className={`min-w-0 flex-1 leading-relaxed ${
                          inSel ? "font-medium text-slate-900" : "text-slate-700"
                        }`}
                      >
                        {seg.text}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {isStart && (
                          <span className="rounded bg-sky-600 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                            起
                          </span>
                        )}
                        {isEnd && !isStart && (
                          <span className="rounded bg-sky-500 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                            止
                          </span>
                        )}
                        {selectedSegRange && idx > selectedSegRange[0] && !isEnd && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSetSentenceEnd(idx);
                            }}
                            className="hidden rounded border border-sky-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-sky-700 hover:bg-sky-50 group-hover:inline-flex"
                          >
                            到这句
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Compact Selected Range Summary + Collapsible Manual Fine-Tuning */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500">已选区间：</span>
                <span className="rounded-md bg-slate-100 px-2 py-1 font-mono text-[11.5px] font-semibold text-slate-800 tabular-nums">
                  {startText} — {endText}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${
                    isRangeInvalid
                      ? "bg-rose-50 text-rose-700"
                      : isOver30s
                      ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                      : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                  }`}
                >
                  {isRangeInvalid ? "区间无效" : `${clipDuration.toFixed(1)}s`}
                </span>
                <button
                  type="button"
                  disabled={isRangeInvalid || playbackBlocked}
                  onClick={() => previewEdge("full")}
                  className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-100 disabled:opacity-45"
                >
                  <Play className="h-2.5 w-2.5" />
                  试听所选
                </button>
                <button
                  type="button"
                  disabled={isRangeInvalid || playbackBlocked}
                  onClick={() => previewEdge("start")}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:border-sky-300 hover:text-sky-700 disabled:opacity-45"
                >
                  <Play className="h-2.5 w-2.5" />
                  听开头 3s
                </button>
                <button
                  type="button"
                  disabled={isRangeInvalid || playbackBlocked}
                  onClick={() => previewEdge("end")}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:border-sky-300 hover:text-sky-700 disabled:opacity-45"
                >
                  <Play className="h-2.5 w-2.5" />
                  听结尾 3s
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {asset.last_end_sec > 0 && (
                  <button
                    type="button"
                    disabled={snapping}
                    onClick={handleCutNextFromLast}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-100 disabled:opacity-50"
                  >
                    续切下一段 ≤30s
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowManualTime((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  {showManualTime ? "收起微调" : "微调时间"}
                </button>
              </div>
            </div>

            {showManualTime && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white">
                    <button
                      type="button"
                      onClick={() => nudgeStart(-1)}
                      title="起点提前 1 秒"
                      className="px-1.5 py-1 font-mono text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      -1s
                    </button>
                    <input
                      type="text"
                      value={startText}
                      onChange={(e) => setStartText(e.target.value)}
                      onBlur={() => {
                        const s = parseMMSS(startText);
                        if (s !== null && !transcriptLocked && asset.segments.length > 0 && endSec > s) {
                          syncTranscriptFromSegments(asset, s, endSec);
                        }
                      }}
                      placeholder="00:00"
                      className="h-7 w-16 border-x border-slate-200 px-1 text-center font-mono text-xs tabular-nums focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => nudgeStart(1)}
                      title="起点延后 1 秒"
                      className="px-1.5 py-1 font-mono text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      +1s
                    </button>
                  </div>
                  <span className="text-slate-400">—</span>
                  <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white">
                    <button
                      type="button"
                      onClick={() => nudgeEnd(-1)}
                      title="终点提前 1 秒"
                      className="px-1.5 py-1 font-mono text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      -1s
                    </button>
                    <input
                      type="text"
                      value={endText}
                      onChange={(e) => setEndText(e.target.value)}
                      onBlur={() => {
                        const e = parseMMSS(endText);
                        if (e !== null && !transcriptLocked && asset.segments.length > 0 && e > startSec) {
                          syncTranscriptFromSegments(asset, startSec, e);
                        }
                      }}
                      placeholder="00:30"
                      className="h-7 w-16 border-x border-slate-200 px-1 text-center font-mono text-xs tabular-nums focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => nudgeEnd(1)}
                      title="终点延后 1 秒"
                      className="px-1.5 py-1 font-mono text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      +1s
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={snapping}
                    onClick={handleCutFromCurrent}
                    className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-white px-2 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-50"
                  >
                    <Scissors className="h-3 w-3" />
                    从播放处切 ≤30s
                  </button>
                  <button
                    type="button"
                    disabled={snapping || isRangeInvalid}
                    onClick={() => void runSmartSnap(startSec, endSec, false)}
                    className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50/70 px-2 py-1 text-[11px] font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-45"
                  >
                    {snapping ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <Sparkles className="h-2.5 w-2.5" />}
                    对齐句尾
                  </button>
                </div>
              </div>
            )}
          </div>

          {isOver30s && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11.5px] text-amber-800">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                当前片段长达 <strong>{Math.round(clipDuration)} 秒</strong>（超过 30 秒），可能触发 Azure 短音频评估限制并增加额度消耗，建议切短到 20–30 秒。
              </span>
            </div>
          )}

          {/* Clip Title + Reference Transcript */}
          <div className="space-y-2">
            <input
              type="text"
              value={clipTitle}
              onChange={(e) => setClipTitle(e.target.value)}
              placeholder="片段标题（自动按单集 + 起止时间填充）"
              className="studio-input h-9 w-full px-3 text-xs"
            />

            {asset.subtitle_source === "youtube_auto" && (
              <div className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>当前为 YouTube 自动字幕，建议核对拼写与标点后再评测。</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-slate-700">
                参考文本
                {asset.segments.length > 0 && (
                  <span className="ml-1.5 text-xs font-normal text-slate-500">
                    {transcriptLocked ? "已手动锁定" : "字幕同步中"}
                  </span>
                )}
              </span>
              <div className="flex items-center gap-2">
                {transcriptLocked && asset.segments.length > 0 && (
                  <button
                    type="button"
                    onClick={() => applyRange(asset, startSec, endSec, true)}
                    className="text-[11px] font-medium text-sky-600 hover:underline"
                  >
                    恢复字幕同步
                  </button>
                )}
                {groqReady ? (
                  <button
                    type="button"
                    disabled={transcribing || isRangeInvalid}
                    onClick={handleTranscribeClip}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                  >
                    {transcribing ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {transcribing ? "转写中…" : `自动转写这 ${Math.max(1, Math.round(clipDuration || 30))} 秒`}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onGoSettings}
                    className="text-[10.5px] text-emerald-700 hover:underline"
                  >
                    配 Groq Key 可一键转写 30 秒 →
                  </button>
                )}
              </div>
            </div>

            <textarea
              rows={3}
              value={transcript}
              onChange={(e) => {
                setTranscript(e.target.value);
                setTranscriptLocked(true);
              }}
              placeholder={
                asset.segments.length > 0
                  ? "字幕已自动回填，可在此校对标点或口语缩读（如 gonna）..."
                  : "该音频无时间戳字幕，可粘贴官网逐字稿对应片段，或点击右上角「自动转写这 30 秒」..."
              }
              className="studio-input w-full px-3 py-2 text-sm leading-relaxed"
            />
          </div>

          <div className="sticky bottom-2 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white py-2">
            <span className="text-[11px] text-slate-500">
              {!transcript.trim() && groqReady
                ? "未填原稿，将用 Groq 自动转写"
                : "载入后生成预习总谱"}
            </span>
            <div className="flex items-center gap-2">
              {onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600 hover:bg-slate-50"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                disabled={clipping || isRangeInvalid}
                onClick={handleLoadClip}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
              >
                {clipping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scissors className="h-3.5 w-3.5" />}
                {clipping ? "正在生成总谱…" : "载入片段"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
