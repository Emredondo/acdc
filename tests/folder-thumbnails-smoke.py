"""Decode folder previews in real workers using disposable images and directories."""
from pathlib import Path
from PIL import Image
import subprocess
import tempfile

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-folder-thumbs-') as temporary:
    root = Path(temporary)
    for name in ['Photos', 'Empty', 'Videos', 'Nested', 'Damaged']:
        (root / name).mkdir()
    Image.new('RGB', (80, 40), '#3676ba').save(root / 'Photos' / 'photo.png')
    (root / 'Photos' / 'readme.txt').write_text('No image')
    (root / 'Videos' / 'movie.mp4').write_bytes(b'not a real movie')
    (root / 'Nested' / 'Child').mkdir()
    Image.new('RGB', (60, 90), 'green').save(root / 'Nested' / 'Child' / 'nested.png')
    for index in range(3):
        (root / 'Damaged' / f'bad-{index}.jpg').write_text('damaged image')
    Image.new('RGB', (70, 30), 'red').save(root / 'Damaged' / 'good.png')
    result = subprocess.run(['gjs', '-m', 'tests/folder-thumbnails-case.js', str(root)],
                            cwd=source, capture_output=True, text=True, timeout=25)
    assert result.returncode == 0 and 'Folder thumbnails OK' in result.stdout, result.stdout + result.stderr
    print(result.stdout.strip())
