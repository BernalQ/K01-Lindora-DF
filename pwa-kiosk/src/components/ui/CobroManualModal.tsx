import { useEffect, useState } from 'react'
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

/**
 * Pop-up del COBRO MANUAL de los kioskos sin datáfono (K003/K004, ver
 * `services/cobroManual.ts`): elegir efectivo, SINPE Móvil (pide el celular)
 * o tarjeta (pide los últimos 4 dígitos). Esos kioskos NO son táctiles y se
 * operan con teclado físico, así que no hay teclado en pantalla: sólo un
 * campo de texto con el foco puesto de inmediato, que acepta únicamente
 * dígitos. Atajos: 1/2/3 eligen el método en el menú, Enter confirma y Esc
 * regresa (o cancela desde el menú). Nada se guarda hasta confirmar.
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

  const confirmar = () => {
    if (paso === 'efectivo') onConfirmar({ metodoPago: 'efectivo' })
    else if (paso === 'sinpe' && completo) onConfirmar({ metodoPago: 'sinpe', telefonoSinpe: digitos })
    else if (paso === 'tarjeta' && completo) onConfirmar({ metodoPago: 'tarjeta', tarjetaUltimos4: digitos })
  }

  // Atajos de teclado (ver doc del componente). Se re-registra en cada
  // render para que siempre vea el paso/dígitos vigentes.
  useEffect(() => {
    const alTeclear = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (paso === 'menu') onCancelar()
        else ir('menu')
      } else if (e.key === 'Enter') {
        if (paso === 'menu') return
        e.preventDefault()
        confirmar()
      } else if (paso === 'menu' && ['1', '2', '3'].includes(e.key)) {
        // preventDefault: si no, el dígito se "escribe" también en el campo que acaba de recibir el foco.
        e.preventDefault()
        ir(e.key === '1' ? 'efectivo' : e.key === '2' ? 'sinpe' : 'tarjeta')
      }
    }
    window.addEventListener('keydown', alTeclear)
    return () => window.removeEventListener('keydown', alTeclear)
  })

  const botonOpcion =
    'w-full rounded-2xl bg-wood-900 py-4 text-lg font-bold text-cream-50 shadow-md shadow-wood-900/10 transition-transform active:scale-98'
  const botonSecundario =
    'w-full rounded-2xl bg-wood-100 py-3 text-base font-bold text-wood-800 transition-transform active:scale-98'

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
              {t('cobroManual.efectivo')} <span className="text-sm font-normal opacity-60">[1]</span>
            </button>
            <button type="button" onClick={() => ir('sinpe')} className={botonOpcion}>
              {t('cobroManual.sinpe')} <span className="text-sm font-normal opacity-60">[2]</span>
            </button>
            <button type="button" onClick={() => ir('tarjeta')} className={botonOpcion}>
              {t('cobroManual.tarjeta')} <span className="text-sm font-normal opacity-60">[3]</span>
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
            <input
              autoFocus
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={maximo}
              value={digitos}
              // Las teclas que no son dígitos se bloquean ANTES de llegar al campo (así
              // no hace falta "revertirlas" en `onChange`, que con tecleo rápido
              // podía comerse el dígito siguiente); `onChange` sigue limpiando por si
              // se pega texto.
              onKeyDown={(e) => {
                if (e.key.length === 1 && !/\d/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault()
              }}
              onChange={(e) => setDigitos(e.target.value.replace(/\D/g, '').slice(0, maximo))}
              placeholder={'•'.repeat(maximo)}
              aria-label={paso === 'sinpe' ? t('cobroManual.sinpe') : t('cobroManual.tarjeta')}
              className="h-14 w-full rounded-xl border-2 border-wood-200 bg-cream-50 text-center font-mono text-3xl font-bold tracking-widest text-wood-900 outline-none placeholder:text-wood-300 focus:border-brand-red"
            />
            <p className="text-xs text-wood-400">{t('cobroManual.ayudaTeclado')}</p>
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
