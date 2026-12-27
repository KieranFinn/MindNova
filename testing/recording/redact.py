"""测试日志只保留可读内容，处理头字段、命令参数和常见带引号的设置项。"""
import re

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
NAME = r"(?:api[_-]?key|access[_-]?token|secret|password|authorization|credential)"
# 等号和冒号前允许供应商前缀。只有独立的命令参数会接空格和值，测试名称中的单词不算。
FIELD = re.compile(
    rf"""(?ix)(?P<key>(?:{NAME}["']?[ \t]*[=:][ \t]*|(?<!\w){NAME}[ \t]+))"""
    r"""(?P<value>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|"""
    r"""(?:Bearer|Basic)\s+[^\s"',;}]+|[^\s"'<>;,}]+)""",
)
TOKEN = re.compile(r"\b(?:sk|ds)-[A-Za-z0-9_-]{12,}\b")
AUTH = re.compile(r"""(?i)\b((?:Bearer|Basic)\s+)[^"'\s,;}<>]+""")


def _cover(match: re.Match) -> str:
    symbol = match["value"][0] if match["value"][0] in ('"', "'") else ""
    return match["key"] + symbol + "[已遮盖]" + symbol


def clean(text: str) -> str:
    text = ANSI.sub("", text).replace("\r\n", "\n").replace("\r", "\n")
    return TOKEN.sub("[已遮盖]", AUTH.sub(r"\1[已遮盖]", FIELD.sub(_cover, text)))


_PRIVATE = re.compile(NAME + "$", re.IGNORECASE)


def clean_json(value, transform=clean):
    """先清理字段，再序列化，保留引号、换行和普通字段的原类型。"""
    if isinstance(value, dict):
        return {transform(k): "[已遮盖]" if _PRIVATE.search(k) else clean_json(v, transform) for k, v in value.items()}
    if isinstance(value, list):
        return [clean_json(v, transform) for v in value]
    if isinstance(value, str):
        return transform(value)
    return value


_MAC_TEMP = re.compile(r"(?:/private)?/var/folders/[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+/T/+")
_HOME = re.compile(
    r"""(?:/Users/|(?<![\w.-])/home/|[A-Za-z]:[\\/]Users[\\/])[^\\/:"'\n<>]+(?=[\\/:"'\n<>]|$)""",
    re.IGNORECASE,
)


_PYTEST = re.compile(r"(?<=pytest-of-)[^\s/\\]+(?=[/\\])")
_OWNER = re.compile(r"(?<=\s)(\d{1,10}[ \t]+)\S+([ \t]+\d+[ruw]\s+(?:IPv[46]|unix|REG)\b)")


def portable(text: str) -> str:
    """仅修改导出件中的主目录、pytest 临时目录和端口占用者。原记录保持不变。"""
    text = _HOME.sub("~", _MAC_TEMP.sub("$TMP/", text))
    text = _PYTEST.sub("tester", text)
    return _OWNER.sub(r"\1[用户]\2", text)
