let ui;
const app=new Gtk.Application({application_id:'org.acdc.MixedMedia',flags:Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate',()=>{
 const folder=GLib.get_current_dir()+'/media',cfg=readConfig();cfg.lastFolder=folder;cfg.rememberLastFolder=true;cfg.restoreTabs=false;cfg.openTabs=[];cfg.mediaFilter='all';cfg.sortBy='name';cfg.sortDescending=false;writeConfig(cfg);
 ui=new ACDC(app);let phase=0,ticks=0,photo,video,other;const names=paths=>paths.map(p=>GLib.path_get_basename(p)).join(',');
 const assert=(c,m)=>{if(!c){app.quit();throw Error(m);}};
 GLib.timeout_add(GLib.PRIORITY_DEFAULT,150,()=>{
  if(++ticks>200){app.quit();throw Error('Timeout phase '+phase);}
  if(!ui.window.get_mapped()||ui.scanLoading)return GLib.SOURCE_CONTINUE;
  if(phase===0){
   photo=ui.openViewer(folder+'/01.png');other=ui.openViewer(folder+'/03.png');ui.notebook.set_current_page(ui.notebook.page_num(photo.page));
   const controllers=photo.scroll.observe_controllers();let middle=null;
   for(let i=0;i<controllers.get_n_items();i++){const item=controllers.get_item(i);if(item instanceof Gtk.GestureClick&&item.get_button()===2)middle=item;}
   assert(middle,'Missing photo middle-click gesture');ui.toggleFullscreen();middle.emit('released',1,0,0);
   assert(!ui.isFullscreen&&ui.currentViewer()===photo,'Middle click did not restore photo window');
   assert(names(photo.viewerPaths)==='01.png,02.mp4,03.png,04.mp4','Mixed sequence order');
   assert(photo.imageCounter.get_label()==='1 / 4','Photo mixed counter');
   ui.scanLoading=true;ui.refreshMediaNavigationFromBrowser();ui.moveViewer(photo,1);
   assert(photo.pendingViewerMove===1&&photo.path===folder+'/01.png','Navigation did not wait for complete listing');
   ui.scanLoading=false;ui.refreshMediaNavigationFromBrowser();video=ui.currentVideo();assert(video?.path===folder+'/02.mp4','Photo to video');
   assert(ui.notebook.page_num(video.page)===1,'Tab position changed');assert(ui.viewerTabs.has(other.page),'Unrelated tab closed');
   assert(video.videoCounter.get_label()==='2 / 4','Video mixed counter');phase=1;
  }else if(phase===1&&video.media&&video.duration>0){
   ui.toggleFullscreen();ui.handleEmbeddedVideoEvent(video,{type:'middle-click'});
   assert(!ui.isFullscreen&&ui.currentVideo()===video&&video.media,'Middle click did not restore video window');
   ui.moveVideo(video,1);photo=ui.currentViewer();assert(photo?.path===folder+'/03.png','Video to photo');assert(!ui.videoTabs.has(video.page)&&!video.media,'Video not released');
   ui.moveViewer(photo,-1);video=ui.currentVideo();assert(video?.path===folder+'/02.mp4','Reverse to video');
   ui.jumpVideoToEdge(video,true);assert(ui.currentVideo()?.path===folder+'/04.mp4','Last file');
   ui.jumpVideoToEdge(video,false);photo=ui.currentViewer();assert(photo?.path===folder+'/01.png','First mixed file');
   ui.setMediaFilter('image');assert(names(photo.viewerPaths)==='01.png,03.png','Photos filter ignored');ui.moveViewer(photo,1);assert(photo.path===folder+'/03.png','Photos navigation');
   ui.setMediaFilter('video');assert(names(photo.viewerPaths)==='02.mp4,04.mp4','Videos filter ignored');ui.moveViewer(photo,1);video=ui.currentVideo();assert(video?.path===folder+'/02.mp4','Filter change could not enter video');
   ui.moveVideo(video,1);assert(video.path===folder+'/04.mp4','Videos-only navigation');
   ui.setMediaFilter('all');ui.setBrowserSort('name',true,true);assert(names(video.videoPaths)==='04.mp4,03.png,02.mp4,01.png','Descending order');
   ui.moveVideo(video,1);photo=ui.currentViewer();assert(photo?.path===folder+'/03.png','Descending mixed navigation');
   ui.searchEntry.set_text('01');ui.searchFiltersChanged();assert(names(photo.viewerPaths)==='01.png','Search filter ignored');
   ui.moveViewer(photo,1);assert(photo.path===folder+'/01.png','Search navigation');
   assert(ui.viewerTabs.has(other.page),'Unrelated tab lost');
   print('Mixed media navigation OK: real mpv playback, photo/video transitions, filters, search, reverse order, edges, counters and tab preservation');ui.window.close();app.quit();return GLib.SOURCE_REMOVE;
  }return GLib.SOURCE_CONTINUE;
 });
});app.run([]);
