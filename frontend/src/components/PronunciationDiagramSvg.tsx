import React from "react";
import type { PronunciationDiagramKind } from "../types";

interface PronunciationDiagramSvgProps {
  kind?: PronunciationDiagramKind;
  compact?: boolean;
}

const META: Record<
  Exclude<PronunciationDiagramKind, "">,
  { title: string; cue: string; render: () => React.ReactNode }
> = {
  u_lax: {
    title: "短松 /ʊ/ 唇形",
    cue: "嘴唇微收不往前撅，下巴放松短促",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        {/* Relaxed oval lips */}
        <ellipse cx="42" cy="28" rx="18" ry="12" fill="#e8f0fe" stroke="#1d5fd1" strokeWidth="2" />
        <ellipse cx="42" cy="28" rx="9" ry="5" fill="#174eb0" opacity="0.22" />
        {/* Compare arrow */}
        <path d="M68 28 H84" stroke="#64748b" strokeWidth="1.5" strokeDasharray="2 2" />
        {/* Tight /u:/ crossed */}
        <circle cx="96" cy="28" r="7" fill="#fee2e2" stroke="#be123c" strokeWidth="1.5" />
        <path d="M91 23 L101 33 M101 23 L91 33" stroke="#be123c" strokeWidth="1.5" />
        <text x="42" y="50" textAnchor="middle" fontSize="8" fill="#174eb0" fontWeight="600">放松 /ʊ/</text>
        <text x="96" y="50" textAnchor="middle" fontSize="8" fill="#be123c">勿撅嘴</text>
      </svg>
    ),
  },
  ae_open: {
    title: "梅花音 /æ/ 张口度",
    cue: "下巴垂直下拉两指宽，舌尖轻抵下齿背",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        <ellipse cx="52" cy="27" rx="22" ry="16" fill="#e8f0fe" stroke="#1d5fd1" strokeWidth="2" />
        {/* Vertical drop arrow */}
        <path d="M88 14 V40 M84 35 L88 41 L92 35" fill="none" stroke="#1d5fd1" strokeWidth="2" strokeLinecap="round" />
        <path d="M36 33 Q52 38 68 33" fill="none" stroke="#174eb0" strokeWidth="2" strokeLinecap="round" />
        <text x="98" y="30" fontSize="8" fill="#174eb0" fontWeight="600">下拉</text>
      </svg>
    ),
  },
  th_tongue: {
    title: "咬舌音 /θ/ /ð/",
    cue: "舌尖轻伸出上下门牙间约 2mm，气流从缝中滑出",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        {/* Upper & lower teeth */}
        <rect x="58" y="10" width="10" height="12" rx="2" fill="#ffffff" stroke="#64748b" strokeWidth="1.5" />
        <rect x="58" y="34" width="10" height="12" rx="2" fill="#ffffff" stroke="#64748b" strokeWidth="1.5" />
        {/* Tongue poking gently between teeth */}
        <path d="M22 33 Q48 27 78 28 Q48 33 22 39 Z" fill="#dbeafe" stroke="#1d5fd1" strokeWidth="1.8" />
        {/* Airflow */}
        <path d="M82 24 Q94 22 104 25 M82 30 Q94 29 104 31" fill="none" stroke="#2f70e0" strokeWidth="1.5" strokeDasharray="3 2" />
      </svg>
    ),
  },
  r_curl: {
    title: "美式卷舌 /r/ /ər/",
    cue: "舌尖微向后上方悬空卷起，绝不碰上颚，双唇略收圆",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        {/* Palate arc */}
        <path d="M24 16 Q60 6 92 20" fill="none" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round" />
        {/* Curled tongue tip not touching palate */}
        <path d="M24 42 Q55 38 66 25 Q70 19 62 21" fill="none" stroke="#1d5fd1" strokeWidth="3" strokeLinecap="round" />
        <circle cx="62" cy="21" r="2.5" fill="#174eb0" />
        <text x="86" y="42" fontSize="8" fill="#174eb0" fontWeight="600">悬空后卷</text>
      </svg>
    ),
  },
  dark_l: {
    title: "词尾 Dark L",
    cue: "舌尖稳稳顶住上门牙后牙龈，同时舌根微微后抬，别读成“欧”",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        <path d="M22 18 Q56 8 88 18" fill="none" stroke="#94a3b8" strokeWidth="2" />
        {/* Tongue touching alveolar ridge */}
        <path d="M22 40 Q42 28 60 32 Q74 34 80 17" fill="none" stroke="#1d5fd1" strokeWidth="3" strokeLinecap="round" />
        <circle cx="80" cy="17" r="3.5" fill="#1d5fd1" />
        <text x="98" y="22" textAnchor="middle" fontSize="8" fill="#174eb0" fontWeight="600">顶齿龈</text>
      </svg>
    ),
  },
  unreleased_stop: {
    title: "词尾失去爆破",
    cue: "口型/舌位到位瞬间「按住暂停」不送气，直接切进下一个辅音",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        <rect x="14" y="16" width="32" height="22" rx="6" fill="#e8f0fe" stroke="#1d5fd1" strokeWidth="1.5" />
        <text x="30" y="30" textAnchor="middle" fontSize="9" fill="#174eb0" fontWeight="700">停住</text>
        {/* Hold bar (no burst) */}
        <path d="M51 27 H67" stroke="#be123c" strokeWidth="2" strokeDasharray="2 2" />
        <rect x="55" y="21" width="8" height="12" rx="2" fill="#fee2e2" stroke="#be123c" strokeWidth="1.2" />
        <rect x="72" y="16" width="34" height="22" rx="6" fill="#dcfce7" stroke="#15803d" strokeWidth="1.5" />
        <text x="89" y="30" textAnchor="middle" fontSize="9" fill="#166534" fontWeight="700">接下词</text>
      </svg>
    ),
  },
  flap_t: {
    title: "美式闪音 Flap T",
    cue: "舌尖像轻轻弹一下上齿龈马上弹开，轻快似极轻的 d",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        <path d="M22 14 H98" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round" />
        {/* Quick tap arc */}
        <path d="M28 40 Q58 12 90 40" fill="none" stroke="#1d5fd1" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="59" cy="18" r="3.5" fill="#1d5fd1" />
        <text x="59" y="50" textAnchor="middle" fontSize="8" fill="#174eb0" fontWeight="600">轻弹即走</text>
      </svg>
    ),
  },
  pitch_wave: {
    title: "语调高低起伏",
    cue: "核心实词抬高并拉长，周围虚词放低轻滑，做出山峰与山谷反差",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        {/* Flat dashed baseline */}
        <path d="M12 34 H108" stroke="#cbd5e1" strokeWidth="1.5" strokeDasharray="3 3" />
        {/* Expressive pitch contour */}
        <path
          d="M12 36 C24 36, 28 14, 42 14 C54 14, 58 38, 70 38 C80 38, 84 18, 94 20 C100 22, 104 38, 108 42"
          fill="none"
          stroke="#1d5fd1"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <circle cx="42" cy="14" r="3" fill="#174eb0" />
        <circle cx="93" cy="20" r="3" fill="#174eb0" />
      </svg>
    ),
  },
  weak_form: {
    title: "虚词弱读轻重比",
    cue: "功能词（a / to / can / of）音量降半、元音缩成极轻的 ə",
    render: () => (
      <svg viewBox="0 0 120 56" className="h-11 w-24 shrink-0" aria-hidden="true">
        <rect x="2" y="2" width="116" height="52" rx="10" fill="#f8faff" stroke="#d8e3f8" />
        {/* Small weak dots vs tall strong bars */}
        <circle cx="22" cy="36" r="4" fill="#cbd5e1" />
        <rect x="34" y="14" width="12" height="28" rx="4" fill="#1d5fd1" />
        <circle cx="58" cy="36" r="4" fill="#cbd5e1" />
        <circle cx="70" cy="36" r="4" fill="#cbd5e1" />
        <rect x="82" y="18" width="12" height="24" rx="4" fill="#1d5fd1" />
        <circle cx="104" cy="36" r="4" fill="#cbd5e1" />
      </svg>
    ),
  },
};

export const PronunciationDiagramSvg: React.FC<PronunciationDiagramSvgProps> = ({ kind, compact = false }) => {
  if (!kind || !(kind in META)) return null;
  const info = META[kind as Exclude<PronunciationDiagramKind, "">];
  return (
    <div
      className={`flex items-center gap-2.5 rounded-xl border border-[#d8e3f8] bg-[#f8faff] ${
        compact ? "p-2" : "p-2.5"
      }`}
    >
      {info.render()}
      <div className="min-w-0">
        <div className="text-[11.5px] font-semibold text-[#174eb0]">{info.title}</div>
        <div className="mt-0.5 text-[11px] leading-snug text-slate-600">{info.cue}</div>
      </div>
    </div>
  );
};
