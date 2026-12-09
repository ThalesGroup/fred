import json
from types import SimpleNamespace

import pytest

from managed.benchmarks.gdpval import judge
from managed.benchmarks.gdpval.judge_cost import report

RULES = [dict(score=5, criterion="Usable"), dict(score=-2, criterion="Broken formula")]


def assessment():
    return judge.Assessment(
        items=[judge.Item(number=n, applies=True, evidence="Sheet 1") for n in (2, 1)]
    )


def test_signed_weights_and_complete_coverage():
    result = judge.weighted(RULES, assessment())
    assert (result["points"], result["maximum"], result["percent"]) == (3, 5, 60)
    for numbers in ([1], [1, 1], [1, 2, 3]):
        invalid = judge.Assessment(
            items=[judge.Item(number=n, applies=True, evidence="x") for n in numbers]
        )
        with pytest.raises(ValueError):
            judge.weighted(RULES, invalid)


@pytest.mark.parametrize(
    "a,b,result",
    [
        ("A", "B", "win"),
        ("B", "A", "loss"),
        ("tie", "tie", "tie"),
        ("A", "A", "inconsistent"),
        ("tie", "A", "inconsistent"),
    ],
)
def test_order_normalization(a, b, result):
    votes = [judge.Preference(winner=w, evidence="page 1") for w in (a, b)]
    assert judge.compare(*votes)["result"] == result


def test_grade_anonymous_swapped_and_cached(tmp_path, monkeypatch):
    gold = tmp_path / "gold.docx"
    candidate = tmp_path / "agent.docx"
    gold.write_text("one")
    candidate.write_text("two")
    monkeypatch.setattr(judge, "references", lambda *_: (gold, RULES))
    monkeypatch.setattr(judge, "attempts", lambda *_: [("run", "attempt", candidate)])
    monkeypatch.setattr(judge, "sources", lambda _: [judge.text("task")])
    monkeypatch.setattr(
        judge, "evidence", lambda path, **kw: [judge.text(path.read_text())]
    )
    calls = []
    interrupt = True

    def create(**request):
        if interrupt and len(calls) == 3:
            raise RuntimeError("quota")
        content = request["input"][0]["content"]
        calls.append([part["text"] for part in content])
        answer = (
            assessment()
            if len(calls) <= 2
            else judge.Preference(winner="A", evidence="page 1")
        )
        return SimpleNamespace(
            id=str(len(calls)),
            model="test",
            service_tier="default",
            status="completed",
            usage=None,
            output_text=answer.model_dump_json(),
        )

    monkeypatch.setattr(
        judge,
        "OpenAI",
        lambda **kw: SimpleNamespace(responses=SimpleNamespace(create=create)),
    )
    client = judge.Judge(tmp_path / "cache", "test")
    with pytest.raises(RuntimeError, match="quota"):
        judge.grade(tmp_path, [], dict(id="task"), client)
    partial = json.loads((tmp_path / "quality/run/attempt.json").read_text())
    assert partial["primary"]["percent"] == 60
    assert partial["comparison"]["result"] == "pending"
    assert len(partial["comparison"]["votes"]) == 1
    interrupt = False
    for _ in range(2):
        judge.grade(tmp_path, [], dict(id="task"), client)
    assert len(calls) == 4
    assert calls[1][2:] == ["Submission", "two"]
    assert calls[2][2:] == ["Submission A", "two", "Submission B", "one"]
    assert calls[3][2:] == ["Submission A", "one", "Submission B", "two"]
    result = json.loads((tmp_path / "quality/run/attempt.json").read_text())
    assert result["comparison"]["result"] == "inconsistent"
    assert result["primary"]["percent"] == 60
    assert len((tmp_path / "cache/usage.jsonl").read_text().splitlines()) == 4


def test_cost_separates_cache_writes_reads_and_output():
    usage = dict(
        input_tokens=12000,
        output_tokens=100,
        total_tokens=12100,
        input_tokens_details=dict(
            cached_tokens=4000,
            cache_write_tokens=7000,
            cache_write_tokens_details=dict(ttl_30m_tokens=5000, ttl_12h_tokens=2000),
        ),
    )
    line = json.dumps(
        dict(
            id="a",
            label="task gold",
            model="gpt-6.2-astra",
            tier="default",
            usage=usage,
        )
    )
    result = report([line, line])
    assert result["total"]["estimated_usd"] == pytest.approx(0.1036)
    assert result["gold"]["calls"] == 1

    sol = json.dumps(dict(json.loads(line), id="b", model="gpt-6.2-sol"))
    mixed = report([line, sol])
    assert mixed["gpt-6.2-sol"]["estimated_usd"] == pytest.approx(0.0259)
    assert mixed["total"]["estimated_usd"] == pytest.approx(0.1295)
    assert report([line, sol], model="gpt-6.2-sol")["total"] == mixed["gpt-6.2-sol"]


def test_cached_only_never_constructs_a_paid_client(tmp_path, monkeypatch):
    monkeypatch.setattr(
        judge, "OpenAI", lambda **kw: pytest.fail("Unexpected API client")
    )
    client = judge.Judge(tmp_path, "test", cached_only=True)
    with pytest.raises(ValueError, match="No cached judgment"):
        client.ask("missing", [judge.text("task")], judge.Preference)
