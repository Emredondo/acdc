# ACDC 0.1.0-38

## Novedades de esta versión

En **Opciones → Apariencia** se agregan Panel de Mercado, DOS, UNIX, Macintosh 1995 y Cobol Terminal Verde con íconos propios. Macintosh usa ChicagoFLF si está instalada y en su defecto Geneva o DejaVu Sans. ChicagoFLF no se distribuye con ACDC.

Se reutilizan los listados ordenados en memoria y se optimizan el desplazamiento entre miniaturas y la carga del visor. Si FFmpeg falla al generar una miniatura de video, ACDC prueba con mpv.

## ACDC

ACDC es un navegador de imágenes y videos para Linux. Su nombre es un doble homenaje a ACDSee, uno de los pioneros en la administración de imágenes, y a AC/DC, una de las grandes bandas de rock de la historia.

El código propio de ACDC se distribuye bajo la [licencia MIT](LICENSE). Sus dependencias mantienen sus respectivas licencias.

**Copiar** y **Cortar** colocan los archivos en el portapapeles del escritorio. Usá **Pegar aquí** en el menú de una carpeta, en el fondo del navegador o en **Organizar**. El navegador admite **Ctrl+C**, **Ctrl+X** y **Ctrl+V**.

Al copiar una sola foto, el portapapeles ofrece el archivo original y una imagen PNG que se puede pegar en aplicaciones que admiten imágenes.

El botón **Solo Favoritos** muestra las carpetas favoritas dentro de la carpeta actual y se desactiva al cambiar de ubicación. Una estrella junto al contador identifica la carpeta actual si es favorita. **Todo** incluye también otros archivos, que se abren con su aplicación predeterminada. Los dispositivos utilizan un ícono alternativo cuando el indicado por el sistema no está disponible.

Al subir de carpeta, el navegador selecciona y muestra la carpeta de origen. Si el directorio superior está en memoria, recupera la posición mientras verifica el contenido en segundo plano. Si el listado cambió, ajusta la posición al orden actualizado.

El navegador evita procesar filtros vacíos y reutiliza los parámetros de orden. Las secuencias abiertas desde el navegador recuerdan el tipo de sus archivos para evitar consultas al disco al recorrerlas desde otra carpeta.

Las miniaturas de carpeta muestran, abajo a la derecha, cuántos archivos contiene directamente la carpeta. El contador incluye fotos, videos y otros archivos. Se calcula en segundo plano para las miniaturas visibles.

Las miniaturas de la cuadrícula se generan según el tamaño y la escala de la pantalla. Se agrupan los tamaños cercanos para evitar trabajo innecesario al redimensionar; siguen almacenándose únicamente en memoria.

Las miniaturas ya visibles permanecen en pantalla al abrir Opciones o Favoritos; la generación pendiente se pausa hasta recuperar el foco.

Las carpetas guardadas como favoritas muestran una estrella arriba a la derecha de la miniatura y junto a la vista previa en lista; se actualiza al agregar, editar, importar o quitar favoritos.

Navegador visual para Linux con libvips como generador de miniaturas. Usa controles GTK 4; las carpetas del usuario son la fuente de verdad.

## Instalar en Debian 13 / XFCE

Descargá el archivo `.deb` desde [Releases](https://github.com/Emredondo/acdc/releases) e instalalo con:

```sh
sudo apt install ./acdc_0.1.0-38_all.deb
```

Para instalar desde el código fuente, ejecutá lo siguiente desde esta carpeta:

```sh
sh install.sh
```

El instalador comprueba `gjs`, `gir1.2-gtk-4.0` y `gir1.2-gdkpixbuf-2.0`; si falta alguno, muestra el comando para instalarlo en Debian. Copia ACDC a `~/.local/share/acdc`, incluido su ícono de cámara vintage, crea `~/.local/bin/acdc` y agrega un lanzador al menú de aplicaciones. No requiere permisos de administrador cuando ya están presentes las dependencias. Para actualizar esta versión, volver a ejecutar `sh install.sh`.

También se puede ejecutar sin instalar desde una sesión gráfica X11 o Wayland:

```sh
sh run.sh
```

Se inicia en la última carpeta visitada o en la carpeta personal. El botón **Opciones** de la barra superior reúne los temas Sistema, Claro, Oscuro, Negro, Suave, Windows 11, Windows 11 azul y Windows 11 · One Commander, y recuerda la elección. El estado maximizado y las pestañas de visor abiertas se restauran al iniciar; se omiten los archivos que ya no existan. El árbol **Carpetas** se expande por demanda. Un doble clic en una carpeta cambia de ubicación; uno en una imagen abre una pestaña de visor nueva y uno en un video abre una pestaña de reproducción integrada. Las pestañas muestran el nombre completo y se desplazan cuando ya no caben. En **Organizar** se pueden crear carpetas, copiar archivos y árboles de carpetas, mover la selección, cancelar operaciones, renombrar un elemento y enviar la selección a la papelera con confirmación. Una imagen se puede abrir con una aplicación externa: la elegida queda guardada y se reutiliza con `Ctrl+E` desde el visor. La imagen seleccionada puede usarse como portada de la carpeta actual; ACDC conserva esa asociación en su configuración sin escribir dentro de la carpeta. Flechas izquierda/derecha, Re Pág/Av Pág y rueda recorren las imágenes dentro de la pestaña activa; Inicio y Fin saltan a la primera y última imagen del directorio. En video, Inicio y Fin saltan al primer y último video. El visor usa una sola decodificación por cambio, da prioridad a la imagen activa y adelanta las vecinas para acelerar la navegación. El visor permite ajustar a ventana (`0`), ver al 100 % (`1`), acercar o alejar (`+` y `-`), arrastrar la imagen ampliada con el botón derecho, rotar (`R`), voltear horizontalmente, ver los datos del archivo y usar pantalla completa (`F`). Desde el visor se puede iniciar una presentación con el botón de reproducción o `F5`: pantalla completa, fondo negro, avance automático, pausa (Espacio), duración ajustable, repetición y orden aleatorio. Escape o `F5` termina la presentación. **Buscar** combina nombre, extensión, tipo de archivo, tamaño, antigüedad, ancho y alto mínimos, y orientación de imagen; presioná Enter para incluir subcarpetas. La lectura de dimensiones se hace en un proceso auxiliar. Los resultados aparecen progresivamente y se pueden ver como miniaturas, abrir en su carpeta o consultar sus propiedades.

Al abrir una carpeta, las vistas **Miniaturas** y **Lista** se sitúan al comienzo del directorio. El navegador permite alternar entre **Miniaturas** y **Lista**. La lista muestra vista previa, nombre, tipo, tamaño y fecha de modificación; sus cabeceras permiten ordenar. El menú **Ordenar** agrega el criterio de extensión, el orden descendente y la opción de mostrar carpetas primero. La vista y el orden elegidos se conservan al reiniciar. El filtro **Mostrar** permite ver fotos, videos o ambos; las carpetas siguen visibles y la elección se conserva. Un clic de rueda sobre una foto o video en **Miniaturas** abre una pestaña en pantalla completa. Un clic derecho sobre una miniatura, una fila o una foto abierta muestra acciones para abrir, elegir otra aplicación, editar, copiar o mover a otra carpeta, renombrar, ver propiedades, copiar la ruta y enviar a la papelera. En el visor agrega navegación, zoom, rotación, volteo y **Copiar imagen**, que coloca la foto mostrada en el portapapeles. La barra del visor indica la posición de la foto y el total de imágenes de su carpeta. El reproductor de video muestra una sola barra de controles debajo del video; un doble clic sobre la imagen alterna pantalla completa. La rueda, Re Pág y Av Pág recorren los videos de la carpeta; flecha arriba/abajo cambia de video y flecha izquierda/derecha retrocede o avanza cinco segundos. El clic derecho sobre el video ofrece estos controles y permite cargar o quitar un archivo de subtítulos SRT o WebVTT. El volumen y el silencio se conservan al reiniciar.

La reproducción integrada usa mpv en un proceso separado, con decodificación por CPU y salida de video por software en X11. La barra inferior indica la posición del video dentro de su carpeta (actual / total) y controla pausa, posición, volumen, silencio y repetición del archivo; mpv dibuja los subtítulos dentro del video. Al terminar, el botón Reproducir vuelve a empezar desde el principio. La repetición también se puede cambiar en el menú contextual y en Opciones → Video, y se conserva al reiniciar. El menú contextual permite abrir el mismo archivo con mpv en una ventana separada. Requiere `mpv` y `python3-xlib` (en Debian: `sudo apt install mpv python3-xlib`). En sesiones sin X11, el video se abre en una ventana independiente.

El botón de marcador añade la carpeta actual. En **Favoritos** se puede quitar y reordenar, importar `bookmark.ini` de XnView MP y exportar JSON. La importación agrega sin borrar favoritos existentes. **Opciones** reúne también inicio, vista y filtro del navegador, miniaturas, orden, comportamiento de la rueda, aplicación de edición, presentación y volumen de video. Cada cambio se aplica y guarda al momento. **Diagnóstico** es una sección de Opciones que muestra el log actual, permite actualizarlo y copiarlo.

La navegación, el visor y las portadas no modifican imágenes ni carpetas visitadas; las operaciones de archivo ocurren sólo después de una acción explícita. ACDC escribe su configuración en `$XDG_CONFIG_HOME/acdc/config.json` (normalmente `~/.config/acdc/`) y registros por sesión en `$XDG_STATE_HOME/acdc/sessions/` (normalmente `~/.local/state/acdc/sessions/`), con rotación, límites de espacio y limpieza semanal de sesiones normales antiguas. Las miniaturas se generan sólo para los elementos visibles y hasta seis vecinos antes y después; los pedidos pendientes fuera de esa zona se cancelan al desplazarse, cambiar de pestaña o perder el foco. Los archivos intermedios se guardan en un directorio temporal de la sesión, se borran tras cargarse y la caché de texturas queda en RAM con un máximo de 128 MB o 200 entradas. Las miniaturas de video se extraen en un proceso separado con FFmpeg.

## Comprobación

```sh
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/core-smoke.js
gjs -m tests/browser-sort-smoke.js
gjs -m tests/subtitles-smoke.js
gjs -m tests/video-backend-smoke.js
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/favorites-smoke.js
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/thumb-smoke.js
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/video-thumb-smoke.js
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/video-thumb-short-smoke.js
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/video-thumb-cancel-smoke.js
XDG_CONFIG_HOME=/tmp/acdc-config-test XDG_STATE_HOME=/tmp/acdc-state-test gjs -m tests/viewer-priority-smoke.js
XDG_STATE_HOME=/dev/null gjs -m tests/logger-failure-smoke.js
```

Las pruebas comprueban persistencia de configuración, escritura de logs aun si el directorio de estado falla, lectura estricta del formato XnView, decodificación de imágenes y videos breves en procesos separados y prioridad del visor frente a las miniaturas. La comprobación visual requiere una sesión gráfica real.

## Estado

Esta versión contiene navegación, visor, presentación y reproducción integrada de video; [ARCHITECTURE.md](ARCHITECTURE.md) registra las decisiones y [KNOWN_ISSUES.md](KNOWN_ISSUES.md) delimita lo pendiente.

## Revisión de interfaz y estabilidad

Los diálogos de información tienen texto seleccionable y desplazamiento para rutas largas. Opciones conserva un tamaño estable entre secciones; renombrado y selección de aplicación tienen un ancho inicial definido. El tema **Windows 11 azul** se elige en **Opciones → Apariencia → Tema** y también se aplica a los diálogos.

Se corrigieron órdenes de mpv que podían quedar retenidas al llegar juntas, escrituras bloqueantes al reproductor, callbacks de miniaturas que interrumpían la cola, selección tardía del árbol y señales de GTK durante el cierre. Los atajos del visor respetan ahora los campos de texto.

La prueba adicional `python3 tests/mpv-control-smoke.py` requiere X11 y verifica con un video temporal que pausa y volumen se procesen cuando llegan en una misma escritura.

El selector de temas usa una fila completa para mostrar nombres largos. **Windows 11 · One Commander** añade grises azulados oscuros y acentos celestes; **Windows 11 azul** sigue disponible.

El panel **Carpetas** permite administrar directorios con clic derecho: crear subcarpetas, copiar, cortar y pegar dentro de ACDC, copiar o mover a otro destino, renombrar, ver propiedades y enviar a la papelera con confirmación. Las operaciones actúan sobre la carpeta pulsada y actualizan el árbol. Si la carpeta abierta cambia de nombre o se mueve, el navegador sigue su nueva ubicación.

En **Opciones → Apariencia** podés elegir íconos de carpeta amarillos, azules, verde suave, los del sistema a color o monocromos. El estilo se aplica al árbol, miniaturas y lista; Favoritos usa estrellas doradas. El tamaño del árbol y favoritos puede ser de 16, 20 o 24 píxeles. Windows 95 y KDE 2.0 fueron retirados; las configuraciones que los usaban pasan al tema Claro.

La interfaz usa barras de comandos que se acomodan al ancho de la ventana, íconos vectoriales uniformes para el visor, una selección destacada en miniaturas y controles consistentes en Opciones. Los temas existentes conservan su paleta y el tema inicial sigue siendo Sistema.

El panel de navegación tiene pestañas verticales **Carpetas**, **Favoritos** y **Buscar**. Favoritos se identifica con una estrella dorada tanto en la pestaña como junto a cada entrada.

Al agregar un favorito se abre un diálogo para elegir su nombre y carpeta. Para editar uno existente, usá el botón **Editar**, la tecla **F2** o **clic derecho → Editar favorito…**. Cambiar el nombre del acceso no renombra la carpeta; también se puede editar el destino. La prueba de estos diálogos se ejecuta con `python3 tests/favorite-editor-smoke.py` desde una sesión gráfica y usa un perfil temporal.

En **Carpetas**, ACDC arranca con accesos a Inicio, las carpetas habituales y los discos montados. Los accesos personales son independientes de **Favoritos** y usan íconos de carpeta. Para marcar una carpeta, usá **clic derecho → Crear acceso directo en Carpetas** en el árbol, las miniaturas o la lista, o **Crear acceso a esta carpeta** para la carpeta abierta. El clic derecho sobre un acceso permite subirlo, bajarlo o quitarlo sin borrar la carpeta. Se conservan al reiniciar.

El árbol no se recorre al iniciar ni al navegar por los accesos. Para usarlo, pulsá **Mostrar árbol de carpetas**; **← Accesos directos** vuelve a la vista rápida. La prueba `python3 tests/folder-shortcuts-smoke.py` verifica la separación de favoritos, persistencia, orden, eliminación y navegación de accesos, y el arranque sin recorrido del árbol.

La barra de navegación ofrece **Atrás**, **Adelante** y **Subir a la carpeta superior** junto a la ruta. El historial reúne las carpetas visitadas durante la sesión, sin duplicar actualizaciones. Al volver atrás y abrir otra carpeta, comienza un nuevo recorrido. Los botones se desactivan cuando no hay un destino disponible.

Al **Subir a la carpeta superior**, queda seleccionada y visible la carpeta de origen, tanto en miniaturas como en lista, incluso si el contenido se carga en varios lotes.

## Navegación en carpetas grandes

La lectura usa información rápida del tipo de archivo, sin inspeccionar el contenido de cada archivo para completar el listado. Los filtros se preparan una vez por lote, se agrupan las actualizaciones y sólo la vista activa crea filas. El contador de selección ya no recorre todo el directorio. Las miniaturas mantienen su límite a los elementos visibles y seis vecinos.

Durante la sesión se guardan hasta seis listados completos en memoria, con un máximo combinado de 50.000 elementos; los directorios con más de 20.000 entradas no se guardan. Al volver a una carpeta, se muestra ese listado mientras se vuelve a leer el directorio en segundo plano para detectar archivos nuevos, eliminados o modificados. **Actualizar** siempre vuelve a cargar la carpeta actual. La última ruta se guarda con una breve demora para agrupar escrituras al navegar rápidamente; el cierre la guarda inmediatamente.

`python3 tests/navigation-performance.py` mide una carpeta temporal de 5.300 elementos y comprueba actualización de la caché, cancelación de navegaciones y cambio de vistas. La prueba desactiva la decodificación de miniaturas para medir lectura, filtrado, ordenamiento y presentación. Los tiempos dependen del equipo y del almacenamiento.

**Mostrar árbol de carpetas** despliega la ruta actual, selecciona la carpeta abierta y desplaza el árbol para dejarla visible. Volver a **Carpetas** desde Favoritos o Buscar vuelve a sincronizar la ubicación. `python3 tests/tree-location-smoke.py` comprueba la selección y la visibilidad con carpetas anidadas y 300 vecinas.

## Secuencia de archivos en el visor

Los visores abiertos desde las miniaturas comparten su secuencia de archivos visibles y el mismo orden. **Fotos** recorre solamente imágenes, **Videos** solamente videos y **Fotos y videos** intercala ambos según el orden elegido. También se respetan los filtros de búsqueda. La rueda, anterior/siguiente e Inicio/Fin siguen esa lista; al cambiar de foto a video o de video a foto se conserva la posición de la pestaña y las otras pestañas abiertas. El contador indica la posición dentro de esa misma secuencia. El avance espera a completar una lectura pendiente para no saltarse archivos.

`python3 tests/mixed-media-smoke.py` usa imágenes y videos temporales, reproduce un clip con mpv real y verifica ambos cambios de tipo, filtros, búsqueda, orden descendente, extremos, contadores y conservación de pestañas.

## Registro de acciones y diagnóstico de video

El inicio desde el menú o `run.sh` usa un supervisor separado del proceso de la interfaz. Cada sesión contiene:

- `events.log`: acciones, carpetas, pestañas, filtros, navegación, reproducción, pausas, saltos, volumen, errores y un pulso de la interfaz cada 15 segundos.
- `runtime.log`: mensajes nativos y errores de GTK/GJS, aunque se interrumpa el registro de la interfaz.
- `video-<pid>.log`: registro independiente del ayudante de mpv con archivo, PID, opciones de reproducción, parámetros/códecs, versiones de mpv/FFmpeg, inicio, fin y errores. La posición se muestrea cada 10 segundos.
- `supervisor.log` y `session.json`: PID de ACDC, entorno, kernel, inicio y fin, código de salida, señal de terminación y estado del registro. El supervisor anota cada 30 segundos si el proceso continúa vivo y su CPU, memoria e hilos. El porcentaje de CPU representa el promedio del intervalo (100 % equivale a un núcleo) y se obtiene desde el supervisor, incluso si la interfaz está ocupada.

También se registran inicio, errores y salida de los procesos que generan miniaturas y del mpv que se abre en una ventana separada. Las cancelaciones solicitadas se distinguen de fallos y señales inesperadas.

En **Opciones → Diagnóstico → Abrir registros** se abre la carpeta de registros. Son archivos locales: contienen rutas y acciones, pero no copian fotos, videos ni audio y no se envían a ningún servidor.

**Limpieza:** al iniciar y una vez por hora mientras ACDC está abierto se comprueba si corresponde la limpieza semanal. Si durante siete días no hubo errores nuevos, se eliminan las sesiones normales cerradas hace más de siete días. Los errores suspenden esa limpieza y sus sesiones quedan protegidas de ella. Para limitar el espacio, se conservan como máximo 100 sesiones normales cerradas o 64 MiB, y 20 sesiones con incidentes o 64 MiB; al alcanzar esos límites se retiran las más antiguas. Los registros de eventos y mensajes nativos rotan a 1 MiB con dos copias, el del supervisor a 256 KiB con una copia y cada registro de video a 256 KiB con una copia. Se retiran los registros de ayudantes terminados más antiguos cuando hay más de 30 archivos de video. La aplicación sigue funcionando si no se pueden escribir registros.

Si una sesión no registró su final, el próximo arranque la marca como **cierre sin registrar; causa desconocida**, verificando el identificador de arranque y el proceso para no confundir una sesión todavía abierta. Esto aporta evidencia y horarios; un corte de energía, un bloqueo del sistema o una terminación externa no demuestran por sí solos un fallo de ACDC. Puede ser necesario contrastar el registro del sistema.

Pruebas: `python3 tests/diagnostic-runner-smoke.py` verifica limpieza, recuperación y terminaciones; `gjs -m tests/logger-rotation-smoke.js` requiere un `XDG_STATE_HOME` temporal; `python3 tests/diagnostic-desktop-smoke.py` verifica una sesión supervisada con mpv real y sus archivos de diagnóstico.

## Filtro rápido de carpetas

La barra del navegador incluye **Filtro rápido de carpetas** para localizar subdirectorios por parte de su nombre, sin distinguir mayúsculas ni acentos. Mientras tiene texto, muestra sólo subcarpetas coincidentes de la carpeta abierta, tanto en miniaturas como en lista. Filtra los datos ya cargados sin recorrer los directorios hijos. Los filtros de medios de Buscar no ocultan esas coincidencias; se conservan y vuelven a aplicarse al limpiar el filtro rápido.

**Ctrl+F** enfoca el campo desde el navegador; **Enter** abre la primera coincidencia según el orden elegido y **Esc** o el botón de limpiar vuelve al listado normal. Si la lectura todavía está en curso, Enter espera su final para abrir la primera coincidencia ordenada. Al cambiar de carpeta el filtro se limpia automáticamente. La búsqueda avanzada en subcarpetas sigue disponible en la pestaña Buscar.

`python3 tests/quick-folder-smoke.py` comprueba coincidencias con acentos, exclusión de archivos, búsqueda limitada al directorio actual, ausencia de relecturas al escribir, ambas vistas, Enter/Esc y selección al subir.

La barra del navegador mantiene el filtro rápido, Organizar, Ordenar, tipo de archivo, tamaño de miniaturas y selector Miniaturas/Lista en una única fila compacta. Los controles de tamaño y vista quedan fijos a la derecha; en ventanas angostas se puede desplazar horizontalmente el grupo central, sin crear una segunda fila.


## Recursos del navegador

La grilla ajusta las columnas preparadas al ancho disponible para evitar construir cientos de celdas innecesarias. Las miniaturas se solicitan para las posiciones realmente visibles, más seis archivos anteriores y seis posteriores; las posiciones antiguas de otro listado se ignoran. Al ocultar el navegador se cancelan sus solicitudes. Las texturas fuera de esa zona y las de pestañas de imagen cerradas se liberan explícitamente.

Las filas conservan sus referencias hasta que GTK termina de usarlas. Al destruirlas se desconectan sus gestos y avisos de posición, incluso cuando GTK ya separó su contenido. Esto evita que manejadores de clic mantengan filas antiguas completas en memoria. Los pulsos de diagnóstico incluyen filas activas, columnas, miniaturas pendientes/en ejecución y tamaño estimado de la caché.

Pruebas: `python3 tests/thumbnail-window-smoke.py` verifica el límite ante posiciones discontinuas, filas obsoletas y vistas inactivas. `python3 tests/navigation-stress-smoke.py` alterna una carpeta de 1.600 subcarpetas con otra vacía, fuerza recolección para medir recursos vivos y comprueba la desconexión de gestos, el cierre de filas y el crecimiento de memoria después del calentamiento. No usa archivos personales.


## Miniaturas automáticas de carpetas

Las carpetas que contienen imágenes muestran automáticamente una vista previa en **Miniaturas** y **Lista**. En la grilla llevan un pequeño ícono de carpeta para distinguirlas de una imagen individual. Las portadas elegidas manualmente tienen prioridad; al quitar una portada se vuelve a la selección automática.

Se utiliza una imagen legible del nivel inmediato, sin recorrer subcarpetas. Las carpetas vacías, con sólo videos o sin una imagen legible mantienen el ícono habitual. La selección depende del orden de lectura del directorio; no cambia el orden de sus archivos.

La lectura y decodificación se ejecutan fuera de la interfaz y sólo para las celdas visibles y los seis elementos vecinos de cada extremo. Comparten el máximo de dos trabajos de fondo de las miniaturas; se cancelan al salir del foco y tienen un tiempo máximo de ocho segundos. Se prueban como máximo ocho candidatos dañados/no compatibles por carpeta. La caché comparte el presupuesto de 128 MiB/200 entradas; también guarda los resultados sin imagen durante un minuto para evitar consultas repetidas. **Actualizar** descarta las vistas previas de carpeta guardadas para volver a buscar su contenido. No escribe imágenes ni archivos de caché dentro de las carpetas visitadas.

Pruebas: `python3 tests/folder-thumbnails-smoke.py` verifica generación, carpetas sin imágenes, ausencia de recorrido recursivo, candidatos dañados, caché, caducidad y cancelación. `python3 tests/folder-preview-desktop-smoke.py` verifica ambas vistas, prioridad de portadas, indicación visual de carpeta, límite fuera de pantalla, actualización y cambio de directorio.


## Prueba previa 0.1.0-18: libvips (histórico)

La versión 0.1.0-18 introdujo **libvips para miniaturas de imágenes y carpetas**, con los mismos límites de visibilidad, concurrencia, memoria y cancelación. El visor de tamaño completo y los videos conservan sus generadores anteriores. Los fallos de lectura de libvips vuelven automáticamente al método clásico y quedan registrados. El motor efectivo aparece en Diagnóstico.

No hay caché persistente. Las miniaturas de fotos y carpetas del navegador se transfieren por tuberías en memoria; no crean una carpeta de imágenes generadas, ni en los directorios visitados ni en la caché del usuario. Los temporales del visor de alta resolución y de video conservan su funcionamiento previo y se eliminan al terminar.

**Volver al generador anterior:** Opciones → Navegador → Generador de miniaturas → **Clásico**. La elección se aplica de inmediato y se guarda. Se puede volver a elegir **libvips** en el mismo lugar. En el respaldo local de desarrollo, la copia completa original está en `artifacts/stable-0.1.0-17`, con manifiesto SHA-256 y su paquete Debian original. `tools/restore-stable.sh` verifica esa copia y reinstala la versión anterior; acepta `--check` para verificarla sin instalar y respeta `ACDC_INSTALL_PREFIX` para ensayar la restauración.

La instalación local de prueba usaba una copia de libvips 8.16.1 y cinco dependencias descargadas de los repositorios oficiales de Debian. La publicación en GitHub usa los paquetes del sistema. Sus versiones y hashes están en `runtime/libvips/packages.json`, y los paquetes originales conservan documentación y licencias. El paquete Debian de prueba depende de `libvips-tools` del sistema y no incluye bibliotecas de una arquitectura concreta. Si no hay libvips, el generador clásico funciona como alternativa.

La mejora no es uniforme: el banco sintético de ocho fotos de 12 MP por formato encontró PNG algo más rápido y WebP ligeramente más rápido, pero JPEG algo más lento frente al clásico con la misma transferencia en memoria. No se promete una mejora general ni se extrapola a todas las carpetas. Las mediciones originales se guardaron localmente en `artifacts/libvips-benchmark.json`; `python3 tests/thumbnail-benchmark.py` permite repetirlas.

`python3 tests/vips-regression.py` comprueba orientación EXIF, transparencia, proporciones, nombres especiales, ausencia de archivos de miniaturas, alternativa clásica y cancelación. La prueba de escritorio de carpetas comprueba libvips real y el cambio de motor. La restauración completa se probó con una instalación temporal antes de entregar.


## Versión final 0.1.0-19: libvips y grilla compacta

libvips pasa a ser el generador predeterminado de esta entrega, sin la etiqueta de prueba. El generador Clásico sigue disponible en Opciones → Navegador. La caché permanece sólo en memoria y se conservan los límites de foco, concurrencia y RAM.

La grilla reduce los márgenes propios y los que agrega GTK, dejando unos ocho píxeles horizontales entre las áreas de miniatura en la prueba de referencia. También compacta el nombre de archivo. Las vistas previas aprovechan el ancho disponible de cada columna con un área cuadrada, sin recortar ni deformar las imágenes. El deslizador mantiene su valor guardado como tamaño mínimo; la medida final se ajusta a la ventana y a la cantidad de columnas. La resolución solicitada se adapta al área y tiene un máximo de 864 px, dentro del presupuesto existente. Los cambios de ancho actualizan las celdas vinculadas sin reconstruir todo el listado.

El espacio de desarrollo conserva dos copias locales completas con manifiestos SHA-256: `artifacts/stable-0.1.0-17` (antes de libvips) y `artifacts/stable-0.1.0-18` (libvips funcionando, antes de la grilla compacta, con su runtime local). `tools/restore-stable.sh --version 17` o `--version 18` reinstala la copia elegida sin reemplazar preferencias personales. Agregar `--check` sólo verifica su integridad. La omisión de `--version` conserva la elección anterior, 17.

`python3 tests/grid-layout-smoke.py` verifica espacios, áreas cuadradas, ausencia de recortes y resolución acotada con tres tamaños de miniatura y dos anchos de ventana; guarda una captura y mediciones en `artifacts/grid-layout-after.*`. La referencia previa se conserva en `artifacts/grid-layout-before.*`.


## Tamaño total de archivos en el navegador

Junto a la cantidad de elementos se muestra el tamaño combinado de los archivos visibles, por ejemplo **623 elementos · 2,4 GB**. La suma se actualiza al filtrar fotos/videos, buscar, navegar o actualizar la carpeta, tanto en miniaturas como en lista. Las búsquedas en subcarpetas suman sus archivos encontrados. Los íconos de carpeta no agregan el tamaño de su contenido, y cambiar la selección conserva el total de la vista.

Se utilizan exclusivamente los tamaños recibidos con el listado existente. Las nuevas entradas se agregan al acumulador por lote y los filtros lo recalculan desde la información en memoria. Seleccionar elementos no recorre archivos ni vuelve a calcular la suma. El texto completo está disponible como ayuda al pasar el puntero.

`python3 tests/browser-total-size-smoke.py` verifica tamaños reales de archivos temporales, exclusión de carpetas/archivos no mostrados, filtros, selección, lista, carpeta vacía, retorno desde caché y búsqueda recursiva.


## Orden e importación de favoritos

En Favoritos, el botón de orden alfabético organiza la lista de A a Z. El menú contextual también permite ordenarla de Z a A. Los botones de subir y bajar siguen disponibles para ordenar manualmente.

Al importar `bookmark.ini` de XnView MP se conservan los favoritos existentes, incluidos sus nombres personalizados. Los nuevos se intercalan por nombre y se omiten carpetas repetidas, incluso si sus rutas sólo difieren por barras finales o componentes `.` y `..`. Se informa cuántos se agregaron y cuántos se omitieron. La comparación es por ruta, sin resolver enlaces simbólicos; un formato inválido no modifica la lista.


El clic de la rueda sobre una foto o video alterna la pantalla completa y regresa a la ventana anterior. Al abrir una miniatura con ese mismo clic, el archivo se abre en pantalla completa.
