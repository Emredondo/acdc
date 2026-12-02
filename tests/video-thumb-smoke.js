import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {ThumbnailService} from '../thumbs.js';

const source = GLib.build_filenamev([GLib.get_tmp_dir(), `acdc-video-${GLib.uuid_string_random()}.mp4`]);
const makeVideo = Gio.Subprocess.new(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=3',
    '-c:v', 'mpeg4', '-y', source], Gio.SubprocessFlags.STDERR_SILENCE);
makeVideo.wait_check(null);
const service = new ThumbnailService({write: (_level, message) => printerr(message)});
const loop = new GLib.MainLoop(null, false);
service.request(source, 160, texture => {
    if (!texture || texture.get_width() > 160 || texture.get_height() > 160)
        throw new Error('Miniatura de video inválida');
    print('video thumbnail smoke OK');
    service.close();
    GLib.unlink(source);
    loop.quit();
}, false, 'video');
loop.run();
