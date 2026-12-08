"""INACTIVE startup proposal. No CLI, AWS, subprocess or deployment integration.

Only dependency-injected LOCAL test adapters may run this controller. The live
guard still constructs staging_guard.Policy with its 2048 MiB entry check.
Approval, host integration and systemd fault drills remain separate checkpoints.
"""
from dataclasses import dataclass
import math
import time
from staging_guard import Policy

CAPS = {"db": 512, "tools": 384, "app": 2048}
PROPOSED_ENTRY_MIB = 1984
EARLY_ABORT_MIB = 1152
GUARD_OVERHEAD_MIB = 64
HOST_VARIATION_MIB = 128
RESERVE_MIB = EARLY_ABORT_MIB + GUARD_OVERHEAD_MIB + HOST_VARIATION_MIB


class ProposedPolicy(Policy):
    """Explicit local candidate, never selected by the active guard/unit."""
    def check(self, sample):
        self.check_observation(sample)
        if self.first and sample["available_mib"] < PROPOSED_ENTRY_MIB:
            raise RuntimeError("proposed 1984 MiB entry failed")
        self.check_operating(sample)


@dataclass
class Observation:
    metrics: dict
    running: frozenset
    used_mib: dict


def required_available(observation, incoming=None):
    """Reserve remaining cap growth; never credit exited tools until remeasured.

MemAvailable already reflects current allocations. Only the remaining growth to
each resident container's cap is reserved, plus the full incoming container cap.
    used_mib must be a measured non-reclaimable lower bound (local Linux adapter
    uses memory.stat anon), never memory.current including reclaimable cache.
    These budgets are estimates, not a kernel admission guarantee.
"""
    if not observation.running <= CAPS.keys() or set(observation.used_mib) != set(observation.running):
        raise ValueError("missing or unexpected staging memory accounting")
    headroom = 0
    for service in observation.running:
        value = observation.used_mib[service]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not 0 <= value <= CAPS[service]:
            raise ValueError("invalid staging memory usage")
        headroom += CAPS[service] - value
    if incoming:
        if incoming not in CAPS or incoming in observation.running:
            raise ValueError("invalid next phase")
        headroom += CAPS[incoming]
    return RESERVE_MIB + headroom


class SequentialStartup:
    """Monitor before/while/after every bounded asynchronous operation.

Backend contract: start_db/migrate/stop_tools/start_app return operations with
poll() -> None while running, zero on success. observe() returns one fresh
Observation (including fresh dummy Pedometer health in LOCAL tests). stop_staging
must verify exact project/IDs and may never restart/stop any shared service.
"""
    def __init__(self, backend, clock=time.monotonic, sleep=time.sleep):
        if backend.local_only is not True:
            raise ValueError("proposal is local-test-only; no live adapter authorized")
        self.backend, self.clock, self.sleep = backend, clock, sleep
        self.policy = ProposedPolicy()
        self.trace = []

    def checkpoint(self, label, allowed, exact=None, incoming=None, reserve=False):
        shot = self.backend.observe()
        event = dict(phase=label, availableMiB=shot.metrics.get("available_mib"),
                     requiredMiB=None, running=sorted(shot.running),
                     residentAnonMiB=dict(shot.used_mib), metrics=dict(shot.metrics), status="rejected")
        # Retain the unsafe observation even if policy validation throws.
        self.trace.append(event)
        self.policy.check(shot.metrics)
        required_available(shot)  # Validate all accounting, including mid-phase.
        if not shot.running <= allowed or {"app", "tools"} <= shot.running:
            raise RuntimeError("unexpected container or application/tools overlap")
        if exact is not None and shot.running != exact:
            raise RuntimeError("phase completion not verified")
        required = self.phase_reserve(shot, incoming) if reserve else EARLY_ABORT_MIB
        event["requiredMiB"] = required
        if shot.metrics["available_mib"] < required:
            raise RuntimeError("insufficient reserve before " + label)
        if reserve and (shot.metrics["pedometer_status"] != 200 or shot.metrics["pedometer_seconds"] >= .5):
            raise RuntimeError("Pedometer not healthy enough for phase admission")
        event["status"] = "accepted"
        return shot

    def phase_reserve(self, observation, incoming):
        return required_available(observation, incoming)

    def operation(self, name, start, allowed, timeout):
        operation = start()
        deadline = self.clock() + timeout
        while True:
            # Observe even if command exits immediately: no unsampled transition.
            self.checkpoint(name, allowed)
            status = operation.poll()
            if status is not None:
                if status != 0:
                    raise RuntimeError(name + " command failed")
                return
            if self.clock() >= deadline:
                raise RuntimeError(name + " timed out")
            self.sleep(1)

    def run(self):
        try:
            self.checkpoint("PostgreSQL admission", frozenset(), exact=frozenset(), incoming="db", reserve=True)
            self.operation("PostgreSQL startup", self.backend.start_db, {"db"}, 120)
            self.checkpoint("migration admission", {"db"}, exact={"db"}, incoming="tools", reserve=True)
            self.operation("migrations", self.backend.migrate, {"db", "tools"}, 600)
            # Explicit cleanup and verified absence, even with compose run --rm.
            self.operation("tools cleanup", self.backend.stop_tools, {"db", "tools"}, 30)
            self.checkpoint("application admission", {"db"}, exact={"db"}, incoming="app", reserve=True)
            self.operation("application startup", self.backend.start_app, {"db", "app"}, 180)
            self.checkpoint("running acceptance", {"db", "app"}, exact={"db", "app"}, reserve=True)
            return self.trace
        except BaseException:
            # Cancel the in-flight LOCAL command before cleanup: it must not create
            # a late container after the staging scope was checked/stopped.
            try:
                self.backend.cancel_pending()
            finally:
                self.backend.stop_staging()
            raise

    def monitor_running(self):
        """LOCAL proposed continuous handoff, same counters, no elapsed expiry."""
        try:
            while True:
                self.checkpoint("continuous operation", {"db", "app"}, exact={"db", "app"})
                self.sleep(1)
        except BaseException:
            try:
                self.backend.cancel_pending()
            finally:
                self.backend.stop_staging()
            raise
