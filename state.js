import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export const MAX_THUMBNAIL_SIZE = 432;

export const EXTRA_THEMES = [
    {id: 'market-panel', label: 'Panel de Mercado', dark: true},
    {id: 'dos', label: 'DOS', dark: true},
    {id: 'unix', label: 'UNIX', dark: true},
    {id: 'macintosh-1995', label: 'Macintosh 1995', dark: false},
    {id: 'cobol-green', label: 'Cobol Terminal Verde', dark: true},
];

const defaults = {
    version: 2,
    lastFolder: GLib.get_home_dir(),
    thumbnailSize: 144,
    thumbnailBackend: 'libvips',
    wheelAction: 'navigate',
    favorites: [],
    folderShortcuts: [],
    maximized: false,
    openTabs: [],
    activeTab: 'browser',
    folderCovers: {},
    slideshowSeconds: 4,
    slideshowRepeat: true,
    slideshowShuffle: false,
    editorAppId: '',
    theme: 'system',
    folderIconStyle: 'yellow',
    folderIconSize: 20,
    rememberLastFolder: true,
    restoreTabs: true,
    browserView: 'grid',
    mediaFilter: 'all',
    sortBy: 'name',
    sortDescending: false,
    foldersFirst: true,
    videoVolume: 1,
    videoMuted: false,
    videoLoop: false,
};

export function configPath() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'acdc', 'config.json']);
}

function readShortcuts(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    return value.filter(item => {
        if (!item || typeof item.path !== 'string' || !item.path.startsWith('/') ||
            typeof item.name !== 'string' || !item.name.trim() || seen.has(item.path)) return false;
        seen.add(item.path);
        return true;
    });
}

export function readConfig() {
    try {
        const [ok, data] = GLib.file_get_contents(configPath());
        if (!ok) return {...defaults, favorites: [], folderShortcuts: [], openTabs: [], folderCovers: {}};
        const parsed = JSON.parse(new TextDecoder().decode(data));
        return {
            ...defaults,
            lastFolder: typeof parsed.lastFolder === 'string' ? parsed.lastFolder : defaults.lastFolder,
            thumbnailSize: Number.isInteger(parsed.thumbnailSize) ? Math.max(72, Math.min(MAX_THUMBNAIL_SIZE, parsed.thumbnailSize)) : defaults.thumbnailSize,
            thumbnailBackend: parsed.thumbnailBackend === 'classic' ? 'classic' : 'libvips',
            wheelAction: parsed.wheelAction === 'zoom' ? 'zoom' : 'navigate',
            favorites: Array.isArray(parsed.favorites) ? parsed.favorites.filter(f => f && typeof f.path === 'string' && typeof f.name === 'string') : [],
            folderShortcuts: readShortcuts(parsed.folderShortcuts),
            maximized: parsed.maximized === true,
            openTabs: Array.isArray(parsed.openTabs) ? parsed.openTabs.filter(path => typeof path === 'string').slice(0, 30) : [],
            activeTab: Number.isInteger(parsed.activeTab) && parsed.activeTab >= 0 ? parsed.activeTab : 'browser',
            folderCovers: parsed.folderCovers && typeof parsed.folderCovers === 'object' && !Array.isArray(parsed.folderCovers)
                ? Object.fromEntries(Object.entries(parsed.folderCovers).filter(([folder, cover]) => typeof folder === 'string' && typeof cover === 'string')) : {},
            slideshowSeconds: Number.isInteger(parsed.slideshowSeconds)
                ? Math.max(1, Math.min(30, parsed.slideshowSeconds)) : defaults.slideshowSeconds,
            slideshowRepeat: parsed.slideshowRepeat !== false,
            slideshowShuffle: parsed.slideshowShuffle === true,
            editorAppId: typeof parsed.editorAppId === 'string' ? parsed.editorAppId : '',
            theme: ['windows95', 'kde2'].includes(parsed.theme) ? 'light' :
                ['system', 'light', 'dark', 'soft', 'windows11', 'windows11-blue', 'windows11-onecommander', 'black', ...EXTRA_THEMES.map(({id}) => id)].includes(parsed.theme) ? parsed.theme : defaults.theme,
            folderIconStyle: ['yellow', 'blue', 'mint', 'system', 'symbolic'].includes(parsed.folderIconStyle)
                ? parsed.folderIconStyle : defaults.folderIconStyle,
            folderIconSize: [16, 20, 24].includes(parsed.folderIconSize) ? parsed.folderIconSize : defaults.folderIconSize,
            rememberLastFolder: parsed.rememberLastFolder !== false,
            restoreTabs: parsed.restoreTabs !== false,
            browserView: parsed.browserView === 'list' ? 'list' : 'grid',
            mediaFilter: ['all', 'image', 'video', 'everything'].includes(parsed.mediaFilter) ? parsed.mediaFilter : defaults.mediaFilter,
            sortBy: ['name', 'modified', 'size', 'type', 'extension'].includes(parsed.sortBy) ? parsed.sortBy : defaults.sortBy,
            sortDescending: parsed.sortDescending === true,
            foldersFirst: parsed.foldersFirst !== false,
            videoVolume: typeof parsed.videoVolume === 'number' && Number.isFinite(parsed.videoVolume)
                ? Math.max(0, Math.min(2, parsed.videoVolume)) : defaults.videoVolume,
            videoMuted: parsed.videoMuted === true,
            videoLoop: parsed.videoLoop === true,
        };
    } catch (_) {
        return {...defaults, favorites: [], folderShortcuts: [], openTabs: [], folderCovers: {}};
    }
}

export function writeConfig(config) {
    const path = configPath();
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    const file = Gio.File.new_for_path(path);
    const bytes = new TextEncoder().encode(JSON.stringify(config, null, 2) + '\n');
    file.replace_contents(bytes, null, false, Gio.FileCreateFlags.PRIVATE, null);
}
