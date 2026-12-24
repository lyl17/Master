import React, { useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Play, Sparkles, TrendingUp } from "lucide-react";
import { topicsApi } from "../../api/topics";
import type { TopicSkill, WeeklyReport } from "../../types/topics";

interface WeeklyReportViewProps {
  onOpenUnit: (unitId: string) => void;
  onOpenSessionId?: (sessionId: number) => void;
  onStartWithSkill: (skill: TopicSkill) => void;
}

export const WeeklyReportView: React.FC<WeeklyReportViewProps> = ({
  onOpenUnit,
  onOpenSessionId,
  onStartWithSkill,
}) => {
  const [report, setReport] = useState<WeeklyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);

  useEffect(() => {
    topicsApi
      .getWeeklyReport()
      .then(setReport)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    return () => {
      audioEl?.pause();
    };
  }, [audioEl]);

  if (loading) {
    return <div className="studio-card p-6 text-xs text-slate-500">正在汇总近 7 天真实证据…</div>;
  }
  if (!report) {
    return <div className="studio-card p-6 text-xs text-slate-500">暂时无法加载周报数据。</div>;
  }

  const { window: win, counts, backlog, can_say_independently, recurring_patterns, next_recommendation } = report;

  const playAudio = (unitId: string, audioId: string) => {
    audioEl?.pause();
    const a = new Audio(`/api/topics/${encodeURIComponent(unitId)}/audio/${encodeURIComponent(audioId)}`);
    setAudioEl(a);
    void a.play();
  };

  return (
    <div className="space-y-4">
      {/* Header KPIs with denominators & window */}
      <div className="studio-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <TrendingUp className="h-4 w-4 text-sky-600" />
              每周学习证据报告
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              统计窗口：{win.start_day} 至 {win.end_day}（{win.timezone}） · 对比上周：{win.prev_start_day} 至 {win.prev_end_day}
            </p>
          </div>
          {backlog.pause_new_recommended && (
            <span className="rounded-lg bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800">
              复习积压提示：到期 {backlog.overdue_count} 条（最长逾期 {backlog.oldest_overdue_days} 天），本周建议暂缓新增重点
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">近 28 天跨主题独立复用</div>
            <div className="mt-1 text-xl font-bold text-emerald-700">{counts.cross_topic_reused_28d}</div>
            <div className="text-[11px] text-slate-400">本周 {counts.reused_this_week} / 上周 {counts.reused_prev_week}</div>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">有机会时独立使用率</div>
            <div className="mt-1 text-xl font-bold text-sky-700">
              {counts.opportunity_total_28d > 0
                ? `${Math.round((counts.opportunity_hits_28d / counts.opportunity_total_28d) * 100)}%`
                : "暂无样本"}
            </div>
            <div className="text-[11px] text-slate-400">
              {counts.opportunity_hits_28d} / {counts.opportunity_total_28d}（28 天）
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">精修后脱稿尝试率</div>
            <div className="mt-1 text-xl font-bold text-slate-900">
              {counts.transfer_after_drill_total_28d > 0
                ? `${Math.round((counts.transfer_after_drill_hits_28d / counts.transfer_after_drill_total_28d) * 100)}%`
                : "暂无样本"}
            </div>
            <div className="text-[11px] text-slate-400">
              {counts.transfer_after_drill_hits_28d} / {counts.transfer_after_drill_total_28d} 单元
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">本周投入</div>
            <div className="mt-1 text-xl font-bold text-slate-900">{counts.units_this_week} 主题</div>
            <div className="text-[11px] text-slate-400">{counts.sessions_this_week} 次发音对比</div>
          </div>
        </div>
      </div>

      {/* 3 Focused Conclusions */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* 1. Now able to say independently */}
        <div className="studio-card p-5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-emerald-800">
            <CheckCircle2 className="h-4 w-4" />
            1. 现在能自己说的
          </h3>
          {can_say_independently.length === 0 ? (
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              本周暂无跨日独立复用的新证据。继续自然聊新话题，系统会自动帮你核对曾经学过的表达。
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              {can_say_independently.map((item) => (
                <div key={item.expression_id} className="rounded-xl bg-emerald-50/50 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-emerald-900">{item.pattern}</strong>
                    <span className="text-[11px] text-emerald-700">{item.independent_days} / 3 天</span>
                  </div>
                  <div className="mt-1.5 text-slate-500">最初：{item.first_quote}</div>
                  <div className="mt-1 font-medium text-slate-900">最近（{item.latest_day}）：{item.latest_quote}</div>
                  <div className="mt-2 flex items-center gap-3">
                    {item.latest_audio_id && (
                      <button
                        type="button"
                        onClick={() => playAudio(item.latest_unit_id, item.latest_audio_id!)}
                        className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline"
                      >
                        <Play className="h-3 w-3" />
                        听当时原话
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenUnit(item.latest_unit_id)}
                      className="text-sky-700 hover:underline"
                    >
                      查看主题 ↗
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 2. Recurring patterns */}
        <div className="studio-card p-5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-amber-800">
            <AlertTriangle className="h-4 w-4" />
            2. 还在反复出现的（跨 ≥ 2 天）
          </h3>
          <div className="mt-3 space-y-3 text-xs">
            {recurring_patterns.top_grammar ? (
              <div className="rounded-xl bg-slate-50 p-3">
                <div className="font-semibold text-slate-900">
                  语法模式：{recurring_patterns.top_grammar.point}
                </div>
                <div className="mt-0.5 text-slate-500">
                  跨 {recurring_patterns.top_grammar.distinct_days} 个练习日 · {recurring_patterns.top_grammar.unit_count} 个主题
                </div>
                {recurring_patterns.top_grammar.examples.map((ex, i) => (
                  <div key={i} className="mt-2 border-l-2 border-sky-300 pl-2">
                    <div lang="en" className="text-slate-600 line-through">{ex.quote}</div>
                    <div lang="en" className="font-medium text-slate-900">{ex.minimal}</div>
                    <button type="button" onClick={() => onOpenUnit(ex.unit_id)} className="text-[11px] text-sky-700 hover:underline">
                      {ex.unit_title} ({ex.day}) ↗
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-slate-500">本周暂无跨多日反复出现的同一语法问题。</p>
            )}

            {recurring_patterns.top_phoneme ? (
              <div className="rounded-xl bg-slate-50 p-3">
                <div className="font-semibold text-slate-900">{recurring_patterns.top_phoneme.label}</div>
                <div className="mt-0.5 text-slate-500">
                  跨 {recurring_patterns.top_phoneme.distinct_days} 天 · 涉及 {recurring_patterns.top_phoneme.distinct_word_count} 个不同单词（已排除误报）
                </div>
                {recurring_patterns.top_phoneme.distinct_words.length > 0 && (
                  <div className="mt-1 text-slate-700">
                    例词：{recurring_patterns.top_phoneme.distinct_words.join(", ")}
                  </div>
                )}
                {onOpenSessionId && (
                  <button
                    type="button"
                    onClick={() => onOpenSessionId(recurring_patterns.top_phoneme!.sample_session_id)}
                    className="mt-1.5 text-[11px] font-medium text-sky-700 hover:underline"
                  >
                    回看录音记录 ({recurring_patterns.top_phoneme.sample_material_title}) ↗
                  </button>
                )}
              </div>
            ) : (
              <p className="text-slate-500">本周暂无跨多日反复出现的非误报发音现象。</p>
            )}
          </div>
        </div>

        {/* 3. What to practice next */}
        <div className="studio-card flex flex-col justify-between p-5">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-sky-800">
              <Sparkles className="h-4 w-4" />
              3. 下一次练什么
            </h3>
            <div className="mt-3 rounded-xl bg-sky-50/60 p-3.5 text-xs">
              <div className="text-sm font-semibold text-slate-900">
                推荐沟通目标：{next_recommendation.skill_label}
              </div>
              <p className="mt-1.5 leading-relaxed text-slate-700">{next_recommendation.reason_zh}</p>
              <p className="mt-2 text-slate-600">{next_recommendation.suggested_task_zh}</p>
            </div>
          </div>

          <div className="mt-4 space-y-2">
            <button
              type="button"
              onClick={() => onStartWithSkill(next_recommendation.skill)}
              className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
            >
              用这个目标去选一个话题
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
