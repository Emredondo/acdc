#!/usr/bin/python3
"""Own an X11 child window and an mpv process for one ACDC video tab.

Protocol: one JSON object per line on stdin/stdout. Media is never decoded here.
"""

import json
from pathlib import Path
import traceback
import os
import select
import selectors
import socket
import subprocess
import sys
import tempfile
import time

from Xlib import X, display
from diagnostic_runner import RotatingLog, stamp, trim_video_logs


DIAGNOSTIC = None
SESSION_DIR = None
LAST_POSITION_LOG = 0.0


def emit(message):
    global LAST_POSITION_LOG
    record = True
    if message.get('type') == 'property' and message.get('name') == 'time-pos':
        now = time.monotonic()
        record = now - LAST_POSITION_LOG >= 10
        if record:
            LAST_POSITION_LOG = now
    if DIAGNOSTIC and record:
        try:
            DIAGNOSTIC.write(stamp() + ' ' + json.dumps(message, ensure_ascii=False)[:8192] + '\n')
            if message.get('type') == 'error' or (message.get('type') == 'mpv-log' and message.get('level') in ('error', 'fatal')):
                descriptor = os.open(SESSION_DIR / 'fault.flag', os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
                with os.fdopen(descriptor, 'w') as flag:
                    flag.write(stamp() + ' ' + str(message))
        except OSError:
            pass  # Diagnostics must never interrupt playback.
    try:
        print(json.dumps(message, ensure_ascii=False), flush=True)
    except BrokenPipeError:
        pass


def main():
    # Use raw reads throughout: TextIOWrapper can hide a second command from select().
    control_buffer = b''
    while b'\n' not in control_buffer:
        chunk = os.read(sys.stdin.fileno(), 65536)
        if not chunk:
            return 0
        control_buffer += chunk
    line, control_buffer = control_buffer.split(b'\n', 1)
    initial = json.loads(line)
    global DIAGNOSTIC, SESSION_DIR
    location = initial.get('diagnosticsDir') or os.environ.get('ACDC_LOG_SESSION_DIR')
    if location:
        try:
            SESSION_DIR = Path(location)
            trim_video_logs(SESSION_DIR)
            DIAGNOSTIC = RotatingLog(SESSION_DIR / f'video-{os.getpid()}.log', limit=256 * 1024, keep=1)
        except OSError:
            pass
    emit({'type': 'diagnostic', 'action': 'helper-start', 'helper_pid': os.getpid(), 'path': initial.get('path')})
    screen = display.Display()
    parent = screen.create_resource_object('window', int(initial['parent']))
    width = max(1, int(initial['width']))
    height = max(1, int(initial['height']))
    child = parent.create_window(int(initial['x']), int(initial['y']), width, height, 0,
                                 X.CopyFromParent, X.InputOutput, X.CopyFromParent,
                                 background_pixel=screen.screen().black_pixel,
                                 event_mask=X.ButtonPressMask | X.ButtonReleaseMask)
    child.map()
    # mpv owns its own output window. Capture pointer events on a transparent
    # sibling above it, so mpv cannot consume the application's context click.
    pointer = parent.create_window(int(initial['x']), int(initial['y']), width, height,
                                   0, 0, X.InputOnly, X.CopyFromParent,
                                   event_mask=X.ButtonPressMask | X.ButtonReleaseMask)
    pointer.map()
    pointer.configure(stack_mode=X.Above)
    screen.flush()
    selector = selectors.DefaultSelector()
    selector.register(sys.stdin, selectors.EVENT_READ, 'control')
    selector.register(screen.fileno(), selectors.EVENT_READ, 'x11')
    last_click = 0.0
    with tempfile.TemporaryDirectory(prefix='acdc-mpv-') as temp_dir:
        ipc_path = os.path.join(temp_dir, 'socket')
        args = ['mpv', '--no-config', '--no-terminal', '--really-quiet', '--hwdec=no',
                '--vo=x11', '--x11-bypass-compositor=no', '--no-osc', '--volume-max=200',
                '--input-vo-keyboard=no', '--input-cursor=no', '--keep-open=yes',
                f'--loop-file={"inf" if initial.get("loop") else "no"}',
                f'--wid={child.id}', f'--input-ipc-server={ipc_path}',
                f'--volume={round(float(initial.get("volume", 1)) * 100)}',
                f'--mute={"yes" if initial.get("muted") else "no"}']
        if initial.get('position', 0) > 0:
            args.append(f'--start={float(initial["position"]):.3f}')
        if initial.get('subtitles'):
            args.append(f'--sub-file={initial["subtitles"]}')
        args += ['--', initial['path']]
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                   start_new_session=True)
        emit({'type': 'diagnostic', 'action': 'mpv-start', 'mpv_pid': process.pid, 'arguments': args})
        ipc = None
        try:
            deferred = bytearray()
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and process.poll() is None:
                while b'\n' in control_buffer:
                    line, control_buffer = control_buffer.split(b'\n', 1)
                    if json.loads(line).get('type') == 'stop':
                        return 0
                    deferred.extend(line + b'\n')
                try:
                    ipc = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    ipc.connect(ipc_path)
                    break
                except (FileNotFoundError, ConnectionRefusedError):
                    ipc.close()
                    ipc = None
                    if select.select([sys.stdin], [], [], 0.05)[0]:
                        chunk = os.read(sys.stdin.fileno(), 65536)
                        if not chunk:
                            return 0
                        control_buffer += chunk
            if ipc is None:
                detail = process.stderr.read(8192).decode('utf-8', 'replace') if process.poll() is not None else 'Tiempo de espera agotado'
                emit({'type': 'error', 'message': 'mpv no pudo iniciar la reproducción.', 'exit_code': process.poll(), 'stderr': detail})
                return 1
            control_buffer = bytes(deferred) + control_buffer
            ipc.setblocking(False)
            selector.register(ipc, selectors.EVENT_READ, 'mpv')
            selector.register(process.stderr, selectors.EVENT_READ, 'mpv-stderr')
            for index, name in enumerate(('time-pos', 'duration', 'pause', 'volume', 'mute', 'seekable', 'eof-reached',
                                          'video-params', 'audio-params', 'video-codec', 'audio-codec-name',
                                          'current-vo', 'current-ao', 'hwdec-current', 'mpv-version', 'ffmpeg-version'), 1):
                ipc.sendall((json.dumps({'command': ['observe_property', index, name]}) + '\n').encode())
            ipc.sendall(b'{"command":["request_log_messages","warn"]}\n')
            if initial.get('paused'):
                ipc.sendall(b'{"command":["set_property","pause",true]}\n')
            ready = False
            buffer = b''
            last_position_sent = 0.0
            while process.poll() is None:
                while b'\n' in control_buffer:
                    line, control_buffer = control_buffer.split(b'\n', 1)
                    command = json.loads(line)
                    name = command.get('type')
                    if name == 'stop':
                        return 0
                    if name == 'geometry':
                        child.configure(x=int(command['x']), y=int(command['y']),
                                        width=max(1, int(command['width'])),
                                        height=max(1, int(command['height'])))
                        pointer.configure(x=int(command['x']), y=int(command['y']),
                                          width=max(1, int(command['width'])),
                                          height=max(1, int(command['height'])), stack_mode=X.Above)
                        if command.get('visible', True):
                            child.map()
                            pointer.map()
                        else:
                            child.unmap()
                            pointer.unmap()
                        screen.flush()
                    elif name == 'command':
                        emit({'type': 'diagnostic', 'action': 'mpv-command', 'command': command['command']})
                        message = {'command': command['command']}
                        if 'requestId' in command:
                            message['request_id'] = command['requestId']
                        ipc.sendall((json.dumps(message) + '\n').encode())
                for key, _ in selector.select(0 if screen.pending_events() else 0.2):
                    if key.data == 'control':
                        chunk = os.read(sys.stdin.fileno(), 65536)
                        if not chunk:
                            return 0
                        control_buffer += chunk
                    elif key.data == 'mpv-stderr':
                        chunk = os.read(process.stderr.fileno(), 8192)
                        if chunk:
                            emit({'type': 'mpv-log', 'level': 'warn', 'prefix': 'stderr', 'message': chunk.decode('utf-8', 'replace')})
                        else:
                            selector.unregister(process.stderr)
                    elif key.data == 'mpv':
                        data = ipc.recv(65536)
                        if not data:
                            return 0
                        buffer += data
                        while b'\n' in buffer:
                            line, buffer = buffer.split(b'\n', 1)
                            try:
                                event = json.loads(line)
                            except json.JSONDecodeError:
                                continue
                            # time-pos also supplies the initial state if file-loaded preceded the IPC connection.
                            if not ready and (event.get('event') == 'file-loaded' or
                                    (event.get('name') == 'time-pos' and event.get('data') is not None)):
                                ready = True
                                emit({'type': 'ready'})
                            if 'request_id' in event:
                                emit({'type': 'command-result', 'requestId': event['request_id'],
                                      'error': event.get('error'), 'data': event.get('data')})
                            elif event.get('event') == 'property-change':
                                if event.get('name') == 'time-pos':
                                    now = time.monotonic()
                                    if now - last_position_sent < 0.25:
                                        continue
                                    last_position_sent = now
                                emit({'type': 'property', 'name': event.get('name'),
                                      'value': event.get('data')})
                            elif event.get('event') == 'log-message':
                                emit({'type': 'mpv-log', 'level': event.get('level'),
                                      'prefix': event.get('prefix'), 'message': event.get('text')})
                            elif event.get('event') == 'end-file':
                                emit({'type': 'diagnostic', 'action': 'end-file', 'details': event})
                                if event.get('reason') == 'error':
                                    emit({'type': 'error', 'message': 'mpv no pudo reproducir este archivo.', 'details': event})
                            elif event.get('event') in ('file-loaded', 'video-reconfig', 'audio-reconfig', 'playback-restart'):
                                emit({'type': 'diagnostic', 'action': event['event']})
                while screen.pending_events():
                    event = screen.next_event()
                    if event.type == X.ButtonRelease and event.detail == 3:
                        emit({'type': 'context', 'x': event.event_x, 'y': event.event_y})
                    if event.type != X.ButtonPress:
                        continue
                    if event.detail in (4, 5):
                        emit({'type': 'wheel', 'direction': 1 if event.detail == 5 else -1})
                    elif event.detail == 2:
                        emit({'type': 'middle-click'})
                    elif event.detail == 1:
                        now = time.monotonic()
                        if now - last_click < 0.4:
                            emit({'type': 'double-click'})
                        last_click = now
            emit({'type': 'error', 'message': f'mpv terminó (código {process.returncode}).'})
            return 1
        finally:
            if ipc:
                ipc.close()
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            process.stderr.close()
            emit({'type': 'diagnostic', 'action': 'mpv-stopped', 'mpv_pid': process.pid, 'exit_code': process.returncode})
            pointer.destroy()
            child.destroy()
            screen.flush()
            screen.close()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        emit({'type': 'error', 'message': str(error)})
        sys.exit(1)
