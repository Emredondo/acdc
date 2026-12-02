import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import System from 'system';
import {ThumbnailService} from '../thumbs.js';
const [folder, backend, sizeText = '288'] = ARGV;
const size = Number(sizeText);
const service = new ThumbnailService({write: (_level, message) => printerr(message)}, backend);
if (backend === 'libvips' && !service.vips) throw Error('Benchmark needs real libvips');
const entries = Gio.File.new_for_path(folder).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
const paths = []; let info;
while ((info = entries.next_file(null))) paths.push(folder + '/' + info.get_name());
entries.close(null); paths.sort();
const loop = new GLib.MainLoop(null, false), started = GLib.get_monotonic_time();
let remaining = paths.length, failed = 0;
for (const path of paths) service.request(path, size, texture => {
    if (!texture || texture.get_width() > size || texture.get_height() > size) failed++;
    if (--remaining) return;
    const status = new TextDecoder().decode(GLib.file_get_contents('/proc/self/status')[1]);
    print(JSON.stringify({backend, size, count: paths.length, failed, elapsedMs: (GLib.get_monotonic_time() - started) / 1000,
        rssKiB: Number(status.match(/VmRSS:\s+(\d+)/)[1]), temporaryFolder: service.dir}));
    service.close(); loop.quit();
});
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 45, () => System.exit(1));
loop.run();
if (failed) System.exit(1);
