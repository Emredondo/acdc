"""Verify thumbnail work stays bounded during discontinuous virtualized layouts."""
from pathlib import Path
import shutil
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
case = r'''
const check = (value, message) => { if (!value) throw Error(message); };
const row = (position, y, path = `/photo-${position}.jpg`) => ({
    _position: position, _path: path, _thumbnailPath: path,
    get_mapped: () => true,
    compute_bounds: () => [true, {get_y: () => y, get_height: () => 40}],
    _picture: {value: {}, get_paintable() {return this.value;}, set_paintable(value) {this.value = value;}},
    _thumb: {set_visible_child_name() {}}, _preview: {set_visible_child_name() {}},
});
const requested = [], cancelled = [];
const offscreen = row(500, 300), stale = row(700, 20, '/previous-folder.jpg');
const scroll = {get_height: () => 100};
const ui = {
    notebook: {get_current_page: () => 0}, window: {is_active: true},
    fileViews: {get_visible_child_name: () => 'grid'},
    gridThumbRows: new Set([row(100, 10), row(900, 50), offscreen, stale]),
    listThumbRows: new Set(), gridScroll: scroll, listScroll: scroll,
    sortedModel: {get_sorter: () => ({}), get_n_items: () => 1000, get_item: pos => ({get_string: () => `/photo-${pos}.jpg`})},
    config: {thumbnailSize: 144, folderCovers: {}}, kindOf: () => 'image',
    browserThumbnailSource: ACDC.prototype.browserThumbnailSource,
    browserThumbnailPixels: ACDC.prototype.browserThumbnailPixels,
    updateFolderCountTargets(rows) {
        countTargets = [...rows].map(row => row._position);
    },
    browserThumbRequests: new Map(),
    thumbs: {request(path, _size, callback) {requested.push(path); callback(null);},
        cancelOwners(owners) {cancelled.push(...owners);}},
};
let countTargets;
check(ui.browserThumbnailPixels() === 160, 'Normal-density thumbnail should match display size');
scroll.get_scale_factor = () => 2;
check(ui.browserThumbnailPixels() === 288, 'HiDPI thumbnail should retain full display resolution');
scroll.get_scale_factor = () => 1;
ui.gridThumbnailSize = 145;
check(ui.browserThumbnailPixels() === 160, 'Small resize should reuse the same size bucket');
ui.gridThumbnailSize = 0;
ACDC.prototype.updateBrowserThumbnails.call(ui);
check(requested.length === 14, `Expected 2 visible + 12 neighbors, got ${requested.length}`);
check(countTargets.join(',') === '100,900', 'Folder counts included neighbors or stale rows');
check(!requested.includes('/photo-500.jpg') && !requested.includes('/previous-folder.jpg'), 'Offscreen or stale row requested');
check(offscreen._picture.value === null && stale._picture.value === null, 'Offscreen texture retained');
ACDC.prototype.updateBrowserThumbnails.call(ui);
check(requested.length === 14, 'Unchanged viewport duplicated requests');
ui.window.is_active = false;
const hiddenListRow = row(200, 0);
ui.listThumbRows.add(hiddenListRow);
ACDC.prototype.updateBrowserThumbnails.call(ui);
check(countTargets.length === 0, 'Inactive browser kept counting files');
check(requested.length === 14 && ui.browserThumbRequests.size === 0 && cancelled.length === 14,
    'Inactive browser continued thumbnail work');
check([...ui.gridThumbRows].filter(item => item._position === 100 || item._position === 900)
    .every(item => item._picture.value !== null), 'Visible thumbnails disappeared while inactive');
check(hiddenListRow._picture.value === null, 'Hidden view retained a texture');
ui.window.is_active = true;
ACDC.prototype.updateBrowserThumbnails.call(ui);
check(requested.length === 28, 'Thumbnail work did not resume after focus returned');
ui.window.is_active = false;
ui.notebook.get_current_page = () => 1;
ACDC.prototype.updateBrowserThumbnails.call(ui);
check([...ui.gridThumbRows].every(item => item._picture.value === null), 'Inactive browser tab retained textures');
print('Thumbnail viewport OK: visible thumbnails survive focus loss; background work pauses and resumes');
'''
with tempfile.TemporaryDirectory(prefix='acdc-thumbnail-window-') as temporary:
    work = Path(temporary)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + case)
    result = subprocess.run(['gjs', '-m', 'review.js'], cwd=work, capture_output=True, text=True, timeout=20)
    assert result.returncode == 0, result.stdout + result.stderr
    print(result.stdout.strip())
