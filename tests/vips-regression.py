"""Exercise libvips geometry/alpha/EXIF, automatic fallback and cancellation."""
from pathlib import Path
import json
import subprocess
import tempfile
from PIL import Image

source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-vips-check-') as directory:
    root = Path(directory)
    Image.new('RGB', (80, 40), '#3689bc').save(root / 'small.png')
    Image.new('RGBA', (70, 30), (90, 170, 80, 80)).save(root / 'alpha.png')
    image = Image.new('RGB', (90, 60), 'red')
    exif = Image.Exif(); exif[274] = 6
    image.save(root / 'rotated.jpg', exif=exif)
    narrow = root / 'nearly-square.jpg'
    Image.new('RGB', (500, 499), 'green').save(narrow)
    sizes = subprocess.run(['gjs', '-m', 'image-info-worker.js', json.dumps([str(root / 'rotated.jpg'), str(narrow)])],
                           cwd=source, text=True, capture_output=True, check=True, timeout=10)
    actual = [(item['width'], item['height'], item['orientation']) for item in json.loads(sizes.stdout)]
    assert actual == [(60, 90, 'portrait'), (500, 499, 'landscape')], actual
    image.save(root / 'photo [01] # ñ.webp')
    Image.new('RGB', (35, 65), 'green').save(root / 'brackets]', format='PNG')
    (root / 'folder').mkdir()
    Image.new('RGB', (80, 40), 'blue').save(root / 'folder/photo.png')
    fake = root / 'fake-vips'
    fake.write_text('#!/bin/sh\nexit 9\n'); fake.chmod(0o755)
    slow = root / 'slow-vips'
    slow.write_text('#!/usr/bin/python3\nimport time\ntime.sleep(30)\n'); slow.chmod(0o755)
    result = subprocess.run(['gjs', '-m', 'tests/vips-regression-case.js', str(root)], cwd=source,
                            capture_output=True, text=True, timeout=30)
    assert result.returncode == 0 and 'libvips regression OK' in result.stdout, result.stdout + result.stderr
    with Image.open(root / 'alpha-result.png') as image:
        assert image.mode == 'RGBA' and abs(image.getpixel((20, 15))[3] - 80) <= 1
    print(result.stdout.strip())
