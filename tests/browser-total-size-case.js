let ui;
ACDC.prototype.updateBrowserThumbnails = function() {};
const app = new Gtk.Application({application_id: 'org.acdc.BrowserSize', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const base = GLib.get_current_dir() + '/media', cfg = readConfig();
    Object.assign(cfg, {lastFolder: base, rememberLastFolder: true, restoreTabs: false,
        openTabs: [], mediaFilter: 'all', browserView: 'grid'});
    writeConfig(cfg); ui = new ACDC(app);
    let phase = 0, ticks = 0, dimensionChanges = 0, dimensionRemovals = 0, dimensionSignal;
    const check = (condition, message) => { if (!condition) {ui.window.close();app.quit();throw Error(message);} };
    const total = bytes => {
        check(ui.visibleFileBytes === bytes, `Expected ${bytes} bytes, got ${ui.visibleFileBytes}`);
        check(ui.countLabel.get_label().includes(GLib.format_size(bytes)), 'Total absent from count label');
        check(ui.countLabel.get_tooltip_text().includes(GLib.format_size(bytes)), 'Total absent from tooltip');
    };
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (++ticks > 150) {ui.window.close();app.quit();throw Error('Browser size test timed out');}
        if (ui.scanLoading || ui.recursiveSearchActive) return GLib.SOURCE_CONTINUE;
        if (phase === 0) {
            check(ui.visible.length === 5, 'Unexpected root files/folders'); total(7168);
            const cached = ui.folderCache.get(base);
            check(cached.entries === ui.entries && cached.metadata === ui.fileMetadata && cached.kinds === ui.kinds,
                'Completed folder listing was copied');
            const serial = ui.scanSerial;
            ui.setMediaFilter('image'); total(3072);
            ui.setMediaFilter('video'); total(4096);
            ui.setMediaFilter('all'); total(7168);
            ui.setMediaFilter('everything'); total(7680);
            check(ui.visible.length === 6 && ui.visible.includes(base + '/ignored.txt'), 'Todo must include other files');
            check(readConfig().mediaFilter === 'everything', 'Todo filter not saved');
            ui.config.favorites = [{name: 'Favorita', path: base + '/Folder/'}]; ui.refreshFavorites();
            check(ui.onlyFavoritesButton.get_sensitive(), 'Favorite filter unavailable in folder with subfolders');
            ui.onlyFavoritesButton.set_active(true); total(0);
            check(ui.visible.length === 1 && ui.visible[0] === base + '/Folder', 'Favorite folders filter incorrect');
            ui.config.favorites = []; ui.refreshFavorites();
            check(ui.visible.length === 0, 'Removing favorite did not refresh filter');
            ui.onlyFavoritesButton.set_active(false);
            ui.setMediaFilter('all'); total(7168);
            ui.setBrowserSort('size', true, true);
            check(ui.sortedModel.get_item(2).get_string().endsWith('/c.mp4') &&
                ui.sortedModel.get_item(4).get_string().endsWith('/a.jpg'), 'Size sort lost metadata or descending order');
            ui.setBrowserSort('name', false, true);
            ui.setBrowserView('list'); total(7168);
            let recounts = 0;
            const add = ui.addVisibleFileSizes;
            ui.addVisibleFileSizes = function(...args) {recounts++;return add.apply(this,args);};
            ui.gridSelection.select_item(0, true); total(7168);
            check(recounts === 0 && ui.scanSerial === serial, 'Selection or filters triggered an unnecessary recount/rescan');
            check(ui.countLabel.get_label().includes('seleccionados'), 'Selection count lost');
            ui.addVisibleFileSizes = add;
            ui.quickFolderSearch.set_text('Folder'); ui.updateQuickFolderFilter(); total(0);
            ui.quickFolderSearch.set_text(''); ui.updateQuickFolderFilter(); total(7168);
            ui.searchEntry.set_text('no-match'); ui.searchFiltersChanged(); total(0);
            ui.searchEntry.set_text(''); ui.searchFiltersChanged(); total(7168);
            ui.config.favorites = [{name: 'Favorita', path: base + '/Folder'}]; ui.refreshFavorites();
            ui.onlyFavoritesButton.set_active(true);
            ui.openFolder(base + '/Folder'); phase = 10;
        } else if (phase === 10) {
            check(!ui.onlyFavoritesButton.get_active() && !ui.onlyFavoritesButton.get_sensitive(), 'Favorite filter remained active in destination');
            check(ui.currentFolderStar.get_visible(), 'Current favorite star missing');
            check(ui.visible.includes(base + '/Folder/inside.jpg'), 'Favorite folder contents hidden');
            ui.config.favorites = []; ui.refreshFavorites();
            check(!ui.currentFolderStar.get_visible(), 'Current folder star remained after removal');
            ui.searchMinWidth.set_value(40);
            dimensionSignal = ui.gridModel.connect('items-changed', (_model, _position, removed) => {
                dimensionChanges++;
                dimensionRemovals += removed;
            });
            phase = 11;
        } else if (phase === 11) {
            if (ui.dimensionLoading || ui.visible.length < 33) return GLib.SOURCE_CONTINUE;
            check(ui.visible.length === 33 && ui.gridModel.get_n_items() === 33 &&
                new Set(ui.visible).size === 33 && !ui.visible.some(path => path.endsWith('portrait.png')),
                'Dimension search returned incorrect results');
            check(dimensionChanges >= 2 && dimensionRemovals === 0, 'Dimension batches rebuilt the existing results');
            ui.gridModel.disconnect(dimensionSignal);
            ui.searchMinWidth.set_value(0);
            ui.openFolder(base + '/Other'); phase = 1;
        } else if (phase === 1) {
            total(0); check(!ui.onlyFavoritesButton.get_sensitive(), 'Favorite filter enabled without subfolders'); ui.goUp(); phase = 2;
        } else if (phase === 2) {
            total(7168);
            ui.searchEntry.set_text('jpg'); ui.searchFiltersChanged(); total(3072);
            Gio.File.new_for_path(base + '/Folder/back').make_symbolic_link('..', null);
            Gio.File.new_for_path(base + '/Alias').make_symbolic_link('Folder', null);
            ui.startRecursiveSearch(); phase = 3;
        } else {
            check(ui.visible.length === 3, 'Recursive search repeated folders or missed results'); total(11264);
            check(ui.kinds.size === ui.visible.length && ui.fileMetadata.size === ui.visible.length,
                'Recursive search retained metadata for rejected files');
            print('Browser total size OK: filters, cached return, incremental dimensions and recursive search with symbolic links');
            ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
