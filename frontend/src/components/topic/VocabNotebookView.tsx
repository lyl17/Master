import React, { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Calendar,
  Check,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  Volume2,
} from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { ReadingVocabItem } from "../../types/topics";

interface VocabNotebookViewProps {
  onOpenUnit?: (unitId: string) => void;
}

function speakWord(word: string) {
  try {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = "en-US";
    u.rate = 0.95;
    window.speechSynthesis.speak(u);
  } catch {
    // ignore
  }
}

function highlightWordInSentence(sentence: string, word: string) {
  if (!sentence || !word) return sentence;
  const idx = sentence.toLowerCase().indexOf(word.toLowerCase());
  if (idx < 0) return sentence;
  return (
    <>
      {sentence.slice(0, idx)}
      <strong className="rounded bg-rose-50 px-1 font-semibold text-rose-800">
        {sentence.slice(idx, idx + word.length)}
      </strong>
      {sentence.slice(idx + word.length)}
    </>
  );
}

export const VocabNotebookView: React.FC<VocabNotebookViewProps> = ({ onOpenUnit }) => {
  const [statusFilter, setStatusFilter] = useState<"to_learn" | "mastered">("to_learn");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<ReadingVocabItem[]>([]);
  const [counts, setCounts] = useState<{ to_learn: number; mastered: number }>({ to_learn: 0, mastered: 0 });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = async (st = statusFilter, q = query) => {
    setLoading(true);
    try {
      const res = await topicsApi.listVocab({ status: st, q });
      setItems(res.items);
      setCounts(res.counts);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(statusFilter, query);
  }, [statusFilter]);

  const groupedByDay = useMemo(() => {
    const map = new Map<string, ReadingVocabItem[]>();
    for (const it of items) {
      const day = it.added_day || "未知日期";
      const list = map.get(day) || [];
      list.push(it);
      map.set(day, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [items]);

  const handleToggleStatus = async (it: ReadingVocabItem) => {
    setBusyId(it.id);
    try {
      const next = it.status === "to_learn" ? "mastered" : "to_learn";
      await topicsApi.patchVocab(it.id, { status: next });
      await load(statusFilter, query);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleWantSpeak = async (it: ReadingVocabItem) => {
    setBusyId(it.id);
    try {
      await topicsApi.patchVocab(it.id, { want_speak: !Boolean(it.want_speak) });
      await load(statusFilter, query);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (it: ReadingVocabItem) => {
    setBusyId(it.id);
    try {
      await topicsApi.deleteVocab(it.id);
      await load(statusFilter, query);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="studio-card p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">待学生词本</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            阅读时标为「不认识」的单词都会按日期和来源文章归档在这里，保留简单英文语境解释与原句。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setStatusFilter("to_learn")}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                statusFilter === "to_learn" ? "bg-white text-rose-700 shadow-xs" : "text-slate-500 hover:text-slate-900"
              }`}
            >
              待学习 ({counts.to_learn})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter("mastered")}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                statusFilter === "mastered" ? "bg-white text-emerald-700 shadow-xs" : "text-slate-500 hover:text-slate-900"
              }`}
            >
              已认识 ({counts.mastered})
            </button>
          </div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void load(statusFilter, query);
            }}
          >
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索单词、释义或文章…"
              className="studio-input px-3 py-1.5 text-xs"
            />
            <button type="submit" className="studio-action">
              <Search className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
          载入生词本…
        </div>
      ) : groupedByDay.length === 0 ? (
        <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">
          {statusFilter === "to_learn"
            ? "待学习列表目前是空的。阅读文章时点击任意虚线词或正文单词，点「标为不认识 · 加入待学」就会记到这里。"
            : "还没有已认识的生词记录。"}
        </div>
      ) : (
        <div className="space-y-6">
          {groupedByDay.map(([day, dayItems]) => (
            <div key={day} className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                <Calendar className="h-3.5 w-3.5 text-sky-600" />
                <span>{day}</span>
                <span className="font-normal text-slate-400">· {dayItems.length} 个词</span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {dayItems.map((it) => (
                  <article key={it.id} className="studio-subcard flex flex-col justify-between p-4">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span lang="en" className="text-base font-bold text-slate-900">
                            {it.word}
                          </span>
                          {it.pos && (
                            <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-500 ring-1 ring-slate-200">
                              {it.pos}
                            </span>
                          )}
                          {it.ipa && <span className="font-ipa text-xs text-slate-500">{it.ipa}</span>}
                          <button
                            type="button"
                            onClick={() => speakWord(it.word)}
                            className="inline-flex items-center gap-0.5 text-xs text-sky-700 hover:text-sky-900"
                            title="听美式发音"
                          >
                            <Volume2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {it.status === "to_learn" && (
                            <button
                              type="button"
                              disabled={busyId === it.id}
                              onClick={() => void handleToggleWantSpeak(it)}
                              className={`inline-flex items-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-semibold transition ${
                                it.want_speak
                                  ? "bg-amber-50 text-amber-700 ring-1 ring-amber-200"
                                  : "bg-slate-50 text-slate-400 hover:bg-amber-50/70 hover:text-amber-700"
                              }`}
                              title="标记为「我也想说出来」的词会优先进入每日口语回炉；不标则仅作阅读认读词"
                            >
                              {it.want_speak ? "★ 想说" : "☆ 想说"}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyId === it.id}
                            onClick={() => void handleToggleStatus(it)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                              it.status === "to_learn"
                                ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                            }`}
                          >
                            {it.status === "to_learn" ? (
                              <>
                                <Check className="h-3 w-3" />
                                认识了
                              </>
                            ) : (
                              <>
                                <RotateCcw className="h-3 w-3" />
                                放回待学
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === it.id}
                            onClick={() => void handleDelete(it)}
                            className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="删除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {it.simple_en && (
                        <p lang="en" className="mt-2 text-[13px] font-medium leading-relaxed text-slate-800">
                          {it.simple_en}
                        </p>
                      )}
                      {it.zh && <div className="mt-1 text-xs text-slate-500">中文：{it.zh}</div>}

                      {it.context_sentence && (
                        <p
                          lang="en"
                          className="mt-2.5 rounded-lg bg-white px-3 py-2 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200/70"
                        >
                          {highlightWordInSentence(it.context_sentence, it.word)}
                        </p>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-[11px] text-slate-500">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <BookOpen className="h-3 w-3 shrink-0 text-slate-400" />
                        <span className="truncate font-medium text-slate-600">
                          {it.source_publisher ? `${it.source_publisher} · ` : ""}
                          {it.source_title || "阅读来源"}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {it.unit_id && onOpenUnit && (
                          <button
                            type="button"
                            onClick={() => onOpenUnit(it.unit_id)}
                            className="font-semibold text-sky-700 hover:underline"
                          >
                            回看文章
                          </button>
                        )}
                        {it.source_url && (
                          <a
                            href={it.source_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-slate-500 hover:text-sky-700"
                          >
                            原文 <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
