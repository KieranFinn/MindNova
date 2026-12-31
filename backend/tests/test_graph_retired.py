"""历史回放使用旧数据，正式应用不再提供视图和关系编辑接口。"""

from tests.http_helpers import new_region
from tests.legacy_graph import legacy_graph_client
from tests.test_graph_views import change


async def test_retired_graph_commands_are_absent_even_with_legacy_data(client, legacy_graph_client):
    region = await new_region(client)
    base = "/api/v1/regions/" + region["id"]
    old = base + "/views/network"
    data = change(positions=[{"nodeId": region["rootNodeId"], "x": 12, "y": 4}])
    stored = await legacy_graph_client.put(old, json=data)
    assert stored.is_success, stored.text
    for method, path in (
        ("GET", "/views/network"), ("PUT", "/views/hierarchy"), ("DELETE", "/views/network"),
        ("POST", "/views/hierarchy/preview"), ("POST", "/views/hierarchy/apply"),
        ("POST", "/relations/preview"), ("POST", "/relations/analyze"), ("POST", "/relations"),
        ("GET", "/relations"), ("POST", "/groups/apply"), ("POST", "/groups/name"),
    ):
        assert (await client.request(method, base + path)).status_code == 404, path
    assert (await legacy_graph_client.get(old)).json() == stored.json()
    assert (await client.get(base + "/nodes")).json()[0]["id"] == region["rootNodeId"]
