import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {ThumbnailService} from '../thumbs.js';

const source = GLib.build_filenamev([GLib.get_tmp_dir(), `acdc-short-video-${GLib.uuid_string_random()}.mp4`]);
const process = Gio.Subprocess.new(['ffmpeg', '-v', 'error', '-f', 'lavfi',
    '-i', 'color=c=blue:s=320x180:d=0.5', '-c:v', 'mpeg4', '-y', source],
Gio.SubprocessFlags.STDERR_SILENCE);
process.wait_check(null);
const service = new ThumbnailService({write: (_level, message) => printerr(message)});
const loop = new GLib.MainLoop(null, false);
service.request(source, 160, texture => {
    if (!texture) throw new Error('No se generó la miniatura de un video breve');
    service.close();
    GLib.unlink(source);
    print('short video thumbnail smoke OK');
    loop.quit();
}, false, 'video');
loop.run();
