let ui, criteriaCalls=0;
const originalCriteria=ACDC.prototype.searchCriteria;
ACDC.prototype.searchCriteria=function(...args){criteriaCalls++;return originalCriteria.apply(this,args);};
// Isolate directory reading, filtering, sorting and layout from image decoding.
ACDC.prototype.updateBrowserThumbnails=function(){};
const app=new Gtk.Application({application_id:'org.acdc.NavigationPerf',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const base=GLib.get_current_dir(),folder=base+'/Large';const cfg=readConfig();
 cfg.lastFolder=folder;cfg.rememberLastFolder=true;cfg.restoreTabs=false;cfg.openTabs=[];cfg.favorites=[];cfg.folderShortcuts=[];writeConfig(cfg);
 const start=GLib.get_monotonic_time();let previous=start,maxGap=0,phase=0,firstVisible=0,loaded=0,returned=0,backStart=0;
 ui=new ACDC(app);
 const assert=(condition,message)=>{if(!condition)throw Error(message);};
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,16,()=>{
  const now=GLib.get_monotonic_time();maxGap=Math.max(maxGap,(now-previous)/1000);previous=now;
  if(!firstVisible&&ui.visible.length)firstVisible=(now-start)/1000;
  if(phase===0&&!ui.scanLoading&&!ui.sortedModel.get_pending()){
   assert(ui.entries.length===5300,'Missing entries');assert(ui.sortedModel.get_item(0).get_string().endsWith('Carpeta 000'),'Sort regression');
   loaded=(now-start)/1000;ui.openFolder(base+'/Other');phase=1;
  }else if(phase===1&&!ui.scanLoading){backStart=now;ui.navigateFolderHistory(-1);returned=ui.visible.length;phase=2;
  }else if(phase===2&&!ui.scanLoading&&!ui.sortedModel.get_pending()){
   assert(ui.entries.length===5300,'Missing entries on return');
   print('NAVIGATION_METRICS '+JSON.stringify({firstVisibleMs:firstVisible,loadedMs:loaded,returnLoadedMs:(now-backStart)/1000,immediateReturnEntries:returned,maxEventLoopGapMs:maxGap,criteriaCalls}));
   if(!ui.folderCache){ui.window.close();app.quit();return GLib.SOURCE_REMOVE;}
   assert(ui.gridView.get_model()===ui.gridSelection&&ui.listView.get_model()===null,'Hidden view has live model');
   ui.openFolder(base+'/Other');phase=3;
  }else if(phase===3&&!ui.scanLoading){
   Gio.File.new_for_path(folder+'/foto 00000.jpg').delete(null);
   GLib.file_set_contents(folder+'/nuevo.png','new file');
   GLib.file_set_contents(folder+'/foto 00001.jpg','changed size');
   ui.openFolder(folder);phase=4;
  }else if(phase===4&&!ui.scanLoading&&!ui.sortedModel.get_pending()){
   assert(ui.entries.includes(folder+'/nuevo.png')&&!ui.entries.includes(folder+'/foto 00000.jpg'),'Cache did not refresh added/deleted files');
   assert(ui.fileMetadata.get(folder+'/foto 00001.jpg').size===12,'Cache did not refresh metadata');
   ui.openFolder(base+'/Other');ui.openFolder(folder);ui.openFolder(base+'/Other');phase=5;
  }else if(phase===5&&!ui.scanLoading){
   assert(ui.folder===base+'/Other'&&ui.entries.length===0,'Cancelled scan contaminated current folder');
   ui.openFolder(folder);phase=6;
  }else if(phase===6&&!ui.scanLoading){
   // Refresh filters while directory batches are still arriving.
   GLib.timeout_add(GLib.PRIORITY_DEFAULT,50,()=>{ui.refreshGrid();return GLib.SOURCE_REMOVE;});
   ui.openFolder(folder);ui.refreshGrid();ui.setBrowserView('list');phase=7;
  }else if(phase===7&&!ui.scanLoading){
   assert(ui.gridModel.get_n_items()===5300&&new Set(ui.visible).size===5300,'Batched publishing duplicated entries');
   assert(ui.gridView.get_model()===null&&ui.listView.get_model()===ui.gridSelection,'View switch kept hidden model');
   ui.gridSelection.select_item(5,true);
   ui.gridSelection.select_item(5200,false);
   const expected=ui.selectedPaths().sort().join('|');
   ui.setBrowserSort('size',true,false);
   assert(ui.selectedPaths().sort().join('|')===expected,'Sort lost selection');
   const model=ui.gridModel;
   let changes=0;
   const signal=model.connect('items-changed',()=>changes++);
   ui.setThumbnailSize(288);
   ui.setThumbnailSize(144);
   model.disconnect(signal);
   assert(!changes && ui.selectedPaths().sort().join('|')===expected,'Resizing replaced rows or selection');
   print('NAVIGATION_CORRECTNESS cache freshness, metadata, rapid cancellation, model uniqueness and inactive views OK');
   ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
  }return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
