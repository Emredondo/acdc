"""Measure in-memory browser filtering without touching personal files."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

source = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
case = r'''
const paths = Array.from({length: 50000}, (_, i) => '/sample/photo-' + i + '.jpg');
const criteria = {quickFolder: '', name: '', kind: 0, extensions: [], minSize: 0, maxSize: 0,
    days: 0, minWidth: 0, minHeight: 0, orientation: 0};
const ui = {
    entries: paths, kinds: new Map(paths.map(path => [path, 'image'])), fileMetadata: new Map(),
    config: {mediaFilter: 'all'}, searchCriteria: () => criteria,
    kindOf: ACDC.prototype.kindOf, matchesSearch: ACDC.prototype.matchesSearch,
    matchesMediaFilter: ACDC.prototype.matchesMediaFilter, hasAdvancedSearchCriteria: ACDC.prototype.hasAdvancedSearchCriteria,
    addVisibleFileSizes() {}, sortedModel: {get_sorter: () => null}, publishSortedPaths() {}, gridModel: {get_n_items: () => 0, splice() {}},
    updateGridStatus() {}, refreshMediaNavigationFromBrowser() {}, scheduleBrowserThumbnails() {},
};
const times = [];
for (let i = 0; i < 7; i++) {
    const start = GLib.get_monotonic_time();
    ACDC.prototype.refreshGrid.call(ui);
    if (ui.visible.length !== paths.length) throw Error('Incorrect listing');
    if (i >= 2) times.push((GLib.get_monotonic_time() - start) / 1000);
}
times.sort((a, b) => a - b);
print(JSON.stringify({entries: paths.length, medianMs: times[2], runsMs: times}));
'''
with tempfile.TemporaryDirectory(prefix='acdc-filter-benchmark-') as directory:
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + case)
    result = subprocess.run(['gjs', '-m', 'review.js'], cwd=work, capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
    print(result.stdout.strip())
