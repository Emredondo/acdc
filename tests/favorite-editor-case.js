// Loaded by favorite-editor-smoke.py after the application classes.
let ui;
const app=new Gtk.Application({application_id:'org.acdc.FavoriteEditCheck',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const cfg=readConfig();cfg.restoreTabs=false;cfg.openTabs=[];cfg.favorites=[];cfg.theme='windows11-onecommander';writeConfig(cfg);
 ui=new ACDC(app);const base=GLib.get_current_dir()+'/muestra';ui.openFolder(base+'/Fotos');
 const entries=d=>{let found=[];function visit(w){if(w instanceof Gtk.Entry)found.push(w);for(let c=w.get_first_child();c;c=c.get_next_sibling())visit(c);}visit(d.get_content_area());return found;};
 const assert=(condition,message)=>{if(!condition)throw Error(message);};
 const saved=()=>JSON.stringify(readConfig().favorites);
 let phase=0,ticks=0,dialog,fields,before;
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,200,()=>{
  if(++ticks>180)throw Error('Timed out phase '+phase);
  if(phase===0 && ui.window.get_mapped()){
   dialog=ui.addFavorite();fields=entries(dialog);assert(ui.config.favorites.length===0,'Saved before confirmation');
   assert(fields[0].get_text()==='Fotos','Default name');
   fields[0].set_text('   ');assert(!dialog.get_widget_for_response(Gtk.ResponseType.ACCEPT).get_sensitive(),'Empty name accepted');
   fields[0].set_text('Fotos / vacaciones');fields[1].set_text('relative');assert(!dialog.get_widget_for_response(Gtk.ResponseType.ACCEPT).get_sensitive(),'Relative path accepted');
   fields[1].set_text(base+'/Fotos');phase=1;
  }else if(phase===1){
   dialog.response(Gtk.ResponseType.ACCEPT);phase=2;
  }else if(phase===2 && !ui.favoriteEditor){
   assert(ui.config.favorites.length===1&&readConfig().favorites[0].name==='Fotos / vacaciones','Add persistence');
   assert(GLib.file_test(base+'/Fotos',GLib.FileTest.IS_DIR),'Folder renamed');
   dialog=ui.addFavorite();assert(dialog.get_title()==='Editar favorito','Existing favorite not editable');
   before=saved();entries(dialog)[0].set_text('Cancelled');dialog.response(Gtk.ResponseType.CANCEL);assert(saved()===before,'Cancel edited favorite');
   ui.openFolder(base+'/Viajes');dialog=ui.addFavorite();entries(dialog)[0].set_text('Travel');dialog.response(Gtk.ResponseType.CANCEL);assert(ui.config.favorites.length===1,'Cancelled add');
   dialog=ui.editFavorite(0);fields=entries(dialog);fields[0].set_text('Archivo personal');fields[1].set_text(base+'/missing');dialog.response(Gtk.ResponseType.ACCEPT);phase=3;
  }else if(phase===3 && dialog.get_widget_for_response(Gtk.ResponseType.ACCEPT).get_sensitive()){
   assert(saved()===before,'Invalid destination saved');assert(dialog.get_visible(),'Invalid destination closed dialog');
   fields[1].set_text(base+'/Viajes');dialog.response(Gtk.ResponseType.ACCEPT);phase=4;
  }else if(phase===4 && !ui.favoriteEditor){
   assert(readConfig().favorites[0].path===base+'/Viajes'&&readConfig().favorites[0].name==='Archivo personal','Edited folder/name not saved');
   ui.openFolder(base+'/Fotos');dialog=ui.addFavorite();dialog.response(Gtk.ResponseType.ACCEPT);phase=5;
  }else if(phase===5 && !ui.favoriteEditor){
   assert(ui.config.favorites.length===2,'Second favorite missing');before=saved();dialog=ui.editFavorite(1);entries(dialog)[1].set_text(base+'/Viajes');dialog.response(Gtk.ResponseType.ACCEPT);
   assert(saved()===before&&dialog.get_visible(),'Duplicate path accepted');dialog.response(Gtk.ResponseType.CANCEL);
   ui.config.favorites.push({name:'Offline',path:base+'/offline'});ui.refreshFavorites();
   dialog=ui.editFavorite(2);entries(dialog)[0].set_text('Disco desconectado');dialog.response(Gtk.ResponseType.ACCEPT);
   assert(readConfig().favorites[2].name==='Disco desconectado','Offline rename');
   ui.favSelection.set_selected(2);ui.changeFavorite('up');assert(ui.favSelection.get_selected()===1&&ui.config.favorites[1].name==='Disco desconectado','Reorder selection');
   ui.sidebarTabs.set_current_page(1);phase=6;
  }else if(phase===6 && ui.favList.get_mapped()){
   ui.showFavoriteContextMenu(ui.favList,40,20,0);assert(ui.contextPopover instanceof Gtk.PopoverMenu,'Favorite menu');
   const model=ui.contextPopover.get_menu_model();assert(model.get_n_items()===3,'Favorite menu sections');
   ui.contextPopover.activate_action('favorite.edit',null);assert(ui.favoriteEditor,'Context edit action');ui.favoriteEditor.response(Gtk.ResponseType.CANCEL);
   function editButton(w){if(w instanceof Gtk.Button&&w.get_tooltip_text()==='Editar favorito (F2)')return w;for(let c=w.get_first_child();c;c=c.get_next_sibling()){const found=editButton(c);if(found)return found;}return null;}
   const button=editButton(ui.favList.get_parent().get_parent());assert(button,'Edit button missing');
   const icon=button.get_child().get_gicon();assert(icon instanceof Gio.FileIcon&&GLib.file_test(icon.get_file().get_path(),GLib.FileTest.IS_REGULAR),'Bundled edit icon missing');
   button.emit('clicked');assert(ui.favoriteEditor,'Edit button action');ui.favoriteEditor.response(Gtk.ResponseType.CANCEL);

   ui.showFileContextMenu(ui.pathEntry,10,10,[base+'/Fotos']);assert(ui.contextPopover.get_mapped(),'File menu regression');ui.contextPopover.popdown();
   ui.window.close();print('Favorites add/edit/cancel, duplicate and invalid path handling, offline rename, selection and menus OK');return GLib.SOURCE_REMOVE;
  }
  return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
