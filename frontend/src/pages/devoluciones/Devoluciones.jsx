import { useState, useEffect, useMemo } from 'react'
import Layout from '../../components/Layout.jsx'
import api from '../../api.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { incluyeTexto, empiezaCon } from '../../utils/texto.js'
import { imprimirControlDevoluciones } from '../../utils/controlDevoluciones.js'
import { compartirTicketDevolucion, folioDevolucion } from '../../utils/ticketDevolucion.js'

// Control de devoluciones (solo admin). El cobrador/supervisor la reporta en
// Cobranza (la cuenta se cancela al instante); aquí se sigue hasta que la
// mercancía regresa: quién tiene la tarjeta (jefe de grupo), con qué promotor,
// cuántos días lleva, y se imprime el formato para firmar.
// El jefe de grupo entra en solo lectura y ve solo las suyas (jefe o promotor).

const fmt = (n) => `$${parseFloat(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
const hoyISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const fmtFecha = f => f ? new Date(f).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', year: 'numeric' }) : '—'
const DIA_MS = 86400000
const diasDesde = f => Math.max(0, Math.floor((Date.now() - new Date(f).getTime()) / DIA_MS))

const TABS = [
  { id: 'pendiente',  label: 'Pendientes' },
  { id: 'recibida',   label: 'Recibidas' },
  { id: 'no_procede', label: 'No procedieron' },
  { id: 'todas',      label: 'Todas' },
]
const MERCANCIA = { completa: '✅ Completa', incompleta: '⚠️ Incompleta', danada: '🔧 Dañada' }
const ESTADO_CHIP = {
  pendiente:  'bg-orange-100 text-orange-700',
  recibida:   'bg-green-100 text-green-700',
  no_procede: 'bg-gray-200 text-gray-600',
}
const ESTADO_TXT = { pendiente: 'Pendiente', recibida: 'Recibida', no_procede: 'No procedió' }
const MOTIVOS = ['Producto no funciona / defectuoso', 'No era lo que pidió', 'Cliente ya no lo quiere', 'Cliente no puede pagar', 'Mala paga / no quiere pagar', 'Otro']

function chipDias(d) {
  if (d >= 7) return 'bg-red-600 text-white'
  if (d >= 3) return 'bg-amber-100 text-amber-800'
  return 'bg-gray-100 text-gray-600'
}

export default function Devoluciones() {
  const { usuario } = useAuth()
  const esAdmin = usuario?.rol === 'administrador'
  const [lista, setLista] = useState([])
  const [usuarios, setUsuarios] = useState([])
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('pendiente')
  const [busqueda, setBusqueda] = useState('')
  const [filtroJefe, setFiltroJefe] = useState('')
  const [recibiendo, setRecibiendo] = useState(null)
  const [noProcede, setNoProcede] = useState(null)
  const [guardandoAsignacion, setGuardandoAsignacion] = useState(null)
  const [registrando, setRegistrando] = useState(false)
  const [mandandoMP, setMandandoMP] = useState(null)

  // Las respuestas de PUT no traen en_mp: se conserva el que ya tenía
  const reemplazar = (act) => setLista(prev => prev.map(x => x.id_devolucion === act.id_devolucion ? { ...act, en_mp: act.en_mp ?? x.en_mp } : x))

  const cargar = async () => {
    setError('')
    try {
      const r = await api.get('/devoluciones', { params: { estado: 'todas' }, timeout: 20000 })
      setLista(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudieron cargar las devoluciones')
    } finally {
      setCargando(false)
    }
  }

  useEffect(() => {
    cargar()
    if (esAdmin) api.get('/usuarios').then(r => setUsuarios(r.data)).catch(() => {})
  }, [])

  const avisarCambio = () => window.dispatchEvent(new Event('devoluciones-actualizadas'))

  const jefes = useMemo(() => usuarios.filter(u => u.rol === 'jefe_camioneta' && u.activo !== false), [usuarios])
  const promotores = useMemo(() => usuarios.filter(u => ['vendedor', 'jefe_camioneta'].includes(u.rol) && u.activo !== false), [usuarios])

  // Jefes que aparecen en la lista (para el filtro), aunque ya estén inactivos
  const jefesEnLista = useMemo(() => {
    const m = new Map()
    lista.forEach(d => { if (d.jefe_grupo) m.set(d.jefe_grupo.id_usuario, d.jefe_grupo.nombre.trim()) })
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'))
  }, [lista])

  const filtradas = useMemo(() => {
    const q = busqueda.trim()
    return lista.filter(d => {
      if (tab !== 'todas' && d.estado !== tab) return false
      if (filtroJefe === 'sin' && d.jefe_grupo) return false
      if (filtroJefe && filtroJefe !== 'sin' && String(d.jefe_grupo?.id_usuario) !== filtroJefe) return false
      if (!q) return true
      return (/\d/.test(q) && empiezaCon(d.numero_cuenta, q)) ||
        incluyeTexto(d.nombre_cliente, q) || incluyeTexto(d.producto, q) || incluyeTexto(d.direccion, q)
    }).sort((a, b) => a.estado === 'pendiente' && b.estado === 'pendiente'
      ? new Date(a.fecha_ingreso) - new Date(b.fecha_ingreso)   // pendientes: la más vieja primero
      : new Date(b.fecha_ingreso) - new Date(a.fecha_ingreso))
  }, [lista, tab, filtroJefe, busqueda])

  const conteo = useMemo(() => {
    const c = { pendiente: 0, recibida: 0, no_procede: 0, todas: lista.length, atrasadas: 0 }
    lista.forEach(d => {
      c[d.estado]++
      if (d.estado === 'pendiente' && diasDesde(d.fecha_ingreso) >= 7) c.atrasadas++
    })
    return c
  }, [lista])

  const asignar = async (d, campo, valor) => {
    setGuardandoAsignacion(d.id_devolucion)
    try {
      const r = await api.put(`/devoluciones/${d.id_devolucion}`, { [campo]: valor || null }, { timeout: 15000 })
      reemplazar(r.data)
    } catch (e) {
      alertaError(e.response?.data?.error || 'No se pudo guardar')
    } finally {
      setGuardandoAsignacion(null)
    }
  }
  const [mensaje, setMensaje] = useState('')
  const alertaError = (m) => { setMensaje(m); setTimeout(() => setMensaje(''), 5000) }

  const imprimir = async () => {
    const partes = [TABS.find(t => t.id === tab)?.label]
    if (filtroJefe === 'sin') partes.push('Sin jefe de grupo')
    else if (filtroJefe) partes.push(`Jefe de grupo: ${jefesEnLista.find(([id]) => String(id) === filtroJefe)?.[1] || ''}`)
    try {
      await imprimirControlDevoluciones(filtradas, { subtitulo: partes.join(' · ') })
    } catch {
      alertaError('El navegador bloqueó la ventana de impresión; permite las ventanas emergentes')
    }
  }

  return (
    <Layout>
      <div className="p-4 sm:p-6 max-w-5xl mx-auto">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-800">📦 Devoluciones</h1>
            <p className="text-sm text-gray-500">
              {conteo.pendiente} pendiente(s) de recoger
              {conteo.atrasadas > 0 && <span className="text-red-600 font-semibold"> · {conteo.atrasadas} con 7 días o más</span>}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {esAdmin && <button onClick={() => setRegistrando(true)}
              className="bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold px-4 py-2 rounded-lg">
              + Registrar devolución
            </button>}
            <button onClick={imprimir} disabled={filtradas.length === 0}
              className="bg-gray-800 hover:bg-gray-900 disabled:bg-gray-300 text-white text-sm font-semibold px-4 py-2 rounded-lg">
              🖨️ Imprimir control
            </button>
          </div>
        </div>

        <p className="text-xs text-gray-500 mb-3">
          {!esAdmin && <b className="block text-gray-700">Devoluciones donde eres jefe de grupo o promotor. Lleva la mercancía a bodega para que la registren.</b>}
          Las reportan cobradores y supervisores desde Cobranza (botón "📦 Devolución" en la cuenta). Al reportarla la cuenta se cancela y deja de salir en cobranza; los abonos se quedan como están.
        </p>

        {/* Pestañas */}
        <div className="flex flex-wrap gap-1.5 mb-3">
          {TABS.map(t => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border transition ${tab === t.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}>
              {t.label} <span className={tab === t.id ? 'text-blue-100' : 'text-gray-400'}>{conteo[t.id]}</span>
            </button>
          ))}
        </div>

        {/* Filtros */}
        <div className="flex flex-col sm:flex-row gap-2 mb-4">
          <input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Buscar cuenta, cliente, producto o dirección…"
            className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          {esAdmin && <select value={filtroJefe} onChange={e => setFiltroJefe(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white">
            <option value="">Todos los jefes de grupo</option>
            {jefesEnLista.map(([id, nombre]) => <option key={id} value={String(id)}>{nombre}</option>)}
            <option value="sin">Sin jefe de grupo</option>
          </select>}
        </div>

        {mensaje && <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{mensaje}</p>}
        {error && <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

        {cargando ? (
          <p className="text-center text-gray-400 py-10">Cargando…</p>
        ) : filtradas.length === 0 ? (
          <p className="text-center text-gray-400 py-10 bg-white rounded-xl border">No hay devoluciones {tab !== 'todas' ? `en "${TABS.find(t => t.id === tab)?.label}"` : ''}</p>
        ) : (
          <div className="space-y-3">
            {filtradas.map(d => {
              const dias = diasDesde(d.fecha_ingreso)
              const pendiente = d.estado === 'pendiente'
              return (
                <div key={d.id_devolucion} className={`bg-white rounded-xl border p-4 ${pendiente && dias >= 7 ? 'border-red-300' : 'border-gray-200'}`}>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="font-mono font-bold text-blue-700">{d.numero_cuenta}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${ESTADO_CHIP[d.estado]}`}>{ESTADO_TXT[d.estado]}</span>
                    {pendiente && (
                      <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${chipDias(dias)}`}>
                        {dias === 0 ? 'hoy' : `${dias} día${dias === 1 ? '' : 's'}`}
                      </span>
                    )}
                    {d.en_mp && <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-gray-900 text-white">🚫 En MP</span>}
                    <span className="text-xs text-gray-400 ml-auto">Folio {folioDevolucion(d.id_devolucion)}</span>
                  </div>
                  <p className="font-semibold text-gray-800">{d.nombre_cliente}</p>
                  {d.direccion && <p className="text-xs text-gray-500">{d.direccion}</p>}

                  <div className="mt-2 text-sm text-gray-700">
                    <p><span className="text-gray-500">Producto:</span> {d.producto}</p>
                    <p><span className="text-gray-500">Motivo:</span> {d.motivo}{d.comentario ? ` — ${d.comentario}` : ''}</p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Saldo al reportar {fmt(d.saldo_al_reportar)} · Reportó {d.reporta?.nombre?.trim()} · Reportada {fmtFecha(d.fecha_ingreso)}
                    </p>
                  </div>

                  <div className="mt-3 grid sm:grid-cols-2 gap-2">
                    <label className="text-xs text-gray-500">
                      Jefe de grupo
                      {pendiente && esAdmin ? (
                        <select value={d.jefe_grupo?.id_usuario || ''} disabled={guardandoAsignacion === d.id_devolucion}
                          onChange={e => asignar(d, 'id_jefe_grupo', e.target.value)}
                          className={`mt-0.5 w-full border rounded-lg px-2 py-1.5 text-sm bg-white text-gray-800 ${d.jefe_grupo ? 'border-gray-300' : 'border-amber-400 bg-amber-50'}`}>
                          <option value="">— Sin asignar —</option>
                          {d.jefe_grupo && !jefes.some(j => j.id_usuario === d.jefe_grupo.id_usuario) && (
                            <option value={d.jefe_grupo.id_usuario}>{d.jefe_grupo.nombre.trim()}</option>
                          )}
                          {jefes.map(j => <option key={j.id_usuario} value={j.id_usuario}>{j.nombre.trim()}</option>)}
                        </select>
                      ) : <p className="text-sm text-gray-800">{d.jefe_grupo?.nombre?.trim() || '—'}</p>}
                    </label>
                    <label className="text-xs text-gray-500">
                      Promotor
                      {pendiente && esAdmin ? (
                        <select value={d.promotor?.id_usuario || ''} disabled={guardandoAsignacion === d.id_devolucion}
                          onChange={e => asignar(d, 'id_promotor', e.target.value)}
                          className="mt-0.5 w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white text-gray-800">
                          <option value="">— Sin asignar —</option>
                          {d.promotor && !promotores.some(p => p.id_usuario === d.promotor.id_usuario) && (
                            <option value={d.promotor.id_usuario}>{d.promotor.nombre.trim()}</option>
                          )}
                          {promotores.map(p => <option key={p.id_usuario} value={p.id_usuario}>{p.nombre.trim()}</option>)}
                        </select>
                      ) : <p className="text-sm text-gray-800">{d.promotor?.nombre?.trim() || '—'}</p>}
                    </label>
                  </div>

                  {d.estado === 'recibida' && (
                    <div className="mt-3 bg-green-50 border border-green-200 rounded-lg p-2.5 text-sm text-green-800">
                      <div className="flex items-start gap-2">
                        <div className="flex-1">
                          Ingresó a bodega el <b>{fmtFecha(d.fecha_salida)}</b> · {MERCANCIA[d.estado_mercancia] || d.estado_mercancia}
                          {d.notas_cierre && <span className="block text-xs mt-0.5">{d.notas_cierre}</span>}
                          <span className="block text-xs text-green-700/80 mt-0.5">Registró {d.cerro?.nombre?.trim()}</span>
                        </div>
                        <BotonTicket dev={d} chico />
                      </div>
                    </div>
                  )}
                  {d.estado === 'no_procede' && (
                    <div className="mt-3 bg-gray-50 border border-gray-200 rounded-lg p-2.5 text-sm text-gray-700">
                      No procedió ({fmtFecha(d.fecha_salida)}): {d.notas_cierre}
                      <span className="block text-xs text-gray-500 mt-0.5">La cuenta se reactivó · {d.cerro?.nombre?.trim()}</span>
                    </div>
                  )}

                  {esAdmin && !d.en_mp && !pendiente && (
                    <div className="mt-2 flex justify-end">
                      <button onClick={() => setMandandoMP(d)}
                        className="text-xs border border-gray-800 text-gray-800 hover:bg-gray-100 px-3 py-1.5 rounded-lg font-medium">
                        🚫 Mandar a MP
                      </button>
                    </div>
                  )}
                  {pendiente && esAdmin && (
                    <div className="mt-3 flex flex-wrap justify-end gap-2">
                      {!d.en_mp && (
                        <button onClick={() => setMandandoMP(d)}
                          className="text-xs border border-gray-800 text-gray-800 hover:bg-gray-100 px-3 py-1.5 rounded-lg font-medium mr-auto">
                          🚫 Mandar a MP
                        </button>
                      )}
                      <button onClick={() => setNoProcede(d)}
                        className="text-xs border border-gray-300 text-gray-600 hover:bg-gray-50 px-3 py-1.5 rounded-lg font-medium">
                        ↩ No procede
                      </button>
                      <button onClick={() => setRecibiendo(d)}
                        className="text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg font-semibold">
                        ✅ Mercancía recibida
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {recibiendo && (
        <ModalRecibir dev={recibiendo} onCerrar={() => setRecibiendo(null)}
          onListo={(act) => { reemplazar(act); setRecibiendo(null); avisarCambio() }} />
      )}
      {noProcede && (
        <ModalNoProcede dev={noProcede} onCerrar={() => setNoProcede(null)}
          onListo={(act) => { reemplazar(act); setNoProcede(null); avisarCambio() }} />
      )}
      {registrando && (
        <ModalRegistrar onCerrar={() => setRegistrando(false)}
          onListo={(nueva) => { setLista(prev => [nueva, ...prev]); setRegistrando(false); setTab('pendiente'); avisarCambio() }} />
      )}
      {mandandoMP && (
        <ModalMP dev={mandandoMP} onCerrar={() => setMandandoMP(null)}
          onListo={(act) => { reemplazar(act); setMandandoMP(null) }} />
      )}
    </Layout>
  )
}

function Modal({ titulo, sub, children, pie }) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md">
        <div className="p-5 border-b">
          <h3 className="text-base font-bold text-gray-800">{titulo}</h3>
          {sub && <p className="text-sm text-gray-500 mt-0.5">{sub}</p>}
        </div>
        <div className="p-5 space-y-4">{children}</div>
        <div className="p-5 border-t flex justify-end gap-3">{pie}</div>
      </div>
    </div>
  )
}

function ModalRecibir({ dev, onCerrar, onListo }) {
  const ingreso = new Date(dev.fecha_ingreso).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
  const [fecha, setFecha] = useState(hoyISO())
  const [mercancia, setMercancia] = useState('completa')
  const [notas, setNotas] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [registrada, setRegistrada] = useState(null)
  const faltaNota = mercancia !== 'completa' && !notas.trim()

  const guardar = async () => {
    setGuardando(true); setError('')
    try {
      const r = await api.put(`/devoluciones/${dev.id_devolucion}/recibir`, { fecha_salida: fecha, estado_mercancia: mercancia, notas }, { timeout: 15000 })
      setRegistrada(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo guardar')
      setGuardando(false)
    }
  }

  // Ya guardado: se queda abierto para compartir el ticket (el share necesita el clic)
  if (registrada) return (
    <Modal titulo="✅ Ingreso a bodega registrado" sub={<><span className="font-mono text-blue-600">{registrada.numero_cuenta}</span> · {registrada.nombre_cliente}</>}
      pie={<button onClick={() => onListo(registrada)} className="px-5 py-2 text-sm text-gray-600">Cerrar</button>}>
      <div className="text-sm text-gray-700 space-y-0.5">
        <p><span className="text-gray-500">Folio:</span> <b>{folioDevolucion(registrada.id_devolucion)}</b></p>
        <p><span className="text-gray-500">Fecha de ingreso:</span> {fmtFecha(registrada.fecha_salida)}</p>
        <p><span className="text-gray-500">Promotor:</span> {registrada.promotor?.nombre?.trim() || '—'}</p>
        <p><span className="text-gray-500">Jefe de grupo:</span> {registrada.jefe_grupo?.nombre?.trim() || '—'}</p>
      </div>
      <BotonTicket dev={registrada} />
    </Modal>
  )

  return (
    <Modal titulo="✅ Mercancía recibida" sub={<><span className="font-mono text-blue-600">{dev.numero_cuenta}</span> · {dev.nombre_cliente}</>}
      pie={<>
        <button onClick={onCerrar} disabled={guardando} className="px-4 py-2 text-sm text-gray-600">Volver</button>
        <button onClick={guardar} disabled={guardando || faltaNota || !fecha}
          className="px-5 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white text-sm font-semibold rounded-lg">
          {guardando ? 'Guardando…' : 'Registrar ingreso'}
        </button>
      </>}>
      <p className="text-sm text-gray-700"><span className="text-gray-500">Producto:</span> {dev.producto}</p>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Fecha de ingreso a bodega</label>
        <input type="date" value={fecha} min={ingreso} max={hoyISO()} onChange={e => setFecha(e.target.value)}
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
      </div>
      <div>
        <p className="text-sm font-medium text-gray-700 mb-1">¿Cómo llegó la mercancía?</p>
        <div className="grid grid-cols-3 gap-2">
          {Object.entries(MERCANCIA).map(([k, v]) => (
            <button key={k} type="button" onClick={() => setMercancia(k)}
              className={`text-xs py-2 rounded-lg border font-medium ${mercancia === k ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300'}`}>
              {v}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          Notas {mercancia === 'completa' ? <span className="text-gray-400 font-normal">(opcional)</span> : <span className="text-red-500">* qué falta o qué daño tiene</span>}
        </label>
        <textarea value={notas} onChange={e => setNotas(e.target.value)} rows={2}
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm resize-none" />
      </div>
      <p className="text-xs text-gray-500">Recuerda firmar el ingreso en el formato impreso. Al registrar podrás compartir el ticket a RawBT.</p>
      {error && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
    </Modal>
  )
}

// Registrar desde aquí (admin): cuentas que no reportó el cobrador, incluidas
// las que ya se habían cancelado a mano. Opcional: mandar al cliente a MP.
function ModalRegistrar({ onCerrar, onListo }) {
  const [q, setQ] = useState('')
  const [resultados, setResultados] = useState(null)
  const [buscando, setBuscando] = useState(false)
  const [cuenta, setCuenta] = useState(null)
  const [motivo, setMotivo] = useState('')
  const [comentario, setComentario] = useState('')
  const [mp, setMp] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [clave] = useState(() => crypto.randomUUID())

  const buscar = async (e) => {
    e?.preventDefault()
    if (!q.trim()) return
    setBuscando(true); setError('')
    try {
      const r = await api.get('/devoluciones/buscar-cuenta', { params: { q: q.trim() }, timeout: 15000 })
      setResultados(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo buscar')
    } finally {
      setBuscando(false)
    }
  }

  const elegir = (c) => { setCuenta(c); setMp(c.en_mp ? false : mp) }
  const puede = c => !c.devolucion_pendiente && ['activa', 'atraso', 'moroso', 'cancelada'].includes(c.estado_cuenta)

  const guardar = async () => {
    setGuardando(true); setError('')
    try {
      const r = await api.post('/devoluciones', { id_cuenta: cuenta.id_cuenta, motivo, comentario, enviar_mp: mp, idempotency_key: clave }, { timeout: 20000 })
      onListo(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo registrar')
      setGuardando(false)
    }
  }

  return (
    <Modal titulo="📦 Registrar devolución" sub="Para cuentas que no se reportaron desde Cobranza (también las que ya están canceladas)"
      pie={<>
        <button onClick={cuenta ? () => setCuenta(null) : onCerrar} disabled={guardando} className="px-4 py-2 text-sm text-gray-600">{cuenta ? 'Otra cuenta' : 'Cerrar'}</button>
        {cuenta && (
          <button onClick={guardar} disabled={guardando || !motivo || (motivo === 'Otro' && !comentario.trim())}
            className="px-5 py-2 bg-orange-500 hover:bg-orange-600 disabled:bg-gray-300 text-white text-sm font-semibold rounded-lg">
            {guardando ? 'Guardando…' : mp ? 'Registrar y mandar a MP' : 'Registrar devolución'}
          </button>
        )}
      </>}>
      {!cuenta ? (
        <>
          <form onSubmit={buscar} className="flex gap-2">
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Número de cuenta (ej. 120-E) o nombre"
              className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm" />
            <button disabled={buscando || !q.trim()} className="px-4 py-2 bg-blue-600 disabled:bg-gray-300 text-white text-sm font-semibold rounded-lg">
              {buscando ? '…' : 'Buscar'}
            </button>
          </form>
          {resultados && resultados.length === 0 && <p className="text-sm text-gray-500">Sin resultados</p>}
          {resultados && resultados.length > 0 && (
            <div className="border border-gray-200 rounded-lg divide-y max-h-72 overflow-y-auto">
              {resultados.map(c => (
                <button key={c.id_cuenta} type="button" disabled={!puede(c)} onClick={() => elegir(c)}
                  className="w-full text-left px-3 py-2 hover:bg-gray-50 disabled:opacity-50 disabled:hover:bg-white">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-blue-700 text-sm">{c.numero_cuenta}</span>
                    <span className="text-sm text-gray-800 truncate">{c.nombre}</span>
                    <span className="ml-auto text-xs text-gray-500">{c.estado_cuenta}</span>
                  </div>
                  <p className="text-xs text-gray-500 truncate">
                    {c.producto} · saldo {fmt(c.saldo_actual)}
                    {c.devolucion_pendiente && <b className="text-orange-600"> · ya tiene devolución pendiente</b>}
                    {['liquidada'].includes(c.estado_cuenta) && <b> · liquidada</b>}
                    {c.en_mp && <b className="text-gray-900"> · ya en MP</b>}
                  </p>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="bg-gray-50 border rounded-lg p-3 text-sm">
            <p><span className="font-mono font-bold text-blue-700">{cuenta.numero_cuenta}</span> · {cuenta.nombre}</p>
            <p className="text-xs text-gray-500">{cuenta.producto} · saldo {fmt(cuenta.saldo_actual)} · {cuenta.estado_cuenta}</p>
            {cuenta.estado_cuenta === 'cancelada'
              ? <p className="text-xs text-gray-600 mt-1">Ya está cancelada: solo se registra la devolución.</p>
              : <p className="text-xs text-orange-700 mt-1">La cuenta se cancelará y dejará de salir en cobranza.</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Motivo *</label>
            <select value={motivo} onChange={e => setMotivo(e.target.value)} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white">
              <option value="">Selecciona el motivo...</option>
              {MOTIVOS.map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Comentario {motivo === 'Otro' ? <span className="text-red-500">*</span> : <span className="text-gray-400 font-normal">(opcional)</span>}
            </label>
            <textarea value={comentario} onChange={e => setComentario(e.target.value)} rows={2}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm resize-none" />
          </div>
          {cuenta.en_mp ? (
            <p className="text-xs text-gray-600">🚫 El cliente ya está en MP.</p>
          ) : (
            <label className={`flex items-start gap-2 p-3 rounded-lg border cursor-pointer ${mp ? 'border-gray-900 bg-gray-100' : 'border-gray-200'}`}>
              <input type="checkbox" checked={mp} onChange={e => setMp(e.target.checked)} className="mt-0.5" />
              <span className="text-sm text-gray-800">
                <b>🚫 Mandar a MP (mala paga)</b>
                <span className="block text-xs text-gray-500">Entra a Lista Negra con su saldo ({fmt(cuenta.saldo_actual)}) y último abono, para no volver a venderle.</span>
              </span>
            </label>
          )}
        </>
      )}
      {error && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
    </Modal>
  )
}

function ModalMP({ dev, onCerrar, onListo }) {
  const [notas, setNotas] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const guardar = async () => {
    setGuardando(true); setError('')
    try {
      const r = await api.post(`/devoluciones/${dev.id_devolucion}/mp`, { notas }, { timeout: 15000 })
      onListo(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo mandar a MP')
      setGuardando(false)
    }
  }
  return (
    <Modal titulo="🚫 Mandar a MP" sub={<><span className="font-mono text-blue-600">{dev.numero_cuenta}</span> · {dev.nombre_cliente}</>}
      pie={<>
        <button onClick={onCerrar} disabled={guardando} className="px-4 py-2 text-sm text-gray-600">Volver</button>
        <button onClick={guardar} disabled={guardando}
          className="px-5 py-2 bg-gray-900 hover:bg-black disabled:bg-gray-300 text-white text-sm font-semibold rounded-lg">
          {guardando ? 'Guardando…' : 'Mandar a MP'}
        </button>
      </>}>
      <p className="text-sm text-gray-700">
        El cliente entra a <b>Lista Negra</b> como mala paga con el saldo que tenía al reportar la devolución ({fmt(dev.saldo_al_reportar)}) y su último abono. La devolución sigue su curso igual.
      </p>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Notas <span className="text-gray-400 font-normal">(opcional)</span></label>
        <textarea value={notas} onChange={e => setNotas(e.target.value)} rows={2}
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm resize-none" />
      </div>
      {error && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
    </Modal>
  )
}

function BotonTicket({ dev, chico }) {
  const [aviso, setAviso] = useState('')
  const compartir = async () => {
    try {
      const r = await compartirTicketDevolucion(dev)
      setAviso(r === 'copiado' ? 'Ticket copiado' : '')
    } catch (e) {
      setAviso('No se pudo compartir: ' + e.message)
    }
  }
  if (chico) return (
    <button onClick={compartir} title={aviso || 'Compartir ticket (RawBT)'}
      className="shrink-0 text-xs border border-green-300 bg-white text-green-700 hover:bg-green-100 px-2.5 py-1.5 rounded-lg font-medium">
      {aviso === 'Ticket copiado' ? '✓ Copiado' : '🧾 Ticket'}
    </button>
  )
  return (
    <div>
      <button onClick={compartir}
        className="w-full bg-gray-900 hover:bg-black text-white py-2.5 rounded-lg text-sm font-semibold">
        🧾 Compartir ticket (RawBT)
      </button>
      {aviso && <p className="text-xs text-gray-500 mt-1 text-center">{aviso}</p>}
    </div>
  )
}

function ModalNoProcede({ dev, onCerrar, onListo }) {
  const [notas, setNotas] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const guardar = async () => {
    setGuardando(true); setError('')
    try {
      const r = await api.put(`/devoluciones/${dev.id_devolucion}/no-procede`, { notas }, { timeout: 15000 })
      onListo(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo guardar')
      setGuardando(false)
    }
  }

  return (
    <Modal titulo="↩ La devolución no procede" sub={<><span className="font-mono text-blue-600">{dev.numero_cuenta}</span> · {dev.nombre_cliente}</>}
      pie={<>
        <button onClick={onCerrar} disabled={guardando} className="px-4 py-2 text-sm text-gray-600">Volver</button>
        <button onClick={guardar} disabled={guardando || !notas.trim()}
          className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white text-sm font-semibold rounded-lg">
          {guardando ? 'Guardando…' : 'Reactivar cuenta'}
        </button>
      </>}>
      <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-sm text-blue-800">
        El cliente se queda con el producto. La cuenta vuelve a quedar <b>{dev.estado_cuenta_anterior}</b> con su saldo de {fmt(dev.saldo_al_reportar)} y le vuelve a salir al cobrador.
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">¿Por qué no procede? *</label>
        <textarea value={notas} onChange={e => setNotas(e.target.value)} rows={2} placeholder="Ej. el cliente decidió quedárselo y sigue pagando"
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm resize-none" />
      </div>
      {error && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
    </Modal>
  )
}
