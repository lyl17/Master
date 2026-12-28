# Master V2 实施与验收状态

最后更新：2026-12-24（本地开发分支工作区，未自动提交/推送；本人 `data/studio.db` SHA-256 全程未改动：`fd950797cafb8317...`）

## 一、任务进度（T01–T10）

| 任务 | 阶段 | 状态 | 核心交付文件 | 验证方式 |
|---|---|---|---|---|
| T01 基线与数据 | V2.1 | 通过 | `backend/db/topics.py`、`backend/db/storage.py`、`backend/core/reference_service.py` | 自动化隔离单测（A01、A02） |
| T02 串起最短路径 | V2.1 | 通过 | `frontend/src/pages/TopicPage.tsx`、`frontend/src/App.tsx`、`frontend/src/pages/StudioPage.tsx`、`backend/topics/router.py` | 自动化集成测 + `npm run build`（A03、A10） |
| T03 阅读输入与表达 | V2.1 | 通过 | `backend/topics/reading.py`、`backend/topics/coach.py`、`frontend/src/components/topic/TopicReadingView.tsx` | 自动化 + 真实 Gemini 实测（A04、A05、A29、A31） |
| T03b 按需搜索 | V2.1 | 通过 | `backend/plugins/article_search.py`、`frontend/src/components/topic/TopicHome.tsx`、`frontend/src/pages/SettingsPage.tsx` | 自动化 + 真实 Gemini Grounding 实测（A26–A28、A32） |
| T04 语音对话 | V2.1 | 通过 | `backend/plugins/groq_asr.py`、`frontend/src/hooks/useAudioFocus.ts`、`frontend/src/components/topic/TopicChatView.tsx` | 自动化隔离测 + 真实 Gemini 追问（A06–A08） |
| T05 复盘与纠错 | V2.1 | 通过 | `backend/topics/coach.py`、`backend/topics/service.py`、`frontend/src/components/topic/TopicReviewView.tsx` | 自动化 + 真实 Gemini 有错/无错复盘（A09、A11） |
| T06 整句合成与脱稿 | V2.1 | 通过 | `backend/plugins/azure_tts.py`、`backend/main.py`、`/api/compare` 主题归属写入、`TopicTransferAndSummary.tsx` | 自动化 + 真实 Azure 16kHz WAV 整句合成与脱稿实测（A10、A12–A14） |
| T07 首版收尾 | V2.1 | 部分实测（后端全通过，浏览器多视口待交互复核） | `frontend/src/pages/LibraryPage.tsx`、`frontend/src/hooks/useTopicUnit.ts` | 自动化 + 生产构建（A15、A16、A18 通过；A17 浏览器多视口实测受限于 Chrome DevTools 未开启） |
| T08 记忆复现与调度 | V2.2 | 通过 | `backend/topics/scheduler.py`、`backend/topics/service.py`、`frontend/src/components/topic/ExpressionBankView.tsx` | 自动化 D0–D11 全量回放与撤销重算（A19–A22） |
| T09 公开文章网址预览 | V2.2 | 通过 | `backend/plugins/article_search.py`（SSRF 逐跳校验）、`POST /api/topics/link-preview`、`TopicHome.tsx` | 自动化 SSRF/重定向拦截测（A23） |
| T10 能力建议与周报 | V2.3 | 通过 | `backend/topics/scheduler.py`（全量 7 天窗口）、`GET /api/topics/report/weekly`、`WeeklyReportView.tsx` | 自动化 >80 条历史与阈值测（A24、A25） |

## 二、验收矩阵（A01–A32）

统一复现命令：
- 后端隔离单测与集成测试：`.venv/bin/python -m unittest tests/test_master_v2.py -v`
- 前端 TypeScript + 生产构建：`cd frontend && npm run build`

| ID | 阶段 | 状态 | 验证方式 | 实测证据摘要 |
|---|---|---|---|---|
| A01 | V2.1 | 通过 | 自动化（隔离库） | `test_A01_idempotent_migration_preserves_v1_data`：两次 `init_db()` 后 V1 材料/练习/点评/误报/设置与音频 SHA-256 不变，新索引完整，`PRAGMA foreign_key_check` 为空 |
| A02 | V2.1 | 通过 | 自动化（隔离库） | `test_A02_optimistic_concurrency_and_idempotency`：双窗口 `If-Match` 写冲突返回 409 且附当前快照，不覆盖窗口 A；同 `Idempotency-Key` 异参返回 409 |
| A03 | V2.1 | 通过 | 自动化 + 代码核验 | `test_A03_A10_A12_A13_*` + `App.tsx` 进入主题精修先隔离/清空无关全局 `activeSession`，避免材料 B 抢占材料 A |
| A04 | V2.1 | 通过 | 自动化 + 真实服务 | 隔离单测验证材料原稿快照不被后续 V1 修改污染；真实 Gemini 3.8 Flash 对非原型话题（周末露营装备）生成 264 词短文《The Gear Trap: Why Buying More Kept Liam Home》 |
| A05 | V2.1 | 通过 | 自动化（隔离库） | `test_A04_A05_A29_A31_*`：非逐字表达诚实降级为 `adapted`，收藏绑定 `reading_version`，只读不产生空对话 |
| A06 | V2.1 | 通过 | 自动化（后端）+ 未真机麦克风实测 | 后端验证 `<300ms` 音频返回 422；前端已实现按住/点按切换、60s 上限与失焦/Esc 取消（真实麦克风手势需浏览器人工确认） |
| A07 | V2.1 | 通过 | 自动化（模拟 ASR） | `test_A06_to_A16_*`：验证 `transcribe_conversation_audio` 保留中文求助 `has_chinese=True`、原始 `raw` 与 `edited` 分字段保存 |
| A08 | V2.1 | 通过 | 自动化 + 真实服务 | 同 `after_turn_id` 去重仅产生 1 条教练问句；0 轮时 `/review` 返回 422；`useAudioFocus` 录音时阻止迟到播放；真实追问耗时 6.63s |
| A09 | V2.1 | 通过 | 自动化 + 真实服务 | 隔离单测拒收伪造引用并限制最多 3 张卡；真实 Gemini 实测正确句返回 `grammar_cards=0, praise=1`、错句返回精确最小修正（6.81s） |
| A10 | V2.1 | 通过 | 自动化 + 真实 Azure TTS | 隔离单测验证 >60 字符不截断、未确认 `confirmed_alt` 返回 422、同键同材料、换音色新缓存；真实 Azure TTS 合成 70 字符完整句为 16000Hz/1ch/16bit/4.66s WAV（6.19s，`ref_status=ready`） |
| A11 | V2.1 | 通过 | 自动化（隔离库） | `PATCH /turns/{id}` 保留 `raw`、递增轮版本、标复盘 `stale=True` 并失效关联事件 |
| A12 | V2.1 | 通过 | 自动化（模拟失败） | TTS 返回 503 时返回结构化 502，且不产生空材料或脏记录 |
| A13 | V2.1 | 通过 | 自动化（隔离库） | 主题模式 `/api/compare` 校验 `unit_id/drill_id/material_id` 归属，同 `attempt_id` 仅生成 1 条 session；删除材料后快照返回 `material_missing=True` 不崩溃 |
| A14 | V2.1 | 通过 | 自动化 + 真实服务 | 脱稿换题不泄露原句，真实 Gemini 生成新场景问句并评估表达清晰度（8.02s），`transfer` 事件不计入跨日掌握 |
| A15 | V2.1 | 通过 | 自动化 + 代码核验 | 后端快照持久化草稿与 `resume` 位置；前端 `sessionStorage` 刷新恢复当前单元与视图 |
| A16 | V2.1 | 通过 | 自动化（隔离库） | `DELETE ?preview=true` 零副作用；`DELETE /audio?preview=false` 仅清原声保留文本；确认删除主题级联清理事件且保留已建档 V1 材料 |
| A17 | V2.1 | 未测（环境受阻） | — | Chrome 远程调试端口未开启（`DevToolsActivePort ENOENT`）且未安装 Playwright，1440/1280/768/390/200% 多视口需用户本地启动 `./start.sh` 后在浏览器检查 |
| A18 | V2.1 | 通过 | 自动化（隔离库） | 未配置搜索/模型时返回明确结构化降级提示（`unavailable` / `LLM_UNCONFIGURED`），不向未选服务外发数据，旧 V1 路由不受影响 |
| A19 | V2.2 | 通过 | 自动化（固定时钟） | `test_A19_A20_A21_A22_*` 逐行回放 05 文档 D0→D11：独立天数依次 0、0、1、2、3（掌握）、误判撤销降回 2（恢复 active）、撤销误判回到 3 |
| A20 | V2.2 | 通过 | 自动化（固定时钟） | 3 天同 `topic_key="coding"` 无法掌握（`needs_cross_topic=True`）；跨主题后满足条件 |
| A21 | V2.2 | 通过 | 自动化（固定时钟） | 先暴露提示、纯打字均不计数；发言后的复盘曝光不追溯取消先前有效语音使用 |
| A22 | V2.2 | 通过 | 自动化（固定时钟） | 积压 5 条过期表达时 `pause_new_recommended=True`，单次对话最多调度 2 条 |
| A23 | V2.2 | 通过 | 自动化（隔离库） | `test_A23_link_preview_ssrf_and_public_extraction`：拒绝 `127.0.0.1`、`localhost`、`169.254.169.254`、`192.168.1.1`、`file://` 及重定向至内网地址（422 `REDIRECT_BLOCKED`） |
| A24 | V2.3 | 通过 | 自动化（隔离库） | `test_A24_A25_*`：插入 87 条一周内记录（突破 V1 的 80 条上限），正确统计全部 87 条并排除已标 `false_positive` 的音素项 |
| A25 | V2.3 | 通过 | 自动化（隔离库） | 样本不足时 `has_sufficient_evidence=False`，不乱贴弱项标签，给出轮换尝试建议 |
| A26 | V2.1 | 通过 | 自动化 + 真实服务 | 意图识别区分创作/今日新闻/领域研究/含糊选模式；真实 Gemini Grounding 返回真实来源 |
| A27 | V2.1 | 通过 | 自动化（固定时钟） | `Asia/Shanghai` 午夜边界正确过滤前一日报道，区分 `event_on` 与 `published_on`，3 篇转载合并为 1 条并保留 `source_count=3`，无日期不推断为今天 |
| A28 | V2.1 | 通过 | 自动化（隔离库） | 未配置搜索返回 `status="unavailable"` 与空列表，不虚构假新闻或静默切换创作 |
| A29 | V2.1 | 通过 | 自动化（隔离库） | B1+/B1 版本共存于 `reading_history`，可切回 v1，不静默修改全局 `default_level` |
| A30 | V2.1 | 部分实测 | 自动化（提示词与结构校验） | `generate_adapted_reading` 强制要求保留数字、范围与 `evidence_ids` 段落溯源；真实双档研究稿件事实人工核对仍建议抽检 |
| A31 | V2.1 | 通过 | 自动化 + 真实服务 | 3–5 条表达含 `verbatim`/`adapted` 标识、场景/边界/跨场景例句，并带入对话与复盘反馈 |
| A32 | V2.1 | 通过 | 自动化（隔离库） | 候选缓存不创建持久单元；选中后创建独立单元并保持阅读、问答、证据一致 |

## 三、真实服务实测分段时延（隔离临时库）

测试时间：2026-12-24 · 模型：`gemini-3.8-flash` · 语音：`en-US-AriaNeural`（Azure `eastus`） · 非原型话题：「周末露营装备越买越多反而出门变少」

| 操作 | 实测耗时 | 结果 |
|---|---|---|
| 原创短文 + 表达提取（B1+） | 43.96s | 264 词，3 条表达 |
| 开场追问 | 6.63s | 1 句紧扣故事的追问 |
| 对话复盘（含错句） | 6.81s | 1 张卡片，准确最小修正 |
| Azure 整句 WAV 合成 + 参考建档（70 字符） | 6.19s | 16kHz/mono/16-bit WAV（4.66s），`ref_status=ready` |
| 脱稿换题生成 | 8.02s | 新场景问题，无原句泄露 |
| 联网检索（Gemini Grounding） | 22.63s | 返回 3 条真实来源（未配置 Tavily/Brave 时可在设置页选用） |

## 四、`V2-REVIEW.md` 评审整改记录（R01–R10 及 P1/P2）

复查与验证时间：2026-12-24
- 自动化单测与并发回归：`.venv/bin/python -m unittest tests/test_master_v2.py -v` — **19/19 通过**（14.39s），含真实 `HEAD` V1 DDL 升级验证与多线程 `Barrier` 并发去重测试
- 前端类型检查与生产构建：`cd frontend && npm run build` — **0 报错**（2.66s）
- 补丁格式与数据库安全：`git diff --check` 通过；本地 `data/studio.db` SHA-256 保持 `fd950797cafb831711b768b6c35574a872fcf25d4b43997e5e4021158b0aab5b` 完全未变动

### P0 阻断项整改（R01–R10）

| 编号 | 问题摘要 | 修复位置与机制 | 验证状态 |
|---|---|---|---|
| R01 | 对话录音开始后立即被 effect cleanup 停止；空格防重复缺失 | 新增 `frontend/src/hooks/useVoiceCapture.ts` 解耦 unmount 清理与 `recording` 状态，单一 pointer-captured 按钮 + `e.repeat` 拦截 | 代码核验 + 前端构建通过（需真机浏览器/麦克风复核） |
| R02 | 脱稿语音缺少取消路径且卸载/失焦时仍会上传 | `TopicTransferAndSummary.tsx` 接入 `useVoiceCapture`，`Esc`/失焦/切标签/卸载立即停轨且零上传 | 代码核验 + 前端构建通过（需真机浏览器/麦克风复核） |
| R03 | 删除主题后重放同一 `Idempotency-Key` 返回已删文本 | `backend/db/topics.py` 增加 `entity_id` 与 `purge_idempotency_for_unit`，`lookup_idempotency` 校验实存活体 | 自动化通过（`test_R03_*`） |
| R04 | 主题 `/api/compare` 并发同 `attempt_id` 重复写库或跨主题误归属 | `topic_compare_attempts` 原子预占 + `(unit_id, drill_id, material_id)` 上下文校验 + 失败回滚清理 WAV | 自动化并发通过（`test_R04_*`） |
| R05 | 编辑轮次未推进 `chat.version`，复盘/结算竞态及 `done` 单元覆写 | 每次提交/编辑轮次递增 `chat.version`，提交前复核版本并拒绝 `stage == "done"` 重跑复盘 | 自动化通过（`test_R05_*`） |
| R06 | 未经用户首次确认即静默向外部 LLM/ASR/TTS/搜索外发数据 | `GET/PATCH /api/topics/consent` 后端门禁 + 前端弹窗 + 设置页开关 + Studio 自动导读门禁 | 自动化通过（`test_R06_*`） |
| R07 | 表达复用接受字符串 `"false"`、单词 `"I"`、激活前事件及误撤销已排除轮次 | `strict_bool`、chunk ≥2 词校验、`activated_at` 过滤、`invalidation_reason='turn_excluded'` 拒绝撤销 | 自动化通过（`test_R07_*`） |
| R08 | 95 词搜索摘要被误判 `full`；适读版接受不存在 `evidence_ids` 与编造百分比/年份 | 强制 `body_fetched=True` 才可为 `full`；`generate_adapted_reading` 拒绝无效编号与未出现百分比/年份 | 自动化通过（`test_R08_*`） |
| R09 | 创建单元与创建精修在并发窗口内可能重复建档；TTS 临时文件冲突 | 原子 `reserve_idempotency`、写事务内复查精修映射、Azure TTS 独立 UUID 临时文件 | 自动化并发通过（`test_R09_*`） |
| R10 | 刷新恢复被首屏写入清空；复盘点击第 2 张卡仍精修第 1 张卡 | `TopicPage.tsx` 先水合后写 `sessionStorage`；`TopicReviewView.tsx` 主按钮默认精修当前卡并支持 `initialFocusId` | 代码核验 + 前端构建通过（需浏览器交互复核） |

### 核心 P1 / 高收益 P2 整改（F01–F27, F31–F32）

- **对话与流程状态（F01–F06）**：硬上限 8 轮与最新问句校验、重复不同文本返回 409；浏览器语音兜底接入 `useAudioFocus` 令牌门禁；已完成单元只读并通过 `origin_id` 另开干净新对话；Studio 手切材料自动退出精修上下文且下一步失败不误退；阅读区清晰分离原句收藏与重点复习；开始对话后冻结 `focus_ids`。
- **复盘、脱稿、音频与草稿（F07–F10, F27, F31–F32）**：全伪造引用复盘不再转伪表扬；脱稿评估失败返回三态 `clear=null, status="unevaluated"`；WAV 校验强制 `16kHz/1ch/16bit/PCM`；草稿强制 `300ms–61.5s` 且 409 清理磁盘 WAV 并返回 `current` 快照；复盘全队列校验 `confirmed_alt` 确认状态与无 Azure 降级；提交后隐藏「跳过换题」。
- **搜索、时区、隐私与安全（F11–F17）**：复合意图优先检索、区分「今天发生」与「今日热点」；HTML ISO 时间戳保留时区转换且 `last_7d` 截断未来日期；纯中文标题哈希兜底；候选跨日失效校验且摘要源拒绝 `view_original`；IPv4-mapped IPv6 SSRF 校验；错误文本脱敏；外链强制 `http(s)://`。
- **表达库、周报与无障碍（F18–F26）**：同日跨主题正确判定 `cross_topic_met`；结算优先 `hidden_due`、失败不写空结算；清除原声同步清理结算与事件中的 `audio_id`；排除轮次不显示「撤销误判」；周报纳入归档单元、按实发时间分桶并排除过期/非语法卡；Library 缺失会话自动拉取；移动端抽屉支持 `dialog` + `Esc` 与标题聚焦、导航防折行、按钮对比度与中文标签优化。

### 仍需真机浏览器复核的边界

- 本会话环境未开启 Chrome Remote Debugging 且未安装 Playwright，因此 **R01/R02 真实麦克风录音与取消手势**、**R10 浏览器刷新恢复** 及 **A17 多视口布局（1440/1280/768/390/200%）** 需在本地启动 `./start.sh` 后于浏览器或 Playwright 复测确认。

## 五、`V2.4-REVIEW.md` 全面整改与每日 25 分钟体验升级

复查与验证时间：2026-12-26
- 后端自动化测试与第 6 节回归集：`.venv/bin/python -m unittest tests/test_master_v2.py -v` — **24/24 通过**（2.78s）
- 前端 TypeScript 编译与生产构建：`cd frontend && npm run build` — **0 报错**（1.94s）
- 格式与数据完整性：`git diff --check` 通过；`data/studio.db` SHA-256 全程未变（`bf1959cc5fca3562abda129e58d48adf60cfdf99bca18015db897da95aab5b2f`）；`data/audio/` 仍为 24 个原文件

### 1. P0 阻断项（全部关闭）

- **P0-1（脱稿复述 409 版本冲突）**：`upload_audio_draft` 与 `transcribe_audio_draft` 按 `drafts_by_purpose` 隔离保存草稿并直接返回最新 `unit`；`submit_rehearsal_retell` / `submit_rehearsal_writing` / `prepare_rehearsal_prompts` 在调用 LLM 前校验 `stage != "done"` 与 `expected_rev`，409 一律附带 `current` 快照；`TopicRehearsalView.tsx` 实时同步 `unit` 版本并在刷新后水合待提交复述草稿。
- **P0-2（麦克风状态机泄漏）**：`useVoiceCapture.ts` 引入显式四态机 `idle -> requesting -> recording -> stopping`，释放/取消 `requesting` 阶段会在 `getUserMedia` 返回时立即 `stop()` 全部轨道；包装 `MediaRecorder` 构造/`start`/`onerror` 异常清理；超时检测移出 React state updater；`TopicRehearsalView` 切离 2B 与 `TopicChatView` 切文字/失焦/释放指针立即 `voice.stop(true)`。
- **P0-3（外发授权漏洞与撤销失效）**：`storage.py` 显式持久化 `"0"` 与空作用域不回落环境变量，保存 `external_consent_ack="0"` 自动清空 `external_consent_scopes`；`TopicPage.tsx` 与 `TopicHome.tsx` 改为按需单作用域增量授权；`prepare_reading(view_original=True)` 零外部调用；`/guide/refresh` 补齐 `tts` 授权校验；`SettingsPage.tsx` 取消勾选同步清空作用域。
- **P0-4（删除主题残留卡壳点原话 & 清原声遗漏复述音频）**：`delete_topic_unit` 同事务级联清理 `weakness_events`、删除孤儿 `weakness_patterns`、重建共享错因的例句与计数并清理其他单元缓存快照；预览返回 `weakness_events_count`；`clear_topic_audio` 同步清空 `retell_audit` 与 `retell_attempts` 音频引用。

### 2. P1 与 §4 审计/回炉证据链加固

- **草稿隔离与状态恢复（P1-1 ~ P1-5）**：跨用途草稿提交返回 `409 DRAFT_MISMATCH`；`prompt_set_id` 校验防换题错位提交，刷新题目自动归档并清除旧 `write_audit`；未提交短写按 `unit.id + prompt_set_id` 存入 `sessionStorage`；复盘切卡即时回写 `reviewFocusId`；R10 单项队列按钮文案严格对齐实际合成 `source_id` 并提供一键清空队列改练当前句；换题点「看起手式」即时落库 `POST /api/topics/{id}/transfers/{tid}/reveal-hint`。
- **§4.1–§4.3 模型输出防御**：短写题强制 3 题唯一 ID 且同含 `telling` + `asking`；批改要求严格布尔 `passed`、禁止与 `error_tags` 矛盾、覆盖全部已提交题号；复述区分 `source_facts` 事实反转、`covered/missed_cues` 互斥且全部引文失效即拒收；角色反转 `ask` 模式轮换 5 类发问意图、禁止英文问句泄露与非澄清反问劫持；严格复盘按单句切分（`{turn_id}_s{idx}`）不漏第 2 句，统一 `concise_spoken == minimal`，超 300 字标 `tts_too_long` 且不自动伪造表扬。
- **§4.4 回炉库标准键与跨日证据链**：`normalize_weakness_key` 引入标准错因表与同义别名折叠（避免 `article:article_*` 与重复建档）；同 `evidence_key` 不重复计错；严格要求 `clean_pass_evidence` 原声逐字片段、冲突报错与非问句拦截；强制 `local_day > latest_err_day`（当日零通过），按相对最后错误日 `D+1 / D+3 / D+7` 调度；编辑/排除轮次自动失效关联 `weakness_events` 并重算统计；`/api/weaknesses` 全局聚合计数不受 50 条分页截断。

### 3. 每日 25 分钟五项核心体验升级

1. **每日 1 讲 + 1 问 + 口头快换 + 1 题聚焦短写**：阅读页内置 V1 原声片段播放器、桌面与移动抽屉共享 `retell_cues`；2A 新增 2–3 分钟口头骨架快换（4 题零延迟提取），默认展开 1 题核心短写（另 2 题折叠选做）。
2. **默认 4 轮（2 答 2 问）+ 末问收尾回答**：支持 `closing_reply=True`，到达目标或 8 轮上限时若最后一轮为主动发问，受访者必完整回答；移动端在消息流末尾直接展示「查看复盘」。
3. **60s → 改 1 处 → 40s 无提示压缩盲讲**：2B 支持双遍复述，第 2 遍强制隐藏关键词与第 1 遍原稿/批改，支持双遍对比回看。
4. **全量逐句严改 + 优先重说前 2 句 + 卡内遮字录音重说**：严格模式收敛为单一最简洁口语版，默认优先展示前 2 句（其余折叠可展开），并支持零成本本地遮字重说回听。
5. **次日回炉盲测入口**：首页「查看回炉库」直达弱点子页，新增 `POST /api/weaknesses/{wid}/blind-test` 与「先盲测」盲答面板（作答前隐藏旧改写），并区分「解除暂停」与「从零重测」。

---

## 六、Master V2.5（日夜双节奏与极简主流程）实施记录

按照 `docs/master-v2/V2.5-DAY-NIGHT-SPEC.md` 完成第 0 批至第 3 批全部前后端改造与回归验证：

### 第 0 批：四项底层问题修复
1. **外发授权撤销防泄漏**：`request_hint`、`create_transfer` 在调用 LLM 前校验 `has_external_consent(settings, "llm")`（撤销后直接走本地兜底，零外部调用）；`/api/coach/voice-demo` 补齐 `llm` 与 `tts` 授权门禁（未授权返回 403 `CONSENT_REQUIRED`）。
2. **回炉盲测契约与语音信任修复**：前后端统一 `{ answer, used_voice }` 请求体，后端不再信任客户端 `used_voice` 字段去计入跨日语音连胜（`credited_voice_day=False`），按钮文案改为「试一句」。
3. **评分证据与逐句覆盖修复**：`evaluate_transfer_answer` 提示词统一要求 `clean_pass_evidence`；`generate_review_report` 的 `praise_turns` 按 `sentence_id` 独立对齐，多句回合不再被单条夸奖误标为全部已审。
4. **真实发问证据**：移除对话页失真的 `已答/已问` 计数，在复盘结果中新增后端校验的 `question_evidence`（过滤陈述句误判）与 `adaptation_evidence`。

### 第 1–3 批：日夜分工、双难度示范与极简交互
1. **内置目录与零等待开聊**：新增 `backend/topics/daily_catalog.py`（10 个日常/职场/科技高频冲突开场白 + 4 篇内置双难度成人短文）与 `GET /api/topics/daily-catalog`；`POST /api/topics` 支持 `opening_id` 直达对话、`curated_article_id` 零延迟开始静读，并校验未知 `opening_id` 返回 422；Busuu 场景目标短语不写入标题。
2. **白天双难度阅读包与真实接触追踪**：新增 `POST /api/topics/{unit_id}/day-pack` 与 `validate_day_pack`（按 §5.3 硬规则校验 4 句 36–52 词、≤300 字符、防书面八股、防整句照搬、至少 2 个不同动作动词、真实听者问题、晚间开场不泄露词块）；`POST /speech` 支持 `variant="day_demo"`（整段与单句）；`POST /rehearsal/write` 支持 `scope="day"`（独立写入 `daily.write_audit`，不污染口头连胜）；`POST /exposures` 单调记录真实阅读/收听/看稿接触，列表预览不写接触。
3. **隐式跨日复测与防背稿**：新增 `select_one_unexposed_due_weakness_in_conn`（每次晚间对话最多冻结 1 个当日未暴露的到期错因，且前端脱敏隐藏 `due_weakness_id`）与 `detect_possible_recitation`；`POST /questions` 支持 `daily_mode=True` 与 `opening_id` 承接白天阅读。
4. **前端极简日夜工作台与导航收缩**：
   - 新增 `TodayCard.tsx`（A 白天读一篇 / B 晚间聊白天读过 / C 晚间直接聊与 Busuu 一行接入，父组件 `TopicPage` 持有单一稳定 `useVoiceCapture` 保证首页点击即录不中断）；
   - 新增 `DayReadingMinimalView.tsx`（单栏静读、1 处原文好句、互斥单浮层与 ≤64px 底部「听人怎么聊」播放条，离开即停播）；
   - 新增 `DailyChatAndFixView.tsx`（晚间两步：聊一件事 → 改一句并同页遮字换条件重说，按需单句跳入 V1 美音精修并返回原卡，收工统一静默结算）；
   - `App.tsx` 顶部导航收缩为 **今天 ｜ 记录 ｜ ⋯**，完整模式与 V1 工作台保留在 `⋯` 下拉菜单且按需懒加载，`LibraryPage.tsx` 默认展示时间线记录。
5. **回归测试与构建验证**：`tests/test_master_v2.py` 扩展至 **26/26 全部通过**，前端 `npm run build`（`tsc -b && vite build`）零报错，`data/studio.db` 保持零改动。
