#!/bin/sh
set -eu
cd "$(dirname "$0")"

# Legacy Radeon drivers may hang the display when GTK presents video through GL/Vulkan.
# Keep the app on GTK's CPU renderer for that driver, unless explicitly overridden.
if [ -z "${GSK_RENDERER+x}" ]; then
    for driver in /sys/class/drm/card[0-9]*/device/driver; do
        [ -L "$driver" ] || continue
        case "$(readlink "$driver")" in
            */radeon)
                GSK_RENDERER=cairo
                GDK_DISABLE=gl,vulkan,dmabuf
                export GSK_RENDERER GDK_DISABLE
                break ;;
        esac
    done
fi

exec python3 diagnostic_runner.py "$@"
