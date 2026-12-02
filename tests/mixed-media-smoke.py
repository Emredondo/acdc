"""Exercise mixed media navigation in a disposable desktop profile."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-media-navigation-') as directory:
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    for path in source.glob('*.py'):
        shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    media = work / 'media'
    media.mkdir()
    from PIL import Image
    for name in ['01.png', '03.png']:
        Image.new('RGB', (80, 60), 'green').save(media / name)
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x90:r=10',
                    '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(media / '02.mp4')], check=True)
    shutil.copy2(media / '02.mp4', media / '04.mp4')
    (media / 'Carpeta').mkdir()
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + (source / 'tests/mixed-media-case.js').read_text())
    environment = os.environ.copy()
    environment.update(XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
                       GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf')
    process = subprocess.Popen(['dbus-run-session', '--', 'gjs', '-m', 'review.js'],
                               cwd=work, env=environment, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=45)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM)
        process.communicate()
        raise
    assert process.returncode == 0 and 'Mixed media navigation OK' in output, output + errors
    print(output.strip())
