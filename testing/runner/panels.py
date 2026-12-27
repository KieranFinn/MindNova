"""把压力、随机探索、模型回放和功能证据显示在同一份离线报告里。"""
from html import escape

LABELS = {
    "baselineLayoutMs": "200 节点随机树排版", "baselineSwitchMs": "200 节点切换中位数",
    "openBrowserMs": "打开浏览器", "loadNodesMs": "读取节点", "inputToRenderMs": "输入到画面刷新",
    "layoutColdMs": "首次排版", "layoutHotMs": "重复排版", "switchMs": "切换节点",
    "replayOpenMs": "打开回放", "seekMs": "回放跳转", "framesBuildMs": "构建回放帧",
    "frameSeekMs": "定位历史帧", "relationPreviewMs": "预览联系", "firstDeltaMs": "首段回答",
    "endMs": "回答完成", "saveMs": "保存并读回", "backupMs": "备份", "restoreMs": "恢复",
    "historySteps": "历史步数", "domNodes": "主图 DOM 元素", "replayDomNodes": "回放 DOM 元素",
    "peakRssMiB": "进程树峰值", "positionDriftPx": "位置偏差", "sampledCpuMs": "CPU 采样累计",
    "dbBytes": "数据库大小", "walBytes": "写前日志大小", "artifactBytes": "产物大小",
}


def _value(value: object) -> str:
    return escape(str(value))


def _stats(report: dict) -> str:
    plan = report["plan"]
    performance = report.get("performance", {})
    stats = performance.get("stats", {})
    if not stats:
        return ""
    lines = []
    for name in list(LABELS) + sorted(set(stats) - LABELS.keys()):
        if name not in stats:
            continue
        sample = stats[name]
        unit = next((u for key, u in [("Ms", "ms"), ("Px", "px"), ("MiB", "MiB"), ("Bytes", "B")] if name.endswith(key)), "")
        caption = _value(LABELS.get(name, name))
        cells = "".join(f"<td>{_value(sample[key])}</td>" for key in ("count", "p50", "p95", "max"))
        lines.append(f'<tr><td>{caption} <small>{unit}</small></td>{cells}</tr>')
    device = performance.get("device", {})
    heading = (f'{_value(plan["nodes"])} 个节点 · 深度 {_value(plan["depth"])} · 种子 {_value(plan["seed"])}'
               f' · {_value(device.get("cpu", ""))} · {_value(device.get("ramMiB", ""))} MiB'
               f' · {_value(performance.get("baseline", {}).get("samples", 0))} 次独立完成')
    return (
        f'<h2>压力与响应时间</h2><div class="box wide"><p>{heading}</p>'
        f'<p class="muted">{_value(performance.get("sampling", ""))}</p>'
        '<table><tr><th>指标</th><th>样本量</th><th>中位</th><th>P95</th><th>最大</th></tr>'
        + "".join(lines) + "</table></div>"
    )


def _exploration(plan: dict) -> str:
    more = plan.get("exploration", {})
    if not more:
        return ""
    return (
        f'<h2>随机探索</h2><div class="box"><p>种子 {_value(plan["seed"])} · {_value(plan["platform"])}'
        f' · 计划 {_value(plan["steps"])} 步 · 非法操作概率 {_value(round(plan["illegalRate"] * 100, 2))}%</p>'
        f'<p>包含缩减共 {_value(more["attempts"])} 次尝试，执行 {_value(more["actionsIncludingReduction"])} 步，'
        f'保留 {_value(more["shortest"])} 步。动作与调度记录见 <code>repro.json</code>。</p></div>'
    )


def _replay(report: dict) -> str:
    if report["plan"]["mode"] != "replay":
        return ""
    rows = []
    for case in report["cases"]:
        data = case.get("transport", {})
        rows.append(
            f'<p>匹配 {_value(data.get("consumed", 0))}/{_value(report["plan"]["physicalRequests"])} 次，'
            f'错序或缺失 {_value(data.get("misses", "未知"))} 次，未消费 {_value(data.get("unused", "未知"))} 份。</p>'
        )
    return (
        '<h2>模型样本回放</h2><div class="box">' + "".join(rows)
        + '<p>在新库核对合成案例的请求指纹和响应处理。该结果无法说明在线模型目前的可用性或质量。</p></div>'
    )


def _matrix(covered: dict) -> str:
    features = covered.get("features")
    if not features:
        return ""
    labels, names = covered.get("dimensions", {}), covered.get("names", {})
    labels = labels or {name: name for name in next(iter(features.values()))}
    header = "".join(f"<th>{_value(v)}</th>" for v in labels.values())
    words = {"passed": "通过", "failed": "失败", "unverified": "未测", "none": "未登记"}
    rows = []
    for key, row in features.items():
        cells = "".join(f'<td class="{_value(row.get(d, ""))}">{words.get(row.get(d), "未知")}</td>' for d in labels)
        rows.append(f'<tr><th scope="row">{_value(names.get(key, key))}</th>{cells}</tr>')
    return (
        '<details><summary>逐项查看证据</summary><div class="wide">'
        f'<table><tr><th>功能</th>{header}</tr>{"".join(rows)}</table></div></details>'
    )


def extra(report: dict) -> str:
    return _stats(report) + _exploration(report["plan"]) + _replay(report) + _matrix(report.get("coverage", {}))
