"""MindNova Mac 本机命令行。一次请求一行 JSON，退出码 0 表示收到有效回执。"""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import sys

from domain.mtl import MAX_FILE, MAX_REQUEST, Invalid, canonical, decode, insist

ROOT = Path.home() / ".deepmind-query" / "research"
CLIENTS = ROOT / "clients"


def _private(path, check):
    info = path.lstat()
    insist(check(info.st_mode) and info.st_uid == os.getuid() and info.st_mode & 0o077 == 0,
           "本机接入", "请检查当前用户和目录、文件的私有权限", "denied")


def _send(packet):
    raw = canonical(packet).encode() + b"\n"
    insist(len(raw) <= MAX_REQUEST, "接入", "单次请求超过 768 KiB")
    address = ROOT / "connect.sock"
    _private(ROOT, stat.S_ISDIR)
    _private(address, stat.S_ISSOCK)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
        stream.settimeout(14)
        stream.connect(str(address))
        stream.sendall(raw)
        with stream.makefile("rb") as response:
            line = response.readline(3 * 1024 * 1024)
    insist(line.endswith(b"\n"), "接入", "未收到完整回执，写入请先查询原请求", "unknown")
    result = json.loads(line)
    insist(type(result) is dict and type(result.get("ok")) is bool, "接入", "无效回执", "unknown")
    return result


def _payload(args):
    data = {}
    if args.input:
        if args.input == "-":
            doc = sys.stdin.buffer.read(MAX_REQUEST + 1)
        else:
            with Path(args.input).open("rb") as f:
                doc = f.read(MAX_REQUEST + 1)
        data = decode(doc)
    if getattr(args, "file", None):
        with Path(args.file).open("rb") as f:
            raw = f.read(MAX_FILE + 1)
        insist(len(raw) <= MAX_FILE, "研究资料", "文件超过 512 KiB")
        insist("document" not in data, "研究资料", "指定了两份材料")
        data["document"] = decode(raw)
    for param, field in (("base", "base"), ("request", "requestId"), ("preview", "preview")):
        value = getattr(args, param, None)
        if value is not None:
            insist(field not in data, "参数", "重复指定参数")
            data[field] = value
    return data


def _pair(alias, path):
    insist(not path.exists(), "连接", "别名已保存。先确认原授权状态，或在应用内另建授权。", "conflict")
    code = getpass.getpass("应用显示的一次性码：") if sys.stdin.isatty() else sys.stdin.readline(100).strip()
    insist(20 <= len(code) <= 64, "配对", "请使用应用生成的一次性码")
    token = secrets.token_urlsafe(40)
    # 在请求前持久化。若成功后断线，同一份凭据仍可用 capabilities.describe 查验。
    with path.open("x", encoding="utf-8") as f:
        f.write(canonical({"alias": alias, "token": token}))
        f.flush()
        os.fsync(f.fileno())
    try:
        result = _send({"operation": "connection.pair", "alias": alias, "token": token, "input": {"code": code}})
    except (ConnectionRefusedError, FileNotFoundError):
        path.unlink(missing_ok=True)
        raise
    if not result["ok"]:
        path.unlink(missing_ok=True)
    return result


def _call(args):
    if args.operation == "capabilities.describe" and not args.alias:
        return _send({"operation": args.operation, "input": _payload(args)})
    alias = args.alias or ""
    insist(re.fullmatch("[a-z][a-z0-9-]{1,31}", alias), "连接", "需要有效的本地别名")
    _private(ROOT, stat.S_ISDIR)
    CLIENTS.mkdir(exist_ok=True, mode=0o700)
    _private(CLIENTS, stat.S_ISDIR)
    path = CLIENTS / (alias + ".json")
    if args.operation == "pair":
        return _pair(alias, path)
    insist(path.exists(), "连接", "本机尚未保存该连接，请先配对", "unbound")
    _private(path, stat.S_ISREG)
    if args.operation == "forget":
        from app.sync_core import owner_connection

        owner_connection(alias, "revoke", None)
        path.unlink()
        return {"ok": True, "result": {"status": "forgotten", "message": "仅移除本机凭据。请在应用中确认撤销。"}}
    profile = decode(path.read_bytes())
    insist(profile.get("alias") == alias, "连接", "别名与本机授权不一致")
    result = _send({"operation": args.operation, "alias": alias, "token": profile.get("token"),
                    "input": _payload(args)})
    if result["ok"] and args.operation == "connection.revoke":
        path.unlink(missing_ok=True)
    return result


def main():
    os.umask(0o077)
    if sys.argv[1:2] == ["sync"]:
        from app.sync_cli import main as sync_main

        return sync_main(sys.argv[2:])
    parser = argparse.ArgumentParser(prog="deepmind-engine app.research",
        description="在线请求需要打开本机 MindNova。使用 --input - 从标准输入读取参数。会话同步见 sync --help。")
    parser.add_argument("operation", choices=["capabilities.describe", "pair", "research.preview",
        "research.apply", "research.receipt", "research.changes", "context.resolve", "source.read",
        "connection.revoke", "forget"])
    parser.add_argument("alias", nargs="?", help="在应用中创建的连接别名")
    parser.add_argument("--input", help="参数 JSON 文件，- 表示读标准输入")
    parser.add_argument("--file", help="MTL 文件路径，只由本地命令读取")
    parser.add_argument("--base", type=int, help="预览中的基线版本")
    parser.add_argument("--request", help="调用者生成的稳定请求编号")
    parser.add_argument("--preview", help="本次提交对应的预览凭据")
    try:
        result = _call(parser.parse_args())
    except Invalid as error:
        result = {"ok": False, "code": error.code, "message": str(error)}
    except (OSError, ValueError):
        result = {"ok": False, "code": "offline", "message": "请核对应用、文件与连接。未收到确认，写入请先查回执。"}
    print(canonical(result))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
