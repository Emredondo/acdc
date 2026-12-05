"""Check selection and viewport when returning to a large parent directory."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
case = '''
ACDC.prototype.updateBrowserThumbnails = function () {};
const app = new Gtk.Application({application_id: 'org.acdc.UpTest', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const base = GLib.get_current_dir() + '/media';
    const target = base + '/Carpeta 7400';
    const cfg = readConfig();
    Object.assign(cfg, {lastFolder: target, rememberLastFolder: true, restoreTabs: false,
        openTabs: [], browserView: 'grid', maximized: false});
    writeConfig(cfg);
    const ui = new ACDC(app);
    ui.window.set_default_size(1000, 700);
    let phase = 0;
    let ticks = 0;
    let initialIndex = null;
    const check = (condition, message) => {
        if (condition) return;
        ui.window.close();
        app.quit();
        throw Error(message);
    };
    const exactSelection = () => {
        const paths = ui.selectedPaths();
        return paths.length === 1 && paths[0] === target;
    };
    const targetInViewport = () => {
        const list = ui.config.browserView === 'list';
        const rows = list ? ui.listThumbRows : ui.gridThumbRows;
        const scroll = list ? ui.listScroll : ui.gridScroll;
        const row = [...rows].find(item => item._path === target && item.get_mapped());
        if (!row) return false;
        const [ok, bounds] = row.compute_bounds(scroll);
        return ok && bounds.get_y() >= -1 && bounds.get_y() + bounds.get_height() <= scroll.get_height() + 1;
    };
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
        check(++ticks < 500, 'Timed out in phase ' + phase);
        if (phase === 0 && !ui.scanLoading) {
            ui.goUp();
            phase = 1;
        } else if (phase === 1 && !ui.scanLoading && !ui.pendingBrowserFolder) {
            check(exactSelection() && targetInViewport(), 'Cold return lost the exact folder in grid');
            ui.openFolder(target);
            ui.setBrowserView('list');
            ui.setBrowserSort('name', true);
            GLib.mkdir_with_parents(base + '/Carpeta 9000', 0o755);
            ui.goUp();
            check(ui.scanLoading && exactSelection(), 'Cached return waited for the disk scan');
            initialIndex = ui.pendingBrowserFolderIndex;
            phase = 2;
        } else if (phase === 2 && !ui.scanLoading && !ui.pendingBrowserFolder) {
            check(exactSelection() && targetInViewport(), 'Warm return lost the exact folder in list');
            check(ui.pendingBrowserFolderIndex === initialIndex + 1, 'A new folder did not move the selected position');
            ui.openFolder(target);
            ui.goUp();
            ui.openFolder(base + '/Carpeta 0000');
            phase = 3;
        } else if (phase === 3 && !ui.scanLoading) {
            check(ui.folder === base + '/Carpeta 0000' && !ui.pendingBrowserFolder && !ui.selectedPaths().length,
                'An older return changed the new folder or its selection');
            print('UP_LARGE_OK: cold grid, immediate cached list, changed sorting position and rapid navigation');
            ui.window.close();
            app.quit();
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
});
app.run([]);
'''
with tempfile.TemporaryDirectory(prefix='acdc-up-') as directory:
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    media = work / 'media'
    media.mkdir()
    for index in range(8000):
        (media / f'Carpeta {index:04}').mkdir()
    for name in ('carpeta 7400', 'Carpéta 07400'):
        (media / name).mkdir()
    prefix = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(prefix + case)
    environment = dict(os.environ, XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
                       GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf')
    process = subprocess.run(['dbus-run-session', '--', 'gjs', '-m', 'review.js'], cwd=work,
                             env=environment, capture_output=True, text=True, timeout=35)
    assert process.returncode == 0 and 'UP_LARGE_OK' in process.stdout, process.stdout + process.stderr
    print(process.stdout.strip())
