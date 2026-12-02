"""Compare both generators with the same synthetic corpus, without persistent images."""
import json
from pathlib import Path
import statistics
import subprocess
import tempfile
from PIL import Image

source = Path(__file__).resolve().parents[1]
results = []
with tempfile.TemporaryDirectory(prefix='acdc-vips-benchmark-') as directory:
    root = Path(directory)
    for extension in ['jpg', 'png', 'webp']:
        folder = root / extension
        folder.mkdir()
        for index in range(8):
            # Deterministic detail in a 12 MP image, not a uniform compressible field.
            gray = Image.effect_noise((4000, 3000), 50)
            image = Image.merge('RGB', (gray, gray.point(lambda p: (p + index * 7) % 256), gray))
            image.save(folder / f'{index:02d}.{extension}')
        for repeat in range(3):
            for backend in (['classic', 'libvips'] if repeat % 2 == 0 else ['libvips', 'classic']):
                result = subprocess.run(['gjs', '-m', 'tests/thumbnail-benchmark-case.js', str(folder), backend],
                                        cwd=source, capture_output=True, text=True, timeout=50)
                assert result.returncode == 0, result.stdout + result.stderr
                data = json.loads(result.stdout.strip())
                assert data['failed'] == 0 and data['temporaryFolder'] is None
                results.append(dict(data, format=extension, repeat=repeat))
    summary = {extension: {backend: round(statistics.median(r['elapsedMs'] for r in results
                    if r['format'] == extension and r['backend'] == backend), 1)
                for backend in ['classic', 'libvips']} for extension in ['jpg', 'png', 'webp']}
report = {'description': '8 images per format, 4000x3000 px, 288 px thumbnail, two background jobs, median of three passes',
          'summaryMs': summary, 'runs': results}
(source / 'artifacts/libvips-benchmark.json').write_text(json.dumps(report, indent=2))
print(json.dumps(summary, indent=2))
