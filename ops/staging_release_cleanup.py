"""Release-job cleanup with independently verified staging preservation."""
import os
from staging_guard import DockerScope, settle_stop
from staging_release_outcome import transition_outcome, verify_outcome


def cleanup(result, stop, preserve, failed):
    if result == 'success':
        return
    try:
        if preserve():
            return
    except Exception as error:
        print('Staging preservation unavailable: '+type(error).__name__, flush=True)
    try:
        stop()
    finally:
        failed()


def preserve_release(invocation):
    record = verify_outcome(invocation)
    status = record['status']
    if status not in ('prepared', 'unchanged', 'rolled_back', 'schema_attention'):
        return False
    if status == 'prepared':
        try:
            transition_outcome(invocation, 'unchanged')
        except OSError as error:
            print('Preservation verified but receipt update failed: '+type(error).__name__, flush=True)
    print('Verified staging cleanup outcome: '+('unchanged' if status == 'prepared' else status), flush=True)
    return True


def record_failure(invocation):
    try:
        transition_outcome(invocation, 'failed_recovery')
    except Exception as error:
        print('Staging recovery failed; terminal receipt unavailable: '+type(error).__name__, flush=True)
    else:
        print('Staging terminal outcome: failed_recovery', flush=True)


if __name__ == '__main__':
    invocation = os.environ.get('INVOCATION_ID')
    cleanup(os.environ.get('SERVICE_RESULT'),
            lambda: settle_stop(DockerScope(['docker', '--host', 'unix:///var/run/docker.sock'])),
            lambda: preserve_release(invocation), lambda: record_failure(invocation))
