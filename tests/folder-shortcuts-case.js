let ui, scans = 0;
const original = ACDC.prototype.ensureSubfolders;
ACDC.prototype.ensureSubfolders = function (...args) { scans++; return original.apply(this, args); };
const app = new Gtk.Application({application_id:'org.acdc.ShortcutsCheck',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const base=GLib.get_current_dir()+'/muestra',cfg=readConfig();
 cfg.restoreTabs=false;cfg.openTabs=[];cfg.lastFolder=base+'/Fotos';cfg.folderShortcuts=[];
 cfg.favorites=Array.from({length:1000},(_,i)=>({name:'Acceso '+i,path:base+'/Fotos/'+i}));
 cfg.favorites.unshift({name:'Viajes',path:base+'/Viajes'});writeConfig(cfg);ui=new ACDC(app);
 const assert=(c,m)=>{if(!c)throw Error(m);};let phase=0,ticks=0;
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,250,()=>{
  if(++ticks>80)throw Error('Timeout phase '+phase);
  if(!ui.window.get_mapped())return GLib.SOURCE_CONTINUE;
  if(phase===0&&ticks>=4){
   assert(scans===0,'Startup enumerated tree');assert(ui.folderPlacesStack.get_visible_child_name()==='shortcuts','Default page');
   assert(!ui.shortcutEntries.some(e=>e.name==='Acceso 0'||e.name==='Viajes'),'Favorites leaked into Carpetas');
   const favorites=JSON.stringify(ui.config.favorites);
   ui.addFolderShortcut(base+'/Viajes');ui.addFolderShortcut(base+'/Viajes');
   assert(ui.config.folderShortcuts.length===1,'Duplicate shortcut');
   assert(readConfig().folderShortcuts[0].path===base+'/Viajes','Shortcut not persisted');
   ui.addFolderShortcut(base+'/Fotos');ui.changeFolderShortcut(base+'/Fotos','up');
   assert(ui.config.folderShortcuts[0].path===base+'/Fotos','Shortcut order');
   ui.changeFolderShortcut(base+'/Fotos','remove');
   assert(GLib.file_test(base+'/Fotos',GLib.FileTest.IS_DIR),'Removing shortcut deleted folder');
   assert(JSON.stringify(ui.config.favorites)===favorites,'Shortcut modified favorites');
   ui.shortcutView.emit('activate',ui.shortcutEntries.findIndex(e=>e.name==='Viajes'));
   assert(ui.folder===base+'/Viajes','Shortcut navigation');assert(scans===0,'Shortcut enumerated tree');
   ui.config.favorites[0].name='Vacaciones';ui.refreshFavorites();assert(!ui.shortcutEntries.some(e=>e.name==='Vacaciones'),'Edited favorite leaked');
   ui.openFolder(base+'/Fotos');ui.openFolder(base+'/Viajes');
   const count=ui.folderHistory.length;
   ui.openFolder(base+'/Viajes');assert(ui.folderHistory.length===count,'Refresh duplicated history');
   ui.folderBackButton.emit('clicked');assert(ui.folder===base+'/Fotos','Back button');
   assert(ui.folderForwardButton.get_sensitive(),'Forward unavailable');
   ui.folderForwardButton.emit('clicked');assert(ui.folder===base+'/Viajes','Forward button');
   ui.folderBackButton.emit('clicked');ui.openFolder(base);
   assert(!ui.folderForwardButton.get_sensitive(),'New branch retained forward history');
   ui.folderUpButton.emit('clicked');assert(ui.folder===GLib.path_get_dirname(base),'Up button');
   ui.openFolder('/');assert(!ui.folderUpButton.get_sensitive(),'Root enabled Up');
   ui.openFolder(base+'/Viajes');
   ui.showFolderTree();phase=1;
  }else if(phase===1){
   const found=ui.treeRowForPath(base+'/Viajes');if(!found||ui.treeSelection.get_selected()!==found.index)return GLib.SOURCE_CONTINUE;
   assert(scans>0,'Manual tree not loaded');ui.revealSerial++;ui.folderPlacesStack.set_visible_child_name('shortcuts');
   const before=scans;ui.openFolder(base+'/Fotos');assert(scans===before,'Hidden tree enumerated');
   ui.openFolder(base+'/Viajes');ui.goUp();phase=2;
  }else if(phase===2&&!ui.scanLoading&&!ui.sortedModel.get_pending()){
   assert(ui.selectedPaths().length===1&&ui.selectedPaths()[0]===base+'/Viajes','Up did not select original folder in grid');
   phase=3;
  }else if(phase===3){
   assert(ui.gridScroll.get_vadjustment().get_value()>0,'Grid did not reveal original folder');
   ui.setBrowserView('list');ui.openFolder(base+'/Viajes');ui.goUp();phase=4;
  }else if(phase===4&&!ui.scanLoading&&!ui.sortedModel.get_pending()){
   assert(ui.selectedPaths().length===1&&ui.selectedPaths()[0]===base+'/Viajes','Up did not select original folder in list');phase=5;
  }else if(phase===5){
   assert(ui.listScroll.get_vadjustment().get_value()>0,'List did not reveal original folder');
   ui.openFolder(base+'/Fotos');phase=6;
  }else if(phase===6&&!ui.scanLoading&&!ui.sortedModel.get_pending()){
   assert(ui.pendingBrowserFolder===null&&ui.selectedPaths().length===0,'Old selection leaked to new folder');
   print('Folder shortcuts OK: independent shortcuts, history, lazy tree; Up selects and reveals original folder in grid and list (302 folders)');ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
  }return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
