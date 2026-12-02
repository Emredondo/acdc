import System from 'system';
let ui;
let retainedHandlers=0;
if(ACDC.prototype.createListFactory){
 const createFactory=ACDC.prototype.createListFactory;
 ACDC.prototype.createListFactory=function(name){
  const factory=createFactory.call(this,name),signals=new Map();
  factory.connect_after('setup',(_factory,item)=>signals.set(item,[...(item.get_child()?._controllerSignals||[])]));
  factory.connect_after('teardown',(_factory,item)=>{
   for(const [controller,id] of signals.get(item)||[])
    if(GObject.signal_handler_is_connected(controller,id))retainedHandlers++;
   signals.delete(item);
  });return factory;
 };
}
ACDC.prototype.updateBrowserThumbnails=function(){};
const counts={};
for(const name of ['kindOf','resetBrowserScroll','refreshGrid']){
 const old=ACDC.prototype[name];ACDC.prototype[name]=function(...args){counts[name]=(counts[name]||0)+1;return old.apply(this,args);};
}
const app=new Gtk.Application({application_id:'org.acdc.NavigationStress',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const base=GLib.get_current_dir(),cfg=readConfig();cfg.lastFolder=base+'/Large';cfg.restoreTabs=false;cfg.openTabs=[];cfg.rememberLastFolder=true;cfg.favorites=[];cfg.folderShortcuts=[];writeConfig(cfg);
 ui=new ACDC(app);let turns=0,phase=0,started=GLib.get_monotonic_time(),last=started,maxGap=0;const samples=[];
 const memory=()=>{const text=new TextDecoder().decode(GLib.file_get_contents('/proc/self/status')[1]);return Number(text.match(/VmRSS:\s+(\d+)/)[1]);};
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,100,()=>{
  const now=GLib.get_monotonic_time();maxGap=Math.max(maxGap,(now-last)/1000);last=now;
  if(ui.scanLoading)return GLib.SOURCE_CONTINUE;
  if(phase===0){System.gc();samples.push({turn:turns,rssKiB:memory(),rows:ui.gridThumbRows.size,icons:ui.folderIconWidgets.size,
   items:[...(ui.listFactories?.values() || [])].reduce((sum,factory)=>sum+factory.items.size,0)});
   if(turns++>=Number(GLib.getenv('ACDC_STRESS_TURNS')||32)){phase=1;ui.openFolder(base+'/Other');return GLib.SOURCE_CONTINUE;}
   ui.openFolder(ui.folder.endsWith('/Large')?base+'/Other':base+'/Large');
  }else{
   System.gc();samples.push({turn:turns,rssKiB:memory(),rows:ui.gridThumbRows.size,icons:ui.folderIconWidgets.size});
   print('NAVIGATION_STRESS '+JSON.stringify({elapsedMs:(now-started)/1000,maxGapMs:maxGap,counts,samples}));
   const factories=[...(ui.listFactories?.values() || [])];ui.window.close();
   if(ui.gridThumbRows.size||ui.listThumbRows.size||factories.some(factory=>factory.items.size)||retainedHandlers){
    app.quit();throw Error('Browser rows or gesture handlers survived explicit teardown');
   }
   if(turns>=32&&samples.at(-1).rssKiB-samples[10].rssKiB>32768){
    app.quit();throw Error('Navigation memory kept growing after warm-up');
   }
   app.quit();return GLib.SOURCE_REMOVE;
  }return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
