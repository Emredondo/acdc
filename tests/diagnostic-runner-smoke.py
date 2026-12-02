"""Exercise bounded retention and crash supervision without touching user state."""
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys
import tempfile
import time

source = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('diagnostic_runner', source / 'diagnostic_runner.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

cpu_before = runner.process_cpu_seconds(os.getpid())
started = time.process_time()
while time.process_time() - started < 0.06:
    pass
assert runner.process_cpu_seconds(os.getpid()) > cpu_before, 'CPU samples did not advance'
assert runner.process_cpu_seconds(99999999) is None, 'Missing process reported CPU usage'

with tempfile.TemporaryDirectory(prefix='acdc-diagnostic-test-') as temporary:
    base = Path(temporary)
    def session(root, name, age, incident=False, active=False):
        directory = root / 'sessions' / ('session-' + name)
        directory.mkdir(parents=True)
        meta = dict(started=time.time()-age, finished=None if active else time.time()-age,
                    incident=incident, supervisor_pid=os.getpid() if active else 99999999,
                    supervisor_token=runner.process_token(os.getpid()) if active else 'not-running',
                    boot_id=runner.boot_id())
        runner.atomic_json(directory / 'session.json', meta)
        return directory
    root = base / 'quiet'
    old = session(root, 'old', runner.WEEK+100)
    recent = session(root, 'recent', 100)
    active = session(root, 'active', runner.WEEK+100, active=True)
    (root / 'retention.json').write_text('[]')
    runner.maintain(root)
    assert not old.exists() and recent.exists() and active.exists(), 'Weekly cleanup deleted active or recent records'
    root = base / 'incident'
    old = session(root, 'old-normal', runner.WEEK+100)
    failure = session(root, 'failure', 100, incident=True)
    runner.maintain(root)
    assert old.exists() and failure.exists(), 'Recent incident did not suspend quiet cleanup'
    runner.maintain(root, now=time.time()+runner.WEEK+200)
    assert not old.exists() and failure.exists(),'Quiet cleanup removed incident or retained old normal session'
    abandoned = session(root, 'abandoned', 100, active=True)
    meta = runner.load_json(abandoned/'session.json'); meta['supervisor_pid'] = 99999999
    runner.atomic_json(abandoned/'session.json', meta)
    runner.maintain(root)
    assert runner.load_json(abandoned/'session.json')['incident'], 'Unclean session not recovered'
    root = base / 'rotation'; root.mkdir()
    log = runner.RotatingLog(root/'native.log',limit=64,keep=2)
    for index in range(100): log.write(f'{index}: ' + 'x'*40 + '\n')
    assert len(list(root.iterdir())) <= 3 and all(p.stat().st_size <= 64 for p in root.iterdir())
    assert '99:' in (root/'native.log').read_text(), 'Rotation stopped recording new events'
    root = base / 'normal-run'
    assert runner.run([sys.executable, '-c', "import sys; sys.stderr.write('normal diagnostic\\n')"], root) == 0
    meta = runner.load_json(next((root/'sessions').iterdir())/'session.json')
    assert not meta['incident'] and meta['result']=='cierre normal'
    root = base / 'signal-run'
    assert runner.run([sys.executable, '-c', 'import os,signal; os.kill(os.getpid(),signal.SIGTERM)'],root) == 128+signal.SIGTERM
    meta = runner.load_json(next((root/'sessions').iterdir())/'session.json')
    assert meta['incident'] and meta['signal']==signal.SIGTERM, 'Signal exit not recorded'
    root = base / 'native-run'
    assert runner.run([sys.executable, '-c', "import sys; sys.stderr.write('Gjs-CRITICAL ** native error\\n')"],root)==0
    directory=next((root/'sessions').iterdir())
    assert runner.load_json(directory/'session.json')['incident'] and 'native error' in (directory/'runtime.log').read_text()
    root = base / 'fault-run'
    code="import os,pathlib; (pathlib.Path(os.environ['ACDC_LOG_SESSION_DIR'])/'fault.flag').write_text('video decoder failed')"
    assert runner.run([sys.executable,'-c',code],root)==0
    assert runner.load_json(next((root/'sessions').iterdir())/'session.json')['incident']
    root = base / 'unwritable-runtime'
    code="import os,pathlib,sys; (pathlib.Path(os.environ['ACDC_LOG_SESSION_DIR'])/'runtime.log').mkdir();sys.stderr.write('diagnostic disk failure test\\n')"
    assert runner.run([sys.executable,'-c',code],root)==0,'Logging IO failure disrupted child'
print('diagnostic runner OK: quiet weekly cleanup, protected incidents, active sessions, unclean recovery, bounded rotation, normal exit, signal and native errors')
