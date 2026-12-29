"""Decide whether a node should be power-cycled. Pure functions, no I/O."""

from dataclasses import dataclass
from datetime import datetime, timedelta

CYCLES_ANNOTATION = "node-recovery.kensan-lab/cycles"


@dataclass(frozen=True)
class Limits:
    not_ready: timedelta = timedelta(minutes=5)
    cooldown: timedelta = timedelta(minutes=30)
    max_per_day: int = 2


@dataclass(frozen=True)
class NodeView:
    name: str
    ready: bool
    ready_since: datetime  # lastTransitionTime of the Ready condition
    unschedulable: bool  # cordoned
    cycles: tuple[datetime, ...]  # past power cycles, from the annotation


@dataclass(frozen=True)
class Decision:
    cycle: bool
    reason: str


def recent(cycles, now, window):
    return [c for c in cycles if now - c < window]


def decide(node, *, now, self_node, api_ok, ports_open, limits=Limits()):
    """Return whether to power-cycle `node`.

    `ports_open` is True when the node's wired IP answers on any probed port.
    """
    if not api_ok:
        return Decision(False, "api-unreachable")
    if node is None:
        return Decision(False, "node-not-found")
    if node.ready:
        return Decision(False, "ready")
    if now - node.ready_since < limits.not_ready:
        return Decision(False, "waiting")
    if node.unschedulable:
        return Decision(False, "cordoned")
    if node.name == self_node:
        return Decision(False, "self")
    if ports_open:
        return Decision(False, "ports-open")
    if recent(node.cycles, now, limits.cooldown):
        return Decision(False, "cooldown")
    if len(recent(node.cycles, now, timedelta(hours=24))) >= limits.max_per_day:
        return Decision(False, "daily-cap")
    return Decision(True, "power-cycle")
