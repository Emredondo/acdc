"""Measure folder navigation with isolated files; never opens personal media."""
import os, shutil, subprocess, tempfile, signal, sys
from pathlib import Path
source=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1]
case=Path(__file__).with_name('navigation-performance-case.js').read_text()
with tempfile.TemporaryDirectory(prefix='acdc-navigation-perf-') as directory:
 work=Path(directory)
 for path in source.glob('*.js'): shutil.copy2(path,work/path.name)
 shutil.copy2(source/'style.css',work/'style.css');shutil.copytree(source/'assets',work/'assets')
 for name in ['Large','Other']:(work/name).mkdir()
 for i in range(5000):(work/'Large'/('foto %05d.jpg'%i)).write_bytes(b'')
 for i in range(300):(work/'Large'/('Carpeta %03d'%i)).mkdir()
 (work/'review.js').write_text((source/'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]+case)
 env=dict(os.environ,XDG_CONFIG_HOME=str(work/'config'),XDG_STATE_HOME=str(work/'state'),GSK_RENDERER='cairo',GDK_DISABLE='gl,vulkan,dmabuf')
 proc=subprocess.Popen(['dbus-run-session','--','gjs','-m','review.js'],cwd=work,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,start_new_session=True)
 try: out,err=proc.communicate(timeout=90)
 except subprocess.TimeoutExpired:
  os.killpg(proc.pid,signal.SIGTERM);proc.communicate();raise
 assert proc.returncode==0 and 'NAVIGATION_METRICS' in out,out+err
 print(out.strip())
