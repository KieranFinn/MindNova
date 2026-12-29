"""回答完成才落图。手动调节只更新当前图，写操作与聊天共用节点锁和修订检查。"""

from itertools import islice

from domain.experiment import parameters
from domain.probes import observation, progress
from domain.datetime_utils import naive_utc, utc_now
from domain.evidence import content_revision
from domain.study import StudyStore
from domain.figure_blocks import MAX_FIGURES, blocks
from domain.figure_specs import Spec, parse_patch
from domain.figures import Choice, Figure, FigureStore, Instruction, valid_state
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
        messages: MessageRepository, uow: UnitOfWork, study: StudyStore | None = None,
    ):
        self.store = store
        self.nodes = nodes
        self.generations = generations
        self.messages = messages
        self.uow = uow
        self.study = study

    async def predictions(self, node_id, key, region_id):
        node = await self._node(node_id, region_id)
        figure = await self._get(node_id, key)
        facts = await self.study.recent(node.region_id, node_id=node_id, subject_id=key,
                                        kinds=("figure.predicted",), limit=100)
        await self._check_region(node, region_id)
        return progress(facts, figure.framework, naive_utc(utc_now()))

    async def verify(self, node_id, key, region_id, *, framework, version, probe_id, choice, params, series, request_id):
        try:
            node = await self._node(node_id, region_id, write=True)
            assert_unlocked(node)
            figure = await self._get(node_id, key)
            if figure.framework != framework or figure.version != version or not figure.anchors:
                raise ConflictError("图解已换版，请重新预测。", "figure_changed")
            msg = await self.messages.get_by_id(figure.anchors[-1].message_id)
            if not msg or msg.node_id != node_id or msg.status != "completed":
                raise NotFoundError("原回答已不可用")
            data = observation(figure, probe_id, choice, params, series)
            seq = await self.study.record(region_id=node.region_id, node_id=node_id, message_id=msg.id,
                source_revision=content_revision(msg.content), kind="figure.predicted", subject_id=key,
                version=version, operation_id="probe:" + request_id, evidence=data)
            await self.uow.commit()
            return dict(seq=seq, matched=data["matched"], observed=data["observed"])
        except RepositoryIntegrityError as error:
            await self.uow.rollback()
            raise ConflictError("本次预测已变化，请重新核对。", "prediction_changed") from error
        except BaseException:
            await self.uow.rollback()
            raise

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
        self, node_id: str, key: str, revision: int, request_id: str, state: Spec,
        region_id: str | None = None,
    ) -> Figure:
        try:
            if not request_id.strip():
                raise ValueError("请输入本次修改的请求编号")
            node = await self._node(node_id, region_id, write=True)
            figure = await self._get(node_id, key)
            valid_state(figure.spec, state)
            # 与旧客户端已经提交的自动保存回执保持一致。
            fingerprint = fingerprint_of(dict(action="draft", state=state, revision=revision, version=None))
            previous = await self.store.fingerprint(key, request_id)
            if previous:
                if fingerprint != previous:
                    raise ConflictError("同一编号不能重复用于不同修改", "request_reused")
                await self.uow.rollback()  # 只读重放，释放写锁。
                return figure
            assert_unlocked(node)
            _check_revision(figure, revision)
            await self._check_busy(figure)
            updated = figure.edit("draft", state)
            await self.store.update(updated, "draft", (request_id, fingerprint))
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
                changes = parse_patch(block.body, focus.spec, focus.state.get("series"))
                if not changes:
                    continue
                changes = {k: v for k, v in changes.items() if values[k] != v}
                if not changes or not changes.keys() <= instruction.fields:
                    continue
                try:
                    updated = focus.edit("patch", changes, (answer.id, block.slot))
                except (ValueError, ArithmeticError):
                    # 模型提出的参数不一定可运行，保留当前图与这次回答。
                    continue
                await self.store.update(updated, "patch")
                return
        except RepositoryIntegrityError as error:
            raise ConflictError("保存图示时内容发生变化，请重新打开对话", "figure_changed") from error
