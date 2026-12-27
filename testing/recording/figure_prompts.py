"""七个实测样本使用缩短版数学说明。离线回放时使用录制时的五句原文，仍逐字匹配请求。"""

BEFORE_EXPLANATIONS = {
    "gradient": "梯度下降 f(x)=curvature·x²/2，rate 学习率，x0 初值",
    "fourier": "方波奇次谐波叠加及128点DFT，terms 整数项数",
    "neural": "神经网络前向传播，ReLU 隐层和 sigmoid 输出",
    "function": '动态函数，顶层 expression 如 "a*sin(b*x)+c"，仅 x,a,b,c,pi,e、显式乘法与基础数学函数',
    "algorithm": "冒泡排序，顶层 values 数组2到16个数，direction 仅1升序或-1降序",
}


def use_recorded_descriptions():
    from services import figure_prompt

    figure_prompt._DETAILS = {**figure_prompt._DETAILS, **BEFORE_EXPLANATIONS}
    print("离线七例使用录制时的五条简短数学说明，按原文核对请求，不发起外部调用。", flush=True)
