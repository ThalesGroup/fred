"""Contract between dataset packages and the managed chat runner."""

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NamedTuple, NotRequired, Protocol, TypedDict, runtime_checkable


@dataclass(frozen=True)
class Config:
    root: Path
    keys: tuple[str, ...] = ()
    corpus_size: int | None = None
    selection: dict | None = None


class Task(TypedDict):
    """JSON-compatible so the same task can be replayed from a manifest."""

    id: str
    prompt: str
    inputs: list[str]
    metadata: dict[str, Any]
    provenance: dict[str, Any]
    source: NotRequired[str]
    files: NotRequired[dict[str, str]]


@dataclass(frozen=True)
class Result:
    answer: str
    outputs: Path


class Evaluation(NamedTuple):
    checks: dict[str, bool | None]
    metrics: dict[str, Any]


@runtime_checkable
class Benchmark(Protocol):
    def prepare(self, config: Config) -> Iterable[Task]: ...
    def evaluate(self, task: Task, result: Result) -> Evaluation: ...


@dataclass(frozen=True)
class Requirements:
    library: str | None = None
    fixed_pack: str | None = None
    default_case: str | None = None
