# Mac 研究脉络与 Codex 单会话接入

这条连接只服务于用户选定的一个 Codex 原会话和一条本机私有研究流。当前助手判断本轮有没有研究变化，MindNova 负责检查、排队、预览、保存和核对回执。安装应用、配对、绑定和宿主回调需要分别核对。

| 看到的结果 | 能确认的事 |
| --- | --- |
| `sync identity` 返回 `direct=true` | 当前命令看到了相符的两项本机宿主标识。尚未证明收到过事件 |
| `sync status` 有绑定 | 当前会话有本机处理记录。看 `state` 判断暂停、过期或冲突 |
| `sync probe-report` 有匹配事件 | 这套探针收到了对应结构的输入。还需当场核对来源、时机与隔离 |
| `sync status` 的 `unassignedTurns` 有条目 | 看到了尚未定位的轮次，需要原会话判断 |
| 新的 `lastReceipt` 和对应 `lastRequest` 可复核 | 已保存一次变化。若由助手主动调用，仍需另验普通聊天能否自行触发 |

默认按需接入。应用不扫描对话文件，也不运行常驻助手或第二个总结模型。收尾指导、本轮整理和本机工具调用仍受宿主权限与用量规则约束。例子用[本机研究 API](../languages/mtl.md)中的虚构薄荷观察。

## 先在原会话核对

以下命令由该会话获准的本机工具执行。仅在同一目录打开终端，通常没有会话身份。

```sh
engine=/Applications/MindNova.app/Contents/Helpers/deepmind-engine
"$engine" app.research sync identity
"$engine" app.research sync --help
```

- 当前适配要求宿主提供格式有效、相同的 `CODEX_THREAD_ID` 与 `CODEX_SESSION_ID`。有子任务、父线程或分叉标记即拒绝。Hook 还需校验输入的 `session_id`、匿名会话指纹和已选连接。缺任一条件就回到获准的手动研究接口。不要人为补设身份变量。
- 双标识检查用于避免正常使用时串线。它依赖宿主提供可信的环境，也依赖该版本能区分原会话与子任务。拥有同一账户权限的其他进程可能改变环境或读取本地文件。共享设备应使用独立系统账户。
- 默认只显示匿名指纹。用 `threadTag` 对照应用内会话。本人需要在应用里手动绑定时，可明确执行 `sync identity --show-thread` 在本机显示原始编号。避免把编号放进聊天、共享文件、录屏、日志或版本库。优先在原会话完成下一步，无需转抄编号。

## 明确一次授权

1. 在[外部资料](research.md)打开目标私有流，按[连接说明](../languages/mtl.md)配对。已有配对可复用。自动续写需要该流的读取和追加权限，用于核对前序与服务端回执。单独的短摘回读仍要另行授权。
2. 确认只纳入本会话已经表达的研究变化与必要短摘。默认排除其他线程、子任务、外来转述、工具原始输出、凭据、隐藏推理、未完成的回复和从原库读回的材料。
3. 选择是否允许保留未交付的最小增量供阶段提交和补偿。缺省关闭。获得这项独立许可后才在首次绑定命令末尾加 `--recovery`。也可直接通过应用内对应连接的会话设置绑定一次。

```sh
"$engine" app.research sync bind garden --stream mint-window --consent
"$engine" app.research sync status
```

`--consent` 表示用户已明确同意本次绑定。命令不会代替用户授予应用连接权限或信任宿主 Hook。默认从服务端已收录的末轮开始。只有已核实后面还有完整检查过的轮次时才指定 `--start-turn`。连接别名和会话均有唯一约束，改目标前应核对待办并解除原绑定。

## 当前助手如何收尾

绑定后可在原会话执行 `"$engine" app.research sync guide`，查看供当前助手采纳的收尾约定与 MTL 参数。命令不会安装指令，也无需将下段放入共享项目配置。单靠指令无法保证每轮都执行。

> 优先处理用户当前请求。仅在已授权的原会话，先检查暂停、本轮排除和连接状态。用 `app.research sync status` 查看已有回执、未定位事件和序号缺口。只根据本轮已经表达的内容，区分用户采纳、部分认可、否决和助手提议。确定的新增或修正生成最小单轮 MTL，保留短摘并指回旧条目。未决材料仅在允许本地保留时暂存。没有研究变化时明确登记无变化。轮次、时间或来源不可靠时保留缺口。不要为此另开模型、读对话文件、重复写回回执、要求用户每轮提醒或中断正常对话。

先按 `research.changes` 的 `headOnly` 模式核对 `continuation.header`、`previous`、`lastTurn` 与时间。助手依据真实先后次序填写来源轮次。若本轮有 Hook 提供的匿名代号，给对应操作加 `--turn-id`，用原会话可核对的顺序关联到数字轮次。切勿把服务端条目总数当作轮次，或凭回调到达顺序猜测轮次。

```sh
printf '%s\n' '{"headOnly":true}' | "$engine" app.research research.changes garden --input -
"$engine" app.research sync submit --turn 2 --file next.mtl.json
"$engine" app.research sync unchanged --turn 3
```

上述示例假定最初只有第 1 轮，且没有待关联的 Hook 标记。常规工具应以受保护的标准输入传 `--input -`，对象含 `turn`、可选 `turnId`、可选 `sourceVersion` 和提交时的 `document`。命令行参数与 JSON 中的字段不能重复。不要在进程参数中放原话。数据包不能自行声明宿主、绑定身份或父会话。

| 操作 | 何时使用 |
| --- | --- |
| `observe --turn N` | 只记录待检查位置，保留未完成状态。可选 `--event start`、`stop` 或 `interrupt` |
| `unchanged --turn N` | 确实核对过且无变化。只推进检查位置，不生成空批次 |
| `stage --turn N --file FILE` | 仅限获准保留待办。暂存一轮已整理的增量，按前序串起多个批次 |
| `submit --turn N --file FILE` | 立即处理有效变化。有更早的阶段材料时先按序处理，遇到缺口或前序变化时停止 |
| `flush` | 话题变换、明确结论或压缩前，按顺序提交已暂存的材料 |
| `retry` | 应用恢复后先查原请求回执，再继续已获准的待办。前序冲突时停止，重试不会自动合并 |

只接受同一流的 `incremental` 文档，一次一轮一批。新编号来自实际变化，`previous` 取正式头或在前的待交批次。原轮次被补充或改写时使用有依据的更高 `--source-version`。已经保存的结论应在新轮次追加修正，避免覆盖旧证据。

## 审阅本机事件探针

[Codex Hooks](https://learn.chatgpt.com/docs/hooks)要求用户审阅并信任非托管回调。子任务事件可能沿用父会话标识。提交、停止与中断事件不能靠 `matcher` 缩小范围。采用[单次命令选择的独立 profile](https://learn.chatgpt.com/docs/config-file/config-advanced#profiles)，不要装到全局配置或共享项目。云端调度即便允许本机工具，也[不支持本地命令 Hook](https://learn.chatgpt.com/docs/config-file/config-advanced#applying-these-examples-to-local-computer-access-with-work-cloud)。

```sh
"$engine" app.research sync plan --toml
"$engine" app.research sync probe-report
```

1. `plan` 仅打印可审阅的 TOML。核对应用绝对路径和事件。内容应只调用 `app.research sync probe` 加当前会话匿名指纹。命令本身不会写入 Codex 设置。也可检查[探针代码](../../backend/app/sync_probe.py)和[命令入口](../../backend/app/sync_cli.py)。
2. **仅在本人决定试用且宿主支持时**，由本人将已审阅的 TOML 存到专用、未占用的 `$CODEX_HOME/mindnova-probe.config.toml`，私有权限 0600。未设 `CODEX_HOME` 时目录为 `~/.codex`。只在明确恢复原会话的本地 CLI 中选择该 profile，例如 `codex resume --profile mindnova-probe "$original_session_id"`。这里的变量表示本人在本机核对过的原会话编号。避免在两个客户端同时操作同一线程。
3. 由本人在宿主的 `/hooks` 或相应审阅界面逐项核对与信任。定义变更后重新审阅。若桌面宿主没有对应入口、原会话不能恢复或主子身份无法区分，就保留按需模式。请勿启用覆盖所有会话的替代方案。
4. 观察一次正常完成、一次中断、恢复、无变化和同目录其他会话作为对照。运行 `probe-report`，只有本会话才应增加事件。原始 Hook 输入可能包含正文，适配器只在内存中辨认字段和是否有文本，不读取对话文件。最多保留最近 64 条事件名、匹配结果、匿名轮次代号和有无文本，位于当前账户的 `~/.deepmind-query/research/codex-probes/`。
5. `matchedPairs` 只统计同一匿名轮次的提交与停止配对，排除已知中断，无法证明事件是谁触发的。先核对实际隔离效果，避免把模拟输入当成线上证明。只有空报告时，无法据此区分没有回调、未信任、配置未生效和身份检查未通过。

## 切换到待检查提示

确认上述对照无误、已经绑定且愿意在原会话接收收尾指导后，再审阅第二份独立 profile。

```sh
"$engine" app.research sync plan --observe --toml
```

- 准备条件为当前线程有配对探针记录和可用绑定。新配置的命令应为 `app.research sync hook` 加会话指纹和绑定指纹。本人可按上节步骤单独保存成 `mindnova-observe.config.toml` 并只选用 `mindnova-observe`。更换绑定后原配置失效。
- `UserPromptSubmit` 在发言送达前标记待判断位置。仅对可处理的原会话提供静态收尾提示与匿名轮次号。`Stop` 可以没有最终文本，只登记停止信号。`Interrupt` 保留未完成状态。适配器不会根据事件写入正文，不要求宿主继续生成，也不将服务回执转成新研究内容。
- 各回调超时设为 3 秒，错误静默放行。若没有启动回调或助手未完成整理，下一次获准的活跃轮次核对当前状态，不能自动补造缺失发言。测试一条普通修正和一次无变化交流，分别核对保存回执与检查位置，才能评价无人提醒的实际效果。
- 停用时在宿主中禁用对应回调，并停止选择或移除本人为该会话建立的独立 profile。停止探针后用 `sync probe-clear` 清除本线程的记录。清除记录不会关闭仍启用的宿主命令。

## 暂停、排除与检查

```sh
"$engine" app.research sync exclude --turn 4
"$engine" app.research sync pause
"$engine" app.research sync resume
"$engine" app.research sync status
```

- 单独执行 `sync exclude` 排除下一轮。已看到的当前轮要提供明确的 `--turn` 或 `--turn-id`。被排除的内容不得补送。暂停期间不收集正文。恢复后只关联有依据的来源位置。已有正式回执的内容需在应用里核对。
- `observed`、`checked`、`confirmed` 分别表示观察到的来源末轮、连续检查位置和本次绑定已有正式回执的最后一轮。`cursor` 计研究条目。`gaps` 与 `unassignedTurns` 分别反映缺少判断的数字轮次和未定位的匿名事件。无变化也可推进 `checked`。
- 普通命令返回 `ok=true` 表示本机操作已受理。看 `state`、`pending`、`waitingReceipt`、`lastReceipt` 以及本次 `accepted` 和 `recovered`，区分新增、待投和找回的旧回执。遇到断线先核对原请求，避免另换编号重提。暂停、过期、无权限或来源冲突时停止投递。
- 本机队列位于 `~/.deepmind-query/research/sync/`，只使用当前账户私有权限。获准保留的待交材料以明文存放，每条绑定最多 2 MiB。超过 7 天的材料在下一次队列维护时清理，保留待核对位置。未获保留授权时，掉线后只能凭原来获准的材料检查或重提。
- `sync unbind` 移除本机会话绑定及待办，保留已经接入的历史。需要同时撤销该连接的其他操作时，在应用中撤销授权或使用 `connection.revoke`。删除历史是独立操作。

### 前序冲突时先核对原请求

在原会话执行 `sync status`，按轮次和批次从 `queue` 找到对应的 `requestId`，在本机将它赋给下方的 `request_id`。用实际配对别名替换示例中的 `garden`。`lastRequest` 只指最近已确认的请求。找不到原请求号时保留待办，不要改号重提。

```sh
printf '%s\n' '{"allowMissing":true}' | "$engine" app.research research.receipt garden --request "$request_id" --input -
printf '%s\n' '{"headOnly":true}' | "$engine" app.research research.changes garden --input -
```

1. 确认请求号一致。已有正式回执时，在「接入凭据」核对对应批次，避免重复提交。查询失败或仍在途时先保留待办。若只想跳过一轮，等请求结束并核实 `status=missing`、最新记录中也未收录后，才用「单轮不记」排除该轮。
2. 对照原讨论、最新记录与 `continuation.previous`、`lastTurn`。若其他来源已追加，先确认需要保留的获准原材料在本机另有留存。**解绑会清除本会话待办**。核对完成后，明确解除绑定，再按最新批次重新绑定原会话。旧回调配置会失效，使用前需重新审阅。
3. 只接续可核实、尚未收录的后续变化。保留原始轮次与时间，不补记暂停期或已排除的内容，不把早于最新批次的材料改成新一轮。
