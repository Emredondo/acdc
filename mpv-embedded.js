import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export class EmbeddedMpv {
    constructor(options, onEvent, logger = null) {
        this.onEvent = onEvent;
        this.log = logger;
        this.path = options.path;
        this.lastPositionLog = 0;
        if (logger) options = {...options, diagnosticsDir: logger.dir};
        this.closed = false;
        this.exited = false;
        this.writeQueue = [];
        this.writing = false;
        this.inputFailed = false;
        this.requests = new Map();
        this.requestSerial = 0;
        const helper = GLib.build_filenamev([GLib.get_current_dir(), 'mpv-embed-helper.py']);
        this.process = Gio.Subprocess.new(['/usr/bin/python3', helper],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_PIPE);
        this.input = this.process.get_stdin_pipe();
        this.output = new Gio.DataInputStream({base_stream: this.process.get_stdout_pipe()});
        this.log?.event('video-helper-launch', {pid: this.process.get_identifier(), path: this.path, options});
        this.stderr = new Gio.DataInputStream({base_stream: this.process.get_stderr_pipe()});
        this.readStderr();
        this.send(options);
        this.readNext();
        this.process.wait_async(null, (source, result) => {
            try { source.wait_finish(result); } catch (_) {}
            this.exited = true;
            const status = source.get_if_signaled() ? {signal: source.get_term_sig()} : {exitCode: source.get_exit_status()};
            this.log?.event('video-helper-exit', {path: this.path, requested: this.closed, ...status}, this.closed ? 'INFO' : 'ERROR');
            if (!this.closed) this.onEvent({type: 'exit', ...status});
        });
    }

    send(message) {
        if (this.closed || this.inputFailed) return;
        this.writeQueue.push(new TextEncoder().encode(JSON.stringify(message) + '\n'));
        this.flushWrites();
    }

    flushWrites() {
        if (this.writing) return;
        const bytes = this.writeQueue.shift();
        if (!bytes || this.inputFailed) {
            if (this.closed) {
                try { this.input.close(null); } catch (_) {}
            }
            return;
        }
        this.writing = true;
        this.input.write_all_async(bytes, GLib.PRIORITY_DEFAULT, null, (stream, result) => {
            this.writing = false;
            try { stream.write_all_finish(result); }
            catch (error) {
                this.inputFailed = true;
                this.writeQueue = [];
                if (!this.closed) {
                    this.log?.error('video-command-write-failed', error, {path: this.path});
                    this.onEvent({type: 'error', message: String(error)});
                }
            }
            this.flushWrites();
        });
    }

    command(...command) { this.send({type: 'command', command}); }

    request(command, callback) {
        if (this.closed || this.inputFailed) { callback({error: 'Reproductor no disponible'}); return; }
        const requestId = ++this.requestSerial;
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
            this.requests.delete(requestId);
            this.log?.event('video-request-timeout', {path: this.path, requestId, command}, 'ERROR');
            callback({error: 'El reproductor no respondió'});
            return GLib.SOURCE_REMOVE;
        });
        this.requests.set(requestId, {callback, timer});
        this.send({type: 'command', command, requestId});
    }

    readStderr() {
        this.stderr.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
            let line;
            try { [line] = stream.read_line_finish_utf8(result); }
            catch (error) { this.log?.error('video-helper-stderr-read', error, {path: this.path}); return; }
            if (line === null) return;
            this.log?.event('video-helper-stderr', {path: this.path, message: line}, this.closed ? 'WARN' : 'ERROR');
            this.readStderr();
        });
    }

    trace(event) {
        if (!this.log) return;
        if (event.type === 'property' && event.name === 'time-pos') {
            const now = GLib.get_monotonic_time();
            if (now - this.lastPositionLog < 10000000) return;
            this.lastPositionLog = now;
        }
        const level = event.type === 'error' || (event.type === 'mpv-log' && ['error', 'fatal'].includes(event.level))
            ? 'ERROR' : event.type === 'mpv-log' ? 'WARN' : 'INFO';
        this.log.event('video-event', {path: this.path, ...event}, level);
    }

    readNext() {
        this.output.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
            let line;
            try { [line] = stream.read_line_finish_utf8(result); }
            catch (error) {
                if (!this.closed) this.onEvent({type: 'error', message: String(error)});
                return;
            }
            if (this.closed || line === null) return;
            try {
                const event = JSON.parse(line);
                this.trace(event);
                const pending = this.requests.get(event.requestId);
                if (event.type === 'command-result' && pending) {
                    this.requests.delete(event.requestId);
                    GLib.Source.remove(pending.timer);
                    pending.callback(event);
                } else this.onEvent(event);
            }
            catch (error) { this.log?.error('video-event-dispatch', error, {path: this.path, line}); }
            this.readNext();
        });
    }

    close() {
        if (this.closed) return;
        this.log?.event('video-helper-stop-request', {path: this.path, pid: this.process.get_identifier()});
        this.send({type: 'stop'});
        this.closed = true;
        for (const pending of this.requests.values()) GLib.Source.remove(pending.timer);
        this.requests.clear();
        this.flushWrites();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            if (!this.exited) {
                this.log?.event('video-helper-forced-stop', {path: this.path}, 'WARN');
                this.process.force_exit();
            }
            return GLib.SOURCE_REMOVE;
        });
    }
}
