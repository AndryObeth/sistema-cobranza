import { useState, useEffect, useMemo } from 'react'
import api from '../../api.js'

// Cortes → 📈 Gráfica: cobranza por ruta en semanas, quincenas, meses o
// bimestres, para ver niveles y si sube, baja o tiene periodos raros. Solo admin.
//
// Anomalía: un periodo YA TERMINADO que se aleja ±25% o más del promedio de
// los 4 periodos terminados anteriores (con al menos 2 de referencia). El
// periodo en curso se dibuja aparte y no se juzga (todavía no termina).
// (Los datos llaman "semana" al inicio de cada periodo, sea cual sea.)

const UMBRAL = 0.25
const AZUL = '#2a78d6'        // serie (una sola por gráfica)
const BAJA = '#d03b3b'        // estado: crítico
const SUBE = '#0ca30c'        // estado: bueno
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

const fmt = n => `$${Math.round(n || 0).toLocaleString('es-MX')}`
const fmtCorto = n => n >= 1000 ? `$${(n / 1000).toLocaleString('es-MX', { maximumFractionDigits: n >= 10000 ? 0 : 1 })}k` : `$${Math.round(n)}`
const diaMes = iso => { const [, m, d] = iso.split('-').map(Number); return `${d} ${MESES[m - 1]}` }
const partes = iso => iso.split('-').map(Number)
const ultimoDia = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const anio2 = y => `'${String(y).slice(2)}`

const PERIODOS = {
  semana: {
    nombre: 'Semanal', unidad: 'semana', plural: 'semanas', opciones: [8, 12, 26], def: 12,
    corto: iso => diaMes(iso),
    rango: iso => { const [y, m, d] = partes(iso); return `${diaMes(iso)} – ${diaMes(new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10))}` },
  },
  quincena: {
    nombre: 'Quincenal', unidad: 'quincena', plural: 'quincenas', opciones: [6, 12, 24], def: 12,
    corto: iso => { const [, m, d] = partes(iso); return `${d === 1 ? '1ª' : '2ª'} ${MESES[m - 1]}` },
    rango: iso => { const [y, m, d] = partes(iso); return d === 1 ? `1 – 15 ${MESES[m - 1]} ${y}` : `16 – ${ultimoDia(y, m)} ${MESES[m - 1]} ${y}` },
  },
  mes: {
    nombre: 'Mensual', unidad: 'mes', plural: 'meses', opciones: [6, 12, 24], def: 12,
    corto: iso => { const [y, m] = partes(iso); return `${MESES[m - 1]}${m === 1 ? ' ' + anio2(y) : ''}` },
    rango: iso => { const [y, m] = partes(iso); return `${MESES[m - 1]} ${y}` },
  },
  bimestre: {
    nombre: 'Cada 2 meses', unidad: 'bimestre', plural: 'bimestres', opciones: [6, 12], def: 6,
    corto: iso => { const [, m] = partes(iso); return `${MESES[m - 1]}–${MESES[m]}` },
    rango: iso => { const [y, m] = partes(iso); return `${MESES[m - 1]} – ${MESES[m]} ${y}` },
  },
}

const DIAS_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const CONFIG_KEY = 'grafica_rutas_inicio'
const leerConfig = () => { try { return { dia_semana: 1, dia: 1, rutas: {}, ...JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}') } } catch { return { dia_semana: 1, dia: 1, rutas: {} } } }
const CORTO = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
// Días de trabajo de una ruta: { inicio, fin } (0=domingo). Sin configurar = semana general completa.
const diasDe = (inicio, ruta) => inicio.rutas?.[ruta] || { inicio: inicio.dia_semana, fin: (inicio.dia_semana + 6) % 7 }
const textoDias = d => `${CORTO[d.inicio]} – ${CORTO[d.fin]}`

const METRICAS = {
  monto:   { titulo: 'Monto cobrado', fmt, fmtEje: fmtCorto },
  cuentas: { titulo: 'Cuentas cobradas', fmt: n => `${n} cuentas`, fmtEje: n => String(Math.round(n)) },
}

// Serie de una ruta: [{ semana, monto, pagos, cuentas, valor, enCurso, ref, cambio, estado }]
function armarSerie(semanas, semanaActual, filas, metrica) {
  const porSemana = new Map(filas.map(f => [f.semana, f]))
  const serie = semanas.map(s => {
    const f = porSemana.get(s) || { monto: 0, pagos: 0, cuentas: 0 }
    return { semana: s, monto: f.monto, pagos: f.pagos, cuentas: f.cuentas, valor: f[metrica], enCurso: s === semanaActual }
  })
  serie.forEach((p, i) => {
    if (p.enCurso) return
    const previas = serie.slice(Math.max(0, i - 4), i).filter(x => !x.enCurso && x.valor > 0)
    if (previas.length < 2) return
    p.ref = previas.reduce((s, x) => s + x.valor, 0) / previas.length
    p.cambio = (p.valor - p.ref) / p.ref
    if (p.cambio <= -UMBRAL) p.estado = 'baja'
    else if (p.cambio >= UMBRAL) p.estado = 'sube'
  })
  return serie
}

const pct = c => `${c > 0 ? '+' : ''}${Math.round(c * 100)}%`

function Barras({ serie, metrica, P, alto = 150, ancho: W = 320, onElegir, elegida }) {
  const H = alto, izq = 34, der = 4, arriba = 14, abajo = 20
  const max = Math.max(1, ...serie.map(p => p.valor))
  const n = serie.length
  const paso = (W - izq - der) / n
  const ancho = Math.max(3, paso - 2) // 2px de separación entre barras
  const y = v => arriba + (H - arriba - abajo) * (1 - v / max)
  const base = H - abajo
  const M = METRICAS[metrica]
  const cadaCuanto = n > 16 ? 4 : n > 8 ? 2 : 1
  const barra = (x, v) => {
    const top = y(v), h = base - top
    if (h <= 0) return ''
    const r = Math.min(4, h, ancho / 2)
    return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + ancho - r} Q${x + ancho},${top} ${x + ancho},${top + r} V${base} Z`
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none" role="img"
      aria-label={`${M.titulo} por ${P.unidad}`}>
      {/* guía recesiva: máximo y base */}
      <line x1={izq} x2={W - der} y1={y(max)} y2={y(max)} stroke="#e5e7eb" strokeDasharray="3 3" />
      <text x={izq - 4} y={y(max) + 3} textAnchor="end" fontSize="9" fill="#6b7280">{M.fmtEje(max)}</text>
      <line x1={izq} x2={W - der} y1={base} y2={base} stroke="#d1d5db" />
      <text x={izq - 4} y={base + 3} textAnchor="end" fontSize="9" fill="#6b7280">0</text>
      {serie.map((p, i) => {
        const x = izq + i * paso + (paso - ancho) / 2
        const color = p.estado === 'baja' ? BAJA : p.estado === 'sube' ? SUBE : AZUL
        const activa = elegida === p.semana
        return (
          <g key={p.semana}>
            <path d={barra(x, p.valor)} fill={color} opacity={p.enCurso ? 0.4 : activa || !elegida ? 1 : 0.55} />
            {p.estado && (
              <text x={x + ancho / 2} y={y(p.valor) - 3} textAnchor="middle" fontSize="9" fontWeight="700" fill={color}>
                {p.estado === 'baja' ? '▼' : '▲'}
              </text>
            )}
            {((i % cadaCuanto === 0 && (cadaCuanto === 1 || i < n - 2)) || i === n - 1) && (
              <text x={x + ancho / 2} y={H - 6} textAnchor="middle" fontSize="8.5" fill="#6b7280">
                {p.enCurso ? 'actual' : P.corto(p.semana)}
              </text>
            )}
            {/* zona de toque más grande que la barra */}
            <rect x={izq + i * paso} y={arriba - 10} width={paso} height={base - arriba + 10} fill="transparent"
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => onElegir(p.semana)} onClick={() => onElegir(p.semana)} />
          </g>
        )
      })}
    </svg>
  )
}

function Detalle({ p, metrica, P }) {
  if (!p) return <p className="text-xs text-gray-400 h-9">Toca o pasa el cursor sobre una barra para ver el detalle</p>
  const M = METRICAS[metrica]
  return (
    <div className="text-xs text-gray-700 h-9">
      <p><b>{P.rango(p.semana)}</b>{p.enCurso && <span className="text-gray-500"> · en curso</span>}</p>
      <p>
        {fmt(p.monto)} · {p.cuentas} cuentas · {p.pagos} pagos
        {p.ref != null && <span className="text-gray-500"> · prom. 4 anteriores {M.fmt(Math.round(p.ref))} ({pct(p.cambio)})</span>}
        {p.estado === 'baja' && <span className="font-semibold" style={{ color: BAJA }}> ▼ bajó</span>}
        {p.estado === 'sube' && <span className="font-semibold" style={{ color: SUBE }}> ▲ subió</span>}
      </p>
    </div>
  )
}

function Tarjeta({ titulo, nota, serie, metrica, P, grande }) {
  const [elegida, setElegida] = useState(null)
  const M = METRICAS[metrica]
  const terminadas = serie.filter(p => !p.enCurso)
  const ultima = terminadas[terminadas.length - 1]
  const enCurso = serie.find(p => p.enCurso)
  const p = serie.find(x => x.semana === elegida)
  const [anchoPantalla, setAnchoPantalla] = useState(window.innerWidth)
  useEffect(() => {
    const f = () => setAnchoPantalla(window.innerWidth)
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [])
  return (
    <div className="bg-white rounded-2xl shadow p-4" onMouseLeave={() => setElegida(null)}>
      <div className="flex items-start justify-between gap-2 mb-1">
        <div>
          <p className="font-bold text-gray-800">{titulo}{nota && <span className="ml-2 text-xs font-medium text-gray-500">{nota}</span>}</p>
          {ultima && <p className="text-xs text-gray-500">Último periodo cerrado: <b className="text-gray-800">{M.fmt(ultima.valor)}</b>
            {ultima.ref != null && <span> ({pct(ultima.cambio)} vs prom.)</span>}</p>}
          {enCurso && <p className="text-xs text-gray-400">El periodo en curso va: {M.fmt(enCurso.valor)}</p>}
        </div>
        {ultima?.estado === 'baja' && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-700 whitespace-nowrap">▼ Bajó</span>}
        {ultima?.estado === 'sube' && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-green-50 text-green-700 whitespace-nowrap">▲ Subió</span>}
      </div>
      <Barras serie={serie} metrica={metrica} P={P} alto={grande ? 200 : 140} ancho={grande && anchoPantalla >= 640 ? 760 : 320} onElegir={setElegida} elegida={elegida} />
      <Detalle p={p} metrica={metrica} P={P} />
    </div>
  )
}

export default function TabGraficaRutas() {
  const [periodo, setPeriodo] = useState('semana')
  const [semanas, setSemanas] = useState(12)
  const [metrica, setMetrica] = useState('monto')
  const [datos, setDatos] = useState(null)
  // Dónde empieza cada periodo (se recuerda en este equipo)
  const [inicio, setInicio] = useState(leerConfig)
  const cambiarInicio = cambios => setInicio(prev => {
    const nuevo = { ...prev, ...cambios }
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(nuevo)) } catch {}
    return nuevo
  })
  const maxDia = periodo === 'quincena' ? 13 : 28
  const dia = Math.min(inicio.dia, maxDia)
  const cambiarPeriodo = k => { setPeriodo(k); setSemanas(PERIODOS[k].def) }

  // Etiquetas: con el inicio normal (lunes / día 1) se usan las de siempre;
  // con otro día de inicio se muestra la fecha de inicio y el rango real que dio el servidor
  const P = useMemo(() => {
    const base = PERIODOS[periodo]
    const normal = periodo === 'semana' || dia === 1
    const finDe = iso => datos?.fines?.[datos.semanas.indexOf(iso)]
    return {
      ...base,
      corto: normal ? base.corto : diaMes,
      rango: iso => {
        const fin = finDe(iso)
        if ((normal && periodo !== 'semana') || !fin) return base.rango(iso)
        return `${diaMes(iso)} – ${diaMes(fin)} ${fin.slice(0, 4)}`
      },
    }
  }, [periodo, dia, datos])
  const [error, setError] = useState('')
  const [verTabla, setVerTabla] = useState(false)
  const [verDias, setVerDias] = useState(false)
  // Solo las rutas con otro día de inicio que el general se mandan al servidor
  const rutasSemana = useMemo(() => {
    const o = {}
    for (const [r, d] of Object.entries(inicio.rutas || {})) if (d.inicio !== inicio.dia_semana) o[r] = d.inicio
    return JSON.stringify(o)
  }, [inicio])
  const cambiarDiasRuta = (ruta, cambios) => setInicio(prev => {
    const actual = diasDe(prev, ruta)
    const d = { ...actual, ...cambios }
    if (cambios.inicio != null && cambios.fin == null) d.fin = (d.inicio + 6) % 7
    const rutasN = { ...(prev.rutas || {}), [ruta]: d }
    const nuevo = { ...prev, rutas: rutasN }
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(nuevo)) } catch {}
    return nuevo
  })
  const quitarDiasRuta = ruta => setInicio(prev => {
    const rutasN = { ...(prev.rutas || {}) }
    delete rutasN[ruta]
    const nuevo = { ...prev, rutas: rutasN }
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(nuevo)) } catch {}
    return nuevo
  })

  useEffect(() => {
    setDatos(null); setError('')
    let vigente = true
    api.get('/cortes/grafica-rutas', { params: { periodo, n: semanas, dia_semana: inicio.dia_semana, dia, ...(periodo === 'semana' && rutasSemana !== '{}' ? { rutas_semana: rutasSemana } : {}) }, timeout: 60000 })
      .then(r => { if (vigente) setDatos(r.data) })
      .catch(e => { if (vigente) setError(e.response?.data?.error || 'No se pudo cargar la gráfica (revisa la conexión)') })
    return () => { vigente = false }
  }, [periodo, semanas, inicio.dia_semana, dia, periodo === 'semana' ? rutasSemana : ''])

  const { total, rutas, alertas } = useMemo(() => {
    if (!datos) return { total: [], rutas: [], alertas: [] }
    const { semanas: lista, semana_actual, filas } = datos
    const porRuta = new Map()
    for (const f of filas) {
      if (!porRuta.has(f.ruta)) porRuta.set(f.ruta, [])
      porRuta.get(f.ruta).push(f)
    }
    // Total: suma de todas las rutas por semana
    const sumas = new Map()
    for (const f of filas) {
      const s = sumas.get(f.semana) || { semana: f.semana, monto: 0, pagos: 0, cuentas: 0 }
      s.monto += f.monto; s.pagos += f.pagos; s.cuentas += f.cuentas
      sumas.set(f.semana, s)
    }
    const rutas = [...porRuta.entries()]
      .sort(([a], [b]) => (a === 'SIN RUTA') - (b === 'SIN RUTA') || a.localeCompare(b))
      .map(([ruta, fs]) => {
        // Ruta con su propia semana (otro día de inicio): sus propios periodos
        const propia = datos.por_ruta?.[ruta]
        const Pr = !inicio.rutas?.[ruta] ? P : {
          ...P, corto: diaMes,
          rango: iso => {
            const d = diasDe(inicio, ruta)
            const [y, m, dd] = iso.split('-').map(Number)
            const fin = new Date(Date.UTC(y, m - 1, dd + ((d.fin - d.inicio + 7) % 7))).toISOString().slice(0, 10)
            return `${diaMes(iso)} – ${diaMes(fin)} ${fin.slice(0, 4)}`
          },
        }
        return { ruta, P: Pr, serie: armarSerie(propia?.semanas || lista, propia?.semana_actual || semana_actual, fs, metrica) }
      })
    // Total: suma por posición (la semana N de cada ruta, aunque empiecen en días distintos)
    const total = armarSerie(lista, semana_actual, lista.map((sem, i) => rutas.reduce((acc, r) => {
      const p = r.serie[i]
      if (p) { acc.monto += p.monto; acc.pagos += p.pagos; acc.cuentas += p.cuentas }
      return acc
    }, { semana: sem, monto: 0, pagos: 0, cuentas: 0 })), metrica)
    const alertas = rutas.flatMap(r => r.serie.filter(p => p.estado).map(p => ({ ruta: r.ruta, P: r.P, ...p })))
      .sort((a, b) => b.semana.localeCompare(a.semana) || a.ruta.localeCompare(b.ruta))
    return { total, rutas, alertas }
  }, [datos, metrica, P, inicio])

  const BTN = (activo) => `px-3 py-1.5 text-sm rounded-md font-medium transition ${activo ? 'bg-white shadow text-blue-700' : 'text-gray-600 hover:text-gray-800'}`

  return (
    <div className="space-y-4">
      {/* Filtros en una sola fila */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1 bg-gray-100 rounded-lg p-1">
          {Object.entries(PERIODOS).map(([k, x]) => <button key={k} className={BTN(periodo === k)} onClick={() => cambiarPeriodo(k)}>{x.nombre}</button>)}
        </div>
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
          {Object.entries(METRICAS).map(([k, m]) => <button key={k} className={BTN(metrica === k)} onClick={() => setMetrica(k)}>{m.titulo}</button>)}
        </div>
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
          {P.opciones.map(n => <button key={n} className={BTN(semanas === n)} onClick={() => setSemanas(n)}>{n} {P.plural}</button>)}
        </div>
        <label className="flex items-center gap-1.5 text-sm text-gray-700">
          Empieza
          {periodo === 'semana' ? (
            <select value={inicio.dia_semana} onChange={e => cambiarInicio({ dia_semana: parseInt(e.target.value) })}
              className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white">
              {DIAS_SEMANA.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
          ) : (
            <select value={dia} onChange={e => cambiarInicio({ dia: parseInt(e.target.value) })}
              className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white">
              {Array.from({ length: maxDia }, (_, i) => i + 1).map(d => (
                <option key={d} value={d}>{periodo === 'quincena' ? `día ${d} y ${d + 15}` : `día ${d}`}</option>
              ))}
            </select>
          )}
        </label>
        {periodo === 'semana' && (
          <button onClick={() => setVerDias(v => !v)} className="text-sm text-blue-700 hover:text-blue-900 font-medium px-2">
            ⚙️ Días por ruta{Object.keys(inicio.rutas || {}).length ? ` (${Object.keys(inicio.rutas).length})` : ''}
          </button>
        )}
        <button onClick={() => setVerTabla(v => !v)} className="text-sm text-blue-700 hover:text-blue-900 font-medium px-2">
          {verTabla ? '📊 Ver gráficas' : '📋 Ver tabla'}
        </button>
      </div>
      <p className="text-xs text-gray-500">
        Cobranza por {P.unidad}{periodo === 'semana'
          ? ` (${DIAS_SEMANA[inicio.dia_semana].toLowerCase()} a ${DIAS_SEMANA[(inicio.dia_semana + 6) % 7].toLowerCase()})`
          : periodo === 'quincena'
            ? (dia === 1 ? ' (1–15 y 16–fin de mes)' : ` (del ${dia} al ${dia + 14} y del ${dia + 15} al ${dia - 1} del mes siguiente)`)
            : dia === 1 ? '' : (periodo === 'bimestre' ? ` (cada 2 meses, empezando el día ${dia})` : ` (del día ${dia} al ${dia - 1} del mes siguiente)`)} según la ruta del cliente; no cuenta enganches, descuentos ni ajustes.
        Un periodo terminado se marca <b style={{ color: BAJA }}>▼ bajó</b> o <b style={{ color: SUBE }}>▲ subió</b> si se aleja 25% o más del promedio de sus 4 anteriores.
        La barra clara es el periodo en curso. Cada ruta usa su propia escala.
      </p>

      {periodo === 'semana' && verDias && (
        <div className="bg-white rounded-2xl shadow p-4">
          <p className="font-bold text-gray-800">Días de trabajo por ruta</p>
          <p className="text-xs text-gray-500 mb-3">
            Para cobradores que no trabajan de {DIAS_SEMANA[inicio.dia_semana].toLowerCase()} a {DIAS_SEMANA[(inicio.dia_semana + 6) % 7].toLowerCase()}{' '}
            (ej. domingo a viernes, o sábado a jueves). Lo que se cobre en su día de descanso cuenta en la semana que acaba de terminar.
            Se guarda en este equipo.
          </p>
          <div className="grid sm:grid-cols-2 gap-2">
            {rutas.filter(r => r.ruta !== 'SIN RUTA').map(({ ruta }) => {
              const d = diasDe(inicio, ruta)
              const propia = !!inicio.rutas?.[ruta]
              const opcionesFin = Array.from({ length: 7 }, (_, k) => (d.inicio + k) % 7)
              return (
                <div key={ruta} className={`flex flex-wrap items-center gap-2 text-sm rounded-lg px-3 py-2 ${propia ? 'bg-blue-50' : 'bg-gray-50'}`}>
                  <span className="font-semibold text-gray-800 w-16">Ruta {ruta}</span>
                  <select value={d.inicio} onChange={e => cambiarDiasRuta(ruta, { inicio: parseInt(e.target.value) })}
                    className="border border-gray-300 rounded-lg px-2 py-1 text-sm bg-white" aria-label={`Inicia ruta ${ruta}`}>
                    {DIAS_SEMANA.map((x, i) => <option key={i} value={i}>{x}</option>)}
                  </select>
                  <span className="text-gray-500">a</span>
                  <select value={d.fin} onChange={e => cambiarDiasRuta(ruta, { fin: parseInt(e.target.value) })}
                    className="border border-gray-300 rounded-lg px-2 py-1 text-sm bg-white" aria-label={`Termina ruta ${ruta}`}>
                    {opcionesFin.map(i => <option key={i} value={i}>{DIAS_SEMANA[i]}</option>)}
                  </select>
                  {propia && <button onClick={() => quitarDiasRuta(ruta)} className="text-xs text-gray-500 hover:text-red-600 ml-auto">usar general</button>}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {error && <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2">{error}</p>}
      {!datos && !error && <p className="text-center text-gray-400 py-10 text-sm">Cargando...</p>}

      {datos && verTabla && (
        <div className="bg-white rounded-2xl shadow p-4 overflow-x-auto">
          <table className="text-xs w-full">
            <thead>
              <tr className="text-gray-500 border-b">
                <th className="text-left py-1 pr-2 sticky left-0 bg-white capitalize">{P.unidad}</th>
                {rutas.map(r => <th key={r.ruta} className="text-right px-2">{r.ruta}</th>)}
                <th className="text-right pl-2">Total</th>
              </tr>
            </thead>
            <tbody>
              {total.map((t, i) => ({ t, i })).reverse().map(({ t, i }) => (
                <tr key={t.semana} className="border-b border-gray-50">
                  <td className="py-1 pr-2 whitespace-nowrap sticky left-0 bg-white">{P.rango(t.semana)}{t.enCurso ? ' (en curso)' : ''}</td>
                  {rutas.map(r => {
                    const p = r.serie[i]
                    return (
                      <td key={r.ruta} className="text-right px-2 whitespace-nowrap">
                        {METRICAS[metrica].fmt(p.valor).replace(' cuentas', '')}
                        {p.estado === 'baja' && <span style={{ color: BAJA }}> ▼</span>}
                        {p.estado === 'sube' && <span style={{ color: SUBE }}> ▲</span>}
                      </td>
                    )
                  })}
                  <td className="text-right pl-2 font-semibold whitespace-nowrap">{METRICAS[metrica].fmt(t.valor).replace(' cuentas', '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {datos && !verTabla && (
        <>
          <Tarjeta titulo="Todas las rutas" serie={total} metrica={metrica} P={P} grande />

          {alertas.length > 0 && (
            <div className="bg-white rounded-2xl shadow p-4">
              <p className="font-bold text-gray-800 mb-2">Periodos fuera de lo normal ({alertas.length})</p>
              <div className="max-h-48 overflow-y-auto divide-y divide-gray-100">
                {alertas.map(a => (
                  <p key={a.ruta + a.semana} className="text-xs py-1.5 flex flex-wrap items-center gap-x-2">
                    <span className="font-bold whitespace-nowrap" style={{ color: a.estado === 'baja' ? BAJA : SUBE }}>{a.estado === 'baja' ? '▼ Bajó' : '▲ Subió'}</span>
                    <span className="font-semibold text-gray-800 whitespace-nowrap">Ruta {a.ruta}</span>
                    <span className="text-gray-600">{a.P.rango(a.semana)}: {METRICAS[metrica].fmt(a.valor)} vs prom. {METRICAS[metrica].fmt(Math.round(a.ref))} ({pct(a.cambio)})</span>
                  </p>
                ))}
              </div>
            </div>
          )}

          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {rutas.map(r => <Tarjeta key={r.ruta} titulo={r.ruta === 'SIN RUTA' ? 'Sin ruta' : `Ruta ${r.ruta}`} nota={periodo === 'semana' ? textoDias(diasDe(inicio, r.ruta)) : null} serie={r.serie} metrica={metrica} P={r.P} />)}
          </div>
        </>
      )}
    </div>
  )
}
