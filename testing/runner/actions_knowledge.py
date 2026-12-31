"""图示及离线导出验证。"""

import hashlib
from html.parser import HTMLParser

from testing.runner.actions import new
from testing.runner.registry import Step, action
from testing.runner.run import Run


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
