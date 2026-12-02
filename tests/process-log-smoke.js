import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Logger} from '../logger.js';
const log = new Logger();
const loop = new GLib.MainLoop(null, false);
const child = Gio.Subprocess.new(['python3', '-c', "import sys;sys.stderr.write('decoder error detail\\n');sys.exit(7)"], Gio.SubprocessFlags.STDERR_PIPE);
log.watchProcess(child, 'test-decoder', {path: '/tmp/test.mp4'});
let attempts = 0;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
    if (++attempts > 100) throw Error('Process logging timed out');
    const text = log.tail(200);
    if (!text.includes('process-exit')) return GLib.SOURCE_CONTINUE;
    if (!text.includes('decoder error detail') || !text.includes('"exitCode":7')) throw Error('Child stderr/status missing');
    log.close();
    print('process logging OK: stderr, PID and nonzero exit status');loop.quit();return GLib.SOURCE_REMOVE;
});
loop.run();
