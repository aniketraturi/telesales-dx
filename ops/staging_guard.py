"""Staging-only Linux safety guard. Python 3.9; installation needs separate approval.

No threshold override, deployment, AWS mutation, daemon restart or global Docker stop.
Run under the supplied systemd unit: ExecStopPost covers SIGKILL/watchdog failures.
"""
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request

PROJECT = "telesales-dx-staging"
# Compose derives this label from the FIRST -f file's parent, not the shell cwd.
WORKDIR = "/opt/apps/telesales-dx"
CONFIGDIR = WORKDIR + "/staging"
DATA = "/var/lib/telesales-dx/staging"
PEDOMETER = "https://dx.morabu.com/pedometer/"
ENTRY_MIB = 2048


def pedometer_command():
    # Probe the real HTTPS nginx/Pedometer route, with hostname/SNI and CA checking,
    # without depending on outbound DNS/public-IP hairpin connectivity. External
    # reachability is verified separately; a network-path blip is not host pressure.
    return ["curl", "--silent", "--show-error", "--max-time", "5",
            "--resolve", "dx.morabu.com:443:127.0.0.1", "--noproxy", "dx.morabu.com",
            "--output", "/dev/null", "--write-out", "%{http_code}", PEDOMETER]


def command_label(args):
    """Allowlisted operation labels only; never log argv, environment or stderr."""
    program = Path(args[0]).name.lower() if args else ''
    if program == 'curl':
        return 'pedometer_https_probe' if PEDOMETER in args else 'http_probe'
    if program == 'docker':
        for action in ('compose', 'events', 'inspect', 'stats', 'exec', 'ps', 'stop', 'kill', 'image'):
            if action in args[1:]:
                return 'docker_' + action
        return 'docker_operation'
    if program == 'systemctl':
        return 'systemd_operation'
    if program == 'aws':
        return 'aws_identity_check' if 'get-caller-identity' in args else 'aws_operation'
    return 'external_operation'


def run(args, timeout=15):
    # Never include stderr/config/environment in an exception: it can contain secrets.
    try:
        result = subprocess.run(args, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RuntimeError("command timed out: " + command_label(args)) from None
    except OSError:
        raise RuntimeError("command unavailable: " + command_label(args)) from None
    if result.returncode:
        raise RuntimeError("command failed: {} exit={}".format(command_label(args), result.returncode))
    return result.stdout.decode()


class DockerScope:
    def __init__(self, command=None):
        self.command = command or ["docker"]

    def inspect(self, ident):
        if not re.fullmatch(r"[0-9a-f]{64}", ident):
            raise ValueError("invalid container ID")
        row = json.loads(run(self.command + ["inspect", ident]))[0]
        labels = row["Config"].get("Labels") or {}
        if (row["Id"] != ident or labels.get("com.docker.compose.project") != PROJECT
                or labels.get("com.docker.compose.service") not in ("app", "db", "tools")
                or labels.get("com.docker.compose.project.working_dir") != WORKDIR):
            raise ValueError("container outside approved staging scope")
        for mount in row.get("Mounts", []):
            source = mount.get("Source", "")
            if (mount.get("Type") != "bind" or not source.startswith(DATA + "/")
                    or ".." in source.split("/") or str(PurePosixPath(source)) != source):
                raise ValueError("unsafe staging mount")
        return row

    def exited(self, row):
        ident = row["Id"]
        try:
            return not self.inspect(ident)["State"]["Running"]
        except RuntimeError:
            labels = row["Config"]["Labels"]
            if (labels.get("com.docker.compose.service") != "tools"
                    or labels.get("com.docker.compose.oneoff", "").lower() != "true"):
                raise
            # Compose can remove a completed migration before the second inspect.
            if run(self.command + ["ps", "-aq", "--no-trunc", "--filter", "id=" + ident]).strip():
                raise
            return True

    def rows(self):
        ids = run(self.command + ["ps", "-aq", "--no-trunc", "--filter",
                                 "label=com.docker.compose.project=" + PROJECT]).split()
        result = []
        for ident in ids:
            try:
                result.append(self.inspect(ident))
            except RuntimeError:
                # A successful --rm tools invocation can vanish between list/inspect.
                # Only verified absence permits skipping; a failed Docker check aborts.
                if run(self.command + ["ps", "-aq", "--no-trunc", "--filter", "id=" + ident]).strip():
                    raise
        return result

    def running_ids(self):
        return run(self.command + ["ps", "-q", "--no-trunc", "--filter",
                                  "label=com.docker.compose.project=" + PROJECT]).split()

    def oom_events(self, since, until):
        output = run(self.command + ["events", "--since", str(since), "--until", str(until),
            "--filter", "type=container", "--filter", "event=oom", "--filter",
            "label=com.docker.compose.project=" + PROJECT, "--format", "{{json .}}"])
        for line in output.splitlines():
            event = json.loads(line)
            labels = event["Actor"]["Attributes"]
            if event.get("Action") != "oom" or labels.get("com.docker.compose.project") != PROJECT:
                raise ValueError("unexpected Docker event stream")
        return bool(output.strip())

    def stop(self):
        # Independently validate each candidate, so one unsafe candidate does not prevent
        # stopping the other verified staging containers. Never act on a name prefix.
        ids = run(self.command + ["ps", "-q", "--no-trunc", "--filter",
                                 "label=com.docker.compose.project=" + PROJECT]).split()
        errors = []
        rows = []
        for ident in ids:
            try:
                rows.append(self.inspect(ident))
            except Exception:
                errors.append("unverified container: no stop attempted")
        rows.sort(key=lambda row: row["Config"]["Labels"]["com.docker.compose.service"] == "db")
        for row in rows:
            ident = row["Id"]
            try:
                self.inspect(ident)  # Revalidate immediately before mutation.
                try:
                    run(self.command + ["stop", "--time", "3", ident], timeout=6)
                except RuntimeError:
                    self.inspect(ident)
                    run(self.command + ["kill", ident])
                # A removed --rm tools container is absent from the running list.
            except Exception:
                running = run(self.command + ["ps", "-q", "--no-trunc", "--filter", "id=" + ident]).split()
                if running:
                    errors.append("verified staging container could not be stopped")
        remaining = run(self.command + ["ps", "-q", "--filter",
                                       "label=com.docker.compose.project=" + PROJECT]).split()
        if remaining or errors:
            raise RuntimeError("staging shutdown incomplete; manual staging-only intervention required")


class Policy:
    def __init__(self, check_pedometer=True):
        self.check_pedometer = check_pedometer
        self.first = True
        self.swap_start = None
        self.previous = None
        self.since = {}
        self.bad_health = 0
        self.slow_health = 0

    def held(self, key, bad, now, seconds):
        if not bad:
            self.since.pop(key, None)
            return False
        self.since.setdefault(key, now)
        return now - self.since[key] >= seconds

    def check(self, sample):
        self.check_observation(sample)
        if self.first and sample["available_mib"] < ENTRY_MIB:
            raise RuntimeError("2048 MiB entry gate failed")
        self.check_operating(sample)

    def check_observation(self, sample):
        """Shared measurement validation; admission remains in check()."""
        required = ("at", "available_mib", "disk_gib", "swap_used_mib", "swap_free_mib",
                    "swap_rate_mib", "psi_some", "psi_full", "cpu_busy", "cpu_iowait",
                    "oom", "container_fault")
        if self.check_pedometer:
            required += ("pedometer_status", "pedometer_seconds")
        if any(key not in sample or not isinstance(sample[key], (int, float))
               or not math.isfinite(sample[key]) or sample[key] < 0 for key in required):
            raise ValueError("missing or invalid guard measurement")
        now = sample["at"]
        if self.previous is not None and not 0 < now - self.previous <= 5:
            raise ValueError("stale or nonmonotonic guard measurement")
        self.previous = now

    def check_operating(self, sample):
        """After admission: unchanged operating thresholds and counter history."""
        now = sample["at"]
        if self.first:
            self.swap_start = sample["swap_used_mib"]
            self.first = False
        if sample["available_mib"] < 1152:
            raise RuntimeError("RAM abort: early threshold 1152 MiB; hard floor 1024 MiB")
        if sample["disk_gib"] < 1:
            raise RuntimeError("1 GiB disk floor failed")
        if (sample["swap_used_mib"] - self.swap_start >= 64 or sample["swap_free_mib"] < 1024
                or self.held("swap", sample["swap_rate_mib"] >= 1, now, 10)):
            raise RuntimeError("swap abort")
        if self.pressure_breached(sample):
            raise RuntimeError("memory pressure abort")
        if sample["oom"] or sample["container_fault"]:
            raise RuntimeError("OOM/container health abort")
        if (self.held("cpu", sample["cpu_busy"] >= 85, now, 30)
                or self.held("cpu_severe", sample["cpu_busy"] >= 95, now, 10)
                or self.held("io", sample["cpu_iowait"] >= 20, now, 10)):
            raise RuntimeError("CPU/I/O abort")
        if self.check_pedometer:
            status = sample["pedometer_status"]
            self.bad_health = self.bad_health + 1 if status != 200 else 0
            self.slow_health = self.slow_health + 1 if sample["pedometer_seconds"] >= .5 else 0
            if (status == 0 or status >= 500 or self.bad_health >= 2
                    or sample["pedometer_seconds"] >= 1 or self.slow_health >= 2):
                raise RuntimeError("Pedometer availability/latency abort")

    def pressure_breached(self, sample):
        """Original default policy; staging's accepted policy overrides persistence."""
        return (sample["psi_full"] >= .1
                or self.held("psi", sample["psi_some"] >= 1, sample["at"], 10))


def settle_stop(scope, clock=time.monotonic, sleep=time.sleep):
    """ExecStopPost: also catch containers finishing an in-flight Docker creation.

Systemd kills the staging deployment process group first. Require ten quiet seconds,
not one empty listing; a command failure or failure to settle remains an error.
"""
    deadline = clock() + 30
    quiet_since = None
    while clock() < deadline:
        if scope.running_ids():
            quiet_since = None
        scope.stop()
        now = clock()
        if quiet_since is None:
            quiet_since = now
        if now - quiet_since >= 10:
            return
        sleep(1)
    raise RuntimeError("staging shutdown did not settle; manual staging-only intervention required")


def counters(path):
    return {parts[0].rstrip(":"): int(parts[1]) for parts in
            (line.split() for line in Path(path).read_text().splitlines()) if len(parts) == 2}


def psi_intervals(now, totals, previous):
    if set(totals) != {'full','some'} or any(not isinstance(value,int) or value < 0 for value in totals.values()):
        raise ValueError('invalid PSI totals')
    if previous is None:
        return dict(full=0.0,some=0.0)
    previous_at,old=previous
    elapsed=now-previous_at
    if elapsed <= 0 or any(totals[key] < old[key] for key in totals):
        raise ValueError('invalid PSI counter interval')
    return {key:100*(totals[key]-old[key])/(elapsed*1_000_000) for key in totals}


def container_state_fault(row):
    state = row['State']
    # Docker marks health unhealthy when a container is stopped, even after a
    # successful healthcheck and clean exit. Do not mistake deliberate cleanup
    # for the initiating failure; unhealthy RUNNING containers still abort.
    return bool(state.get('OOMKilled') or row.get('RestartCount', 0)
        or (state.get('Running') and state.get('Health', {}).get('Status') == 'unhealthy')
        or state.get('Status') in ('dead', 'restarting')
        or (state.get('Status') == 'exited' and state.get('ExitCode', 0)))


class Sampler:
    def __init__(self, scope, probe_pedometer=True):
        self.scope = scope
        self.probe_pedometer = probe_pedometer
        self.previous = None
        self.oom_start = counters("/proc/vmstat")["oom_kill"]
        self.events_since = int(time.time())
        self.previous_psi = None

    def sample(self):
        now = time.monotonic()
        mem = {line.split()[0].rstrip(":"): int(line.split()[1])
               for line in Path("/proc/meminfo").read_text().splitlines()}
        vm = counters("/proc/vmstat")
        cpu = [int(value) for value in Path("/proc/stat").read_text().splitlines()[0].split()[1:9]]
        swaps = vm["pswpin"] + vm["pswpout"]
        busy = iowait = rate = 0
        if self.previous:
            prev_time, prev_cpu, prev_swaps = self.previous
            delta = [a - b for a, b in zip(cpu, prev_cpu)]
            total = sum(delta)
            if total <= 0 or min(delta) < 0 or swaps < prev_swaps:
                raise ValueError("invalid interval counters")
            busy = 100 * (total - delta[3] - delta[4]) / total
            iowait = 100 * delta[4] / total
            rate = (swaps - prev_swaps) * os.sysconf("SC_PAGE_SIZE") / 1024 ** 2 / (now - prev_time)
        self.previous = (now, cpu, swaps)
        psi = {}
        psi_totals = {}
        for line in Path("/proc/pressure/memory").read_text().splitlines():
            parts = line.split()
            fields = dict(item.split("=") for item in parts[1:])
            psi[parts[0]] = float(fields["avg10"])
            psi_totals[parts[0]] = int(fields["total"])
        intervals = psi_intervals(now,psi_totals,self.previous_psi)
        self.previous_psi = (now, psi_totals)
        until = int(time.time())
        if until < self.events_since:
            raise ValueError("event clock moved backwards")
        # Includes auto-removed migration containers whose cgroup no longer exists.
        fault = int(self.scope.oom_events(self.events_since - 1, until))
        fault_details = ['Docker OOM event'] if fault else []
        self.events_since = until
        for row in self.scope.rows():
            state = row["State"]
            if container_state_fault(row):
                fault = 1
                fault_details.append(dict(id=row['Id'],state=state))
            if state.get("Running"):
                pid = state["Pid"]
                try:
                    group = Path("/proc/{}/cgroup".format(pid)).read_text().strip().splitlines()
                    unified = [line[3:] for line in group if line.startswith("0::")]
                    if len(unified) != 1 or ".." in unified[0].split("/"):
                        raise RuntimeError("cgroup v2 OOM monitoring unavailable")
                    events = counters("/sys/fs/cgroup" + unified[0] + "/memory.events")
                except (FileNotFoundError, ProcessLookupError):
                    # The container exited between inspect and this read (docker stop). Skip it
                    # only when Docker confirms; OOM events/state faults are still checked above.
                    # docker stop: the process can exit a moment before Docker reports it.
                    for _ in range(10):
                        if self.scope.exited(row):
                            break
                        time.sleep(0.5)
                    else:
                        raise
                    continue
                fault |= int(bool(events["oom"] or events["oom_kill"]))
                if events['oom'] or events['oom_kill']:
                    fault_details.append(dict(id=row['Id'],memoryEvents=events))
        sample = dict(at=now, available_mib=mem["MemAvailable"] / 1024,
                    disk_gib=shutil.disk_usage(DATA).free / 1024 ** 3,
                    swap_used_mib=(mem["SwapTotal"] - mem["SwapFree"]) / 1024,
                    swap_free_mib=mem["SwapFree"] / 1024, swap_rate_mib=rate,
                    psi_some=psi["some"], psi_full=psi["full"], cpu_busy=busy,
                    psi_some_interval=intervals['some'], psi_full_interval=intervals['full'],
                    psi_some_total_us=psi_totals['some'], psi_full_total_us=psi_totals['full'],
                    cpu_iowait=iowait, oom=vm["oom_kill"] - self.oom_start,
                    container_fault=fault, container_fault_details=fault_details)
        # Release admission callers still use the Pedometer probe. The live guard
        # must keep its sampling and watchdog independent of that endpoint.
        if self.probe_pedometer:
            started = time.monotonic()
            response = run(pedometer_command(), timeout=6)
            sample.update(pedometer_status=int(response),
                          pedometer_seconds=time.monotonic() - started,
                          pedometer_probe_route='loopback_tls')
        return sample


def notify(message):
    address = os.environ["NOTIFY_SOCKET"]
    if address.startswith("@"):
        address = "\0" + address[1:]
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as channel:
        channel.sendto(message.encode(), address)


def watch(scope, sampler, send=notify, sleep=time.sleep):
    policy = Policy(check_pedometer=False)
    try:
        while True:
            try:
                sample = sampler.sample()
            except Exception as error:
                # Record only safe operation labels, never raw command arguments/output.
                reason = str(error) if type(error) is RuntimeError else type(error).__name__
                print(json.dumps(dict(guardMeasurementFailure=reason,
                    at=time.monotonic(), failClosed=True)), flush=True)
                raise
            # Record the failed sample as well as healthy ones for abort diagnosis.
            print(json.dumps(sample), flush=True)
            policy.check(sample)
            send("READY=1\nWATCHDOG=1")
            sleep(1)
    finally:
        scope.stop()


def main():
    if os.environ.get("DOCKER_HOST") or os.environ.get("DOCKER_CONTEXT"):
        raise RuntimeError("Docker endpoint overrides forbidden")
    scope = DockerScope(["docker", "--host", "unix:///var/run/docker.sock"])
    if sys.argv[1:] == ["stop"]:
        settle_stop(scope)
        return
    if sys.argv[1:] != ["watch"]:
        raise ValueError("usage: staging_guard.py watch|stop")
    if sys.platform != "linux" or os.geteuid() != 0 or not os.environ.get("INVOCATION_ID") or not os.environ.get("NOTIFY_SOCKET"):
        raise RuntimeError("watch requires the reviewed root systemd unit")
    for directory in (Path(WORKDIR), Path(CONFIGDIR), Path(DATA)):
        if directory.resolve() != directory or directory.stat().st_uid != 0 or directory.stat().st_mode & 0o022:
            raise RuntimeError("staging roots must be root-owned, canonical and not group/world writable")
    # Validate the actual attached identity before admitting staging. No AWS writes.
    identity = json.loads(run(["aws", "sts", "get-caller-identity", "--region", "ap-northeast-1", "--output", "json"], timeout=5))
    if (identity["Account"] != "889002527739" or not identity["Arn"].endswith("/i-084234a0e46ff109f")
            or ":assumed-role/morabu-dx-ec2-role/" not in identity["Arn"]):
        raise RuntimeError("unexpected host AWS identity")
    def terminate(signum, frame):
        raise RuntimeError("guard interrupted")
    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGINT, terminate)
    watch(scope, Sampler(scope, probe_pedometer=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        reason = str(error) if type(error) is RuntimeError else type(error).__name__
        print("STAGING_GUARD_STOP: " + reason, file=sys.stderr)
        sys.exit(1)
