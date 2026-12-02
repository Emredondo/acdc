import GLib from 'gi://GLib';
import {readConfig, writeConfig, configPath} from '../state.js';
import {Logger} from '../logger.js';

const config = readConfig();
if (config.thumbnailBackend !== 'libvips') throw Error('Default trial backend missing');
if (!config.lastFolder || config.thumbnailSize < 72) throw new Error('Configuración inicial inválida');
config.thumbnailSize = 432;
config.thumbnailBackend = 'classic';
config.favorites = [{name: 'Prueba', path: '/tmp'}];
config.folderShortcuts = [{name: 'Acceso independiente', path: '/tmp/acceso'}];
config.maximized = true;
config.openTabs = ['/tmp/uno.jpg', '/tmp/dos.jpg'];
config.activeTab = 1;
config.folderCovers = {'/tmp': '/tmp/portada.jpg'};
config.slideshowSeconds = 6;
config.slideshowRepeat = false;
config.slideshowShuffle = true;
config.theme = 'black';
config.rememberLastFolder = false;
config.restoreTabs = false;
config.browserView = 'list';
config.mediaFilter = 'video';
config.sortBy = 'modified';
config.sortDescending = true;
config.foldersFirst = false;
config.videoVolume = 0.75;
config.videoMuted = true;
config.videoLoop = true;
writeConfig(config);
const recovered = readConfig();
if (recovered.thumbnailBackend !== 'classic') throw Error('Classic rollback preference not restored');
if (recovered.folderShortcuts[0]?.path !== '/tmp/acceso' || recovered.favorites[0].path !== '/tmp')
    throw Error('No se conservaron accesos y favoritos independientes');
if (recovered.thumbnailSize !== 432 || recovered.favorites[0].path !== '/tmp' || !recovered.maximized ||
    recovered.openTabs.length !== 2 || recovered.activeTab !== 1)
    throw new Error('No se recuperó la configuración');
if (recovered.folderCovers['/tmp'] !== '/tmp/portada.jpg') throw new Error('No se recuperó la portada');
if (recovered.slideshowSeconds !== 6 || recovered.slideshowRepeat || !recovered.slideshowShuffle)
    throw new Error('No se recuperaron las opciones de presentación');
if (recovered.theme !== 'black' || recovered.rememberLastFolder || recovered.restoreTabs)
    throw new Error('No se recuperaron el tema y las opciones de inicio');
if (recovered.browserView !== 'list' || recovered.sortBy !== 'modified' || !recovered.sortDescending || recovered.foldersFirst)
    throw new Error('No se recuperaron la vista y el orden');
if (recovered.mediaFilter !== 'video') throw new Error('No se recuperó el filtro de medios');
if (recovered.videoVolume !== 0.75 || !recovered.videoMuted)
    throw new Error('No se recuperó el volumen de video');
if (!recovered.videoLoop) throw new Error('No se recuperó la repetición de video');
config.theme = 'windows11-blue';
writeConfig(config);
if (readConfig().theme !== 'windows11-blue') throw new Error('No se recuperó el tema Windows 11 azul');
config.theme = 'windows11-onecommander';
writeConfig(config);
if (readConfig().theme !== 'windows11-onecommander') throw new Error('No se recuperó el tema One Commander');
for (const theme of ['windows95', 'kde2']) {
    config.theme = theme;
    writeConfig(config);
    if (readConfig().theme !== 'light') throw new Error(`No se migró el tema retirado ${theme}`);
}
config.folderIconStyle = 'mint';
config.folderIconSize = 24;
writeConfig(config);
if (readConfig().folderIconStyle !== 'mint' || readConfig().folderIconSize !== 24)
    throw new Error('No se recuperó la apariencia de las carpetas');
config.favorites.unshift(null);
config.folderShortcuts.push(null, {path: '/tmp/acceso', name: 'Duplicado'});
writeConfig(config);
const repaired = readConfig();
if (repaired.folderIconStyle !== 'mint' || repaired.favorites.length !== 1 ||
    repaired.folderShortcuts.length !== 1 || repaired.folderShortcuts[0].name !== 'Acceso independiente')
    throw Error('Un marcador inválido afectó al resto de las preferencias');
const [ok] = GLib.file_get_contents(configPath());
if (!ok) throw new Error('No se escribió configuración');
const logger = new Logger();
logger.write('INFO', 'Prueba de log');
if (!logger.tail().includes('Prueba de log')) throw new Error('Log inválido');
print('core smoke OK');
