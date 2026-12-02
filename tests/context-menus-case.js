const app = new Gtk.Application({application_id: 'org.acdc.ContextMenusTest', flags: Gio.ApplicationFlags.NON_UNIQUE});
const delay = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const check = (condition, message) => { if (!condition) throw Error(message); };
const waitFor = async condition => {
    for (let i = 0; i < 120; i++) {
        if (condition()) return;
        await delay(50);
    }
    throw Error('Timed out waiting for context menu action');
};
function findAction(model, label) {
    for (let i = 0; i < model.get_n_items(); i++) {
        if (model.get_item_attribute_value(i, 'label', null)?.get_string()[0] === label)
            return model.get_item_attribute_value(i, 'action', null)?.get_string()[0];
        for (const link of ['section', 'submenu']) {
            const child = model.get_item_link(i, link);
            const found = child && findAction(child, label);
            if (found) return found;
        }
    }
    return null;
}

app.connect('activate', () => {
    const run = async () => {
        const base = GLib.get_current_dir() + '/media';
        const photo = base + '/foto ñ #.png', folder = base + '/carpeta', video = base + '/video.mp4';
        const destination = base + '/destino';
        const config = readConfig();
        Object.assign(config, {lastFolder: base, rememberLastFolder: true, restoreTabs: false, openTabs: [],
            maximized: false, mediaFilter: 'everything'});
        writeConfig(config);
        const xclip = GLib.getenv('ACDC_TEST_XCLIP');
        // Use the real selection only when the test runner has started an isolated X server.
        if (!xclip) {
            const localClipboard = new Gdk.Clipboard({display: Gdk.Display.get_default()});
            Gtk.ApplicationWindow.prototype.get_clipboard = () => localClipboard;
        }
        const ui = new ACDC(app);
        const clipboard = ui.clipboard;
        const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);
        const activate = async (label, show) => {
            await waitFor(() => ui.window.get_mapped() && !ui.contextPopover?.get_mapped() &&
                !app.get_windows().some(window => window !== ui.window && window.get_modal() && window.get_mapped()));
            await delay(120);
            show();
            const popover = ui.contextPopover;
            check(popover instanceof Gtk.PopoverMenu, 'Menu did not open: ' + label);
            const action = findAction(popover.get_menu_model(), label);
            check(action && popover.activate_action(action, null), 'Cannot activate: ' + label);
        };
        const select = path => {
            const count = ui.sortedModel.get_n_items();
            for (let i = 0; i < count; i++)
                if (ui.sortedModel.get_item(i).get_string() === path) return i;
            throw Error('Path not in browser: ' + path);
        };
        const copyText = () => new Promise((resolve, reject) => clipboard.read_text_async(null, (source, result) => {
            try { resolve(source.read_text_finish(result)); } catch (error) { reject(error); }
        }));
        const copyTexture = () => new Promise((resolve, reject) => clipboard.read_texture_async(null, (source, result) => {
            try { resolve(source.read_texture_finish(result)); } catch (error) { reject(error); }
        }));
        const readRemote = mime => new Promise((resolve, reject) => {
            const reader = Gio.Subprocess.new([xclip, '-selection', 'clipboard', '-out', '-target', mime],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            reader.communicate_async(null, null, (source, result) => {
                try {
                    const [, bytes, errors] = source.communicate_finish(result);
                    check(source.get_successful(), new TextDecoder().decode(errors.get_data()));
                    resolve(bytes);
                } catch (error) { reject(error); }
            });
        });
        const fromBrowser = path => () => ui.showBrowserContextMenu(ui.pathEntry, select(path), 20, 20);
        const filesMenu = (...paths) => () => ui.showFileContextMenu(ui.pathEntry, 20, 20, paths);
        const backgroundMenu = () => ui.showFileContextMenu(ui.pathEntry, 25, 20, [ui.folder], null, null, true);

        await waitFor(() => ui.window.get_mapped() && !ui.scanLoading);
        const alias = Gio.File.new_for_path(base + '/Alias a carpeta');
        alias.make_symbolic_link(folder, null);
        Gio.File.new_for_path(folder + '/enlace').make_symbolic_link('../destino', null);
        ui.transferPaths([folder], alias, 'copy');
        await waitFor(() => !ui.fileOperation && !ui.scanLoading);
        check(!exists(folder + '/carpeta') && ui.operationStatus.get_label().includes('dentro de sí misma'),
            'A linked destination allowed recursive copying into the source');
        await activate('Copiar ruta', fromBrowser(photo));
        check(await copyText() === photo, 'Copied path did not reach the clipboard');
        for (const [name, width, height] of [['prueba.jpg', 48, 32], ['prueba.webp', 32, 48]]) {
            const file = base + '/' + name;
            const revision = ui.clipboardRevision;
            await activate('Copiar', fromBrowser(file));
            await waitFor(() => ui.clipboardRevision !== revision && clipboard.get_formats().contain_mime_type('image/png'));
            const texture = xclip ? Gdk.Texture.new_from_bytes(await readRemote('image/png')) : await copyTexture();
            check(texture && texture.get_width() === width && texture.get_height() === height,
                'Copied image is missing or has the wrong size: ' + name);
            if (xclip) {
                const files = new TextDecoder().decode((await readRemote(COPIED_FILES)).get_data());
                check(files === 'copy\n' + Gio.File.new_for_path(file).get_uri(), 'Copied photo file is missing');
            }
        }
        await activate('Copiar', filesMenu(photo, folder));
        check(clipboard.get_formats().contain_mime_type(COPIED_FILES) &&
            clipboard.get_formats().contain_mime_type(FILE_URIS), 'Desktop file formats missing');
        await activate('Pegar aquí', filesMenu(destination));
        await waitFor(() => exists(destination + '/foto ñ #.png') && exists(destination + '/carpeta/contenido.txt') && !ui.fileOperation);
        check(exists(photo) && exists(folder), 'Copy removed the originals');
        check(GLib.file_read_link(destination + '/carpeta/enlace') === '../destino',
            'Copy followed a link inside a selected directory');
        check(new TextDecoder().decode(GLib.file_get_contents(destination + '/carpeta/contenido.txt')[1]) === 'prueba',
            'Copied folder contents changed');

        ui.setBrowserView('list');
        await waitFor(() => !ui.scanLoading);
        await activate('Cortar', fromBrowser(video));
        ui.openFolder(destination);
        await waitFor(() => !ui.scanLoading);
        await activate('Pegar aquí', backgroundMenu);
        await waitFor(() => exists(destination + '/video.mp4') && !ui.fileOperation);
        check(!exists(video) && !ui.canPasteFiles(), 'Cut did not move the file or clear the clipboard');

        const externalUri = Gio.File.new_for_path(base + '/externo.txt').get_uri();
        clipboard.set_content(Gdk.ContentProvider.new_for_bytes(FILE_URIS,
            new GLib.Bytes(new TextEncoder().encode('# files\r\n' + externalUri + '\r\n'))));
        await activate('Pegar aquí', backgroundMenu);
        await waitFor(() => exists(destination + '/externo.txt') && !ui.fileOperation && !ui.scanLoading);
        await activate('Renombrar…', fromBrowser(destination + '/externo.txt'));
        const rename = app.get_windows().find(window => window.get_title() === 'Renombrar');
        check(rename, 'Rename dialog not opened');
        const renameEntry = rename.get_content_area().get_last_child();
        renameEntry.set_text('renombrado.txt');
        rename.response(Gtk.ResponseType.ACCEPT);
        await waitFor(() => ui.visible.includes(destination + '/renombrado.txt') && !ui.scanLoading);
        await activate('Crear carpeta…', backgroundMenu);
        const mkdir = app.get_windows().find(window => window.get_title() === 'Crear carpeta');
        check(mkdir, 'Create folder dialog not opened');
        mkdir.get_content_area().get_last_child().set_text('nueva');
        mkdir.response(Gtk.ResponseType.ACCEPT);
        await waitFor(() => ui.visible.includes(destination + '/nueva') && !ui.scanLoading);
        await activate('Propiedades', fromBrowser(destination + '/renombrado.txt'));
        const properties = app.get_windows().find(window => window.get_title() === 'Información de ACDC');
        check(properties?.get_content_area().get_last_child().get_first_child().get_label() === 'renombrado.txt',
            'Properties dialog did not show the selected file');
        properties.response(Gtk.ResponseType.ACCEPT);
        await activate('Abrir con…', fromBrowser(destination + '/renombrado.txt'));
        const chooser = app.get_windows().find(window => window instanceof Gtk.AppChooserDialog);
        check(chooser, 'Application chooser did not open');
        chooser.response(Gtk.ResponseType.CANCEL);
        await activate('Enviar a la papelera…', fromBrowser(destination + '/renombrado.txt'));
        const trashDialog = Gtk.Window.list_toplevels().find(window =>
            window instanceof Gtk.MessageDialog && window.get_transient_for() === ui.window);
        check(trashDialog, 'Trash confirmation did not open');
        trashDialog.close();
        check(exists(destination + '/renombrado.txt'), 'Closing the confirmation trashed the file');

        await activate('Abrir', fromBrowser(destination + '/foto ñ #.png'));
        const viewer = ui.currentViewer();
        check(viewer, 'Photo viewer did not open');
        await waitFor(() => viewer.scroll.get_mapped());
        const viewerMenu = () => ui.showFileContextMenu(viewer.scroll, 30, 30, [viewer.path], viewer);
        await activate('Copiar imagen', viewerMenu);
        await waitFor(() => clipboard.get_formats().contain_mime_type('image/png'));
        if (xclip) {
            const copied = Gdk.Texture.new_from_bytes(await readRemote('image/png'));
            check(copied.get_width() === 36 && copied.get_height() === 24, 'Viewer did not provide an image to the desktop');
        }
        check(!ui.canPasteFiles(), 'Image clipboard retained stale file contents');
        await activate('Tamaño real (100 %)', viewerMenu);
        check(viewer.zoom === 1, 'Image zoom menu did not apply');
        await activate('Mostrar en carpeta', viewerMenu);
        await waitFor(() => !ui.scanLoading && ui.notebook.get_current_page() === 0);
        check(ui.selectedPaths()[0] === destination + '/foto ñ #.png', 'Reveal did not select the file');

        const schedule = ui.scheduleVideoLoad;
        let videoStarts = 0;
        ui.scheduleVideoLoad = () => { videoStarts++; };
        await activate('Abrir', fromBrowser(destination + '/video.mp4'));
        const player = ui.currentVideo();
        check(player, 'Video viewer did not open');
        const videoMenu = () => ui.showFileContextMenu(player.page, 30, 30, [player.path], null, player);
        await activate('Detener', videoMenu);
        check(!player.wantsPlay && player.position === 0, 'Stop did not reset playback while loading');
        const beforeRestart = videoStarts;
        await activate('Reproducir desde el principio', videoMenu);
        check(player.wantsPlay && videoStarts > beforeRestart, 'Restart did not request playback');
        await activate('Amplificado (150 %)', videoMenu);
        check(ui.config.videoVolume === 1.5, 'Video submenu did not change volume');
        ui.scheduleVideoLoad = schedule;
        ui.window.close();
        print('Context menus OK');
    };
    run().catch(error => {
        printerr(String(error));
        printerr(error.stack);
        app.quit();
    });
});
app.run([]);
