let ui;
const app = new Gtk.Application({application_id: 'org.acdc.FolderPreviewsTest', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const work = GLib.get_current_dir(), base = work + '/muestra', cfg = readConfig();
    Object.assign(cfg, {lastFolder: base, rememberLastFolder: true, restoreTabs: false, openTabs: [],
        browserView: 'grid', thumbnailSize: 192, theme: 'light', maximized: false, favorites: [],
        folderCovers: {[base + '/Manual']: work + '/manual.png'}});
    writeConfig(cfg); ui = new ACDC(app); ui.window.set_default_size(1100, 740);
    // Keep the disposable test deterministic if the user focuses another app.
    Object.defineProperty(ui.window, 'is_active', {get: () => true});
    let ticks = 0, phase = 0, paintWait = 0;
    const check = (value, message) => {if (!value) {app.quit(); throw Error(message);}};
    const row = name => [...(ui.config.browserView === 'grid' ? ui.gridThumbRows : ui.listThumbRows)]
        .find(row => row._path === base + '/' + name);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (++ticks > 150) {app.quit(); throw Error('Folder preview timeout in phase ' + phase);}
        if (ui.scanLoading || !ui.window.is_active) return GLib.SOURCE_CONTINUE;
        if (phase === 0 && row('Automatic')?._picture.get_paintable() && row('Manual')?._picture.get_paintable() &&
            !ui.thumbs.running && !ui.folderCountJobs.size && row('Videos')?._folderCount.get_visible()) {
            check(row('Automatic')._folderBadge.get_visible(), 'Folder badge missing');
            const manual = row('Manual')._picture.get_paintable();
            check(manual.get_height() === 80 && manual.get_width() === 40, 'Manual cover overridden');
            for (const name of ['Empty', 'Nested', 'Videos'])
                check(row(name)?._thumb.get_visible_child_name() === 'icon', 'Non-image folder preview: ' + name);
            for (const [name, count] of [['Automatic', '131'], ['Manual', '1'], ['Empty', '0'], ['Nested', '0'], ['Videos', '1']]) {
                const badge = row(name)?._folderCount;
                check(badge?.get_visible() && badge.get_label() === count, 'Incorrect file count for ' + name);
            }
            check(!ui.folderCountCache.has(base + '/ZZ-099'), 'Offscreen folder counted');
            check(![...ui.thumbs.cache.keys()].some(key => key.includes('/ZZ-099\u0000')), 'Offscreen folder scanned');
            phase = 1;
        } else if (phase === 1 && ++paintWait > 3) {
            const capture = Gio.Subprocess.new(['python3', work + '/capture.py', String(ui.window.get_surface().get_xid()),
                GLib.getenv('ACDC_TEST_SCREENSHOT')], Gio.SubprocessFlags.NONE);
            check(capture.wait_check(null), 'Could not capture test window');
            ui.setBrowserView('list'); phase = 2;
        } else if (phase === 2 && row('Automatic')?._picture.get_paintable() && row('Manual')?._picture.get_paintable() && !ui.thumbs.running) {
            check(row('Empty')._preview.get_visible_child_name() === 'icon', 'Empty folder lost icon');
            Gio.File.new_for_path(base + '/Automatic/landscape.png').copy(Gio.File.new_for_path(base + '/Empty/new.png'), Gio.FileCopyFlags.NONE, null, null);
            ui.setBrowserView('grid');
            ui.openFolder(base); phase = 3;
        } else if (phase === 3 && row('Empty')?._picture.get_paintable() && row('Empty')._folderCount.get_visible()) {
            check(row('Empty')._folderCount.get_label() === '1', 'Refresh retained an outdated file count');
            check(ui.thumbs.dir === null, 'Browser previews created a temporary thumbnail directory');
            check(ui.thumbs.vips && ui.thumbs.backend === 'libvips', 'Real libvips was not exercised');
            ui.setThumbnailBackend('classic');
            check(ui.config.thumbnailBackend === 'classic' && readConfig().thumbnailBackend === 'classic', 'Classic rollback preference not saved');
            ui.setThumbnailBackend('libvips');
            check(ui.thumbs.backend === 'libvips', 'Could not switch back to libvips');
            ui.openFolder(base + '/Automatic'); phase = 4;
        } else if (phase === 4 && ui.folder === base + '/Automatic' && !ui.scanLoading) {
            check(![...ui.browserThumbRequests.keys()].some(key => key.includes(base + '/Manual')), 'Old folder request survived navigation');
            ui.window.close(); app.quit();
            print('Folder preview desktop OK: automatic preview, folder badge, manual priority, empty/video/nested folders, offscreen limit, list/grid, refresh and navigation');
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
