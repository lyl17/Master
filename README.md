# English Mimic Studio · 个人英语模仿与纠音工作台

围绕 **「降低模仿阻力 + 提高自我排雷效率」** 打造的本地英语模仿与纠音系统（V1.1），采用 **Daylight Studio 明亮主题**、**双轨 AI 共存** 与 **全模块可插拔** 架构。

---

## 核心特性

### 1. 声学与对齐引擎（V1.1）
- **单遍对齐与静音自动拆遍**：
  - 用户录音/上传后自动执行静音检测（连续静音 > 1.0s 且有效语音 > 3.0s），出现多遍复述时提供 **「第 1 遍 / 第 2 遍」切换 + ▶ 试听**，默认选中与参考时长最接近的一遍。
  - **时长异常熔断保护**：单遍时长比例超出 `0.65x ~ 1.50x` 时自动熔断全局 DTW 曲线并提示截取单遍。
- **词级韵律精准对齐**（替代盲区间告警）：
  - 参考音频导入/裁剪后**一次性缓存** Azure 词级时间戳与 Parselmouth 词级特征（`rel_db`、`rel_st`、`rel_dur`）到 SQLite，后续练习不再重复消耗 Azure 额度。
  - 基于 `difflib.SequenceMatcher` 对齐双方单词，精准诊断 **重读过度 / 弱读不够** 与 **重音不够突出**（附 `delta_db`、`delta_st`、`dur_ratio`）。
- **IPA 音素与 `NBestPhonemes` 微偏检测**：
  - 启用 Azure `PhonemeAlphabet=IPA`、`NBestPhonemeCount=5`、`EnableMiscue=True`、`EnableProsodyAssessment=True`。
  - 即使单词总分及格（≥ 75），仍深挖得分 < 72 或 `NBestPhonemes[0]` 偏离目标的元音（例如 `/æ/ → 偏近 /ɪ/`）。
- **Top 5 融合排序与严格去重**：按 `(单词小写, 问题类别)` 去重且同一单词不重复占位，并自动识别美音常见弱读词（如 `towards`、`gonna`）。
- **DTW 自适应时间规整曲线**：保留 F0（半音）与相对响度（dB）双轨叠加图，支持原始时间轴 / DTW 对齐切换与 **播放头实时同步**。

### 2. 高效 Studio 前端体验
- **宽屏左右分栏工作台**：左侧主区（对照原稿 + 音素详情条 + 双轨波形 + 音高曲线），右侧粘性栏 Tab 切换 **Top 5 问题 / AI 点评 / 微故事**。
- **双向联动 & ±0.4s 精准 A/B 点读**：点击原稿单词或 Top 5 卡片，双向同步高亮、展开音素与重音差值，并在参考与用户双轨各自跳转前后 **0.4 秒上下文** 进行 A/B 对比播放。
- **视频自动提取音轨**：直接拖入或上传 `.mp4` / `.mov` / `.mkv` / `.m4v` / `.avi` 视频，后端自动用 FFmpeg 检查音轨并提取为 16kHz 单声道 WAV（无声视频会给出友好提示）。
- **内置录音实时音量条 + 停录自动对比**：`MediaRecorder` + 14 段实时电平条，支持勾选「停录自动对比」，一口气完成录音到诊断。
- **盲听隐藏开关 & A/B 循环连播**：支持一键隐藏原稿先练耳朵，A/B 对比支持开启循环连播直到停止或按 `Esc`。
- **原稿在线编辑 & 问题卡标记**：材料库支持直接编辑标题/原稿（自动重建缓存）；每张 Top 5 卡片支持标记 **「已改善 / 仍需练 / 误报」**（误报自动从错题本与微故事中排除）。
- **点评草稿自动保存**：AI 点评与微故事编辑区支持防抖自动保存（显示「已自动保存 HH:MM」）。
- **可视化波形裁剪器**：「材料与记录」支持在迷你波形上拖拽选区并试听选区，一键裁剪单遍参考音频（已有历史记录时自动另存新版本，保护旧记录）。
- **全键盘快捷键**：
  | 快捷键 | 功能 |
  | :--- | :--- |
  | `Space` | 播放 / 暂停参考原声 (Ref) |
  | `Shift + Space` | 播放 / 暂停我的模仿 (Mine) |
  | `A` | A/B 交替对比当前选区 / 整句 |
  | `1` – `5` | 精准 A/B 点读 Top 5 对应问题 |
  | `Esc` | 停止所有播放 |

### 3. 双轨 AI 与可插拔外部能力
所有外部服务均为**可选插件**，配置保存在本机 SQLite（`data/studio.db`，已被 `.gitignore` 忽略），缺哪个都不阻塞使用：

- **Groq Whisper 免费英文转写**：导入参考音频时一键自动识别英文原稿（`whisper-large-v3-turbo`），**不消耗 Azure 额度**。
- **Azure Speech F0**：音素/漏词/韵律/词级时间戳打分（每月 5 小时免费）。
- **AI 纠音复盘（双轨共存）**：
  - 默认零 API：一键复制内嵌 **JSON 声学证据载荷**（含 `delta_db` / `delta_st` / `dur_ratio` 与 `azure_nbest_phonemes`）的 Prompt 给网页版 Gemini / ChatGPT，再粘贴回填保存。
  - 可选 API 直连：填入 `GEMINI_API_KEY`（`google-genai`）或 OpenAI 兼容接口后解锁一键生成点评与 30 秒定制微故事。
- **思源笔记 (SiYuan Note)**：支持一键复制思源格式 Markdown，或填入本地 Token 直推文档。

---

## 目录结构

```text
.
├── .env.example                    # 所有外部 API Key 均为可选配置
├── start.sh                        # 前后端一键启动脚本
├── backend/
│   ├── main.py                     # FastAPI 主入口（28 个路由）
│   ├── requirements.txt
│   ├── core/
│   │   ├── audio_utils.py          # FFmpeg 转码、精准裁剪、静音拆遍
│   │   ├── prosody_analyzer.py     # Parselmouth 词级韵律特征、词对齐、自适应 DTW 与熔断
│   │   └── prompt_builder.py       # 元音微偏检测、Top 5 去重、JSON 诊断 Prompt & 思源 MD
│   ├── plugins/
│   │   ├── azure_eval.py           # [可选] Azure Speech IPA + NBest=5 + 韵律评估
│   │   ├── groq_asr.py             # [可选] Groq Whisper 免费高速英文转写
│   │   ├── llm_client.py           # [可选] Gemini / OpenAI 兼容直连
│   │   ├── siyuan_exporter.py      # [可选] 思源笔记本地 HTTP API 导出器
│   │   └── voice_generator.py      # [可选] 语音生成/转换扩展接口
│   └── db/
│       └── storage.py              # SQLite 持久化与无损迁移（含参考词级缓存）
├── frontend/                       # React + Vite + Tailwind + WaveSurfer.js + Recharts
│   └── src/
│       ├── pages/
│       │   ├── StudioPage.tsx      # 宽屏双栏对比工作台
│       │   ├── LibraryPage.tsx     # 材料库、可视化裁剪、历史记录与高频错题
│       │   └── SettingsPage.tsx    # 统一插件配置中心（含连通性测试）
│       └── components/
│           ├── AudioRecorder.tsx   # 麦克风录音 + 实时音量条
│           ├── DualWaveform.tsx    # 双轨联动波形 + ±0.4s A/B 点读 + 快捷键
│           ├── MiniCropWaveform.tsx# 迷你波形选区裁剪与试听
│           └── ProsodyChart.tsx    # 音高/响度曲线 + DTW + 熔断提示 + 同步播放头
└── tests/golden_set/               # 黄金测试集占位目录
```

---

## 快速启动

环境要求：**macOS / Linux**、**Python 3.11**（推荐，已适配 `praat-parselmouth` 与 Azure Speech SDK）、**Node.js 20+**、**FFmpeg**。

```bash
# 单进程日常模式（最快最省资源，直接打开 http://127.0.0.1:8000）
chmod +x start.sh
./start.sh

# 开发热更新模式（后端 http://127.0.0.1:8000 | 前端 http://localhost:5173）
./start.sh --dev
```

或分开启动：

```bash
# 后端
.venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload

# 前端
cd frontend && npm run dev
```

---

## 可选插件接入指南

### 1. Groq Whisper（免费英文转写原稿）
1. 打开 [console.groq.com/keys](https://console.groq.com/keys)（无需绑卡，直接登录）→ **Create API Key** 复制 `gsk_...`。
2. 进入本系统 **「插件设置」** → 填入 **Groq API Key**（默认模型 `whisper-large-v3-turbo`）→ 点击 **「测试连通性」**。
3. 之后导入参考音频时，点击原稿框右上角 **「Groq 自动识别原稿」** 即可自动填入文本。

### 2. Azure Speech 免费层（F0，每月 5 小时免费）
1. 登录 [Azure Portal](https://portal.azure.com/)（若首次登录无订阅遇到 `AADSTS16000`，请用无痕窗口先访问 [azure.microsoft.com/free](https://azure.microsoft.com/zh-cn/free/) 激活免费试用订阅）。
2. 搜索并进入 **语音服务（Speech services）** → **+ 创建**：
   - **区域**：推荐 `East Asia`（`eastasia`）或 `East US`（`eastus`）
   - **定价层**：务必选择 **`Free F0`**（每月 5 小时免费，超额限流不扣费）
3. 部署完成后点击 **转到资源** → 左侧 **密钥和终结点** → 复制 **`KEY 1`** 和小写无空格的 **位置/区域代码**（如 `eastasia` / `eastus`）。
4. 在本系统 **「插件设置」** → 填入 Key 与 Region → 点击 **「测试连通性」**。

### 3. Google Gemini / OpenAI 兼容接口（可选）
- 在 **「插件设置」** 填入 `GEMINI_API_KEY`（默认 `gemini-3.5-flash-lite`）或任意 OpenAI 兼容 `Base URL / API Key / Model`，即可解锁 **「AI 一键生成点评」** 与 **「AI 生成下期练习稿」**。

### 4. 思源笔记 (SiYuan Note) 本地 API（可选）
- 确保思源桌面客户端已打开，在思源 **设置 → 关于** 复制 **API token**。
- 在本系统 **「插件设置」** 填入地址（默认 `http://127.0.0.1:6806`）和 Token，点击 **「测试并获取笔记本」** 选择目标笔记本即可一键直推。

---

## 隐私与安全
- 后端默认仅监听 `127.0.0.1:8000`。
- `.env`、`.venv/`、`data/`（含 SQLite 数据库与本地录音）、`frontend/dist/` 与 `node_modules/` 均已写入 `.gitignore`，不会提交到 GitHub。
