const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

function nameOf(path) {
    return path.slice(path.lastIndexOf('/') + 1);
}

function extensionOf(path) {
    const name = nameOf(path);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1) : '';
}

export function compareBrowserPaths(left, right, options) {
    const {by, descending, foldersFirst, metadata, kindOf} = options;
    const leftKind = kindOf(left);
    const rightKind = kindOf(right);
    if (foldersFirst && (leftKind === 'folder') !== (rightKind === 'folder'))
        return leftKind === 'folder' ? -1 : 1;

    let result = 0;
    if (by === 'modified' || by === 'size') {
        const key = by === 'modified' ? 'modified' : 'size';
        const leftValue = metadata.get(left)?.[key];
        const rightValue = metadata.get(right)?.[key];
        if (leftValue == null || rightValue == null) {
            if (leftValue == null && rightValue != null) return 1;
            if (rightValue == null && leftValue != null) return -1;
        } else result = Math.sign(leftValue - rightValue);
    } else if (by === 'type') {
        result = collator.compare(leftKind || '', rightKind || '');
    } else if (by === 'extension') {
        result = collator.compare(extensionOf(left), extensionOf(right));
    }
    if (!result) result = collator.compare(nameOf(left), nameOf(right));
    if (!result) result = collator.compare(left, right);
    // Case, accents and numeric padding can compare equal for distinct paths.
    if (!result) result = left < right ? -1 : left > right ? 1 : 0;
    return descending ? -result : result;
}
