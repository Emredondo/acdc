"""Exercise favorite markers on real thumbnail and list widgets with a disposable profile."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from PIL import Image

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-favorite-badge-') as directory:
    work = Path(directory)
    for pattern in ('*.js', '*.py'):
        for path in source.glob(pattern):
            shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    media = work / 'media'
    (media / 'Con foto').mkdir(parents=True)
    (media / 'Vacia').mkdir()
    Image.new('RGB', (300, 200), '#4887ac').save(media / 'Con foto' / 'imagen.jpg')
    Image.new('RGB', (300, 200), '#826544').save(media / 'foto.jpg')
    prefix = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(prefix + (source / 'tests/folder-favorite-badge-case.js').read_text())
    environment = dict(os.environ, XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
                       GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf')
    bundled = source / 'runtime/libvips/root/usr'
    if (bundled / 'bin/vips').exists():
        environment['ACDC_VIPS_BINARY'] = str(bundled / 'bin/vips')
        environment['ACDC_VIPS_LIBRARY_PATH'] = str(next((bundled / 'lib').glob('*/libvips.so.42')).parent)
    process = subprocess.Popen(['dbus-run-session', '--', 'gjs', '-m', 'review.js'], cwd=work,
                               env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               text=True, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=35)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM)
        process.communicate()
        raise
    assert process.returncode == 0 and 'Favorite folder badges OK' in output, output + errors
    assert 'sweeping phase of GC' not in errors, errors
    print(output.strip())
