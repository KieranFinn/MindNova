"""构造独立的模型返回值。只有测试选择输入，应用不推测关键词或题材。"""
from copy import deepcopy

# 名称、题目、参数、用户输入、追问、更新值、标签、范围、默认值、公式。
CASES = {
    "gradient": ("请演示梯度下降与学习率变化", "rate", .1, "把学习率调大十倍", 1,
                 "学习率 η", .01, 2, .2, "4 * pow(1-rate, floor(t))"),
    "solar": ("看看三维太阳系的行星轨道", "earthMass", 2, "把地球质量增加十倍", 20,
              "地球质量", .1, 100, 1, "3*cos(t*sqrt(1+earthMass/100))"),
    "fourier": ("用傅里叶变换叠加波形", "terms", 3, "把谐波项数改为 7", 7,
                "谐波项数", 1, 16, 5, "sin((2*terms-1)*t)/(2*terms-1)"),
    "neural": ("请可视化神经网络前向传播", "weight", 1, "把权重改为 -2", -2,
               "权重 w₁", -5, 5, 1, "1/(1+exp(-weight*t))"),
    "network": ("给我一张知识关系网络", "distance", .7, "把节点间距调整到 1.3", 1.3,
                "节点距离", .5, 1.5, 1, ""),
    "function": ("演示动态函数的参数变化", "a", 1.5, "把 a 改成 2", 2,
                 "a", .1, 5, 1, "a * sin(t)"),
    "algorithm": ("请逐步演示冒泡排序算法", "direction", 1, "把方向改成降序", -1,
                  "方向", -1, 1, 1, "select(direction>0, min(t,1), max(1-t,0))"),
    "custom": ("自定义交互图示，画一张相位花环", "a", 3, "把 a 改成 6", 6,
               "a", 1, 8, 2, "cos(t)*(2+sin(a*t))"),
}


def description(key):
    _, control, _, _, _, label, low, high, initial, formula = CASES[key]
    if key == "network":
        return {"kind": "network", "title": "位置与运动", "nodes": ["位置", "位移", "速度", "方向"],
                "edges": [[0, 1], [1, 2], [1, 3]], "review": "按位移与速度的联系逐项核对，方向另作比较。"}
    params = [{"key": control, "label": label, "min": low, "max": high, "initial": initial,
               "step": 2 if key == "algorithm" else 1 if key in ("custom", "fourier") else .01}]
    position = [formula, .7, 0]
    if key == "solar":
        params.extend([{"key": k, "label": title, "min": lo, "max": hi, "initial": 1, "step": .01}
                       for k, title, lo, hi in [("velocity", "地球初速", .5, 1.35), ("speed", "时间倍率", .1, 10)]])
        angle = "(t*velocity*speed*sqrt(1+earthMass/100))"
        position = ["3*cos" + angle, "3*sin" + angle, 0]
    if key == "custom":
        position[1] = "sin(t)*(2+sin(a*t))"
    return {"kind": "scene", "title": label + "与标记位置", "guide": "改变" + label + "，比较起点与两秒后的横坐标。",
            "review": "已核对运动公式、时间变量、参数边界和读数。", "duration": 8, "controls": params,
            "objects": [{"id": "origin", "type": "box", "name": "参考原点", "size": .3},
                        {"id": "marker", "type": "sphere", "name": "标记点", "size": .4, "pos": position}],
            "readings": [{"label": "横坐标", "value": position[0]}]}


_STEPS = [
    {"title": "参考点", "at": 0, "focus": ["origin"], "clue": "参考原点", "why": "先固定零点才能比对同一坐标。",
     "result": "原点横坐标为零", "reject": [{"label": "移动原点", "reason": "移动参照会混入额外位移。"}]},
    {"title": "第一次采样", "at": 1, "focus": ["marker"], "clue": "第1秒", "why": "将第一秒代入当前公式记录标记位置。",
     "result": "得到第一处位置", "reject": [{"label": "只看零点", "reason": "零点本身没有记录运动变化。"}]},
    {"title": "再次采样", "at": 2, "focus": ["marker"], "clue": "第一处位置", "why": "用第二次的位置减去第一次的位置判断这一秒的变化。",
     "result": "得到两个位置之差", "reject": [{"label": "两次相加", "reason": "位置相加不能给出这一秒的变化量。"}]},
]


def explanation(key):
    steps = deepcopy(_STEPS)
    if key == "network":
        for i, step in enumerate(steps):
            for field in ("at", "title", "focus"):
                step.pop(field)
            step["node"] = i
        steps[1]["reject"] = [{"to": 3, "reason": "此处比较的是数值变化，还不能只按方向作出结论。"}]
    return {"given": "固定参考原点，比较第1秒和第2秒的标记点位置。", "aim": "确定一秒内的位置变化", "steps": steps}


def quantitative(key):
    """数值回归也用模型可以提供的字段，所有公式只在测试中使用。"""
    scene = description(key)
    if key == "network":
        return scene
    marker = scene["objects"][1]["pos"]
    controls = scene["controls"]
    if key == "gradient":
        controls.extend([
            dict(key="curvature", label="曲率", min=.1, max=2, initial=1.5),
            dict(key="x0", label="初值", min=-6, max=6, initial=4),
        ])
        scene["vars"] = {"factor": "1-rate*curvature"}
        marker[0] = "x0*pow(factor,floor(t))"
        scene["readings"].append({"label": "每一步的倍率", "value": "factor"})
    if key == "solar":
        controls[1]["label"] = "初始速度"
        scene["vars"] = {
            "ratio": "5.97/1989000", "total": "1+earthMass*ratio",
            "axis": "1/(2/.98331 - velocity^2*(2/.98331-1)*(1+ratio)/total)",
            "period": "365.257*sqrt(axis^3*(1+ratio)/total)",
            "angle": "tau*12*t*speed/period",
        }
        marker[:2] = ["3*cos(angle)", "3*sin(angle)"]
        scene["readings"].extend([
            dict(label="周期", unit="天", value="period"),
            dict(label="相对质量", value="earthMass*ratio"),
            dict(label="总质量变化", unit="%", value="100*(total/(1+ratio)-1)"),
        ])
    if key == "fourier":
        controls.append(dict(key="frequency", label="频率", min=.1, max=5, initial=1))
        scene["vars"] = {"harmonic": "2*terms-1", "freq": "harmonic*frequency"}
        marker[0] = "sin(t*freq)/harmonic"
        scene["readings"].extend([
            dict(label="谐波次数", value="harmonic"),
            dict(label="谐波频率", unit="Hz", value="freq"),
        ])
    if key == "neural":
        controls.extend([dict(key=k, label=label, min=-5, max=5, initial=1)
                         for k, label in [("input", "输入"), ("bias", "偏置")]])
        marker[0] = "max(0,weight*input+bias+t)"
        scene["readings"].extend([
            dict(label="激活一", value="max(0,weight*input+bias)"),
            dict(label="激活二", value="max(0,.25-input)"),
            dict(label="激活三", value="max(0,input+bias)"),
        ])
    scene["readings"][0]["value"] = marker[0]
    return scene
