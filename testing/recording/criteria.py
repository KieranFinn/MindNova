"""知识图谱验收的证据入口。每一项均要求同一综合运行内的全部指定证据，缺一项就不标通过。"""

SECTIONS = {
    "A": "起点与虚节点", "G": "星图", "M": "融合",
    "C": "胶囊和上下文", "P": "呈现与设置", "S": "中断与恢复",
}

# 每个条件绑定录像标题、原生章节、单测名称前缀或场景编号。标题与用例改名后必须重新核对。
CRITERIA = [
    ("A01", "添加同级起点后，从全部起点寻找共同主题。采用后保留原路径和草稿。",
     "v 多个同级起点一起归纳", "n 添加同级起点后", "v 旧窗口不能把未展示", "v 在手机上取消抽象"),
    ("A02", "单起点抽象产生虚线候选。Tab 和 Enter 补全后仍需自己发送，回答完再确认关联。",
     "v 单起点抽象后", "n 虚影用 Tab", "n 回答完成仍是虚节点", "v 采用归纳和确认关联都已写入"),
    ("A03", "停止生成或写入失败时保留原图，迟到的结果不抢走正在写的草稿。",
     "v 模型还在生成，用 Esc", "v 抽象写入失败时", "v 从灵感胶囊抽象没存成", "v 确认写入被拒绝"),
    ("A04", "确认后立刻刷新，先读到旧的虚线也能恢复已确认的状态，不重复写入。",
     "v 确认后立刻刷新", "v 旧的区域和胶囊清单后到", "v 融合窗口已打开时收到轮次"),

    ("G01", "侧栏直接显示星图。布局切换不改变当前对话，也不创建其他视图数据。",
     "v 单一节点仍能开新思路", "v 图谱工具栏只有一行", "v 全屏与侧栏只保留单行工具"),
    ("G02", "定位自由区分支、手动缩放和重选时保留原来的思路与视野。",
     "v 星图定位自由区子节点", "v 左树重选只找回画布外的当前点"),
    ("G03", "旧库中的图谱分组与联系仍能回放，新版本不再提供旧接口。",
     "b retired_graph_commands_are_absent", "b h06_vectors_choose", "b export_and_report_preserve_merge_without_relation_service"),

    ("M01", "拖动临界时间、换目标、按 Esc 或取消不误触。触屏和键盘也可以操作。",
     "v M01 提前一毫秒", "v 融合：没停够", "v 融合：手机和键盘", "n 拖动两片叶子融合"),
    ("M02", "只发送勾选的片段，融合后的首问和分支只读摘要，仍可返回原话。",
     "v M02 双侧收窄", "b narrowing_the_two_sources", "b the_new_node_and_its_branches", "b merging_grows_a_new_node"),
    ("M03", "两窗口并发、过期草稿和重复请求只允许一组融合生效。无关操作可继续。",
     "v M03 另一窗口", "b different_intents_sharing", "b two_windows_only_one", "b the_same_request_never_pays"),
    ("M04", "冻结期间拦住旧窗口重试、改名、删除祖先和从后代删除知识卡。已有分支仍可用。",
     "v 融合：拖上去停", "b sources_are_read_only", "b old_window_can_recover"),
    ("M05", "消解后来源可以继续聊，融合节点和后代保留。删除来源后只留下有效引用。",
     "b after_dissolution_and_deletion", "b deleting_a_source_keeps", "v 融合：拖上去停"),

    ("C01", "撤回保留原编号。最近列表满时不丢弃其他胶囊，独立区也不受影响。",
     "v C01 拖入后", "v 超过 20 条仍可按标题和正文找回", "b c01_default_root_hand_off", "b c01_staying_aside", "n 撤回前可以取消"),
    ("C02", "旧知识卡引用请求在计费前拒绝。收纳带旧引用的胶囊需确认，历史对话仍按归属隔离。",
     "v 查找旧胶囊不改变最近顺序", "v 搜索失败可重试，旧清单取回前重新核对归属",
     "b retired_endpoints_and_legacy_preferences", "b legacy_reference_submission_is_rejected",
     "b only_legacy_references_require_confirmation", "b legacy_omission_still_blocks_dependent_turns"),
    ("C03", "预估不调用模型，实际发送内容与小票一致，旧记录和重新进入都可读。",
     "v 监督条：发之前", "b the_endpoint_only_looks", "b what_is_promised_is_what_is_sent",
     "b every_way_of_reading", "b old_receipts_stay"),

    ("P01", "图示需确认，导出可取消。包含特殊字符的单个文件断网可读，不执行脚本。",
     "v P01 · 先确认再保存", "n 图示要先确认", "b only_confirmed_selection_is_sent", "a GRAPH-P01"),
    ("P02", "说明文字遵守三档设置。隐藏抽屉不算已读，完全退出和重启后仍能恢复与重置。",
     "v 说明文字：永不", "v 说明文字：手机上", "v 三 · 恢复设置后重置", "n 重置后当前图谱恢复说明"),
    ("P03", "复制模型模板、切换地址、分配能力和删除模板时，密钥不串用，失败保留可用设置。",
     "v P03 连接隔离", "b copy_change_address", "b failed_probe_does_not", "b no_remote_embeddings", "n 只复制离线演示"),

    ("S01", "在模型输出、写入和提交后中断，不留半个融合或永久锁，重启不会重复付费。",
     "a FAULT-S01", "v 融合：写好的那一刻", "r quitting_halfway", "b a_restart_in_the_middle"),
    ("S02", "旧库连续升级两次，核对删除、回撤、冻结、演化末帧和备份恢复后的数据。",
     "a FAULT-S02", "n 设置备份只允许主窗口", "n 重启引擎后打开原胶囊"),
]
