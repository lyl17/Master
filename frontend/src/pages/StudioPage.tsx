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
  ChevronDown,
  ChevronUp,
  RotateCcw,
  KeyRound,
  Scissors,
} from "lucide-react";
import { api } from "../api";
import type {
  AzureWord,
  DetectSegmentsResponse,
  Material,
  PracticeSession,
  PublicSettings,
} from "../types";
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
  const [userDetect, setUserDetect] = useState<DetectSegmentsResponse | null>(null);
  const [selectedTakeIdx, setSelectedTakeIdx] = useState<number>(1);
  const [detectingUser, setDetectingUser] = useState(false);

  const [useAzure, setUseAzure] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Collapsible controls when viewing a session
  const [controlsOpen, setControlsOpen] = useState(!activeSession);
  const [showNewMat, setShowNewMat] = useState(materials.length === 0);
  const [newTitle, setNewTitle] = useState("");
  const [newTranscript, setNewTranscript] = useState("");
  const [newRefFile, setNewRefFile] = useState<File | null>(null);
  const [refDetect, setRefDetect] = useState<DetectSegmentsResponse | null>(null);
  const [selectedRefSegIdx, setSelectedRefSegIdx] = useState<number>(1);
  const [detectingRef, setDetectingRef] = useState(false);
  const [creatingMat, setCreatingMat] = useState(false);

  // Selected word for phoneme + prosody inspection
  const [inspectedWord, setInspectedWord] = useState<AzureWord | null>(null);

  // AI & Markdown panel state
  const [feedbackDraft, setFeedbackDraft] = useState(activeSession?.feedback_md ?? "");
  const [storyDraft, setStoryDraft] = useState(activeSession?.next_story_md ?? "");
  const [activeTab, setActiveTab] = useState<"feedback" | "story">("feedback");
  const [previewMode, setPreviewMode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  React.useEffect(() => {
    if (activeSession) {
      setSelectedMaterialId(activeSession.material_id);
      setFeedbackDraft(activeSession.feedback_md || "");
      setStoryDraft(activeSession.next_story_md || "");
      setInspectedWord(null);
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

  const selectedMaterial = materials.find((m) => m.id === Number(selectedMaterialId));

  // Auto-detect multi-pass when user selects a new reference audio file
  const handleSelectNewRefFile = async (file: File | null) => {
    setNewRefFile(file);
    setRefDetect(null);
    setSelectedRefSegIdx(1);
    if (!file) return;
    setDetectingRef(true);
    try {
      const form = new FormData();
      form.append("audio", file);
      const res = await api.detectAudioSegments(form);
      setRefDetect(res);
      setSelectedRefSegIdx(res.recommended_index || 1);
    } catch {
      // Fallback: user can still submit whole audio
    } finally {
      setDetectingRef(false);
    }
  };

  // Auto-detect multi-take when user records or uploads imitation audio
  const handleUserAudioReady = async (file: File) => {
    setUserFile(file);
    setUserDetect(null);
    setSelectedTakeIdx(1);
    setDetectingUser(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("audio", file);
      form.append("ref_duration", String(selectedMaterial?.duration ?? 0));
      const res = await api.detectAudioSegments(form);
      setUserDetect(res);
      setSelectedTakeIdx(res.recommended_index || 1);
      if (res.multi_take) {
        showToast(`检测到 ${res.segments.length} 遍复述，已默认选中与参考时长最接近的第 ${res.recommended_index} 遍`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "静音切分检测失败");
    } finally {
      setDetectingUser(false);
    }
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
      if (refDetect?.multi_take) {
        const seg = refDetect.segments.find((s) => s.index === selectedRefSegIdx);
        if (seg) {
          form.append("start_sec", String(seg.start_sec));
          form.append("end_sec", String(seg.end_sec));
        }
      }
      const created = await api.createMaterial(form);
      onMaterialCreated(created);
      setSelectedMaterialId(created.id);
      setNewTitle("");
      setNewTranscript("");
      setNewRefFile(null);
      setRefDetect(null);
      setShowNewMat(false);
      showToast(
        created.ref_prosody_cached
          ? `已保存单遍参考「${created.title}」并缓存词级韵律特征`
          : `已添加参考材料「${created.title}」`
      );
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
    if (!userFile && !userDetect?.audio_file) {
      setError("请先录制或上传你的模仿音频。");
      return;
    }
    setError(null);
    setComparing(true);
    try {
      const form = new FormData();
      form.append("material_id", String(selectedMaterialId));
      form.append("use_azure", String(useAzure));

      if (userDetect?.audio_file) {
        form.append("audio_file", userDetect.audio_file);
        const seg = userDetect.segments.find((s) => s.index === selectedTakeIdx);
        if (seg && userDetect.multi_take) {
          form.append("start_sec", String(seg.start_sec));
          form.append("end_sec", String(seg.end_sec));
        }
      } else if (userFile) {
        form.append("audio", userFile);
      }

      const session = await api.compareAudio(form);
      onSessionChange(session);
      setFeedbackDraft(session.feedback_md || "");
      setStoryDraft(session.next_story_md || "");
      setUserFile(null);
      setUserDetect(null);
      setControlsOpen(false);
      showToast(
        session.prosody.summary.duration_mismatch
          ? "已保存记录，但检测到时长不匹配（已熔断 DTW 曲线）"
          : "V1.1 单遍对齐对比完成！"
      );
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
        kind === "coaching" ? "纠音点评 Prompt（含 JSON 证据）" : kind === "next_story" ? "下期微故事 Prompt" : "思源格式 Markdown";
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

  // Lookup word-level alignment pair for any Azure word
  const findAlignmentForWord = (word: string) => {
    const clean = word.toLowerCase().replace(/[^a-z0-9']+/g, "");
    return activeSession?.word_alignment?.find((p) => p.norm === clean);
  };

  const llmReady = settings?.configured.llm_any ?? false;
  const azureReady = settings?.configured.azure ?? false;
  const siyuanReady = settings?.configured.siyuan ?? false;

  const scoreTone = (val?: number | null) => {
    if (val === undefined || val === null) return "border-white/10 bg-white/5 text-slate-400";
    if (val >= 90) return "border-emerald-400/30 bg-emerald-500/12 text-emerald-300";
    if (val >= 80) return "border-cyan-400/30 bg-cyan-500/12 text-cyan-300";
    if (val >= 70) return "border-amber-400/30 bg-amber-500/12 text-amber-300";
    return "border-rose-400/30 bg-rose-500/12 text-rose-300";
  };

  const inspectedPair = inspectedWord ? findAlignmentForWord(inspectedWord.word) : undefined;

  return (
    <div className="space-y-4">
      {statusMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-[#0d1320]/95 px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-2xl backdrop-blur">
          <Check className="h-4 w-4" />
          {statusMsg}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="underline opacity-80 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {/* Compact Collapsible Capture Panel */}
      <div className="studio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <span className="rounded-md border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-cyan-300">
              {activeSession ? "当前练习" : "新建对比"}
            </span>
            <h2 className="text-sm font-semibold text-slate-100">
              {activeSession ? activeSession.material_title : "导入单遍参考音频 → 录制模仿 → 词级对齐对比"}
            </h2>
            {activeSession && (
              <span className="hidden text-[11px] text-slate-500 tabular-nums sm:inline">
                Ref {activeSession.ref_duration.toFixed(1)}s · Mine {activeSession.user_duration.toFixed(1)}s
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setControlsOpen(true);
                setShowNewMat((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/40 hover:text-cyan-300"
            >
              <Plus className="h-3.5 w-3.5" />
              新参考材料
            </button>
            {activeSession && (
              <button
                type="button"
                onClick={() => setControlsOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition hover:bg-cyan-500/20"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {controlsOpen ? "收起录音栏" : "重录 / 新对比"}
                {controlsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>

        {(controlsOpen || !activeSession) && (
          <div className="border-t border-white/[0.06] px-4 py-4 sm:px-5">
            {showNewMat && (
              <form onSubmit={handleCreateMaterial} className="studio-subcard mb-4 border-cyan-400/25 p-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-cyan-300">
                    导入参考音频（确保与英文原稿 1:1 单遍对应）
                  </span>
                  {detectingRef && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                      <Loader2 className="h-3 w-3 animate-spin" /> 正在静音切分检测...
                    </span>
                  )}
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-2.5">
                    <input
                      type="text"
                      placeholder="材料标题（例如：Day 83 美音模仿 · 单遍）"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      className="studio-input w-full px-3 py-2 text-sm"
                    />
                    <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-white/15 bg-white/[0.02] px-3 py-3 text-xs text-slate-300 transition hover:border-cyan-400/45 hover:text-cyan-300">
                      <Upload className="h-4 w-4" />
                      <span>{newRefFile ? newRefFile.name : "选择或拖入参考音频 (mp3/wav/m4a/webm)"}</span>
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => handleSelectNewRefFile(e.target.files?.[0] ?? null)}
                      />
                    </label>

                    {/* Auto-split selector if reference contains multiple passes */}
                    {refDetect?.multi_take && (
                      <div className="rounded-lg border border-amber-400/30 bg-amber-500/8 p-2.5">
                        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-200">
                          <Scissors className="h-3.5 w-3.5" />
                          检测到 {refDetect.segments.length} 段语音（可能包含多遍），请勾选要保存的单遍：
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {refDetect.segments.map((seg) => (
                            <button
                              key={seg.index}
                              type="button"
                              onClick={() => setSelectedRefSegIdx(seg.index)}
                              className={`rounded-md px-2.5 py-1 text-[11px] font-medium tabular-nums transition ${
                                selectedRefSegIdx === seg.index
                                  ? "bg-amber-400 text-slate-950"
                                  : "border border-white/10 bg-black/30 text-slate-300 hover:border-amber-400/40"
                              }`}
                            >
                              第 {seg.index} 遍 ({seg.start_sec.toFixed(1)}–{seg.end_sec.toFixed(1)}s · {seg.duration.toFixed(1)}s)
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <textarea
                      placeholder="粘贴单遍英文原稿..."
                      value={newTranscript}
                      onChange={(e) => setNewTranscript(e.target.value)}
                      rows={4}
                      className="studio-input w-full flex-1 px-3 py-2 text-sm"
                    />
                    <p className="text-[11px] text-amber-200/80">
                      提示：口语缩读请按实际发音填写（如写 <code className="text-cyan-300">gonna</code> 而不是 <code className="text-slate-400">going to</code>），避免词级对齐错位。
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewMat(false)}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={creatingMat}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-400 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-50"
                  >
                    {creatingMat ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileAudio className="h-3.5 w-3.5" />}
                    {refDetect?.multi_take ? `裁剪第 ${selectedRefSegIdx} 遍并保存` : "转码并存入材料库"}
                  </button>
                </div>
              </form>
            )}

            <div className="grid gap-4 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <label className="mb-1.5 block text-[11px] font-medium text-slate-400">1. 选择单遍参考材料</label>
                <select
                  value={selectedMaterialId}
                  onChange={(e) => setSelectedMaterialId(e.target.value ? Number(e.target.value) : "")}
                  className="studio-input w-full px-3 py-2 text-sm"
                >
                  <option value="">请选择材料...</option>
                  {materials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title} ({m.duration.toFixed(1)}s) {m.ref_prosody_cached ? "· 已缓存词级" : ""}
                    </option>
                  ))}
                </select>
                {selectedMaterial?.transcript && (
                  <p className="mt-2 line-clamp-2 rounded-lg border border-white/[0.06] bg-black/30 px-3 py-1.5 text-xs text-slate-400">
                    {selectedMaterial.transcript}
                  </p>
                )}
              </div>

              <div className="lg:col-span-5">
                <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                  2. 直接录音 或 上传模仿音频（自动检测多遍复述）
                </label>
                <div className="flex flex-col gap-2">
                  <AudioRecorder onRecorded={handleUserAudioReady} disabled={comparing} />
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-300 transition hover:border-amber-400/45 hover:text-amber-300">
                      <Upload className="h-3.5 w-3.5" />
                      <span>{userFile ? userFile.name : "或从本地上传录音"}</span>
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleUserAudioReady(f);
                        }}
                      />
                    </label>
                    {detectingUser && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                        <Loader2 className="h-3 w-3 animate-spin" /> 拆遍检测中...
                      </span>
                    )}
                    {userDetect && !userDetect.multi_take && (
                      <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 tabular-nums">
                        单遍 {userDetect.total_duration.toFixed(1)}s 已就绪
                      </span>
                    )}
                  </div>

                  {/* Multi-take switcher */}
                  {userDetect?.multi_take && (
                    <div className="rounded-lg border border-cyan-400/30 bg-cyan-500/8 p-2.5">
                      <div className="mb-1.5 text-[11px] font-medium text-cyan-200">
                        检测到 {userDetect.segments.length} 遍复述（连续静音 &gt;1s 自动切分），请选择单遍参与对比：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {userDetect.segments.map((seg) => (
                          <button
                            key={seg.index}
                            type="button"
                            onClick={() => setSelectedTakeIdx(seg.index)}
                            className={`rounded-md px-2.5 py-1 text-[11px] font-medium tabular-nums transition ${
                              selectedTakeIdx === seg.index
                                ? "bg-cyan-400 text-slate-950 font-semibold"
                                : "border border-white/10 bg-black/30 text-slate-300 hover:border-cyan-400/40"
                            }`}
                          >
                            第 {seg.index} 遍 ({seg.duration.toFixed(1)}s)
                            {seg.index === userDetect.recommended_index ? " · 推荐" : ""}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-col justify-end gap-2 lg:col-span-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={useAzure}
                    onChange={(e) => setUseAzure(e.target.checked)}
                    className="rounded border-white/20 bg-slate-900 accent-cyan-400"
                  />
                  <span>
                    Azure 词级打分
                    <span className={`ml-1 text-[10px] ${azureReady ? "text-emerald-400" : "text-slate-500"}`}>
                      ({azureReady ? "在线" : "未配"})
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  disabled={comparing || detectingUser || !selectedMaterialId || (!userFile && !userDetect?.audio_file)}
                  onClick={handleCompare}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-teal-400 px-4 py-2.5 text-xs font-semibold text-slate-950 shadow-lg shadow-cyan-500/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {comparing ? "分析中..." : userDetect?.multi_take ? `对比第 ${selectedTakeIdx} 遍` : "开始双轨对比"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Results area */}
      {!activeSession ? (
        <div className="studio-card flex flex-col items-center justify-center px-6 py-20 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-cyan-500/10 text-cyan-300 ring-1 ring-cyan-400/20">
            <FileAudio className="h-6 w-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-200">准备好开始 V1.1 单遍精准对比</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
            导入单遍参考原声并录制/上传模仿录音。系统会自动拆遍、执行词级韵律与 IPA NBest 音素诊断，并支持 ±0.4s 上下文精准 A/B 点读。
          </p>
        </div>
      ) : (
        <>
          {/* Azure Score Hero + Interactive Transcript */}
          {activeSession.material_transcript && (
            <div className="studio-card p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-slate-200">对照原稿</span>
                  {activeSession.azure?.enabled && (
                    <span className="text-[11px] text-slate-500">
                      · 点击任意单词可双轨 A/B 点读（±0.4s 上下文）并查看 IPA NBest 音素与重音差值
                    </span>
                  )}
                </div>
                {activeSession.azure?.enabled && (
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                    <span className={`rounded-lg border px-2.5 py-1 font-semibold ${scoreTone(activeSession.azure.accuracy_score)}`}>
                      准确 {activeSession.azure.accuracy_score ?? "-"}
                    </span>
                    <span className={`rounded-lg border px-2.5 py-1 font-semibold ${scoreTone(activeSession.azure.fluency_score)}`}>
                      流利 {activeSession.azure.fluency_score ?? "-"}
                    </span>
                    <span className={`rounded-lg border px-2.5 py-1 font-semibold ${scoreTone(activeSession.azure.prosody_score)}`}>
                      韵律 {activeSession.azure.prosody_score ?? "-"}
                    </span>
                    <span className={`rounded-lg border px-2.5 py-1 font-semibold ${scoreTone(activeSession.azure.completeness_score)}`}>
                      完整 {activeSession.azure.completeness_score ?? "-"}
                    </span>
                  </div>
                )}
              </div>

              {activeSession.azure?.enabled && activeSession.azure.words?.length ? (
                <>
                  <div className="flex flex-wrap gap-1 text-[13.5px] leading-relaxed">
                    {activeSession.azure.words.map((w, idx) => {
                      const isOmit = w.error_type === "Omission";
                      const isBad = w.accuracy_score !== null && w.accuracy_score < 70;
                      const isMid = w.accuracy_score !== null && w.accuracy_score >= 70 && w.accuracy_score < 85;
                      const pair = findAlignmentForWord(w.word);
                      const hasStressFlag = pair?.diagnosis === "over_stress" || pair?.diagnosis === "under_stress";
                      const isSelected = inspectedWord === w;
                      return (
                        <button
                          key={`${w.word}-${idx}`}
                          type="button"
                          onClick={() => {
                            setInspectedWord(w);
                            const rS = pair?.ref_start_sec ?? w.offset_sec;
                            const rE = pair?.ref_end_sec ?? w.offset_sec + w.duration_sec;
                            const uS = pair?.user_start_sec ?? w.offset_sec;
                            const uE = pair?.user_end_sec ?? w.offset_sec + w.duration_sec;
                            waveformRef.current?.playABWordPair(rS, rE, uS, uE, 0.4);
                          }}
                          className={`rounded-md px-1.5 py-0.5 transition hover:ring-1 hover:ring-cyan-400/50 ${
                            isSelected ? "ring-1 ring-cyan-400 " : ""
                          }${hasStressFlag ? "underline decoration-cyan-400/80 decoration-2 underline-offset-4 " : ""}${
                            isOmit
                              ? "bg-rose-500/20 text-rose-300 line-through"
                              : isBad
                              ? "bg-rose-500/15 text-rose-300 font-medium"
                              : isMid
                              ? "bg-amber-500/12 text-amber-200"
                              : "text-slate-300 hover:bg-white/[0.06]"
                          }`}
                        >
                          {w.word}
                        </button>
                      );
                    })}
                  </div>

                  {/* Phoneme + word-prosody inspector strip */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 text-[11px]">
                    {inspectedWord ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-100">{inspectedWord.word}</span>
                        <span className="font-mono text-cyan-300 tabular-nums">
                          {inspectedWord.accuracy_score ?? "-"}分
                        </span>
                        {inspectedPair?.delta_db !== null && inspectedPair?.delta_db !== undefined && (
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                            Δ响度 {inspectedPair.delta_db > 0 ? "+" : ""}
                            {inspectedPair.delta_db}dB
                            {inspectedPair.delta_st !== null && inspectedPair.delta_st !== undefined
                              ? ` · Δ音高 ${inspectedPair.delta_st > 0 ? "+" : ""}${inspectedPair.delta_st}st`
                              : ""}
                            {inspectedPair.dur_ratio ? ` · 时长 ${inspectedPair.dur_ratio}x` : ""}
                          </span>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {inspectedWord.phonemes.map((p, i) => {
                            const topAlt =
                              p.nbest_phonemes?.[0] && p.nbest_phonemes[0].phoneme !== p.phoneme
                                ? p.nbest_phonemes[0].phoneme
                                : null;
                            return (
                              <span
                                key={`${p.phoneme}-${i}`}
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                                  p.accuracy_score < 60
                                    ? "bg-rose-500/20 text-rose-300"
                                    : p.accuracy_score < 75
                                    ? "bg-amber-500/15 text-amber-200"
                                    : "bg-white/[0.05] text-slate-300"
                                }`}
                              >
                                /{p.phoneme}/ {Math.round(p.accuracy_score)}
                                {topAlt ? `→/${topAlt}/` : ""}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-500">点击任意单词可查看 IPA 音素偏差（含 NBest 候选）与词级重音差值</span>
                    )}

                    <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-sm bg-rose-400/70" /> 重点优化
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-sm bg-amber-300/70" /> 轻度偏低
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-0.5 w-3 bg-cyan-400" /> 重音/弱读偏差
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-sm leading-relaxed text-slate-300">{activeSession.material_transcript}</p>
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

          {/* Prosody chart with duration circuit breaker */}
          <ProsodyChart
            prosody={activeSession.prosody}
            onSelectTime={(t) => waveformRef.current?.seekBoth(t)}
          />

          {/* Bottom Split: Top 5 Issues + Dual-track AI Panel */}
          <div className="grid gap-4 lg:grid-cols-12">
            {/* Top 5 Issues */}
            <div className="studio-card p-4 sm:p-5 lg:col-span-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">核心问题 Top 5（严格去重）</h3>
                <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[10px] font-medium text-slate-300">
                  {activeSession.azure?.enabled ? "词级韵律 + IPA 音素" : "纯本地模式"}
                </span>
              </div>

              {activeSession.azure && !activeSession.azure.enabled && (
                <div className="studio-subcard mb-3 px-3 py-2 text-xs text-slate-400">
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

              <div className="space-y-2">
                {activeSession.top_issues.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-500">
                    暂未检测到明显异常点，可对照音高曲线微调语气与重音。
                  </p>
                ) : (
                  activeSession.top_issues.map((item) => {
                    const accent =
                      item.source === "phoneme"
                        ? "border-l-amber-400/80"
                        : item.source === "azure"
                        ? "border-l-violet-400/80"
                        : "border-l-cyan-400/80";
                    const tagLabel =
                      item.source === "phoneme" ? "音素" : item.source === "azure" ? "Azure" : "韵律";
                    const tagCls =
                      item.source === "phoneme"
                        ? "bg-amber-500/18 text-amber-300"
                        : item.source === "azure"
                        ? "bg-violet-500/18 text-violet-300"
                        : "bg-cyan-500/15 text-cyan-300";

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          const uS = item.user_start_sec ?? item.start_sec;
                          const uE = item.user_end_sec ?? item.end_sec;
                          waveformRef.current?.playABWordPair(item.start_sec, item.end_sec, uS, uE, 0.4);
                        }}
                        className={`studio-subcard group w-full border-l-2 ${accent} p-3 text-left transition hover:border-white/20 hover:bg-white/[0.04]`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${tagCls}`}>
                              {tagLabel}
                            </span>
                            {item.is_reduction_hint && (
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                常见弱读
                              </span>
                            )}
                            <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                          </div>
                          <PlayCircle className="h-4 w-4 shrink-0 text-slate-500 transition group-hover:text-cyan-300" />
                        </div>
                        <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-400">{item.detail}</p>
                        <div className="mt-1.5 font-mono text-[10px] text-slate-500 tabular-nums">
                          Ref {item.start_sec.toFixed(2)}s · Mine {(item.user_start_sec ?? item.start_sec).toFixed(2)}s · 点击 A/B 点读 (±0.4s)
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Dual-track AI & Markdown Panel */}
            <div className="studio-card flex flex-col p-4 sm:p-5 lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">AI 纠音与复盘</h3>
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleCopyPrompt("siyuan_md")}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-slate-300 transition hover:border-cyan-400/40 hover:text-cyan-300"
                  >
                    {copiedKey === "siyuan_md" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    复制思源 Markdown
                  </button>
                  {siyuanReady && (
                    <button
                      type="button"
                      onClick={handlePushSiYuan}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1 text-emerald-300 transition hover:bg-emerald-500/20"
                    >
                      <Send className="h-3 w-3" />
                      直推思源
                    </button>
                  )}
                </div>
              </div>

              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyPrompt("coaching")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/45 hover:text-cyan-300"
                >
                  {copiedKey === "coaching" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  复制点评 Prompt（含 JSON 证据）
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyPrompt("next_story")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/45 hover:text-cyan-300"
                >
                  {copiedKey === "next_story" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  复制微故事 Prompt
                </button>

                {llmReady && (
                  <>
                    <button
                      type="button"
                      disabled={!!aiLoading}
                      onClick={() => handleAiGenerate("coaching")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-500/18 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/28 disabled:opacity-50"
                    >
                      {aiLoading === "coaching" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      AI 一键点评
                    </button>
                    <button
                      type="button"
                      disabled={!!aiLoading}
                      onClick={() => handleAiGenerate("next_story")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/45 bg-violet-500/18 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/28 disabled:opacity-50"
                    >
                      {aiLoading === "next_story" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <BookOpenCheck className="h-3.5 w-3.5" />
                      )}
                      AI 下期练习稿
                    </button>
                  </>
                )}
              </div>

              {!llmReady && (
                <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[11px] text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-cyan-400/80" />
                    零 API 模式：复制 Prompt（含词级 delta_db 与 NBest 音素 JSON）贴给网页版 Gemini / GPT 即可
                  </span>
                  <button
                    type="button"
                    onClick={onGoSettings}
                    className="shrink-0 font-medium text-cyan-400 hover:text-cyan-300"
                  >
                    配置 API Key →
                  </button>
                </div>
              )}

              <div className="mb-2 flex items-center justify-between">
                <div className="inline-flex rounded-lg border border-white/[0.08] bg-black/35 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveTab("feedback")}
                    className={`rounded-md px-3 py-1 font-medium transition ${
                      activeTab === "feedback" ? "bg-white/[0.1] text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    纠音点评 / 老师反馈
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("story")}
                    className={`rounded-md px-3 py-1 font-medium transition ${
                      activeTab === "story" ? "bg-white/[0.1] text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    下期定制微故事
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPreviewMode((v) => !v)}
                    className="text-xs text-slate-400 transition hover:text-cyan-300"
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
                <div className="studio-subcard markdown-body min-h-[250px] flex-1 overflow-y-auto p-4 text-sm">
                  {(activeTab === "feedback" ? feedbackDraft : storyDraft).trim() ? (
                    <ReactMarkdown>{activeTab === "feedback" ? feedbackDraft : storyDraft}</ReactMarkdown>
                  ) : (
                    <p className="text-slate-500">
                      暂无内容。可复制 Prompt 给网页版 Gemini / GPT 后粘贴回来，或启用 API 一键生成。
                    </p>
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
                  className="studio-input min-h-[250px] flex-1 resize-y p-3.5 font-mono text-xs leading-relaxed"
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
