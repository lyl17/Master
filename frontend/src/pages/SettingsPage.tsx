import React, { useEffect, useState } from "react";
import { Save, CheckCircle2, XCircle, Loader2, PlugZap, Sparkles, Mic2, BookText } from "lucide-react";
import { api } from "../api";
import type { PublicSettings } from "../types";

interface SettingsPageProps {
  settings: PublicSettings | null;
  onUpdated: (s: PublicSettings) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ settings, onUpdated }) => {
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [notebooks, setNotebooks] = useState<{ id: string; name: string; closed: boolean }[]>([]);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (settings?.values) {
      setForm({ ...settings.values });
    }
  }, [settings]);

  const setField = (k: string, v: string) => setForm((prev) => ({ ...prev, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.saveSettings(form);
      onUpdated(updated);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (provider: "gemini" | "openai" | "azure" | "siyuan") => {
    setTesting(provider);
    try {
      // Auto-save first so test uses latest typed values
      const updated = await api.saveSettings(form);
      onUpdated(updated);
      const res = await api.testConnection(provider);
      setTestResults((prev) => ({ ...prev, [provider]: { ok: res.ok, message: res.message } }));
      if (provider === "siyuan" && res.notebooks) {
        setNotebooks(res.notebooks);
      }
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [provider]: { ok: false, message: err instanceof Error ? err.message : "测试失败" },
      }));
    } finally {
      setTesting(null);
    }
  };

  const renderBadge = (ok?: boolean) => (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
        ok ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"
      }`}
    >
      {ok ? "已配置" : "未启用（可选）"}
    </span>
  );

  const renderTestMsg = (provider: string) => {
    const r = testResults[provider];
    if (!r) return null;
    return (
      <div
        className={`mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${
          r.ok ? "bg-emerald-500/10 text-emerald-300" : "bg-rose-500/10 text-rose-300"
        }`}
      >
        {r.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
        <span>{r.message}</span>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">插件配置中心</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            所有外部能力均为可选插拔模块，不填任何 Key 也能完整使用纯本地双轨对比 + 网页大模型复制桥接。配置保存在本机 SQLite。
          </p>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : savedNotice ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
          {savedNotice ? "已保存" : "保存全部配置"}
        </button>
      </div>

      {/* Azure Speech Card */}
      <div className="studio-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300">
              <Mic2 className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-100">Azure Speech 音素与漏词评估</h3>
                {renderBadge(settings?.configured.azure)}
              </div>
              <p className="text-xs text-slate-400">F0 免费层每月 5 小时免费额度，解锁词级时间戳、漏词检测、音素打分</p>
            </div>
          </div>
          <button
            type="button"
            disabled={testing === "azure"}
            onClick={() => handleTest("azure")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-violet-400/50 hover:text-violet-300"
          >
            {testing === "azure" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试连通性
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Speech Key（密钥 1 或密钥 2）</label>
            <input
              type="password"
              value={form.azure_speech_key ?? ""}
              onChange={(e) => setField("azure_speech_key", e.target.value)}
              placeholder="粘贴 Azure 语音资源密钥..."
              className="studio-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Region（位置/区域，如 eastus / eastasia / westus2）</label>
            <input
              type="text"
              value={form.azure_speech_region ?? "eastus"}
              onChange={(e) => setField("azure_speech_region", e.target.value)}
              placeholder="eastus"
              className="studio-input w-full px-3 py-2 text-sm"
            />
          </div>
        </div>
        {renderTestMsg("azure")}
      </div>

      {/* AI LLM Card */}
      <div className="studio-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-100">大模型 API 直连（可选，解锁一键生成）</h3>
                {renderBadge(settings?.configured.llm_any)}
              </div>
              <p className="text-xs text-slate-400">支持 Google Gemini 官方 SDK 与任意 OpenAI 兼容接口</p>
            </div>
          </div>
          <select
            value={form.llm_provider ?? "gemini"}
            onChange={(e) => setField("llm_provider", e.target.value)}
            className="studio-input px-3 py-1.5 text-xs"
          >
            <option value="gemini">优先使用 Gemini</option>
            <option value="openai">优先使用 OpenAI 兼容接口</option>
          </select>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-cyan-300">Google Gemini</span>
              <button
                type="button"
                disabled={testing === "gemini"}
                onClick={() => handleTest("gemini")}
                className="text-[11px] text-slate-300 underline hover:text-cyan-300"
              >
                {testing === "gemini" ? "测试中..." : "测试 Gemini"}
              </button>
            </div>
            <input
              type="password"
              value={form.gemini_api_key ?? ""}
              onChange={(e) => setField("gemini_api_key", e.target.value)}
              placeholder="GEMINI_API_KEY"
              className="studio-input mb-2 w-full px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={form.gemini_model ?? "gemini-2.5-flash"}
              onChange={(e) => setField("gemini_model", e.target.value)}
              placeholder="gemini-2.5-flash"
              className="studio-input w-full px-3 py-2 text-xs"
            />
            {renderTestMsg("gemini")}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-300">OpenAI 兼容接口</span>
              <button
                type="button"
                disabled={testing === "openai"}
                onClick={() => handleTest("openai")}
                className="text-[11px] text-slate-300 underline hover:text-emerald-300"
              >
                {testing === "openai" ? "测试中..." : "测试兼容接口"}
              </button>
            </div>
            <input
              type="password"
              value={form.openai_api_key ?? ""}
              onChange={(e) => setField("openai_api_key", e.target.value)}
              placeholder="API Key"
              className="studio-input mb-2 w-full px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={form.openai_base_url ?? "https://api.openai.com/v1"}
              onChange={(e) => setField("openai_base_url", e.target.value)}
              placeholder="Base URL"
              className="studio-input mb-2 w-full px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={form.openai_model ?? "gpt-4o-mini"}
              onChange={(e) => setField("openai_model", e.target.value)}
              placeholder="Model 名"
              className="studio-input w-full px-3 py-2 text-xs"
            />
            {renderTestMsg("openai")}
          </div>
        </div>
      </div>

      {/* SiYuan Note Card */}
      <div className="studio-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300">
              <BookText className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-100">思源笔记 (SiYuan Note) 导出</h3>
                {renderBadge(settings?.configured.siyuan)}
              </div>
              <p className="text-xs text-slate-400">测试连接后可自动拉取你的笔记本列表，一键写入复盘文档</p>
            </div>
          </div>
          <button
            type="button"
            disabled={testing === "siyuan"}
            onClick={() => handleTest("siyuan")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-amber-400/50 hover:text-amber-300"
          >
            {testing === "siyuan" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试并获取笔记本
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-slate-400">本地服务地址</label>
            <input
              type="text"
              value={form.siyuan_url ?? "http://127.0.0.1:6806"}
              onChange={(e) => setField("siyuan_url", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">API Token</label>
            <input
              type="password"
              value={form.siyuan_token ?? ""}
              onChange={(e) => setField("siyuan_token", e.target.value)}
              placeholder="设置 → 关于 → API token"
              className="studio-input w-full px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">目标笔记本 ID</label>
            {notebooks.length > 0 ? (
              <select
                value={form.siyuan_notebook_id ?? ""}
                onChange={(e) => setField("siyuan_notebook_id", e.target.value)}
                className="studio-input w-full px-3 py-2 text-xs"
              >
                <option value="">请选择笔记本...</option>
                {notebooks.map((nb) => (
                  <option key={nb.id} value={nb.id}>
                    {nb.name} {nb.closed ? "(已关闭)" : ""}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={form.siyuan_notebook_id ?? ""}
                onChange={(e) => setField("siyuan_notebook_id", e.target.value)}
                placeholder="测试连接后自动出现下拉列表"
                className="studio-input w-full px-3 py-2 text-xs"
              />
            )}
          </div>
        </div>
        {renderTestMsg("siyuan")}
      </div>
    </div>
  );
};
