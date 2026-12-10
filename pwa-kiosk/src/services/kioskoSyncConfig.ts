import { CAJA_ID } from './consecutivo'

/**
 * Direccionamiento de red para la comunicación DIRECTA entre los dos
 * kioskos físicos (requerimientos "Sincronización de mesas" / "Disponibilidad
 * de productos" / "Actualización de precios" / "Resincronización
 * automática"): cada kiosko le habla DIRECTAMENTE a la IP de la máquina del
 * otro, puerto 3005 — un servidor dedicado para esto (ver
 * `print-bridge/src/kioskoSync/server.ts`), DISTINTO del print-bridge normal
 * de puerto 4000 (impresión/facturación, ver `services/facturacion.ts`).
 *
 * Ver `services/kioskoTransport.ts` para el `fetch` real que usa estos
 * valores.
 */

/**
 * IP de cada kiosko conocido, por `CAJA_ID` — HARDCODEADAS a propósito (antes
 * configurables por `.env`, ver historial de `VITE_IP_KIOSKO_K001`/`_K002` en
 * `.env.example`/`vite-env.d.ts`): con el `CAJA_ID` ahora elegido A MANO desde
 * el panel de administración (ver `PanelKiosko` en
 * `components/screens/AdminScreen.tsx`), la única configuración que el
 * operador debe hacer correctamente es ESA elección — no hace falta además
 * mantener sincronizadas estas IPs entre el `.env` y la realidad física. Si
 * algún día cambian las IPs reales de las máquinas, se edita directamente
 * acá (y se reconstruye el build).
 */
const IP_KIOSKOS: Record<string, string> = {
  K001: '10.0.5.250',
  K002: '10.0.5.251',
  K003: '10.0.5.97',
  K004: '10.0.5.94',
}

/**
 * Pareja de cada kiosko: con quién comparte el CATÁLOGO (precios/agotados,
 * donde sólo el Master de la pareja emite cambios — ver `esKioskoMaster` en
 * `services/catalogOverrides.ts`) y la resincronización completa
 * (`syncConfig`). Las MESAS ocupadas, en cambio, se sincronizan entre TODOS
 * los kioskos (ver `ipsOtrosKioskos`).
 */
const PAREJA_KIOSKO: Record<string, string> = {
  K001: 'K002',
  K002: 'K001',
  K003: 'K004',
  K004: 'K003',
}

/** Puerto donde escucha el servidor de sincronización entre kioskos, en TODAS las máquinas. */
export const KIOSKO_SYNC_PORT = 3005

/**
 * IP de la PAREJA de este kiosko (ver `PAREJA_KIOSKO`): K001↔K002 y
 * K003↔K004. Es el destino del catálogo, de la resincronización y del
 * chequeo de salud que alimenta el indicador "Sincronizado/No Sync" del
 * Admin. Devuelve `''` si `CAJA_ID` no está en la tabla.
 */
export function ipOtroKiosko(): string {
  const pareja = PAREJA_KIOSKO[CAJA_ID]
  return pareja ? (IP_KIOSKOS[pareja] ?? '') : ''
}

/** `CAJA_ID` de la pareja de este kiosko (o `''` si no está en la tabla). */
export function cajaPareja(): string {
  return PAREJA_KIOSKO[CAJA_ID] ?? ''
}

/**
 * IPs de TODOS los demás kioskos (no sólo la pareja): destino de la
 * sincronización de mesas ocupadas, que debe llegar a los 4 kioskos.
 */
export function ipsOtrosKioskos(): string[] {
  return Object.entries(IP_KIOSKOS)
    .filter(([caja]) => caja !== CAJA_ID)
    .map(([, ip]) => ip)
}

/**
 * IP de la máquina de ESTE kiosko (hardcodeada, ver `IP_KIOSKOS` arriba),
 * según `CAJA_ID`. Además de usarse para que el OTRO kiosko nos encuentre
 * (ver `ipOtroKiosko`), este mismo valor es el punto de salida correcto para
 * cualquier servicio que corra LOCAL a cada máquina física (ej. Transaction
 * Manager del datáfono BAC, ver `DATAFONO_CONFIG.endpoint` en
 * `services/datafono.ts`): K001 y K002 tienen cada uno su propio pinpad
 * conectado a su propia máquina, así que NO comparten el mismo Transaction
 * Manager — usar la IP fija de `RED_CONFIG.ipGateway` para esto sería
 * incorrecto en K002 (apuntaría al Transaction Manager de K001). Devuelve
 * `''` si `CAJA_ID` no está en la tabla (kiosko desconocido).
 */
export function ipPropiaKiosko(): string {
  return IP_KIOSKOS[CAJA_ID] ?? ''
}
