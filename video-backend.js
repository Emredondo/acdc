export function compatibleMpvArgs(path, options = {}) {
    const args = ['mpv', '--no-config', '--hwdec=no', '--volume-max=200'];
    if (options.x11) args.push('--vo=x11', '--x11-bypass-compositor=no');
    args.push('--autofit=960x720', '--force-window=yes');
    const volume = Number.isFinite(options.volume) ? Math.round(Math.max(0, Math.min(2, options.volume)) * 100) : 100;
    args.push(`--volume=${volume}`, `--mute=${options.muted ? 'yes' : 'no'}`);
    if (options.loop) args.push('--loop-file=inf');
    if (Number.isFinite(options.position) && options.position > 0)
        args.push(`--start=${(options.position / 1000000).toFixed(3)}`);
    if (options.subtitles) args.push(`--sub-file=${options.subtitles}`);
    args.push('--', path);
    return args;
}
