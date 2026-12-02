import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const MAX_BYTES = 1024 * 1024;

export class Logger {
    constructor() {
        this.root = GLib.build_filenamev([GLib.get_user_state_dir(), 'acdc']);
        this.dir = GLib.getenv('ACDC_LOG_SESSION_DIR') || this.root;
        this.sessionId = GLib.getenv('ACDC_SESSION_ID') || 'sesión directa';
        this.path = GLib.build_filenamev([this.dir, GLib.getenv('ACDC_LOG_SESSION_DIR') ? 'events.log' : 'acdc-1.log']);
        this.lines = [];
        this.bytes = 0;
        this.stream = null;
        this.ioFailed = false;
        this.closed = false;
        try {
            if (GLib.mkdir_with_parents(this.dir, 0o700) !== 0) throw Error(`No se pudo crear ${this.dir}`);
            const file = Gio.File.new_for_path(this.path);
            if (file.query_exists(null)) this.bytes = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
        } catch (error) {
            this.ioFailed = true;
            printerr(`ACDC: registro en memoria (${error})`);
        }
        this.event('application-start', {version: '0.1.0', session: this.sessionId});
    }

    rotate() {
        this.stream?.close(null);
        this.stream = null;
        for (let index = 2; index >= 1; index--) {
            const source = index === 1 ? this.path : `${this.path}.${index - 1}`;
            if (GLib.file_test(source, GLib.FileTest.EXISTS) && GLib.rename(source, `${this.path}.${index}`) !== 0)
                throw Error('No se pudo rotar el registro');
        }
        this.bytes = 0;
    }

    write(level, message) {
        const detail = String(message).replaceAll('\n', ' ').slice(0, 8192);
        const line = `${new Date().toISOString()} ${level} ${detail}\n`;
        this.lines.push(line);
        if (this.lines.length > 200) this.lines.shift();
        if (this.closed || this.ioFailed) return;
        try {
            const bytes = new TextEncoder().encode(line);
            if (this.bytes + bytes.length > MAX_BYTES) this.rotate();
            if (!this.stream) this.stream = Gio.File.new_for_path(this.path).append_to(Gio.FileCreateFlags.PRIVATE, null);
            this.stream.write_all(bytes, null);
            this.bytes += bytes.length;
            if (level === 'ERROR' || level === 'FATAL') {
                Gio.File.new_for_path(GLib.build_filenamev([this.dir, 'fault.flag'])).replace_contents(
                    new TextEncoder().encode(line), null, false, Gio.FileCreateFlags.PRIVATE, null);
            }
        } catch (error) {
            this.ioFailed = true;
            try { this.stream?.close(null); } catch (_) {}
            this.stream = null;
            printerr(`ACDC: no se pudo escribir el registro (${error})`);
        }
    }

    event(action, data = {}, level = 'INFO') {
        this.write(level, `${action} ${JSON.stringify(data)}`);
    }

    error(action, error, data = {}) {
        this.event(action, {...data, error: String(error), stack: error?.stack || null}, 'ERROR');
    }

    watchProcess(process, name, context = {}, expectedStop = () => false) {
        const pid = process.get_identifier();
        this.event('process-start', {name, pid, ...context});
        const stream = process.get_stderr_pipe();
        let captured = 0;
        const read = () => stream.read_bytes_async(4096, GLib.PRIORITY_DEFAULT, null, (source, result) => {
            let bytes;
            try { bytes = source.read_bytes_finish(result).get_data(); }
            catch (error) { if (!this.closed) this.error('process-stderr-read', error, {name, pid}); return; }
            if (!bytes.length) { try { stream.close(null); } catch (_) {} return; }
            if (captured < 65536) {
                const message = new TextDecoder().decode(bytes);
                const level = /Gjs-CRITICAL|Gtk-CRITICAL|Traceback|Segmentation fault|AssertionError/.test(message) ? 'ERROR' : 'WARN';
                this.event('process-stderr', {name, pid, ...context, message}, level);
                captured += bytes.length;
                if (captured >= 65536) this.event('process-stderr-limit', {name, pid, limitBytes: 65536}, 'WARN');
            }
            read(); // Always drain the pipe, including after the capture limit.
        });
        read();
        process.wait_async(null, (source, result) => {
            try {
                source.wait_finish(result);
                const signal = source.get_if_signaled() ? source.get_term_sig() : null;
                const exitCode = signal === null ? source.get_exit_status() : null;
                const expected = expectedStop();
                const failed = [4, 6, 7, 11].includes(signal) || ((!expected) && (signal !== null || exitCode !== 0));
                this.event('process-exit', {name, pid, ...context, signal, exitCode, expected}, failed ? 'ERROR' : 'INFO');
            } catch (error) { this.error('process-wait', error, {name, pid}); }
        });
    }

    close() {
        if (this.closed) return;
        this.event('application-log-close');
        try { this.stream?.close(null); } catch (_) {}
        this.stream = null;
        this.closed = true;
    }

    tail(count = 40) { return this.lines.slice(-count).join(''); }
}
