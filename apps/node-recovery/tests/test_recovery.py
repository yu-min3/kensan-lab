import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest

from node_recovery.decide import CYCLES_ANNOTATION, Limits, NodeView, decide
from node_recovery.kube import Conflict, cycles_patch, node_view
from node_recovery.main import Recovery, Target

NOW = datetime(2026, 12, 29, 12, 0, tzinfo=timezone.utc)
LONG_AGO = NOW - timedelta(minutes=10)


def view(**kw):
    base = dict(name="node-a", ready=False, ready_since=LONG_AGO,
                unschedulable=False, cycles=())
    base.update(kw)
    return NodeView(**base)


def run(node, **kw):
    args = dict(now=NOW, self_node="node-c", api_ok=True, ports_open=False)
    args.update(kw)
    return decide(node, **args)


@pytest.mark.parametrize("node, kw, reason", [
    (view(), {"api_ok": False}, "api-unreachable"),
    (None, {}, "node-not-found"),
    (view(ready=True), {}, "ready"),
    (view(ready_since=NOW - timedelta(minutes=4)), {}, "waiting"),
    (view(unschedulable=True), {}, "cordoned"),
    (view(), {"self_node": "node-a"}, "self"),
    (view(), {"ports_open": True}, "ports-open"),
    (view(cycles=(NOW - timedelta(minutes=20),)), {}, "cooldown"),
    (view(cycles=(NOW - timedelta(hours=5), NOW - timedelta(hours=2))), {}, "daily-cap"),
])
def test_skips(node, kw, reason):
    decision = run(node, **kw)
    assert (decision.cycle, decision.reason) == (False, reason)


def test_cycles_when_everything_points_to_a_frozen_node():
    assert run(view(cycles=(NOW - timedelta(hours=30),))).cycle


def test_one_old_cycle_does_not_hit_the_daily_cap():
    assert run(view(cycles=(NOW - timedelta(hours=3),))).cycle


def test_limits_are_configurable():
    node = view(ready_since=NOW - timedelta(minutes=2))
    assert run(node, limits=Limits(not_ready=timedelta(minutes=1))).cycle


def node_obj(**annotations):
    return {
        "metadata": {"name": "node-a", "resourceVersion": "42", "annotations": annotations},
        "spec": {},
        "status": {"conditions": [{"type": "Ready", "status": "Unknown",
                                   "lastTransitionTime": "2026-12-29T11:50:00Z"}]},
    }


def test_node_view_reads_ready_time_and_history():
    v = node_view(node_obj(**{CYCLES_ANNOTATION: '["2026-12-29T09:00:00+00:00"]'}))
    assert not v.ready and v.ready_since == LONG_AGO
    assert v.cycles == (datetime(2026, 12, 29, 9, tzinfo=timezone.utc),)


def test_broken_annotation_is_treated_as_no_history():
    assert node_view(node_obj(**{CYCLES_ANNOTATION: "garbage"})).cycles == ()


def test_patch_carries_resource_version_as_a_lock():
    patch = cycles_patch("42", [NOW])
    assert patch["metadata"]["resourceVersion"] == "42"
    assert json.loads(patch["metadata"]["annotations"][CYCLES_ANNOTATION]) == [NOW.isoformat()]


class FakeKube:
    def __init__(self, obj, conflict=False):
        self.obj, self.conflict = obj, conflict
        self.events, self.recorded = [], []

    def healthy(self):
        return True

    def get_node(self, name):
        return self.obj

    def record_cycles(self, name, rv, cycles):
        if self.conflict:
            raise Conflict(name)
        self.recorded.append((rv, cycles))

    def event(self, node, reason, message, warning=False):
        self.events.append(reason)


class FakePlug:
    def __init__(self, on=True):
        self.on, self.cycled = on, 0

    async def is_on(self):
        return self.on

    async def turn_on(self):
        self.on = True
        return True

    async def cycle(self, off_seconds):
        self.cycled += 1
        return True


def recovery(kube, plug, dry_run):
    return Recovery(kube, [Target("node-a", "192.0.2.10", plug)], "node-c",
                    dry_run=dry_run, probe=lambda ip: False)


def test_dry_run_reports_once_and_never_touches_power():
    kube, plug = FakeKube(node_obj()), FakePlug()
    r = recovery(kube, plug, dry_run=True)
    asyncio.run(r.step(NOW))
    asyncio.run(r.step(NOW + timedelta(minutes=1)))
    assert plug.cycled == 0 and kube.recorded == []
    assert kube.events == ["WouldPowerCycle"]


def test_execute_records_then_cycles():
    kube, plug = FakeKube(node_obj()), FakePlug()
    asyncio.run(recovery(kube, plug, dry_run=False).step(NOW))
    assert plug.cycled == 1
    assert kube.recorded == [("42", [NOW])]
    assert kube.events == ["PowerCycling", "PowerCycled"]


def test_lock_conflict_means_another_instance_acts():
    kube, plug = FakeKube(node_obj(), conflict=True), FakePlug()
    asyncio.run(recovery(kube, plug, dry_run=False).step(NOW))
    assert plug.cycled == 0 and kube.events == []


def test_interrupted_cycle_turns_the_plug_back_on():
    recent = (NOW - timedelta(minutes=3)).isoformat()
    kube, plug = FakeKube(node_obj(**{CYCLES_ANNOTATION: json.dumps([recent])})), FakePlug(on=False)
    asyncio.run(recovery(kube, plug, dry_run=False).step(NOW))
    assert plug.on and plug.cycled == 0
    assert kube.events == ["PowerRestored"]


def test_a_cordoned_node_switched_off_by_hand_is_left_alone():
    kube, plug = FakeKube(node_obj()), FakePlug(on=False)
    kube.obj["spec"]["unschedulable"] = True
    asyncio.run(recovery(kube, plug, dry_run=False).step(NOW))
    assert not plug.on and kube.events == []


class MultiKube(FakeKube):
    """Two frozen nodes; records which ones were read and patched."""

    def __init__(self):
        super().__init__(None)
        self.read = []

    def get_node(self, name):
        self.read.append(name)
        obj = node_obj()
        obj["metadata"]["name"] = name
        return obj

    def record_cycles(self, name, rv, cycles):
        self.recorded.append(name)


def test_only_configured_targets_are_read_and_patched():
    kube = MultiKube()
    targets = [Target("node-a", "192.0.2.10", FakePlug()), Target("node-b", "192.0.2.11", FakePlug())]
    r = Recovery(kube, targets, "node-c", dry_run=False, probe=lambda ip: False)
    asyncio.run(r.step(NOW))
    assert kube.read == ["node-a", "node-b"] and kube.recorded == ["node-a", "node-b"]
