import json

import pytest

from managed.cost import cost
from managed.dashboard.explorer import render


def test_offline_report_keeps_trace_text_inside_script():
    trace = "</script><script>alert(1)</script>@APP@"
    page = render({"task": trace}, {}, "")
    payload = page.split("const data=", 1)[1].split(";\nconst repeated=", 1)[0]
    assert json.loads(payload)["task"] == trace
    assert trace not in page
    assert "<script src=" not in page
    assert "echarts.init(" in page


def test_estimated_cost_separates_cache_reads_and_writes():
    usage = dict(
        input_tokens=100,
        output_tokens=10,
        cache_read_tokens=20,
        cache_creation_tokens=5,
    )
    assert cost("Sol", usage) == pytest.approx(
        (75 * 2 + 20 * 0.1 + 5 * 2.5 + 10 * 10) / 1e6
    )
    assert cost("Medium", usage) == pytest.approx(
        (80 * 1.5 + 20 * 0.15 + 10 * 7.5) / 1e6
    )
    assert cost("Small", None) is None
    assert cost("unknown", usage) is None
    assert cost("Small", dict(usage, input_tokens=1)) is None
