# Arquitectura y decisiones — 21 septiembre 2026

## Elección tecnológica

| Opción | Ventaja para ACDC | Coste actual |
| --- | --- | --- |
| Vala + GTK 4 | Binario nativo, integración directa con GLib/GIO y tipado estático | En este entorno no hay `valac`, Meson ni cabeceras GTK; impediría entregar y verificar ahora un ejecutable |
| Rust + GTK 4 | Seguridad de memoria y buen soporte para procesos y tareas | Cadena de compilación y bindings más extensos; aumenta la complejidad del primer núcleo |
| C/C++ + GTK 4 | Control fino y dependencia mínima en tiempo de ejecución | Más superficie de mantenimiento y errores de memoria para una UI pequeña |
| GJS + GTK 4 | GTK nativo y GIO disponibles en Debian 13; permite probar el núcleo aquí sin compilación | Tipado dinámico y mayor coste por objeto; debe quedar fuera del hilo principal cualquier decodificación o trabajo pesado |

**Decisión inicial: GJS + GTK 4**, sin interfaz web ni skin. El rendimiento crítico reside en GTK y GdkPixbuf, no en bucles JavaScript. La arquitectura por procesos permite sustituir el decodificador de miniaturas o incorporar un servicio de video sin rehacer el navegador. Una migración de lenguaje sólo se justificará con mediciones o problemas concretos de mantenimiento.

GTK recomienda vistas de lista virtualizadas para grandes modelos; `Gtk.GridView` y `Gtk.ListView` crean widgets para los elementos visibles. La exploración de directorios se hace por lotes asíncronos mediante GIO. Referencias: [vistas GTK](https://docs.gtk.org/gtk4/section-list-widget.html), [GJS y la plataforma GNOME](https://gjs.guide/guides/gjs/intro.html), [subprocesos GIO](https://docs.gtk.org/gio/class.Subprocess.html).

## Límites de componentes

```text
main.js (GTK: árbol, cuadrícula, visor, pestañas)
  ├─ state.js → configuración XDG en JSON
  ├─ logger.js → logs XDG rotativos y acotados
  ├─ favorites.js → importación explícita del formato observado de XnView
  ├─ image-info-worker.js → consulta aislada de dimensiones/orientación durante búsquedas
  └─ thumbs.js → hasta cuatro trabajos, dos de ellos reservados al visor, caché RAM
       └─ thumb-worker.js (proceso separado por archivo; tiempo máximo 8 s)
```

El navegador conserva su widget al mostrar el visor. La pestaña del visor se reutiliza para imágenes sucesivas. `Gtk.GridView` solicita miniaturas de las celdas visibles. El visor pide una sola decodificación a 1600 px por imagen, reutiliza la textura en RAM cuando existe y adelanta las imágenes vecinas. Cancela decodificaciones obsoletas al cambiar de foto. Las miniaturas de fondo usan como máximo dos trabajos para dejar capacidad al visor; los videos usan como máximo uno. Los archivos que fallan se registran y los demás trabajos continúan.

La presentación usa la pestaña del visor y espera a que termine la carga de cada imagen antes de iniciar su intervalo. Al terminar restaura las barras, pestañas y estado previo de pantalla completa. Sus opciones breves se guardan en la configuración XDG.

El proceso principal enumera el filesystem sin base de datos. La importación de favoritos se probó contra una instalación real de XnView MP en esta máquina: `~/.config/xnviewmp/bookmark.ini` contenía 1.866 líneas con el patrón `"nombre"*"/ruta/absoluta"`, una entrada por línea. Se conserva nombre y orden; el archivo observado no aporta grupos. El parser rechaza un formato distinto y no modifica el archivo original. `xnview.ini` incluía `favorites=@Invalid()`, por lo que no se usó como fuente. No se examinaron ni copiaron las bases de datos de XnView.

## Contrato para próximas etapas

**Video.** Cada pestaña activa inicia `mpv` en un proceso hijo controlado por un auxiliar Python. El auxiliar crea una ventana X11 hija para incrustar la imagen, mantiene un socket IPC privado y entrega estado y eventos de mouse a GJS. Al cambiar de pestaña, ACDC guarda la posición y cierra el proceso anterior. Se fuerza decodificación por CPU y salida X11 por software en este equipo para evitar la ruta gráfica que produjo bloqueos; en Wayland se usa una ventana externa. Un fallo de mpv afecta sólo la pestaña de video. [El manual de mpv documenta `--wid`, IPC y `--hwdec`](https://mpv.io/manual/stable/).

**Miniaturas de video.** Extender la interfaz de `thumbs.js` con un worker FFmpeg, selección de frame no inicial, tiempo máximo y mismas políticas de cola/RAM. **Búsqueda avanzada.** Servicio cancelable que emita resultados por lotes, sin catálogo obligatorio; la lectura de dimensiones y orientación se hace en un worker por lotes. **Operaciones de archivos.** Módulo separado con confirmación de borrado y señales de progreso. **Portadas y slideshow.** Persistencia pequeña y regenerable, sin escribir en las carpetas visitadas por defecto.

### Listados y reapertura de carpetas

`openFolder` enumera de forma asíncrona con `standard::fast-content-type`, publica el primer lote y agrupa los siguientes cada 120 ms como máximo de frecuencia. Cada apertura tiene su cancelable y número de serie; los callbacks viejos no pueden modificar el directorio actual. Se consulta el criterio de búsqueda una vez por actualización y se usa el bitset de selección para contar o recuperar elementos seleccionados. La vista oculta no mantiene un modelo, de modo que GTK no construye ni actualiza sus filas.

La caché de sesión almacena exclusivamente listados completos, con límites de seis directorios, 20.000 entradas por directorio y 50.000 en total. Una reapertura usa el listado como vista previa y enumera de nuevo, acumulando una instantánea separada. Sólo se reemplaza el modelo si hay cambios de rutas, tipos, tamaños o fechas, sin vaciar la vista durante la comprobación. Los resultados de exploraciones canceladas nunca se guardan. El botón Actualizar evita la vista previa al abrir la carpeta actual.

### Supervisor y registros de diagnóstico

`run.sh` ejecuta `diagnostic_runner.py`, que inicia GJS como hijo, captura su stderr y conserva metadatos de salida independientes de la interfaz. El identificador/directorio de sesión se pasa por el entorno a `Logger` y al ayudante de mpv. La interfaz registra acciones y pulsos; cada ayudante escribe además su propio registro acotado para no depender del hilo GTK. Los eventos IPC de mpv aportan códecs, versiones y avisos. `Logger.watchProcess` drena stderr y registra salida/señal de workers y reproductores externos, distinguiendo cancelaciones esperadas.

Los registros continúan mediante rotación y nunca dejan de recibir datos al llenar un archivo. La conservación de sesiones normales y de incidentes tiene presupuestos separados. La limpieza usa un bloqueo de mantenimiento y verifica arranque/PID/tiempo de creación del supervisor para detectar sesiones abandonadas sin confundir procesos vivos o PID reutilizados. Se marca un incidente sin asignar una causa no comprobada. Los fallos de escritura del diagnóstico no deben detener el proceso supervisado ni el reproductor.


### Ciclo de vida de filas y miniaturas

Cada fábrica persistente mantiene las referencias de sus `Gtk.ListItem` y del contenido creado durante `setup`. La referencia al contenido es necesaria porque GTK puede separar el hijo antes de emitir `teardown`. En esa señal se desconectan todos los gestos y `notify::position`, se suelta el contenido y se retira el elemento del registro. Así se evita tanto la retención mediante cierres de señales como la ejecución de callbacks GTK durante el barrido de GJS.

`max_columns` se recalcula sólo cuando cambia el espacio disponible o el tamaño de miniaturas, con comparación antes de modificarlo. Las solicitudes de miniaturas parten del conjunto exacto de posiciones visibles (validado contra las rutas del modelo actual), nunca del intervalo completo entre posiciones extremas. Se suman seis vecinos en cada extremo y se liberan texturas de celdas fuera de esa zona. La caché de miniaturas sigue teniendo su presupuesto independiente.

El supervisor toma tiempo de CPU de `/proc/<pid>/stat` cada 30 segundos y lo convierte en porcentaje mediante diferencias de tiempo; no requiere que responda el hilo GTK. La interfaz agrega contadores de filas y miniaturas a su pulso de 15 segundos para correlacionar consumo, trabajo pendiente y demoras.


### Portadas automáticas de carpetas

`browserThumbnailSource` conserva la portada manual existente; en su ausencia solicita `kind=folder` a `ThumbnailService`. El mismo worker aislado de imágenes enumera únicamente archivos regulares del directorio inmediato hasta obtener una imagen legible; no carga listados completos ni recorre hijos. Usa los mismos límites de concurrencia, tiempo, cancelación y caché que las miniaturas de archivos. Un resultado normal sin imagen termina con código cero y sin archivo de salida, se cachea brevemente y no se registra como error. Actualizar invalida las entradas `folder` tras cancelar solicitudes antiguas. La insignia de carpeta de la grilla es un `Gtk.Overlay` sin controladores propios; se retira del registro de íconos al desvincular la celda.


### Variante experimental con libvips

Las miniaturas simples del navegador (imagen/carpeta, menos de 1000 px, sin transformaciones del visor) usan salida PNG por stdout, limitada a 8 MiB por trabajo. Se decodifican con `Gdk.Texture.new_from_bytes`. Tanto libvips como la alternativa clásica comparten ese transporte; la carpeta temporal sólo se crea al necesitar el flujo previo de video/visor. La caché continúa exclusivamente en RAM.

Libvips se invoca con `thumbnail`, reducción sin ampliación y orientación EXIF automática. Se limita a un hilo por proceso, con dos procesos de fondo como máximo. Para carpetas, `vips-folder-worker.py` selecciona un archivo inmediato y usa `exec`, conservando el mismo PID; cancelar o agotar el tiempo no deja un nieto separado. Un fallo vuelve al worker clásico, que conserva la búsqueda entre candidatos dañados.

El descubrimiento del ejecutable admite instalación del sistema o el runtime privado de la aplicación. `LD_LIBRARY_PATH` se ajusta sólo para el subproceso que necesita el runtime; no se modifica el entorno de GTK ni el sistema. El backend se configura en `thumbnailBackend`, con selector de prueba/clásico, invalidación de solicitudes del navegador y caché al cambiar, y registro de motor efectivo. La copia original completa permite restaurar incluso la implementación previa del transporte.


### Grilla compacta de la versión 19

Se anulan margen y padding nativos de `gridview > child`, se reduce cada celda a margen de dos píxeles/padding de dos y se elimina el margen CSS del contenedor y el rótulo. `updateGridColumnLimit` conserva el límite de columnas para virtualización y calcula la altura de vista previa a partir del ancho disponible. El ancho mínimo sigue siendo el valor configurado; al distribuir el espacio GTK entrega celdas cuadradas con una separación horizontal de ocho píxeles en la prueba de referencia.

Sólo cuando cambia la medida se actualiza el tamaño de las filas vinculadas y se agenda la actualización de miniaturas. `browserThumbnailPixels` solicita el doble de la medida de dibujo con techo de 864 px, de modo que el aumento visual no habilita decodificaciones del visor completo ni cambia los presupuestos de la caché o la cantidad de workers.

### Ordenación y navegación desde 0.1.0-37

En el navegador normal, `visible` contiene las rutas ordenadas que se envían a GTK. El modelo `Gtk.SortListModel` deja pasar ese orden. Los resultados progresivos de búsquedas recursivas o por dimensiones activan el comparador de GTK para insertar lotes pequeños sin reemplazar filas existentes. En ese caso, el modelo determina el orden de selección y reproducción. Las dos modalidades usan `compareBrowserPaths`.

Las secuencias de reproducción de 512 elementos o más comparten un índice por arreglo. Cada cambio de orden o filtro produce una secuencia nueva. Una referencia débil permite liberar el índice junto con su secuencia.

El cambio de tamaño de miniatura actualiza las celdas vinculadas y conserva la selección. El navegador cancela en conjunto las solicitudes que salieron de la pantalla y mantiene las que todavía necesita otro consumidor. Al volver a una carpeta en memoria se cotejan el tipo, el tamaño y la fecha de modificación con precisión de microsegundos cuando el disco la informa.
