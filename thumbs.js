import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk?version=4.0';

export class ThumbnailService {
    constructor(logger, backend = null) {
        this.logger = logger;
        this.dir = null;
        this.worker = GLib.build_filenamev([GLib.get_current_dir(), 'thumb-worker.js']);
        this.cache = new Map();
        this.cacheBytes = 0;
        this.cacheLimitBytes = 128 * 1024 * 1024;
        this.pending = new Map();
        this.queue = [];
        this.active = new Set();
        this.running = 0;
        this.runningBackground = 0;
        this.runningVideo = 0;
        this.serial = 0;
        this.closed = false;
        this.vips = this.findVips();
        this.setBackend(GLib.getenv('ACDC_THUMBNAIL_BACKEND') || backend || 'libvips');
    }

    findVips() {
        const overridden = GLib.getenv('ACDC_VIPS_BINARY');
        if (overridden) return {binary: overridden, library: GLib.getenv('ACDC_VIPS_LIBRARY_PATH')};
        const system = GLib.find_program_in_path('vips');
        if (system) return {binary: system, library: null};
        const root = GLib.build_filenamev([GLib.get_current_dir(), 'runtime', 'libvips', 'root', 'usr']);
        const binary = GLib.build_filenamev([root, 'bin', 'vips']);
        if (!GLib.file_test(binary, GLib.FileTest.IS_EXECUTABLE)) return null;
        let directories;
        try {
            directories = Gio.File.new_for_path(root + '/lib').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = directories.next_file(null))) {
                const library = root + '/lib/' + info.get_name();
                if (GLib.file_test(library + '/libvips.so.42', GLib.FileTest.EXISTS)) return {binary, library};
            }
        } catch (_) {} finally { directories?.close(null); }
        return null;
    }

    setBackend(backend) {
        this.backend = backend === 'classic' ? 'classic' : 'libvips';
        this.cache.clear();
        this.cacheBytes = 0;
        this.logger.event?.('thumbnail-backend', {requested: this.backend,
            effective: this.backend === 'libvips' && this.vips ? 'libvips' : 'classic', binary: this.vips?.binary || null});
    }

    readOutput(process, callback) {
        const stream = process.get_stdout_pipe(), chunks = [];
        let length = 0;
        const read = () => stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try {
                const bytes = source.read_bytes_finish(result).get_data();
                if (bytes.length) {
                    length += bytes.length;
                    if (length > 8 * 1024 * 1024) throw Error('Miniatura excede el límite de transferencia');
                    chunks.push(bytes);
                    read();
                    return;
                }
                const data = new Uint8Array(length);
                let offset = 0;
                for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
                stream.close(null);
                callback(new GLib.Bytes(data), null);
            } catch (error) {
                try { process.force_exit(); stream.close(null); } catch (_) {}
                callback(null, error);
            }
        });
        read();
    }

    request(path, size, callback, priority = false, kind = 'image', transform = '', owner = null) {
        if (this.closed) { callback(null); return; }
        const key = `${kind}\u0000${transform}\u0000${path}\u0000${size}`;
        const hit = this._cachedEntry(key);
        if (hit) {
            this.cache.delete(key);
            this.cache.set(key, hit);
            callback(hit.texture);
            return;
        }
        if (this.pending.has(key)) {
            const pending = this.pending.get(key);
            pending.callbacks.push({callback, owner});
            if (priority === true && pending.priority !== true) {
                pending.priority = true;
                const position = this.queue.indexOf(pending);
                if (position >= 0) {
                    this.queue.splice(position, 1);
                    this.queue.unshift(pending);
                    this._pump();
                }
            }
            return;
        }
        const job = {path, size, key, callbacks: [{callback, owner}], kind, transform, priority,
            proc: null, cancelled: false};
        this.pending.set(key, job);
        if (priority === true) this.queue.unshift(job);
        else if (priority === 'prefetch') {
            const firstThumbnail = this.queue.findIndex(item => !item.priority);
            this.queue.splice(firstThumbnail < 0 ? this.queue.length : firstThumbnail, 0, job);
        }
        else this.queue.push(job);
        this._pump();
    }

    cancelOwner(owner) {
        this.cancelOwners(new Set([owner]));
    }

    cancelOwners(owners) {
        if (!owners.size) return;
        for (const job of [...this.queue, ...this.active]) {
            if (!job.callbacks.some(item => owners.has(item.owner))) continue;
            job.callbacks = job.callbacks.filter(item => !owners.has(item.owner));
            if (job.callbacks.length) continue;
            job.cancelled = true;
            if (this.pending.get(job.key) === job) this.pending.delete(job.key);
            try { job.proc?.force_exit(); } catch (_) {}
        }
        this.queue = this.queue.filter(job => !job.cancelled);
    }

    // Detach stale jobs without interrupting a viewer already waiting for its image.
    invalidatePaths(matches) {
        for (const [key, entry] of this.cache) {
            if (!matches(entry.path)) continue;
            this.cacheBytes -= entry.bytes;
            this.cache.delete(key);
        }
        for (const [key, job] of this.pending) {
            if (!matches(job.path)) continue;
            job.stale = true;
            this.pending.delete(key);
        }
    }

    clearPrefetch(keepPath = null) {
        for (let index = this.queue.length - 1; index >= 0; index--)
            if (this.queue[index].priority === 'prefetch' && this.queue[index].path !== keepPath) {
                const job = this.queue.splice(index, 1)[0];
                if (this.pending.get(job.key) === job) this.pending.delete(job.key);
            }
        for (const job of this.active) if (job.priority === 'prefetch' && job.path !== keepPath) {
            job.cancelled = true;
            job.callbacks = [];
            if (this.pending.get(job.key) === job) this.pending.delete(job.key);
            try { job.proc?.force_exit(); } catch (_) {}
        }
    }

    _pump() {
        if (this.closed) return;
        while (this.running < 4 && this.queue.length) {
            const position = this.queue.findIndex(job =>
                (job.priority === true || this.runningBackground < 2) &&
                (job.kind !== 'video' || this.runningVideo < 1));
            if (position < 0) break;
            const job = this.queue.splice(position, 1)[0];
            this.active.add(job);
            this.running++;
            const backgroundSlot = job.priority !== true;
            if (backgroundSlot) this.runningBackground++;
            if (job.kind === 'video') this.runningVideo++;
            const extension = (job.kind === 'video' || (job.kind === 'image' && job.size >= 1000)) ? 'jpg' : 'png';
            const memoryOutput = job.kind !== 'video' && job.size < 1000 && !job.transform && job.priority !== true;
            this.serial++;
            let output = null, fallbackDir = null;
            const finish = texture => {
                if (output) GLib.unlink(output);
                if (fallbackDir) GLib.rmdir(fallbackDir);
                this.active.delete(job);
                if (!job.stale && !job.cancelled && !this.closed && (texture || (job.kind === 'folder' && job.folderScanned))) {
                    const bytes = texture ? texture.get_width() * texture.get_height() * 4 : 0;
                    if (bytes <= this.cacheLimitBytes) {
                        this.cacheBytes -= this.cache.get(job.key)?.bytes || 0;
                        this.cache.set(job.key, {path: job.path, texture, bytes,
                            expires: job.kind === 'folder' && !texture ? GLib.get_monotonic_time() + 60 * 1000000 : null});
                        this.cacheBytes += bytes;
                        while (this.cacheBytes > this.cacheLimitBytes || this.cache.size > 200) {
                            const oldest = this.cache.keys().next().value;
                            this.cacheBytes -= this.cache.get(oldest).bytes;
                            this.cache.delete(oldest);
                        }
                    }
                }
                this.running--;
                if (backgroundSlot) this.runningBackground--;
                if (job.kind === 'video') this.runningVideo--;
                if (this.pending.get(job.key) === job) this.pending.delete(job.key);
                if (!this.closed) {
                    for (const item of job.callbacks) {
                        try { item.callback(texture); }
                        catch (error) { this.logger.write('ERROR', `Mostrar miniatura: ${error}`); }
                    }
                    this._pump();
                } else if (this.running === 0 && this.dir) GLib.rmdir(this.dir);
            };
            const start = (attempt, engine = memoryOutput && this.backend === 'libvips' && this.vips ? 'libvips' : 'classic') => {
                if (job.cancelled || this.closed) { finish(null); return; }
                let proc, timedOut = false, outputDone = !memoryOutput, processDone = false;
                let encoded = null, readError = null, result = null, timer = 0;
                const complete = () => {
                    if (!outputDone || !processDone) return;
                    if (timer && !timedOut) GLib.Source.remove(timer);
                    let successful = false;
                    try { proc.wait_finish(result); successful = proc.get_successful(); }
                    catch (error) { if (!job.cancelled) this.logger.write('ERROR', `Miniatura: ${error}`); }
                    const hasOutput = memoryOutput ? encoded?.get_size() > 0 : GLib.file_test(output, GLib.FileTest.EXISTS);
                    if (engine === 'libvips' && !job.cancelled && !this.closed &&
                        (!successful || readError || (!hasOutput && job.kind !== 'folder'))) {
                        this.logger.event?.('thumbnail-fallback', {path: job.path, from: 'libvips', timedOut});
                        start(0, 'classic');
                        return;
                    }
                    if (job.kind === 'video' && attempt === 0 && !timedOut && !job.cancelled && !this.closed && (!successful || !hasOutput)) {
                        GLib.unlink(output);
                        // A short clip can have no frame at 2s. Decoder failures need a different engine.
                        start(1, successful ? 'classic' : 'mpv');
                        return;
                    }
                    let texture = null;
                    job.folderScanned = successful && !readError;
                    if (successful && !readError && !job.cancelled && !this.closed && hasOutput) {
                        try {
                            texture = memoryOutput ? Gdk.Texture.new_from_bytes(encoded) : Gdk.Texture.new_from_file(Gio.File.new_for_path(output));
                        } catch (error) {
                            if (engine === 'libvips') { start(0, 'classic'); return; }
                            this.logger.write('ERROR', `Miniatura: ${error}`);
                        }
                    } else if (!job.cancelled && !this.closed && !(job.kind === 'folder' && successful && !readError))
                        this.logger.write('WARN', `Miniatura no disponible: ${job.path}`);
                    finish(texture);
                };
                try {
                    if (!memoryOutput && !output) {
                        this.dir ??= GLib.dir_make_tmp('acdc-XXXXXX');
                        output = GLib.build_filenamev([this.dir, `${this.serial}.${extension}`]);
                        job.output = output;
                    }
                    let command;
                    if (engine === 'mpv') {
                        fallbackDir = GLib.dir_make_tmp('acdc-frame-XXXXXX');
                        output = GLib.build_filenamev([fallbackDir, '00000001.jpg']);
                        command = ['mpv', '--no-config', '--no-audio', '--no-sub', '--hwdec=no',
                            '--vd-lavc-threads=1', '--frames=1', '--vo=image', '--vo-image-format=jpg',
                            '--vo-image-outdir=' + fallbackDir, '--really-quiet',
                            `--vf=scale=${job.size}:${job.size}:force_original_aspect_ratio=decrease`, '--', job.path];
                    } else if (engine === 'libvips') {
                        command = job.kind === 'folder'
                            ? ['python3', GLib.build_filenamev([GLib.get_current_dir(), 'vips-folder-worker.py']), job.path, this.vips.binary, String(job.size)]
                            : [this.vips.binary, 'thumbnail', job.path + '[access=sequential]', '.png[compression=1,strip]',
                                String(job.size), `--height=${job.size}`, '--size=down'];
                    } else command = job.kind === 'video'
                        ? ['ffmpeg', '-v', 'error', '-threads', '1', '-ss', attempt === 0 ? '00:00:02' : '00:00:00',
                            '-i', job.path, '-frames:v', '1', '-vf', `scale=${job.size}:${job.size}:force_original_aspect_ratio=decrease`, '-y', output]
                        : ['gjs', '-m', this.worker, job.path, memoryOutput ? '-' : output, String(job.size),
                            extension === 'jpg' ? 'jpeg' : 'png', job.kind, job.transform];
                    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_PIPE |
                        (memoryOutput ? Gio.SubprocessFlags.STDOUT_PIPE : Gio.SubprocessFlags.NONE)});
                    if (engine === 'libvips') {
                        launcher.setenv('VIPS_CONCURRENCY', '1', true);
                        if (this.vips.library) launcher.setenv('LD_LIBRARY_PATH', this.vips.library +
                            (GLib.getenv('LD_LIBRARY_PATH') ? ':' + GLib.getenv('LD_LIBRARY_PATH') : ''), true);
                    }
                    proc = launcher.spawnv(command);
                    job.proc = proc;
                    if (!this.logger.watchProcess) {
                        const errors = proc.get_stderr_pipe();
                        const drain = () => errors.read_bytes_async(4096, GLib.PRIORITY_DEFAULT, null, (stream, value) => {
                            try { if (stream.read_bytes_finish(value).get_size()) drain(); } catch (_) {}
                        }); drain();
                    }
                    const workerName = engine === 'mpv' ? 'mpv-thumbnail' : job.kind === 'video' ? 'ffmpeg-thumbnail' : engine === 'libvips' ? 'libvips-thumbnail' : job.kind === 'folder' ? 'folder-thumbnail' : 'image-worker';
                    this.logger.watchProcess?.(proc, workerName, {path: job.path, kind: job.kind, size: job.size, attempt},
                        () => job.cancelled || this.closed || (job.kind === 'video' && attempt === 0) ||
                            (engine === 'libvips' && proc.get_if_exited() && !proc.get_successful()));
                } catch (error) {
                    if (engine === 'libvips' && !job.cancelled && !this.closed) {
                        this.logger.event?.('thumbnail-fallback', {path: job.path, error: String(error)});
                        start(0, 'classic');
                    } else GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        if (!job.cancelled) this.logger.write('ERROR', `Miniatura: ${error}`);
                        finish(null); return GLib.SOURCE_REMOVE;
                    });
                    return;
                }
                timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
                    timedOut = true;
                    this.logger.event?.('thumbnail-timeout', {path: job.path, kind: job.kind, engine}, engine === 'libvips' ? 'WARN' : 'ERROR');
                    try { proc.force_exit(); } catch (_) {}
                    return GLib.SOURCE_REMOVE;
                });
                if (memoryOutput) this.readOutput(proc, (bytes, error) => {
                    encoded = bytes; readError = error; outputDone = true; complete();
                });
                proc.wait_async(null, (_proc, value) => { result = value; processDone = true; complete(); });
            };
            start(0);
        }
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.queue = [];
        for (const job of this.active) {
            job.cancelled = true;
            job.callbacks = [];
            if (job.proc) {
                try { job.proc.force_exit(); } catch (_) {}
            }
        }
        this.pending.clear();
        this.cache.clear();
        this.cacheBytes = 0;
        if (this.running === 0 && this.dir) GLib.rmdir(this.dir);
    }

    cached(path, size, kind = 'image', transform = '') {
        const key = `${kind}\u0000${transform}\u0000${path}\u0000${size}`;
        const hit = this._cachedEntry(key);
        return hit ? hit.texture : null;
    }

    _cachedEntry(key) {
        const hit = this.cache.get(key);
        if (hit?.expires && hit.expires <= GLib.get_monotonic_time()) {
            this.cache.delete(key);
            this.cacheBytes -= hit.bytes;
            return null;
        }
        return hit;
    }

    invalidateFolderPreviews() {
        for (const [key, entry] of this.cache)
            if (key.startsWith('folder\u0000')) {
                this.cacheBytes -= entry.bytes;
                this.cache.delete(key);
            }
    }
}
