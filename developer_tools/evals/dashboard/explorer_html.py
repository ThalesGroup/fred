"""HTML helpers shared by single and repeated trace cards."""

import html
import json


def E(x):
    return html.escape(str(x))


def J(x):
    return json.dumps(x, ensure_ascii=False, indent=2)


def fmt(x):
    try:
        x = json.loads(x)
    except (ValueError, TypeError):
        pass
    return E(x if isinstance(x, str) else J(x))


def link(f, t):
    return f'<a href="{f.resolve().as_uri()}">{E(t)}</a> '


def box(t, x):
    return "<details><summary>" + E(t) + "</summary><pre>" + fmt(x) + "</pre></details>"
