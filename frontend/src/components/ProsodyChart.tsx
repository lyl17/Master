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
import { Activity, AlignHorizontalSpaceAround, ShieldAlert } from "lucide-react";

interface ProsodyChartProps {
  prosody: ProsodyData;
  playheadSec?: number | null;
  onSelectTime?: (refTimeSec: number, userTimeSec?: number) => void;
}

export const ProsodyChart: React.FC<ProsodyChartProps> = ({ prosody, playheadSec, onSelectTime }) => {
  const [useDtw, setUseDtw] = useState(true);
  const [metric, setMetric] = useState<"pitch" | "intensity">("pitch");

  const { summary } = prosody;
  const mismatch =
    Boolean(summary.duration_mismatch) ||
    summary.duration_ratio < 0.65 ||
    summary.duration_ratio > 1.5;

  const data = useDtw ? prosody.aligned_series : prosody.raw_series;
  const refKey = metric === "pitch" ? "ref_pitch" : "ref_intensity";
  const userKey = metric === "pitch" ? "user_pitch" : "user_intensity";
  const unit = metric === "pitch" ? "半音" : "dB";

  const corrColor =
    summary.pitch_correlation === null
      ? "text-slate-400"
      : summary.pitch_correlation >= 0.55
      ? "text-emerald-600"
      : summary.pitch_correlation >= 0.25
      ? "text-amber-600"
      : "text-rose-600";

  return (
    <div className="studio-card p-4 sm:p-5">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-sky-200">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {metric === "pitch" ? "归一化音高曲线 (F0 半音)" : "归一化响度曲线 (相对 dB)"}
            </h3>
            <p className="text-[11px] text-slate-500">
              {mismatch
                ? "已触发时长异常熔断保护 · 仅在单遍时长比处于 0.65x ~ 1.50x 时渲染对齐曲线"
                : useDtw
                ? "已开启 DTW 自适应时间规整 · 点击曲线任意位置可联动跳转波形"
                : "原始时间轴模式 · 直接对比两段音频的绝对时长与停顿"}
            </p>
          </div>
        </div>

        {!mismatch && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMetric("pitch")}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  metric === "pitch" ? "bg-white text-sky-700 shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                音高 (F0)
              </button>
              <button
                type="button"
                onClick={() => setMetric("intensity")}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  metric === "intensity" ? "bg-white text-sky-700 shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                响度 (dB)
              </button>
            </div>

            <button
              type="button"
              onClick={() => setUseDtw((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                useDtw
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-slate-200 bg-white text-slate-600 hover:text-slate-900"
              }`}
            >
              <AlignHorizontalSpaceAround className="h-3.5 w-3.5" />
              DTW：{useDtw ? "开" : "关"}
            </button>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className="mb-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="studio-subcard px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500">时长比例 (我 / 参考)</div>
          <div
            className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
              mismatch ? "text-rose-600" : "text-slate-900"
            }`}
          >
            {summary.duration_ratio.toFixed(2)}x
            <span className="ml-1.5 text-[11px] font-normal text-slate-500">
              {summary.user_duration.toFixed(1)}s / {summary.ref_duration.toFixed(1)}s
            </span>
          </div>
        </div>
        <div className="studio-subcard px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500">音高起伏范围 (半音)</div>
          <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
            <span className="text-sky-600">{summary.ref_pitch_range_st.toFixed(1)}</span>
            <span className="mx-1.5 text-slate-300">vs</span>
            <span className="text-amber-600">{summary.user_pitch_range_st.toFixed(1)}</span>
          </div>
        </div>
        <div className="studio-subcard px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500">DTW 趋势相关性</div>
          <div className={`mt-1 font-mono text-sm font-semibold tabular-nums ${corrColor}`}>
            {summary.pitch_correlation !== null ? summary.pitch_correlation.toFixed(2) : "—"}
          </div>
        </div>
        <div className="studio-subcard px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500">平均音高偏差</div>
          <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
            {summary.pitch_mae_st !== null ? `${summary.pitch_mae_st.toFixed(1)} 半音` : "—"}
          </div>
        </div>
      </div>

      {/* V1.1 Circuit breaker panel */}
      {mismatch || data.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-amber-200 bg-amber-50/70 px-6 py-12 text-center">
          <ShieldAlert className="mb-2.5 h-8 w-8 text-amber-500" />
          <h4 className="text-sm font-semibold text-amber-900">
            音频遍数或文本长度不匹配，请先截取单遍后再比对
          </h4>
          <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-amber-800/90">
            {summary.duration_warning ||
              `当前参考音频 ${summary.ref_duration.toFixed(1)}s，你的录音 ${summary.user_duration.toFixed(1)}s（比例 ${summary.duration_ratio.toFixed(2)}x），已超出合理范围 0.65x ~ 1.50x。`}
          </p>
          <p className="mt-2 text-[11px] text-slate-600">
            提示：前往「材料与记录」可将参考原声裁剪为单遍；录音/上传包含多遍时系统也会自动拆分供你选择。
          </p>
        </div>
      ) : (
        <>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={data}
                margin={{ top: 8, right: 12, left: -14, bottom: 2 }}
                onClick={(state) => {
                  const payload = (state as { activePayload?: { payload?: { t?: number; user_t?: number } }[] } | null)
                    ?.activePayload?.[0]?.payload;
                  if (payload && typeof payload.t === "number" && onSelectTime) {
                    const uT = useDtw && typeof payload.user_t === "number" ? payload.user_t : payload.t;
                    onSelectTime(payload.t, uT);
                  } else if (state?.activeLabel !== undefined && onSelectTime) {
                    onSelectTime(Number(state.activeLabel));
                  }
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(v: number) => `${v.toFixed(1)}s`}
                  stroke="#94a3b8"
                  fontSize={11}
                />
                <YAxis
                  stroke="#94a3b8"
                  fontSize={11}
                  domain={metric === "pitch" ? [-12, 12] : [-28, 16]}
                  tickFormatter={(v: number) => `${v > 0 ? "+" : ""}${v}`}
                />
                <ReferenceLine y={0} stroke="#cbd5e1" strokeDasharray="4 4" />
                {playheadSec !== null && playheadSec !== undefined && playheadSec > 0 && (
                  <ReferenceLine x={playheadSec} stroke="#0284c7" strokeWidth={1.6} strokeOpacity={0.85} />
                )}
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#ffffff",
                    borderColor: "#cbd5e1",
                    borderRadius: "10px",
                    fontSize: "12px",
                    color: "#0f172a",
                    boxShadow: "0 10px 24px rgba(15,23,42,0.1)",
                  }}
                  labelFormatter={(v) => `时间点 ${Number(v).toFixed(2)}s（点击跳转波形）`}
                  formatter={(value: number, name: string) => [
                    `${value > 0 ? "+" : ""}${value.toFixed(1)} ${unit}`,
                    name === refKey ? "参考原声" : "我的模仿",
                  ]}
                />
                <Line
                  type="monotone"
                  dataKey={refKey}
                  stroke="#0284c7"
                  strokeWidth={2.1}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={userKey}
                  stroke="#d97706"
                  strokeWidth={1.9}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex items-center justify-center gap-6 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-5 rounded-full bg-sky-600" />
              参考原声 (Ref)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-5 rounded-full bg-amber-600" />
              我的模仿 (Mine)
            </span>
          </div>
        </>
      )}
    </div>
  );
};
