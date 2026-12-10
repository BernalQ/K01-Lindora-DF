import { useEffect, useMemo, useRef, useState } from 'react'
import { CATEGORIES, PRODUCTS, categoryDisplayName, formatCRC, productDisplayName } from '../../data/catalog'
import { actualizarAgotado, actualizarPrecio } from '../../services/catalogOverrides'
import {
  estaCancelada,
  marcarVentaCancelada,
  obtenerTodasLasVentas,
  obtenerVentaPorId,
  soloOrdenesActivas,
} from '../../services/offlineQueue'
import { enviarTicket } from '../../services/backendPrint'
import { NOMBRES_MES, agruparPorAnioMes, obtenerPeriodo } from '../../services/periodoOrdenes'
import {
  NOMBRES_IMPRESORA,
  formatFechaHoraAmPm,
  formatHoraAmPm,
  generarTickets,
  ticketCancelacionVoucher,
  ticketCierreCaja,
  type PrinterId,
} from '../../services/tickets'
import { DATAFONO_CONFIG, enviarTransaccionDatafono } from '../../services/datafono'
import { CAJA_ID, STORAGE_KEY_CAJA_ID } from '../../services/consecutivo'
import { cajaPareja } from '../../services/kioskoSyncConfig'
import { ES_CAJA_COBRO_MANUAL } from '../../services/cobroManual'
import { verificarConexionRemota } from '../../services/kioskoTransport'
import { useSyncStatusStore } from '../../store/syncStatusStore'
import {
  enviarCancelacionAws,
  obtenerResumenAwsVentas,
  reenviarCancelacionAwsManual,
  reenviarVentaAwsManual,
  limpiarAwsPendientes,
  type EnvioAwsPendiente,
  type EnvioCancelacionAwsPendiente,
} from '../../services/awsVentas'
import {
  obtenerResumenCodisaOrdenes,
  reenviarOrdenCodisaManual,
  limpiarCodisaPendientes,
  anularOrdenEnCodisa,
  anulacionCodisaConfirmada,
  anulacionCodisaPendiente,
  obtenerAnulacionesCodisaPendientes,
  enviarAnulacionCodisaManual,
  type EnvioCodisaPendiente,
} from '../../services/wsdf'
import type { Product } from '../../types/catalog'
import type { Venta, VentaEnCola } from '../../types/order'
import type { ResultadoDatafono } from '../../types/datafono'
import { useLanguage } from '../../context/useLanguage'
import DatafonoPopup from '../ui/DatafonoPopup'

interface AdminScreenProps {
  onBack: () => void
}

/** Clave numérica válida para entrar al panel de administración (ver requerimiento del kiosko). */
const PIN_VALIDO = '260287'
const LARGO_PIN = 6

type VistaAdmin = 'menu' | 'precio' | 'agotado' | 'ordenes' | 'cierre' | 'kiosko' | 'awsVentas' | 'codisaOrdenes'

/**
 * Pantalla de administración del kiosko, accesible desde el botón "ADMIN"
 * de `WelcomeScreen`. Queda protegida por una clave numérica de 6 dígitos
 * (`PinGate`); una vez desbloqueada, ofrece varios paneles:
 * - Cambiar precio de un producto.
 * - Marcar/desmarcar un producto como agotado.
 * - Ver las órdenes registradas hoy, con opción de reenviar impresión.
 * - Cierre de caja.
 * - Elegir cuál de los dos kioskos físicos es esta máquina (`PanelKiosko`
 *   más abajo en este archivo).
 * - Ver el estado de los envíos de venta a nuestro backend en AWS: cuáles se
 *   enviaron y cuáles faltan, con reenvío manual (`PanelAwsVentas` más abajo).
 * - Ver la trazabilidad de los pedidos enviados a Codisa (`df_api.php`):
 *   cuáles quedaron pendientes con su código/categoría de error y el JSON
 *   exacto que se intentó mandar, con reenvío manual (`PanelCodisaOrdenes`
 *   más abajo).
 *
 * Precio y agotado se aplican mutando directamente el array `PRODUCTS`
 * compartido (ver `services/catalogOverrides.ts`), así que el resto de la
 * app (menú, carrito, tickets) refleja el cambio de inmediato la próxima vez
 * que se monte esa pantalla, sin necesidad de una capa de estado adicional.
 */
export default function AdminScreen({ onBack }: AdminScreenProps) {
  const { t } = useLanguage()
  const [desbloqueado, setDesbloqueado] = useState(false)
  const [vista, setVista] = useState<VistaAdmin>('menu')

  if (!desbloqueado) {
    return <PinGate onDesbloqueado={() => setDesbloqueado(true)} onCancelar={onBack} />
  }

  return (
    <div className="flex h-full min-h-screen w-full flex-col bg-cream-50">
      <header className="flex shrink-0 items-center justify-between bg-wood-950 px-6 py-4">
        <button
          type="button"
          onClick={vista === 'menu' ? onBack : () => setVista('menu')}
          className="rounded-full bg-wood-800 px-4 py-2 text-sm font-semibold text-cream-50 transition-transform active:scale-95"
        >
          {vista === 'menu' ? t('admin.volverInicio') : t('admin.volverMenu')}
        </button>
        <h1 className="text-lg font-extrabold tracking-wide text-cream-50 sm:text-xl">{t('admin.menuTitle')}</h1>
        <span className="w-24" />
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto p-6">
        {vista === 'menu' && <MenuAdmin onSeleccionar={setVista} />}
        {vista === 'precio' && <PanelCambiarPrecio />}
        {vista === 'agotado' && <PanelMarcarAgotado />}
        {vista === 'ordenes' && <PanelOrdenesDelDia />}
        {vista === 'cierre' && <PanelCierreCaja />}
        {vista === 'kiosko' && <PanelKiosko />}
        {vista === 'awsVentas' && <PanelAwsVentas />}
        {vista === 'codisaOrdenes' && <PanelCodisaOrdenes />}
      </main>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Verificación de acceso: teclado numérico táctil de 6 dígitos.       */
/* ------------------------------------------------------------------ */

interface PinGateProps {
  onDesbloqueado: () => void
  onCancelar: () => void
}

function PinGate({ onDesbloqueado, onCancelar }: PinGateProps) {
  const { t } = useLanguage()
  const [pin, setPin] = useState('')
  const [error, setError] = useState(false)

  useEffect(() => {
    if (pin.length < LARGO_PIN) return
    if (pin === PIN_VALIDO) {
      onDesbloqueado()
      return
    }
    setError(true)
    const id = setTimeout(() => {
      setPin('')
      setError(false)
    }, 900)
    return () => clearTimeout(id)
  }, [pin, onDesbloqueado])

  const digitar = (d: string) => {
    if (error || pin.length >= LARGO_PIN) return
    setPin((prev) => prev + d)
  }

  const borrar = () => {
    if (error) return
    setPin((prev) => prev.slice(0, -1))
  }

  const teclas = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']

  return (
    <div className="flex h-full min-h-screen w-full flex-col items-center justify-center gap-8 bg-gradient-to-b from-wood-950 via-wood-900 to-wood-950 px-6 text-cream-50">
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-2xl font-bold">{t('admin.pinTitle')}</h1>
        <p className="text-base text-cream-200/70">{t('admin.pinSubtitle')}</p>
      </div>

      {/* Indicador visual del avance: un punto por dígito ya ingresado. */}
      <div className="flex gap-3">
        {Array.from({ length: LARGO_PIN }).map((_, i) => (
          <span
            key={i}
            className={`h-4 w-4 rounded-full border-2 transition-colors ${
              i < pin.length
                ? error
                  ? 'border-red-400 bg-red-400'
                  : 'border-cream-50 bg-cream-50'
                : 'border-cream-50/30 bg-transparent'
            }`}
          />
        ))}
      </div>

      {error && <p className="text-sm font-semibold text-red-400">{t('admin.pinError')}</p>}

      <div className="grid grid-cols-3 gap-4">
        {teclas.map((tecla, i) =>
          tecla === '' ? (
            <span key={i} />
          ) : (
            <button
              key={i}
              type="button"
              onClick={() => (tecla === '⌫' ? borrar() : digitar(tecla))}
              aria-label={tecla === '⌫' ? t('admin.pinBorrar') : tecla}
              className="flex h-16 w-16 items-center justify-center rounded-full border-2 border-cream-50/20 bg-white/5 text-2xl font-bold text-cream-50 transition-transform active:scale-90 sm:h-20 sm:w-20 sm:text-3xl"
            >
              {tecla}
            </button>
          ),
        )}
      </div>

      <button
        type="button"
        onClick={onCancelar}
        className="mt-2 text-sm font-semibold text-cream-50/50 underline underline-offset-4"
      >
        {t('admin.volverInicio')}
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Menú principal del panel: elegir entre las 3 opciones disponibles.  */
/* ------------------------------------------------------------------ */

/** Cada cuánto se refresca el conteo de pendientes de AWS/Codisa mientras el menú de admin está en pantalla — basta con un valor modesto: sólo alimenta un indicador visual, no bloquea ningún envío real (esos corren en segundo plano con su propia cadencia, ver `awsVentas.ts`/`wsdf.ts`). */
const INTERVALO_REFRESCO_PENDIENTES_MS = 10_000

function MenuAdmin({ onSeleccionar }: { onSeleccionar: (vista: VistaAdmin) => void }) {
  const { t } = useLanguage()

  // Conteo de pendientes por enviar, mostrado como insignia discreta en los
  // botones de "AWS" y "Codisa" (ver requerimiento: que el operador sepa que
  // faltan envíos sin tener que entrar al panel). Se refresca con un
  // intervalo corto mientras este menú está montado para que, si un envío en
  // segundo plano se resuelve (ej. el reintento automático de AWS), la
  // insignia se actualice sola sin que el operador tenga que salir y volver
  // a entrar al menú.
  const [pendientesAws, setPendientesAws] = useState(() => obtenerResumenAwsVentas().pendientes.length)
  const [pendientesCodisa, setPendientesCodisa] = useState(() => obtenerResumenCodisaOrdenes().pendientes.length + obtenerAnulacionesCodisaPendientes().length)

  useEffect(() => {
    const intervalo = setInterval(() => {
      setPendientesAws(obtenerResumenAwsVentas().pendientes.length)
      setPendientesCodisa(obtenerResumenCodisaOrdenes().pendientes.length + obtenerAnulacionesCodisaPendientes().length)
    }, INTERVALO_REFRESCO_PENDIENTES_MS)
    return () => clearInterval(intervalo)
  }, [])

  const opciones: { vista: VistaAdmin; label: string; pendientes?: number }[] = [
    { vista: 'precio', label: t('admin.menuCambiarPrecio') },
    { vista: 'agotado', label: t('admin.menuMarcarAgotado') },
    { vista: 'ordenes', label: t('admin.menuVerOrdenes') },
    { vista: 'cierre', label: t('admin.menuCierreCaja') },
    { vista: 'kiosko', label: t('admin.menuKiosko') },
    { vista: 'awsVentas', label: t('admin.menuAwsVentas'), pendientes: pendientesAws },
    { vista: 'codisaOrdenes', label: t('admin.menuCodisaOrdenes'), pendientes: pendientesCodisa },
  ]

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4">
      {opciones.map((op) => (
        <button
          key={op.vista}
          type="button"
          onClick={() => onSeleccionar(op.vista)}
          className="flex items-center justify-between gap-4 rounded-2xl bg-wood-900 px-6 py-6 text-left text-lg font-bold text-cream-50 shadow-md shadow-wood-900/10 transition-transform active:scale-98"
        >
          <span>{op.label}</span>
          {/*
            Insignia minimalista: sólo aparece cuando hay algo pendiente (si
            es 0 no se renderiza nada, para no ensuciar el botón en el caso
            normal "todo sincronizado"). Mismo rojo de marca que el resto de
            acentos de la app, en vez de un color de alerta nuevo — es sólo
            un contador informativo, no un error.
          */}
          {!!op.pendientes && (
            <span className="flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full bg-brand-red px-2 text-sm font-bold text-cream-50">
              {op.pendientes}
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Código de artículo (Codisa): sólo para control interno del admin,   */
/* nunca se muestra en el menú visible al cliente (ver ProductCard).   */
/* ------------------------------------------------------------------ */

function CodigoArticulo({ product }: { product: Product }) {
  const { t } = useLanguage()
  return (
    <span className="font-mono text-xs text-wood-400">
      {product.codigoArticulo
        ? t('admin.codigoArticulo', { codigo: product.codigoArticulo })
        : t('admin.sinCodigoArticulo')}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: Cambiar precio de un producto.                               */
/* ------------------------------------------------------------------ */

function PanelCambiarPrecio() {
  const { language, t } = useLanguage()
  const [seleccionado, setSeleccionado] = useState<Product | null>(null)
  const [nuevoPrecio, setNuevoPrecio] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirmacion, setConfirmacion] = useState<string | null>(null)

  const elegirProducto = (product: Product) => {
    setSeleccionado(product)
    setNuevoPrecio(String(product.price))
    setError(null)
    setConfirmacion(null)
  }

  const guardar = () => {
    if (!seleccionado) return
    const valor = Number(nuevoPrecio)
    if (!Number.isFinite(valor) || valor <= 0) {
      setError(t('admin.precioInvalido'))
      return
    }
    actualizarPrecio(PRODUCTS, seleccionado.id, Math.round(valor))
    setSeleccionado({ ...seleccionado, price: Math.round(valor) })
    setError(null)
    setConfirmacion(t('admin.precioActualizado'))
  }

  if (seleccionado) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-bold text-wood-900">{productDisplayName(seleccionado, language)}</h2>
          <CodigoArticulo product={seleccionado} />
        </div>
        <p className="text-wood-600">{t('admin.precioActual', { precio: formatCRC(seleccionado.price) })}</p>

        <label className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-wood-700">{t('admin.precioNuevoLabel')}</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            value={nuevoPrecio}
            onChange={(e) => {
              setNuevoPrecio(e.target.value)
              setConfirmacion(null)
            }}
            className="rounded-xl border-2 border-wood-200 px-4 py-3 text-lg font-semibold text-wood-900 outline-none focus:border-brand-red"
          />
        </label>

        {error && <p className="text-sm font-semibold text-red-600">{error}</p>}
        {confirmacion && <p className="text-sm font-semibold text-green-700">{confirmacion}</p>}

        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setSeleccionado(null)}
            className="flex-1 rounded-xl bg-wood-100 py-3 text-base font-semibold text-wood-700 transition-transform active:scale-95"
          >
            {t('admin.precioCancelar')}
          </button>
          <button
            type="button"
            onClick={guardar}
            className="flex-1 rounded-xl bg-brand-red py-3 text-base font-semibold text-white transition-transform active:scale-95"
          >
            {t('admin.precioGuardar')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h2 className="text-lg font-bold text-wood-900">{t('admin.precioSeleccionar')}</h2>
      {CATEGORIES.map((cat) => {
        const productos = PRODUCTS.filter((p) => p.categoryId === cat.id)
        if (productos.length === 0) return null
        return (
          <div key={cat.id} className="flex flex-col gap-2">
            <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
              {categoryDisplayName(cat, language)}
            </h3>
            <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
              {productos.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => elegirProducto(product)}
                  className="flex items-center justify-between gap-3 px-4 py-3 text-left transition-colors active:bg-wood-50"
                >
                  <span className="flex flex-col">
                    <span className="font-semibold text-wood-900">{productDisplayName(product, language)}</span>
                    <CodigoArticulo product={product} />
                  </span>
                  <span className="font-bold text-brand-red">{formatCRC(product.price)}</span>
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: Marcar producto como Agotado.                                */
/* ------------------------------------------------------------------ */

function PanelMarcarAgotado() {
  const { language, t } = useLanguage()
  // Contador simple para forzar un re-render tras cada toggle, ya que
  // `PRODUCTS` se muta en el sitio y no es un estado reactivo por sí mismo.
  const [, forceUpdate] = useState(0)

  const alternar = (product: Product) => {
    actualizarAgotado(PRODUCTS, product.id, !product.agotado)
    forceUpdate((n) => n + 1)
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h2 className="text-lg font-bold text-wood-900">{t('admin.agotadoTitle')}</h2>
      {CATEGORIES.map((cat) => {
        const productos = PRODUCTS.filter((p) => p.categoryId === cat.id)
        if (productos.length === 0) return null
        return (
          <div key={cat.id} className="flex flex-col gap-2">
            <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
              {categoryDisplayName(cat, language)}
            </h3>
            <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
              {productos.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => alternar(product)}
                  className="flex items-center justify-between gap-3 px-4 py-3 text-left transition-colors active:bg-wood-50"
                >
                  <span className="flex flex-col">
                    <span className="font-semibold text-wood-900">{productDisplayName(product, language)}</span>
                    <CodigoArticulo product={product} />
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-4 py-1.5 text-sm font-bold ${
                      product.agotado ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'
                    }`}
                  >
                    {product.agotado ? t('admin.agotadoAgotado') : t('admin.agotadoDisponible')}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: Ver órdenes del día.                                         */
/* ------------------------------------------------------------------ */

function esDeHoy(fechaHora: string): boolean {
  const fecha = new Date(fechaHora)
  const hoy = new Date()
  return fecha.toDateString() === hoy.toDateString()
}

/**
 * Histórico de órdenes organizado como carpetas Año → Mes (ver
 * `agruparPorAnioMes` en `services/periodoOrdenes.ts`). Cada carpeta se
 * expande/contrae; el año y el mes actuales arrancan abiertos. Las órdenes
 * CANCELADA permanecen dentro de su mes (visualmente tachadas) pero no suman
 * al monto ni al total de órdenes de la carpeta; sólo se cuentan aparte.
 */
function PanelOrdenesDelDia() {
  const { t, language } = useLanguage()
  const [ventas, setVentas] = useState<VentaEnCola[] | null>(null)
  const [expandida, setExpandida] = useState<string | null>(null)
  const [abiertas, setAbiertas] = useState<Set<string>>(() => {
    const ahora = obtenerPeriodo(new Date().toISOString())
    return new Set([`y:${ahora.year}`, `m:${ahora.yearMonth}`])
  })

  useEffect(() => {
    obtenerTodasLasVentas().then(setVentas)
  }, [])

  const anios = useMemo(() => agruparPorAnioMes(ventas ?? []), [ventas])

  /** Refleja en la lista una orden recién cancelada (ya persistida en IndexedDB por `DetalleOrden`). */
  const reemplazarVenta = (actualizada: Venta) => {
    setVentas((prev) => prev?.map((item) => (item.id === actualizada.id ? { ...item, venta: actualizada } : item)) ?? prev)
  }

  const alternarCarpeta = (clave: string) => {
    setAbiertas((prev) => {
      const siguiente = new Set(prev)
      if (siguiente.has(clave)) siguiente.delete(clave)
      else siguiente.add(clave)
      return siguiente
    })
  }

  if (ventas === null) {
    return <p className="text-center text-wood-500">{t('admin.cargando')}</p>
  }

  if (ventas.length === 0) {
    return <p className="text-center text-wood-500">{t('admin.ordenesVacio')}</p>
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <h2 className="text-lg font-bold text-wood-900">{t('admin.ordenesTitle')}</h2>
      {anios.map((anio) => {
        const claveAnio = `y:${anio.year}`
        const anioAbierto = abiertas.has(claveAnio)
        return (
          <div key={anio.year} className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => alternarCarpeta(claveAnio)}
              aria-expanded={anioAbierto}
              className="flex w-full items-center gap-3 rounded-xl bg-wood-900 px-4 py-3 text-left text-cream-50"
            >
              <span aria-hidden="true">{anioAbierto ? '▼' : '▶'}</span>
              <span className="text-lg font-extrabold">{anio.year}</span>
              <span className="ml-auto text-sm text-cream-100">
                {anio.totalOrdenes} · {formatCRC(anio.ventasTotales)}
              </span>
            </button>
            {anioAbierto &&
              anio.meses.map((mes) => {
                const claveMes = `m:${mes.periodo.yearMonth}`
                const mesAbierto = abiertas.has(claveMes)
                return (
                  <div key={mes.periodo.yearMonth} className="ml-3 flex flex-col gap-3 border-l-2 border-wood-200 pl-3">
                    <button
                      type="button"
                      onClick={() => alternarCarpeta(claveMes)}
                      aria-expanded={mesAbierto}
                      className="flex w-full flex-col gap-2 rounded-xl bg-wood-100 px-4 py-3 text-left"
                    >
                      <span className="flex items-center gap-3 font-bold text-wood-900">
                        <span aria-hidden="true">{mesAbierto ? '▼' : '▶'}</span>
                        {NOMBRES_MES[language][mes.periodo.month - 1]} {mes.periodo.year}
                      </span>
                      <span className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-wood-700">
                        <span>
                          {t('admin.historicoTotalOrdenes')}: <b>{mes.totalOrdenes}</b>
                        </span>
                        <span>
                          {t('admin.historicoCanceladas')}: <b className={mes.ordenesCanceladas > 0 ? 'text-red-700' : ''}>{mes.ordenesCanceladas}</b>
                        </span>
                        <span>
                          {t('admin.historicoVentasTotales')}: <b>{formatCRC(mes.ventasTotales)}</b>
                        </span>
                        <span>
                          {t('admin.historicoTicketPromedio')}: <b>{formatCRC(Math.round(mes.ticketPromedio))}</b>
                        </span>
                      </span>
                    </button>
                    {mesAbierto && (
                      <div className="flex flex-col gap-3">
                        {mes.ordenes.map(({ venta }) => (
                          <FilaOrden
                            key={venta.id}
                            venta={venta}
                            abierta={expandida === venta.id}
                            onAlternar={() => setExpandida(expandida === venta.id ? null : venta.id)}
                            onCancelada={reemplazarVenta}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
          </div>
        )
      })}
    </div>
  )
}

function FilaOrden({
  venta,
  abierta,
  onAlternar,
  onCancelada,
}: {
  venta: Venta
  abierta: boolean
  onAlternar: () => void
  onCancelada: (v: Venta) => void
}) {
  const { t } = useLanguage()
  const cancelada = estaCancelada(venta)
  return (
    <div
      className={`overflow-hidden rounded-xl shadow-sm shadow-wood-900/5 ${
        cancelada ? 'border border-red-200 bg-red-50' : 'bg-white'
      }`}
    >
      <button type="button" onClick={onAlternar} className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left">
        <div className="flex flex-col">
          <span className={`font-bold ${cancelada ? 'text-wood-400 line-through' : 'text-wood-900'}`}>#{venta.id}</span>
          <span className="text-sm text-wood-500">
            {esDeHoy(venta.fechaHora)
              ? formatHoraAmPm(new Date(venta.fechaHora), false)
              : formatFechaHoraAmPm(new Date(venta.fechaHora), false)}
            {' · '}
            {t('admin.ordenesMesa', { mesa: venta.mesa })}
          </span>
          {venta.paraLlevar && (
            <span className="mt-1 w-fit rounded-full bg-amber-100 px-3 py-0.5 text-xs font-bold text-amber-800">
              {t('admin.ordenesParaLlevar')}
            </span>
          )}
          {cancelada && venta.cancelledAt && (
            <span className="text-sm font-semibold text-red-700">
              {t('admin.ordenesCanceladaHora', { hora: formatHoraAmPm(new Date(venta.cancelledAt), false) })}
            </span>
          )}
          {/* Autorización/referencia del datáfono BAC (ver
              `Venta.autorizacionDatafono`/`referenciaDatafono` en
              types/order.ts): sólo presentes en ventas cobradas con
              datáfono, no en facturas/ventas antiguas sin estos campos. */}
          {(venta.autorizacionDatafono || venta.referenciaDatafono) && (
            <span className="text-xs text-wood-400">
              {venta.autorizacionDatafono && `${t('admin.ordenesAutorizacion')}: ${venta.autorizacionDatafono}`}
              {venta.autorizacionDatafono && venta.referenciaDatafono && ' · '}
              {venta.referenciaDatafono && `${t('admin.ordenesReferencia')}: ${venta.referenciaDatafono}`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {cancelada ? (
            <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-700">{t('admin.ordenesCancelada')}</span>
          ) : (
            <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-bold text-green-700">
              {venta.tipoPago === 'factura' ? t('admin.ordenesFactura') : t('admin.ordenesPagado')}
            </span>
          )}
          <span className={`font-bold ${cancelada ? 'text-wood-400 line-through' : 'text-brand-red'}`}>{formatCRC(venta.total)}</span>
        </div>
      </button>
      {abierta && <DetalleOrden venta={venta} onCancelada={onCancelada} />}
    </div>
  )
}

/**
 * Orden fija de los botones de reimpresión, según lo pedido por el kiosko:
 * Cliente, Parrilla, Carnicería. `NOMBRES_IMPRESORA` (ver `services/tickets.ts`)
 * mantiene su propio orden de declaración (carniceria/restaurante/cliente)
 * por razones internas de ese archivo, así que acá se define un orden de
 * visualización separado sin tocar esa constante compartida.
 */
const ORDEN_IMPRESION: PrinterId[] = ['cliente', 'restaurante', 'carniceria']

/**
 * Estado de un envío de impresión. `'error'` significa que Backend-Print SÍ
 * respondió pero la impresora física no (ver `enviarTicket` en
 * `services/backendPrint.ts`), distinto de `'simulado'` (Backend-Print mismo
 * no está corriendo, escenario normal en desarrollo sin hardware).
 */
type EstadoImpresion = 'enviando' | 'ok' | 'simulado' | 'error' | null

function DetalleOrden({ venta, onCancelada }: { venta: Venta; onCancelada: (v: Venta) => void }) {
  const { t } = useLanguage()
  const cancelada = estaCancelada(venta)
  /** Guard síncrono contra doble tap: `enviandoVoid` (estado) tarda un render en reflejarse. */
  const voidEnCurso = useRef(false)
  const [estadoEnvio, setEstadoEnvio] = useState<Record<PrinterId, EstadoImpresion>>({
    carniceria: null,
    restaurante: null,
    cliente: null,
  })
  const [erroresEnvio, setErroresEnvio] = useState<Partial<Record<PrinterId, string>>>({})

  /** `true` mientras se muestra el diálogo de confirmación antes de anular la orden (ver `cancelarOrden` más abajo). */
  const [mostrarConfirmacionCancelar, setMostrarConfirmacionCancelar] = useState(false)
  /** `true` mientras se espera la respuesta del `VOID` enviado al Transaction Manager del BAC. */
  const [enviandoVoid, setEnviandoVoid] = useState(false)
  // Fuerza re-render cuando termina la anulación en Codisa (su resultado vive en localStorage, ver `anularOrdenEnCodisa`).
  const [, setTickCodisa] = useState(0)
  /**
   * Resultado del `VOID` enviado al datáfono, mostrado en su propio pop-up
   * de desenlace (aprobado/rechazado) — mismo patrón que `resultadoTm` en
   * `PanelCierreCaja` más abajo en este archivo.
   */
  const [resultadoVoid, setResultadoVoid] = useState<ResultadoDatafono | null>(null)

  const imprimir = async (printer: PrinterId) => {
    setEstadoEnvio((prev) => ({ ...prev, [printer]: 'enviando' }))
    setErroresEnvio((prev) => ({ ...prev, [printer]: undefined }))
    const tickets = generarTickets(venta)
    const resultado = await enviarTicket(printer, tickets[printer])
    if (!resultado.ok) {
      setEstadoEnvio((prev) => ({ ...prev, [printer]: 'error' }))
      setErroresEnvio((prev) => ({ ...prev, [printer]: resultado.error ?? t('admin.ordenesError') }))
      return
    }
    setEstadoEnvio((prev) => ({ ...prev, [printer]: resultado.simulado ? 'simulado' : 'ok' }))
  }

  // El botón de cancelar sólo tiene sentido en órdenes cobradas con
  // datáfono (único método de pago del kiosko, ver `types/order.ts`):
  // anular requiere la autorización/referencia que ese cobro devolvió, no el
  // `invoice` interno del kiosko (ver `TransaccionDatafonoVoid` en
  // `types/datafono.ts`). Si por lo que sea una venta no tiene esos campos
  // (ej. registro antiguo), no se ofrece la acción en vez de mandar un VOID
  // sin los datos que el TM necesita.
  // Órdenes de COBRO MANUAL (K003/K004, sin datáfono): no hay autorización/
  // referencia ni VOID al TM; se anulan sólo en el sistema (ver `cancelarOrden`).
  const esCobroManual = venta.cobroManual === true
  const tieneDatosVoid = esCobroManual || Boolean(venta.autorizacionDatafono && venta.referenciaDatafono)
  // Sólo órdenes del día: el cierre de lote del datáfono ya incluye las de
  // días anteriores y el TM no puede anularlas (y antes de existir el
  // histórico esta pantalla sólo mostraba las de hoy).
  const esDelDia = esDeHoy(venta.fechaHora)
  const puedeCancelar = tieneDatosVoid && esDelDia

  /**
   * Anulación (`VOID`) de la orden contra el mismo Transaction Manager del
   * BAC usado para cobrar (`enviarTransaccionDatafono`, ver
   * `services/datafono.ts`), identificada por la autorización/referencia
   * que ese cobro devolvió. Esa función ya registra en la bitácora del
   * datáfono (`registrarLogDatafono`) tanto el JSON enviado como la
   * respuesta recibida, así que sólo falta registrar acá el resultado de la
   * impresión del comprobante de cancelación (ver requerimiento: JSON
   * enviado al TM, respuesta recibida, resultado de impresión).
   *
   * Igual que el cierre de lote en `PanelCierreCaja` (`confirmarCierre`), el
   * comprobante se imprime siempre al final del flujo, sin importar si el
   * VOID fue aprobado o rechazado — el pop-up de resultado ya le avisa al
   * operador cuál fue el desenlace antes de que salga el papel.
   */
  const cancelarOrden = async () => {
    setMostrarConfirmacionCancelar(false)
    if (!tieneDatosVoid) return
    if (cancelada || voidEnCurso.current) return
    voidEnCurso.current = true

    try {
      // Re-lectura desde IndexedDB: la prop podría estar desactualizada (ej.
      // otra pestaña o un reintento ya canceló esta orden).
      const actual = await obtenerVentaPorId(venta.id)
      if (actual && estaCancelada(actual)) {
        onCancelada(actual)
        window.alert(t('admin.ordenesYaCancelada'))
        return
      }

      setEnviandoVoid(true)
      setResultadoVoid(null)
      // Cobro manual: no hay TM al que anular, se da por aprobada la anulación.
      const resultado: ResultadoDatafono = esCobroManual
        ? { categoria: 'aprobada', mensaje: '', permiteReintentar: false, responseCode: '00' }
        : await enviarTransaccionDatafono({
            transactionType: 'VOID',
            terminalId: DATAFONO_CONFIG.terminalId,
            authorizationNumber: venta.autorizacionDatafono ?? '',
            referenceNumber: venta.referenciaDatafono ?? '',
          })
      setEnviandoVoid(false)
      setResultadoVoid(resultado)

      let ventaParaTicket = venta
      if (resultado.responseCode === '00') {
        const cancelledAt = new Date().toISOString()
        const cancelledBy = `ADMIN (${CAJA_ID})`
        const marcada = await marcarVentaCancelada(venta.id, { cancelledAt, cancelledBy })
        if (marcada.estado === 'cancelada') {
          ventaParaTicket = marcada.venta
          onCancelada(marcada.venta)
          void enviarCancelacionAws({
            orderId: venta.id,
            status: 'CANCELLED',
            cancelledAt,
            authorizationNumber: resultado.authorizationNumber ?? venta.autorizacionDatafono ?? '0',
            referenceNumber: resultado.referenceNumber ?? venta.referenciaDatafono ?? '0',
          })
          // Anula también el pedido en Codisa (`No_Transa_Mov` guardado al
          // venderla). En segundo plano: no retrasa el comprobante; si falla
          // queda pendiente en Admin → Envíos a Codisa.
          void anularOrdenEnCodisa(venta.id, venta.codisaNoTransaMov).finally(() => setTickCodisa((n) => n + 1))
        } else if (marcada.estado === 'ya-cancelada') {
          ventaParaTicket = marcada.venta
          onCancelada(marcada.venta)
        }
      }

      const ticket = ticketCancelacionVoucher(ventaParaTicket, resultado)
      const resultadoImpresion = await enviarTicket('cliente', ticket)
      console.log('[admin:cancelacion] Resultado de impresión del comprobante de cancelación:', resultadoImpresion)
    } finally {
      voidEnCurso.current = false
      setEnviandoVoid(false)
    }
  }

  return (
    <div className="border-t border-wood-100 bg-wood-50 px-4 py-4">
      {venta.paraLlevar && (
        <div className="mb-4">
          <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-800">
            {t('admin.ordenesParaLlevar')}
          </span>
        </div>
      )}
      {cancelada && venta.cancelledAt && (
        <div className="mb-4 flex flex-wrap gap-4 text-sm font-semibold text-red-700">
          <span>
            {t('admin.ordenesCancelada')} · {formatHoraAmPm(new Date(venta.cancelledAt), false)}
          </span>
          {venta.cancelledBy && (
            <span>
              {t('admin.ordenesCanceladaPor')}: {venta.cancelledBy}
            </span>
          )}
        </div>
      )}
      {cancelada && (
        <p
          className={`mb-4 text-sm font-semibold ${
            anulacionCodisaConfirmada(venta.id) ? 'text-green-700' : 'text-amber-700'
          }`}
        >
          {anulacionCodisaConfirmada(venta.id)
            ? t('admin.codisaAnulacionOk')
            : anulacionCodisaPendiente(venta.id)
              ? t('admin.codisaAnulacionPendiente')
              : t('admin.codisaAnulacionEnviando')}
        </p>
      )}
      {venta.metodoPago && (
        <p className="mb-4 text-sm text-wood-700">
          <span className="font-bold">{t('admin.ordenesMetodoPago')}:</span> {t(`admin.metodoPago.${venta.metodoPago}`)}
          {venta.metodoPago === 'sinpe' && venta.telefonoSinpe && ` · ${venta.telefonoSinpe}`}
          {venta.metodoPago === 'tarjeta' && venta.tarjetaUltimos4 && ` · ****${venta.tarjetaUltimos4}`}
        </p>
      )}
      {(venta.autorizacionDatafono || venta.referenciaDatafono) && (
        <div className="mb-4 flex flex-wrap gap-4 text-sm text-wood-700">
          {venta.autorizacionDatafono && (
            <span>
              <span className="font-bold">{t('admin.ordenesAutorizacion')}:</span> {venta.autorizacionDatafono}
            </span>
          )}
          {venta.referenciaDatafono && (
            <span>
              <span className="font-bold">{t('admin.ordenesReferencia')}:</span> {venta.referenciaDatafono}
            </span>
          )}
        </div>
      )}
      <h3 className="mb-2 text-sm font-bold tracking-wide text-wood-500 uppercase">{t('admin.ordenesProductos')}</h3>
      <ul className="mb-4 flex flex-col gap-1">
        {venta.items.map((item, i) => (
          <li key={i} className="flex items-center justify-between text-sm text-wood-900">
            <span>
              {item.quantity}x {item.variante ?? item.name}
            </span>
            <span className="font-semibold">{formatCRC(item.price * item.quantity)}</span>
          </li>
        ))}
      </ul>

      <h3 className="mb-2 text-sm font-bold tracking-wide text-wood-500 uppercase">{t('admin.ordenesImprimirEn')}</h3>
      <div className="flex flex-wrap gap-3">
        {ORDEN_IMPRESION.map((printer) => {
          const estado = estadoEnvio[printer]
          return (
            <button
              key={printer}
              type="button"
              onClick={() => imprimir(printer)}
              disabled={estado === 'enviando' || cancelada}
              className={`rounded-xl px-4 py-2.5 text-sm font-semibold text-cream-50 transition-transform active:scale-95 disabled:opacity-50 ${
                estado === 'error' ? 'bg-red-700' : 'bg-wood-900'
              }`}
            >
              {NOMBRES_IMPRESORA[printer]}
              {estado === 'enviando' && ` · ${t('admin.ordenesEnviando')}`}
              {estado === 'ok' && ` · ${t('admin.ordenesEnviado')}`}
              {estado === 'simulado' && ` · ${t('admin.ordenesSimulado')}`}
              {estado === 'error' && ` · ${t('admin.ordenesError')}`}
            </button>
          )
        })}
      </div>
      {ORDEN_IMPRESION.map(
        (printer) =>
          erroresEnvio[printer] && (
            <p key={printer} className="mt-2 text-xs font-semibold text-red-700">
              {NOMBRES_IMPRESORA[printer]}: {erroresEnvio[printer]}
            </p>
          ),
      )}

      {(puedeCancelar || cancelada) && (
        <div className="mt-4 border-t border-wood-200 pt-4">
          <button
            type="button"
            onClick={() => setMostrarConfirmacionCancelar(true)}
            disabled={enviandoVoid || cancelada}
            className="w-full rounded-xl bg-red-700 px-4 py-2.5 text-sm font-semibold text-cream-50 transition-transform active:scale-95 disabled:opacity-50"
          >
            {t('admin.ordenesCancelar')}
            {enviandoVoid && ` · ${t('admin.ordenesCancelarEnviando')}`}
          </button>
          {cancelada && <p className="mt-2 text-sm font-semibold text-red-700">{t('admin.ordenesYaCancelada')}</p>}
        </div>
      )}
      {tieneDatosVoid && !esDelDia && !cancelada && (
        <p className="mt-4 border-t border-wood-200 pt-4 text-sm text-wood-500">{t('admin.ordenesSoloHoy')}</p>
      )}

      {mostrarConfirmacionCancelar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl bg-white p-6 text-center shadow-2xl">
            <h2 className="text-xl font-bold text-wood-900">{t('admin.ordenesCancelarTitulo')}</h2>
            <p className="text-base text-wood-600">
              {esCobroManual
                ? t('admin.ordenesCancelarMensajeManual', { orden: venta.id })
                : t('admin.ordenesCancelarMensaje', {
                    orden: venta.id,
                    referencia: venta.referenciaDatafono ?? '',
                  })}
            </p>
            <div className="flex w-full flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={cancelarOrden}
                className="w-full rounded-2xl bg-brand-red py-4 text-base font-bold text-white transition-transform active:scale-98"
              >
                {t('admin.ordenesCancelarConfirmar')}
              </button>
              <button
                type="button"
                onClick={() => setMostrarConfirmacionCancelar(false)}
                className="w-full rounded-2xl bg-wood-100 py-4 text-base font-bold text-wood-800 transition-transform active:scale-98"
              >
                {t('admin.ordenesCancelarDescartar')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Desenlace del VOID enviado al Transaction Manager del BAC (ver
          `cancelarOrden` arriba) — se reusa `DatafonoPopup` (mismo
          componente del flujo de cobro en `PaymentScreen`) en vez de un
          pop-up manual: así este flujo también ofrece "Reintentar" cuando
          `resultado.permiteReintentar` (ej. timeout/error de red), que antes
          se perdía con el pop-up simplificado verde/rojo que sólo tenía
          "Cerrar" (ver hallazgo de auditoría). */}
      {resultadoVoid && (
        <DatafonoPopup
          resultado={resultadoVoid}
          onReintentar={cancelarOrden}
          onCerrar={() => setResultadoVoid(null)}
          tituloAprobadaOverride="admin.ordenesCancelarCompletada"
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: Cierre de caja — resume las ventas del día y envía el tiquete */
/* de cierre (ver `ticketCierreCaja` en `services/tickets.ts`).         */
/* ------------------------------------------------------------------ */

function PanelCierreCaja() {
  const { t } = useLanguage()
  const [ventas, setVentas] = useState<VentaEnCola[] | null>(null)
  const [estado, setEstado] = useState<EstadoImpresion>(null)
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null)
  /** `true` mientras se muestra el diálogo de confirmación previo a enviar el cierre (ver hallazgo de auditoría — antes se enviaba con un solo tap, sin confirmar). */
  const [mostrarConfirmacion, setMostrarConfirmacion] = useState(false)
  /** `true` mientras se espera la respuesta del `BATCH_SETTLEMENT` enviado al Transaction Manager del BAC (ver `ejecutarCierre` más abajo). */
  const [enviandoTm, setEnviandoTm] = useState(false)
  /**
   * Resultado del cierre de lote (`BATCH_SETTLEMENT`) enviado al datáfono.
   * No-nulo mientras se muestra el pop-up de desenlace de ese envío
   * (aprobado/rechazado) — independiente del estado de la impresión del
   * tiquete (`estado`/`errorEnvio` arriba), que no tiene pop-up propio.
   */
  const [resultadoTm, setResultadoTm] = useState<ResultadoDatafono | null>(null)

  useEffect(() => {
    obtenerTodasLasVentas().then((todas) => {
      const deHoy = todas
        .filter((v) => esDeHoy(v.venta.fechaHora))
        .sort((a, b) => a.venta.fechaHora.localeCompare(b.venta.fechaHora))
      setVentas(deHoy)
    })
  }, [])

  if (ventas === null) {
    return <p className="text-center text-wood-500">{t('admin.cargando')}</p>
  }

  // Las órdenes CANCELADA se excluyen por completo del cierre (lista, total y
  // tiquete); sólo se cuentan para avisar al operador.
  const ventasActivas = soloOrdenesActivas(ventas)
  const cantidadCanceladas = ventas.length - ventasActivas.length
  const total = ventasActivas.reduce((suma, { venta }) => suma + venta.total, 0)

  // Se imprime en la estación "Cliente" (caja/front), la más lógica para un
  // tiquete de cierre dirigido al cajero, sin necesidad de agregar una
  // estación nueva (ver `PrinterId` en `services/tickets.ts`).
  //
  // Guard explícito de reentrada: aunque el botón ya se deshabilita con
  // `disabled={estado === 'enviando'}`, se repite la misma condición aquí
  // dentro de la función (ver hallazgo de auditoría) — así, si por lo que
  // sea esta función se invocara dos veces seguidas (ej. doble tap que
  // alcanza a disparar ambos `onClick` antes de que React re-renderice el
  // botón deshabilitado), la segunda llamada no vuelve a mandar el tiquete.
  const imprimirCierre = async () => {
    if (estado === 'enviando') return
    setEstado('enviando')
    setErrorEnvio(null)
    const ticket = ticketCierreCaja(ventasActivas.map((v) => v.venta))
    const resultado = await enviarTicket('cliente', ticket)
    if (!resultado.ok) {
      setEstado('error')
      setErrorEnvio(resultado.error ?? t('admin.ordenesError'))
      return
    }
    setEstado(resultado.simulado ? 'simulado' : 'ok')
  }

  /**
   * Cierre de lote (`BATCH_SETTLEMENT`) contra el mismo Transaction Manager
   * del BAC usado para cobrar (`enviarTransaccionDatafono`, ver
   * `services/datafono.ts`) — esa función ya registra el JSON enviado y la
   * respuesta recibida en la bitácora del datáfono
   * (`registrarLogDatafono`/`obtenerLogsDatafono`), así que no hace falta
   * loggear nada aparte acá. El resultado (aprobado/rechazado, con
   * `responseCodeDescription` cuando aplica) se guarda en `resultadoTm` para
   * mostrarse en un pop-up propio, distinto del de impresión.
   */
  const enviarCierreAlDatafono = async () => {
    setEnviandoTm(true)
    setResultadoTm(null)
    const resultado = await enviarTransaccionDatafono({
      transactionType: 'BATCH_SETTLEMENT',
      terminalId: DATAFONO_CONFIG.terminalId,
    })
    setEnviandoTm(false)
    setResultadoTm(resultado)
  }

  /**
   * "Sí, generar cierre" del diálogo de confirmación: dispara el cierre de
   * lote al datáfono y, SIN IMPORTAR el resultado de esa llamada (aprobado,
   * rechazado, o un error de comunicación), genera e imprime el tiquete de
   * cierre con todas las órdenes del día (ver requerimiento — ambos pasos
   * son independientes entre sí).
   */
  const confirmarCierre = async () => {
    setMostrarConfirmacion(false)
    // Kioskos de cobro manual (K003/K004) no tienen datáfono: no hay cierre de lote.
    if (!ES_CAJA_COBRO_MANUAL) await enviarCierreAlDatafono()
    await imprimirCierre()
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h2 className="text-lg font-bold text-wood-900">{t('admin.cierreTitle')}</h2>

      {ventasActivas.length === 0 ? (
        <p className="text-center text-wood-500">{t('admin.cierreVacio')}</p>
      ) : (
        <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
          {ventasActivas.map(({ venta }) => (
            <div key={venta.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="font-mono text-sm text-wood-700">#{venta.id}</span>
              <span className="font-semibold text-wood-900">{formatCRC(venta.total)}</span>
            </div>
          ))}
        </div>
      )}

      {cantidadCanceladas > 0 && (
        <p className="text-center text-sm font-semibold text-red-700">
          {t('admin.cierreCanceladasExcluidas', { cantidad: String(cantidadCanceladas) })}
        </p>
      )}

      <div className="flex items-center justify-between rounded-xl bg-wood-900 px-5 py-4">
        <span className="text-sm font-bold tracking-wide text-cream-100 uppercase">{t('admin.cierreTotal')}</span>
        <span className="text-xl font-extrabold text-cream-50">{formatCRC(total)}</span>
      </div>

      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => setMostrarConfirmacion(true)}
          disabled={enviandoTm || estado === 'enviando' || ventasActivas.length === 0}
          className={`flex-1 rounded-2xl py-4 text-base font-bold text-white transition-transform active:scale-98 disabled:opacity-50 ${
            estado === 'error' ? 'bg-red-700' : 'bg-brand-red'
          }`}
        >
          {t('admin.cierreImprimir')}
          {enviandoTm && ` · ${t('admin.cierreEnviandoTm')}`}
          {!enviandoTm && estado === 'enviando' && ` · ${t('admin.ordenesEnviando')}`}
          {!enviandoTm && estado === 'ok' && ` · ${t('admin.ordenesEnviado')}`}
          {!enviandoTm && estado === 'simulado' && ` · ${t('admin.ordenesSimulado')}`}
          {!enviandoTm && estado === 'error' && ` · ${t('admin.ordenesError')}`}
        </button>
      </div>

      {errorEnvio && <p className="text-center text-sm font-semibold text-red-700">{errorEnvio}</p>}

      {mostrarConfirmacion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl bg-white p-6 text-center shadow-2xl">
            <h2 className="text-xl font-bold text-wood-900">{t('admin.cierreConfirmarTitulo')}</h2>
            <p className="text-base text-wood-600">
              {t(ES_CAJA_COBRO_MANUAL ? 'admin.cierreConfirmarMensajeManual' : 'admin.cierreConfirmarMensaje', {
                total: formatCRC(total),
              })}
            </p>
            <div className="flex w-full flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={confirmarCierre}
                className="w-full rounded-2xl bg-brand-red py-4 text-base font-bold text-white transition-transform active:scale-98"
              >
                {t('admin.cierreConfirmarSi')}
              </button>
              <button
                type="button"
                onClick={() => setMostrarConfirmacion(false)}
                className="w-full rounded-2xl bg-wood-100 py-4 text-base font-bold text-wood-800 transition-transform active:scale-98"
              >
                {t('admin.cierreConfirmarNo')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Desenlace del cierre de lote (`BATCH_SETTLEMENT`) enviado al
          Transaction Manager del BAC (ver `enviarCierreAlDatafono` arriba) —
          se reusa `DatafonoPopup` (mismo componente del flujo de cobro en
          `PaymentScreen` y del VOID en `PanelOrdenesDelDia` arriba) en vez
          de un pop-up manual: ofrece "Reintentar" (sólo reenvía el
          `BATCH_SETTLEMENT`, no vuelve a imprimir el tiquete — ya se imprime
          una sola vez en `confirmarCierre`) cuando
          `resultado.permiteReintentar` (ver hallazgo de auditoría).
          Independiente del pop-up de confirmación y del estado de impresión
          (que no tiene pop-up propio). */}
      {resultadoTm && (
        <DatafonoPopup
          resultado={resultadoTm}
          onReintentar={enviarCierreAlDatafono}
          onCerrar={() => setResultadoTm(null)}
          tituloAprobadaOverride="admin.cierreCompletado"
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: elegir cuál de los dos kioskos físicos es ESTA máquina.      */
/* ------------------------------------------------------------------ */

/**
 * Los dos kioskos físicos conocidos hoy (ver `IP_KIOSKOS` en
 * `services/kioskoSyncConfig.ts` — misma tabla que usa la sincronización
 * directa entre kioskos, ver `services/kioskoTransport.ts`). `numero` es el
 * mismo valor de 2 dígitos que ya se usa en todos lados para identificar la
 * caja (consecutivo de orden, ticket del cliente, badge de
 * `WelcomeScreen.tsx` — ver `PREFIJO_CAJA` en `services/consecutivo.ts`), así
 * que esta pantalla no introduce una tercera forma de numerar kioskos.
 */
const KIOSKOS_DISPONIBLES: { cajaId: string; numero: string }[] = [
  { cajaId: 'K001', numero: '01' },
  { cajaId: 'K002', numero: '02' },
  { cajaId: 'K003', numero: '03' },
  { cajaId: 'K004', numero: '04' },
]

/**
 * Reemplaza el esquema anterior de detección automática por IP (que
 * consultaba al print-bridge local, ver hallazgo de auditoría: "hacerlo más
 * simple, sin involucrar el print-bridge"): acá el operador elige a mano,
 * una sola vez por máquina, cuál de los dos kioskos físicos es esta
 * terminal. La elección se guarda en `localStorage` (`STORAGE_KEY_CAJA_ID`,
 * ver `services/consecutivo.ts`) y sobrevive recargas y reinicios sin volver
 * a pedirse.
 *
 * `CAJA_ID` se resuelve una sola vez al cargar el módulo (ver comentario de
 * `consecutivo.ts`), así que un cambio de kiosko sólo toma efecto real tras
 * recargar la página — por eso el botón de confirmar recarga de inmediato,
 * igual que hacía el esquema anterior tras detectar un cambio.
 */
function PanelKiosko() {
  const { t } = useLanguage()
  const [pendiente, setPendiente] = useState<string | null>(null)

  const elegir = (cajaId: string) => {
    if (cajaId === CAJA_ID) return
    setPendiente(cajaId)
  }

  const confirmar = () => {
    if (!pendiente) return
    try {
      localStorage.setItem(STORAGE_KEY_CAJA_ID, pendiente)
    } catch {
      // localStorage no disponible (modo privado, cuota llena, etc.): se
      // recarga igual, mismo criterio "fail open" que el resto de la app
      // (ver `consecutivo.ts`) — en el peor caso, la elección no queda
      // guardada y hay que repetirla.
    }
    window.location.reload()
  }

  const kioskoPendiente = KIOSKOS_DISPONIBLES.find((k) => k.cajaId === pendiente)

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-bold text-wood-900">{t('admin.kioskoTitle')}</h2>
        <p className="text-sm text-wood-500">{t('admin.kioskoSubtitle')}</p>
      </div>

      <div className="flex flex-col gap-3">
        {KIOSKOS_DISPONIBLES.map(({ cajaId, numero }) => {
          const activo = cajaId === CAJA_ID
          return (
            <button
              key={cajaId}
              type="button"
              onClick={() => elegir(cajaId)}
              aria-pressed={activo}
              className={`flex items-center justify-between gap-3 rounded-2xl px-6 py-6 text-left text-lg font-bold shadow-md transition-transform active:scale-98 ${
                activo
                  ? 'bg-brand-red text-white shadow-brand-red/20'
                  : 'bg-wood-900 text-cream-50 shadow-wood-900/10'
              }`}
            >
              {t('welcome.kioskoId', { numero })}
              {activo && (
                <span className="rounded-full bg-white/20 px-3 py-1 text-xs font-bold tracking-wide uppercase">
                  {t('admin.kioskoActivo')}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <EstadoSincronizacion />

      {kioskoPendiente && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl bg-white p-6 text-center shadow-2xl">
            <h2 className="text-xl font-bold text-wood-900">{t('admin.kioskoConfirmarTitulo')}</h2>
            <p className="text-base text-wood-600">
              {t('admin.kioskoConfirmarMensaje', { numero: kioskoPendiente.numero })}
            </p>
            <div className="flex w-full flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={confirmar}
                className="w-full rounded-2xl bg-brand-red py-4 text-base font-bold text-white transition-transform active:scale-98"
              >
                {t('admin.kioskoConfirmarSi')}
              </button>
              <button
                type="button"
                onClick={() => setPendiente(null)}
                className="w-full rounded-2xl bg-wood-100 py-4 text-base font-bold text-wood-800 transition-transform active:scale-98"
              >
                {t('admin.kioskoConfirmarNo')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Indicador de sincronización con el otro kiosko (dentro de            */
/* PanelKiosko, ver arriba).                                           */
/* ------------------------------------------------------------------ */

/** Formatea el timestamp (epoch ms) de la última conexión exitosa con el otro kiosko para mostrarlo en el panel; `null` si todavía no se ha confirmado ninguna desde que arrancó esta PWA (ver `store/syncStatusStore.ts`). */
function formatUltimaConexionSync(timestamp: number | null): string | null {
  if (timestamp === null) return null
  return new Date(timestamp).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'medium' })
}

/**
 * Indicador visible de sincronización entre kioskos (requerimiento: "que
 * intente 3 veces, si no se sincronizó que ponga 'No Sync' en el admin page"
 * — los 3 reintentos viven en `services/kioskoTransport.ts` ->
 * `MAX_INTENTOS`; este componente sólo LEE el resultado). Reactivo: se
 * actualiza solo con cada intento real de envío de un cambio (mesa/catálogo)
 * Y con el chequeo de salud en segundo plano de
 * `services/kioskoSyncPolling.ts` — no hace falta recargar ni reabrir este
 * panel para que refleje una caída o una recuperación del otro kiosko. El
 * botón "Verificar ahora" dispara una comprobación inmediata (mismos 3
 * reintentos) para no tener que esperar al próximo ciclo del chequeo
 * periódico.
 */
function EstadoSincronizacion() {
  const { t } = useLanguage()
  const remotoDisponible = useSyncStatusStore((s) => s.remotoDisponible)
  const ultimaConexionExitosaEn = useSyncStatusStore((s) => s.ultimaConexionExitosaEn)
  const [verificando, setVerificando] = useState(false)

  const otro = KIOSKOS_DISPONIBLES.find((k) => k.cajaId === cajaPareja())
  const numeroOtro = otro?.numero ?? '—'
  const ultimaConexion = formatUltimaConexionSync(ultimaConexionExitosaEn)

  const verificarAhora = async () => {
    setVerificando(true)
    try {
      await verificarConexionRemota()
    } finally {
      setVerificando(false)
    }
  }

  return (
    <div
      className={`flex flex-col gap-2 rounded-2xl border-2 px-5 py-4 ${
        remotoDisponible ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'
      }`}
    >
      <div className="flex items-center gap-2">
        <span className={`h-3 w-3 shrink-0 rounded-full ${remotoDisponible ? 'bg-green-500' : 'bg-red-500'}`} />
        <p className={`text-base font-bold ${remotoDisponible ? 'text-green-700' : 'text-red-700'}`}>
          {remotoDisponible
            ? t('admin.syncEstadoOk', { numero: numeroOtro })
            : t('admin.syncEstadoFalla', { numero: numeroOtro })}
        </p>
      </div>
      <p className="text-sm text-wood-500">
        {ultimaConexion ? t('admin.syncUltimaConexion', { fecha: ultimaConexion }) : t('admin.syncSinConexionPrevia')}
      </p>
      <button
        type="button"
        onClick={verificarAhora}
        disabled={verificando}
        className="self-start rounded-xl bg-wood-900 px-4 py-2 text-sm font-bold text-cream-50 transition-transform active:scale-95 disabled:opacity-60"
      >
        {verificando ? t('admin.syncVerificando') : t('admin.syncVerificarAhora')}
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: estado de envíos de venta a AWS (enviados / pendientes).     */
/* ------------------------------------------------------------------ */

function formatFechaHoraAdmin(iso: string): string {
  return new Date(iso).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'medium' })
}

/**
 * Muestra el estado de `services/awsVentas.ts`: qué ventas ya se confirmaron
 * recibidas por nuestro backend en AWS y cuáles siguen pendientes (con su
 * último error y cuántos intentos automáticos llevan), con un botón de
 * reenvío manual por cada pendiente (`reenviarVentaAwsManual`). Se refresca
 * leyendo de nuevo `obtenerResumenAwsVentas()` cada vez que el operador entra
 * a este panel o presiona "Reenviar" — no hay suscripción reactiva porque el
 * estado vive en `localStorage`, no en un store.
 */
function PanelAwsVentas() {
  const { t } = useLanguage()
  const [resumen, setResumen] = useState(() => obtenerResumenAwsVentas())
  const [reenviando, setReenviando] = useState<string | null>(null)
  // Confirmación antes de vaciar la cola de pendientes (ver
  // `limpiarAwsPendientes` en `services/awsVentas.ts`): mismo patrón que
  // `mostrarConfirmacion` del cierre de caja más arriba en este archivo —
  // un simple booleano alcanza porque la acción no depende de "cuál" item,
  // sino de la cola completa.
  const [confirmarLimpiar, setConfirmarLimpiar] = useState(false)

  const refrescar = () => setResumen(obtenerResumenAwsVentas())

  const reenviar = async (ventaId: string) => {
    setReenviando(ventaId)
    try {
      await reenviarVentaAwsManual(ventaId)
    } finally {
      setReenviando(null)
      refrescar()
    }
  }

  const reenviarCancelacion = async (ventaId: string) => {
    setReenviando(`c:${ventaId}`)
    try {
      await reenviarCancelacionAwsManual(ventaId)
    } finally {
      setReenviando(null)
      refrescar()
    }
  }

  const limpiarPendientes = () => {
    limpiarAwsPendientes()
    setConfirmarLimpiar(false)
    refrescar()
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-wood-900">{t('admin.awsVentasTitle')}</h2>
        <div className="flex items-center gap-2">
          {resumen.pendientes.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmarLimpiar(true)}
              className="rounded-full bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 transition-transform active:scale-95"
            >
              {t('admin.awsVentasLimpiar')}
            </button>
          )}
          <button
            type="button"
            onClick={refrescar}
            className="rounded-full bg-wood-100 px-4 py-2 text-sm font-semibold text-wood-700 transition-transform active:scale-95"
          >
            {t('admin.awsVentasRefrescar')}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
          {t('admin.awsVentasPendientesTitle', { cantidad: String(resumen.pendientes.length) })}
        </h3>
        {resumen.pendientes.length === 0 ? (
          <p className="text-sm text-wood-500">{t('admin.awsVentasPendientesVacio')}</p>
        ) : (
          <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
            {resumen.pendientes.map((item: EnvioAwsPendiente) => (
              <div key={item.ventaId} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono font-bold text-wood-900">#{item.ventaId}</span>
                  <span
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
                      item.agotado ? 'bg-red-100 text-red-700' : 'bg-yellow-100 text-yellow-700'
                    }`}
                  >
                    {item.agotado
                      ? t('admin.awsVentasAgotado')
                      : t('admin.awsVentasIntentos', { intentos: String(item.intentos) })}
                  </span>
                </div>
                <p className="text-xs text-wood-500">{item.ultimoError}</p>
                {!item.agotado && (
                  <p className="text-xs text-wood-400">
                    {t('admin.awsVentasProximoIntento', { fecha: formatFechaHoraAdmin(item.proximoIntentoEn) })}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => reenviar(item.ventaId)}
                  disabled={reenviando === item.ventaId}
                  className="self-start rounded-xl bg-brand-red px-4 py-2 text-sm font-bold text-white transition-transform active:scale-95 disabled:opacity-60"
                >
                  {reenviando === item.ventaId ? t('admin.awsVentasReenviando') : t('admin.awsVentasReenviar')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {resumen.cancelacionesPendientes.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
            {t('admin.awsCancelacionesPendientesTitle', { cantidad: String(resumen.cancelacionesPendientes.length) })}
          </h3>
          <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
            {resumen.cancelacionesPendientes.map((item: EnvioCancelacionAwsPendiente) => (
              <div key={item.ventaId} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono font-bold text-wood-900">#{item.ventaId}</span>
                  <span
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
                      item.agotado ? 'bg-red-100 text-red-700' : 'bg-yellow-100 text-yellow-700'
                    }`}
                  >
                    {item.agotado
                      ? t('admin.awsVentasAgotado')
                      : t('admin.awsVentasIntentos', { intentos: String(item.intentos) })}
                  </span>
                </div>
                <p className="text-xs text-wood-500">{item.ultimoError}</p>
                {!item.agotado && (
                  <p className="text-xs text-wood-400">
                    {t('admin.awsVentasProximoIntento', { fecha: formatFechaHoraAdmin(item.proximoIntentoEn) })}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => reenviarCancelacion(item.ventaId)}
                  disabled={reenviando === `c:${item.ventaId}`}
                  className="self-start rounded-xl bg-brand-red px-4 py-2 text-sm font-bold text-white transition-transform active:scale-95 disabled:opacity-60"
                >
                  {reenviando === `c:${item.ventaId}` ? t('admin.awsVentasReenviando') : t('admin.awsVentasReenviar')}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
          {t('admin.awsVentasEnviadosTitle', { cantidad: String(resumen.enviados.length) })}
        </h3>
        {resumen.enviados.length === 0 ? (
          <p className="text-sm text-wood-500">{t('admin.awsVentasEnviadosVacio')}</p>
        ) : (
          <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
            {resumen.enviados.map((item) => (
              <div key={item.ventaId} className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="font-mono font-semibold text-wood-900">#{item.ventaId}</span>
                <span className="text-xs text-wood-500">{formatFechaHoraAdmin(item.enviadoEn)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {confirmarLimpiar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl bg-white p-6 text-center shadow-2xl">
            <h2 className="text-xl font-bold text-wood-900">{t('admin.awsVentasLimpiarConfirmarTitulo')}</h2>
            <p className="text-base text-wood-600">
              {t('admin.awsVentasLimpiarConfirmarMensaje', { cantidad: String(resumen.pendientes.length) })}
            </p>
            <div className="flex w-full flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={limpiarPendientes}
                className="w-full rounded-2xl bg-brand-red py-4 text-base font-bold text-white transition-transform active:scale-98"
              >
                {t('admin.awsVentasLimpiarConfirmarSi')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmarLimpiar(false)}
                className="w-full rounded-2xl bg-wood-100 py-4 text-base font-bold text-wood-800 transition-transform active:scale-98"
              >
                {t('admin.awsVentasLimpiarConfirmarNo')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Panel: trazabilidad de pedidos enviados a Codisa (enviados /        */
/* pendientes), con código de error, JSON exacto y reenvío manual.     */
/* ------------------------------------------------------------------ */

/**
 * Muestra el estado de `services/wsdf.ts` (integración con Codisa,
 * `df_api.php?action=orden`): qué pedidos ya confirmó Codisa recibidos y
 * cuáles quedaron pendientes, con la categoría/código de error recibido
 * (`EnvioCodisaPendiente.categoriaError`), el mensaje descriptivo, y el JSON
 * exacto que se intentó enviar (visible con "Ver JSON"), más un botón de
 * reenvío manual por cada pendiente (`reenviarOrdenCodisaManual`). A
 * diferencia de `PanelAwsVentas`, Codisa no tiene reintento automático en
 * segundo plano (ver comentario de archivo en `wsdf.ts`), así que no hay
 * noción de "agotado" ni tope de intentos — sólo cuántas veces se ha
 * reintentado hasta ahora.
 */
function PanelCodisaOrdenes() {
  const { t } = useLanguage()
  const [resumen, setResumen] = useState(() => obtenerResumenCodisaOrdenes())
  const [reenviando, setReenviando] = useState<string | null>(null)
  const [jsonVisible, setJsonVisible] = useState<string | null>(null)
  // Confirmación antes de vaciar la cola de pendientes (ver
  // `limpiarCodisaPendientes` en `services/wsdf.ts`): ADVERTENCIA, a
  // diferencia del equivalente en `PanelAwsVentas`, acá el payload es la
  // ÚNICA copia del pedido de factura electrónica — el mensaje de
  // confirmación (`admin.codisaOrdenesLimpiarConfirmarMensaje`) deja ese
  // riesgo explícito antes de permitir la acción.
  const [confirmarLimpiar, setConfirmarLimpiar] = useState(false)
  const [anulaciones, setAnulaciones] = useState(() => obtenerAnulacionesCodisaPendientes())
  const [numerosManuales, setNumerosManuales] = useState<Record<string, string>>({})
  const [reenviandoAnulacion, setReenviandoAnulacion] = useState<string | null>(null)
  const [errorAnulacion, setErrorAnulacion] = useState<Record<string, string>>({})

  const refrescar = () => {
    setResumen(obtenerResumenCodisaOrdenes())
    setAnulaciones(obtenerAnulacionesCodisaPendientes())
  }

  const reenviarAnulacion = async (ventaId: string, numeroManual?: string) => {
    setReenviandoAnulacion(ventaId)
    try {
      const error = await enviarAnulacionCodisaManual(ventaId, numeroManual)
      setErrorAnulacion((prev) => {
        const { [ventaId]: _quitado, ...resto } = prev
        return error ? { ...resto, [ventaId]: error } : resto
      })
    } finally {
      setReenviandoAnulacion(null)
      refrescar()
    }
  }

  const reenviar = async (ventaId: string) => {
    setReenviando(ventaId)
    try {
      await reenviarOrdenCodisaManual(ventaId)
    } finally {
      setReenviando(null)
      refrescar()
    }
  }

  const alternarJson = (ventaId: string) => {
    setJsonVisible((actual) => (actual === ventaId ? null : ventaId))
  }

  const limpiarPendientes = () => {
    limpiarCodisaPendientes()
    setConfirmarLimpiar(false)
    refrescar()
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-wood-900">{t('admin.codisaOrdenesTitle')}</h2>
        <div className="flex items-center gap-2">
          {resumen.pendientes.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmarLimpiar(true)}
              className="rounded-full bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 transition-transform active:scale-95"
            >
              {t('admin.codisaOrdenesLimpiar')}
            </button>
          )}
          <button
            type="button"
            onClick={refrescar}
            className="rounded-full bg-wood-100 px-4 py-2 text-sm font-semibold text-wood-700 transition-transform active:scale-95"
          >
            {t('admin.awsVentasRefrescar')}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
          {t('admin.codisaOrdenesPendientesTitle', { cantidad: String(resumen.pendientes.length) })}
        </h3>
        {resumen.pendientes.length === 0 ? (
          <p className="text-sm text-wood-500">{t('admin.codisaOrdenesPendientesVacio')}</p>
        ) : (
          <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
            {resumen.pendientes.map((item: EnvioCodisaPendiente) => (
              <div key={item.ventaId} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono font-bold text-wood-900">#{item.ventaId}</span>
                  <span className="shrink-0 rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-700">
                    {item.categoriaError}
                  </span>
                </div>
                <p className="text-xs text-wood-500">{item.ultimoError}</p>
                <p className="text-xs text-wood-400">
                  {t('admin.codisaOrdenesUltimoIntento', { fecha: formatFechaHoraAdmin(item.ultimoIntentoEn) })}
                  {' · '}
                  {t('admin.codisaOrdenesIntentos', { intentos: String(item.intentos) })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => reenviar(item.ventaId)}
                    disabled={reenviando === item.ventaId}
                    className="self-start rounded-xl bg-brand-red px-4 py-2 text-sm font-bold text-white transition-transform active:scale-95 disabled:opacity-60"
                  >
                    {reenviando === item.ventaId ? t('admin.awsVentasReenviando') : t('admin.awsVentasReenviar')}
                  </button>
                  <button
                    type="button"
                    onClick={() => alternarJson(item.ventaId)}
                    className="self-start rounded-xl bg-wood-100 px-4 py-2 text-sm font-bold text-wood-700 transition-transform active:scale-95"
                  >
                    {jsonVisible === item.ventaId ? t('admin.codisaOrdenesOcultarJson') : t('admin.codisaOrdenesVerJson')}
                  </button>
                </div>
                {jsonVisible === item.ventaId && (
                  <pre className="max-h-64 overflow-auto rounded-lg bg-wood-950 p-3 text-xs text-cream-50">
                    {JSON.stringify(item.payload, null, 2)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {anulaciones.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
            {t('admin.codisaAnulacionesPendientesTitle', { cantidad: String(anulaciones.length) })}
          </h3>
          <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
            {anulaciones.map((item) => (
              <div key={item.ventaId} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono font-bold text-wood-900">#{item.ventaId}</span>
                  {item.noTransaMov && <span className="font-mono text-xs text-wood-500">{item.noTransaMov}</span>}
                </div>
                <p className="text-xs text-wood-500">{errorAnulacion[item.ventaId] ?? item.ultimoError}</p>
                {item.noTransaMov ? (
                  <button
                    type="button"
                    onClick={() => reenviarAnulacion(item.ventaId)}
                    disabled={reenviandoAnulacion === item.ventaId}
                    className="self-start rounded-xl bg-brand-red px-4 py-2 text-sm font-bold text-white transition-transform active:scale-95 disabled:opacity-60"
                  >
                    {reenviandoAnulacion === item.ventaId ? t('admin.awsVentasReenviando') : t('admin.awsVentasReenviar')}
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={numerosManuales[item.ventaId] ?? ''}
                      onChange={(e) => setNumerosManuales((prev) => ({ ...prev, [item.ventaId]: e.target.value }))}
                      placeholder={t('admin.codisaAnulacionNumero')}
                      className="w-44 rounded-xl border border-wood-200 px-3 py-2 font-mono text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => reenviarAnulacion(item.ventaId, numerosManuales[item.ventaId] ?? '')}
                      disabled={reenviandoAnulacion === item.ventaId}
                      className="rounded-xl bg-brand-red px-4 py-2 text-sm font-bold text-white transition-transform active:scale-95 disabled:opacity-60"
                    >
                      {reenviandoAnulacion === item.ventaId ? t('admin.awsVentasReenviando') : t('admin.codisaAnulacionEnviar')}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-bold tracking-wide text-wood-500 uppercase">
          {t('admin.codisaOrdenesEnviadosTitle', { cantidad: String(resumen.enviados.length) })}
        </h3>
        {resumen.enviados.length === 0 ? (
          <p className="text-sm text-wood-500">{t('admin.codisaOrdenesEnviadosVacio')}</p>
        ) : (
          <div className="flex flex-col divide-y divide-wood-100 rounded-xl bg-white shadow-sm shadow-wood-900/5">
            {resumen.enviados.map((item) => (
              <div key={item.ventaId} className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="font-mono font-semibold text-wood-900">#{item.ventaId}</span>
                <span className="text-xs text-wood-500">{formatFechaHoraAdmin(item.enviadoEn)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {confirmarLimpiar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl bg-white p-6 text-center shadow-2xl">
            <h2 className="text-xl font-bold text-wood-900">{t('admin.codisaOrdenesLimpiarConfirmarTitulo')}</h2>
            <p className="text-base text-wood-600">
              {t('admin.codisaOrdenesLimpiarConfirmarMensaje', { cantidad: String(resumen.pendientes.length) })}
            </p>
            <div className="flex w-full flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={limpiarPendientes}
                className="w-full rounded-2xl bg-brand-red py-4 text-base font-bold text-white transition-transform active:scale-98"
              >
                {t('admin.codisaOrdenesLimpiarConfirmarSi')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmarLimpiar(false)}
                className="w-full rounded-2xl bg-wood-100 py-4 text-base font-bold text-wood-800 transition-transform active:scale-98"
              >
                {t('admin.codisaOrdenesLimpiarConfirmarNo')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
