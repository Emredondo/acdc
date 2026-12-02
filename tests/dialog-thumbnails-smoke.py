"""Check thumbnails behind real dialogs with an isolated profile and sample images."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from PIL import Image

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-dialog-thumbnails-') as directory:
    work = Path(directory)
    for pattern in ('*.js', '*.py'):
        for path in source.glob(pattern):
            shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    (work / 'media').mkdir()
    for index in range(4):
        Image.new('RGB', (400, 300), (index * 50, 120, 160)).save(work / 'media' / f'{index}.jpg')
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + (source / 'tests/dialog-thumbnails-case.js').read_text())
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
    assert process.returncode == 0 and 'Options and favorite dialogs preserve thumbnails' in output, output + errors
    print(output.strip())
