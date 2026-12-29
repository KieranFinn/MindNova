# MindNova 使用手册

> 录像展示 Mac 1.13.6。新版点「图解」就包含讲解。Mac 1.19.2 已停用知识卡及胶囊选卡参考，相关录像仅供回顾。Mac 1.20 移除了关系网模板切换和图解版本对比，手动比较与分类树的入口见[整理图谱](../features/spaces.md#整理图谱)。右栏改为[学习记录](../languages/mkl.md)。参阅[当前图解](../features/figures.md)、[生题与回看](../features/practice.md)和[版本变化](../changelog.md)。

面向 Mac 1.13.6。每节只讲一件事，有一个可复现的生活或学习案例、操作视频、步骤、核对方法和调用说明。未发布或仍在开发的能力不列入本册。

**共 80 段视频，合计 13 分 30 秒。**　[从第一问开始](lessons/region.md)　·　[离线阅读方法](#offline)　·　[常见问题](#faq)

[![在一个研究区域里提出第一个问题](media/region.jpg)](media/region.mp4)

## 想先做什么

**看懂影长为什么会变**　从第一问开始，保留一个能回到原话的分支。

[创建研究区域](lessons/region.md) → [就这句分支](lessons/sentence.md) → [回到来源回答](lessons/source.md) → [提取知识卡](lessons/extract.md) → [检索与回到出处](lessons/retrieve.md)

**验证一条实验思路**　为两种方法建立联系，比较原句，再融合出下一问。

[拖动与重新整理](lessons/layout.md) → [寻找联系](lessons/automatic.md) → [对照原话与方向](lessons/manual.md) → [融合两段对话](lessons/merge.md) → [消解融合](lessons/dissolve.md)

**还剩三席，三个人能进吗**　用实际人数试网页，再看图上如何判断等号。

[操作回答中的网页](lessons/html-interact.md) → [网页移到右侧](lessons/html-dock.md) → [生成交互图解](lessons/figure-create.md) → [案例分支与对照](lessons/figure-lesson.md)

**摩天轮多久转一圈**　把播放速度与周期分开，观察参数变化后回到原版。

[旋转和定位三维部件](lessons/figure-3d.md) → [倍速与周期](lessons/figure-time.md) → [恢复案例参数](lessons/figure-baseline.md) → [对比和恢复版本](lessons/figure-history.md) → [导出交互式HTML](lessons/figure-export.md)

**把研究资料带到另一台 Mac**　区分阅读和恢复，先保留目标设备的旧资料。

[导出Markdown](lessons/markdown.md) → [备份对话](lessons/backup.md) → [恢复备份](lessons/restore.md)

<a id="offline"></a>
## 离线阅读与练习

下载仓库后解压，在文件夹里打开 `docs/guide/index.html`。左侧可搜功能、案例和菜单名，点击时间点能从该步播放。单独拷贝时请带上整个 `guide` 文件夹。GitHub 上直接点下面的章节名看图文，点时长看或下载短片。

短片在独立数据中录制，不含个人聊天。大多数画面来自该版应用的实际前端和本地引擎，网页交互三节使用 Mac 原生 WebKit。模型回答、连接和更新响应由离线案例提供。备份及恢复调用真实备份程序，用操作卡呈现系统菜单、文件路径选择和核对结果。快捷键通过对应的菜单命令演示。视频无声，画面下方有步骤字幕。

### 可以直接打开的练习文件

- [入场流程图 · 无脚本 HTML](examples/entry.html)
- [摩天轮实验 · 交互 HTML](examples/wheel.html)
- [候场实验 · 交互 HTML](examples/seats.html)
- [静物摄影 · Markdown 笔记](examples/photo.md)

## 全部章节

### 01　第一段对话

建一个主题，把问题问具体。弄清发送前能看到什么，也能随时停下来。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [建一个研究区域，问出第一个问题](lessons/region.md) | [0:11](media/region.mp4) | 在窗边竖起一支铅笔。中午和傍晚都看得见影子，为什么长度不一样？ |
| [先用离线演示熟悉操作](lessons/offline.md) | [0:06](media/offline.mp4) | 准备做一份拍摄记录，想先看看问题和回答会保存在什么地方。 |
| [发送前，看看模型会读到哪些上文](lessons/context.md) | [0:10](media/context.mp4) | 你在「从影长反推角度」分支输入「影长变成两米，角度会怎么变？」。想确认哪些已知条件会随问题一起发送。 |
| [停止长回答，用原问题重新生成](lessons/stop-retry.md) | [0:08](media/stop-retry.mp4) | 摄影实验计划写到一半，想等网络稳定后再按原要求生成。 |
| [引用原文，在同一条对话里继续问](lessons/quote.md) | [0:10](media/quote.mp4) | 回答解释了影子的长度。你想接着问方向为什么也会改变。 |
| [把一条回答复制到笔记](lessons/copy-answer.md) | [0:08](media/copy-answer.mp4) | 在「窗边布光」里，想把白纸反射补光的方法带到自己的笔记。 |
| [用追问建议检验一个结论](lessons/followup.md) | [0:10](media/followup.mp4) | 「太阳越高，影子越短」听起来很直观。如果地面是斜坡，能否沿用刚才的解释？ |

### 02　分支与来源

把几种假设分开验证，再回到它们共同的出发点。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [从一条回答分出新的问题](lessons/branch.md) | [0:13](media/branch.mp4) | 已经知道影子长短和太阳高度角有关。若竖杆高一米，影子也长一米，太阳高度角是多少？ |
| [选中一个术语，单独开分支](lessons/sentence.md) | [0:10](media/sentence.mp4) | 回答说「太阳高度角越大，影子越短」。你想先弄清楚角度从哪里量起。 |
| [切换分支，接着写自己的草稿](lessons/draft.md) | [0:11](media/draft.mp4) | 刚写下「影长变成两米，」就想回去看一眼之前的条件。 |
| [从分支找回当初那条回答](lessons/source.md) | [0:06](media/source.mp4) | 已经在讨论反光纸距离，却忘了最初有没有要求固定手机。 |
| [把分支改成能看懂的名字](lessons/name-node.md) | [0:06](media/name-node.mp4) | 三个实验都用了白纸，只有其中一个研究白纸到杯子的距离。 |
| [折叠暂时用不到的分支](lessons/collapse.md) | [0:07](media/collapse.mp4) | 正在看曝光设置，暂时用不到「窗边布光」下面的几种补光方式。 |
| [删除一个确定不用的分支](lessons/delete-node.md) | [0:08](media/delete-node.mp4) | 已经合并拍摄笔记，想清掉刚建的空分支「反光纸距离」。 |

### 03　灵感与知识卡

随手记下问题，把有用的回答收好，需要时再取出来。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [用灵感胶囊接住临时问题](lessons/capsule.md) | [0:10](media/capsule.mp4) | 正在研究太阳下的影长，忽然想到「台灯下的影子也这样吗？」。 |
| [让胶囊只在这一问参考区域知识卡](lessons/reference.md) | [0:10](media/reference.mp4) | 「光与影」里已有一张影长知识卡。现在想问「两根铅笔的影子一样长吗？」。 |
| [发送前取消胶囊的参考卡](lessons/capsule-cancel.md) | [0:10](media/capsule-cancel.mp4) | 想把铅笔从室外移到灯下。已经选了平行光知识卡，临时想先试试不带参考。 |
| [把胶囊连同对话收进图谱](lessons/adopt.md) | [0:12](media/adopt.mp4) | 台灯和太阳都能照出影子。想把台灯实验收进「光与影」，以后再从这里分支。 |
| [收纳用过参考资料的胶囊](lessons/capsule-transfer.md) | [0:10](media/capsule-transfer.mp4) | 铅笔和台灯的胶囊借用过「光和影子」里的知识卡，现决定把这段问答保留下来。 |
| [撤回刚才的胶囊收纳](lessons/withdraw.md) | [0:10](media/withdraw.mp4) | 台灯实验刚放进「光与影」，但你想暂时搁置，还没在区域里继续发问。 |
| [删除不再需要的临时胶囊](lessons/capsule-delete.md) | [0:10](media/capsule-delete.mp4) | 废纸便签的想法不再需要，之前收纳的铅笔实验还要继续。 |
| [把一条完整回答提取成知识卡](lessons/extract.md) | [0:10](media/extract.mp4) | 希望以后搜「影子」时，能找到太阳高度角和铅笔影长之间的关系。 |
| [检索知识卡，跳回原回答](lessons/retrieve.md) | [0:10](media/retrieve.mp4) | 在计算角度的分支里，想找出起点关于影子的原始解释。 |
| [核对重复提取，清理知识卡](lessons/card-manage.md) | [0:10](media/card-manage.mp4) | 同一段铅笔影长的回答已经提取过。再提取一次后，想只删除卡片，留下原回答。 |

### 04　探索路径

在图里定位问题，比较独立起点，再找出它们的共同主题。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [沿高亮路径找来源，拖开挤在一起的节点](lessons/layout.md) | [0:13](media/layout.mp4) | 实验笔记里有「对照实验」和「调整步长」。要确认「随机种子」从哪段讨论分出来，再给两条路径留些空间。 |
| [用标题定位节点，跳回原对话](lessons/locate.md) | [0:11](media/locate.mp4) | 准备比较二阶方法和一阶方法，先找牛顿法的例子，再找梯度下降的更新步骤。 |
| [用「同级」另开一个独立起点](lessons/new-root.md) | [0:10](media/new-root.mp4) | 训练损失曲线出现震荡，已经在查学习率。另一个可能原因是样本数量，想从头单独讨论。 |
| [把多个起点归到同一个父主题](lessons/abstract.md) | [0:12](media/abstract.mp4) | 从「梯度下降」分出过「学习率」，现在想和「牛顿法」比较，又不想丢掉原来的学习率草稿。 |
| [把虚线建议改写成自己的问题](lessons/virtual.md) | [0:13](media/virtual.mp4) | 从「模型评估」向上找到「机器学习」。再把「特征工程」的建议改成房屋面积与房价的具体例子。 |
| [暂时收起旁支，再拖回主图](lessons/aside.md) | [0:12](media/aside.mp4) | 整理「实验记录」时，先收起「显存估算」。需要核对硬件条件，再把它拖回来。 |

### 05　联系、层级与融合

从原话判断两条线索有没有联系，决定怎样继续。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [从相同用词中找出两段相关的问答](lessons/automatic.md) | [0:10](media/automatic.mp4) | 损失曲线出现震荡。你记得在讨论小批量时也问过类似问题，想对照它与学习率过大的差异。 |
| [暂时忽略一组原话，再找回来](lessons/clue-ignore.md) | [0:10](media/clue-ignore.mp4) | 关于学习率和样本数量的两段原话都用了“震荡”。你还没想好它们之间是什么关系。 |
| [手动比较原话，保留有方向的联系](lessons/manual.md) | [0:13](media/manual.mp4) | 「梯度下降」和「优化方法」来自两个起点。想明确前者属于后者，供分类树使用。 |
| [修改已保留的联系和理由](lessons/link-edit.md) | [0:10](media/link-edit.mp4) | 两段话都描述训练波动。希望把笼统的相似改为类比，同时写清学习率和抽样各自怎样产生波动。 |
| [撤下联系，保留两端对话](lessons/link-withdraw.md) | [0:10](media/link-withdraw.mp4) | 两种训练波动的表象相似，但证据不足以支持之前的类比。 |
| [用包含关系生成知识层级](lessons/hierarchy.md) | [0:12](media/hierarchy.mp4) | 「优化方法」已经分别与「梯度下降」「牛顿法」保留了包含联系。现在试排一棵分类树。 |
| [手动把分散的笔记放进一个主题组](lessons/group.md) | [0:11](media/group.mp4) | 「随机种子」和「调整步长」来自不同分支，但做实验时需要一起检查。把它们组成「实验变量」。 |
| [根据问答内容寻找可归在一起的主题](lessons/grouping.md) | [0:13](media/grouping.mp4) | 「调参笔记」和「步长实验」都在问怎样根据损失曲线选择步长。看看这两段是否值得放在一起。 |
| [筛选关系网，追到每条线的原话](lessons/network.md) | [0:10](media/network.mp4) | 两条包含联系之外，「梯度下降」和「牛顿法」还有一条类比。它们的更新过程哪里相似？ |
| [从一段回答延伸，引用另一段的想法](lessons/extend.md) | [0:13](media/extend.mp4) | 从「学习率对照」继续问，想引用「批量对照」里的建议，比较每批 16 个和 64 个样本的结果。 |
| [用两段对话生成一份融合摘要](lessons/merge.md) | [0:12](media/merge.mp4) | 训练波动可能与学习率过高有关，也可能来自小批量抽样。想知道怎样分别验证。 |
| [消解融合，恢复两个来源的对话](lessons/dissolve.md) | [0:10](media/dissolve.mp4) | 在融合节点里已得到两步对照方案。现在回「抽样波动」单独研究批量大小，同时保留比较结果。 |

### 06　图示与内嵌网页

把文字变成一张能核对的图，或在回答里直接操作网页。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [把选中的几句话画成流程图](lessons/static-diagram.md) | [0:11](media/static-diagram.mp4) | 在回答中选中“核对入场人数 → 计算剩余名额 → 比较整组人数 → 确认能否入场”。这四步都要入图，回答里的其他内容不用带上。 |
| [同一段原文画成层级图和对照表](lessons/static-types.md) | [0:13](media/static-types.mp4) | 活动服务包括入口核验票证、场内帮助找座、出口归还手环。需要一张分工概览和一张值班对照表。 |
| [保存一张离线可打印的图](lessons/static-export.md) | [0:08](media/static-export.mp4) | 把整组入场的判断流程带到活动现场。即使现场没有网络，工作人员也能看到步骤。 |
| [在回答里试用交互网页](lessons/html-interact.md) | [0:12](media/html-interact.mp4) | 12 个座位已坐满 9 个。临时加入一名同伴后，原来的 3 人组还能一起入场吗？ |
| [对照 HTML 源码和预览](lessons/html-source.md) | [0:13](media/html-source.mp4) | 本组刚好 3 人，页面提示能够入场。检查代码是否允许刚好坐满，再回到原来的结果。 |
| [把网页移到右侧，拖出更多空间](lessons/html-dock.md) | [0:12](media/html-dock.mp4) | Mac 窗口变窄后，仍想同时看到入场规则和刚才选中的 3 人。 |

### 07　交互图解与案例讲解

在边界条件上检验分支，再用一个可转动的摩天轮研究周期。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [从一条回答生成交互图解](lessons/figure-create.md) | [0:11](media/figure-create.mp4) | 问“一场限 12 人，已经进了 9 人。新来的 3 人必须一起入场，能进去吗？”先读回答，再看模型怎样把余位和人数连起来。 |
| [看懂为什么没走另一条路](lessons/figure-lesson.md) | [0:11](media/figure-lesson.mp4) | 刚好空 3 个位置，3 人可以一起入场。只把人数改成 4，为什么就得整组等候？ |
| [检查审图依据，再重新讲解](lessons/figure-review.md) | [0:11](media/figure-review.mp4) | 还剩 3 个位置，刚好有 3 人需要一起入场。检查图里有没有把“刚好够”算进去。 |
| [在三维图中找到一个部件](lessons/figure-3d.md) | [0:12](media/figure-3d.mp4) | 问“摩天轮匀速转一圈用 12 秒，从最低点出发，几秒到顶？”在回答下点「图解」。这份示例用橙色标出要跟踪的座舱。 |
| [分清播放倍速和模拟周期](lessons/figure-time.md) | [0:13](media/figure-time.mp4) | 摩天轮的橙色座舱从最低点出发。比较周期 12 秒和 6 秒时，座舱在第 6 秒分别在哪里。 |
| [调过参数后，回到讲解的原始条件](lessons/figure-baseline.md) | [0:11](media/figure-baseline.mp4) | 摩天轮原来 12 秒转一圈，第二步解释了转过四分之一圈要 3 秒。把周期改成 6 秒后，这句话还能直接套用吗？ |
| [把图移到右侧，再全屏观察](lessons/figure-dock.md) | [0:10](media/figure-dock.mp4) | 把摩天轮停在第 3 秒，移到右侧再快进一次。带着这个时刻进入全屏，退出后回到原回答。 |
| [针对这张图追问，只改一个量](lessons/figure-ask.md) | [0:11](media/figure-ask.mp4) | 当前摩天轮每圈 12 秒。想保留起点，只把周期减半，然后检查第 3 秒的位置。 |
| [比较两个版本，恢复原条件](lessons/figure-history.md) | [0:10](media/figure-history.mp4) | 你保存过周期为 12 秒的摩天轮，又把它改成了 6 秒。现在要找回 12 秒那次的状态。 |
| [导出一张还能播放和调参的图](lessons/figure-export.md) | [0:11](media/figure-export.mp4) | 保存一张周期 12 秒的摩天轮图。断网打开后，先改成 8 秒，再恢复到导出时的状态。 |

### 08　报告与回放

先看这次研究留下什么问题，再沿时间线复查当时的判断。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [生成区域报告，回到结论的出处](lessons/bigbang-report.md) | [0:10](media/bigbang-report.mp4) | 在“到顶要多久”里先问从最低点到顶需要多久，再开“改变周期”和“改变起点”两个分支，各问一轮。想看自己改变了哪些条件。 |
| [从报告的盲点继续追问](lessons/bigbang-next.md) | [0:10](media/bigbang-next.mp4) | 从轮轴旁边出发，到顶需要四分之一圈还是四分之三圈？报告提醒还要看最初的运动方向。 |
| [核对最近的报告，补入新问答](lessons/report-refresh.md) | [0:12](media/report-refresh.mp4) | 铅笔影长实验原有三轮对话。写完报告后又补问了怎样整理测量表，想让报告也读到这一轮。 |
| [回放一条研究路径](lessons/replay.md) | [0:12](media/replay.mp4) | 同一个摩天轮问题分成“改变周期”和“改变起点”。想找回把一圈用时改为 24 秒的那一步。 |
| [回看一条联系如何改变](lessons/link-replay.md) | [0:10](media/link-replay.mp4) | 学习率与样本数量先被标为相似，后来改为类比，最终撤下。想知道改动发生在哪一步。 |

### 09　研究区域与数据

找到旧项目，把笔记带走，并在做大改动前留好备份。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [给研究区域换个名称](lessons/rename.md) | [0:06](media/rename.mp4) | 「摄影随手记」逐渐聚焦到在窗边给杯子拍照，想让主题更具体。 |
| [用关键词快速切换研究区域](lessons/search.md) | [0:06](media/search.mp4) | 已经积累了摄影、声学等多个主题，想回到之前的窗边布光实验。 |
| [导出适合阅读的区域笔记](lessons/markdown.md) | [0:06](media/markdown.mp4) | 想让同学在普通编辑器里读到窗边布光的讨论，不要求对方安装应用。 |
| [备份 Mac 上的对话数据](lessons/backup.md) | [0:09](media/backup.mp4) | 在搬动摄影研究资料前，保留包含原始问题、回答和分支的副本。 |
| [从备份恢复到目标 Mac](lessons/restore.md) | [0:09](media/restore.mp4) | 目标设备已有「迁移前临时笔记」，希望恢复到保存「窗边静物摄影」时的状态。 |
| [删除整个研究区域](lessons/delete.md) | [0:09](media/delete.mp4) | 已把需要保留的内容另存，准备清理「迁移前临时笔记」。 |

### 10　工作区与模型

调好外观，再决定每一种任务把材料交给哪个模型。

| 图文步骤 | 独立视频 | 本节案例 |
| --- | ---: | --- |
| [让工作区适合当前光线](lessons/theme.md) | [0:11](media/theme.mp4) | 暗房里整理照片，想在保留原对话的同时降低界面亮度。 |
| [控制操作说明出现的频率](lessons/hints.md) | [0:10](media/hints.mp4) | 准备第一次使用分支和图谱，想看懂新操作，又不想每次都看到长说明。 |
| [用 Mac 快捷键切换右侧面板](lessons/panels.md) | [0:08](media/panels.mp4) | 核对摄影回答的出处时，在知识卡和图谱之间来回查看。 |
| [接入自己的聊天模型](lessons/connect.md) | [0:09](media/connect.mp4) | 希望模型根据实际窗户方向和拍摄时间给出建议。 |
| [给专门的任务建立模型模板](lessons/template.md) | [0:09](media/template.mp4) | 平时只需要简短对话，整理摄影报告却需要更长的输入。 |
| [单独验证对话和结构化输出](lessons/probe.md) | [0:08](media/probe.mp4) | 摄影模板能普通聊天，还想确认它能按约定格式返回数据。 |
| [给区域报告指定另一套模型](lessons/assign.md) | [0:08](media/assign.mp4) | 聊天留在离线演示，生成摄影报告时单独使用「摄影笔记」。 |
| [复制模板，另存一套预算](lessons/duplicate.md) | [0:06](media/duplicate.mp4) | 摄影短问沿用现有上限，长篇总结需要更多输入空间。 |
| [检查别人分享的模板再导入](lessons/import.md) | [0:07](media/import.mp4) | 收到一份叫「短评」的无密钥配置，准备给摄影小组的短评任务用。 |
| [移除闲置的模型模板](lessons/remove-profile.md) | [0:06](media/remove-profile.mp4) | 摄影小组决定继续用原来的方案，不再使用「短评」。 |
| [检查 Mac 版本与自动检查选项](lessons/update.md) | [0:10](media/update.mp4) | 换机整理完资料后，想核对应用版本，并决定启动时是否检查更新。 |

<a id="faq"></a>
## 常见问题

### 想看视频但 GitHub 只显示文件名

点单节的 MP4 链接，选择下载或查看原文件。也可以下载仓库并解压，双击 docs/guide/index.html。要拷到其他设备，请保留整个 guide 文件夹。

### 为什么照着提问，结果与视频不同

视频在真实界面中操作独立示例数据，回答和模型回包按案例预先准备。产品自带的离线演示只提供固定内容。实际模型可能采用不同写法，按每节的结果提示核对即可。

### 找不到某个入口

本册按 Mac 1.13.6 的菜单名称编写。先核对版本和当前区域，等待回答完成，再看回答下方、选中文字后的工具条或右侧相应面板。

### 要不要先填密钥

看手册、操作随附样例、浏览已有数据和观看视频都不需要。接入真实服务时，先检查对应任务的接收地址、材料和费用。

### 想试删除、融合或恢复

使用独立的练习区域。涉及整库恢复时先核对备份，切勿在唯一副本上试。删除节点和取消一项建议的影响范围不同。

### 发给别人之前要检查什么

检查 Markdown、HTML、图片和所有分支内的文字与出处。数据库备份含私人对话，不适合作为公开案例。只在信任文件来源时运行交互式 HTML。

---

[返回项目首页](../../README.md)　·　[从第一节开始](lessons/region.md)
