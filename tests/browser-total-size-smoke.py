"""Check actual enumerated sizes across filters, navigation, cache and recursive search."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
from PIL import Image

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-browser-size-') as directory:
    work = Path(directory)
    for pattern in ['*.js', '*.py']:
        for path in source.glob(pattern):
            shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    root = work / 'media'
    (root / 'Folder').mkdir(parents=True); (root / 'Other').mkdir()
    for name, size in [('a.jpg', 1024), ('b.jpg', 2048), ('c.mp4', 4096), ('ignored.txt', 512), ('Folder/inside.jpg', 8192)]:
        (root / name).write_bytes(b'0' * size)
    for i in range(33):
        Image.new('RGB', (64, 32)).save(root / 'Folder' / f'landscape-{i:02}.png')
    Image.new('RGB', (16, 32)).save(root / 'Folder' / 'portrait.png')
    prefix = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(prefix + (source / 'tests/browser-total-size-case.js').read_text())
    env = dict(os.environ, XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
               GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf')
    process = subprocess.Popen(['dbus-run-session', '--', 'gjs', '-m', 'review.js'], cwd=work, env=env,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=30)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM); process.communicate(); raise
    assert process.returncode == 0 and 'Browser total size OK' in output, output + errors
    print(output.strip())
