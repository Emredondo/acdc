import GLib from 'gi://GLib';
import System from 'system';
import {ThumbnailService} from '../thumbs.js';
const base = ARGV[0], events = [];
const service = new ThumbnailService({write: (level, message) => {if (level === 'ERROR') throw Error(message);},
    event: (name, data) => events.push({name, data})}, 'libvips');
if (!service.vips) throw Error('Real libvips required');
const loop = new GLib.MainLoop(null, false);
const check = (value, message) => {if (!value) throw Error(message);};
const request = (name, kind = 'image') => new Promise(resolve => service.request(base + '/' + name, 128, resolve, false, kind));
async function run() {
    for (const [name, width, height] of [['small.png', 80, 40], ['alpha.png', 70, 30], ['rotated.jpg', 60, 90],
        ['photo [01] # ñ.webp', 90, 60], ['brackets]', 35, 65]]) {
        const texture = await request(name);
        check(texture?.get_width() === width && texture.get_height() === height, 'Geometry/orientation failed: ' + name);
        if (name === 'alpha.png') texture.save_to_png(base + '/alpha-result.png');
    }
    check(!events.some(event => event.name === 'thumbnail-fallback'), 'Supported images unexpectedly used classic');
    check(service.dir === null, 'Generated thumbnail files instead of memory transfer');
    service.setBackend('classic');
    check(!!(await request('small.png')), 'Classic switch did not load');
    service.setBackend('libvips');
    service.vips = {binary: base + '/fake-vips', library: null};
    check(!!(await request('small.png')) && !!(await request('folder', 'folder')), 'Automatic classic fallback failed');
    check(events.filter(event => event.name === 'thumbnail-fallback').length === 2, 'Fallback not recorded');
    service.vips = {binary: base + '/slow-vips', library: null};
    const owner = {};
    service.request(base + '/small.png', 129, () => {throw Error('Cancelled libvips result delivered');}, false, 'image', '', owner);
    const process = [...service.active][0].proc;
    service.cancelOwner(owner);
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
        if (service.running) return GLib.SOURCE_CONTINUE;
        resolve(); return GLib.SOURCE_REMOVE;
    }));
    check(process.get_if_signaled(), 'Cancelled libvips process survived');
    check(service.dir === null, 'Fallback/cancellation created a thumbnail directory');
    const opened = base + '/rotated.jpg';
    service.request(opened, 1600, () => {}, 'prefetch');
    const prefetch = [...service.active][0];
    service.clearPrefetch(opened);
    const result = new Promise(resolve => service.request(opened, 1600, resolve, true));
    service.clearPrefetch();
    check(!prefetch.cancelled && service.active.size === 1 && prefetch.priority === true,
        'Opening the next image restarted or cancelled its decoder');
    check(!!(await result) && service.runningBackground === 0, 'Promoted decoder lost its viewer or worker slot');
    service.close(); loop.quit();
    print('libvips regression OK: size/aspect, transparency, EXIF, unusual paths, no thumbnail directory, classic switch, fallback and process cancellation');
}
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 25, () => System.exit(1));
run().catch(error => {printerr(error.stack);service.close();System.exit(1);});
loop.run();
