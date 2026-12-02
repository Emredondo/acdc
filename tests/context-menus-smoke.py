"""Exercise context menu actions and transfers in a temporary GTK profile."""
import argparse
from contextlib import ExitStack
import os
from pathlib import Path
import select
import shutil
import signal
import subprocess
import tempfile

from PIL import Image

parser = argparse.ArgumentParser()
parser.add_argument('--x11', action='store_true', help='Verify interprocess clipboard data on a private Xvfb display')
args = parser.parse_args()
source = Path(__file__).resolve().parents[1]
with ExitStack() as cleanup:
    directory = cleanup.enter_context(tempfile.TemporaryDirectory(prefix='acdc-context-menus-'))
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    media = work / 'media'
    (media / 'carpeta').mkdir(parents=True)
    (media / 'destino').mkdir()
    (media / 'carpeta' / 'contenido.txt').write_text('prueba')
    (media / 'externo.txt').write_text('externo')
    (media / 'video.mp4').touch()
    Image.new('RGB', (36, 24), 'green').save(media / 'foto ñ #.png')
    Image.new('RGB', (48, 32), 'red').save(media / 'prueba.jpg')
    Image.new('RGB', (32, 48), 'blue').save(media / 'prueba.webp')
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + (source / 'tests/context-menus-case.js').read_text())
    env = dict(os.environ, XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
               GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf')
    env.pop('ACDC_TEST_XCLIP', None)
    if args.x11:
        xvfb, xclip = shutil.which('Xvfb'), shutil.which('xclip')
        assert xvfb and xclip, 'The X11 test needs Xvfb and xclip.'
        server = cleanup.enter_context(subprocess.Popen(
            [xvfb, '-displayfd', '1', '-nolisten', 'tcp'],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True))
        cleanup.callback(server.terminate)
        assert select.select([server.stdout], [], [], 10)[0], 'Private X11 display timed out.'
        display = server.stdout.readline().strip()
        assert display.isdigit(), 'Private X11 display did not start.'
        env.update(DISPLAY=':' + display, GDK_BACKEND='x11', ACDC_TEST_XCLIP=xclip)
    process = subprocess.Popen(['dbus-run-session', '--', 'gjs', '-m', 'review.js'],
                               cwd=work, env=env,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=30)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM)
        process.communicate()
        raise
    assert process.returncode == 0 and 'Context menus OK' in output, output + errors
    print(output.strip())
