import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {ThumbnailService} from '../thumbs.js';

const source = GLib.build_filenamev([GLib.get_tmp_dir(), `acdc-test-${GLib.uuid_string_random()}.png`]);
const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 40, 20);
pixbuf.fill(0xff0000ff);
pixbuf.savev(source, 'png', [], []);
const logger = {write: (_level, message) => printerr(message)};
const service = new ThumbnailService(logger);
const loop = new GLib.MainLoop(null, false);
service.request(source, 128, texture => {
    if (!texture || texture.get_width() > 128 || texture.get_width() < 1) throw new Error('Miniatura inválida');
    service.request(source, 128, rotated => {
        if (!rotated || rotated.get_width() !== 20 || rotated.get_height() !== 40)
            throw new Error('La rotación de miniatura no conservó las dimensiones');
        const obsoleteOwner = {};
        service.request(source, 64, () => { throw new Error('Se entregó una miniatura cancelada'); },
            false, 'image', '', obsoleteOwner);
        service.cancelOwner(obsoleteOwner);
        service.request(source, 64, replacement => {
            if (!replacement) throw new Error('No se pudo volver a pedir una miniatura cancelada');
            const shared = {}, obsolete = {};
            service.request(source, 72, () => { throw Error('Cancelled callback'); }, false, 'image', '', obsolete);
            service.request(source, 72, result => {
                if (!result || service.cacheBytes !== 0 || service.cached(source, 72))
                    throw Error('Stale job repopulated cache or lost shared consumer');
                print('thumbnail smoke OK');
                service.close();
                GLib.unlink(source);
                loop.quit();
            }, false, 'image', '', shared);
            service.cancelOwners(new Set([obsolete]));
            service.invalidatePaths(path => path === source);
        });
    }, true, 'image', 'r90');
});
loop.run();
