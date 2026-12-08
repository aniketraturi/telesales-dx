"""Non-disruptive regression coverage for the authoritative staging caps and outcomes."""
import copy
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import deployment_disk as disk
import staging_release as release
import staging_release_cleanup as cleanup
import staging_release_outcome as outcome
from staging_startup_proposal import CAPS


class StagingIncident(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.invocation = 'a'*32
        self.guard = 'b'*32
        self.image = '889002527739.dkr.ecr.ap-northeast-1.amazonaws.com/telesales-dx-staging-app@sha256:'+'c'*64
        self.rows = []
        for role, ident in (('app','d'*64),('db','e'*64)):
            limit = CAPS[role]*1024**2
            self.rows.append({'Id':ident,'Config':{'Image':self.image if role=='app' else 'postgres:16','Labels':{'com.docker.compose.service':role}},'State':{'Running':True,'Health':{'Status':'healthy'}},'HostConfig':{'Memory':limit,'MemorySwap':limit}})
        self.scope = SimpleNamespace(rows=lambda: self.rows)
        self.backend = SimpleNamespace(scope=self.scope,guard_invocation=self.guard,cutover_started=False)
        def command(args, **kwargs):
            if args[0]=='curl': return '{"status":"ok"}'
            if 'is-active' in args: return 'active'
            if 'telesales-dx-staging-deploy.service' in args: return self.invocation
            return self.guard
        for name, value in {'run':command,'DockerScope':lambda *a:self.scope,'Sampler':lambda s:SimpleNamespace(sample=lambda:{}),'OperatingPolicy':lambda:SimpleNamespace(check=lambda m:None)}.items():
            self.addCleanup(patch.stopall)
            patch.object(outcome,name,value).start()
        (self.root/'staging').mkdir(mode=0o700)

    def verify(self):
        return outcome.verify_outcome(self.invocation,self.root)

    def prepare(self):
        outcome.write_outcome('prepared',self.backend,self.invocation,self.root)

    def test_approved_limits_and_predeployment_verification(self):
        self.assertIs(outcome.CAPS,CAPS)
        self.assertIs(release.CAPS,CAPS)
        self.assertEqual((CAPS['app'],CAPS['db']),(2048,512))
        self.prepare()
        self.assertEqual(self.verify()['status'],'prepared')

    def test_incorrect_memory_or_swap_rejected(self):
        self.prepare()
        for index in (0,1):
            for key in ('Memory','MemorySwap'):
                original=copy.deepcopy(self.rows)
                try:
                    self.rows[index]['HostConfig'][key]=1024**3
                    with self.assertRaisesRegex(ValueError,'health/identity/limits'):
                        self.verify()
                finally:
                    self.rows[:]=original

    def test_preservation_after_pre_cutover_rejection(self):
        self.prepare()
        events=[]
        with patch.object(cleanup,'verify_outcome',lambda i:self.verify()),patch.object(cleanup,'transition_outcome',lambda i,s:outcome.transition_outcome(i,s,self.root)):
            cleanup.cleanup('exit-code',lambda:events.append('stop'),lambda:cleanup.preserve_release(self.invocation),lambda:events.append('failed'))
        self.assertEqual(events,[])
        self.assertEqual(self.verify()['status'],'unchanged')

    def test_after_container_replacement_fails_closed(self):
        self.prepare()
        outcome.transition_outcome(self.invocation,'cutover_started',self.root)
        self.rows[0]['Id']='f'*64
        events=[]
        cleanup.cleanup('exit-code',lambda:events.append('stop'),self.verify,lambda:outcome.transition_outcome(self.invocation,'failed_recovery',self.root))
        self.assertEqual(events,['stop'])
        self.assertEqual(outcome.read_outcome(self.invocation,self.root)[1]['status'],'failed_recovery')

    def test_cutover_marker_alone_prevents_false_preservation(self):
        self.prepare()
        outcome.transition_outcome(self.invocation,'cutover_started',self.root)
        with self.assertRaisesRegex(ValueError,'does not authorize'):
            self.verify()

    def test_unsafe_app_identity_fails_closed(self):
        self.prepare()
        self.rows[0]['Id']='f'*64
        events=[]
        cleanup.cleanup('exit-code',lambda:events.append('stop'),self.verify,lambda:events.append('failed'))
        self.assertEqual(events,['stop','failed'])

    def test_explicit_rollback_status_is_distinct(self):
        self.prepare()
        outcome.transition_outcome(self.invocation,'cutover_started',self.root)
        outcome.write_outcome('rolled_back',self.backend,self.invocation,self.root)
        with patch.object(cleanup,'verify_outcome',lambda i:self.verify()):
            self.assertTrue(cleanup.preserve_release(self.invocation))
        self.assertEqual(self.verify()['status'],'rolled_back')

    def test_disk_floor_and_unavailable(self):
        self.assertEqual(disk.FLOOR,8589934592)
        for count in (disk.FLOOR+1,disk.FLOOR):
            disk.require_disk(['mock'],lambda p:SimpleNamespace(f_bavail=count,f_frsize=1))
        for count in (disk.FLOOR-1,None):
            with self.assertRaises(disk.DiskCapacityError):
                disk.require_disk(['mock'],lambda p:SimpleNamespace(f_bavail=count,f_frsize=1))


if __name__ == '__main__':
    unittest.main(verbosity=2)
