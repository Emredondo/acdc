"""Verify automatic/manual folder previews, both views and bounded real work."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from PIL import Image, ImageDraw

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-folder-preview-ui-') as directory:
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'vips-folder-worker.py', work / 'vips-folder-worker.py')
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    parent = work / 'muestra'
    for name in ['Automatic', 'Manual', 'Empty', 'Nested/Child', 'Videos'] + [f'ZZ-{i:03d}' for i in range(100)]:
        (parent / name).mkdir(parents=True)
    image = Image.new('RGB', (320, 200), '#83c7ed')
    draw = ImageDraw.Draw(image)
    draw.ellipse((230, 20, 280, 70), fill='#ffdc6e')
    draw.polygon([(0, 180), (90, 45), (220, 200)], fill='#467c76')
    draw.polygon([(100, 200), (230, 70), (320, 160), (320, 200)], fill='#315368')
    image.save(parent / 'Automatic' / 'landscape.png')
    for index in range(130):
        (parent / 'Automatic' / f'notes-{index}.txt').touch()
    Image.new('RGB', (80, 40), 'red').save(parent / 'Manual' / 'automatic.png')
    Image.new('RGB', (40, 80), '#bc9ceb').save(work / 'manual.png')
    image.save(parent / 'Nested' / 'Child' / 'nested.png')
    (parent / 'Videos' / 'movie.mp4').write_bytes(b'not a real movie')
    prefix = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(prefix + (source / 'tests/folder-preview-desktop-case.js').read_text())
    # Capture only this disposable test window, not the user's desktop.
    (work / 'capture.py').write_text('''import sys
from Xlib import display,X
from PIL import Image
d=display.Display();w=d.create_resource_object('window',int(sys.argv[1]));g=w.get_geometry()
data=w.get_image(0,0,g.width,g.height,X.ZPixmap,0xffffffff)
Image.frombytes('RGB',(g.width,g.height),data.data,'raw','BGRX').save(sys.argv[2])
''')
    screenshot = source / 'artifacts/folder-previews.png'
    environment = dict(os.environ, XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
                       GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf', ACDC_TEST_SCREENSHOT=str(screenshot))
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
        output, errors = process.communicate()
        raise AssertionError(output + errors) from None
    assert process.returncode == 0 and 'Folder preview desktop OK' in output, output + errors
    assert 'sweeping phase of GC' not in errors, errors
    assert screenshot.exists(), 'Preview screenshot missing'
    print(output.strip())
