import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {ThumbnailService} from '../thumbs.js';

const source = GLib.build_filenamev([GLib.get_tmp_dir(), `acdc-cancel-video-${GLib.uuid_string_random()}.mp4`]);
const process = Gio.Subprocess.new(['ffmpeg', '-v', 'error', '-f', 'lavfi',
    '-i', 'color=c=green:s=320x180:d=0.5', '-c:v', 'mpeg4', '-y', source],
Gio.SubprocessFlags.STDERR_SILENCE);
process.wait_check(null);
const service = new ThumbnailService({write: (_level, message) => printerr(message)});
let callbacks = 0;
service.request(source, 160, () => callbacks++, false, 'video');
const worker = [...service.active][0]?.proc;
if (!worker) throw new Error('FFmpeg no se inició');
service.close();
const loop = new GLib.MainLoop(null, false);
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
    if (service.running !== 0) return GLib.SOURCE_CONTINUE;
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
if (service.running !== 0 || callbacks !== 0 || GLib.file_test(service.dir, GLib.FileTest.EXISTS))
    throw new Error('La miniatura cancelada dejó tareas o archivos activos');
GLib.unlink(source);
print('video thumbnail cancellation smoke OK');
