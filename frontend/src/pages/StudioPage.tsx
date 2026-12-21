import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Sparkles,
  Copy,
  Check,
  Upload,
  FileAudio,
  AlertTriangle,
  Play,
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
  ListChecks,
  MessageSquareText,
} from "lucide-react";
import { api } from "../api";
import type {
  AzureWord,
  DetectSegmentsResponse,
  IssueItem,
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
  const segPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const segPreviewTimerRef = useRef<number | null>(null);
  const lastPlayheadUpdateRef = useRef<number>(0);

  const [playheadSec, setPlayheadSec] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<"issues" | "feedback" | "story">("issues");
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);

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

  const [controlsOpen, setControlsOpen] = useState(!activeSession);
  const [showNewMat, setShowNewMat] = useState(materials.length === 0);
  const [newTitle, setNewTitle] = useState("");
  const [newTranscript, setNewTranscript] = useState("");
  const [newRefFile, setNewRefFile] = useState<File | null>(null);
  const [refDetect, setRefDetect] = useState<DetectSegmentsResponse | null>(null);
  const [selectedRefSegIdx, setSelectedRefSegIdx] = useState<number>(1);
  const [detectingRef, setDetectingRef] = useState(false);
  const [transcribingRef, setTranscribingRef] = useState(false);
  const [creatingMat, setCreatingMat] = useState(false);

  const [inspectedWord, setInspectedWord] = useState<AzureWord | null>(null);

  const [feedbackDraft, setFeedbackDraft] = useState(activeSession?.feedback_md ?? "");
  const [storyDraft, setStoryDraft] = useState(activeSession?.next_story_md ?? "");
  const [previewMode, setPreviewMode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (activeSession) {
      setSelectedMaterialId(activeSession.material_id);
      setFeedbackDraft(activeSession.feedback_md || "");
      setStoryDraft(activeSession.next_story_md || "");
      setInspectedWord(null);
      setActiveIssueId(null);
      setPlayheadSec(null);
    }
  }, [activeSession?.id]);

  useEffect(() => {
    if (!selectedMaterialId && materials.length > 0) {
      setSelectedMaterialId(materials[0].id);
    }
  }, [materials, selectedMaterialId]);

  useEffect(() => {
    return () => {
      if (segPreviewTimerRef.current) window.clearTimeout(segPreviewTimerRef.current);
      if (segPreviewAudioRef.current) segPreviewAudioRef.current.pause();
    };
  }, []);

  const showToast = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => setStatusMsg(null), 3200);
  };

  const previewDetectedSegment = (url: string, startSec: number, endSec: number) => {
    if (segPreviewTimerRef.current) window.clearTimeout(segPreviewTimerRef.current);
    if (segPreviewAudioRef.current) segPreviewAudioRef.current.pause();
    const audio = new Audio(url);
    segPreviewAudioRef.current = audio;
    audio.currentTime = Math.max(0, startSec);
    audio.play().catch(() => {});
    segPreviewTimerRef.current = window.setTimeout(() => {
      audio.pause();
    }, Math.max(300, (endSec - startSec) * 1000));
  };

  const handleTimeUpdate = (track: "ref" | "user", time: number) => {
    if (track !== "ref") return;
    const now = performance.now();
    if (now - lastPlayheadUpdateRef.current < 90) return;
    lastPlayheadUpdateRef.current = now;
    setPlayheadSec(Number(time.toFixed(2)));
  };

  const cleanWord = (w: string) => (w || "").toLowerCase().replace(/[^a-z0-9']+/g, "");

  const findAlignmentForWord = (word: string) => {
    const c = cleanWord(word);
    return activeSession?.word_alignment?.find((p) => p.norm === c);
  };

  const activateIssue = (item: IssueItem) => {
    setActiveIssueId(item.id);
    if (item.word && activeSession?.azure?.words) {
      const match = activeSession.azure.words.find((w) => cleanWord(w.word) === cleanWord(item.word || ""));
      if (match) setInspectedWord(match);
    }
    const uS = item.user_start_sec ?? item.start_sec;
    const uE = item.user_end_sec ?? item.end_sec;
    waveformRef.current?.playABWordPair(item.start_sec, item.end_sec, uS, uE, 0.4);
  };

  const activateWord = (w: AzureWord) => {
    setInspectedWord(w);
    const matchingIssue = activeSession?.top_issues.find(
      (i) => i.word && cleanWord(i.word) === cleanWord(w.word)
    );
    setActiveIssueId(matchingIssue?.id ?? null);
    const pair = findAlignmentForWord(w.word);
    const rS = pair?.ref_start_sec ?? w.offset_sec;
    const rE = pair?.ref_end_sec ?? w.offset_sec + w.duration_sec;
    const uS = pair?.user_start_sec ?? w.offset_sec;
    const uE = pair?.user_end_sec ?? w.offset_sec + w.duration_sec;
    waveformRef.current?.playABWordPair(rS, rE, uS, uE, 0.4);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeSession) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (["1", "2", "3", "4", "5"].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const idx = Number(e.key) - 1;
        const item = activeSession.top_issues[idx];
        if (item) {
          e.preventDefault();
          activateIssue(item);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const selectedMaterial = materials.find((m) => m.id === Number(selectedMaterialId));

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
      // ignore fallback
    } finally {
      setDetectingRef(false);
    }
  };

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
        showToast(`检测到 ${res.segments.length} 遍复述，已默认选中第 ${res.recommended_index} 遍`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "静音切分检测失败");
    } finally {
      setDetectingUser(false);
    }
  };

  const handleAutoTranscribeRef = async () => {
    if (!newRefFile && !refDetect?.audio_file) {
      setError("请先选择参考音频文件。");
      return;
    }
    setError(null);
    setTranscribingRef(true);
    try {
      const form = new FormData();
      if (refDetect?.audio_file) {
        form.append("audio_file", refDetect.audio_file);
        if (refDetect.multi_take) {
          const seg = refDetect.segments.find((s) => s.index === selectedRefSegIdx);
          if (seg) {
            form.append("start_sec", String(seg.start_sec));
            form.append("end_sec", String(seg.end_sec));
          }
        }
      } else if (newRefFile) {
        form.append("audio", newRefFile);
      }
      const res = await api.transcribeAudio(form);
      setNewTranscript(res.text);
      showToast(`已通过 Groq (${res.model}) 自动识别英文原稿`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "自动转写失败");
    } finally {
      setTranscribingRef(false);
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
      setRightTab("issues");
      showToast(
        session.prosody.summary.duration_mismatch
          ? "已保存记录，但检测到时长不匹配（已熔断 DTW 曲线）"
          : "单遍对齐对比完成！"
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
        kind === "coaching"
          ? "纠音点评 Prompt（含 JSON 证据）"
          : kind === "next_story"
          ? "下期微故事 Prompt"
          : "思源格式 Markdown";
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
        setRightTab("feedback");
      } else {
        setStoryDraft(res.text);
        setRightTab("story");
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

  const llmReady = settings?.configured.llm_any ?? false;
  const azureReady = settings?.configured.azure ?? false;
  const groqReady = settings?.configured.groq ?? false;
  const siyuanReady = settings?.configured.siyuan ?? false;

  const scoreTone = (val?: number | null) => {
    if (val === undefined || val === null) return "border-slate-200 bg-slate-50 text-slate-500";
    if (val >= 90) return "border-emerald-200 bg-emerald-50 text-emerald-700";
    if (val >= 80) return "border-sky-200 bg-sky-50 text-sky-700";
    if (val >= 70) return "border-amber-200 bg-amber-50 text-amber-700";
    return "border-rose-200 bg-rose-50 text-rose-700";
  };

  const inspectedPair = inspectedWord ? findAlignmentForWord(inspectedWord.word) : undefined;
  const activeIssueWord = activeSession?.top_issues.find((i) => i.id === activeIssueId)?.word ?? null;

  return (
    <div className="space-y-4">
      {statusMsg && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-2.5 text-xs font-medium text-emerald-700 shadow-lg">
          <Check className="h-4 w-4 text-emerald-600" />
          {statusMsg}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="underline opacity-80 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {/* Compact Collapsible Capture Panel */}
      <div className="studio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <span className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-sky-700">
              {activeSession ? "当前练习" : "新建对比"}
            </span>
            <h2 className="text-sm font-semibold text-slate-900">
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
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-sky-300 hover:text-sky-700"
            >
              <Plus className="h-3.5 w-3.5" />
              新参考材料
            </button>
            {activeSession && (
              <button
                type="button"
                onClick={() => setControlsOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 transition hover:bg-sky-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {controlsOpen ? "收起录音栏" : "重录 / 新对比"}
                {controlsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>

        {(controlsOpen || !activeSession) && (
          <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-4 sm:px-5">
            {showNewMat && (
              <form onSubmit={handleCreateMaterial} className="mb-4 rounded-xl border border-sky-200 bg-white p-4 shadow-sm">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-sky-700">
                    导入参考音频（确保与英文原稿 1:1 单遍对应）
                  </span>
                  {detectingRef && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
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
                    <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-xs text-slate-600 transition hover:border-sky-400 hover:bg-sky-50/40 hover:text-sky-700">
                      <Upload className="h-4 w-4" />
                      <span>{newRefFile ? newRefFile.name : "选择或拖入参考音频 (mp3/wav/m4a/webm)"}</span>
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => handleSelectNewRefFile(e.target.files?.[0] ?? null)}
                      />
                    </label>

                    {refDetect?.multi_take && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-900">
                          <Scissors className="h-3.5 w-3.5 text-amber-600" />
                          检测到 {refDetect.segments.length} 段语音，勾选并试听要保存的单遍：
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {refDetect.segments.map((seg) => (
                            <div
                              key={seg.index}
                              className={`inline-flex items-center overflow-hidden rounded-md border text-[11px] tabular-nums transition ${
                                selectedRefSegIdx === seg.index
                                  ? "border-amber-400 bg-white font-semibold text-amber-800 shadow-sm"
                                  : "border-amber-200 bg-amber-100/50 text-amber-900"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedRefSegIdx(seg.index)}
                                className="px-2 py-1"
                              >
                                第 {seg.index} 遍 ({seg.duration.toFixed(1)}s)
                              </button>
                              <button
                                type="button"
                                onClick={() => previewDetectedSegment(refDetect.audio_url, seg.start_sec, seg.end_sec)}
                                className="border-l border-amber-200 px-1.5 py-1 hover:bg-amber-200/60"
                                title="试听这一遍"
                              >
                                <Play className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-slate-600">英文原稿</span>
                      {groqReady ? (
                        <button
                          type="button"
                          disabled={transcribingRef || !newRefFile}
                          onClick={handleAutoTranscribeRef}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-45"
                        >
                          {transcribingRef ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          {transcribingRef ? "识别中..." : "Groq 自动识别原稿"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={onGoSettings}
                          className="text-[11px] font-medium text-emerald-700 hover:underline"
                        >
                          配 Groq Key 解锁自动转写 →
                        </button>
                      )}
                    </div>
                    <textarea
                      placeholder="粘贴或用 Groq 一键识别单遍英文原稿..."
                      value={newTranscript}
                      onChange={(e) => setNewTranscript(e.target.value)}
                      rows={4}
                      className="studio-input w-full flex-1 px-3 py-2 text-sm"
                    />
                    <p className="text-[11px] text-amber-700">
                      提示：口语缩读请按实际发音填写（如写 <code className="rounded bg-slate-100 px-1 text-sky-700">gonna</code> 而不是{" "}
                      <code className="rounded bg-slate-100 px-1 text-slate-600">going to</code>），避免词级对齐错位。
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewMat(false)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={creatingMat}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                  >
                    {creatingMat ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileAudio className="h-3.5 w-3.5" />}
                    {refDetect?.multi_take ? `裁剪第 ${selectedRefSegIdx} 遍并保存` : "转码并存入材料库"}
                  </button>
                </div>
              </form>
            )}

            <div className="grid gap-4 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <label className="mb-1.5 block text-[11px] font-medium text-slate-600">1. 选择单遍参考材料</label>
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
                  <p className="mt-2 line-clamp-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600">
                    {selectedMaterial.transcript}
                  </p>
                )}
              </div>

              <div className="lg:col-span-5">
                <label className="mb-1.5 block text-[11px] font-medium text-slate-600">
                  2. 直接录音 或 上传模仿音频（自动检测多遍复述）
                </label>
                <div className="flex flex-col gap-2">
                  <AudioRecorder onRecorded={handleUserAudioReady} disabled={comparing} />
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 transition hover:border-amber-400 hover:text-amber-700">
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
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <Loader2 className="h-3 w-3 animate-spin" /> 拆遍检测中...
                      </span>
                    )}
                    {userDetect && !userDetect.multi_take && (
                      <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200 tabular-nums">
                        单遍 {userDetect.total_duration.toFixed(1)}s 已就绪
                      </span>
                    )}
                  </div>

                  {userDetect?.multi_take && (
                    <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
                      <div className="mb-1.5 text-[11px] font-medium text-sky-900">
                        检测到 {userDetect.segments.length} 遍复述，选择并试听要对比的单遍：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {userDetect.segments.map((seg) => (
                          <div
                            key={seg.index}
                            className={`inline-flex items-center overflow-hidden rounded-md border text-[11px] tabular-nums transition ${
                              selectedTakeIdx === seg.index
                                ? "border-sky-400 bg-white font-semibold text-sky-800 shadow-sm"
                                : "border-sky-200 bg-white/60 text-slate-700"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedTakeIdx(seg.index)}
                              className="px-2 py-1"
                            >
                              第 {seg.index} 遍 ({seg.duration.toFixed(1)}s)
                              {seg.index === userDetect.recommended_index ? " · 推荐" : ""}
                            </button>
                            <button
                              type="button"
                              onClick={() => previewDetectedSegment(userDetect.audio_url, seg.start_sec, seg.end_sec)}
                              className="border-l border-sky-200 px-1.5 py-1 hover:bg-sky-100"
                              title="试听这一遍"
                            >
                              <Play className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-col justify-end gap-2 lg:col-span-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={useAzure}
                    onChange={(e) => setUseAzure(e.target.checked)}
                    className="rounded border-slate-300 accent-sky-600"
                  />
                  <span>
                    Azure 词级打分
                    <span className={`ml-1 text-[10px] font-semibold ${azureReady ? "text-emerald-600" : "text-slate-400"}`}>
                      ({azureReady ? "在线" : "未配"})
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  disabled={comparing || detectingUser || !selectedMaterialId || (!userFile && !userDetect?.audio_file)}
                  onClick={handleCompare}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-sky-600/20 transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {comparing ? "分析中..." : userDetect?.multi_take ? `对比第 ${selectedTakeIdx} 遍` : "开始双轨对比"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Studio Stage */}
      {!activeSession ? (
        <div className="studio-card flex flex-col items-center justify-center px-6 py-20 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 ring-1 ring-sky-200">
            <FileAudio className="h-6 w-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-900">准备好开始 V1.1 单遍精准对比</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
            导入单遍参考原声并录制/上传模仿录音。系统会自动拆遍、执行词级韵律与 IPA NBest 音素诊断，并支持 ±0.4s 上下文精准 A/B 点读。
          </p>
        </div>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-12">
          {/* LEFT MAIN STAGE */}
          <div className="space-y-4 xl:col-span-8">
            {activeSession.material_transcript && (
              <div className="studio-card p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">对照原稿</span>
                    {activeSession.azure?.enabled && (
                      <span className="text-[11px] text-slate-500">· 点词双向联动 Top 5 并 A/B 点读</span>
                    )}
                  </div>
                  {activeSession.azure?.enabled && (
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.accuracy_score)}`}>
                        准确 {activeSession.azure.accuracy_score ?? "-"}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.fluency_score)}`}>
                        流利 {activeSession.azure.fluency_score ?? "-"}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.prosody_score)}`}>
                        韵律 {activeSession.azure.prosody_score ?? "-"}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 font-semibold ${scoreTone(activeSession.azure.completeness_score)}`}>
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
                        const isSelected =
                          inspectedWord === w ||
                          (Boolean(activeIssueWord) && cleanWord(w.word) === cleanWord(activeIssueWord || ""));

                        return (
                          <button
                            key={`${w.word}-${idx}`}
                            type="button"
                            onClick={() => activateWord(w)}
                            className={`rounded-md px-1.5 py-0.5 transition hover:ring-1 hover:ring-sky-400 ${
                              isSelected ? "bg-sky-100 text-sky-950 ring-1.5 ring-sky-500 " : ""
                            }${hasStressFlag ? "underline decoration-sky-500 decoration-2 underline-offset-4 " : ""}${
                              isOmit
                                ? "bg-rose-100 text-rose-700 line-through"
                                : isBad
                                ? "bg-rose-50 text-rose-700 font-semibold ring-1 ring-rose-200"
                                : isMid
                                ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                                : "text-slate-700 hover:bg-slate-100"
                            }`}
                          >
                            {w.word}
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px]">
                      {inspectedWord ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">{inspectedWord.word}</span>
                          <span className="font-mono font-semibold text-sky-700 tabular-nums">
                            {inspectedWord.accuracy_score ?? "-"}分
                          </span>
                          {inspectedPair?.delta_db !== null && inspectedPair?.delta_db !== undefined && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 tabular-nums">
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
                                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                                    p.accuracy_score < 60
                                      ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                                      : p.accuracy_score < 75
                                      ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200"
                                      : "bg-slate-100 text-slate-700"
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
                        <span className="text-slate-500">点击单词或右侧问题卡，同步高亮并查看音素/重音详情</span>
                      )}

                      <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-sm bg-rose-400" /> 重点优化
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-sm bg-amber-400" /> 轻度偏低
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-0.5 w-3 bg-sky-500" /> 重音偏差
                        </span>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-sm leading-relaxed text-slate-700">{activeSession.material_transcript}</p>
                )}
              </div>
            )}

            <DualWaveform
              ref={waveformRef}
              refUrl={activeSession.ref_audio_url}
              userUrl={activeSession.user_audio_url}
              refDuration={activeSession.ref_duration}
              userDuration={activeSession.user_duration}
              onTimeUpdate={handleTimeUpdate}
            />

            <ProsodyChart
              prosody={activeSession.prosody}
              playheadSec={playheadSec}
              onSelectTime={(t) => waveformRef.current?.seekBoth(t)}
            />
          </div>

          {/* RIGHT STICKY INSPECTOR RAIL */}
          <div className="xl:sticky xl:top-[68px] xl:col-span-4">
            <div className="studio-card flex max-h-[calc(100vh-88px)] flex-col overflow-hidden">
              <div className="flex items-center gap-1 border-b border-slate-100 bg-slate-50/70 p-2">
                <button
                  type="button"
                  onClick={() => setRightTab("issues")}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition ${
                    rightTab === "issues"
                      ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <ListChecks className="h-3.5 w-3.5 text-sky-600" />
                  Top 5 ({activeSession.top_issues.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("feedback")}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition ${
                    rightTab === "feedback"
                      ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <MessageSquareText className="h-3.5 w-3.5 text-violet-600" />
                  AI 点评
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab("story")}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition ${
                    rightTab === "story"
                      ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <BookOpenCheck className="h-3.5 w-3.5 text-amber-600" />
                  微故事
                </button>
              </div>

              {rightTab === "issues" && (
                <div className="flex-1 space-y-2 overflow-y-auto p-3.5">
                  {activeSession.azure && !activeSession.azure.enabled && (
                    <div className="studio-subcard px-3 py-2 text-xs text-slate-600">
                      {activeSession.azure.reason}{" "}
                      <button
                        type="button"
                        onClick={onGoSettings}
                        className="font-medium text-sky-600 underline hover:text-sky-700"
                      >
                        去配置 Azure
                      </button>
                    </div>
                  )}

                  {activeSession.top_issues.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">
                      暂未检测到明显异常点，可对照音高曲线微调语气。
                    </p>
                  ) : (
                    activeSession.top_issues.map((item, idx) => {
                      const isActive = activeIssueId === item.id;
                      const accent =
                        item.source === "phoneme"
                          ? "border-l-amber-500"
                          : item.source === "azure"
                          ? "border-l-violet-500"
                          : "border-l-sky-500";
                      const tagLabel =
                        item.source === "phoneme" ? "音素" : item.source === "azure" ? "Azure" : "韵律";
                      const tagCls =
                        item.source === "phoneme"
                          ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200"
                          : item.source === "azure"
                          ? "bg-violet-50 text-violet-700 ring-1 ring-violet-200"
                          : "bg-sky-50 text-sky-700 ring-1 ring-sky-200";

                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => activateIssue(item)}
                          className={`studio-subcard group w-full border-l-[3px] ${accent} p-3 text-left transition ${
                            isActive
                              ? "border-sky-300 bg-sky-50/70 ring-1 ring-sky-200"
                              : "hover:border-slate-300 hover:bg-white"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="kbd">{idx + 1}</span>
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${tagCls}`}>
                                {tagLabel}
                              </span>
                              {item.is_reduction_hint && (
                                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200">
                                  弱读
                                </span>
                              )}
                              <span className="text-xs font-semibold text-slate-900">{item.title}</span>
                            </div>
                            <PlayCircle
                              className={`h-4 w-4 shrink-0 transition ${
                                isActive ? "text-sky-600" : "text-slate-400 group-hover:text-sky-600"
                              }`}
                            />
                          </div>
                          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">{item.detail}</p>
                        </button>
                      );
                    })
                  )}

                  <div className="border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt("coaching")}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 transition hover:bg-sky-100"
                    >
                      {copiedKey === "coaching" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      复制点评 Prompt（含 JSON 证据）
                    </button>
                  </div>
                </div>
              )}

              {(rightTab === "feedback" || rightTab === "story") && (
                <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt(rightTab === "feedback" ? "coaching" : "next_story")}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
                    >
                      <Copy className="h-3 w-3" />
                      {rightTab === "feedback" ? "复制点评 Prompt" : "复制微故事 Prompt"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt("siyuan_md")}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-600 hover:border-sky-300"
                    >
                      复制思源 MD
                    </button>
                    {siyuanReady && (
                      <button
                        type="button"
                        onClick={handlePushSiYuan}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                      >
                        <Send className="h-3 w-3" />
                        直推
                      </button>
                    )}
                  </div>

                  {llmReady ? (
                    <button
                      type="button"
                      disabled={!!aiLoading}
                      onClick={() => handleAiGenerate(rightTab === "feedback" ? "coaching" : "next_story")}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {rightTab === "feedback" ? "AI 一键生成点评" : "AI 生成下期练习稿"}
                    </button>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                      <span className="flex items-center gap-1">
                        <KeyRound className="h-3 w-3 text-sky-600" />
                        贴给网页版 Gemini / GPT 后回填
                      </span>
                      <button
                        type="button"
                        onClick={onGoSettings}
                        className="shrink-0 font-semibold text-sky-600 hover:text-sky-700"
                      >
                        配 Key →
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setPreviewMode((v) => !v)}
                      className="text-[11px] font-medium text-slate-500 hover:text-sky-600"
                    >
                      {previewMode ? "切换到编辑" : "Markdown 预览"}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSaveText}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                      保存
                    </button>
                  </div>

                  {previewMode ? (
                    <div className="studio-subcard markdown-body min-h-[300px] flex-1 overflow-y-auto p-3.5 text-xs">
                      {(rightTab === "feedback" ? feedbackDraft : storyDraft).trim() ? (
                        <ReactMarkdown>{rightTab === "feedback" ? feedbackDraft : storyDraft}</ReactMarkdown>
                      ) : (
                        <p className="text-slate-400">暂无内容。粘贴回填后点「保存」即可长期留档。</p>
                      )}
                    </div>
                  ) : (
                    <textarea
                      value={rightTab === "feedback" ? feedbackDraft : storyDraft}
                      onChange={(e) =>
                        rightTab === "feedback" ? setFeedbackDraft(e.target.value) : setStoryDraft(e.target.value)
                      }
                      placeholder={
                        rightTab === "feedback"
                          ? "在此粘贴网页版 Gemini / ChatGPT / 真人老师的点评（支持 Markdown）..."
                          : "在此粘贴或生成下期 30 秒定制练习微故事..."
                      }
                      className="studio-input min-h-[300px] flex-1 resize-y p-3 font-mono text-xs leading-relaxed"
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
