import { useState, useEffect, useMemo } from 'react'
import Layout from '../../components/Layout.jsx'
import { useAuth } from '../../context/AuthContext.jsx'
import api from '../../api.js'
import { incluyeTexto, sinAcentos, fonetico } from '../../utils/texto.js'

const FORM_VACIO = {
  nombre: '', alias: '', telefono: '', municipio: '', colonia: '', motivo: '', observaciones: ''
}

// ── Localidades ──────────────────────────────────────────────────────────────
// Municipio y colonia se capturan a mano y vienen de mil formas ("Tuxtepec Oax",
// "TUXTEPEC OAXACA", "Jose Azueta", "Villa Azueta Veracruz", "sochiapa"...).
// Se agrupan por una clave normalizada (sin estado, sin acentos, fonética) y
// se muestra una etiqueta legible.
const titulo = t => t.replace(/\S+/g, w => w.charAt(0).toUpperCase() + w.slice(1))

const limpiarMunicipio = m => sinAcentos(m)
  .replace(/[.,]/g, ' ')
  .replace(/\b(oaxaca|oacaxa|oax|veracruz|ver|edo)\b/g, ' ')
  .replace(/\b(jose|villa)\b/g, ' ')
  .replace(/\s+/g, ' ').trim()

const limpiarColonia = c => sinAcentos(c)
  .replace(/[.,]/g, ' ')
  .replace(/\b(col|colonia)\b/g, ' ')
  .replace(/\s+/g, ' ').trim()

const claveColonia = c => fonetico(limpiarColonia(c)).replace(/\b(la|el|las|los|de|del)\b/g, ' ').replace(/\s+/g, ' ').trim()

const SIN_MUN = '__sin_municipio__'
const SIN_COL = '__sin_colonia__'

const localidadDe = r => {
  const mun = limpiarMunicipio(r.municipio)
  const col = limpiarColonia(r.colonia)
  return {
    claveMun: fonetico(mun).replace(/(de|del|la|el)/g, ' ').replace(/\s+/g, ' ').trim() || SIN_MUN,
    etiquetaMun: mun ? titulo(mun) : 'Sin municipio',
    claveCol: claveColonia(r.colonia) || SIN_COL,
    etiquetaCol: col ? titulo(col) : 'Sin colonia',
  }
}

const escaparHtml = t => (t ?? '').toString()
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const hoyMx = () => new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })

// Agrupa registros ya enriquecidos en [{ etiquetaMun, colonias: [{ etiquetaCol, registros }] }]
const agruparPorLocalidad = (lista) => {
  const muns = new Map()
  for (const r of lista) {
    if (!muns.has(r.loc.claveMun)) muns.set(r.loc.claveMun, { clave: r.loc.claveMun, etiqueta: r.loc.etiquetaMun, cols: new Map(), total: 0 })
    const m = muns.get(r.loc.claveMun)
    m.total++
    if (!m.cols.has(r.loc.claveCol)) m.cols.set(r.loc.claveCol, { clave: r.loc.claveCol, etiqueta: r.loc.etiquetaCol, registros: [] })
    m.cols.get(r.loc.claveCol).registros.push(r)
  }
  const orden = (a, b) => (a.clave.startsWith('__') ? 1 : 0) - (b.clave.startsWith('__') ? 1 : 0) || a.etiqueta.localeCompare(b.etiqueta, 'es')
  return [...muns.values()].sort(orden).map(m => ({
    ...m,
    colonias: [...m.cols.values()].sort(orden).map(c => ({
      ...c, registros: c.registros.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    })),
  }))
}

const generarListaPdf = (grupos, tituloLocalidad, total) => {
  const secciones = grupos.map(m => `
    <h2>${escaparHtml(m.etiqueta)} <span>(${m.total})</span></h2>
    ${m.colonias.map(c => `
      <h3>${escaparHtml(c.etiqueta)}</h3>
      <table>
        <tbody>
          ${c.registros.map(r => `
            <tr>
              <td class="chk">☐</td>
              <td class="nom"><b>${escaparHtml(r.nombre)}</b>${r.alias ? ` <i>(${escaparHtml(r.alias)})</i>` : ''}</td>
              <td class="tel">${escaparHtml(r.telefono || '')}</td>
              <td class="mot">${escaparHtml(r.motivo)}</td>
            </tr>`).join('')}
        </tbody>
      </table>`).join('')}
  `).join('')

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>No vender - ${escaparHtml(tituloLocalidad)}</title>
<style>
  @page { size: A4 portrait; margin: 8mm 10mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color:#1f2937; font-size:11px; }
  h1 { font-size:16px; margin:0 0 2px; color:#b91c1c; }
  .sub { color:#6b7280; font-size:10px; margin-bottom:8px; }
  .aviso { border:1px solid #fecaca; background:#fef2f2; color:#991b1b; padding:5px 8px; border-radius:6px; margin-bottom:8px; font-size:10px; }
  h2 { font-size:13px; margin:12px 0 2px; padding-bottom:2px; border-bottom:2px solid #b91c1c; break-after:avoid; }
  h2 span { color:#6b7280; font-weight:normal; font-size:11px; }
  h3 { font-size:11px; margin:6px 0 2px; color:#374151; break-after:avoid; }
  table { width:100%; border-collapse:collapse; }
  tr { break-inside:avoid; }
  td { padding:3px 5px; border-bottom:1px solid #f3f4f6; vertical-align:top; }
  .chk { width:14px; color:#9ca3af; }
  .nom { width:38%; }
  .tel { width:16%; white-space:nowrap; color:#4b5563; }
  .mot { color:#6b7280; font-size:10px; }
  .btn-imprimir { margin-top:14px; padding:10px 20px; background:#b91c1c; color:#fff; border:none; border-radius:6px; cursor:pointer; font-size:14px; }
  @media print { .btn-imprimir { display:none; } }
</style>
</head>
<body>
  <h1>⛔ Lista de NO VENDER — ${escaparHtml(tituloLocalidad)}</h1>
  <p class="sub">Novedades Cancún · ${total} persona${total !== 1 ? 's' : ''} · generada el ${hoyMx()}</p>
  <div class="aviso">Clientes con historial de mala paga. Si alguno de estos nombres aparece al levantar un contrato, <b>no realizar la venta</b> y avisar a oficina.</div>
  ${secciones}
  <button class="btn-imprimir" onclick="window.print()">Imprimir / Guardar como PDF</button>
  <script>window.onload = function(){ window.print(); }</script>
</body>
</html>`

  // window.open debe ser síncrono dentro del clic o el navegador lo bloquea
  const ventana = window.open('', '_blank', 'width=900,height=700')
  if (!ventana) { alert('El navegador bloqueó la ventana emergente. Habilítala para generar la lista.'); return }
  ventana.document.write(html)
  ventana.document.close()
}

const textoLista = (grupos, tituloLocalidad, total) => {
  const lineas = [`⛔ NO VENDER — ${tituloLocalidad}`, `Novedades Cancún · ${hoyMx()} · ${total} persona${total !== 1 ? 's' : ''}`]
  for (const m of grupos) {
    lineas.push('', `📍 *${m.etiqueta.toUpperCase()}*`)
    for (const c of m.colonias) {
      lineas.push(`_${c.etiqueta}_`)
      for (const r of c.registros) {
        lineas.push(`• ${r.nombre}${r.alias ? ` (${r.alias})` : ''}${r.telefono ? ` — ${r.telefono}` : ''}`)
      }
    }
  }
  return lineas.join('\n')
}

export default function ListaNegra() {
  const { usuario } = useAuth()
  const esAdmin = usuario?.rol === 'administrador'

  const [registros, setRegistros]   = useState([])
  const [cargando, setCargando]     = useState(true)
  const [busqueda, setBusqueda]     = useState('')
  const [modalAbierto, setModalAbierto] = useState(false)
  const [editando, setEditando]     = useState(null) // registro a editar
  const [form, setForm]             = useState(FORM_VACIO)
  const [guardando, setGuardando]   = useState(false)
  const [error, setError]           = useState('')
  const [confirmEliminar, setConfirmEliminar] = useState(null) // id a eliminar
  const [filtroMun, setFiltroMun]   = useState('')
  const [filtroCol, setFiltroCol]   = useState('')
  const [avisoCompartir, setAvisoCompartir] = useState('')

  useEffect(() => {
    cargar()
  }, [])

  const cargar = async () => {
    setCargando(true)
    try {
      const res = await api.get('/lista-negra')
      setRegistros(res.data)
    } catch {
      setRegistros([])
    } finally {
      setCargando(false)
    }
  }

  const conLocalidad = useMemo(() => registros.map(r => ({ ...r, loc: localidadDe(r) })), [registros])

  // Opciones de los selectores con su conteo
  const municipios = useMemo(() => agruparPorLocalidad(conLocalidad), [conLocalidad])
  const coloniasDelMun = municipios.find(m => m.clave === filtroMun)?.colonias || []

  // Filtro local (ignora acentos y mayúsculas)
  const registrosFiltrados = conLocalidad.filter(r => {
    if (filtroMun && r.loc.claveMun !== filtroMun) return false
    if (filtroCol && r.loc.claveCol !== filtroCol) return false
    if (!busqueda.trim()) return true
    return incluyeTexto(r.nombre, busqueda) ||
      incluyeTexto(r.alias, busqueda) ||
      incluyeTexto(r.telefono, busqueda) ||
      incluyeTexto(r.municipio, busqueda) ||
      incluyeTexto(r.colonia, busqueda)
  })
  const grupos = agruparPorLocalidad(registrosFiltrados)

  const tituloLocalidad = filtroMun
    ? [coloniasDelMun.find(c => c.clave === filtroCol)?.etiqueta, municipios.find(m => m.clave === filtroMun)?.etiqueta].filter(Boolean).join(', ')
    : 'Todas las localidades'

  const handleGenerarLista = () => generarListaPdf(grupos, tituloLocalidad, registrosFiltrados.length)

  const handleCompartir = async () => {
    const texto = textoLista(grupos, tituloLocalidad, registrosFiltrados.length)
    if (navigator.share) {
      try { await navigator.share({ title: `No vender — ${tituloLocalidad}`, text: texto }); return }
      catch (e) { if (e?.name === 'AbortError') return }
    }
    try {
      await navigator.clipboard.writeText(texto)
      setAvisoCompartir('Lista copiada — pégala en WhatsApp')
    } catch {
      setAvisoCompartir('No se pudo copiar la lista')
    }
    setTimeout(() => setAvisoCompartir(''), 3000)
  }

  const abrirNuevo = () => {
    setEditando(null)
    setForm(FORM_VACIO)
    setError('')
    setModalAbierto(true)
  }

  const abrirEditar = (r) => {
    setEditando(r)
    setForm({
      nombre:        r.nombre        || '',
      alias:         r.alias         || '',
      telefono:      r.telefono      || '',
      municipio:     r.municipio     || '',
      colonia:       r.colonia       || '',
      motivo:        r.motivo        || '',
      observaciones: r.observaciones || '',
    })
    setError('')
    setModalAbierto(true)
  }

  const cerrarModal = () => {
    setModalAbierto(false)
    setEditando(null)
    setForm(FORM_VACIO)
    setError('')
  }

  const handleGuardar = async () => {
    if (!form.nombre.trim()) { setError('El nombre es obligatorio'); return }
    if (!form.motivo.trim()) { setError('El motivo es obligatorio'); return }
    setGuardando(true)
    setError('')
    try {
      if (editando) {
        await api.put(`/lista-negra/${editando.id_lista_negra}`, form)
      } else {
        await api.post('/lista-negra', form)
      }
      cerrarModal()
      cargar()
    } catch (err) {
      setError(err.response?.data?.error || 'Error al guardar')
    } finally {
      setGuardando(false)
    }
  }

  const handleEliminar = async (id) => {
    try {
      await api.delete(`/lista-negra/${id}`)
      setConfirmEliminar(null)
      cargar()
    } catch {
      alert('Error al eliminar el registro')
    }
  }

  const campo = (key, label, placeholder, tipo = 'text', requerido = false) => (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">
        {label}{requerido && <span className="text-red-500 ml-1">*</span>}
      </label>
      {tipo === 'textarea' ? (
        <textarea
          rows={3}
          value={form[key]}
          onChange={e => setForm(p => ({ ...p, [key]: e.target.value }))}
          placeholder={placeholder}
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500 resize-none"
        />
      ) : (
        <input
          type={tipo}
          value={form[key]}
          onChange={e => setForm(p => ({ ...p, [key]: e.target.value }))}
          placeholder={placeholder}
          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
        />
      )}
    </div>
  )

  return (
    <Layout>
      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <h2 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
            <span className="text-red-600">⛔</span> Lista Negra
          </h2>
          <p className="text-gray-500 text-sm mt-1">
            Clientes con historial de mala paga — consulta antes de realizar una venta
          </p>
        </div>
        {esAdmin && (
          <button
            onClick={abrirNuevo}
            className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-xl text-sm font-semibold transition"
          >
            + Agregar
          </button>
        )}
      </div>

      {/* Banner aviso */}
      <div className="mb-5 bg-red-50 border border-red-200 rounded-2xl px-4 py-3 flex items-start gap-3">
        <span className="text-red-500 text-xl shrink-0 mt-0.5">⚠️</span>
        <p className="text-red-700 text-sm">
          <span className="font-semibold">Consulta obligatoria antes de una venta.</span>{' '}
          Si el cliente aparece en esta lista, <span className="font-semibold">no realizar la venta</span>.
          Solo el administrador puede agregar o eliminar registros.
        </p>
      </div>

      {/* Buscador */}
      <div className="mb-5 relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">🔍</span>
        <input
          type="text"
          placeholder="Buscar por nombre, alias, teléfono, municipio..."
          value={busqueda}
          onChange={e => setBusqueda(e.target.value)}
          className="w-full border border-gray-300 rounded-xl pl-9 pr-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-red-500 bg-white"
        />
        {busqueda && (
          <button
            onClick={() => setBusqueda('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm"
          >✕</button>
        )}
      </div>

      {/* Localidad + generar lista */}
      <div className="mb-5 flex flex-col sm:flex-row gap-2">
        <select
          value={filtroMun}
          onChange={e => { setFiltroMun(e.target.value); setFiltroCol('') }}
          className="w-full sm:w-56 border border-gray-300 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
        >
          <option value="">📍 Todos los municipios ({conLocalidad.length})</option>
          {municipios.map(m => <option key={m.clave} value={m.clave}>{m.etiqueta} ({m.total})</option>)}
        </select>
        <select
          value={filtroCol}
          onChange={e => setFiltroCol(e.target.value)}
          disabled={!filtroMun}
          className="w-full sm:w-56 border border-gray-300 rounded-xl px-3 py-2.5 text-sm bg-white disabled:bg-gray-50 disabled:text-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500"
        >
          <option value="">{filtroMun ? 'Todas las colonias' : 'Elige un municipio…'}</option>
          {coloniasDelMun.map(c => <option key={c.clave} value={c.clave}>{c.etiqueta} ({c.registros.length})</option>)}
        </select>
        <div className="flex gap-2 sm:ml-auto">
          <button
            onClick={handleGenerarLista}
            disabled={registrosFiltrados.length === 0}
            className="flex-1 sm:flex-none bg-gray-800 hover:bg-gray-900 disabled:opacity-40 text-white px-4 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap transition"
          >
            📄 Generar lista
          </button>
          <button
            onClick={handleCompartir}
            disabled={registrosFiltrados.length === 0}
            className="flex-1 sm:flex-none bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white px-4 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap transition"
          >
            📲 Compartir
          </button>
        </div>
      </div>
      {avisoCompartir && (
        <p className="-mt-3 mb-4 text-sm text-green-700 text-right">{avisoCompartir}</p>
      )}

      {/* Resultados */}
      {cargando ? (
        <p className="text-center text-gray-500 py-16">Cargando...</p>
      ) : registrosFiltrados.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-4xl mb-3">✅</p>
          <p className="text-gray-500 font-medium">
            {busqueda ? 'Ningún resultado para esa búsqueda' : filtroMun ? 'Sin registros en esta localidad' : 'La lista negra está vacía'}
          </p>
          {busqueda && (
            <p className="text-green-600 text-sm mt-1">Este cliente no aparece en la lista negra</p>
          )}
        </div>
      ) : (
        <>
          <p className="text-sm text-gray-500 mb-3">
            {registrosFiltrados.length} registro{registrosFiltrados.length !== 1 ? 's' : ''}
            {filtroMun && <span className="ml-1">en {tituloLocalidad}</span>}
            {busqueda && <span className="text-red-600 font-medium ml-1">— ⚠️ Cliente(s) encontrado(s) en lista negra</span>}
          </p>

          {/* Tarjetas agrupadas por municipio */}
          {grupos.map(m => (
          <section key={m.clave} className="mb-6">
          <h3 className="text-sm font-bold text-gray-700 uppercase tracking-wide mb-2 flex items-center gap-2">
            📍 {m.etiqueta} <span className="text-gray-400 font-normal normal-case">({m.total})</span>
          </h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {m.colonias.flatMap(c => c.registros).map(r => (
              <div key={r.id_lista_negra} className="bg-white rounded-2xl shadow border-l-4 border-red-500 p-4">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="min-w-0">
                    <p className="font-bold text-gray-900 text-base leading-tight">{r.nombre}</p>
                    {r.alias && <p className="text-gray-500 text-xs mt-0.5">Alias: {r.alias}</p>}
                  </div>
                  <span className="shrink-0 px-2 py-0.5 bg-red-100 text-red-700 rounded-full text-xs font-semibold">
                    No vender
                  </span>
                </div>

                <div className="space-y-1 mb-3">
                  {r.telefono && (
                    <p className="text-sm text-gray-600 flex items-center gap-1.5">
                      <span className="text-gray-400">📞</span> {r.telefono}
                    </p>
                  )}
                  {(r.municipio || r.colonia) && (
                    <p className="text-sm text-gray-600 flex items-center gap-1.5">
                      <span className="text-gray-400">📍</span>
                      {[r.colonia, r.municipio].filter(Boolean).join(', ')}
                    </p>
                  )}
                </div>

                <div className="bg-red-50 rounded-xl px-3 py-2 mb-3">
                  <p className="text-xs font-semibold text-red-600 mb-0.5">Motivo</p>
                  <p className="text-sm text-red-800">{r.motivo}</p>
                </div>

                {r.saldo_pendiente != null && (
                  <div className="grid grid-cols-2 gap-2 mb-3 text-sm">
                    <div className="bg-gray-50 rounded-xl px-3 py-2">
                      <p className="text-xs text-gray-500">Saldo pendiente{r.numero_cuenta ? ` · ${r.numero_cuenta}` : ''}</p>
                      <p className="font-bold text-gray-900">${parseFloat(r.saldo_pendiente).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                    </div>
                    <div className="bg-gray-50 rounded-xl px-3 py-2">
                      <p className="text-xs text-gray-500">Último abono</p>
                      {r.ultimo_abono_monto != null ? (
                        <>
                          <p className="font-bold text-gray-900">${parseFloat(r.ultimo_abono_monto).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                          <p className="text-xs text-gray-500">{new Date(r.ultimo_abono_fecha).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}</p>
                        </>
                      ) : (
                        <p className="text-gray-500">Sin abonos</p>
                      )}
                    </div>
                  </div>
                )}

                {r.observaciones && (
                  <p className="text-xs text-gray-500 italic mb-3">{r.observaciones}</p>
                )}

                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs text-gray-400">
                      {new Date(r.fecha_registro).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}
                    </p>
                    {r.registrado_por?.nombre && (
                      <p className="text-xs text-gray-400">por {r.registrado_por.nombre}</p>
                    )}
                  </div>
                  {esAdmin && (
                    <div className="flex gap-2">
                      <button
                        onClick={() => abrirEditar(r)}
                        className="text-xs text-blue-600 hover:text-blue-800 font-medium"
                      >Editar</button>
                      <button
                        onClick={() => setConfirmEliminar(r.id_lista_negra)}
                        className="text-xs text-red-500 hover:text-red-700 font-medium"
                      >Eliminar</button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          </section>
          ))}
        </>
      )}

      {/* Modal agregar / editar */}
      {modalAbierto && (
        <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full sm:max-w-lg max-h-[95svh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between rounded-t-2xl">
              <h3 className="text-lg font-bold text-gray-800">
                {editando ? 'Editar registro' : 'Agregar a lista negra'}
              </h3>
              <button onClick={cerrarModal} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">✕</button>
            </div>

            <div className="px-6 py-5 space-y-4">
              {campo('nombre',    'Nombre completo',  'Ej. Juan Pérez García',      'text', true)}
              {campo('alias',     'Alias / apodo',    'Ej. El Güero',               'text')}
              {campo('telefono',  'Teléfono',         'Ej. 287 123 4567',           'text')}
              {campo('municipio', 'Municipio',        'Ej. Tuxtepec',               'text')}
              {campo('colonia',   'Colonia / localidad', 'Ej. Centro',              'text')}
              {campo('motivo',    'Motivo',           'Ej. Crédito impagado, fuga...', 'text', true)}
              {campo('observaciones', 'Observaciones adicionales', 'Detalles relevantes...', 'textarea')}

              {error && (
                <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2">{error}</p>
              )}
            </div>

            <div className="sticky bottom-0 bg-white border-t border-gray-100 px-6 py-4 flex gap-3">
              <button
                onClick={cerrarModal}
                className="flex-1 border border-gray-300 text-gray-700 py-2.5 rounded-xl font-medium text-sm hover:bg-gray-50 transition"
              >
                Cancelar
              </button>
              <button
                onClick={handleGuardar}
                disabled={guardando}
                className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white py-2.5 rounded-xl font-semibold text-sm transition"
              >
                {guardando ? 'Guardando...' : editando ? 'Guardar cambios' : 'Agregar a lista negra'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm eliminar */}
      {confirmEliminar && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <p className="text-lg font-bold text-gray-800 mb-2">¿Eliminar de la lista?</p>
            <p className="text-gray-500 text-sm mb-6">
              El registro se desactivará. Podrá volver a aparecer si se vuelve a agregar.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setConfirmEliminar(null)}
                className="flex-1 border border-gray-300 text-gray-700 py-2 rounded-xl font-medium text-sm hover:bg-gray-50"
              >
                Cancelar
              </button>
              <button
                onClick={() => handleEliminar(confirmEliminar)}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white py-2 rounded-xl font-semibold text-sm"
              >
                Sí, eliminar
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  )
}
