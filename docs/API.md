# 接口说明

前缀都是 `/api/v1`，数据格式是 JSON。返回的字段用 `camelCase`，请求里 `camelCase` 和 `snake_case` 都接受。时间一律是 UTC，结尾带 `Z`。

做好的应用里，这些接口只在一个本机套接字上应答，没有端口。改代码时单独运行引擎，才用 `http://127.0.0.1:8000`。

Mac 外壳连不上本机引擎或尚未收到应答头就断开时，返回 503 和 `detail.code = "engine_unreachable"`。这不代表写入一定失败。已登记的模型任务按原请求编号查询状态。引擎主动返回的普通 503 不触发这个流程。

有一条测试会核对这份说明：代码里的每个接口都必须在这里出现，否则测试不过。

Mac 主窗口专用的 `GET /_inline/font-families` 由原生外壳直接处理，仅在打开字体设置时读取。它返回含 `name` 和 `title` 的字体族数组，省略路径和字体内容。请求须携带本窗口的 `X-MindNova-Client`，缺失或不匹配返回 403，其他方法返回 405。网页端没有该接口，仍可添加用户自行选择的字体文件。

## 区域和节点

| 接口 | 作用 |
|---|---|
| `GET /regions` | 全部区域，返回 `{"regions": [...]}` |
| `POST /regions` | 新建区域，同时建好起点节点。`{"name", "description"}` |
| `GET /regions/{region_id}` | 一个区域 |
| `PATCH /regions/{region_id}` | 改名或改描述 |
| `DELETE /regions/{region_id}` | 普通删除仍返回 `{"status":"ok"}`。存储管理传 `?expectedRevision=…`，持有写锁复核该区内容版本与运行任务。变化或忙碌返回 409，版本格式错误返回 422。成功额外返回删除范围 `nodeIds` 供界面清理草稿 |
| `GET /regions/{region_id}/export` | 导出成 Markdown 文件：路径树、对话、旧版卡片存档、最近的报告 |
| `GET /regions/{region_id}/timeline` | 演化记录，按先后排好。每步 `{"seq", "kind", "at", "nodeId", "data", "inferred", "texts"}`，字段见下 |
| `POST /regions/{region_id}/relations/preview` | 查找候选或手动比对两端原话，默认按共同词项在本机查找。见下文“寻找联系” |
| `GET /regions/{region_id}/nodes` | 区域里的全部节点，带轮数 `rounds`。仅本机管理端的研究节点附带独立条数 `researchCount`，不含研究正文 |
| `POST /regions/{region_id}/nodes` | 旧接口，必须带 `parent_id`。新代码用下面这个 |
| `POST /nodes/{parent_node_id}/children` | 从一句回答分叉。`{title, forkMessageId, selection?}`。选区与回答不符时仅按回答分叉，不采用未核对的文字 |
| `POST /regions/{region_id}/roots` | 传 `{"title": "同级主题"}`，可带新编号 `id`。应答丢失时，界面通过节点清单核对区域、编号、标题和起点归属，不重发创建 |
| `POST /regions/{region_id}/abstract` | 根据全部起点生成预览，可传 `{requestId, modelVersion, expectedRoots}`。返回 `{draftId, parent, reason, nodeIds, siblings, siblingQuestions}`。没有共同主题时 `draftId`、`parent` 为 null，三个列表均为空 |
| `POST /regions/{region_id}/abstract/apply` | 传 `{"draftId": "..."}` 采用预览，返回新起点。主题、问题、归属均由服务端从原预览读取，不再调用模型 |
| `POST /nodes/{node_id}/confirm` | 用户确认待探索的节点仍与父主题相关。至少需要一轮完整问答。返回转实的节点 |
| `PATCH /nodes/{node_id}` | 改标题 |
| `PUT /nodes/{node_id}/space` | 将一次拖动或撤销作为一个事务提交。传 `{regionId, adoption, before, after, expectedEntry?, restoreEntry?}`。前后状态均为 `{parent, placement, point}`。校验原位置、区域、收纳凭据与层级，无权改动原文来源。返回 `rootNodeId` |
| `PUT /nodes/{node_id}/placement` | 放到图谱的自由区，或者放回来。`{"placement": "independent"}` 或 `"main"`。可传 `regionId` 核对所属区域。融合来源也可以移动。未确认的方向与灵感胶囊返回 409 |
| `DELETE /nodes/{node_id}` | 删除节点和它下面的整棵子树。最后一个起点不能单独删 |

所有 `parentId` 为空的节点都是起点，区域的 `rootNodeId` 是默认入口。节点的 `abstractionReason` 保存共同主题的依据，`virtual` 表示待探索，`suggestedQuestion` 是输入框里的预设提问，抽象时由模型写好，最多 100 字。新建区域、分支、同级起点和灵感胶囊时，都可以带上 `id`（标准写法的小写 UUID），后台照着建；区域还可以带 `rootNodeId`。不带就由后台起。编号已经用过的返回 409（区域返回 400），格式不对的返回 422。抽象预览里的 `nodeIds` 是采用之后各节点的编号，先是上层，后面依次是建议的方向。

抽象时，界面用 `expectedRoots` 传入用户看到的全部起点。每项为 `{"id": "...", "title": "梯度下降", "rounds": 2}`，其中 `rounds` 为已完成回答数，可省略。顺序不限，编号不可重复。服务端发现增删、改名或轮数不符时，在调用模型前返回 409 `roots_changed`。旧客户端省略整个列表时，使用服务端当前的起点。

单起点可以推荐 1～2 个待探索的同级候选。`siblings[i]` 是标题，`siblingQuestions[i]` 是同次生成的预设提问，对应 `nodeIds[i+1]`。采用后问题保存在该节点的 `suggestedQuestion`。多起点的两个候选列表均为空。抽象生成的父子关系没有分叉回答，不继承对方对话。

返回预览、按请求编号取回预览、采用时均复查输入。起点正在回答、起点问答变化或树结构变化返回 409 `roots_changed`。拖动坐标和在已有下级分支中聊天不影响预览。只要有一个节点因融合被冻结，预览和采用都会返回 409 并提示先消解，因为采用会改变所有后代的深度。预览过期返回 409 `preview_expired`。已经完成的模型调用不会因预览失效而自动重发。

节点的 `sources` 是连到它的线，每条 `{"sourceId", "kind", "through"}`。`kind` 是 `branch`（分支）、`lift`（抽象归拢）、`merge`（融合）或 `related`（只是有关）。`through` 是模型看得到来处的哪条回答为止，为空就是看不到。`parentId` 只表示归在谁名下。

节点的 `placement` 是 `main` 或 `independent`，只表示画在哪，它下面的分支跟着一起画过去。

一次挪动两个来源时，`PUT /nodes/{node_id}/placement` 可带 `companionId` 指定同一区域的另一节点。只有拖回单个节点到 `main` 时可以带 `at` 指定有限数值坐标 `{x, y}`。先核对所有目标，再把摆放、坐标和对应演化步骤一起提交。失败后整次操作都不生效。成功时返回路径中这一个节点。

节点的 `mergeId` 是它由哪次融合长出来的，`lockedBy` 是它正作为来源参与哪次融合。`lockedBy` 不为空时只能看：提问、分支、改名和删除都返回 409（改名和删除沿用旧约定，返回 400）。

### 融合和延伸

| 接口 | 作用 |
|---|---|
| `POST /regions/{region_id}/merges/preview` | 挑内容。`{"sourceIds": [A, B], "mode"}`。`local`（默认）在本机摘录，不花钱；`model` 请模型提炼，调用一次 |
| `POST /regions/{region_id}/merges/apply` | 生成新节点，**调用一次模型**。`{"id", "nodeId", "draftId", "selectedIds", "question"}` |
| `GET /regions/{region_id}/merges/{merge_id}` | 一次融合的摘要、出处和来源 |
| `POST /regions/{region_id}/merges/{merge_id}/dissolve` | 消解：放开两个来源，新节点留着。再调一次什么都不发生 |
| `POST /regions/{region_id}/extensions` | 延伸：从 `targetId` 的 `forkMessageId` 分出去，另连一条 `related` 线到 `sourceId`。`{"id", "sourceId", "targetId", "forkMessageId", "title"}`，返回新节点，不调模型 |

- 预览返回 `{draftId, options, sources}`。每个选项是 `{"id", "nodeId", "kind", "text", "quotes"}`，`kind` 是 `excerpt` 原话，或者模型提炼的 `question`、`conclusion`、`method`、`limit`、`open`。`quotes` 和寻找联系的原话字段一样。`sources` 写明两边各有几轮、读了几轮。
- 草稿只在内存里，一刻钟后过期，再用返回 409，`draft_expired`。`selectedIds` 两边都要有，否则返回 422。只把选中的文字和 `question` 发给模型。
- `id` 和 `nodeId` 由界面起。`id` 也是请求编号，见“会花钱的请求”。连接断开就停止；已经在保存的会存完。
- 两个来源要在同一个区域、已确认、各有至少一轮完整问答、没在回答、没在别的融合里，否则返回 409。打开之后来源又变了，也返回 409。
- 融合返回 `{"id", "resultId", "active", "question", "sources", "sections", "disputes"}`。`sections` 是摘要，`disputes` 是两边对不上的说法，每段带 `quotes`。来源删掉以后，它的 `title` 是 `null`，指向它的原话不再列。
- 正在融合的节点（来源和结果）不能删除，要先消解。

### 寻找联系

`POST /regions/{region_id}/relations/preview` 默认接收 `{}`，查整个区域。`mode` 默认 `local`，按共同词项查找，支持 `scoreVersion: "terms-v1"`。也可显式选择 `semantic`。预览不写入正式联系，断开连接会停止查找。

- 从某个节点出发传 `focusId`。`limit` 取 1 至 50，默认给单个节点 3 条、整个区域 20 条。`offset` 取 0 至 100000，默认 0。跨区域返回 422，找不到区域或起始节点返回 404。
- 同时传 `focusId`、`otherId` 可手动比较两个不同的正式节点，已有分支也能比较。每端都要有完整问答。默认先对照共同词项，没有命中就选两端最近一轮完整问答里的提问。
- 指定 `fromMessageId` 或 `toMessageId` 时按人选的消息比对，未指定的一端取最近一轮的提问。手选返回一条 `method: "manual"`、`rankScore: 0` 的候选。越界消息、未完成问答及离线占位回答返回 422。
- 对应的 `fromSpan`、`toSpan` 可进一步指定原文范围，每个片段均传 `{start, end, revision}` 和所属一端的消息编号。引用范围为 `[start, end)`，从 0 开始按 Unicode 码点计，限 1 至 400 字，不能全是空白。不传范围则手选默认取消息开头至多 400 字。消息的 `revision` 必须与当前正文匹配，过期返回 409 和 `evidence_changed`，非法位置返回 422。手选片段在模型判断、保存和重读时都维持所选范围。

```json
{
  "draftId": "…",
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

- 词项查找的 `from` 和 `to` 一一对应，最多两处，来自不同的问答。`start`、`end` 标出匹配内容在消息原文里的范围，按 Unicode 码点从 0 计数，不含 `end`。`quote` 是它所在的整句。每段原话的 `revision` 对应完整消息。
- `rankScore` 只用来排先后，不是可信度。`total` 是一共找到几条，不受 `limit` 影响。
- `coverage`：`eligible` 有完整问答、参加了比较的节点数；`skipped` 没参加的，等于 `unconfirmed`（没确认）加 `unanswered`（没有完整问答）；`leftOutQuestions` 参加的节点里没得到完整回答的提问数；`connected` 本来就和出发的节点连着、没有再列的节点数。
- `revision` 随节点标题、是否确认和消息内容变化，拖动位置不影响。

### 保留、修改和忽略联系

写操作要带小写 UUID `requestId`。同一次请求重发可查回结果，不能把同一编号用于其他内容。预览的 `draftId` 只在内存中保留，最多 15 分钟。用候选的 `id` 作 `proposalId`，服务端从草稿和原消息核对双方及出处。

| 接口 | 作用 |
|---|---|
| `GET /regions/{region_id}/relations` | 返回已保留联系数组，可按 `nodeId`、`kind`、`status` 组合筛选 |
| `POST /regions/{region_id}/relations` | 保留。传 `{draftId, proposalId, fromId, toId, kind, reason, requestId}` 和该类型要求的条件，返回保存的联系 |
| `PATCH /regions/{region_id}/relations/{relation_id}` | 修改。传 `{expectedVersion, fromId, toId, kind, reason, requestId}` 及条件。两端只能互换。更换原话时另传一整对 `draftId`、`proposalId`，否则复验现有原话。返回修改后的联系 |
| `DELETE /regions/{region_id}/relations/{relation_id}` | 撤下。查询参数必填 `expectedVersion` 和 `requestId`。返回 `{"status":"ok"}`，保留节点、分支和对话 |
| `POST /regions/{region_id}/relations/dismissals` | 忽略当前这组原话。传 `{draftId, proposalId, requestId}`，返回 `{dismissalId}` |
| `GET /regions/{region_id}/relations/dismissals` | 列出仍有效的忽略记录，每条含 `{id, fromId, toId, createdAt, evidence}` |
| `DELETE /regions/{region_id}/relations/dismissals/{dismissal_id}` | 恢复这条线索。查询参数必填 `requestId`，返回 `{"status":"ok"}`。忽略和恢复均不写入演化记录 |

- 返回的联系含 `{id, regionId, fromId, toId, kind, reason, fromCondition, toCondition, mechanism, method, version, status, createdAt, evidence}`。`evidence` 沿用预览的双端格式。`version` 从 1 开始，编辑或状态变化时递增。保存及撤下分别记录 `relation_save`、`relation_remove`。
- `reason` 必填，最多 500 字。方向从 `fromId` 指向 `toId`。包含 `hierarchy` 从上位到下位、组成 `component` 从整体到构件、前置 `prerequisite` 从先修到后续，三种分别查环。应用 `application` 从方法到场景。因果 `causal` 从原因到结果，另填 `fromCondition` 和 `mechanism`。
- 相似 `similar`、互补 `complement`、矛盾 `contradiction`、类比 `analogy` 无向，返回时按节点编号排序，条件和证据随两端一起交换。矛盾必填 `fromCondition`、`toCondition`，类比必填 `mechanism`。两端条件各最多 240 字，机制最多 500 字。
- 联系正常时为 `active`。同组原话同时判为互补和矛盾时，两条转为 `review`，等待复核。列表读取时也会复验原文，已变化的原话不返回，相关联系转为 `review`。
- 编号不存在返回 404，类型字段缺失、候选与端点不符返回 422。409 包括 `draft_expired`、`draft_changed`、`evidence_changed`、`relation_changed`、`duplicate_relation` 和 `relation_cycle`。遇到环时错误消息列出冲突路径。

### 静态图示

静态图示只用于研究区域内已确认的节点。预览和生成必须等当前回答结束、节点解锁。打开已保存的图示或导出时不会重新调用模型。

| 接口 | 作用 |
|---|---|
| `POST /nodes/{node_id}/diagrams/preview` | 在本机找至多 3 个候选和确认范围，不调用模型 |
| `POST /nodes/{node_id}/diagrams` | 确认生成。传 `{draftId, candidateId, type, mode, requestId}`，返回保存的图示，同时写入一步 `diagram` |
| `GET /nodes/{node_id}/diagrams` | 返回已保存的图示数组，最近的在前 |
| `GET /nodes/{node_id}/diagrams/{diagram_id}` | 读取指定图示并复验出处，可用于回放 |
| `GET /diagrams/{diagram_id}/export` | 下载独立的 UTF-8 HTML 文件，内含静态 SVG 和文字版，或对照表。无脚本和外部资源，支持离线打开及打印 |

- 预览请求可传 `{}` 自动查找，或从 `{messageIds: [...]}`、`{selection: {messageId, text}}`、`{diagramId}` 三种范围中任选一种。只用当前节点的完整问答，最多 8 条消息，每条取开头至多 4800 字，合计最多 12000 字。选中文字必须是原文中的连续片段，最多 4800 字。传已保存的编号只会重用当时确认的范围。
- 预览返回 `{draftId, items, model}`。材料不足时 `items` 为空。候选含 `{id, title, type, description, messageIds, sources}`，每段 `sources` 含 `{messageId, seq, role, text, truncated}`。`truncated` 为真时只取了长消息开头，确认前应展示实际范围。`model` 含 `{name, model, remote, available, maxCalls}`。
- 生成时用候选的 `id` 作 `candidateId`，可改选流程 `flow`、层级 `hierarchy`、对照 `comparison` 或关系 `relation`。`mode` 必填，`local` 仅用本地规则，`model` 只按已确认的原文发起一次调用。`requestId` 必填小写 UUID。重复提交相同的成功请求取回同一张图示。停止可用 `POST /operations/{request_id}/cancel`，已写入的结果仍然保留。
- 图示返回 `{id, nodeId, createdAt, spec, layout, sources}`。`spec` 版本为 1，含 `{version, type, title, items, edges}`。每项含 `{id, label, refs}`，每条边含 `{from, to, label}`。共 2 至 12 项、至多 20 条边。流程不能有环，层级必须是一棵树。对照用 2 至 5 个互异的 `columns`，首列取 `label`，其余由 `cells` 补齐，`edges` 为空。`layout` 含 `{width, height, boxes, wires}`，对照表为 `null`。
- `refs` 用 `m1` 等局部编号对应 `sources` 里的 `key`。出处还含 `{available, messageId, seq, role, start, end}`。原文失效时 `available` 为假，消息和位置字段均为 `null`，不能继续跳转。删除所属节点也会清除图示。
- 节点或图示不存在返回 404。混用范围、出处错误、图种无效或本地资料过多返回 422。草稿过期、原文或模型配置变化、回答进行中返回 409，需重新预览。模型返回非法图示时返回 502 和 `invalid_answer`，原有图示不变。

## 图谱视图与主题分组

探索路径沿用原有的节点来源和布局接口。下表中的 `view` 可取 `hierarchy`（知识层级）或 `network`（关系网）。保存时用当前 `version` 作为 `expectedVersion`，并提供新 UUID `requestId`。同一次保存重试使用原编号。状态已变化会返回 409，需重新读取。

| 接口 | 作用 |
|---|---|
| `GET /regions/{region_id}/views/{view}` | 返回 `{view, version, template, primary, pinned, groups, roots, positions}`。没有保存过时版本为 0 |
| `PUT /regions/{region_id}/views/{view}` | 每次只提交一项。用 `positions` 局部更新正式节点的坐标，或用 `groups` 替换整套主题组。提交 `template` 返回 422 |
| `DELETE /regions/{region_id}/views/{view}` | 用查询参数传入版本和请求编号，仅清空当前视图的手动位置 |
| `POST /regions/{region_id}/views/hierarchy/preview` | 选填 `nodeIds`、`pinnedParents`、`rootThreshold`（默认 0.65）、`useVectors`（默认关闭）。返回 `draftId`、`revision`、版本、根、主边、次边、固定项及降级提示 |
| `POST /regions/{region_id}/views/hierarchy/apply` | 用 `draftId` 复核当前版本、节点、原文和包含边，只改变所选子节点的展示父表 |
| `POST /regions/{region_id}/groups/preview` | 提交 `threshold`（0 到 1），可指定 `nodeIds`、`method`（默认 `terms`，可选本机向量 `semantic`）、`depth`（1 至 8，默认 3）。返回 `draftId`、版本、候选、完整子树 `trees`、原文、未知距离对数及可用的命名模型 |
| `POST /regions/{region_id}/groups/name` | 单独确认一次模型调用。传 `{draftId, proposalIds, modelProfileId, expectedVersion, requestId, maxCalls: 1}`，这里的版本取自预览的 `model.version`。返回新草稿，未通过原文核对的建议会有提示 |
| `POST /regions/{region_id}/groups/apply` | 传 `{draftId, names, expectedVersion, requestId}`，`names` 按候选编号指定最终组名，版本取自视图。只保存选中的组，不调用模型 |

- 位置格式为 `{nodeId, x, y}`。Mac 1.20 的关系网查询保留兼容字段 `template`，值固定为 `all`。历史操作可以原样回放。整理和拖动不会改变思维脉络。
- 只从已保留、证据仍然有效的包含关系中选父。省略 `pinnedParents` 时沿用现有固定项，传空对象可清空所选范围的固定项，值为 `null` 表示固定成根。有环的固定关系返回 409 和冲突路径。
- 手动组的写入格式为 `{id, name, members}`。编号为独立 UUID，名字 1 至 40 字，至少两名成员，可引用下级组。一个成员只归一组，分类子树整个参与分组。出处随成员脱离而清理。主题组不授予对话的读写权限。
- 命名和采用均可附加 `members`。以候选编号为键，值为希望保留的上层主题编号数组。默认保留该候选的所有成员，不能加人、拆开下级、重复勾选或让两个组部分重合。每组至少两个上层主题。模型命名按收窄后的范围提供原文，只保留能逐条核实引文与理由的完整子树。若少于两个上层主题，不建议名称，保留手动编辑。候选的 `excluded` 列出本轮或此前因缺乏依据被移出的上层主题。要扩大已确认的材料范围，需要重新预览。
- 自动分组一次至多 160 个正式节点。只有另行请求命名时才向指定模型提供预览里选中的提问摘录和局部编号，每次至多 6 组、18 个节点、30 处归组理由。可全程在本机手动命名。

## 灵感胶囊

| 接口 | 作用 |
|---|---|
| `GET /capsules` | 全部灵感胶囊，最近聊过或取回的在前，带轮数 `rounds`。字段和节点一样 |
| `POST /capsules` | 用 `{title}` 创建。最近 20 条是侧栏展示范围，创建不会淘汰旧对话 |
| `POST /capsules/search` | 传 `{query}`，1 至 120 字，拒绝纯空白及空字符。按字面搜索当前胶囊的标题和对话，返回 `{id, excerpt}` 列表。只有标题命中时短摘可为空 |
| `POST /capsules/{capsule_id}/recall` | 无请求体。仅更新现有胶囊的活跃时间，返回原节点和 `rounds`。不能取回已收纳到区域的节点 |
| `DELETE /capsules/{capsule_id}` | 删除一条和它的对话 |
| `POST /capsules/{capsule_id}/adopt` | 放进区域，变成一个独立的起点，编号和对话不变。`{"regionId", "x", "y"}`，`x`、`y` 是在图谱上的位置，可以不传。引用过区域资料时需另传 `confirmReferences: true`。成功时返回节点及收纳时的实际对话轮数 `rounds` 和撤回凭证 `adoptionVersion`。已放进区域的返回 409 |
| `POST /nodes/{node_id}/return-to-capsules` | 用 `{expectedVersion, requestId, allowContinued?}` 撤回真实收纳，版本取节点的 `adoptionVersion`。完整保留对话。回执含已完成的轮数和是否引用过资料。`allowContinued` 默认关闭，开启后仍需复核原始对话及独立续聊范围。存在分支、依赖或区域只剩这一起点等情况返回 409 |

提问、停止、重试都使用节点接口，胶囊编号即节点编号。放进区域后才可以分支。

Mac 1.19.2 已停用旧版胶囊参考预览和知识卡读写接口，原路径返回 404。创建胶囊、估算上下文和发送问题时传入旧的 `referenceDraftId` 或 `selectedIds` 会返回 422，不会丢弃选择后继续调用模型。旧胶囊收纳仍核对已有引用。

## 演化记录

新增的 `kind` 包括 `relation_save` 保留或修订联系、`relation_remove` 撤下联系、`view_tree` 分类树或网状模板、`group` 分组、`view_move` 和 `view_tidy` 移动与整理、`capsule_return` 撤回、`diagram` 保存图示。回放使用当时的快照，不会重新请模型判断。

原有步骤包括 `start` 建立区域、`root` 添加新思路、`capsule` 放进灵感胶囊、`branch` 分支、`merge` 融合、`dissolve` 消解、`extend` 延伸、`abstract` 抽象、`confirm` 确认关联、`rename` 节点改名、`delete` 删节点、`ask` 提问、旧版 `knowledge` 和 `forget` 记录、`report` 生成报告、`move` 拖动、`tidy` 重新整理、`placement` 移入自由区或放回来、`reparent` 改变归属、`rename_region` 区域改名。`data` 是重做这一步需要的内容，从头依次重做，就得到任何一刻的图谱。`inferred` 为真表示那时没有记录，是推算的。`texts` 是问题开头（最多 200 字）、知识或报告概览里现在还在的部分。连着拖动的几下合成一步。

`fork_message_id` 必须是父节点里一条完整的回答。不传时取父节点最后一条完整回答；父节点还没有回答，就建一个不继承内容的分支。

### 1.14 本机学习记录

| 接口 | 作用 |
|---|---|
| `GET /nodes/{node_id}/study` | 返回区域、接收方、配置版本、是否有本分支记录和两个独立开关 `chat`、`suggestCards` |
| `PUT /nodes/{node_id}/study` | 携带 `regionId` 及要变更的开关。开启聊天参考须同时确认 `modelVersion`。关闭摘录时取消本区本机任务与未确认候选 |
| `GET /regions/{region_id}/study/{seq}` | 回放详情，依现有区域、来源、收纳批次与版本核验。仅在选中相应步骤时读取。正文撤回后不响应原内容 |

时间线新增 `sent`、`study`、`reparent`。第一次发送时保留原始动作上界，同号请求沿用。对话预估和发送可以带 `practiceFocus`、`skipStudy` 和 `omitStudy`。本次排除仅作减法，不能借此获得其它节点的材料。预估的 `study` 项有实际候选摘要 `studyDetails` 和编号，成功后的回执按实际引用保存 `studySeqs`、`studyPolicy`、`studyCutoff`。知识编号对应 `knowledgeVersions`。旧回执允许缺省以上字段。历史副本与离线跟学不写回本机活动。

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
| `GET /nodes/{node_id}/messages` | 这个节点自己的消息，按 `seq` 排序，不含祖先的。每条带正文版本 `revision`，可与引用的版本核对。可传 `regionId` 校验所属区域 |
| `POST /search/messages` | 查本机已保存的问答，传 `{query, nodeId, regionId?, offset?, limit?}`，返回 `{items, more}`。明确指定 `nodeId: null` 才会搜索全部对话 |
| `GET /nodes/{node_id}/messages/{message_id}/context` | 按完整回答的发送记录和当前可见范围核对依据，返回 `entries`（来源、原文短摘及截短标记）与 `unavailable` 数量。不重新选材。找不到完整回答返回 404，旧记录不可核验返回 409 |
| `POST /nodes/{node_id}/messages` | 提问。传 `{content, requestId}`，可带 `figures` 和 `figure`，加 `?stream=v2` 使用下面的推送格式 |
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

- 回答完整存好之后才发 `done`。没收到 `done` 时，先在原节点按 `requestId` 只读核对提问和回答。只有提问原文一致且回答已完成，才可认定成功。读取失败时先重试读取。不要自动补发提问。
- 交互图示在本机逐块核验。v2 的 `delta` 或 `done` 可含 `readyFigures`，例如 `[0,2]` 表示本帧新增许可的两个槽位。它们只对同一请求的当前回答有效。预览不能写版本，也不能作为追问目标。围栏末行没有换行时，由 `done` 确认。没有许可的槽位等正式列表返回后再显示。
- `request_id` 由客户端生成。用户主动重试时沿用原编号和原问题。已经完成的直接返回 `done`，未完成的重新生成，不会多出一条提问。新的输入框草稿与重试互相独立。
- 同一个节点正在生成时，再提问返回 409。
- 不加 `?stream=v2` 时使用最早的格式：纯文本数据，以 `[DONE]` 结束。

消息的 `status`：`completed` 完整，`generating` 正在生成，`interrupted` 中断。

小票 `context`：

```json
{"ownMessages": 4, "inheritedMessages": 2, "summarizedNodes": ["根"], "knowledgeIds": [], "mergeIds": ["..."], "used": 1240, "limit": 16000, "shortened": []}
```

依次记录本节点与祖先消息数、使用原句摘录的节点标题、旧版卡片编号（新回答为空）、融合摘要编号、估算输入 token 数、输入上限和未带全的节点标题。旧消息的 `context` 可能为 `null`。旧策略的 `summarizedNodes` 指摘要来源。1.6 以前没有后三项，`used` 和 `limit` 未知。

### 读取回答依据与诊断

对完整回答调用 `GET /nodes/{node_id}/messages/{message_id}/context`。本机只核对该次发送记录，不重新选择上文或调用模型。记录的路径必须仍然可见，祖先消息截止到分叉处，当前节点截止到原提问之前。返回的 `entries` 从原提问开始，`unavailable` 统计已变化或无法复核的来源项。

| 字段 | 含义 |
|---|---|
| `kind` | `question` 本次问题、`turn` 历史问答、`excerpt` 原句摘录、`study` 学习记录、`opening` 融合开头、`figure` 指定图示 |
| `nodeId`、`title`、`messageId`、`seq`、`role` | 定位来源。学习记录指向关联回答，融合开头不绑定消息。无对应值的可选字段为 `null` |
| `quote`、`shortened` | 最多 240 个 Unicode 码点的节选和截短标记。图示只定位来源，正文为空 |
| `revision`、`start`、`end` | 直接摘自消息时给出该消息的正文修订和从零起算、左闭右开的 Unicode 码点区间。跳转前还要核对当前修订 |

旧版卡片不会重新读取。学习记录须仍有原接收方的授权。历史摘录限于当时发送的区间。来源发生变化时跳过，缺少整条提问的核验条件或路径变化时返回 409。

消息的可选 `context.audit` 记录发送状态、接收方、模型配置版本和来源元数据。`context.studySeqs` 指向直接引用，`context.audit.studyLinked` 为 `true` 时表示还用到了含学习记录的旧回答。旧记录缺少标记时按实际引用追溯。新记录使用 `promptRevision` 核对提问，用 `items[].studyRevision` 核对相应学习记录。界面把准备、首字、全程耗时（毫秒）、版本号和修订放在「诊断」内。以上数据不能证明模型实际采纳了哪一条。

| `audit.status` | 处理方式 |
|---|---|
| `completed` | 回答已完成，按发送记录查阅依据 |
| `rejected` | 收到服务商明确拒绝，按 `errorCode` 给出一个修复动作。不要据此推测计费 |
| `notSent` | 本机确认未交给模型。已知配置错误可附 `errorCode` |
| `partial` | 收到部分正文，保留中断的回答 |
| `unknown` | 无法确定模型是否受理，核对后由用户决定是否重试，可能产生额外费用 |

没有回答正文时，故障记录挂在提问上。收到部分正文后，按中断处理。记录只保存可识别的故障类别，不保存供应商错误原文或密钥。

### 发送前预览

`POST /nodes/{node_id}/context/estimate` 接收 `question`，返回 `used`、`limit`、`missing`、`parts` 和可选的 `audit`。预览在本机完成。用量单位为 token，`missing` 大于零表示必带内容超出预算的数量。界面用量条常显输入估算与预算。每个 `parts` 项含 `kind`、`tokens`、`count` 和适用的 `nodeId`、`title`、`through`、`seq`、`ready`。

Mac 客户端展开时可选传 `includePreview: true`。本机计划额外返回 `preview`，含标题、按来源分组的 `segments`、可见的 `fork`、`progress`、`feedback` 和 `runs`。省略开关仍用原响应。重试、临时排除或授权不足时省略不宜展示的内容。预览不更新笔记，也不改变发送材料和 token 估算。

`runs` 只列同节点可见来源的附加调用。每项含 `seq?`、`label`、`kind`（local、api 或 offline）、`model`、`elapsedMs`、可选 `firstMs` 与 `inferenceMs`、`status`（running、completed、cancelled 或 failed）。合并调用只计一项。正式聊天仍读取回答的 `context.audit`。详见[推理用时](features/context.md#推理用时)。

| `kind` | 含义 |
|---|---|
| `question`、`opening` | 这个问题、融合摘要。一定带 |
| `own`、`source` | 本节点、来源路径的原文。`through` 和 `seq` 是看得到来处的哪条回答为止 |
| `figure` | 本轮的可选图示规则，或指定图示的参数与局部修改规则 |
| `study` | 仍获授权的学习记录。预览可含 `studyDetails` |
| `summary` | 当前策略使用较早材料的原句摘录，无需调用摘要模型。旧策略中指摘要 |
| `left_out` | 较早的 `count` 条材料放不下 |

### 本机对话查找

`POST /search/messages` 的 `query` 为 1 至 120 字，去除首尾空白，不接受空白串或空字符。`nodeId` 必填。查当前对话时同时传节点和所属 `regionId`，独立胶囊的所属值为 `"capsules"`。查全部对话时传 `{"query":"关键词","nodeId":null}` 并省略 `regionId` 或将其设为 `null`。缺字段、范围不配对或参数越界返回 422，节点不存在或归属改变返回 404。`offset` 从 0 开始，最大 10000000。`limit` 默认 24，范围 1 至 50。

按消息时间从新到旧查 `completed` 和 `interrupted` 状态的用户、助手正文。匹配字面文本，ASCII 字母不区分大小写。每条消息只返回第一个命中。`items` 中每项含 `nodeId, nodeCreatedAt, regionId, regionName, title, messageId, seq, role, before, match, after, start`，其中 `start` 是命中位置从 0 起算的 Unicode 码点偏移，胶囊的区域编号和名称均为 `null`。`more` 表示是否仍有下一页。查找不调用模型、不写回历史。定位时重新核对节点创建时间、归属和原文，已失效的结果须重新查找。

### 意图识别

`POST /nodes/{node_id}/intent` 接收 `{requestId, regionId, messageId, revision, modelVersion, adoptionVersion?, mode, selection?, selectionOccurrence?, localRevision?}`。`revision` 是原回答的 16 位内容修订标识。已收纳的胶囊须带上当前 `adoptionVersion`。按[意图来源](#模型模板与任务分配)核验 `localRevision`。旧版本或接收方不符返回 409。每个请求最多一次推理，使用独立的请求编号，可以通过 `POST /operations/{request_id}/cancel` 取消。

| mode | 触发 | 返回的建议 |
|---|---|---|
| `chat` | 新回答完成，或内置模型在进入会话、清空输入时补缺 | `completion` 是下一问，`capsule` 是可选的跨轮灵感。二者都可以为 `null` |
| `branch` | 打开分支输入框 | `completion` 是接在引文下的首问，可为 `null`。`title` 保留兼容旧响应，新界面根据实际填写的首问命名，用户可修改 |
| `branches` | 仅需要方向时 | `branches` 是模型给出的方向数组，允许空数组 |

按需在同一请求中添加以下字段。旧调用方可以继续使用单独的 `mode`。

- `withFirst` 只用于 `chat`，附带分支首问 `first`。`withDirections` 可用于 `chat` 和 `branch`，附带方向及预设问题。两项默认关闭。`automatic` 标明后台请求，`capsule` 控制聊天联动的灵感建议。
- `limit` 是方向上限。界面发送整数 `2`、`4`、`8` 或显式 `null`（不限数量）。省略按 `4` 处理，兼容旧客户端的整数 `1` 和 `3`。其他数字、字符串和布尔值返回 422。不限时仍受单次输出预算限制，不追加模型请求。方向可为空。
- `branch` 和 `branches` 可携带非空 `selection`。可选的 `selectionOccurrence` 指出重复短句在正文中的出现序号，从 0 开始，省略按第一处处理。按回答编号和版本定位，核对选区是渲染正文中的连续片段，允许单元格、行和段落之间的空白差异。核对后再按预算节选，取消固定字符上限。流式响应的 `error` 事件用 `intent_selection_mismatch` 表示选区不符，用 `intent_budget` 表示可用输入预算不足。未划词时按回答编号定位。输入在当前回答处截断，按预算节选本轮问答和可见前文。拒绝未发送草稿、未授权的个人资料或参考。
- `window` 可取 4096、8192、16384、32768、65536 或 131072，实际还受模型上限、模板和资源限制。`memoryGb` 可取 3 或 4，`idleSeconds` 可取 60、300、600 或 900，两项只用于内置模型。界面计算策略后显式传入。

`POST /nodes/{node_id}/intent/idea` 接收 `{requestId, regionId, modelVersion, purpose, title, origin?, localRevision?, window?, memoryGb?, idleSeconds?, automatic?}`。`name` 为当前节点建议独立方向，`opening` 为刚建成的空白起点建议首问。没有 `origin` 时使用区域和主题名。若附 `origin:{nodeId,messageId,revision}`，只能引用本区域内发起操作时的最新回答。命名可参考获准问答和进展，首问只额外参考已整理的进展和轨迹。返回前再次核对来源，变化时拒绝过期结果。

节点提问可以附带 `nodeReview:{source,localRevision?,window?,memoryGb?,idleSeconds?,joinPrediction?,readAhead?}`。应用仅在[自动整理获准](features/models.md#任务分配)时随正式提问发送。`source: "local"` 需要当前本机选择号，`source: "api"` 需要显式指定 `nodeContext` 任务并带有效配置版本。省略整项不安排后台整理。不会在输入时调用。后台整理失败保留原问答和已有笔记，不转交其他模型。

可选 `readAhead:{chat,first,directions,capsule,limit?}` 描述本轮已启用的自动建议。前四项为布尔值，`limit` 接受 2、4、8 或 null，省略时为 4。仅同轮本机合并任务可用，不能指定正文或缓存标识。省略、核心不支持或预读失败时按原流程处理。预读不生成建议、笔记和额外 API 请求。正式推理返回的本机 `usage.reusedTokens` 是 `inputTokens` 中已复用的部分，缺省视为零。

可选 `joinPrediction: true` 表示客户端已计划在本轮落库后请求自动建议。只有同一来源及权限的自动请求通过预算检查后才能合并，不增加权限。模板明确设置的输出上限低于 2,048 token 时分开执行。API 预测只在模板设置了输出上限时传入 `max_tokens`。内部的 `note` 单独核对，不写进公开预测响应或流式预览。已发出的合并 API 请求缺少该字段时不会自动重试。合并预测、独立节点整理和练习分析遇到格式拒绝时均不自动重发。

[话题偏移](features/models.md#话题偏移)在本机可随提问预判，回答保存后由节点整理确认。模型可返回 `drift`（主线、闲聊、不确定、偏移、同向偏移）与 `direction`（新方向短标题），缺少分类的旧输出沿用主线整理。以下接口不触发推理。

分离在时间轴增加 `root`，携带 `splitFrom` 和允许查看的提问编号 `splitQuestions`。撤销增加 `delete`，携带 `splitBack`。原提问事件不重发。

- `GET /nodes/{node_id}/drift/live/{request_id}` 只查询当前提问的本机预判。返回尚无结果的 `{"waiting":true}`、无需亮灯的 `{}` 或 `{stage,event}`。只供生成中短时查询，`event` 为该回答 ID，不发放分离凭据。回答结束后切换到下方正式查询。
- `GET /nodes/{node_id}/drift` 传查询参数 `message={回答ID}` 查询该回答的整理状态。返回 `{waiting}`、无提示的 `{}` 或 `{stage, direction, first, event, proof}`。阶段 1 只供变色，阶段 2 中 `first`、`event` 指定两条回答。
- `POST /nodes/{node_id}/drift` 传 `{action,proof}`。阶段 2 可传 `dismiss` 清除或 `accept` 分离，返回 `{nodeId}`，分离成功还返回 `undo`。撤销时向新节点同一路径提交 `{"action":"undo","proof":"<undo 返回值>"}`，成功返回原节点 ID。凭据过期、节点忙或引用冲突时返回 409，原事务回滚。

生成方向时，服务端可随结果提炼一份共用的分叉背景。来源回答、选区和接收方相符才会使用。划词请求只在服务内存中保留最新一条回执和待用背景。新选区替换后，重放旧请求编号会返回预览失效（普通请求 409，流式为错误事件），不会重新调用模型。笔记与待办只供应用内部使用，不返回给普通调用方。获准的三类预测按最近关注顺序附带问题和合并次数。含练习反馈时不写分叉背景。

Mac 1.20.1 内置模型的预测在绑定来源回答时附 `studyProof`，用于核对本机缓存，不能代替授权。向来源节点发送 `POST /nodes/{node_id}/intent/access`，传入 `{regionId,messageId,revision,modelVersion,localRevision,adoptionVersion?,proof,detectChanges?}`，`proof` 取已保存的 `studyProof`。旧版普通缓存可省略它探测是否有新反馈，缺少凭据永远不能得到 `true`。默认返回布尔值。只有 `true` 可以继续展示原建议。设 `detectChanges:true` 时，仍有权限且练习反馈发生变化可返回 `{"changed":"新版本标记"}`，客户端用该标记合并本机后台刷新，丢弃迟到结果。核验接口不调用模型，不返回学习记录。权限失效或无法核对时隐藏建议并保留用户输入。原生成请求的来源或权限已失效时返回 409，不能转交其他模型重试。

意图和新思路生成接口默认返回 JSON `{completion, title, branches, capsule, first, missing}`。方向和灵感均为 `{title, question}`。`missing` 标记未能生成的字段，空数组或 `null` 也可以是有效的无建议结果。`Accept: text/event-stream` 时按实际输出发送零到多个 `preview` 快照，可含 `completion/complete`、`first/firstComplete` 和 `branches[{index,title,question,complete}]`。按请求与序号跟踪方向。未完成的问句只可预览，最终以通过校验的 `suggestions` 事件为准。`error` 或流中断时丢弃未完成结果，保留手写输入。

上游明确返回 `finish_reason: "length"` 时，服务只接受已经闭合且通过校验的建议。成功恢复的会话或分支预测附带 `outputLimited: true`，没写完的字段仍按 `missing` 处理。没有完整建议的流式请求可返回 `intent_output_limit`，格式校验失败为 `intent_format`，预测超时为 `intent_timeout`。取消和断线不恢复临时结果。

预测不写入节点、消息或真实胶囊。服务端短暂保留回执结果，重取须复用相同参数和请求号。已过期的回执不再触发模型。客户端分开保存已确认建议和用户编辑，重新打开历史对话不会自动补发请求。

### Mac 版的图解、连续练习和案例

1.17.3 在 `kind="chart"` 中增加[固定轮数的轨迹](languages/mgl.md#固定轮数的轨迹)。当 `logic.trace` 存在时，它指定折线所跟踪的状态，`values` 为默认参数下的轨迹。播放器按当前参数重算，保存时只传参数和播放状态，不传 `series`。请求地址、费用确认与旧数列图不变。

Mac 本地开发版沿用图解接口。动态模型在 spec 增加 `logic` 和 `narration`，现场可含 `series`。三维 `repeat:"series"` 在入库前展开为受限公式，数值控件的 `range:"series"` 表示按当前数列扩展边界。对应协议、边界和恢复见 [MGL 2.0 与 MEL](languages/mgl.md)。旧图主动重建用 `POST /nodes/{node_id}/figures/{figure_id}/lesson?rebuild=true`，请求体沿用原讲解入口。重建与普通补讲解分别核对操作指纹。需核对图的修订号和原回答，成功才替换当前图。普通打开旧图不会发送请求。

MGL 的[终止检查与 MEL 理由修复](languages/mgl.md#终止和恢复)沿用原校验错误、回执和图解字段。图解或重建时，终止失败或选择理由校验失败可返回局部修复提示。草稿有效时，原请求编号不能消费它。相同上下文再次发起的新请求可消费一次草稿，只请求终止规则或选择理由补丁。补丁失败时本次请求结束，不回退到全量模型调用。

`GET /nodes/{node_id}/figures/{figure_id}/predictions` 返回当前框架各实验的个人复习状态，限最近 100 条记录。`POST /nodes/{node_id}/figures/{figure_id}/predictions` 提交 `{requestId,framework,version,probeId,choice,params,series?}`，可传查询参数 `regionId`。只允许 `lt/eq/gt`，不接收标准答案或评分。服务端重算后返回 `{seq,matched,observed:{left,right,relation}}`。独立胶囊的 seq 为 0。重复提交以请求编号去重，版本冲突返回 409，无效输入返回 422。该操作不修改图或图版本。详见[实验协议](languages/mgl.md#对照实验)。

普通对话默认使用纯文字回答。用户明确要求成品 HTML 时，可以在回答中返回单文件页面。图解与首批练习由用户点击生成。保存有效作答后默认按需连续补题，可在当前组暂停。手动续题仍由用户点击。图解和生题分别按 `illustration` 和 `practice` 分配，按回答截断可见前文。生成请求的共同字段为 `{requestId,regionId,messageId,revision,modelVersion}`。`revision` 是该回答的 16 位内容修订标识。

| 接口 | 作用 |
|---|---|
| `POST /nodes/{node_id}/illustrations` | 一次模型调用同时提供图形、审校依据与讲解，本机校验后一起保存。返回主图，附加视角通过图列表读取 |
| `POST /nodes/{node_id}/figures/{figure_id}/lesson` | 为旧图审图、按需修正并加入案例。传 `{requestId,regionId,figureRevision,modelVersion}`，同一次操作最多一次模型调用 |
| `GET /settings/graphic-packs` | Mac 专用。返回包源域名 source（空表示本机）和 items 列表，含 id、标题、说明、字节数、部件数及 available / installed / invalid 状态 |
| `POST /settings/graphic-packs/{key}`、`DELETE /settings/graphic-packs/{key}` | 添加或移除单个已知包，返回更新的目录。不接受任意 URL、文件路径或执行代码。缺少包源或未知包返回 404，校验或下载失败返回 422，读写失败返回 503 |
| `GET /nodes/{node_id}/practices` | 查询参数 `regionId`。返回标题、组号、来源回答与修订号等目录字段，不返回试题或作答 |
| `POST /nodes/{node_id}/practices` | 传共同字段。新一组或续题另传最新组的 `previousId`。单批追加保留 `refill={count,revision,automatic,scope:'focus_once'}`。连续练习用 `refill={count,revision,automatic:true,scope:'continuous',lead,batch,coached}`。无可用框架时一次聊天模型调用，有框架时最多两次 |
| `POST /nodes/{node_id}/practices/{practice_id}/coach` | 传 `{regionId,revision,localRevision?,modelVersion?,memoryGb?,idleSeconds?}`。本机分析带 `localRevision`，显式授权的 `coach` API 只带 `modelVersion`。结果 `{applied}`，过期或重复调用不重新分析 |
| `GET /nodes/{node_id}/practices/{practice_id}` | 查询参数 `regionId`。返回题库 `items`、各轮已答选项 `rounds`、显示顺序 `orders`、辅助记录 `helps`、存疑题目 `disputed`、本轮已答数 `cursor` 及续题许可条件 |
| `PUT /nodes/{node_id}/practices/{practice_id}` | 传 `{requestId,regionId,revision,kind,questionId?,optionId?,caseId?,caseStep?}`。动作包括 `pick`、`hint`、`reveal`、`retry`、`dispute`。返回带新进度的题库。透传相同请求号及原动作可以核对刚才的提交 |
| `GET /nodes/{node_id}/practices/{practice_id}/coverage` | 展开关联清单后按 `regionId` 查询。返回同源回答中从指定组向前最多三组的已答题图解引用、待答题关联与缺口数量，不返回答案或待答题顺序 |
| `GET /nodes/{node_id}/practices/{practice_id}/cases` | 查询参数 `regionId`。读取该组所有适用的案例路径，含题号、图号、结构标识、`walk`、错误选项定位、前置案例、现场及其修订号 |
| `PUT /nodes/{node_id}/practices/{practice_id}/cases/{case_id}` | 传 `{regionId,revision,state}`，保存这条案例自己的进度、视角和参数，返回新 `revision` |
| `POST /nodes/{node_id}/practices/{practice_id}/cases/{case_id}/open` | 用户主动查看已答题关联案例，传 `{requestId,regionId,attempt,number,step}`。轮次、显示题号从 1 起，步骤从 0 起。自动播放和历史回放不调用 |

- 图示记录增加 `framework`。主图与补充视角各有唯一图号，依次占回答的槽 16 至 20。旧槽位 0 至 15 继续读取。重建与补讲解更新主表，定位信息只保留初次出现和追问。三维对象的 `color` 与 `flowColor` 支持 `auto`、`accent`、`secondary`、`warm`、`muted`、`ink` 或明确的十六进制色。
- `items` 中题目与选项均有固定的 `id` 和 `version`。首批目标五题，材料不足可少于五题，兼容原六题。客户端只消费已确认的出题顺序和补题条件。题号 `question` 使用原题数组从零起算的下标，`questionId` 是实际题目编号，二者都不随出题顺序改变。`targets` 按选项编号映射到讲解步骤下标，旧数据在读取时按历史位置转换。`fromCase` 只能引用同题先前已验证视角的结论。状态变更重传同一修订和结果时只确认已成功写入的那次操作。读取与保存不用模型。
- 付费回执动作分别为 `illustration` 和 `practice`。生题进入第二阶段时可见 `phase=paths`。续题可另附最多两个考点名称及方向，不发具体选择、分数、用时和个人操作历史。[连续练习](features/practice.md#补题和费用)只在当前组可见、未暂停且有效作答已保存后按需触发，不累计每日批次。每批独立核验模型、来源、题库和请求回执。
- `refill.count` 为原题库长度，`refill.revision` 是作答修订号。连续模式要求最新组首轮的有效新作答，剩余数量不超过 `lead`（1–8），计划题量 `batch` 为 2–5，`coached` 表示是否允许引用本机选出的考点和方向。服务端重新检查当前进度，避免同一进度重复追加。单组空间不足两题时返回新组，旧题保留。单次模式仍至多两题。
- 练习分析只可调整未展示题的顺序，沿用当前作答修订号。进度中仅另存建议位置、题号、方向及最近补题时的游标。不会把分析原文、用时或草稿写进学习记录。等候补题期间的作答优先，合并前重读最新题序，冲突时保留已有进度。
- 静态图 `GET /diagrams/{diagram_id}/export` 在 Mac 上可带本机配色参数 `palette`。首字符为 `l` 或 `d`，后接 9 组各 6 位的十六进制颜色。缺省仍支持原有浅色文件。此接口只生成无脚本 HTML。

### 对话内嵌交互式图示

> 下列自动配图模板与示例为早期协议记录。当前 Mac 版用上方按回答生成的图解和练习，保留当前现场和追问定位。

提问和估算上下文使用相同的可选字段。客户端在两次请求中传相同的 `figures`、`figure`，估算就会计入实际交给模型的规则和参数。

- `figures` 取 `auto`、`prefer` 或 `off`。`auto` 根据本轮问题选择有关的模板，由对话模型判断图示是否帮助理解。`prefer` 明确希望画图，仍可在不适合时只回答文字。`off` 关闭生成。两个字段都省略时兼容旧客户端，等同 `off`。文本要求不画图、输入预算过小时省去可选规则。
- 追问前先写完待保存的调节，再传 `"figure":{"id":"…","revision":2}`。这只授权本轮访问本节点的指定图示，省略 `figures` 时按 `auto`，和 `off` 同传返回 422。模型得到图种、有效数值参数、已有进度和经过校验的函数表达式。编号、视角、标签和自定义程序留在本机。问题和回答的小票记下 `figureId`、`figureRevision`，不能据此在后续轮次自动授权。
- 对选中图示进行解释时，本机会按现有参数复算梯度下降、太阳系日地二体周期、傅里叶谐波和神经网络输出，并把读数计入本轮上下文预算。部分询问收敛和日地质量的短问题会等待短答核验。若发现明确的数值矛盾，显示标有“本机核算”的结果。详见[图示引擎说明](features/figures.md)。
- 图示沿用普通对话的 `delta`，随正文流出，无单独生成调用。完整的回答与该轮图示一起提交，成功后发 `done`。中断时保留收到的原文，不新建图示，不更改被追问的图。相同 `requestId` 重放已完成的回答只返回回执。重试中断的追问仍需明确指定原图和原修订号。
- 回答中每幅图独占一个 `mindnova` 反引号围栏，内部只有一个 JSON 对象。图示块在原文中保留，后续对话、摘要和报告只读其周围正文。普通代码块里的示例不算图示。每条回答最多处理前 8 个槽位，单个 JSON 去掉两端空白后最多 16 KiB。缺失闭合行、重复字段、未知字段、非法参数和越权修订只会跳过该槽，不影响其余图示与正文。

以下是两个段落之间的图示块。

```mindnova
{"kind":"gradient","params":{"rate":0.2,"x0":4,"curvature":1.5}}
```

追问时模型只能给一块 `{"kind":"patch","params":{"rate":2}}` 形式的变更。`params` 填需要改变的绝对新值，只做局部合并。单纯询问原因时禁止修改。要求调参并解释时，可以同时附上修订和解释。明确点名参数时，若回答额外改动了其他参数，则整块跳过。原图与进度保持原样。

| 接口 | 作用 |
|---|---|
| `GET /nodes/{node_id}/figures` | 本节点的图示，按首次出现的顺序返回数组。每项含 `{id,nodeId,revision,version,spec,state,anchors}` |
| `PUT /nodes/{node_id}/figures/{figure_id}` | 传 `{requestId,revision,action:"draft",state}`，完整替换最新现场。读写可带 `regionId` 校验区域 |

每个 `anchors` 项为 `{messageId,slot,version}`，对应一条回答里从 0 开始计数的围栏及其生成版本。非法图示也占原槽位。`spec` 保存基础描述。`state` 只保存客户端提交的现场字段，各字段均可选。`params` 里只能出现该图种的数值参数。`time` 是模拟秒数，`step` 是整数步号，范围都为 0 至 1,000,000。提供 `view` 时须包含 `{x,y,zoom,yaw,pitch,selected}`，平移和角度在 −10 至 10 之间，缩放在 0.25 至 10 之间，选中编号在 −1 至 1,000,000 之间，−1 表示未选中。

`revision` 和 `version` 从 1 开始。每次写入都会递增 `revision`。自动保存现场不改变 `version`，重建、更新讲解或应用模型修订才递增它。编号用于追问、来源与学习记录核对。每张图只保留最新一份结构和现场。

Mac 1.20 升级时清除旧快照中的图示内容和状态，保留初始与追问锚点。`GET .../versions` 已移除，旧的 `save`、`restore` 或额外 `version` 字段会被拒绝。独立 HTML 导出仍在本地完成。

同一图示重发相同 `requestId` 和内容时只返回当前图示。复用编号修改其他内容返回 409 `request_reused`。修订号过期返回 409 `figure_changed`。追问进行中暂时禁止修改目标图，返回 409 `figure_busy`，同节点的其他图仍可操作。未再次指定中断追问的目标返回 409 `figure_required`。节点被冻结时只读。图示不属于当前节点时返回 404。非法状态或操作组合返回 422。删除节点会清理关联图示、来源和修改凭据。

#### 早期预览版图示描述

以下图种仅供辨认早期数据。新图使用 `flow`、`tree`、`network`、`chart` 和 `scene`，具体字段见[场景校验](../backend/domain/scene_spec.py)。

`spec` 必填 `kind`，可带 1 至 80 字标题 `title` 及 `params`。参数范围和默认值由 [服务端校验表](../backend/domain/figure_specs.py) 定义。下表列出可选参数和图种专用的顶层字段。

| 图种 | 数值参数 | 顶层字段 |
|---|---|---|
| `gradient` | `rate,x0,curvature` | 二次函数的梯度下降 |
| `solar` | `speed,earthMass,velocity` | 播放倍率、地球质量倍率和初速倍率 |
| `fourier` | `terms,frequency,amplitude` | `terms` 为 1 至 16 的整数 |
| `neural` | `input,weight,bias` | 前向传播 |
| `function` | `a,b,c` | 可选 `expression`，最长 160 字，默认 `a*sin(b*x)+c` |
| `network`、`flow`、`tree` | 网络用 `distance`，其余用 `spacing` | `nodes` 含 2 至 32 个非空字符串，每个最多 48 字。`edges` 含 1 至 64 对从 0 开始的不同节点下标。树须单根、连通、无环 |
| `algorithm` | `direction` 为 1 或 −1 | `values` 含 2 至 16 个数，按升序或降序做冒泡排序 |
| `chart` | `scale` | `values` 含 1 至 32 个数，可带等长的 `labels`，每项最多 48 字。两类 `values` 的绝对值均不超过 1,000,000 |
| `custom` | `a,b,c` | 仅限明确请求自定义交互的轮次。必填受限绘图程序 `js`，最多 5000 字。可选 `html` 和 `css`，各最多 1024 字 |

当前 Mac 版只接入[通用图示](../backend/domain/figure_specs.py)与[受限场景表达式](../backend/domain/scene_math.py)。上表所列为早期预览版，其自定义模板只接受无属性的 `h3`、`p` 和空 `canvas`，样式只允许标题与段落的主题色及文字对齐。绘图程序只允许数值常量、单层有界循环和 `line`、`circle`、`rect`。单循环最多 256 次，总绘制次数最多 512 次。按循环次数展开计算，每帧累计不超过 65,536 个表达式词元。服务端不执行模型返回的代码。旧版 `diagrams` 的静态图示和无脚本 HTML 导出继续使用原有接口。

## 图谱位置

| 接口 | 作用 |
|---|---|
| `GET /regions/{region_id}/layout` | 手动摆过的位置。没摆过的不返回 |
| `PUT /regions/{region_id}/layout` | 保存位置。`{"positions": [{"node_id", "x", "y"}]}` |
| `DELETE /regions/{region_id}/layout` | 全部忘掉，交给程序重新排 |

## 分析

| 接口 | 作用 |
|---|---|
| `POST /nodes/{node_id}/follow-ups` | 对一条回答生成追问。`{"messageId", "requestId"?, "modelVersion"?}` → `{"questions": [...]}` |
| `GET /nodes/{node_id}/follow-ups` | 用 `?requestId=…&messageId=…` 找回同一节点、同一回答的已提交建议。只读，不调用模型。请求或归属不符返回 404，内存结果已失效返回 409 |
| `GET /regions/{region_id}/analysis/bigbang/opportunity` | 本机评估已有材料。提供可用候选、对照理由与历史入口。可传 `previous`，本接口不调用模型 |
| `POST /regions/{region_id}/analysis/bigbang` | 传当前 `opportunity` 和 `modelVersion`，按选材核对 `includeStudy`，生成时推送 `progress`、`report`、`error`。过期或不适用时停止，不以轮数放行 |
| `GET /regions/{region_id}/analysis/bigbang` | 默认读取最近一份报告，没有就是 `null`。带 `?reportId=…` 按 ID 查看已有成果。带 `?requestId=…` 时只读取该区域这次已提交的报告，找不到时不以新报告替代 |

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

抽象预览、追问建议、区域报告、融合提炼（`mode: "model"`）和生成融合节点，都先登记一笔，再去调用模型。请求里可以带上界面起的 `requestId`（标准写法的小写 UUID）；融合用它自己的 `id`。不带就由后台起。

| 接口 | 作用 |
|---|---|
| `GET /operations/{request_id}` | 这一次做到了哪一步。`{"requestId", "regionId", "action", "state", "resultId", "errorCode", "createdAt"}` |
| `POST /operations/{request_id}/cancel` | 请求停止并核对真实结果。可带 `{"preventStart":true}` 阻止尚未登记的原任务启动。已经提交的结果仍为 `committed` |

| `state` | 含义 | 同一个编号再来一次 |
|---|---|---|
| `running` | 正在做 | 409，`operation_running` |
| `committed` | 做成了，和结果是同一次提交写下的 | 把已有的结果还回来，不碰模型。预览过期了返回 409，`preview_expired` |
| `failed`、普通 `cancelled` | 明确没做成 | 允许人工重试 |
| `cancelled` 且 `errorCode` 为 `cancelled_before_start` 或 `cancelled_final` | 已阻止开始或最终停止 | 409，`operation_cancelled`。人工重试使用新编号 |
| `unknown` | 做到一半程序退出了，不知道模型有没有收费 | 409，`outcome_unknown`。要再来，换一个编号 |

未带参数时，取消不存在的编号仍返回 404。界面主动停止时传 `preventStart: true`，须使用标准小写 UUID。取消先到时保存 `action: "prevent_start"`、`regionId: ""`、`state: "cancelled"`，不保存问题内容。这样引擎重启后也能识别迟到的原请求。已经登记的任务按实际状态返回。遇到断线时只读核对，结果不确定时会提示先检查。模型已收到的材料可能计费。

同一个编号换了内容，返回 409，`request_reused`。登记里只有编号、种类、状态和内容的指纹，没有发出去的文字。删除区域时一起删，超过 30 天的启动时清掉。提问不走这里，它用消息自己的 `request_id`。

## 设置

| 接口 | 作用 |
|---|---|
| `GET /settings/model` | 当前的模型设置。只说哪些地址已有密钥（`keyOrigins`），不返回密钥。只允许真实模型的窗口传 `includeVersion=true` 时，`chatReady` 表示当前对话模板具备所需配置，不代表联网验证成功 |
| `POST /settings/model/catalog` | 只读服务提供的型号列表，不写入配置，不测试聊天能力 |
| `GET /settings/local-intent` | Apple Silicon 应用的本机意图偏好、模型文件与运行状态 |
| `POST /settings/local-intent` | 管理权重和推理进程，不改变聊天连接或任务分配 |
| `PUT /settings/model` | 保存。`{"provider", "model", "base_url", "api_key"}`，`provider` 是 `fake` 或 `openai`。Android 正式窗口只允许 `openai`，也禁止创建或分配演示模板 |
| `POST /settings/model/test` | 用所填配置发出测试请求，不保存修改。返回 `ok`、`message`、`latencyMs`，失败可带 `code`。修改模型后仍需显式保存 |
| `GET /settings/storage` | 仍返回数据库路径 `database`。本机管理端可传 `?usage=true` 附带占用统计。响应禁止缓存，暂时无法读取文件时返回 503 |

另有 `GET /health`，不带前缀，用来确认程序在运行。

### 存储统计与原生备份

`GET /settings/storage?usage=true` 的 `usage` 包含按大小降序的 `regions`，每项只含 `id`、`name`、`nodes`、`messages`、`bytes`、`revision`、`busy`、`linked`。`revision` 是区域内容的 32 位十六进制版本指纹，`linked` 表示外部研究来源仍独立存放。统计不返回对话正文。

各区域记录按 UTF-8 文本与原始二进制字节计入 `regionBytes`。主库和附属文件长度分别为 `databaseBytes`、`journalBytes`，可用时 `allocatedBytes` 为它们合计占用的磁盘块字节数。`reusableBytes` 为库中空页，`modelBytes`、`backupBytes` 只查应用自管目录。无法测量的可选值可省略。

原生主窗口的 `POST /_inline/backup` 打开系统保存对话框。写入成功返回 200 与纯文本 `saved`，取消返回 204。其余状态或回执不匹配均不解锁清理。此通道不接收路径、不传递备份内容，不提供普通浏览器接口。单区域 Markdown 导出不产生备份回执。

### 读取模型目录

请求 `{scope, baseUrl, expectedVersion, profileId?, apiKey?}`。当前界面仅手动请求 `chat` 或 `template`。兼容旧客户端的 `local` 只接受 `http://localhost:11434/v1` 和 `http://localhost:1234/v1`，且不能带密钥。`chat` 关联当前主模型，`template` 可指定正在编辑的 `profileId`，复制或新建省略。手填密钥优先。只允许复用所选连接同源密钥或该来源的环境凭据。

返回 `{source, models, partial}`，`source` 为 `ollama` 或 `openai`。每项含 `id, cloud, embeddingOnly` 及可选的 `sizeBytes, parameters, quantization, contextWindow`。若服务标示还有下一页、条目不合法或超过 2048 项，`partial` 为真。响应上限 2 MiB。请求地址和密钥校验失败返回 422，模板失效返回 404，版本冲突或锁定返回 409，服务错误返回 502。失败时仍可手填。目录接口禁止跳转和缓存。

### 本机意图模型

`GET /settings/model?includeVersion=true` 在支持的 Mac 应用中附带 `localIntent`。独立状态接口在其他环境返回 404。`selected` 表示本机启用的权重，预测实际来源见[任务分配](#模型模板与任务分配)。`revision` 是本机偏好修订号。`invalid` 为真时本机偏好损坏，暂停本机推理直至用户重新选择。`choices[]` 包含 `variant, size, installed, partial`，容量和已下载进度均以字节计。`stage` 为 `idle, downloading, verifying, loading, running, loaded` 之一。下载目标为 `target`，错误简述为 `problem`。`usage` 仅在模型驻留且有推理结果时提供，包含当前进程的加载和上次推理耗时、词元数及内存峰值，不包含输入或回答。Metal 数据单列。

管理请求为 `{command, revision?, variant?}`。有修订号时必须带上。`install` 下载或继续并校验后启用，`use` 校验已安装的版本后切换，`remove` 删除该文件和缓存。这三种操作必须选 `Q4_K_M` 或 `Q4_K_S`。`pause`、`unload`、`configured` 分别暂停传输、释放内存、清除本机权重选择（旧接口），不能带 `variant`。返回最新状态，下载异步执行，`target` 消失后检查结果。偏好冲突或下载期间收到冲突操作返回 409。未知参数包括任意 URL 或文件路径返回 422。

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
| `llm_auth_failed` | 模型服务商返回 401，检查 API 密钥。测试时在密钥输入框旁提示并移入焦点 |
| `llm_forbidden` | 模型服务商返回 403，检查当前账号是否有访问权限 |
| `llm_model_not_found` | 模型服务商返回 404，检查模型名称与接口地址。与本机节点不存在分开处理 |
| `llm_not_configured`、`llm_no_balance`、`llm_unsupported` | 分别检查模型配置、账户余额或所选能力 |
| `llm_rate_limited` | 服务商限制了请求频率 |
| `llm_timeout`、`llm_unreachable`、`llm_interrupted`、`llm_failed` | 核对同一请求的保存状态，未完成时由用户决定是否重试 |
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
| knowledge_points 全字段 | knowledge_points 同名字段 | 原样保留，区域及可选 `source_node_id` 关系必须有效。因 V1 没有来源消息 ID，不伪造转换成 `knowledge_cards` |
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

## 模型模板与任务分配

| 接口 | 用途 |
|---|---|
| `GET /settings/model-profiles` | 读取 `profiles`、`defaultId`、`tasks`、可选 `intentSource`、`version`、`locked` 和 `problem` |
| `PUT /settings/model-profiles/{profile_id}` | 新增或替换一套模板，返回更新后的完整配置 |
| `DELETE /settings/model-profiles/{profile_id}` | 用查询参数 `expectedVersion` 删除未被使用的模板。默认模板和任务指定的模板需先改分配 |
| `PUT /settings/model-tasks` | 提交 `expectedVersion`、`defaultId`、完整的 `tasks` 映射和可选 `intentSource`，一次保存并返回更新后的配置 |
| `POST /settings/model-profiles/{profile_id}/test` | 提交 `expectedVersion`、`capability` 和本次 `requestId`，只测试所选能力一次 |

模板编号为 1 至 64 个字母、数字、连字符或下划线，首位为字母或数字。最多保存 32 套。新建时先读版本，模板名称不可重复。例如使用本机服务可提交以下请求体。

```json
{
  "expectedVersion": 0,
  "name": "本机对话",
  "provider": "openai",
  "baseUrl": "http://127.0.0.1:11434/v1",
  "model": "local-chat",
  "inputBudget": 8192,
  "outputLimit": 1024,
  "capabilities": ["chat", "stream", "structured"]
}
```

- `fake` 表示离线演示，保存时省略地址、型号和密钥。`openai` 使用兼容接口。可选的 `inputBudget` 为 128 至 2,000,000，`outputLimit` 为 1 至 2,000,000。远程密钥用 `apiKey` 写入，须使用 HTTPS。留空仅复用该模板在同一协议、主机、端口下自己的密钥，或该来源已配置的环境变量。响应只给出 `hasKey` 和 `ready`。
- `capabilities` 是能力声明，`verified` 记录逐项通过实测的能力。可选 `chat`、`stream`、`structured`、`embedding`，流式与结构化需要对话能力。向量仅支持本机回环地址。实测只发送固定测试内容，返回 `ok`、`message`、`latencyMs`，失败可带 `code`，通过时带本次对应的 `version`。若版本与当前配置不同，不能把历史结果视作新连接的检测结果。
- `intentSource` 同时可从 `GET /settings/model?includeVersion=true` 读取。值为 `local` 时补全、虚节点与新思路只用本机，请求携带当前 `localRevision`，无可用权重时暂停。值为 `api` 时使用 `tasks.intent` 或跟随对话，须省略 `localRevision`。不符合来源的生成请求拒绝执行。更新省略此字段会保留已存选择。旧配置没有该字段时沿用本机偏好，若有本机修订号仍须带上。节点整理和练习分析独立选用模型，不随该字段切换。
- `tasks` 的值为模板编号。`chat` 未分配时使用默认模板。`summary`、`intent`、`illustration`、`practice`、`abstract`、`followUps`、`report`、`merge`、`relation`、`diagram` 未分配时跟随当前对话。`diagram` 只管静态图，`illustration` 用于交互图和讲解，`practice` 用于出题与补题。`embedding` 未分配时关闭。`nodeContext` 和 `coach` 未分配时只用获准的本机模型。分配 API 需要 `structured` 能力和对应功能的调用授权。明确分配的任务相互独立。通过快捷设置保存离线演示时清除单独分配。
- 配置写入后使用响应中的新版本。版本冲突返回 409 和 `profiles_changed`，应重新读取并由人核对。环境变量锁定时只展示启动配置。旧单模型配置在首次保存时升级，无法读取的配置保留原文件并暂停联网。
- 启动参数 `LLM_PROVIDER` 默认使用 `fake`。当前兼容协议值为 `openai`。早期启动模板中的 `minimax`、`compat` 仅在同时明确指定 `OPENAI_BASE_URL` 时启用兼容接口。其他未识别的值回退离线演示。
- 快捷设置用 `GET /settings/model?includeVersion=true` 读取当前对话模板名 `profileName`、版本和单独分配的 `taskModels`。保存和测试快捷设置时带上 `expectedVersion`。提问、抽象预览、追问、生成区域报告时带上 `modelVersion`，防止旧窗口误用新账号。省略该字段兼容旧客户端。已经完成的请求仍可按原编号读回。
- 胶囊参考预览的 `profileName` 和 `recipient` 指明本轮接收方。融合预览的 `recipient` 包含 `profileName`、`label`、`offline`、`remote`、`ready`。从本地摘录切换到模型提炼时传 `previousDraftId`，按这份草稿校验两段对话和接收方。换模板、换账号或资料变化后要重新选择。
- 提炼时可传 `recentTurns`，顺序与 `sourceIds` 一致。例如 `[2, 1]` 表示最多取第一侧最近两轮、第二侧最近一轮。两侧都只读完整问答，实际覆盖见 `sources[].turnsRead` 和 `turns`。本地摘录不接受轮次参数。
- 在同一个本地引擎里，两个不同的融合草稿即使问题不同，只要有共同来源就不能同时生成。后提交的请求立即返回 409 和 `merge_source_busy`，不调用模型，保留该草稿。先提交的若取消或失败，可手动重试。若已生成，先消解再重新选择。已完成的请求按原编号取回结果。

## 多维候选和按需判断

`POST /regions/{region_id}/relations/preview` 默认在本机执行词项搜索。设置 `mode` 为 `semantic` 时使用已分配的本机向量服务，没有配置或服务失败时回退到词项搜索，原因见 `note`。不会自动调用关系判断模型。指定 `otherId` 时直接核对手选的两个节点。

| 参数 | 取值与含义 |
|---|---|
| `template` | `general` 综合、`topic` 主题、`analogy` 跨领域类比。默认 `general` |
| `scoreVersion` | 可省略。词项模式对应 `terms-v1`，多维模式对应 `dimensions-v1` |
| `focusId`、`offset`、`limit` | 可聚焦一个节点，跳过指定数量的候选。每次最多取 50 条 |

结果中 `total` 为候选总数，`items` 为当前页。多维候选带 `dimensions`，其中 `T` 为主题、`C` 为概念、`M` 为机制、`Q` 为问题、`K` 为局部知识。`channels` 列出入选渠道，`sources` 给出各维度的双侧原句，`missing` 说明缺失原因。`s`、`sTopic`、`x` 分别用于综合、主题和类比排序。`coverageWeight` 和 `topicWeight` 为前两项的可用权重。缺失分值为 `null`。分数本身不表示已确认的关系或方向。

`POST /regions/{region_id}/relations/analyze` 每次仅判断同一份草稿中明确选择的 1 至 8 对不同节点。请求体中的模板编号须为关系任务当前实际使用的模板，版本须与配置一致。示例编号应替换为当前预览及配置的真实值。

```json
{
  "draftId": "preview-id",
  "proposalIds": ["candidate-id"],
  "modelProfileId": "local-chat",
  "expectedVersion": 2,
  "maxCalls": 1,
  "requestId": "87c9a66a-1785-4909-a390-ff7eb23448e0"
}
```

- 只发送所选 `evidence.from` 与 `evidence.to` 中的引文及局部编号。请求不可附加原文。全部材料和输入预算通过核验后，整批最多调用一次。离线演示返回零次调用。相同请求编号和内容可取回原结果。
- 返回新的 `draftId`、原文版本 `revision`、所选对数 `total`、完成判断的对数 `judged`、调用次数 `calls` 和 `items`。每项保留原始 `proposalId`。明确表示不建议连线或材料不足也计入已判断。无法核对的结果给出 `reason`，不会写入图谱。
- 每项的 `relations` 可有多个建议。各自带新 `proposalId`、类型、方向、解释、条件、机制、可选强度及双侧证据。确认时向 `POST /regions/{region_id}/relations` 提交新草稿和所采纳建议的编号，附经用户核对的解释字段及新的请求编号。`evidence` 和 `strength` 仅供核对。草稿只在本次运行中短暂保留，过期后重新发起判断可能再次计费。

## 学习记录与个人证据

以下节点接口仍须通过本机应用和所属区域核对。它们不会把内容转交给外部研究连接。

| 接口 | 功能与约束 |
| --- | --- |
| `GET /nodes/{node_id}/knowledge/units` | 用 `regionId` 读取本节点的练习与实验，返回 `schemaVersion`、`units`、`truncated`。仅保留此只读入口，缺少权限或节点已移动时不返回记录 |
| `GET /nodes/{node_id}/study` | 当前区域学习记录的聊天授权、接收方与模型配置版本 |
| `PUT /nodes/{node_id}/study` | 用 `regionId`、`modelVersion` 和 `chat` 控制聊天能否参考学习记录。旧摘录偏好不再生效 |
| `GET /nodes/{node_id}/inspiration` | 传 `regionId` 读当前可展示的候选和设置。无合适机会可为空 |
| `PUT /nodes/{node_id}/inspiration` | 在所属区域用 `observe`、`enabled` 分别调整观察与提示 |
| `POST /nodes/{node_id}/inspiration` | 传 `regionId`、`token`、`action`。支持展示、打开、填入、忽略、否决和撤销否决，不替用户发问 |
| `GET /nodes/{node_id}/reflection` | 传 `regionId` 读取变化及出处。点击、生成和播放不构成独立掌握证据 |

## 私有研究脉络

Mac 管理界面和 Android 主文档可预览、接入、查询和撤回本机 MTL 0.1 文件。Android 不创建桌面套接字，配对、连接管理与同步路由均返回 404。Web 默认关闭研究管理。文件内容按资料处理。外部工具通过已授权的 [Mac 本机命令](languages/mtl.md) 访问。

| 应用内接口 | 功能与约束 |
| --- | --- |
| `GET /research` | 列出本机私有研究、授权状态与本机工具是否在线，不返回连接密钥 |
| `GET /research/{stream_id}` | 查看来源、主题、批次、前向关联与回执。可选 `at` 为已有批次编号 |
| `POST /research/preview` | 指定 `document`、可选的已有目标 `stream` 与 `base`。验证资料，生成与内容和范围绑定的临时预览 |
| `POST /research/apply` | 在原预览上提交 `document`、`base`、`preview`、`requestId` 及原有目标。按版本和请求编号做原子确认 |
| `POST /research/{stream_id}/resolve` | 按 `intent`、`budget`、`topic`、`at`、`throughTurn`、`exclude`、`omitSources` 等选取当前可见依据 |
| `POST /research/{stream_id}/connect` | 设定 `alias`、`client`、`permissions`、`days`，只返回一次配对短码 |
| `POST /research/connections/{connection_id}` | 用 `action` 暂停、恢复、撤销授权。已接入材料保留 |
| `POST /research/{stream_id}/withdraw` | 按 `revision` 撤回选中的私有脉络及其从属凭据，不动旧区域和其他研究 |

同一预览或版本失效时返回 409，资料不可用返回 404，格式错误 422，超限 413。本机忙时可返回 503。已经保存但响应遗失时用原编号和相同内容查询，不要自动另发新的写入。

## Mac 1.14.2 · 原生研究区域

仅原生应用本机管理端可用。独立的研究工具连接没有这些操作。详见[目录与私有材料](features/research.md#在研究区域里阅读)。

| 请求 | 作用 |
| --- | --- |
| `POST /research/{stream_id}/region` | 在指定研究版本上用 `requestId`、`revision`、`name`、`nodes`、`sources` 建立一次原生目录，返回区域、入口和计数。完全相同的重试只返回已有回执 |
| `GET /research/regions/{region_id}/nodes/{node_id}` | 读取该处有权显示的摘要、研究记录、原始消息和子专题。普通节点或绑定撤回时仅返回 `linked=false` |

## Mac 1.14.3 · 单会话增量接入

继续使用现有的原生应用管理接口和已授权的本机命令。详见[单会话接入与恢复](features/codex-sync.md)。

| 请求 | 作用 |
| --- | --- |
| `GET /research/{stream_id}/sync` | 返回当前来源与连接都匹配的本机绑定、匿名指纹、检查位置、缺口、待交数和最近回执。排除原始会话号、正文和令牌 |
| `POST /research/{stream_id}/sync` | 必填 `connectionId`、`action`。绑定用 `bind`、`host=codex`、`thread`、`consent=true` 和布尔值 `recovery`。后续用 `bindingId` 和 `pause`、`resume`、`exclude`、`retry`、`flush` 或 `unbind`。单轮排除可指定已核实的 `turn`，省略表示下一轮 |

操作受理后重新读取状态，只有正式回执可以证明已写入。外部助手使用 `app.research sync`，无法通过研究连接调用上述管理路由。`research.changes` 的 `headOnly=true` 只读有权访问的当前前序，与分页和历史时点互斥。`research.receipt` 允许用 `allowMissing=true` 核实本连接尚无回执的请求，不授予跨连接查询权限。
