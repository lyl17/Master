import React, { useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from "recharts";
import type { ProsodyData } from "../types";
import { Activity, AlignHorizontalSpaceAround } from "lucide-react";

interface ProsodyChartProps {
  prosody: ProsodyData;
  onSelectTime?: (timeSec: number) => void;
}

export const ProsodyChart: React.FC<ProsodyChartProps> = ({ prosody, onSelectTime }) => {
  const [useDtw, setUseDtw] = useState(true);
  const [metric, setMetric] = useState<"pitch" | "intensity">("pitch");

  const data = useDtw ? prosody.aligned_series : prosody.raw_series;
  const refKey = metric === "pitch" ? "ref_pitch" : "ref_intensity";
  const userKey = metric === "pitch" ? "user_pitch" : "user_intensity";
  const unit = metric === "pitch" ? "半音" : "dB";

  const { summary } = prosody;

  return (
    <div className="studio-card p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              {metric === "pitch" ? "归一化音高曲线 (F0 半音)" : "归一化响度曲线 (相对 dB)"}
            </h3>
            <p className="text-xs text-slate-400">
              {useDtw
                ? "已开启 DTW 动态时间规整：将你的语速自动对齐到参考音频时间轴"
                : "原始时间轴：直接对比两段音频的绝对时长与停顿差异"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Metric switch */}
          <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/70 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMetric("pitch")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                metric === "pitch" ? "bg-slate-800 text-cyan-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              音高 (F0)
            </button>
            <button
              type="button"
              onClick={() => setMetric("intensity")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                metric === "intensity" ? "bg-slate-800 text-cyan-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              响度 (dB)
            </button>
          </div>

          {/* DTW alignment toggle */}
          <button
            type="button"
            onClick={() => setUseDtw((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              useDtw
                ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            <AlignHorizontalSpaceAround className="h-3.5 w-3.5" />
            DTW 对齐：{useDtw ? "开" : "关"}
          </button>
        </div>
      </div>

      {/* Summary metrics strip */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] text-slate-400">时长比例 (我 / 参考)</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
            {summary.duration_ratio.toFixed(2)}x
            <span className="ml-1.5 text-[11px] font-normal text-slate-500">
              {summary.user_duration.toFixed(1)}s / {summary.ref_duration.toFixed(1)}s
            </span>
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] text-slate-400">音高起伏范围 (半音)</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
            <span className="text-cyan-300">{summary.ref_pitch_range_st.toFixed(1)}</span>
            <span className="mx-1 text-slate-500">vs</span>
            <span className="text-amber-300">{summary.user_pitch_range_st.toFixed(1)}</span>
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] text-slate-400">DTW 趋势相关性</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-300">
            {summary.pitch_correlation !== null ? summary.pitch_correlation.toFixed(2) : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] text-slate-400">平均音高偏差</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
            {summary.pitch_mae_st !== null ? `${summary.pitch_mae_st.toFixed(1)} 半音` : "—"}
          </div>
        </div>
      </div>

      {/* Chart */}
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={data}
            margin={{ top: 8, right: 14, left: -12, bottom: 4 }}
            onClick={(state) => {
              if (state?.activeLabel !== undefined && onSelectTime) {
                onSelectTime(Number(state.activeLabel));
              }
            }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.1)" />
            <XAxis
              dataKey="t"
              type="number"
              domain={["dataMin", "dataMax"]}
              tickFormatter={(v: number) => `${v.toFixed(1)}s`}
              stroke="#64748b"
              fontSize={11}
            />
            <YAxis
              stroke="#64748b"
              fontSize={11}
              domain={metric === "pitch" ? [-12, 12] : [-28, 16]}
              tickFormatter={(v: number) => `${v > 0 ? "+" : ""}${v}`}
            />
            <ReferenceLine y={0} stroke="rgba(148,163,184,0.28)" strokeDasharray="4 4" />
            <Tooltip
              contentStyle={{
                backgroundColor: "#0f172a",
                borderColor: "rgba(148,163,184,0.25)",
                borderRadius: "10px",
                fontSize: "12px",
                color: "#f1f5f9",
              }}
              labelFormatter={(v) => `时间点：${Number(v).toFixed(2)}s（点击可跳转波形）`}
              formatter={(value: number, name: string) => [
                `${value > 0 ? "+" : ""}${value.toFixed(1)} ${unit}`,
                name === refKey ? "参考原声" : "我的模仿",
              ]}
            />
            <Line
              type="monotone"
              dataKey={refKey}
              stroke="#22d3ee"
              strokeWidth={2.2}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey={userKey}
              stroke="#fbbf24"
              strokeWidth={2.0}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-2 flex items-center justify-center gap-5 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-5 rounded-full bg-cyan-400" />
          参考原声 (Ref)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-5 rounded-full bg-amber-400" />
          我的模仿 (Mine)
        </span>
      </div>
    </div>
  );
};
