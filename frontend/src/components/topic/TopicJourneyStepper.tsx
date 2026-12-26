import React from "react";
import {
  ArrowRight,
  AudioWaveform,
  BookOpenText,
  Check,
  CheckCheck,
  MessageSquare,
  Repeat2,
  Sparkles,
} from "lucide-react";
import type { TopicStage, TopicSummaryItem, TopicUnit } from "../../types/topics";

interface JourneyStepMeta {
  index: number;
  key: "reading" | "rehearsal" | "chat" | "review" | "drill" | "transfer";
  title: string;
  shortDesc: string;
  est: string;
  optional?: boolean;
  icon: React.ReactNode;
}

const JOURNEY_STEPS: JourneyStepMeta[] = [
  {
    index: 1,
    key: "reading",
    title: "理解认搭配",
    shortDesc: "读短文 · 锁1讲1问",
    est: "3m",
    icon: <BookOpenText className="h-3.5 w-3.5" />,
  },
  {
    index: 2,
    key: "rehearsal",
    title: "仿说与复述",
    shortDesc: "快换 · 短写 · 盲讲",
    est: "7m",
    icon: <Repeat2 className="h-3.5 w-3.5" />,
  },
  {
    index: 3,
    key: "chat",
    title: "2答2问对话",
    shortDesc: "回答 + 主动发问",
    est: "7m",
    icon: <MessageSquare className="h-3.5 w-3.5" />,
  },
  {
    index: 4,
    key: "review",
    title: "严改与重说",
    shortDesc: "逐句严改 · 遮字重说",
    est: "3m",
    icon: <CheckCheck className="h-3.5 w-3.5" />,
  },
  {
    index: 5,
    key: "drill",
    title: "扣发音",
    shortDesc: "按需精修 1–2 句",
    est: "可选",
    optional: true,
    icon: <AudioWaveform className="h-3.5 w-3.5" />,
  },
  {
    index: 6,
    key: "transfer",
    title: "换题与回炉",
    shortDesc: "新场景脱稿验证",
    est: "2m",
    icon: <Sparkles className="h-3.5 w-3.5" />,
  },
];

function stageToStepIndex(stage: TopicStage | string): number {
  switch (stage) {
    case "draft":
    case "reading":
      return 1;
    case "rehearsal":
      return 2;
    case "chat":
      return 3;
    case "review":
      return 4;
    case "drill":
      return 5;
    case "transfer":
    case "done":
      return 6;
    default:
      return 1;
  }
}

/* ---- Mode 1: Home Overview Roadmap (open connected 6-node timeline, zero cramped sub-boxes) ---- */
interface TopicJourneyOverviewProps {
  activeResume?: TopicSummaryItem | null;
  onResumeClick?: (unitId: string) => void;
}

export const TopicJourneyOverview: React.FC<TopicJourneyOverviewProps> = ({
  activeResume,
  onResumeClick,
}) => {
  const resumeStep = activeResume ? stageToStepIndex(activeResume.stage) : 0;
  const progressPct = resumeStep > 0 ? Math.min(100, Math.round(((resumeStep - 1) / 5) * 100)) : 0;

  return (
    <section
      aria-label="今日主题学习六步主线"
      className="studio-card mx-auto max-w-[780px] px-4 py-4 sm:px-6 sm:py-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold tracking-tight text-slate-900">今日学习主线</span>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
            6 步闭环 · 约 20–25 分钟 · 先会说再扣发音
          </span>
        </div>
        {activeResume && onResumeClick ? (
          <button
            type="button"
            onClick={() => onResumeClick(activeResume.id)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"
          >
            继续第 {resumeStep} 步
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        ) : (
          <span className="text-[11px] text-slate-500">选定话题后自动从第 1 步开始</span>
        )}
      </div>

      {/* Desktop / Tablet: Open connected 6-node timeline */}
      <div className="relative hidden sm:grid sm:grid-cols-6 sm:gap-1">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-[8.33%] right-[8.33%] top-[15px] h-[2px] bg-slate-200/90"
        >
          {resumeStep > 0 && (
            <div
              className="h-full bg-sky-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          )}
        </div>

        {JOURNEY_STEPS.map((step) => {
          const isDone = resumeStep > 0 && step.index < resumeStep;
          const isCurrent = resumeStep > 0 && step.index === resumeStep;
          return (
            <div key={step.key} className="relative flex flex-col items-center px-1 text-center">
              <span
                className={`relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-bold transition ${
                  isCurrent
                    ? "border-sky-600 bg-sky-600 text-white shadow-sm ring-4 ring-sky-100"
                    : isDone
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : step.optional
                    ? "border-dashed border-slate-300 bg-white text-slate-500"
                    : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                {isDone ? <Check className="h-3.5 w-3.5" /> : step.index}
              </span>
              <div
                className={`mt-2 text-xs font-semibold tracking-tight ${
                  isCurrent ? "text-sky-800" : isDone ? "text-slate-900" : "text-slate-800"
                }`}
              >
                {step.title}
              </div>
              <div className="mt-0.5 text-[10.5px] leading-snug text-slate-500">{step.shortDesc}</div>
              <span
                className={`mt-1 inline-block rounded-full px-1.5 py-0.2 text-[10px] font-medium ${
                  isCurrent
                    ? "bg-sky-50 text-sky-700"
                    : isDone
                    ? "text-emerald-700"
                    : step.optional
                    ? "bg-slate-100 text-slate-500"
                    : "text-slate-400"
                }`}
              >
                {isCurrent ? "当前进度" : isDone ? "已完成" : step.est}
              </span>
            </div>
          );
        })}
      </div>

      {/* Mobile: Clean 2-column compact step grid */}
      <div className="grid grid-cols-2 gap-2 sm:hidden">
        {JOURNEY_STEPS.map((step) => {
          const isDone = resumeStep > 0 && step.index < resumeStep;
          const isCurrent = resumeStep > 0 && step.index === resumeStep;
          return (
            <div
              key={step.key}
              className={`flex items-start gap-2 rounded-xl px-2.5 py-2 ${
                isCurrent
                  ? "bg-sky-50 ring-1 ring-sky-200"
                  : isDone
                  ? "bg-emerald-50/60"
                  : "bg-slate-50/80"
              }`}
            >
              <span
                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10.5px] font-bold ${
                  isCurrent
                    ? "bg-sky-600 text-white"
                    : isDone
                    ? "bg-emerald-600 text-white"
                    : step.optional
                    ? "border border-dashed border-slate-300 bg-white text-slate-500"
                    : "bg-white text-slate-700 ring-1 ring-slate-200"
                }`}
              >
                {isDone ? <Check className="h-3 w-3" /> : step.index}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1 text-xs font-semibold text-slate-900">
                  <span className="truncate">{step.title}</span>
                  <span className="shrink-0 text-[10px] font-normal text-slate-400">{step.est}</span>
                </div>
                <div className="truncate text-[10.5px] text-slate-500">{step.shortDesc}</div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

/* ---- Mode 2: Active Unit 6-Step Interactive Progress Stepper ---- */
interface TopicJourneyStepperProps {
  unit: TopicUnit;
  currentView: TopicStage;
  onSelectStage: (stage: TopicStage) => void;
}

export const TopicJourneyStepper: React.FC<TopicJourneyStepperProps> = ({
  unit,
  currentView,
  onSelectStage,
}) => {
  const snap = unit.snapshot;
  const hasReading = Boolean(snap.reading);
  const rehearsal = snap.rehearsal;
  const rehearsalDone = Boolean(rehearsal?.write_audit || rehearsal?.retell_audit);
  const learnerTurns = (snap.chat?.turns || []).filter((t) => t.role === "learner" && !t.excluded).length;
  const chatGoal = snap.chat?.goal || 4;
  const hasReview = Boolean(snap.review);
  const reviewCardsCount = snap.review?.cards?.length || 0;
  const drillsCount = snap.drills?.length || 0;
  const hasTransfers = (snap.transfers?.length || 0) > 0;
  const isDone = unit.stage === "done" || Boolean(snap.summary);

  const currentIdx = stageToStepIndex(currentView);

  const stepStates = JOURNEY_STEPS.map((step) => {
    let available = false;
    let done = false;
    let statusText = step.est;
    let targetStage: TopicStage = step.key;

    if (step.key === "reading") {
      available = hasReading;
      done = hasReading && (rehearsalDone || learnerTurns > 0 || hasReview || isDone || currentIdx > 1);
      statusText = done ? "已完成" : "锁1讲1问";
      targetStage = "reading";
    } else if (step.key === "rehearsal") {
      available = hasReading && !isDone;
      done = rehearsalDone || learnerTurns > 0 || hasReview || isDone;
      statusText =
        rehearsal?.retell_attempts && rehearsal.retell_attempts.length >= 2
          ? "双遍盲讲 ✓"
          : rehearsalDone
          ? "已热身"
          : "快换·复述";
      targetStage = "rehearsal";
    } else if (step.key === "chat") {
      available = hasReading;
      done = hasReview || isDone || (learnerTurns >= chatGoal && currentIdx > 3);
      statusText = learnerTurns > 0 ? `${learnerTurns}/${chatGoal} 轮` : `${chatGoal} 轮问答`;
      targetStage = "chat";
    } else if (step.key === "review") {
      available = hasReview;
      done = hasReview && (drillsCount > 0 || hasTransfers || isDone || currentIdx > 4);
      statusText = hasReview ? (reviewCardsCount > 0 ? `需修 ${reviewCardsCount} 句` : "已复盘") : "待对话后";
      targetStage = "review";
    } else if (step.key === "drill") {
      available = hasReview;
      done = drillsCount > 0;
      statusText = drillsCount > 0 ? `已精修 ${drillsCount} 句` : "可选 · 复盘进入";
      targetStage = "review";
    } else if (step.key === "transfer") {
      available = hasTransfers || isDone;
      done = isDone;
      statusText = isDone ? "今日已完成" : hasTransfers ? "脱稿换题中" : "收尾验证";
      targetStage = isDone ? "done" : "transfer";
    }

    const active =
      (step.key === "transfer" && (currentView === "transfer" || currentView === "done")) ||
      currentView === step.key;

    return { ...step, available, done, active, statusText, targetStage };
  });

  const completedCount = stepStates.filter((s) => s.done && !s.optional).length;
  const activeStepObj = stepStates.find((s) => s.active) || stepStates[0];
  const progressPct = isDone ? 100 : Math.min(100, Math.round(((currentIdx - 1) / 5) * 100));

  return (
    <nav
      aria-label="当前主题学习进度"
      className="studio-card mx-auto max-w-[1152px] px-3.5 py-2.5 sm:px-5 sm:py-3"
    >
      {/* Mobile compact summary + progress bar */}
      <div className="mb-2 flex items-center justify-between gap-2 md:hidden">
        <div className="flex items-center gap-2 text-xs">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-sky-600 text-[11px] font-bold text-white">
            {activeStepObj.index}
          </span>
          <span className="font-semibold text-slate-900">
            第 {activeStepObj.index}/6 步 · {activeStepObj.title}
          </span>
        </div>
        <span className="text-[11px] text-slate-500">
          {isDone ? "已完成" : `${completedCount}/5 项主线`}
        </span>
      </div>
      <div className="mb-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 md:hidden">
        <div
          className="h-full rounded-full bg-sky-600 transition-all duration-300"
          style={{ width: `${Math.max(12, progressPct)}%` }}
        />
      </div>

      {/* Mobile horizontal pill rail */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 md:hidden">
        {stepStates.map((s) => (
          <button
            key={s.key}
            type="button"
            disabled={!s.available}
            aria-current={s.active ? "step" : undefined}
            onClick={() => s.available && onSelectStage(s.targetStage)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              s.active
                ? "border-sky-500 bg-sky-50 text-sky-800"
                : s.done
                ? "border-emerald-200 bg-emerald-50/50 text-emerald-800"
                : s.available
                ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                : "cursor-not-allowed border-slate-100 bg-slate-50 text-slate-400"
            }`}
          >
            <span
              className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                s.active
                  ? "bg-sky-600 text-white"
                  : s.done
                  ? "bg-emerald-600 text-white"
                  : "bg-slate-200 text-slate-600"
              }`}
            >
              {s.done && !s.active ? <Check className="h-2.5 w-2.5" /> : s.index}
            </span>
            <span>{s.title}</span>
          </button>
        ))}
      </div>

      {/* Desktop 6-step connected horizontal stepper */}
      <div className="hidden md:block">
        <div className="relative grid grid-cols-6 gap-2">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-[8.33%] right-[8.33%] top-[17px] h-[2px] bg-slate-200"
          >
            <div
              className="h-full bg-sky-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {stepStates.map((s) => (
            <button
              key={s.key}
              type="button"
              disabled={!s.available}
              aria-current={s.active ? "step" : undefined}
              title={
                !s.available
                  ? "完成前面步骤后解锁"
                  : s.key === "drill"
                  ? "在复盘页挑选 1–2 句点击「精修」即可进入对比工作台扣发音"
                  : `切换到第 ${s.index} 步：${s.title}`
              }
              onClick={() => s.available && onSelectStage(s.targetStage)}
              className={`group relative flex flex-col items-center rounded-xl px-2 py-1 text-center transition ${
                s.available ? "cursor-pointer hover:bg-slate-50/90" : "cursor-not-allowed opacity-60"
              }`}
            >
              <span
                className={`relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-bold transition ${
                  s.active
                    ? "border-sky-600 bg-sky-600 text-white shadow-sm ring-4 ring-sky-100"
                    : s.done
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : s.optional
                    ? "border-dashed border-slate-300 bg-white text-slate-500"
                    : s.available
                    ? "border-sky-300 bg-white text-sky-700 group-hover:border-sky-500"
                    : "border-slate-200 bg-slate-50 text-slate-400"
                }`}
              >
                {s.done && !s.active ? <Check className="h-3.5 w-3.5" /> : s.index}
              </span>
              <span
                className={`mt-1.5 text-xs font-semibold leading-tight tracking-tight ${
                  s.active
                    ? "text-sky-800"
                    : s.done
                    ? "text-slate-900"
                    : s.available
                    ? "text-slate-700"
                    : "text-slate-400"
                }`}
              >
                {s.title}
              </span>
              <span
                className={`mt-0.5 text-[10.5px] leading-tight ${
                  s.active
                    ? "font-medium text-sky-700"
                    : s.done
                    ? "text-emerald-700"
                    : "text-slate-400"
                }`}
              >
                {s.statusText}
              </span>
            </button>
          ))}
        </div>
      </div>
    </nav>
  );
};
