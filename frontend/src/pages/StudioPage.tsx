import React, { useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Sparkles,
  Copy,
  Check,
  Upload,
  FileAudio,
  AlertTriangle,
  PlayCircle,
  Send,
  Save,
  BookOpenCheck,
  Loader2,
  Plus,
} from "lucide-react";
import { api } from "../api";
import type { Material, PracticeSession, PublicSettings } from "../types";
import { AudioRecorder } from "../components/AudioRecorder";
import { DualWaveform, type DualWaveformHandle } from "../components/DualWaveform";
import { ProsodyChart } from "../components/ProsodyChart";

interface StudioPageProps {
  materials: Material[];
  activeSession: PracticeSession | null;
  settings: PublicSettings | null;
  onSessionChange: (s: PracticeSession) => void;
  onMaterialCreated: (m: Material) => void;
  onGoSettings: () => void;
}

export const StudioPage: React.FC<StudioPageProps> = ({
  materials,
  activeSession,
  settings,
  onSessionChange,
  onMaterialCreated,
  onGoSettings,
}) => {
  const waveformRef = useRef<DualWaveformHandle | null>(null);

  const [selectedMaterialId, setSelectedMaterialId] = useState<number | "">(
    activeSession?.material_id ?? materials[0]?.id ?? ""
  );
  const [userFile, setUserFile] = useState<File | null>(null);
  const [useAzure, setUseAzure] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Quick new material drawer
  const [showNewMat, setShowNewMat] = useState(materials.length === 0);
  const [newTitle, setNewTitle] = useState("");
  const [newTranscript, setNewTranscript] = useState("");
  const [newRefFile, setNewRefFile] = useState<File | null>(null);
  const [creatingMat, setCreatingMat] = useState(false);

  // AI & Markdown panel state
  const [feedbackDraft, setFeedbackDraft] = useState(activeSession?.feedback_md ?? "");
  const [storyDraft, setStoryDraft] = useState(activeSession?.next_story_md ?? "");
  const [activeTab, setActiveTab] = useState<"feedback" | "story">("feedback");
  const [previewMode, setPreviewMode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Sync drafts when switching session
  React.useEffect(() => {
    if (activeSession) {
      setSelectedMaterialId(activeSession.material_id);
      setFeedbackDraft(activeSession.feedback_md || "");
      setStoryDraft(activeSession.next_story_md || "");
    }
  }, [activeSession?.id]);

  React.useEffect(() => {
    if (!selectedMaterialId && materials.length > 0) {
      setSelectedMaterialId(materials[0].id);
    }
  }, [materials, selectedMaterialId]);

  const showToast = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => setStatusMsg(null), 3200);
  };

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newRefFile) {
      setError("请填写材料标题并上传参考音频。");
      return;
    }
    setError(null);
    setCreatingMat(true);
    try {
      const form = new FormData();
      form.append("title", newTitle.trim());
      form.append("transcript", newTranscript.trim());
      form.append("audio", newRefFile);
      const created = await api.createMaterial(form);
      onMaterialCreated(created);
      setSelectedMaterialId(created.id);
      setNewTitle("");
      setNewTranscript("");
      setNewRefFile(null);
      setShowNewMat(false);
      showToast(`已添加参考材料「${created.title}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setCreatingMat(false);
    }
  };

  const handleCompare = async () => {
    if (!selectedMaterialId) {
      setError("请先选择或创建一段参考材料。");
      return;
    }
    if (!userFile) {
      setError("请先录制或上传你的模仿音频。");
      return;
    }
    setError(null);
    setComparing(true);
    try {
      const form = new FormData();
      form.append("material_id", String(selectedMaterialId));
      form.append("use_azure", String(useAzure));
      form.append("audio", userFile);
      const session = await api.compareAudio(form);
      onSessionChange(session);
      setFeedbackDraft(session.feedback_md || "");
      setStoryDraft(session.next_story_md || "");
      setUserFile(null);
      showToast("双轨声学对比完成！");
    } catch (err) {
      setError(err instanceof Error ? err.message : "对比失败");
    } finally {
      setComparing(false);
    }
  };

  const copyText = async (key: string, text: string, label: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    showToast(`已复制${label}，可直接粘贴`);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleCopyPrompt = async (kind: "coaching" | "next_story" | "siyuan_md") => {
    if (!activeSession) return;
    try {
      const res = await api.getPrompt(activeSession.id, kind);
      const label =
        kind === "coaching" ? "纠音点评 Prompt" : kind === "next_story" ? "下期微故事 Prompt" : "思源格式 Markdown";
      await copyText(kind, res.text, label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成 Prompt 失败");
    }
  };

  const handleAiGenerate = async (kind: "coaching" | "next_story") => {
    if (!activeSession) return;
    setError(null);
    setAiLoading(kind);
    try {
      const res = await api.aiGenerate(activeSession.id, kind);
      if (kind === "coaching") {
        setFeedbackDraft(res.text);
        setActiveTab("feedback");
      } else {
        setStoryDraft(res.text);
        setActiveTab("story");
      }
      setPreviewMode(true);
      onSessionChange(res.session);
      showToast(`已通过 ${res.provider} (${res.model}) 生成并保存`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI 生成失败");
    } finally {
      setAiLoading(null);
    }
  };

  const handleSaveText = async () => {
    if (!activeSession) return;
    setSaving(true);
    try {
      const updated = await api.updateSessionText(activeSession.id, {
        feedback_md: feedbackDraft,
        next_story_md: storyDraft,
      });
      onSessionChange(updated);
      showToast("点评与练习稿已保存到本地 SQLite");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handlePushSiYuan = async () => {
    if (!activeSession) return;
    try {
      // Save latest text before pushing
      await api.updateSessionText(activeSession.id, {
        feedback_md: feedbackDraft,
        next_story_md: storyDraft,
      });
      const res = await api.pushSiYuan(activeSession.id);
      showToast(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "推送思源笔记失败");
    }
  };

  const selectedMaterial = materials.find((m) => m.id === Number(selectedMaterialId));
  const llmReady = settings?.configured.llm_any ?? false;
  const azureReady = settings?.configured.azure ?? false;
  const siyuanReady = settings?.configured.siyuan ?? false;

  return (
    <div className="space-y-5">
      {/* Top status bar */}
      {statusMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-slate-900/95 px-4 py-2.5 text-sm text-emerald-300 shadow-xl backdrop-blur">
          <Check className="h-4 w-4" />
          {statusMsg}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-300">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="text-xs underline opacity-80 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {/* Step 1 & 2 Control Strip */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-300">
              工作台
            </span>
            <h2 className="text-base font-semibold text-slate-100">选择材料 → 录音/上传 → 双轨对比</h2>
          </div>
          <button
            type="button"
            onClick={() => setShowNewMat((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-cyan-300"
          >
            <Plus className="h-3.5 w-3.5" />
            {showNewMat ? "收起新建材料" : "导入新参考材料"}
          </button>
        </div>

        {/* Quick add reference material form */}
        {showNewMat && (
          <form
            onSubmit={handleCreateMaterial}
            className="mb-5 rounded-xl border border-cyan-500/25 bg-slate-950/60 p-4"
          >
            <div className="mb-3 text-xs font-semibold text-cyan-300">导入参考音频（课程原声 / ElevenLabs 导出）</div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-2.5">
                <input
                  type="text"
                  placeholder="材料标题（例如：Day 83 美音模仿）"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="studio-input w-full px-3 py-2 text-sm"
                />
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-900/50 px-3 py-3 text-xs text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-300">
                  <Upload className="h-4 w-4" />
                  <span>{newRefFile ? newRefFile.name : "点击选择或拖入参考音频 (mp3/wav/m4a/webm)"}</span>
                  <input
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(e) => setNewRefFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
              <textarea
                placeholder="粘贴英文原稿（填写后可解锁 Azure 音素打分与更精准的 AI 纠音 Prompt）"
                value={newTranscript}
                onChange={(e) => setNewTranscript(e.target.value)}
                rows={4}
                className="studio-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div className="mt-3 flex justify-end">
              <button
                type="submit"
                disabled={creatingMat}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
              >
                {creatingMat ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileAudio className="h-3.5 w-3.5" />}
                转码并存入材料库
              </button>
            </div>
          </form>
        )}

        <div className="grid gap-4 lg:grid-cols-12">
          {/* Reference selector */}
          <div className="lg:col-span-5">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">1. 选择参考材料</label>
            <select
              value={selectedMaterialId}
              onChange={(e) => setSelectedMaterialId(e.target.value ? Number(e.target.value) : "")}
              className="studio-input w-full px-3 py-2 text-sm"
            >
              <option value="">请选择材料...</option>
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} ({m.duration.toFixed(1)}s)
                </option>
              ))}
            </select>
            {selectedMaterial?.transcript && (
              <p className="mt-2 line-clamp-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs leading-relaxed text-slate-300">
                {selectedMaterial.transcript}
              </p>
            )}
          </div>

          {/* User recording / upload */}
          <div className="lg:col-span-5">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">2. 直接录音 或 上传你的模仿音频</label>
            <div className="flex flex-col gap-2.5">
              <AudioRecorder onRecorded={(file) => setUserFile(file)} disabled={comparing} />
              <div className="flex items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-1.5 text-xs text-slate-300 transition hover:border-amber-500/50 hover:text-amber-300">
                  <Upload className="h-3.5 w-3.5" />
                  <span>{userFile ? userFile.name : "或从本地上传录音"}</span>
                  <input
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(e) => setUserFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                {userFile && (
                  <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                    已就绪
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Analyze button */}
          <div className="flex flex-col justify-between gap-2 lg:col-span-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={useAzure}
                onChange={(e) => setUseAzure(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 accent-cyan-400"
              />
              <span>
                Azure 打分
                <span className={`ml-1 text-[10px] ${azureReady ? "text-emerald-400" : "text-slate-500"}`}>
                  ({azureReady ? "已连接" : "未配置"})
                </span>
              </span>
            </label>
            <button
              type="button"
              disabled={comparing || !selectedMaterialId || !userFile}
              onClick={handleCompare}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-teal-400 px-4 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {comparing ? "分析中..." : "开始双轨对比"}
            </button>
          </div>
        </div>
      </div>

      {/* Results area */}
      {!activeSession ? (
        <div className="studio-card flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-cyan-500/10 text-cyan-300">
            <FileAudio className="h-6 w-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-200">准备好开始第一轮模仿对比</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
            先导入一段 15–45 秒的参考原声，然后直接点击「开始录音」模仿跟读。系统会自动在本地生成归一化音高/响度对比曲线和 Top 5 核心问题卡片。
          </p>
        </div>
      ) : (
        <>
          {/* Transcript bar */}
          {activeSession.material_transcript && (
            <div className="studio-card px-4 py-3 sm:px-5">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-400">对照原稿 · {activeSession.material_title}</span>
                {activeSession.azure?.enabled && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                      准确度 {activeSession.azure.accuracy_score ?? "-"}
                    </span>
                    <span className="rounded bg-cyan-500/15 px-2 py-0.5 text-cyan-300">
                      流利度 {activeSession.azure.fluency_score ?? "-"}
                    </span>
                    <span className="rounded bg-violet-500/15 px-2 py-0.5 text-violet-300">
                      韵律 {activeSession.azure.prosody_score ?? "-"}
                    </span>
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-300">
                      完整度 {activeSession.azure.completeness_score ?? "-"}
                    </span>
                  </div>
                )}
              </div>
              {/* Render clickable words if Azure provided timestamps */}
              {activeSession.azure?.enabled && activeSession.azure.words?.length ? (
                <div className="flex flex-wrap gap-1.5 text-sm leading-relaxed">
                  {activeSession.azure.words.map((w, idx) => {
                    const isOmit = w.error_type === "Omission";
                    const isBad = w.accuracy_score !== null && w.accuracy_score < 70;
                    const isMid = w.accuracy_score !== null && w.accuracy_score >= 70 && w.accuracy_score < 85;
                    return (
                      <button
                        key={`${w.word}-${idx}`}
                        type="button"
                        onClick={() => waveformRef.current?.seekAndPlayRef(w.offset_sec, w.offset_sec + w.duration_sec + 0.15)}
                        title={
                          isOmit
                            ? "漏词 (点击听参考)"
                            : `准确度: ${w.accuracy_score ?? "-"} | 点击听参考`
                        }
                        className={`rounded px-1.5 py-0.5 transition hover:ring-1 hover:ring-cyan-400/60 ${
                          isOmit
                            ? "bg-rose-500/20 text-rose-300 line-through"
                            : isBad
                            ? "bg-rose-500/15 text-rose-300"
                            : isMid
                            ? "bg-amber-500/15 text-amber-200"
                            : "text-slate-200 hover:bg-slate-800"
                        }`}
                      >
                        {w.word}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm leading-relaxed text-slate-200">{activeSession.material_transcript}</p>
              )}
            </div>
          )}

          {/* Dual waveform */}
          <DualWaveform
            ref={waveformRef}
            refUrl={activeSession.ref_audio_url}
            userUrl={activeSession.user_audio_url}
            refDuration={activeSession.ref_duration}
            userDuration={activeSession.user_duration}
          />

          {/* Prosody chart with DTW toggle */}
          <ProsodyChart
            prosody={activeSession.prosody}
            onSelectTime={(t) => waveformRef.current?.seekBoth(t)}
          />

          {/* Bottom Grid: Top 5 Issues + Dual-track AI Panel */}
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Top 5 Core Issues */}
            <div className="studio-card p-4 sm:p-5 lg:col-span-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">核心问题 Top 5（抓大放小）</h3>
                <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-300">
                  {activeSession.azure?.enabled ? "Azure + 韵律联合" : "纯本地韵律"}
                </span>
              </div>

              {activeSession.azure && !activeSession.azure.enabled && (
                <div className="mb-3 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
                  {activeSession.azure.reason}{" "}
                  <button
                    type="button"
                    onClick={onGoSettings}
                    className="text-cyan-400 underline hover:text-cyan-300"
                  >
                    去配置 Azure
                  </button>
                </div>
              )}

              <div className="space-y-2.5">
                {activeSession.top_issues.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    暂未检测到明显异常点，可以对照曲线微调细节。
                  </p>
                ) : (
                  activeSession.top_issues.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => waveformRef.current?.seekAndPlayRef(item.start_sec, item.end_sec)}
                      className="group w-full rounded-xl border border-slate-800 bg-slate-950/65 p-3 text-left transition hover:border-cyan-500/45 hover:bg-slate-900/90"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              item.source === "azure"
                                ? "bg-violet-500/20 text-violet-300"
                                : "bg-cyan-500/15 text-cyan-300"
                            }`}
                          >
                            {item.source === "azure" ? "Azure" : "韵律"}
                          </span>
                          <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                        </div>
                        <PlayCircle className="h-4 w-4 shrink-0 text-slate-500 transition group-hover:text-cyan-300" />
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{item.detail}</p>
                      <div className="mt-1.5 font-mono text-[10px] text-slate-500">
                        {item.start_sec.toFixed(2)}s – {item.end_sec.toFixed(2)}s · 点击定位播放参考音
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Dual-track AI & Markdown Panel */}
            <div className="studio-card flex flex-col p-4 sm:p-5 lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">AI 纠音与复盘（双轨模式）</h3>
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleCopyPrompt("siyuan_md")}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300"
                  >
                    {copiedKey === "siyuan_md" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    复制思源 Markdown
                  </button>
                  {siyuanReady && (
                    <button
                      type="button"
                      onClick={handlePushSiYuan}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-emerald-300 hover:bg-emerald-500/25"
                    >
                      <Send className="h-3 w-3" />
                      直推思源
                    </button>
                  )}
                </div>
              </div>

              {/* Action buttons: Web Copy (always available) + API Direct (highlighted when configured) */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyPrompt("coaching")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-cyan-300"
                >
                  {copiedKey === "coaching" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  复制点评 Prompt (网页版)
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyPrompt("next_story")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-cyan-300"
                >
                  {copiedKey === "next_story" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  复制微故事 Prompt
                </button>

                {llmReady ? (
                  <>
                    <button
                      type="button"
                      disabled={!!aiLoading}
                      onClick={() => handleAiGenerate("coaching")}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/50 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/30 disabled:opacity-50"
                    >
                      {aiLoading === "coaching" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      AI 一键生成点评
                    </button>
                    <button
                      type="button"
                      disabled={!!aiLoading}
                      onClick={() => handleAiGenerate("next_story")}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500/20 border border-violet-400/50 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/30 disabled:opacity-50"
                    >
                      {aiLoading === "next_story" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BookOpenCheck className="h-3.5 w-3.5" />}
                      AI 生成下期练习稿
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={onGoSettings}
                    className="text-xs text-slate-400 underline decoration-dashed hover:text-cyan-300"
                  >
                    填入 Gemini / OpenAI Key 解锁一键生成
                  </button>
                )}
              </div>

              {/* Editor tabs */}
              <div className="mb-2 flex items-center justify-between">
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/70 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveTab("feedback")}
                    className={`rounded-md px-3 py-1 font-medium transition ${
                      activeTab === "feedback" ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    纠音点评 / 老师反馈
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("story")}
                    className={`rounded-md px-3 py-1 font-medium transition ${
                      activeTab === "story" ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    下期定制微故事
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPreviewMode((v) => !v)}
                    className="text-xs text-slate-400 hover:text-cyan-300"
                  >
                    {previewMode ? "切换到编辑" : "Markdown 预览"}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveText}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-900 transition hover:bg-white disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                    保存
                  </button>
                </div>
              </div>

              {previewMode ? (
                <div className="markdown-body min-h-[220px] flex-1 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm">
                  {(activeTab === "feedback" ? feedbackDraft : storyDraft).trim() ? (
                    <ReactMarkdown>{activeTab === "feedback" ? feedbackDraft : storyDraft}</ReactMarkdown>
                  ) : (
                    <p className="text-slate-500">暂无内容。可复制 Prompt 给网页版 Gemini / GPT 后粘贴回来，或启用 API 一键生成。</p>
                  )}
                </div>
              ) : (
                <textarea
                  value={activeTab === "feedback" ? feedbackDraft : storyDraft}
                  onChange={(e) =>
                    activeTab === "feedback" ? setFeedbackDraft(e.target.value) : setStoryDraft(e.target.value)
                  }
                  placeholder={
                    activeTab === "feedback"
                      ? "在此粘贴网页版 Gemini / ChatGPT / 真人老师的点评（支持 Markdown），点击右上角「保存」存入本地数据库..."
                      : "在此粘贴或生成下期 30 秒定制练习微故事..."
                  }
                  className="studio-input min-h-[220px] flex-1 resize-y p-3.5 font-mono text-xs leading-relaxed"
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
