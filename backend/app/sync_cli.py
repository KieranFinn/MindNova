"""app.research sync。直接会话取自宿主，不能通过参数或 MTL 声明来源身份。"""
import argparse
import sys

from app import research, sync_probe
from domain.mtl import KINDS, RELATIONS, Invalid, canonical, fields, insist

_CONTROL = ("status", "pause", "resume", "unbind", "flush", "retry")
_TURNS = ("observe", "exclude", "unchanged", "stage", "submit")
_DOCUMENT = ("stage", "submit")


class _Parser(argparse.ArgumentParser):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, allow_abbrev=False, **kwargs)

    def error(self, message):
        raise Invalid("同步参数", "请核对参数，使用 sync --help 查看用法")


def _target(parser, required=False):
    parser.add_argument("alias", nargs=None if required else "?", help="连接别名，省略时只认本会话唯一绑定")
    parser.add_argument("--stream", required=required, help="配对此流的 MTL streamId，与别名一起指定")


def _parser():
    parser = _Parser(prog="deepmind-engine app.research sync",
                     description="仅限已核对的本机 Codex 原会话。不会安装 Hook、修改宿主设置或启动模型。",
                     epilog="宿主使用 probe 接收本线程匿名事件，用 hook 标记待检查并提供收尾提示。用 plan 审阅配置。")
    sub = parser.add_subparsers(dest="action", required=True)
    identity = sub.add_parser("identity", help="只核对宿主身份条件，不访问凭据或研究数据")
    identity.add_argument("--show-thread", action="store_true", help="仅供本人本机核对时显示原始会话号，请勿外传")
    plan = sub.add_parser("plan", help="仅输出供审阅的 Codex 独立 profile，不写文件")
    plan.add_argument("--toml", action="store_true", help="直接输出 TOML")
    plan.add_argument("--observe", action="store_true", help="已有成对探针事件和有效绑定后，准备待检查标记与收尾提示")
    sub.add_parser("probe-report", help="检查本会话最近的无正文事件")
    sub.add_parser("probe-clear", help="清除本会话探针记录，已安装的 Hook 须另行停用")
    sub.add_parser("guide", help="查看本会话助手收尾约定和增量参数格式，不安装指令")
    bind = sub.add_parser("bind", help="明确授权当前会话向指定私有流按需增量接入")
    _target(bind, required=True)
    bind.add_argument("--consent", action="store_true", required=True, help="用户已明确授权原会话的摘录与增量")
    bind.add_argument("--recovery", action="store_true", help="另允许本机暂存最小待投材料、阶段提交与恢复")
    bind.add_argument("--start-turn", type=int, help="已核对到的来源轮次，默认取授权服务返回的位置")
    for action, description in (
        ("status", "核对本会话游标、回执、缺口和待办"),
        ("pause", "暂停本会话接入"),
        ("resume", "继续接入，已排除期间不回填"),
        ("unbind", "停用本会话绑定，保留正式历史"),
        ("flush", "按顺序投递已暂存的增量"),
        ("retry", "先核实原回执再处理待办"),
        ("observe", "只标记来源事件，保留待判断位置"),
        ("exclude", "排除本轮，省略轮次则排除下一轮"),
        ("unchanged", "确认本轮已经检查且无变化"),
        ("stage", "暂存已授权的 MTL，等待阶段提交"),
        ("submit", "核对并提交当前轮 MTL"),
    ):
        item = sub.add_parser(action, help=description)
        _target(item)
        if action in _TURNS:
            item.add_argument("--turn", type=int, help="实际来源轮次")
            item.add_argument("--turn-id", help="挂接本机已观察到的匿名轮次标识")
            item.add_argument("--source-version", type=int, help="该轮原文版本，默认 1")
            item.add_argument("--input", help="参数 JSON 路径，- 表示从标准输入读取")
        if action in _DOCUMENT:
            item.add_argument("--file", help="仅当前轮的 MTL 增量文件，也可用 --input - 的 document")
        if action == "observe":
            item.add_argument("--event", choices=("start", "stop", "interrupt"))
    return parser


def _data(args):
    data = research._payload(args)
    for flag, name in (("turn", "turn"), ("turn_id", "turnId"), ("source_version", "sourceVersion"),
                       ("event", "event")):
        value = getattr(args, flag, None)
        if value is not None:
            insist(name not in data, "同步参数", "请勿重复指定参数")
            data[name] = value
    allowed = "turn turnId sourceVersion"
    if args.action == "observe":
        allowed += " event"
    if args.action in _DOCUMENT:
        allowed += " document"
    fields(data, "", "同步参数", allowed)
    if args.action != "exclude":
        insist("turn" in data or (args.action == "observe" and "turnId" in data),
               "同步参数", "请提供已核对的来源轮次")
    if args.action in _DOCUMENT:
        insist("document" in data, "同步参数", "需要完整的单轮 MTL 增量")
    return data


def _route(args, thread):
    from app.sync_core import find_target

    alias, stream = getattr(args, "alias", None), getattr(args, "stream", None)
    insist((alias is None) == (stream is None), "同步目标", "请一起指定连接别名与 --stream")
    if args.action == "bind":
        return {"alias": alias, "streamId": stream}
    target = find_target("codex", thread, inactive=args.action in ("status", "unbind"))
    insist(target, "同步目标", "未找到本会话的唯一绑定，请核对授权和目标", "unbound")
    insist(alias is None or (alias == target["alias"] and stream == target["streamId"]),
           "同步目标", "绑定不匹配，已停止接入", "denied")
    return target


def _ok(value):
    return {"ok": True, "result": value}


def _guide(recovery):
    return _ok({
        "instructions": sync_probe.guidance(), "mode": "on_demand", "recovery": recovery,
        "read": "仅有新增时用 research.changes 配合当前绑定别名，标准输入传 headOnly=true 的 JSON 对象。",
        "submit": "sync submit --input - 从标准输入传 turn、可选 turnId 和 sourceVersion、document。",
        "document": "沿用 continuation.header，新增 batches 数组，单轮一批。previous 取当前头或队列前序批次。",
        "batch": ["batchId", "previous", "title", "changes"],
        "change": ["id", "topic", "kind", "title", "summary", "source", "links"],
        "source": "turn 与请求轮次一致。turnStartedAt 为可核实的来源 UTC 时间。role 为 user 或 assistant。excerpt 为必要原话短摘。",
        "links": "数组中每项含 rel 和 to，只指向已出现的条目。decision、rejection、adopts、rejects 必须有用户直接依据。",
        "kinds": sorted(KINDS), "relations": sorted(RELATIONS),
    })


def dispatch(args):
    thread, action = sync_probe.direct(), args.action
    if action == "identity":
        from app.sync_core import _source

        info = {"host": "codex", "direct": bool(thread), "automaticVerified": False,
                "sourceTag": sync_probe.source_tag(thread) if thread else None,
                "threadTag": _source("codex", thread)[:12] if thread else None}
        if args.show_thread:
            insist(thread, "同步来源", "无法核对原会话", "denied")
            info["thread"] = thread
        return _ok(info)
    insist(thread is not None, "同步来源", "无法区分原会话与子任务。已停止接入，可保留手动研究命令。", "denied")
    if action in ("probe-report", "probe-clear"):
        return _ok(sync_probe.report(thread, clear=action == "probe-clear"))
    if action == "plan":
        if not args.observe:
            return _ok(sync_probe.plan(thread))
        insist(sync_probe.report(thread)["matchedPairs"] > 0, "事件", "请先核对同轮提交和停止探针", "unverified")
    target = _route(args, thread)
    base = {"alias": target["alias"], "streamId": target["streamId"],
            "host": "codex", "thread": thread, "scope": "direct"}
    if action != "bind":
        base["bindingId"] = target["id"]

    from app.sync_core import execute

    if action in ("plan", "guide") or action in _DOCUMENT:
        status = execute("status", base)
        if not status["ok"]:
            return status
        state = status["result"].get("state")
        if action == "plan":
            insist(state in ("active", "pending"), "绑定", "请先核对有效连接", "denied")
            return _ok(sync_probe.plan(thread, target))
        insist(state in ("active", "pending", "offline"), "绑定", "当前未获准接入材料", "denied")
        if action == "guide":
            return _guide(status["result"].get("recovery") is True)
        if action == "stage":
            insist(status["result"].get("recovery") is True, "绑定", "未授权保留待办", "denied")
    if action == "bind":
        base.update(consent=args.consent, recovery=args.recovery)
        if args.start_turn is not None:
            base["startTurn"] = args.start_turn
    elif action in _TURNS:
        base.update(_data(args))
    else:
        insist(action in _CONTROL, "同步参数", "没有此操作")
    return execute(action, base)


def main(argv):
    if argv[:1] in (["probe"], ["hook"]):
        print(canonical(sync_probe.callback(argv, sys.stdin.buffer)))
        return 0
    try:
        args = _parser().parse_args(argv)
        result = dispatch(args)
        if result["ok"] and getattr(args, "toml", False):
            print(result["result"]["profileToml"], end="")
            return 0
    except Invalid as error:
        result = {"ok": False, "code": error.code, "message": str(error)}
    except (OSError, ValueError, TypeError, KeyError, OverflowError, AttributeError):
        result = {"ok": False, "code": "unavailable", "message": "请检查本机权限与文件。未收到回执时请先核对原请求。"}
    print(canonical(result))
    return 0 if result["ok"] else 1
