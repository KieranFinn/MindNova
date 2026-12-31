"""按题复核、历史截止、区域隔离和撤回清理。"""
import json

from sqlalchemy import select, update

from domain.analysis import BigBangReport
from domain.datetime_utils import utc_now
from domain.evidence import content_revision
from infra.db import DBMessage, DBReport
from infra.repositories import ReportRepository
from infra.repositories.study import StudyRepository
from tests.conftest import create_region, save_messages


async def test_dispute_applies_to_one_question_without_rewriting_earlier_history(db, message_repo):
    region = await create_region(db)
    _, answer = await save_messages(message_repo, region.root_node_id, 2)
    rev = content_revision(answer.content)
    study, reports = StudyRepository(db), ReportRepository(db)

    async def mark(kind, deck="a", question="1"):
        return await study.record(
            region_id=region.id, node_id=answer.node_id, message_id=answer.id, source_revision=rev,
            kind=kind, subject_id=deck, version=1, operation_id=kind + question, evidence={"questionId": question},
        )

    first = await mark("practice.answered")
    hint = await mark("practice.hint")
    shown = await mark("practice.revealed")
    other = await mark("practice.answered", question="2")
    deck = await mark("practice.answered", deck="b")
    prediction = await mark("studio.prediction")
    for seq in (first, other, deck, prediction):
        await reports.save(BigBangReport(str(seq), region.id, {
            "overview": "合成对照", "source_ids": [answer.id], "checks": [seq],
            "scope": {answer.id: [answer.node_id, None, rev]},
        }, False, utc_now()))
    assert await reports.report_check_live(region.id, first)
    assert (await study.by_seq(region.id, first)).source_revision == rev
    assert await study.by_seq("other", first) is None
    cutoff = await mark("practice.disputed")
    assert {f.seq for f in await study.recent(region.id, before=cutoff)} == {first, hint, shown, other, deck, prediction}
    assert {f.seq for f in await study.recent(region.id)} == {other, deck, prediction, cutoff}
    current = await reports.list_by_region(region.id)
    assert {item.id for item in current} == {str(seq) for seq in (first, other, deck, prediction)}
    for report in current:
        live = report.id not in (str(first), str(prediction))
        assert await reports.report_check_live(region.id, int(report.id)) is live
        assert bool(report.content.get("unavailable")) is not live
    await db.execute(update(DBMessage).where(DBMessage.id == answer.id).values(content="回答已改写"))
    assert await study.by_seq(region.id, other) is None
    assert all(item.content.get("unavailable") for item in await reports.list_by_region(region.id))


async def test_cleaning_hidden_reports_is_scoped_and_can_rollback(db, message_repo):
    region = await create_region(db)
    _, answer = await save_messages(message_repo, region.root_node_id, 2)
    reports = ReportRepository(db)
    at = utc_now()
    for key in ("b", "visible", "a", "outside"):
        body = {"overview": key, "source_ids": [answer.id if key == "visible" else "missing"]}
        await reports.save(BigBangReport(key, "other" if key == "outside" else region.id, body, False, at))
    await db.commit()
    assert await reports.report_by_id(region.id, "outside") is None
    assert await reports.latest("missing") is None
    ordered = await reports.list_by_region(region.id)
    assert [item.id for item in ordered] == ["a", "b", "visible"]
    assert await reports.latest(region.id) == ordered[-1]
    assert await reports.report_by_id(region.id, "a") == ordered[0]

    async def snapshot():
        rows = await db.execute(select(DBReport.id, DBReport.stale, DBReport.content))
        return {key: (stale, json.loads(content)) for key, stale, content in rows}

    original = await snapshot()
    held = await db.get(DBReport, "a")
    await reports.mark_region_stale(region.id)
    cleaned = await snapshot()
    assert (held.stale, json.loads(held.content)) == cleaned["a"]
    assert cleaned["outside"] == original["outside"]
    assert cleaned["visible"] == (True, original["visible"][1])
    for key in ("a", "b"):
        stale, body = cleaned[key]
        assert stale and body["unavailable"] and body["source_ids"] == [] and body["overview"] != key
    await db.rollback()
    assert await snapshot() == original
