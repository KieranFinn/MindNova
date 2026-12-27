"""保留联系、比较原话及离线图示。用测试账本里的问题、方向和顺序推导结果。"""

import hashlib
from html.parser import HTMLParser

from testing.drivers.http_driver import Refused
from testing.oracles.compare import differences
from testing.oracles.knowledge import normalized
from testing.runner.actions import new
from testing.runner.registry import Step, action
from testing.runner.run import Run


def relations(step: Step) -> str:
    return f"/regions/{step.real}/relations"


def selected(data: dict) -> dict:
    return {
        "focusId": data["fromId"], "otherId": data["toId"], "fromMessageId": data["fromMessageId"], "toMessageId": data["toMessageId"],
    }


def preview(run: Run, step: Step) -> dict:
    return run.api.call("POST", relations(step) + "/preview", selected(step.data))


@action("relations.prepare", drivers=("api",))
class Prepare:
    """保留草稿等接下来聊天/改名，核对提交时会再次验证。"""

    def api(run: Run, step: Step):
        return preview(run, step)

    def settle(run: Run, step: Step, result: dict):
        run.draft = result
        for side in ("from", "to"):
            quote, = result["items"][0]["evidence"][side]
            message = step.data[side + "MessageId"]
            text = run.text_of(run.n(message))
            if (quote["nodeId"] != step.data[side + "Id"] or quote["messageId"] != message
                    or quote["quote"] != text[quote["start"]:quote["end"]] or quote["quote"] != text.strip()[:400]):
                raise ValueError("原话和编号、起止位置不吻合")


@action("relations.keep")
class Keep:
    def api(run: Run, step: Step):
        data = step.data
        path = relations(step)
        fields = ("fromId", "toId", "kind", "reason", "fromCondition", "toCondition", "mechanism")
        body = {**{key: data[key] for key in fields if key in data}, "requestId": new()}
        if "relationId" in data:
            edge = run.world.knowledge.edges[run.n(data["relationId"])]
            body["expectedVersion"] = data.get("version", edge["version"])
            saved = run.api.call("PATCH", path + "/" + data["relationId"], body)
        else:
            draft = run.draft if data.get("cached") else preview(run, step)
            body.update(draftId=draft["draftId"], proposalId=data.get("proposalId", draft["items"][0]["id"]))
            try:
                saved = run.api.call("POST", path, body)
            except Refused as error:
                if any(title not in str(error.body) for title in data.get("pathTitles", [])):
                    raise ValueError(f"冲突路径遗漏了节点，提示为 {error.body}") from error
                raise
            if data.get("repeat") and run.api.call("POST", path, body) != saved:
                raise ValueError("同一请求编号没有返回原来的联系")
        return {"relationId": saved["id"], "saved": saved}

    def ui(run: Run, step: Step):
        data = dict(step.data)
        if "relationId" in data:
            data["previous"] = run.world.knowledge.edges[run.n(data["relationId"])]["reason"]
        return run.page.act(step.type, step.real, **data)

    def settle(run: Run, step: Step, result: dict):
        key = run.n(result["relationId"])
        fields = run.b.named(step.data)
        if "relationId" in fields:
            if key != fields["relationId"]:
                raise ValueError("编辑生成了另一条联系")
            messages = run.world.knowledge.edges[key]["messages"]
        else:
            messages = [fields["fromMessageId"], fields["toMessageId"]]
        edge, affected = run.world.knowledge.keep(key, step.target, fields, messages)
        response = normalized(run.b.named(result["saved"]))
        if differences("edge", edge, {name: response.get(name) for name in edge}):
            raise ValueError(f"保存结果与选定的方向、版本或类型不同：{edge}")
        for side in ("from", "to"):
            for quote in response["evidence"][side]:
                if quote["messageId"] not in messages or run.text_of(quote["messageId"]).strip()[:400] != quote["quote"]:
                    raise ValueError("保留的原话不在选中范围内")
        run.world.record_knowledge(step.target, "relation_save", edge["fromId"], relation=edge, affected=affected)


@action("relations.remove")
class Remove:
    def api(run: Run, step: Step):
        key = step.data["relationId"]
        version = run.world.knowledge.edges[run.n(key)]["version"]
        run.api.call("DELETE", f"{relations(step)}/{key}", requestId=new(), expectedVersion=version)

    def ui(run: Run, step: Step):
        edge = run.world.knowledge.edges[run.n(step.data["relationId"])]
        return run.page.act(step.type, step.real, reason=edge["reason"])

    def settle(run: Run, step: Step, result: dict):
        edge = run.world.knowledge.remove_edge(run.n(step.data["relationId"]))
        run.world.record_knowledge(step.target, "relation_remove", edge["fromId"], relation=edge, affected=[])


@action("relations.dismiss")
class Dismiss:
    def api(run: Run, step: Step):
        draft = run.api.call("POST", relations(step) + "/preview", {})
        return run.api.call("POST", relations(step) + "/dismissals", {
            "requestId": new(), "draftId": draft["draftId"], "proposalId": draft["items"][0]["id"],
        })

    def settle(run: Run, step: Step, result: dict):
        key = run.n(result["dismissalId"])
        data = run.b.named(step.data)
        a, b = sorted(data["nodes"])
        run.world.knowledge.ignored[key] = {"region": step.target, "fromId": a, "toId": b, "messages": sorted(data["messages"])}
        run.world.record_knowledge(step.target, "relation_dismiss")
        if run.api.call("POST", relations(step) + "/preview", {})["items"]:
            raise ValueError("已忽略的唯一线索再次出现")


@action("relations.restore")
class Restore:
    def api(run: Run, step: Step):
        run.api.call("DELETE", f"{relations(step)}/dismissals/{step.data['dismissalId']}", requestId=new())

    def settle(run: Run, step: Step, result: dict):
        del run.world.knowledge.ignored[run.n(step.data["dismissalId"])]
        run.world.record_knowledge(step.target, "relation_restore")
        if not run.api.call("POST", relations(step) + "/preview", {})["items"]:
            raise ValueError("恢复偏好后没有找回原线索")


@action("relations.discover")
class Discover:
    """固定用例不配置向量模型。显式请求语义排序时应解释回退，不能编出主题分数。"""

    def api(run: Run, step: Step):
        return run.api.call("POST", relations(step) + "/preview", {"mode": "semantic", **step.data})

    def settle(run: Run, step: Step, result: dict):
        local = run.api.call("POST", relations(step) + "/preview", {"mode": "local", "focusId": step.data["focusId"]})
        if not result.get("note") or "向量" not in result["note"] or not local["items"] or result["items"] != local["items"]:
            raise ValueError("没有说明缺少本机向量，或回退结果偏离原始线索")
        for item in result["items"]:
            if item["method"] != "terms-v1" or any(item.get(key) is not None for key in ("x", "s", "sTopic", "dimensions")):
                raise ValueError("无向量模式出现未计算的分值")


@action("diagram.create")
class Draw:
    def api(run: Run, step: Step):
        path = f"/nodes/{step.real}/diagrams"
        draft = run.api.call("POST", path + "/preview", {})
        if not 1 <= len(draft["items"]) <= 3:
            raise ValueError("候选图示数量不合适")
        first = draft["items"][0]
        if step.data.get("cancel"):
            return {"sources": first["messageIds"]}
        body = {"draftId": draft["draftId"], "candidateId": first["id"], "type": "flow", "mode": "local", "requestId": new()}
        saved = run.api.call("POST", path, body)
        if run.api.call("POST", path, body) != saved:
            raise ValueError("再次点击生成了不同的图示")
        return {"diagramId": saved["id"], "sources": first["messageIds"]}

    def settle(run: Run, step: Step, result: dict):
        data = run.b.named(step.data)
        if run.b.named(result["sources"]) != [data["message"]]:
            raise ValueError("候选图示没有限定在本节点的最新完整问题")
        if data.get("cancel"):
            if run.api.call("GET", f"/nodes/{step.real}/diagrams"):
                raise ValueError("取消后仍保存了图示")
            return
        node = run.world.nodes[step.target]
        key = run.n(result["diagramId"])
        labels = data["labels"]
        spec = {
            "type": "flow", "title": node["title"] + " · 流程", "version": 1,
            "items": [{"id": f"p{i}", "label": label, "refs": ["m1"]} for i, label in enumerate(labels, 1)],
            "edges": [{"from": f"p{i}", "to": f"p{i + 1}", "label": ""} for i in range(1, len(labels))],
        }
        run.world.knowledge.diagrams[key] = {
            "node": step.target, "region": node["region"], "type": "flow", "messages": [data["message"]], "spec": spec,
        }
        run.world.record_knowledge(node["region"], "diagram", step.target, diagram=key, template="flow")


class StaticFile(HTMLParser):
    """不执行导出的网页。核对标记、事件、外部引用、编码与文本内容。"""

    def __init__(self):
        super().__init__()
        self.words = []
        self.tags = set()

    def handle_starttag(self, tag, attrs):
        self.tags.add(tag)
        if tag in ("iframe", "script", "img", "object", "link", "foreignobject", "embed", "image", "a", "stylelink"):
            raise ValueError("离线文件包含执行代码或外部资源")
        if any(name.startswith("on") or name in ("src", "href", "xlink:href") for name, _ in attrs):
            raise ValueError("导出文件有非静态属性")

    def handle_data(self, text):
        self.words.append(text)


@action("diagram.export")
class Export:
    def api(run: Run, step: Step):
        return {"html": run.api.call("GET", f"/diagrams/{step.real}/export")}

    def settle(run: Run, step: Step, result: dict):
        html = result["html"]
        export = StaticFile()
        export.feed(html)
        export.close()
        saved = run.world.knowledge.diagrams[step.target]
        if '<meta charset="utf-8">' not in html or "default-src 'none'" not in html or "svg" not in export.tags:
            raise ValueError("离线文件缺少 UTF-8、资源限制或流程图")
        if any(token in html for token in [*run.b.names.keys(), *step.data.get("exclude", []), "http://", "https://"]):
            raise ValueError("导出包含标识符、未选中的材料或外部链接")
        if not all(item["label"] in "".join(export.words) for item in saved["spec"]["items"]):
            raise ValueError("导出的文字版不完整")
        run.journal.keep(f"diagram/{step.id}.html", html.encode())
        digest = hashlib.sha256(html.encode()).hexdigest()
        if step.data.get("same") and run.draft.get("export") != digest:
            raise ValueError("两次导出的静态文件不一致")
        run.draft["export"] = digest
