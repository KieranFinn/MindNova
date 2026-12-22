from dataclasses import dataclass, replace
from datetime import datetime

NAME_LIMIT = 20  # 新建和改名的上限
LEGACY_NAME_LIMIT = 100  # V1 允许到 100 个字符，读旧数据时不能因此打不开


def checked_name(name: str) -> str:
    """校验用户新输入的区域名。"""
    cleaned = name.strip()
    if not cleaned:
        raise ValueError("名称不能为空")
    if len(cleaned) > NAME_LIMIT:
        raise ValueError(f"名称最多 {NAME_LIMIT} 个字")
    return cleaned


@dataclass(frozen=True)
class Region:
    """知识区域（Region）领域对象。

    每个 Region 代表一个独立的学习主题，例如"机器学习"、"日本历史"。
    每个 Region 必须有且只有一个 root Node 作为默认对话入口。
    """

    id: str
    name: str
    description: str | None
    root_node_id: str
    created_at: datetime
    color: str | None = None
    last_active_at: datetime | None = None

    def __post_init__(self):
        # 名称不能为空
        if not self.name or not self.name.strip():
            raise ValueError("名称不能为空")

        # 这里只挡明显异常的数据；新输入的 20 字上限由 checked_name 负责
        if len(self.name.strip()) > LEGACY_NAME_LIMIT:
            raise ValueError(f"名称最多 {LEGACY_NAME_LIMIT} 个字")

        # 描述不能超过 200 个字符
        if self.description and len(self.description.strip()) > 200:
            raise ValueError("描述最多 200 个字")

        # 每个 Region 必须关联一个 root Node
        if not self.root_node_id or not self.root_node_id.strip():
            raise ValueError("Region must have a root node")

    def rename(self, new_name: str) -> "Region":
        """重命名 Region，返回新的 Region 对象。"""
        return replace(self, name=checked_name(new_name))

    def update_description(self, description: str | None) -> "Region":
        """更新 Region 描述，返回新的 Region 对象。"""
        return replace(self, description=description)

    def update_root_node(self, root_node_id: str) -> "Region":
        """更新 Region 的 root_node_id，返回新的 Region 对象。"""
        return replace(self, root_node_id=root_node_id)
