let ui;
const app = new Gtk.Application({application_id: 'org.acdc.GridLayout', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const work = GLib.get_current_dir(), cfg = readConfig();
    Object.assign(cfg, {lastFolder: work + '/media', rememberLastFolder: true, restoreTabs: false, openTabs: [],
        thumbnailSize: 240, browserView: 'grid', theme: 'black', maximized: false});
    writeConfig(cfg); ui = new ACDC(app); ui.window.set_default_size(1400, 900);
    Object.defineProperty(ui.window, 'is_active', {get: () => true});
    let ticks = 0, phase = 0, changed = 0;
    const samples = [];
    const capture = () => {
        const process = Gio.Subprocess.new(['python3', work + '/capture.py', String(ui.window.get_surface().get_xid()),
            GLib.getenv('ACDC_LAYOUT_OUTPUT')], Gio.SubprocessFlags.NONE);
        process.wait_check(null);
    };
    const measure = () => {
        const rows = [...ui.gridThumbRows].filter(row => row.get_mapped()).map(row => {
            const [ok, bounds] = row._thumb.compute_bounds(ui.gridScroll);
            return ok ? {x: bounds.get_x(), y: bounds.get_y(), width: bounds.get_width(), height: bounds.get_height(),
                position: row._position} : null;
        }).filter(row => row && row.y < ui.gridScroll.get_height() && row.y + row.height > 0);
        rows.sort((a,b) => a.y - b.y || a.x - b.x);
        const first = rows[0], next = rows.find(row => Math.abs(row.y - first.y) < 2 && row.x > first.x + 2);
        const below = rows.find(row => row.y > first.y + first.height);
        const labelHeight = [...ui.gridThumbRows].find(row => row._position === first.position)._label.get_height();
        samples.push({requested: ui.config.thumbnailSize, viewport: ui.gridScroll.get_width(),
            gridWidth: ui.gridView.get_width(),
            actual: ui.gridThumbnailSize || ui.config.thumbnailSize, maxColumns: ui.gridView.get_max_columns(),
            tile: first, horizontalGap: next ? next.x - first.x - first.width : null,
            verticalGap: below ? below.y - first.y - first.height : null,
            labelHeight,
            requestCount: ui.browserThumbRequests.size});
        if (GLib.getenv('ACDC_LAYOUT_COMPACT_CHECK')) {
            if (next && next.x - first.x - first.width > 12) throw Error('Grid spacing is not compact');
            if (below && below.y - first.y - first.height > labelHeight + 16)
                throw Error('Filename row spacing is not compact: ' + JSON.stringify(samples.at(-1)));
            if (Math.abs(first.width - first.height) > 2) throw Error('Thumbnail area did not fill its column as a square');
            if (ui.browserThumbnailPixels() > MAX_THUMBNAIL_SIZE * 2) throw Error('Thumbnail decode size grew beyond the memory budget');
        }
        if (rows.some(row => row.x < -1 || row.x + row.width > ui.gridScroll.get_width() + 1))
            throw Error('Thumbnail clipped horizontally');
    };
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (++ticks > 300) {app.quit(); throw Error('Grid layout timeout');}
        if (ui.scanLoading || !ui.gridView.get_mapped() || ui.thumbs.running || ui.thumbs.queue.length || ticks - changed < 5)
            return GLib.SOURCE_CONTINUE;
        try {
            measure();
            if (phase === 0) {capture();ui.setThumbnailSize(432);phase++;changed=ticks;}
            else if (phase === 1) {ui.setThumbnailSize(144);ui.window.set_default_size(1000, 760);phase++;changed=ticks;}
            else {
                print('GRID_LAYOUT ' + JSON.stringify(samples));ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
            }
        } catch (error) {ui.window.close();app.quit();throw error;}
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
