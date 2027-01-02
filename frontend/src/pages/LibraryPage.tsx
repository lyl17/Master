import React, { useEffect, useRef, useState } from "react";
import { Trash2, Clock, FolderOpen, AlertCircle, Play, Pause, Scissors, RefreshCw, Loader2, Check, Pencil, Sparkles, Archive, VolumeX, Search, Headphones, Star, ChevronDown, ChevronUp } from "lucide-react";
import { api } from "../api";
import { topicsApi } from "../api/topics";
import { MiniCropWaveform } from "../components/MiniCropWaveform";
import { ExpressionBankView } from "../components/topic/ExpressionBankView";
import { SpokenBlocksMasteryView } from "../components/topic/SpokenBlocksMasteryView";
import { VocabNotebookView } from "../components/topic/VocabNotebookView";
import { WeeklyReportView } from "../components/topic/WeeklyReportView";
import { TimeMachineCard } from "../components/TimeMachineCard";
import type { HabitStatsResponse, Material, MistakeStat, PracticeSession, SegmentInfo, VoiceReviewArchiveItem } from "../types";
import type { TopicSkill, TopicStage, TopicSummaryItem } from "../types/topics";

export type LibrarySection = "topics" | "voice_reviews" | "vocab" | "blocks" | "expressions" | "weekly" | "materials" | "history" | "habits";

interface LibraryPageProps {
  materials: Material[];
  sessions: PracticeSession[];
  initialSection?: LibrarySection;
  initialExpressionSubTab?: "expressions" | "weaknesses";
  onRefresh: () => void;
  onOpenSession: (s: PracticeSession) => void;
  onOpenSessionById?: (sessionId: number) => void;
  onOpenTopic?: (unitId: string, preferredView?: TopicStage) => void;
  onStartTopicWithSkill?: (skill: TopicSkill) => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  materials,
  sessions,
  initialSection,
  initialExpressionSubTab,
  onRefresh,
  onOpenSession,
  onOpenSessionById,
  onOpenTopic,
  onStartTopicWithSkill,
}) => {
  const [section, setSection] = useState<LibrarySection>(initialSection || "topics");
  const [topicItems, setTopicItems] = useState<TopicSummaryItem[]>([]);
  const [topicQuery, setTopicQuery] = useState("");
  const [showArchivedTopics, setShowArchivedTopics] = useState(false);
  const [mistakes, setMistakes] = useState<MistakeStat[]>([]);
  const [habits, setHabits] = useState<HabitStatsResponse | null>(null);
  const [cropMatId, setCropMatId] = useState<number | null>(null);
  const [cropSegments, setCropSegments] = useState<SegmentInfo[]>([]);
  const [cropStart, setCropStart] = useState("0");
  const [cropEnd, setCropEnd] = useState("0");
  const [editMatId, setEditMatId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editTranscript, setEditTranscript] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [voiceNotes, setVoiceNotes] = useState<VoiceReviewArchiveItem[]>([]);
  const [voiceNotesStarOnly, setVoiceNotesStarOnly] = useState(false);
  const [voiceNotesLoading, setVoiceNotesLoading] = useState(false);
  const [expandedNoteId, setExpandedNoteId] = useState<number | null>(null);
  const [playingNoteId, setPlayingNoteId] = useState<number | null>(null);
  const noteAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);

  const stopNoteAudio = () => {
    if (noteAudioRef.current) {
      noteAudioRef.current.pause();
      noteAudioRef.current.onended = null;
      noteAudioRef.current.onpause = null;
      noteAudioRef.current = null;
    }
    setPlayingNoteId(null);
  };

  useEffect(() => {
    return () => stopNoteAudio();
  }, []);

  const loadVoiceNotes = async (starredOnly = voiceNotesStarOnly) => {
    setVoiceNotesLoading(true);
    try {
      const res = await api.listVoiceReviews(starredOnly, 100);
      setVoiceNotes(res.items || []);
    } catch {
      // ignore
    } finally {
      setVoiceNotesLoading(false);
    }
  };

  useEffect(() => {
    if (section === "voice_reviews") {
      void loadVoiceNotes(voiceNotesStarOnly);
    } else {
      stopNoteAudio();
    }
  }, [section, voiceNotesStarOnly]);

  const handleTogglePlayNote = (item: VoiceReviewArchiveItem) => {
    if (playingNoteId === item.id) {
      stopNoteAudio();
      return;
    }
    stopNoteAudio();
    const audio = new Audio(item.audio_url);
    noteAudioRef.current = audio;
    setPlayingNoteId(item.id);
    audio.onended = () => setPlayingNoteId(null);
    audio.onpause = () => {
      if (noteAudioRef.current === audio) setPlayingNoteId(null);
    };
    audio.play().catch(() => setPlayingNoteId(null));
  };

  const handleStarNote = async (item: VoiceReviewArchiveItem) => {
    try {
      const res = await api.toggleVoiceReviewStar(item.id, !item.starred);
      setVoiceNotes((prev) => {
        const updated = prev.map((n) => (n.id === item.id ? res.item : n));
        return voiceNotesStarOnly ? updated.filter((n) => n.starred) : updated;
      });
      showNotice(res.item.starred ? "已收藏该条私教点评" : "已取消收藏");
    } catch {
      // ignore
    }
  };

  const handleDeleteNote = async (item: VoiceReviewArchiveItem) => {
    if (!window.confirm(`确定删除这条「${item.material_title}」的私教语音点评存档吗？`)) return;
    if (playingNoteId === item.id) stopNoteAudio();
    await api.deleteVoiceReview(item.id);
    setVoiceNotes((prev) => prev.filter((n) => n.id !== item.id));
    showNotice("已删除该条语音点评存档");
  };

  const loadTopics = async () => {
    try {
      const res = await topicsApi.listTopics({
        archived: showArchivedTopics ? true : false,
        q: topicQuery,
        limit: 50,
      });
      setTopicItems(res.items);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadTopics();
  }, [showArchivedTopics]);

  useEffect(() => {
    api.listMistakes().then(setMistakes).catch(() => {});
    api.getHabits().then(setHabits).catch(() => {});
  }, [sessions.length]);

  const handleArchiveTopic = async (u: TopicSummaryItem) => {
    await topicsApi.patchTopic(u.id, { archived: !u.archived_at }, u.revision);
    showNotice(u.archived_at ? `已取消归档「${u.title}」` : `已归档「${u.title}」`);
    await loadTopics();
  };

  const handleClearTopicAudio = async (u: TopicSummaryItem) => {
    const pre = await topicsApi.clearTopicAudio(u.id, true);
    const ok = window.confirm(
      `清理主题「${u.title}」的个人录音？\n将删除 ${pre.impact.audio_files_count} 个录音文件，保留文本、复盘与已确认的表达证据。`
    );
    if (!ok) return;
    await topicsApi.clearTopicAudio(u.id, false, pre.impact.revision);
    showNotice(`已清理「${u.title}」的原声文件`);
    await loadTopics();
  };

  const handleDeleteTopic = async (u: TopicSummaryItem) => {
    const pre = await topicsApi.deleteTopic(u.id, true);
    const im = pre.impact;
    const ok = window.confirm(
      `确认删除主题「${im.title}」？\n` +
        `• 将删除：${im.turns_count} 条对话、${im.audio_files_count} 个原声、${im.events_count} 条表达事件` +
        (im.weakness_events_count ? `、${im.weakness_events_count} 条回炉错误记录` : "") +
        (im.orphan_expressions_count > 0 ? `（含 ${im.orphan_expressions_count} 条仅来源于此的表达）` : "") +
        `\n• 将保留：${im.preserved_materials_count} 份已建档的独立发音跟读材料。`
    );
    if (!ok) return;
    await topicsApi.deleteTopic(u.id, false, im.revision);
    showNotice(`已删除主题「${im.title}」`);
    await loadTopics();
  };

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 3000);
  };

  const handleDeleteMaterial = async (id: number, title: string) => {
    if (!window.confirm(`确定删除参考材料「${title}」及其全部练习记录吗？`)) return;
    await api.deleteMaterial(id);
    onRefresh();
  };

  const handleDeleteSession = async (id: number, title: string) => {
    if (!window.confirm(`确定删除这条「${title}」的练习记录吗？`)) return;
    await api.deleteSession(id);
    onRefresh();
  };

  const openCropPanel = async (m: Material) => {
    if (cropMatId === m.id) {
      setCropMatId(null);
      return;
    }
    setCropMatId(m.id);
    setCropStart("0");
    setCropEnd(String(m.duration));
    setCropSegments([]);
    setBusyId(m.id);
    try {
      const res = await api.getMaterialSegments(m.id);
      setCropSegments(res.segments);
      if (res.segments.length > 0) {
        setCropStart(String(res.segments[0].start_sec));
        setCropEnd(String(res.segments[0].end_sec));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyCrop = async (m: Material) => {
    const s = parseFloat(cropStart);
    const e = parseFloat(cropEnd);
    if (isNaN(s) || isNaN(e) || e <= s) {
      alert("请输入有效的起止时间（结束时间须大于开始时间）。");
      return;
    }
    setBusyId(m.id);
    try {
      const res = await api.cropMaterial(m.id, s, e);
      setCropMatId(null);
      onRefresh();
      if (res.forked_from_id) {
        showNotice(`已保留历史记录并另存为新单遍材料「${res.title}」`);
      } else {
        showNotice(`已将「${m.title}」裁剪为单遍 (${(e - s).toFixed(1)}s) 并重建缓存`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const openEditPanel = (m: Material) => {
    if (editMatId === m.id) {
      setEditMatId(null);
      return;
    }
    setCropMatId(null);
    setEditMatId(m.id);
    setEditTitle(m.title);
    setEditTranscript(m.transcript);
  };

  const handleAutoTranscribeMaterial = async (m: Material) => {
    setBusyId(m.id);
    try {
      const form = new FormData();
      form.append("audio_file", m.ref_audio_file);
      const res = await api.transcribeAudio(form);
      setEditTranscript(res.text);
      showNotice(`已通过 Groq (${res.model}) 识别英文原稿，点击「保存修改」即可生效`);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Groq 转写失败，请检查 Groq API Key");
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdit = async (m: Material) => {
    setBusyId(m.id);
    try {
      const updated = await api.updateMaterial(m.id, {
        title: editTitle.trim() || m.title,
        transcript: editTranscript.trim(),
      });
      setEditMatId(null);
      onRefresh();
      if (updated.forked_from_id) {
        showNotice(`已保留历史记录，并另存修订稿材料「${updated.title}」`);
      } else {
        showNotice(`已更新「${updated.title}」的原稿与词级缓存`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRecache = async (m: Material) => {
    setBusyId(m.id);
    try {
      const updated = await api.analyzeMaterialRef(m.id);
      onRefresh();
      showNotice(
        updated.ref_prosody_cached
          ? `已缓存「${m.title}」的词级时间戳与韵律特征`
          : "请先在插件设置配置 Azure Speech Key 并填写英文原稿"
      );
    } finally {
      setBusyId(null);
    }
  };

  const activeGroup: "footprint" | "my_english" | "reports" =
    section === "blocks" || section === "vocab" || section === "expressions"
      ? "my_english"
      : section === "weekly" || section === "habits"
      ? "reports"
      : "footprint";

  const SUB_PILLS: Record<"footprint" | "my_english" | "reports", [LibrarySection, string][]> = {
    footprint: [
      ["topics", "主题记录"],
      ["voice_reviews", "私教点评"],
      ["history", "历史练习"],
      ["materials", "材料库"],
    ],
    my_english: [
      ["blocks", "句式熟练度"],
      ["vocab", "待学生词"],
      ["expressions", "表达与顽固错因"],
    ],
    reports: [
      ["weekly", "每周周报"],
      ["habits", "发音档案"],
    ],
  };

  return (
    <div className="mx-auto max-w-[1160px] space-y-4">
      {/* V2.8: Shrink 8 top-level tabs into 3 clean primary groups */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="studio-title">记录</h1>
        <div className="studio-segments" aria-label="记录分类">
          {(
            [
              ["footprint", "学习足迹", "topics"],
              ["my_english", "我的英语", "blocks"],
              ["reports", "学习报告", "weekly"],
            ] as const
          ).map(([gid, label, defaultSec]) => (
            <button
              key={gid}
              type="button"
              aria-pressed={activeGroup === gid}
              onClick={() => setSection(defaultSec)}
              className="text-slate-600 hover:text-slate-900"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Subtle secondary pills inside the active group */}
      <div className="flex flex-wrap items-center gap-1.5">
        {SUB_PILLS[activeGroup].map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSection(id)}
            className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
              section === id
                ? "bg-sky-600 text-white shadow-xs"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {notice && (
        <div role="status" className="studio-toast flex items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2.5 text-xs font-medium text-emerald-700 shadow-lg">
          <Check className="h-4 w-4 text-emerald-600" />
          {notice}
        </div>
      )}

      {/* Universal Spoken Blocks Proficiency & Favorites */}
      {section === "blocks" && <SpokenBlocksMasteryView />}

      {/* Archived Private-Coach Voice Reviews */}
      {section === "voice_reviews" && (
        <div className="space-y-4">
          <TimeMachineCard onOpenSessionById={onOpenSessionById} />
        <div className="studio-card p-3 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Headphones className="h-4 w-4 text-[#174eb0]" />
              <h2 className="text-base font-semibold text-slate-900">
                私教语音点评资料库 ({voiceNotes.length})
              </h2>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setVoiceNotesStarOnly(false)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  !voiceNotesStarOnly
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:text-slate-900"
                }`}
              >
                全部存档
              </button>
              <button
                type="button"
                onClick={() => setVoiceNotesStarOnly(true)}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  voiceNotesStarOnly
                    ? "bg-amber-500 text-white"
                    : "bg-amber-50 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
                }`}
              >
                <Star className="h-3 w-3 fill-current" />
                仅看已收藏
              </button>
            </div>
          </div>

          {voiceNotesLoading ? (
            <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
              正在加载私教语音点评…
            </div>
          ) : voiceNotes.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              {voiceNotesStarOnly
                ? "还没有收藏的私教点评。在美音工作台听完点评后点「收藏」即可置顶留档。"
                : "还没有私教语音点评存档。在美音工作台完成一次模仿对比后，语音点评会自动保存在这里。"}
            </p>
          ) : (
            <div className="space-y-3">
              {voiceNotes.map((item) => {
                const isPlaying = playingNoteId === item.id;
                const isExpanded = expandedNoteId === item.id;
                const dur = Math.max(0, Math.round(item.duration_sec || 0));
                const durStr = `${Math.floor(dur / 60)}:${dur % 60 < 10 ? "0" : ""}${dur % 60}`;
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border p-3.5 transition ${
                      item.starred
                        ? "border-amber-200/90 bg-amber-50/25"
                        : "border-slate-200/80 bg-slate-50/40"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {item.material_title || `练习 #${item.session_id}`}
                          </span>
                          <span className="rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 ring-1 ring-slate-200">
                            {item.provider === "openai" ? "GPT Audio 1.5" : "Gemini 3.8"}
                            {item.tts_voice ? ` · ${item.tts_voice}` : ""}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {durStr} · {item.created_at.replace("T", " ").slice(0, 16)}
                          </span>
                        </div>
                        {item.headline_zh && (
                          <div className="text-[13px] font-medium text-slate-800">{item.headline_zh}</div>
                        )}
                        {item.focus_points && item.focus_points.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {item.focus_points.map((fp, i) => (
                              <span
                                key={i}
                                className="rounded-md bg-white px-2 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200/80"
                              >
                                <strong className="text-[#174eb0]">{fp.tag_zh}</strong>：{fp.title_zh}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleTogglePlayNote(item)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                            isPlaying
                              ? "bg-[#174eb0] text-white"
                              : "bg-white text-[#174eb0] ring-1 ring-[#174eb0]/25 hover:bg-[#eef4ff]"
                          }`}
                        >
                          {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                          {isPlaying ? "暂停" : "播放语音"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleStarNote(item)}
                          title={item.starred ? "取消收藏" : "收藏为重点学习资料"}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                            item.starred
                              ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300"
                              : "bg-white text-slate-500 ring-1 ring-slate-200 hover:text-amber-700"
                          }`}
                        >
                          <Star className={`h-3.5 w-3.5 ${item.starred ? "fill-amber-500 text-amber-500" : ""}`} />
                          {item.starred ? "已收藏" : "收藏"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedNoteId(isExpanded ? null : item.id)}
                          className="inline-flex items-center gap-0.5 rounded-lg bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:text-slate-900"
                        >
                          {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          详情
                        </button>
                        {onOpenSessionById && (
                          <button
                            type="button"
                            onClick={() => {
                              stopNoteAudio();
                              onOpenSessionById(item.session_id);
                            }}
                            className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700 ring-1 ring-sky-200 hover:bg-sky-100"
                          >
                            打开对比
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteNote(item)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                          title="删除该条存档"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 space-y-2.5 border-t border-slate-200/70 pt-3">
                        {item.strength_zh && (
                          <div className="text-xs text-emerald-700">✓ 亮点：{item.strength_zh}</div>
                        )}
                        {item.focus_points && item.focus_points.length > 0 && (
                          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                            {item.focus_points.map((fp, i) => (
                              <div key={i} className="rounded-lg bg-white p-2.5 text-xs ring-1 ring-slate-200/70">
                                <div className="font-semibold text-slate-900">
                                  {i + 1}. [{fp.tag_zh}] {fp.title_zh}
                                </div>
                                <div className="mt-1 leading-relaxed text-slate-600">{fp.how_zh}</div>
                                {fp.demo_en && (
                                  <div lang="en" className="mt-1 font-mono text-[11px] text-[#174eb0]">
                                    示范：{fp.demo_en}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {item.spoken_script && (
                          <div className="rounded-lg bg-white px-3 py-2 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200/70">
                            <div className="mb-1 text-[11px] font-semibold text-slate-500">语音逐字稿</div>
                            {item.spoken_script}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </div>
      )}

      {/* Master V2 Topic Units */}
      {section === "topics" && (
        <div className="studio-card p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">主题学习记录 ({topicItems.length})</h2>
              <p className="mt-0.5 text-xs text-slate-500">支持按标题或内容检索、归档、单独清理原声或预览后删除。</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadTopics();
                }}
              >
                <input
                  value={topicQuery}
                  onChange={(e) => setTopicQuery(e.target.value)}
                  placeholder="搜索主题或关键词…"
                  className="studio-input px-3 py-1.5 text-xs"
                />
                <button type="submit" className="studio-action">
                  <Search className="h-3.5 w-3.5" />
                </button>
              </form>
              <button
                type="button"
                onClick={() => setShowArchivedTopics((v) => !v)}
                className={`studio-action text-xs ${showArchivedTopics ? "bg-sky-50 text-sky-700" : ""}`}
              >
                {showArchivedTopics ? "查看进行中/已完成" : "查看已归档"}
              </button>
            </div>
          </div>

          {topicItems.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-xs text-slate-500">暂无符合条件的主题记录。</p>
          ) : (
            <div className="space-y-2.5">
              {topicItems.map((u) => (
                <div key={u.id} className="studio-subcard flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">{u.title}</span>
                      <span className="rounded bg-white px-2 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200">
                        {u.stage === "done"
                          ? "已完成"
                          : u.stage === "chat"
                          ? "对话中"
                          : u.stage === "review" || u.stage === "transfer" || u.stage === "drill"
                          ? "巩固中"
                          : "阅读中"}{" "}
                        · {u.level}
                      </span>
                      <span className="text-xs text-slate-500">
                        {u.learner_turn_count} 轮对话 · {u.drills_count} 句精修
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      更新于 {u.updated_at.replace("T", " ").slice(0, 19)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onOpenTopic && (
                      <button
                        type="button"
                        onClick={() => onOpenTopic(u.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                      >
                        <Play className="h-3.5 w-3.5" />
                        打开
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleArchiveTopic(u)}
                      className="studio-action text-xs"
                      title={u.archived_at ? "取消归档" : "归档"}
                    >
                      <Archive className="h-3.5 w-3.5" />
                      {u.archived_at ? "恢复" : "归档"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleClearTopicAudio(u)}
                      className="studio-action text-xs"
                      title="仅清理原声，保留文本与证据"
                    >
                      <VolumeX className="h-3.5 w-3.5" />
                      清原声
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTopic(u)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除主题"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reading Unknown Vocabulary Notebook */}
      {section === "vocab" && <VocabNotebookView onOpenUnit={(id) => onOpenTopic?.(id, "reading")} />}

      {/* Master V2 Expression Bank & Weakness Queue */}
      {section === "expressions" && (
        <ExpressionBankView
          initialSubTab={initialExpressionSubTab}
          onOpenUnit={(id) => onOpenTopic?.(id)}
        />
      )}

      {/* Master V2.3 Weekly Evidence Report */}
      {section === "weekly" && (
        <WeeklyReportView
          onOpenUnit={(id) => onOpenTopic?.(id)}
          onOpenSessionId={(sid) => onOpenSessionById?.(sid)}
          onStartWithSkill={(sk) => onStartTopicWithSkill?.(sk)}
        />
      )}

      {/* Fossilized Phoneme & Habit Archive */}
      {section === "habits" && (
        <div className="space-y-4">
          <TimeMachineCard onOpenSessionById={onOpenSessionById} />
      <div className="studio-card p-3 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-rose-500" />
            <h2 className="text-base font-semibold text-slate-900">顽固音素与习惯</h2>
          </div>
          <span className="text-xs text-slate-500">跨练习聚合 · 已排除误报</span>
        </div>

        {!habits ||
        (habits.habits.length === 0 &&
          habits.phoneme_vectors.length === 0 &&
          habits.recurring_words.length === 0) ? (
          <p className="text-xs text-slate-500">完成对比后，可在这里查看反复出现的音素偏差和失爆习惯。</p>
        ) : (
          <div className="space-y-3.5">
            {habits.habits.map((h) => (
              <div
                key={h.kind}
                className="rounded-xl bg-slate-50 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{h.label}</span>
                    {h.fossilized && (
                      <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
                        高频
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-xs font-semibold text-slate-600 tabular-nums">
                    {h.count} 处 · {h.sessions} 次练习{h.distinct_days > 1 ? ` · 跨 ${h.distinct_days} 天` : ""}
                  </span>
                </div>
                <p className="mt-1.5 text-[13px] text-slate-600">{h.tip}</p>
                {h.examples.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {h.examples.map((ex) => (
                      <span
                        key={ex}
                        className="rounded-md bg-white px-2 py-1 text-xs font-medium text-slate-700"
                      >
                        {ex}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {habits.phoneme_vectors.length > 0 && (
              <div>
                <div className="mb-2 text-[11px] font-semibold text-slate-600">
                  目标音 → 实际偏向
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {habits.phoneme_vectors.map((pv) => (
                    <div
                      key={`${pv.target_ipa}-${pv.actual_ipa ?? "low"}`}
                      className={`studio-subcard p-2.5 ${
                        pv.fossilized ? "border-amber-200 bg-amber-50/50" : ""
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-ipa text-base font-semibold text-slate-900">{pv.vector}</span>
                        <span className="text-[11px] font-medium text-slate-600 tabular-nums">
                          ×{pv.count}
                          {pv.distinct_days > 1 ? ` · ${pv.distinct_days}天` : ""}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500">
                        <span className="truncate">{pv.words.join(" · ") || "—"}</span>
                        {pv.avg_score !== null && (
                          <span className="font-mono text-amber-700 tabular-nums">均 {pv.avg_score}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(habits.recurring_words.length > 0 || mistakes.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                <span className="mr-1 text-xs font-medium text-slate-400">重点词：</span>
                {habits.recurring_words.slice(0, 8).map((rw) => (
                  <span
                    key={rw.word}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-1 text-xs font-medium text-sky-700"
                  >
                    {rw.word}
                    <span className="font-mono text-[10px] opacity-80">
                      {rw.avg_score !== null ? `${Math.round(rw.avg_score)}分` : `×${rw.count}`}
                    </span>
                  </span>
                ))}
                {mistakes.slice(0, 6).map((m) => (
                  <span
                    key={m.label}
                    title={m.sample_detail}
                    className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600"
                  >
                    {m.label}
                    <span className="font-mono text-[9.5px] text-slate-500">×{m.count}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
        </div>
      )}

      {/* Materials */}
      <div hidden={section !== "materials"} className="studio-card p-3 sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-sky-600" />
          <h2 className="text-base font-semibold text-slate-900">参考材料库 ({materials.length})</h2>
        </div>
        {materials.length === 0 ? (
          <p className="text-xs text-slate-500">还没有参考材料，去「对比工作台」导入你的第一段音频吧。</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {materials.map((m) => (
              <div key={m.id} className="studio-subcard p-3 transition hover:border-slate-200 sm:p-4">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <div className="min-w-[150px] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-words text-sm font-semibold text-slate-900">{m.title}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          m.ref_prosody_cached
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-200/70 text-slate-600"
                        }`}
                      >
                        {m.ref_prosody_cached ? "词级已缓存" : "未缓存词级"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-500">
                      <span className="font-mono tabular-nums">{m.duration.toFixed(1)}s</span>
                      <span>练习 {m.session_count ?? 0} 次</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={busyId === m.id}
                      onClick={() => openEditPanel(m)}
                      className="rounded-lg p-1.5 text-slate-500 transition hover:bg-sky-50 hover:text-sky-700"
                      title="编辑标题 / 修正原稿（如将 going to 改为 gonna）"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyId === m.id}
                      onClick={() => openCropPanel(m)}
                      className="rounded-lg p-1.5 text-slate-500 transition hover:bg-amber-50 hover:text-amber-700"
                      title="静音切分 / 裁剪为单遍"
                    >
                      <Scissors className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyId === m.id}
                      onClick={() => handleRecache(m)}
                      className="rounded-lg p-1.5 text-slate-500 transition hover:bg-sky-50 hover:text-sky-700"
                      title="缓存参考原声词级特征（仅消耗 1 次 Azure）"
                    >
                      {busyId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteMaterial(m.id, m.title)}
                      className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                      title="删除材料"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {m.transcript && editMatId !== m.id && (
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-600">{m.transcript}</p>
                )}

                {editMatId === m.id && (
                  <div className="mt-3 space-y-2 rounded-lg border border-sky-200 bg-white p-3">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="studio-input w-full px-2.5 py-1.5 text-xs font-medium"
                      placeholder="材料标题"
                    />
                    <textarea
                      rows={4}
                      value={editTranscript}
                      onChange={(e) => setEditTranscript(e.target.value)}
                      className="studio-input w-full px-2.5 py-1.5 text-xs leading-relaxed"
                      placeholder="修正原稿（口语缩读按实际发音写 gonna / wanna）"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleAutoTranscribeMaterial(m)}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        {busyId === m.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                        Groq 自动识别原稿
                      </button>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditMatId(null)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] text-slate-500 hover:bg-slate-50"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busyId === m.id}
                          onClick={() => handleSaveEdit(m)}
                          className="rounded-lg bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-sky-500"
                        >
                          保存修改
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {cropMatId === m.id && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                    <div className="mb-2 text-[11px] font-medium text-amber-900">
                      裁剪单遍参考音频（保存后自动清理旧缓存）
                    </div>
                    <MiniCropWaveform
                      audioUrl={m.ref_audio_url}
                      startSec={parseFloat(cropStart) || 0}
                      endSec={parseFloat(cropEnd) || m.duration}
                      onRangeChange={(s, e) => {
                        setCropStart(String(s));
                        setCropEnd(String(e));
                      }}
                    />
                    {cropSegments.length > 1 && (
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {cropSegments.map((seg) => (
                          <button
                            key={seg.index}
                            type="button"
                            onClick={() => {
                              setCropStart(String(seg.start_sec));
                              setCropEnd(String(seg.end_sec));
                            }}
                            className="rounded border border-amber-200 bg-white px-2 py-0.5 text-[10px] font-medium text-amber-800 hover:border-amber-400"
                          >
                            第 {seg.index} 遍 ({seg.start_sec}–{seg.end_sec}s)
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <input
                        type="number"
                        step="0.1"
                        value={cropStart}
                        onChange={(e) => setCropStart(e.target.value)}
                        className="studio-input w-20 px-2 py-1 text-xs font-mono"
                      />
                      <span className="text-slate-500">s 至</span>
                      <input
                        type="number"
                        step="0.1"
                        value={cropEnd}
                        onChange={(e) => setCropEnd(e.target.value)}
                        className="studio-input w-20 px-2 py-1 text-xs font-mono"
                      />
                      <span className="text-slate-500">s</span>
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleApplyCrop(m)}
                        className="ml-auto rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-600"
                      >
                        确认裁剪
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Practice Sessions */}
      <div hidden={section !== "history"} className="studio-card p-3 sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <Clock className="h-4 w-4 text-emerald-600" />
          <h2 className="text-base font-semibold text-slate-900">历史练习记录 ({sessions.length})</h2>
        </div>
        {sessions.length === 0 ? (
          <p className="text-xs text-slate-500">暂无练习记录。</p>
        ) : (
          <div className="space-y-2.5">
            {sessions.map((s) => (
              <div
                key={s.id}
                className="studio-subcard flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition hover:border-slate-300"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{s.material_title}</span>
                    {s.azure?.enabled && (
                      <span className="text-xs text-slate-600 tabular-nums">
                        准确 {s.azure.accuracy_score ?? "-"} · 韵律 {s.azure.prosody_score ?? "-"}
                      </span>
                    )}
                    <span className="text-xs text-slate-600 tabular-nums">
                      DTW {s.prosody.summary.pitch_correlation?.toFixed(2) ?? "—"}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                    {s.created_at.replace("T", " ").slice(0, 19)} · {s.user_duration.toFixed(1)}s ·{" "}
                    {s.top_issues.length} 问题 · {s.feedback_md.trim() ? "已含点评" : "待补充点评"}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenSession(s)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 transition hover:bg-sky-100"
                  >
                    <Play className="h-3.5 w-3.5" />
                    打开
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSession(s.id, s.material_title)}
                    className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                    title="删除这条记录"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
