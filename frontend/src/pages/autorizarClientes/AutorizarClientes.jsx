import { useState, useEffect, useMemo } from 'react'
import Layout from '../../components/Layout.jsx'
import api from '../../api.js'
import { fonetico } from '../../utils/texto.js'

// Autorizar clientes de campo (admin / secretaria). Lo que registra un jefe de
// grupo queda "por autorizar": aquí la oficina revisa y corrige los datos y lo
// autoriza; ya autorizado aparece en Clientes y se edita ahí como cualquiera.
// Avisa de posibles duplicados (mismo nombre o teléfono) y posibles MP.

const fmtFecha = f => f ? new Date(f).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', year: 'numeric' }) : '—'
const DIA_MS = 86400000
const diasDesde = f => Math.max(0, Math.floor((Date.now() - new Date(f).getTime()) / DIA_MS))
const CAMPOS = [
  ['nombre', 'Nombre'], ['alias', 'Alias'], ['telefono', 'Teléfono'], ['municipio', 'Municipio'],
  ['colonia', 'Colonia'], ['direccion', 'Dirección'], ['referencias', 'Referencias'], ['ruta', 'Ruta'],
]
const ESTADO_CUENTA = { activa: 'activa', atraso: 'atraso', moroso: 'moroso', liquidada: 'liquidada', cancelada: 'cancelada' }

export default function AutorizarClientes() {
  const [lista, setLista] = useState([])
  const [opciones, setOpciones] = useState([])
  const [listaMP, setListaMP] = useState([])
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState('')
  const [abierto, setAbierto] = useState(null)   // id_cliente en revisión
  const [form, setForm] = useState({})
  const [guardando, setGuardando] = useState(false)
  const [errorForm, setErrorForm] = useState({ id: null, msg: '' })
  const [aviso, setAviso] = useState('')

  const cargar = async () => {
    setError('')
    try {
      const r = await api.get('/clientes/por-autorizar', { timeout: 20000 })
      setLista(r.data)
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudieron cargar los clientes por autorizar')
    } finally {
      setCargando(false)
    }
  }

  useEffect(() => {
    cargar()
    api.get('/clientes/opciones', { timeout: 30000 }).then(r => setOpciones(r.data)).catch(() => {})
    api.get('/lista-negra').then(r => setListaMP(r.data)).catch(() => {})
  }, [])

  // Avisos por cliente: mismo nombre (fonético) que otro expediente, mismo teléfono, posible MP
  const avisos = useMemo(() => {
    const porNombre = new Map()
    opciones.forEach(o => { const k = fonetico(o.nombre); porNombre.set(k, [...(porNombre.get(k) || []), o]) })
    const mpPorNombre = new Map()
    listaMP.forEach(r => { const k = fonetico(r.nombre); mpPorNombre.set(k, [...(mpPorNombre.get(k) || []), r]) })
    const m = new Map()
    lista.forEach(c => {
      const k = fonetico(c.nombre)
      m.set(c.id_cliente, {
        mismoNombre: (porNombre.get(k) || []).filter(o => o.id_cliente !== c.id_cliente),
        mp: listaMP.filter(r => r.id_cliente === c.id_cliente).concat((mpPorNombre.get(k) || []).filter(r => r.id_cliente !== c.id_cliente)),
      })
    })
    return m
  }, [lista, opciones, listaMP])

  const abrir = (c) => {
    setAbierto(c.id_cliente)
    setErrorForm({ id: null, msg: '' })
    setForm({ ...Object.fromEntries(CAMPOS.map(([k]) => [k, c[k] || ''])), notas: '' })
  }

  const autorizar = async (c) => {
    setGuardando(true)
    setErrorForm({ id: null, msg: '' })
    try {
      const datos = abierto === c.id_cliente ? form : {}
      if (abierto === c.id_cliente && !String(form.nombre || '').trim()) { setErrorForm({ id: c.id_cliente, msg: 'El nombre no puede quedar vacío' }); setGuardando(false); return }
      const payload = { ...datos }
      if (payload.ruta) payload.ruta = payload.ruta.trim().toUpperCase()
      const r = await api.put(`/clientes/${c.id_cliente}/autorizar`, payload, { timeout: 15000 })
      setLista(prev => prev.filter(x => x.id_cliente !== c.id_cliente))
      setAbierto(null)
      setAviso(`✅ ${r.data.nombre} (exp. ${r.data.numero_expediente}) autorizado; ya aparece en Clientes`)
      setTimeout(() => setAviso(''), 5000)
      window.dispatchEvent(new Event('clientes-autorizados'))
    } catch (e) {
      setErrorForm({ id: c.id_cliente, msg: e.response?.data?.error || 'No se pudo autorizar' })
    } finally {
      setGuardando(false)
    }
  }

  return (
    <Layout>
      <div className="p-4 sm:p-6 max-w-4xl mx-auto">
        <h1 className="text-2xl font-bold text-gray-800">✅ Autorizar clientes</h1>
        <p className="text-sm text-gray-500 mb-1">{lista.length} cliente(s) registrados en campo por revisar</p>
        <p className="text-xs text-gray-500 mb-4">
          Los registran los jefes de grupo. Revisa y corrige sus datos y autorízalos: ya autorizados pasan a Clientes, donde se pueden seguir editando.
          Mientras tanto sí se les puede capturar la venta (la cuenta pasa por Primera visita como siempre).
        </p>

        {aviso && <p className="mb-3 text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2">{aviso}</p>}
        {error && <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

        {cargando ? (
          <p className="text-center text-gray-400 py-10">Cargando…</p>
        ) : lista.length === 0 ? (
          <p className="text-center text-gray-400 py-10 bg-white rounded-xl border">No hay clientes por autorizar 🎉</p>
        ) : (
          <div className="space-y-3">
            {lista.map(c => {
              const a = avisos.get(c.id_cliente) || { mismoNombre: [], mp: [] }
              const dias = diasDesde(c.fecha_alta)
              const editando = abierto === c.id_cliente
              return (
                <div key={c.id_cliente} className={`bg-white rounded-xl border p-4 ${a.mp.length ? 'border-red-300' : 'border-gray-200'}`}>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="font-mono text-xs text-gray-500">Exp. {c.numero_expediente}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${dias >= 3 ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600'}`}>
                      {dias === 0 ? 'hoy' : `hace ${dias} día${dias === 1 ? '' : 's'}`}
                    </span>
                    <span className="text-xs text-gray-500 ml-auto">Registró <b className="text-gray-700">{c.vendedor_alta?.nombre?.trim() || '—'}</b> · {fmtFecha(c.fecha_alta)}</span>
                  </div>

                  {!editando ? (
                    <>
                      <p className="font-semibold text-gray-800">{c.nombre}{c.alias && <span className="text-gray-400 font-normal"> ({c.alias})</span>}</p>
                      <div className="text-sm text-gray-600 mt-1 space-y-0.5">
                        <p><span className="text-gray-400">Tel:</span> {c.telefono || <span className="text-amber-600">sin teléfono</span>}</p>
                        <p><span className="text-gray-400">Domicilio:</span> {[c.direccion, c.colonia, c.municipio].filter(Boolean).join(', ') || <span className="text-amber-600">sin domicilio</span>}</p>
                        {c.referencias && <p><span className="text-gray-400">Referencias:</span> {c.referencias}</p>}
                        <p><span className="text-gray-400">Ruta:</span> {c.ruta || <span className="text-amber-600">sin ruta</span>}
                          {c.latitud && c.longitud
                            ? <a href={`https://www.google.com/maps?q=${c.latitud},${c.longitud}`} target="_blank" rel="noreferrer" className="ml-3 text-blue-600 hover:underline">📍 ver ubicación</a>
                            : <span className="ml-3 text-amber-600">sin ubicación GPS</span>}
                        </p>
                      </div>
                    </>
                  ) : (
                    <div className="grid sm:grid-cols-2 gap-2 mt-2">
                      {CAMPOS.map(([k, label]) => (
                        <label key={k} className={`text-xs text-gray-500 ${['direccion', 'referencias'].includes(k) ? 'sm:col-span-2' : ''}`}>
                          {label}
                          <input value={form[k] || ''} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
                            className="mt-0.5 w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        </label>
                      ))}
                      <label className="text-xs text-gray-500 sm:col-span-2">
                        Nota de la revisión (opcional)
                        <input value={form.notas || ''} onChange={e => setForm(f => ({ ...f, notas: e.target.value }))} placeholder="Ej. se corrigió el teléfono llamando al cliente"
                          className="mt-0.5 w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                      </label>
                    </div>
                  )}

                  {c.cuentas?.length > 0 && (
                    <p className="text-xs text-gray-500 mt-2">
                      Cuentas: {c.cuentas.map(ct => `${ct.numero_cuenta} (${ESTADO_CUENTA[ct.estado_cuenta] || ct.estado_cuenta}${ct.estado_verificacion !== 'aprobada' ? ', en Primera visita' : ''})`).join(' · ')}
                    </p>
                  )}

                  {(a.mp.length > 0 || a.mismoNombre.length > 0 || c.mismo_telefono?.length > 0) && (
                    <div className="mt-2 space-y-1">
                      {a.mp.map(r => (
                        <p key={r.id_lista_negra} className="text-xs bg-red-50 border border-red-200 text-red-800 rounded-lg px-2 py-1">
                          ⛔ Posible MP: <b>{r.nombre}</b>{r.municipio ? ` (${r.municipio})` : ''} — {r.motivo}
                        </p>
                      ))}
                      {a.mismoNombre.map(o => (
                        <p key={o.id_cliente} className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-2 py-1">
                          ⚠ Ya existe un cliente con el mismo nombre: <b>{o.nombre}</b> (exp. {o.numero_expediente})
                        </p>
                      ))}
                      {(c.mismo_telefono || []).map(o => (
                        <p key={o.id_cliente} className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-2 py-1">
                          ⚠ Mismo teléfono que <b>{o.nombre}</b> (exp. {o.numero_expediente})
                        </p>
                      ))}
                    </div>
                  )}

                  {errorForm.id === c.id_cliente && <p className="mt-2 text-sm text-red-700">{errorForm.msg}</p>}
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    {editando ? (
                      <button onClick={() => setAbierto(null)} disabled={guardando}
                        className="text-xs border border-gray-300 text-gray-600 hover:bg-gray-50 px-3 py-1.5 rounded-lg font-medium">
                        Cancelar
                      </button>
                    ) : (
                      <button onClick={() => abrir(c)}
                        className="text-xs border border-gray-300 text-gray-700 hover:bg-gray-50 px-3 py-1.5 rounded-lg font-medium">
                        ✏️ Corregir datos
                      </button>
                    )}
                    <button onClick={() => autorizar(c)} disabled={guardando}
                      className="text-xs bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white px-3 py-1.5 rounded-lg font-semibold">
                      {guardando ? 'Guardando…' : editando ? '✅ Guardar y autorizar' : '✅ Autorizar'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Layout>
  )
}
