"""Select a direct child image, then replace this process with libvips.

The parent keeps one PID to cancel/time out; image bytes go to its stdout pipe.
"""
import mimetypes
import os
import re
import sys

folder, binary, size = sys.argv[1:4]
image = re.compile(r'\.(jpe?g|jfif|png|apng|gif|webp|bmp|tiff?|ico|avif|heic|heif|svg|jxl|ppm|pgm|pbm|xbm|xpm)$', re.I)
try:
    with os.scandir(folder) as entries:
        for entry in entries:
            try:
                if not entry.is_file():
                    continue
            except OSError:
                continue
            if not image.search(entry.name) and not (mimetypes.guess_type(entry.name)[0] or '').startswith('image/'):
                continue
            try:
                os.execv(binary, [binary, 'thumbnail', entry.path + '[access=sequential]',
                                 '.png[compression=1,strip]', size, '--height=' + size, '--size=down'])
            except OSError as error:
                print(error, file=sys.stderr)
                sys.exit(1)  # Ask the parent to use the classic worker.
except OSError:
    pass  # Unreadable/empty folders are a normal no-preview result.
