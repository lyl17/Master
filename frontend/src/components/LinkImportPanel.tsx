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
} from "lucide-react";
import { api } from "../api";
import type {
  ImportAssetResponse,
  ImportEpisode,
  ImportFeedResponse,
  Material,
  RecentImportAsset,
  SavedImportSource,
} from "../types";

interface LinkImportPanelProps {
  groqReady: boolean;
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
  groqReady,
  onMaterialLoaded,
  onGoSettings,
  onCancel,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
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
  const [clipping, setClipping] = useState(false);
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

  const activateAsset = (res: ImportAssetResponse) => {
    setAsset(res);
    setError(null);
    setTranscriptLocked(false);
    const resumeS = res.last_end_sec > 0 && res.last_end_sec < res.duration - 2 ? res.last_end_sec : 0;
    const initE = Math.min(res.duration, resumeS + 30);
    setStartText(formatMMSS(resumeS));
    setEndText(formatMMSS(initE));
    setClipTitle(`${res.title.slice(0, 38)} · ${formatMMSS(resumeS)}`);
    if (res.segments.length > 0) {
      syncTranscriptFromSegments(res, resumeS, initE);
    } else {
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

  const handleCutFromCurrent = () => {
    if (!asset) return;
    const cur = audioRef.current?.currentTime ?? 0;
    const s = Math.max(0, Math.floor(cur));
    const e = Math.min(asset.duration, s + 30);
    applyRange(asset, s, e, false);
    setClipTitle(`${asset.title.slice(0, 38)} · ${formatMMSS(s)}`);
  };

  const handleCutNextFromLast = () => {
    if (!asset) return;
    const base = asset.last_end_sec > 0 ? asset.last_end_sec : endSec;
    if (base >= asset.duration - 1) {
      setHintMsg("已到本期播客末尾，可从头开始或换下一期。");
      return;
    }
    const s = Math.max(0, base);
    const e = Math.min(asset.duration, s + 30);
    applyRange(asset, s, e, false);
    setClipTitle(`${asset.title.slice(0, 38)} · ${formatMMSS(s)}`);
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
    <div className="space-y-4">
      {/* Unified URL Input Bar */}
      <form onSubmit={handleResolve} className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="粘贴 YouTube / Apple Podcasts / RSS / NPR / MP3 直链..."
            className="studio-input h-10 w-full pl-9 pr-3 text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={resolving}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
        >
          {resolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
          {resolving ? "解析中…" : "解析链接"}
        </button>
      </form>

      <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-slate-400">
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">Apple Podcasts（支持 ?i= 单集）</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">RSS / XML</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">YouTube（自动拉字幕）</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">MP3 / M4A / WAV 直链</span>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {hintMsg && !error && (
        <div className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
          <Check className="h-3 w-3" />
          {hintMsg}
        </div>
      )}

      {/* Bookmarked Sources & Recent Cached Episodes (Resume Clipping) */}
      {!feed && !asset && (savedSources.length > 0 || recentAssets.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {savedSources.length > 0 && (
            <div className="rounded-xl border border-amber-200/70 bg-amber-50/35 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-900">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                <span>我收藏的节目 / 链接 ({savedSources.length})</span>
              </div>
              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
                {savedSources.map((src) => (
                  <div
                    key={src.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-200/60 bg-white px-2.5 py-1.5"
                  >
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={() => resolveUrlDirect(src.url)}
                      className="min-w-0 flex-1 text-left transition hover:text-sky-700"
                    >
                      <div className="truncate text-xs font-semibold text-slate-800">{src.title}</div>
                      <div className="truncate text-[10px] text-slate-400">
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
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <Clock className="h-3.5 w-3.5 text-sky-600" />
                <span>最近缓存（点一下接着切下一段）</span>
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
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-left transition hover:border-sky-300 hover:bg-sky-50/40"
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
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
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

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
            {filteredEpisodes.map((ep) => {
              const isBusy = fetchingEpId === ep.id;
              return (
                <button
                  key={ep.id}
                  type="button"
                  disabled={!!fetchingEpId}
                  onClick={() => handleFetchEpisode(ep)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-200/80 bg-white px-3 py-2 text-left transition hover:border-sky-300 hover:bg-sky-50/40 disabled:opacity-60"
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
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-slate-400 tabular-nums">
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
        <div className="space-y-3.5 rounded-xl border border-sky-200/80 bg-sky-50/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-xs font-bold text-slate-900">{asset.title}</span>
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
                  onClick={() => setAsset(null)}
                  className="text-[11px] font-medium text-sky-700 hover:underline"
                >
                  ← 换一期
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAsset(null)}
                  className="text-[11px] font-medium text-slate-500 hover:text-slate-800"
                >
                  ← 返回收藏
                </button>
              )}
            </div>
          </div>

          {/* Native Audio Player + Speed */}
          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center">
            <audio
              ref={audioRef}
              src={asset.audio_url}
              controls
              className="h-9 w-full flex-1"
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

          {/* MM:SS Range + High-Frequency 30s Shortcuts */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-600">切片区间：</span>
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
                className="studio-input h-8 w-20 px-2 text-center font-mono text-xs tabular-nums"
              />
              <span className="text-slate-400">—</span>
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
                className="studio-input h-8 w-20 px-2 text-center font-mono text-xs tabular-nums"
              />
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${
                  isRangeInvalid
                    ? "bg-rose-50 text-rose-700"
                    : isOver30s
                    ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                {isRangeInvalid ? "区间无效" : `${Math.round(clipDuration)}s`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleCutFromCurrent}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-sky-700 hover:bg-sky-50"
              >
                <Scissors className="h-3 w-3" />
                从当前播放位置切 30 秒
              </button>
              <button
                type="button"
                onClick={handleCutNextFromLast}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
              >
                接着上次进度切下一段 (+30s)
              </button>
            </div>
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

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-700">
                参考文本
                {asset.segments.length > 0 && (
                  <span className="ml-1.5 font-normal text-slate-400">
                    （已按 {startText}–{endText} 自动回填字幕）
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
              className="studio-input w-full px-3 py-2 text-xs leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-500">
              {!transcript.trim() && groqReady
                ? "未填文本时将自动用 Groq 转写并生成美式音标 + 语调总谱"
                : "载入后立即生成美式音标、重读/升降调总谱与原声导读"}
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
                {clipping ? "正在裁剪并生成预习总谱…" : "载入此片段并生成预习总谱"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
