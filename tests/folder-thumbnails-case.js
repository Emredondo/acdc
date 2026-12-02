import GLib from 'gi://GLib';
import System from 'system';
import {ThumbnailService} from '../thumbs.js';
const base = ARGV[0], messages = [];
const service = new ThumbnailService({write: (level, message) => messages.push([level, message])});
const loop = new GLib.MainLoop(null, false);
const check = (value, message) => { if (!value) throw Error(message); };
const request = name => new Promise(resolve => service.request(`${base}/${name}`, 128, resolve, false, 'folder'));
async function run() {
    const photo = await request('Photos');
    check(photo?.get_width() === 80 && photo.get_height() === 40, 'Folder image distorted or missing');
    const count = service.serial;
    check(await request('Photos') === photo && service.serial === count, 'Folder preview cache not reused');
    for (const name of ['Empty', 'Videos', 'Nested']) {
        check(await request(name) === null, `Unexpected image in ${name}`);
        const count = service.serial;
        check(await request(name) === null && service.serial === count, 'Negative result rescanned immediately');
    }
    const damaged = await request('Damaged');
    check(damaged?.get_width() === 70, 'Damaged image prevented readable folder preview');
    const negativeKey = `folder\u0000\u0000${base}/Empty\u0000128`;
    check(service.cache.has(negativeKey), 'Empty folder result not cached');
    service.cache.get(negativeKey).expires = 1;
    const beforeExpiry = service.serial;
    await request('Empty');
    check(service.serial > beforeExpiry, 'Expired folder result not refreshed');
    service.invalidateFolderPreviews();
    check(![...service.cache.keys()].some(key => key.startsWith('folder\u0000')), 'Refresh retained folder previews');
    const owner = {};
    service.request(`${base}/Photos`, 128, () => { throw Error('Cancelled folder preview delivered'); }, false, 'folder', '', owner);
    service.cancelOwner(owner);
    check(!!(await request('Photos')), 'Folder request failed after cancellation');
    check(!messages.some(([level]) => level === 'ERROR' || level === 'WARN'), `Normal folder result logged as failure: ${JSON.stringify(messages)}`);
    service.close();
    print('Folder thumbnails OK: image/aspect, cache, empty/video-only folders, no recursion, damaged images, expiry, refresh and cancellation');
    loop.quit();
}
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 20, () => { printerr('Folder thumbnail timeout'); System.exit(1); });
run().catch(error => { printerr(error.stack); service.close(); System.exit(1); });
loop.run();
