# 英语 EPUB 听读学习工具 — 使用与配置指南

本工具集成在当前本地项目（FastAPI + SQLite + React/TypeScript）的顶部 **「听读」** 导航页中，所有电子书原文、音频缓存、词汇记录与导出听读包全部保存在本机 `data/epub/` 与 `data/epub_reader.db`（已加入 `.gitignore`），**不会上传到第三方存储，也不会修改原 EPUB 文件**。

---

## 1. 本机启动步骤

1. **准备环境变量**（仅在项目根目录创建 `.env`，切勿提交到 Git）：
   ```bash
   cp .env.example .env
   ```
   在 `.env` 中填入：
   ```dotenv
   # 用于生成 EPUB 英文旁白与单词/句子朗读（Google Gemini TTS）
   GEMINI_API_KEY=你的_Gemini_API_Key
   GEMINI_TTS_MODEL=gemini-3.8-flash-tts
   GEMINI_TTS_VOICE=Kore

   # 用于解释未收录单词、短语和句子的语境含义（OpenAI GPT API）
   OPENAI_API_KEY=你的_OpenAI_API_Key
   OPENAI_EXPLAIN_MODEL=gpt-4o-mini
   ```
   > 安全约束：EPUB 听读模块只从本机环境变量读取 `GEMINI_API_KEY` 与 `OPENAI_API_KEY`，启动与接口状态仅返回布尔值（是否已配置），绝不写入前端代码、日志、导出的 HTML 或 `localStorage`。

2. **启动本地服务**：
   - 日常单进程模式（自动构建前端并启动）：
     ```bash
     ./start.sh
     ```
     浏览器打开：http://127.0.0.1:8000 ，点击顶部导航 **「听读」**。
   - 开发热更新模式：
     ```bash
     ./start.sh --dev
     ```
     前端访问：http://localhost:5173

3. **导入 EPUB**：
   - 在「听读」页面点击 **「导入 EPUB」**，选择你的本地 `.epub` 文件（如 `the_deep_roots_of_modern_loneliness_kindle.epub`）。
   - 解析器会按 `container.xml → OPF → spine / TOC → XHTML` 顺序提取章节、段落、图注和书内自带词汇注释，自动跳过封面、目录页、版权页、重复导航和纯装饰元素，原始 EPUB 只读备份不做任何修改。

---

## 2. API 配置与模型权限核验说明

### Google Gemini TTS（旁白生成）
- 默认使用官方 `google-genai` SDK (`v1beta`, `response_modalities=["AUDIO"]`)，输出 24kHz 16-bit 无损 WAV（并可选用本机 `ffmpeg` 转高质量 MP3）。
- 在「听读 → 旁白生成」面板点击 **「检测模型权限」**，或在点击「试听声音 / 生成旁白」前，后端会自动验证当前 `GEMINI_API_KEY` 是否有权访问所选 `GEMINI_TTS_MODEL`。
- **不会静默更换模型**：若你的 Key 尚未开通 `gemini-3.8-flash-tts`，界面会列出当前 Key 可见的 TTS 模型及明确配置步骤；你可在 `.env` 中显式修改 `GEMINI_TTS_MODEL`（例如 `gemini-3.8-flash-lite-tts` 或 `gemini-3.1-flash-tts-preview`）后重启服务。

### OpenAI GPT API（查词与句子解释）
- 点击任意英文单词时，按以下顺序查询：
  1. 原书自带词汇注释（0 费用）
  2. 内置 B1–B2 词表 + 本地 `cmudict` 美式 IPA（0 费用）
  3. 本地 SQLite 历史解释缓存（0 费用）
  4. 调用 OpenAI Structured Outputs（`OPENAI_EXPLAIN_MODEL`，默认 `gpt-4o-mini`，可设为 `gpt-5-mini`）给出 B1–B2 英文释义、简体中文意思、严格忠于原句的语境解释与简短例句。

---

## 3. 音频缓存、续跑与便携包导出

- **防重复计费缓存键**：`sha256(epub_hash | paragraph_text_hash | model | voice | style_hash)`。同一本书同一段在相同模型、声音、风格下只合成一次。
- **失败重试与断点续跑**：按段落生成并即时落盘；遇到 429/网络超时会自动重试，若仍失败或手动暂停，点击 **「断点续跑」** 只会补跑未生成/失败的段落，已生成段落 0 重复计费。
- **导出便携听读包**：点击 **「导出便携听读包 (.zip)」**，解压后包含离线 `index.html`（无 API Key，支持同步高亮与倍速/循环）、逐段音频与合并好的 `chapter_XX_full.wav/.mp3`、`vocab.csv`、`vocab.md`、`vocab.json` 与 `README.md`。

---

## 4. 常见问题（FAQ）

- **Q：点击“生成旁白”提示 `GEMINI_TTS_MODEL_UNAVAILABLE`？**
  - A：说明当前 `GEMINI_API_KEY` 没有该模型访问权限。查看报错里的「当前 Key 可见 TTS 模型」列表，或在 Google AI Studio 开通权限，再在 `.env` 显式配置 `GEMINI_TTS_MODEL` 并重启 `./start.sh`。
- **Q：为什么没有生成 MP3，只有 WAV？**
  - A：默认输出无损 WAV；勾选「同时生成高质量 MP3」需本机安装 `ffmpeg`（macOS 可运行 `brew install ffmpeg`）。
- **Q：导出的离线 `index.html` 直接双击打开无法播放音频怎么办？**
  - A：部分浏览器出于本地安全策略限制 `file://` 音频读取，在解压目录运行 `python3 -m http.server 8080` 后访问 `http://localhost:8080` 即可完整播放。
- **Q：原 EPUB 里带 DRM 加密能导入吗？**
  - A：不能，仅支持无 DRM 的标准 EPUB 2 / EPUB 3 文件。
