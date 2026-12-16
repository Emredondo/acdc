#!/bin/sh
set -eu

src_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix=${ACDC_INSTALL_PREFIX:-"$HOME/.local"}
app_dir="$prefix/share/acdc"
bin_dir="$prefix/bin"
desktop_dir="$prefix/share/applications"

if ! command -v gjs >/dev/null 2>&1 || ! gjs -c "imports.gi.versions.Gtk='4.0'; const Gtk=imports.gi.Gtk; const Pixbuf=imports.gi.GdkPixbuf;" >/dev/null 2>&1; then
    printf '%s\n' 'Faltan dependencias. En Debian 13 instalá:' >&2
    printf '%s\n' 'sudo apt install gjs gir1.2-gtk-4.0 gir1.2-gdkpixbuf-2.0' >&2
    exit 1
fi
if ! command -v mpv >/dev/null 2>&1 || ! python3 -c 'import Xlib' >/dev/null 2>&1; then
    printf '%s\n' 'Para reproducir videos dentro de ACDC instalá: sudo apt install mpv python3-xlib' >&2
    exit 1
fi

mkdir -p "$app_dir" "$app_dir/assets" "$bin_dir" "$desktop_dir"
for file in main.js state.js browser-sort.js subtitles.js video-backend.js mpv-embedded.js logger.js thumbs.js thumb-worker.js image-info-worker.js favorites.js style.css; do
    install -m 644 "$src_dir/$file" "$app_dir/$file"
done
install -m 644 "$src_dir/diagnostic_runner.py" "$app_dir/diagnostic_runner.py"
install -m 644 "$src_dir/mpv-embed-helper.py" "$app_dir/mpv-embed-helper.py"
install -m 644 "$src_dir/vips-folder-worker.py" "$app_dir/vips-folder-worker.py"
if [ -d "$src_dir/runtime/libvips/root" ]; then
    mkdir -p "$app_dir/runtime/libvips"
    cp -a "$src_dir/runtime/libvips/root" "$app_dir/runtime/libvips/"
    install -m 644 "$src_dir/runtime/libvips/packages.json" "$app_dir/runtime/libvips/packages.json"
fi
install -m 755 "$src_dir/run.sh" "$app_dir/run.sh"
install -m 644 "$src_dir/assets/acdc-camera.png" "$app_dir/assets/acdc-camera.png"
mkdir -p "$app_dir/assets/folders"
for folder_asset in "$src_dir"/assets/folders/*.svg; do
    install -m 644 "$folder_asset" "$app_dir/assets/folders/"
done
mkdir -p "$app_dir/assets/icons"
for icon_asset in "$src_dir"/assets/icons/*.svg; do
    install -m 644 "$icon_asset" "$app_dir/assets/icons/"
done
cp -a "$src_dir/assets/terminal-icons" "$app_dir/assets/"
mkdir -p "$prefix/share/icons/hicolor/256x256/apps"
install -m 644 "$src_dir/assets/acdc-camera.png" "$prefix/share/icons/hicolor/256x256/apps/acdc.png"

cat > "$bin_dir/acdc" <<EOF
#!/bin/sh
exec "$app_dir/run.sh" "\$@"
EOF
chmod 755 "$bin_dir/acdc"

cat > "$desktop_dir/org.acdc.Viewer.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=ACDC
Comment=Navegador visual de archivos e imágenes
Exec="$bin_dir/acdc"
Icon=acdc
Terminal=false
Categories=Graphics;Viewer;
StartupNotify=true
StartupWMClass=org.acdc.Viewer
EOF
chmod 644 "$desktop_dir/org.acdc.Viewer.desktop"
rm -f "$desktop_dir/acdc.desktop"

printf 'ACDC instalado en %s\n' "$app_dir"
printf 'Lanzador de menú: %s\n' "$desktop_dir/org.acdc.Viewer.desktop"
printf 'Comando: %s\n' "$bin_dir/acdc"
