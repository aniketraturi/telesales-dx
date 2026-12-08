"""Authorized EC2 adapter for the tested sequential startup controller.

No builds, global cleanup, production service control, public routing or user grants.
"""
import json
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import time

from staging_exception import ROOT, OperatingPolicy, require_approval
from staging_guard import DockerScope, Sampler, run, settle_stop
from staging_startup_proposal import CAPS, EARLY_ABORT_MIB, RESERVE_MIB, Observation, SequentialStartup, required_available

APP = 'sha256:f8eefc5b4076dbf5fdafcd3350137126d826ccf8af5cbd5921d9b7bfd2a8f03d'
TOOLS = 'sha256:4ead0997d8c1d170177e0877173a5b978f3fce7a1b2de3151bb7f367371e8222'
RELEASE = '6cdd6d9621fd43f899c2722c12a41a3cc95ad402'


class Done:
    def poll(self):
        return 0


class HostBackend:
    def __init__(self):
        self.scope = DockerScope(['docker', '--host', 'unix:///var/run/docker.sock'])
        self.sampler = Sampler(self.scope)
        self.pending = None
        self.output = None
        self.compose = self.scope.command + ['compose', '--project-name', 'telesales-dx-staging',
            '--env-file', str(ROOT/'staging/.env'), '-f', str(ROOT/'docker-compose.prod.yml'),
            '-f', str(ROOT/'docker-compose.staging.yml'), '-f', str(ROOT/'staging/accepted-limits.yml')]

    def validate_config(self):
        config = json.loads(run(self.compose+['--profile','tools','config','--format','json'],timeout=15))
        services = config['services']
        registry = '889002527739.dkr.ecr.ap-northeast-1.amazonaws.com/'
        assert services['app']['image'] == registry+'telesales-dx-staging-app@'+APP
        assert services['tools']['image'] == registry+'telesales-dx-staging-tools@'+TOOLS
        assert services['db']['environment']['POSTGRES_DB'] == 'telesales_staging'
        assert not services['db'].get('ports')
        ports=services['app']['ports']
        assert len(ports)==1 and ports[0]['host_ip']=='127.0.0.1' and str(ports[0]['published'])=='3201'
        for name,cap in CAPS.items():
            row=services[name]
            # Older host Compose serializes byte counts as decimal strings;
            # Docker Desktop emits JSON numbers. Both must equal exact caps.
            assert int(row['mem_limit'])==int(row['memswap_limit'])==cap*1024**2
            assert not row.get('oom_kill_disable',False)
            assert row.get('restart','no')=='no'
            assert all(m['type']=='bind' and m['source'].startswith('/var/lib/telesales-dx/staging/') for m in row.get('volumes',[]))
        for name in ('app','tools'):
            env=services[name]['environment']
            assert (env.get('SMTP_URL','')=='' or env.get('MAIL_ALLOWED_RECIPIENTS')) and str(env['JOBS_ENABLED']).lower()=='false'
            assert env['AUTH_MODE']=='cognito' and env['DEPLOY_ENV']=='staging'
            assert '@db:5432/telesales_staging' in env['DATABASE_URL']
        # Admission never downloads images: explicit reviewed preparation must pull
        # first, recheck disk and verify digests outside the startup phases.
        for row in services.values():
            if row.get('image'):
                run(self.scope.command+['image','inspect',row['image'],'--format','{{.Id}}'])

    def observe(self):
        metrics=self.sampler.sample()
        running,used=set(),{}
        for row in self.scope.rows():
            if not row['State']['Running']:
                continue
            name=row['Config']['Labels']['com.docker.compose.service']
            if name in running:
                raise RuntimeError('duplicate staging service')
            try:
                groups=Path('/proc/{}/cgroup'.format(row['State']['Pid'])).read_text().splitlines()
                unified=[line[3:] for line in groups if line.startswith('0::')]
                if len(unified)!=1 or '..' in unified[0].split('/'):
                    raise RuntimeError('cgroup v2 accounting unavailable')
                fields=dict(line.split() for line in Path('/sys/fs/cgroup'+unified[0]+'/memory.stat').read_text().splitlines())
                anon=int(fields['anon'])/1024**2
            except (FileNotFoundError, ProcessLookupError, RuntimeError, KeyError, ValueError):
                # The container exited between inspect and this read (docker stop). Count it
                # as stopped only when Docker confirms; otherwise fail closed as before.
                # Docker marks the container stopped a moment after the process exits.
                for _ in range(10):
                    if not self.scope.inspect(row['Id'])['State']['Running']:
                        break
                    time.sleep(0.5)
                else:
                    raise
                continue
            running.add(name)
            used[name]=anon
        return Observation(metrics,frozenset(running),used)

    def persist_trace(self,trace):
        path=ROOT/'staging/startup-trace.live.json'
        temporary=path.with_suffix('.pending')
        with temporary.open('w') as output:
            json.dump(trace,output,indent=2)
        temporary.chmod(0o600)
        temporary.replace(path)

    def launch(self,name,args):
        if self.pending and self.pending.poll() is None:
            raise RuntimeError('previous staging phase still running')
        if run(['systemctl','is-active','telesales-dx-staging-guard.service']).strip()!='active':
            raise RuntimeError('independent staging guard unavailable')
        if self.output:
            self.output.close()
        self.output=(ROOT/'staging'/('startup-'+name+'.log')).open('xb')
        self.pending=subprocess.Popen(self.compose+args,cwd=ROOT,stdout=self.output,stderr=subprocess.STDOUT)
        return self.pending

    def start_db(self):
        # A new deployment cannot silently attach an existing unidentified DB.
        if (Path('/var/lib/telesales-dx/staging/postgres')/'PG_VERSION').exists():
            acceptance=ROOT/'approvals/staging-database-resume.json'
            if (not acceptance.is_file() or acceptance.resolve()!=acceptance
                    or acceptance.stat().st_uid!=0 or acceptance.stat().st_mode&0o077):
                raise RuntimeError('existing staging database requires reviewed recovery/backup path')
            record=json.loads(acceptance.read_text())
            control=Path('/var/lib/telesales-dx/staging/postgres/global/pg_control')
            backup=Path(record['backup'])
            if (record.get('project')!='telesales-dx-staging' or record.get('database')!='telesales_staging'
                    or record.get('pgControlSha256')!=hashlib.sha256(control.read_bytes()).hexdigest()
                    or not backup.is_file() or backup.resolve()!=backup
                    or backup.parent!=Path('/var/backups/telesales-dx/staging')
                    or backup.stat().st_uid!=0 or backup.stat().st_mode&0o077
                    or record.get('backupSha256')!=hashlib.sha256(backup.read_bytes()).hexdigest()):
                raise RuntimeError('staging database resume evidence mismatch')
        return self.launch('db',['up','-d','--no-deps','--no-build','--pull','never','--wait','--wait-timeout','120','db'])

    def migrate(self):
        return self.launch('migrate',['run','--rm','--no-deps','--pull','never','tools','node','node_modules/prisma/build/index.js','migrate','deploy'])

    def stop_tools(self):
        for row in self.scope.rows():
            if row['State']['Running'] and row['Config']['Labels']['com.docker.compose.service']=='tools':
                raise RuntimeError('migration tools still running after successful completion')
        return Done()

    def start_app(self):
        return self.launch('app',['up','-d','--no-deps','--no-build','--pull','never','--wait','--wait-timeout','180','app'])

    def cancel_pending(self):
        if self.pending and self.pending.poll() is None:
            self.pending.terminate()
            try:
                self.pending.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.pending.kill()
                self.pending.wait(timeout=3)
        if self.output:
            self.output.close()

    def stop_staging(self):
        settle_stop(self.scope)


class AcceptedStartup(SequentialStartup):
    def __init__(self,backend):
        require_approval()
        self.backend,self.clock,self.sleep=backend,time.monotonic,time.sleep
        self.policy=OperatingPolicy()
        self.trace=[]

    def checkpoint(self,*args,**kwargs):
        try:
            return super().checkpoint(*args,**kwargs)
        finally:
            # Persist BEFORE cleanup: BindsTo may terminate the controller when
            # guard shutdown observes the same fault. Keep the original phase.
            persist=getattr(self.backend,'persist_trace',None)
            if persist:
                persist(self.trace)

    def phase_reserve(self, observation, incoming):
        # MemAvailable already measures the running guard/host. Reserve remaining
        # cgroup-cap growth plus the existing 1152 early-stop floor. Do not add
        # the historical unmeasured 64+128 MiB allowances a second time.
        return required_available(observation, incoming)-RESERVE_MIB+EARLY_ABORT_MIB


def main():
    import fcntl
    require_approval()
    if os.environ.get('DOCKER_HOST') or os.environ.get('DOCKER_CONTEXT'):
        raise ValueError('Docker endpoint overrides forbidden')
    invocation=os.environ.get('INVOCATION_ID')
    if not invocation or invocation!=run(['systemctl','show','telesales-dx-staging-deploy.service','-p','InvocationID','--value']).strip():
        raise ValueError('guard-bound staging systemd unit required')
    readiness=ROOT/'approvals/staging-ready'
    if not readiness.is_file() or readiness.resolve()!=readiness or readiness.stat().st_uid!=0 or readiness.stat().st_mode&0o077:
        raise ValueError('security and readiness acceptance missing')
    os.umask(0o077)
    with Path('/run/lock/telesales-dx-deploy.lock').open('w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        backend=HostBackend()
        controller=AcceptedStartup(backend)
        try:
            backend.validate_config()
            controller.run()
            run(['curl','--fail','--silent','--show-error','--max-time','3','http://127.0.0.1:3201/health/ready'],timeout=4)
            release='APP_IMAGE=889002527739.dkr.ecr.ap-northeast-1.amazonaws.com/telesales-dx-staging-app@'+APP+'\nTOOLS_IMAGE=889002527739.dkr.ecr.ap-northeast-1.amazonaws.com/telesales-dx-staging-tools@'+TOOLS+'\nRELEASE_SHA='+RELEASE+'\n'
            with (ROOT/'staging/release.env').open('x') as out:
                out.write(release)
        except BaseException:
            backend.cancel_pending()
            backend.stop_staging()
            raise
        finally:
            backend.cancel_pending()
            with (ROOT/'staging/startup-trace.json').open('w') as out:
                json.dump(controller.trace,out,indent=2)
    print('Sequential staging startup completed; live functional acceptance still required')


if __name__=='__main__':
    try:
        main()
    except Exception:
        raise SystemExit('Staging sequential startup blocked/failed; inspect protected logs; no production operation')
