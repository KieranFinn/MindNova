"""只判断用户是否明确允许修改附带图的参数。问题主题不参与本地选图。"""
import re

_DO_NOT_CHANGE = re.compile(
    r"(?:请勿|别|勿|不(?:要|用|必|需|许|希望)|无需|禁止|免于).{0,8}(?:调|改|变|动|更新|设|切换|增|减)|"
    r"(?:只|仅)(?:是|要|需|想)?(?:解释|说明|分析|问|看|了解|告诉)|(?:参数|设置|图示)(?:都|保持)?不变|"
    r"(?:don['’]t|do not|without|never)\s+(?:edit|change|modify|update|adjust|set)|(?:only|just)\s+explain", re.I,
)
_ASK = re.compile(
    r"为什么|为何|什么原因|怎么会|会怎样|会如何|会发生|能否解释|是否|是多少|有没有|意味着|如何|怎么调|如何改|"
    r"如果|假如|假设|要是|解释|分析|原因|问题|吗[？?]?$|"
    r"\b(?:why|what|how|if|explain|describe|analyze)\b", re.I,
)
_REQUEST = re.compile(
    r"切到|模拟|调|改|换|设|增|提[高升]|减|降|放大|缩小|翻倍|乘|[=×]|变[成为]|升序|倒序|重置|加[到至上]|"
    r"\b(?:set|change|increase|reduce|decrease|double|multiply|adjust|modify|update|lower|higher|reset)\b", re.I,
)
_THEN = re.compile(r"(?:并且?|然后|再|同时|顺便)(?:请)?(?:说明|解释|告诉|分析|说说|讲讲)|\band (?:then )?explain\b", re.I)


def edit_request(question: str) -> str:
    """只解释时保留现场。复合请求逐句判断，例如“将学习率调成 0.2 并解释为什么”。"""
    commands = []
    for clause in re.split(r"[,，。;；！？!?\n]", question):
        action = _THEN.split(clause, maxsplit=1)[0].strip()
        if not action or _DO_NOT_CHANGE.search(action) or _ASK.search(action):
            continue
        if _REQUEST.search(action):
            commands.append(action)
    return "，".join(commands)


_VETO = re.compile(
    r"不(?:作|做|再|必|需|用|要|能|会|想|可|允许|需要|进行|实际|直接|做任何|做出)?"
    r"(?:调整?|修改|更改|改|动|变动|变更|改变|更新|设置|增加?|减|提升|降低|放大|缩小|重置|切换)"
    r"|(?:无须|避免|切勿|无需|别|不用|禁止|请勿|无需做任何|不做任何).{0,12}(?:调|改|动|变|更新|增|减|操作)"
    r"|(?:不要|无需|不执行|不做|禁止|不允许).{0,8}(?:操作|写入|应用|更动|修改)"
    r"|\b(?:no (?:edits?|changes?|adjustments?)|unchanged|leave .{0,20} alone|read[ -]?only)\b", re.I,
)
_PLAIN = re.compile(r"^(?:请|我想|我只想)?(?:只|仅)(?:需|用|想|要)?(?:解释|分析|描述|说明|回答|告诉|聊|看|了解)")


def commands(question: str) -> str:
    """例如“只解释，不修改”不授权。“只改初速，质量不变”仅授权前半句。"""
    candidates = edit_request(question).split("，")
    return "，".join(clause for clause in candidates if clause and not _VETO.search(clause) and not _PLAIN.search(clause))
