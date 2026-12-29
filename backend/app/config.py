import os
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

from domain.model_settings import Provider, origin_of

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
# 对话和密钥放在用户主目录，不放在项目里：删掉或换掉项目文件夹不会丢对话；
# 项目放在 iCloud 同步的桌面上时，也不会把正在写的数据库同步坏
DATA_DIR = Path.home() / ".deepmind-query"


def _version() -> str:
    try:
        return (ROOT_DIR / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:  # 安卓的包里没有这个文件，它也不自动更新
        return ""


VERSION = _version()
# 从哪个文件夹启动都读同一份 .env；测试把 ENV_FILE 设成空，就完全不读
ENV_FILE = os.environ.get("ENV_FILE", str(ROOT_DIR / "backend" / ".env")) or None


class Settings(BaseSettings):
    app_name: str = "MindNova"
    database_url: str = f"sqlite+aiosqlite:///{DATA_DIR / 'deep_mind.db'}"
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]
    # 只接受从本机地址访问，挡住把恶意域名指到本机来读数据的网页
    allowed_hosts: list[str] = ["localhost", "127.0.0.1"]

    # 以下是模型的默认值；界面「设置」里保存的内容优先于它们
    llm_provider: str = "fake"
    mindnova_real_model_only: bool = False
    default_llm_model: str = "deepseek-flash"
    openai_base_url: str = "https://api.deepseek.com"
    # 只有同时写了 OPENAI_BASE_URL，才把 OPENAI_API_KEY 发给那个地址；否则它只属于 OpenAI
    openai_api_key: str | None = None
    deepseek_api_key: str | None = None
    model_settings_path: Path = DATA_DIR / "model.json"
    llm_read_timeout: float = 90.0
    fake_chunk_delay: float = 0.005

    # 自动更新。外壳启动引擎时说明自己是 mac 还是 windows，别处留空，就完全不检查
    update_platform: str = ""
    update_url: str = "https://github.com/KieranFinn/MindNova/releases/latest/download/latest.json"
    update_dir: Path = DATA_DIR / "updates"

    # 聊天上下文：每个节点最多带几条原文、一次请求最多多少 token
    max_context_messages: int = 10
    max_context_tokens: int = 16000
    # BigBang 报告一次最多读多少 token，超过就缩短长回答
    max_report_tokens: int = 24000

    model_config = SettingsConfigDict(
        env_file=ENV_FILE, env_file_encoding="utf-8", env_ignore_empty=True, extra="ignore"
    )

    @property
    def default_provider(self) -> Provider:
        choice = self.llm_provider.strip().lower()
        # 早期启动模板也有 minimax 和 compat。保留显式配置的兼容地址，
        # 不因名称拼错、地址遗漏而把资料送到另一家的默认服务。
        if choice == "openai" or (choice in ("minimax", "compat") and "openai_base_url" in self.model_fields_set):
            return "openai"
        return "fake"

    def environment_keys(self) -> dict[str, str]:
        """环境变量里的密钥各有主人，按地址存放，绝不会发给别家。"""
        custom = "openai_base_url" in self.model_fields_set
        owners = {}
        if self.openai_api_key:
            owners[origin_of(self.openai_base_url if custom else "https://api.openai.com")] = self.openai_api_key
        # 显式指定到 DeepSeek 的兼容密钥可以使用。另行指定的专用密钥优先。
        if self.deepseek_api_key:
            owners["https://api.deepseek.com"] = self.deepseek_api_key
        return owners


settings = Settings()
