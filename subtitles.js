function parseTime(value) {
    const parts = value.trim().replace(',', '.').split(':');
    if (parts.length < 2 || parts.length > 3) return null;
    const seconds = Number(parts.pop());
    const minutes = Number(parts.pop());
    const hours = parts.length ? Number(parts.pop()) : 0;
    if (![hours, minutes, seconds].every(Number.isFinite) || minutes < 0 || seconds < 0 || seconds >= 60)
        return null;
    return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
}

export function parseSubtitles(contents) {
    const blocks = contents.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);
    const cues = [];
    for (const block of blocks) {
        const lines = block.split('\n').map(line => line.trim());
        if (!lines.length || /^WEBVTT(?:\s|$)/i.test(lines[0]) || /^NOTE(?:\s|$)/i.test(lines[0])) continue;
        const timingIndex = lines.findIndex(line => line.includes('-->'));
        if (timingIndex < 0) continue;
        const [startText, endText] = lines[timingIndex].split('-->', 2);
        const start = parseTime(startText || '');
        const end = parseTime((endText || '').trim().split(/\s+/)[0]);
        if (start === null || end === null || end <= start) continue;
        const text = lines.slice(timingIndex + 1).join('\n')
            .replace(/<[^>]*>/g, '')
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
        if (text) cues.push({start, end, text});
    }
    cues.sort((left, right) => left.start - right.start);
    return cues;
}

export function subtitleAt(cues, milliseconds) {
    let left = 0;
    let right = cues.length;
    while (left < right) {
        const middle = (left + right) >> 1;
        if (cues[middle].start <= milliseconds) left = middle + 1;
        else right = middle;
    }
    const cue = cues[left - 1];
    return cue && milliseconds < cue.end ? cue.text : '';
}
