"""Verify that media tabs retain known file types after the browser changes folders."""
from pathlib import Path
import shutil
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
case = r'''
const many = Array.from({length: 20000}, (_, i) => '/test/' + i + '.jpg');
const reversed = many.slice().reverse();
for (const i of [0, 1041, 19999]) {
    if (mediaPosition(many, many[i]) !== i || mediaPosition(reversed, many[i]) !== many.length - i - 1)
        throw Error('Incorrect position after changing sort');
}
if (mediaPosition(many, '/missing.jpg') !== -1) throw Error('Unknown path received an index');
const photo = '/unavailable/uno.jpg', video = '/unavailable/dos.mp4', nextPhoto = '/unavailable/tres.jpg';
const kinds = new Map([[photo, 'image'], [video, 'video'], [nextPhoto, 'image']]);
const items = [photo, video, nextPhoto];
const ui = {
    sortedModel: {get_sorter: () => null, get_n_items: () => items.length, get_item: i => ({get_string: () => items[i]})},
    visible: items, kinds, fileMetadata: new Map(), folder: '/unavailable', scanLoading: false, recursiveSearchActive: false,
    kindOf: path => { if (ui.kinds === kinds) return kinds.get(path); throw Error('Unexpected disk lookup: ' + path); },
};
const navigation = ACDC.prototype.browserMediaNavigation.call(ui);
if (navigation.kinds !== kinds || navigation.paths.length !== 3) throw Error('Browser kinds were not captured');
if (ACDC.prototype.browserMediaNavigation.call(ui) !== navigation) throw Error('Repeated directory traversal');
ui.kinds = new Map(); // The user navigated to another folder.
const requested = [];
ui.thumbs = {cached: () => null, request: path => requested.push(path)};
const state = {path: photo, page: {}, viewerPaths: items, mediaNavigation: navigation};
ACDC.prototype.preloadViewerNeighbors.call(ui, state);
if (requested.length !== 1 || requested[0] !== nextPhoto) throw Error('Wrong image neighbor preloaded');
ui.log = {event() {}};
ui.viewerTabs = new Map([[state.page, state]]); ui.videoTabs = new Map();
ui.notebook = {page_num: () => 1, reorder_child() {}, set_current_page() {}};
ui.closeViewer = () => ui.viewerTabs.clear();
ui.openVideo = (path, sequence) => ({path, page: {}, sequence});
const result = ACDC.prototype.showMediaPath.call(ui, state, video);
if (result.path !== video || result.sequence !== navigation) throw Error('Mixed media navigation changed');
print('Media navigation retains file types after changing folder');
'''
with tempfile.TemporaryDirectory(prefix='acdc-media-types-') as directory:
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + case)
    result = subprocess.run(['gjs', '-m', 'review.js'], cwd=work, capture_output=True, text=True, timeout=20)
    assert result.returncode == 0 and 'Media navigation retains file types' in result.stdout, result.stdout + result.stderr
    print(result.stdout.strip())
