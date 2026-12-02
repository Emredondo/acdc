import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import System from 'system';

// Folder discovery and decoding stay outside the GTK process, with its timeout.
const [input, output, sizeText, format = 'png', kind = 'image', transform = ''] = ARGV;
const IMAGE = /\.(jpe?g|jfif|png|apng|gif|webp|bmp|tiff?|ico|avif|heic|heif|svg|jxl|ppm|pgm|pbm|xbm|xpm)$/i;
const size = Math.max(48, Math.min(8192, Number(sizeText) || 160));

function render(path) {
    const [, sourceWidth, sourceHeight] = GdkPixbuf.Pixbuf.get_file_info(path);
    if (!sourceWidth || !sourceHeight) throw new Error('Formato de imagen no reconocido');
    // Never enlarge small originals: doing so made a 960 px source turn into a slow 1600 px PNG.
    const target = Math.min(size, Math.max(sourceWidth, sourceHeight));
    const source = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, target, target, true);
    let transformed = source.apply_embedded_orientation();
    for (const operation of transform.split(',').filter(Boolean)) {
        if (operation === 'r90') transformed = transformed.rotate_simple(GdkPixbuf.PixbufRotation.CLOCKWISE);
        if (operation === 'r180') transformed = transformed.rotate_simple(GdkPixbuf.PixbufRotation.UPSIDEDOWN);
        if (operation === 'r270') transformed = transformed.rotate_simple(GdkPixbuf.PixbufRotation.COUNTERCLOCKWISE);
        if (operation === 'fh') transformed = transformed.flip(true);
        if (operation === 'fv') transformed = transformed.flip(false);
    }
    const ratio = Math.min(1, size / Math.max(transformed.width, transformed.height));
    const width = Math.max(1, Math.round(transformed.width * ratio));
    const height = Math.max(1, Math.round(transformed.height * ratio));
    if (width === transformed.width && height === transformed.height) return transformed;
    return transformed.scale_simple(width, height, GdkPixbuf.InterpType.HYPER);
}

function folderPreview(path) {
    let enumerator;
    try {
        enumerator = Gio.File.new_for_path(path).enumerate_children(
            'standard::name,standard::type,standard::fast-content-type', Gio.FileQueryInfoFlags.NONE, null);
    } catch (_) { return null; } // Unreadable folders retain their normal icon.
    try {
        let info, failed = 0;
        while ((info = enumerator.next_file(null))) {
            if (info.get_file_type() !== Gio.FileType.REGULAR) continue;
            const name = info.get_name();
            if (!IMAGE.test(name) && !info.get_attribute_string('standard::fast-content-type')?.startsWith('image/')) continue;
            try { return render(GLib.build_filenamev([path, name])); }
            catch (_) { if (++failed >= 8) break; } // Skip damaged/unsupported candidates, with bounded work.
        }
        return null;
    } finally { enumerator.close(null); }
}

try {
    if (kind !== 'image' && kind !== 'folder') throw new Error('Tipo de miniatura no admitido');
    const scaled = kind === 'folder' ? folderPreview(input) : render(input);
    if (!scaled) System.exit(0); // A folder without a readable image is a normal result.
    if (output === '-') {
        const stream = new GioUnix.OutputStream({fd: 1, close_fd: false});
        scaled.save_to_streamv(stream, 'png', ['compression'], ['1'], null);
        stream.flush(null);
    } else if (format === 'jpeg' && !scaled.get_has_alpha())
        scaled.savev(output, 'jpeg', ['quality'], ['92']);
    else
        scaled.savev(output, 'png', [], []);
} catch (e) {
    printerr(String(e));
    System.exit(1);
}
