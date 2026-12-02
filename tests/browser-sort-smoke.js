import {compareBrowserPaths} from '../browser-sort.js';

const paths = ['/test/foto 10.jpg', '/test/Carpeta', '/test/foto 2.png', '/test/video.mp4'];
const metadata = new Map([
    ['/test/foto 10.jpg', {size: 100, modified: 20}],
    ['/test/foto 2.png', {size: 200, modified: 30}],
    ['/test/video.mp4', {size: 300, modified: 10}],
    ['/test/Carpeta', {size: 0, modified: 40}],
]);
const kindOf = path => path.endsWith('Carpeta') ? 'folder' : path.endsWith('.mp4') ? 'video' : 'image';
const sorted = (by, descending = false, foldersFirst = true) => [...paths].sort((left, right) =>
    compareBrowserPaths(left, right, {by, descending, foldersFirst, metadata, kindOf}));
const names = values => values.map(path => path.split('/').pop()).join(',');

if (names(sorted('name')) !== 'Carpeta,foto 2.png,foto 10.jpg,video.mp4')
    throw new Error('Orden natural por nombre incorrecto');
if (names(sorted('size', true)) !== 'Carpeta,video.mp4,foto 2.png,foto 10.jpg')
    throw new Error('Orden descendente por tamaño incorrecto');
if (names(sorted('modified', true, false)) !== 'Carpeta,foto 2.png,foto 10.jpg,video.mp4')
    throw new Error('Orden por fecha incorrecto');
if (names(sorted('extension')) !== 'Carpeta,foto 10.jpg,video.mp4,foto 2.png')
    throw new Error('Orden por extensión incorrecto');
print('browser sort smoke OK');
