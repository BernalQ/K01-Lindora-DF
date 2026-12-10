import { useState } from 'react'
import { useLanguage } from '../../context/useLanguage'
import { formatCRC } from '../../data/catalog'
import {
  DIGITOS_CELULAR_SINPE,
  DIGITOS_TARJETA,
  type DatosCobroManual,
} from '../../services/cobroManual'

interface CobroManualModalProps {
  total: number
  onConfirmar: (datos: DatosCobroManual) => void
  onCancelar: () => void
}

type Paso = 'menu' | 'efectivo' | 'sinpe' | 'tarjeta'

const TECLAS = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

/**
 * Pop-up del COBRO MANUAL de los kioskos sin datáfono (K003/K004, ver
 * `services/cobroManual.ts`): elegir efectivo, SINPE Móvil (pide el celular)
 * o tarjeta (pide los últimos 4 dígitos). Teclado numérico propio y compacto
 * (cabe en la pantalla de 1024x600 del kiosko). Nada se guarda hasta que el
 * operador confirma; "Volver" regresa al menú sin cobrar.
 */
export default function CobroManualModal({ total, onConfirmar, onCancelar }: CobroManualModalProps) {
  const { t } = useLanguage()
  const [paso, setPaso] = useState<Paso>('menu')
  const [digitos, setDigitos] = useState('')

  const maximo = paso === 'sinpe' ? DIGITOS_CELULAR_SINPE : DIGITOS_TARJETA
  const completo = digitos.length === maximo

  const ir = (siguiente: Paso) => {
    setDigitos('')
    setPaso(siguiente)
  }

  const agregar = (d: string) => setDigitos((actual) => (actual.length < maximo ? actual + d : actual))

  const confirmar = () => {
    if (paso === 'efectivo') onConfirmar({ metodoPago: 'efectivo' })
    else if (paso === 'sinpe' && completo) onConfirmar({ metodoPago: 'sinpe', telefonoSinpe: digitos })
    else if (paso === 'tarjeta' && completo) onConfirmar({ metodoPago: 'tarjeta', tarjetaUltimos4: digitos })
  }

  const botonOpcion =
    'w-full rounded-2xl bg-wood-900 py-4 text-lg font-bold text-cream-50 shadow-md shadow-wood-900/10 transition-transform active:scale-98'
  const botonSecundario =
    'w-full rounded-2xl bg-wood-100 py-3 text-base font-bold text-wood-800 transition-transform active:scale-98'
  const tecla =
    'flex h-12 items-center justify-center rounded-xl bg-wood-50 text-xl font-semibold text-wood-900 shadow-sm shadow-wood-900/10 active:scale-95 active:bg-wood-100'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex max-h-full w-full max-w-sm flex-col items-center gap-3 overflow-y-auto rounded-2xl bg-white p-5 text-center shadow-2xl">
        <h2 className="text-xl font-bold text-wood-900">{t('cobroManual.titulo')}</h2>
        <p className="text-sm text-wood-500">
          {t('cobroManual.total')}: <span className="font-bold text-wood-900">{formatCRC(total)}</span>
        </p>

        {paso === 'menu' && (
          <div className="flex w-full flex-col gap-2 pt-1">
            <button type="button" onClick={() => ir('efectivo')} className={botonOpcion}>
              {t('cobroManual.efectivo')}
            </button>
            <button type="button" onClick={() => ir('sinpe')} className={botonOpcion}>
              {t('cobroManual.sinpe')}
            </button>
            <button type="button" onClick={() => ir('tarjeta')} className={botonOpcion}>
              {t('cobroManual.tarjeta')}
            </button>
            <button type="button" onClick={onCancelar} className={botonSecundario}>
              {t('cobroManual.cancelar')}
            </button>
          </div>
        )}

        {paso === 'efectivo' && (
          <div className="flex w-full flex-col gap-2 pt-1">
            <p className="text-base text-wood-600">{t('cobroManual.efectivoConfirmar', { total: formatCRC(total) })}</p>
            <button type="button" onClick={confirmar} className="w-full rounded-2xl bg-brand-red py-4 text-lg font-bold text-white transition-transform active:scale-98">
              {t('cobroManual.confirmar')}
            </button>
            <button type="button" onClick={() => ir('menu')} className={botonSecundario}>
              {t('cobroManual.volver')}
            </button>
          </div>
        )}

        {(paso === 'sinpe' || paso === 'tarjeta') && (
          <div className="flex w-full flex-col gap-3 pt-1">
            <p className="text-base font-semibold text-wood-700">
              {paso === 'sinpe'
                ? t('cobroManual.sinpePregunta', { digitos: String(DIGITOS_CELULAR_SINPE) })
                : t('cobroManual.tarjetaPregunta', { digitos: String(DIGITOS_TARJETA) })}
            </p>
            <div
              aria-live="polite"
              className="flex h-14 items-center justify-center rounded-xl border-2 border-wood-200 bg-cream-50 font-mono text-3xl font-bold tracking-widest text-wood-900"
            >
              {digitos || <span className="text-wood-300">{'•'.repeat(maximo)}</span>}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {TECLAS.map((d) => (
                <button key={d} type="button" onClick={() => agregar(d)} className={tecla}>
                  {d}
                </button>
              ))}
              <button type="button" onClick={() => setDigitos('')} className={tecla} aria-label={t('cobroManual.limpiar')}>
                C
              </button>
              <button type="button" onClick={() => agregar('0')} className={tecla}>
                0
              </button>
              <button
                type="button"
                onClick={() => setDigitos((actual) => actual.slice(0, -1))}
                className={tecla}
                aria-label={t('teclado.borrar')}
              >
                ⌫
              </button>
            </div>
            <button
              type="button"
              onClick={confirmar}
              disabled={!completo}
              className="w-full rounded-2xl bg-brand-red py-4 text-lg font-bold text-white transition-transform active:scale-98 disabled:opacity-40"
            >
              {t('cobroManual.confirmar')}
            </button>
            <button type="button" onClick={() => ir('menu')} className={botonSecundario}>
              {t('cobroManual.volver')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
