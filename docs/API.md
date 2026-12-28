# 接口说明

前缀都是 `/api/v1`，数据格式是 JSON。返回的字段用 `camelCase`，请求里 `camelCase` 和 `snake_case` 都接受。时间一律是 UTC，结尾带 `Z`。

做好的应用里，这些接口只在一个本机套接字上应答，没有端口。改代码时单独运行引擎，才用 `http://127.0.0.1:8000`。

Mac 外壳连不上本机引擎或尚未收到应答头就断开时，返回 503 和 `detail.code = "engine_unreachable"`。这不代表写入一定失败。已登记的模型任务按原请求编号查询状态。引擎主动返回的普通 503 不触发这个流程。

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
| `POST /regions/{region_id}/relations/preview` | 查找候选或手动比对两端原话，默认按共同词项在本机查找。见下文“寻找联系” |
| `GET /regions/{region_id}/nodes` | 区域里的全部节点，带轮数 `rounds` 和知识数 `knowledgeCount`。仅本机管理端的研究节点附带独立条数 `researchCount`，不含研究正文 |
| `POST /regions/{region_id}/nodes` | 旧接口，必须带 `parent_id`。新代码用下面这个 |
| `POST /nodes/{parent_node_id}/children` | 从一句回答分叉。`{"title", "fork_message_id"}` |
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
| `PUT /regions/{region_id}/views/{view}` | 每次只提交一项。用 `positions` 局部更新正式节点的坐标，用 `groups` 替换整套主题组，或用 `template` 设置关系网模板 |
| `DELETE /regions/{region_id}/views/{view}` | 用查询参数传入版本和请求编号，仅清空当前视图的手动位置 |
| `POST /regions/{region_id}/views/hierarchy/preview` | 选填 `nodeIds`、`pinnedParents`、`rootThreshold`（默认 0.65）、`useVectors`（默认关闭）。返回 `draftId`、`revision`、版本、根、主边、次边、固定项及降级提示 |
| `POST /regions/{region_id}/views/hierarchy/apply` | 用 `draftId` 复核当前版本、节点、原文和包含边，只改变所选子节点的展示父表 |
| `POST /regions/{region_id}/groups/preview` | 提交 `threshold`（0 到 1），可指定 `nodeIds`、`method`（默认 `terms`，可选本机向量 `semantic`）、`depth`（1 至 8，默认 3）。返回 `draftId`、版本、候选、完整子树 `trees`、原文、未知距离对数及可用的命名模型 |
| `POST /regions/{region_id}/groups/name` | 单独确认一次模型调用。传 `{draftId, proposalIds, modelProfileId, expectedVersion, requestId, maxCalls: 1}`，这里的版本取自预览的 `model.version`。返回新草稿，未通过原文核对的建议会有提示 |
| `POST /regions/{region_id}/groups/apply` | 传 `{draftId, names, expectedVersion, requestId}`，`names` 按候选编号指定最终组名，版本取自视图。只保存选中的组，不调用模型 |

- 位置格式为 `{nodeId, x, y}`。模板可取 `all`、`study`、`cause`、`debate`、`community`、`analogy`。整理、拖动、切模板和撤下语义边都保留探索路径。
- 只从已保留、证据仍然有效的包含关系中选父。省略 `pinnedParents` 时沿用现有固定项，传空对象可清空所选范围的固定项，值为 `null` 表示固定成根。有环的固定关系返回 409 和冲突路径。
- 手动组的写入格式为 `{id, name, members}`。编号为独立 UUID，名字 1 至 40 字，至少两名成员，可引用下级组。一个成员只归一组，分类子树整个参与分组。出处随成员脱离而清理。主题组不授予对话的读写权限。
- 命名和采用均可附加 `members`。以候选编号为键，值为希望保留的上层主题编号数组。默认保留该候选的所有成员，不能加人、拆开下级、重复勾选或让两个组部分重合。每组至少两个上层主题。模型命名按收窄后的范围提供原文，只保留能逐条核实引文与理由的完整子树。若少于两个上层主题，不建议名称，保留手动编辑。候选的 `excluded` 列出本轮或此前因缺乏依据被移出的上层主题。要扩大已确认的材料范围，需要重新预览。
- 自动分组一次至多 160 个正式节点。只有另行请求命名时才向指定模型提供预览里选中的提问摘录和局部编号，每次至多 6 组、18 个节点、30 处归组理由。可全程在本机手动命名。

## 灵感胶囊

| 接口 | 作用 |
|---|---|
| `GET /capsules` | 全部灵感胶囊，最近聊过的在前，带轮数 `rounds`。字段和节点一样 |
| `POST /capsules` | 新建一条。`{"title"}`。超过 20 条时，排在最后的连同对话一起删掉；正在回答的先不删 |
| `DELETE /capsules/{capsule_id}` | 删除一条和它的对话 |
| `POST /capsules/{capsule_id}/adopt` | 放进区域，变成一个独立的起点，编号和对话不变。`{"regionId", "x", "y"}`，`x`、`y` 是在图谱上的位置，可以不传。引用过区域资料时需另传 `confirmReferences: true`。成功时返回节点及收纳时的实际对话轮数 `rounds` 和撤回凭证 `adoptionVersion`。已放进区域的返回 409 |
| `POST /capsules/{capsule_id}/references/preview` | 用 `{regionId, question, starting}` 在本机查找至多三张候选卡。首问时 `starting` 为真，路径中的编号是待创建胶囊的 UUID。返回草稿、区域名、候选、模型模板和接收方 |
| `POST /nodes/{node_id}/return-to-capsules` | 用 `{expectedVersion, requestId}` 撤回真实收纳，版本取节点的 `adoptionVersion`。完整保留对话。回执含已完成的轮数和是否引用过资料。仍有引用、收纳后新增问答或分支、区域只剩这一起点、队列已满等情况返回 409 |

参考默认关闭，一次只对当前提问生效。确认后在提问和上下文估算中带上 `referenceDraftId` 与 `selectedIds`，后者为已选知识卡编号。创建新胶囊时先将这两项连同 `id` 和 `question` 交给创建接口复核。问题、知识、区域或接收方有变化需重新选择。参考计入必带预算，超出时不调用模型。

提问、停止、重试都用节点的接口，把胶囊的编号当节点编号。胶囊不能分支，也不能提取知识，放进区域之后才可以，否则返回 409。

## 演化记录

新增的 `kind` 包括 `relation_save` 保留或修订联系、`relation_remove` 撤下联系、`view_tree` 分类树或网状模板、`group` 分组、`view_move` 和 `view_tidy` 移动与整理、`capsule_return` 撤回、`diagram` 保存图示。回放使用当时的快照，不会重新请模型判断。

原有步骤包括 `start` 建立区域、`root` 添加新思路、`capsule` 放进灵感胶囊、`branch` 分支、`merge` 融合、`dissolve` 消解、`extend` 延伸、`abstract` 抽象、`confirm` 确认关联、`rename` 节点改名、`delete` 删节点、`ask` 提问、`knowledge` 记知识、`forget` 删知识、`report` 生成报告、`move` 拖动、`tidy` 重新整理、`placement` 移入自由区或放回来、`reparent` 改变归属、`rename_region` 区域改名。`data` 是重做这一步需要的内容，从头依次重做，就得到任何一刻的图谱。`inferred` 为真表示那时没有记录，是推算的。`texts` 是问题开头（最多 200 字）、知识或报告概览里现在还在的部分。连着拖动的几下合成一步。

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

- 回答完整存好之后才发 `done`。没收到 `done`，就当作未完成。
- 交互图示在本机逐块核验。v2 的 `delta` 或 `done` 可含 `readyFigures`，例如 `[0,2]` 表示本帧新增许可的两个槽位。它们只对同一请求的当前回答有效。预览不能写版本，也不能作为追问目标。围栏末行没有换行时，由 `done` 确认。没有许可的槽位等正式列表返回后再显示。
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
| `reference` | 本轮明确选择的区域参考资料 |
| `figure` | 本轮的可选图示规则，或指定图示的参数与局部修改规则 |
| `summary` | 较早 `count` 条的摘要。`ready` 为 `false` 时还没写好，发送时会多调用一次模型，`tokens` 是猜的 |
| `left_out` | 较早 `count` 条放不下，或者摘要也没放全 |

### Mac 版的图解、连续练习和案例

普通对话默认使用纯文字回答。用户明确要求成品 HTML 时，可以在回答中返回单文件页面。图解与首批练习由用户点击生成。续题另需明确操作或该次许可。两个入口使用当前聊天模型，按回答截断可见前文。生成请求的共同字段为 `{requestId,regionId,messageId,revision,modelVersion}`。`revision` 是该回答的 16 位内容修订标识。

| 接口 | 作用 |
|---|---|
| `POST /nodes/{node_id}/illustrations` | 绘制并核对图解，再生成一条完整案例。返回主图，附加视角通过图列表读取 |
| `POST /nodes/{node_id}/figures/{figure_id}/lesson` | 为旧图审图、按需修正并加入案例。传 `{requestId,regionId,figureRevision,modelVersion}`，同一次操作最多两次模型调用 |
| `GET /nodes/{node_id}/practices` | 查询参数 `regionId`。返回标题、组号、来源回答与修订号等目录字段，不返回试题或作答 |
| `POST /nodes/{node_id}/practices` | 传共同字段。新一组或续题另传最新组的 `previousId`。授权追加时带 `refill={count,revision,automatic,scope:'focus_once'}`，其中 `count` 为已有题库长度。无已核对框架时一次模型调用，有框架时最多两次 |
| `GET /nodes/{node_id}/practices/{practice_id}` | 查询参数 `regionId`。返回题库 `items`、各轮已答选项 `rounds`、显示顺序 `orders`、辅助记录 `helps`、存疑题目 `disputed`、本轮已答数 `cursor` 及续题许可条件 |
| `PUT /nodes/{node_id}/practices/{practice_id}` | 传 `{requestId,regionId,revision,kind,questionId?,optionId?,caseId?,caseStep?}`。动作包括 `pick`、`hint`、`reveal`、`retry`、`dispute`。返回带新进度的题库。透传相同请求号及原动作可以核对刚才的提交 |
| `GET /nodes/{node_id}/practices/{practice_id}/coverage` | 展开关联清单后按 `regionId` 查询。返回同源回答中从指定组向前最多三组的已答题图解引用、待答题关联与缺口数量，不返回答案或待答题顺序 |
| `GET /nodes/{node_id}/practices/{practice_id}/cases` | 查询参数 `regionId`。读取该组所有适用的案例路径，含题号、图号、结构标识、`walk`、错误选项定位、前置案例、现场及其修订号 |
| `PUT /nodes/{node_id}/practices/{practice_id}/cases/{case_id}` | 传 `{regionId,revision,state}`，保存这条案例自己的进度、视角和参数，返回新 `revision` |
| `POST /nodes/{node_id}/practices/{practice_id}/cases/{case_id}/open` | 用户主动查看已答题关联案例，传 `{requestId,regionId,attempt,number,step}`。轮次、显示题号从 1 起，步骤从 0 起。自动播放和历史回放不调用 |

- 图示记录增加 `framework`。主图与补充视角各有唯一图号，依次占回答的槽 16 至 20。旧槽位 0 至 15 继续读取。修订来源另含 `lesson` 和 `repair`。三维对象的 `color` 与 `flowColor` 支持 `auto`、`accent`、`secondary`、`warm`、`muted`、`ink` 或明确的十六进制色。
- `items` 中题目与选项均有固定的 `id` 和 `version`。首批目标五题，材料不足可少于五题，兼容原六题。客户端只消费已确认的出题顺序和补题条件。题号 `question` 使用原题数组从零起算的下标，`questionId` 是实际题目编号，二者都不随出题顺序改变。`targets` 按选项编号映射到讲解步骤下标，旧数据在读取时按历史位置转换。`fromCase` 只能引用同题先前已验证视角的结论。状态变更重传同一修订和结果时只确认已成功写入的那次操作。读取与保存不用模型。
- 付费回执动作分别为 `illustration` 和 `practice`。生题进入第二阶段时可见 `phase=paths`。初次生题与图解使用教学材料。仅在用户授权续题时可另附最多两个需要复验的考点名称及方向，不发具体选择、分数和个人操作历史。每次补充至多两题，只追加候选，不覆盖已显示的题。离开卡片、切换对话、窗口进入后台或撤销许可后不启动新请求，已经送出的内容可能产生费用。
- 静态图 `GET /diagrams/{diagram_id}/export` 在 Mac 上可带本机配色参数 `palette`。首字符为 `l` 或 `d`，后接 9 组各 6 位的十六进制颜色。缺省仍支持原有浅色文件。此接口只生成无脚本 HTML。

### 对话内嵌交互式图示

> 下列自动配图模板与示例为早期协议记录。当前 Mac 版用上方按回答生成的图解和练习，保留已有图示的现场、存档与追问接口。

提问和估算上下文使用相同的可选字段。客户端在两次请求中传相同的 `figures`、`figure`，估算就会计入实际交给模型的规则和参数。

- `figures` 取 `auto`、`prefer` 或 `off`。`auto` 根据本轮问题选择有关的模板，由对话模型判断图示是否帮助理解。`prefer` 明确希望画图，仍可在不适合时只回答文字。`off` 关闭生成。两个字段都省略时兼容旧客户端，等同 `off`。文本要求不画图、输入预算过小时省去可选规则。
- 追问前先写完待保存的调节，再传 `"figure":{"id":"…","revision":2}`。这只授权本轮访问本节点的指定图示，省略 `figures` 时按 `auto`，和 `off` 同传返回 422。模型得到图种、有效数值参数、已有进度和经过校验的函数表达式。编号、视角、标签和自定义程序留在本机。问题和回答的小票记下 `figureId`、`figureRevision`，不能据此在后续轮次自动授权。
- 对选中图示进行解释时，本机会按现有参数复算梯度下降、太阳系日地二体周期、傅里叶谐波和神经网络输出，并把读数计入本轮上下文预算。部分询问收敛和日地质量的短问题会等待短答核验。若发现明确的数值矛盾，显示标有“本机核算”的结果。详见[图示引擎说明](interactive-figures.md)。
- 图示沿用普通对话的 `delta`，随正文流出，无单独生成调用。完整的回答与该轮图示一起提交，成功后发 `done`。中断时保留收到的原文，不新建图示，不更改被追问的图。相同 `requestId` 重放已完成的回答只返回回执。重试中断的追问仍需明确指定原图和原修订号。
- 回答中每幅图独占一个 `mindnova` 反引号围栏，内部只有一个 JSON 对象。图示块在原文中保留，后续对话、摘要、提取和报告只读其周围正文。普通代码块里的示例不算图示。每条回答最多处理前 8 个槽位，单个 JSON 去掉两端空白后最多 16 KiB。缺失闭合行、重复字段、未知字段、非法参数和越权修订只会跳过该槽，不影响其余图示与正文。

以下是两个段落之间的图示块。

```mindnova
{"kind":"gradient","params":{"rate":0.2,"x0":4,"curvature":1.5}}
```

追问时模型只能给一块 `{"kind":"patch","params":{"rate":2}}` 形式的变更。`params` 填需要改变的绝对新值，只做局部合并。单纯询问原因时禁止修改。要求调参并解释时，可以同时附上修订和解释。明确点名参数时，若回答额外改动了其他参数，则整块跳过。原图、进度与历史保持原样。

| 接口 | 作用 |
|---|---|
| `GET /nodes/{node_id}/figures` | 本节点的图示，按首次出现的顺序返回数组。每项含 `{id,nodeId,revision,version,spec,state,anchors}` |
| `GET /nodes/{node_id}/figures/{figure_id}/versions` | 按版本递增的存档数组。每项含 `{version,spec,state,source}`，`source` 取 `initial`、`save`、`snapshot`、`patch` 或 `restore` |
| `PUT /nodes/{node_id}/figures/{figure_id}` | 手动修改，传 `{requestId,revision,action,state?,version?}`，返回更新后的完整图示。三个接口均可带查询参数 `regionId` 校验所属区域 |

每个 `anchors` 项为 `{messageId,slot,version}`，对应一条回答里从 0 开始计数的围栏及其生成版本。非法图示也占原槽位。`spec` 保存基础描述。`state` 只保存客户端提交的现场字段，各字段均可选。`params` 里只能出现该图种的数值参数。`time` 是模拟秒数，`step` 是整数步号，范围都为 0 至 1,000,000。提供 `view` 时须包含 `{x,y,zoom,yaw,pitch,selected}`，平移和角度在 −10 至 10 之间，缩放在 0.25 至 10 之间，选中编号在 −1 至 1,000,000 之间，−1 表示未选中。

`revision` 和 `version` 都从 1 开始。每次成功写入都使 `revision` 加 1。`action` 的取值如下。

| 操作 | 参数及结果 |
|---|---|
| `draft` | 传本次完整 `state` 替换现场，保持版本号 |
| `save` | 传本次完整 `state`，追加一个存档版本 |
| `restore` | 只传要恢复的 `version`，将那一版作为新版本追加 |

恢复或模型修订前，若当前现场与最近的存档不同，会先追加一版 `snapshot`。因此一次写入可能增加两个版本。保存、恢复、历史读取和客户端离线导出都不调用模型。

同一图示重发相同 `requestId` 和内容时只返回当前图示。复用编号修改其他内容返回 409 `request_reused`。修订号过期返回 409 `figure_changed`。追问进行中暂时禁止修改目标图，返回 409 `figure_busy`，同节点的其他图仍可操作。未再次指定中断追问的目标返回 409 `figure_required`。节点被冻结时只读。图示不属于当前节点或指定版本不存在时返回 404。非法状态或操作组合返回 422。删除节点会清理关联图示、存档和修改凭据。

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
| `POST /nodes/{node_id}/knowledge` | 从一条回答提取知识，返回当前可见的全部知识卡 |
| `GET /nodes/{node_id}/knowledge` | 当前分支可见的知识卡。加 `?query=问题&limit=20` 按相关程度排序，`q` 等同于 `query`，`limit` 为 1 到 50 |
| `DELETE /nodes/{node_id}/knowledge/{card_id}` | 删除本节点未锁定卡，使用 `?version=当前版本` 拦截过期操作 |
| `GET /nodes/{node_id}/knowledge/proposals` | 本节点待确认原文、建议类型、来源和关联版本。候选不进入正式卡、导出和对话 |
| `POST /nodes/{node_id}/knowledge/proposals/{proposal_id}` | 传 `{accept}` 采纳或忽略。采纳前重新核对来源，单独收录，不覆盖旧卡 |
| `GET /nodes/{node_id}/knowledge/{card_id}/editions` | 来源节点的版本历史，按版本倒序返回正文、时间和保护状态 |
| `POST /nodes/{node_id}/knowledge/{card_id}/editions` | 传 `version` 与 `content`、`locked`、`restore` 三者之一。每次有效变更追加一版，恢复不修改旧版 |
| `GET /regions/{region_id}/analysis/bigbang/opportunity` | 本机评估已有材料。提供可用候选、对照理由与历史入口。可传 `previous`，本接口不调用模型 |
| `POST /regions/{region_id}/analysis/bigbang` | 传当前 `opportunity` 和 `modelVersion`，按选材核对 `includeStudy`，生成时推送 `progress`、`report`、`error`。过期或不适用时停止，不以轮数放行 |
| `GET /regions/{region_id}/analysis/bigbang` | 默认读取最近一份报告，没有就是 `null`。带 `?reportId=…` 按 ID 查看已有成果。带 `?requestId=…` 时只读取该区域这次已提交的报告，找不到时不以新报告替代 |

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

## 模型模板与任务分配

| 接口 | 用途 |
|---|---|
| `GET /settings/model-profiles` | 读取 `profiles`、`defaultId`、`tasks`、`version`、`locked` 和 `problem` |
| `PUT /settings/model-profiles/{profile_id}` | 新增或替换一套模板，返回更新后的完整配置 |
| `DELETE /settings/model-profiles/{profile_id}` | 用查询参数 `expectedVersion` 删除未被使用的模板。默认模板和任务指定的模板需先改分配 |
| `PUT /settings/model-tasks` | 提交 `expectedVersion`、`defaultId` 和完整的 `tasks` 映射，返回更新后的配置 |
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
- `capabilities` 是能力声明，`verified` 记录逐项通过实测的能力。可选 `chat`、`stream`、`structured`、`embedding`，流式与结构化需要对话能力。向量仅支持本机回环地址。实测只发送固定测试内容，返回 `ok`、`message`、`latencyMs`，通过时带本次对应的 `version`。若版本与当前配置不同，不能把历史结果视作新连接的检测结果。
- `tasks` 的值为模板编号。`chat` 未分配时使用默认模板。`summary`、`abstract`、`followUps`、`knowledge`、`report`、`merge`、`relation`、`diagram` 未分配时跟随当前对话。`embedding` 未分配时关闭。明确分配的任务相互独立。通过快捷设置保存离线演示时清除单独分配。
- 配置写入后使用响应中的新版本。版本冲突返回 409 和 `profiles_changed`，应重新读取并由人核对。环境变量锁定时只展示启动配置。旧单模型配置在首次保存时升级，无法读取的配置保留原文件并暂停联网。
- 启动参数 `LLM_PROVIDER` 默认使用 `fake`。当前兼容协议值为 `openai`。早期启动模板中的 `minimax`、`compat` 仅在同时明确指定 `OPENAI_BASE_URL` 时启用兼容接口。其他未识别的值回退离线演示。
- 快捷设置用 `GET /settings/model?includeVersion=true` 读取当前对话模板名 `profileName`、版本和单独分配的 `taskModels`。保存和测试快捷设置时带上 `expectedVersion`。提问、抽象预览、提取知识、追问、生成区域报告时带上 `modelVersion`，防止旧窗口误用新账号。省略该字段兼容旧客户端。已经完成的请求仍可按原编号读回。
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

## Mac 1.14.1 · 知识单元与个人证据

以下节点接口仍须通过本机应用和所属区域核对。它们不会把内容转交给外部研究连接。

| 接口 | 功能与约束 |
| --- | --- |
| `GET /nodes/{node_id}/knowledge/units` | 用 `regionId` 获取可见单元、证据、修订和现有显式关系。读取不覆盖卡片 |
| `POST /nodes/{node_id}/knowledge/units/{unit_id}/relations` | 传 `regionId`、`version`、`targetId`、`targetVersion`、`type` 和 `remove`，核对两侧当前可见版本后增删单项关系 |
| `GET /nodes/{node_id}/inspiration` | 传 `regionId` 读当前可展示的候选和设置。无合适机会可为空 |
| `PUT /nodes/{node_id}/inspiration` | 在所属区域用 `observe`、`enabled` 分别调整观察与提示 |
| `POST /nodes/{node_id}/inspiration` | 传 `regionId`、`token`、`action`。支持展示、打开、填入、忽略、否决和撤销否决，不替用户发问 |
| `GET /nodes/{node_id}/reflection` | 传 `regionId` 读取变化及出处。点击、生成和播放不构成独立掌握证据 |

## 私有研究脉络

Mac 管理界面和 Android 主文档可预览、接入、查询和撤回本机 MTL 0.1 文件。Android 不创建桌面套接字，配对、连接管理与同步路由均返回 404。Web 默认关闭研究管理。文件内容按资料处理。外部工具通过已授权的 [Mac 本机命令](mac-research-api-1.14.1.md) 访问。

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

仅原生应用本机管理端可用。独立的研究工具连接没有这些操作。详见[目录与私有材料](mac-1.14.2.md)。

| 请求 | 作用 |
| --- | --- |
| `POST /research/{stream_id}/region` | 在指定研究版本上用 `requestId`、`revision`、`name`、`nodes`、`sources` 建立一次原生目录，返回区域、入口和计数。完全相同的重试只返回已有回执 |
| `GET /research/regions/{region_id}/nodes/{node_id}` | 读取该处有权显示的摘要、研究记录、原始消息和子专题。普通节点或绑定撤回时仅返回 `linked=false` |

## Mac 1.14.3 · 单会话增量接入

继续使用现有的原生应用管理接口和已授权的本机命令。详见[单会话接入与恢复](mac-sync-codex.md)。

| 请求 | 作用 |
| --- | --- |
| `GET /research/{stream_id}/sync` | 返回当前来源与连接都匹配的本机绑定、匿名指纹、检查位置、缺口、待交数和最近回执。排除原始会话号、正文和令牌 |
| `POST /research/{stream_id}/sync` | 必填 `connectionId`、`action`。绑定用 `bind`、`host=codex`、`thread`、`consent=true` 和布尔值 `recovery`。后续用 `bindingId` 和 `pause`、`resume`、`exclude`、`retry`、`flush` 或 `unbind`。单轮排除可指定已核实的 `turn`，省略表示下一轮 |

操作受理后重新读取状态，只有正式回执可以证明已写入。外部助手使用 `app.research sync`，无法通过研究连接调用上述管理路由。`research.changes` 的 `headOnly=true` 只读有权访问的当前前序，与分页和历史时点互斥。`research.receipt` 允许用 `allowMissing=true` 核实本连接尚无回执的请求，不授予跨连接查询权限。
