import { useState, useEffect, useCallback, useRef } from 'react'
import Layout from '../../components/Layout.jsx'
import api from '../../api.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { comprimirImagen } from '../../utils/imagen.js'
import { encolarArqueo, encolarPago, encolarUbicacionNombrada, getQueue } from '../../utils/offlineQueue.js'
import { encodePlusCode } from '../../utils/plusCode.js'
import { generarTicket, compartirTicket } from '../../utils/ticket.js'
import { imprimirReporteFaltantes } from '../../utils/reporteFaltantes.js'

// Supervisión de cobradores — "arqueo de tarjeta".
// El supervisor recorre durante la semana el tarjetero COMPLETO de un
// cobrador y en cada domicilio captura lo que marca la tarjeta física de
// abonos SIN ver el saldo del sistema. El backend compara y, si no cuadra, la deja como
// anomalía para que el administrador la aclare o confirme el faltante.

const fmt = n => `$${parseFloat(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
const fmtFecha = f => f ? new Date(f).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' }) : '—'
const fmtFechaHora = f => f ? new Date(f).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' }) : '—'
const hoyLocal = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })

const INPUT = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500'

const ESTADO = {
  por_visitar:  { label: 'Por visitar',   cls: 'bg-gray-100 text-gray-700' },
  sin_anomalia: { label: 'Cuadra',        cls: 'bg-green-100 text-green-700' },
  anomalia:     { label: 'Anomalía',      cls: 'bg-red-100 text-red-700' },
  aclarada:     { label: 'Aclarada',      cls: 'bg-blue-100 text-blue-700' },
  confirmada:   { label: 'Faltante confirmado', cls: 'bg-red-600 text-white' },
  no_realizada: { label: 'No realizada',  cls: 'bg-amber-100 text-amber-700' },
  cancelada:    { label: 'Cancelada',     cls: 'bg-gray-100 text-gray-400' },
}
const RESULTADO = { revisada: 'Tarjeta revisada', sin_tarjeta: 'Sin tarjeta', no_localizado: 'No localizado' }

const DIAS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo']
const LABEL_DIA = { lunes: 'Lunes', martes: 'Martes', miercoles: 'Miércoles', jueves: 'Jueves', viernes: 'Viernes', sabado: 'Sábado', domingo: 'Domingo', sin_dia: 'Sin día' }
const diaHoy = () => DIAS[(new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' })).getDay() + 6) % 7]
const sinAcentos = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

// Orden del tarjetero: día de cobranza, luego colonia y nombre — así el
// supervisor lo recorre día por día igual que el cobrador.
// Número de cuenta de menor a mayor: '3-B' antes que '12-A', '12-A' antes que '12-B'
const ordenCuenta = (x, y) => (x.cuenta?.numero_cuenta || '').localeCompare(y.cuenta?.numero_cuenta || '', 'es', { numeric: true, sensitivity: 'base' })

const ordenTarjetero = (x, y) => {
  const dx = DIAS.indexOf(x.cliente?.dia_cobranza), dy = DIAS.indexOf(y.cliente?.dia_cobranza)
  return ((dx < 0 ? 99 : dx) - (dy < 0 ? 99 : dy))
    || (x.cliente?.colonia || '').localeCompare(y.cliente?.colonia || '')
    || (x.cliente?.nombre || '').localeCompare(y.cliente?.nombre || '')
}

const BadgeEstado = ({ estado }) => (
  <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${ESTADO[estado]?.cls || ''}`}>
    {ESTADO[estado]?.label || estado}
  </span>
)

function coordsCliente(cl) {
  const u = cl?.ubicaciones?.[0]
  const lat = u?.latitud ?? cl?.latitud
  const lng = u?.longitud ?? cl?.longitud
  return lat != null && lng != null ? { lat, lng } : null
}

// Ubicaciones de domicilio capturadas sin señal que siguen en la cola: la lista
// cacheada aún no las trae, así que se sobreponen para no pedirlas otra vez.
function conUbicacionesPendientes(lista) {
  const pend = {}
  for (const op of getQueue()) {
    if (op.tipo === 'UBICACION_NOMBRADA' && !op.sincronizado && !op.datos?.editando && op.datos?.payload?.latitud != null) {
      const p = op.datos.payload
      pend[op.datos.idCliente] = { latitud: p.latitud, longitud: p.longitud, plus_code: p.plus_code }
    }
  }
  if (!Object.keys(pend).length) return lista
  return lista.map(a => {
    const u = pend[a.cliente?.id_cliente]
    return u && !coordsCliente(a.cliente) ? { ...a, cliente: { ...a.cliente, ...u, ubicaciones: [u] } } : a
  })
}

function enlaceMaps(cl) {
  const pc = cl?.ubicaciones?.[0]?.plus_code || cl?.plus_code
  if (pc) return `https://maps.google.com/?q=${encodeURIComponent(pc)}`
  const c = coordsCliente(cl)
  return c ? `https://maps.google.com/?q=${c.lat},${c.lng}` : null
}

function distanciaMetros(a, b) {
  const R = 6371000
  const rad = x => x * Math.PI / 180
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(h)))
}

function obtenerGPS() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
    )
  })
}

export default function Supervision() {
  const { usuario } = useAuth()
  const esAdmin = usuario?.rol === 'administrador'

  const [tab, setTab] = useState('por_visitar') // por_visitar | anomalias | historial | cobradores
  const [porVisitar, setPorVisitar] = useState([])
  const [anomalias, setAnomalias] = useState([])
  const [historial, setHistorial] = useState([])
  const [cobradores, setCobradores] = useState([])
  const [revisiones, setRevisiones] = useState([])
  const [noReportados, setNoReportados] = useState([])
  const [sinAplicar, setSinAplicar] = useState(null) // faltantes confirmados aún no cobrados al cobrador (admin)
  const [modalNR, setModalNR] = useState(false)
  const [detalleNR, setDetalleNR] = useState(null)
  const [filtroDia, setFiltroDia] = useState(diaHoy())
  const [busqueda, setBusqueda] = useState('')
  const [filtroCobrador, setFiltroCobrador] = useState('')
  const [ordenLista, setOrdenLista] = useState('reciente') // reciente | cuenta (Anomalías / Historial)
  const [cargando, setCargando] = useState(true)
  const [aviso, setAviso] = useState('')

  const [arqueoAbierto, setArqueoAbierto] = useState(null)   // auditoría por visitar
  const [detalleAbierto, setDetalleAbierto] = useState(null) // id_auditoria
  const [modalTarjetero, setModalTarjetero] = useState(null) // null | { id_cobrador }
  const [modalBuscar, setModalBuscar] = useState(false)

  const mostrarAviso = (txt) => { setAviso(txt); setTimeout(() => setAviso(''), 6000) }

  const cargar = useCallback(async (silencioso) => {
    if (!silencioso) setCargando(true)
    const pedir = (vista) => api.get('/auditorias', { params: { vista }, timeout: 15000 }).then(r => r.data)
    const [pv, an, hi, co, rv, nr] = await Promise.allSettled([
      pedir('por_visitar'), pedir('anomalias'), pedir('historial'),
      api.get('/auditorias/cobradores', { timeout: 15000 }).then(r => r.data),
      api.get('/auditorias/revisiones', { timeout: 15000 }).then(r => r.data),
      api.get('/abonos-no-reportados', { timeout: 15000 }).then(r => r.data),
    ])
    if (pv.status === 'fulfilled') setPorVisitar(conUbicacionesPendientes(pv.value))
    if (an.status === 'fulfilled') setAnomalias(conUbicacionesPendientes(an.value))
    if (hi.status === 'fulfilled') setHistorial(conUbicacionesPendientes(hi.value))
    if (co.status === 'fulfilled') setCobradores(co.value)
    if (rv.status === 'fulfilled') setRevisiones(rv.value)
    if (nr.status === 'fulfilled') setNoReportados(nr.value)
    api.get('/auditorias/faltantes/sin-aplicar', { timeout: 15000 }).then(r => setSinAplicar(r.data)).catch(() => {})
    if (!silencioso) setCargando(false)
  }, [])

  useEffect(() => { cargar() }, [cargar])
  useEffect(() => {
    const handler = () => cargar(true)
    window.addEventListener('offline-sync-completado', handler)
    return () => window.removeEventListener('offline-sync-completado', handler)
  }, [cargar])

  const notificarCambio = () => window.dispatchEvent(new Event('auditorias-actualizadas'))

  // Ubicación de domicilio agregada desde un arqueo: reflejarla en las listas
  const alGuardarUbicacion = (id_cliente, u) => {
    const poner = lista => lista.map(a => a.cliente?.id_cliente !== id_cliente ? a : {
      ...a, cliente: { ...a.cliente, latitud: u.latitud, longitud: u.longitud, plus_code: u.plus_code, ubicaciones: [u] },
    })
    setPorVisitar(poner); setHistorial(poner); setAnomalias(poner)
  }

  const alRegistrar = (id_auditoria, offline) => {
    setPorVisitar(prev => prev.filter(a => a.id_auditoria !== id_auditoria))
    setHistorial(prev => prev.filter(a => !(a.id_auditoria === id_auditoria && a.estado === 'no_realizada')))
    if (offline) mostrarAviso('📴 Arqueo guardado sin conexión — se enviará solo cuando haya señal')
    else cargar(true)
    notificarCambio()
  }

  const filtrar = lista => filtroCobrador ? lista.filter(a => String(a.id_cobrador) === filtroCobrador) : lista
  const pvCobrador = filtrar(porVisitar)
  const conteoDia = {}
  pvCobrador.forEach(a => { const d = a.cliente?.dia_cobranza || 'sin_dia'; conteoDia[d] = (conteoDia[d] || 0) + 1 })
  const q = sinAcentos(busqueda.trim())
  // Si lo escrito tiene números se busca como número de cuenta: exacto
  // ("80-E") o por número sin letra ("80" → "80-E"), nunca "480-E"/"180-E"
  // por contener el texto. Si no, por nombre o colonia.
  const esNumCuenta = /\d/.test(q)
  const coincide = a => {
    const num = sinAcentos(a.cuenta?.numero_cuenta)
    if (esNumCuenta) return num === q || num.startsWith(q + '-') || sinAcentos(a.cliente?.numero_expediente) === q
    return sinAcentos(`${a.cliente?.nombre} ${a.cliente?.colonia}`).includes(q)
  }
  // Repaso: las que quedaron 'no localizadas' se pueden volver a capturar
  const noLocalizadas = filtrar(historial).filter(a => a.estado === 'no_realizada' && !a.supervision_cerrada)
  const enRepaso = filtroDia === 'repaso'
  const repasoFiltrado = noLocalizadas.filter(a => !q || coincide(a)).sort(ordenTarjetero)
  const pvFiltrado = pvCobrador
    .filter(a => q ? coincide(a) : (!filtroDia || (a.cliente?.dia_cobranza || 'sin_dia') === filtroDia))
    .sort((x, y) => q
      ? ((sinAcentos(x.cuenta?.numero_cuenta) === q ? 0 : 1) - (sinAcentos(y.cuenta?.numero_cuenta) === q ? 0 : 1)) || ordenTarjetero(x, y)
      : ordenTarjetero(x, y))

  const cerrarRevision = async (r) => {
    if (!confirm(`¿Dar por terminada la supervisión de ${r.cobrador?.nombre}? Las ${r.por_visitar} cuenta(s) sin visitar quedarán canceladas.`)) return
    try {
      const res = await api.put(`/auditorias/revisiones/${r.id_lote}/cerrar`, {}, { timeout: 15000 })
      mostrarAviso(`✅ ${res.data.mensaje}`)
      cargar(true); notificarCambio()
    } catch (err) { mostrarAviso(err.response?.data?.error || 'No se pudo cerrar (revisa tu conexión)') }
  }
  const ordenar = lista => ordenLista === 'cuenta' ? [...lista].sort(ordenCuenta) : lista
  // Inicio y estado de cada supervisión, para dividir las listas por semana
  const infoLotes = { _admin: esAdmin }
  for (const a of [...porVisitar, ...anomalias, ...historial]) {
    if (!a.id_lote) continue
    const l = infoLotes[a.id_lote] ??= { ini: null, cerrada: false }
    const f = a.fecha_asignacion ? new Date(a.fecha_asignacion) : null
    if (f && (!l.ini || f < l.ini)) l.ini = f
    if (a.supervision_cerrada) l.cerrada = true
  }
  const anFiltrado = ordenar(filtrar(anomalias))
  const hiFiltrado = ordenar(filtrar(historial))
  const nrFiltrado = ordenLista === 'cuenta' ? [...filtrar(noReportados)].sort(ordenCuenta) : filtrar(noReportados)
  const nrPendientes = filtrar(noReportados).filter(r => r.estado === 'por_aclarar').length

  const TabBtn = ({ id, children, color = 'bg-indigo-600' }) => (
    <button onClick={() => setTab(id)}
      className={`px-4 py-2 rounded-lg text-sm font-medium transition ${tab === id ? `${color} text-white` : 'bg-gray-100 hover:bg-gray-200 text-gray-700'}`}>
      {children}
    </button>
  )

  return (
    <Layout>
      {aviso && (
        <div className="mb-4 bg-amber-50 border border-amber-300 text-amber-800 text-sm rounded-xl px-4 py-2.5">{aviso}</div>
      )}
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-gray-800">Supervisión de cobradores</h2>
        <p className="text-gray-500 text-sm mt-1">
          Arqueo de tarjeta: recorre el tarjetero completo de un cobrador durante la semana y compara la tarjeta de cada cliente contra lo registrado en el sistema.
        </p>
        <div className="flex items-center gap-2 flex-wrap mt-3">
          <TabBtn id="por_visitar">🕵️ Por visitar{pvCobrador.length > 0 && ` (${pvCobrador.length})`}</TabBtn>
          <TabBtn id="anomalias" color="bg-red-600">⚠️ Anomalías{anFiltrado.length > 0 && ` (${anFiltrado.length})`}</TabBtn>
          <TabBtn id="no_reportados" color="bg-red-700">💸 No reportados{nrPendientes > 0 && ` (${nrPendientes})`}</TabBtn>
          <TabBtn id="historial">📋 Historial</TabBtn>
          <TabBtn id="cobradores">👥 Cobradores</TabBtn>
          {cobradores.length > 0 && tab !== 'cobradores' && (
            <select value={filtroCobrador} onChange={e => setFiltroCobrador(e.target.value)}
              className="border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white ml-auto focus:outline-none focus:ring-2 focus:ring-indigo-500">
              <option value="">Todos los cobradores</option>
              {cobradores.map(c => <option key={c.id_usuario} value={c.id_usuario}>{c.nombre}</option>)}
            </select>
          )}
          {(tab === 'anomalias' || tab === 'historial' || tab === 'no_reportados') && (
            <select value={ordenLista} onChange={e => setOrdenLista(e.target.value)}
              className={`border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 ${cobradores.length > 0 ? '' : 'ml-auto'}`}>
              <option value="reciente">Ordenar: más reciente</option>
              <option value="cuenta">Ordenar: número de cuenta</option>
            </select>
          )}
        </div>
        {tab === 'por_visitar' && (
          <div className="flex gap-2 flex-wrap mt-3">
            <button onClick={() => setModalTarjetero({ id_cobrador: filtroCobrador || '' })}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100">
              📇 Supervisar tarjetero de un cobrador
            </button>
            <button onClick={() => setModalBuscar(true)}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-gray-50 text-gray-700 border border-gray-200 hover:bg-gray-100">
              🔎 Auditar cuenta específica
            </button>
          </div>
        )}
        {tab === 'no_reportados' && (
          <div className="mt-3 space-y-2">
            <p className="text-sm text-gray-500">Abonos que el cliente sí pagó (anotados en la tarjeta) pero que el cobrador no registró ni entregó. Al registrarlo se le baja el saldo al cliente y suma al faltante del cobrador.</p>
            <button onClick={() => setModalNR(true)}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-red-50 text-red-700 border border-red-200 hover:bg-red-100">
              ➕ Registrar abono no reportado
            </button>
          </div>
        )}
        {tab === 'por_visitar' && revisiones.length > 0 && (
          <div className="grid gap-2 sm:grid-cols-2 mt-3">
            {revisiones.filter(r => !filtroCobrador || String(r.cobrador?.id_usuario) === filtroCobrador).map(r => {
              const hechas = r.total - r.por_visitar
              const pct = r.total ? Math.round((hechas / r.total) * 100) : 0
              return (
                <div key={r.id_lote} className="bg-white rounded-xl shadow p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-gray-800">📇 Tarjetero de {r.cobrador?.nombre}</p>
                    <span className="text-xs text-gray-500">desde {fmtFecha(r.fecha_asignacion)}</span>
                  </div>
                  <div className="h-2 bg-gray-100 rounded-full mt-2 overflow-hidden">
                    <div className="h-full bg-indigo-500" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="flex items-center gap-3 flex-wrap text-xs mt-1.5 text-gray-600">
                    <span><strong>{hechas}</strong> de {r.total} revisadas ({pct}%)</span>
                    <span className="text-green-700">✓ {r.cuadran} cuadran</span>
                    {r.anomalias > 0 && <span className="text-red-600 font-semibold">⚠ {r.anomalias} anomalías</span>}
                    {r.no_realizadas > 0 && <span className="text-amber-700">{r.no_realizadas} no localizadas</span>}
                    {r.no_reportados > 0 && <span className="text-red-700 font-semibold">💸 {r.no_reportados} no reportados</span>}
                    {r.faltante_total > 0 && (
                      <span className="text-red-700 font-bold">
                        💰 Faltante: {fmt(r.faltante_total)}{r.faltante_confirmado > 0 && ` (confirmado ${fmt(r.faltante_confirmado)})`}
                      </span>
                    )}
                    {esAdmin && <span className="text-gray-400">· {r.supervisor?.nombre}</span>}
                    {esAdmin && (
                      <button onClick={() => cerrarRevision(r)} className="ml-auto text-gray-500 hover:text-red-600 underline">Cerrar</button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {tab === 'por_visitar' && (pvCobrador.length > 0 || noLocalizadas.length > 0) && (
          <div className="mt-3 space-y-2">
            <input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="🔍 Buscar por nombre, cuenta o colonia (en todos los días)"
              className="w-full sm:w-96 border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            {(!busqueda.trim() || enRepaso) && (
              <div className="flex gap-1.5 flex-wrap">
                {[...DIAS, 'sin_dia', ''].filter(d => d === '' || conteoDia[d]).map(d => (
                  <button key={d || 'todos'} onClick={() => setFiltroDia(d)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition ${filtroDia === d ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
                    {d === '' ? `Todos (${pvCobrador.length})` : `${LABEL_DIA[d]}${d === diaHoy() ? ' (hoy)' : ''} · ${conteoDia[d]}`}
                  </button>
                ))}
                {noLocalizadas.length > 0 && (
                  <button onClick={() => setFiltroDia(enRepaso ? diaHoy() : 'repaso')}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition ${enRepaso ? 'bg-amber-600 text-white' : 'bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100'}`}>
                    🔁 Repaso no localizadas · {noLocalizadas.length}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {cargando ? (
        <div className="bg-white rounded-2xl shadow p-12 text-center text-gray-500">Cargando...</div>
      ) : tab === 'no_reportados' ? (
        <>
          {esAdmin && <AplicarFaltantes info={sinAplicar} onListo={msg => { mostrarAviso(msg); cargar(true) }} />}
          <ResumenFaltante lista={[]} noReportados={nrFiltrado} onError={mostrarAviso}
            titulo={cobradores.find(c => String(c.id_usuario) === filtroCobrador)?.nombre || ''} />
          {nrFiltrado.length === 0 ? (
            <div className="bg-white rounded-2xl shadow p-12 text-center text-gray-400">No hay abonos no reportados registrados</div>
          ) : (
            <PorSupervision items={nrFiltrado} infoLotes={infoLotes} fechaDe={r => r.created_at} stats={statsNR} sueltos="Sin supervisión"
              renderItem={r => <TarjetaNoReportado key={r.id_abono_nr} r={r} esAdmin={esAdmin} onClick={() => setDetalleNR(r)} />} />
          )}
        </>
      ) : tab === 'cobradores' ? (
        <ListaCobradores cobradores={cobradores} onTarjetero={id => setModalTarjetero({ id_cobrador: String(id) })}
          onVer={id => { setFiltroCobrador(String(id)); setTab('historial') }} />
      ) : (() => {
        const lista = tab === 'por_visitar' ? (enRepaso ? repasoFiltrado : pvFiltrado) : tab === 'anomalias' ? anFiltrado : hiFiltrado
        // En Anomalías el resumen también cuenta las ya confirmadas (al confirmar
        // una anomalía sale de esta lista, pero su faltante sigue contando).
        const listaResumen = tab === 'anomalias' ? [...anFiltrado, ...filtrar(historial).filter(a => a.estado === 'confirmada' && (esAdmin || !a.supervision_cerrada))] : lista
        const resumen = tab !== 'por_visitar' && (
          <>
            {esAdmin && <AplicarFaltantes info={sinAplicar} onListo={msg => { mostrarAviso(msg); cargar(true) }} />}
            <ResumenFaltante lista={listaResumen} noReportados={filtrar(noReportados)} onError={mostrarAviso}
              titulo={cobradores.find(c => String(c.id_usuario) === filtroCobrador)?.nombre || ''} />
          </>
        )
        if (lista.length === 0) {
          return (
            <>
            {resumen}
            <div className="bg-white rounded-2xl shadow p-12 text-center text-gray-400">
              {tab === 'por_visitar' && enRepaso ? 'No hay cuentas no localizadas' + (busqueda.trim() ? ' con esa búsqueda' : '')
                : tab === 'por_visitar'
                ? (pvCobrador.length > 0
                    ? (busqueda.trim() ? 'Sin coincidencias' : `No hay cuentas pendientes para ${LABEL_DIA[filtroDia] || 'este filtro'}`)
                    : 'No hay supervisiones en curso — elige un cobrador para revisar su tarjetero')
                : tab === 'anomalias' ? '🎉 No hay anomalías pendientes'
                : 'Todavía no hay arqueos registrados'}
            </div>
            </>
          )
        }
        return (
          <>
          {enRepaso && tab === 'por_visitar' && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-2.5 text-sm text-amber-800 mb-3">
              🔁 Cuentas que quedaron como <strong>no localizadas</strong>. Si en el repaso encontraste al cliente, ábrela y captura la tarjeta; después puedes registrar su abono.
            </div>
          )}
          {resumen}
          {tab === 'historial' || tab === 'anomalias' ? (
            <PorSupervision key={tab} items={lista} infoLotes={infoLotes} fechaDe={a => a.fecha_auditoria} stats={statsArqueos}
              renderItem={a => <TarjetaAuditoria key={a.id_auditoria} a={a} esAdmin={esAdmin} onClick={() => setDetalleAbierto(a.id_auditoria)} />} />
          ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {lista.map(a => (
              <TarjetaAuditoria key={a.id_auditoria} a={a} esAdmin={esAdmin}
                onClick={() => tab === 'por_visitar' ? setArqueoAbierto(enRepaso ? { ...a, _repaso: true } : a) : setDetalleAbierto(a.id_auditoria)} />
            ))}
          </div>
          )}
          </>
        )
      })()}

      {arqueoAbierto && (
        <ModalArqueo a={arqueoAbierto} esAdmin={esAdmin} onClose={() => setArqueoAbierto(null)}
          onRegistrado={alRegistrar} onUbicacion={alGuardarUbicacion}
          onCancelado={id => { setArqueoAbierto(null); setPorVisitar(prev => prev.filter(x => x.id_auditoria !== id)); notificarCambio() }} />
      )}
      {detalleAbierto && (
        <ModalDetalle id={detalleAbierto} esAdmin={esAdmin} onClose={() => setDetalleAbierto(null)}
          onRepaso={a => { setDetalleAbierto(null); setArqueoAbierto({ ...a, _repaso: true }) }}
          onResuelto={msg => { setDetalleAbierto(null); if (msg) mostrarAviso(msg); cargar(true); notificarCambio() }} />
      )}
      {modalTarjetero && (
        <ModalTarjetero cobradores={cobradores} inicial={modalTarjetero.id_cobrador} onClose={() => setModalTarjetero(null)}
          onListo={(msg, id) => { setModalTarjetero(null); mostrarAviso(`✅ ${msg}`); setTab('por_visitar'); setFiltroCobrador(String(id)); setFiltroDia(diaHoy()); setBusqueda(''); cargar(true); notificarCambio() }} />
      )}
      {modalNR && (
        <ModalNoReportado cobradores={cobradores} onClose={() => setModalNR(false)}
          onListo={msg => { setModalNR(false); mostrarAviso(`✅ ${msg}`); setTab('no_reportados'); cargar(true) }} />
      )}
      {detalleNR && (
        <ModalDetalleNR r={detalleNR} esAdmin={esAdmin} onClose={() => setDetalleNR(null)}
          onCambio={msg => { setDetalleNR(null); if (msg) mostrarAviso(msg); cargar(true) }} />
      )}
      {modalBuscar && (
        <ModalBuscar onClose={() => setModalBuscar(false)}
          onListo={msg => { setModalBuscar(false); mostrarAviso(`✅ ${msg}`); cargar(true); notificarCambio() }} />
      )}
    </Layout>
  )
}

// Suma del dinero faltante de una lista de arqueos: solo diferencias
// positivas (la tarjeta marca menos deuda que el sistema) en anomalías
// pendientes o confirmadas — las aclaradas ya se explicaron y no cuentan.
// Faltantes confirmados antes de que existiera el ajuste automático: con un
// botón se ajustan los saldos de los clientes y se cargan a los cobradores.
function AplicarFaltantes({ info, onListo }) {
  const [aplicando, setAplicando] = useState(false)
  const [error, setError] = useState('')
  if (!info || (info.arqueos + info.no_reportados) === 0) return null
  const aplicar = async () => {
    if (!confirm(`Se aplicarán ${info.arqueos + info.no_reportados} faltante(s) confirmados por ${fmt(info.monto)}:\n\n• Arqueos: el saldo del cliente baja hasta lo que marca su tarjeta.\n• Todos: el monto se carga al préstamo del cobrador (Préstamos Empleados).\n\n¿Continuar?`)) return
    setAplicando(true); setError('')
    try {
      const r = await api.post('/auditorias/faltantes/aplicar', {}, { timeout: 180000 })
      onListo(r.data.mensaje + (r.data.errores?.length ? ` (con ${r.data.errores.length} error(es): ${r.data.errores.join('; ')})` : ''))
    } catch (err) { setError(err.response?.data?.error || 'No se pudo aplicar (revisa tu conexión)') }
    setAplicando(false)
  }
  return (
    <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 mb-4 flex items-center justify-between gap-3 flex-wrap">
      <div className="text-sm text-amber-900">
        <p className="font-semibold">⏳ {info.arqueos + info.no_reportados} faltante(s) confirmados sin cobrar al cobrador · {fmt(info.monto)}</p>
        <p className="text-xs">Al aplicarlos, el saldo de cada cliente queda igual a su tarjeta y el monto se carga al préstamo del cobrador.</p>
        {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
      </div>
      <button onClick={aplicar} disabled={aplicando}
        className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">
        {aplicando ? 'Aplicando…' : 'Aplicar faltantes confirmados'}
      </button>
    </div>
  )
}

function ResumenFaltante({ lista, noReportados = [], titulo, onError }) {
  const conFaltante = lista.filter(a => ['anomalia', 'confirmada'].includes(a.estado) && parseFloat(a.diferencia) > 0)
  const sinMonto = lista.filter(a => ['anomalia', 'confirmada'].includes(a.estado) && !(parseFloat(a.diferencia) > 0)).length
  // Abonos no reportados: suma lo que el arqueo no contaba ya (monto − monto_en_arqueo)
  const nr = noReportados.filter(r => r.estado !== 'aclarado').map(r => ({ ...r, extra: parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0) }))
  if (conFaltante.length === 0 && sinMonto === 0 && nr.length === 0) return null
  const porCobrador = {}
  const sumar = (nombre, monto, confirmado) => {
    porCobrador[nombre] ??= { pendiente: 0, confirmado: 0, cuentas: 0 }
    porCobrador[nombre][confirmado ? 'confirmado' : 'pendiente'] += monto
    porCobrador[nombre].cuentas++
  }
  conFaltante.forEach(a => sumar(a.cobrador?.nombre || '—', parseFloat(a.diferencia), a.estado === 'confirmada'))
  nr.forEach(r => sumar(r.cobrador?.nombre || '—', r.extra, r.estado === 'confirmado'))
  const totalArqueo = conFaltante.reduce((t, a) => t + parseFloat(a.diferencia), 0)
  const totalNR = nr.reduce((t, r) => t + r.extra, 0)
  const total = totalArqueo + totalNR
  const confirmado = conFaltante.filter(a => a.estado === 'confirmada').reduce((t, a) => t + parseFloat(a.diferencia), 0)
    + nr.filter(r => r.estado === 'confirmado').reduce((t, r) => t + r.extra, 0)
  return (
    <div className="bg-red-50 border border-red-300 rounded-2xl p-4 mb-4">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <p className="text-sm font-semibold text-red-800">💰 Faltante detectado en {conFaltante.length + nr.length} registro(s)</p>
        <div className="flex items-center gap-3">
          <p className="text-2xl font-bold text-red-700">{fmt(total)}</p>
          <button onClick={() => imprimirReporteFaltantes(lista, { titulo, noReportados }).catch(() => onError?.('El navegador bloqueó la ventana del PDF — permite ventanas emergentes'))}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white text-red-700 border border-red-300 hover:bg-red-100">
            📄 PDF de faltantes
          </button>
        </div>
      </div>
      <p className="text-xs text-red-700 mt-0.5">
        Confirmado: <strong>{fmt(confirmado)}</strong> · Por aclarar: <strong>{fmt(total - confirmado)}</strong>
        {nr.length > 0 && <> · Arqueos: <strong>{fmt(totalArqueo)}</strong> · 💸 No reportados: <strong>{fmt(totalNR)}</strong></>}
      </p>
      {Object.keys(porCobrador).length > 1 && (
        <div className="mt-2 space-y-0.5">
          {Object.entries(porCobrador).sort((x, y) => (y[1].pendiente + y[1].confirmado) - (x[1].pendiente + x[1].confirmado)).map(([nombre, v]) => (
            <div key={nombre} className="flex justify-between text-xs text-red-800">
              <span>{nombre} ({v.cuentas})</span>
              <span className="font-semibold">{fmt(v.pendiente + v.confirmado)}</span>
            </div>
          ))}
        </div>
      )}
      {sinMonto > 0 && (
        <p className="text-[11px] text-red-600 mt-2">
          + {sinMonto} anomalía(s) sin monto calculable (abono sin registrar sin saldo de tarjeta, o el sistema marca menos deuda que la tarjeta) — revisar una por una.
        </p>
      )}
    </div>
  )
}

const ESTADO_NR = {
  por_aclarar: { label: 'Por aclarar', cls: 'bg-red-100 text-red-700' },
  confirmado:  { label: 'Faltante confirmado', cls: 'bg-red-600 text-white' },
  aclarado:    { label: 'Aclarado', cls: 'bg-blue-100 text-blue-700' },
}

function TarjetaNoReportado({ r, esAdmin, onClick }) {
  return (
    <div role="button" tabIndex={0} onClick={onClick} onKeyDown={e => { if (e.key === 'Enter') onClick() }}
      className="text-left bg-white rounded-2xl shadow p-4 hover:shadow-md transition cursor-pointer">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-gray-800 truncate">{r.cliente?.nombre}</p>
          <p className="text-xs text-gray-400">Cta. {r.cuenta?.numero_cuenta || r.cuenta?.folio_cuenta} · Ruta {r.cliente?.ruta || '—'}</p>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${ESTADO_NR[r.estado]?.cls}`}>{ESTADO_NR[r.estado]?.label}</span>
      </div>
      <p className="text-lg font-bold text-red-700 mt-2">{fmt(r.monto)} <span className="text-xs font-normal text-gray-500">anotado el {fmtFecha(r.fecha_abono)}</span></p>
      <p className="text-xs text-gray-500">Cobrador: <strong>{r.cobrador?.nombre}</strong></p>
      {esAdmin && <p className="text-xs text-gray-400">Registró: {r.registro?.nombre} · {fmtFecha(r.created_at)}</p>}
      {parseFloat(r.monto_en_arqueo) > 0 && <p className="text-[11px] text-amber-700">{fmt(r.monto_en_arqueo)} ya contados en el arqueo de la cuenta</p>}
      {r.tiene_foto && <p className="text-[11px] text-gray-400">📷 con foto</p>}
    </div>
  )
}

function ModalNoReportado({ cobradores, onClose, onListo }) {
  const [q, setQ] = useState('')
  const [resultados, setResultados] = useState([])
  const [buscando, setBuscando] = useState(false)
  const [cuenta, setCuenta] = useState(null)   // cuenta elegida + { saldo_actual }
  const [idCobrador, setIdCobrador] = useState('')
  const [fecha, setFecha] = useState('')
  const [monto, setMonto] = useState('')
  const [comentario, setComentario] = useState('')
  const [foto, setFoto] = useState(null)
  const [procesandoFoto, setProcesandoFoto] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const clave = useRef(null)

  useEffect(() => {
    if (cuenta || q.trim().length < 2) { setResultados([]); return }
    const t = setTimeout(async () => {
      setBuscando(true)
      try { const r = await api.get('/auditorias/buscar', { params: { q: q.trim() }, timeout: 10000 }); setResultados(r.data); setError('') }
      catch { setError('No se pudo buscar (revisa tu conexión)') }
      setBuscando(false)
    }, 350)
    return () => clearTimeout(t)
  }, [q, cuenta])

  const elegir = async (c) => {
    setError('')
    try {
      const r = await api.get(`/abonos-no-reportados/cuenta/${c.id_cuenta}`, { timeout: 10000 })
      setCuenta({ ...c, saldo_actual: r.data.saldo_actual })
      setIdCobrador(r.data.id_cobrador_sugerido ? String(r.data.id_cobrador_sugerido) : '')
    } catch (err) { setError(err.response?.data?.error || 'No se pudo cargar la cuenta (revisa tu conexión)') }
  }

  const procesarFoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setProcesandoFoto(true)
    try { setFoto(await comprimirImagen(file, 1280, 0.7)) }
    catch { setError('No se pudo procesar la foto') }
    finally { setProcesandoFoto(false) }
  }

  const guardar = async () => {
    setError('')
    const m = parseFloat(monto)
    if (!idCobrador) { setError('Elige el cobrador responsable'); return }
    if (!fecha) { setError('Captura la fecha que tiene anotada el abono'); return }
    if (!m || m <= 0) { setError('Captura el monto'); return }
    if (m > parseFloat(cuenta.saldo_actual)) { setError(`El abono es mayor al saldo de la cuenta (${fmt(cuenta.saldo_actual)})`); return }
    const nombreCob = cobradores.find(c => String(c.id_usuario) === idCobrador)?.nombre
    if (!confirm(`¿Registrar abono no reportado de ${fmt(m)} a cargo de ${nombreCob}? Se le bajará el saldo al cliente y sumará al faltante del cobrador.`)) return
    setGuardando(true)
    if (!clave.current) clave.current = crypto.randomUUID()
    try {
      const r = await api.post('/abonos-no-reportados', {
        id_cuenta: cuenta.id_cuenta, id_cobrador: parseInt(idCobrador), monto: m, fecha_abono: fecha,
        comentario, foto, idempotency_key: clave.current,
      }, { timeout: 30000 })
      onListo(r.data.mensaje)
    } catch (err) {
      const d = err.response?.data
      setError(d?.error ? `${d.error}${d.detalle ? ` (${d.detalle.slice(0, 200)})` : ''}` : 'No se pudo guardar (revisa tu conexión e intenta de nuevo)')
      setGuardando(false)
    }
  }

  return (
    <Modal titulo="💸 Abono no reportado" onClose={onClose}>
      {!cuenta ? (
        <>
          <p className="text-sm text-gray-500">Busca la cuenta del cliente que tiene el abono anotado en la tarjeta.</p>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Ej: 245-C o Juan Pérez" className={INPUT} />
          {buscando && <p className="text-xs text-gray-400">Buscando…</p>}
          <div className="space-y-2">
            {resultados.map(c => (
              <button key={c.id_cuenta} onClick={() => elegir(c)} className="w-full text-left border border-gray-200 rounded-lg p-2 hover:bg-gray-50">
                <p className="text-sm font-medium text-gray-800 truncate">{c.cliente?.nombre}</p>
                <p className="text-xs text-gray-400">{c.numero_cuenta || c.folio_cuenta} · {c.cliente?.colonia || '—'} · Ruta {c.cliente?.ruta || '—'}</p>
              </button>
            ))}
            {!buscando && q.trim().length >= 2 && resultados.length === 0 && !error && <p className="text-sm text-gray-400 text-center">Sin resultados</p>}
          </div>
        </>
      ) : (
        <>
          <div className="bg-gray-50 rounded-xl p-3 text-sm flex items-start justify-between gap-2">
            <div>
              <p className="font-medium text-gray-800">{cuenta.cliente?.nombre}</p>
              <p className="text-xs text-gray-500">Cta. {cuenta.numero_cuenta || cuenta.folio_cuenta} · Ruta {cuenta.cliente?.ruta || '—'} · Saldo en sistema {fmt(cuenta.saldo_actual)}</p>
            </div>
            <button onClick={() => { setCuenta(null); setResultados([]) }} className="text-xs text-indigo-600 shrink-0">Cambiar</button>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Cobrador responsable *</label>
            <select value={idCobrador} onChange={e => setIdCobrador(e.target.value)} className={INPUT}>
              <option value="">Elige…</option>
              {cobradores.map(c => <option key={c.id_usuario} value={c.id_usuario}>{c.nombre}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Fecha anotada *</label>
              <input type="date" max={hoyLocal()} value={fecha} onChange={e => setFecha(e.target.value)} className={INPUT} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Monto *</label>
              <input type="number" step="0.01" min="0" inputMode="decimal" value={monto} onChange={e => setMonto(e.target.value)} placeholder="0.00" className={`${INPUT} font-bold`} />
            </div>
          </div>
          <p className="text-[11px] text-gray-500">Si hay varios abonos sin reportar en la misma tarjeta, registra cada uno por separado con su fecha.</p>
          <div>
            <p className="text-xs font-medium text-gray-600 mb-1">Foto de la tarjeta (evidencia)</p>
            {foto ? (
              <div className="flex items-center gap-3">
                <img src={foto} alt="Tarjeta" className="w-20 h-20 object-cover rounded-lg border" />
                <button type="button" onClick={() => setFoto(null)} className="text-xs text-red-600 font-medium">Quitar foto</button>
              </div>
            ) : (
              <label className={`flex items-center justify-center bg-white border border-indigo-300 rounded-lg px-3 py-2 text-xs font-medium text-indigo-700 cursor-pointer hover:bg-indigo-50 ${procesandoFoto ? 'opacity-50 pointer-events-none' : ''}`}>
                {procesandoFoto ? 'Procesando…' : '📷 Foto / galería'}
                <input type="file" accept="image/*" className="hidden" onChange={procesarFoto} />
              </label>
            )}
          </div>
          <textarea rows={2} value={comentario} onChange={e => setComentario(e.target.value)} className={INPUT}
            placeholder="Ej: anotado en la tarjeta del cobrador, el cliente lo confirma" />
          {error && <p className="text-red-600 text-sm">{error}</p>}
          <button onClick={guardar} disabled={guardando || procesandoFoto}
            className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm font-medium disabled:opacity-50">
            {guardando ? 'Guardando…' : '💾 Registrar abono no reportado'}
          </button>
        </>
      )}
      {!cuenta && error && <p className="text-red-600 text-sm">{error}</p>}
    </Modal>
  )
}

function ModalDetalleNR({ r, esAdmin, onClose, onCambio }) {
  const [foto, setFoto] = useState(null)
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!r.tiene_foto) return
    api.get(`/abonos-no-reportados/${r.id_abono_nr}/foto`, { timeout: 20000 }).then(x => setFoto(x.data.foto)).catch(() => {})
  }, [r])

  const subirFoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setGuardando(true); setError('')
    try {
      const f = await comprimirImagen(file, 1280, 0.7)
      await api.put(`/abonos-no-reportados/${r.id_abono_nr}/foto`, { foto: f }, { timeout: 30000 })
      setFoto(f)
    } catch (err) { setError(err.response?.data?.error || 'No se pudo guardar la foto') }
    setGuardando(false)
  }

  const resolver = async (decision) => {
    if (!nota.trim()) { setError('Escribe una nota de cómo se resolvió'); return }
    if (decision === 'confirmado' && !confirm('¿Confirmar el faltante? Se cargará al préstamo del cobrador en Préstamos Empleados.')) return
    setGuardando(true); setError('')
    try {
      const res = await api.put(`/abonos-no-reportados/${r.id_abono_nr}/resolver`, { decision, nota }, { timeout: 30000 })
      onCambio(res.data?.mensaje)
    } catch (err) { setError(err.response?.data?.error || 'No se pudo guardar'); setGuardando(false) }
  }

  return (
    <Modal titulo={r.cliente?.nombre} onClose={onClose} subtitulo={
      <p className="text-xs text-gray-400">Cta. {r.cuenta?.numero_cuenta || r.cuenta?.folio_cuenta} · Cobrador: <strong>{r.cobrador?.nombre}</strong> · Registró: {r.registro?.nombre}</p>
    }>
      <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${ESTADO_NR[r.estado]?.cls}`}>{ESTADO_NR[r.estado]?.label}</span>
        <span>Registrado {fmtFechaHora(r.created_at)}</span>
      </div>
      <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-800 space-y-1">
        <p>Abono de <strong>{fmt(r.monto)}</strong> anotado el <strong>{fmtFecha(r.fecha_abono)}</strong>, no registrado ni entregado.</p>
        <p className="text-xs">Saldo del cliente: {fmt(r.pago?.saldo_anterior)} → {fmt(r.pago?.saldo_nuevo)} (ya aplicado)</p>
        {parseFloat(r.monto_en_arqueo) > 0 && <p className="text-xs">{fmt(r.monto_en_arqueo)} ya estaban contados en el arqueo de esta cuenta: al faltante solo suman {fmt(parseFloat(r.monto) - parseFloat(r.monto_en_arqueo))}.</p>}
      </div>
      {r.comentario && <div className="bg-gray-50 rounded-xl p-3 text-sm"><p className="text-xs font-semibold text-gray-500 mb-1">Comentario</p>{r.comentario}</div>}
      <div>
        <p className="text-xs font-semibold text-gray-500 mb-1">Foto de la tarjeta</p>
        {foto ? <img src={foto} alt="Tarjeta" className="rounded-lg border w-full" />
          : r.tiene_foto ? <p className="text-xs text-gray-400">Cargando…</p> : <p className="text-xs text-gray-400">Sin foto</p>}
        <label className={`inline-block mt-2 text-xs text-indigo-600 font-medium cursor-pointer ${guardando ? 'opacity-50 pointer-events-none' : ''}`}>
          {foto || r.tiene_foto ? '📷 Cambiar foto' : '+📷 Agregar foto'}
          <input type="file" accept="image/*" className="hidden" onChange={subirFoto} />
        </label>
      </div>
      {r.estado !== 'por_aclarar' && (
        <div className={`rounded-xl p-3 text-sm ${r.estado === 'confirmado' ? 'bg-red-50 border border-red-300 text-red-800' : 'bg-blue-50 border border-blue-200 text-blue-800'}`}>
          <p className="text-xs font-semibold mb-1">{ESTADO_NR[r.estado].label} por {r.resolvio?.nombre} el {fmtFecha(r.fecha_resolucion)}</p>
          {r.nota_resolucion}
          {r.estado === 'confirmado' && (r.id_movimiento_prestamo
            ? <p className="text-xs mt-2 pt-2 border-t border-red-200">✅ {fmt(parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0))} cargados al préstamo de {r.cobrador?.nombre}</p>
            : parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0) > 0 && <p className="text-xs mt-2 pt-2 border-t border-red-200">⏳ Aún no se carga al cobrador (usa "Aplicar faltantes confirmados").</p>)}
        </div>
      )}
      {error && <p className="text-red-600 text-sm">{error}</p>}
      {esAdmin && r.estado === 'por_aclarar' && (
        <div className="border-t pt-4 space-y-2">
          <p className="text-sm font-semibold text-gray-700">Resolver</p>
          <textarea rows={2} value={nota} onChange={e => setNota(e.target.value)} className={INPUT}
            placeholder="Ej: el cobrador entregó el dinero / se le descontará de su comisión…" />
          <div className="flex gap-2">
            <button onClick={() => resolver('aclarado')} disabled={guardando}
              className="flex-1 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">✓ Aclarado (entregó el dinero)</button>
            <button onClick={() => resolver('confirmado')} disabled={guardando}
              className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">⚠ Confirmar faltante</button>
          </div>
        </div>
      )}
    </Modal>
  )
}

// El cliente no tiene domicilio con coordenadas: el supervisor, parado en la
// casa, guarda la ubicación del GPS como "Domicilio" principal (también sin señal).
function AgregarDomicilio({ cl, onGuardado }) {
  const [abierto, setAbierto] = useState(false)
  const [gps, setGps] = useState(null) // { lat, lng, precision }
  const [buscando, setBuscando] = useState(false)
  const [descripcion, setDescripcion] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [listo, setListo] = useState('')
  const clave = useRef(null)

  if (!cl?.id_cliente) return null
  if (listo) return <div className="bg-green-50 border border-green-300 rounded-xl p-3 text-sm text-green-800">{listo}</div>

  const tomarGPS = () => {
    setError('')
    if (!navigator.geolocation) { setError('Este celular no tiene GPS disponible'); return }
    setBuscando(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { setGps({ lat: coords.latitude, lng: coords.longitude, precision: Math.round(coords.accuracy) }); setBuscando(false) },
      () => { setError('No se pudo obtener la ubicación. Activa el GPS y da permiso de ubicación.'); setBuscando(false) },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    )
  }

  const guardar = async () => {
    if (!gps) return
    setGuardando(true); setError('')
    if (!clave.current) clave.current = crypto.randomUUID()
    const plus_code = encodePlusCode(gps.lat, gps.lng)
    const payload = {
      etiqueta: 'Domicilio', es_principal: true,
      descripcion: descripcion.trim() || 'Capturada en supervisión',
      latitud: gps.lat, longitud: gps.lng, plus_code, idempotency_key: clave.current,
    }
    const local = { latitud: gps.lat, longitud: gps.lng, plus_code }
    const sinSenal = () => {
      encolarUbicacionNombrada({ idCliente: cl.id_cliente, editando: null, payload })
      onGuardado?.(cl.id_cliente, local)
      setListo('📴 Ubicación guardada sin conexión — se enviará cuando haya señal')
    }
    try {
      if (!navigator.onLine) sinSenal()
      else {
        await api.post(`/clientes/${cl.id_cliente}/ubicaciones`, payload, { timeout: 15000 })
        onGuardado?.(cl.id_cliente, local)
        setListo('✅ Ubicación del domicilio guardada')
      }
    } catch (err) {
      if (err.response) setError(err.response.data?.error || 'No se pudo guardar la ubicación')
      else sinSenal()
    } finally { setGuardando(false) }
  }

  if (!abierto) {
    return (
      <button onClick={() => { setAbierto(true); tomarGPS() }}
        className="w-full py-2.5 bg-orange-50 border border-orange-300 text-orange-800 hover:bg-orange-100 rounded-xl text-sm font-medium">
        📍 Este cliente no tiene ubicación — agregar domicilio
      </button>
    )
  }
  return (
    <div className="bg-orange-50 border border-orange-300 rounded-xl p-3 text-sm space-y-2">
      <p className="font-semibold text-orange-800">📍 Ubicación del domicilio</p>
      <p className="text-xs text-orange-700">Tómala parado afuera de la casa del cliente.</p>
      {buscando && <p className="text-xs text-gray-600">Buscando señal GPS…</p>}
      {gps && (
        <div className="text-xs text-gray-700 space-y-0.5">
          <p>{gps.lat.toFixed(6)}, {gps.lng.toFixed(6)} · precisión ~{gps.precision} m
            {gps.precision > 50 && <span className="text-amber-700"> (baja, intenta de nuevo al aire libre)</span>}</p>
          <a href={`https://maps.google.com/?q=${gps.lat},${gps.lng}`} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Ver en Maps</a>
        </div>
      )}
      <textarea value={descripcion} onChange={e => setDescripcion(e.target.value)} rows={2}
        placeholder={cl.direccion ? 'Referencias (opcional): color de la casa, entre calles…' : 'Dirección y referencias (calle, número, color de la casa…)'}
        className="w-full border rounded-lg px-3 py-2 text-sm" />
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button onClick={tomarGPS} disabled={buscando || guardando}
          className="flex-1 py-2 bg-white border border-orange-300 rounded-lg text-xs font-medium disabled:opacity-50">🔄 Volver a tomar</button>
        <button onClick={guardar} disabled={!gps || buscando || guardando}
          className="flex-1 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-lg text-xs font-medium disabled:opacity-50">
          {guardando ? 'Guardando…' : 'Guardar ubicación'}</button>
      </div>
    </div>
  )
}

// Lista dividida por supervisión (id_lote), la más reciente primero y
// abierta; las anteriores contraídas. Lo que no pertenece a una supervisión
// (cuenta agregada a mano, abono no reportado sin supervisión activa) va
// aparte por cobrador. Se usa en Anomalías, No reportados e Historial.
function PorSupervision({ items, infoLotes, fechaDe, stats, renderItem, sueltos = 'Arqueos sueltos' }) {
  const grupos = {}
  for (const it of items) {
    const k = it.id_lote || `manual-${it.id_cobrador}`
    const g = grupos[k] ??= { k, manual: !it.id_lote, cobrador: it.cobrador?.nombre || '—', supervisor: it.supervisor?.nombre, items: [], ini: infoLotes[it.id_lote]?.ini || null, ult: null }
    g.items.push(it)
    const f = fechaDe(it) ? new Date(fechaDe(it)) : null
    if (f && (!g.ult || f > g.ult)) g.ult = f
    if (f && g.manual && (!g.ini || f < g.ini)) g.ini = f
  }
  const orden = Object.values(grupos).sort((x, y) => (x.manual - y.manual) || ((y.ini || y.ult || 0) - (x.ini || x.ult || 0)))
  const [abiertos, setAbiertos] = useState(() => new Set(orden.slice(0, 1).map(g => g.k)))
  const alternar = k => setAbiertos(prev => { const s = new Set(prev); s.has(k) ? s.delete(k) : s.add(k); return s })
  const fCorta = d => d ? d.toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short' }) : '—'
  // Con un solo grupo no hace falta dividir
  if (orden.length === 1 && !orden[0].manual) orden[0].unico = true

  return (
    <div className="space-y-3">
      {orden.map((g, i) => {
        const abierto = abiertos.has(g.k) || g.unico
        const cerrada = !g.manual && infoLotes[g.k]?.cerrada
        return (
          <div key={g.k} className={`rounded-2xl border ${i === 0 && !g.manual ? 'border-indigo-300 bg-indigo-50/40' : 'border-gray-200 bg-gray-50'}`}>
            <button type="button" onClick={() => alternar(g.k)} className="w-full text-left px-4 py-3">
              <p className="font-semibold text-gray-800">
                {abierto ? '▾' : '▸'} {g.manual ? sueltos : 'Supervisión'} · {g.cobrador}
                {i === 0 && !g.manual && <span className="ml-2 px-2 py-0.5 rounded-full text-[11px] bg-indigo-600 text-white align-middle">Más reciente</span>}
                {!g.manual && <span className={`ml-2 px-2 py-0.5 rounded-full text-[11px] align-middle ${cerrada ? 'bg-gray-200 text-gray-600' : 'bg-green-100 text-green-700'}`}>{cerrada ? '🔒 Cerrada' : 'En curso'}</span>}
              </p>
              <p className="text-xs text-gray-500">
                {fCorta(g.ini)} – {fCorta(g.ult)} · {g.items.length} registro(s){g.supervisor && infoLotes._admin ? ` · ${g.supervisor}` : ''}
              </p>
              <p className="text-xs mt-0.5 flex flex-wrap gap-x-3">{stats(g.items)}</p>
            </button>
            {abierto && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 px-3 pb-3">
                {g.items.map(renderItem)}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

const statsArqueos = items => {
  const n = e => items.filter(a => e.includes(a.estado)).length
  const faltante = items.filter(a => ['anomalia', 'confirmada'].includes(a.estado) && parseFloat(a.diferencia) > 0).reduce((s, a) => s + parseFloat(a.diferencia), 0)
  return <>
    {n(['sin_anomalia', 'aclarada']) > 0 && <span className="text-green-700">✓ {n(['sin_anomalia', 'aclarada'])} cuadran</span>}
    {n(['anomalia']) > 0 && <span className="text-red-600">⚠ {n(['anomalia'])} por aclarar</span>}
    {n(['confirmada']) > 0 && <span className="text-red-700">✖ {n(['confirmada'])} confirmadas</span>}
    {n(['no_realizada']) > 0 && <span className="text-amber-700">{n(['no_realizada'])} no localizadas</span>}
    {faltante > 0 && <span className="text-red-700 font-semibold">💰 {fmt(faltante)}</span>}
  </>
}
const statsNR = items => {
  const vivos = items.filter(r => r.estado !== 'aclarado')
  const monto = vivos.reduce((s, r) => s + parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0), 0)
  const n = e => items.filter(r => r.estado === e).length
  return <>
    {n('por_aclarar') > 0 && <span className="text-amber-700">⏳ {n('por_aclarar')} por aclarar</span>}
    {n('confirmado') > 0 && <span className="text-red-700">✖ {n('confirmado')} confirmados</span>}
    {n('aclarado') > 0 && <span className="text-blue-700">✓ {n('aclarado')} aclarados</span>}
    {monto > 0 && <span className="text-red-700 font-semibold">💰 {fmt(monto)}</span>}
  </>
}

function TarjetaAuditoria({ a, esAdmin, onClick }) {
  const cl = a.cliente
  const dif = a.diferencia != null ? parseFloat(a.diferencia) : null
  return (
    <div role="button" tabIndex={0} onClick={onClick} onKeyDown={e => { if (e.key === 'Enter') onClick() }}
      className="text-left bg-white rounded-2xl shadow p-4 hover:shadow-md transition cursor-pointer">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-gray-800 truncate">{cl?.nombre}</p>
          <p className="text-xs text-gray-400">
            {a.cuenta?.numero_cuenta ? `Cta. ${a.cuenta.numero_cuenta}` : a.cuenta?.folio_cuenta} · Ruta {cl?.ruta || '—'}
            {cl?.dia_cobranza && ` · ${LABEL_DIA[cl.dia_cobranza]}`}
          </p>
        </div>
        <BadgeEstado estado={a.estado} />
      </div>
      <p className="text-xs text-gray-500 mt-2">
        {[cl?.colonia, cl?.municipio].filter(Boolean).join(', ') || cl?.direccion || 'Sin dirección'}
      </p>
      <p className="text-xs text-gray-500">Cobrador: <strong>{a.cobrador?.nombre}</strong></p>
      {a.estado === 'por_visitar' && !coordsCliente(cl) && <p className="text-[11px] text-orange-600 font-medium">📍 Sin ubicación registrada — agrégala al visitarlo</p>}
      {esAdmin && <p className="text-xs text-gray-400">Auditor: {a.supervisor?.nombre}</p>}
      {a.estado === 'por_visitar' ? (
        a.motivos_seleccion?.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-2">
            {a.motivos_seleccion.map(m => (
              <span key={m} className="px-2 py-0.5 bg-amber-50 text-amber-700 rounded-full text-[11px]">⚠ {m}</span>
            ))}
          </div>
        )
      ) : (
        <div className="mt-2 text-xs text-gray-500 space-y-0.5">
          <p>{RESULTADO[a.resultado] || '—'} · {fmtFecha(a.fecha_auditoria)}</p>
          {dif != null && Math.abs(dif) >= 1 && (
            <p className="font-semibold text-red-600">Diferencia: {fmt(dif)}</p>
          )}
          {a.abono_no_registrado && <p className="font-semibold text-red-600">Abono en tarjeta sin registrar</p>}
          {a.cliente_reporta_inconsistencia && <p className="font-semibold text-red-600">El cliente reporta pagos no reflejados</p>}
        </div>
      )}
    </div>
  )
}

function ListaCobradores({ cobradores, onTarjetero, onVer }) {
  if (cobradores.length === 0) {
    return <div className="bg-white rounded-2xl shadow p-12 text-center text-gray-400">No hay cobradores activos</div>
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {cobradores.map(c => {
        const pct = c.auditadas_90d > 0 ? Math.round((c.cuadran_90d / c.auditadas_90d) * 100) : null
        return (
          <div key={c.id_usuario} className="bg-white rounded-2xl shadow p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold text-gray-800">{c.nombre}</p>
                <p className="text-xs text-gray-400">Rutas: {c.rutas_asignadas?.join(', ') || '—'} · {c.cuentas_cartera} cuentas</p>
              </div>
              {(c.anomalias_pendientes > 0 || c.confirmadas_90d > 0 || c.faltante_total > 0) && (
                <span className="px-2 py-0.5 bg-red-100 text-red-700 rounded-full text-[11px] font-medium">⚠️ Revisar</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs mt-3">
              <span className="text-gray-500">Arqueos (90 días)</span><span className="text-right font-medium">{c.auditadas_90d}</span>
              <span className="text-gray-500">Cuadran</span><span className="text-right font-medium">{pct != null ? `${pct}%` : '—'}</span>
              <span className="text-gray-500">Anomalías pendientes</span><span className={`text-right font-medium ${c.anomalias_pendientes ? 'text-red-600' : ''}`}>{c.anomalias_pendientes}</span>
              <span className="text-gray-500">Faltantes confirmados</span><span className={`text-right font-medium ${c.confirmadas_90d ? 'text-red-600' : ''}`}>{c.confirmadas_90d}</span>
              <span className="text-gray-500">Faltante por aclarar</span><span className={`text-right font-medium ${c.faltante_pendiente ? 'text-red-600' : ''}`}>{fmt(c.faltante_pendiente)}</span>
              <span className="text-gray-500">Faltante confirmado</span><span className={`text-right font-bold ${c.faltante_confirmado ? 'text-red-700' : ''}`}>{fmt(c.faltante_confirmado)}</span>
              <span className="text-gray-500">Por visitar</span><span className="text-right font-medium">{c.por_visitar}</span>
              <span className="text-gray-500">Último arqueo</span><span className="text-right font-medium">{fmtFecha(c.ultima_auditoria)}</span>
            </div>
            <div className="flex gap-2 mt-3">
              <button onClick={() => onTarjetero(c.id_usuario)} className="flex-1 text-xs px-3 py-2 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg font-medium hover:bg-indigo-100">📇 Supervisar tarjetero</button>
              <button onClick={() => onVer(c.id_usuario)} className="flex-1 text-xs px-3 py-2 bg-gray-50 text-gray-700 border border-gray-200 rounded-lg font-medium hover:bg-gray-100">📋 Historial</button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Modal({ titulo, subtitulo, onClose, children, ancho = 'max-w-lg' }) {
  return (
    <div className="fixed inset-0 bg-black bg-opacity-40 flex items-center justify-center z-50 p-4">
      <div className={`bg-white rounded-2xl shadow-xl w-full ${ancho} max-h-[92vh] overflow-y-auto`}>
        <div className="flex items-start justify-between p-5 border-b sticky top-0 bg-white z-10">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-gray-800">{titulo}</h3>
            {subtitulo}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
        </div>
        <div className="p-5 space-y-4">{children}</div>
      </div>
    </div>
  )
}

function ModalTarjetero({ cobradores, inicial, onClose, onListo }) {
  const [idCobrador, setIdCobrador] = useState(inicial || '')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const sel = cobradores.find(c => String(c.id_usuario) === String(idCobrador))

  const iniciar = async () => {
    if (!idCobrador) { setError('Elige un cobrador'); return }
    setGuardando(true); setError('')
    try {
      const r = await api.post('/auditorias/tarjetero', { id_cobrador: parseInt(idCobrador) }, { timeout: 30000 })
      onListo(r.data.mensaje, idCobrador)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo iniciar la supervisión (revisa tu conexión)')
      setGuardando(false)
    }
  }

  return (
    <Modal titulo="📇 Supervisar tarjetero completo" onClose={onClose}>
      <p className="text-sm text-gray-500">
        Se agregan <strong>todas</strong> las cuentas que cobra este cobrador para revisarlas durante la semana, ordenadas
        por día de cobranza. En cada domicilio se compara la tarjeta del cliente contra lo registrado.
        En rutas compartidas solo entran las cuentas en las que él hizo el último cobro.
      </p>
      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Cobrador</label>
        <select value={idCobrador} onChange={e => setIdCobrador(e.target.value)} className={INPUT}>
          <option value="">Selecciona…</option>
          {cobradores.map(c => <option key={c.id_usuario} value={c.id_usuario}>{c.nombre} — ruta {c.rutas_asignadas?.join(', ') || '—'}</option>)}
        </select>
      </div>
      {sel?.por_visitar > 0 && (
        <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2">
          Ya hay {sel.por_visitar} cuenta(s) de {sel.nombre} pendientes de revisar; solo se agregarán las que falten.
        </p>
      )}
      {error && <p className="text-red-600 text-sm">{error}</p>}
      <div className="flex gap-2">
        <button onClick={onClose} className="flex-1 py-2 border border-gray-300 text-gray-600 rounded-lg text-sm font-medium hover:bg-gray-50">Cancelar</button>
        <button onClick={iniciar} disabled={guardando} className="flex-1 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">
          {guardando ? 'Preparando…' : 'Iniciar supervisión'}
        </button>
      </div>
    </Modal>
  )
}

function ModalBuscar({ onClose, onListo }) {
  const [q, setQ] = useState('')
  const [resultados, setResultados] = useState([])
  const [buscando, setBuscando] = useState(false)
  const [error, setError] = useState('')
  const [agregando, setAgregando] = useState(null)

  useEffect(() => {
    if (q.trim().length < 2) { setResultados([]); return }
    const t = setTimeout(async () => {
      setBuscando(true)
      try {
        const r = await api.get('/auditorias/buscar', { params: { q: q.trim() }, timeout: 10000 })
        setResultados(r.data); setError('')
      } catch { setError('No se pudo buscar (revisa tu conexión)') }
      setBuscando(false)
    }, 350)
    return () => clearTimeout(t)
  }, [q])

  const agregar = async (id_cuenta) => {
    setAgregando(id_cuenta); setError('')
    try {
      const r = await api.post('/auditorias', { id_cuenta }, { timeout: 15000 })
      onListo(r.data.mensaje)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo agregar (revisa tu conexión)')
      setAgregando(null)
    }
  }

  return (
    <Modal titulo="🔎 Auditar cuenta específica" onClose={onClose}>
      <p className="text-sm text-gray-500">Por ejemplo, si un cliente avisó que pagó y no se le reflejó. Busca por número de cuenta, expediente o nombre.</p>
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Ej: 245-C o Juan Pérez" className={INPUT} />
      {buscando && <p className="text-xs text-gray-400">Buscando…</p>}
      {error && <p className="text-red-600 text-sm">{error}</p>}
      <div className="space-y-2">
        {resultados.map(c => (
          <div key={c.id_cuenta} className="flex items-center justify-between gap-2 border border-gray-200 rounded-lg p-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-800 truncate">{c.cliente?.nombre}</p>
              <p className="text-xs text-gray-400">{c.numero_cuenta || c.folio_cuenta} · {c.cliente?.colonia || '—'} · Ruta {c.cliente?.ruta || '—'}</p>
            </div>
            <button onClick={() => agregar(c.id_cuenta)} disabled={agregando != null}
              className="shrink-0 text-xs px-3 py-1.5 bg-indigo-600 text-white rounded-lg font-medium disabled:opacity-50">
              {agregando === c.id_cuenta ? '…' : 'Agregar'}
            </button>
          </div>
        ))}
        {!buscando && q.trim().length >= 2 && resultados.length === 0 && !error && (
          <p className="text-sm text-gray-400 text-center">Sin resultados</p>
        )}
      </div>
    </Modal>
  )
}

function ModalArqueo({ a, esAdmin, onClose, onRegistrado, onCancelado, onUbicacion }) {
  const cl = a.cliente
  const [resultado, setResultado] = useState('revisada')
  const [saldoTarjeta, setSaldoTarjeta] = useState('')
  const [fechaUltimo, setFechaUltimo] = useState('')
  const [montoUltimo, setMontoUltimo] = useState('')
  const [reporta, setReporta] = useState(false)
  const [comentario, setComentario] = useState('')
  const [foto, setFoto] = useState(null)
  const [procesandoFoto, setProcesandoFoto] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [respuesta, setRespuesta] = useState(null) // auditoría ya comparada por el servidor
  // Misma clave y misma hora de visita en todos los reintentos de este arqueo.
  const intento = useRef(null)

  const procesarFoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setProcesandoFoto(true)
    try { setFoto(await comprimirImagen(file, 900, 0.6)) }
    catch { setError('No se pudo procesar la foto') }
    finally { setProcesandoFoto(false) }
  }

  const guardar = async () => {
    setError('')
    if (resultado === 'revisada' && (saldoTarjeta === '' || parseFloat(saldoTarjeta) < 0)) { setError('Captura el saldo que marca la tarjeta'); return }
    if (resultado === 'no_localizado' && !comentario.trim()) { setError('Escribe qué pasó (no estaba, cambió de domicilio…)'); return }
    if (resultado === 'revisada' && !foto && !confirm('No tomaste foto de la tarjeta. Sin foto no hay evidencia si hay un faltante. ¿Guardar así?')) return

    setGuardando(true)
    if (!intento.current) intento.current = { idempotency_key: crypto.randomUUID(), fecha_auditoria: new Date().toISOString() }
    const gps = await obtenerGPS()
    const payload = {
      resultado,
      saldo_tarjeta: resultado === 'revisada' ? parseFloat(saldoTarjeta) : null,
      fecha_ultimo_abono_tarjeta: resultado !== 'no_localizado' ? (fechaUltimo || null) : null,
      monto_ultimo_abono_tarjeta: resultado !== 'no_localizado' && montoUltimo !== '' ? parseFloat(montoUltimo) : null,
      cliente_reporta_inconsistencia: resultado !== 'no_localizado' && reporta,
      comentario,
      foto_tarjeta: foto,
      latitud: gps?.lat ?? null,
      longitud: gps?.lng ?? null,
      ...(a._repaso && { repaso: true }),
      ...intento.current,
    }
    const encolar = () => {
      // id_cuenta: para que la cola lo suba ANTES que un abono de la misma
      // cuenta (el servidor exige el arqueo guardado para aceptar el abono).
      encolarArqueo({ id_auditoria: a.id_auditoria, id_cuenta: a.id_cuenta, payload })
      onRegistrado(a.id_auditoria, true)
      setRespuesta({ _offline: true, estado: resultado === 'no_localizado' ? 'no_realizada' : null })
      setGuardando(false)
    }
    if (!navigator.onLine) { encolar(); return }
    try {
      const r = await api.put(`/auditorias/${a.id_auditoria}/registrar`, payload, { timeout: 30000 })
      setRespuesta(r.data.auditoria)
      onRegistrado(a.id_auditoria, false)
    } catch (err) {
      if (err.response) { setError(err.response.data?.error || 'Error al guardar'); setGuardando(false) }
      else encolar()
    }
  }

  const cancelar = async () => {
    if (!confirm('¿Quitar este arqueo de la lista? Queda registrado como cancelado.')) return
    setGuardando(true)
    try {
      await api.put(`/auditorias/${a.id_auditoria}/cancelar`, {}, { timeout: 15000 })
      onCancelado(a.id_auditoria)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo cancelar (revisa tu conexión)')
      setGuardando(false)
    }
  }

  const maps = enlaceMaps(cl)
  const subtitulo = (
    <>
      <p className="text-xs text-gray-400">{a.cuenta?.numero_cuenta ? `Cta. ${a.cuenta.numero_cuenta}` : a.cuenta?.folio_cuenta} · Ruta {cl?.ruta || '—'}{cl?.dia_cobranza && ` · ${LABEL_DIA[cl.dia_cobranza]}`} · Cobrador: {a.cobrador?.nombre}</p>
      {maps && <a href={maps} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 hover:underline">📍 Ir con Maps</a>}
    </>
  )

  if (respuesta) {
    return (
      <Modal titulo={cl?.nombre} subtitulo={subtitulo} onClose={onClose}>
        {respuesta._offline
          ? <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-sm text-amber-800">📴 Arqueo guardado sin conexión — la comparación se hará cuando se envíe.</div>
          : <ResultadoComparacion a={respuesta} />}
        {!coordsCliente(cl) && <AgregarDomicilio cl={cl} onGuardado={onUbicacion} />}
        {respuesta.estado !== 'no_realizada' && (
          <AbonoSupervision a={a} saldo={respuesta._offline ? (resultado === 'revisada' && saldoTarjeta !== '' ? parseFloat(saldoTarjeta) : null) : respuesta.saldo_sistema} />
        )}
        <button onClick={onClose} className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-medium">Listo</button>
      </Modal>
    )
  }

  const OPCIONES = [
    { v: 'revisada', t: '📇 Vi la tarjeta' },
    { v: 'sin_tarjeta', t: '🚫 No tiene tarjeta' },
    { v: 'no_localizado', t: '🏚️ No lo encontré' },
  ]

  return (
    <Modal titulo={cl?.nombre} subtitulo={subtitulo} onClose={onClose}>
      <div className="bg-gray-50 rounded-xl p-3 text-sm space-y-1">
        <p><strong>Dirección:</strong> {[cl?.direccion, cl?.colonia, cl?.municipio].filter(Boolean).join(', ') || '—'}</p>
        {cl?.referencias && <p><strong>Referencias:</strong> {cl.referencias}</p>}
        {cl?.telefono && <p><strong>Teléfono:</strong> <a href={`tel:${cl.telefono}`} className="text-blue-600">{cl.telefono}</a></p>}
        {a.motivos_seleccion?.length > 0 && <p className="text-xs text-amber-700">⚠ Poner atención: {a.motivos_seleccion.join(' · ')}</p>}
      </div>

      {!coordsCliente(cl) && <AgregarDomicilio cl={cl} onGuardado={onUbicacion} />}

      {a._repaso && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs text-amber-800 space-y-1">
          <p>🔁 <strong>Repaso.</strong> 1ª visita {fmtFechaHora(a.fecha_auditoria)}: no localizado{a.comentario ? ` — ${a.comentario}` : ''}.</p>
          <p>Si ya le cobraste y lo anotaste en la tarjeta, captura el saldo <strong>de antes de tu abono</strong> (si no, saldrá como faltante) y registra el abono después de guardar.</p>
        </div>
      )}

      <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3 text-xs text-indigo-800">
        🔒 El saldo del sistema no se muestra a propósito. Captura solo lo que marca la tarjeta y lo que diga el cliente;
        la comparación aparece al guardar.
      </div>

      <div className="grid grid-cols-3 gap-2">
        {OPCIONES.map(o => (
          <button key={o.v} type="button" onClick={() => setResultado(o.v)}
            className={`py-2 px-1 rounded-lg text-xs font-medium border transition ${resultado === o.v ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}>
            {o.t}
          </button>
        ))}
      </div>

      {resultado === 'revisada' && (
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Saldo que marca la tarjeta *</label>
          <input type="number" step="0.01" min="0" inputMode="decimal" value={saldoTarjeta} onChange={e => setSaldoTarjeta(e.target.value)}
            placeholder="0.00" className={`${INPUT} text-lg font-bold`} />
        </div>
      )}

      {resultado !== 'no_localizado' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Último abono {resultado === 'sin_tarjeta' ? '(según el cliente)' : 'anotado'}
              </label>
              <input type="date" max={hoyLocal()} value={fechaUltimo} onChange={e => setFechaUltimo(e.target.value)} className={INPUT} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Monto de ese abono</label>
              <input type="number" step="0.01" min="0" inputMode="decimal" value={montoUltimo} onChange={e => setMontoUltimo(e.target.value)} placeholder="0.00" className={INPUT} />
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm text-gray-700 bg-red-50 border border-red-200 rounded-xl p-3 cursor-pointer">
            <input type="checkbox" checked={reporta} onChange={e => setReporta(e.target.checked)} className="mt-0.5 w-4 h-4 accent-red-600" />
            <span>El cliente dice que pagó algo que <strong>no está anotado</strong> o que no le dieron comprobante</span>
          </label>
        </>
      )}

      {resultado === 'revisada' && (
        <div>
          <p className="text-xs font-medium text-gray-600 mb-1">Foto de la tarjeta (evidencia)</p>
          {foto ? (
            <div className="flex items-center gap-3">
              <img src={foto} alt="Tarjeta" className="w-20 h-20 object-cover rounded-lg border" />
              <button type="button" onClick={() => setFoto(null)} className="text-xs text-red-600 font-medium">Quitar foto</button>
            </div>
          ) : (
            <div className={`grid grid-cols-2 gap-2 ${procesandoFoto ? 'opacity-50 pointer-events-none' : ''}`}>
              <label className="flex items-center justify-center bg-white border border-indigo-300 rounded-lg px-3 py-2 text-xs font-medium text-indigo-700 cursor-pointer hover:bg-indigo-50">
                {procesandoFoto ? 'Procesando…' : '📷 Tomar foto'}
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={procesarFoto} />
              </label>
              <label className="flex items-center justify-center bg-white border border-indigo-300 rounded-lg px-3 py-2 text-xs font-medium text-indigo-700 cursor-pointer hover:bg-indigo-50">
                🖼️ De galería
                <input type="file" accept="image/*" className="hidden" onChange={procesarFoto} />
              </label>
            </div>
          )}
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Comentario {resultado === 'no_localizado' && '*'}</label>
        <textarea rows={2} value={comentario} onChange={e => setComentario(e.target.value)} className={INPUT}
          placeholder={resultado === 'no_localizado' ? 'Ej: casa cerrada, vecinos dicen que se mudó' : 'Lo que dijo el cliente, detalles de la tarjeta…'} />
      </div>

      {error && <p className="text-red-600 text-sm">{error}</p>}
      <button onClick={guardar} disabled={guardando || procesandoFoto}
        className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-medium disabled:opacity-50">
        {guardando ? 'Guardando…' : '💾 Guardar arqueo'}
      </button>
      {esAdmin && (
        <button onClick={cancelar} disabled={guardando} className="w-full text-xs text-gray-500 hover:text-red-600">
          Quitar de la lista (cancelar arqueo)
        </button>
      )}
    </Modal>
  )
}

// Abono que el cliente quiere dar en el momento de la supervisión. Solo
// aparece DESPUÉS de guardar el arqueo, así la tarjeta ya quedó capturada
// tal como estaba y el abono no altera la comparación. Queda a nombre del
// supervisor (con su comisión) y marcado como cobrado en supervisión.
function AbonoSupervision({ a, saldo }) {
  const { usuario } = useAuth()
  const [abierto, setAbierto] = useState(false)
  const [monto, setMonto] = useState('')
  const [obs, setObs] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [hecho, setHecho] = useState(null)
  const clave = useRef(null)
  const saldoNum = saldo != null ? parseFloat(saldo) : null

  const guardar = async () => {
    setError('')
    const m = parseFloat(monto)
    if (!m || m <= 0) { setError('Captura el monto del abono'); return }
    if (saldoNum != null && m > saldoNum) { setError(`El abono no puede ser mayor al saldo (${fmt(saldoNum)})`); return }
    if (!confirm(`¿Registrar abono de ${fmt(m)} a tu nombre? Anótalo y fírmalo en la tarjeta del cliente.`)) return
    setGuardando(true)
    if (!clave.current) clave.current = crypto.randomUUID()
    const payload = {
      id_cuenta: a.id_cuenta, monto_pago: m, tipo_pago: 'abono', origen_pago: 'domicilio', metodo_pago: 'efectivo',
      observaciones: obs.trim() || null, id_auditoria: a.id_auditoria, idempotency_key: clave.current,
    }
    const encolar = () => {
      encolarPago({ ...payload, _meta: { cliente_nombre: a.cliente?.nombre, folio_cuenta: a.cuenta?.folio_cuenta } })
      // Comprobante provisional con el saldo que ya se conoce (sistema, o el de
      // la tarjeta si el arqueo también quedó sin conexión).
      // Sin saldo conocido ("No tiene tarjeta" sin señal) el comprobante sale sin saldo.
      setHecho({
        offline: true, monto: m,
        pago: {
          id_pago: 'PENDIENTE', fecha_pago: new Date().toISOString(), monto_pago: m,
          saldo_anterior: saldoNum, saldo_nuevo: saldoNum != null ? Math.max(0, parseFloat((saldoNum - m).toFixed(2))) : null,
        },
      })
    }
    if (!navigator.onLine) { encolar(); setGuardando(false); return }
    try {
      const r = await api.post('/pagos', payload, { timeout: 15000 })
      setHecho({ monto: m, pago: r.data.pago, saldo_nuevo: r.data.saldo_nuevo, comision: r.data.comision_cobrador })
    } catch (err) {
      if (err.response) setError(err.response.data?.error || 'No se pudo registrar el abono')
      else encolar()
    } finally { setGuardando(false) }
  }

  const datosTicket = () => ({
    id_pago: hecho.pago.id_pago, fecha_pago: hecho.pago.fecha_pago, monto_pago: hecho.pago.monto_pago,
    saldo_anterior: hecho.pago.saldo_anterior, saldo_nuevo: hecho.pago.saldo_nuevo,
    tipo_pago: 'abono', origen_pago: 'domicilio', metodo_pago: 'efectivo',
    cliente_nombre: a.cliente?.nombre, numero_expediente: a.cliente?.numero_expediente,
    numero_cuenta: a.cuenta?.numero_cuenta, folio_cuenta: a.cuenta?.folio_cuenta,
    plan_actual: a.cuenta?.plan_actual || '', cobrador_nombre: usuario?.nombre || '—', productos: [],
  })

  if (hecho) {
    return (
      <div className="bg-green-50 border border-green-300 rounded-xl p-3 text-sm text-green-800 space-y-2">
        {hecho.offline
          ? <p>📴 Abono de <strong>{fmt(hecho.monto)}</strong> guardado sin conexión — se enviará solo, después del arqueo.</p>
          : <p>✅ Abono de <strong>{fmt(hecho.monto)}</strong> registrado a tu nombre (comisión {fmt(hecho.comision)}). Saldo nuevo: <strong>{fmt(hecho.saldo_nuevo)}</strong>.</p>}
        <p className="text-xs">Anota el abono en la tarjeta del cliente. El efectivo lo entregas en tu corte.</p>
        {hecho.pago && (
          <div className="flex gap-2">
            <button type="button" onClick={() => generarTicket(datosTicket()).catch(() => alert('El navegador bloqueó la ventana emergente. Habilítala para ver el comprobante.'))}
              className="flex-1 bg-green-600 hover:bg-green-700 text-white py-1.5 rounded-lg text-xs font-medium">{hecho.offline ? '🖨️ Comprobante provisional' : '🖨️ Comprobante'}</button>
            {'share' in navigator && (
              <button type="button" onClick={() => compartirTicket(datosTicket())}
                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-1.5 rounded-lg text-xs font-medium">📲 Compartir / RawBT</button>
            )}
          </div>
        )}
      </div>
    )
  }

  if (!abierto) {
    return (
      <button type="button" onClick={() => setAbierto(true)}
        className="w-full py-2.5 bg-white border border-green-500 text-green-700 hover:bg-green-50 rounded-xl text-sm font-medium">
        💵 El cliente quiere abonar
      </button>
    )
  }

  return (
    <div className="border border-green-300 rounded-xl p-3 space-y-2">
      <p className="text-sm font-semibold text-gray-700">💵 Abono en supervisión</p>
      <p className="text-xs text-gray-500">Queda a tu nombre con tu comisión y marcado como cobrado en supervisión (no cuenta como cobro del cobrador).</p>
      <div>
        <label className="block text-xs font-medium text-gray-600 mb-1">Monto *{saldoNum != null && <span className="text-gray-400"> (saldo {fmt(saldoNum)})</span>}</label>
        <input type="number" step="0.01" min="0" inputMode="decimal" value={monto} onChange={e => setMonto(e.target.value)} placeholder="0.00" className={`${INPUT} text-lg font-bold`} />
      </div>
      <input value={obs} onChange={e => setObs(e.target.value)} placeholder="Comentario (opcional)" className={INPUT} />
      {error && <p className="text-red-600 text-sm">{error}</p>}
      <button type="button" onClick={guardar} disabled={guardando}
        className="w-full py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-sm font-medium disabled:opacity-50">
        {guardando ? 'Guardando…' : 'Registrar abono'}
      </button>
    </div>
  )
}

// Explicación en lenguaje claro de lo que salió del arqueo.
function ResultadoComparacion({ a }) {
  if (a.estado === 'no_realizada') {
    return <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-sm text-amber-800">Arqueo no realizado: {a.comentario || 'cliente no localizado'}</div>
  }
  const dif = a.diferencia != null ? parseFloat(a.diferencia) : null
  const cuadra = a.estado === 'sin_anomalia'
  const filas = [
    ['Saldo', a.saldo_tarjeta != null ? fmt(a.saldo_tarjeta) : '—', fmt(a.saldo_sistema)],
    ['Último abono', a.fecha_ultimo_abono_tarjeta ? fmtFecha(a.fecha_ultimo_abono_tarjeta) : '—', fmtFecha(a.ultimo_pago_sistema_fecha)],
    ['Monto último abono', a.monto_ultimo_abono_tarjeta != null ? fmt(a.monto_ultimo_abono_tarjeta) : '—', a.ultimo_pago_sistema_monto != null ? fmt(a.ultimo_pago_sistema_monto) : '—'],
  ]
  return (
    <div className="space-y-3">
      <div className={`rounded-xl p-3 text-sm font-medium ${cuadra ? 'bg-green-50 border border-green-300 text-green-800' : 'bg-red-50 border border-red-300 text-red-800'}`}>
        {cuadra ? '✅ La tarjeta cuadra con el sistema' : '⚠️ Se detectó una anomalía — queda para revisión del administrador'}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-gray-500"><th className="text-left font-medium py-1"></th><th className="text-right font-medium">{a.resultado === 'sin_tarjeta' ? 'Cliente' : 'Tarjeta'}</th><th className="text-right font-medium">Sistema</th></tr>
        </thead>
        <tbody>
          {filas.map(([k, t, s]) => (
            <tr key={k} className="border-t border-gray-100"><td className="py-1.5 text-gray-600">{k}</td><td className="text-right font-medium">{t}</td><td className="text-right font-medium">{s}</td></tr>
          ))}
        </tbody>
      </table>
      {!cuadra && (
        <ul className="text-sm text-red-700 space-y-1 list-disc pl-5">
          {dif != null && dif >= 1 && <li>La tarjeta marca <strong>{fmt(dif)} menos de deuda</strong> que el sistema: posible abono cobrado y no registrado.</li>}
          {dif != null && dif <= -1 && <li>El sistema marca <strong>{fmt(-dif)} menos de deuda</strong> que la tarjeta: hay pagos registrados que el cliente no tiene anotados.</li>}
          {a.abono_no_registrado && <li>La tarjeta tiene un abono <strong>más reciente</strong> que el último pago registrado.</li>}
          {a.cliente_reporta_inconsistencia && <li>El cliente reporta pagos que no ve reflejados.</li>}
        </ul>
      )}
      {a.pagos_posteriores > 0 && (
        <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2">
          {a.pagos_posteriores} pago(s) por {fmt(a.monto_pagos_posteriores)} se capturaron <strong>después</strong> de la visita.
          No cuentan para la comparación: revisar si se registraron tarde.
        </p>
      )}
    </div>
  )
}

function ModalDetalle({ id, esAdmin, onClose, onResuelto, onRepaso }) {
  const [a, setA] = useState(null)
  const [error, setError] = useState('')
  const [nota, setNota] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [fotoGrande, setFotoGrande] = useState(false)

  useEffect(() => {
    api.get(`/auditorias/${id}`, { timeout: 20000 })
      .then(r => setA(r.data))
      .catch(err => setError(err.response?.data?.error || 'No se pudo cargar el detalle (revisa tu conexión)'))
  }, [id])

  const resolver = async (decision) => {
    if (!nota.trim()) { setError('Escribe una nota de cómo se resolvió'); return }
    if (decision === 'confirmada' && !confirm(parseFloat(a.diferencia) > 0
      ? `¿Confirmar el faltante de ${fmt(a.diferencia)}?\n\nEl saldo del cliente bajará hasta lo que marca su tarjeta y el monto se cargará al préstamo del cobrador (Préstamos Empleados).`
      : '¿Confirmar que hubo un faltante del cobrador?')) return
    setGuardando(true); setError('')
    try {
      const res = await api.put(`/auditorias/${id}/resolver`, { decision, nota }, { timeout: 30000 })
      onResuelto(res.data?.mensaje)
    } catch (err) {
      setError(err.response?.data?.error || 'No se pudo guardar (revisa tu conexión)')
      setGuardando(false)
    }
  }

  if (!a) {
    return (
      <Modal titulo="Detalle del arqueo" onClose={onClose}>
        {error ? <p className="text-red-600 text-sm">{error}</p> : <p className="text-gray-500 text-sm">Cargando…</p>}
      </Modal>
    )
  }

  const cl = a.cliente
  const dom = coordsCliente(cl)
  const dist = dom && a.latitud != null && a.longitud != null ? distanciaMetros(dom, { lat: a.latitud, lng: a.longitud }) : null
  const tVisita = a.fecha_auditoria ? new Date(a.fecha_auditoria) : null

  return (
    <Modal ancho="max-w-2xl" titulo={cl?.nombre} onClose={onClose} subtitulo={
      <p className="text-xs text-gray-400">
        {a.cuenta?.numero_cuenta ? `Cta. ${a.cuenta.numero_cuenta}` : a.cuenta?.folio_cuenta} · Cobrador: <strong>{a.cobrador?.nombre}</strong> · Auditor: {a.supervisor?.nombre}
      </p>
    }>
      <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
        <BadgeEstado estado={a.estado} />
        <span>{RESULTADO[a.resultado]} · {fmtFechaHora(a.fecha_auditoria)}</span>
        {a.origen === 'manual' && <span className="px-2 py-0.5 bg-gray-100 rounded-full">Elegida a mano</span>}
      </div>

      <ResultadoComparacion a={a} />

      {a.comentario && (
        <div className="bg-gray-50 rounded-xl p-3 text-sm"><p className="text-xs font-semibold text-gray-500 mb-1">Comentario del auditor</p>{a.comentario}</div>
      )}

      <p className="text-xs text-gray-500">
        📍 {dist != null ? `Capturado a ~${dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${dist} m`} del domicilio registrado` : a.latitud != null ? 'Ubicación capturada (el cliente no tiene domicilio con coordenadas)' : 'Sin ubicación GPS de la captura'}
        {dist != null && dist > 500 && <span className="text-amber-600 font-medium"> — lejos del domicilio</span>}
      </p>

      {a.foto_tarjeta && (
        <div>
          <p className="text-xs font-semibold text-gray-500 mb-1">Foto de la tarjeta</p>
          <img src={a.foto_tarjeta} alt="Tarjeta" onClick={() => setFotoGrande(f => !f)}
            className={`rounded-lg border cursor-zoom-in ${fotoGrande ? 'w-full' : 'w-40 h-40 object-cover'}`} />
        </div>
      )}

      {a.pagos?.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 mb-1">Pagos registrados en la cuenta (últimos 20)</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-gray-500">
                <tr><th className="text-left py-1 font-medium">Fecha</th><th className="text-left font-medium">Capturado</th><th className="text-right font-medium">Monto</th><th className="text-right font-medium">Saldo</th><th className="text-left font-medium pl-2">Cobrador</th></tr>
              </thead>
              <tbody>
                {a.pagos.map(p => {
                  const enSupervision = p.id_auditoria != null
                  const despues = !enSupervision && tVisita && new Date(p.created_at) > tVisita
                  return (
                    <tr key={p.id_pago} className={`border-t border-gray-100 ${despues ? 'bg-amber-50' : ''}`}>
                      <td className="py-1">{fmtFecha(p.fecha_pago)}</td>
                      <td className={despues ? 'text-amber-700 font-medium' : 'text-gray-500'}>{fmtFechaHora(p.created_at)}{despues && ' ⚠'}</td>
                      <td className="text-right">{fmt(p.monto_pago)}{p.tipo_pago !== 'abono' && <span className={p.tipo_pago === 'ajuste_faltante' ? 'text-red-500' : 'text-gray-400'}> ({p.tipo_pago === 'ajuste_faltante' ? 'ajuste por faltante' : p.tipo_pago.replace(/_/g, ' ')})</span>}</td>
                      <td className="text-right text-gray-500">{fmt(p.saldo_nuevo)}</td>
                      <td className="pl-2 text-gray-500">{p.cobrador?.nombre}{enSupervision && <span className="ml-1 px-1.5 py-0.5 bg-green-100 text-green-700 rounded-full text-[10px]">💵 en supervisión</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {tVisita && a.pagos.some(p => p.id_auditoria == null && new Date(p.created_at) > tVisita) && (
            <p className="text-[11px] text-amber-700 mt-1">⚠ = capturado después de la visita del auditor</p>
          )}
        </div>
      )}

      {(a.pagos || []).filter(p => p.id_auditoria === a.id_auditoria && p.tipo_pago !== 'ajuste_faltante').map(p => {
        // Reimprimir el comprobante del abono cobrado en este arqueo (p. ej. si
        // se registró sin señal y en ese momento no se conocía el saldo).
        const datos = {
          id_pago: p.id_pago, fecha_pago: p.fecha_pago, monto_pago: p.monto_pago,
          saldo_anterior: p.saldo_anterior, saldo_nuevo: p.saldo_nuevo,
          tipo_pago: 'abono', origen_pago: 'domicilio', metodo_pago: 'efectivo',
          cliente_nombre: a.cliente?.nombre, numero_expediente: a.cliente?.numero_expediente,
          numero_cuenta: a.cuenta?.numero_cuenta, folio_cuenta: a.cuenta?.folio_cuenta,
          plan_actual: a.cuenta?.plan_actual || '', cobrador_nombre: p.cobrador?.nombre || '—', productos: [],
        }
        return (
          <div key={p.id_pago} className="bg-green-50 border border-green-300 rounded-xl p-3 text-sm text-green-800 space-y-2">
            <p>💵 Abono en supervisión de <strong>{fmt(p.monto_pago)}</strong> · {fmtFechaHora(p.created_at)} · saldo {fmt(p.saldo_anterior)} → <strong>{fmt(p.saldo_nuevo)}</strong></p>
            <div className="flex gap-2">
              <button type="button" onClick={() => generarTicket(datos).catch(() => alert('El navegador bloqueó la ventana emergente. Habilítala para ver el comprobante.'))}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white py-1.5 rounded-lg text-xs font-medium">🖨️ Comprobante</button>
              {'share' in navigator && (
                <button type="button" onClick={() => compartirTicket(datos)}
                  className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-1.5 rounded-lg text-xs font-medium">📲 Compartir / RawBT</button>
              )}
            </div>
          </div>
        )
      })}

      {a.estado === 'no_realizada' && !a.supervision_cerrada && (
        <button onClick={() => onRepaso(a)}
          className="w-full py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-sm font-medium">
          🔁 Lo encontré en el repaso — capturar tarjeta
        </button>
      )}

      {['aclarada', 'confirmada'].includes(a.estado) && (
        <div className={`rounded-xl p-3 text-sm ${a.estado === 'confirmada' ? 'bg-red-50 border border-red-300 text-red-800' : 'bg-blue-50 border border-blue-200 text-blue-800'}`}>
          <p className="text-xs font-semibold mb-1">{a.estado === 'confirmada' ? 'Faltante confirmado' : 'Aclarada'} por {a.resolvio?.nombre} el {fmtFecha(a.fecha_resolucion)}</p>
          {a.nota_resolucion}
          {a.faltante_aplicado && (
            <p className="text-xs mt-2 pt-2 border-t border-red-200">
              ✅ Aplicado el {fmtFecha(a.fecha_faltante_aplicado)}: saldo del cliente −{fmt(a.monto_ajuste_saldo)} (igual a su tarjeta) · {fmt(a.monto_cargo_cobrador)} cargados al préstamo de {a.cobrador?.nombre}
            </p>
          )}
          {a.estado === 'confirmada' && !a.faltante_aplicado && parseFloat(a.diferencia) > 0 && (
            <p className="text-xs mt-2 pt-2 border-t border-red-200">⏳ Aún no se ajusta el saldo ni se carga al cobrador (usa "Aplicar faltantes confirmados").</p>
          )}
        </div>
      )}

      {esAdmin && a.estado === 'anomalia' && (
        <div className="border-t pt-4 space-y-2">
          <p className="text-sm font-semibold text-gray-700">Resolver anomalía</p>
          <textarea rows={2} value={nota} onChange={e => setNota(e.target.value)} className={INPUT}
            placeholder="Ej: el cobrador entregó el abono atrasado / error al anotar en la tarjeta / se descontará $X…" />
          <div className="flex gap-2">
            <button onClick={() => resolver('aclarada')} disabled={guardando}
              className="flex-1 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">✓ Aclarada (no hubo faltante)</button>
            <button onClick={() => resolver('confirmada')} disabled={guardando}
              className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">⚠ Confirmar faltante</button>
          </div>
        </div>
      )}
      {error && <p className="text-red-600 text-sm">{error}</p>}
    </Modal>
  )
}
