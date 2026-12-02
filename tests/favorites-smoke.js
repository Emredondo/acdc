import {parseXnViewBookmarks, sortFavorites, mergeFavorites} from '../favorites.js';

const entries = parseXnViewBookmarks('"Uno"*"/tmp/uno"\n"Otro nombre"*"/media/disco/otro"\n');
if (entries.length !== 2 || entries[1].name !== 'Otro nombre') throw new Error('Importación inválida');
let failed = false;
try { parseXnViewBookmarks('formato desconocido'); } catch (_) { failed = true; }
if (!failed) throw new Error('Se aceptó un formato desconocido');
const existing = [{name: 'Zulu', path: '/tmp/z'}, {name: 'Árbol propio', path: '/tmp/arbol'}];
const incoming = parseXnViewBookmarks('"Nombre importado"*"/tmp/arbol/"\n"Beta"*"/tmp/b"\n"Duplicado"*"/tmp/./b"\n');
const merged = mergeFavorites(existing, incoming);
if (merged.added !== 1 || merged.skipped !== 2 || merged.entries.map(f => f.name).join(',') !== 'Árbol propio,Beta,Zulu')
    throw Error('La importación no conservó, intercaló y omitió duplicados');
if (existing.length !== 2 || sortFavorites(merged.entries, true).map(f => f.name).join(',') !== 'Zulu,Beta,Árbol propio')
    throw Error('El orden descendente modificó la lista original o es incorrecto');
print('favorites smoke OK');
