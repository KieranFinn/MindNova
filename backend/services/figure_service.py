"""回答完成才落图。手动调节只更新当前图，写操作与聊天共用节点锁和修订检查。"""

from itertools import islice

from domain.experiment import parameters
from domain.figure_blocks import MAX_FIGURES, blocks
from domain.figure_specs import Spec, parse_patch
from domain.figures import Action, Choice, Figure, FigureStore, Instruction, Version, valid_state
from domain.message import Message
from domain.node import Node
from domain.operation import fingerprint_of
from domain.ports import GenerationRepository, MessageRepository, NodeRepository, RepositoryIntegrityError, UnitOfWork
from services.figure_prompt import for_focus
from services.errors import ConflictError, NotFoundError, assert_unlocked


def _check_revision(figure: Figure, revision: int) -> None:
    if figure.revision != revision:
        raise ConflictError("这幅图已有新的修改，请重新打开后再试", "figure_changed")


class FigureService:
    def __init__(
        self, store: FigureStore, nodes: NodeRepository, generations: GenerationRepository,
        messages: MessageRepository, uow: UnitOfWork,
    ):
        self.store = store
        self.nodes = nodes
        self.generations = generations
        self.messages = messages
        self.uow = uow

    async def _node(self, node_id: str, region_id: str | None = None, *, write: bool = False) -> Node:
        node = await self.nodes.get_by_id(node_id, for_update=write)
        if node is None or (region_id is not None and node.region_id != region_id):
            raise NotFoundError("节点不存在，可能已被移出该区域")
        return node

    async def _check_region(self, node: Node, region_id: str | None) -> None:
        if region_id is not None:
            current = await self._node(node.id, region_id)
            if current.adoption_version != node.adoption_version:
                raise NotFoundError("这段对话已移出该区域")

    async def _get(self, node_id: str, key: str) -> Figure:
        figure = await self.store.get(node_id, key)
        if not figure:
            raise NotFoundError("这段对话里找不到这幅图")
        return figure

    async def list_for(self, node_id: str, region_id: str | None) -> list[Figure]:
        node = await self._node(node_id, region_id)
        figures = await self.store.list_for(node_id)
        await self._check_region(node, region_id)
        return figures

    async def history(self, node_id: str, key: str, region_id: str | None) -> list[Version]:
        node = await self._node(node_id, region_id)
        versions = await self.store.versions(await self._get(node_id, key))
        await self._check_region(node, region_id)
        return versions

    async def _version(self, figure: Figure, version: int) -> Version:
        versions = await self.store.versions(figure, version)
        if not versions:
            raise NotFoundError("找不到这个图示版本")
        return versions[0]

    async def prepare(self, node_id: str, question: str, choice: Choice) -> Instruction | None:
        # 无论旧客户端传来什么配图偏好，聊天只解释文字。只有显式附带的现有图能改参数。
        if not choice.focus:
            return None
        focus = await self._get(node_id, choice.focus.id)
        _check_revision(focus, choice.focus.revision)
        return for_focus(question, focus)

    async def _check_busy(self, figure: Figure) -> None:
        active = await self.generations.get(figure.node_id)
        request_id = getattr(active, "request_id", None)
        if request_id:
            questions = await self.messages.get_by_request(figure.node_id, request_id, "user")
            if any(q.context and q.context.figure_id == figure.id for q in questions):
                raise ConflictError("正在回答关于这幅图的问题，请稍后再调节", "figure_busy")

    async def change(
        self, node_id: str, key: str, revision: int, request_id: str, action: Action, state: Spec | None,
        version: int | None, region_id: str | None = None,
    ) -> Figure:
        try:
            if not request_id.strip():
                raise ValueError("请输入本次修改的请求编号")
            node = await self._node(node_id, region_id, write=True)
            figure = await self._get(node_id, key)
            if action == "restore":
                if version is None or state is not None:
                    raise ValueError("恢复时请只给出版本号")
            else:
                if version is not None:
                    raise ValueError("只有恢复需要版本号")
                valid_state(figure.spec, state)
            fingerprint = fingerprint_of(dict(action=action, state=state, revision=revision, version=version))
            previous = await self.store.fingerprint(key, request_id)
            if previous:
                if fingerprint != previous:
                    raise ConflictError("同一编号不能重复用于不同修改", "request_reused")
                await self.uow.rollback()  # 只读重放，释放写锁。
                return figure
            assert_unlocked(node)
            _check_revision(figure, revision)
            await self._check_busy(figure)
            current = None
            replacement = None
            if version is not None:
                target = await self._version(figure, version)
                state = target.state
                replacement = target.spec if target.spec != figure.spec else None
                current = await self._version(figure, figure.version)
            updated, versions = figure.edit(action, state or {}, current, replacement=replacement)
            if replacement is None:
                await self.store.update(updated, versions, (request_id, fingerprint))
            else:
                await self.store.update(updated, versions, (request_id, fingerprint), previous_spec=figure.spec)
            await self.uow.commit()
            return updated
        except RepositoryIntegrityError as error:
            await self.uow.rollback()
            raise ConflictError("图示已变化，请重新打开后再试", "figure_changed") from error
        except BaseException:
            await self.uow.rollback()
            raise

    async def capture(self, answer: Message, instruction: Instruction) -> None:
        """只接受本次明确授权的局部参数变更，普通回答无法新建图示。"""
        focus = instruction.focus
        if not focus or not instruction.allow_patch or not instruction.fields:
            return
        values = parameters(focus.spec, focus.state)
        try:
            for block in islice(blocks(answer.content), MAX_FIGURES):
                changes = parse_patch(block.body, focus.spec)
                if not changes:
                    continue
                changes = {k: v for k, v in changes.items() if values[k] != v}
                if not changes or not changes.keys() <= instruction.fields:
                    continue
                current = await self._version(focus, focus.version)
                updated, versions = focus.edit("patch", changes, current, (answer.id, block.slot))
                await self.store.update(updated, versions)
                return
        except RepositoryIntegrityError as error:
            raise ConflictError("保存图示时内容发生变化，请重新打开对话", "figure_changed") from error
