"""Measure the real thumbnail grid at different sizes in a disposable profile."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
from PIL import Image, ImageDraw

project = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else project
with tempfile.TemporaryDirectory(prefix='acdc-grid-layout-') as directory:
    work = Path(directory)
    for pattern in ['*.js', '*.py']:
        for path in source.glob(pattern):
            shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    media = work / 'media'; media.mkdir()
    for index in range(48):
        width, height = [(600, 800), (800, 600), (700, 700)][index % 3]
        image = Image.new('RGB', (width, height), '#87c5dd')
        draw = ImageDraw.Draw(image)
        draw.ellipse((width * .70, height * .08, width * .88, height * .08 + width * .18), fill='#ffd68a')
        draw.polygon([(0, height), (width * .3, height * .35), (width * .8, height)], fill='#51766d')
        draw.polygon([(width * .2, height), (width * .8, height * .47), (width, height * .7), (width, height)], fill='#324f66')
        draw.text((20, height - 40), f'ACDC {index + 1:02d}', fill='white')
        image.save(media / f'Paisaje_{index + 1:02d}.jpg')
    prefix = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(prefix + (project / 'tests/grid-layout-case.js').read_text())
    (work / 'capture.py').write_text('''import sys
from Xlib import display,X
from PIL import Image
d=display.Display();w=d.create_resource_object('window',int(sys.argv[1]));g=w.get_geometry()
data=w.get_image(0,0,g.width,g.height,X.ZPixmap,0xffffffff)
Image.frombytes('RGB',(g.width,g.height),data.data,'raw','BGRX').save(sys.argv[2])
''')
    environment = dict(os.environ, XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
                       GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf',
                       ACDC_LAYOUT_OUTPUT=str(project / ('artifacts/grid-layout-' + ('before' if source != project else 'after') + '.png')))
    if source == project:
        environment['ACDC_LAYOUT_COMPACT_CHECK'] = '1'
    bundled = source / 'runtime/libvips/root/usr'
    if (bundled / 'bin/vips').exists():
        environment['ACDC_VIPS_BINARY'] = str(bundled / 'bin/vips')
        environment['ACDC_VIPS_LIBRARY_PATH'] = str(next((bundled / 'lib').glob('*/libvips.so.42')).parent)
    process = subprocess.Popen(['dbus-run-session', '--', 'gjs', '-m', 'review.js'], cwd=work,
        env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=40)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM); process.communicate(); raise
    assert process.returncode == 0 and 'GRID_LAYOUT' in output, output + errors
    assert 'sweeping phase of GC' not in errors, output + errors
    print(output.strip())
