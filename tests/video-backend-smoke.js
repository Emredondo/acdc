import {compatibleMpvArgs} from '../video-backend.js';

const path = '/tmp/video con espacios.mp4';
const subtitles = '/tmp/subtítulos.srt';
const args = compatibleMpvArgs(path, {x11: true, position: 12500000,
    volume: 0.4, muted: true, subtitles, loop: true});
for (const expected of ['--no-config', '--hwdec=no', '--vo=x11', '--autofit=960x720',
    '--start=12.500', '--volume=40', '--mute=yes', '--loop-file=inf', `--sub-file=${subtitles}`])
    if (!args.includes(expected)) throw new Error(`Falta ${expected}`);
if (args.at(-2) !== '--' || args.at(-1) !== path)
    throw new Error('La ruta del video no quedó como argumento separado');
if (compatibleMpvArgs(path, {x11: false}).includes('--vo=x11'))
    throw new Error('Se forzó X11 en una sesión sin X11');
print('compatible video backend smoke OK');

const boosted = compatibleMpvArgs(path, {volume: 2});
if (!boosted.includes('--volume=200') || !boosted.includes('--volume-max=200'))
    throw new Error('La amplificación no llega a mpv');
if (!compatibleMpvArgs(path, {volume: 9}).includes('--volume=200'))
    throw new Error('Volumen fuera de rango');
