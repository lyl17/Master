# English Mimic Studio · 个人英语模仿与纠音工作台

围绕**「降低模仿阻力 + 提高自我排雷效率」**打造的本地英语模仿与纠音系统：
- **100% 本地确定性声学对比**：FFmpeg 统一转码 + Parselmouth 归一化音高（F0 半音）/ 响度曲线 + **DTW 动态时间规整对齐开关**
- **双轨联动波形**：WaveSurfer.js 框选句段、0.7x/0.8x/1.0x 变速、**A/B 交替对比**
- **浏览器直接录音**：内置 `MediaRecorder` 录音按钮，无需切软件
- **双轨 AI 模式**：默认零 API（一键复制 Prompt 给网页版 Gemini / GPT + 回填保存）；可选填入 Gemini / OpenAI 兼容 Key 解锁一键生成
- **全模块可插拔**：Azure Speech F0 免费音素打分、思源笔记本地 HTTP API 导出均优雅降级，缺哪个都不阻塞

---

## 一键启动

```bash
chmod +x start.sh
./start.sh
```

然后浏览器打开 `http://localhost:5173`。

也可以分开启动：

```bash
# 后端（Python 3.11 + FastAPI）
.venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload

# 前端（React + Vite + Tailwind）
cd frontend && npm run dev
```

---

## 如何接入 Azure Speech 免费层（F0，每月 5 小时免费）

1. 打开 [Azure Portal](https://portal.azure.com/) 并登录（需要绑定信用卡做身份验证，但选择 **F0 免费层** 不会产生费用）。
2. 搜索并进入 **Speech services（语音服务）** → 点击 **Create（创建）**。
3. 填写配置：
   - **Region（区域）**：建议选 `eastasia`、`eastus` 或 `westus2`（记住这个英文代号）
   - **Pricing tier（定价层）**：务必选择 **`Free F0`**（每月 5 小时免费）
4. 创建完成后，进入该资源 → 左侧栏 **Keys and Endpoint（密钥和终结点）**。
5. 复制 **KEY 1** 和 **Location/Region**。
6. 打开本系统右上角 **「插件设置」** → 填入 Azure Speech Key 和 Region → 点击 **「测试连通性」** → 保存即可。

接入后，系统会在每次对比时自动启用：
- **词级准确度、流利度、韵律度、完整度总分**
- **漏词（Omission）/ 多读（Insertion）/ 薄弱音素定位**
- **对照原稿支持点击单个单词直接回放参考原声**
