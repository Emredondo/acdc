import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {ThumbnailService} from '../thumbs.js';

const source = GLib.build_filenamev([GLib.get_tmp_dir(), `acdc-priority-${GLib.uuid_string_random()}.jpg`]);
const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 1200, 800);
pixbuf.fill(0x3676baff);
pixbuf.savev(source, 'jpeg', ['quality'], ['90']);
const service = new ThumbnailService({write: (_level, message) => printerr(message)});
const loop = new GLib.MainLoop(null, false);
let backgrounds = 0;
let viewerReady = false;
let cancelledCalled = false;
const done = () => {
    if (!viewerReady || backgrounds !== 4) return;
    if (cancelledCalled) throw new Error('Se entregó una imagen descartada');
    service.close();
    GLib.unlink(source);
    print('viewer priority smoke OK');
    loop.quit();
};
for (const size of [160, 192, 224, 256])
    service.request(source, size, texture => {
        if (!texture) throw new Error('Falló una miniatura de fondo');
        backgrounds++;
        done();
    });
if (service.runningBackground !== 2) throw new Error('Las miniaturas ocuparon el espacio reservado al visor');
const oldOwner = {};
service.request(source, 1000, () => { cancelledCalled = true; }, true, 'image', '', oldOwner);
service.cancelOwner(oldOwner);
service.request(source, 1600, texture => {
    if (!texture) throw new Error('Falló la imagen prioritaria');
    viewerReady = true;
    done();
}, true, 'image', '', {});
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
    throw new Error('Se agotó el tiempo de carga del visor');
});
loop.run();
