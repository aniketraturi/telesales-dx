"""Verified terminal outcomes let failed releases preserve a healthy staging stack."""
import json
import os
from pathlib import Path
import re
import tempfile

from staging_exception import ROOT, OperatingPolicy
from staging_guard import DockerScope, Sampler, run
from staging_startup_proposal import CAPS

SAFE = ('deployed', 'unchanged', 'rolled_back', 'schema_attention')
RECORD_STATES = SAFE + ('prepared', 'cutover_started', 'failed_recovery')


def preserve_before_cutover(backend, invocation, verify=None):
    """An admission refusal is not permission to stop a healthy existing release."""
    if backend.cutover_started:
        return False
    try:
        record = (verify or verify_outcome)(invocation)
        return record.get('status') in ('prepared', 'unchanged') and record.get('guardInvocation') == backend.guard_invocation
    except Exception:
        return False


def validate_outcome(record, invocation):
    if (not re.fullmatch(r'[0-9a-f]{32}', invocation or '')
            or record.get('invocation') != invocation or record.get('status') not in RECORD_STATES
            or not re.fullmatch(r'[0-9a-f]{32}', record.get('guardInvocation', ''))
            or not re.fullmatch(r'[0-9a-f]{64}', record.get('dbId', ''))
            or (record.get('status') != 'schema_attention' and (
                not re.fullmatch(r'[0-9a-f]{64}', record.get('appId', '') or '')
                or not re.fullmatch(r'889002527739\.dkr\.ecr\.ap-northeast-1\.amazonaws\.com/telesales-dx-staging-app@sha256:[0-9a-f]{64}', record.get('servedApp', '') or '')))
            or (record.get('status') == 'schema_attention' and (record.get('appId') is not None or record.get('servedApp') is not None))):
        raise ValueError('verified staging terminal outcome required')
    return record


def write_outcome(status, backend, invocation, root=ROOT):
    running = [row for row in backend.scope.rows() if row['State']['Running']]
    rows = {row['Config']['Labels']['com.docker.compose.service']: row for row in running}
    if len(rows) != len(running):
        raise ValueError('duplicate staging services at release completion')
    if set(rows) != ({'db'} if status == 'schema_attention' else {'db', 'app'}):
        raise ValueError('unexpected containers at release completion')
    guard = run(['systemctl', 'show', 'telesales-dx-staging-guard.service', '-p', 'InvocationID', '--value']).strip()
    if guard != backend.guard_invocation:
        raise ValueError('independent guard changed during release')
    record = validate_outcome(dict(status=status, invocation=invocation, guardInvocation=guard,
        dbId=rows['db']['Id'], appId=rows['app']['Id'] if 'app' in rows else None,
        servedApp=rows['app']['Config']['Image'] if 'app' in rows else None), invocation)
    directory = root/'staging/release-outcomes'
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.resolve() != directory or directory.stat().st_uid != 0 or directory.stat().st_mode & 0o077:
        raise ValueError('private outcome directory required')
    pending = directory/(invocation + '.pending')
    with pending.open('x') as output:
        json.dump(record, output)
        output.flush()
        os.fsync(output.fileno())
    pending.chmod(0o600)
    pending.replace(directory/(invocation + '.json'))
    return record


def read_outcome(invocation, root):
    if not re.fullmatch(r'[0-9a-f]{32}', invocation or ''):
        raise ValueError('literal release invocation required')
    path = root/'staging/release-outcomes'/(invocation + '.json')
    for entry in (root, root/'staging', path.parent, path):
        if entry.resolve() != entry or entry.stat().st_uid != 0 or entry.stat().st_mode & 0o077:
            raise ValueError('private root-owned terminal outcome required')
    return path, validate_outcome(json.loads(path.read_text()), invocation)


def transition_outcome(invocation, status, root=ROOT):
    path, record = read_outcome(invocation, root)
    previous = record['status']
    allowed = {
        'prepared': ('unchanged', 'cutover_started', 'failed_recovery'),
        'unchanged': ('failed_recovery',),
        'cutover_started': ('failed_recovery',),
        'deployed': ('failed_recovery',),
        'rolled_back': ('failed_recovery',),
    }
    if status not in allowed.get(previous, ()):
        raise ValueError('invalid staging outcome transition')
    record['status'] = status
    record['previousStatus'] = previous
    validate_outcome(record, invocation)
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, prefix=invocation+'.', delete=False) as output:
            tmp_path = Path(output.name)
            json.dump(record, output)
            output.flush()
            os.fsync(output.fileno())
        tmp_path.replace(path)
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
    return record


def verify_outcome(invocation, root=ROOT):
    """Recheck reality; an old JSON success marker never authorizes preservation."""
    _, record = read_outcome(invocation, root)
    if record['status'] not in SAFE + ('prepared',):
        raise ValueError('outcome does not authorize preservation')
    if (run(['systemctl', 'is-active', 'telesales-dx-staging-guard.service']).strip() != 'active'
            or run(['systemctl', 'show', 'telesales-dx-staging-guard.service', '-p', 'InvocationID', '--value']).strip() != record['guardInvocation']):
        raise ValueError('original independent guard unavailable')
    scope = DockerScope(['docker', '--host', 'unix:///var/run/docker.sock'])
    OperatingPolicy().check(Sampler(scope).sample())
    rows = [row for row in scope.rows() if row['State']['Running']]
    expected = {'db'} if record['status'] == 'schema_attention' else {'db','app'}
    if len(rows) != len(expected) or {row['Config']['Labels']['com.docker.compose.service'] for row in rows} != expected:
        raise ValueError('unexpected staging container set')
    for row in rows:
        service = row['Config']['Labels']['com.docker.compose.service']
        cap = CAPS.get(service)
        if (not cap or row['Id'] != record[service + 'Id'] or row['State'].get('OOMKilled')
                or row['State'].get('Health', {}).get('Status') != 'healthy'
                or row['HostConfig']['Memory'] != cap * 1024**2
                or row['HostConfig']['MemorySwap'] != cap * 1024**2
                or row['HostConfig'].get('OomKillDisable')):
            raise ValueError('terminal container health/identity/limits changed')
        if service == 'app' and row['Config']['Image'] != record['servedApp']:
            raise ValueError('terminal serving image changed')
    if record['status'] != 'schema_attention':
        run(['curl', '--fail', '--silent', '--show-error', '--max-time', '3',
             'http://127.0.0.1:3201/health/ready'], timeout=4)
    return record


def snapshot_release():
    """Systemd ExecStartPre: bind original identities before any release code runs."""
    from types import SimpleNamespace
    invocation = os.environ.get('INVOCATION_ID')
    expected = run(['systemctl', 'show', 'telesales-dx-staging-deploy.service', '-p', 'InvocationID', '--value']).strip()
    if not invocation or invocation != expected:
        raise ValueError('release unit invocation required for preservation snapshot')
    os.umask(0o077)
    backend = SimpleNamespace(scope=DockerScope(['docker', '--host', 'unix:///var/run/docker.sock']),
        guard_invocation=run(['systemctl', 'show', 'telesales-dx-staging-guard.service', '-p', 'InvocationID', '--value']).strip())
    write_outcome('prepared', backend, invocation)
    verify_outcome(invocation)


if __name__ == '__main__':
    import sys
    if sys.argv[1:] != ['--snapshot-release']:
        raise SystemExit('literal release snapshot operation required')
    try:
        snapshot_release()
    except Exception:
        import traceback; traceback.print_exc()
        raise SystemExit('healthy existing staging preservation snapshot unavailable')
