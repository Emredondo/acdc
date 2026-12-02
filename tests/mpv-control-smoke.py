"""Exercise multiple control messages in one pipe write; requires X11 and mpv."""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import time
from Xlib import X, display
from Xlib.protocol import event as xevent

with tempfile.TemporaryDirectory(prefix='acdc-control-test-') as tmp:
    video = str(Path(tmp) / 'test.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                    'color=c=blue:s=64x64:d=3', '-y', video], check=True)
    subtitle = Path(tmp) / 'test.srt'
    subtitle.write_text('1\n00:00:00,000 --> 00:00:03,000\nSUBTITLE TEST\n')
    screen = display.Display()
    root = screen.screen().root
    parent = root.create_window(-1000, -1000, 160, 120, 0, X.CopyFromParent)
    parent.map()
    screen.sync()
    helper = Path(__file__).resolve().parents[1] / 'mpv-embed-helper.py'
    proc = subprocess.Popen([sys.executable, str(helper)], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
    def send(*commands):
        proc.stdin.write(b''.join((json.dumps(c) + '\n').encode() for c in commands))
    try:
        send(dict(type='start', parent=parent.id, x=0, y=0, width=160, height=120,
                  path=video, volume=1, muted=True))
        pending = b''
        sent = False
        seen = set()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and seen != {'pause', 'volume', 'subtitles', 'failure', 'middle'}:
            if not select.select([proc.stdout], [], [], .2)[0]:
                continue
            chunk = os.read(proc.stdout.fileno(), 65536)
            if not chunk:
                raise AssertionError('Helper exited before acknowledging commands')
            pending += chunk
            while b'\n' in pending:
                line, pending = pending.split(b'\n', 1)
                event = json.loads(line)
                assert event['type'] != 'error', event
                if event['type'] == 'ready' and not sent:
                    pointer = next(w for w in parent.query_tree().children if w.get_attributes().win_class == X.InputOnly)
                    pointer.send_event(xevent.ButtonPress(time=X.CurrentTime, root=root, window=pointer, child=X.NONE,
                        root_x=0, root_y=0, event_x=10, event_y=10, state=0, detail=2, same_screen=1), event_mask=X.ButtonPressMask)
                    screen.flush()
                    send({'type': 'command', 'command': ['set_property', 'pause', True]},
                         {'type': 'command', 'command': ['set_property', 'volume', 200]},
                         {'type': 'command', 'requestId': 41, 'command': ['sub-add', str(subtitle), 'select']},
                         {'type': 'command', 'requestId': 42, 'command': ['get_property', 'track-list']},
                         {'type': 'command', 'requestId': 43, 'command': ['sub-add', str(Path(tmp) / 'missing.srt'), 'select']})
                    sent = True
                if event.get('name') == 'pause' and event.get('value') is True:
                    seen.add('pause')
                if event.get('type') == 'middle-click':
                    seen.add('middle')
                if event.get('name') == 'volume' and event.get('value') == 200:
                    seen.add('volume')
                if event.get('requestId') == 42:
                    assert event['error'] == 'success', event
                    assert any(t['type'] == 'sub' and t.get('selected') for t in event['data']), event
                    seen.add('subtitles')
                if event.get('requestId') == 43:
                    assert event['error'] != 'success', event
                    seen.add('failure')
        assert seen == {'pause', 'volume', 'subtitles', 'failure', 'middle'}, f'Commands stalled: {seen}'
        send({'type': 'stop'})
        proc.wait(timeout=3)
        assert proc.returncode == 0, proc.stderr.read().decode()
        # Switch away before a slow decoder has created its IPC socket.
        fake = Path(tmp) / 'mpv'
        fake.write_text('#!/bin/sh\nexec sleep 30\n')
        fake.chmod(0o755)
        proc = subprocess.Popen([sys.executable, str(helper)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, bufsize=0, env=dict(os.environ, PATH=tmp + ':' + os.environ['PATH']))
        send(dict(type='start', parent=parent.id, x=0, y=0, width=160, height=120, path=video),
             {'type': 'stop'})
        output, errors = proc.communicate(timeout=2)
        assert proc.returncode == 0, errors
        events = [json.loads(line) for line in output.splitlines()]
        assert any(e.get('action') == 'mpv-stopped' for e in events), events
        print('mpv control burst smoke OK')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        parent.destroy()
        screen.sync()
        screen.close()
