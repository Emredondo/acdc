import GdkPixbuf from 'gi://GdkPixbuf';
import System from 'system';

// Read image dimensions outside the GTK process. The caller sends one small
// batch per directory chunk so a broken decoder cannot stall the browser.
try {
    const paths = JSON.parse(ARGV[0] || '[]');
    const result = [];
    for (const path of paths) {
        try {
            const [, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
            if (!width || !height) continue;
            const sample = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 64, 64, true);
            // A reduced sample can round a nearly square photo to 64 × 64.
            // Use the embedded orientation to interpret the original dimensions.
            const orientation = Number(sample.get_option('orientation'));
            const swapped = [5, 6, 7, 8].includes(orientation);
            const displayWidth = swapped ? height : width;
            const displayHeight = swapped ? width : height;
            result.push({path, width: displayWidth, height: displayHeight,
                orientation: displayWidth === displayHeight ? 'square' :
                    displayWidth > displayHeight ? 'landscape' : 'portrait'});
        } catch (_) {}
    }
    print(JSON.stringify(result));
} catch (error) {
    printerr(String(error));
    System.exit(1);
}
