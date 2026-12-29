"""node-recovery: power-cycle a frozen node through its Tapo plug.

Design: kensan-lab docs/architecture/node-recovery.md
"""

import asyncio
import json
import logging
import os
import socket
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .decide import Limits, decide, recent
from .kube import Conflict, Kube, node_view
from .power import Plug

log = logging.getLogger("node-recovery")
HEARTBEAT = Path("/tmp/heartbeat")


def ports_open(ip, ports=(10250, 22), timeout=2.0):
    for port in ports:
        try:
            with socket.create_connection((ip, port), timeout=timeout):
                return True
        except OSError:
            continue
    return False


@dataclass
class Target:
    node: str
    ip: str
    plug: object


@dataclass
class Recovery:
    kube: object
    targets: list
    self_node: str
    dry_run: bool = True
    limits: Limits = field(default_factory=Limits)
    probe: object = ports_open
    off_seconds: int = 30
    reported: dict = field(default_factory=dict)  # node -> last dry-run report

    async def step(self, now):
        api_ok = self.kube.healthy()
        for target in self.targets:
            obj = self.kube.get_node(target.node) if api_ok else None
            view = node_view(obj) if obj else None
            if view and not view.ready and self.self_node != target.node:
                await self.ensure_on(target, view, now)
            open_ = (view is not None and not view.ready
                     and self.probe(target.ip))
            decision = decide(view, now=now, self_node=self.self_node,
                              api_ok=api_ok, ports_open=open_, limits=self.limits)
            log.info(json.dumps({"node": target.node, "decision": decision.reason,
                                 "dry_run": self.dry_run}))
            if decision.cycle:
                await self.act(target, obj, view, now)

    async def ensure_on(self, target, view, now):
        # A restart in the middle of a cycle can leave the plug off. Only
        # plugs this service cycled recently are turned back on.
        if self.dry_run or not recent(view.cycles, now, self.limits.cooldown):
            return
        if not await target.plug.is_on():
            ok = await target.plug.turn_on()
            self.kube.event(target.node, "PowerRestored" if ok else "PowerOnFailed",
                            "plug was off after an interrupted cycle", warning=not ok)

    async def act(self, target, obj, view, now):
        if self.dry_run:
            last = self.reported.get(target.node)
            if last is None or now - last >= self.limits.cooldown:
                self.reported[target.node] = now
                self.kube.event(target.node, "WouldPowerCycle",
                                "dry-run: node would be power-cycled")
            return
        keep = recent(view.cycles, now, timedelta(hours=24))
        try:
            self.kube.record_cycles(target.node, obj["metadata"]["resourceVersion"],
                                    [*keep, now])
        except Conflict:
            log.info(json.dumps({"node": target.node, "decision": "lock-lost"}))
            return
        self.kube.event(target.node, "PowerCycling", "node unresponsive; cycling its plug")
        ok = await target.plug.cycle(self.off_seconds)
        self.kube.event(target.node, "PowerCycled" if ok else "PowerOnFailed",
                        "plug is back on" if ok else "could not confirm power on",
                        warning=not ok)


def load():
    config = json.loads(Path(os.environ.get("CONFIG", "/etc/node-recovery/config.json"))
                        .read_text())
    creds = Path(os.environ.get("TAPO_DIR", "/etc/node-recovery/tapo"))
    user = (creds / "username").read_text().strip()
    password = (creds / "password").read_text().strip()
    targets = [Target(t["node"], t["ip"], Plug(user, password, t["tapo"]["ip"], t["tapo"]["mac"]))
               for t in config["targets"]]
    limits = Limits(not_ready=timedelta(minutes=config["notReadyMinutes"]),
                    cooldown=timedelta(minutes=config["cooldownMinutes"]),
                    max_per_day=config["maxPerDay"])
    dry_run = os.environ.get("DRY_RUN", "true").lower() != "false"
    return Recovery(Kube(), targets, os.environ["NODE_NAME"], dry_run, limits), \
        config["intervalSeconds"]


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    recovery, interval = load()
    log.info(json.dumps({"start": True, "dry_run": recovery.dry_run,
                         "self": recovery.self_node}))
    while True:
        try:
            asyncio.run(recovery.step(datetime.now(timezone.utc)))
        except Exception:  # noqa: BLE001 - keep the loop alive; logged below
            log.exception("step failed")
        HEARTBEAT.touch()
        time.sleep(interval)


if __name__ == "__main__":
    main()
