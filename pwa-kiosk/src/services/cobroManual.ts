import { CAJA_ID } from './consecutivo'
import type { MetodoPago } from '../types/order'

/**
 * Kioskos de COBRO MANUAL (K003 y K004): no tienen datáfono BAC / Transaction
 * Manager. En lugar del botón "Cobrar con datáfono" muestran un único botón
 * "Cobro manual" con tres opciones: efectivo, SINPE Móvil (se pide el
 * celular) y tarjeta (se piden los últimos 4 dígitos). Esos datos se guardan
 * en la orden y se envían a Codisa (`metodo_pago`, `no_cuenta`, ver
 * `datosPagoCodisa` en `services/wsdf.ts`).
 */
const CAJAS_COBRO_MANUAL = ['K003', 'K004']

/** `true` si esa caja cobra manualmente (sin datáfono). */
export function esCajaCobroManual(cajaId: string): boolean {
  return CAJAS_COBRO_MANUAL.includes(cajaId)
}

/** `true` si ESTE kiosko cobra manualmente (se resuelve una sola vez, igual que `CAJA_ID`). */
export const ES_CAJA_COBRO_MANUAL = esCajaCobroManual(CAJA_ID)

/** Datos capturados en el pop-up de cobro manual. */
export interface DatosCobroManual {
  metodoPago: MetodoPago
  /** Celular desde el que se hizo el SINPE (8 dígitos), sólo con `metodoPago: 'sinpe'`. */
  telefonoSinpe?: string
  /** Últimos 4 dígitos de la tarjeta, sólo con `metodoPago: 'tarjeta'`. */
  tarjetaUltimos4?: string
}

/** Longitud del celular costarricense (sin código de país) y de los dígitos de tarjeta pedidos. */
export const DIGITOS_CELULAR_SINPE = 8
export const DIGITOS_TARJETA = 4

/** Últimos 4 dígitos de un número de tarjeta enmascarado (ej. `************1234`); `undefined` si no hay 4 dígitos. */
export function ultimosCuatroDigitos(tarjeta?: string): string | undefined {
  return /(\d{4})\D*$/.exec(tarjeta ?? '')?.[1]
}
