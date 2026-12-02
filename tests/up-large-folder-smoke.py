import os,shutil,subprocess,tempfile
from pathlib import Path
source=Path(__file__).resolve().parents[1]
case='''
ACDC.prototype.updateBrowserThumbnails=function(){};
const app=new Gtk.Application({application_id:'org.acdc.UpTest',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
const base=GLib.get_current_dir()+'/media', target=base+'/Carpeta 2400', cfg=readConfig();
Object.assign(cfg,{lastFolder:target,rememberLastFolder:true,restoreTabs:false,openTabs:[],browserView:GLib.getenv('ACDC_TEST_VIEW') || 'grid',maximized:false});writeConfig(cfg);
const ui=new ACDC(app); ui.window.set_default_size(1000,700);let phase=0,ticks=0,stamp=0;
GLib.timeout_add(GLib.PRIORITY_DEFAULT,100,()=>{
 if(++ticks>200){ui.window.close();app.quit();throw Error('timeout '+phase);}
 if(phase===0&&!ui.scanLoading){ui.goUp();phase=1;}
 else if(phase===1&&!ui.scanLoading){stamp=GLib.get_monotonic_time();phase=2;}
 else if(phase===2&&GLib.get_monotonic_time()-stamp>1000000){
  if(ui.selectedPaths()[0]!==target)throw Error('Wrong selection '+ui.selectedPaths());
  const list=ui.config.browserView==='list', rows=list?ui.listThumbRows:ui.gridThumbRows, scroll=list?ui.listScroll:ui.gridScroll; const row=[...rows].find(r=>r._path===target&&r.get_mapped());
  if(!row)throw Error('Selected folder not mapped');
  const [ok,b]=row.compute_bounds(scroll); if(!ok||b.get_y()>=scroll.get_height()||b.get_y()+b.get_height()<=0)throw Error('Selected folder not visible '+b.get_y());
  print('UP_LARGE_OK');ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
 }return GLib.SOURCE_CONTINUE;});});app.run([]);
'''
with tempfile.TemporaryDirectory(prefix='acdc-up-') as d:
 w=Path(d)
 for p in source.glob('*.js'): shutil.copy2(p,w/p.name)
 shutil.copy2(source/'style.css',w/'style.css');shutil.copytree(source/'assets',w/'assets')
 for i in range(2500):(w/'media'/f'Carpeta {i:04}').mkdir(parents=True)
 (w/'review.js').write_text((source/'main.js').read_text().split('const app = new Gtk.Application({application_id:')[0]+case)
 env=dict(os.environ,XDG_CONFIG_HOME=str(w/'config'),XDG_STATE_HOME=str(w/'state'),GSK_RENDERER='cairo',GDK_DISABLE='gl,vulkan,dmabuf')
 p=subprocess.run(['dbus-run-session','--','gjs','-m','review.js'],cwd=w,env=env,capture_output=True,text=True,timeout=40)
 print(p.stdout);assert p.returncode==0 and 'UP_LARGE_OK' in p.stdout,p.stderr
