"""Digest-pinned staging releases under the existing independent operating guard."""
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

from deployment_disk import check_target
from staging_exception import ROOT, require_approval
from staging_guard import run
from staging_live_startup import AcceptedStartup, HostBackend
from staging_startup_proposal import CAPS
from staging_release_outcome import transition_outcome, verify_outcome, write_outcome
from staging_release_images import load_release_evidence, validate_image_config, verify_release_images

REGISTRY = '889002527739.dkr.ecr.ap-northeast-1.amazonaws.com/'


def validate_config(services, app, tools):
    if set(services) != {'app', 'db', 'tools'}:
        raise ValueError('exact staging services required')
    if (services['app']['image'] != app or services['tools']['image'] != tools
            or not re.fullmatch(r'postgres:16@sha256:[0-9a-f]{64}', services['db']['image'])):
        raise ValueError('exact staging images required')
    if services['db'].get('ports') or services['db']['environment']['POSTGRES_DB'] != 'telesales_staging':
        raise ValueError('private staging database required')
    ports = services['app']['ports']
    if len(ports) != 1 or ports[0]['host_ip'] != '127.0.0.1' or str(ports[0]['published']) != '3201':
        raise ValueError('staging loopback binding required')
    for name, cap in CAPS.items():
        row = services[name]
        if (int(row['mem_limit']) != cap * 1024**2 or int(row['memswap_limit']) != cap * 1024**2
                or row.get('oom_kill_disable') or row.get('restart', 'no') != 'no'
                or any(v['type'] != 'bind' or not v['source'].startswith('/var/lib/telesales-dx/staging/')
                       or '..' in Path(v['source']).parts for v in row.get('volumes', []))):
            raise ValueError('staging limits or data isolation changed')
    for name in ('app', 'tools'):
        env = services[name]['environment']
        if (env['AUTH_MODE'] != 'local' or env['DEPLOY_ENV'] != 'staging' or (env.get('SMTP_URL') and not env.get('MAIL_ALLOWED_RECIPIENTS'))
                or str(env['JOBS_ENABLED']).lower() != 'false'
                or '@db:5432/telesales_staging' not in env['DATABASE_URL']):
            raise ValueError('staging authentication, mail or database settings changed')
    if services['app']['environment']['APP_BASE_URL'] != 'https://dx.morabu.com/telesales-dx-staging':
        raise ValueError('staging frontend URL changed')


def release_sequence(backend, controller):
    """Keep the old app running through pulls/backup; never overlap app/tools."""
    both = {'app', 'db'}
    controller.checkpoint('release admission', both, exact=both, reserve=True)
    for name in ('app', 'tools'):
        controller.operation('pull ' + name, lambda name=name: backend.pull(name), both, 600)
    backend.verify_images()
    controller.operation('pre-migration backup', backend.backup, both, 600)
    check_target('staging')
    controller.operation('stop old staging app', backend.stop_app, both, 45)
    controller.checkpoint('migration admission', {'db'}, exact={'db'}, incoming='tools', reserve=True)
    controller.operation('migrations', backend.migrate, {'db', 'tools'}, 600)
    controller.operation('tools cleanup', backend.stop_tools, {'db', 'tools'}, 30)
    controller.checkpoint('application admission', {'db'}, exact={'db'}, incoming='app', reserve=True)
    controller.operation('application startup', backend.start_app, both, 180)
    controller.checkpoint('release acceptance', both, exact=both, reserve=True)


class ReleaseBackend(HostBackend):
    def __init__(self, app, tools, sha):
        super().__init__()
        self.images = {'app': app, 'tools': tools}
        self.sha = sha
        self.operation_id = uuid.uuid4().hex
        self.guard_invocation = run(['systemctl', 'show', 'telesales-dx-staging-guard.service', '-p', 'InvocationID', '--value']).strip()
        self.cutover_started = False

    def launch(self, name, args):
        return self.launch_command(name, self.compose + args)

    def launch_command(self, name, args):
        if self.pending and self.pending.poll() is None:
            raise RuntimeError('previous staging phase still running')
        if run(['systemctl', 'is-active', 'telesales-dx-staging-guard.service']).strip() != 'active':
            raise RuntimeError('independent staging guard unavailable')
        if self.output:
            self.output.close()
        self.output = (ROOT/'staging'/('release-' + self.operation_id + '-' + name + '.log')).open('xb')
        self.pending = subprocess.Popen(args, cwd=ROOT, stdout=self.output, stderr=subprocess.STDOUT)
        return self.pending

    def pull(self, name):
        return self.launch('pull-' + name, ['--profile', 'tools', 'pull', name])

    def verify_images(self):
        # Recheck actual OCI build history and source evidence in ECR before any
        # app stop; Docker inspect itself does not include image build history.
        verify_release_images(self.images['app'].split('@')[1], self.images['tools'].split('@')[1], self.sha)
        evidence = load_release_evidence(self.sha, self.images['app'].split('@')[1], self.images['tools'].split('@')[1])
        for name, ref in self.images.items():
            image = json.loads(run(self.scope.command + ['image', 'inspect', ref], timeout=15))[0]
            if ref not in image['RepoDigests']:
                raise ValueError('staging image digest/platform/provenance mismatch')
            # Builder history was checked in ECR preflight. Recheck the pulled
            # image's exact digest/platform/source against the same verified receipt.
            validate_image_config(dict(os=image['Os'], architecture=image['Architecture'],
                                       config=image['Config']), self.sha,
                                  tools=name == 'tools', evidence=evidence, digest=ref.split('@')[1],
                                  check_build_history=False)

    def backup(self):
        return self.launch_command('backup', [str(ROOT/'ops/backup.sh'), 'staging', '--locked'])

    def stop_app(self):
        rows = [r for r in self.scope.rows() if r['Config']['Labels']['com.docker.compose.service'] == 'app'
                and r['State']['Running']]
        if len(rows) != 1:
            raise ValueError('exact running staging app required')
        self.scope.inspect(rows[0]['Id'])
        transition_outcome(os.environ.get('INVOCATION_ID'), 'cutover_started')
        self.cutover_started = True
        return self.launch_command('stop-app', self.scope.command + ['stop', '--time', '30', rows[0]['Id']])


def main():
    import fcntl
    spec = importlib.util.spec_from_file_location('release_request', ROOT/'ops/request-staging-deploy.py')
    request = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(request)
    request.validate(sys.argv[1:])
    require_approval()
    if (not os.environ.get('INVOCATION_ID') or os.environ['INVOCATION_ID'] != run(
            ['systemctl', 'show', 'telesales-dx-staging-deploy.service', '-p', 'InvocationID', '--value']).strip()
            or os.environ.get('DOCKER_HOST') or os.environ.get('DOCKER_CONTEXT')):
        raise ValueError('guard-bound staging release unit required')
    app, tools, sha = sys.argv[1:]
    app = REGISTRY + 'telesales-dx-staging-app@' + app
    tools = REGISTRY + 'telesales-dx-staging-tools@' + tools
    os.umask(0o077)
    with Path('/run/lock/telesales-dx-deploy.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        check_target('staging')
        os.environ.update(APP_IMAGE=app, TOOLS_IMAGE=tools)
        backend = ReleaseBackend(app, tools, sha)
        controller = AcceptedStartup(backend)
        # Validate before a failed release can affect the healthy existing app.
        services = json.loads(run(backend.compose + ['--profile', 'tools', 'config', '--format', 'json'], timeout=15))['services']
        validate_config(services, app, tools)
        try:
            with tempfile.TemporaryDirectory(prefix='telesales-staging-ecr-') as auth:
                Path(auth, 'config.json').write_text(json.dumps({'cliPluginsExtraDirs': ['/root/.docker/cli-plugins']}))
                os.environ['DOCKER_CONFIG'] = auth
                # Token travels only in memory/pipe, never argv, logs or persistent config.
                token = subprocess.run(['aws', 'ecr', 'get-login-password', '--region', 'ap-northeast-1'],
                                       capture_output=True, timeout=20, check=True).stdout
                login = subprocess.run(backend.scope.command + ['login', '--username', 'AWS', '--password-stdin',
                                       REGISTRY.rstrip('/')], input=token, capture_output=True, timeout=20)
                del token
                if login.returncode:
                    raise RuntimeError('staging ECR login failed')
                release_sequence(backend, controller)
                run(['curl', '--fail', '--silent', '--show-error', '--max-time', '3',
                     'http://127.0.0.1:3201/health/ready'], timeout=4)
                invocation = os.environ.get('INVOCATION_ID')
                write_outcome('deployed', backend, invocation)
                verify_outcome(invocation)
                path = ROOT/'staging/release.env'
                if path.exists():
                    (ROOT/'staging'/('previous-release-' + backend.operation_id + '.env')).write_bytes(path.read_bytes())
                pending = path.with_suffix('.pending')
                pending.write_text('APP_IMAGE=' + app + '\nTOOLS_IMAGE=' + tools + '\nRELEASE_SHA=' + sha + '\n')
                pending.replace(path)
        finally:
            backend.cancel_pending()
    print('Guarded staging release completed; live functional acceptance remains required')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        import traceback
        traceback.print_exc()
        raise SystemExit('Staging release failed; inspect protected unit/phase logs')
