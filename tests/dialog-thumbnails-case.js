// Loaded after the application classes by dialog-thumbnails-smoke.py.
const app = new Gtk.Application({application_id: 'org.acdc.DialogThumbnailsTest', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const cfg = readConfig();
    Object.assign(cfg, {lastFolder: GLib.get_current_dir() + '/media', rememberLastFolder: true,
        restoreTabs: false, openTabs: [], browserView: 'grid', maximized: false});
    writeConfig(cfg);
    const ui = new ACDC(app);
    ui.window.set_default_size(1000, 700);
    let phase = 0, ticks = 0, rows = [];
    const assert = (value, message) => { if (!value) throw Error(message); };
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
        if (++ticks > 150) throw Error(`Dialog thumbnail test timed out at phase ${phase}`);
        if (phase === 0 && ui.window.is_active && !ui.scanLoading && ui.browserThumbRequests.size && !ui.thumbs.running) {
            rows = [...ui.gridThumbRows].filter(row => row._picture.get_paintable());
            if (!rows.length) return GLib.SOURCE_CONTINUE;
            ui.showOptions(); phase = 1;
        } else if (phase === 1 && ui.optionsWindow?.is_active && !ui.window.is_active && !ui.thumbnailUpdateSource) {
            assert(rows.every(row => row._picture.get_paintable()), 'Options cleared visible thumbnails');
            assert(ui.browserThumbRequests.size === 0, 'Options did not pause thumbnail requests');
            ui.optionsWindow.close(); phase = 2;
        } else if (phase === 2 && ui.window.is_active && !ui.thumbnailUpdateSource) {
            ui.addFavorite(); phase = 3;
        } else if (phase === 3 && ui.favoriteEditor?.is_active && !ui.window.is_active && !ui.thumbnailUpdateSource) {
            assert(rows.every(row => row._picture.get_paintable()), 'Favorite dialog cleared visible thumbnails');
            assert(ui.browserThumbRequests.size === 0, 'Favorite dialog did not pause thumbnail requests');
            ui.favoriteEditor.response(Gtk.ResponseType.CANCEL);
            ui.window.close();
            print('Options and favorite dialogs preserve thumbnails and pause background requests');
            app.quit();
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
