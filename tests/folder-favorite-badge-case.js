// Loaded after the application classes by folder-favorite-badge-smoke.py.
const app = new Gtk.Application({application_id: 'org.acdc.FolderFavoriteBadgeTest', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const base = GLib.get_current_dir() + '/media', cfg = readConfig();
    Object.assign(cfg, {lastFolder: base, rememberLastFolder: true, restoreTabs: false, openTabs: [],
        browserView: 'grid', thumbnailSize: 180, maximized: false,
        favorites: [{name: 'Con foto', path: base + '/./Con foto/'}]});
    writeConfig(cfg);
    const ui = new ACDC(app);
    ui.window.set_default_size(1000, 700);
    Object.defineProperty(ui.window, 'is_active', {get: () => true});
    let phase = 0, ticks = 0;
    const check = (value, message) => { if (!value) {app.quit(); throw Error(message);} };
    const row = (name, list = false) => [...(list ? ui.listThumbRows : ui.gridThumbRows)]
        .find(item => item._path === base + '/' + name);
    const starred = (name, list = false) => row(name, list)?._favoriteBadge.get_visible();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (++ticks > 180) {app.quit(); throw Error('Favorite badge timeout in phase ' + phase);}
        if (ui.scanLoading) return GLib.SOURCE_CONTINUE;
        if (phase === 0 && row('Con foto')?._picture.get_paintable() &&
            row('Con foto')._folderCount.get_mapped() && row('Vacia') && row('foto.jpg') && !ui.thumbs.running) {
            check(starred('Con foto') && !starred('Vacia') && !starred('foto.jpg'), 'Initial favorite markers incorrect');
            const favorite = row('Con foto');
            check(favorite._folderBadge.get_visible(), 'Folder preview badge lost');
            check(favorite._favoriteBadge.get_mapped() && favorite._folderCount.get_label() === '1',
                'Favorite preview did not show both badges');
            const [starMeasured, starBounds] = favorite._favoriteBadge.compute_bounds(favorite);
            const [countMeasured, countBounds] = favorite._folderCount.compute_bounds(favorite);
            check(starMeasured && countMeasured && starBounds.get_y() + starBounds.get_height() <= countBounds.get_y(),
                'File count overlaps the favorite star');
            const texture = favorite._picture.get_paintable();
            const requests = ui.browserThumbRequests.size;
            ui.config.favorites.push({name: 'Vacía', path: base + '/Vacia'});
            ui.refreshFavorites();
            check(starred('Vacia'), 'Added favorite marker missing');
            check(row('Con foto')._picture.get_paintable() === texture && ui.browserThumbRequests.size === requests,
                'Favorite change reloaded thumbnails');
            ui.changeFavorite('remove', 0);
            check(!starred('Con foto') && starred('Vacia'), 'Removed favorite marker remained');
            ui.config.favorites[0].path = base + '/Con foto';
            ui.refreshFavorites();
            check(starred('Con foto') && !starred('Vacia'), 'Edited favorite path did not update markers');
            ui.setBrowserView('list'); phase = 1;
        } else if (phase === 1 && row('Con foto', true) && row('Vacia', true) && row('foto.jpg', true)) {
            check(starred('Con foto', true) && !starred('Vacia', true) && !starred('foto.jpg', true), 'List markers incorrect');
            ui.changeFavorite('remove', 0);
            check(!starred('Con foto', true), 'List marker not removed');
            ui.window.close(); app.quit();
            print('Favorite folder badges OK: grid, list, previews, empty folders, canonical paths, add, edit and remove');
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
