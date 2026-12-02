"""Exercise quick subfolder filtering in a disposable desktop profile."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-quick-folder-') as directory:
    work = Path(directory)
    for path in source.glob('*.js'):
        shutil.copy2(path, work / path.name)
    shutil.copy2(source / 'style.css', work / 'style.css')
    shutil.copytree(source / 'assets', work / 'assets')
    for name in ['Fotos', 'Viajes'] + ['Carpeta %03d' % i for i in range(300)]:
        (work / 'muestra' / name).mkdir(parents=True)
    for name in ['VÍAJES', 'Viajes 2025', 'Fotos/Solo adentro']:
        (work / 'muestra' / name).mkdir(parents=True)
    import base64
    (work / 'muestra' / 'viajes.png').write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jO1sAAAAASUVORK5CYII='))
    application = (source / 'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    (work / 'review.js').write_text(application + (source / 'tests/quick-folder-case.js').read_text())
    environment = os.environ.copy()
    environment.update(XDG_CONFIG_HOME=str(work / 'config'), XDG_STATE_HOME=str(work / 'state'),
                       GSK_RENDERER='cairo', GDK_DISABLE='gl,vulkan,dmabuf')
    process = subprocess.Popen(['dbus-run-session', '--', 'gjs', '-m', 'review.js'],
                               cwd=work, env=environment, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=30)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM)
        process.communicate()
        raise
    assert process.returncode == 0 and 'Quick folder filter OK' in output, output + errors
    print(output.strip())
