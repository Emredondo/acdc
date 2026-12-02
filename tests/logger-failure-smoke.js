import {Logger} from '../logger.js';

const logger = new Logger();
logger.write('INFO', 'Registro disponible en memoria');
if (!logger.tail().includes('Registro disponible en memoria'))
    throw new Error('El registro en memoria falló cuando el disco no estaba disponible');
print('logger failure smoke OK');
