/**
 * Lista de razas de ganado usadas como nombre/ID de mesa cuando el cliente
 * activa el flujo de "mesa compartida" (varias órdenes pagadas por
 * separado bajo un mismo identificador). Se muestran siempre en español,
 * son nombres propios/técnicos y no requieren traducción.
 *
 * Se exportan ordenadas alfabéticamente (A→Z) para el selector de
 * `MesaSetupScreen`; así basta agregar una raza en cualquier posición del
 * arreglo y el listado seguirá ordenado.
 */
export const RAZAS_GANADO: string[] = [
  'Angus',
  'Hereford',
  'Brahman',
  'Charolais',
  'Limousin',
  'Simmental',
  'Holstein',
  'Jersey',
  'Pardo Suizo',
  'Gyr',
  'Nelore',
  'Beefmaster',
  'Santa Gertrudis',
  'Brangus',
  'Braford',
  'Shorthorn',
  'Belgian Blue',
  'Chianina',
  'Romagnola',
  'Wagyu',
].sort((a, b) => a.localeCompare(b, 'es'))
