"""MGL 与案例讲解共用规则 id。场景模型只给可检查的表达式。"""

LOGIC = """
MGL 2.0 优先规则（覆盖上面与之冲突的时轴或静态图表约定）
可计算的输入、数列、迭代、分支和模拟优先用 logic，禁止写死结果或用固定动画冒充计算。关系图、原始统计表和纯几何动画可沿用原格式。
顶层保留 title,goal,guide,review,controls。使用 logic 必须写 mel，省略 decisions、companions。流程用 kind="flow" 加 nodes、edges，每条规则带 node 下标，各输入下相邻步骤同节点或有向边连通。数列优先 kind="chart"，省略 values/labels，本地绘制数值、下标和标记。空间模型 kind="scene" 加 duration、objects，几何须绑定状态，readings 也可用状态。事件自动插值，不必写 t 动画。
scene 数列必须用集合模板，禁止逐个列举。如 {"id":"samples","name":"数据","type":"box","repeat":"series","height":"value"} 从零面起。其他实体用 repeat:"series" 配 pos、size 等公式，index 为下标，value 为该项值，省略 pos 自动居中排列。指针和背景按 length 计算。仅需编辑数列时 controls 可为空。
logic 最小完整示例 {"state":{"remaining":3},"derive":{},"rules":[{"id":"finish","when":"remaining<=0","stop":true},{"id":"advance","when":"remaining>0","set":{"remaining":"remaining-1"}}]}。请按问题定义变量、条件与结果。每份 logic.rules 必须至少含一条布尔值 "stop":true，写入完成标志或在讲解中说已结束都不能代替它。初值已满足终点时直接停止。所有终点也要有同 id 的 mel.rules。
有数列加 logic.series 数字数组（1至32项），需升序才加 ordered:true。可加 markers 对象，键为指示下标的变量名，值为中文标记名（至多5个）。controls 表示可修改的标量，与数列数值对比的控件加 range:"series"，范围随数据扩大。分类条件用 {"key":"mode","label":"条件","options":["选项甲","选项乙"],"initial":0}，2至16项。表达式按从0起的编号判断。
公式仅用上述白名单，另可比较 < <= == != >= > 得 1 或 0，多条件相乘表示且，select(条件,真值,假值) 两边都会计算。名称不能重复，避开保留字 t,p,i,n,u,v,at,tick,length,series,after 及函数名。tick 从0起每更新一次加1。length 为数列长度。at(下标) 从0读取数列，须确保整数且不越界。状态初值只引用控件、tick、length、数列或其他初值。每轮先计算 derive，再按书写顺序取首个 when 非零的规则，缺省 when=1。每个规则读取同一个更新前快照，set 并行改 state，不改 derive 或控件，可另写 swap:[下标式,下标式] 或 write:[下标式,值式]。省略 set 表示不修改。stop:true 在本次更新后结束，其他规则默认继续。数值模拟可用 repeat:1至64 合并同规则连续微步，位置速度等按步长更新。先检查初态、边界和最后一步。优先写互斥的 stop:true 终止条件，推进规则必须改变状态或数列，等待要显式依赖 tick。终止本身也占一个事件，总共最多96个，省略 limit。避免在 derive 内访问可能越界的索引，应先用优先终止规则保护后面的 at，或 clamp 下标。所有说明使用中文。
"""

STORY = """
有 logic 时，mel 必须按如下格式覆盖所有规则，包括初值未走到的分支。不重复写程序或固定时间，禁止把输入数字或结论写死。
格式 {"given":"可变的初始条件","aim":"验证目标","rules":{"规则id":{"title":"步骤名","clue":"当下证据","why":"为什么满足这个条件，有什么依据","result":"执行后的实际变化或结论","otherwise":"为何不走另一分支，什么条件才走它","focus":["部件id"]}}}。rules 的键必须与 logic.rules 的 id 一一对应。scene 的 focus 每条列1至5个真实可见的部件 id，chart 和 flow 省略 focus。
使用 {变量名} 插入本次执行前的控件、state、derive、tick、length，{series} 插入当前数列。分类控件的变量占位符会自动显示对应选项文字。{after.状态名}、{after.series} 插入更新后的值，after 不可用派生量。花括号内只放真实名称，不放运算式或下标。given 写出输入占位符，有数列用 {series}。每条规则必须包含真实占位符，结合当下数据说明因果，避免在模板中引用上一个固定案例。title 最多32字，其他字段各用一句短句。"""

LOGIC += """
可实测比较的实验优先给1至2道先猜再验证的题，分别只改变一个因素，不能为了出题虚构量。logic.probes 数组示意 [{"id":"trial","rule":"实际执行的规则id","left":"左侧量名","right":"右侧量名","unit":"单位","inputs":{},"drag":"控件名"}]。id 用英文标识。左右量必须是同单位的两个真实 state/derive/控件名，使用最终读数，且画面运动、观测和读数引用同一公式。inputs 可固定部分控件，drag 可省略或用另一个连续控件，拖动后释放播放，初帧须能观察到变化。若两量恰为画面中从零计时且不晚于 duration 的事件秒数，可加 timed:true 逐个显现，其他量省略。rule 在本题所有输入下必须能触发。连续运动用时间 t 或 p 插值，勿为画动画把一个逻辑步骤切成大量小步。确需连续积分时规则可加 presentation:"motion"，有独立意义的迭代用 "step"。
"""
STORY += """
若有 logic.probes，必须同时提供 mel.predictions，按实验 id 一一对应，例如 {"trial":{"prompt":"提问，不提示结论","labels":["甲的观测量","乙的观测量"],"reasons":{"lt":"猜甲小的直觉理由","eq":"猜相等的直觉理由","gt":"猜甲大的直觉理由"}}。每个理由都用假设语气，绝不标记答案。可另加 reflect 对象，按 lt、eq、gt 各写一个针对该理由的简短反问，以问号结束。比较和判分只由本地公式完成。clue 和 result 只陈述本轮事实，若大小关系随参数变化，用两个数值占位符展示，不预写方向。"""
