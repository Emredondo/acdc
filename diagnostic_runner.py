#!/usr/bin/python3
"""Bounded local diagnostics and crash supervision for the ACDC launcher."""
import datetime
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import subprocess
import sys
import time
import uuid
import fcntl

WEEK = 7 * 86400
NORMAL_LIMIT = 64 * 1024 * 1024
INCIDENT_LIMIT = 64 * 1024 * 1024


def stamp():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds')


def atomic_json(path, value):
    temp = path.with_name(path.name + '.tmp')
    with open(temp, 'w', encoding='utf-8') as stream:
        os.chmod(temp, 0o600)
        json.dump(value, stream, ensure_ascii=False, indent=2)
    os.replace(temp, path)


def load_json(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


class RotatingLog:
    def __init__(self, path, limit=1024 * 1024, keep=2):
        self.path, self.limit, self.keep = Path(path), limit, keep

    def write(self, data):
        if isinstance(data, str):
            data = data.encode('utf-8', errors='replace')
        data = data[-self.limit:]
        size = self.path.stat().st_size if self.path.exists() else 0
        if size + len(data) > self.limit:
            for index in range(self.keep, 0, -1):
                dest = self.path.with_name(self.path.name + f'.{index}')
                src = self.path if index == 1 else self.path.with_name(self.path.name + f'.{index - 1}')
                if src.exists():
                    os.replace(src, dest)
        descriptor = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        try:
            os.write(descriptor, data)
        finally:
            os.close(descriptor)


def safe_write(log, data):
    try:
        log.write(data)
    except OSError:
        pass  # A full/unavailable log disk must not stop the application.


def safe_json(path, value):
    try:
        atomic_json(path, value)
    except OSError:
        pass


def safe_maintenance(root):
    try:
        maintain(root)
    except OSError:
        pass


def boot_id():
    try:
        return Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    except OSError:
        return 'unknown'


def process_token(pid):
    try:
        # The command name may contain spaces and parentheses.
        return Path(f'/proc/{int(pid)}/stat').read_text().rsplit(')', 1)[1].split()[19]
    except (OSError, ValueError, IndexError):
        return None


def process_cpu_seconds(pid):
    try:
        fields = Path(f'/proc/{int(pid)}/stat').read_text().rsplit(')', 1)[1].split()
        return (int(fields[11]) + int(fields[12])) / os.sysconf('SC_CLK_TCK')
    except (OSError, ValueError, IndexError):
        return None


def alive(meta):
    token = process_token(meta.get('supervisor_pid', 0))
    return token is not None and meta.get('boot_id') == boot_id() and token == meta.get('supervisor_token')


def bytes_in(path):
    return sum(p.stat().st_size for p in path.iterdir() if p.is_file() and not p.is_symlink())


def maintain(root, now=None):
    """Weekly quiet cleanup; incidents have their own bounded retention."""
    now = time.time() if now is None else now
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(root / 'maintenance.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        policy = load_json(root / 'retention.json')
        records = []
        for directory in (root / 'sessions').glob('session-*'):
            if not directory.is_dir() or directory.is_symlink():
                continue
            meta = load_json(directory / 'session.json')
            if not meta:
                continue
            if not meta.get('finished') and not alive(meta):
                meta.update(finished=now, incident=True, result='cierre sin registrar; causa desconocida')
                atomic_json(directory / 'session.json', meta)
            if (directory / 'fault.flag').exists():
                issue_time = (directory / 'fault.flag').stat().st_mtime
                changed = not meta.get('incident') or meta.get('last_issue') != issue_time
                meta.update(incident=True, last_issue=issue_time)
                # The live supervisor owns its session file until it records the exit.
                if changed and meta.get('finished'):
                    atomic_json(directory / 'session.json', meta)
            if meta.get('incident'):
                policy['last_issue'] = max(policy.get('last_issue', 0), meta.get('last_issue') or meta.get('finished') or meta.get('started', now))
            if meta.get('finished'):
                records.append((directory, meta, bytes_in(directory)))
        weekly = now - policy.get('last_cleanup', 0) >= WEEK
        quiet = now - policy.get('last_issue', 0) >= WEEK
        if weekly and quiet:
            for directory, meta, _size in records:
                if not meta.get('incident') and now - meta.get('finished', now) >= WEEK:
                    shutil.rmtree(directory)
            # Remove only the old application's named logs, never other state.
            for path in root.glob('acdc-*.log*'):
                if re.fullmatch(r'acdc-\d+\.log(?:\.[12])?', path.name) and now - path.stat().st_mtime >= WEEK:
                    path.unlink()
            policy['last_cleanup'] = now
        for incident, limit, maximum in [(False, NORMAL_LIMIT, 100), (True, INCIDENT_LIMIT, 20)]:
            group = sorted((r for r in records if bool(r[1].get('incident')) == incident and r[0].exists()),
                           key=lambda r: r[1].get('started', 0))
            total = sum(r[2] for r in group)
            while group and (total > limit or len(group) > maximum):
                directory, _meta, size = group.pop(0)
                shutil.rmtree(directory)
                total -= size
        atomic_json(root / 'retention.json', policy)


def trim_video_logs(directory):
    files = sorted(directory.glob('video-*.log*'), key=lambda p: p.stat().st_mtime)
    for path in files[:-30]:
        match = re.match(r'video-(\d+)', path.name)
        if match and process_token(int(match[1])) is None:
            path.unlink(missing_ok=True)


def run(command, root=None):
    root = Path(root or (Path(os.environ.get('XDG_STATE_HOME', str(Path.home() / '.local/state'))) / 'acdc'))
    try:
        maintain(root)
        directory = root / 'sessions' / ('session-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ-') + uuid.uuid4().hex[:10])
        directory.mkdir(parents=True, mode=0o700)
        meta = dict(id=directory.name, started=time.time(), started_utc=stamp(), boot_id=boot_id(),
                    supervisor_pid=os.getpid(), supervisor_token=process_token(os.getpid()),
                    platform=os.uname()._asdict() if hasattr(os.uname(), '_asdict') else list(os.uname()),
                    display=os.environ.get('DISPLAY'), session_type=os.environ.get('XDG_SESSION_TYPE'),
                    renderer=os.environ.get('GSK_RENDERER', 'automatic'), command=command)
        atomic_json(directory / 'session.json', meta)
    except OSError as error:
        print(f'ACDC: no se pudo preparar el diagnóstico: {error}', file=sys.stderr)
        return subprocess.call(command)
    runtime = RotatingLog(directory / 'runtime.log')
    supervisor = RotatingLog(directory / 'supervisor.log', limit=256 * 1024, keep=1)
    env = dict(os.environ, ACDC_LOG_SESSION_DIR=str(directory), ACDC_SESSION_ID=directory.name)
    try:
        child = subprocess.Popen(command, stderr=subprocess.PIPE, env=env)
    except OSError as error:
        meta.update(finished=time.time(), incident=True, result=str(error))
        safe_json(directory / 'session.json', meta)
        return 1
    meta['application_pid'] = child.pid
    safe_json(directory / 'session.json', meta)
    safe_write(supervisor, f'{stamp()} application-start pid={child.pid}\n')
    forwarded = []
    def forward(number, _frame):
        forwarded.append(number)
        if child.poll() is None:
            child.send_signal(number)
    previous = {number: signal.signal(number, forward) for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
    selector = selectors.DefaultSelector()
    selector.register(child.stderr, selectors.EVENT_READ)
    last_check = time.monotonic()
    last_cpu = process_cpu_seconds(child.pid)
    last_maintenance = last_check
    critical = False
    fragment = b''
    exit_seen = None
    try:
        while selector.get_map() or child.poll() is None:
            for key, _events in selector.select(1):
                chunk = os.read(key.fileobj.fileno(), 8192)
                if not chunk:
                    selector.unregister(key.fileobj)
                    continue
                # Keep native stderr even if the JS runtime aborts before its logger can run.
                safe_write(runtime, f'{stamp()} '.encode() + chunk)
                try:
                    sys.stderr.buffer.write(chunk)
                    sys.stderr.buffer.flush()
                except OSError:
                    pass
                fragment = (fragment + chunk)[-16384:]
                if re.search(rb'(Gjs-CRITICAL|Gtk-CRITICAL|ERROR \*\*|assertion failed|Segmentation fault|Fatal)', fragment):
                    critical = True
                fragment = fragment[-128:]
            current = time.monotonic()
            if child.poll() is not None:
                exit_seen = current if exit_seen is None else exit_seen
                if current - exit_seen > 2:
                    break  # A descendant must not keep the launcher alive via inherited stderr.
            if current - last_check >= 30:
                cpu = process_cpu_seconds(child.pid)
                cpu_percent = (100 * max(0, cpu - last_cpu) / (current - last_check)
                               if cpu is not None and last_cpu is not None else None)
                try:
                    status = Path(f'/proc/{child.pid}/status').read_text()
                    resources = '; '.join(line for line in status.splitlines() if line.startswith(('VmRSS:', 'Threads:')))
                except OSError:
                    resources = 'process unavailable'
                cpu_text = f'{cpu_percent:.1f}%' if cpu_percent is not None else 'unavailable'
                safe_write(supervisor, f'{stamp()} process-alive pid={child.pid} CPU: {cpu_text}; {resources}\n')
                try:
                    trim_video_logs(directory)
                except OSError:
                    pass
                last_check = current
                last_cpu = cpu
            if current - last_maintenance >= 3600:
                safe_maintenance(root)
                last_maintenance = current
        code = child.wait()
    finally:
        selector.close()
        child.stderr.close()
        for number, handler in previous.items():
            signal.signal(number, handler)
    incident = code != 0 or critical or (directory / 'fault.flag').exists()
    result = ('terminación solicitada desde fuera de ACDC' if code != 0 and forwarded else
              f'proceso terminado por señal {-code}; causa no determinada' if code < 0 else
              f'proceso terminado con código {code}' if code != 0 else
              'mensajes críticos registrados' if critical else
              'errores registrados durante la sesión' if incident else 'cierre normal')
    meta.update(finished=time.time(), finished_utc=stamp(), exit_code=code,
                signal=-code if code < 0 else None, incident=incident,
                requested_signals=forwarded, result=result)
    safe_write(supervisor, f'{stamp()} application-exit code={code} incident={incident} requested_signals={forwarded}\n')
    safe_json(directory / 'session.json', meta)
    safe_maintenance(root)
    return code if code >= 0 else 128 - code


if __name__ == '__main__':
    sys.exit(run(['gjs', '-m', str(Path(__file__).with_name('main.js')), *sys.argv[1:]]))
