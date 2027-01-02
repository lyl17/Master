import React, { useEffect, useState } from "react";
import { Save, CheckCircle2, XCircle, Loader2, PlugZap, Sparkles, Mic2, BookText, FileText, RefreshCw, Globe, Volume2, ExternalLink, ChevronDown, ChevronUp } from "lucide-react";
import { api } from "../api";
import type { OpenaiModelItem, OpenaiUsageResponse, PublicSettings } from "../types";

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
  const [geminiModels, setGeminiModels] = useState<
    { id: string; display_name: string; audio_native: boolean; recommended: boolean; legacy: boolean; note: string }[]
  >([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsMsg, setModelsMsg] = useState<string | null>(null);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [openaiModels, setOpenaiModels] = useState<OpenaiModelItem[]>([]);
  const [loadingOpenaiModels, setLoadingOpenaiModels] = useState(false);
  const [openaiModelsMsg, setOpenaiModelsMsg] = useState<string | null>(null);
  const [customOpenaiModelMode, setCustomOpenaiModelMode] = useState(false);
  const [openaiAdvancedOpen, setOpenaiAdvancedOpen] = useState(false);
  const [openaiUsage, setOpenaiUsage] = useState<OpenaiUsageResponse | null>(null);
  const [loadingOpenaiUsage, setLoadingOpenaiUsage] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const fetchGeminiModels = async () => {
    setLoadingModels(true);
    setModelsMsg(null);
    try {
      const res = await api.listGeminiModels();
      if (res.ok) {
        setGeminiModels(res.models);
        setModelsMsg(`已加载 ${res.models.length} 个模型`);
      } else {
        setModelsMsg(res.message);
      }
    } catch (err) {
      setModelsMsg(err instanceof Error ? err.message : "加载模型列表失败");
    } finally {
      setLoadingModels(false);
    }
  };

  const fetchOpenaiModels = async (saveFirst = false) => {
    setLoadingOpenaiModels(true);
    setOpenaiModelsMsg(null);
    try {
      if (saveFirst) {
        const updated = await api.saveSettings(form);
        onUpdated(updated);
      }
      const res = await api.listOpenaiModels();
      if (res.ok) {
        setOpenaiModels(res.models);
        setOpenaiModelsMsg(`已加载 ${res.models.length} 个官方对话模型`);
      } else {
        setOpenaiModelsMsg(res.message);
      }
    } catch (err) {
      setOpenaiModelsMsg(err instanceof Error ? err.message : "加载 OpenAI 模型列表失败");
    } finally {
      setLoadingOpenaiModels(false);
    }
  };

  const fetchOpenaiUsage = async () => {
    setLoadingOpenaiUsage(true);
    try {
      const res = await api.getOpenaiUsage();
      setOpenaiUsage(res);
    } catch {
      // ignore transient errors
    } finally {
      setLoadingOpenaiUsage(false);
    }
  };

  useEffect(() => {
    if (settings?.values) {
      setForm({ ...settings.values });
    }
  }, [settings]);

  useEffect(() => {
    if (settings?.configured.gemini) {
      fetchGeminiModels();
    }
  }, [settings?.configured.gemini]);

  useEffect(() => {
    if (settings?.configured.openai) {
      void fetchOpenaiModels(false);
    }
    void fetchOpenaiUsage();
  }, [settings?.configured.openai, settings?.configured.openai_admin]);

  const setField = (k: string, v: string) => {
    setSavedNotice(false);
    setSaveError(null);
    setForm((prev) => ({ ...prev, [k]: v }));
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(false);
    setSaveError(null);
    try {
      const updated = await api.saveSettings(form);
      onUpdated(updated);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存配置失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (
    provider: "gemini" | "openai" | "azure" | "gemini_tts" | "elevenlabs" | "groq" | "siyuan" | "search" | "tts_sentence"
  ) => {
    setTesting(provider);
    setSaveError(null);
    try {
      const updated = await api.saveSettings(form);
      onUpdated(updated);
      const res = await api.testConnection(provider);
      setTestResults((prev) => ({ ...prev, [provider]: { ok: res.ok, message: res.message } }));
      if (provider === "openai") {
        void fetchOpenaiUsage();
        if (res.ok && openaiModels.length === 0) {
          void fetchOpenaiModels(false);
        }
      }
      if (provider === "siyuan" && res.notebooks) {
        setNotebooks(res.notebooks);
      }
      if ((provider === "tts_sentence" || provider === "elevenlabs" || provider === "gemini_tts") && res.ok && res.audio_url) {
        const audio = new Audio(res.audio_url);
        audio.play().catch(() => {});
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
      className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium ${
        ok ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
      }`}
    >
      {ok ? "已配置" : "未配置"}
    </span>
  );

  const renderTestMsg = (provider: string) => {
    const r = testResults[provider];
    if (!r) return null;
    return (
      <div
        role="status" className={`mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${
          r.ok
            ? "bg-emerald-50 text-emerald-700"
            : "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
        }`}
      >
        {r.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
        <span>{r.message}</span>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="sticky top-14 z-10 flex flex-wrap items-center justify-between gap-2 bg-[#f5f6f8]/95 py-2.5 backdrop-blur">
        <h2 className="studio-title">插件设置</h2>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="btn-primary"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : savedNotice ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
          {saving ? "保存中…" : savedNotice ? "已保存" : "保存全部配置"}
        </button>
        {saveError && <p role="alert" className="w-full text-xs text-rose-700">{saveError}</p>}
      </div>
      <p className="text-xs leading-relaxed text-slate-600">
        插件均为可选。本地双轨对比无需密钥。测试连接时会先将全部配置保存到本机。
      </p>

      {/* Azure Speech Card */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <Mic2 className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Azure Speech · 发音评估</h3>
                {renderBadge(settings?.configured.azure)}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">获取逐词时间、漏读提示和音素评分。</p>
            </div>
          </div>
          <button
            type="button"
            disabled={testing === "azure"}
            onClick={() => handleTest("azure")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
          >
            {testing === "azure" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试连接
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-600">Speech Key（密钥 1 或密钥 2）</label>
            <input
              type="password"
              value={form.azure_speech_key ?? ""}
              onChange={(e) => setField("azure_speech_key", e.target.value)}
              placeholder="粘贴 Azure 语音资源密钥..."
              className="studio-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600">Region（位置/区域，如 eastus / eastasia / westus2）</label>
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

      {/* Groq Whisper ASR Card */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <FileText className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Groq Whisper · 英文转写</h3>
                {renderBadge(settings?.configured.groq)}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                导入音频时自动转写英文原稿。可在 console.groq.com 获取密钥。
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={testing === "groq"}
            onClick={() => handleTest("groq")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
          >
            {testing === "groq" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试连接
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-600">Groq API Key</label>
            <input
              type="password"
              value={form.groq_api_key ?? ""}
              onChange={(e) => setField("groq_api_key", e.target.value)}
              placeholder="gsk_..."
              className="studio-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600">Whisper 模型</label>
            <input
              type="text"
              value={form.groq_model ?? "whisper-large-v3-turbo"}
              onChange={(e) => setField("groq_model", e.target.value)}
              placeholder="whisper-large-v3-turbo"
              className="studio-input w-full px-3 py-2 text-sm"
            />
          </div>
        </div>
        {renderTestMsg("groq")}
      </div>

      {/* AI LLM Card */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">AI 导读与点评</h3>
                {renderBadge(settings?.configured.llm_any)}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">支持 OpenAI 官方 SDK（默认优先）与 Google Gemini 官方 SDK</p>
            </div>
          </div>
          <select
            value={form.llm_provider ?? "openai"}
            onChange={(e) => setField("llm_provider", e.target.value)}
            className="studio-input px-3 py-1.5 text-xs font-medium"
          >
            <option value="openai">优先使用 OpenAI 官方</option>
            <option value="gemini">优先使用 Gemini</option>
          </select>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="studio-subcard border border-[#e5e8ee] p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[#142037]">OpenAI 官方</span>
                {renderBadge(settings?.configured.openai)}
              </div>
              <button
                type="button"
                disabled={testing === "openai"}
                onClick={() => handleTest("openai")}
                className="btn-tertiary !min-h-[28px] !px-2 !text-xs text-[#174eb0]"
              >
                {testing === "openai" ? "测试中..." : "测试 OpenAI"}
              </button>
            </div>

            <input
              type="password"
              value={form.openai_api_key ?? ""}
              onChange={(e) => setField("openai_api_key", e.target.value)}
              placeholder="sk-proj-..."
              className="studio-input mb-2 w-full px-3 py-2 font-mono text-xs"
              autoComplete="off"
            />

            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">模型</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingOpenaiModels}
                  onClick={() => void fetchOpenaiModels(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#174eb0] hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingOpenaiModels ? "animate-spin" : ""}`} />
                  {loadingOpenaiModels ? "刷新中..." : "刷新列表"}
                </button>
                <button
                  type="button"
                  onClick={() => setCustomOpenaiModelMode((v) => !v)}
                  className="text-xs text-slate-500 underline hover:text-slate-700"
                >
                  {customOpenaiModelMode ? "用下拉选择" : "手动输入"}
                </button>
              </div>
            </div>

            {!customOpenaiModelMode && openaiModels.length > 0 ? (
              <select
                value={form.openai_model ?? "gpt-4o-mini"}
                onChange={(e) => setField("openai_model", e.target.value)}
                className="studio-input w-full px-3 py-2 text-xs"
              >
                {!openaiModels.some((m) => m.id === (form.openai_model ?? "gpt-4o-mini")) && (
                  <option value={form.openai_model ?? "gpt-4o-mini"}>
                    {form.openai_model ?? "gpt-4o-mini"}（当前值）
                  </option>
                )}
                {openaiModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} — {m.note}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={form.openai_model ?? "gpt-4o-mini"}
                onChange={(e) => setField("openai_model", e.target.value)}
                placeholder="如 gpt-6.2-sol / gpt-6.3 / gpt-5-mini"
                className="studio-input w-full px-3 py-2 text-xs"
              />
            )}
            {openaiModelsMsg && <p className="mt-1 text-xs text-slate-500">{openaiModelsMsg}</p>}
            {renderTestMsg("openai")}

            {/* Local Token & Cost Tracker + Billing Link */}
            <div className="mt-3 rounded-xl border border-[#e5e8ee] bg-white p-2.5 text-[12px] text-slate-600">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#142037]">OpenAI 用量与额度</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={loadingOpenaiUsage}
                    onClick={() => void fetchOpenaiUsage()}
                    className="inline-flex items-center gap-1 text-[#174eb0] hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingOpenaiUsage ? "animate-spin" : ""}`} />
                    刷新
                  </button>
                  <a
                    href={openaiUsage?.billing_url || "https://platform.openai.com/settings/organization/billing/overview"}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium text-[#174eb0] hover:underline"
                  >
                    查看余额
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>

              {openaiUsage && (
                <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                  <div className="rounded-lg bg-[#f8f9fb] px-2 py-1.5 border border-[#e5e8ee]">
                    <div className="text-[11px] text-slate-500">今日</div>
                    <div className="font-mono font-semibold text-[#142037]">
                      ${openaiUsage.local_usage.today.est_cost_usd.toFixed(4)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {openaiUsage.local_usage.today.total_tokens.toLocaleString()} tok
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#f8f9fb] px-2 py-1.5 border border-[#e5e8ee]">
                    <div className="text-[11px] text-slate-500">本月</div>
                    <div className="font-mono font-semibold text-[#142037]">
                      ${openaiUsage.local_usage.this_month.est_cost_usd.toFixed(4)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {openaiUsage.local_usage.this_month.total_tokens.toLocaleString()} tok
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#f8f9fb] px-2 py-1.5 border border-[#e5e8ee]">
                    <div className="text-[11px] text-slate-500">累计</div>
                    <div className="font-mono font-semibold text-[#142037]">
                      ${openaiUsage.local_usage.all_time.est_cost_usd.toFixed(4)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {openaiUsage.local_usage.all_time.calls} 次
                    </div>
                  </div>
                </div>
              )}

              {openaiUsage?.org_status === "ok" && openaiUsage.org_month_cost_usd !== null ? (
                <div className="mt-2 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[12px] font-medium text-emerald-700">
                  官方本月账单：${openaiUsage.org_month_cost_usd.toFixed(4)} USD
                </div>
              ) : (
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                  本机自动统计每次调用的真实 Token 与预估美元花费；官方账户余额可点右上角「查看余额」。
                </p>
              )}
            </div>

            {/* Collapsible Advanced: Custom Base URL + Optional Admin Key */}
            <div className="mt-2.5 border-t border-[#e5e8ee] pt-2">
              <button
                type="button"
                onClick={() => setOpenaiAdvancedOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 hover:text-[#142037]"
              >
                {openaiAdvancedOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                高级选项（自定义代理 Base URL / 官方 Admin Key）
              </button>
              {openaiAdvancedOpen && (
                <div className="mt-2 space-y-2">
                  <div>
                    <label className="mb-0.5 block text-[12px] text-slate-500">
                      Base URL（留空或保持默认即直连 OpenAI 官方）
                    </label>
                    <input
                      type="text"
                      value={form.openai_base_url ?? "https://api.openai.com/v1"}
                      onChange={(e) => setField("openai_base_url", e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      className="studio-input w-full px-3 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[12px] text-slate-500">
                      Admin API Key（可选，仅用于拉取官方本月账单，sk-admin-...）
                    </label>
                    <input
                      type="password"
                      value={form.openai_admin_key ?? ""}
                      onChange={(e) => setField("openai_admin_key", e.target.value)}
                      placeholder="sk-admin-..."
                      className="studio-input w-full px-3 py-1.5 font-mono text-xs"
                      autoComplete="off"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="studio-subcard border border-[#e5e8ee] p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[#142037]">Google Gemini</span>
                {renderBadge(settings?.configured.gemini)}
              </div>
              <button
                type="button"
                disabled={testing === "gemini"}
                onClick={() => handleTest("gemini")}
                className="btn-tertiary !min-h-[28px] !px-2 !text-xs text-[#174eb0]"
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
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">模型 · 🎙 支持音频</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingModels}
                  onClick={fetchGeminiModels}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#174eb0] hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingModels ? "animate-spin" : ""}`} />
                  {loadingModels ? "刷新中..." : "刷新列表"}
                </button>
                <button
                  type="button"
                  onClick={() => setCustomModelMode((v) => !v)}
                  className="text-xs text-slate-500 underline hover:text-slate-700"
                >
                  {customModelMode ? "用下拉选择" : "手动输入"}
                </button>
              </div>
            </div>
            {!customModelMode && geminiModels.length > 0 ? (
              <select
                value={form.gemini_model ?? "gemini-3.5-flash-lite"}
                onChange={(e) => setField("gemini_model", e.target.value)}
                className="studio-input w-full px-3 py-2 text-xs"
              >
                {!geminiModels.some((m) => m.id === (form.gemini_model ?? "gemini-3.5-flash-lite")) && (
                  <option value={form.gemini_model ?? "gemini-3.5-flash-lite"}>
                    {form.gemini_model ?? "gemini-3.5-flash-lite"}（当前值）
                  </option>
                )}
                {geminiModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.audio_native ? "🎙 " : ""}
                    {m.id} — {m.note}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={form.gemini_model ?? "gemini-3.5-flash-lite"}
                onChange={(e) => setField("gemini_model", e.target.value)}
                placeholder="gemini-3.5-flash-lite"
                className="studio-input w-full px-3 py-2 text-xs"
              />
            )}
            {modelsMsg && <p className="mt-1 text-xs text-slate-500">{modelsMsg}</p>}
            {renderTestMsg("gemini")}
          </div>
        </div>
      </div>

      {/* SiYuan Note Card */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <BookText className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">思源笔记 · 导出</h3>
                {renderBadge(settings?.configured.siyuan)}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">测试连接后可自动拉取你的笔记本列表，一键写入复盘文档</p>
            </div>
          </div>
          <button
            type="button"
            disabled={testing === "siyuan"}
            onClick={() => handleTest("siyuan")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
          >
            {testing === "siyuan" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试并获取笔记本
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-slate-600">本地服务地址</label>
            <input
              type="text"
              value={form.siyuan_url ?? "http://127.0.0.1:6806"}
              onChange={(e) => setField("siyuan_url", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600">API Token</label>
            <input
              type="password"
              value={form.siyuan_token ?? ""}
              onChange={(e) => setField("siyuan_token", e.target.value)}
              placeholder="设置 → 关于 → API token"
              className="studio-input w-full px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600">目标笔记本 ID</label>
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

      {/* Master V2: Web Search Adapter for Real Article Discovery */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <Globe className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">联网检索 · 今日热点与领域文章</h3>
                {renderBadge(settings?.configured.search_ready)}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                独立于文本模型。未配置时不会虚构新闻或假链接，仍可正常创作与粘贴原文。
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={testing === "search"}
            onClick={() => handleTest("search")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-300 hover:text-sky-700"
          >
            {testing === "search" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试联网检索
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-600">检索服务提供方</label>
            <select
              value={form.search_provider ?? "none"}
              onChange={(e) => setField("search_provider", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="none">未启用（仅离线创作 / 粘贴原文）</option>
              <option value="tavily">Tavily Search API（推荐 · 支持新闻日期与正文）</option>
              <option value="brave">Brave Search API</option>
              <option value="serper">Serper (Google Search API)</option>
              <option value="gemini_search">Gemini Google Search Grounding（复用 Gemini Key）</option>
            </select>
          </div>

          {form.search_provider === "tavily" && (
            <div>
              <label className="mb-1 block text-xs text-slate-600">Tavily API Key</label>
              <input
                type="password"
                value={form.tavily_api_key ?? ""}
                onChange={(e) => setField("tavily_api_key", e.target.value)}
                placeholder="tvly-..."
                className="studio-input w-full px-3 py-2 text-xs"
              />
            </div>
          )}
          {form.search_provider === "brave" && (
            <div>
              <label className="mb-1 block text-xs text-slate-600">Brave Search API Key</label>
              <input
                type="password"
                value={form.brave_api_key ?? ""}
                onChange={(e) => setField("brave_api_key", e.target.value)}
                placeholder="BSA..."
                className="studio-input w-full px-3 py-2 text-xs"
              />
            </div>
          )}
          {form.search_provider === "serper" && (
            <div>
              <label className="mb-1 block text-xs text-slate-600">Serper API Key</label>
              <input
                type="password"
                value={form.serper_api_key ?? ""}
                onChange={(e) => setField("serper_api_key", e.target.value)}
                placeholder="Serper Key"
                className="studio-input w-full px-3 py-2 text-xs"
              />
            </div>
          )}
          {form.search_provider === "gemini_search" && (
            <div className="flex items-end text-xs text-slate-500">
              复用上方已配置的 Gemini API Key，仅取真实 Google Grounding 来源网址。
            </div>
          )}
        </div>
        {renderTestMsg("search")}
      </div>

      {/* Master V2: Gemini 3.8, ElevenLabs & Azure General American TTS */}
      <div className="studio-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#eaf2ff] text-[#174eb0]">
              <Volume2 className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-[#142037]">美音合成引擎（Gemini 3.8 / ElevenLabs / Azure）</h3>
                {renderBadge(settings?.configured.gemini || settings?.configured.elevenlabs || settings?.configured.azure)}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                支持直接切换 Gemini 3.8 TTS（口语连贯自然，默认 Schedar，复用上方 Gemini Key）、ElevenLabs（支持逐词同步与自定义音色）与 Azure Speech；晚间短文页面也可随时一键切换对比。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testing === "gemini_tts"}
              onClick={() => handleTest("gemini_tts")}
              className="btn-secondary !min-h-[32px] !px-3 !text-xs text-[#174eb0]"
            >
              {testing === "gemini_tts" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Volume2 className="h-3.5 w-3.5 text-[#1d5fd1]" />}
              试听 Gemini 3.8
            </button>
            <button
              type="button"
              disabled={testing === "elevenlabs"}
              onClick={() => handleTest("elevenlabs")}
              className="btn-secondary !min-h-[32px] !px-3 !text-xs"
            >
              {testing === "elevenlabs" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Volume2 className="h-3.5 w-3.5" />}
              试听 ElevenLabs
            </button>
            <button
              type="button"
              disabled={testing === "tts_sentence"}
              onClick={() => handleTest("tts_sentence")}
              className="btn-secondary !min-h-[32px] !px-3 !text-xs"
            >
              {testing === "tts_sentence" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Volume2 className="h-3.5 w-3.5" />}
              试听 Azure
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-600">美音合成优先策略</label>
            <select
              value={form.tts_provider ?? "auto"}
              onChange={(e) => setField("tts_provider", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="gemini_tts">优先使用 Gemini 3.8 TTS（口语最流畅自然 · 推荐）</option>
              <option value="auto">自动（按引擎可用性自动选择）</option>
              <option value="elevenlabs">全部优先使用 ElevenLabs</option>
              <option value="azure">仅使用 Azure Speech</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-600">Gemini 3.8 TTS 模型</label>
            <select
              value={form.gemini_tts_model ?? "gemini-3.8-flash-lite-tts"}
              onChange={(e) => setField("gemini_tts_model", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="gemini-3.8-flash-lite-tts">gemini-3.8-flash-lite-tts（自然高性价比 · 推荐）</option>
              <option value="gemini-3.8-flash-tts">gemini-3.8-flash-tts（旗舰质感）</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-600">Gemini 3.8 美语音色</label>
            <select
              value={form.gemini_tts_voice ?? "Schedar"}
              onChange={(e) => setField("gemini_tts_voice", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="Schedar">Schedar（清晰沉稳自然美音 · 默认）</option>
              <option value="Kore">Kore（自然知性女声）</option>
              <option value="Puck">Puck（轻快自然男声）</option>
              <option value="Fenrir">Fenrir（低沉磁性男声）</option>
              <option value="Aoede">Aoede（温和柔和女声）</option>
              <option value="Zephyr">Zephyr（清亮明快女声）</option>
              <option value="Leda">Leda（松弛日常女声）</option>
              <option value="Orus">Orus（稳重叙事男声）</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-600">ElevenLabs API Key</label>
            <input
              type="password"
              value={form.elevenlabs_api_key ?? ""}
              onChange={(e) => setField("elevenlabs_api_key", e.target.value)}
              placeholder="sk_..."
              className="studio-input w-full px-3 py-2 font-mono text-xs"
              autoComplete="off"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-600">ElevenLabs 模型</label>
            <select
              value={form.elevenlabs_model_id ?? "eleven_flash_v2_5"}
              onChange={(e) => setField("elevenlabs_model_id", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="eleven_flash_v2_5">eleven_flash_v2_5（极速省额度 · 0.5x 消耗，推荐日常）</option>
              <option value="eleven_multilingual_v2">eleven_multilingual_v2（语调最自然丰富 · 1x 消耗）</option>
              <option value="eleven_turbo_v2_5">eleven_turbo_v2_5（平衡低延迟 · 0.5x 消耗）</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-600">ElevenLabs 精选美语音色（或下方填自定义 Voice ID）</label>
            <select
              value={
                [
                  "21m00Tcm4TlvDq8ikWAM",
                  "EXAVITQu4vr4xnSDxMaL",
                  "pNInz6obpgDQGcFmaJgB",
                  "ErXwobaYiN019PkySvjV",
                  "TxGEqnHWrfWFTfGW9XjX",
                  "2EiwWnXFnvU5JabPnv8n",
                ].includes(form.elevenlabs_voice_id ?? "")
                  ? form.elevenlabs_voice_id
                  : "__custom__"
              }
              onChange={(e) => {
                if (e.target.value !== "__custom__") setField("elevenlabs_voice_id", e.target.value);
              }}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="21m00Tcm4TlvDq8ikWAM">Rachel（自然亲切美音女声 · 默认）</option>
              <option value="EXAVITQu4vr4xnSDxMaL">Sarah（柔和清晰美音女声）</option>
              <option value="pNInz6obpgDQGcFmaJgB">Adam（沉稳播客美音男声）</option>
              <option value="ErXwobaYiN019PkySvjV">Antoni（轻松日常美音男声）</option>
              <option value="TxGEqnHWrfWFTfGW9XjX">Josh（活力聊天美音男声）</option>
              <option value="2EiwWnXFnvU5JabPnv8n">Clyde（成熟低沉美音男声）</option>
              <option value="__custom__">自定义 Voice ID（如个人克隆音色）</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-slate-600">
              ElevenLabs Voice ID（可直接粘贴 ElevenLabs 语音库或你克隆的个人 Voice ID）
            </label>
            <input
              type="text"
              value={form.elevenlabs_voice_id ?? "21m00Tcm4TlvDq8ikWAM"}
              onChange={(e) => setField("elevenlabs_voice_id", e.target.value)}
              placeholder="21m00Tcm4TlvDq8ikWAM"
              className="studio-input w-full px-3 py-2 font-mono text-xs"
            />
          </div>

          <div className="border-t border-slate-100 pt-3">
            <label className="mb-1 block text-xs text-slate-600">Azure 备用美语音色</label>
            <select
              value={form.tts_voice ?? "en-US-AriaNeural"}
              onChange={(e) => setField("tts_voice", e.target.value)}
              className="studio-input w-full px-3 py-2 text-xs"
            >
              <option value="en-US-AriaNeural">en-US-AriaNeural（默认美音女声）</option>
              <option value="en-US-JennyNeural">en-US-JennyNeural（清晰美音女声）</option>
              <option value="en-US-GuyNeural">en-US-GuyNeural（自然美音男声）</option>
              <option value="en-US-AndrewNeural">en-US-AndrewNeural（沉稳美音男声）</option>
              <option value="en-US-AvaNeural">en-US-AvaNeural（轻快美音女声）</option>
              <option value="en-US-AndrewMultilingualNeural">en-US-AndrewMultilingualNeural（多语候选 · 请试听）</option>
              <option value="en-US-AvaMultilingualNeural">en-US-AvaMultilingualNeural（多语候选 · 请试听）</option>
            </select>
          </div>
          <div className="flex items-end border-t border-slate-100 pb-1 pt-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={form.coach_auto_play === "1"}
                onChange={(e) => setField("coach_auto_play", e.target.checked ? "1" : "0")}
              />
              完整模式对话收到教练追问时自动播报语音（日常轻量模式默认按需点击「重播」）
            </label>
          </div>
        </div>
        {renderTestMsg("gemini_tts")}
        {renderTestMsg("elevenlabs")}
        {renderTestMsg("tts_sentence")}
      </div>

      {/* R06: External Data Processing Consent */}
      <div className="studio-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">外部 AI 与音频处理授权</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              使用 AI 阅读生成、对话教练、语音转写、联网检索或 Azure 整句合成时，会将当前文本或录音发送到你配置的第三方接口。关闭后将阻止外部调用，仅保留本地浏览。
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={form.external_consent_ack === "1"}
              onChange={(e) => {
                const checked = e.target.checked;
                setField("external_consent_ack", checked ? "1" : "0");
                setField("external_consent_scopes", checked ? (form.external_consent_scopes || "llm,asr,tts,search") : "");
              }}
            />
            {form.external_consent_ack === "1" ? "已授权外部处理" : "未授权（将弹窗确认）"}
          </label>
        </div>
      </div>
    </div>
  );
};
