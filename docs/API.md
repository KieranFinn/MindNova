# 接口说明

前缀都是 `/api/v1`，数据格式是 JSON。返回的字段用 `camelCase`，请求里 `camelCase` 和 `snake_case` 都接受。时间一律是 UTC，结尾带 `Z`。

做好的应用里，这些接口只在一个本机套接字上应答，没有端口。改代码时单独运行引擎，才用 `http://127.0.0.1:8000`。

Mac 外壳连不上本机引擎或尚未收到应答头就断开时，返回 503 和 `detail.code = "engine_unreachable"`。这不代表写入一定失败。已登记的模型任务按原请求编号查询状态。引擎主动返回的普通 503 不触发这个流程。

有一条测试会核对这份说明：代码里的每个接口都必须在这里出现，否则测试不过。

Mac 主窗口专用的 `GET /_inline/font-families` 由原生外壳直接处理，仅在打开字体设置时读取。它返回含 `name` 和 `title` 的字体族数组，省略路径和字体内容。请求须携带本窗口的 `X-MindNova-Client`，缺失或不匹配返回 403，其他方法返回 405。网页端没有该接口，仍可添加用户自行选择的字体文件。

## Mac 桌宠消息

主窗口顶层文档用 `mindnova:host` 发送 `{kind:"companion",state}`。传 `null` 收回浮窗。其余消息由 `CompanionState` 核对字段和取值，校验通过后才向独立浮窗派发 `mindnova:companion`。状态只包含 `theme`、`finish`、`paused`、`lights` 和 `cue`，其中 `paused` 目前固定为 `false`。每盏灯包含 `stage`、`color`、`motion`、`ms`、`strength`、`length` 和本次显示序号 `id`。`cue` 是最近一次要做的动作或对用户心情的回应，没有时为 `null`，否则是 `{id, name, level}`：`name` 取 `route.ts` 的动作名时 `level` 为 0，取 `feelings.ts` 的心情名时为 1 至 3。同一个 `id` 只做一次。不传原话。

浮窗只加载包内资源，不能访问引擎或取得主窗口令牌。浮窗自行关闭或加载失败时，主窗口收到 `mindnova:companion-closed`。设计边界见[设计说明](../DESIGN.md)中的桌宠一条。

## 桌宠感知心情

| 接口 | 作用 |
|---|---|
| `POST /companion/feeling` | 传 `{text, localRevision, memoryGb?, idleSeconds?}`，`text` 为 1 至 2000 字。用已选定的本机模型判断这句话的心情，返回 `{feeling, level}`，`level` 为 1 至 3。没有本机模型、版本已变、模型繁忙让位或没看出来时返回 `{}`。不读对话，不写记录，不改用 API |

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
| `DELETE /nodes/{node_id}` | 只删除一个没有子节点的节点。最后一个起点不能单独删 |

**结构操作从叶节点开始。** 服务端按完整区域的 `parentId` 判断有没有直接子节点。已折叠、视图中隐藏、暂存在自由区和待探索的子节点都算。单独的来源、引用、融合连线不改变这个判断。

- 删除、移入或移出自由区、改换上层、独立成起点、退回胶囊、分离偏移对话只允许处理叶节点。批量移动、融合和延伸要核对双方。向上归纳需要区域内全部起点都是叶节点。
- 撤销按提交时的结构重新检查。撤销分离同时检查原节点和新节点。仍可查看、改名、继续对话、普通分支、接收挂入的叶节点、只调整画布坐标和管理整个区域。原有的冻结、来源和收纳限制仍有效。
- 存在子节点时提示“请先处理子节点，再操作当前节点。”，返回 409 `node_has_children`。退回胶囊沿用 409 `return_blocked`，单节点删除沿用 400 和字符串 `detail`。拒绝时不写入结构、布局或演化步骤。已启动的模型任务保留原请求记录。

所有 `parentId` 为空的节点都是起点，区域的 `rootNodeId` 是默认入口。节点的 `abstractionReason` 保存共同主题的依据，`virtual` 表示待探索，`suggestedQuestion` 是输入框里的预设提问，抽象时由模型写好，最多 100 字。新建区域、分支、同级起点和灵感胶囊时，都可以带上 `id`（标准写法的小写 UUID），后台照着建；区域还可以带 `rootNodeId`。不带就由后台起。编号已经用过的返回 409（区域返回 400），格式不对的返回 422。抽象预览里的 `nodeIds` 是采用之后各节点的编号，先是上层，后面依次是建议的方向。

抽象时，界面用 `expectedRoots` 传入用户看到的全部起点。每项为 `{"id": "...", "title": "梯度下降", "rounds": 2}`，其中 `rounds` 为已完成回答数，可省略。顺序不限，编号不可重复。服务端发现增删、改名或轮数不符时，在调用模型前返回 409 `roots_changed`。旧客户端省略整个列表时，使用服务端当前的起点。

单起点可以推荐 1～2 个待探索的同级候选。`siblings[i]` 是标题，`siblingQuestions[i]` 是同次生成的预设提问，对应 `nodeIds[i+1]`。采用后问题保存在该节点的 `suggestedQuestion`。多起点的两个候选列表均为空。抽象生成的父子关系没有分叉回答，不继承对方对话。

向上归纳在调用模型前、返回预览、按请求编号取回预览和采用时均复查输入。起点新增子节点时按上述结构限制拒绝。起点正在回答、起点问答或其他输入变化返回 409 `roots_changed`。只拖动坐标不影响预览。任一起点因融合被冻结时返回 409 并提示先消解。预览过期返回 409 `preview_expired`。已经完成的模型调用不会因预览失效而自动重发。

节点的 `sources` 是连到它的线，每条 `{"sourceId", "kind", "through"}`。`kind` 是 `branch`（分支）、`lift`（抽象归拢）、`merge`（融合）或 `related`（只是有关）。`through` 是模型看得到来处的哪条回答为止，为空就是看不到。`parentId` 只表示归在谁名下。

节点的 `placement` 是 `main` 或 `independent`，只表示画在哪。自由区节点下的新分支跟随上层显示。仅有 `lift` 归属且允许拆分的叶节点可在自由区直接独立，保留自身的 `placement`。撤销时可重新挂回仍在自由区的上层。

一次挪动两个来源时，`PUT /nodes/{node_id}/placement` 可带 `companionId` 指定同一区域的另一节点。只有拖回单个节点到 `main` 时可以带 `at` 指定有限数值坐标 `{x, y}`。先核对所有目标，再把摆放、坐标和对应演化步骤一起提交。失败后整次操作都不生效。成功时返回路径中这一个节点。

节点的 `mergeId` 是它由哪次融合长出来的，`lockedBy` 是它正作为来源参与哪次融合。`lockedBy` 不为空时只能看：提问、分支、改名和删除都返回 409（改名和删除沿用旧约定，返回 400）。

### 融合和延伸

| 接口 | 作用 |
|---|---|
| `POST /regions/{region_id}/merges/preview` | 挑内容。`{"sourceIds": [A, B], "mode"}`。`local`（默认）在本机摘录，不花钱；`model` 请模型提炼，调用一次 |
| `POST /regions/{region_id}/merges/apply` | 生成新节点，**调用一次模型**。`{"id", "nodeId", "draftId", "selectedIds", "question"}` |
| `GET /regions/{region_id}/merges/{merge_id}` | 一次融合的摘要、出处和来源 |
| `POST /regions/{region_id}/merges/{merge_id}/dissolve` | 消解要求融合结果是叶节点。保留结果，只解除两个来源的冻结。旧版父子节点间的融合也可以解锁，原归属不变。已消解时重复请求无副作用 |
| `POST /regions/{region_id}/extensions` | 延伸：从 `targetId` 的 `forkMessageId` 分出去，另连一条 `related` 线到 `sourceId`。`{"id", "sourceId", "targetId", "forkMessageId", "title"}`，返回新节点，不调模型 |

- 预览返回 `{draftId, options, sources}`。每个选项是 `{"id", "nodeId", "kind", "text", "quotes"}`，`kind` 是 `excerpt` 原话，或者模型提炼的 `question`、`conclusion`、`method`、`limit`、`open`。`quotes` 记录来源节点、消息、原文范围和版本。`sources` 写明两边各有几轮、读了几轮。
- 草稿只在内存里，一刻钟后过期，再用返回 409，`draft_expired`。`selectedIds` 两边都要有，否则返回 422。只把选中的文字和 `question` 发给模型。
- `id` 和 `nodeId` 由界面起。`id` 也是请求编号，见“会花钱的请求”。连接断开就停止；已经在保存的会存完。
- 两个来源须在同一个区域，均已确认、各有至少一轮完整问答、没在回答、没在别的融合里。模型提炼和融合生成前后都会复查两个来源，期间新增分支返回 409 `node_has_children`，不会冻结来源或写入融合结果。
- 融合返回 `{"id", "resultId", "active", "question", "sources", "sections", "disputes"}`。`sections` 是摘要，`disputes` 是两边对不上的说法，每段带 `quotes`。来源删掉以后，它的 `title` 是 `null`，指向它的原话不再列。
- 正在融合的节点（来源和结果）不能删除，要先消解。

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

Mac 当前开发版和 Android 1.25.0 只维护[图谱位置](#图谱位置)和原始分支。旧的 `/regions/{region_id}/relations`、`/views`、`/groups` 及各自子路径已停用，直接请求返回 404。升级不清空历史数据。

历史 `kind` 包括 `relation_save` 保留或修订联系、`relation_remove` 撤下联系、`view_tree` 分类树或网状模板、`group` 分组、`view_move` 和 `view_tidy` 移动与整理、`capsule_return` 撤回、`diagram` 保存图示。回放使用当时的快照，不会重新请模型判断。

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
| `POST /nodes/{node_id}/messages` | 提问。传 `{content, requestId}`，加 `?stream=v2` 使用下面的推送格式 |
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
| `kind` | `question` 本次问题、`turn` 历史问答、`excerpt` 原句摘录、`study` 学习记录、`opening` 融合开头 |
| `nodeId`、`title`、`messageId`、`seq`、`role` | 定位来源。学习记录指向关联回答，融合开头不绑定消息。无对应值的可选字段为 `null` |
| `quote`、`shortened` | 最多 240 个 Unicode 码点的节选和截短标记 |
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

节点提问可以附带 `nodeReview:{source,localRevision?,window?,memoryGb?,idleSeconds?,joinPrediction?,readAhead?,inspiration?}`。应用仅在[自动整理获准](features/models.md#任务分配)时随正式提问发送。`source: "local"` 需要当前本机选择号，`source: "api"` 需要显式指定 `nodeContext` 任务并带有效配置版本。省略整项不安排后台整理。不会在输入时调用。后台整理失败保留原问答和已有笔记，不转交其他模型。

`inspiration` 为可选布尔值，默认关闭。开启后仍需通过观察与提示权限及[节点筛选](features/models.md#灵感虚影)。节点整理仅登记机会，不生成灵感。内置模型及独立轻量模型的补全响应不采纳 `capsule`，旧版预读请求的同名开关不再生效。未启用整理时，只有与对话同一模板的 API 补全可以一并生成灵感。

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

### Studio 图解与连续练习

普通对话默认使用纯文字回答。用户明确要求成品 HTML 时，可以在回答中返回单文件页面。图解与首批练习由用户点击生成。保存有效作答后默认按需连续补题，可在当前组暂停。手动续题仍由用户点击。图解和生题分别按 `illustration` 和 `practice` 分配，按回答截断可见前文。生成请求的共同字段为 `{requestId,regionId,messageId,revision,modelVersion}`。`revision` 是该回答的 16 位内容修订标识。

| 接口 | 作用 |
|---|---|
| `POST /nodes/{node_id}/illustrations/studio` | 传共同字段。每条回答只生成一份，返回图解记录与 html。请求重传沿用原编号，重复创建返回 409。模型未返回完整页面时返回 502，不自动重发。 |
| `GET /nodes/{node_id}/illustration-runs` | 查询参数 `regionId`。仅返回 Studio 目录，含 id、nodeId、messageId、revision、variant、model、firstMs、totalMs、outputBytes 和 tokens。 |
| `GET /nodes/{node_id}/illustration-runs/{key}` | 查询参数 `regionId`。读取记录及 html。核对区域、节点与回答修订，失效返回 404。 |
| `GET /nodes/{node_id}/illustration-runs/{key}/notes` | 查询参数 `regionId`。按保存时间倒序返回该图解的本机步骤。 |
| `POST /nodes/{node_id}/illustration-runs/{key}/notes` | 查询参数 `regionId`。传 `{requestId,kind,position,fields,look,why}`。保存步骤用 checkpoint，预测用 prediction 并带 question、chosen、expected、reason。练习关联用 review 并带 practiceId、questionId，必须是同源且已作答的有效题。相同编号重传幂等，内容冲突返回 409。 |
| `GET /nodes/{node_id}/practices` | 查询参数 `regionId`。返回标题、组号、来源回答与修订号等目录字段，不返回试题或作答 |
| `POST /nodes/{node_id}/practices` | 传共同字段。新一组或续题另传最新组的 `previousId`。单批追加保留 `refill={count,revision,automatic,scope:'focus_once'}`。连续练习用 `refill={count,revision,automatic:true,scope:'continuous',lead,batch,coached}`。每次一批，至多一次模型调用 |
| `POST /nodes/{node_id}/practices/{practice_id}/coach` | 传 `{regionId,revision,localRevision?,modelVersion?,memoryGb?,idleSeconds?}`。本机分析带 `localRevision`，显式授权的 `coach` API 只带 `modelVersion`。结果 `{applied}`，过期或重复调用不重新分析 |
| `GET /nodes/{node_id}/practices/{practice_id}` | 查询参数 `regionId`。返回题库 `items`、各轮已答选项 `rounds`、显示顺序 `orders`、辅助记录 `helps`、存疑题目 `disputed`、本轮已答数 `cursor` 及续题许可条件 |
| `PUT /nodes/{node_id}/practices/{practice_id}` | 传 `{requestId,regionId,revision,kind,questionId?,optionId?}`。动作包括 `pick`、`hint`、`reveal`、`retry`、`dispute`。返回带新进度的题库。透传相同请求号及原动作可以核对刚才的提交 |

- 会话图解只提供 Studio。旧版生成、图形编辑、案例、图形包接口已移除，不转换旧数据。普通 HTML 与静态图示独立。
- 付费回执动作分别为 `illustration` 和 `practice`。续题可另附最多两个考点名称及方向，不发具体选择、分数、用时和个人操作历史。[连续练习](features/practice.md#补题和费用)只在当前组可见、未暂停且有效作答已保存后按需触发，不累计每日批次。每批独立核验模型、来源、题库和请求回执。
- `refill.count` 为原题库长度，`refill.revision` 是作答修订号。连续模式要求最新组首轮的有效新作答，剩余数量不超过 `lead`（1–8），计划题量 `batch` 为 2–5，`coached` 表示是否允许引用本机选出的考点和方向。服务端重新检查当前进度，避免同一进度重复追加。单组空间不足两题时返回新组，旧题保留。单次模式仍至多两题。
- 练习分析只可调整未展示题的顺序，沿用当前作答修订号。进度中仅另存建议位置、题号、方向及最近补题时的游标。不会把分析原文、用时或草稿写进学习记录。等候补题期间的作答优先，合并前重读最新题序，冲突时保留已有进度。
- 静态图 `GET /diagrams/{diagram_id}/export` 在 Mac 上可带本机配色参数 `palette`。首字符为 `l` 或 `d`，后接 9 组各 6 位的十六进制颜色。缺省仍支持原有浅色文件。此接口只生成无脚本 HTML。

### Studio 脚本

Android 和 Mac 的 Studio 预览在隔离文档内提供 `MN`，不修改原 HTML 或回执。普通回答中的 HTML 不注入此接口。手势见[主题图操作](features/figures.md#主题图操作)和[手机上的画布](features/figures.md#手机上的画布)。

宿主向隔离页发送的 `mindnova-visibility` 消息中，`expanded` 表示停靠或全屏，`fullscreen` 只表示 Studio 全屏。后者缺失时沿用常规排版。手机横屏时标准画布的宽高可能同时变化，绘制回调应使用本帧的 `w` 和 `h`，不要缓存初始尺寸。

- `MN.camera(canvas, draw, {yaw, pitch, zoom, mode})` 绑定已挂载的 Canvas 或 SVG，立即调用 `draw(view)`，在视角、尺寸和主题变化后重绘。选项可省略，默认三维，`mode: '2d'` 只平移缩放。视角含弧度 `yaw/pitch`、倍率 `zoom`（0.2 至 8）、以 CSS 像素计的平移 `x/y` 和尺寸 `width/height`。`view.project(x,y,z)` 做正交投影，世界原点居中、Y 向上、Z 向观察者，返回画布坐标和深度。在只有一个画布的 `.mn-stage` 中，`mode:'2d'` 且未指定位图宽高时，宿主按显示尺寸与像素密度调整位图，提供已按 CSS 像素缩放的 `view.ctx`。已指定尺寸、SVG、自行调整像素或其他模式仍由调用方管理。返回对象提供 `redraw()`、`reset()`、`destroy()`。重复绑定会解除旧绑定。
- 相机可选 `worldWidth` 表示倍率为 1 时的世界宽度。只有使用 `view.project` 或自行应用视角的网页才能正确跟随。未给世界宽度和路径的密集投影如果首帧挤在中心，预览会尝试一次性定标。二维绘制只读取宽高时，预览可补平移缩放。
- 镜头路径选项示例为 `shots:[{at:0,target:[0,0,0],zoom:1},{at:1,target:[80,0,0],zoom:1.6},{at:2,target:[0,0,0],zoom:1}]`。最多读 128 项，至少两项有效才显示「跟随」。`at` 是时间轴位置，可用小数。`target` 为居中的世界坐标，可分别给出倍率和角度。调用方在时间轴回调中先更新场景，再调 `camera.redraw()`，投影才会应用当前镜头。相邻镜头按平滑曲线插值，倒拖与正放使用同一位置。
- 加载时对 `.mn-stage` 中唯一的未绑定 Canvas 或 SVG 补上平移和缩放。元素可用 `data-mn-static` 关闭此行为。标准单画布默认宽度 100%、高度 360 CSS 像素，页面可覆盖。只有一个标准图形区时，`#mn-player` 中的讲解置于图形上沿，播放条移至图形下沿。
- `MN.timeline`、`MN.player`、`Studio.plot.draw` 和 `Studio.scene.update` 的讲解可返回 `{look:"看弯管里留下的水",why:"这段水挡住了臭气，叫作水封。",at:[0.3,0.6]}`。`look` 和 `why` 为纯文本。可选的 `at` 是从画布左上角起算的宽高比例，`Studio.scene` 改用三维世界坐标 `[x,y,z]`。二维图推荐在绘制目标时调用 `MN.focus(ctx,x,y)`，传同一个画笔和目标中心的局部坐标。它会应用当前绘图变换，优先于 `at`。目标缺失、非数值或超出可见范围时不画定位圈。时间轴可用 `track.explain(data)` 在暂停重绘时同步讲解。`intro` 选项只在起点覆盖返回值。旧字符串仍可显示，预览对部分旧图的处理见[主题图操作](features/figures.md#主题图操作)。
- `MN.timeline(n, (i,u,t,seconds)=>说明, ms)` 以 `n` 个关键帧定义连续演示。省略时长时按段数估算。每段时长限制为 150 至 60000 毫秒。播放和拖动均按 `t=i+u` 计算，`i` 为从 0 起的当前帧，`u` 为到下一帧的比例。终点为 `(n-1,0,n-1)`。例如从 0 到 100 再到 40 的位移可取 `[0,100,40]` 中第 `i` 项与第 `min(i+1,2)` 项按 `u` 插值。每次都要从当前位置重算，允许倒拖。
- 时间轴的第三个参数也可传对象。用 `stepMs` 指定每段毫秒数，或 `totalMs` 指定整场毫秒数。旧数字参数和 `ms` 沿用单段含义，至少四段、数值不低于 8000 且均分后不高于 5000 毫秒时按误传的整场时长估算。明确指定 `stepMs` 可避免推断。无动作信息且未指定新时长的长序列可以按进度调节节奏。
- `actions` 按段传入动作名或对象。如 `{actions:['focus','compare',{type:'swap',distance:3},'conclusion']}` 对应五个关键帧。也可以用 `const plan=MN.sequence()`，依次调用 `plan.highlight()`、`plan.compare(a,b)`、`plan.swap(i,j)`、`plan.focus()`、`plan.explain(text)`、`plan.exception()`、`plan.motion(stepMs)` 或 `plan.conclusion()` 记录节奏，再把 plan 作为第三参数。调用方按同一顺序绘制动作。每项可用 `stepMs` 指定权重，有整场预算时按比例分配。回调的 `seconds` 是当前画面在原演示中的秒数，可据此计算各部件的独立转速。切换节奏、倍速不改变当前画面，倒拖仍得到同一状态。
- 旧接口 `MN.player(n,i=>说明,ms)` 只在整数步调用绘制函数。两种播放器共用 `#mn-player`，首次立即绘制，再次创建会停止上一条。返回对象提供 `play()`、`pause()`、`seek(t)`、只读 `position`、`elapsedMs`、`durationMs` 和可调 `speed`（0.25 至 4）。离屏冻结。参数错误或绘制函数异常会触发原预览错误提示，不自动请求模型。
- `Studio.plot({steps,stepMs,height,draw(ctx,w,h,t,colors,seconds)})`。在正文末尾调用，宿主准备二维画布，传入 CSS 像素宽高、0 至 steps 的连续时间和主题色。绘制函数返回讲解。返回值为时间轴。`plot` 和 `scene` 均接受上述 `actions`、`stepMs` 和 `totalMs`。
- 可编辑的二维图也接受 `Studio.plot({fields:[{key:'n',label:'数量',value:3,integer:true,min:1,max:12}],build({n}){return {steps:n,draw(ctx,w,h,t){ctx.fillRect(0,0,w*t/n,30);return '进度 '+Math.floor(t)}}}})`。最多六个字段。数值数组支持 `minCount`、`maxCount`，单选用 `options:[{value:'first',label:'首元素'},{value:'last',label:'末尾元素'}]`。启动和提交时 `build` 返回一套新的绘图与时间轴选项。输入校验失败时不替换当前时间轴。
- `Studio.quickSort({values:[8,3,7,1,9,3,2],pivot:'last'})` 生成带参数栏的升序二路快速排序。首元素选项为 `'first'`。数据范围、计数见[主题图操作](features/figures.md#主题图操作)。
- 三维入口 `Studio.scene({chapters,span,minHeight,ms,shots,init(s),update(t,s,i,seconds)})` 使用 Three.js。初始化可调用 `s.box/ball/rod/path/group`，更新时按连续时间 t 和章节下标 i 移动物体，用 `s.label` 标注，返回讲解。镜头数组每行为 `[t,x,y,z,zoom,azimuth,elevation]`，角度用弧度。专用入口 `Studio.shield({pressure,flow,captions})` 以 kPa 读数、0 至 1 的示意渗流强度与四句讲解驱动同一播放器。无法创建 WebGL 2 上下文时显示提示，保留源码。
- 两种播放器点播放后默认循环。自动模式在基础动作时长之外，按可见讲解补足阅读时间。开场、正文和结论分别计算，单段正文的阅读预算上限为 18 秒。倍速会缩放阅读时间，匀速模式跳过这部分等待。`seconds`、`durationMs` 和 `elapsedMs` 仍表示场景时间，不包含额外阅读时间。1 倍速循环时，分步播放器末步至少停留一个步长，连续时间轴末帧至少停留一秒。连续时间轴有至少三个关键帧时可循环相邻两帧之间的区间。`seek(t)` 暂停并按新位置更新区间。绘制函数需支持从终点返回起点，操作见[主题图操作](features/figures.md#主题图操作)。

可在 intro 或动作讲解对象上添加 `quiz:{question,options,correct,reasons}`。提供 2 至 4 个不同选项，每项有理由，correct 从 0 开始。格式无效时不显示预测。宿主只向原隔离窗口发回时间点和已应用的字段值，不下发任何练习正文或会话内容。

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
| `GET /operations/{request_id}` | 这一次做到了哪一步。`{"requestId", "regionId", "action", "state", "resultId", "errorCode", "createdAt", "phase"}` |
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
| `PUT /settings/model/quick` | 保存[对话快捷设置](#对话快捷设置)，返回当前对话配置和版本 |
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

返回 `{source, models, partial}`，`source` 为 `ollama` 或 `openai`。每项含 `id, cloud, embeddingOnly` 及可选的 `sizeBytes, parameters, quantization, contextWindow, maxOutputTokens, reasoningEfforts, defaultEffort, canDisableThinking`。兼容 DeepSeek 的 `effort.supported_levels` 和 WorkBuddy 的 `reasoning_supported_efforts` 或 `supported_reasoning_levels`。未声明的能力不推断为可用。若服务标示还有下一页、条目不合法或超过 2048 项，`partial` 为真。响应上限 2 MiB。请求地址和密钥校验失败返回 422，模板失效返回 404，版本冲突或锁定返回 409，服务错误返回 502。失败时仍可手填。目录接口禁止跳转和 HTTP 缓存。

### 对话快捷设置

`GET /settings/model?includeVersion=true` 和模板列表可返回 `chatQuick`，包含 `profileId, defaultBudget` 和可选的 `effort, inputBudget, outputLimit`。对话设置中的 `model` 是实际型号，模板列表中的 `model` 是原型号，不同时另有 `chatModel`。旧文件无偏好时沿用原配置。

`PUT /settings/model/quick` 必填 `expectedVersion, profileId`。换模板只传这两项。修改当前模板可附 `model, effort, inputBudget, contextWindow`。未传的偏好沿用目标型号的记忆，`effort` 或 `inputBudget` 传 `null` 恢复默认。预算为 128 至 2,000,000 的整数，受[回答预留空间](features/models.md#对话快捷设置)限制。每个模板保留最近选择的 64 个型号。常规档位发送为 `reasoning_effort`，已支持关闭的型号用 `none` 转为 `thinking.type=disabled` 并省略强度。

新型号和显式思考档位须匹配最近一次以当前已保存连接读取的 `chat` 目录。前端同一配置可复用一分钟，服务端校验有效期十分钟。可随时恢复原模板型号。目录过期或窗口不匹配返回 409 `catalog_changed`，需刷新目录。版本冲突、锁定返回 409，缺失模板返回 404，非法档位或超预算返回 422。失败不自动重试或代发问题。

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
- `capabilities` 是能力声明。Android 1.25.2 的所有 `chat` 模板自动包含 `structured`，兼容未声明该项的旧模板。`stream` 需要 `chat`，`embedding` 仅支持本机回环地址，可独立使用。结构化任务对所有兼容地址发送 `response_format: {"type":"json_object"}`。接口拒绝时不降级重发，普通对话和早期对话摘要不带此字段。
- `verified` 只记录逐项通过实测的能力。旧连接未验证 JSON 参数时不继承结构化测试标记。实测只发送固定测试内容，返回 `ok`、`message`、`latencyMs`，失败可带 `code`，通过时带本次对应的 `version`。若版本与当前配置不同，不能把历史结果视作新连接的检测结果。
- `intentSource` 同时可从 `GET /settings/model?includeVersion=true` 读取。值为 `local` 时补全、虚节点与新思路只用本机，请求携带当前 `localRevision`，无可用权重时暂停。值为 `api` 时使用 `tasks.intent` 或跟随对话，须省略 `localRevision`。不符合来源的生成请求拒绝执行。更新省略此字段会保留已存选择。旧配置没有该字段时沿用本机偏好，若有本机修订号仍须带上。节点整理和练习分析独立选用模型，不随该字段切换。
- `tasks` 的值为模板编号。`chat` 未分配时使用默认模板。`summary`、`intent`、`illustration`、`practice`、`abstract`、`followUps`、`report`、`merge`、`relation`、`diagram` 未分配时跟随当前对话。`diagram` 只管静态图，`illustration` 用于交互图和讲解，`practice` 用于出题与补题。`embedding` 未分配时关闭。`nodeContext` 和 `coach` 未分配时只用获准的本机模型。分配 API 需要 `structured` 能力和对应功能的调用授权。明确分配的任务相互独立。通过快捷设置保存离线演示时清除单独分配。
- 配置写入后使用响应中的新版本。版本冲突返回 409 和 `profiles_changed`，应重新读取并由人核对。环境变量锁定时只展示启动配置。旧单模型配置在首次保存时升级，无法读取的配置保留原文件并暂停联网。
- 启动参数 `LLM_PROVIDER` 默认使用 `fake`。当前兼容协议值为 `openai`。早期启动模板中的 `minimax`、`compat` 仅在同时明确指定 `OPENAI_BASE_URL` 时启用兼容接口。其他未识别的值回退离线演示。
- 快捷设置用 `GET /settings/model?includeVersion=true` 读取当前对话模板名 `profileName`、版本和单独分配的 `taskModels`。保存和测试快捷设置时带上 `expectedVersion`。提问、抽象预览、追问、生成区域报告时带上 `modelVersion`，防止旧窗口误用新账号。省略该字段兼容旧客户端。已经完成的请求仍可按原编号读回。
- 胶囊参考预览的 `profileName` 和 `recipient` 指明本轮接收方。融合预览的 `recipient` 包含 `profileName`、`label`、`offline`、`remote`、`ready`。从本地摘录切换到模型提炼时传 `previousDraftId`，按这份草稿校验两段对话和接收方。换模板、换账号或资料变化后要重新选择。
- 提炼时可传 `recentTurns`，顺序与 `sourceIds` 一致。例如 `[2, 1]` 表示最多取第一侧最近两轮、第二侧最近一轮。两侧都只读完整问答，实际覆盖见 `sources[].turnsRead` 和 `turns`。本地摘录不接受轮次参数。
- 在同一个本地引擎里，两个不同的融合草稿即使问题不同，只要有共同来源就不能同时生成。后提交的请求立即返回 409 和 `merge_source_busy`，不调用模型，保留该草稿。先提交的若取消或失败，可手动重试。若已生成，先消解再重新选择。已完成的请求按原编号取回结果。

## 学习记录与个人证据

以下节点接口仍须通过本机应用和所属区域核对。它们不会把内容转交给外部研究连接。

| 接口 | 功能与约束 |
| --- | --- |
| `GET /nodes/{node_id}/knowledge/units` | 用 `regionId` 读取本节点的作答与 Studio 预测记录，返回 `schemaVersion`、`units`、`truncated`。仅保留此只读入口，缺少权限或节点已移动时不返回记录 |
| `GET /nodes/{node_id}/study` | 当前区域学习记录的聊天授权、接收方与模型配置版本 |
| `PUT /nodes/{node_id}/study` | 用 `regionId`、`modelVersion` 和 `chat` 控制聊天能否参考学习记录。旧摘录偏好不再生效 |
| `GET /nodes/{node_id}/inspiration` | 传 `regionId` 只读当前练习依据 `candidate` 和设置。无练习候选时可附 `eligible`，值为回答编号和正文版本以 `/` 拼接。读取不触发模型。练习原有的标题及问题字段用于兼容，当前界面只展示主模型结果 |
| `POST /nodes/{node_id}/inspiration/suggest` | 传 `regionId`、`modelVersion` 和 `answer`（回答编号/正文版本）。练习还须传 `token`。后端重新取证，同一依据至多请求一次当前对话模型，可能收费。成功返回 `{answer,token,title,question}`，无建议返回 `{}`。过期、冲突或错误时客户端静默放弃 |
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
