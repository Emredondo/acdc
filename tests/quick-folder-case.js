let ui;
const app=new Gtk.Application({application_id:'org.acdc.QuickFolders',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const base=GLib.get_current_dir()+'/muestra',cfg=readConfig();cfg.restoreTabs=false;cfg.openTabs=[];cfg.lastFolder=base;cfg.rememberLastFolder=true;writeConfig(cfg);
 ui=new ACDC(app);let phase=0,ticks=0,serial,fullCount;
 const assert=(c,m)=>{if(!c){app.quit();throw Error(m);}};
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,100,()=>{
  if(++ticks>120){app.quit();throw Error('Timeout phase '+phase);}
  if(!ui.window.get_mapped()||ui.scanLoading)return GLib.SOURCE_CONTINUE;
  if(phase===0){fullCount=ui.visible.length;serial=ui.scanSerial;ui.quickFolderSearch.set_text('viaj');phase=1;}
  else if(phase===1&&ui.quickFolderQuery==='viaj'){
   assert(ui.visible.length===3&&ui.visible.every(p=>ui.kindOf(p)==='folder'),'Case/accent matching or media exclusion failed');
   assert(ui.scanSerial===serial,'Typing rescanned directory');
   ui.searchEntry.set_text('zzzinexistente');ui.searchFiltersChanged();assert(ui.visible.length===3,'Advanced media filter hid quick folder matches');
   ui.searchEntry.set_text('');ui.searchFiltersChanged();
   ui.setBrowserView('list');assert(ui.visible.length===3,'List filter failed');
   ui.quickFolderSearch.set_text('solo adentro');phase=2;
  }else if(phase===2&&ui.quickFolderQuery==='solo adentro'){
   assert(ui.visible.length===0,'Filter searched inside subdirectories');
   assert(ui.emptyLabel.get_label().includes('subcarpetas'),'Missing no-match feedback');
   ui.quickFolderSearch.emit('stop-search');assert(ui.quickFolderQuery===''&&ui.visible.length===fullCount,'Escape did not restore listing');
   ui.quickFolderSearch.set_text('viajes 2025');phase=3;
  }else if(phase===3&&ui.quickFolderQuery==='viajes 2025'){
   ui.quickFolderSearch.emit('activate');assert(ui.folder===base+'/Viajes 2025','Enter did not open match');
   assert(ui.quickFolderQuery===''&&ui.quickFolderSearch.get_text()==='','Filter carried into destination');
   ui.goUp();phase=4;
  }else if(phase===4){
   assert(ui.selectedPaths()[0]===base+'/Viajes 2025','Up lost original folder');
   ui.quickFolderSearch.set_text('no existe');ui.updateQuickFolderFilter();ui.quickFolderSearch.emit('activate');
   assert(ui.folder===base,'No-match Enter navigated');
   ui.quickFolderSearch.set_text('Fotos');ui.updateQuickFolderFilter();
   // Enter during a refresh must wait for the final sorted directory listing.
   ui.openFolder(base);ui.quickFolderSearch.emit('activate');phase=5;
  }else if(phase===5&&ui.folder===base+'/Fotos'){
   assert(ui.quickFolderQuery==='','Pending filter was not cleared');
   print('Quick folder filter OK: local-only, no rescan, case/accents, grid/list, empty state, Escape, Enter, pending loading and selection on Up');
   ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
  }return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
