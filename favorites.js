import GLib from 'gi://GLib';

const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

export function sortFavorites(entries, descending = false) {
    return [...entries].sort((a, b) => {
        const order = collator.compare(a.name, b.name);
        return descending ? -order : order;
    });
}

export function mergeFavorites(existing, imported) {
    const entries = [...existing];
    const known = new Set(existing.map(item => GLib.canonicalize_filename(item.path, null)));
    let added = 0;
    for (const item of imported) {
        const path = GLib.canonicalize_filename(item.path, null);
        if (known.has(path)) continue;
        known.add(path);
        entries.push(item);
        added++;
    }
    return {entries: sortFavorites(entries), added, skipped: imported.length - added};
}

// XnView MP's bookmark.ini on the inspected Debian installation uses
// one quoted-name, quoted-path pair per line, separated by the literal "*".
export function parseXnViewBookmarks(text) {
    const entries = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        const match = /^"([^"]+)"\*"([^"]+)"$/.exec(line);
        if (!match || !GLib.path_is_absolute(match[2]))
            throw new Error('Formato de marcador XnView no reconocido');
        entries.push({name: match[1], path: match[2]});
    }
    return entries;
}
