#!/usr/bin/python3
"""Build a clean local Debian package from an explicit list of application files."""
import argparse
import gzip
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile

SOURCE = Path(__file__).resolve().parents[1]
APP_FILES = (
    'main.js', 'state.js', 'browser-sort.js', 'subtitles.js', 'video-backend.js',
    'mpv-embedded.js', 'mpv-embed-helper.py', 'diagnostic_runner.py', 'vips-folder-worker.py', 'logger.js', 'thumbs.js',
    'thumb-worker.js', 'image-info-worker.js', 'favorites.js', 'style.css', 'run.sh',
)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output-dir', type=Path, default=SOURCE / 'dist')
args = parser.parse_args()
output_dir = args.output_dir.resolve()
output_dir.mkdir(parents=True, exist_ok=True)
output = output_dir / 'acdc_0.1.0-38_all.deb'

with tempfile.TemporaryDirectory(prefix='acdc-deb-') as temporary:
    root = Path(temporary) / 'package'
    app = root / 'usr/share/acdc'
    app.mkdir(parents=True)
    for filename in APP_FILES:
        target = app / filename
        shutil.copyfile(SOURCE / filename, target)
        target.chmod(0o755 if filename == 'run.sh' else 0o644)
    for relative in ['assets/acdc-camera.png', 'assets/folders/folder-yellow.svg',
                     'assets/folders/folder-blue.svg', 'assets/folders/folder-mint.svg']:
        target = app / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(SOURCE / relative, target)
        target.chmod(0o644)

    for source in sorted((SOURCE / 'assets/icons').glob('*.svg')):
        target = app / 'assets/icons' / source.name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o644)

    shutil.copytree(SOURCE / 'assets/terminal-icons', app / 'assets/terminal-icons')

    binary = root / 'usr/bin/acdc'
    binary.parent.mkdir(parents=True)
    binary.write_text('#!/bin/sh\nexec /usr/share/acdc/run.sh "$@"\n')
    binary.chmod(0o755)
    desktop = root / 'usr/share/applications/org.acdc.Viewer.desktop'
    desktop.parent.mkdir(parents=True)
    desktop.write_text('''[Desktop Entry]
Type=Application
Name=ACDC
Comment=Navegador de imágenes, videos y carpetas
Exec=/usr/bin/acdc
Icon=acdc
Terminal=false
Categories=Graphics;Viewer;
StartupNotify=true
StartupWMClass=org.acdc.Viewer
''')
    desktop.chmod(0o644)
    icon = root / 'usr/share/icons/hicolor/256x256/apps/acdc.png'
    icon.parent.mkdir(parents=True)
    shutil.copyfile(SOURCE / 'assets/acdc-camera.png', icon)
    icon.chmod(0o644)
    doc = root / 'usr/share/doc/acdc'
    doc.mkdir(parents=True)
    (doc / 'README.gz').write_bytes(gzip.compress((SOURCE / 'README.md').read_bytes(), mtime=0))
    (doc / 'README.gz').chmod(0o644)

    changelog = """acdc (0.1.0-38) unstable; urgency=medium

  * Agrega cinco temas con sus propios íconos.
  * Optimiza la navegación, el visor y la carga de miniaturas.
  * Usa mpv si FFmpeg falla al generar una miniatura de video.

 -- ACDC (local package) <acdc@example.invalid>  Wed, 16 Dec 2026 12:00:00 +0000

acdc (0.1.0-37) unstable; urgency=medium

  * Reduce el trabajo de ordenación y navegación en carpetas grandes.
  * Conserva la selección al redimensionar y descarta miniaturas obsoletas.

 -- ACDC (local package) <acdc@example.invalid>  Fri, 11 Dec 2026 12:00:00 +0000

acdc (0.1.0-36) unstable; urgency=medium

  * Muestra la estrella de Favoritos arriba a la derecha de cada miniatura.
  * Mantiene el contador de archivos visible abajo a la derecha.

 -- ACDC (local package) <acdc@example.invalid>  Sat, 05 Dec 2026 12:00:00 +0000
"""
    (doc / 'changelog.Debian.gz').write_bytes(gzip.compress(changelog.encode(), mtime=0))
    (doc / 'copyright').write_text(
        'ACDC se distribuye bajo la licencia MIT.\n\n' +
        (SOURCE / 'LICENSE').read_text(encoding='utf-8'),
        encoding='utf-8')
    man = root / 'usr/share/man/man1/acdc.1.gz'
    man.parent.mkdir(parents=True)
    manual = r""".TH ACDC 1 "October 2026" "ACDC 0.1.0"
.SH NAME
acdc \- desktop image and video browser
.SH SYNOPSIS
.B acdc
.SH DESCRIPTION
ACDC browses folders, displays images and plays videos with mpv.
A fresh user profile starts with the desktop system theme.
Preferences are available from the Options button in the application.
.SH FILES
Preferences are stored in $XDG_CONFIG_HOME/acdc/config.json.
Logs are stored in $XDG_STATE_HOME/acdc/.
.SH SEE ALSO
.BR mpv (1),
.BR ffmpeg (1)
"""
    man.write_bytes(gzip.compress(manual.encode(), mtime=0))
    for path in doc.iterdir():
        path.chmod(0o644)
    man.chmod(0o644)

    files = sorted(path for path in root.rglob('*') if path.is_file())
    installed_size = (sum(path.stat().st_size for path in files) + 1023) // 1024
    control = root / 'DEBIAN'
    control.mkdir()
    (control / 'control').write_text(f'''Package: acdc
Version: 0.1.0-38
Section: graphics
Priority: optional
Architecture: all
Maintainer: ACDC (local package) <acdc@example.invalid>
Installed-Size: {installed_size}
Depends: gjs (>= 1.74), gir1.2-gtk-4.0 (>= 4.12), gir1.2-gdkpixbuf-2.0, gir1.2-graphene-1.0, python3, python3-xlib, mpv, ffmpeg, libvips-tools
Description: Navegador de imágenes, videos y carpetas para el escritorio
 Visor de imágenes con pestañas, miniaturas y gestión de archivos.
 Reproducción integrada de video con mpv y soporte de subtítulos.
 Usa el tema del sistema al iniciar sin preferencias previas.
''')
    (control / 'md5sums').write_text(''.join(
        f'{hashlib.md5(path.read_bytes()).hexdigest()}  {path.relative_to(root)}\n'
        for path in files))
    for path in control.iterdir():
        path.chmod(0o644)
    root.chmod(0o755)
    for path in root.rglob('*'):
        if path.is_dir():
            path.chmod(0o755)
    # No user settings, home directories, caches, logs, tests or build artefacts.
    assert not (root / 'etc').exists() and not (root / 'home').exists()
    assert not list(root.rglob('config.json'))
    if shutil.which('desktop-file-validate'):
        subprocess.run(['desktop-file-validate', str(desktop)], check=True)
    subprocess.run(['dpkg-deb', '--root-owner-group', '-Zxz', '--build', str(root), str(output)], check=True)
print(output)
