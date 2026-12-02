let ui;
const app=new Gtk.Application({application_id:'org.acdc.TreeLocation',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const base=GLib.get_current_dir()+'/muestra',target=base+'/Viajes/Nivel uno/Nivel dos';
 const cfg=readConfig();cfg.lastFolder=target;cfg.rememberLastFolder=true;cfg.restoreTabs=false;cfg.openTabs=[];writeConfig(cfg);
 ui=new ACDC(app);let phase=0,ticks=0,settled=0;
 const assert=(c,m)=>{if(!c){app.quit();throw Error(m);}};
 const selected=()=>ui.treeSelection.get_selected_item()?.get_item().path;
 const visible=()=>{
  let found=false;
  const walk=w=>{if(w instanceof Gtk.TreeExpander&&w.get_list_row()?.get_item().path===target){
   const [ok,bounds]=w.compute_bounds(ui.folderScroll);found=ok&&bounds.get_y()>=0&&bounds.get_y()+bounds.get_height()<=ui.folderScroll.get_height();
  }for(let child=w.get_first_child();child;child=child.get_next_sibling())walk(child);};walk(ui.folderList);return found;
 };
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,100,()=>{
  if(++ticks>150){app.quit();throw Error('Timeout phase '+phase+' selected '+selected());}
  if(!ui.window.get_mapped())return GLib.SOURCE_CONTINUE;
  if(phase===0){ui.showFolderTree();phase=1;}
  else if(phase===1&&selected()===target&&++settled>5){
   assert(ui.folder===target,'Revealing navigated away');assert(visible(),'Selected folder is outside visible area');
   ui.folderPlacesStack.set_visible_child_name('shortcuts');ui.openFolder(base+'/Fotos');ui.showFolderTree();phase=2;
  }else if(phase===2&&selected()===base+'/Fotos'){
   ui.sidebarTabs.set_current_page(1);ui.openFolder(target);ui.sidebarTabs.set_current_page(0);phase=3;settled=0;
  }else if(phase===3&&selected()===target&&++settled>5){
   assert(visible(),'Returning to Carpetas failed to reveal current directory');
   print('Tree location OK: current nested folder selected and visible, reopening and sidebar tab changes');ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
  }return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
