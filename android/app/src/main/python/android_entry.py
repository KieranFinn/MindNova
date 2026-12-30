"""安卓外壳从这里启动引擎。"""

import os
from pathlib import Path

# 系统信任的证书在哪：安卓 14 起在前一个地方，更早在后一个
_SYSTEM_CERTIFICATES = (Path("/apex/com.android.conscrypt/cacerts"), Path("/system/etc/security/cacerts"))
_END = "-----END CERTIFICATE-----"


def use_system_certificates() -> None:
    """Python 不认识安卓存放证书的方式，加密连接会全部失败，所以合成一个它认识的文件。"""
    folder = next((path for path in _SYSTEM_CERTIFICATES if path.is_dir() and any(path.iterdir())), None)
    if folder is None:
        return
    parts = []
    for file in sorted(folder.iterdir()):
        text = file.read_text(encoding="utf-8", errors="ignore")
        if _END in text:
            parts.append(text[text.index("-----BEGIN"):text.index(_END) + len(_END)])
    target = Path(os.environ["HOME"]) / "certificates.pem"
    target.write_text("\n".join(parts) + "\n", encoding="ascii")
    os.environ["SSL_CERT_FILE"] = str(target)


def start(listener):
    # 配置须在导入引擎前生效。旧版演示记录仍可读取，不能再生成占位回答。
    os.environ["MINDNOVA_REAL_MODEL_ONLY"] = "1"
    use_system_certificates()
    from app.bridge import Engine
    from app.main import app

    # 仅允许主界面管理本机文件。Android 不创建 Mac 的研究套接字或外部配对。
    app.state.research_files = True
    engine = Engine(lambda line: listener.onLine(line))
    engine.start()
    return engine
