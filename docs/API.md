# 接口说明

前缀都是 `/api/v1`，数据格式是 JSON。返回的字段用 `camelCase`，请求里 `camelCase` 和 `snake_case` 都接受。时间一律是 UTC，结尾带 `Z`。

做好的应用里，这些接口只在一个本机套接字上应答，没有端口。改代码时单独运行引擎，才用 `http://127.0.0.1:8000`。

有一条测试会核对这份说明：代码里的每个接口都必须在这里出现，否则测试不过。

## 区域和节点

| 接口 | 作用 |
|---|---|
| `GET /regions` | 全部区域，返回 `{"regions": [...]}` |
| `POST /regions` | 新建区域，同时建好起点节点。`{"name", "description"}` |
| `GET /regions/{region_id}` | 一个区域 |
| `PATCH /regions/{region_id}` | 改名或改描述 |
| `DELETE /regions/{region_id}` | 删除区域和它的全部内容 |
| `GET /regions/{region_id}/export` | 导出成 Markdown 文件：路径树、对话、知识、最近的报告 |
| `GET /regions/{region_id}/timeline` | 演化记录，按先后排好。每步 `{"seq", "kind", "at", "nodeId", "data", "inferred", "texts"}`，字段见下 |
| `POST /regions/{region_id}/relations/preview` | 寻找联系：在本机比对原话，不调模型，不写任何东西。字段见下 |
| `GET /regions/{region_id}/nodes` | 区域里的全部节点，带轮数 `rounds` 和知识数 `knowledgeCount` |
| `POST /regions/{region_id}/nodes` | 旧接口，必须带 `parent_id`。新代码用下面这个 |
| `POST /nodes/{parent_node_id}/children` | 从一句回答分叉。`{"title", "fork_message_id"}` |
| `POST /regions/{region_id}/roots` | 传 `{"title": "同级主题"}`，添加一个独立的同级起点 |
| `POST /regions/{region_id}/abstract` | 根据全部起点生成预览，返回 `{draftId, parent, reason, siblings}`。没有共同主题时前两项为 null。只有单起点时可以建议 1～2 个同级候选，`siblings` 只列标题；每个候选的问题同一次写好，采用后在节点的 `suggestedQuestion` 里 |
| `POST /regions/{region_id}/abstract/apply` | 传 `{"draftId": "..."}` 采用预览，返回新起点，不再调用模型。预览失效或起点变化返回 409 |
| `POST /nodes/{node_id}/confirm` | 用户确认待探索的节点仍与父主题相关。至少需要一轮完整问答。返回转实的节点 |
| `PATCH /nodes/{node_id}` | 改标题 |
| `PUT /nodes/{node_id}/placement` | 放到图谱的独立区，或者放回来。`{"placement": "independent"}` 或 `"main"`。只改放在哪，正在融合的来源也可以；没确认的、灵感胶囊返回 409 |
| `DELETE /nodes/{node_id}` | 删除节点和它下面的整棵子树。最后一个起点不能单独删 |

所有 `parentId` 为空的节点都是起点，区域的 `rootNodeId` 是默认入口。节点的 `abstractionReason` 保存共同主题的依据，`virtual` 表示待探索，`suggestedQuestion` 是输入框里的预设提问，抽象时由模型写好，最多 100 字。新建区域、分支、同级起点和灵感胶囊时，都可以带上 `id`（标准写法的小写 UUID），后台照着建；区域还可以带 `rootNodeId`。不带就由后台起。编号已经用过的返回 409（区域返回 400），格式不对的返回 422。抽象预览里的 `nodeIds` 是采用之后各节点的编号，先是上层，后面依次是建议的方向。

抽象生成的父子关系没有分叉回答，不继承对方对话。

节点的 `sources` 是连到它的线，每条 `{"sourceId", "kind", "through"}`。`kind` 是 `branch`（分支）、`lift`（抽象归拢）、`merge`（融合）或 `related`（只是有关）。`through` 是模型看得到来处的哪条回答为止，为空就是看不到。`parentId` 只表示归在谁名下。

节点的 `placement` 是 `main` 或 `independent`，只表示画在哪，它下面的分支跟着一起画过去。

节点的 `mergeId` 是它由哪次融合长出来的，`lockedBy` 是它正作为来源参与哪次融合。`lockedBy` 不为空时只能看：提问、分支、改名、删除和知识卡的改动都返回 409（改名和删除沿用旧约定，返回 400）。

### 融合和延伸

| 接口 | 作用 |
|---|---|
| `POST /regions/{region_id}/merges/preview` | 挑内容。`{"sourceIds": [A, B], "mode"}`。`local`（默认）在本机摘录，不花钱；`model` 请模型提炼，调用一次 |
| `POST /regions/{region_id}/merges/apply` | 生成新节点，**调用一次模型**。`{"id", "nodeId", "draftId", "selectedIds", "question"}` |
| `GET /regions/{region_id}/merges/{merge_id}` | 一次融合的摘要、出处和来源 |
| `POST /regions/{region_id}/merges/{merge_id}/dissolve` | 消解：放开两个来源，新节点留着。再调一次什么都不发生 |
| `POST /regions/{region_id}/extensions` | 延伸：从 `targetId` 的 `forkMessageId` 分出去，另连一条 `related` 线到 `sourceId`。`{"id", "sourceId", "targetId", "forkMessageId", "title"}`，返回新节点，不调模型 |

- 预览返回 `{draftId, options, sources}`。每个选项是 `{"id", "nodeId", "kind", "text", "quotes"}`，`kind` 是 `excerpt` 原话、`knowledge` 知识卡，或者模型提炼的 `question`、`conclusion`、`method`、`limit`、`open`。`quotes` 和寻找联系的原话字段一样。`sources` 写明两边各有几轮、读了几轮。
- 草稿只在内存里，一刻钟后过期，再用返回 409，`draft_expired`。`selectedIds` 两边都要有，否则返回 422。只把选中的文字和 `question` 发给模型。
- `id` 和 `nodeId` 由界面起。`id` 也是请求编号，见“会花钱的请求”。连接断开就停止；已经在保存的会存完。
- 两个来源要在同一个区域、已确认、各有至少一轮完整问答、没在回答、没在别的融合里，否则返回 409。打开之后来源又变了，也返回 409。
- 融合返回 `{"id", "resultId", "active", "question", "sources", "sections", "disputes"}`。`sections` 是摘要，`disputes` 是两边对不上的说法，每段带 `quotes`。来源删掉以后，它的 `title` 是 `null`，指向它的原话不再列。
- 正在融合的节点（来源和结果）不能删除，要先消解。

### 寻找联系

`POST /regions/{region_id}/relations/preview`，请求 `{"focusId", "mode": "local", "limit"}`。`focusId` 是出发的节点，不传就看整个区域。`limit` 最多 50，不传时单个节点给 3 条、整个区域给 20 条。节点不在这个区域返回 422，区域或节点不存在返回 404。连接断开就停止计算。

```json
{
  "revision": "2f0c…",
  "coverage": {"eligible": 4, "skipped": 1, "complete": true, "unconfirmed": 1, "unanswered": 0, "leftOutQuestions": 0, "connected": 1},
  "total": 1,
  "items": [{
    "id": "A:B", "fromId": "A", "toId": "B", "kind": "candidate", "method": "terms-v1", "rankScore": 0.083,
    "words": ["反复越过"], "reason": "两边都说到「反复越过」",
    "evidence": {
      "from": [{"nodeId": "A", "messageId": "a2", "seq": 2, "role": "assistant", "start": 5, "end": 9, "revision": "9b1e…", "quote": "步长太大会反复越过最低点。"}],
      "to": [{"nodeId": "B", "messageId": "b2", "seq": 2, "role": "assistant", "start": 14, "end": 18, "revision": "77ac…", "quote": "比例项太强就会超调，数值反复越过目标。"}]
    }
  }]
}
```

- `from` 和 `to` 一一对应，最多两处，来自不同的问答。`start`、`end` 是相同的说法在消息原文里占的位置，按字数算（表情符号算一个字），不含 `end`；`quote` 是它所在的整句。
- `rankScore` 只用来排先后，不是可信度。`total` 是一共找到几条，不受 `limit` 影响。
- `coverage`：`eligible` 有完整问答、参加了比较的节点数；`skipped` 没参加的，等于 `unconfirmed`（没确认）加 `unanswered`（没有完整问答）；`leftOutQuestions` 参加的节点里没得到完整回答的提问数；`connected` 本来就和出发的节点连着、没有再列的节点数。
- `revision` 随节点标题、是否确认和消息内容变化，拖动位置不影响。

## 灵感胶囊

| 接口 | 作用 |
|---|---|
| `GET /capsules` | 全部灵感胶囊，最近聊过的在前，带轮数 `rounds`。字段和节点一样 |
| `POST /capsules` | 新建一条。`{"title"}`。超过 20 条时，排在最后的连同对话一起删掉；正在回答的先不删 |
| `DELETE /capsules/{capsule_id}` | 删除一条和它的对话 |
| `POST /capsules/{capsule_id}/adopt` | 放进区域，变成一个独立的起点，编号和对话不变。`{"regionId", "x", "y"}`，`x`、`y` 是在图谱上的位置，可以不传。已经放进区域的返回 409 |

提问、停止、重试都用节点的接口，把胶囊的编号当节点编号。胶囊不能分支，也不能提取知识，放进区域之后才可以，否则返回 409。

## 演化记录

演化记录的 `kind` 有这几种：`start` 建立区域、`root` 添加同级、`capsule` 放进灵感胶囊、`branch` 分支、`merge` 融合、`dissolve` 消解、`extend` 延伸、`abstract` 抽象、`confirm` 确认关联、`rename` 节点改名、`delete` 删节点、`ask` 提问、`knowledge` 记知识、`forget` 删知识、`report` 生成报告、`move` 拖动、`tidy` 重新整理、`placement` 放到独立区或放回来、`rename_region` 区域改名。`data` 是重做这一步需要的内容，从头依次重做，就得到任何一刻的图谱。`inferred` 为真表示那时没有记录，是推算的。`texts` 是问题开头（最多 200 字）、知识或报告概览里现在还在的部分。连着拖动的几下合成一步。

`fork_message_id` 必须是父节点里一条完整的回答。不传时取父节点最后一条完整回答；父节点还没有回答，就建一个不继承内容的分支。

## 自动更新

| 接口 | 作用 |
|---|---|
| `GET /update` | 现在的版本，和更新到哪一步了。不联网 |
| `POST /update/check` | 去发布页看看有没有新版。只在 Mac 和 Windows 的应用里可用，别处返回 422 |
| `POST /update/download` | 开始在后台下载，马上返回。进度从 `GET /update` 看 |

三个接口都返回 `{"supported", "current", "stage", "latest", "notes", "progress", "message"}`。`stage` 是 `none`（没有新版）、`available`（有新版）、`downloading`（正在下载）、`ready`（已经下载并核对好）。下载没成功会回到 `available`，原因在 `message` 里。装上新版由外壳来做，不在接口里。

## 对话

| 接口 | 作用 |
|---|---|
| `GET /nodes/{node_id}/messages` | 这个节点自己的消息，按 `seq` 排序，不含祖先的 |
| `POST /nodes/{node_id}/messages` | 提问。`{"content", "request_id"}`，加 `?stream=v2` 使用下面的推送格式 |
| `GET /nodes/{node_id}/requests/{request_id}` | 按请求编号查结果，断线重连时用 |

推送格式：

```text
event: delta
data: {"text": "一段文字", "request_id": "..."}

event: done
data: {"message_id": "...", "request_id": "...", "context": {小票}}

event: error
data: {"code": "llm_interrupted", "message": "给人看的说明"}
```

- 回答完整存好之后才发 `done`。没收到 `done`，就当作未完成。
- `request_id` 由客户端生成。同一个编号再发一次：已经完成的直接返回 `done`，没完成的重新生成，都不会多出一条提问。
- 同一个节点正在生成时，再提问返回 409。
- 不加 `?stream=v2` 时使用最早的格式：纯文本数据，以 `[DONE]` 结束。

消息的 `status`：`completed` 完整，`generating` 正在生成，`interrupted` 中断。

小票 `context`：

```json
{"ownMessages": 4, "inheritedMessages": 2, "summarizedNodes": ["根"], "knowledgeIds": ["..."], "mergeIds": ["..."], "used": 1240, "limit": 16000, "shortened": []}
```

依次是：带上的本节点消息数、祖先消息数、用了摘要的节点标题、带上的知识卡、带上的融合摘要、估算用了多少、上限、较早内容没能全带上的节点标题。旧消息没有小票，值为 `null`；1.6 以前的小票没有后三项，`used` 和 `limit` 是 `null`，不代表零。

`POST /nodes/{node_id}/context/estimate` 在发送之前估一次，请求 `{"question"}`，返回 `{"used", "limit", "missing", "parts"}`。不调用模型，不写任何东西。`missing` 大于零表示一定要带的都放不下，还差这么多。`parts` 每项是 `{"kind", "tokens", "count", "nodeId", "title", "through", "seq", "ready"}`，`kind` 有：

| `kind` | 含义 |
|---|---|
| `question`、`opening` | 这个问题、融合摘要。一定带 |
| `own`、`source` | 本节点、来源路径的原文。`through` 和 `seq` 是看得到来处的哪条回答为止 |
| `knowledge` | 相关的知识卡 |
| `summary` | 较早 `count` 条的摘要。`ready` 为 `false` 时还没写好，发送时会多调用一次模型，`tokens` 是猜的 |
| `left_out` | 较早 `count` 条放不下，或者摘要也没放全 |

## 图谱位置

| 接口 | 作用 |
|---|---|
| `GET /regions/{region_id}/layout` | 手动摆过的位置。没摆过的不返回 |
| `PUT /regions/{region_id}/layout` | 保存位置。`{"positions": [{"node_id", "x", "y"}]}` |
| `DELETE /regions/{region_id}/layout` | 全部忘掉，交给程序重新排 |

## 分析

| 接口 | 作用 |
|---|---|
| `POST /nodes/{node_id}/follow-ups` | 对一条回答生成追问。`{"message_id"}` → `{"questions": [...]}` |
| `POST /nodes/{node_id}/knowledge` | 从一条回答提取知识，返回当前可见的全部知识卡 |
| `GET /nodes/{node_id}/knowledge` | 当前分支可见的知识卡。加 `?query=问题&limit=20` 按相关程度排序，`q` 等同于 `query`，`limit` 为 1 到 50 |
| `DELETE /nodes/{node_id}/knowledge/{card_id}` | 删除一张知识卡 |
| `POST /regions/{region_id}/analysis/bigbang` | 生成报告，推送 `progress`、`report`、`error`。区域里不满 3 轮会报 `conflict` |
| `GET /regions/{region_id}/analysis/bigbang` | 最近一份报告，没有就是 `null` |

检索结果多两个字段：`score` 只用来排序，不是概率；`matchedKeywords` 是命中的词。英文按词匹配，中文按相邻的两个字匹配，整句命中加分。

报告的 `content`：

| 字段 | 每一项的内容 |
|---|---|
| `overview` | 一段文字 |
| `path` | `step` |
| `patterns` | `title`、`evidence` |
| `themes` | `title`、`summary` |
| `relations` | `from`、`to`、`description` |
| `blind_spots` | `title`、`why` |
| `unresolved_questions` | `question` |
| `next_steps` | `question`、`why` |
| `stats` | 由程序计算：节点数、轮数、最深层数、挖得深的和浅尝辄止的节点、给模型看了多少条 |

除了 `overview` 和 `stats`，每一项都带 `source_ids`，是真实的消息 ID。返回值里另有 `sources`，说明每个来源在哪个节点、第几条。`newRounds` 是报告之后新增的轮数，`stale` 表示之后删除了节点、添加了同级起点或采用了抽象。

## 会花钱的请求

抽象预览、追问建议、提取知识、区域报告、融合提炼（`mode: "model"`）和生成融合节点，都先登记一笔，再去调用模型。请求里可以带上界面起的 `requestId`（标准写法的小写 UUID）；融合用它自己的 `id`。不带就由后台起。

| 接口 | 作用 |
|---|---|
| `GET /operations/{request_id}` | 这一次做到了哪一步。`{"requestId", "regionId", "action", "state", "resultId", "errorCode", "createdAt"}` |
| `POST /operations/{request_id}/cancel` | 停下，马上断开模型。返回它现在真正的状态：已经存好的停不掉，是 `committed` |

| `state` | 含义 | 同一个编号再来一次 |
|---|---|---|
| `running` | 正在做 | 409，`operation_running` |
| `committed` | 做成了，和结果是同一次提交写下的 | 把已有的结果还回来，不碰模型。预览过期了返回 409，`preview_expired` |
| `failed`、`cancelled` | 明确没做成，什么都没留下 | 重新做 |
| `unknown` | 做到一半程序退出了，不知道模型有没有收费 | 409，`outcome_unknown`。要再来，换一个编号 |

同一个编号换了内容，返回 409，`request_reused`。登记里只有编号、种类、状态和内容的指纹，没有发出去的文字。删除区域时一起删，超过 30 天的启动时清掉。提问不走这里，它用消息自己的 `request_id`。

## 设置

| 接口 | 作用 |
|---|---|
| `GET /settings/model` | 当前的模型设置。只说哪些地址已有密钥（`keyOrigins`），不返回密钥 |
| `PUT /settings/model` | 保存。`{"provider", "model", "base_url", "api_key"}`，`provider` 是 `fake` 或 `openai` |
| `POST /settings/model/test` | 用这份设置真的发一句话试试，不保存 |
| `GET /settings/storage` | 对话存在哪个文件 |

另有 `GET /health`，不带前缀，用来确认程序在运行。

## 出错时

| 状态码 | 含义 |
|---|---|
| 400 | 旧接口（区域和节点的增删改）的各种错误 |
| 404 | 不存在，可能已被删除 |
| 409 | 现在不能做，例如正在生成、回答还没完成。需要程序分辨的带 `code`：`{"code", "message"}` |
| 422 | 内容不对，例如太长、引用了别处的消息 |
| 502 | 模型服务出错 |

推送流已经开始之后出错，用 `error` 事件说明，`code` 有：

| `code` | 含义 |
|---|---|
| `llm_not_configured`、`llm_auth_failed`、`llm_no_balance`、`llm_model_not_found` | 要到设置里检查 |
| `llm_rate_limited`、`llm_timeout`、`llm_unreachable`、`llm_interrupted`、`llm_failed` | 过一会儿再试 |
| `llm_bad_request` | 模型拒绝了这次请求 |
| `context_budget_exceeded` | 这条消息自己就超过了上限 |
| `conflict`、`invalid_report`、`persistence_failed` | 状态冲突、报告没通过校验、保存失败 |
| `generation_failed`、`analysis_failed` | 其他错误 |

## V1 数据怎么对应过来

唯一结构依据为 [KieranFinn/DeepMind_Query commit 56aa7c0 的 backend/db.py](https://github.com/KieranFinn/DeepMind_Query/blob/56aa7c0/backend/db.py)。`backend/scripts/v1_schema.sql` 保存其原始建表/索引 DDL，生成器和独立回归均执行该文件；不再从新库结构反向添加旧字段。

真实 V1 的 `regions` 没有 `root_node_id`，`nodes` 没有 `depth`，并且包含 `edges/knowledge_points/llm_cache`。映射如下：

| V1 | 现在 | 规则 |
|---|---|---|
| regions.id/name/description/color/tags/created_at/last_active_at | regions 同名字段 | 原值保留 |
| — | regions.root_node_id | 优先使用旧扩展中合法且已声明的根；真实 V1 选择本区 `parent_id IS NULL` 节点中按 `created_at,id` 排序的第一个。无根、跨区根或关系环拒绝 |
| nodes.id/region_id/parent_id/title/created_at/last_active_at | nodes 同名字段 | 原值保留；父节点必须存在且同区 |
| — | nodes.depth | 从父链推导，根为 0，每下降一层加 1；若扩展源已有 depth，则必须与推导值一致 |
| — | nodes.fork_message_id | `null`，不猜测旧锚点 |
| — | nodes.legacy_unanchored | 旧子节点为 `true`，根为 `false` |
| edges.id/source/target/region_id | edges 同名字段 | 原样保留；两端节点必须存在且与边同区。不伪造额外边，运行图谱仍由 `parent_id` 推导 |
| messages.id/node_id/role/content/created_at | messages 同名字段 | 原值保留，节点必须存在 |
| — | messages.seq | 每节点按 `created_at,id` 从 1 回填，校验目标 `(node_id,seq)` 唯一 |
| — | messages.status/request_id | `completed` / `null` |
| knowledge_points 全字段 | knowledge_points 同名字段 | 原样保留，区域及可选 `source_node_id` 关系必须有效。因 V1 没有来源消息 ID，不伪造转换成 `knowledge_cards`，也不进入依赖消息锚点的新知识卡检索 |
| llm_cache 全字段 | llm_cache 同名字段 | 原样保留以供完整迁移/审计；现在的程序不读旧缓存 |
| node_summaries（可选后期扩展，非真实 V1 表） | node_summaries | 若存在则保留；`through_seq=min(message_count,节点最大 seq)` |

## 一致性、冲突报告与回滚

- 源库通过 `mode=ro` 和 `PRAGMA query_only=ON` 打开，迁移前后比较 SHA-256。必要表/列、重复 ID、孤儿、跨区域引用、边端点、知识来源和节点环均在创建目标前校验。
- 目标写入使用单事务。写入前逐 ID 比较**全部映射字段**，写入后 flush 并再次校验字段、消息序号唯一性和目标关系；不是只比较行数。
- 相同 ID、相同映射内容的重复迁移不插入；成功报告含 `content_consistent: true`、`relations_valid: true`、`verified_fields`、`inserted_counts` 和源/目标各表行数。
- 相同 ID 不同内容、派生字段不一致或消息序号冲突会列出所有发现的差异，目标数据事务不提交。CLI 以退出码 2 输出 JSON 冲突报告：

```json
{
  "status": "conflict",
  "source": "/tmp/v1.db",
  "target": "/tmp/hybrid.db",
  "conflict_count": 1,
  "conflicts": [
    {
      "table": "messages",
      "id": "m2-v1",
      "field": "content",
      "source_value": "旧回答一",
      "target_value": "不同内容"
    }
  ]
}
```

- 其他迁移错误退出码为 1，成功为 0。写入中途异常会回滚全部新增/修改；新目标在写入失败后可能保留空表结构。源关系校验失败发生在目标创建之前。
- 导入前先备份现有数据：应用菜单「文件」→「备份对话」。
