import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Graphene from 'gi://Graphene';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import GdkX11 from 'gi://GdkX11?version=4.0';
import {readConfig, writeConfig, MAX_THUMBNAIL_SIZE, EXTRA_THEMES} from './state.js';
import {Logger} from './logger.js';
import {ThumbnailService} from './thumbs.js';
import {parseXnViewBookmarks, sortFavorites, mergeFavorites} from './favorites.js';
import {compareBrowserPaths} from './browser-sort.js';
import {compatibleMpvArgs} from './video-backend.js';
import {EmbeddedMpv} from './mpv-embedded.js';

const CUSTOM_ICON_THEMES = new Set(['cobol-green', 'market-panel', 'dos', 'unix', 'macintosh-1995']);
const ACTION_ICONS = new Set(['document-edit-symbolic', 'zoom-in-symbolic', 'zoom-out-symbolic', 'zoom-fit-best-symbolic', 'zoom-original-symbolic', 'object-rotate-right-symbolic', 'object-flip-horizontal-symbolic', 'dialog-information-symbolic', 'view-fullscreen-symbolic', 'view-grid-symbolic']);

const IMAGE = /\.(jpe?g|jfif|png|apng|gif|webp|bmp|tiff?|ico|avif|heic|heif|svg|jxl|ppm|pgm|pbm|xbm|xpm)$/i;
const VIDEO = /\.(mp4|mkv|webm|mov|avi|m4v)$/i;
const COPIED_FILES = 'x-special/gnome-copied-files';
const FILE_URIS = 'text/uri-list';
// A sequence is replaced, never edited, when the browser order or filters change.
const mediaIndexes = new WeakMap();
function mediaPosition(paths, path) {
    if (paths.length < 512) return paths.indexOf(path);
    let index = mediaIndexes.get(paths);
    if (!index) {
        index = new Map();
        for (let i = 0; i < paths.length; i++) index.set(paths[i], i);
        mediaIndexes.set(paths, index);
    }
    return index.get(path) ?? -1;
}

function fileDetails(info) {
    return {size: info.get_size(), modified: info.has_attribute('time::modified')
        ? info.get_attribute_uint64('time::modified') : null};
}

const FILE_COUNT_FORMAT = new Intl.NumberFormat('es-AR');
const SORT_CHOICES = [
    ['name', 'Nombre'], ['modified', 'Fecha de modificación'], ['size', 'Tamaño'],
    ['type', 'Tipo'], ['extension', 'Extensión'],
];

GLib.set_application_name('ACDC');

const FolderNode = GObject.registerClass(class FolderNode extends GObject.Object {
    constructor(path, name) {
        super();
        this.path = path;
        this.name = name;
        this.children = null;
        this.loading = false;
        this.loaded = false;
        this.onLoaded = [];
    }
});

// Real Pango text rotated for the narrow vertical navigation tabs.
const NavigationTabLabel = GObject.registerClass(class NavigationTabLabel extends Gtk.Widget {
    _init(text) {
        super._init();
        this._text = text;
        this.update_property([Gtk.AccessibleProperty.LABEL], [text]);
    }

    vfunc_measure(orientation, _forSize) {
        const [width, height] = this.create_pango_layout(this._text || '').get_pixel_size();
        const size = orientation === Gtk.Orientation.HORIZONTAL ? height : width;
        return [size, size, -1, -1];
    }

    vfunc_snapshot(snapshot) {
        const layout = this.create_pango_layout(this._text || '');
        const [width, height] = layout.get_pixel_size();
        snapshot.save();
        snapshot.translate(new Graphene.Point({x: (this.get_width() - height) / 2,
            y: (this.get_height() + width) / 2}));
        snapshot.rotate(-90);
        snapshot.append_layout(layout, this.get_style_context().get_color());
        snapshot.restore();
    }
});

function isProtectedFolder(path) {
    const canonical = GLib.canonicalize_filename(path, null);
    return canonical === '/' || canonical === GLib.get_home_dir();
}

class ACDC {
    constructor(application) {
        this.app = application;
        this.config = readConfig();
        this.favoritePaths = new Set(this.config.favorites.map(f => GLib.canonicalize_filename(f.path, null)));
        this.folderIconWidgets = new Map();
        this.folderIconFiles = new Map();
        this.listFactories = new Map();
        this.gtkSettings = Gtk.Settings.get_default();
        this.systemThemeName = this.gtkSettings.gtk_theme_name;
        this.systemIconThemeName = this.gtkSettings.gtk_icon_theme_name;
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(
            GLib.build_filenamev([GLib.get_current_dir(), 'assets', 'terminal-icons']));
        this.systemPrefersDark = this.gtkSettings.gtk_application_prefer_dark_theme;
        this.log = new Logger();
        this.log.write('INFO', `Renderizador GTK: ${GLib.getenv('GSK_RENDERER') || 'automático'}; funciones GDK desactivadas: ${GLib.getenv('GDK_DISABLE') || 'ninguna'}`);
        this.thumbs = new ThumbnailService(this.log, this.config.thumbnailBackend);
        this.folder = null;
        this.folderCache = new Map();
        this.folderCountCache = new Map();
        this.folderCountJobs = new Map();
        this.folderCountTargets = new Map();
        this.quickFolderQuery = "";
        this.pendingQuickFolderOpen = null;
        this.folderHistory = [];
        this.folderHistoryIndex = -1;
        this.entries = [];
        this.kinds = new Map();
        this.visible = [];
        this.visibleFileBytes = 0;
        this.scanSerial = 0;
        this.folderScanCancellable = null;
        this.treeCancellable = new Gio.Cancellable();
        this.recursiveSearchCancellable = null;
        this.revealSerial = 0;
        this.syncingTree = false;
        this.windowReady = false;
        this.folderCollator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
        this.viewerTabs = new Map();
        this.videoTabs = new Map();
        this.compatiblePlayer = null;
        this.compatiblePlayerOwner = null;
        this.compatiblePlayerSerial = 0;
        this.closing = false;
        this.initializing = true;
        this.build();
        this.applyTheme(this.config.theme);
        const initial = this.config.rememberLastFolder && GLib.file_test(this.config.lastFolder, GLib.FileTest.IS_DIR)
            ? this.config.lastFolder : GLib.get_home_dir();
        this.initializing = false;
        this.openFolder(initial);
        if (this.config.maximized) this.window.maximize();
        this.window.present();
        this.windowReady = true;
        this.startDiagnosticHeartbeat();
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this.closing) return GLib.SOURCE_REMOVE;
            if (this.config.restoreTabs) this.restoreSession();
            return GLib.SOURCE_REMOVE;
        });
    }

    startDiagnosticHeartbeat() {
        this.log.event('runtime-context', {gtk: `${Gtk.get_major_version()}.${Gtk.get_minor_version()}.${Gtk.get_micro_version()}`,
            glib: `${GLib.MAJOR_VERSION}.${GLib.MINOR_VERSION}.${GLib.MICRO_VERSION}`,
            display: Gdk.Display.get_default()?.get_name(), renderer: GLib.getenv('GSK_RENDERER') || 'automatic',
            sessionType: GLib.getenv('XDG_SESSION_TYPE'), logFolder: this.log.dir});
        let previous = GLib.get_monotonic_time();
        this.diagnosticHeartbeat = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
            if (this.closing) return GLib.SOURCE_REMOVE;
            const now = GLib.get_monotonic_time();
            const elapsedMs = Math.round((now - previous) / 1000);
            previous = now;
            const active = this.currentVideo() || this.currentViewer();
            const browser = {
                gridRows: this.gridThumbRows.size, listRows: this.listThumbRows.size,
                gridColumns: this.gridView.get_max_columns(),
                liveListItems: [...this.listFactories.values()].reduce((sum, factory) => sum + factory.items.size, 0),
                thumbnailRequests: this.browserThumbRequests.size, thumbnailQueue: this.thumbs.queue.length,
                thumbnailRunning: this.thumbs.running, thumbnailCacheBytes: this.thumbs.cacheBytes,
            };
            this.log.event('ui-heartbeat', {elapsedMs, folder: this.folder, activeFile: active?.path || null,
                videoPositionSeconds: this.currentVideo() ? this.currentVideo().position / 1000000 : null, scanLoading: this.scanLoading,
                imageTabs: this.viewerTabs.size, videoTabs: this.videoTabs.size, browser}, elapsedMs > 20000 ? 'WARN' : 'INFO');
            return GLib.SOURCE_CONTINUE;
        });
    }

    save() {
        if (this.configSaveSource) {
            GLib.Source.remove(this.configSaveSource);
            this.configSaveSource = 0;
        }
        try { writeConfig(this.config); }
        catch (e) { this.log.write('ERROR', `Configuración: ${e}`); }
    }

    closeEnumerator(enumerator) {
        if (!enumerator) return;
        enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try { source.close_finish(result); } catch (_) {}
        });
    }

    saveSession() {
        const tabs = [];
        for (let pageIndex = 1; pageIndex < this.notebook.get_n_pages(); pageIndex++) {
            const page = this.notebook.get_nth_page(pageIndex);
            const state = this.viewerTabs.get(page) || this.videoTabs.get(page);
            if (state) tabs.push(state.path);
        }
        this.config.openTabs = tabs;
        const selected = this.notebook.get_current_page();
        this.config.activeTab = selected > 0 ? selected - 1 : 'browser';
        this.config.maximized = this.window.is_maximized();
    }

    restoreSession() {
        if (this.closing) return;
        const tabs = this.config.openTabs.filter(path => GLib.file_test(path, GLib.FileTest.IS_REGULAR));
        for (const path of tabs) (this.kindOf(path) === 'video' ? this.openVideo(path) : this.openViewer(path));
        if (this.config.activeTab !== 'browser' && tabs.length)
            this.notebook.set_current_page(Math.min(this.config.activeTab + 1, tabs.length));
        else this.notebook.set_current_page(0);
    }

    scheduleConfigSave() {
        if (this.configSaveSource) GLib.Source.remove(this.configSaveSource);
        this.configSaveSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this.configSaveSource = 0;
            this.save();
            return GLib.SOURCE_REMOVE;
        });
    }

    actionImage(icon, size = 16) {
        if (icon === 'favorite-star' || ACTION_ICONS.has(icon)) {
            const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_current_dir(), 'assets', 'icons', `${icon}.svg`]));
            const image = new Gtk.Image({gicon: Gio.FileIcon.new(file), pixel_size: size});
            image._acdcActionIcon = icon;
            if (CUSTOM_ICON_THEMES.has(this.config.theme))
                image.set_from_icon_name(icon === 'favorite-star' ? 'starred-symbolic' : icon);
            return image;
        }
        return new Gtk.Image({icon_name: icon, pixel_size: size});
    }

    button(icon, tooltip, callback) {
        const b = new Gtk.Button({child: this.actionImage(icon)});
        b.add_css_class('flat');
        b.add_css_class('acdc-icon-button');
        b.set_tooltip_text(tooltip);
        b.connect('clicked', (...args) => {
            this.log.event('action', {name: tooltip});
            try { return callback(...args); }
            catch (error) { this.log.error('action-failed', error, {name: tooltip}); throw error; }
        });
        return b;
    }

    createListFactory(name) {
        const factory = new Gtk.SignalListItemFactory();
        const items = new Set();
        this.listFactories.set(factory, {name, items});
        // Keep JS wrappers alive until GTK has explicitly finished with their rows.
        factory.connect_after('setup', (_factory, item) => {
            items.add(item);
            // GTK may detach the child before emitting the teardown signal.
            item._row = item.get_child();
        });
        factory.connect('teardown', (_factory, item) => {
            if (item._positionHandler) {
                item.disconnect(item._positionHandler);
                item._positionHandler = 0;
            }
            const child = item._row || item.get_child();
            for (const [controller, id] of child?._controllerSignals || []) {
                controller.disconnect(id);
                child.remove_controller(controller);
            }
            if (child) child._controllerSignals = [];
            item._row = null;
            item.set_child(null);
            items.delete(item);
        });
        return factory;
    }

    folderIconAsset(style) {
        return GLib.build_filenamev([GLib.get_current_dir(), 'assets', 'folders', `folder-${style}.svg`]);
    }

    cachedFolderIcon(style) {
        if (!this.folderIconFiles.has(style)) {
            const path = style === 'favorite-star' ? GLib.build_filenamev([GLib.get_current_dir(), 'assets', 'icons', 'favorite-star.svg']) : this.folderIconAsset(style);
            this.folderIconFiles.set(style, Gio.FileIcon.new(Gio.File.new_for_path(path)));
        }
        return this.folderIconFiles.get(style);
    }

    setFolderIcon(image, small = false, special = null) {
        this.folderIconWidgets.set(image, {small, special});
        const style = this.config.folderIconStyle;
        if (CUSTOM_ICON_THEMES.has(this.config.theme))
            image.set_from_icon_name(special === 'favorite-star' ? 'starred-symbolic' : special || 'folder-symbolic');
        else if (special === 'favorite-star') image.set_from_gicon(this.cachedFolderIcon('favorite-star'));
        else if (special) image.set_from_icon_name(special);
        else if (style === 'system' || style === 'symbolic')
            image.set_from_icon_name(style === 'system' ? 'folder' : 'folder-symbolic');
        else image.set_from_gicon(this.cachedFolderIcon(style));
        if (small) image.set_pixel_size(this.config.folderIconSize);
    }

    setFolderIconAppearance(style, size) {
        this.config.folderIconStyle = style;
        this.config.folderIconSize = size;
        for (const [image, {small, special}] of this.folderIconWidgets) this.setFolderIcon(image, small, special);
        this.refreshShortcuts();
        this.save();
    }

    favoriteBadge(size) {
        const badge = new Gtk.Image({gicon: this.cachedFolderIcon('favorite-star'), pixel_size: size,
            halign: Gtk.Align.END, valign: Gtk.Align.END, margin_end: 5, margin_bottom: 5,
            can_target: false, visible: false, css_classes: ['acdc-folder-favorite-badge']});
        badge._acdcActionIcon = 'favorite-star';
        if (CUSTOM_ICON_THEMES.has(this.config.theme)) badge.set_from_icon_name('starred-symbolic');
        return badge;
    }

    updateFolderFavoriteBadge(row) {
        row._favoriteBadge.set_visible(!!row._isFolder && !!row._path &&
            this.favoritePaths.has(GLib.canonicalize_filename(row._path, null)));
    }

    styleWindow(window, theme) {
        const extra = EXTRA_THEMES.find(({id}) => id === theme);
        window.remove_css_class('acdc-extra-theme');
        for (const {id} of EXTRA_THEMES) window.remove_css_class('acdc-theme-' + id);
        if (extra) {
            window.add_css_class('acdc-extra-theme');
            window.add_css_class('acdc-theme-' + extra.id);
        }
        window.remove_css_class('acdc-soft-theme');
        window.remove_css_class('acdc-windows11-theme');
        window.remove_css_class('acdc-black-theme');
        window.remove_css_class('acdc-windows11-blue-theme');
        window.remove_css_class('acdc-onecommander-theme');
        if (theme === 'soft') window.add_css_class('acdc-soft-theme');
        if (theme === 'windows11' || theme === 'windows11-blue' || theme === 'windows11-onecommander') window.add_css_class('acdc-windows11-theme');
        if (theme === 'windows11-blue') window.add_css_class('acdc-windows11-blue-theme');
        if (theme === 'black') window.add_css_class('acdc-black-theme');
        if (theme === 'windows11-onecommander') window.add_css_class('acdc-onecommander-theme');
    }

    applyTheme(theme) {
        const useSystem = theme === 'system';
        const extra = EXTRA_THEMES.find(({id}) => id === theme);
        this.gtkSettings.gtk_theme_name = useSystem ? this.systemThemeName : 'Adwaita';
        this.gtkSettings.gtk_application_prefer_dark_theme = useSystem ? this.systemPrefersDark : theme === 'dark' || theme === 'black' || theme === 'windows11-onecommander' || !!extra?.dark;
        for (const window of this.app.get_windows()) this.styleWindow(window, theme);
        const customIcons = CUSTOM_ICON_THEMES.has(theme);
        this.gtkSettings.gtk_icon_theme_name = customIcons ? 'acdc-' + theme : this.systemIconThemeName;
        if (this.customIconsActive === customIcons) return;
        this.customIconsActive = customIcons;
        // File-backed action icons and decorations must also follow the selected theme.
        const update = widget => {
            if (widget instanceof Gtk.Image && widget._acdcActionIcon) {
                const icon = widget._acdcActionIcon;
                if (customIcons) widget.set_from_icon_name(icon === "favorite-star" ? "starred-symbolic" : icon);
                else widget.set_from_gicon(Gio.FileIcon.new(Gio.File.new_for_path(
                    GLib.build_filenamev([GLib.get_current_dir(), 'assets', 'icons', icon + '.svg']))));
            }
            for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) update(child);
        };
        for (const window of this.app.get_windows()) update(window);
        for (const [image, {small, special}] of this.folderIconWidgets)
            this.setFolderIcon(image, small, special);
        if (this.shortcutView) this.refreshShortcuts();
    }

    setTheme(theme) {
        if (this.config.theme === theme) return;
        this.config.theme = theme;
        this.applyTheme(theme);
        this.save();
    }

    showOptions() {
        if (this.optionsWindow) { this.optionsWindow.present(); return; }
        const dialog = new Gtk.ApplicationWindow({application: this.app, transient_for: this.window,
            modal: true, title: 'Opciones de ACDC', default_width: 720, default_height: 580});
        dialog.add_css_class('acdc-options-window');
        this.optionsWindow = dialog;
        this.prepareDialog(dialog, 760, 560);
        dialog.connect('close-request', () => { this.optionsWindow = null; return false; });
        const layout = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL});
        dialog.set_child(layout);
        const pages = new Gtk.Stack({hexpand: true, vexpand: true, hhomogeneous: false, vhomogeneous: false,
            transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT});
        const sidebar = new Gtk.StackSidebar({stack: pages});
        sidebar.add_css_class('acdc-options-sidebar');
        layout.append(sidebar);
        layout.append(new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL}));
        layout.append(pages);

        const page = (id, title, description) => {
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12,
                margin_start: 22, margin_end: 22, margin_top: 20, margin_bottom: 20});
            box.append(new Gtk.Label({label: title, xalign: 0, css_classes: ['acdc-options-title']}));
            box.append(new Gtk.Label({label: description, xalign: 0, wrap: true,
                css_classes: ['dim-label']}));
            const scroll = new Gtk.ScrolledWindow({child: box, hexpand: true, vexpand: true,
                hscrollbar_policy: Gtk.PolicyType.NEVER});
            pages.add_titled(scroll, id, title);
            return box;
        };
        const row = (parent, title, detail, control) => {
            const outer = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 18,
                css_classes: ['acdc-options-row']});
            const labels = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 3,
                hexpand: true, valign: Gtk.Align.CENTER});
            labels.append(new Gtk.Label({label: title, xalign: 0, wrap: true, max_width_chars: 38,
                css_classes: ['acdc-options-label']}));
            if (detail) labels.append(new Gtk.Label({label: detail, xalign: 0, wrap: true, max_width_chars: 38,
                css_classes: ['dim-label']}));
            outer.append(labels);
            control.set_valign(Gtk.Align.CENTER);
            outer.append(control);
            parent.append(outer);
            return control;
        };
        const choice = (parent, title, detail, values, current, changed, wide = false) => {
            const control = Gtk.DropDown.new_from_strings(values.map(([, label]) => label));
            const factory = new Gtk.SignalListItemFactory();
            factory.connect('setup', (_factory, item) => item.set_child(new Gtk.Label({
                xalign: 0, ellipsize: wide ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END,
                max_width_chars: wide ? -1 : 24})));
            factory.connect('bind', (_factory, item) => item.get_child().set_label(item.get_item().get_string()));
            control.set_factory(factory);
            control.set_selected(Math.max(0, values.findIndex(([value]) => value === current)));
            control.connect('notify::selected', () => changed(values[control.get_selected()][0]));
            if (wide) {
                parent.append(new Gtk.Label({label: title, xalign: 0, css_classes: ['acdc-options-label']}));
                parent.append(new Gtk.Label({label: detail, xalign: 0, wrap: true, css_classes: ['dim-label']}));
                control.set_hexpand(true);
                control.set_list_factory(factory);
                parent.append(control);
            } else row(parent, title, detail, control);
            return control;
        };
        const toggle = (parent, title, detail, active, changed) => {
            const control = new Gtk.Switch({active});
            control.connect('notify::active', () => changed(control.get_active()));
            row(parent, title, detail, control);
            return control;
        };

        const general = page('general', 'General', 'Los cambios se aplican y guardan al momento.');
        toggle(general, 'Recordar última carpeta', 'Abrir al iniciar la carpeta que estabas viendo.',
            this.config.rememberLastFolder, active => {
                this.config.rememberLastFolder = active;
                this.save();
            });
        toggle(general, 'Restaurar pestañas', 'Volver a abrir las fotos y videos de la sesión anterior.',
            this.config.restoreTabs, active => {
                this.config.restoreTabs = active;
                this.save();
            });
        toggle(general, 'Iniciar maximizado', 'Usar la ventana maximizada en el próximo inicio.',
            this.config.maximized, active => {
                if (active) this.window.maximize();
                else this.window.unmaximize();
            });

        const appearance = page('appearance', 'Apariencia', 'Elegí la paleta de toda la aplicación.');
        choice(appearance, 'Tema', 'Elegí el estilo del navegador, el visor y las opciones.',
            [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Oscuro'], ['black', 'Negro'],
                ['soft', 'Suave'], ['windows11', 'Windows 11'], ['windows11-blue', 'Windows 11 azul'],
                ['windows11-onecommander', 'Windows 11 · One Commander'],
                ...EXTRA_THEMES.map(({id, label}) => [id, label])], this.config.theme,
            value => this.setTheme(value), true);
        choice(appearance, 'Íconos de carpetas', 'Se aplica al árbol, miniaturas y lista. Los favoritos se distinguen con una estrella.',
            [['yellow', 'Amarillo'], ['blue', 'Azul'], ['mint', 'Verde suave'],
                ['system', 'Sistema a color'], ['symbolic', 'Monocromo']],
            this.config.folderIconStyle, value => this.setFolderIconAppearance(value, this.config.folderIconSize));
        choice(appearance, 'Tamaño en el árbol', 'También ajusta los íconos de Favoritos.',
            [[16, 'Pequeño (16 px)'], [20, 'Mediano (20 px)'], [24, 'Grande (24 px)']],
            this.config.folderIconSize, value => this.setFolderIconAppearance(this.config.folderIconStyle, value));
        const folderSamples = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 22,
            margin_top: 8, margin_bottom: 6});
        for (const [style, name] of [['yellow', 'Amarillo'], ['blue', 'Azul'], ['mint', 'Verde suave']]) {
            const sample = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
            const image = Gtk.Image.new_from_file(this.folderIconAsset(style));
            image.set_pixel_size(40);
            sample.append(image);
            sample.append(new Gtk.Label({label: name, css_classes: ['dim-label']}));
            folderSamples.append(sample);
        }
        appearance.append(folderSamples);


        const browser = page('browser', 'Navegador', 'Vista, filtros y orden del contenido de las carpetas.');
        choice(browser, 'Vista inicial', 'Podés seguir cambiándola desde el navegador.',
            [['grid', 'Miniaturas'], ['list', 'Lista']], this.config.browserView,
            value => this.setBrowserView(value));
        choice(browser, 'Mostrar', 'Elegí qué archivos mostrar en el navegador.',
            [['all', 'Fotos y videos'], ['image', 'Fotos'], ['video', 'Videos'], ['everything', 'Todo']],
            this.config.mediaFilter, value => this.setMediaFilter(value));
        const thumbnailSize = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 72, MAX_THUMBNAIL_SIZE, 8);
        thumbnailSize.set_size_request(180, -1);
        thumbnailSize.set_value(this.config.thumbnailSize);
        thumbnailSize.connect('value-changed', () => this.setThumbnailSize(thumbnailSize.get_value()));
        row(browser, 'Tamaño de miniaturas', 'Ajusta la cuadrícula sin procesar toda la carpeta.', thumbnailSize);
        choice(browser, 'Generador de miniaturas', 'libvips es el generador predeterminado. Clásico permite usar el método anterior; la caché queda en memoria.',
            [['libvips', 'libvips'], ['classic', 'Clásico']], this.config.thumbnailBackend,
            value => this.setThumbnailBackend(value));
        if (!this.thumbs.vips) browser.append(new Gtk.Label({label: 'libvips no está disponible: se utiliza el generador clásico.',
            xalign: 0, wrap: true, css_classes: ['dim-label']}));
        choice(browser, 'Ordenar por', '', SORT_CHOICES, this.config.sortBy,
            value => this.setBrowserSort(value));
        toggle(browser, 'Orden descendente', '', this.config.sortDescending,
            active => this.setBrowserSort(this.config.sortBy, active));
        toggle(browser, 'Carpetas primero', '', this.config.foldersFirst,
            active => this.setBrowserSort(this.config.sortBy, this.config.sortDescending, active));

        const viewer = page('viewer', 'Visor', 'Comportamiento de las fotos y la aplicación externa.');
        choice(viewer, 'Rueda sobre la foto', 'Desplazarse entre archivos o ampliar y reducir la imagen.',
            [['navigate', 'Foto anterior o siguiente'], ['zoom', 'Zoom']],
            this.config.wheelAction, value => {
                this.config.wheelAction = value;
                this.save();
            });
        const appInfos = Gio.AppInfo.get_all_for_type('image/jpeg')
            .filter(info => info.get_id())
            .sort((left, right) => left.get_display_name().localeCompare(right.get_display_name()));
        const editors = [['', 'Preguntar al usar Editar con…'],
            ...appInfos.map(info => [info.get_id(), info.get_display_name()])];
        if (this.config.editorAppId && !editors.some(([id]) => id === this.config.editorAppId))
            editors.push([this.config.editorAppId, `Aplicación guardada (${this.config.editorAppId})`]);
        choice(viewer, 'Aplicación para editar', 'Ctrl+E abre la foto con esta aplicación.',
            editors, this.config.editorAppId, value => {
                this.config.editorAppId = value;
                this.save();
            });

        const slideshow = page('slideshow', 'Presentación', 'Controla el avance automático de las fotos.');
        const seconds = Gtk.SpinButton.new_with_range(1, 30, 1);
        seconds.set_value(this.config.slideshowSeconds);
        seconds.connect('value-changed', () => this.setSlideshowSeconds(seconds.get_value_as_int()));
        row(slideshow, 'Segundos por foto', '', seconds);
        toggle(slideshow, 'Repetir al terminar', '', this.config.slideshowRepeat,
            active => this.setSlideshowRepeat(active));
        toggle(slideshow, 'Orden aleatorio', 'Se aplica al iniciar una nueva presentación.',
            this.config.slideshowShuffle, active => this.setSlideshowShuffle(active));

        const video = page('video', 'Video', 'Volumen predeterminado y estado de silencio.');
        const volume = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 200, 1);
        volume.set_size_request(180, -1);
        volume.set_value(this.config.videoVolume * 100);
        volume.connect('value-changed', () => this.setVideoVolume(volume.get_value() / 100));
        volume.set_draw_value(true);
        volume.add_mark(100, Gtk.PositionType.BOTTOM, '100 %');
        row(video, 'Volumen', '100 %: nivel original. Hasta 200 % para videos con audio bajo.', volume);
        toggle(video, 'Silenciar', '', this.config.videoMuted, active => this.setVideoMuted(active));
        toggle(video, 'Repetir video', 'Vuelve a reproducir el mismo archivo al finalizar.',
            this.config.videoLoop, active => this.setVideoLoop(active));

        const diagnostics = page('diagnostics', 'Diagnóstico', 'Estado de ACDC y últimas líneas del registro.');
        const buffer = new Gtk.TextBuffer();
        const refresh = () => buffer.set_text(this.diagnosticsText(), -1);
        const logView = new Gtk.TextView({buffer, editable: false, cursor_visible: false,
            monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR, vexpand: true});
        const logScroll = new Gtk.ScrolledWindow({child: logView, vexpand: true,
            min_content_height: 160, css_classes: ['acdc-diagnostics-log']});
        diagnostics.append(logScroll);
        const diagnosticsActions = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8});
        const refreshButton = new Gtk.Button({label: 'Actualizar'});
        refreshButton.connect('clicked', refresh);
        diagnosticsActions.append(refreshButton);
        const copyButton = new Gtk.Button({label: 'Copiar diagnóstico'});
        copyButton.connect('clicked', () => this.clipboard.set(this.diagnosticsText()));
        diagnosticsActions.append(copyButton);
        const openLogs = new Gtk.Button({label: 'Abrir registros'});
        openLogs.connect('clicked', () => {
            try { Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(this.log.root).get_uri(), null); }
            catch (error) { this.showMessage('Registros de ACDC', `${this.log.root}\n${error}`); }
        });
        diagnosticsActions.append(openLogs);
        diagnostics.append(diagnosticsActions);
        diagnostics.append(new Gtk.Label({label: 'Los registros normales antiguos se limpian semanalmente si no hubo fallos nuevos en siete días. Las sesiones con errores se conservan aparte, con límite de espacio.',
            wrap: true, xalign: 0, css_classes: ['dim-label']}));
        refresh();
        const about = page('about', 'Acerca de ACDC', 'Visor y organizador de imágenes y videos para el escritorio.');
        const logo = Gtk.Image.new_from_file(GLib.build_filenamev([GLib.get_current_dir(), 'assets', 'acdc-camera.png']));
        logo.set_pixel_size(96);
        logo.set_halign(Gtk.Align.START);
        about.append(logo);
        about.append(new Gtk.Label({label: 'ACDC', xalign: 0, css_classes: ['acdc-options-title']}));
        about.append(new Gtk.Label({label: 'Versión 0.1.0-38 · libvips', xalign: 0, selectable: true}));
        about.append(new Gtk.Label({label: 'Explorá tus carpetas, organizá tus fotos y reproducí videos con subtítulos en una misma aplicación.',
            xalign: 0, wrap: true, max_width_chars: 52}));
        about.append(new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL}));
        about.append(new Gtk.Label({label: 'Desarrollado con GTK 4 y GJS.\nReproducción de video con mpv.\nMiniaturas de video con FFmpeg.',
            xalign: 0, wrap: true, css_classes: ['dim-label']}));
        pages.set_visible_child_name('general');
        dialog.present();
    }

    sizeMenuToContents(popover) {
        const visit = widget => {
            if (widget instanceof Gtk.ScrolledWindow) {
                widget.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC);
                const child = widget.get_child();
                if (child) {
                    const [, height] = child.measure(Gtk.Orientation.VERTICAL, -1);
                    widget.set_min_content_height(height + 24);
                }
                widget.set_propagate_natural_height(true);
            }
            for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) visit(child);
        };
        visit(popover);
    }

    buildSortMenu() {
        const model = new Gio.Menu();
        const group = new Gio.SimpleActionGroup();
        const criterion = new Gio.SimpleAction({name: 'criterion', parameter_type: new GLib.VariantType('s'),
            state: new GLib.Variant('s', this.config.sortBy)});
        criterion.connect('activate', (_action, value) => this.setBrowserSort(value.deep_unpack()));
        group.add_action(criterion);
        const choices = new Gio.Menu();
        for (const [key, label] of SORT_CHOICES) {
            const item = Gio.MenuItem.new(label, null);
            item.set_action_and_target_value('sort.criterion', new GLib.Variant('s', key));
            choices.append_item(item);
        }
        model.append_section(null, choices);
        const flags = new Gio.Menu();
        const descending = new Gio.SimpleAction({name: 'descending', state: new GLib.Variant('b', this.config.sortDescending)});
        descending.connect('activate', () => this.setBrowserSort(this.config.sortBy, !this.config.sortDescending));
        const foldersFirst = new Gio.SimpleAction({name: 'foldersFirst', state: new GLib.Variant('b', this.config.foldersFirst)});
        foldersFirst.connect('activate', () => this.setBrowserSort(this.config.sortBy, this.config.sortDescending, !this.config.foldersFirst));
        group.add_action(descending);
        group.add_action(foldersFirst);
        flags.append('Descendente', 'sort.descending');
        flags.append('Carpetas primero', 'sort.foldersFirst');
        model.append_section(null, flags);
        const popover = Gtk.PopoverMenu.new_from_model(model);
        popover.set_has_arrow(false);
        popover.add_css_class('acdc-context-menu');
        this.sizeMenuToContents(popover);
        popover.insert_action_group('sort', group);
        this.sortControls = {criterion, descending, foldersFirst};
        return new Gtk.MenuButton({label: 'Ordenar', popover});
    }

    setBrowserSort(by, descending = this.config.sortDescending, foldersFirst = this.config.foldersFirst) {
        this.log.event('browser-sort', {by, descending, foldersFirst});
        this.config.sortBy = by;
        this.config.sortDescending = descending;
        this.config.foldersFirst = foldersFirst;
        Object.assign(this.browserSortOptions, {by, descending, foldersFirst});
        this.updatingSortControls = true;
        this.sortControls.criterion.set_state(new GLib.Variant('s', by));
        this.sortControls.descending.set_state(new GLib.Variant('b', descending));
        this.sortControls.foldersFirst.set_state(new GLib.Variant('b', foldersFirst));
        this.updatingSortControls = false;
        if (this.sortedModel.get_sorter()) this.sorter.changed(Gtk.SorterChange.DIFFERENT);
        else this.publishSortedPaths(this.visible);
        for (const state of this.viewerTabs.values()) {
            if (!state.mediaNavigation && GLib.path_get_dirname(state.path) === this.folder && !this.recursiveSearchActive)
                this.refreshViewerPathsFromCurrentFolder(state);
            else if (!state.mediaNavigation && state.viewerPaths?.length) {
                state.viewerPaths = this.sortedViewerPaths(state.viewerPaths, state.viewerMetadata);
                this.updateViewerCounter(state);
            }
        }
        for (const state of this.videoTabs.values()) {
            if (state.mediaNavigation) continue;
            state.videoPaths = this.sortedVideoPaths(state.videoPaths, state.videoMetadata, true);
            this.updateVideoCounter(state);
        }
        this.refreshMediaNavigationFromBrowser();
        this.updateSortHeaders();
        this.scheduleBrowserThumbnails();
        this.save();
    }

    updateSortHeaders() {
        if (!this.sortHeaderButtons) return;
        for (const [key, labelWidget] of Object.entries(this.sortHeaderButtons)) {
            const label = SORT_CHOICES.find(([choice]) => choice === key)?.[1] || key;
            labelWidget.set_label(`${label}${this.config.sortBy === key ? this.config.sortDescending ? ' ↓' : ' ↑' : ''}`);
        }
    }

    setBrowserView(view) {
        if (view !== 'grid' && view !== 'list') return;
        // Hidden views must not create and rebind rows during folder scans.
        if (this.gridView && this.gridView.get_model() !== (view === 'grid' ? this.gridSelection : null))
            this.gridView.set_model(view === 'grid' ? this.gridSelection : null);
        if (this.listView && this.listView.get_model() !== (view === 'list' ? this.gridSelection : null))
            this.listView.set_model(view === 'list' ? this.gridSelection : null);
        if (this.fileViews?.get_visible_child_name() !== view)
            this.fileViews.set_visible_child_name(view);
        if (this.config.browserView === view) return;
        this.config.browserView = view;
        this.thumbnailControls.set_visible(view === 'grid');
        if (this.pendingBrowserFolder) this.resetBrowserScroll();
        this.scheduleBrowserThumbnails();
        this.save();
    }

    setMediaFilter(filter) {
        this.log.event('browser-filter', {filter});
        const filters = ['all', 'image', 'video', 'everything'];
        if (!filters.includes(filter)) return;
        if (this.mediaFilterControl?.get_selected() !== filters.indexOf(filter))
            this.mediaFilterControl.set_selected(filters.indexOf(filter));
        if (this.config.mediaFilter === filter) return;
        this.config.mediaFilter = filter;
        this.refreshGrid();
        this.save();
    }

    setThumbnailSize(size) {
        const value = Math.max(72, Math.min(MAX_THUMBNAIL_SIZE, Math.round(size)));
        if (this.thumbnailScale && Math.round(this.thumbnailScale.get_value()) !== value)
            this.thumbnailScale.set_value(value);
        if (this.config.thumbnailSize === value) return;
        this.config.thumbnailSize = value;
        this.updateGridColumnLimit();
        this.scheduleConfigSave();
    }

    setSlideshowSeconds(seconds) {
        const value = Math.max(1, Math.min(30, Math.round(seconds)));
        if (this.config.slideshowSeconds === value) return;
        this.config.slideshowSeconds = value;
        for (const state of this.viewerTabs.values()) {
            if (state.slideSeconds.get_value_as_int() !== value) state.slideSeconds.set_value(value);
            if (state.slideshow && !state.imageLoading) this.scheduleSlide(state);
        }
        this.save();
    }

    setSlideshowRepeat(repeat) {
        if (this.config.slideshowRepeat === repeat) return;
        this.config.slideshowRepeat = repeat;
        for (const state of this.viewerTabs.values())
            if (state.slideRepeat.get_active() !== repeat) state.slideRepeat.set_active(repeat);
        this.save();
    }

    setSlideshowShuffle(shuffle) {
        if (this.config.slideshowShuffle === shuffle) return;
        this.config.slideshowShuffle = shuffle;
        for (const state of this.viewerTabs.values())
            if (state.slideShuffle.get_active() !== shuffle) state.slideShuffle.set_active(shuffle);
        this.save();
    }

    setVideoVolume(volume) {
        const value = Math.max(0, Math.min(2, volume));
        if (this.config.videoVolume === value) return;
        this.log.event('video-volume', {volume: value});
        this.config.videoVolume = value;
        for (const state of this.videoTabs.values()) {
            if (Math.abs(state.volumeScale.get_value() - value * 100) > 0.5)
                state.volumeScale.set_value(value * 100);
            state.media?.command('set_property', 'volume', value * 100);
        }
        this.scheduleConfigSave();
    }

    setVideoMuted(muted) {
        this.log.event('video-mute', {muted});
        if (this.config.videoMuted === muted) return;
        this.config.videoMuted = muted;
        for (const state of this.videoTabs.values()) {
            state.muteButton.set_icon_name(muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic');
            state.media?.command('set_property', 'mute', muted);
        }
        this.save();
    }

    build() {
        this.window = new Gtk.ApplicationWindow({application: this.app, title: 'ACDC', default_width: 1200, default_height: 760});
        this.clipboard = this.window.get_clipboard();
        this.clipboardRevision = 0;
        this.clipboardChangedId = this.clipboard.connect('changed', () => {
            this.clipboardRevision++;
            this.pasteAction?.set_enabled(this.canPasteFiles());
        });
        this.window.set_icon_name('acdc');
        this.window.add_css_class('acdc-app');
        this.window.connect('notify::is-active', () => this.scheduleBrowserThumbnails());
        this.window.connect('notify::maximized', () => {
            this.config.maximized = this.window.is_maximized();
            this.save();
        });
        this.window.connect('close-request', () => {
            this.closing = true;
            this.clipboard.disconnect(this.clipboardChangedId);
            this.clipboardRead?.cancel();
            this.cancelFileOperation();
            try { this.imageInfoProcess?.force_exit(); } catch (_) {}
            for (const state of this.viewerTabs.values()) this.stopSlideshow(state);
            this.log.event('application-close-request', {folder: this.folder, imageTabs: this.viewerTabs.size, videoTabs: this.videoTabs.size});
            if (this.diagnosticHeartbeat) { GLib.Source.remove(this.diagnosticHeartbeat); this.diagnosticHeartbeat = 0; }
            this.scanSerial++;
            if (this.treeRevealSource) {
                GLib.Source.remove(this.treeRevealSource);
                this.treeRevealSource = 0;
            }
            this.folderScanCancellable?.cancel();
            this.treeCancellable.cancel();
            for (const id of this.volumeMonitorSignals || []) this.volumeMonitor.disconnect(id);
            this.recursiveSearchCancellable?.cancel();
            this.searchSerial = (this.searchSerial || 0) + 1;
            this.revealSerial++;
            this.config.lastFolder = this.folder || this.config.lastFolder;
            this.saveSession();
            this.save();
            for (const state of this.viewerTabs.values()) {
                state.viewerPathsSerial = (state.viewerPathsSerial || 0) + 1;
                state.viewerPathsCancellable?.cancel();
                this.thumbs.cancelOwner(state);
            }
            for (const state of this.videoTabs.values()) {
                state.videoPathsSerial = (state.videoPathsSerial || 0) + 1;
                state.videoPathsCancellable?.cancel();
                this.cancelVideoLoad(state);
                this.clearSubtitles(state);
                this.releaseVideoMedia(state, false);
            }
            this.stopCompatiblePlayer();
            this.clearBrowserThumbnailRequests();
            // Unbind while JavaScript is alive, rather than during final GC.
            for (const view of [this.gridView, this.listView, this.folderList, this.favList, this.shortcutView]) {
                view?.set_model(null);
                view?.set_factory(null);
            }
            this.folderIconWidgets.clear();
            this.listFactories.clear();
            this.thumbs.close();
            return false;
        });
        const outer = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0});
        this.window.set_child(outer);

        const toolbar = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5,
            margin_start: 6, margin_end: 6, margin_top: 2, margin_bottom: 2});
        toolbar.add_css_class('acdc-toolbar');
        this.toolbar = toolbar;
        outer.append(toolbar);
        this.toolbarStack = new Gtk.Stack({hexpand: true, hhomogeneous: false, vhomogeneous: false});
        toolbar.append(this.toolbarStack);
        const browserToolbar = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6});
        this.toolbarStack.add_named(browserToolbar, 'browser');
        const brand = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 7,
            margin_start: 3, margin_end: 4});
        brand.append(new Gtk.Image({icon_name: 'acdc', pixel_size: 22}));
        brand.append(new Gtk.Label({label: 'ACDC', css_classes: ['acdc-toolbar-title']}));
        browserToolbar.append(brand);
        browserToolbar.append(new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL}));
        this.folderBackButton = this.button('go-previous-symbolic', 'Atrás', () => this.navigateFolderHistory(-1));
        this.folderForwardButton = this.button('go-next-symbolic', 'Adelante', () => this.navigateFolderHistory(1));
        this.folderUpButton = this.button('go-up-symbolic', 'Subir a la carpeta superior', () => this.goUp());
        browserToolbar.append(this.folderBackButton);
        browserToolbar.append(this.folderForwardButton);
        browserToolbar.append(this.folderUpButton);
        browserToolbar.append(this.button('view-refresh-symbolic', 'Actualizar', () => this.openFolder(this.folder)));
        this.pathEntry = new Gtk.Entry({hexpand: true, placeholder_text: 'Ruta de carpeta'});
        this.pathEntry.connect('activate', () => this.openFolder(this.pathEntry.get_text()));
        browserToolbar.append(this.pathEntry);
        browserToolbar.append(this.button('bookmark-new-symbolic', 'Añadir carpeta a Favoritos', () => this.addFavorite()));
        const optionsButton = new Gtk.Button({label: 'Opciones', valign: Gtk.Align.CENTER});
        optionsButton.set_tooltip_text('Configurar ACDC y ver el diagnóstico');
        optionsButton.connect('clicked', () => this.showOptions());
        toolbar.append(optionsButton);

        this.notebook = new Gtk.Notebook();
        this.notebook.set_hexpand(true);
        this.notebook.set_vexpand(true);
        this.notebook.set_scrollable(true);
        this.notebook.connect('switch-page', (_notebook, page) => {
            this.syncToolbarForPage(page);
            this.syncVideoTabs(page);
            this.scheduleBrowserThumbnails();
        });
        outer.append(this.notebook);
        const css = new Gtk.CssProvider();
        css.load_from_path(GLib.build_filenamev([GLib.get_current_dir(), 'style.css']));
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

        const browser = new Gtk.Paned({orientation: Gtk.Orientation.HORIZONTAL, position: 320, shrink_start_child: false});
        const browserTab = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6});
        const browserFolderIcon = new Gtk.Image();
        this.setFolderIcon(browserFolderIcon, true);
        browserTab.append(browserFolderIcon);
        browserTab.append(new Gtk.Label({label: 'Navegador'}));
        this.notebook.append_page(browser, browserTab);
        this.buildSidebar(browser);
        this.buildGrid(browser);
        this.notebook.set_current_page(0);

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_controller, keyval, _keycode, modifiers) => {
            if ((modifiers & Gdk.ModifierType.CONTROL_MASK) && (keyval === Gdk.KEY_f || keyval === Gdk.KEY_F) &&
                this.notebook.get_current_page() === 0) {
                this.quickFolderSearch.grab_focus(); return true;
            }
            if (this.isEditingText()) return false;
            if ((modifiers & Gdk.ModifierType.CONTROL_MASK) && this.notebook.get_current_page() === 0) {
                if (keyval === Gdk.KEY_v || keyval === Gdk.KEY_V) {
                    this.pasteFiles(this.folder);
                    return true;
                }
                const cut = keyval === Gdk.KEY_x || keyval === Gdk.KEY_X;
                if (cut || keyval === Gdk.KEY_c || keyval === Gdk.KEY_C) {
                    const focus = this.window.get_focus();
                    if (!focus || (focus !== this.browserStack && !focus.is_ancestor(this.browserStack))) return false;
                    const paths = this.selectedPaths();
                    if (paths.length) {
                        this.copyFileSelection(paths, cut);
                        return true;
                    }
                }
            }
            if ((modifiers & Gdk.ModifierType.CONTROL_MASK) && (keyval === Gdk.KEY_e || keyval === Gdk.KEY_E)) {
                const viewer = this.currentViewer();
                if (viewer) { this.editExternally(viewer.path); return true; }
            }
            if (keyval === Gdk.KEY_f || keyval === Gdk.KEY_F) {
                if (this.currentViewer() || this.currentVideo()) {
                    if (this.currentViewer()?.slideshow) this.stopSlideshow(this.currentViewer());
                    else this.toggleFullscreen();
                    return true;
                }
            }
            if (keyval === Gdk.KEY_Escape && (this.currentViewer() || this.currentVideo())) {
                const slide = this.currentViewer();
                if (slide && slide.slideshow) { this.stopSlideshow(slide); return true; }
                if (this.isFullscreen) { this.toggleFullscreen(); return true; }
                this.notebook.set_current_page(0);
                return true;
            }
            const video = this.currentVideo();
            if (video && this.handleVideoKey(video, keyval)) return true;
            const viewer = this.currentViewer();
            if (!viewer) return false;
            if (keyval === Gdk.KEY_F5) {
                if (viewer.slideshow) this.stopSlideshow(viewer);
                else this.startSlideshow(viewer);
                return true;
            }
            if (keyval === Gdk.KEY_space && viewer.slideshow) { this.toggleSlideshowPause(viewer); return true; }
            if (keyval === Gdk.KEY_Right && viewer.slideshow) { this.stepSlideshow(viewer, 1); return true; }
            if (keyval === Gdk.KEY_Left && viewer.slideshow) { this.stepSlideshow(viewer, -1); return true; }
            if (keyval === Gdk.KEY_Right || keyval === Gdk.KEY_Page_Down) { this.moveViewer(viewer, 1); return true; }
            if (keyval === Gdk.KEY_Left || keyval === Gdk.KEY_Page_Up) { this.moveViewer(viewer, -1); return true; }
            if (keyval === Gdk.KEY_plus || keyval === Gdk.KEY_KP_Add) { this.changeViewerZoom(viewer, 1); return true; }
            if (keyval === Gdk.KEY_minus || keyval === Gdk.KEY_KP_Subtract) { this.changeViewerZoom(viewer, -1); return true; }
            if (keyval === Gdk.KEY_0) { this.setViewerZoom(viewer, 'fit'); return true; }
            if (keyval === Gdk.KEY_1) { this.setViewerZoom(viewer, 1, true); return true; }
            if (keyval === Gdk.KEY_r || keyval === Gdk.KEY_R) { this.rotateViewer(viewer); return true; }
            return false;
        });
        this.window.add_controller(keys);
        const edgeKeys = new Gtk.EventControllerKey();
        edgeKeys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        edgeKeys.connect('key-pressed', (_controller, keyval, _keycode, modifiers) => {
            if (this.isEditingText()) return false;
            if (modifiers & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK))
                return false;
            const atEnd = keyval === Gdk.KEY_End || keyval === Gdk.KEY_KP_End;
            if (!atEnd && keyval !== Gdk.KEY_Home && keyval !== Gdk.KEY_KP_Home) return false;
            const viewer = this.currentViewer();
            if (viewer) { this.jumpViewerToEdge(viewer, atEnd); return true; }
            const video = this.currentVideo();
            if (video) { this.jumpVideoToEdge(video, atEnd); return true; }
            return false;
        });
        this.window.add_controller(edgeKeys);
    }

    syncToolbarForPage(page) {
        const viewer = this.viewerTabs.get(page);
        if (viewer) this.toolbarStack.set_visible_child(viewer.bar);
        else this.toolbarStack.set_visible_child_name('browser');
    }

    isEditingText() {
        for (let widget = this.window.get_focus(); widget; widget = widget.get_parent())
            if (widget instanceof Gtk.Text || widget instanceof Gtk.Entry || widget instanceof Gtk.TextView)
                return true;
        return false;
    }

    handleVideoKey(state, keyval) {
        if (keyval === Gdk.KEY_Right) { this.seekVideo(state, 5); return true; }
        if (keyval === Gdk.KEY_Left) { this.seekVideo(state, -5); return true; }
        if (keyval === Gdk.KEY_Down || keyval === Gdk.KEY_Page_Down) {
            this.moveVideo(state, 1); return true;
        }
        if (keyval === Gdk.KEY_Up || keyval === Gdk.KEY_Page_Up) {
            this.moveVideo(state, -1); return true;
        }
        if (keyval === Gdk.KEY_space) {
            this.toggleVideoPlayback(state);
            return true;
        }
        return false;
    }

    buildSidebar(paned) {
        const column = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6,
            margin_start: 0, margin_end: 0, margin_top: 0, margin_bottom: 0});
        column.set_hexpand(true);
        column.add_css_class('acdc-sidebar');
        paned.set_start_child(column);
        const tabs = new Gtk.Notebook({vexpand: true, hexpand: true,
            show_border: false, tab_pos: Gtk.PositionType.LEFT, scrollable: true});
        tabs.add_css_class('acdc-navigation-tabs');
        this.sidebarTabs = tabs;
        const addPage = (child, title, favorite = false) => {
            const label = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 5});
            label.set_tooltip_text(title);
            if (favorite) {
                const star = this.actionImage('favorite-star', 14);
                label.append(star);
            }
            label.append(new NavigationTabLabel(title));
            tabs.append_page(child, label);
        };
        column.append(new Gtk.Label({label: 'Biblioteca', xalign: 0,
            margin_start: 5, margin_bottom: 2, css_classes: ['acdc-sidebar-heading']}));
        column.append(tabs);

        this.folderPlacesStack = new Gtk.Stack({hexpand: true, vexpand: true,
            hhomogeneous: false, vhomogeneous: false});
        this.buildFolderShortcuts(this.folderPlacesStack);

        this.treeRoots = Gio.ListStore.new(FolderNode);
        this.homeNode = new FolderNode(GLib.get_home_dir(), 'Inicio');
        this.filesystemNode = new FolderNode('/', 'Sistema de archivos');
        this.treeRoots.append(this.homeNode);
        this.treeRoots.append(this.filesystemNode);
        this.tree = Gtk.TreeListModel.new(this.treeRoots, false, false, node => {
            if (!node.children) node.children = Gio.ListStore.new(FolderNode);
            if (this.isTreeNavigationActive()) this.ensureSubfolders(node);
            return node.children;
        });
        this.treeSelection = Gtk.SingleSelection.new(this.tree);
        this.treeSelection.set_autoselect(false);
        this.treeSelection.set_can_unselect(true);
        this.treeSelection.set_selected(Gtk.INVALID_LIST_POSITION);
        this.treeSelection.connect('notify::selected-item', () => {
            const row = this.treeSelection.get_selected_item();
            if (!this.initializing && !this.syncingTree && row) this.openFolder(row.get_item().path, false);
        });
        const factory = this.createListFactory('tree');
        factory.connect('setup', (_f, item) => {
            const expander = new Gtk.TreeExpander();
            const content = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6});
            const icon = new Gtk.Image({icon_name: 'folder-symbolic', pixel_size: 16});
            const label = new Gtk.Label({xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.MIDDLE});
            content.append(icon);
            content.append(label);
            content._icon = icon;
            content._label = label;
            expander.set_child(content);
            item.set_child(expander);
            const menuClick = Gtk.GestureClick.new();
            menuClick.set_button(3);
            menuClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            const menuHandler = menuClick.connect('released', (gesture, _presses, x, y) => {
                const row = item.get_item();
                if (!row) return;
                this.showFileContextMenu(expander, x, y, [row.get_item().path]);
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            });
            expander.add_controller(menuClick);
            expander._controllerSignals = [[menuClick, menuHandler]];

        });
        factory.connect('bind', (_f, item) => {
            const row = item.get_item();
            const expander = item.get_child();
            expander.set_list_row(row);
            const node = row.get_item();
            const content = expander.get_child();
            content._label.set_label(node.name);
            content._label.set_tooltip_text(node.path);
            this.folderIconWidgets.delete(content._icon);
            if (node.path === GLib.get_home_dir() || node.path === '/') {
                this.setFolderIcon(content._icon, true, node.path === '/' ? 'drive-harddisk-symbolic' : 'user-home-symbolic');
            } else this.setFolderIcon(content._icon, true);
        });
        factory.connect('unbind', (_f, item) => {
            this.folderIconWidgets.delete(item.get_child().get_child()._icon);
        });
        this.folderList = new Gtk.ListView({model: this.treeSelection, factory});
        this.folderList.add_css_class('acdc-tree-list');
        this.folderList.connect('map', () => this.queueTreeReveal());
        this.folderList.set_hexpand(true);
        this.folderList.set_vexpand(true);
        this.folderList.set_hscroll_policy(Gtk.ScrollablePolicy.MINIMUM);
        const folderScroll = new Gtk.ScrolledWindow({child: this.folderList, vexpand: true, hexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER});
        this.folderScroll = folderScroll;
        const horizontalAdjustment = folderScroll.get_hadjustment();
        horizontalAdjustment.connect('value-changed', () => {
            if (horizontalAdjustment.get_value() !== 0) horizontalAdjustment.set_value(0);
        });
        const treePage = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        const back = new Gtk.Button({label: '← Accesos directos', halign: Gtk.Align.FILL,
            tooltip_text: 'Volver a lugares, accesos directos y discos sin recorrer el árbol'});
        back.add_css_class('flat');
        back.connect('clicked', () => {
            this.revealSerial++;
            this.folderPlacesStack.set_visible_child_name('shortcuts');
            this.updateShortcutSelection();
        });
        treePage.append(back);
        treePage.append(folderScroll);
        this.folderPlacesStack.add_named(treePage, 'tree');
        this.folderPlacesStack.set_visible_child_name('shortcuts');
        addPage(this.folderPlacesStack, 'Carpetas');
        const favBox = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4});
        this.favModel = new Gtk.StringList();
        this.favSelection = Gtk.SingleSelection.new(this.favModel);
        const favFactory = this.createListFactory('favorites');
        favFactory.connect('setup', (_f, item) => {
            const content = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 7,
                margin_start: 8, margin_end: 8, margin_top: 7, margin_bottom: 7});
            content._icon = new Gtk.Image();
            content.append(content._icon);
            const label = new Gtk.Label({xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.MIDDLE});
            content.append(label);
            content._label = label;
            item.set_child(content);
            const context = Gtk.GestureClick.new();
            context.set_button(3);
            context.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            const contextHandler = context.connect('released', (gesture, _presses, x, y) => {
                const index = item.get_position();
                if (index >= this.config.favorites.length) return;
                this.favSelection.set_selected(index);
                this.showFavoriteContextMenu(content, x, y, index);
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            });
            content.add_controller(context);
            content._controllerSignals = [[context, contextHandler]];
        });
        favFactory.connect('bind', (_f, item) => {
            const index = item.get_position();
            const label = item.get_child()._label;
            this.setFolderIcon(item.get_child()._icon, true, 'favorite-star');
            item.get_child()._icon.set_tooltip_text('Carpeta favorita');
            label.set_label(this.config.favorites[index].name);
            label.set_tooltip_text(this.config.favorites[index].path);
        });
        favFactory.connect('unbind', (_f, item) => this.folderIconWidgets.delete(item.get_child()._icon));
        this.favList = new Gtk.ListView({model: this.favSelection, factory: favFactory});
        this.favList.add_css_class('acdc-favorites-list');
        this.favList.connect('activate', (_list, index) => this.openFolder(this.config.favorites[index].path));
        const favoriteKeys = new Gtk.EventControllerKey();
        favoriteKeys.connect('key-pressed', (_keys, keyval) => {
            if (keyval !== Gdk.KEY_F2) return false;
            this.editFavorite();
            return true;
        });
        this.favList.add_controller(favoriteKeys);
        favBox.append(new Gtk.ScrolledWindow({child: this.favList, vexpand: true}));
        const favTools = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 3, margin_top: 5});
        favTools.add_css_class('acdc-favorite-tools');
        favTools.append(this.button('list-add-symbolic', 'Añadir carpeta actual', () => this.addFavorite()));
        const editFavorite = this.button('document-edit-symbolic', 'Editar favorito (F2)', () => this.editFavorite());
        const updateFavoriteEdit = () => editFavorite.set_sensitive(this.favSelection.get_selected() < this.config.favorites.length);
        this.favSelection.connect('notify::selected', updateFavoriteEdit);
        updateFavoriteEdit();
        favTools.append(editFavorite);
        favTools.append(this.button('list-remove-symbolic', 'Quitar favorito', () => this.changeFavorite('remove')));
        favTools.append(this.button('go-up-symbolic', 'Subir favorito', () => this.changeFavorite('up')));
        favTools.append(this.button('go-down-symbolic', 'Bajar favorito', () => this.changeFavorite('down')));
        favTools.append(this.button('view-sort-ascending-symbolic', 'Ordenar favoritos de A a Z', () => this.sortFavoritesAlphabetically()));
        favTools.append(this.button('document-open-symbolic', 'Importar bookmark.ini de XnView MP', () => this.importFavorites()));
        favTools.append(this.button('document-save-symbolic', 'Exportar favoritos como JSON', () => this.exportFavorites()));
        favBox.append(favTools);
        addPage(favBox, 'Favoritos', true);
        this.refreshFavorites();

        const searchBox = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8,
            margin_start: 8, margin_end: 8, margin_top: 12, margin_bottom: 12});
        searchBox.append(new Gtk.Label({label: 'FILTRAR CARPETA', xalign: 0,
            css_classes: ['acdc-sidebar-heading']}));
        this.searchEntry = new Gtk.SearchEntry({placeholder_text: 'Nombre o extensión'});
        this.searchEntry.connect('search-changed', () => this.searchFiltersChanged());
        this.searchEntry.connect('activate', () => this.startRecursiveSearch());
        searchBox.append(this.searchEntry);
        searchBox.append(new Gtk.Label({label: 'Tipo', xalign: 0, css_classes: ['acdc-field-label']}));
        this.searchType = Gtk.DropDown.new_from_strings(['Todo', 'Imágenes', 'Videos']);
        this.searchType.set_hexpand(true);
        this.searchType.connect('notify::selected', () => this.searchFiltersChanged());
        searchBox.append(this.searchType);
        searchBox.append(new Gtk.Label({label: 'Extensión', xalign: 0, css_classes: ['acdc-field-label']}));
        this.searchExtension = new Gtk.Entry({placeholder_text: 'p. ej. jpg o png'});
        this.searchExtension.connect('changed', () => this.searchFiltersChanged());
        searchBox.append(this.searchExtension);
        searchBox.append(new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL, margin_top: 5, margin_bottom: 3}));
        const sizeRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5});
        sizeRow.append(new Gtk.Label({label: 'Tamaño MB desde'}));
        this.searchMinSize = Gtk.SpinButton.new_with_range(0, 1000000, 1);
        this.searchMinSize.connect('value-changed', () => this.searchFiltersChanged());
        sizeRow.append(this.searchMinSize);
        searchBox.append(sizeRow);
        const maxSizeRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5});
        maxSizeRow.append(new Gtk.Label({label: 'Hasta (0 = sin límite)'}));
        this.searchMaxSize = Gtk.SpinButton.new_with_range(0, 1000000, 1);
        this.searchMaxSize.connect('value-changed', () => this.searchFiltersChanged());
        maxSizeRow.append(this.searchMaxSize);
        searchBox.append(maxSizeRow);
        const ageRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5});
        ageRow.append(new Gtk.Label({label: 'Modificado en últimos días (0 = cualquiera)', wrap: true, xalign: 0}));
        this.searchDays = Gtk.SpinButton.new_with_range(0, 36500, 1);
        this.searchDays.connect('value-changed', () => this.searchFiltersChanged());
        ageRow.append(this.searchDays);
        searchBox.append(ageRow);
        searchBox.append(new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL, margin_top: 5, margin_bottom: 3}));
        const widthRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5});
        widthRow.append(new Gtk.Label({label: 'Ancho mínimo (px)', hexpand: true, xalign: 0}));
        this.searchMinWidth = Gtk.SpinButton.new_with_range(0, 100000, 100);
        this.searchMinWidth.connect('value-changed', () => this.searchFiltersChanged());
        widthRow.append(this.searchMinWidth);
        searchBox.append(widthRow);
        const heightRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5});
        heightRow.append(new Gtk.Label({label: 'Alto mínimo (px)', hexpand: true, xalign: 0}));
        this.searchMinHeight = Gtk.SpinButton.new_with_range(0, 100000, 100);
        this.searchMinHeight.connect('value-changed', () => this.searchFiltersChanged());
        heightRow.append(this.searchMinHeight);
        searchBox.append(heightRow);
        searchBox.append(new Gtk.Label({label: 'Orientación', xalign: 0, css_classes: ['acdc-field-label']}));
        this.searchOrientation = Gtk.DropDown.new_from_strings(['Cualquiera', 'Horizontal', 'Vertical', 'Cuadrada']);
        this.searchOrientation.set_hexpand(true);
        this.searchOrientation.connect('notify::selected', () => this.searchFiltersChanged());
        searchBox.append(this.searchOrientation);
        const searchTools = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6, margin_top: 7});
        searchTools.append(this.button('system-search-symbolic', 'Buscar también en subcarpetas', () => this.startRecursiveSearch()));
        searchTools.append(this.button('process-stop-symbolic', 'Cancelar búsqueda', () => this.cancelRecursiveSearch()));
        searchTools.append(this.button('go-previous-symbolic', 'Volver a la carpeta abierta', () => this.openFolder(this.folder)));
        searchTools.append(this.button('folder-open-symbolic', 'Abrir carpeta del resultado', () => this.openResultLocation()));
        searchTools.append(this.button('document-properties-symbolic', 'Propiedades del resultado', () => this.showResultProperties()));
        searchBox.append(searchTools);
        this.searchStatus = new Gtk.Label({label: 'Combiná criterios y presioná Enter para incluir subcarpetas.',
            wrap: true, xalign: 0, margin_top: 6, css_classes: ['dim-label']});
        searchBox.append(this.searchStatus);
        const searchScroll = new Gtk.ScrolledWindow({child: searchBox, vexpand: true, hexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER});
        addPage(searchScroll, 'Buscar');
        this.sidebarTabs.connect('switch-page', (_tabs, _page, index) => {
            if (index === 0 && this.folderPlacesStack.get_visible_child_name() === 'tree')
                this.queueTreeReveal();
        });
    }

    isTreeNavigationActive() {
        return this.folderPlacesStack?.get_visible_child_name() === 'tree' &&
            this.sidebarTabs?.get_current_page() === 0;
    }

    showFolderTree() {
        this.log.event('tree-show-current-folder', {path: this.folder});
        this.sidebarTabs.set_current_page(0);
        this.folderPlacesStack.set_visible_child_name('tree');
        this.queueTreeReveal();
    }

    queueTreeReveal() {
        if (this.closing || this.treeRevealSource) return;
        // Notebook switch-page fires before current_page changes. Wait until
        // both the notebook page and the stack child have been mapped.
        this.treeRevealSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.treeRevealSource = 0;
            if (!this.closing && this.folderList.get_mapped() && this.isTreeNavigationActive())
                this.revealFolderInTree(this.folder);
            return GLib.SOURCE_REMOVE;
        });
    }

    buildFolderShortcuts(stack) {
        const page = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 5});
        this.shortcutModel = new Gtk.StringList();
        this.shortcutSelection = new Gtk.SingleSelection({model: this.shortcutModel,
            autoselect: false, can_unselect: true});
        this.shortcutEntries = [];
        const factory = this.createListFactory('shortcuts');
        factory.connect('setup', (_factory, item) => {
            const row = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 9,
                margin_start: 8, margin_end: 8, margin_top: 3, margin_bottom: 3});
            row._icon = new Gtk.Image();
            row._label = new Gtk.Label({xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END});
            row.append(row._icon); row.append(row._label);
            item.set_child(row);
            const click = Gtk.GestureClick.new();
            click.set_button(3);
            click.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            const clickHandler = click.connect('released', (gesture, _presses, x, y) => {
                const entry = this.shortcutEntries[item.get_position()];
                if (!entry?.path) return;
                this.showFileContextMenu(row, x, y, [entry.path]);
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            });
            row.add_controller(click);
            row._controllerSignals = [[click, clickHandler]];
        });
        factory.connect('bind', (_factory, item) => {
            const row = item.get_child();
            const entry = this.shortcutEntries[item.get_position()];
            this.folderIconWidgets.delete(row._icon);
            const heading = !entry.path;
            item.set_selectable(!heading); item.set_activatable(!heading);
            row._icon.set_visible(!heading);
            row._label.set_label(entry.name);
            row.set_tooltip_text(entry.path || null);
            if (heading) row.add_css_class('acdc-place-heading');
            else {
                row.remove_css_class('acdc-place-heading');
                const themedNames = entry.gicon instanceof Gio.ThemedIcon ? entry.gicon.get_names() : null;
                const usable = entry.gicon && (themedNames ? themedNames.some(name => Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).has_icon(name)) :
                    !(entry.gicon instanceof Gio.FileIcon) || entry.gicon.get_file().query_exists(null));
                if (usable && !CUSTOM_ICON_THEMES.has(this.config.theme)) {
                    row._icon.set_from_gicon(entry.gicon);
                    row._icon.set_pixel_size(this.config.folderIconSize);
                } else this.setFolderIcon(row._icon, true, entry.gicon ? 'drive-harddisk-symbolic' : entry.icon || null);
            }
        });
        factory.connect('unbind', (_factory, item) => this.folderIconWidgets.delete(item.get_child()._icon));
        this.shortcutView = new Gtk.ListView({model: this.shortcutSelection, factory,
            single_click_activate: true, vexpand: true, hexpand: true});
        this.shortcutView.add_css_class('acdc-shortcuts-list');
        this.shortcutView.connect('activate', (_view, index) => {
            const entry = this.shortcutEntries[index];
            if (entry?.path) this.openFolder(entry.path);
        });
        page.append(new Gtk.ScrolledWindow({child: this.shortcutView, vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.NEVER}));
        const add = new Gtk.Button({label: 'Crear acceso a esta carpeta', tooltip_text: 'Agregar la carpeta abierta a los accesos de Carpetas'});
        add.add_css_class('flat');
        add.connect('clicked', () => this.addFolderShortcut(this.folder));
        page.append(add);
        const tree = new Gtk.Button({label: 'Mostrar árbol de carpetas', tooltip_text: 'Cargar el árbol completo solo cuando lo necesites'});
        tree.add_css_class('flat');
        tree.connect('clicked', () => this.showFolderTree());
        page.append(tree);
        stack.add_named(page, 'shortcuts');
        this.volumeMonitor = Gio.VolumeMonitor.get();
        this.volumeMonitorSignals = ['mount-added', 'mount-removed', 'mount-changed'].map(signal =>
            this.volumeMonitor.connect(signal, () => { if (!this.closing) this.refreshShortcuts(); }));
        this.refreshShortcuts();
    }

    refreshShortcuts() {
        if (!this.shortcutModel || this.closing) return;
        const entries = [{name: 'Lugares'}];
        const seen = new Set();
        const add = (name, path, icon = null, extra = {}) => {
            if (!path || seen.has(path)) return;
            seen.add(path); entries.push({name, path, icon, ...extra});
        };
        add('Inicio', GLib.get_home_dir(), 'user-home-symbolic');
        for (const [directory, name] of [
            [GLib.UserDirectory.DIRECTORY_DESKTOP, 'Escritorio'],
            [GLib.UserDirectory.DIRECTORY_DOCUMENTS, 'Documentos'],
            [GLib.UserDirectory.DIRECTORY_DOWNLOAD, 'Descargas'],
            [GLib.UserDirectory.DIRECTORY_PICTURES, 'Imágenes'],
            [GLib.UserDirectory.DIRECTORY_MUSIC, 'Música'],
            [GLib.UserDirectory.DIRECTORY_VIDEOS, 'Videos']])
            add(name, GLib.get_user_special_dir(directory));
        if (this.config.folderShortcuts.length) {
            entries.push({name: 'Accesos directos'});
            for (const shortcut of this.config.folderShortcuts)
                entries.push({name: shortcut.name, path: shortcut.path, shortcut});
        }
        entries.push({name: 'Dispositivos'});
        add('Sistema de archivos', '/', 'drive-harddisk-symbolic');
        for (const mount of this.volumeMonitor.get_mounts())
            add(mount.get_name(), mount.get_root().get_path(), null, {gicon: mount.get_icon()});
        this.shortcutEntries = entries;
        this.shortcutModel.splice(0, this.shortcutModel.get_n_items(), entries.map(e => e.name));
        this.updateShortcutSelection();
    }

    addFolderShortcut(path) {
        if (!path || this.config.folderShortcuts.some(entry => entry.path === path)) return;
        this.config.folderShortcuts.push({name: path === '/' ? 'Sistema de archivos' : GLib.path_get_basename(path), path});
        this.save();
        this.refreshShortcuts();
    }

    changeFolderShortcut(path, action) {
        const entries = this.config.folderShortcuts;
        const index = entries.findIndex(entry => entry.path === path);
        if (index < 0) return;
        if (action === 'remove') entries.splice(index, 1);
        else {
            const target = index + (action === 'up' ? -1 : 1);
            if (target < 0 || target >= entries.length) return;
            [entries[index], entries[target]] = [entries[target], entries[index]];
        }
        this.save();
        this.refreshShortcuts();
    }

    updateShortcutSelection() {
        if (!this.shortcutSelection || !this.folder) return;
        let best = -1;
        for (let index = 0; index < this.shortcutEntries.length; index++) {
            const entry = this.shortcutEntries[index];
            if (!entry.path) continue;
            if (this.folder === entry.path || entry.path === '/' || this.folder.startsWith(`${entry.path}/`)) {
                if (best < 0 || entry.path.length > this.shortcutEntries[best].path.length ||
                    (entry.shortcut && entry.path === this.folder)) best = index;
            }
        }
        this.shortcutSelection.set_selected(best < 0 ? Gtk.INVALID_LIST_POSITION : best);
    }

    buildGrid(paned) {
        const area = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0});
        area.add_css_class('acdc-browser-area');
        paned.set_end_child(area);
        const controls = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 12,
            margin_start: 0, margin_end: 0, margin_top: 0, margin_bottom: 0});
        const commands = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
            hexpand: true, halign: Gtk.Align.END, valign: Gtk.Align.CENTER});
        commands.add_css_class('acdc-command-groups');
        const trailingCommands = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
            valign: Gtk.Align.CENTER, halign: Gtk.Align.END});
        const fileCommands = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 4});
        controls.add_css_class('acdc-browser-toolbar');
        this.countLabel = new Gtk.Label({label: `0 elementos · ${GLib.format_size(0)}`, xalign: 0, hexpand: false,
            ellipsize: Pango.EllipsizeMode.END, max_width_chars: 34,
            css_classes: ['acdc-browser-count']});
        controls.append(this.countLabel);
        this.currentFolderStar = new Gtk.Image({gicon: this.cachedFolderIcon('favorite-star'), pixel_size: 18,
            visible: false, tooltip_text: 'Esta carpeta está en Favoritos'});
        this.currentFolderStar._acdcActionIcon = 'favorite-star';
        controls.append(this.currentFolderStar);
        const menuModel = new Gio.Menu();
        const actionGroup = new Gio.SimpleActionGroup();
        let menuSection = new Gio.Menu();
        menuModel.append_section(null, menuSection);
        const popover = Gtk.PopoverMenu.new_from_model(menuModel);
        popover.set_has_arrow(false);
        popover.add_css_class('acdc-context-menu');
        this.sizeMenuToContents(popover);
        popover.insert_action_group('organize', actionGroup);
        const actionMenu = new Gtk.MenuButton({label: 'Organizar', popover});
        let menuId = 0;
        const addAction = (label, callback) => {
            const name = `item${menuId++}`;
            const action = new Gio.SimpleAction({name});
            action.connect('activate', () => { popover.popdown(); callback(); });
            actionGroup.add_action(action);
            menuSection.append(label, `organize.${name}`);
            return action;
        };
        const separate = () => {
            menuSection = new Gio.Menu();
            menuModel.append_section(null, menuSection);
        };
        fileCommands.append(actionMenu);
        addAction('Crear carpeta…', () => this.createFolder());
        this.pasteAction = addAction('Pegar aquí', () => this.pasteFiles(this.folder));
        this.pasteAction.set_enabled(this.canPasteFiles());
        separate();
        addAction('Copiar selección…', () => this.chooseTransferDestination('copy'));
        addAction('Mover selección…', () => this.chooseTransferDestination('move'));
        addAction('Renombrar elemento…', () => this.renameSelected());
        this.cancelOperationAction = addAction('Cancelar operación', () => this.cancelFileOperation());
        this.cancelOperationAction.set_enabled(false);
        addAction('Enviar a la papelera…', () => this.trashSelected());
        separate();
        addAction('Editar imagen con…', () => {
            const paths = this.selectedPaths();
            if (paths.length === 1 && this.kindOf(paths[0]) === 'image') this.editExternally(paths[0], true);
            else this.showMessage('Editar con…', 'Seleccioná una única imagen.');
        });
        addAction('Usar imagen como portada…', () => this.setFolderCover());
        addAction('Quitar portada', () => this.clearFolderCover());
        fileCommands.append(this.buildSortMenu());
        this.quickFolderSearch = new Gtk.SearchEntry({placeholder_text: 'Filtro rápido de carpetas',
            tooltip_text: 'Encontrar subcarpetas por nombre en la carpeta abierta. Enter abre la primera coincidencia; Esc limpia el filtro.'});
        this.quickFolderSearch.set_size_request(190, -1);
        this.quickFolderSearch.connect('search-changed', () => this.updateQuickFolderFilter());
        this.quickFolderSearch.connect('activate', () => this.openQuickFolderMatch());
        this.quickFolderSearch.connect('stop-search', () => {
            this.quickFolderSearch.set_text('');
            this.updateQuickFolderFilter();
        });
        commands.append(this.quickFolderSearch);
        this.onlyFavoritesButton = new Gtk.ToggleButton({label: 'Solo Favoritos', sensitive: false,
            tooltip_text: 'Mostrar solo las carpetas favoritas de esta ubicación'});
        this.onlyFavoritesButton.connect('toggled', button => {
            this.onlyFavoriteFolders = button.get_active();
            this.refreshGrid();
        });
        commands.append(this.onlyFavoritesButton);
        commands.append(fileCommands);
        const mediaFilter = Gtk.DropDown.new_from_strings(['Fotos y videos', 'Fotos', 'Videos', 'Todo']);
        this.mediaFilterControl = mediaFilter;
        mediaFilter.set_selected(['all', 'image', 'video', 'everything'].indexOf(this.config.mediaFilter));
        mediaFilter.set_tooltip_text('Filtrar miniaturas por tipo de archivo');
        mediaFilter.connect('notify::selected', () =>
            this.setMediaFilter(['all', 'image', 'video', 'everything'][mediaFilter.get_selected()]));
        commands.append(mediaFilter);
        this.thumbnailControls = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 7});
        this.thumbnailControls.append(this.actionImage('view-grid-symbolic', 14));
        this.thumbnailControls.set_tooltip_text('Tamaño de las miniaturas');
        const scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 72, MAX_THUMBNAIL_SIZE, 8);
        this.thumbnailScale = scale;
        scale.set_value(this.config.thumbnailSize);
        scale.set_size_request(96, -1);
        scale.connect('value-changed', () => this.setThumbnailSize(scale.get_value()));
        this.thumbnailControls.append(scale);
        trailingCommands.append(this.thumbnailControls);
        const commandScroll = new Gtk.ScrolledWindow({child: commands, hexpand: true,
            vexpand: false, propagate_natural_height: true,
            hscrollbar_policy: Gtk.PolicyType.AUTOMATIC, vscrollbar_policy: Gtk.PolicyType.NEVER});
        commandScroll.add_css_class('acdc-command-scroll');
        controls.append(commandScroll);
        controls.append(trailingCommands);
        area.append(controls);
        this.gridModel = new Gtk.StringList();
        this.browserSortOptions = {by: this.config.sortBy, descending: this.config.sortDescending,
            foldersFirst: this.config.foldersFirst, metadata: this.fileMetadata || new Map(),
            kindOf: path => this.kindOf(path)};
        this.sorter = Gtk.CustomSorter.new((left, right) => {
            const order = compareBrowserPaths(left.get_string(), right.get_string(), this.browserSortOptions);
            return order < 0 ? Gtk.Ordering.SMALLER : order > 0 ? Gtk.Ordering.LARGER : Gtk.Ordering.EQUAL;
        });
        this.sortedModel = new Gtk.SortListModel({model: this.gridModel});
        this.sortedModel.connect('items-changed', () => { this.mediaSequence = null; });
        this.gridThumbRows = new Set();
        this.listThumbRows = new Set();
        this.browserThumbRequests = new Map();
        const selection = Gtk.MultiSelection.new(this.sortedModel);
        this.gridSelection = selection;
        selection.connect('selection-changed', () => this.updateGridStatus());
        const factory = this.createListFactory('grid');
        factory.connect('setup', (_f, item) => {
            const cell = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4,
                margin_start: 2, margin_end: 2, margin_top: 2, margin_bottom: 2,
                css_classes: ['acdc-grid-cell']});
            const thumb = new Gtk.Stack({css_classes: ['acdc-thumbnail']});
            const picture = new Gtk.Picture({can_shrink: true, content_fit: Gtk.ContentFit.CONTAIN});
            const preview = new Gtk.Overlay({child: picture});
            const folderBadge = new Gtk.Image({halign: Gtk.Align.START, valign: Gtk.Align.END,
                margin_start: 6, margin_bottom: 6, can_target: false, css_classes: ['acdc-folder-preview-badge']});
            preview.add_overlay(folderBadge);
            const icon = Gtk.Image.new_from_icon_name('image-x-generic-symbolic');
            icon.set_pixel_size(80);
            thumb.add_named(icon, 'icon');
            thumb.add_named(preview, 'picture');
            const label = new Gtk.Label({xalign: 0.5, ellipsize: Pango.EllipsizeMode.MIDDLE,
                css_classes: ['acdc-file-name']});
            const thumbOverlay = new Gtk.Overlay({child: thumb});
            const favoriteBadge = this.favoriteBadge(18);
            favoriteBadge.set_valign(Gtk.Align.START);
            favoriteBadge.set_margin_top(6);
            favoriteBadge.set_margin_bottom(0);
            favoriteBadge.set_margin_end(6);
            thumbOverlay.add_overlay(favoriteBadge);
            const folderCount = new Gtk.Label({halign: Gtk.Align.END, valign: Gtk.Align.END,
                margin_end: 6, margin_bottom: 6, can_target: false, visible: false,
                css_classes: ['acdc-folder-file-count']});
            thumbOverlay.add_overlay(folderCount);
            cell.append(thumbOverlay);
            cell.append(label);
            cell._thumb = thumb;
            cell._picture = picture;
            cell._folderBadge = folderBadge;
            cell._folderCount = folderCount;
            cell._favoriteBadge = favoriteBadge;
            cell._icon = icon;
            cell._label = label;
            item.set_child(cell);
            const contextClick = Gtk.GestureClick.new();
            contextClick.set_button(3);
            contextClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            const contextHandler = contextClick.connect('released', (gesture, _presses, x, y) => {
                if (!cell._path) return;
                this.showBrowserContextMenu(cell, cell._position, x, y);
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            });
            cell.add_controller(contextClick);
            cell._controllerSignals = [[contextClick, contextHandler]];
            const fullscreenClick = Gtk.GestureClick.new();
            fullscreenClick.set_button(2);
            fullscreenClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            const fullscreenHandler = fullscreenClick.connect('released', (gesture) => {
                if (cell._path) this.openPathFullscreen(cell._path);
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            });
            cell.add_controller(fullscreenClick);
            cell._controllerSignals.push([fullscreenClick, fullscreenHandler]);

            item._positionHandler = item.connect('notify::position', listItem => {
                cell._position = listItem.get_position();
                this.scheduleBrowserThumbnails();
            });
        });
        factory.connect('bind', (_f, item) => {
            const path = item.get_item().get_string();
            const cell = item.get_child();

            const kind = this.kindOf(path);
            cell._path = path;
            cell._isFolder = kind === 'folder';
            this.showFolderFileCount(cell, cell._isFolder ? this.cachedFolderFileCount(path) : null);
            this.updateFolderFavoriteBadge(cell);
            cell._position = item.get_position();
            this.gridThumbRows.add(cell);
            cell._picture.set_paintable(null);
            this.folderIconWidgets.delete(cell._icon);
            this.folderIconWidgets.delete(cell._folderBadge);
            cell._folderBadge.set_visible(kind === 'folder');
            if (kind === 'folder') this.setFolderIcon(cell._folderBadge, true);
            if (kind === 'folder') this.setFolderIcon(cell._icon);
            else cell._icon.set_from_icon_name(kind === 'video' ? 'video-x-generic-symbolic' : kind === 'image' ? 'image-x-generic-symbolic' : 'text-x-generic-symbolic');
            this.sizeGridCell(cell);
            cell._thumb.set_visible_child_name('icon');
            cell._label.set_label(GLib.path_get_basename(path));
            cell._label.set_tooltip_text(path);
            const {source: thumbPath, kind: thumbKind} = this.browserThumbnailSource(path, kind);
            cell._thumbnailPath = thumbPath;
            if (cell._thumbnailPath) {
                const cached = this.thumbs.cached(thumbPath, this.browserThumbnailPixels(), thumbKind);
                if (cached) this.showBrowserThumbnail('grid', cell, cached);
            }
            this.scheduleBrowserThumbnails();
        });
        factory.connect('unbind', (_f, item) => {
            const cell = item.get_child();
            this.folderIconWidgets.delete(cell._icon);
            this.folderIconWidgets.delete(cell._folderBadge);
            cell._path = null;
            cell._isFolder = false;
            this.showFolderFileCount(cell, null);
            cell._favoriteBadge.set_visible(false);
            cell._thumbnailPath = null;
            cell._position = -1;
            cell._picture.set_paintable(null);
            cell._thumb.set_visible_child_name('icon');
            this.gridThumbRows.delete(cell);
            this.scheduleBrowserThumbnails();
        });
        const grid = new Gtk.GridView({model: this.config.browserView === 'grid' ? selection : null, factory, max_columns: Math.max(1, Math.min(12, Math.floor(900 / (this.config.thumbnailSize + 24)))), min_columns: 1, enable_rubberband: true});
        grid.add_css_class('acdc-grid');
        grid.connect('activate', (_grid, pos) => {
            const path = this.sortedModel.get_item(pos).get_string();
            const kind = this.kindOf(path);
            if (kind === 'folder') this.openFolder(path);
            else if (kind === 'image') this.openViewer(path);
            else if (kind === 'video') this.openVideo(path);
            else if (kind === 'other') this.openOtherFile(path);
        });
        this.fileViews = new Gtk.Stack({vexpand: true, hexpand: true});
        this.gridScroll = new Gtk.ScrolledWindow({child: grid, vexpand: true, hexpand: true});
        this.gridView = grid;
        this.watchBrowserScroll(this.gridScroll);
        this.gridScroll.get_vadjustment().connect('value-changed', () => this.scheduleBrowserThumbnails());
        this.gridScroll.get_vadjustment().connect('changed', () => this.updateGridColumnLimit());
        this.gridScroll.get_hadjustment().connect('changed', () => this.updateGridColumnLimit());
        this.gridScroll.connect('map', () => {
            this.updateGridColumnLimit();
            if (this.config.browserView === 'grid' && this.pendingBrowserFolder) this.resetBrowserScroll();
            this.scheduleBrowserThumbnails();
        });
        this.gridScroll.connect('notify::scale-factor', () => this.scheduleBrowserThumbnails());
        this.fileViews.add_titled(this.gridScroll, 'grid', 'Miniaturas');
        this.fileViews.add_titled(this.buildListView(selection), 'list', 'Lista');
        this.fileViews.set_visible_child_name(this.config.browserView);
        const viewSwitcher = new Gtk.StackSwitcher({stack: this.fileViews});
        viewSwitcher.add_css_class('acdc-view-switcher');
        trailingCommands.append(viewSwitcher);
        this.fileViews.connect('notify::visible-child-name', () => {
            const view = this.fileViews.get_visible_child_name();
            if (view === 'grid' || view === 'list') this.setBrowserView(view);
        });
        this.thumbnailControls.set_visible(this.config.browserView === 'grid');
        this.browserStack = new Gtk.Stack({vexpand: true, hexpand: true});
        this.browserStack.add_named(this.fileViews, 'files');
        const emptyState = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 14,
            halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER,
            margin_start: 24, margin_end: 24});
        emptyState.append(new Gtk.Image({icon_name: 'folder-open-symbolic', pixel_size: 54,
            css_classes: ['acdc-empty-icon']}));
        this.emptyLabel = new Gtk.Label({label: 'Cargando carpeta…', wrap: true,
            halign: Gtk.Align.CENTER, justify: Gtk.Justification.CENTER,
            css_classes: ['acdc-empty-text']});
        emptyState.append(this.emptyLabel);
        this.browserStack.add_named(emptyState, 'empty');
        area.append(this.browserStack);
        const backgroundClick = new Gtk.GestureClick({button: 3});
        backgroundClick.connect('released', (gesture, _presses, x, y) => {
            for (let widget = this.browserStack.pick(x, y, Gtk.PickFlags.DEFAULT);
                widget && widget !== this.browserStack; widget = widget.get_parent()) {
                if (widget._path || widget instanceof Gtk.Button || widget instanceof Gtk.Scrollbar) return;
            }
            if (!this.folder) return;
            this.showFileContextMenu(this.browserStack, x, y, [this.folder], null, null, true);
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
        });
        this.browserStack.add_controller(backgroundClick);
        this.operationStatus = new Gtk.Label({label: 'Listo', xalign: 0, ellipsize: Pango.EllipsizeMode.MIDDLE,
            css_classes: ['acdc-statusbar']});
        area.append(this.operationStatus);
    }

    buildListView(selection) {
        const pane = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0});
        const header = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
            margin_start: 12, margin_end: 12, css_classes: ['acdc-list-header']});
        this.sortHeaderButtons = {};
        const addHeader = (key, width = -1, expand = false) => {
            const button = new Gtk.Button({halign: Gtk.Align.FILL,
                hexpand: expand, width_request: width});
            button.add_css_class('flat');
            if (key === 'name') button.set_margin_start(54);
            const title = new Gtk.Label({xalign: 0, hexpand: true});
            button.set_child(title);
            button.connect('clicked', () => this.setBrowserSort(key,
                this.config.sortBy === key ? !this.config.sortDescending : key === 'modified' || key === 'size'));
            this.sortHeaderButtons[key] = title;
            header.append(button);
        };
        addHeader('name', -1, true);
        addHeader('type', 96);
        addHeader('size', 96);
        addHeader('modified', 160);
        this.updateSortHeaders();
        pane.append(header);

        const factory = this.createListFactory('list');
        factory.connect('setup', (_factory, item) => {
            const row = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
                margin_start: 12, margin_end: 12, margin_top: 4, margin_bottom: 4,
                css_classes: ['acdc-list-row']});
            const nameCell = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 10,
                hexpand: true});
            const preview = new Gtk.Stack({css_classes: ['acdc-list-preview']});
            preview.set_size_request(44, 44);
            const icon = Gtk.Image.new_from_icon_name('image-x-generic-symbolic');
            icon.set_pixel_size(26);
            const picture = new Gtk.Picture({can_shrink: true, content_fit: Gtk.ContentFit.CONTAIN});
            preview.add_named(icon, 'icon');
            preview.add_named(picture, 'picture');
            const previewOverlay = new Gtk.Overlay({child: preview});
            const favoriteBadge = this.favoriteBadge(14);
            favoriteBadge.set_margin_end(0);
            favoriteBadge.set_margin_bottom(0);
            previewOverlay.add_overlay(favoriteBadge);
            nameCell.append(previewOverlay);
            const name = new Gtk.Label({xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.MIDDLE,
                css_classes: ['acdc-file-name']});
            nameCell.append(name);
            row.append(nameCell);
            const field = width => {
                const label = new Gtk.Label({xalign: 0, width_request: width,
                    ellipsize: Pango.EllipsizeMode.END});
                row.append(label);
                return label;
            };
            row._preview = preview;
            row._favoriteBadge = favoriteBadge;
            row._icon = icon;
            row._picture = picture;
            row._name = name;
            row._type = field(96);
            row._size = field(96);
            row._modified = field(160);
            item.set_child(row);
            const contextClick = Gtk.GestureClick.new();
            contextClick.set_button(3);
            contextClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
            const contextHandler = contextClick.connect('released', (gesture, _presses, x, y) => {
                if (!row._path) return;
                this.showBrowserContextMenu(row, row._position, x, y);
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            });
            row.add_controller(contextClick);
            row._controllerSignals = [[contextClick, contextHandler]];

            item._positionHandler = item.connect('notify::position', listItem => {
                row._position = listItem.get_position();
                this.scheduleBrowserThumbnails();
            });
        });
        factory.connect('bind', (_factory, item) => {
            const path = item.get_item().get_string();
            const row = item.get_child();

            const kind = this.kindOf(path);
            const metadata = this.fileMetadata?.get(path) || {};
            row._path = path;
            row._isFolder = kind === 'folder';
            this.updateFolderFavoriteBadge(row);
            row._position = item.get_position();
            this.listThumbRows.add(row);
            row._name.set_label(GLib.path_get_basename(path));
            row._name.set_tooltip_text(path);
            row._type.set_label(kind === 'folder' ? 'Carpeta' : kind === 'video' ? 'Video' : kind === 'image' ? 'Imagen' : 'Archivo');
            row._size.set_label(kind === 'folder' || metadata.size == null ? '—' : GLib.format_size(metadata.size));
            row._modified.set_label(metadata.modified == null ? '—' :
                GLib.DateTime.new_from_unix_local(metadata.modified).format('%d/%m/%Y %H:%M'));
            this.folderIconWidgets.delete(row._icon);
            if (kind === 'folder') this.setFolderIcon(row._icon);
            else row._icon.set_from_icon_name(kind === 'video' ? 'video-x-generic-symbolic' : kind === 'image' ? 'image-x-generic-symbolic' : 'text-x-generic-symbolic');
            row._picture.set_paintable(null);
            row._preview.set_visible_child_name('icon');
            const {source: previewPath, kind: thumbKind} = this.browserThumbnailSource(path, kind);
            row._thumbnailPath = previewPath;
            if (row._thumbnailPath) {
                const cached = this.thumbs.cached(previewPath, 88, thumbKind);
                if (cached) this.showBrowserThumbnail('list', row, cached);
            }
            this.scheduleBrowserThumbnails();
        });
        factory.connect('unbind', (_factory, item) => {
            const row = item.get_child();
            this.folderIconWidgets.delete(row._icon);
            row._path = null;
            row._isFolder = false;
            row._favoriteBadge.set_visible(false);
            row._thumbnailPath = null;
            row._position = -1;
            row._picture.set_paintable(null);
            row._preview.set_visible_child_name('icon');
            this.listThumbRows.delete(row);
            this.scheduleBrowserThumbnails();
        });
        const list = new Gtk.ListView({model: this.config.browserView === 'list' ? selection : null, factory, show_separators: true});
        list.add_css_class('acdc-details-list');
        list.connect('activate', (_list, position) => {
            const path = this.sortedModel.get_item(position).get_string();
            const kind = this.kindOf(path);
            if (kind === 'folder') this.openFolder(path);
            else if (kind === 'image') this.openViewer(path);
            else if (kind === 'video') this.openVideo(path);
            else if (kind === 'other') this.openOtherFile(path);
        });
        this.listScroll = new Gtk.ScrolledWindow({child: list, vexpand: true, hexpand: true});
        this.listView = list;
        this.watchBrowserScroll(this.listScroll);
        this.listScroll.get_vadjustment().connect('value-changed', () => this.scheduleBrowserThumbnails());
        this.listScroll.connect('map', () => {
            if (this.config.browserView === 'list' && this.pendingBrowserFolder) this.resetBrowserScroll();
            this.scheduleBrowserThumbnails();
        });
        pane.append(this.listScroll);
        return pane;
    }

    sizeGridCell(cell) {
        const size = this.config.thumbnailSize;
        cell._thumb.set_size_request(size, this.gridThumbnailSize || size);
        cell._icon.set_pixel_size(Math.min(cell._isFolder ? 96 : 72, Math.max(40, Math.round(size * 0.55))));
        cell._label.set_width_chars(Math.max(10, Math.round(size / 9)));
    }

    updateGridColumnLimit() {
        const width = this.gridScroll?.get_width() || 0;
        if (!width || !this.gridView) return;
        const columns = Math.max(1, Math.min(12, Math.floor((width - 8) / (this.config.thumbnailSize + 24))));
        if (this.gridView.get_max_columns() !== columns) this.gridView.set_max_columns(columns);
        const size = Math.max(this.config.thumbnailSize, Math.floor((width - 8) / columns) - 8);
        if (size === this.gridThumbnailSize && this.gridRequestedSize === this.config.thumbnailSize) return;
        this.gridRequestedSize = this.config.thumbnailSize;
        this.gridThumbnailSize = size;
        for (const row of this.gridThumbRows) this.sizeGridCell(row);
        this.scheduleBrowserThumbnails();
    }

    browserThumbnailPixels() {
        // GTK dimensions are logical pixels. Decode only enough for the current
        // display, with small size buckets to avoid regenerating on every resize.
        const scale = Math.max(1, this.gridScroll?.get_scale_factor?.() || 1);
        const pixels = (this.gridThumbnailSize || this.config.thumbnailSize) * scale;
        return Math.min(MAX_THUMBNAIL_SIZE * 2, Math.ceil(pixels / 32) * 32);
    }

    showBrowserThumbnail(view, row, texture) {
        row._picture.set_paintable(texture);
        if (view === 'grid') row._thumb.set_visible_child_name('picture');
        else row._preview.set_visible_child_name('picture');
    }

    browserThumbnailSource(path, kind) {
        const cover = kind === 'folder' ? this.config.folderCovers[path] : null;
        if (cover && GLib.file_test(cover, GLib.FileTest.IS_REGULAR)) return {source: cover, kind: 'image'};
        return {source: path, kind};
    }

    setThumbnailBackend(value) {
        if (!['classic', 'libvips'].includes(value) || this.config.thumbnailBackend === value) return;
        this.clearBrowserThumbnailRequests();
        this.config.thumbnailBackend = value;
        this.thumbs.setBackend(value);
        this.refreshGrid();
        this.save();
    }

    scheduleBrowserThumbnails() {
        if (this.closing || !this.browserThumbRequests || !this.fileViews) return;
        // Hundreds of bind/position signals can arrive in a single GTK layout pass.
        const now = GLib.get_monotonic_time();
        if (this.thumbnailUpdateSource && now - this.lastThumbnailSchedule < 16000) return;
        this.lastThumbnailSchedule = now;
        if (this.thumbnailUpdateSource) GLib.Source.remove(this.thumbnailUpdateSource);
        this.thumbnailUpdateSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 45, () => {
            this.thumbnailUpdateSource = 0;
            this.updateBrowserThumbnails();
            return GLib.SOURCE_REMOVE;
        });
    }

    clearBrowserThumbnailRequests() {
        if (this.thumbnailUpdateSource) {
            GLib.Source.remove(this.thumbnailUpdateSource);
            this.thumbnailUpdateSource = 0;
        }
        const owners = new Set();
        for (const request of this.browserThumbRequests?.values() || []) owners.add(request.owner);
        if (owners.size) this.thumbs.cancelOwners(owners);
        this.browserThumbRequests?.clear();
        this.updateFolderCountTargets([]);
    }

    updateBrowserThumbnails() {
        const browserView = this.notebook.get_current_page() === 0 ? this.fileViews.get_visible_child_name() : null;
        const view = this.window.is_active ? browserView : null;
        const rows = browserView === 'grid' ? this.gridThumbRows : this.listThumbRows;
        const scroll = browserView === 'grid' ? this.gridScroll : this.listScroll;
        const visible = [];
        const visibleRows = new Set();
        const itemCount = this.sortedModel.get_n_items();
        const ordered = this.sortedModel.get_sorter() ? null : this.visible;
        const pathAt = index => ordered ? ordered[index] : this.sortedModel.get_item(index)?.get_string();
        const height = scroll?.get_height() || 0;
        if (browserView && height > 0) {
            for (const row of rows) {
                if (!row._path || !row.get_mapped()) continue;
                if (row._position < 0 || row._position >= itemCount) continue;
                if (pathAt(row._position) !== row._path) continue;
                const [ok, bounds] = row.compute_bounds(scroll);
                if (!ok) continue;
                if (bounds.get_y() < height && bounds.get_y() + bounds.get_height() > 0) {
                    visible.push(row._position);
                    visibleRows.add(row);
                }
            }
        }
        this.updateFolderCountTargets(view === 'grid' ? visibleRows : []);
        const desired = new Map();
        if (view && visible.length) {
            const first = Math.min(...visible);
            const last = Math.max(...visible);
            const positions = [...new Set(visible)];
            for (let offset = 1; offset <= 6; offset++) {
                if (first - offset >= 0) positions.push(first - offset);
                if (last + offset < itemCount) positions.push(last + offset);
            }
            const size = view === 'grid' ? this.browserThumbnailPixels() : 88;
            for (const position of positions) {
                const path = pathAt(position);
                if (!path) continue;
                const kind = this.kindOf(path);
                const {source, kind: thumbKind} = this.browserThumbnailSource(path, kind);
                if (!['image', 'video', 'folder'].includes(thumbKind)) continue;
                const key = `${view}\u0000${thumbKind}\u0000${size}\u0000${source}`;
                desired.set(key, {view, source, kind: thumbKind, size});
            }
        }
        const retained = new Set([...desired.values()].map(request => request.source));
        for (const [rowView, boundRows] of [['grid', this.gridThumbRows], ['list', this.listThumbRows]])
            for (const row of boundRows)
                if (row._picture.get_paintable() &&
                    !(rowView === browserView && !view && visibleRows.has(row)) &&
                    (rowView !== view || !retained.has(row._thumbnailPath))) {
                    row._picture.set_paintable(null);
                    (rowView === 'grid' ? row._thumb : row._preview).set_visible_child_name('icon');
                }
        const obsolete = new Set();
        for (const [key, request] of this.browserThumbRequests)
            if (!desired.has(key)) {
                obsolete.add(request.owner);
                this.browserThumbRequests.delete(key);
            }
        if (obsolete.size) this.thumbs.cancelOwners(obsolete);
        for (const [key, request] of desired) {
            if (this.browserThumbRequests.has(key)) continue;
            const owner = {};
            this.browserThumbRequests.set(key, {owner});
            this.thumbs.request(request.source, request.size, texture => {
                if (!texture || this.browserThumbRequests.get(key)?.owner !== owner) return;
                const boundRows = request.view === 'grid' ? this.gridThumbRows : this.listThumbRows;
                for (const row of boundRows)
                    if (row._thumbnailPath === request.source)
                        this.showBrowserThumbnail(request.view, row, texture);
            }, false, request.kind, '', owner);
        }
    }

    showFolderFileCount(row, count) {
        count ??= null;
        if (row._shownFolderFileCount === count) return;
        row._shownFolderFileCount = count;
        const badge = row._folderCount;
        badge.set_visible(count !== null);
        if (count === null) return;
        const number = FILE_COUNT_FORMAT.format(count);
        badge.set_label(number);
        badge.update_property([Gtk.AccessibleProperty.LABEL], [`${number} ${count === 1 ? 'archivo' : 'archivos'}`]);
    }

    cachedFolderFileCount(path) {
        const entry = this.folderCountCache.get(path);
        if (entry?.expires > GLib.get_monotonic_time()) return entry.count;
        this.folderCountCache.delete(path);
        return undefined;
    }

    rememberFolderFileCount(path, count) {
        this.folderCountCache.delete(path);
        this.folderCountCache.set(path, {count, expires: GLib.get_monotonic_time() + 60 * 1000000});
        if (this.folderCountCache.size > 256)
            this.folderCountCache.delete(this.folderCountCache.keys().next().value);
    }

    updateFolderCountTargets(rows) {
        const targets = new Map();
        for (const row of rows) {
            if (!row._isFolder) continue;
            const path = row._path;
            const previous = this.folderCountTargets.get(path);
            const count = previous === undefined ? this.cachedFolderFileCount(path) : previous;
            targets.set(path, count);
            this.showFolderFileCount(row, count);
        }
        this.folderCountTargets = targets;
        for (const [path, cancellable] of this.folderCountJobs)
            if (!targets.has(path)) cancellable.cancel();
        this.pumpFolderFileCounts();
    }

    pumpFolderFileCounts() {
        if (this.closing) return;
        for (const [path, count] of this.folderCountTargets) {
            if (this.folderCountJobs.size >= 2) break;
            if (count !== undefined || this.folderCountJobs.has(path)) continue;
            const cancellable = new Gio.Cancellable();
            this.folderCountJobs.set(path, cancellable);
            this.readFolderFileCount(path, cancellable, result => {
                this.folderCountJobs.delete(path);
                if (!this.closing && !cancellable.is_cancelled() && this.folderCountTargets.has(path)) {
                    this.rememberFolderFileCount(path, result);
                    this.folderCountTargets.set(path, result);
                    for (const row of this.gridThumbRows)
                        if (row._path === path) this.showFolderFileCount(row, result);
                }
                this.pumpFolderFileCounts();
            });
        }
    }

    readFolderFileCount(path, cancellable, done) {
        const file = Gio.File.new_for_path(path);
        const priority = GLib.PRIORITY_LOW;
        file.enumerate_children_async('standard::type', Gio.FileQueryInfoFlags.NONE, priority, cancellable, (source, result) => {
            let enumerator;
            try { enumerator = source.enumerate_children_finish(result); }
            catch (_) { done(null); return; }
            let count = 0;
            const finish = value => {
                this.closeEnumerator(enumerator);
                done(value);
            };
            const next = () => enumerator.next_files_async(128, priority, cancellable, (source, result) => {
                let infos;
                try { infos = source.next_files_finish(result); }
                catch (_) { finish(null); return; }
                if (cancellable.is_cancelled()) { finish(null); return; }
                if (!infos.length) { finish(count); return; }
                for (const info of infos)
                    if (info.get_file_type() === Gio.FileType.REGULAR) count++;
                next();
            });
            if (cancellable.is_cancelled()) finish(null);
            else next();
        });
    }

    ensureSubfolders(node, callback = null) {
        if (callback) node.onLoaded.push(callback);
        if (node.loaded) {
            const callbacks = node.onLoaded.splice(0);
            for (const done of callbacks) done();
            return;
        }
        if (node.loading) return;
        node.loading = true;
        if (!node.children) node.children = Gio.ListStore.new(FolderNode);
        const file = Gio.File.new_for_path(node.path);
        const children = [];
        const finish = () => {
            children.sort((a, b) => this.folderCollator.compare(a.name, b.name));
            const existing = new Map();
            for (let i = 0; i < node.children.get_n_items(); i++) {
                const child = node.children.get_item(i);
                existing.set(child.path, child);
            }
            const wasSyncing = this.syncingTree;
            this.syncingTree = true;
            const updated = children.map(child => existing.get(child.path) || child);
            const oldCount = node.children.get_n_items();
            let prefix = 0, suffix = 0;
            while (prefix < oldCount && prefix < updated.length && node.children.get_item(prefix) === updated[prefix]) prefix++;
            while (suffix < oldCount - prefix && suffix < updated.length - prefix &&
                node.children.get_item(oldCount - 1 - suffix) === updated[updated.length - 1 - suffix]) suffix++;
            node.children.splice(prefix, oldCount - prefix - suffix, updated.slice(prefix, updated.length - suffix));
            this.syncingTree = wasSyncing;
            this.finishSubfolders(node);
        };
        file.enumerate_children_async('standard::name,standard::display-name,standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, this.treeCancellable, (source, result) => {
                let enumerator;
                try { enumerator = source.enumerate_children_finish(result); }
                catch (e) {
                    if (this.closing) return;
                    this.log.write('WARN', `Árbol ${node.path}: ${e}`);
                    finish();
                    return;
                }
                if (this.closing) { this.closeEnumerator(enumerator); return; }
                const next = () => enumerator.next_files_async(128, GLib.PRIORITY_DEFAULT, this.treeCancellable, (_enumerator, res) => {
                    try {
                        const infos = enumerator.next_files_finish(res);
                        if (this.closing) { this.closeEnumerator(enumerator); return; }
                        if (!infos.length) {
                            this.closeEnumerator(enumerator);
                            finish();
                            return;
                        }
                        for (const info of infos) if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                            const child = file.get_child(info.get_name());
                            children.push(new FolderNode(child.get_path(), info.get_display_name() || info.get_name()));
                        }
                        next();
                    } catch (e) {
                        this.closeEnumerator(enumerator);
                        if (this.closing) return;
                        this.log.write('WARN', `Árbol ${node.path}: ${e}`);
                        finish();
                    }
                });
                next();
            });
    }

    finishSubfolders(node) {
        node.loading = false;
        node.loaded = true;
        const callbacks = node.onLoaded.splice(0);
        for (const done of callbacks) done();
    }

    treeRowForPath(path) {
        for (let index = 0; index < this.tree.get_n_items(); index++) {
            const row = this.tree.get_item(index);
            if (row.get_item().path === path) return {index, row};
        }
        return null;
    }

    revealFolderInTree(path) {
        if (!path || !this.windowReady || !this.isTreeNavigationActive()) return;
        const serial = ++this.revealSerial;
        const home = GLib.get_home_dir();
        const root = path === home || path.startsWith(`${home}/`) ? this.homeNode : this.filesystemNode;
        const relative = root.path === '/' ? path.slice(1) : path.slice(root.path.length).replace(/^\//, '');
        const parts = relative ? relative.split('/').filter(Boolean) : [];
        const reveal = (node, partIndex) => {
            if (this.closing || serial !== this.revealSerial || this.folder !== path || !this.isTreeNavigationActive()) return;
            const treeRow = this.treeRowForPath(node.path);
            if (!treeRow) return;
            if (partIndex === parts.length) {
                this.syncingTree = true;
                this.treeSelection.set_selected(treeRow.index);
                this.syncingTree = false;
                const selectedPath = node.path;
                let frames = 0;
                this.folderList.add_tick_callback(() => {
                    if (this.closing || serial !== this.revealSerial || !this.isTreeNavigationActive())
                        return GLib.SOURCE_REMOVE;
                    if (++frames < 2) return GLib.SOURCE_CONTINUE;
                    const currentRow = this.treeRowForPath(selectedPath);
                    if (currentRow) this.folderList.scroll_to(currentRow.index, Gtk.ListScrollFlags.NONE, null);
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            const wasSyncing = this.syncingTree;
            this.syncingTree = true;
            try { treeRow.row.set_expanded(true); }
            finally { this.syncingTree = wasSyncing; }
            this.ensureSubfolders(node, () => {
                if (serial !== this.revealSerial) return;
                const nextPath = GLib.build_filenamev([node.path, parts[partIndex]]);
                let child = null;
                for (let index = 0; index < node.children.get_n_items(); index++) {
                    const candidate = node.children.get_item(index);
                    if (candidate.path === nextPath) { child = candidate; break; }
                }
                if (child) reveal(child, partIndex + 1);
            });
        };
        reveal(root, 0);
    }

    openFolder(path, revealTree = true, historyIndex = null, selectFolder = null) {
        this.log.event('folder-open-request', {path, from: this.folder, historyIndex});
        if (!path || this.closing) return;
        const file = Gio.File.new_for_path(path);
        if (!GLib.file_test(path, GLib.FileTest.IS_DIR)) {
            this.showMessage('Carpeta no encontrada', path);
            this.pathEntry.set_text(this.folder || '');
            return;
        }
        if (!revealTree) this.revealSerial++;
        const cached = file.get_path() !== this.folder ? this.folderCache.get(file.get_path()) : null;
        const refreshing = file.get_path() === this.folder;
        this.pendingQuickFolderOpen = null;
        if (file.get_path() !== this.folder && this.quickFolderQuery) {
            this.quickFolderQuery = '';
            this.quickFolderSearch.set_text('');
        }
        if (file.get_path() !== this.folder && this.onlyFavoritesButton?.get_active())
            this.onlyFavoritesButton.set_active(false);
        this.folder = file.get_path();
        this.updateCurrentFolderStar();
        if (historyIndex !== null) this.folderHistoryIndex = historyIndex;
        else if (this.folderHistory[this.folderHistoryIndex] !== this.folder) {
            this.folderHistory.splice(this.folderHistoryIndex + 1);
            this.folderHistory.push(this.folder);
            if (this.folderHistory.length > 200) this.folderHistory.shift();
            this.folderHistoryIndex = this.folderHistory.length - 1;
        }
        this.updateFolderNavigation();
        this.updateShortcutSelection();
        this.pendingBrowserFolder = selectFolder;
        this.pendingBrowserFolderIndex = null;
        this.browserReveal = null;
        this.pinBrowserToTop = !selectFolder;
        this.dimensionSerial = (this.dimensionSerial || 0) + 1;
        this.dimensionCursor = 0;
        this.dimensionLoading = false;
        try { this.imageInfoProcess?.force_exit(); } catch (_) {}
        this.imageInfoProcess = null;
        this.searchSerial = (this.searchSerial || 0) + 1;
        this.recursiveSearchCancellable?.cancel();
        this.recursiveSearchCancellable = null;
        this.recursiveSearchActive = false;
        this.config.lastFolder = this.folder;
        this.scheduleConfigSave();
        this.pathEntry.set_text(this.folder);
        if (revealTree && this.windowReady) this.revealFolderInTree(this.folder);
        const started = GLib.get_monotonic_time();
        const prefix = this.folder.endsWith('/') ? this.folder : this.folder + '/';
        const scanned = [], kinds = new Map(), metadata = new Map();
        let hasSubfolders = false, listingChanged = false;
        let regularFiles = 0;
        this.entries = cached ? cached.entries : [];
        this.kinds = cached ? cached.kinds : kinds;
        this.fileMetadata = cached ? cached.metadata : metadata;
        this.browserSortOptions.metadata = this.fileMetadata;
        this.updateOnlyFavoritesAvailability();
        this.folderScanCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this.folderScanCancellable = cancellable;
        this.clearBrowserThumbnailRequests();
        if (refreshing) {
            this.thumbs.invalidatePaths(path => GLib.path_get_dirname(path) === this.folder || path === this.folder);
            this.folderCountCache.clear();
        }
        this.scanLoading = true;
        for (const state of this.viewerTabs.values())
            if (GLib.path_get_dirname(state.path) === this.folder) {
                state.viewerPathsLoading = true;
                this.updateViewerCounter(state);
            }
        this.refreshGrid(cached);
        this.resetBrowserScroll();
        const serial = ++this.scanSerial;
        let published = 0, lastPublish = 0;
        const publish = () => {
            if (cached || published === scanned.length) return;
            const added = scanned.slice(published);
            for (const path of added) this.entries.push(path);
            const criteria = this.searchCriteria();
            const filtering = !!criteria.quickFolder || this.hasAdvancedSearchCriteria(criteria);
            const matches = added.filter(path =>
                (!filtering || this.matchesSearch(path, metadata.get(path), criteria)) && this.matchesMediaFilter(path));
            published = scanned.length;
            if (hasSubfolders) this.onlyFavoritesButton?.set_sensitive(true);
            this.appendBrowserMatches(matches, true);
            this.resetBrowserScroll();
            this.updateGridStatus();
            this.refreshMediaNavigationFromBrowser();
            lastPublish = GLib.get_monotonic_time();
            if (!criteria.quickFolder && (criteria.minWidth || criteria.minHeight || criteria.orientation))
                this.loadCurrentFolderDimensions(this.dimensionSerial, this.searchSerial);
        };
        const finish = error => {
            if (serial !== this.scanSerial || this.closing) return;
            this.folderScanCancellable = null;
            this.scanLoading = false;
            if (error) {
                publish();
                this.log.write('ERROR', `Abrir carpeta: ${error}`);
                this.showMessage('Error al abrir carpeta', String(error));
            } else {
                if (cached) {
                    if (listingChanged || cached.entries.length !== scanned.length) {
                        this.clearBrowserThumbnailRequests();
                        const changed = path => cached.metadata.has(path) && cached.metadata.get(path) !== metadata.get(path);
                        this.thumbs.invalidatePaths(changed);
                        for (const path of this.folderCountCache.keys())
                            if (changed(path)) this.folderCountCache.delete(path);
                        this.entries = scanned;
                        this.kinds = kinds;
                        this.fileMetadata = metadata;
                        this.browserSortOptions.metadata = metadata;
                        this.refreshGrid();
                    }
                } else publish();
                this.rememberFolderListing(this.folder);
                this.rememberFolderFileCount(this.folder, regularFiles);
                const elapsed = Math.round((GLib.get_monotonic_time() - started) / 1000);
                this.log.write('INFO', `Carpeta cargada: ${scanned.length} elementos en ${elapsed} ms${cached ? ' (vista previa en memoria)' : ''}`);
                const criteria = this.searchCriteria();
                if (!criteria.quickFolder && (criteria.minWidth || criteria.minHeight || criteria.orientation))
                    this.loadCurrentFolderDimensions(this.dimensionSerial, this.searchSerial);
            }
            this.updateOnlyFavoritesAvailability(error && cached ? undefined : hasSubfolders);
            this.resetBrowserScroll();
            this.updateGridStatus();
            this.refreshMediaNavigationFromBrowser();
            for (const state of this.viewerTabs.values())
                if (!state.mediaNavigation && GLib.path_get_dirname(state.path) === this.folder)
                    this.refreshViewerPathsFromCurrentFolder(state);
            const pending = this.pendingQuickFolderOpen;
            if (!error && pending && pending.folder === this.folder && pending.query === this.quickFolderQuery) {
                this.pendingQuickFolderOpen = null;
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!this.closing && pending.folder === this.folder && pending.query === this.quickFolderQuery)
                        this.openQuickFolderMatch();
                    return GLib.SOURCE_REMOVE;
                });
            }
        };
        this.log.write('INFO', `Carpeta: ${this.folder}`);
        file.enumerate_children_async('standard::name,standard::type,standard::fast-content-type,standard::size,time::modified,time::modified-usec',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
                let enumerator;
                try { enumerator = source.enumerate_children_finish(result); }
                catch (error) { finish(error); return; }
                if (serial !== this.scanSerial || this.closing) { this.closeEnumerator(enumerator); return; }
                // Start with one viewport, then use larger batches for throughput.
                const batchSize = () => !cached && !this.pendingBrowserFolder && !published ? 64 : 256;
                const next = () => enumerator.next_files_async(batchSize(), GLib.PRIORITY_DEFAULT, cancellable, (_enumerator, res) => {
                    try {
                        const infos = enumerator.next_files_finish(res);
                        if (serial !== this.scanSerial || this.closing) { this.closeEnumerator(enumerator); return; }
                        if (!infos.length) {
                            this.closeEnumerator(enumerator);
                            finish(null);
                            return;
                        }
                        for (const info of infos) {
                            const path = prefix + info.get_name();
                            const type = info.get_file_type();
                            if (type === Gio.FileType.REGULAR) regularFiles++;
                            const mime = type === Gio.FileType.DIRECTORY ? '' :
                                info.get_attribute_string('standard::fast-content-type') || '';
                            const kind = type === Gio.FileType.DIRECTORY ||
                                (type === Gio.FileType.SYMBOLIC_LINK && GLib.file_test(path, GLib.FileTest.IS_DIR))
                                ? 'folder' : mime.startsWith('image/') || IMAGE.test(path) ? 'image' :
                                    mime.startsWith('video/') || VIDEO.test(path) ? 'video' :
                                    (type === Gio.FileType.REGULAR || type === Gio.FileType.SYMBOLIC_LINK) ? 'other' : null;
                            if (!kind) continue;
                            if (kind === 'folder') hasSubfolders = true;
                            scanned.push(path);
                            kinds.set(path, kind);
                            const detail = fileDetails(info);
                            detail.usec = info.get_attribute_uint32('time::modified-usec');
                            const before = cached?.metadata.get(path);
                            if (before && cached.kinds.get(path) === kind && before.size === detail.size &&
                                before.modified === detail.modified && before.usec === detail.usec)
                                metadata.set(path, before);
                            else {
                                listingChanged = true;
                                metadata.set(path, detail);
                            }
                        }
                        // Show the first batch immediately and coalesce subsequent layouts.
                        // For a cold return, publish once with the complete order so the
                        // target keeps its position when GTK lays out the virtual rows.
                        if (!cached && !this.pendingBrowserFolder &&
                            (!published || GLib.get_monotonic_time() - lastPublish >= 1000000)) publish();
                        next();
                    } catch (error) {
                        this.closeEnumerator(enumerator);
                        finish(error);
                    }
                });
                next();
            });
    }

    listingOrderKey() {
        const {sortBy, sortDescending, foldersFirst, mediaFilter} = this.config;
        return [sortBy, sortDescending, foldersFirst, mediaFilter].join('/');
    }

    rememberFolderListing(path) {
        this.folderCache.delete(path);
        // Cache only completed listings. Bound both the number of folders and items.
        if (this.entries.length > 20000) return;
        // New scans build fresh arrays and maps. The completed listing can be shared by the cache and viewers.
        const listing = {entries: this.entries, kinds: this.kinds, metadata: this.fileMetadata};
        const criteria = this.searchCriteria();
        if (!criteria.quickFolder && !this.onlyFavoriteFolders && !this.hasAdvancedSearchCriteria(criteria)) {
            // Keep a snapshot since a later sort can mutate the active array.
            listing.ordered = this.visible.slice();
            listing.orderKey = this.listingOrderKey();
            listing.bytes = this.visibleFileBytes;
        }
        this.folderCache.set(path, listing);
        let total = 0;
        for (const listing of this.folderCache.values()) total += listing.entries.length;
        while (this.folderCache.size > 6 || total > 50000) {
            const oldest = this.folderCache.keys().next().value;
            total -= this.folderCache.get(oldest).entries.length;
            this.folderCache.delete(oldest);
        }
    }

    kindOf(path) {
        return this.kinds.get(path) || (GLib.file_test(path, GLib.FileTest.IS_DIR) ? 'folder' :
            IMAGE.test(path) ? 'image' : VIDEO.test(path) ? 'video' : null);
    }

    matchesMediaFilter(path, kind = this.kindOf(path)) {
        if (this.onlyFavoriteFolders) return kind === 'folder' && this.favoritePaths.has(GLib.canonicalize_filename(path, null));
        if (this.config.mediaFilter === 'everything') return true;
        if (this.config.mediaFilter === 'all') return kind !== 'other';
        return kind === 'folder' || kind === this.config.mediaFilter;
    }

    updateOnlyFavoritesAvailability(hasFolders = this.entries.some(path => this.kinds.get(path) === 'folder')) {
        if (!this.onlyFavoritesButton) return;
        if (!hasFolders && this.onlyFavoritesButton.get_active()) this.onlyFavoritesButton.set_active(false);
        this.onlyFavoritesButton.set_sensitive(hasFolders);
    }

    updateCurrentFolderStar() {
        this.currentFolderStar?.set_visible(!!this.folder && this.favoritePaths.has(GLib.canonicalize_filename(this.folder, null)));
    }

    openOtherFile(path) {
        try { Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(path).get_uri(), null); }
        catch (error) { this.showMessage('No se pudo abrir el archivo', String(error)); }
    }

    openPathFullscreen(path) {
        const kind = this.kindOf(path);
        if (kind === 'image') this.openViewer(path);
        else if (kind === 'video') this.openVideo(path);
        else return;
        if (!this.isFullscreen) this.toggleFullscreen();
    }

    addVisibleFileSizes(paths, reset = false) {
        if (reset) this.visibleFileBytes = 0;
        for (const path of paths) {
            const kind = this.kinds.get(path);
            const size = this.fileMetadata?.get(path)?.size;
            if (kind !== 'folder' && Number.isFinite(size) && size > 0)
                this.visibleFileBytes += size;
        }
    }

    updateGridStatus() {
        const selected = this.gridSelection?.get_selection().get_size() || 0;
        const kind = this.quickFolderQuery ? (this.visible.length === 1 ? 'carpeta' : 'carpetas') : 'elementos';
        const summary = `${this.visible.length} ${kind} · ${GLib.format_size(this.visibleFileBytes || 0)}` +
            (selected ? ` · ${selected} seleccionados` : '');
        this.countLabel.set_label(summary);
        this.countLabel.set_tooltip_text(`${summary}\nSuma de los archivos mostrados, sin calcular el tamaño de las carpetas.`);
        if (this.visible.length) this.browserStack.set_visible_child_name('files');
        else {
            this.emptyLabel.set_label(this.scanLoading ? 'Cargando carpeta…' : this.quickFolderQuery ?
                'No hay subcarpetas que coincidan con el filtro rápido.' : this.entries.length ?
                'No hay resultados para el filtro actual.' : 'No hay imágenes, videos ni subcarpetas en esta carpeta.');
            this.browserStack.set_visible_child_name('empty');
        }
    }

    selectedPaths() {
        const paths = [];
        if (!this.gridSelection) return paths;
        const selected = this.gridSelection.get_selection();
        const count = selected.get_size();
        if (!count) return paths;
        const ordered = this.sortedModel.get_sorter() ? null : this.visible;
        for (let index = 0; index < count; index++) {
            const position = selected.get_nth(index);
            paths.push(ordered ? ordered[position] : this.sortedModel.get_item(position).get_string());
        }
        return paths;
    }

    showBrowserContextMenu(anchor, position, x, y) {
        if (position < 0 || position >= this.sortedModel.get_n_items()) return;
        if (!this.gridSelection.is_selected(position)) {
            this.gridSelection.unselect_all();
            this.gridSelection.select_item(position, false);
        }
        this.showFileContextMenu(anchor, x, y, this.selectedPaths());
    }

    showFileContextMenu(anchor, x, y, paths, viewer = null, videoState = null, background = false) {
        if (!paths.length || this.closing) return;
        const single = paths.length === 1 ? paths[0] : null;
        const kind = single ? ((this.config.folderShortcuts.some(entry => entry.path === single) ||
            GLib.file_test(single, GLib.FileTest.IS_DIR)) ? 'folder' : this.kindOf(single)) : null;
        const protectedFolder = paths.some(isProtectedFolder);
        const model = new Gio.Menu();
        const actions = new Gio.SimpleActionGroup();
        let section = new Gio.Menu();
        model.append_section(null, section);
        const popover = Gtk.PopoverMenu.new_from_model_full(model, Gtk.PopoverMenuFlags.NESTED);
        popover.set_has_arrow(false);
        popover.add_css_class('acdc-context-menu');
        this.sizeMenuToContents(popover);
        popover.insert_action_group('context', actions);
        let actionId = 0;
        const action = (label, callback, enabled = true) => {
            const name = `item${actionId++}`;
            const item = new Gio.SimpleAction({name, enabled});
            item.connect('activate', () => { this.log.event('context-action', {name: label, paths: paths.slice(0, 20)}); popover.popdown(); callback(); });
            actions.add_action(item);
            section.append(label, `context.${name}`);
        };
        const divider = () => {
            section = new Gio.Menu();
            model.append_section(null, section);
        };
        const submenu = (label, build) => {
            const parent = section;
            section = new Gio.Menu();
            parent.append_submenu(label, section);
            build();
            section = parent;
        };
        if (background) {
            action('Pegar aquí', () => this.pasteFiles(single), this.canPasteFiles());
            action('Crear carpeta…', () => this.createFolder(single));
            action('Actualizar', () => this.openFolder(single));
            this.presentContextPopover(popover, anchor, x, y);
            return;
        }
        if (videoState) {
            action(videoState.wantsPlay ? 'Pausar' : 'Reproducir', () => this.toggleVideoPlayback(videoState));
            action('Reproducir desde el principio', () => this.resetVideoPlayback(videoState, true));
            action('Detener', () => this.resetVideoPlayback(videoState, false));
            action(this.config.videoMuted ? 'Activar sonido' : 'Silenciar',
                () => this.setVideoMuted(!this.config.videoMuted));
            action(this.config.videoLoop ? 'Desactivar repetición' : 'Repetir video',
                () => this.setVideoLoop(!this.config.videoLoop));
            action('Abrir mpv en otra ventana', () => this.playWithMpv(videoState.path, videoState));
            submenu('Navegación', () => {
                action('Archivo anterior', () => this.moveVideo(videoState, -1));
                action('Archivo siguiente', () => this.moveVideo(videoState, 1));
                action('Retroceder 5 segundos', () => this.seekVideo(videoState, -5));
                action('Avanzar 5 segundos', () => this.seekVideo(videoState, 5));
            });
            submenu('Subtítulos', () => {
                action('Cargar subtítulos…', () => this.chooseSubtitles(videoState));
                action('Quitar subtítulos', () => this.clearSubtitles(videoState), !!videoState.subtitlePath);
            });
            submenu('Volumen', () => {
                action('Normal (100 %)', () => this.setVideoVolume(1));
                action('Amplificado (150 %)', () => this.setVideoVolume(1.5));
                action('Máximo (200 %)', () => this.setVideoVolume(2));
            });
            action('Pantalla completa', () => this.toggleFullscreen());
            divider();
        } else if (viewer) {
            action('Archivo anterior', () => this.moveViewer(viewer, -1));
            action('Archivo siguiente', () => this.moveViewer(viewer, 1));
            action('Copiar imagen', () => this.copyViewerImage(viewer));
            action('Ajustar a ventana', () => this.setViewerZoom(viewer, 'fit'));
            action('Tamaño real (100 %)', () => this.setViewerZoom(viewer, 1, true));
            action('Rotar 90°', () => this.rotateViewer(viewer));
            action('Voltear horizontalmente', () => this.flipViewer(viewer, 'horizontal'));
            divider();
        } else if (single) {
            action(kind === 'folder' ? 'Abrir carpeta' : 'Abrir', () => {
                if (kind === 'folder') this.openFolder(single);
                else if (kind === 'video') this.openVideo(single);
                else if (kind === 'image') this.openViewer(single);
                else this.openOtherFile(single);
            });
            if (kind === 'video') action('Abrir mpv en otra ventana', () => this.playWithMpv(single));
        }
        if (single && kind !== 'folder') {
            action('Abrir con…', () => this.openWithApp(single));
            if (kind === 'image') action('Editar con…', () => this.editExternally(single, true));
        }
        divider();
        if (kind === 'folder') {
            const shortcutIndex = this.config.folderShortcuts.findIndex(entry => entry.path === single);
            if (shortcutIndex < 0) action('Crear acceso directo en Carpetas', () => this.addFolderShortcut(single));
            else {
                action('Quitar acceso directo de Carpetas', () => this.changeFolderShortcut(single, 'remove'));
                action('Subir acceso directo', () => this.changeFolderShortcut(single, 'up'), shortcutIndex > 0);
                action('Bajar acceso directo', () => this.changeFolderShortcut(single, 'down'),
                    shortcutIndex < this.config.folderShortcuts.length - 1);
            }
            action('Crear subcarpeta…', () => this.createFolder(single));
            action('Actualizar carpeta', () => this.refreshFileLocations([single]));
            divider();
        }
        action('Copiar', () => this.copyFileSelection(paths, false));
        action('Cortar', () => this.copyFileSelection(paths, true), !protectedFolder);
        if (kind === 'folder') action('Pegar aquí', () => this.pasteFiles(single), this.canPasteFiles());
        action('Copiar a…', () => this.chooseTransferDestination('copy', paths));
        action('Mover a…', () => this.chooseTransferDestination('move', paths), !protectedFolder);
        if (single) action('Renombrar…', () => this.renameSelected(paths), !protectedFolder);
        if (single && kind === 'image' && GLib.path_get_dirname(single) === this.folder)
            action('Usar como portada de carpeta', () => this.setFolderCover(paths));
        if (single) {
            divider();
            action('Mostrar en carpeta', () => {
                this.notebook.set_current_page(0);
                this.openFolder(GLib.path_get_dirname(single), true, null, single);
            });
            action('Copiar ruta', () => this.clipboard.set(single));
            action('Propiedades', () => viewer ? this.showViewerInfo(viewer) : this.showResultProperties(paths));
        }
        divider();
        action('Enviar a la papelera…', () => this.trashSelected(paths), !protectedFolder);
        this.presentContextPopover(popover, anchor, x, y);
    }

    presentContextPopover(popover, anchor, x, y) {
        if (this.closing) return;
        if (this.contextPopover && this.contextPopover !== popover) {
            this.contextPopover.popdown();
            if (this.contextPopover.get_parent()) this.contextPopover.unparent();
        }
        // Keep grid/list theme selectors out of the menu's widget ancestry.
        // Translate the click before parenting to the window, preserving placement.
        const [translated, point] = anchor.compute_point(this.window, new Graphene.Point({x, y}));
        if (!translated) return;
        popover.set_parent(this.window);
        popover.set_pointing_to(new Gdk.Rectangle({x: Math.round(point.x), y: Math.round(point.y), width: 1, height: 1}));
        this.contextPopover = popover;
        popover.connect('closed', () => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this.contextPopover === popover) this.contextPopover = null;
            if (popover.get_parent()) popover.unparent();
            return GLib.SOURCE_REMOVE;
        }));
        this.sizeMenuToContents(popover);
        popover.popup();
    }

    setFolderCover(paths = this.selectedPaths()) {
        if (paths.length !== 1 || this.kindOf(paths[0]) !== 'image') {
            this.showMessage('Portada de carpeta', 'Seleccioná una única imagen de la carpeta abierta.');
            return;
        }
        this.config.folderCovers[this.folder] = paths[0];
        this.save();
        this.refreshGrid();
    }

    clearFolderCover() {
        if (!this.folder || !this.config.folderCovers[this.folder]) return;
        delete this.config.folderCovers[this.folder];
        this.save();
        this.refreshGrid();
    }

    copyFileSelection(paths, cut) {
        if (!paths.length) return;
        if (cut && paths.some(isProtectedFolder)) {
            this.operationStatus.set_label('No se puede cortar la carpeta del sistema o la carpeta personal.');
            return;
        }
        const uris = paths.map(path => Gio.File.new_for_path(path).get_uri());
        const encoder = new TextEncoder();
        const provide = (format, content) =>
            Gdk.ContentProvider.new_for_bytes(format, new GLib.Bytes(encoder.encode(content)));
        const request = this.clipboardCopyRequest = {};
        const revision = this.clipboardRevision;
        const imagePath = !cut && paths.length === 1 && this.kindOf(paths[0]) === 'image' ? paths[0] : null;
        const copy = texture => {
            if (this.closing || request !== this.clipboardCopyRequest || revision !== this.clipboardRevision) return;
            const providers = [
                provide(COPIED_FILES, [cut ? 'cut' : 'copy', ...uris].join('\n')),
                provide(FILE_URIS, uris.join('\r\n') + '\r\n'),
            ];
            try {
                if (texture) providers.push(Gdk.ContentProvider.new_for_bytes('image/png', texture.save_to_png_bytes()));
                if (!this.clipboard.set_content(Gdk.ContentProvider.new_union(providers)))
                    throw Error('El portapapeles no aceptó la selección.');
                if (texture) this.operationStatus.set_label('Imagen y archivo copiados al portapapeles.');
                else if (imagePath) this.operationStatus.set_label('Archivo copiado. No se pudo copiar su imagen.');
                else this.operationStatus.set_label(`${paths.length} elemento(s) listo(s) para ${cut ? 'mover' : 'copiar'}. Elegí Pegar aquí en la carpeta de destino.`);
            } catch (error) {
                this.log.write('ERROR', `Portapapeles de archivos: ${error}`);
                this.operationStatus.set_label('No se pudo copiar la selección al portapapeles.');
            }
        };
        if (imagePath) {
            this.operationStatus.set_label('Preparando imagen para copiar…');
            this.thumbs.request(imagePath, 8192, copy, true);
        } else {
            copy(null);
        }
    }

    canPasteFiles() {
        const formats = this.clipboard.get_formats();
        return formats.contain_mime_type(COPIED_FILES) || formats.contain_mime_type(FILE_URIS);
    }

    pasteFiles(folder) {
        if (!folder || this.closing) return;
        if (!this.canPasteFiles()) {
            this.operationStatus.set_label('El portapapeles no contiene archivos para pegar.');
            return;
        }
        this.clipboardRead?.cancel();
        const cancellable = new Gio.Cancellable();
        this.clipboardRead = cancellable;
        const revision = this.clipboardRevision;
        let stream;
        const buffer = Gio.MemoryOutputStream.new_resizable();
        let timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            timeout = 0;
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });
        const finish = (mime, error = null) => {
            if (timeout) GLib.Source.remove(timeout);
            stream?.close_async(GLib.PRIORITY_DEFAULT, null, null);
            if (this.clipboardRead !== cancellable || this.closing) return;
            this.clipboardRead = null;
            if (revision !== this.clipboardRevision) return;
            if (error) {
                this.log.write('WARN', `Pegar archivos: ${error}`);
                this.operationStatus.set_label('No se pudieron leer los archivos del portapapeles.');
                return;
            }
            buffer.close(null);
            const data = new TextDecoder().decode(buffer.steal_as_bytes().get_data());
            const lines = data.split(/\r?\n/);
            const cut = mime === COPIED_FILES && lines.shift()?.trim() === 'cut';
            const paths = new Set();
            for (const line of lines) {
                if (!line.startsWith('file://')) continue;
                try {
                    const [path, host] = GLib.filename_from_uri(line);
                    if (path && (!host || host === 'localhost')) paths.add(path);
                } catch (_) { /* Ignore malformed URIs. */ }
            }
            if (!paths.size) {
                this.operationStatus.set_label('El portapapeles no contiene archivos locales para pegar.');
                return;
            }
            const consumeCut = cut ? () => {
                if (revision === this.clipboardRevision) this.clipboard.set_content(null);
            } : null;
            this.transferPaths([...paths], Gio.File.new_for_path(folder), cut ? 'move' : 'copy', consumeCut);
        };
        this.clipboard.read_async([COPIED_FILES, FILE_URIS], GLib.PRIORITY_DEFAULT, cancellable, (clipboard, result) => {
            let mime;
            try { [stream, mime] = clipboard.read_finish(result); }
            catch (error) { finish(null, error); return; }
            const read = () => stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, (source, response) => {
                try {
                    const bytes = source.read_bytes_finish(response);
                    if (bytes.get_size()) {
                        if (buffer.get_data_size() + bytes.get_size() > 4 * 1024 * 1024)
                            throw Error('La lista de archivos supera el tamaño admitido.');
                        buffer.write_all(bytes.get_data(), null);
                    } else {
                        finish(mime);
                        return;
                    }
                } catch (error) { finish(null, error); return; }
                read();
            });
            read();
        });
    }

    refreshFileLocations(locations, relocation = null) {
        if (this.closing) return;
        if (relocation && (this.folder === relocation.from || this.folder.startsWith(`${relocation.from}/`)))
            this.folder = relocation.to + this.folder.slice(relocation.from.length);
        let folder = this.folder;
        while (folder && !GLib.file_test(folder, GLib.FileTest.IS_DIR)) {
            const parent = GLib.path_get_dirname(folder);
            if (parent === folder) break;
            folder = parent;
        }
        const affected = new Set(locations);
        for (const path of affected) {
            this.folderCountCache.delete(path);
            this.folderCache.delete(path);
        }
        this.clearBrowserThumbnailRequests();
        this.thumbs.invalidatePaths(path => affected.has(path) || affected.has(GLib.path_get_dirname(path)));
        const nodes = new Set();
        const collect = node => {
            if (!node || nodes.has(node)) return;
            nodes.add(node);
            if (node.children) for (let i = 0; i < node.children.get_n_items(); i++) collect(node.children.get_item(i));
        };
        for (let i = 0; i < this.treeRoots.get_n_items(); i++) collect(this.treeRoots.get_item(i));
        for (const node of nodes) if (affected.has(node.path)) {
            const reload = () => {
                node.loaded = false;
                if (!this.isTreeNavigationActive()) return;
                this.ensureSubfolders(node, () => {
                    if (!this.closing && this.folder) this.revealFolderInTree(this.folder);
                });
            };
            if (node.loading) node.onLoaded.push(reload);
            else reload();
        }
        if (folder) this.openFolder(folder);
    }

    renameSelected(paths = this.selectedPaths()) {
        this.log.event('file-rename-request', {paths: paths.slice(0, 20), count: paths.length});
        if (paths.length !== 1) {
            this.showMessage('Renombrar', 'Seleccioná un único archivo o carpeta.');
            return;
        }
        const oldPath = paths[0];
        if (isProtectedFolder(oldPath)) {
            this.showMessage('No se puede renombrar esta carpeta', 'La carpeta del sistema y la carpeta personal están protegidas.');
            return;
        }
        const dialog = new Gtk.Dialog({title: 'Renombrar', transient_for: this.window, modal: true});
        this.prepareDialog(dialog, 480, -1);
        dialog.add_button('Cancelar', Gtk.ResponseType.CANCEL);
        dialog.add_button('Renombrar', Gtk.ResponseType.ACCEPT);
        const entry = new Gtk.Entry({text: GLib.path_get_basename(oldPath), hexpand: true, margin_start: 16, margin_end: 16,
            margin_top: 12, margin_bottom: 12, activates_default: true});
        dialog.get_content_area().append(entry);
        dialog.set_default_response(Gtk.ResponseType.ACCEPT);
        this.validateNameEntry(dialog, entry);
        dialog.connect('response', (_dialog, response) => {
            if (response === Gtk.ResponseType.ACCEPT) {
                const name = entry.get_text().trim();
                if (name && name !== '.' && name !== '..' && !name.includes('/') &&
                    name !== GLib.path_get_basename(oldPath)) {
                    const target = GLib.build_filenamev([GLib.path_get_dirname(oldPath), name]);
                    Gio.File.new_for_path(oldPath).move_async(Gio.File.new_for_path(target), Gio.FileCopyFlags.NONE,
                        GLib.PRIORITY_DEFAULT, null, null, (_file, result) => {
                            try { _file.move_finish(result); this.refreshFileLocations([GLib.path_get_dirname(oldPath)], {from: oldPath, to: target}); }
                            catch (e) { this.showMessage('No se pudo renombrar', String(e)); }
                        });
                }
            }
            dialog.destroy();
        });
        dialog.present();
    }

    trashSelected(paths = this.selectedPaths()) {
        this.log.event('file-trash-request', {paths: paths.slice(0, 20), count: paths.length});
        if (!paths.length) return;
        if (paths.some(isProtectedFolder)) {
            this.showMessage('No se puede enviar a la papelera', 'La carpeta del sistema y la carpeta personal están protegidas.');
            return;
        }
        const dialog = new Gtk.AlertDialog({message: `Enviar ${paths.length} elemento(s) a la papelera?`,
            detail: 'Podrán recuperarse desde la papelera del sistema.', buttons: ['Cancelar', 'Enviar a la papelera']});
        dialog.choose(this.window, null, (_dialog, result) => {
            try {
                if (dialog.choose_finish(result) !== 1) return;
                let nextIndex = 0, completed = 0;
                const failures = [];
                const trashNext = () => {
                    if (this.closing || nextIndex >= paths.length) return;
                    const path = paths[nextIndex++];
                    Gio.File.new_for_path(path).trash_async(GLib.PRIORITY_DEFAULT, null, (file, trashResult) => {
                        try { file.trash_finish(trashResult); }
                        catch (error) {
                            failures.push(`${GLib.path_get_basename(path)}: ${error}`);
                            this.log.write('ERROR', `Papelera ${path}: ${error}`);
                        }
                        if (this.closing) return;
                        if (++completed < paths.length) { trashNext(); return; }
                        this.refreshFileLocations(paths.map(path => GLib.path_get_dirname(path)));
                        if (failures.length) this.showMessage('No se pudieron enviar algunos elementos a la papelera', failures.join('\n'));
                    });
                };
                for (let i = 0; i < Math.min(4, paths.length); i++) trashNext();
            } catch (_) {}
        });
    }

    createFolder(folder = this.folder) {
        this.log.event('folder-create-request', {folder});
        const dialog = new Gtk.Dialog({title: 'Crear carpeta', transient_for: this.window, modal: true});
        this.prepareDialog(dialog, 480, -1);
        dialog.add_button('Cancelar', Gtk.ResponseType.CANCEL);
        dialog.add_button('Crear', Gtk.ResponseType.ACCEPT);
        const entry = new Gtk.Entry({placeholder_text: 'Nombre de la carpeta', hexpand: true, margin_start: 12,
            margin_end: 12, margin_top: 12, margin_bottom: 12, activates_default: true});
        dialog.get_content_area().append(entry);
        dialog.set_default_response(Gtk.ResponseType.ACCEPT);
        this.validateNameEntry(dialog, entry);
        dialog.connect('response', (_dialog, response) => {
            if (response === Gtk.ResponseType.ACCEPT) {
                const name = entry.get_text().trim();
                if (name && name !== '.' && name !== '..' && !name.includes('/')) {
                    const target = Gio.File.new_for_path(folder).get_child(name);
                    target.make_directory_async(GLib.PRIORITY_DEFAULT, null, (file, result) => {
                        try { file.make_directory_finish(result); this.refreshFileLocations([folder]); }
                        catch (e) { this.showMessage('No se pudo crear la carpeta', String(e)); }
                    });
                }
            }
            dialog.destroy();
        });
        dialog.present();
    }

    chooseTransferDestination(mode, paths = this.selectedPaths()) {
        if (!paths.length) {
            this.showMessage(mode === 'copy' ? 'Copiar' : 'Mover', 'Seleccioná uno o más archivos o carpetas.');
            return;
        }
        const dialog = new Gtk.FileDialog({title: mode === 'copy' ? 'Copiar a…' : 'Mover a…'});
        dialog.select_folder(this.window, null, (_dialog, result) => {
            try {
                const folder = dialog.select_folder_finish(result);
                this.transferPaths(paths, folder, mode);
            } catch (_) {}
        });
    }

    transferPaths(paths, destination, mode, onSuccess = null) {
        if (this.closing || !paths.length) return;
        if (this.fileOperation) {
            this.operationStatus.set_label('Esperá a que termine la operación en curso o cancelala en Organizar.');
            return;
        }
        this.log.event('file-transfer-request', {paths: paths.slice(0, 20), count: paths.length, destination: destination.get_path(), mode});
        const destinationPath = destination.get_path();
        if (!destinationPath) {
            this.showMessage('Destino no válido', 'Elegí una carpeta local para esta operación.');
            return;
        }
        for (const path of paths) {
            const source = Gio.File.new_for_path(path);
            if (mode === 'move' && isProtectedFolder(path)) {
                this.showMessage('No se puede mover esta carpeta', 'La carpeta del sistema y la carpeta personal están protegidas.');
                return;
            }
            if (source.get_parent()?.equal(destination)) {
                this.showMessage('Los archivos ya están en esa carpeta', 'Elegí otra carpeta de destino.');
                return;
            }
            if (destination.equal(source) || destination.has_prefix(source)) {
                this.showMessage('Destino no válido', 'No se puede copiar o mover una carpeta dentro de sí misma.');
                return;
            }
        }
        const operation = {cancellable: new Gio.Cancellable(), mode};
        this.fileOperation = operation;
        this.cancelOperationAction.set_enabled(true);
        let index = 0;
        const finish = error => {
            if (this.fileOperation !== operation) return;
            this.fileOperation = null;
            if (this.closing) return;
            this.cancelOperationAction.set_enabled(false);
            if (error) this.operationStatus.set_label(operation.cancellable.is_cancelled()
                ? 'Operación cancelada; algunos elementos pueden haberse copiado o movido.'
                : `Operación incompleta; puede haber cambios parciales: ${error}`);
            else this.operationStatus.set_label(`${mode === 'copy' ? 'Copia' : 'Movimiento'} completado.`);
            if (!error) onSuccess?.();
            this.refreshFileLocations([destinationPath, ...paths.map(path => GLib.path_get_dirname(path))]);
        };
        const next = () => {
            if (operation.cancellable.is_cancelled()) { finish(new Error('Cancelado')); return; }
            if (index >= paths.length) { finish(null); return; }
            const path = paths[index++];
            const source = Gio.File.new_for_path(path);
            const target = destination.get_child(GLib.path_get_basename(path));
            this.operationStatus.set_label(`${mode === 'copy' ? 'Copiando' : 'Moviendo'} ${GLib.path_get_basename(path)} (${index}/${paths.length})`);
            if (mode === 'move') {
                source.move_async(target, Gio.FileCopyFlags.NONE, GLib.PRIORITY_DEFAULT,
                    operation.cancellable, null, (file, result) => {
                        try {
                            file.move_finish(result);
                            if (this.folder === path || this.folder.startsWith(`${path}/`))
                                this.folder = target.get_path() + this.folder.slice(path.length);
                            next();
                        }
                        catch (e) { finish(e); }
                    });
            } else {
                this.copyTree(source, target, operation.cancellable, error => error ? finish(error) : next());
            }
        };
        next();
    }

    copyTree(source, destination, cancellable, done, type = null) {
        if (type !== null && type !== Gio.FileType.UNKNOWN) {
            if (type === Gio.FileType.DIRECTORY) {
                this.copyDirectory(source, destination, cancellable, done);
            } else {
                source.copy_async(destination, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT,
                    cancellable, null, (file, result) => {
                        try { file.copy_finish(result); }
                        catch (error) { done(error); return; }
                        done(null);
                    });
            }
            return;
        }
        source.query_info_async('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT,
            cancellable, (file, result) => {
                let resolver;
                try {
                    const kind = file.query_info_finish(result).get_file_type();
                    if (kind === Gio.FileType.UNKNOWN) throw Error('No se pudo determinar el tipo de archivo.');
                    if (kind !== Gio.FileType.DIRECTORY) {
                        this.copyTree(source, destination, cancellable, done, kind);
                        return;
                    }
                    // A destination chosen through a symbolic link can point back inside the source.
                    resolver = Gio.Subprocess.new(['realpath', '-ez', '--', source.get_path(), destination.get_parent().get_path()],
                        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                } catch (error) { done(error); return; }
                resolver.communicate_async(null, cancellable, (process, response) => {
                    try {
                        const [, bytes] = process.communicate_finish(response);
                        if (!process.get_successful()) throw Error('No se pudo comprobar la carpeta de destino.');
                        const [from, into] = new TextDecoder().decode(bytes.get_data()).split('\0');
                        const origin = Gio.File.new_for_path(from), parent = Gio.File.new_for_path(into);
                        if (parent.equal(origin) || parent.has_prefix(origin))
                            throw Error('No se puede copiar una carpeta dentro de sí misma.');
                    } catch (error) {
                        if (cancellable.is_cancelled()) process.force_exit();
                        done(error);
                        return;
                    }
                    this.copyDirectory(source, destination, cancellable, done);
                });
            });
    }

    copyDirectory(source, destination, cancellable, done) {
        destination.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable, (dir, mkdirResult) => {
            try { dir.make_directory_finish(mkdirResult); }
            catch (e) { done(e); return; }
            source.enumerate_children_async('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, cancellable, (folder, enumResult) => {
                    let enumerator;
                    try { enumerator = folder.enumerate_children_finish(enumResult); }
                    catch (e) { done(e); return; }
                    const readBatch = () => enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable,
                        (_enumerator, batchResult) => {
                            let infos;
                            try { infos = enumerator.next_files_finish(batchResult); }
                            catch (e) { this.closeEnumerator(enumerator); done(e); return; }
                            if (!infos.length) { this.closeEnumerator(enumerator); done(null); return; }
                            let itemIndex = 0;
                            const copyNext = () => {
                                if (itemIndex >= infos.length) { readBatch(); return; }
                                const childInfo = infos[itemIndex++];
                                this.copyTree(source.get_child(childInfo.get_name()),
                                    destination.get_child(childInfo.get_name()), cancellable, error => {
                                        if (error) {
                                            this.closeEnumerator(enumerator);
                                            done(error);
                                        } else copyNext();
                                    }, childInfo.get_file_type());
                            };
                            copyNext();
                        });
                    readBatch();
                });
        });
    }

    cancelFileOperation() {
        if (this.fileOperation) this.fileOperation.cancellable.cancel();
    }

    openWithApp(path) {
        let contentType = 'application/octet-stream';
        try {
            const info = Gio.File.new_for_path(path).query_info('standard::content-type', Gio.FileQueryInfoFlags.NONE, null);
            contentType = info.get_content_type() || contentType;
        } catch (_) {}
        const dialog = Gtk.AppChooserDialog.new_for_content_type(this.window, Gtk.DialogFlags.MODAL, contentType);
        this.prepareDialog(dialog, 520, 460);
        dialog.set_heading('Elegí una aplicación para abrir el archivo');
        dialog.connect('response', (_dialog, response) => {
            if (response === Gtk.ResponseType.OK || response === Gtk.ResponseType.ACCEPT) {
                const appInfo = dialog.get_app_info();
                if (appInfo) {
                    try { appInfo.launch([Gio.File.new_for_path(path)], null); }
                    catch (e) { this.showMessage('No se pudo abrir la aplicación', String(e)); }
                }
            }
            dialog.destroy();
        });
        dialog.present();
    }

    editExternally(path, chooseNew = false) {
        if (!chooseNew && this.config.editorAppId) {
            const appInfo = Gio.DesktopAppInfo.new(this.config.editorAppId);
            if (appInfo) {
                try { appInfo.launch([Gio.File.new_for_path(path)], null); return; }
                catch (e) { this.log.write('WARN', `Editor externo: ${e}`); }
            }
            this.config.editorAppId = '';
        }
        let contentType = 'image/jpeg';
        try {
            const info = Gio.File.new_for_path(path).query_info('standard::content-type', Gio.FileQueryInfoFlags.NONE, null);
            contentType = info.get_content_type() || contentType;
        } catch (_) {}
        const dialog = Gtk.AppChooserDialog.new_for_content_type(this.window, Gtk.DialogFlags.MODAL, contentType);
        this.prepareDialog(dialog, 520, 460);
        dialog.set_heading('Elegí una aplicación para abrir la imagen');
        dialog.connect('response', (_dialog, response) => {
            if (response === Gtk.ResponseType.OK || response === Gtk.ResponseType.ACCEPT) {
                const appInfo = dialog.get_app_info();
                if (appInfo) {
                    try {
                        appInfo.launch([Gio.File.new_for_path(path)], null);
                        this.config.editorAppId = appInfo.get_id() || '';
                        this.save();
                    } catch (e) { this.showMessage('No se pudo abrir la aplicación', String(e)); }
                }
            }
            dialog.destroy();
        });
        dialog.present();
    }

    publishSortedPaths(paths, preserveSelection = true) {
        // Sorting plain strings avoids two GObject conversions on every comparison.
        const selected = preserveSelection ? new Set(this.selectedPaths()) : null;
        const options = this.browserSortOptions;
        paths.sort((a, b) => compareBrowserPaths(a, b, options));
        this.visible = paths;
        this.gridModel.splice(0, this.gridModel.get_n_items(), paths);
        if (!selected?.size) return;
        const positions = Gtk.Bitset.new_empty();
        for (let i = 0; i < paths.length; i++)
            if (selected.has(paths[i])) positions.add(i);
        this.gridSelection.set_selection(positions, positions);
    }

    appendBrowserMatches(matches, directoryBatch = false) {
        if (!matches.length) return;
        this.addVisibleFileSizes(matches);
        if (directoryBatch && !this.sortedModel.get_sorter()) {
            this.publishSortedPaths(this.visible.concat(matches));
            return;
        }
        // Small dimension/search batches must add rows without replacing existing ones.
        if (!this.sortedModel.get_sorter()) this.sortedModel.set_sorter(this.sorter);
        for (const path of matches) this.visible.push(path);
        this.gridModel.splice(this.gridModel.get_n_items(), 0, matches);
    }

    refreshGrid(cached = null) {
        const criteria = this.searchCriteria();
        const filtering = !!criteria.quickFolder || this.hasAdvancedSearchCriteria(criteria);
        const reuse = cached?.ordered && !filtering && !this.onlyFavoriteFolders &&
            cached.orderKey === this.listingOrderKey();
        if (this.sortedModel.get_sorter()) {
            this.gridModel.splice(0, this.gridModel.get_n_items(), []);
            this.sortedModel.set_sorter(null);
        }
        if (reuse) {
            this.visible = cached.ordered.slice();
            this.visibleFileBytes = cached.bytes;
            this.gridModel.splice(0, this.gridModel.get_n_items(), this.visible);
        } else {
            this.visible = this.entries.filter(path =>
                (!filtering || this.matchesSearch(path, this.fileMetadata?.get(path), criteria)) && this.matchesMediaFilter(path));
            this.addVisibleFileSizes(this.visible, true);
            this.publishSortedPaths(this.visible, false);
        }
        this.updateGridStatus();
        this.refreshMediaNavigationFromBrowser();
        this.scheduleBrowserThumbnails();
    }

    watchBrowserScroll(scroll) {
        const cancel = () => {
            this.pinBrowserToTop = false;
            this.pendingBrowserFolder = null;
            this.browserReveal = null;
            return false;
        };
        const input = Gtk.EventControllerScroll.new(Gtk.EventControllerScrollFlags.VERTICAL);
        input.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        input.connect('scroll', cancel);
        scroll.add_controller(input);
        const click = Gtk.GestureClick.new();
        click.set_button(0);
        click.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        click.connect('pressed', cancel);
        scroll.add_controller(click);
        const keys = Gtk.EventControllerKey.new();
        keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        keys.connect('key-pressed', cancel);
        scroll.add_controller(keys);
    }

    resetBrowserScroll() {
        if (this.pendingBrowserFolder) {
            this.revealBrowserPath();
            return;
        }
        if (!this.pinBrowserToTop) return;
        this.gridScroll?.get_vadjustment().set_value(0);
        this.listScroll?.get_vadjustment().set_value(0);
        if (this.sortedModel?.get_n_items()) {
            const view = this.config.browserView === 'list' ? this.listView : this.gridView;
            view?.scroll_to(0, Gtk.ListScrollFlags.NONE, null);
        }
    }

    findBrowserPosition(path) {
        if (!this.kinds.has(path)) return null;
        const cached = this.pendingBrowserFolderIndex;
        if (cached !== null && this.sortedModel.get_item(cached)?.get_string() === path) return cached;
        let first = 0;
        let last = this.sortedModel.get_n_items();
        while (first < last) {
            const position = Math.floor((first + last) / 2);
            const candidate = this.sortedModel.get_item(position).get_string();
            if (candidate === path) return position;
            if (compareBrowserPaths(candidate, path, this.browserSortOptions) < 0) first = position + 1;
            else last = position;
        }
        return null;
    }

    revealBrowserPath() {
        const path = this.pendingBrowserFolder;
        const showingCachedListing = this.folderCache.get(this.folder)?.entries === this.entries;
        if ((this.scanLoading && !showingCachedListing) || this.sortedModel.get_pending()) return;
        const index = this.pendingBrowserFolderIndex = this.findBrowserPosition(path);
        if (index === null) {
            if (!this.scanLoading) this.pendingBrowserFolder = null;
            this.browserReveal = null;
            return;
        }
        if (!this.gridSelection.is_selected(index)) this.gridSelection.select_item(index, true);
        const list = this.config.browserView === 'list';
        const view = list ? this.listView : this.gridView;
        const scroll = list ? this.listScroll : this.gridScroll;
        const rows = list ? this.listThumbRows : this.gridThumbRows;
        if (!view.get_mapped()) return;
        if (this.browserReveal?.view === view && this.browserReveal?.index === index) return;
        const reveal = this.browserReveal = {view, index};
        let frames = 0;
        view.scroll_to(index, Gtk.ListScrollFlags.NONE, null);
        view.add_tick_callback(() => {
            if (this.closing || this.browserReveal !== reveal || this.pendingBrowserFolder !== path)
                return GLib.SOURCE_REMOVE;
            const row = [...rows].find(item => item._path === path && item._position === index && item.get_mapped());
            if (row) {
                const [ok, bounds] = row.compute_bounds(scroll);
                const y = bounds.get_y();
                const height = bounds.get_height();
                const viewport = scroll.get_height();
                if (ok && y >= -1 && (y + height <= viewport + 1 || height >= viewport && y < viewport)) {
                    this.browserReveal = null;
                    if (!this.scanLoading) this.pendingBrowserFolder = null;
                    return GLib.SOURCE_REMOVE;
                }
            }
            // Tick callbacks run before layout. Check again after GTK applies the scroll.
            if (++frames === 8) {
                this.browserReveal = null;
                if (!this.scanLoading) this.pendingBrowserFolder = null;
                return GLib.SOURCE_REMOVE;
            }
            view.scroll_to(index, Gtk.ListScrollFlags.NONE, null);
            return GLib.SOURCE_CONTINUE;
        });
    }

    updateQuickFolderFilter() {
        const query = this.quickFolderSearch.get_text().trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
        if (query === this.quickFolderQuery) return;
        this.quickFolderQuery = query;
        this.pendingQuickFolderOpen = null;
        this.pendingBrowserFolder = null;
        this.browserReveal = null;
        this.pinBrowserToTop = true;
        this.log.event('quick-folder-filter', {folder: this.folder, query});
        this.searchFiltersChanged();
        this.resetBrowserScroll();
    }

    openQuickFolderMatch() {
        this.updateQuickFolderFilter();
        if (!this.quickFolderQuery) return;
        if (this.scanLoading) {
            this.pendingQuickFolderOpen = {folder: this.folder, query: this.quickFolderQuery};
            return;
        }
        const first = this.sortedModel.get_item(0)?.get_string();
        if (first && this.kindOf(first) === 'folder') {
            this.openFolder(first);
            (this.config.browserView === 'list' ? this.listView : this.gridView).grab_focus();
        }
    }

    searchFiltersChanged() {
        if (this.recursiveSearchActive) {
            this.cancelRecursiveSearch();
            this.openFolder(this.folder, false);
            return;
        }
        this.dimensionSerial = (this.dimensionSerial || 0) + 1;
        this.dimensionCursor = 0;
        this.dimensionLoading = false;
        try { this.imageInfoProcess?.force_exit(); } catch (_) {}
        this.imageInfoProcess = null;
        this.refreshGrid();
        const criteria = this.searchCriteria();
        if (!criteria.quickFolder && (criteria.minWidth || criteria.minHeight || criteria.orientation))
            this.loadCurrentFolderDimensions(this.dimensionSerial, this.searchSerial);
    }

    loadCurrentFolderDimensions(dimensionSerial, searchSerial) {
        if (this.closing || dimensionSerial !== this.dimensionSerial || searchSerial !== this.searchSerial ||
            this.dimensionLoading) return;
        // Let cached metadata finish revalidating before probing a file that may have changed.
        if (this.folderScanCancellable && this.folderCache.get(this.folder)?.entries === this.entries) return;
        const criteria = this.searchCriteria();
        const cheapCriteria = {...criteria, minWidth: 0, minHeight: 0, orientation: 0};
        const batch = [];
        while (this.dimensionCursor < this.entries.length && batch.length < 32) {
            const path = this.entries[this.dimensionCursor++];
            const detail = this.fileMetadata.get(path);
            if (this.kindOf(path) === 'image' && !detail?.dimensionChecked &&
                this.matchesSearch(path, detail, cheapCriteria, 'image')) batch.push(path);
        }
        if (!batch.length) return;
        this.dimensionLoading = true;
        this.searchStatus.set_label('Leyendo dimensiones de imágenes…');
        this.readImageInfo(batch, searchSerial, metadata => {
            if (this.closing || dimensionSerial !== this.dimensionSerial || searchSerial !== this.searchSerial) return;
            this.dimensionLoading = false;
            const criteria = this.searchCriteria();
            const matches = [];
            let removedMatch = false;
            for (const path of batch) {
                const existing = this.fileMetadata.get(path) || {};
                const updated = {...existing, ...(metadata.get(path) || {width: 0, height: 0}), dimensionChecked: true};
                this.fileMetadata.set(path, updated);
                if (!this.matchesMediaFilter(path)) continue;
                const wasVisible = this.matchesSearch(path, existing, criteria);
                const isVisible = this.matchesSearch(path, updated, criteria);
                if (!wasVisible && isVisible) matches.push(path);
                else if (wasVisible && !isVisible) removedMatch = true;
            }
            if (removedMatch) {
                this.refreshGrid();
            } else if (matches.length) {
                this.appendBrowserMatches(matches);
                this.updateGridStatus();
                this.refreshMediaNavigationFromBrowser();
                this.scheduleBrowserThumbnails();
            }
            this.searchStatus.set_label(`${this.visible.length} resultados en la carpeta actual.`);
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.loadCurrentFolderDimensions(dimensionSerial, searchSerial);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    searchCriteria() {
        return {
            quickFolder: this.quickFolderQuery,
            name: this.searchEntry.get_text().trim().toLocaleLowerCase(),
            kind: this.searchType.get_selected(),
            extensions: this.searchExtension.get_text().toLocaleLowerCase().split(/[,;\s]+/)
                .map(value => value.replace(/^\./, '')).filter(Boolean),
            minSize: this.searchMinSize.get_value() * 1024 * 1024,
            maxSize: this.searchMaxSize.get_value() * 1024 * 1024,
            days: this.searchDays.get_value_as_int(),
            minWidth: this.searchMinWidth.get_value_as_int(),
            minHeight: this.searchMinHeight.get_value_as_int(),
            orientation: this.searchOrientation.get_selected(),
        };
    }

    matchesSearch(path, metadata = this.fileMetadata?.get(path), criteria = this.searchCriteria(), kind = this.kindOf(path)) {
        if (criteria.quickFolder && kind !== 'folder') return false;
        const name = criteria.quickFolder || criteria.name || criteria.extensions.length
            ? path.slice(path.lastIndexOf('/') + 1).toLocaleLowerCase() : '';
        if (criteria.quickFolder)
            return name.normalize('NFD').replace(/\p{M}/gu, '').includes(criteria.quickFolder);
        if (criteria.name && !name.includes(criteria.name)) return false;
        if (criteria.kind === 1 && kind !== 'image') return false;
        if (criteria.kind === 2 && kind !== 'video') return false;
        if (criteria.extensions.length) {
            const dot = name.lastIndexOf('.');
            const extension = dot >= 0 ? name.slice(dot + 1) : '';
            if (!criteria.extensions.includes(extension)) return false;
        }
        if (criteria.minSize || criteria.maxSize || criteria.days) {
            if (kind === 'folder' || !metadata) return false;
            if (criteria.minSize && metadata.size < criteria.minSize) return false;
            if (criteria.maxSize && metadata.size > criteria.maxSize) return false;
            if (criteria.days) {
                const cutoff = Math.floor(Date.now() / 1000) - criteria.days * 86400;
                if (metadata.modified === null || metadata.modified < cutoff) return false;
            }
        }
        if (!criteria.quickFolder && (criteria.minWidth || criteria.minHeight || criteria.orientation)) {
            if (kind !== 'image' || !metadata?.width || !metadata?.height) return false;
            if (criteria.minWidth && metadata.width < criteria.minWidth) return false;
            if (criteria.minHeight && metadata.height < criteria.minHeight) return false;
            if (criteria.orientation === 1 && metadata.orientation !== 'landscape') return false;
            if (criteria.orientation === 2 && metadata.orientation !== 'portrait') return false;
            if (criteria.orientation === 3 && metadata.orientation !== 'square') return false;
        }
        return true;
    }

    hasAdvancedSearchCriteria(criteria) {
        return Boolean(criteria.name || criteria.extensions.length || criteria.kind !== 0 ||
            criteria.minSize || criteria.maxSize || criteria.days || criteria.minWidth || criteria.minHeight || criteria.orientation);
    }

    openResultLocation() {
        const paths = this.selectedPaths();
        if (paths.length !== 1) { this.showMessage('Ubicación', 'Seleccioná un único resultado.'); return; }
        this.openFolder(GLib.path_get_dirname(paths[0]));
    }

    showResultProperties(paths = this.selectedPaths()) {
        if (paths.length !== 1) { this.showMessage('Propiedades', 'Seleccioná un único resultado.'); return; }
        try {
            const path = paths[0];
            const info = Gio.File.new_for_path(path).query_info(
                'standard::display-name,standard::size,standard::content-type,time::modified', Gio.FileQueryInfoFlags.NONE, null);
            const type = info.get_content_type() || 'desconocido';
            const modified = info.get_modification_date_time();
            this.showMessage(info.get_display_name(),
                `Tipo: ${Gio.content_type_get_mime_type(type) || type}\nTamaño: ${GLib.format_size(info.get_size())}\n` +
                `Modificado: ${modified ? modified.format('%d/%m/%Y %H:%M') : 'desconocido'}\nUbicación: ${path}`);
        } catch (e) { this.showMessage('No se pudieron leer las propiedades', String(e)); }
    }

    startRecursiveSearch() {
        if (this.quickFolderQuery) {
            this.quickFolderQuery = '';
            this.quickFolderSearch.set_text('');
            this.pendingQuickFolderOpen = null;
        }
        const criteria = this.searchCriteria();
        if (!this.folder || !this.hasAdvancedSearchCriteria(criteria)) {
            this.searchStatus.set_label('Agregá un nombre o algún filtro antes de buscar en subcarpetas.');
            return;
        }
        this.dimensionSerial = (this.dimensionSerial || 0) + 1;
        this.dimensionCursor = 0;
        this.dimensionLoading = false;
        this.scanSerial++;
        this.folderScanCancellable?.cancel();
        this.folderScanCancellable = null;
        this.recursiveSearchCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this.recursiveSearchCancellable = cancellable;
        try { this.imageInfoProcess?.force_exit(); } catch (_) {}
        this.imageInfoProcess = null;
        this.searchSerial = (this.searchSerial || 0) + 1;
        const serial = this.searchSerial;
        this.recursiveSearchActive = true;
        const root = this.folder;
        const folders = [root];
        const needsImageInfo = Boolean(criteria.minWidth || criteria.minHeight || criteria.orientation);
        const cheapCriteria = {...criteria, minWidth: 0, minHeight: 0, orientation: 0};
        const visitedFolders = new Set([root]);
        let rootIdentity = null;
        let folderCursor = 0;
        this.entries = [];
        this.kinds = new Map();
        this.fileMetadata = new Map();
        this.browserSortOptions.metadata = this.fileMetadata;
        this.clearBrowserThumbnailRequests();
        this.imageInfoProcess = null;
        this.visible = [];
        this.visibleFileBytes = 0;
        this.gridModel.splice(0, this.gridModel.get_n_items(), []);
        this.scanLoading = true;
        this.searchStatus.set_label(`Buscando en ${root}…`);
        this.updateGridStatus();
        const visit = () => {
            if (serial !== this.searchSerial) return;
            const path = folders[folderCursor];
            folders[folderCursor++] = null;
            if (!path) {
                this.scanLoading = false;
                this.recursiveSearchActive = false;
                this.recursiveSearchCancellable = null;
                this.searchStatus.set_label(`${this.visible.length} resultados en subcarpetas.`);
                this.updateGridStatus();
                this.refreshMediaNavigationFromBrowser();
                return;
            }
            const directory = Gio.File.new_for_path(path);
            directory.enumerate_children_async('standard::name,standard::type,standard::is-symlink,standard::fast-content-type,standard::size,time::modified,id::file', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
                    let enumerator;
                    try { enumerator = source.enumerate_children_finish(result); }
                    catch (_) { if (serial === this.searchSerial && !this.closing) visit(); return; }
                    if (serial !== this.searchSerial || this.closing) { this.closeEnumerator(enumerator); return; }
                    const next = () => enumerator.next_files_async(128, GLib.PRIORITY_DEFAULT, cancellable, (_enumerator, batchResult) => {
                        try {
                            const infos = enumerator.next_files_finish(batchResult);
                            if (serial !== this.searchSerial || this.closing) { this.closeEnumerator(enumerator); return; }
                            if (!infos.length) { this.closeEnumerator(enumerator); visit(); return; }
                            const candidates = [];
                            for (const info of infos) {
                                const child = directory.get_child(info.get_name()).get_path();
                                if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                                    const identity = info.get_attribute_string('id::file');
                                    // A link can point back to an ancestor under a different path.
                                    if (info.get_is_symlink() && (!rootIdentity || !identity)) continue;
                                    const key = identity || child;
                                    if (!visitedFolders.has(key)) {
                                        visitedFolders.add(key);
                                        folders.push(child);
                                    }
                                }
                                else {
                                    const contentType = info.get_attribute_string('standard::fast-content-type');
                                    const mime = contentType ? Gio.content_type_get_mime_type(contentType) || '' : '';
                                    const kind = mime.startsWith('image/') || IMAGE.test(child) ? 'image' :
                                        mime.startsWith('video/') || VIDEO.test(child) ? 'video' :
                                        (info.get_file_type() === Gio.FileType.REGULAR || info.get_file_type() === Gio.FileType.SYMBOLIC_LINK) ? 'other' : null;
                                    if (kind) {
                                        const metadata = fileDetails(info);
                                        if (this.matchesSearch(child, metadata, cheapCriteria, kind))
                                            candidates.push({path: child, kind, metadata,
                                                needsInfo: needsImageInfo && kind === 'image'});
                                    }
                                }
                            }
                            const addMatches = extra => {
                                if (serial !== this.searchSerial || this.closing) {
                                    this.closeEnumerator(enumerator);
                                    return;
                                }
                                const added = [];
                                for (const candidate of candidates) {
                                    const metadata = candidate.metadata;
                                    if (candidate.needsInfo) Object.assign(metadata, extra.get(candidate.path));
                                    if (this.matchesSearch(candidate.path, metadata, criteria, candidate.kind) &&
                                        this.matchesMediaFilter(candidate.path, candidate.kind)) {
                                        this.kinds.set(candidate.path, candidate.kind);
                                        this.fileMetadata.set(candidate.path, metadata);
                                        this.entries.push(candidate.path);
                                        added.push(candidate.path);
                                    }
                                }
                                this.appendBrowserMatches(added);
                                this.updateGridStatus();
                                next();
                            };
                            const imagePaths = candidates.filter(candidate => candidate.needsInfo).map(candidate => candidate.path);
                            if (!imagePaths.length) { addMatches(new Map()); return; }
                            const imageMetadata = new Map();
                            const readBatch = offset => {
                                const paths = imagePaths.slice(offset, offset + 32);
                                this.readImageInfo(paths, serial, batchMetadata => {
                                    if (serial !== this.searchSerial || this.closing) {
                                        this.closeEnumerator(enumerator);
                                        return;
                                    }
                                    for (const [imagePath, metadata] of batchMetadata) imageMetadata.set(imagePath, metadata);
                                    if (offset + 32 < imagePaths.length) readBatch(offset + 32);
                                    else addMatches(imageMetadata);
                                });
                            };
                            readBatch(0);
                        } catch (_) {
                            this.closeEnumerator(enumerator);
                            if (serial === this.searchSerial && !this.closing) visit();
                        }
                    });
                    next();
                });
        };
        Gio.File.new_for_path(root).query_info_async('id::file', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                if (serial !== this.searchSerial || this.closing) return;
                try {
                    rootIdentity = file.query_info_finish(result).get_attribute_string('id::file');
                    if (rootIdentity) visitedFolders.add(rootIdentity);
                } catch (_) { /* The search still works for ordinary directories. */ }
                visit();
            });
    }

    cancelRecursiveSearch() {
        if (!this.recursiveSearchActive) return;
        this.searchSerial = (this.searchSerial || 0) + 1;
        this.recursiveSearchCancellable?.cancel();
        this.recursiveSearchCancellable = null;
        try { this.imageInfoProcess?.force_exit(); } catch (_) {}
        this.imageInfoProcess = null;
        this.recursiveSearchActive = false;
        this.scanLoading = false;
        this.searchStatus.set_label('Búsqueda cancelada.');
        this.updateGridStatus();
        this.refreshMediaNavigationFromBrowser();
    }

    readImageInfo(paths, serial, done) {
        const worker = GLib.build_filenamev([GLib.get_current_dir(), 'image-info-worker.js']);
        let process;
        try {
            process = Gio.Subprocess.new(['gjs', '-m', worker, JSON.stringify(paths)],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            this.imageInfoProcess = process;
        } catch (error) {
            this.log.write('WARN', `Dimensiones de imágenes: ${error}`);
            done(new Map());
            return;
        }
        let timedOut = false;
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 12, () => {
            timedOut = true;
            try { process.force_exit(); } catch (_) {}
            return GLib.SOURCE_REMOVE;
        });
        process.communicate_utf8_async(null, null, (proc, result) => {
            if (!timedOut) GLib.Source.remove(timer);
            if (this.imageInfoProcess === process) this.imageInfoProcess = null;
            const metadata = new Map();
            try {
                const [ok, stdout] = proc.communicate_utf8_finish(result);
                if (ok && serial === this.searchSerial && !this.closing && proc.get_successful()) {
                    for (const item of JSON.parse(stdout || '[]')) metadata.set(item.path, item);
                }
            } catch (error) { this.log.write('WARN', `Dimensiones de imágenes: ${error}`); }
            done(metadata);
        });
    }

    updateFolderNavigation() {
        this.folderBackButton.set_sensitive(this.folderHistoryIndex > 0);
        this.folderForwardButton.set_sensitive(this.folderHistoryIndex < this.folderHistory.length - 1);
        this.folderUpButton.set_sensitive(!!this.folder && this.folder !== '/');
    }

    navigateFolderHistory(direction) {
        const index = this.folderHistoryIndex + direction;
        if (index < 0 || index >= this.folderHistory.length) return;
        this.openFolder(this.folderHistory[index], true, index);
    }

    goUp() {
        if (this.folder && this.folder !== '/') {
            const child = this.folder;
            this.openFolder(GLib.path_get_dirname(child), true, null, child);
        }
    }

    openViewer(path, navigation = null) {
        this.log.event('image-tab-open', {path});
        const page = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0});
        const bar = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0});
        bar.add_css_class('acdc-viewer-toolbar');
        const state = {page, path, serial: 0, zoom: 'fit', rotation: 0, flipHorizontal: false,
            flipVertical: false, texture: null, nativeLoaded: false, textureSerial: 0, slideshow: false,
            slideTimer: 0, controlsTimer: 0};
        state.bar = bar;
        const toolsRow = new Gtk.FlowBox({orientation: Gtk.Orientation.HORIZONTAL,
            selection_mode: Gtk.SelectionMode.NONE, column_spacing: 2, row_spacing: 1,
            min_children_per_line: 1, max_children_per_line: 20,
            margin_start: 0, margin_end: 3, margin_top: 0, margin_bottom: 0});
        const addTool = widget => toolsRow.insert(widget, -1);
        addTool(this.button('go-previous-symbolic', 'Archivo anterior', () => this.moveViewer(state, -1)));
        addTool(this.button('go-next-symbolic', 'Archivo siguiente', () => this.moveViewer(state, 1)));
        addTool(this.button('zoom-fit-best-symbolic', 'Ajustar a ventana (0)', () => this.setViewerZoom(state, 'fit')));
        addTool(this.button('zoom-original-symbolic', 'Tamaño real 100% (1)', () => this.setViewerZoom(state, 1, true)));
        addTool(this.button('zoom-out-symbolic', 'Alejar (-)', () => this.changeViewerZoom(state, -1)));
        state.zoomLabel = new Gtk.Label({label: 'Ajustar'});
        state.zoomLabel.add_css_class('dim-label');
        addTool(state.zoomLabel);
        addTool(this.button('zoom-in-symbolic', 'Acercar (+)', () => this.changeViewerZoom(state, 1)));
        addTool(this.button('object-rotate-right-symbolic', 'Rotar 90° (R)', () => this.rotateViewer(state)));
        addTool(this.button('object-flip-horizontal-symbolic', 'Voltear horizontalmente', () => this.flipViewer(state, 'horizontal')));
        addTool(this.button('dialog-information-symbolic', 'Información del archivo', () => this.showViewerInfo(state)));
        addTool(this.button('view-fullscreen-symbolic', 'Pantalla completa (F)', () => this.toggleFullscreen()));
        addTool(this.button('media-playback-start-symbolic', 'Iniciar presentación', () => this.startSlideshow(state)));
        addTool(this.button('document-open-symbolic', 'Editar con… (Ctrl+E)', () => this.editExternally(state.path)));
        bar.append(toolsRow);
        const infoRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 7,
            margin_start: 5, margin_end: 0, margin_bottom: 0});
        infoRow.add_css_class('acdc-viewer-meta');
        state.name = new Gtk.Label({hexpand: true, xalign: 0, width_chars: 1, max_width_chars: 60,
            ellipsize: Pango.EllipsizeMode.MIDDLE, css_classes: ['acdc-browser-count']});
        infoRow.append(state.name);
        state.imageCounter = new Gtk.Label({label: '1 / 1', xalign: 1,
            tooltip_text: 'Imagen actual / total de imágenes de la carpeta',
            css_classes: ['dim-label']});
        infoRow.append(state.imageCounter);
        state.status = new Gtk.Label({xalign: 1, width_chars: 1, max_width_chars: 28,
            ellipsize: Pango.EllipsizeMode.END, css_classes: ['dim-label']});
        infoRow.append(state.status);
        infoRow.append(this.button('window-close-symbolic', 'Cerrar pestaña', () => this.closeViewer(state)));
        bar.append(infoRow);
        const updateBarLayout = () => {
            const wide = (state.toolbarSurface?.get_width() ?? this.window.get_width()) >= 1200;
            const orientation = wide ? Gtk.Orientation.HORIZONTAL : Gtk.Orientation.VERTICAL;
            if (bar.get_orientation() !== orientation) bar.set_orientation(orientation);
            toolsRow.set_halign(Gtk.Align.START);
            infoRow.set_hexpand(wide);
            infoRow.set_margin_top(0);
            infoRow.set_margin_bottom(0);
        };
        bar.connect('map', () => {
            const surface = this.window.get_surface();
            if (!surface) return;
            state.toolbarSurface = surface;
            state.toolbarResizeSignal = surface.connect('notify::width', updateBarLayout);
            updateBarLayout();
        });
        bar.connect('unmap', () => {
            if (state.toolbarResizeSignal) {
                state.toolbarSurface.disconnect(state.toolbarResizeSignal);
                state.toolbarResizeSignal = 0;
                state.toolbarSurface = null;
            }
        });
        this.toolbarStack.add_child(bar);
        state.picture = new Gtk.Picture({can_shrink: true, content_fit: Gtk.ContentFit.CONTAIN,
            hexpand: true, vexpand: true, halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER});
        const contextClick = Gtk.GestureClick.new();
        contextClick.set_button(3);
        contextClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        contextClick.connect('released', (gesture, _presses, x, y) => {
            if (state.panDragged) return;
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this.viewerTabs.has(state.page) && !this.closing)
                    this.showFileContextMenu(state.scroll, x, y, [state.path], state);
                return GLib.SOURCE_REMOVE;
            });
        });
        state.scroll = new Gtk.ScrolledWindow({child: state.picture, hexpand: true, vexpand: true,
            hscrollbar_policy: Gtk.PolicyType.AUTOMATIC, vscrollbar_policy: Gtk.PolicyType.AUTOMATIC});
        state.scroll.add_controller(contextClick);
        this.addMiddleClickFullscreen(state.scroll);
        const panDrag = Gtk.GestureDrag.new();
        panDrag.set_button(3);
        panDrag.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        panDrag.connect('drag-begin', () => {
            state.panDragged = false;
            state.panStartX = state.scroll.get_hadjustment().get_value();
            state.panStartY = state.scroll.get_vadjustment().get_value();
        });
        panDrag.connect('drag-update', (gesture, dx, dy) => {
            if (state.zoom === 'fit' || Math.hypot(dx, dy) < 5) return;
            state.panDragged = true;
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            const horizontal = state.scroll.get_hadjustment();
            const vertical = state.scroll.get_vadjustment();
            horizontal.set_value(Math.max(horizontal.get_lower(),
                Math.min(horizontal.get_upper() - horizontal.get_page_size(), state.panStartX - dx)));
            vertical.set_value(Math.max(vertical.get_lower(),
                Math.min(vertical.get_upper() - vertical.get_page_size(), state.panStartY - dy)));
        });
        state.scroll.add_controller(panDrag);
        state.scroll.add_css_class('acdc-viewer-canvas');
        page.append(state.scroll);
        const controls = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
            halign: Gtk.Align.CENTER, margin_top: 8, margin_bottom: 8, margin_start: 12, margin_end: 12});
        controls.add_css_class('acdc-slideshow-controls');
        controls.append(this.button('go-previous-symbolic', 'Anterior', () => this.stepSlideshow(state, -1)));
        state.pauseButton = this.button('media-playback-pause-symbolic', 'Pausar (Espacio)', () => this.toggleSlideshowPause(state));
        controls.append(state.pauseButton);
        controls.append(this.button('go-next-symbolic', 'Siguiente', () => this.stepSlideshow(state, 1)));
        controls.append(new Gtk.Label({label: 'Segundos'}));
        state.slideSeconds = Gtk.SpinButton.new_with_range(1, 30, 1);
        state.slideSeconds.set_value(this.config.slideshowSeconds);
        state.slideSeconds.connect('value-changed', () => this.setSlideshowSeconds(state.slideSeconds.get_value_as_int()));
        controls.append(state.slideSeconds);
        const repeat = new Gtk.CheckButton({label: 'Repetir', active: this.config.slideshowRepeat});
        state.slideRepeat = repeat;
        repeat.connect('toggled', () => this.setSlideshowRepeat(repeat.get_active()));
        controls.append(repeat);
        const shuffle = new Gtk.CheckButton({label: 'Aleatorio', active: this.config.slideshowShuffle});
        state.slideShuffle = shuffle;
        shuffle.connect('toggled', () => this.setSlideshowShuffle(shuffle.get_active()));
        controls.append(shuffle);
        controls.append(this.button('window-close-symbolic', 'Terminar presentación (Escape)', () => this.stopSlideshow(state)));
        state.slideControls = new Gtk.Revealer({child: controls, reveal_child: false});
        page.append(state.slideControls);
        const motion = Gtk.EventControllerMotion.new();
        motion.connect('motion', () => this.showSlideControls(state));
        page.add_controller(motion);
        const scroll = Gtk.EventControllerScroll.new(Gtk.EventControllerScrollFlags.VERTICAL);
        scroll.connect('scroll', (_controller, _dx, dy) => {
            if (!dy) return true;
            if (this.config.wheelAction === 'navigate') this.moveViewer(state, dy > 0 ? 1 : -1);
            else this.changeViewerZoom(state, dy > 0 ? -1 : 1);
            return true;
        });
        state.picture.add_controller(scroll);

        const tab = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5,
            css_classes: ['acdc-document-tab']});
        state.tabName = new Gtk.Label({ellipsize: Pango.EllipsizeMode.MIDDLE,
            width_chars: 28, max_width_chars: 40});
        state.tabName.set_tooltip_text(path);
        tab.append(state.tabName);
        tab.append(this.button('window-close-symbolic', 'Cerrar pestaña', () => this.closeViewer(state)));
        const position = this.notebook.append_page(page, tab);
        this.notebook.set_tab_reorderable(page, true);
        this.viewerTabs.set(page, state);
        this.notebook.set_current_page(position);
        this.syncToolbarForPage(page);
        state.mediaNavigation = navigation || this.captureMediaNavigation(path);
        this.loadViewerPaths(state);
        this.setViewerImage(state, path);
        return state;
    }

    openVideo(path, navigation = null) {
        this.log.event('video-tab-open', {path});
        if (this.compatiblePlayer) this.stopCompatiblePlayer();
        const page = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0});
        const state = {page, path, media: null, loadTimer: 0, mediaSerial: 0,
            position: 0, wantsPlay: true, videoPaths: [path], videoPathsLoading: false,
            subtitlePath: null, wheelDelta: 0, lastWheelUs: 0, duration: 0, geometryTimer: 0, eofReached: false};
        const videoKeys = new Gtk.EventControllerKey();
        videoKeys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        videoKeys.connect('key-pressed', (_controller, keyval) => this.handleVideoKey(state, keyval));
        page.add_controller(videoKeys);
        const video = new Gtk.Box({hexpand: true, vexpand: true,
            css_classes: ['acdc-video-surface']});
        state.picture = video;
        const overlay = new Gtk.Overlay({child: video, hexpand: true, vexpand: true});
        const fullscreenClick = Gtk.GestureClick.new();
        fullscreenClick.set_button(1);
        fullscreenClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        fullscreenClick.connect('pressed', (gesture, presses) => {
            if (presses === 2) {
                this.toggleFullscreen();
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            }
        });
        overlay.add_controller(fullscreenClick);
        this.addMiddleClickFullscreen(overlay);
        const contextClick = Gtk.GestureClick.new();
        contextClick.set_button(3);
        contextClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        contextClick.connect('released', (gesture, _presses, x, y) => {
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this.videoTabs.has(state.page))
                    this.showFileContextMenu(page, x, y, [state.path], null, state);
                return GLib.SOURCE_REMOVE;
            });
        });
        overlay.add_controller(contextClick);
        const scroll = Gtk.EventControllerScroll.new(Gtk.EventControllerScrollFlags.VERTICAL);
        scroll.connect('scroll', (_controller, _dx, dy) => {
            state.wheelDelta += dy;
            const now = GLib.get_monotonic_time();
            if (Math.abs(state.wheelDelta) >= 1 && now - state.lastWheelUs >= 200000) {
                this.moveVideo(state, state.wheelDelta > 0 ? 1 : -1);
                state.wheelDelta = 0;
                state.lastWheelUs = now;
            }
            return true;
        });
        overlay.add_controller(scroll);
        page.append(overlay);
        const videoBar = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
            margin_start: 8, margin_end: 8, margin_bottom: 8});
        state.playButton = this.button('media-playback-pause-symbolic', 'Pausar (Espacio)',
            () => this.toggleVideoPlayback(state));
        videoBar.add_css_class('acdc-video-controls');
        videoBar.append(state.playButton);
        state.loopButton = new Gtk.ToggleButton({icon_name: 'media-playlist-repeat-symbolic',
            tooltip_text: 'Repetir este video'});
        state.loopButton.set_active(this.config.videoLoop);
        state.loopButton.connect('toggled', () => this.setVideoLoop(state.loopButton.get_active()));
        videoBar.append(state.loopButton);
        state.seekScale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 1, 1);
        state.seekScale.set_draw_value(false);
        state.seekScale.set_hexpand(true);
        state.seekScale.connect('change-value', (_scale, _scroll, value) => {
            if (state.media && state.duration > 0) {
                state.media.command('seek', Math.max(0, Math.min(value, state.duration)), 'absolute');
                state.position = value * 1000000;
            }
            return false;
        });
        videoBar.append(state.seekScale);
        state.videoCounter = new Gtk.Label({label: '1 / …',
            tooltip_text: 'Posición del archivo en la lista de miniaturas', css_classes: ['dim-label']});
        videoBar.append(state.videoCounter);
        state.timeLabel = new Gtk.Label({label: '0:00 / 0:00', width_chars: 13});
        videoBar.append(state.timeLabel);
        state.muteButton = this.button(this.config.videoMuted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic',
            'Activar o quitar silencio', () => this.setVideoMuted(!this.config.videoMuted));
        videoBar.append(state.muteButton);
        state.volumeScale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 200, 1);
        state.volumeScale.set_draw_value(true);
        state.volumeScale.add_mark(100, Gtk.PositionType.BOTTOM, null);
        state.volumeScale.set_tooltip_text('Volumen: 100 % original; hasta 200 % amplificado');
        state.volumeScale.set_size_request(90, -1);
        state.volumeScale.set_value(this.config.videoVolume * 100);
        state.volumeScale.connect('value-changed', () => this.setVideoVolume(state.volumeScale.get_value() / 100));
        videoBar.append(state.volumeScale);
        const subtitlesButton = new Gtk.Button({label: 'Subtítulos…', tooltip_text: 'Cargar archivo SRT o VTT'});
        state.subtitlesButton = subtitlesButton;
        subtitlesButton.connect('clicked', () => this.chooseSubtitles(state));
        videoBar.append(subtitlesButton);
        const menuButton = this.button('open-menu-symbolic', 'Menú del video',
            () => this.showFileContextMenu(menuButton, 0, menuButton.get_height(), [state.path], null, state));
        videoBar.append(menuButton);
        page.append(videoBar);
        const tab = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 5,
            css_classes: ['acdc-document-tab']});
        const tabName = new Gtk.Label({label: GLib.path_get_basename(path), ellipsize: Pango.EllipsizeMode.NONE});
        state.tabName = tabName;
        tabName.set_tooltip_text(path);
        tab.append(tabName);
        tab.append(this.button('window-close-symbolic', 'Cerrar pestaña', () => this.closeVideo(state)));
        const position = this.notebook.append_page(page, tab);
        this.notebook.set_tab_reorderable(page, true);
        this.videoTabs.set(page, state);
        this.notebook.set_current_page(position);
        state.mediaNavigation = navigation || this.captureMediaNavigation(path);
        this.loadVideoPaths(state);
        this.scheduleVideoLoad(state);
        return state;
    }

    currentViewer() {
        return this.viewerTabs.get(this.notebook.get_nth_page(this.notebook.get_current_page())) || null;
    }

    currentVideo() {
        return this.videoTabs.get(this.notebook.get_nth_page(this.notebook.get_current_page())) || null;
    }

    syncVideoTabs(activePage) {
        if (this.compatiblePlayer && this.videoTabs.has(activePage) &&
            this.compatiblePlayerOwner?.page !== activePage)
            this.stopCompatiblePlayer();
        for (const state of this.videoTabs.values()) {
            if (state.page === activePage) this.scheduleVideoLoad(state);
            else {
                this.cancelVideoLoad(state);
                this.releaseVideoMedia(state, true);
            }
        }
    }

    cancelVideoLoad(state) {
        if (state.loadTimer) {
            GLib.Source.remove(state.loadTimer);
            state.loadTimer = 0;
        }
    }

    scheduleVideoLoad(state) {
        if (this.closing || !this.videoTabs.has(state.page) || state.media || state.loadTimer || state.unavailable) return;
        state.loadTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 160, () => {
            state.loadTimer = 0;
            if (this.videoTabs.has(state.page) &&
                this.notebook.get_nth_page(this.notebook.get_current_page()) === state.page)
                this.loadVideoMedia(state);
            return GLib.SOURCE_REMOVE;
        });
    }

    releaseVideoMedia(state, preservePosition) {
        const media = state.media;
        if (!media) return;
        state.media = null;
        state.mediaSerial++;
        if (state.geometryTimer) { GLib.Source.remove(state.geometryTimer); state.geometryTimer = 0; }
        media.close();
    }

    loadVideoMedia(state) {
        if (state.media || this.closing) return;
        if (!GLib.find_program_in_path('mpv')) {
            state.unavailable = true;
            this.showMessage('mpv no está instalado', 'Instalá mpv para reproducir videos en ACDC.');
            return;
        }
        if (!this.window.get_surface()?.get_xid) {
            state.unavailable = true;
            this.playWithMpv(state.path, state);
            this.showMessage('Reproducción en ventana separada', 'La sesión gráfica no permite incrustar mpv. El video se abrió en una ventana independiente.');
            return;
        }
        const geometry = this.videoGeometry(state);
        if (!geometry) {
            if (!state.waitingForGeometry) this.log.write('INFO', `Esperando tamaño de pestaña de video: ${state.path}`);
            state.waitingForGeometry = true;
            this.scheduleVideoLoad(state);
            return;
        }
        state.waitingForGeometry = false;
        const serial = ++state.mediaSerial;
        try {
            state.media = new EmbeddedMpv({type: 'start', parent: this.window.get_surface().get_xid(),
                ...geometry, path: state.path, position: state.position / 1000000,
                volume: this.config.videoVolume, muted: this.config.videoMuted,
                subtitles: state.subtitlePath, paused: !state.wantsPlay,
                loop: this.config.videoLoop}, event => {
                if (this.closing || state.mediaSerial !== serial || !this.videoTabs.has(state.page)) return;
                this.handleEmbeddedVideoEvent(state, event);
            }, this.log);
        } catch (error) {
            this.log.write('ERROR', `Abrir video ${state.path}: ${error}`);
            this.showMessage('No se pudo abrir el video', String(error));
            return;
        }
        this.log.write('INFO', `mpv integrado: ${state.path}`);
        state.mediaReady = false;
        state.lastGeometry = geometry;
        state.geometryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            if (!state.media) { state.geometryTimer = 0; return GLib.SOURCE_REMOVE; }
            const next = this.videoGeometry(state);
            const last = state.lastGeometry;
            if (next && (next.x !== last.x || next.y !== last.y || next.width !== last.width || next.height !== last.height)) {
                state.media.send({type: 'geometry', ...next});
                state.lastGeometry = next;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    videoGeometry(state) {
        const surface = this.window.get_surface();
        if (!surface || !surface.get_xid) return null;
        const [ok, rect] = state.picture.compute_bounds(this.window);
        if (!ok || rect.get_width() < 2 || rect.get_height() < 2) {
            if (!state.loggedGeometry) {
                this.log.write('WARN', `Video sin geometría: visible=${state.page.get_visible()} ancho=${state.picture.get_width()} alto=${state.picture.get_height()} bounds=${ok ? `${rect.get_width()}x${rect.get_height()}` : 'no'}`);
                state.loggedGeometry = true;
            }
            return null;
        }
        const scale = this.window.get_scale_factor();
        return {x: Math.round(rect.get_x() * scale), y: Math.round(rect.get_y() * scale),
            width: Math.round(rect.get_width() * scale), height: Math.round(rect.get_height() * scale)};
    }

    handleEmbeddedVideoEvent(state, event) {
        if (event.type === 'ready') {
            state.mediaReady = true;
            if (state.pendingSubtitlePath) {
                const path = state.pendingSubtitlePath;
                state.pendingSubtitlePath = null;
                this.loadSubtitles(state, path);
            }
        } else if (event.type === 'property') {
            const value = event.value;
            if (event.name === 'time-pos' && Number.isFinite(value)) {
                state.position = value * 1000000;
                state.seekScale.set_value(value);
                if (value + 0.5 < state.duration) state.eofReached = false;
            } else if (event.name === 'duration' && Number.isFinite(value)) {
                state.duration = value;
                state.seekScale.set_range(0, Math.max(1, value));
            } else if (event.name === 'pause' && typeof value === 'boolean') {
                state.wantsPlay = !value;
                state.playButton.set_icon_name(value ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic');
            } else if (event.name === 'eof-reached' && value === true) {
                state.eofReached = true;
                if (!this.config.videoLoop) {
                    state.wantsPlay = false;
                    state.playButton.set_icon_name('media-playback-start-symbolic');
                }
            }
            const format = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
            state.timeLabel.set_label(`${format(state.position / 1000000)} / ${format(state.duration)}`);
        } else if (event.type === 'wheel') {
            this.moveVideo(state, event.direction);
        } else if (event.type === 'double-click' || event.type === 'middle-click') {
            this.toggleFullscreen();
        } else if (event.type === 'context') {
            const scale = this.window.get_scale_factor();
            this.showFileContextMenu(state.picture, event.x / scale, event.y / scale, [state.path], null, state);
        } else if (event.type === 'error' || event.type === 'exit') {
            this.log.write('ERROR', `mpv integrado ${state.path}: ${event.message || 'proceso terminado'}`);
            this.releaseVideoMedia(state, true);
            this.showMessage('No se pudo reproducir el video', event.message || 'mpv terminó inesperadamente.');
        }
    }

    toggleVideoPlayback(state) {
        this.log.event('video-toggle-playback', {path: state.path, position: state.position, wasPlaying: state.wantsPlay});
        state.wantsPlay = !state.wantsPlay;
        if (state.media) {
            if (state.wantsPlay && state.eofReached) {
                state.media.command('seek', 0, 'absolute');
                state.eofReached = false;
            }
            state.media.command('set_property', 'pause', !state.wantsPlay);
        } else if (state.wantsPlay) this.scheduleVideoLoad(state);
    }

    resetVideoPlayback(state, play) {
        state.position = 0;
        state.eofReached = false;
        state.wantsPlay = play;
        state.seekScale.set_value(0);
        state.playButton.set_icon_name(play ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        if (state.media) {
            if (!play) state.media.command('set_property', 'pause', true);
            state.media.command('seek', 0, 'absolute');
            if (play) state.media.command('set_property', 'pause', false);
        } else if (play && (this.compatiblePlayerOwner === state || (state.unavailable && !this.window.get_surface()?.get_xid))) {
            this.playWithMpv(state.path, state);
        } else if (play) {
            this.scheduleVideoLoad(state);
        } else {
            this.cancelVideoLoad(state);
            if (this.compatiblePlayerOwner === state) this.stopCompatiblePlayer();
        }
    }

    setVideoLoop(enabled) {
        this.log.event('video-loop', {enabled});
        if (this.config.videoLoop === Boolean(enabled)) return;
        this.config.videoLoop = Boolean(enabled);
        for (const state of this.videoTabs.values()) {
            if (state.loopButton.get_active() !== this.config.videoLoop)
                state.loopButton.set_active(this.config.videoLoop);
            state.media?.command('set_property', 'loop-file', this.config.videoLoop ? 'inf' : 'no');
            if (this.config.videoLoop && state.eofReached && state.media) {
                state.media.command('seek', 0, 'absolute');
                state.media.command('set_property', 'pause', false);
                state.eofReached = false;
                state.wantsPlay = true;
            }
        }
        this.save();
    }

    stopCompatiblePlayer() {
        if (this.compatiblePlayer) this.log.event('external-video-stop-request', {pid: this.compatiblePlayer.get_identifier()});
        this.compatiblePlayerSerial++;
        try { this.compatiblePlayer?.force_exit(); } catch (_) {}
        this.compatiblePlayer = null;
        this.compatiblePlayerOwner = null;
    }

    playWithMpv(path, state = null) {
        if (!GLib.find_program_in_path('mpv')) {
            this.showMessage('mpv no está instalado', 'Instalá mpv para usar el modo fluido.');
            return;
        }
        const position = state?.position ?? 0;
        const args = compatibleMpvArgs(path, {x11: Boolean(GLib.getenv('DISPLAY')),
            position, volume: this.config.videoVolume, muted: this.config.videoMuted,
            subtitles: state?.subtitlePath, loop: this.config.videoLoop});
        let process;
        try {
            process = Gio.Subprocess.new(args,
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (error) {
            this.log.write('ERROR', `Modo fluido: ${error}`);
            this.showMessage('No se pudo abrir el modo fluido', String(error));
            return;
        }
        if (state) {
            state.wantsPlay = false;
            this.cancelVideoLoad(state);
            state.media?.command('set_property', 'pause', true);
        }
        this.stopCompatiblePlayer();
        const serial = ++this.compatiblePlayerSerial;
        this.compatiblePlayer = process;
        this.compatiblePlayerOwner = state;
        this.log.watchProcess(process, 'mpv-external', {path}, () => serial !== this.compatiblePlayerSerial || this.closing);
        this.log.write('INFO', `Modo fluido: ${path}`);
        process.wait_async(null, (source, result) => {
            try {
                source.wait_finish(result);
                if (serial === this.compatiblePlayerSerial && !source.get_successful() && !this.closing)
                    this.showMessage('El modo fluido terminó con un error', 'Consultá el registro de ACDC para identificar el archivo.');
            } catch (error) {
                if (serial === this.compatiblePlayerSerial && !this.closing)
                    this.log.write('WARN', `Modo fluido: ${error}`);
            }
            if (serial === this.compatiblePlayerSerial) {
                this.compatiblePlayer = null;
                this.compatiblePlayerOwner = null;
            }
        });
    }

    browserMediaNavigation() {
        const loading = this.scanLoading || this.recursiveSearchActive;
        const cached = this.mediaSequence;
        if (cached && cached.kinds === this.kinds && cached.metadata === this.fileMetadata &&
            cached.sourceFolder === this.folder && cached.loading === loading) return cached;
        const paths = [];
        const ordered = this.sortedModel.get_sorter() ? null : this.visible;
        const count = this.sortedModel.get_n_items();
        for (let index = 0; index < count; index++) {
            const path = ordered ? ordered[index] : this.sortedModel.get_item(index).get_string();
            const kind = this.kindOf(path);
            if (kind === 'image' || kind === 'video') paths.push(path);
        }
        return this.mediaSequence = {paths, metadata: this.fileMetadata, kinds: this.kinds, sourceFolder: this.folder, loading};
    }

    captureMediaNavigation(path) {
        const navigation = this.browserMediaNavigation();
        return GLib.path_get_dirname(path) === this.folder || mediaPosition(navigation.paths, path) >= 0 ? navigation : null;
    }

    applyMediaNavigation(state, navigation) {
        state.mediaNavigation = navigation;
        if (this.viewerTabs.has(state.page)) {
            state.viewerPaths = navigation.paths;
            state.viewerMetadata = navigation.metadata;
            state.viewerPathsLoading = navigation.loading;
            this.updateViewerCounter(state);
            if (!navigation.loading && state.pendingViewerEdge) {
                const end = state.pendingViewerEdge === 'end';
                state.pendingViewerEdge = null; state.pendingViewerMove = 0;
                this.jumpViewerToEdge(state, end);
            } else if (!navigation.loading && state.pendingViewerMove) {
                const direction = state.pendingViewerMove; state.pendingViewerMove = 0;
                this.moveViewer(state, direction);
            }
        } else if (this.videoTabs.has(state.page)) {
            state.videoPaths = navigation.paths;
            state.videoMetadata = navigation.metadata;
            state.videoPathsLoading = navigation.loading;
            this.updateVideoCounter(state);
            if (!navigation.loading && state.pendingVideoEdge) {
                const end = state.pendingVideoEdge === 'end';
                state.pendingVideoEdge = null; state.pendingMove = 0;
                this.jumpVideoToEdge(state, end);
            } else if (!navigation.loading && state.pendingMove) {
                const direction = state.pendingMove; state.pendingMove = 0;
                this.moveVideo(state, direction);
            }
        }
    }

    refreshMediaNavigationFromBrowser() {
        // Finding a subfolder must not empty the sequence of already open media tabs.
        if (this.quickFolderQuery) return;
        const states = [...this.viewerTabs.values(), ...this.videoTabs.values()].filter(state =>
            state.mediaNavigation?.sourceFolder === this.folder);
        if (!states.length) return;
        const navigation = this.browserMediaNavigation();
        for (const state of states) this.applyMediaNavigation(state, navigation);
    }

    showMediaPath(state, path) {
        this.log.event('viewer-file-change', {from: state.path, to: path});
        if (!path || path === state.path) return state;
        const video = (state.mediaNavigation?.kinds?.get(path) || this.kindOf(path)) === 'video';
        if (!video && this.viewerTabs.has(state.page)) { this.setViewerImage(state, path); return state; }
        if (video && this.videoTabs.has(state.page)) { this.setVideoPath(state, path); return state; }
        const position = this.notebook.page_num(state.page);
        const navigation = state.mediaNavigation || {paths: state.viewerPaths || state.videoPaths,
            metadata: state.viewerMetadata || state.videoMetadata, loading: false, sourceFolder: null};
        if (this.viewerTabs.has(state.page)) this.closeViewer(state);
        else if (this.videoTabs.has(state.page)) this.closeVideo(state);
        else return null;
        const next = video ? this.openVideo(path, navigation) : this.openViewer(path, navigation);
        this.notebook.reorder_child(next.page, position);
        this.notebook.set_current_page(this.notebook.page_num(next.page));
        return next;
    }

    sortedVideoPaths(paths, metadata = this.fileMetadata || new Map(), alreadyFiltered = false) {
        const options = {by: this.config.sortBy, descending: this.config.sortDescending,
            foldersFirst: false, metadata, kindOf: () => 'video'};
        return (alreadyFiltered ? paths.slice() : paths.filter(path => this.kindOf(path) === 'video')).sort((left, right) =>
            compareBrowserPaths(left, right, options));
    }

    updateVideoCounter(state) {
        const paths = state.videoPaths || [state.path];
        const index = mediaPosition(paths, state.path);
        state.videoCounter.set_label(`${index < 0 ? '—' : index + 1} / ${state.videoPathsLoading ? '…' : paths.length}`);
    }

    loadVideoPaths(state) {
        if (state.mediaNavigation) { this.applyMediaNavigation(state, state.mediaNavigation); return; }
        const folder = GLib.path_get_dirname(state.path);
        if (this.folder === folder && this.entries.length) {
            state.videoMetadata = new Map(this.fileMetadata);
            state.videoPaths = this.sortedVideoPaths(this.entries.includes(state.path)
                ? this.entries : [...this.entries, state.path]);
            if (!this.scanLoading) {
                this.updateVideoCounter(state);
                return;
            }
        }
        state.videoPathsLoading = true;
        this.updateVideoCounter(state);
        state.videoPathsCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        state.videoPathsCancellable = cancellable;
        const serial = (state.videoPathsSerial || 0) + 1;
        state.videoPathsSerial = serial;
        const paths = [];
        const metadata = new Map();
        const directory = Gio.File.new_for_path(folder);
        directory.enumerate_children_async('standard::name,standard::type,standard::content-type,standard::size,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                let enumerator;
                try { enumerator = file.enumerate_children_finish(result); }
                catch (e) {
                    if (state.videoPathsSerial !== serial || !this.videoTabs.has(state.page)) return;
                    state.videoPathsLoading = false;
                    this.updateVideoCounter(state);
                    this.log.write('WARN', `Videos de carpeta: ${e}`);
                    return;
                }
                if (state.videoPathsSerial !== serial || !this.videoTabs.has(state.page)) {
                    this.closeEnumerator(enumerator);
                    return;
                }
                const next = () => enumerator.next_files_async(128, GLib.PRIORITY_DEFAULT, cancellable, (source, response) => {
                    try {
                        const infos = source.next_files_finish(response);
                        if (state.videoPathsSerial !== serial || !this.videoTabs.has(state.page)) {
                            this.closeEnumerator(enumerator);
                            return;
                        }
                        if (!infos.length) {
                            this.closeEnumerator(enumerator);
                            if (!paths.includes(state.path) && GLib.file_test(state.path, GLib.FileTest.IS_REGULAR))
                                paths.push(state.path);
                            state.videoPaths = this.sortedVideoPaths(paths, metadata, true);
                            state.videoMetadata = metadata;
                            state.videoPathsLoading = false;
                            state.videoPathsCancellable = null;
                            this.updateVideoCounter(state);
                            if (state.pendingVideoEdge) {
                                const atEnd = state.pendingVideoEdge === 'end';
                                state.pendingVideoEdge = null;
                                state.pendingMove = 0;
                                this.jumpVideoToEdge(state, atEnd);
                            } else if (state.pendingMove) {
                                const direction = state.pendingMove;
                                state.pendingMove = 0;
                                this.moveVideo(state, direction);
                            }
                            return;
                        }
                        for (const info of infos) {
                            if (info.get_file_type() !== Gio.FileType.REGULAR &&
                                info.get_file_type() !== Gio.FileType.SYMBOLIC_LINK) continue;
                            const path = directory.get_child(info.get_name()).get_path();
                            const mime = info.get_content_type() ? Gio.content_type_get_mime_type(info.get_content_type()) || '' : '';
                            if (mime.startsWith('video/') || VIDEO.test(path)) {
                                paths.push(path);
                                metadata.set(path, fileDetails(info));
                            }
                        }
                        next();
                    } catch (e) {
                        this.closeEnumerator(enumerator);
                        if (state.videoPathsSerial !== serial || !this.videoTabs.has(state.page)) return;
                        state.videoPathsLoading = false;
                        state.videoPathsCancellable = null;
                        this.updateVideoCounter(state);
                        this.log.write('WARN', `Videos de carpeta: ${e}`);
                    }
                });
                next();
            });
    }

    moveVideo(state, direction) {
        this.log.event('video-navigate', {path: state.path, direction});
        if (!this.videoTabs.has(state.page)) return;
        const paths = state.videoPaths;
        const index = mediaPosition(paths, state.path);
        if (state.videoPathsLoading) {
            state.pendingMove = (state.pendingMove || 0) + direction;
            return;
        }
        if (!paths.length) return;
        const base = index < 0 ? (direction > 0 ? -1 : 0) : index;
        const next = paths[((base + direction) % paths.length + paths.length) % paths.length];
        this.showMediaPath(state, next);
    }

    setVideoPath(state, next) {
        this.log.event('video-file-change', {from: state.path, to: next});
        if (next === state.path) return;
        if (this.compatiblePlayerOwner === state) this.stopCompatiblePlayer();
        this.cancelVideoLoad(state);
        this.releaseVideoMedia(state, false);
        this.clearSubtitles(state);
        state.path = next;
        this.updateVideoCounter(state);
        state.position = 0;
        state.wantsPlay = true;
        state.duration = 0;
        state.eofReached = false;
        state.unavailable = false;
        state.seekScale.set_range(0, 1);
        state.seekScale.set_value(0);
        state.timeLabel.set_label('0:00 / 0:00');
        state.tabName.set_label(GLib.path_get_basename(next));
        state.tabName.set_tooltip_text(next);
        this.scheduleVideoLoad(state);
    }

    jumpVideoToEdge(state, atEnd) {
        if (!this.videoTabs.has(state.page)) return;
        if (state.videoPathsLoading) {
            state.pendingVideoEdge = atEnd ? 'end' : 'start';
            state.pendingMove = 0;
            return;
        }
        const paths = state.videoPaths || [state.path];
        if (!paths.length) return;
        this.showMediaPath(state, paths[atEnd ? paths.length - 1 : 0]);
    }

    seekVideo(state, seconds) {
        this.log.event('video-seek', {path: state.path, seconds});
        if (!state.media) return;
        state.media.command('seek', seconds, 'relative');
    }

    chooseSubtitles(state) {
        const videoPath = state.path;
        const dialog = new Gtk.FileDialog({title: 'Cargar subtítulos (.srt o .vtt)'});
        const filter = new Gtk.FileFilter();
        filter.set_name('Subtítulos SRT o WebVTT');
        filter.add_suffix('srt');
        filter.add_suffix('vtt');
        filter.add_suffix('SRT');
        filter.add_suffix('VTT');
        const filters = Gio.ListStore.new(Gtk.FileFilter);
        filters.append(filter);
        dialog.set_filters(filters);
        dialog.set_default_filter(filter);
        dialog.set_initial_folder(Gio.File.new_for_path(GLib.path_get_dirname(state.path)));
        dialog.open(this.window, null, (_dialog, result) => {
            try {
                const file = dialog.open_finish(result);
                if (this.closing || !this.videoTabs.has(state.page) || state.path !== videoPath) return;
                const path = file.get_path();
                if (!path) throw new Error('Elegí un archivo local de subtítulos.');
                if (!/\.(srt|vtt)$/i.test(path)) throw new Error('ACDC admite subtítulos .srt y .vtt.');
                if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR)) throw new Error('No se pudo leer el archivo.');
                this.loadSubtitles(state, path);
            } catch (e) {
                if (!this.closing && this.videoTabs.has(state.page) && state.path === videoPath &&
                    !/dismiss|cancel/i.test(String(e)))
                    this.showMessage('No se pudieron cargar los subtítulos', String(e));
            }
        });
    }

    clearSubtitles(state) {
        state.subtitleSerial = (state.subtitleSerial || 0) + 1;
        state.pendingSubtitlePath = null;
        if (state.subtitlePath) state.media?.command('set_property', 'sid', 'no');
        state.subtitlePath = null;
        state.subtitlesButton?.set_label('Subtítulos…');
        state.subtitlesButton?.set_tooltip_text('Cargar archivo SRT o VTT');
    }

    loadSubtitles(state, path) {
        const media = state.media;
        if (!media || !state.mediaReady) {
            state.pendingSubtitlePath = path;
            this.scheduleVideoLoad(state);
            return;
        }
        const serial = state.subtitleSerial = (state.subtitleSerial || 0) + 1;
        const current = () => !this.closing && this.videoTabs.has(state.page) &&
            state.media === media && state.subtitleSerial === serial;
        const fail = error => {
            this.log.write('ERROR', `Subtítulos ${path}: ${error}`);
            this.showMessage('No se pudieron cargar los subtítulos', `${GLib.path_get_basename(path)}\n${error}`);
        };
        media.request(['sub-add', path, 'select'], response => {
            if (!current()) return;
            if (response.error !== 'success') { fail(response.error); return; }
            media.command('set_property', 'sub-visibility', true);
            media.request(['get_property', 'track-list'], result => {
                if (!current()) return;
                const track = result.data?.find(item => item.type === 'sub' && item.selected);
                if (result.error !== 'success' || !track) {
                    fail('mpv no encontró una pista de subtítulos válida en el archivo.');
                    return;
                }
                state.subtitlePath = path;
                state.subtitlesButton.set_label('Subtítulos ✓');
                state.subtitlesButton.set_tooltip_text(`Cargados: ${GLib.path_get_basename(path)}`);
                this.log.write('INFO', `Subtítulos confirmados por mpv: ${path}`);
            });
        });
    }

    closeViewer(state) {
        this.log.event('image-tab-close', {path: state.path});
        if (state.slideshow) this.stopSlideshow(state);
        state.viewerPathsSerial = (state.viewerPathsSerial || 0) + 1;
        state.viewerPathsCancellable?.cancel();
        this.thumbs.cancelOwner(state);
        state.texture = null;
        state.picture.set_paintable(null);
        const position = this.notebook.page_num(state.page);
        if (position >= 0) this.notebook.remove_page(position);
        this.viewerTabs.delete(state.page);
        this.toolbarStack.remove(state.bar);
        this.syncToolbarForPage(this.notebook.get_nth_page(this.notebook.get_current_page()));
    }

    copyViewerImage(state) {
        if (!this.viewerTabs.has(state.page)) return;
        const path = state.path;
        const serial = state.serial;
        const transform = this.viewerTransform(state);
        const request = this.clipboardCopyRequest = {};
        const revision = this.clipboardRevision;
        const copy = texture => {
            if (request !== this.clipboardCopyRequest || revision !== this.clipboardRevision ||
                !this.viewerTabs.has(state.page) || state.serial !== serial ||
                this.viewerTransform(state) !== transform) return;
            if (!texture) {
                state.status.set_label('No se pudo copiar la imagen');
                return;
            }
            try {
                const provider = Gdk.ContentProvider.new_for_bytes('image/png', texture.save_to_png_bytes());
                if (!this.clipboard.set_content(provider))
                    throw new Error('El portapapeles rechazó la imagen.');
                state.status.set_label('Imagen copiada');
                this.log.write('INFO', `Imagen copiada al portapapeles: ${path}`);
            } catch (error) {
                this.log.write('ERROR', `Copiar imagen ${path}: ${error}`);
                state.status.set_label('No se pudo copiar la imagen');
            }
        };
        if (state.nativeLoaded && state.texture) copy(state.texture);
        else {
            state.status.set_label('Preparando imagen para copiar…');
            this.thumbs.request(path, 8192, copy, true, 'image', transform, state);
        }
    }

    sortedViewerPaths(paths, metadata = new Map()) {
        const options = {
            by: this.config.sortBy, descending: this.config.sortDescending,
            foldersFirst: false, metadata, kindOf: () => 'image',
        };
        return paths.slice().sort((left, right) => compareBrowserPaths(left, right, options));
    }

    updateViewerCounter(state) {
        const paths = state.viewerPaths || [state.path];
        const index = mediaPosition(paths, state.path);
        const current = index < 0 ? '—' : String(index + 1);
        state.imageCounter.set_label(`${current} / ${state.viewerPathsLoading ? '…' : paths.length}`);
    }

    setViewerPaths(state, paths, metadata, loading = false) {
        if (!this.viewerTabs.has(state.page)) return;
        const all = paths.includes(state.path) ? paths : [...paths, state.path];
        state.viewerPaths = this.sortedViewerPaths(all, metadata);
        state.viewerMetadata = metadata;
        state.viewerPathsLoading = loading;
        this.updateViewerCounter(state);
        if (!loading && state.pendingViewerEdge) {
            const atEnd = state.pendingViewerEdge === 'end';
            state.pendingViewerEdge = null;
            state.pendingViewerMove = 0;
            this.jumpViewerToEdge(state, atEnd);
        } else if (!loading && state.pendingViewerMove) {
            const direction = state.pendingViewerMove;
            state.pendingViewerMove = 0;
            this.moveViewer(state, direction);
        }
    }

    refreshViewerPathsFromCurrentFolder(state) {
        if (state.mediaNavigation) { this.refreshMediaNavigationFromBrowser(); return; }
        if (GLib.path_get_dirname(state.path) !== this.folder || this.recursiveSearchActive) return;
        this.setViewerPaths(state, this.entries.filter(path => this.kindOf(path) === 'image'),
            this.fileMetadata || new Map(), this.scanLoading);
    }

    loadViewerPaths(state) {
        if (state.mediaNavigation) { this.applyMediaNavigation(state, state.mediaNavigation); return; }
        const folder = GLib.path_get_dirname(state.path);
        if (folder === this.folder && !this.recursiveSearchActive) {
            this.refreshViewerPathsFromCurrentFolder(state);
            return;
        }
        state.viewerPathsLoading = true;
        this.updateViewerCounter(state);
        const serial = (state.viewerPathsSerial || 0) + 1;
        state.viewerPathsSerial = serial;
        const cancellable = new Gio.Cancellable();
        state.viewerPathsCancellable = cancellable;
        const directory = Gio.File.new_for_path(folder);
        const paths = [];
        const metadata = new Map();
        directory.enumerate_children_async('standard::name,standard::type,standard::content-type,standard::size,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                let enumerator;
                try { enumerator = file.enumerate_children_finish(result); }
                catch (error) {
                    if (serial === state.viewerPathsSerial && this.viewerTabs.has(state.page)) {
                        state.viewerPathsLoading = false;
                        state.imageCounter.set_label('— / —');
                        this.log.write('WARN', `Contador de imágenes ${folder}: ${error}`);
                    }
                    return;
                }
                if (serial !== state.viewerPathsSerial || !this.viewerTabs.has(state.page)) {
                    this.closeEnumerator(enumerator);
                    return;
                }
                const next = () => enumerator.next_files_async(128, GLib.PRIORITY_DEFAULT, cancellable, (source, response) => {
                    try {
                        const infos = source.next_files_finish(response);
                        if (serial !== state.viewerPathsSerial || !this.viewerTabs.has(state.page)) {
                            this.closeEnumerator(enumerator);
                            return;
                        }
                        if (!infos.length) {
                            this.closeEnumerator(enumerator);
                            state.viewerPathsCancellable = null;
                            this.setViewerPaths(state, paths, metadata);
                            return;
                        }
                        for (const info of infos) {
                            if (info.get_file_type() !== Gio.FileType.REGULAR &&
                                info.get_file_type() !== Gio.FileType.SYMBOLIC_LINK) continue;
                            const path = directory.get_child(info.get_name()).get_path();
                            const type = info.get_content_type();
                            const mime = type ? Gio.content_type_get_mime_type(type) || '' : '';
                            if (!mime.startsWith('image/') && !IMAGE.test(path)) continue;
                            paths.push(path);
                            metadata.set(path, fileDetails(info));
                        }
                        next();
                    } catch (error) {
                        this.closeEnumerator(enumerator);
                        if (serial === state.viewerPathsSerial && this.viewerTabs.has(state.page)) {
                            state.viewerPathsLoading = false;
                            state.imageCounter.set_label('— / —');
                            this.log.write('WARN', `Contador de imágenes ${folder}: ${error}`);
                        }
                    }
                });
                next();
            });
    }

    startSlideshow(state) {
        if (this.slideshowState && this.slideshowState !== state) this.stopSlideshow(this.slideshowState);
        if (state.slideshow) return;
        const files = state.viewerPaths || [state.path];
        const photos = files.filter(path => (state.mediaNavigation?.kinds?.get(path) || this.kindOf(path)) === 'image');
        state.slidePaths = photos.includes(state.path) ? photos : [state.path];
        if (this.config.slideshowShuffle) {
            const remaining = state.slidePaths.filter(path => path !== state.path);
            for (let index = remaining.length - 1; index > 0; index--) {
                const other = Math.floor(Math.random() * (index + 1));
                [remaining[index], remaining[other]] = [remaining[other], remaining[index]];
            }
            state.slidePaths = [state.path, ...remaining];
        }
        state.slideshow = true;
        state.slidePaused = false;
        state.pauseButton.set_icon_name('media-playback-pause-symbolic');
        state.pauseButton.set_tooltip_text('Pausar (Espacio)');
        state.wasFullscreen = Boolean(this.isFullscreen);
        this.slideshowState = state;
        this.toolbar.set_visible(false);
        this.notebook.set_show_tabs(false);
        state.bar.set_visible(false);
        state.scroll.add_css_class('acdc-slideshow');
        this.setViewerZoom(state, 'fit');
        if (!this.isFullscreen) this.toggleFullscreen();
        this.showSlideControls(state);
        if (!state.imageLoading) this.scheduleSlide(state);
    }

    stopSlideshow(state) {
        if (!state.slideshow) return;
        state.slideshow = false;
        if (state.slideTimer) { GLib.Source.remove(state.slideTimer); state.slideTimer = 0; }
        if (state.controlsTimer) { GLib.Source.remove(state.controlsTimer); state.controlsTimer = 0; }
        state.slideControls.set_reveal_child(false);
        state.scroll.remove_css_class('acdc-slideshow');
        state.bar.set_visible(true);
        this.toolbar.set_visible(true);
        this.notebook.set_show_tabs(true);
        if (!state.wasFullscreen && this.isFullscreen) this.toggleFullscreen();
        this.slideshowState = null;
    }

    showSlideControls(state) {
        if (!state.slideshow) return;
        state.slideControls.set_reveal_child(true);
        if (state.controlsTimer) GLib.Source.remove(state.controlsTimer);
        state.controlsTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            state.controlsTimer = 0;
            if (state.slideshow) state.slideControls.set_reveal_child(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    scheduleSlide(state) {
        if (state.slideTimer) { GLib.Source.remove(state.slideTimer); state.slideTimer = 0; }
        if (!state.slideshow || state.slidePaused) return;
        state.slideTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this.config.slideshowSeconds, () => {
            state.slideTimer = 0;
            this.stepSlideshow(state, 1);
            return GLib.SOURCE_REMOVE;
        });
    }

    stepSlideshow(state, direction) {
        if (!state.slideshow) return;
        if (state.slideTimer) { GLib.Source.remove(state.slideTimer); state.slideTimer = 0; }
        const index = state.slidePaths.indexOf(state.path);
        const next = index + direction;
        if ((next < 0 || next >= state.slidePaths.length) && !this.config.slideshowRepeat) {
            this.stopSlideshow(state);
            return;
        }
        const path = state.slidePaths[(next + state.slidePaths.length) % state.slidePaths.length];
        this.setViewerImage(state, path);
    }

    toggleSlideshowPause(state) {
        if (!state.slideshow) return;
        state.slidePaused = !state.slidePaused;
        state.pauseButton.set_icon_name(state.slidePaused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic');
        state.pauseButton.set_tooltip_text(state.slidePaused ? 'Continuar (Espacio)' : 'Pausar (Espacio)');
        if (!state.imageLoading) this.scheduleSlide(state);
        this.showSlideControls(state);
    }

    closeVideo(state) {
        this.log.event('video-tab-close', {path: state.path, position: state.position});
        if (this.compatiblePlayerOwner === state) this.stopCompatiblePlayer();
        state.videoPathsSerial = (state.videoPathsSerial || 0) + 1;
        state.videoPathsCancellable?.cancel();
        this.videoTabs.delete(state.page);
        this.cancelVideoLoad(state);
        this.clearSubtitles(state);
        this.releaseVideoMedia(state, false);
        const position = this.notebook.page_num(state.page);
        if (position >= 0) this.notebook.remove_page(position);
    }

    setViewerImage(state, path) {
        this.thumbs.cancelOwner(state);
        this.thumbs.clearPrefetch(path);
        state.path = path;
        state.serial++;
        state.zoom = 'fit';
        state.rotation = 0;
        state.flipHorizontal = false;
        state.flipVertical = false;
        state.nativeLoaded = false;
        state.imageLoading = true;
        state.loadStartedUs = GLib.get_monotonic_time();
        state.texture = null;
        const serial = state.serial;
        const name = GLib.path_get_basename(path);
        state.name.set_label(name);
        state.name.set_tooltip_text(path);
        state.tabName.set_label(name);
        state.tabName.set_tooltip_text(path);
        this.updateViewerCounter(state);
        this.log.write('INFO', `Imagen: ${path}`);
        // A cached full preview is delivered synchronously. Skip the intermediate thumbnail.
        if (!this.thumbs.cached(path, 1600)) {
            const small = this.thumbs.cached(path, this.config.browserView === 'grid' ? this.browserThumbnailPixels() : 88);
            state.picture.set_paintable(small);
            this.applyViewerPresentation(state);
            state.status.set_label(small ? 'Cargando detalle…' : 'Cargando…');
        }
        this.requestViewerTexture(state, 1600, serial);
        this.preloadViewerNeighbors(state);
    }

    requestViewerTexture(state, size, serial = state.serial) {
        const transform = this.viewerTransform(state);
        const textureSerial = ++state.textureSerial;
        this.thumbs.request(state.path, size, texture => {
            if (this.viewerTabs.has(state.page) && serial === state.serial && textureSerial === state.textureSerial) {
                if (texture) {
                    state.texture = texture;
                    if (size >= 8192) state.nativeLoaded = true;
                    this.applyViewerPresentation(state);
                    state.status.set_label('');
                    if (size === 1600 && !transform)
                        this.log.write('INFO', `Visor listo en ${Math.round((GLib.get_monotonic_time() - state.loadStartedUs) / 1000)} ms: ${state.path}`);
                } else if (!state.picture.get_paintable()) {
                    state.status.set_label('No se pudo abrir la imagen');
                }
                if (state.imageLoading) {
                    state.imageLoading = false;
                    if (state.slideshow) this.scheduleSlide(state);
                }
            }
        }, true, 'image', transform, state);
    }

    viewerTransform(state) {
        const ops = [];
        if (state.rotation === 90) ops.push('r90');
        if (state.rotation === 180) ops.push('r180');
        if (state.rotation === 270) ops.push('r270');
        if (state.flipHorizontal) ops.push('fh');
        if (state.flipVertical) ops.push('fv');
        return ops.join(',');
    }

    applyViewerPresentation(state) {
        const texture = state.texture || state.picture.get_paintable();
        if (!texture) return;
        state.picture.set_paintable(texture);
        if (state.zoom === 'fit') {
            state.picture.set_content_fit(Gtk.ContentFit.CONTAIN);
            state.picture.set_hexpand(true);
            state.picture.set_vexpand(true);
            state.picture.set_halign(Gtk.Align.CENTER);
            state.picture.set_valign(Gtk.Align.CENTER);
            state.picture.set_size_request(-1, -1);
            state.zoomLabel.set_label('Ajustar');
            return;
        }
        state.picture.set_content_fit(Gtk.ContentFit.CONTAIN);
        state.picture.set_hexpand(false);
        state.picture.set_vexpand(false);
        state.picture.set_halign(Gtk.Align.START);
        state.picture.set_valign(Gtk.Align.START);
        state.picture.set_size_request(Math.ceil(texture.get_width() * state.zoom),
            Math.ceil(texture.get_height() * state.zoom));
        state.zoomLabel.set_label(`${Math.round(state.zoom * 100)}%`);
    }

    setViewerZoom(state, zoom, requestNative = false) {
        state.zoom = zoom;
        if (requestNative && !state.nativeLoaded) {
            state.status.set_label('Cargando tamaño real…');
            this.requestViewerTexture(state, 8192);
        }
        this.applyViewerPresentation(state);
    }

    changeViewerZoom(state, direction) {
        const levels = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
        const current = state.zoom === 'fit' ? 0.75 : state.zoom;
        let index = levels.findIndex(level => level >= current);
        if (index < 0) index = levels.length - 1;
        index = Math.max(0, Math.min(levels.length - 1, index + direction));
        this.setViewerZoom(state, levels[index], true);
    }

    rotateViewer(state) {
        state.rotation = (state.rotation + 90) % 360;
        state.nativeLoaded = false;
        state.status.set_label('Aplicando rotación…');
        this.requestViewerTexture(state, state.zoom === 'fit' ? 1600 : 8192);
    }

    flipViewer(state, direction) {
        if (direction === 'horizontal') state.flipHorizontal = !state.flipHorizontal;
        else state.flipVertical = !state.flipVertical;
        state.nativeLoaded = false;
        state.status.set_label('Aplicando volteo…');
        this.requestViewerTexture(state, state.zoom === 'fit' ? 1600 : 8192);
    }

    addMiddleClickFullscreen(widget) {
        const click = Gtk.GestureClick.new();
        click.set_button(2);
        click.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        click.connect('released', gesture => {
            this.toggleFullscreen();
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
        });
        widget.add_controller(click);
    }

    toggleFullscreen() {
        if (this.isFullscreen) {
            this.window.unfullscreen();
            this.isFullscreen = false;
        } else {
            this.window.fullscreen();
            this.isFullscreen = true;
        }
    }

    showViewerInfo(state) {
        const file = Gio.File.new_for_path(state.path);
        try {
            const info = file.query_info('standard::display-name,standard::size,standard::content-type,time::modified',
                Gio.FileQueryInfoFlags.NONE, null);
            const size = GLib.format_size(info.get_size());
            const contentType = Gio.content_type_get_mime_type(info.get_content_type() || '') || 'desconocido';
            const modified = info.get_modification_date_time();
            const dimensions = state.texture ? `${state.texture.get_width()} × ${state.texture.get_height()} px` : 'cargando';
            this.showMessage(info.get_display_name(), `Tipo: ${contentType}\nTamaño: ${size}\nDimensiones mostradas: ${dimensions}\nModificado: ${modified ? modified.format('%d/%m/%Y %H:%M') : 'desconocido'}\n\n${state.path}`);
        } catch (e) {
            this.log.write('ERROR', `Información: ${e}`);
            this.showMessage('No se pudo leer la información', String(e));
        }
    }

    preloadViewerNeighbors(state) {
        const files = state.viewerPaths || [state.path];
        const index = mediaPosition(files, state.path);
        if (index < 0 || files.length < 2) return;
        for (const offset of files.length === 2 ? [1] : [-1, 1]) {
            const neighbor = files[(index + offset + files.length) % files.length];
            if ((state.mediaNavigation?.kinds?.get(neighbor) || this.kindOf(neighbor)) !== 'image') continue;
            if (!this.thumbs.cached(neighbor, 1600))
                this.thumbs.request(neighbor, 1600, () => {}, 'prefetch');
        }
    }

    moveViewer(state, direction) {
        this.log.event('image-navigate', {path: state.path, direction});
        const files = state.viewerPaths || [state.path];
        const index = mediaPosition(files, state.path);
        if (state.viewerPathsLoading) {
            state.pendingViewerMove = (state.pendingViewerMove || 0) + direction;
            return;
        }
        if (!files.length) return;
        const base = index < 0 ? (direction > 0 ? -1 : 0) : index;
        this.showMediaPath(state, files[((base + direction) % files.length + files.length) % files.length]);
    }

    jumpViewerToEdge(state, atEnd) {
        if (!this.viewerTabs.has(state.page)) return;
        if (state.viewerPathsLoading) {
            state.pendingViewerEdge = atEnd ? 'end' : 'start';
            state.pendingViewerMove = 0;
            return;
        }
        const files = state.viewerPaths || [state.path];
        if (!files.length) return;
        const path = files[atEnd ? files.length - 1 : 0];
        if (path !== state.path) this.showMediaPath(state, path);
    }

    addFavorite() {
        if (!this.folder) return;
        const existing = this.config.favorites.find(f => f.path === this.folder);
        return this.showFavoriteEditor(existing || null);
    }

    editFavorite(index = this.favSelection.get_selected()) {
        const favorite = this.config.favorites[index];
        if (favorite) return this.showFavoriteEditor(favorite);
    }

    showFavoriteEditor(favorite = null) {
        if (this.favoriteEditor) { this.favoriteEditor.present(); return this.favoriteEditor; }
        const folder = favorite?.path || this.folder;
        const dialog = new Gtk.Dialog({title: favorite ? 'Editar favorito' : 'Agregar a Favoritos',
            transient_for: this.window, modal: true});
        this.favoriteEditor = dialog;
        this.prepareDialog(dialog, 520, -1);
        dialog.add_button('Cancelar', Gtk.ResponseType.CANCEL);
        dialog.add_button(favorite ? 'Guardar' : 'Agregar', Gtk.ResponseType.ACCEPT);
        dialog.get_widget_for_response(Gtk.ResponseType.ACCEPT).add_css_class('suggested-action');
        dialog.set_default_response(Gtk.ResponseType.ACCEPT);
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 9,
            margin_start: 18, margin_end: 18, margin_top: 16, margin_bottom: 16});
        const name = new Gtk.Entry({text: favorite?.name || GLib.path_get_basename(folder) || '/',
            hexpand: true, activates_default: true});
        box.append(new Gtk.Label({label: 'Nombre del favorito', xalign: 0, css_classes: ['acdc-options-label']}));
        box.append(name);
        box.append(new Gtk.Label({label: 'Carpeta', xalign: 0, margin_top: 6, css_classes: ['acdc-options-label']}));
        const location = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6});
        const path = new Gtk.Entry({text: folder, hexpand: true, width_chars: 28, activates_default: true});
        const browse = this.button('folder-open-symbolic', 'Elegir carpeta', () => {
            const chooser = new Gtk.FileDialog({title: 'Elegir carpeta del favorito'});
            if (GLib.path_is_absolute(path.get_text().trim()))
                chooser.set_initial_folder(Gio.File.new_for_path(path.get_text().trim()));
            chooser.select_folder(dialog, cancellable, (_chooser, result) => {
                try {
                    const selected = chooser.select_folder_finish(result)?.get_path();
                    if (!closed && selected) path.set_text(selected);
                } catch (_) { /* Closing the picker leaves the current folder intact. */ }
            });
        });
        location.append(path);
        location.append(browse);
        box.append(location);
        box.append(new Gtk.Label({label: 'Este nombre identifica el acceso en Favoritos; no renombra la carpeta.',
            xalign: 0, wrap: true, max_width_chars: 54, margin_top: 4, css_classes: ['dim-label']}));
        const error = new Gtk.Label({xalign: 0, wrap: true, max_width_chars: 54, visible: false, css_classes: ['error']});
        box.append(error);
        dialog.get_content_area().append(box);
        const cancellable = new Gio.Cancellable();
        let closed = false, busy = false;
        const validate = () => dialog.set_response_sensitive(Gtk.ResponseType.ACCEPT,
            !busy && !!name.get_text().trim() && GLib.path_is_absolute(path.get_text().trim()));
        name.connect('changed', validate);
        path.connect('changed', validate);
        const close = () => {
            closed = true;
            cancellable.cancel();
            if (this.favoriteEditor === dialog) this.favoriteEditor = null;
            dialog.destroy();
        };
        dialog.connect('close-request', () => { close(); return true; });
        const fail = message => {
            if (closed || this.closing || !dialog.get_visible()) return;
            busy = false;
            name.set_sensitive(true); path.set_sensitive(true); browse.set_sensitive(true);
            error.set_label(message); error.set_visible(true);
            validate();
        };
        dialog.connect('response', (_dialog, response) => {
            if (response !== Gtk.ResponseType.ACCEPT) { close(); return; }
            if (busy || !name.get_text().trim() || !GLib.path_is_absolute(path.get_text().trim())) return;
            const newName = name.get_text().trim();
            const file = Gio.File.new_for_path(path.get_text().trim());
            const newPath = file.get_path();
            if (this.config.favorites.some(f => f !== favorite && f.path === newPath)) {
                fail('Esa carpeta ya está en Favoritos. Elegí otra carpeta o editá su entrada existente.');
                return;
            }
            const commit = () => {
                if (closed || this.closing || !dialog.get_visible()) return;
                let index = favorite ? this.config.favorites.indexOf(favorite) : this.config.favorites.length;
                if (index < 0) { fail('El favorito ya no está disponible.'); return; }
                if (favorite) this.config.favorites[index] = {name: newName, path: newPath};
                else this.config.favorites.push({name: newName, path: newPath});
                this.save();
                this.refreshFavorites(index);
                close();
            };
            // Renaming an existing bookmark also works while its disk is disconnected.
            if (favorite && newPath === favorite.path) { commit(); return; }
            busy = true;
            validate();
            name.set_sensitive(false); path.set_sensitive(false); browse.set_sensitive(false);
            file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT,
                cancellable, (source, result) => {
                    try {
                        const info = source.query_info_finish(result);
                        if (info.get_file_type() !== Gio.FileType.DIRECTORY) { fail('El destino debe ser una carpeta.'); return; }
                        commit();
                    } catch (_) { fail('No se pudo acceder a esa carpeta. Revisá la ruta o conectá el disco.'); }
                });
        });
        validate();
        dialog.present();
        name.grab_focus();
        name.select_region(0, -1);
        return dialog;
    }

    showFavoriteContextMenu(anchor, x, y, index) {
        const favorite = this.config.favorites[index];
        if (!favorite || this.closing) return;
        const model = new Gio.Menu();
        const actions = new Gio.SimpleActionGroup();
        const popover = Gtk.PopoverMenu.new_from_model(model);
        popover.set_has_arrow(false);
        popover.add_css_class('acdc-context-menu');
        popover.insert_action_group('favorite', actions);
        let section = new Gio.Menu();
        model.append_section(null, section);
        const add = (id, label, callback, enabled = true) => {
            const action = new Gio.SimpleAction({name: id, enabled});
            action.connect('activate', () => {
                popover.popdown();
                const current = this.config.favorites.indexOf(favorite);
                if (current < 0) return;
                this.favSelection.set_selected(current);
                callback(current);
            });
            actions.add_action(action);
            section.append(label, `favorite.${id}`);
        };
        add('open', 'Abrir carpeta', () => this.openFolder(favorite.path));
        add('edit', 'Editar favorito…', current => this.editFavorite(current));
        section = new Gio.Menu(); model.append_section(null, section);
        add('up', 'Mover arriba', current => this.changeFavorite('up', current), index > 0);
        add('down', 'Mover abajo', current => this.changeFavorite('down', current), index < this.config.favorites.length - 1);
        add('sort-asc', 'Ordenar favoritos de A a Z', () => this.sortFavoritesAlphabetically());
        add('sort-desc', 'Ordenar favoritos de Z a A', () => this.sortFavoritesAlphabetically(true));
        section = new Gio.Menu(); model.append_section(null, section);
        add('remove', 'Quitar de Favoritos', current => this.changeFavorite('remove', current));
        this.presentContextPopover(popover, anchor, x, y);
    }

    changeFavorite(action, i = this.favSelection.get_selected()) {
        if (i < 0 || i >= this.config.favorites.length) return;
        let selected = i;
        if (action === 'remove') {
            this.config.favorites.splice(i, 1);
            selected = Math.min(i, this.config.favorites.length - 1);
        } else if (action === 'up' || action === 'down') {
            const j = action === 'up' ? i - 1 : i + 1;
            if (j < 0 || j >= this.config.favorites.length) return;
            [this.config.favorites[i], this.config.favorites[j]] = [this.config.favorites[j], this.config.favorites[i]];
            selected = j;
        } else return;
        this.save();
        this.refreshFavorites(selected);
    }

    sortFavoritesAlphabetically(descending = false) {
        const selected = this.config.favorites[this.favSelection.get_selected()];
        this.config.favorites = sortFavorites(this.config.favorites, descending);
        this.save();
        this.refreshFavorites(selected ? this.config.favorites.indexOf(selected) : Gtk.INVALID_LIST_POSITION);
    }

    refreshFavorites(selected = this.favSelection.get_selected()) {
        this.favoritePaths = new Set(this.config.favorites.map(f => GLib.canonicalize_filename(f.path, null)));
        for (const row of this.gridThumbRows || []) this.updateFolderFavoriteBadge(row);
        for (const row of this.listThumbRows || []) this.updateFolderFavoriteBadge(row);
        this.updateCurrentFolderStar();
        if (this.onlyFavoritesButton?.get_active() && this.gridModel) this.refreshGrid();
        this.favModel.splice(0, this.favModel.get_n_items(), this.config.favorites.map(f => f.name));
        if (this.config.favorites.length)
            this.favSelection.set_selected(Math.min(Math.max(0, selected), this.config.favorites.length - 1));
    }

    exportFavorites() {
        const dialog = new Gtk.FileDialog({title: 'Exportar favoritos', initial_name: 'acdc-favoritos.json'});
        dialog.save(this.window, null, (_dialog, result) => {
            try {
                const file = dialog.save_finish(result);
                file.replace_contents(new TextEncoder().encode(JSON.stringify(this.config.favorites, null, 2) + '\n'),
                    null, false, Gio.FileCreateFlags.NONE, null);
            } catch (e) { this.log.write('ERROR', `Exportar favoritos: ${e}`); }
        });
    }

    importFavorites() {
        const dialog = new Gtk.FileDialog({title: 'Importar bookmark.ini de XnView MP'});
        const folder = GLib.build_filenamev([GLib.get_user_config_dir(), 'xnviewmp']);
        if (GLib.file_test(folder, GLib.FileTest.IS_DIR))
            dialog.set_initial_folder(Gio.File.new_for_path(folder));
        dialog.open(this.window, null, (_dialog, result) => {
            try {
                const file = dialog.open_finish(result);
                const [ok, bytes] = GLib.file_get_contents(file.get_path());
                if (!ok) throw new Error('No se pudo leer el archivo');
                const imported = parseXnViewBookmarks(new TextDecoder().decode(bytes));
                const selected = this.config.favorites[this.favSelection.get_selected()];
                const {entries, added, skipped} = mergeFavorites(this.config.favorites, imported);
                this.config.favorites = entries;
                this.save();
                this.refreshFavorites(selected ? entries.indexOf(selected) : Gtk.INVALID_LIST_POSITION);
                this.showMessage('Favoritos importados', `${added} agregados; ${skipped} ya existían o estaban repetidos.`);
            } catch (e) {
                this.log.write('ERROR', `Importar favoritos: ${e}`);
                this.showMessage('No se pudieron importar favoritos', String(e));
            }
        });
    }

    prepareDialog(dialog, width, height) {
        dialog.set_application(this.app);
        dialog.add_css_class('acdc-dialog');
        dialog.set_destroy_with_parent(true);
        const monitor = this.window.get_surface()
            ? Gdk.Display.get_default().get_monitor_at_surface(this.window.get_surface()) : null;
        const bounds = monitor?.get_geometry();
        dialog.set_default_size(Math.min(width, (bounds?.width || 1024) - 80),
            height < 0 ? -1 : Math.min(height, (bounds?.height || 768) - 100));
        this.styleWindow(dialog, this.config.theme);
    }

    validateNameEntry(dialog, entry) {
        const validate = () => {
            const name = entry.get_text().trim();
            dialog.set_response_sensitive(Gtk.ResponseType.ACCEPT,
                Boolean(name && name !== '.' && name !== '..' && !name.includes('/')));
        };
        entry.connect('changed', validate);
        validate();
    }

    showMessage(title, detail) {
        if (this.closing) return;
        const dialog = new Gtk.Dialog({title: 'Información de ACDC', transient_for: this.window, modal: true});
        this.prepareDialog(dialog, 560, 320);
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 14,
            margin_start: 20, margin_end: 20, margin_top: 18, margin_bottom: 18, vexpand: true});
        box.append(new Gtk.Label({label: title, xalign: 0, wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR, max_width_chars: 54, selectable: true,
            lines: 3, ellipsize: Pango.EllipsizeMode.END, tooltip_text: title,
            css_classes: ['acdc-options-title']}));
        const text = new Gtk.TextView({editable: false, cursor_visible: false,
            wrap_mode: Gtk.WrapMode.WORD_CHAR, hexpand: true, vexpand: true});
        text.get_buffer().set_text(String(detail || ''), -1);
        box.append(new Gtk.ScrolledWindow({child: text, hexpand: true, vexpand: true,
            min_content_height: 80, hscrollbar_policy: Gtk.PolicyType.NEVER}));
        dialog.get_content_area().append(box);
        dialog.add_button('Aceptar', Gtk.ResponseType.ACCEPT);
        dialog.set_default_response(Gtk.ResponseType.ACCEPT);
        dialog.connect('response', () => dialog.destroy());
        dialog.present();
    }

    diagnosticsText() {
        const display = Gdk.Display.get_default();
        return `ACDC 0.1.0-38\nGTK ${Gtk.get_major_version()}.${Gtk.get_minor_version()}\n` +
            `Miniaturas: ${this.thumbs.backend === 'libvips' && this.thumbs.vips ? 'libvips' : 'Clásico'}; caché sólo en memoria\n` +
            `Sesión: ${display ? display.get_name() : 'sin pantalla'}\n` +
            `Registro: ${this.log.sessionId}\nCarpeta de registros: ${this.log.root}\n` +
            `Sesiones con fallos: se conservan hasta 20 sesiones o 64 MB para su análisis.\n` +
            `Log actual: ${this.log.path}\n\nÚltimas líneas:\n${this.log.tail(12)}`;
    }
}

const app = new Gtk.Application({application_id: 'org.acdc.Viewer', flags: Gio.ApplicationFlags.FLAGS_NONE});
let window = null;
app.connect('activate', () => {
    if (!window) window = new ACDC(app);
    else window.window.present();
});
app.connect('shutdown', () => window?.log.close());
app.run(ARGV);
