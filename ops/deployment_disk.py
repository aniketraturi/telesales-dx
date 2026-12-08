import os
from pathlib import Path
import subprocess
import sys

FLOOR = 8589934592
ROOT = Path('/opt/apps/telesales-dx')
DATA = Path('/var/lib/telesales-dx')

class DiskCapacityError(RuntimeError):
    pass

def require_disk(paths, measure=os.statvfs):
    for path in dict.fromkeys(paths):
        try:
            stats = measure(path)
            if type(stats.f_bavail) is not int or type(stats.f_frsize) is not int or stats.f_bavail < 0 or stats.f_frsize <= 0:
                raise ValueError('invalid filesystem byte counts')
            available = stats.f_bavail * stats.f_frsize
        except (OSError, ValueError, TypeError, AttributeError) as exc:
            raise DiskCapacityError(f'Deployment disk check failed for {path}: available bytes unavailable; required {FLOOR} bytes') from exc
        if available < FLOOR:
            raise DiskCapacityError(f'Deployment disk check failed for {path}: available {available} bytes; required {FLOOR} bytes')
        print(f'Deployment disk check passed for {path}: available {available} bytes; required {FLOOR} bytes', flush=True)

def check_target(target):
    if target not in ('staging', 'production'):
        raise DiskCapacityError('Unknown deployment target')
    try:
        result = subprocess.run(['docker','--host','unix:///var/run/docker.sock','info','--format','{{.DockerRootDir}}'], capture_output=True, text=True, check=True, timeout=8)
        path = result.stdout.strip()
        if not path.startswith('/') or len(path.splitlines()) != 1:
            raise ValueError('invalid Docker root')
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise DiskCapacityError(f'Deployment disk check failed for Docker storage: available bytes unavailable; required {FLOOR} bytes') from exc
    require_disk((ROOT / target, DATA / target, Path(path)))

if __name__ == '__main__':
    try:
        check_target(sys.argv[1] if len(sys.argv) == 2 else '')
    except DiskCapacityError as error:
        raise SystemExit(str(error))
