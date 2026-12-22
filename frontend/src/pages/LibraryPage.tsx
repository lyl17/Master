import React, { useEffect, useState } from "react";
import { Trash2, Clock, FolderOpen, AlertCircle, Play, Scissors, RefreshCw, Loader2, Check, Pencil, Sparkles } from "lucide-react";
import { api } from "../api";
import { MiniCropWaveform } from "../components/MiniCropWaveform";
import type { HabitStatsResponse, Material, MistakeStat, PracticeSession, SegmentInfo } from "../types";

interface LibraryPageProps {
  materials: Material[];
  sessions: PracticeSession[];
  onRefresh: () => void;
  onOpenSession: (s: PracticeSession) => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  materials,
  sessions,
  onRefresh,
  onOpenSession,
}) => {
  const [section, setSection] = useState<"materials" | "history" | "habits">("materials");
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

  useEffect(() => {
    api.listMistakes().then(setMistakes).catch(() => {});
    api.getHabits().then(setHabits).catch(() => {});
  }, [sessions.length]);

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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="studio-title">材料与记录</h1>
        <div className="studio-segments" aria-label="浏览内容">
          {([["materials", "材料库"], ["history", "历史练习"], ["habits", "发音档案"]] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={section === id} onClick={() => setSection(id)}
              className="text-slate-600 hover:text-slate-900">{label}</button>
          ))}
        </div>
      </div>
      {notice && (
        <div role="status" className="studio-toast flex items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2.5 text-xs font-medium text-emerald-700 shadow-lg">
          <Check className="h-4 w-4 text-emerald-600" />
          {notice}
        </div>
      )}

      {/* Fossilized Phoneme & Habit Archive */}
      <div hidden={section !== "habits"} className="studio-card p-3 sm:p-5">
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
