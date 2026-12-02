#!/bin/sh
set -eu
task_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
version=17
check_only=no
while [ "$#" -gt 0 ]; do
    case "$1" in
        --check) check_only=yes ;;
        --version)
            shift
            case "${1:-}" in 17|18) version=$1 ;; *) printf '%s\n' 'Elegí --version 17 o --version 18.' >&2; exit 2 ;; esac ;;
        *) printf '%s\n' 'Uso: restore-stable.sh [--version 17|18] [--check]' >&2; exit 2 ;;
    esac
    shift
done
stable_dir="$task_dir/artifacts/stable-0.1.0-$version"
python3 - "$stable_dir" <<'PY'
import hashlib, json, sys
from pathlib import Path
root = Path(sys.argv[1])
for name, expected in json.loads((root / 'SHA256.json').read_text()).items():
    actual = hashlib.sha256((root / name).read_bytes()).hexdigest()
    if actual != expected:
        raise SystemExit('Copia estable modificada: ' + name)
print('Copia verificada: ' + root.name)
PY
if [ "$check_only" = yes ]; then exit 0; fi
exec "$stable_dir/install.sh"
