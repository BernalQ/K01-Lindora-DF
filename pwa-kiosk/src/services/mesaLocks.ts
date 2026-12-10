import { CAJA_ID } from './consecutivo'
import type { MensajeMesaSync } from './mesaSync'
import { registrarEventoSync } from './kioskoSyncLogs'
import { enviarATodosLosKioskos } from './kioskoTransport'

/**
 * Bloqueo temporal de identificadores de mesa (razas de ganado), SINCRONIZADO
 * entre los kioskos físicos del negocio (ver requerimiento "Sincronización de
 * mesas" / "Liberación automática de mesas").
 *
 * Cuando un identificador se elige para una orden nueva (`MesaSetupScreen` →
 * `mesaStore.iniciar` → `bloquearMesa`), queda bloqueado por 30 minutos para
 * evitar que dos mesas distintas usen el mismo identificador al mismo
 * tiempo. Pasado ese lapso, el identificador vuelve a estar disponible
 * automáticamente, tanto en este kiosko como en el otro (ver
 * `iniciarRevisionAutomatica`).
 *
 * Se persiste en `localStorage` (en vez de IndexedDB, usado en
 * `offlineQueue.ts` para la cola de ventas) porque sólo se necesita un mapa
 * simple `{ mesaId: RegistroBloqueo }` con lectura/escritura síncrona, sin
 * necesidad de consultas complejas.
 *
 * Sincronización ENTRE PESTAÑAS/VENTANAS del MISMO dispositivo:
 * `BroadcastChannel` + evento nativo `storage` (ver
 * `suscribirCambiosMesaLocks` abajo) notifican casi al instante.
 *
 * Sincronización ENTRE KIOSKOS FÍSICOS DISTINTOS (hallazgo de auditoría ya
 * resuelto en este cambio): antes esto NO se resolvía — cada kiosko tiene su
 * propio `localStorage`, aislado del resto, así que bloquear una mesa en uno
 * no se reflejaba en el otro. Ahora `bloquearMesa`/`liberarMesa` (y el
 * vencimiento automático de 30 minutos) además EMITEN un mensaje JSON
 * (`lockTable`/`unlockTable`, ver `services/mesaSync.ts`) hacia el otro
 * kiosko, vía `enviarMensajeMesaSync` más abajo — transporte real por HTTP
 * directo a la IP del otro kiosko, puerto 3005 (ver
 * `services/kioskoTransport.ts`). Toda la lógica de aplicación del lado
 * receptor (`aplicarLockRemoto`/`aplicarUnlockRemoto`) se conecta a ese
 * transporte vía `services/kioskoSyncPolling.ts`.
 */

const STORAGE_KEY = 'kiosko:mesaLocks'
const DURACION_BLOQUEO_MS = 30 * 60 * 1000 // 30 minutos
/** Nombre del canal usado para notificar cambios entre pestañas/ventanas del mismo dispositivo. */
const CANAL_NOMBRE = 'kiosko:mesaLocks:canal'
/** Cada cuánto se revisan los bloqueos vencidos para liberarlos y sincronizar la liberación con el otro kiosko (ver `iniciarRevisionAutomatica`). */
const INTERVALO_REVISION_VENCIMIENTO_MS = 30_000

/**
 * Registro de bloqueo de una mesa.
 *
 * `bloqueadoEn` es el momento (epoch ms) en que ESTE kiosko registró el
 * bloqueo — ya sea por haberlo originado localmente (`bloquearMesa`) o por
 * haber recibido un `lockTable` del otro kiosko (`aplicarLockRemoto`). Cada
 * kiosko calcula su propio vencimiento (`bloqueadoEn + 30 min`) a partir de
 * ESTE timestamp local (requerimiento: "cada kiosko debe ser capaz de
 * calcular localmente cuándo liberar la mesa usando el timestamp del
 * bloqueo") — ningún timestamp se transmite por red; el mensaje
 * `lockTable`/`unlockTable` no lo incluye (ver `services/mesaSync.ts`), así
 * que cada kiosko agenda su propio vencimiento al bloquear o al recibir el
 * aviso de bloqueo, sin depender de que los relojes de ambos dispositivos
 * estén perfectamente sincronizados.
 */
interface RegistroBloqueo {
  bloqueadoEn: number
  /** Consecutivo de la orden que ocupa esta mesa (ver `services/consecutivo.ts`), si ya se conoce al bloquear. */
  orderId?: string
  /** Caja/kiosko que originó el bloqueo (`CAJA_ID` propio, o el recibido en el mensaje `lockTable`/`unlockTable`). */
  source: string
}

type MapaBloqueos = Record<string, RegistroBloqueo>

/**
 * `BroadcastChannel` no está disponible en todos los entornos (ej. algunos
 * WebViews antiguos); se crea de forma perezosa y se tolera su ausencia —
 * en ese caso la sincronización entre pestañas queda sólo a cargo del
 * evento `storage` (ver `suscribirCambiosMesaLocks`), que sí es más
 * ampliamente soportado.
 */
function crearCanal(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CANAL_NOMBRE) : null
  } catch {
    return null
  }
}

const canal = crearCanal()

/**
 * Suscriptores de ESTA misma pestaña (ver `suscribirCambiosMesaLocks`).
 * `BroadcastChannel` nunca entrega un mensaje a la misma instancia que lo
 * emitió, y el evento `storage` tampoco se dispara en la pestaña que escribió
 * — así que sin esta lista un bloqueo que llega del OTRO kiosko no
 * refrescaba la pantalla de selección de mesa abierta hasta su próximo
 * polling (hasta 15 s con la mesa ya ocupada viéndose "disponible").
 */
const suscriptoresLocales = new Set<() => void>()

/** Notifica a esta pestaña y a otras pestañas/ventanas de este mismo dispositivo que el mapa de bloqueos cambió. */
function notificarCambio(): void {
  suscriptoresLocales.forEach((cb) => {
    try {
      cb()
    } catch (err) {
      console.warn('[mesaLocks] Error en suscriptor de cambios de mesas:', err)
    }
  })
  try {
    canal?.postMessage({ tipo: 'cambio' })
  } catch {
    // Canal cerrado o no disponible: no es crítico, el evento `storage`
    // sigue funcionando como respaldo para otras pestañas.
  }
}

function leerBloqueos(): MapaBloqueos {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as MapaBloqueos
  } catch {
    return {}
  }
}

function guardarBloqueos(bloqueos: MapaBloqueos): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bloqueos))
  } catch {
    // localStorage no disponible (modo privado, cuota llena, etc.): se
    // ignora, el bloqueo simplemente no persiste en ese caso.
  }
}

/**
 * Quita del mapa las entradas ya vencidas (según el timestamp LOCAL de cada
 * una, ver `RegistroBloqueo.bloqueadoEn`) y persiste el resultado limpio.
 * Cuando `emitirAuto` es `true` (sólo lo pasa `iniciarRevisionAutomatica`),
 * además emite un `unlockTable` con `source: "AUTO_TIMEOUT"` por cada mesa
 * recién vencida, para sincronizar la liberación con el otro kiosko
 * (requerimiento: "la liberación debe sincronizarse entre ambos kioskos").
 * Las lecturas perezosas normales (`mesasBloqueadas`, usada por
 * `MesaSetupScreen`) pasan `emitirAuto: false` — limpian el mapa igual, pero
 * no les corresponde a ellas decidir cuándo avisarle al otro kiosko.
 */
function limpiarVencidos(bloqueos: MapaBloqueos, opts: { emitirAuto: boolean }): MapaBloqueos {
  const ahora = Date.now()
  const limpio: MapaBloqueos = {}
  const vencidas: { mesaId: string; orderId?: string }[] = []
  for (const [mesaId, registro] of Object.entries(bloqueos)) {
    if (registro.bloqueadoEn + DURACION_BLOQUEO_MS > ahora) {
      limpio[mesaId] = registro
    } else {
      vencidas.push({ mesaId, orderId: registro.orderId })
    }
  }
  if (vencidas.length > 0) {
    guardarBloqueos(limpio)
    notificarCambio()
    if (opts.emitirAuto) {
      for (const { mesaId, orderId } of vencidas) {
        registrarEventoSync('Mesa liberada', { mesaId, orderId, source: 'AUTO_TIMEOUT' })
        // `orderId` evita que este aviso (viejo) borre en el otro kiosko un
        // bloqueo NUEVO de esa misma mesa (otra orden) — ver `aplicarUnlockRemoto`.
        enviarMensajeMesaSync({ action: 'unlockTable', tableId: mesaId, orderId, source: 'AUTO_TIMEOUT' })
      }
    }
  }
  return limpio
}

/**
 * Envía un mensaje de sincronización de mesas al otro kiosko (contrato JSON
 * fijado en `services/mesaSync.ts`), vía `services/kioskoTransport.ts`
 * (`fetch` directo a la IP del otro kiosko, puerto 3005). "Fire and forget":
 * `bloquearMesa`/`liberarMesa` son funciones síncronas y el bloqueo/
 * liberación ya quedó aplicado localmente ANTES de llegar aquí (requerimiento
 * "Modo autónomo": la operación local nunca depende de que el envío al otro
 * kiosko tenga éxito).
 */
function enviarMensajeMesaSync(mensaje: MensajeMesaSync): void {
  // A TODOS los demás kioskos (las mesas ocupadas deben verse en los 4).
  // El snapshot periódico se manda con un solo intento y sin apilarse hacia
  // un kiosko caído; lock/unlock reintentan (3 veces) como siempre.
  const esSnapshot = mensaje.action === 'mesaSnapshot'
  void enviarATodosLosKioskos('mesaSync', mensaje, esSnapshot ? { reintentos: 1, omitirSiEnCurso: true } : {})
}

/**
 * Bloquea un identificador de mesa por 30 minutos a partir de ahora.
 *
 * `orderId` sólo se conoce a partir de la primera orden confirmada bajo esa
 * mesa (ver `PaymentScreen.tsx`, construcción de `nuevaVenta` ->
 * `bloquearMesa(nuevaVenta.mesa, nuevaVenta.id)`): es el único punto donde
 * `tableId` (el identificador de mesa) y `orderId` (el consecutivo de la
 * orden) se conocen juntos, igual que en el ejemplo del requerimiento ("Si
 * K001 ocupa una mesa... Mesa: 15, Orden: 0100000123"). El bloqueo inicial
 * que hace `mesaStore.iniciar()` al elegir el identificador en
 * `MesaSetupScreen` (ANTES de que exista cualquier orden) llama a esta misma
 * función SIN `orderId` — ese bloqueo temprano sigue siendo sólo local
 * (evita que este mismo kiosko ofrezca la misma raza dos veces mientras el
 * cliente arma el carrito) y NO se sincroniza con el otro kiosko todavía, ya
 * que no hay `orderId` real que incluir en el mensaje `lockTable`. En
 * cuanto se confirma la primera orden de esa mesa, este mismo bloqueo se
 * "promueve" a sincronizado: se vuelve a llamar con el `orderId` ya
 * disponible, lo que además reinicia el conteo de 30 minutos (cada orden
 * nueva bajo una mesa compartida extiende su ventana de ocupación).
 */
export function bloquearMesa(mesaId: string, orderId?: string): void {
  if (!mesaId) return
  const bloqueos = limpiarVencidos(leerBloqueos(), { emitirAuto: false })
  bloqueos[mesaId] = { bloqueadoEn: Date.now(), orderId, source: CAJA_ID }
  guardarBloqueos(bloqueos)
  notificarCambio()
  registrarEventoSync('Mesa ocupada', { mesaId, orderId, source: CAJA_ID })
  // Siempre se sincroniza: sin `orderId` es una RESERVA (la mesa se acaba de
  // elegir y aún no hay orden), para que el otro kiosko no la ofrezca durante
  // los minutos que toma armar el pedido y cobrar. Al confirmarse la orden se
  // vuelve a llamar con `orderId` y reemplaza a la reserva en ambos kioskos.
  enviarMensajeMesaSync({ action: 'lockTable', tableId: mesaId, orderId, source: CAJA_ID })
}

/** Conjunto de identificadores de mesa actualmente bloqueados (vigentes, en cualquier kiosko). */
export function mesasBloqueadas(): Set<string> {
  return new Set(Object.keys(limpiarVencidos(leerBloqueos(), { emitirAuto: false })))
}

/**
 * Libera un identificador de mesa de inmediato, sin esperar a que expiren
 * los 30 minutos de bloqueo (ver `bloquearMesa`). Usado cuando se cancela
 * una orden desde `PaymentScreen` ("Cancelar Orden"), para que ese
 * identificador quede disponible enseguida para otra mesa. Sincroniza la
 * liberación con el otro kiosko de inmediato (`unlockTable` con
 * `source: CAJA_ID`, para distinguirla de una liberación por vencimiento —
 * ver `iniciarRevisionAutomatica`, que usa `"AUTO_TIMEOUT"`), para que éste
 * no se quede esperando a que venzan los 30 minutos de su lado.
 */
export function liberarMesa(mesaId: string): void {
  if (!mesaId) return
  const bloqueos = limpiarVencidos(leerBloqueos(), { emitirAuto: false })
  if (!(mesaId in bloqueos)) return
  const orderId = bloqueos[mesaId].orderId
  delete bloqueos[mesaId]
  guardarBloqueos(bloqueos)
  notificarCambio()
  registrarEventoSync('Mesa liberada', { mesaId, orderId, source: CAJA_ID })
  enviarMensajeMesaSync({ action: 'unlockTable', tableId: mesaId, orderId, source: CAJA_ID })
}

/**
 * Aplica un `lockTable` RECIBIDO del otro kiosko (ver
 * `services/mesaSync.ts` -> `recibirMensajeMesaSync`): marca la mesa
 * ocupada localmente, con la misma estructura que `bloquearMesa`, pero SIN
 * reemitir el mensaje de vuelta (evitaría un eco infinito entre kioskos).
 * `bloqueadoEn` se marca con el momento en que ESTE kiosko recibe el
 * mensaje, no con un timestamp transmitido por la red (ver comentario de
 * `RegistroBloqueo.bloqueadoEn`), así que el vencimiento de 30 minutos queda
 * calculado de forma independiente en cada kiosko.
 */
export function aplicarLockRemoto(mesaId: string, orderId: string | undefined, source: string): void {
  if (!mesaId) return
  const bloqueos = limpiarVencidos(leerBloqueos(), { emitirAuto: false })
  bloqueos[mesaId] = { bloqueadoEn: Date.now(), orderId, source }
  guardarBloqueos(bloqueos)
  notificarCambio()
  registrarEventoSync('Mesa ocupada', { mesaId, orderId, source })
}

/**
 * Aplica un `unlockTable` RECIBIDO del otro kiosko (liberación manual o por
 * `"AUTO_TIMEOUT"`, ver `services/mesaSync.ts` -> `recibirMensajeMesaSync`):
 * libera la mesa localmente sin reemitir el mensaje.
 */
export function aplicarUnlockRemoto(mesaId: string, orderId?: string, source?: string): void {
  if (!mesaId) return
  const bloqueos = leerBloqueos()
  if (!(mesaId in bloqueos)) return
  const local = bloqueos[mesaId]
  // Aviso OBSOLETO: el bloqueo local ya es de otra orden (ej. se hizo una
  // orden nueva en esta mesa justo antes de que llegara el vencimiento
  // automático de la anterior). Se ignora para no liberar una mesa ocupada.
  const esDeOtraOrden = orderId !== undefined && local.orderId !== undefined && local.orderId !== orderId
  // Un vencimiento de una simple RESERVA (sin orden) no puede liberar un
  // bloqueo que ya tiene una orden confirmada.
  const vencimientoDeReservaVsOrden = source === 'AUTO_TIMEOUT' && orderId === undefined && local.orderId !== undefined
  if (esDeOtraOrden || vencimientoDeReservaVsOrden) {
    registrarEventoSync('Liberación ignorada', { mesaId, ordenAviso: orderId, ordenLocal: local.orderId, source })
    return
  }
  delete bloqueos[mesaId]
  guardarBloqueos(bloqueos)
  notificarCambio()
  registrarEventoSync('Mesa liberada', { mesaId })
}

/**
 * Revisión periódica de vencimientos: a diferencia de `mesasBloqueadas()`
 * (lectura perezosa, sólo limpia cuando algo la consulta, ej. el polling de
 * `MesaSetupScreen`), este intervalo corre siempre mientras la PWA esté
 * abierta — sin importar qué pantalla esté activa — para que el
 * `unlockTable` con `source: "AUTO_TIMEOUT"` salga hacia el otro kiosko
 * apenas se cumplen los 30 minutos (requerimiento: "la liberación no
 * depende de pago/impresión/envío a Codisa", tampoco depende de qué
 * pantalla esté usando el operador en ese momento). Arranca una sola vez,
 * como efecto de carga de este módulo (ver llamada al final del archivo) —
 * se mantiene vivo durante toda la vida de la pestaña del kiosko, igual
 * que el resto de este almacenamiento en memoria/`localStorage`.
 */
function iniciarRevisionAutomatica(): void {
  setInterval(() => {
    limpiarVencidos(leerBloqueos(), { emitirAuto: true })
  }, INTERVALO_REVISION_VENCIMIENTO_MS)
}

iniciarRevisionAutomatica()

/**
 * Suscribe `callback` a cambios en el mapa de bloqueos originados en OTRA
 * pestaña/ventana de este mismo dispositivo (propia pestaña ya se actualiza
 * de forma síncrona al llamar `bloquearMesa`/`liberarMesa` directamente, no
 * necesita este mecanismo). Usa dos canales en paralelo, por compatibilidad:
 * - `BroadcastChannel`: notificación casi instantánea, pero no disponible en
 *   absolutamente todos los entornos.
 * - Evento nativo `storage`: se dispara en el resto de pestañas cuando
 *   cambia `localStorage[STORAGE_KEY]`; más ampliamente soportado, sirve de
 *   respaldo si `BroadcastChannel` no existe.
 *
 * No reemplaza el polling por intervalo que ya hace `MesaSetupScreen`
 * (sigue siendo necesario para reflejar la expiración por tiempo de los 30
 * minutos, que no dispara ningún evento); esto sólo acelera la reacción a
 * cambios explícitos (bloquear/liberar) mientras tanto.
 *
 * Devuelve una función para des-suscribirse (llamar en el cleanup del
 * `useEffect` del componente).
 */
export function suscribirCambiosMesaLocks(callback: () => void): () => void {
  const manejarMensajeCanal = () => callback()
  const manejarEventoStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) callback()
  }
  suscriptoresLocales.add(callback)

  canal?.addEventListener('message', manejarMensajeCanal)
  window.addEventListener('storage', manejarEventoStorage)

  return () => {
    suscriptoresLocales.delete(callback)
    canal?.removeEventListener('message', manejarMensajeCanal)
    window.removeEventListener('storage', manejarEventoStorage)
  }
}

/**
 * Snapshot de los bloqueos vigentes (requerimiento "Resincronización
 * automática", campo `tables` de la respuesta `syncConfig`, ver
 * `services/kioskoSync.ts` -> `construirRespuestaSyncConfig`). Se omite
 * `bloqueadoEn`: igual que en `aplicarLockRemoto`, el kiosko que RECIBE este
 * snapshot debe marcar su propio momento de recepción como inicio de sus 30
 * minutos locales (ver comentario de `RegistroBloqueo.bloqueadoEn`), no
 * heredar el instante en que el otro kiosko bloqueó la mesa.
 */
export function obtenerSnapshotMesas(): Record<string, { orderId?: string; source: string }> {
  const bloqueos = limpiarVencidos(leerBloqueos(), { emitirAuto: false })
  const snapshot: Record<string, { orderId?: string; source: string }> = {}
  for (const [mesaId, registro] of Object.entries(bloqueos)) {
    // Sólo las mesas que ESTE kiosko originó: con varios kioskos, cada uno es
    // la autoridad de lo suyo (un snapshot que repitiera bloqueos ajenos podría
    // "resucitar" una mesa que su origen ya liberó).
    if (registro.source !== CAJA_ID) continue
    snapshot[mesaId] = { orderId: registro.orderId, source: registro.source }
  }
  return snapshot
}

/**
 * Gracia antes de dar por "borrado" un bloqueo remoto que NO aparece en un
 * snapshot: un bloqueo recién aplicado por un `lockTable` puede no estar
 * todavía en un snapshot que se generó un instante antes en el otro kiosko
 * (ej. llegó con reintento); sin esta gracia se borraría a tiempo de ser
 * re-agregado por el siguiente snapshot, dejando la mesa "libre" unos segundos.
 */
const GRACIA_RECONCILIACION_MS = 20_000

/** Conflictos de mesa ya registrados en la bitácora (ver `reconciliarBloqueosRemotos`). */
const conflictosRegistrados = new Set<string>()

/**
 * Reconcilia los bloqueos que tienen su ORIGEN en el otro kiosko
 * (`source !== CAJA_ID`) con el snapshot que éste reporta (`tables`). Es lo
 * que hace "autosanable" la sincronización de mesas: un `lockTable` o
 * `unlockTable` que se perdió (red caída, reinicio del servicio de sync, cola
 * vaciada sin llegar a la PWA) se corrige solo con el siguiente snapshot,
 * sin depender de que el mensaje original llegue. Se usa tanto con el
 * snapshot periódico (`mesaSnapshot`) como con la respuesta `syncConfig`.
 *
 * - Falta localmente (o la orden difiere): se agrega/actualiza como un
 *   `lockTable` recibido (el conteo de 30 min arranca desde ahora).
 * - Ya existe igual: no se toca (no renueva el vencimiento).
 * - Existe localmente, es de origen remoto y ya no está en el snapshot: se
 *   libera (se perdió el `unlockTable`), salvo que sea muy reciente.
 * - Los bloqueos PROPIOS (`source === CAJA_ID`) nunca se tocan: este kiosko
 *   es la autoridad de lo que él ocupa (por ejemplo, una reserva en curso
 *   que el otro kiosko aún no conoce).
 */
export function reconciliarBloqueosRemotos(
  tables: Record<string, { orderId?: string; source: string }>,
  emisor?: string,
): void {
  const ahora = Date.now()
  const bloqueos = limpiarVencidos(leerBloqueos(), { emitirAuto: false })
  let cambio = false

  for (const [mesaId, remoto] of Object.entries(tables)) {
    if (!mesaId || remoto.source === CAJA_ID) continue // lo propio no se reconcilia
    const local = bloqueos[mesaId]
    if (local && local.source !== CAJA_ID && local.source !== remoto.source) {
      // Otro kiosko distinto ya figura como dueño de esta mesa: se conserva el
      // primero (se deja constancia una sola vez, ver `conflictosRegistrados`).
      const claveOtro = `${mesaId}|${local.source}|${remoto.source}`
      if (!conflictosRegistrados.has(claveOtro)) {
        conflictosRegistrados.add(claveOtro)
        registrarEventoSync('Conflicto de mesa', { mesaId, dueno: local.source, remoto: remoto.source })
      }
      continue
    }
    if (local && local.source === CAJA_ID) {
      // Ambos kioskos reclaman la misma mesa (la eligieron casi a la vez, antes
      // de que llegara la reserva del otro). Este kiosko conserva la suya; se
      // deja constancia una sola vez por conflicto para no llenar la bitácora.
      const claveConflicto = `${mesaId}|${local.orderId ?? ''}|${remoto.orderId ?? ''}`
      if (!conflictosRegistrados.has(claveConflicto)) {
        conflictosRegistrados.add(claveConflicto)
        registrarEventoSync('Conflicto de mesa', { mesaId, ordenLocal: local.orderId, ordenRemota: remoto.orderId, remoto: remoto.source })
      }
      continue
    }
    if (!local || local.orderId !== remoto.orderId) {
      bloqueos[mesaId] = { bloqueadoEn: ahora, orderId: remoto.orderId, source: remoto.source }
      registrarEventoSync('Mesa ocupada', { mesaId, orderId: remoto.orderId, source: remoto.source, via: 'reconciliación' })
      cambio = true
    }
  }

  for (const [mesaId, local] of Object.entries(bloqueos)) {
    // Sólo se liberan los bloqueos que tienen su ORIGEN en el emisor del
    // snapshot (con varios kioskos, los de otros orígenes no le corresponden).
    if (!emisor || local.source !== emisor || mesaId in tables) continue
    if (ahora - local.bloqueadoEn < GRACIA_RECONCILIACION_MS) continue
    delete bloqueos[mesaId]
    registrarEventoSync('Mesa liberada', { mesaId, orderId: local.orderId, source: local.source, via: 'reconciliación' })
    cambio = true
  }

  if (cambio) {
    guardarBloqueos(bloqueos)
    notificarCambio()
  }
}

/** Cada cuánto se envía al otro kiosko el snapshot de mesas para autosanar mensajes perdidos (ver `reconciliarBloqueosRemotos`). Es un POST diminuto. */
const INTERVALO_SNAPSHOT_MESAS_MS = 15_000

/**
 * Envía a los demás kioskos las mesas que ESTE kiosko tiene ocupadas
 * (`mesaSnapshot`). Un kiosko caído simplemente no lo recibe; al volver, el
 * siguiente snapshot (cada 15 s) lo pone al día.
 */
export function enviarSnapshotMesas(): void {
  enviarMensajeMesaSync({ action: 'mesaSnapshot', from: CAJA_ID, tables: obtenerSnapshotMesas() })
}

setInterval(enviarSnapshotMesas, INTERVALO_SNAPSHOT_MESAS_MS)
