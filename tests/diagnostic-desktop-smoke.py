"""Record an actual embedded mpv session through the production supervisor."""
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
source = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='acdc-diagnostic-desktop-') as temporary:
    work = Path(temporary)
    for pattern in ['*.js', '*.py']:
        for path in source.glob(pattern): shutil.copy2(path, work/path.name)
    shutil.copy2(source/'style.css',work/'style.css');shutil.copytree(source/'assets',work/'assets')
    media=work/'media';media.mkdir()
    subprocess.run(['ffmpeg','-loglevel','error','-f','lavfi','-i','color=black:s=160x90:r=10','-t','2',
                    '-c:v','libx264','-pix_fmt','yuv420p',str(media/'video.mp4')],check=True)
    code=(source/'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]
    code+='''
let ui, video;
const app=new Gtk.Application({application_id:'org.acdc.DiagnosticCheck',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const cfg=readConfig();cfg.restoreTabs=false;cfg.openTabs=[];cfg.lastFolder=GLib.get_current_dir()+'/media';writeConfig(cfg);
 ui=new ACDC(app);let ticks=0;
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,150,()=>{
  if(++ticks>100){app.quit();throw Error('Video startup timeout');}
  if(ui.scanLoading)return GLib.SOURCE_CONTINUE;
  if(!video)video=ui.openVideo(cfg.lastFolder+'/video.mp4');
  if(!video.media||!video.duration)return GLib.SOURCE_CONTINUE;
  ui.toggleVideoPlayback(video);ui.seekVideo(video,1);ui.setVideoVolume(0.8);
  if(!ui.diagnosticsText().includes(ui.log.sessionId))throw Error('Diagnostic session ID missing');
  ui.closeVideo(video);ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
 });
});
app.connect('shutdown',()=>ui?.log.close());app.run([]);
'''
    (work/'review.js').write_text(code)
    env=dict(os.environ,XDG_CONFIG_HOME=str(work/'config'),XDG_STATE_HOME=str(work/'state'),GSK_RENDERER='cairo',GDK_DISABLE='gl,vulkan,dmabuf')
    command=[sys.executable,'-c',"import diagnostic_runner,sys;sys.exit(diagnostic_runner.run(['gjs','-m','review.js']))"]
    process=subprocess.Popen(['dbus-run-session','--',*command],cwd=work,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,start_new_session=True)
    try: out,err=process.communicate(timeout=30)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid,signal.SIGTERM);process.communicate();raise
    assert process.returncode==0,out+err
    sessions=list((work/'state/acdc/sessions').iterdir());assert len(sessions)==1
    session=sessions[0];meta=json.loads((session/'session.json').read_text())
    assert meta['exit_code']==0 and not meta['incident'],str(meta)+err
    events=(session/'events.log').read_text()
    for expected in ['runtime-context','video-tab-open','video-helper-launch','video-toggle-playback','video-seek','video-volume','application-close-request','application-log-close']:
        assert expected in events,expected+' missing'
    for _ in range(20):
        video_logs=''.join(p.read_text() for p in session.glob('video-*.log*'))
        if 'mpv-stopped' in video_logs:break
        time.sleep(.1)
    for expected in ['mpv-start','video-params','mpv-stopped']:
        assert expected in video_logs,expected+' missing from independent helper log'
    assert 'application-exit code=0' in (session/'supervisor.log').read_text()
    print('diagnostic desktop OK: real mpv playback, codec metadata, actions, independent helper logs, supervisor and clean close')
