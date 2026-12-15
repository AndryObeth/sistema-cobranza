import { useState, useEffect } from 'react'
import api from '../../api.js'
import { numeroALetras } from '../../utils/numeroALetras.js'
import { imprimirReciboHoja, imprimirReciboTicket, compartirRecibo, folioRecibo, formaDePago } from '../../utils/reciboDeposito.js'

// Cortes → Depósitos: recibos de dinero recibido con folio consecutivo.
// Reemplaza el talonario físico. Solo administrador.

const fmt = n => `$${parseFloat(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const hoyISO = () => new Date().toLocaleDateString('sv-SE')
const FORM_VACIO = { recibido_de: '', ruta: '', efectivo: '', transferencias: [], concepto: '', fecha: hoyISO() }
const num = v => parseFloat(v) || 0
const INPUT = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500'

const fechaCorta = f => new Date(f).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Mexico_City' })

const popupBloqueado = () => alert('El navegador bloqueó la ventana emergente. Habilítala para imprimir el recibo.')

function BotonesImprimir({ r, chico }) {
  const cls = chico
    ? 'text-xs px-2 py-1 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-lg font-medium'
    : 'text-sm px-3 py-2 bg-white border border-blue-300 hover:bg-blue-50 text-blue-800 rounded-lg font-semibold'
  return (
    <div className="flex gap-2 flex-wrap">
      <button type="button" className={cls} onClick={() => imprimirReciboHoja(r).catch(popupBloqueado)}>📄 Hoja</button>
      <button type="button" className={cls} onClick={() => imprimirReciboTicket(r).catch(popupBloqueado)}>🧾 Ticket</button>
      {'share' in navigator && <button type="button" className={cls} onClick={() => compartirRecibo(r)}>📲 RawBT</button>}
    </div>
  )
}

export default function TabDepositos() {
  const [recibos, setRecibos] = useState([])
  const [cargando, setCargando] = useState(true)
  const [busqueda, setBusqueda] = useState('')
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [cobradores, setCobradores] = useState([])

  const [form, setForm] = useState(FORM_VACIO)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [recienCreado, setRecienCreado] = useState(null)

  const [cancelando, setCancelando] = useState(null) // recibo a cancelar
  const [motivo, setMotivo] = useState('')
  const [errorCancelar, setErrorCancelar] = useState('')

  const cargar = async () => {
    setCargando(true)
    try {
      const res = await api.get('/depositos', { params: { q: busqueda.trim() || undefined, desde: desde || undefined, hasta: hasta || undefined } })
      setRecibos(res.data)
    } catch {
      setRecibos([])
    } finally {
      setCargando(false)
    }
  }

  useEffect(() => {
    // Los depósitos son de cobranza: solo cobradores y supervisor aparecen para elegir
    api.get('/usuarios')
      .then(r => setCobradores(r.data
        .filter(u => u.activo && ['cobrador', 'supervisor_cobranza'].includes(u.rol))
        .sort((a, b) => (a.rol === b.rol ? 0 : a.rol === 'cobrador' ? -1 : 1) || a.nombre.localeCompare(b.nombre))
        .map(u => ({ nombre: u.nombre.trim(), rutas: u.rutas_asignadas || [], supervisor: u.rol === 'supervisor_cobranza' }))))
      .catch(() => {})
  }, [])

  // Búsqueda con pequeña espera para no pedir en cada tecla
  useEffect(() => {
    const t = setTimeout(cargar, 300)
    return () => clearTimeout(t)
  }, [busqueda, desde, hasta])

  const rutasCobrador = cobradores.find(c => c.nombre === form.recibido_de)?.rutas || []
  const elegirCobrador = (nombre) => {
    const rutas = cobradores.find(c => c.nombre === nombre)?.rutas || []
    // Una sola ruta: se pone sola; varias: se elige; ninguna: se puede escribir
    setForm(f => ({ ...f, recibido_de: nombre, ruta: rutas.length === 1 ? rutas[0] : '' }))
  }

  const transferenciasLlenas = form.transferencias.filter(t => num(t.monto) > 0 || t.referencia.trim())
  const importeNum = Math.round((num(form.efectivo) + transferenciasLlenas.reduce((s, t) => s + num(t.monto), 0)) * 100) / 100
  const cambiarTransf = (i, campo, valor) => setForm(f => ({ ...f, transferencias: f.transferencias.map((t, j) => j === i ? { ...t, [campo]: valor } : t) }))

  const guardar = async () => {
    if (!form.recibido_de.trim()) { setError('Elige quién entrega el dinero'); return }
    if (!form.ruta.trim()) { setError('Elige la ruta'); return }
    if (num(form.efectivo) < 0) { setError('El efectivo no puede ser negativo'); return }
    if (transferenciasLlenas.some(t => num(t.monto) <= 0)) { setError('Cada transferencia necesita su monto'); return }
    if (importeNum <= 0) { setError('Captura el efectivo y/o las transferencias'); return }
    if (!form.concepto.trim()) { setError('Escribe el concepto'); return }
    setGuardando(true)
    setError('')
    try {
      const res = await api.post('/depositos', {
        recibido_de: form.recibido_de, ruta: form.ruta, concepto: form.concepto, fecha: form.fecha,
        efectivo: num(form.efectivo),
        transferencias: transferenciasLlenas.map(t => ({ monto: num(t.monto), referencia: t.referencia.trim() })),
      })
      setRecienCreado(res.data)
      setRecibos(prev => [res.data, ...prev])
      setForm({ ...FORM_VACIO, fecha: hoyISO() })
    } catch (err) {
      setError(err.response?.data?.error || 'Error al guardar el recibo')
    } finally {
      setGuardando(false)
    }
  }

  const confirmarCancelar = async () => {
    if (!motivo.trim()) { setErrorCancelar('Escribe el motivo'); return }
    try {
      const res = await api.put(`/depositos/${cancelando.id_recibo}/cancelar`, { motivo })
      setRecibos(prev => prev.map(r => r.id_recibo === res.data.id_recibo ? res.data : r))
      if (recienCreado?.id_recibo === res.data.id_recibo) setRecienCreado(null)
      setCancelando(null)
    } catch (err) {
      setErrorCancelar(err.response?.data?.error || 'Error al cancelar')
    }
  }

  const vigentes = recibos.filter(r => !r.cancelado)
  const total = vigentes.reduce((s, r) => s + parseFloat(r.importe), 0)
  // Recibos viejos (sin forma de pago) no se pueden separar
  const totalEfectivo = vigentes.reduce((s, r) => s + num(r.monto_efectivo), 0)
  const totalTransf = vigentes.reduce((s, r) => s + (r.transferencias || []).reduce((a, t) => a + num(t.monto), 0), 0)

  return (
    <div className="space-y-6">
      {/* Nuevo recibo */}
      <div className="bg-white rounded-2xl shadow p-5">
        <h2 className="font-bold text-gray-800 mb-1">Nuevo recibo de depósito</h2>
        <p className="text-xs text-gray-500 mb-4">El folio se asigna solo al guardar. Después puedes imprimirlo en hoja (original y copia) o en ticket.</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1">He recibido de (cobrador o supervisor)</label>
            <select value={form.recibido_de} onChange={e => elegirCobrador(e.target.value)} className={`${INPUT} bg-white`}>
              <option value="">— Elige quién entrega —</option>
              {cobradores.map(c => <option key={c.nombre} value={c.nombre}>{c.nombre}{c.supervisor ? ' · Supervisor' : ''}{c.rutas.length ? ` · Ruta ${c.rutas.join(', ')}` : ''}</option>)}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1">Ruta</label>
            {rutasCobrador.length > 1 ? (
              <select value={form.ruta} onChange={e => setForm(f => ({ ...f, ruta: e.target.value }))} className={`${INPUT} bg-white`}>
                <option value="">— Elige la ruta —</option>
                {rutasCobrador.map(r => <option key={r} value={r}>Ruta {r}</option>)}
              </select>
            ) : (
              <input value={form.ruta} onChange={e => setForm(f => ({ ...f, ruta: e.target.value.toUpperCase() }))}
                placeholder="Se llena al elegir el cobrador" className={INPUT} />
            )}
          </div>
          <div className="sm:col-span-2 border border-gray-200 rounded-xl p-3 space-y-2">
            <p className="text-sm font-medium text-gray-700">Forma de pago</p>
            <div className="flex items-center gap-2">
              <span className="w-28 shrink-0 text-sm text-gray-700">💵 Efectivo</span>
              <input type="number" step="0.01" min="0" inputMode="decimal" value={form.efectivo}
                onChange={e => setForm(f => ({ ...f, efectivo: e.target.value }))} placeholder="0.00" className={INPUT} />
            </div>
            {form.transferencias.map((t, i) => (
              <div key={i} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <span className="w-28 shrink-0 text-sm text-gray-700">🏦 Transferencia</span>
                <input type="number" step="0.01" min="0" inputMode="decimal" value={t.monto}
                  onChange={e => cambiarTransf(i, 'monto', e.target.value)} placeholder="Monto" className={`${INPUT} sm:w-32`} />
                <input value={t.referencia} onChange={e => cambiarTransf(i, 'referencia', e.target.value)}
                  placeholder="Referencia (ej. cuenta 74-C, quién la hizo)" className={`${INPUT} flex-1 min-w-0`} />
                <button type="button" onClick={() => setForm(f => ({ ...f, transferencias: f.transferencias.filter((_, j) => j !== i) }))}
                  className="text-red-500 hover:text-red-700 text-lg px-1" title="Quitar">✕</button>
              </div>
            ))}
            <button type="button" onClick={() => setForm(f => ({ ...f, transferencias: [...f.transferencias, { monto: '', referencia: '' }] }))}
              className="text-sm text-blue-700 hover:text-blue-900 font-medium">+ Agregar transferencia</button>
            <p className="text-sm text-gray-800 border-t border-gray-100 pt-2">Importe total: <span className="font-bold">{fmt(importeNum)}</span></p>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1">Fecha</label>
            <input type="date" value={form.fecha} max={hoyISO()} onChange={e => setForm(f => ({ ...f, fecha: e.target.value }))} className={INPUT} />
          </div>
          {importeNum > 0 && (
            <p className="sm:col-span-2 text-xs text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
              <span className="font-semibold">Cantidad con letra:</span> {numeroALetras(importeNum)}
            </p>
          )}
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1">En concepto de</label>
            <textarea rows={2} value={form.concepto} onChange={e => setForm(f => ({ ...f, concepto: e.target.value }))}
              placeholder="Ej. Cobranza del lunes" className={`${INPUT} resize-none`} />
          </div>
        </div>
        {error && <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2 mt-3">{error}</p>}
        <button onClick={guardar} disabled={guardando}
          className="mt-4 w-full sm:w-auto px-6 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white py-2.5 rounded-xl font-semibold text-sm transition">
          {guardando ? 'Guardando...' : 'Guardar recibo'}
        </button>

        {recienCreado && (
          <div className="mt-4 bg-green-50 border border-green-300 rounded-xl p-4">
            <p className="text-sm text-green-800 font-semibold mb-2">
              ✅ Recibo N° {folioRecibo(recienCreado.id_recibo)} guardado — {fmt(recienCreado.importe)} de {recienCreado.recibido_de}{recienCreado.ruta ? ` (Ruta ${recienCreado.ruta})` : ''}
            </p>
            <BotonesImprimir r={recienCreado} />
          </div>
        )}
      </div>

      {/* Historial */}
      <div className="bg-white rounded-2xl shadow p-5">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
          <h2 className="font-bold text-gray-800">Recibos</h2>
          <p className="text-sm text-gray-600">
            {vigentes.length} recibo{vigentes.length !== 1 ? 's' : ''} · <span className="font-semibold text-gray-800">{fmt(total)}</span>
            {(totalEfectivo > 0 || totalTransf > 0) && (
              <span className="block text-xs text-gray-500 text-right">💵 {fmt(totalEfectivo)} · 🏦 {fmt(totalTransf)}</span>
            )}
          </p>
        </div>
        <div className="grid sm:grid-cols-3 gap-2 mb-4">
          <input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Buscar folio, nombre o concepto" className={INPUT} />
          <input type="date" value={desde} onChange={e => setDesde(e.target.value)} className={INPUT} title="Desde" />
          <input type="date" value={hasta} onChange={e => setHasta(e.target.value)} className={INPUT} title="Hasta" />
        </div>

        {cargando ? (
          <p className="text-center text-gray-400 py-10 text-sm">Cargando...</p>
        ) : recibos.length === 0 ? (
          <p className="text-center text-gray-400 py-10 text-sm">No hay recibos{busqueda || desde || hasta ? ' con ese filtro' : ' todavía'}</p>
        ) : (
          <div className="divide-y divide-gray-100">
            {recibos.map(r => (
              <div key={r.id_recibo} className={`py-3 flex flex-col sm:flex-row sm:items-center gap-2 ${r.cancelado ? 'opacity-60' : ''}`}>
                <div className="flex items-start gap-3 flex-1 min-w-0">
                  <span className="shrink-0 font-mono font-bold text-red-700 text-sm pt-0.5">N° {folioRecibo(r.id_recibo)}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-800">
                      <span className={r.cancelado ? 'line-through' : ''}>{fmt(r.importe)}</span> · {r.recibido_de}{r.ruta ? ` · Ruta ${r.ruta}` : ''}
                      {r.cancelado && <span className="ml-2 text-xs font-bold text-red-600">CANCELADO</span>}
                    </p>
                    <p className="text-xs text-gray-500 truncate">{fechaCorta(r.fecha)} · {r.concepto}</p>
                    {formaDePago(r).length > 0 && (
                      <p className="text-xs text-gray-600">
                        {formaDePago(r).map((f, i) => <span key={i} className="mr-2">{f.tipo === 'Efectivo' ? '💵' : '🏦'} {fmt(f.monto)}{f.referencia ? ` (${f.referencia})` : ''}</span>)}
                      </p>
                    )}
                    {r.cancelado && <p className="text-xs text-red-500">Motivo: {r.motivo_cancelacion}</p>}
                  </div>
                </div>
                <div className="flex items-center gap-2 sm:shrink-0">
                  <BotonesImprimir r={r} chico />
                  {!r.cancelado && (
                    <button type="button" onClick={() => { setCancelando(r); setMotivo(''); setErrorCancelar('') }}
                      className="text-xs text-red-500 hover:text-red-700 font-medium px-1">Cancelar</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {cancelando && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <p className="text-lg font-bold text-gray-800 mb-1">¿Cancelar recibo N° {folioRecibo(cancelando.id_recibo)}?</p>
            <p className="text-sm text-gray-500 mb-4">{fmt(cancelando.importe)} de {cancelando.recibido_de}. El folio queda registrado como cancelado (no se borra).</p>
            <input value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Motivo (ej. importe equivocado)" className={INPUT} autoFocus />
            {errorCancelar && <p className="text-red-600 text-sm mt-2">{errorCancelar}</p>}
            <div className="flex gap-3 mt-5">
              <button onClick={() => setCancelando(null)} className="flex-1 border border-gray-300 text-gray-700 py-2 rounded-xl font-medium text-sm hover:bg-gray-50">Volver</button>
              <button onClick={confirmarCancelar} className="flex-1 bg-red-600 hover:bg-red-700 text-white py-2 rounded-xl font-semibold text-sm">Cancelar recibo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
