# 04 · 数据与接口契约

[设计总览](README.md)　/　[实现架构](03-architecture.md)　/　[判定规则](05-learning.md)

本章为待实现的 V2 约定。V1 的 `materials` 继续代表一份可跟读的材料，`sessions` 继续代表一次发音对比。对话的一轮叫 `turn`，不写入 V1 sessions。

## 1. 数据模型

新增三张表。单元内只有少量对话，用 JSON 存有顺序的快照。跨主题需要查询和撤销的使用证据独立成行。音素仍从原有评分读，避免周报和纠错记录分别维护两份事实。

```sql
CREATE TABLE IF NOT EXISTS topic_units (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  topic_key TEXT NOT NULL,
  skill TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN
    ('draft','reading','chat','review','drill','transfer','done')),
  revision INTEGER NOT NULL DEFAULT 1,
  snapshot_json TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS topic_recent ON topic_units(archived_at,updated_at);

CREATE TABLE IF NOT EXISTS expression_bank (
  id TEXT PRIMARY KEY,
  pattern_key TEXT NOT NULL UNIQUE,
  pattern TEXT NOT NULL,
  meaning_zh TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('word','chunk','sentence')),
  state TEXT NOT NULL CHECK(state IN ('saved','active','paused','mastered')),
  added_at TEXT NOT NULL,
  next_due_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS expr_due ON expression_bank(state,next_due_at);

CREATE TABLE IF NOT EXISTS expression_events (
  event_id TEXT PRIMARY KEY,
  expression_id TEXT NOT NULL REFERENCES expression_bank(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL REFERENCES topic_units(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN
    ('source','opportunity','exposure','use','transfer','dismiss')),
  turn_id TEXT,
  evidence_key TEXT NOT NULL UNIQUE,
  verdict TEXT,
  payload_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  local_day TEXT NOT NULL,
  invalidated_at TEXT
);
CREATE INDEX IF NOT EXISTS expr_history ON expression_events(expression_id,local_day);
CREATE INDEX IF NOT EXISTS unit_events ON expression_events(unit_id,kind);
```

- API 的新实体 ID 由服务生成不透明字符串，既有 material/session ID 保持整数。新时间统一 UTC ISO 8601，local_day 按发生时设备时区取日期，另存偏移。旧 created_at 有时区偏移，报表先解析再分日。
- `pattern_key` 按英语模式、义项和槽位规范化，如 `spend|duration|v-ing|use-time`。完整例句和词条使用不同前缀。保留原始大小写、原句与语境。只有确定同义才合并，独立句可显式关联一个模式。
- `source` 指向原文句子 ID、个人发言或纠错卡，保留原句与上下文。`opportunity` 记录哪条教练问题提供机会。`exposure` 记录何时看了什么提示。`use` 保存用户轮 ID、有效转写版本、原文片段、判定原因和规则版本。`transfer` 只用于当场换题。`dismiss` 保存主动忽略的原因。
- 使用事件键取 `unit_id / expression_id / turn_id / turn_revision / kind`，其他事件按句、问题或实际动作 ID 区分。相同判定重跑更新同一条，人工排除优先。按 [05](05-learning.md) 重算有效日期和掌握状态，禁止直接对次数执行 +1。
- `snapshot_json` 内含 `schema_version`。每个子对象一个稳定 ID。文件仅存服务器内部相对引用，对外返回 opaque audio_id，禁止客户端指定本地路径。

### 快照示例（节选）

```json
{
  "schema_version": 1,
  "source": {"kind":"topic","input":"AI 编程与效率","level":"B1+","locale":"en-US"},
  "reading": {"version":1,"sentences":[{"id":"s1","text":"Checking the result takes time."}]},
  "chunks": [{"id":"c1","expression_id":"e1","source_ids":["s1"],"mode":"adapted","example":"I spend hours checking the result."}],
  "focus_ids":["e1"],
  "chat": {"goal":6,"version":1,"turns":[
    {"id":"q1","role":"coach","text":"What takes the most time?"},
    {"id":"t1","role":"learner","revision":1,"mode":"voice","audio_id":"a1","raw":"I spend too much time to check the code.","edited":null,"reply_to":"q1"}
  ]},
  "draft":null,
  "review":{"chat_version":1,"cards":[{"id":"k1","turn_id":"t1","turn_revision":1,"minimal":"I spend too much time checking the code.","natural":"I spend way too much time reviewing the code.","point":"spend time 后用动词的 -ing 形式。","tag":"verb_pattern"}]},
  "drills":[{"id":"d1","source_id":"k1","variant":"minimal","material_id":42,"session_ids":[81],"text":"I spend too much time checking the code."}],
  "transfers":[],
  "resume":{"view":"drill","item_id":"d1","sentence_id":"s1"},
  "operations":{}
}
```

### 生命周期

```text
draft → reading → chat → review → drill → transfer → done
            └───────── 直接练例句 ────┘
```

- `stage` 是当前学习任务，`resume.view` 是上次可见位置。稍后继续、只回看、去设置不会完成任务。reading、chat、review、drill、transfer 都能主动结束到 done，未完成的评测不阻塞。归档只影响默认列表。
- 允许从 drill 返回来源继续阅读或复盘，练下一句从 transfer 回 drill。跳过精修时允许 review 直接换题。空对话只能回阅读或结束。done 只读回看，继续练用新单元保存 origin_id，不复制掌握记录。
- 生成中、识别中、保存失败属于操作状态。通用操作记录 `{request_id, fingerprint, target_id, status, started_at, result_ref}`。恢复时返回已提交结果、保留可重试输入，不能把网络失败写成已完成。

## 2. API 约定

拟新增前缀 `/api/topics`。下表以 `U` 表示 `/api/topics/{unit_id}`，以 `E` 表示 `/api/expressions/{expression_id}`。所有写请求都带 `Idempotency-Key`，修改单元另带 `If-Match` 的 revision。创建时以客户端生成的请求 ID 在事务内唯一定位同一单元，可用带前缀的 UUID 直接派生单元 ID。

| 路由 | 核心输入 | 成功结果及副作用 |
|---|---|---|
| POST /api/topics/discover | query、mode、time_filter、timezone、level、exclude_ids? | 解析意图后按需检索，返回 resolved_mode、window、candidates、status。无可用来源返回空列表，不创建学习单元 |
| GET /api/topics/preferences 或 PATCH /api/topics/preferences | interests、muted_topics、default_level | 读取或明确保存本机偏好，返回偏好版本，支持清除 |
| POST /api/topics | kind、input 或 material_id 或 candidate_id、level、skill、goal、origin_id? | 201，创建 draft，返回 id、revision、stage |
| GET /api/topics | archived、q、cursor、limit | 按更新时间倒序的摘要和 next_cursor |
| GET U | 无 | 快照、revision、可用能力、待恢复操作。开聊时过滤隐藏目标 |
| PATCH U | resume、archived、focus_ids、skill、goal 中允许的项 | 更新快照；开聊后不能偷换目标 |
| POST U/prepare | source_version、level、simplify、length? | 为固定来源生成或复用阅读版本，返回 reading_version、正文、句子 ID、表达及来源。失败保留旧版 |
| PATCH U/reading | reading_version、feedback?、focus_ids? | 指向已有阅读版本，记录当篇体感 easy / right / hard，按版本校验表达引用。不会静默修改全局偏好 |
| POST /api/topics/link-preview | url | 2.2，返回可编辑正文和最终来源，不自动送入模型 |
| POST U/questions | after_turn_id，开场为 null | 创建对应的唯一教练问题，同一轮重取返回原问题 |
| POST U/drafts | multipart audio、purpose 为 chat 或 transfer | 写本地音频，返回 draft_id、audio_id、duration_ms |
| POST U/drafts/{id}/transcribe | language_mode | 返回 raw、uncertain_spans、识别状态。失败保留录音 |
| DELETE U/drafts/{id} | 草稿 ID | 丢弃未发送草稿，重录前只清理该草稿 |
| POST U/turns | question_id、draft_id 或 text、edited?、help_requested | 持久化用户答复，返回 turn_id、turn_revision、已答轮数 |
| PATCH U/turns/{id} | edited 或 excluded、reason | 留存原转写，增加轮版本，失效旧复盘与对应证据 |
| POST U/exposures | view、source_ids、question_id? | 展示原文、提示面板或示范时记录关联表达，服务器按内容映射，可跨步骤追溯 |
| POST U/hints | question_id、type、expression_ids? | 先记曝光再返回提示。仅在真实展示时触发，禁预取 |
| POST U/review | chat_version | 冻结对话，返回 0–3 张卡和可练的正确原句 |
| POST U/speech | source_id、variant、voice、rate | 从已存句子、例句或教练回复按需合成，返回 audio_id 和实际 voice |
| POST U/drills | source_id、variant、voice、rate | 返回 drill_id、material、ref_status。变体为 original / minimal / natural / confirmed_alt / example |
| POST /api/compare | 保留原音频表单，主题模式附 drill_id、unit_id、attempt_id | 返回现有 session，主题模式同时写入 session_ids，按 attempt_id 去重 |
| POST U/transfers | drill_id 或 card_id | 返回不同情境的问句和 transfer_id，不含答案 |
| POST U/transfers/{id}/answer | draft_id 或 text、edited? | 保存回答，反馈附证据、是否求助和后续建议 |
| POST U/finish | outcome 为 read / chat / practice，skip_reason? | 返回本次小结，标 done |
| POST U/settle | chat_version | 2.2，对已冻结或结束对话结算旧表达，返回证据与未判定项 |
| GET /api/expressions | q、state、cursor | 个人表达及证据摘要 |
| POST U/expressions | source_id、pattern_id?、intent 为 save 或 activate | 收藏原句或让可迁移模式进入重点队列，返回 expression_id |
| GET E / PATCH E | 查询或修改 state、next_due_at | 展开证据或暂停、恢复。掌握状态只由证据推导 |
| POST E/events/{id}/dismiss | reason | 标记误判并重算。误操作可用同一路由传 undo=true 撤销 |
| GET /api/topics/report/weekly | end_day、timezone | 2.3，返回统计窗口、样本数、证据链接和下一次建议 |
| DELETE U / DELETE U/audio / DELETE E | preview=true 预览影响，执行时带确认版本 | 分别清理单元、该单元原声或表达和关联事件 |

固定路径如 report/weekly 须先于参数路由注册。音频读取沿用受控音频服务或新增按 ID 查找的 GET U/audio/{id}，校验单元归属及文件存在。表达修改和删除按 updated_at 版本检查。

### 前后端共有枚举

- source.kind 取 topic、search、paste、material 或 link。search 是检索后选定的文章，link 是用户直接提供的网址。skill 依照 01 的七项目标依次取 describe、narrate、opinion、compare、hypothesize、stance、organize。level 默认为 B1+，试读可降到 B1 或升到 B2。goal 取 5–8 的整数，默认 6。
- expression_events.verdict 在 use 时取 independent、assisted、not_matched、uncertain 或 excluded。正式计数由 05 的跨日、跨场景规则再次筛选。活动队列从明确加入时开始，另存首次学习主题、首次激活日和规则版本于 source 事件 payload。
- stage=review 的生成结果可为空列表。确认扩写必须在 drills 输入附 confirmed=true。题目中止后拒绝迟到的教练发言。V2.1 的 activate 仅写入待复习标志，V2.2 才自动调度。

### 阅读发现与版本

discover 的 mode 为 auto / create / discover，time_filter 为 today_event / today_published / last_24h / last_7d / any。日期按传入 IANA 时区解释。用户只说今日热点时按今日发布或有今日进展筛选，卡片写实际依据。status 为 ready / choose_mode / empty / unavailable。候选失效要求重查，不准换成同名新材料。

```json
{
  "resolved_mode":"discover",
  "window":{"timezone":"Asia/Shanghai","filter":"any"},
  "status":"ready",
  "candidates":[{
    "candidate_id":"r1",
    "publisher":"METR",
    "url":"https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/",
    "published_on":"2025-07-10",
    "event_on":null,
    "title":"Measuring the Impact of Early-2025 AI on Experienced Open-Source Developer Productivity",
    "access":"full",
    "why_zh":"从实际开发任务讨论 AI 写代码是否省时间。"
  }]
}
```

- candidate_id 由服务签发并映射到候选缓存。access=snippet 或 unavailable 仅展示导读与来源入口，不生成完整适读版。source 保存 query、publisher、标题、URL、发布日期、事件日期、fetched_at 和内容版本。只知道发布日期时使用日期精度，不伪造精确时刻。
- 快照中的 reading 为当前版本，reading_history 按版本号保留历史。每版含 level、origin（original / authored / adapted）、sentences、chunks、focus_ids 及 feedback。适读句携带 evidence_ids 指向来源段落。收藏、曝光、练习、复盘记录 reading_version 和稳定句子 ID，不因改写覆盖旧原句。
- 生成与选版分开，命中已有版本优先复用。已开聊后修改阅读难度可回看，若要以新版重开对话则新建关联单元。新固定路由须注册在动态 ID 之前。偏好写入使用其独立版本校验。

### 联调示例

```http
POST /api/topics/u1/drills
Content-Type: application/json
Idempotency-Key: 49b6cfc1-2178-4539-84aa-bb0337f868ec
If-Match: "9"

{"source_id":"k1","variant":"minimal","voice":"en-US-AriaNeural","rate":1.0}
```

```json
{"unit_id":"u1","revision":10,"stage":"drill","drill_id":"d1","material":{"id":42,"title":"AI 编程与效率 · 1","transcript":"I spend too much time checking the code."},"ref_status":"pending"}
```

示例 material 只列必要字段，实际返回既有 Material 全量结构。无正文选中、来源卡失效、未确认扩写均不得合成。错误示例沿用 FastAPI detail 外壳，前端读取其结构化子字段。

```json
{"detail":{"code":"TTS_UNAVAILABLE","message":"已保存句子，示范音生成失败。","retryable":true,"request_id":"r1","unit_id":"u1","revision":9}}
```

400 无效输入，404 目标不存在，409 版本冲突或同键不同内容，413 上传过大，422 语音无效或前置条件不足，429 限流，502 模型输出不可用，503 服务未配置，504 等待超时。重试与否看 retryable。V1 字符串 detail 继续可用。

## 3. 一致性与清理

1. 在短事务内先按请求键查已完成结果，再检查 revision，再占用操作。业务版本在提交有效内容时递增。已完成重试返回同一实体及最新版本；进行中返回 202 和 request_id，客户端 GET U 读状态。不同键的同一自然目标也必须去重。
2. 模型、转码和文件写入在数据库事务外。返回时校验操作 ID、输入版本、目标仍存在，过期结果丢弃。前端同一单元串行写，进度更新合并；保存进度不应使同一输入的合法模型结果失效，提交时只合并所负责字段。
3. 单元内保存已完成操作的轻量指针。处理中断开时，重新进入先查结果。超时租约可接管，旧执行者失去提交资格。幂等保障本地结果唯一，外部请求超时后仍可能重复计费。
4. 新材料及 drill 映射同一事务提交。主题 compare 先校验 unit 与 material 绑定，再在同一连接写 session 及 attempt 映射。旧入口不接受无归属的写回。删除材料后解析快照需容忍空引用，显示“重新生成”。
5. 删除主题级联移除事件，重算关联表达。没有其他来源时，预览列出将移除的孤立条目。已独立建档的 V1 练习默认保留，明确显示清理入口。只清理原声时保留文本，标示“原声已清理”，不补造录音。删除表达时保留原对话，过滤悬空表达引用，避免下次自动恢复。
6. 文件先写唯一临时名，完成后原子改名。失败、删除或启动清理时，只处理可确认由本模块生成且已无引用的文件，跳过进行中的任务。保留缓存与材料的独立生命周期。
