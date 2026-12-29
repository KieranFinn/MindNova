"""场景数字表达式。只读取有界的算术语法树，编译成栈指令。永不加载或运行模型代码。"""
import ast
import math
import re
from dataclasses import dataclass, field

Number = float | int
Scalar = Number | str
_CODE = re.compile(r"[a-zA-Z_0-9.,+*/%() \-<>=!]+")
_KEY = re.compile(r"[a-zA-Z][a-zA-Z0-9_]{0,27}")
_OP = {ast.Add: "+", ast.Sub: "-", ast.Mult: "*", ast.Div: "/", ast.Pow: "pow", ast.Mod: "%",
       ast.Lt: "lt", ast.LtE: "le", ast.Gt: "gt", ast.GtE: "ge", ast.Eq: "eq", ast.NotEq: "ne"}
FUNCS = {
    "sin": (1, math.sin), "cos": (1, math.cos), "tan": (1, math.tan), "abs": (1, abs),
    "sqrt": (1, math.sqrt), "exp": (1, math.exp), "log": (1, math.log), "tanh": (1, math.tanh),
    "floor": (1, math.floor), "ceil": (1, math.ceil), "round": (1, lambda x: math.floor(x + .5)),
    "fract": (1, lambda x: x - math.floor(x)), "atan2": (2, math.atan2),
    "asin": (1, math.asin), "acos": (1, math.acos), "atan": (1, math.atan),
    "pow": (2, math.pow), "min": (2, min), "max": (2, max),
    "step": (2, lambda lo, x: float(x >= lo)),
    "clamp": (3, lambda x, lo, hi: min(hi, max(lo, x))),
    "mix": (3, lambda a, b, t: a + (b-a)*t),
    "smoothstep": (3, lambda a, b, x: _s_curve((x-a)/(b-a))),
    "select": (3, lambda x, a, b: a if x else b),
}
_OPS = {
    **FUNCS, "+": (2, lambda a, b: a+b), "-": (2, lambda a, b: a-b), "*": (2, lambda a, b: a*b),
    "/": (2, lambda a, b: a/b), "%": (2, math.fmod), "neg": (1, lambda x: -x),
    "lt": (2, lambda a, b: float(a < b)), "le": (2, lambda a, b: float(a <= b)),
    "gt": (2, lambda a, b: float(a > b)), "ge": (2, lambda a, b: float(a >= b)),
    "eq": (2, lambda a, b: float(a == b)), "ne": (2, lambda a, b: float(a != b)),
}
_CONSTANTS = {"pi": math.pi, "tau": math.tau, "PI": math.pi, "TAU": math.tau}
SPECIAL = {"t", "p", "i", "n", "u", "v"}
_FORBID = set(_CONSTANTS) | SPECIAL | set(_OPS) | {"prototype", "constructor", "toString", "valueOf", "hasOwnProperty"}


def _s_curve(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return x*x*(3-2*x)


def symbol(key: object, *, variable: bool = True) -> str:
    if not isinstance(key, str) or not _KEY.fullmatch(key) or (variable and key in _FORBID):
        raise ValueError("名称无效或与内置变量重名")
    return key


def number(value: object, lo: Number = -1e7, hi: Number = 1e7, *, integer: bool = False) -> Number:
    if (type(value) not in (int, float) or not lo <= value <= hi or not math.isfinite(value)
            or (integer and int(value) != value)):
        raise ValueError("图解中有超出范围的数字")
    return value


def _emit(node: ast.AST, out: list[Scalar], depth: int = 0) -> None:
    if depth > 20 or len(out) > 72:
        raise ValueError("公式过于复杂")
    if isinstance(node, ast.Constant):
        out.append(number(node.value, -1e10, 1e10))
    elif isinstance(node, ast.Name):
        out.append(_CONSTANTS.get(node.id, "$" + node.id))
    elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        _emit(node.operand, out, depth+1)
        if isinstance(node.op, ast.USub):
            out.append("neg")
    elif isinstance(node, ast.BinOp) and type(node.op) in _OP:
        _emit(node.left, out, depth+1)
        _emit(node.right, out, depth+1)
        out.append(_OP[type(node.op)])
    elif isinstance(node, ast.Compare) and len(node.ops) == 1 and type(node.ops[0]) in _OP:
        _emit(node.left, out, depth+1)
        _emit(node.comparators[0], out, depth+1)
        out.append(_OP[type(node.ops[0])])
    elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
        fn = {"mod": "%", "lerp": "mix", "frac": "fract", "ln": "log"}.get(node.func.id, node.func.id)
        if not (fn in FUNCS or fn in ("%", "at")) or not 1 <= len(node.args) <= 8:
            raise ValueError("不支持这种计算")
        fold = fn in ("min", "max") and len(node.args) >= 2
        if not fold and len(node.args) != (1 if fn == "at" else _OPS[fn][0]):
            raise ValueError("函数参数不完整")
        for i, arg in enumerate(node.args):
            _emit(arg, out, depth+1)
            if fold and i:
                out.append(fn)
        if not fold:
            out.append(fn)
    else:
        raise ValueError("只允许数字、变量和白名单数学函数")


def _compile(raw: str) -> list[Scalar]:
    if not 0 < len(raw) <= 192:
        raise ValueError("公式太长")
    expr = raw.strip().removeprefix("=").replace("π", "pi").replace("Math.", "").strip()
    expr = expr.replace("−", "-").replace("×", "*").replace("^", "**")
    expr = expr.translate(str.maketrans({"÷": "/", "≤": "<=", "≥": ">=", "≠": "!=", "²": "**2", "³": "**3"}))
    if not _CODE.fullmatch(expr):
        raise ValueError("数学式包含不支持的字符")
    out: list[Scalar] = []
    try:
        _emit(ast.parse(expr, mode="eval").body, out)
    except (SyntaxError, RecursionError) as error:
        raise ValueError("数学式不完整") from error
    if len(out) > 80:
        raise ValueError("单个公式运算量过大")
    return out


@dataclass
class Compiler:
    programs: dict[str, list[Scalar]] = field(default_factory=dict)
    dependencies: dict[str, set[str]] = field(default_factory=dict)
    cost: int = 0
    series: bool = False

    def scalar(self, raw: object) -> Scalar:
        if not isinstance(raw, str):
            return number(raw)
        source = raw.strip()
        if source not in self.programs:
            tokens = _compile(source)
            if "at" in tokens and not self.series:
                raise ValueError("当前没有可索引的数列")
            if len(tokens) == 1 and not isinstance(tokens[0], str):
                return tokens[0]
            self.programs[source] = tokens
            self.dependencies[source] = {item[1:] for item in tokens if isinstance(item, str) and item.startswith("$")}
            self.cost += len(tokens)
            if self.cost > 4800 or len(self.programs) > 360:
                raise ValueError("公式总量超出画布预算")
        return source

    def references(self, values: list[Scalar]) -> set[str]:
        names = set()
        for key in values:
            if isinstance(key, str):
                names.update(self.dependencies[key])
        return names

    def calculate(self, value: Scalar, env: dict[str, float]) -> float:
        if not isinstance(value, str):
            return float(value)
        stack = []
        for op in self.programs[value]:
            if not isinstance(op, str):
                stack.append(float(op))
            elif op.startswith("$"):
                stack.append(env[op[1:]])
            else:
                if op == "at":
                    count = 1
                    index, data = stack[-1], env.get("@", ())
                    if not 0 <= index < len(data) or index != int(index):
                        raise ValueError("数列索引越界")
                    result = data[int(index)]
                else:
                    count, fn = _OPS[op]
                    result = float(fn(*stack[-count:]))
                if not math.isfinite(result) or abs(result) > 1e12:
                    raise ValueError("图解公式数值过大")
                del stack[-count:]
                stack.append(result)
        return stack[0]
