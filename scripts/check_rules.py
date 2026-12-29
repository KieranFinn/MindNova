#!/usr/bin/env python3
"""工程规矩检查：DESIGN.md 里能让机器检查的规矩，都在这里检查。

    python3 scripts/check_rules.py          # 检查整个项目
    python3 scripts/check_rules.py 某个目录   # 检查别处，测试用

只用标准库，不用装任何东西。每条规矩的原因，见 DESIGN.md 第 8 节。
"""

import ast
import re
import sys
from pathlib import Path
from typing import Callable, Iterator

MAX_LINES = 400
# 旧数据迁移是一次性代码，拆开反而更难核对
LONG_FILES = {"backend/infra/migration.py"}
SKIPPED_DIRS = {"node_modules", ".venv", "__pycache__", "dist", "archive", "artifacts", "build", "test-results", "playwright-report"}

COLOR = re.compile(r"#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(|:\s*(?:white|black)\b")
Z_INDEX = re.compile(r"z-?index:\s*-?\d", re.IGNORECASE)
ANY_TYPE = re.compile(r"[:<,|&]\s*any\b|\bas any\b")
DOM_ACCESS = re.compile(r"\bdocument\.|\.innerHTML\b|dangerouslySetInnerHTML")
# 只有这几处必须直接碰页面：挂载入口、整页换主题、看自己是不是在应用窗口里、读取选中的文字
DOM_ALLOWED = {
    "frontend/src/main.tsx",
    "frontend/src/shared/theme.ts",
    "frontend/src/shared/shell.ts",
    "frontend/src/features/conversation/SelectionToolbar.tsx",
}
ENTER_KEY = re.compile(r"key\s*===?\s*['\"]Enter['\"]|keyCode\s*===?\s*13")
PAID_CALL = re.compile(r"\b(?:predictIntent|getFollowUps|extractKnowledge|generateBigBang|previewAbstraction|distillMerge|applyMerge|sendMessage|testModelSettings|testModelProfile|generateDiagram|illustrateAnswer|teachFigure|generatePractice|judgeRelations|nameGroups)\(")

# 后端各层能引用哪些项目内的包；箭头只能朝里指，domain 谁也不依赖
ALLOWED_IMPORTS = {
    "domain": {"domain"},
    "services": {"services", "domain"},
    "infra": {"infra", "domain", "app.config"},
    "web": {"web", "services", "domain", "app.deps", "app.deps_study"},
}
PROJECT_PACKAGES = {"app", "domain", "infra", "services", "web", "scripts", "tests"}
# 框架和驱动只许出现在它们自己那一层
FRAMEWORKS = {
    "domain": {"fastapi", "starlette", "pydantic", "sqlalchemy", "openai", "httpx", "httpx2"},
    "services": {"fastapi", "starlette", "pydantic", "sqlalchemy", "openai", "httpx", "httpx2"},
    "infra": {"fastapi", "starlette"},
    "web": {"openai", "httpx", "httpx2"},
}

Finding = tuple[str, int, str]


def sources(root: Path, folder: str, *suffixes: str) -> Iterator[tuple[str, str]]:
    for path in sorted((root / folder).rglob("*")):
        relative = path.relative_to(root)
        if path.is_file() and path.suffix in suffixes and not SKIPPED_DIRS & set(relative.parts):
            yield relative.as_posix(), path.read_text(encoding="utf-8")


def without_comments(text: str) -> str:
    """把注释换成等长空白，行号不变。字符串里的 // 前面不会是空白或行首，网址因此不受影响。"""
    blank = lambda match: re.sub(r"[^\n]", " ", match.group())  # noqa: E731
    return re.sub(r"(?m)(?:^|(?<=\s))//.*$", blank, re.sub(r"/\*.*?\*/", blank, text, flags=re.S))


def matches(files: Iterator[tuple[str, str]], pattern: re.Pattern[str], message: str, skip: set[str] = frozenset()) -> Iterator[Finding]:
    for name, text in files:
        if name in skip:
            continue
        code = without_comments(text)
        for match in pattern.finditer(code):
            yield name, code.count("\n", 0, match.start()) + 1, message


def file_length(root: Path) -> Iterator[Finding]:
    for folder in ("backend", "desktop", "windows", "android", "frontend/src", "frontend/tests", "frontend/e2e", "scripts", "testing"):
        for name, text in sources(root, folder, ".py", ".ts", ".tsx", ".mjs", ".css", ".swift", ".c", ".cs", ".kt"):
            lines = text.count("\n") + 1
            if lines > MAX_LINES and name not in LONG_FILES:
                yield name, lines, f"文件超过 {MAX_LINES} 行，按职责拆开"


def frontend(root: Path, *suffixes: str) -> Iterator[tuple[str, str]]:
    return sources(root, "frontend/src", *suffixes)


def colors(root: Path) -> Iterator[Finding]:
    tokens = {"frontend/src/styles/tokens.css"}
    return matches(frontend(root, ".css", ".ts", ".tsx"), COLOR, "颜色只能写在 styles/tokens.css，这里用 var(--名字)", tokens)


RULED = re.compile(r"(?<![\w-])(?:(?:padding|margin)(?:-(?:top|right|bottom|left))?|(?:row-|column-)?gap|font-size|border-radius):\s*([^;{}]+)")


def ruler(root: Path) -> Iterator[Finding]:
    """间距、字号、圆角只用 tokens.css 里的那几档。1 像素的细线除外。"""
    for name, text in frontend(root, ".css"):
        code = without_comments(text)
        for match in RULED.finditer(code):
            if not name.endswith("/tokens.css") and re.search(r"(?<![\w.-])-?(?!1px\b)[\d.]+px\b", match.group(1)):
                yield name, code.count("\n", 0, match.start()) + 1, "间距、字号、圆角只用 tokens.css 里的 --s-…、--f-…、--r-…"


def shadowed(root: Path) -> Iterator[Finding]:
    """组件里写的样式变量，名字不能和 tokens.css 里的一样，否则里面用到那个颜色的地方全都失效。"""
    tokens = set(re.findall(r"--[\w-]+(?=:)", "".join(text for name, text in frontend(root, ".css") if name.endswith("/tokens.css"))))
    for name, text in frontend(root, ".tsx"):
        code = without_comments(text)
        for match in re.finditer(r"['\"](--[\w-]+)['\"]\s*:", code):
            if match.group(1) in tokens:
                yield name, code.count("\n", 0, match.start()) + 1, f"变量 {match.group(1)} 和 tokens.css 里的重名，会盖掉那个颜色"


def layers(root: Path) -> Iterator[Finding]:
    return matches(frontend(root, ".css", ".tsx"), Z_INDEX, "层级只能用 tokens.css 里的 --z-…")


def types(root: Path) -> Iterator[Finding]:
    return matches(frontend(root, ".ts", ".tsx"), ANY_TYPE, "不用 any，写出真正的类型")


def dom(root: Path) -> Iterator[Finding]:
    return matches(frontend(root, ".ts", ".tsx"), DOM_ACCESS, "不直接操作页面，用 React 的 state 和 ref", DOM_ALLOWED)


def network(root: Path) -> Iterator[Finding]:
    return matches(frontend(root, ".ts", ".tsx"), re.compile(r"\bfetch\("), "请求只能从 shared/api/ 发", {"frontend/src/shared/transport.ts"})


def enter_key(root: Path) -> Iterator[Finding]:
    return matches(frontend(root, ".ts", ".tsx"), ENTER_KEY, "判断回车用 shared/keyboard.ts，否则输入法选字会误发", {"frontend/src/shared/keyboard.ts"})


def call_body(text: str, start: int) -> str:
    """从左括号开始，取到与它配对的右括号为止。"""
    depth = 0
    for index in range(start, len(text)):
        depth += {"(": 1, ")": -1}.get(text[index], 0)
        if depth == 0:
            return text[start:index]
    return text[start:]


def paid_effects(root: Path) -> Iterator[Finding]:
    for name, text in frontend(root, ".ts", ".tsx"):
        code = without_comments(text)
        for match in re.finditer(r"\buse(?:Layout)?Effect\(", code):
            if PAID_CALL.search(call_body(code, match.end() - 1)):
                line = code.count("\n", 0, match.start()) + 1
                yield name, line, "会调用模型的请求不能放在 effect 里，开发模式会执行两遍，多花一次钱"


def events(root: Path) -> Iterator[Finding]:
    """每个领域事件都要有人发布、有人处理，否则就是假装存在的功能。"""
    text = "".join(content for name, content in sources(root, "backend/domain", ".py") if name.endswith("/events.py"))
    code = "".join(content for folder in ("backend/services", "backend/app") for _, content in sources(root, folder, ".py"))
    for match in re.finditer(r"^class (\w+)", text, re.M):
        name, line = match.group(1), text.count("\n", 0, match.start()) + 1
        if f'subscribe("{name}"' not in code:
            yield "backend/domain/events.py", line, f"事件 {name} 没有消费者"
        if not re.search(rf"publish\(\s*{name}\(", code):
            yield "backend/domain/events.py", line, f"事件 {name} 没有人发布"


def architecture(root: Path) -> Iterator[Finding]:
    for layer, allowed in ALLOWED_IMPORTS.items():
        for name, text in sources(root, f"backend/{layer}", ".py"):
            for node in ast.walk(ast.parse(text)):
                if isinstance(node, ast.Import):
                    modules = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom) and node.module:
                    modules = [node.module]
                else:
                    continue
                for module in modules:
                    top = module.split(".")[0]
                    inside = top in PROJECT_PACKAGES and not {top, module} & allowed
                    if inside or top in FRAMEWORKS[layer]:
                        yield name, node.lineno, f"{layer} 层不能引用 {module}"


def secrets(root: Path) -> Iterator[Finding]:
    """密钥不进项目文件夹。只报位置，不把内容打出来。"""
    pattern = re.compile(r"\b(?:sk|ds)-[A-Za-z0-9_-]{20,}")
    for name, text in sources(root, ".", ".py", ".ts", ".tsx", ".md", ".json", ".yml", ".example", ".sh", ".swift", ".html", ".cs", ".kt", ".kts", ".ps1"):
        for match in pattern.finditer(text):
            yield name, text.count("\n", 0, match.start()) + 1, "像是真实密钥，请移走并作废"


RULES: list[Callable[[Path], Iterator[Finding]]] = [
    file_length, architecture, colors, shadowed, ruler, layers, types, dom, network, enter_key, paid_effects, events, secrets,
]


def check(root: Path) -> list[Finding]:
    return [finding for rule in RULES for finding in rule(root)]


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent
    findings = check(root)
    for name, line, message in findings:
        print(f"{name}:{line}  {message}")
    print(f"规矩检查：{len(RULES)} 条规矩，{len(findings)} 处违反")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
