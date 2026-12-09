import { useState, useEffect } from 'react'
import Layout from '../../components/Layout.jsx'
import api from '../../api.js'
import { incluyeTexto } from '../../utils/texto.js'
import { generarTicketMayorista, compartirTicketMayorista } from '../../utils/ticketMayorista.js'
import { comprimirImagen } from '../../utils/imagen.js'

// Préstamos a empleados — misma mecánica que Crédito Mayoristas: una cuenta
// por empleado, "préstamo" sube el saldo y "abono" lo baja. Sin interés.

const fmt = (n) => `$${parseFloat(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
const hoyISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })

const ROL_LABEL = {
  administrador: 'Administrador', supervisor_cobranza: 'Supervisor', secretaria: 'Secretaria',
  vendedor: 'Vendedor', cobrador: 'Cobrador', jefe_camioneta: 'Jefe de camioneta',
}

const FORM_VACIO = { id_usuario_empleado: '', nombre: '', telefono: '', notas: '', monto_inicial: '', fecha: hoyISO(), observaciones: '', foto: null }
const FORM_MOV_VACIO = { tipo: 'abono', monto: '', fecha: hoyISO(), observaciones: '', foto: null }

// Selector de foto de evidencia (se comprime antes de subir)
function CampoFoto({ foto, onFoto, label, onError }) {
  const [procesando, setProcesando] = useState(false)
  const elegir = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setProcesando(true)
    try { onFoto(await comprimirImagen(file, 1280, 0.7)) }
    catch { onError?.('No se pudo procesar la foto') }
    finally { setProcesando(false) }
  }
  return (
    <div>
      <label className="block text-xs text-gray-600 mb-1">{label}</label>
      {foto ? (
        <div className="flex items-center gap-3">
          <img src={foto} alt="Evidencia" className="w-20 h-20 object-cover rounded-lg border" />
          <button type="button" onClick={() => onFoto(null)} className="text-xs text-red-600 font-medium">Quitar foto</button>
        </div>
      ) : (
        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-600 hover:bg-gray-50 cursor-pointer">
          {procesando ? 'Procesando…' : '📷 Tomar / elegir foto'}
          <input type="file" accept="image/*" onChange={elegir} className="hidden" disabled={procesando} />
        </label>
      )}
    </div>
  )
}

const INPUT = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500'

// Datos del comprobante (abono, o préstamo con firma del solicitante)
const datosTicket = (mv, nombre) => ({
  id_movimiento:    mv.id_movimiento,
  fecha:            mv.fecha,
  monto:            mv.monto,
  saldo_anterior:   mv.saldo_anterior,
  saldo_nuevo:      mv.saldo_nuevo,
  observaciones:    mv.observaciones,
  mayorista_nombre: nombre,
  atendido_por:     mv.registrado_por?.nombre || '',
  tipo:     mv.tipo,
  titulo:   mv.tipo === 'prestamo' ? 'Préstamo a empleado' : 'Abono — Préstamo a empleado',
  etiqueta: 'Empleado',
  prefijo:  'PRE',
})

// window.open debe ir directo en el clic (si no, el navegador bloquea el popup)
const imprimir = (datos) => {
  generarTicketMayorista(datos).catch(() => {
    alert('El navegador bloqueó la ventana emergente. Habilítala para ver el comprobante.')
  })
}

function fechaCorta(f) {
  return new Date(f).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: 'short', year: 'numeric' })
}

export default function PrestamosEmpleados() {
  const [cuentas, setCuentas] = useState([])
  const [usuarios, setUsuarios] = useState([])
  const [cargando, setCargando] = useState(true)
  const [busqueda, setBusqueda] = useState('')

  const [modalAbierto, setModalAbierto] = useState(false)
  const [editando, setEditando] = useState(null)
  const [form, setForm] = useState(FORM_VACIO)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const [detalle, setDetalle] = useState(null)
  const [movimientos, setMovimientos] = useState([])
  const [cargandoMovs, setCargandoMovs] = useState(false)
  const [formMov, setFormMov] = useState(FORM_MOV_VACIO)
  const [guardandoMov, setGuardandoMov] = useState(false)
  const [errorMov, setErrorMov] = useState('')
  const [ultimoAbonoTicket, setUltimoAbonoTicket] = useState(null)
  const [ticketAlta, setTicketAlta] = useState(null) // comprobante del primer préstamo
  const [verFoto, setVerFoto] = useState(null) // { mv, foto, cargando, error } — visor de foto
  const [subiendoFotoId, setSubiendoFotoId] = useState(null)

  const [confirmBaja, setConfirmBaja] = useState(null)

  useEffect(() => {
    cargar()
    api.get('/usuarios').then(r => setUsuarios(r.data.filter(u => u.activo))).catch(() => setUsuarios([]))
  }, [])

  const cargar = async () => {
    setCargando(true)
    try {
      const res = await api.get('/prestamos-empleados')
      setCuentas(res.data)
    } catch {
      setCuentas([])
    } finally {
      setCargando(false)
    }
  }

  const filtradas = busqueda.trim()
    ? cuentas.filter(c => incluyeTexto(c.nombre, busqueda) || incluyeTexto(c.telefono, busqueda) || incluyeTexto(c.empleado?.nombre, busqueda))
    : cuentas
  const totalPorCobrar = cuentas.reduce((s, c) => s + parseFloat(c.saldo_actual), 0)
  const conDeuda = cuentas.filter(c => parseFloat(c.saldo_actual) > 0).length

  // Usuarios que todavía no tienen cuenta (uno solo por usuario)
  const idsConCuenta = new Set(cuentas.map(c => c.id_usuario_empleado).filter(Boolean))
  const usuariosDisponibles = usuarios.filter(u => !idsConCuenta.has(u.id_usuario) || u.id_usuario === editando?.id_usuario_empleado)

  // ── Alta / edición ──
  const abrirNuevo = () => { setEditando(null); setForm({ ...FORM_VACIO, fecha: hoyISO() }); setError(''); setModalAbierto(true) }
  const abrirEditar = (c) => {
    setEditando(c)
    setForm({ ...FORM_VACIO, id_usuario_empleado: c.id_usuario_empleado ? String(c.id_usuario_empleado) : '', nombre: c.nombre, telefono: c.telefono || '', notas: c.notas || '' })
    setError('')
    setModalAbierto(true)
  }
  const cerrarModal = () => { setModalAbierto(false); setEditando(null); setForm(FORM_VACIO); setError(''); setTicketAlta(null) }

  const elegirUsuario = (id) => {
    const u = usuarios.find(x => String(x.id_usuario) === id)
    setForm(p => ({ ...p, id_usuario_empleado: id, nombre: u ? u.nombre.trim() : p.nombre }))
  }

  const handleGuardar = async () => {
    if (!form.nombre.trim()) { setError('Elige un usuario o escribe el nombre del empleado'); return }
    setGuardando(true)
    setError('')
    try {
      const datos = {
        id_usuario_empleado: form.id_usuario_empleado || null,
        nombre: form.nombre, telefono: form.telefono, notas: form.notas,
      }
      if (editando) {
        await api.put(`/prestamos-empleados/${editando.id_prestamo_empleado}`, datos)
      } else {
        const res = await api.post('/prestamos-empleados', {
          ...datos, monto_inicial: form.monto_inicial || 0, fecha: form.fecha, observaciones: form.observaciones,
          foto: form.foto || undefined,
        }, { timeout: 60000 })
        const mov = res.data.movimientos?.[0]
        if (mov) {
          // El modal se queda abierto para imprimir el comprobante a firmar
          setTicketAlta(datosTicket(mov, res.data.nombre))
          cargar()
          return
        }
      }
      cerrarModal()
      cargar()
    } catch (err) {
      setError(err.response?.data?.error || 'Error al guardar')
    } finally {
      setGuardando(false)
    }
  }

  const handleBaja = async (id) => {
    try {
      await api.delete(`/prestamos-empleados/${id}`)
      setConfirmBaja(null)
      if (detalle?.id_prestamo_empleado === id) setDetalle(null)
      cargar()
    } catch (err) {
      setConfirmBaja(null)
      alert(err.response?.data?.error || 'Error al dar de baja')
    }
  }

  // ── Movimientos ──
  const abrirDetalle = async (c) => {
    setDetalle(c)
    setFormMov({ ...FORM_MOV_VACIO, fecha: hoyISO() })
    setErrorMov('')
    setUltimoAbonoTicket(null)
    setCargandoMovs(true)
    try {
      const res = await api.get(`/prestamos-empleados/${c.id_prestamo_empleado}/movimientos`)
      setMovimientos(res.data)
    } catch {
      setMovimientos([])
    } finally {
      setCargandoMovs(false)
    }
  }
  const cerrarDetalle = () => { setDetalle(null); setMovimientos([]) }

  // ── Fotos de evidencia ──
  const abrirFoto = async (mv) => {
    setVerFoto({ mv, foto: null, cargando: true, error: '' })
    try {
      const res = await api.get(`/prestamos-empleados/movimientos/${mv.id_movimiento}/foto`)
      setVerFoto({ mv, foto: res.data.foto, cargando: false, error: '' })
    } catch (err) {
      setVerFoto({ mv, foto: null, cargando: false, error: err.response?.data?.error || 'No se pudo cargar la foto' })
    }
  }

  // Agregar/cambiar la foto de un movimiento ya registrado (p. ej. el comprobante firmado)
  const subirFotoMovimiento = async (mv, file) => {
    if (!file) return
    setSubiendoFotoId(mv.id_movimiento)
    try {
      const foto = await comprimirImagen(file, 1280, 0.7)
      await api.put(`/prestamos-empleados/movimientos/${mv.id_movimiento}/foto`, { foto }, { timeout: 60000 })
      setMovimientos(prev => prev.map(m => m.id_movimiento === mv.id_movimiento ? { ...m, tiene_foto: true } : m))
      if (verFoto?.mv.id_movimiento === mv.id_movimiento) setVerFoto({ mv: { ...mv, tiene_foto: true }, foto, cargando: false, error: '' })
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo subir la foto')
    } finally {
      setSubiendoFotoId(null)
    }
  }

  const handleRegistrarMovimiento = async () => {
    const monto = parseFloat(formMov.monto)
    if (!monto || monto <= 0) { setErrorMov('El monto debe ser mayor a 0'); return }
    if (formMov.tipo === 'abono' && monto > parseFloat(detalle.saldo_actual)) { setErrorMov(`El abono no puede ser mayor a lo que debe (${fmt(detalle.saldo_actual)})`); return }
    setGuardandoMov(true)
    setErrorMov('')
    setUltimoAbonoTicket(null)
    try {
      const res = await api.post(`/prestamos-empleados/${detalle.id_prestamo_empleado}/movimientos`, {
        tipo: formMov.tipo, monto, fecha: formMov.fecha, observaciones: formMov.observaciones,
        foto: formMov.foto || undefined,
      }, { timeout: 60000 })
      setMovimientos(prev => [res.data, ...prev])
      const saldoNuevo = parseFloat(res.data.saldo_nuevo)
      setDetalle(prev => ({ ...prev, saldo_actual: saldoNuevo }))
      setCuentas(prev => prev.map(c => c.id_prestamo_empleado === detalle.id_prestamo_empleado ? { ...c, saldo_actual: saldoNuevo, updated_at: new Date().toISOString() } : c))
      setUltimoAbonoTicket(datosTicket(res.data, detalle.nombre))
      setFormMov({ ...FORM_MOV_VACIO, fecha: hoyISO() })
    } catch (err) {
      setErrorMov(err.response?.data?.error || 'Error al registrar el movimiento')
    } finally {
      setGuardandoMov(false)
    }
  }


  return (
    <Layout>
      {/* Header */}
      <div className="flex items-start justify-between mb-6 gap-3 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
            <span>💵</span> Préstamos a Empleados
          </h2>
          <p className="text-gray-500 text-sm mt-1">Lo que se le presta a cada empleado y sus abonos — sin interés</p>
        </div>
        <button onClick={abrirNuevo}
          className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl text-sm font-semibold transition">
          + Nuevo préstamo
        </button>
      </div>

      {/* Resumen */}
      {cuentas.length > 0 && (
        <div className="mb-5 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-3 flex items-center justify-between flex-wrap gap-2">
          <span className="text-sm text-emerald-800">
            {conDeuda} empleado{conDeuda !== 1 ? 's' : ''} con saldo · {cuentas.length} en total
          </span>
          <span className="text-sm font-semibold text-emerald-900">Total prestado por cobrar: {fmt(totalPorCobrar)}</span>
        </div>
      )}

      {/* Buscador */}
      <div className="mb-5 relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">🔍</span>
        <input type="text" placeholder="Buscar empleado..." value={busqueda}
          onChange={e => setBusqueda(e.target.value)}
          className="w-full border border-gray-300 rounded-xl pl-9 pr-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white" />
        {busqueda && (
          <button onClick={() => setBusqueda('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">✕</button>
        )}
      </div>

      {/* Lista */}
      {cargando ? (
        <p className="text-center text-gray-500 py-16">Cargando...</p>
      ) : filtradas.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-4xl mb-3">💵</p>
          <p className="text-gray-500 font-medium">
            {busqueda ? 'Ningún resultado para esa búsqueda' : 'Todavía no hay préstamos registrados'}
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtradas.map(c => {
            const saldo = parseFloat(c.saldo_actual)
            return (
              <div key={c.id_prestamo_empleado} className="bg-white rounded-2xl shadow border-l-4 border-emerald-400 p-4">
                <div className="flex items-start justify-between gap-2 mb-1">
                  <p className="font-bold text-gray-900 text-base leading-tight min-w-0 truncate">{c.nombre}</p>
                  <span className={`shrink-0 px-2 py-0.5 rounded-full text-xs font-semibold ${saldo > 0 ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}>
                    {saldo > 0 ? 'Debe' : 'Pagado'}
                  </span>
                </div>
                <p className="text-xs text-gray-500 mb-1">
                  {c.empleado
                    ? <>👤 {ROL_LABEL[c.empleado.rol] || c.empleado.rol}{!c.empleado.activo && <span className="text-red-500"> · usuario inactivo</span>}</>
                    : 'Sin usuario en el sistema'}
                </p>
                {c.telefono && <p className="text-sm text-gray-600 mb-0.5">📞 {c.telefono}</p>}
                {c.notas && <p className="text-xs text-gray-500 italic mb-2">{c.notas}</p>}

                <div className="bg-emerald-50 rounded-xl px-3 py-2 my-2">
                  <p className="text-xs font-semibold text-emerald-700 mb-0.5">Debe</p>
                  <p className="text-xl font-bold text-emerald-900">{fmt(saldo)}</p>
                </div>

                <p className="text-xs text-gray-400 mb-3">Últ. movimiento {fechaCorta(c.updated_at)}</p>

                <div className="flex items-center gap-2">
                  <button onClick={() => abrirDetalle(c)}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold py-2 rounded-lg transition">
                    Abonos y préstamos
                  </button>
                  <button onClick={() => abrirEditar(c)} className="text-xs text-blue-600 hover:text-blue-800 font-medium px-2">Editar</button>
                  <button onClick={() => setConfirmBaja(c)} className="text-xs text-red-500 hover:text-red-700 font-medium px-1">Baja</button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Modal alta/edición */}
      {modalAbierto && (
        <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full sm:max-w-lg max-h-[95svh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between rounded-t-2xl">
              <h3 className="text-lg font-bold text-gray-800">{editando ? 'Editar empleado' : 'Nuevo préstamo'}</h3>
              <button onClick={cerrarModal} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">✕</button>
            </div>
            {ticketAlta ? (
              <div className="px-6 py-6 space-y-4 text-center">
                <p className="text-4xl">✅</p>
                <p className="font-semibold text-gray-800">Préstamo de {fmt(ticketAlta.monto)} registrado a {ticketAlta.mayorista_nombre}</p>
                <p className="text-sm text-gray-500">Imprime el comprobante y pide al empleado que lo firme. Se puede reimprimir desde su historial (🖨️).</p>
                <div className="flex flex-col sm:flex-row gap-2 justify-center">
                  <button type="button" onClick={() => imprimir(ticketAlta)}
                    className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold text-sm">
                    🖨️ Imprimir comprobante para firma
                  </button>
                  {'share' in navigator && (
                    <button type="button" onClick={() => compartirTicketMayorista(ticketAlta)}
                      className="px-4 py-2.5 bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-800 rounded-xl font-semibold text-sm">
                      📲 RawBT
                    </button>
                  )}
                </div>
                <button type="button" onClick={cerrarModal} className="text-sm text-gray-500 hover:text-gray-700 underline">Cerrar</button>
              </div>
            ) : (<>
            <div className="px-6 py-5 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Empleado</label>
                <select value={form.id_usuario_empleado} onChange={e => elegirUsuario(e.target.value)} className={`${INPUT} bg-white`}>
                  <option value="">— No tiene usuario (escribir nombre) —</option>
                  {usuariosDisponibles.map(u => (
                    <option key={u.id_usuario} value={u.id_usuario}>{u.nombre.trim()} · {ROL_LABEL[u.rol] || u.rol}</option>
                  ))}
                </select>
                {!editando && <p className="text-xs text-gray-400 mt-1">Si el empleado ya tiene cuenta aquí, no sale en la lista: abre su cuenta y registra el préstamo nuevo ahí.</p>}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Nombre</label>
                <input value={form.nombre} onChange={e => setForm(p => ({ ...p, nombre: e.target.value }))} placeholder="Ej. Juan Pérez (chofer)" className={INPUT} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Teléfono</label>
                <input value={form.telefono} onChange={e => setForm(p => ({ ...p, telefono: e.target.value }))} placeholder="Opcional" className={INPUT} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Notas</label>
                <textarea rows={2} value={form.notas} onChange={e => setForm(p => ({ ...p, notas: e.target.value }))} placeholder="Acuerdo de pago, etc." className={`${INPUT} resize-none`} />
              </div>
              {!editando && (
                <div className="grid grid-cols-2 gap-3 bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <p className="col-span-2 text-xs font-semibold text-amber-700">Préstamo</p>
                  <div>
                    <label className="block text-xs text-gray-600 mb-1">Monto prestado</label>
                    <input type="number" step="0.01" min="0" inputMode="decimal" value={form.monto_inicial}
                      onChange={e => setForm(p => ({ ...p, monto_inicial: e.target.value }))} placeholder="0.00"
                      className={`${INPUT} border-amber-300 bg-white`} />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-600 mb-1">Fecha</label>
                    <input type="date" value={form.fecha} max={hoyISO()} onChange={e => setForm(p => ({ ...p, fecha: e.target.value }))}
                      className={`${INPUT} border-amber-300 bg-white`} />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs text-gray-600 mb-1">Observaciones (opcional)</label>
                    <input value={form.observaciones} onChange={e => setForm(p => ({ ...p, observaciones: e.target.value }))}
                      placeholder="Ej. para pagar la moto, a descontar $200 por semana" className={`${INPUT} border-amber-300 bg-white`} />
                  </div>
                  <div className="col-span-2">
                    <CampoFoto foto={form.foto} onFoto={foto => setForm(p => ({ ...p, foto }))} onError={setError}
                      label="Foto (opcional) — ej. el comprobante ya firmado; también se puede agregar después" />
                  </div>
                </div>
              )}
              {error && <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2">{error}</p>}
            </div>
            <div className="sticky bottom-0 bg-white border-t border-gray-100 px-6 py-4 flex gap-3">
              <button onClick={cerrarModal} className="flex-1 border border-gray-300 text-gray-700 py-2.5 rounded-xl font-medium text-sm hover:bg-gray-50 transition">Cancelar</button>
              <button onClick={handleGuardar} disabled={guardando}
                className="flex-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white py-2.5 rounded-xl font-semibold text-sm transition">
                {guardando ? 'Guardando...' : editando ? 'Guardar cambios' : 'Registrar préstamo'}
              </button>
            </div>
            </>)}
          </div>
        </div>
      )}

      {/* Confirmar baja */}
      {confirmBaja && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <p className="text-lg font-bold text-gray-800 mb-2">¿Dar de baja a {confirmBaja.nombre}?</p>
            <p className="text-gray-500 text-sm mb-6">
              {parseFloat(confirmBaja.saldo_actual) > 0
                ? `Todavía debe ${fmt(confirmBaja.saldo_actual)}: solo se puede dar de baja cuando termine de pagar.`
                : 'Dejará de aparecer en la lista. Su historial se conserva.'}
            </p>
            <div className="flex gap-3">
              <button onClick={() => setConfirmBaja(null)} className="flex-1 border border-gray-300 text-gray-700 py-2 rounded-xl font-medium text-sm hover:bg-gray-50">Cancelar</button>
              {parseFloat(confirmBaja.saldo_actual) <= 0 && (
                <button onClick={() => handleBaja(confirmBaja.id_prestamo_empleado)} className="flex-1 bg-red-600 hover:bg-red-700 text-white py-2 rounded-xl font-semibold text-sm">Sí, dar de baja</button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Panel de movimientos */}
      {detalle && (
        <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full sm:max-w-2xl max-h-[95svh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between rounded-t-2xl">
              <div>
                <h3 className="text-lg font-bold text-gray-800">{detalle.nombre}</h3>
                <p className="text-sm text-gray-500">Debe: <span className="font-semibold text-emerald-700">{fmt(detalle.saldo_actual)}</span></p>
              </div>
              <button onClick={cerrarDetalle} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">✕</button>
            </div>

            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50">
              <p className="text-sm font-semibold text-gray-700 mb-3">Registrar</p>
              <div className="grid grid-cols-2 gap-3 mb-3">
                <div className="col-span-2 flex gap-2">
                  <button type="button" onClick={() => setFormMov(f => ({ ...f, tipo: 'abono' }))}
                    className={`flex-1 py-2 rounded-lg text-sm font-medium border transition ${formMov.tipo === 'abono' ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}>
                    ↓ Abono (paga)
                  </button>
                  <button type="button" onClick={() => setFormMov(f => ({ ...f, tipo: 'prestamo' }))}
                    className={`flex-1 py-2 rounded-lg text-sm font-medium border transition ${formMov.tipo === 'prestamo' ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}>
                    ↑ Préstamo nuevo
                  </button>
                </div>
                <div>
                  <label className="block text-xs text-gray-600 mb-1">Monto</label>
                  <input type="number" step="0.01" min="0" inputMode="decimal" value={formMov.monto}
                    onChange={e => setFormMov(f => ({ ...f, monto: e.target.value }))} placeholder="0.00" className={INPUT} />
                </div>
                <div>
                  <label className="block text-xs text-gray-600 mb-1">Fecha</label>
                  <input type="date" value={formMov.fecha} max={hoyISO()} onChange={e => setFormMov(f => ({ ...f, fecha: e.target.value }))} className={INPUT} />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs text-gray-600 mb-1">Observaciones (opcional)</label>
                  <input type="text" value={formMov.observaciones} onChange={e => setFormMov(f => ({ ...f, observaciones: e.target.value }))}
                    placeholder={formMov.tipo === 'abono' ? 'Ej. descontado de su comisión, efectivo…' : 'Ej. motivo del préstamo'} className={INPUT} />
                </div>
                <div className="col-span-2">
                  <CampoFoto foto={formMov.foto} onFoto={foto => setFormMov(f => ({ ...f, foto }))} onError={setErrorMov}
                    label="Foto (opcional) — evidencia del movimiento" />
                </div>
              </div>
              {errorMov && <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2 mb-2">{errorMov}</p>}
              <button onClick={handleRegistrarMovimiento} disabled={guardandoMov}
                className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white py-2.5 rounded-xl font-semibold text-sm transition">
                {guardandoMov ? 'Guardando...' : formMov.tipo === 'abono' ? 'Registrar abono' : 'Registrar préstamo'}
              </button>
              {ultimoAbonoTicket && (
                <div className="mt-2 bg-green-50 border border-green-300 rounded-xl p-3 flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-sm text-green-800 font-medium">
                    {ultimoAbonoTicket.tipo === 'prestamo' ? '✅ Préstamo registrado — imprime el comprobante para que lo firme' : '✅ Abono registrado'}
                  </p>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => imprimir(ultimoAbonoTicket)}
                      className="text-xs px-3 py-1.5 bg-white border border-green-300 hover:bg-green-100 text-green-800 rounded-lg font-semibold">
                      🖨️ Ver comprobante
                    </button>
                    {'share' in navigator && (
                      <button type="button" onClick={() => compartirTicketMayorista(ultimoAbonoTicket)}
                        className="text-xs px-3 py-1.5 bg-white border border-green-300 hover:bg-green-100 text-green-800 rounded-lg font-semibold">
                        📲 RawBT
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-4">
              <p className="text-sm font-semibold text-gray-700 mb-3">Historial</p>
              {cargandoMovs ? (
                <p className="text-center text-gray-400 py-8 text-sm">Cargando...</p>
              ) : movimientos.length === 0 ? (
                <p className="text-center text-gray-400 py-8 text-sm">Sin movimientos todavía</p>
              ) : (
                <div className="divide-y divide-gray-100">
                  {movimientos.map(mv => (
                    <div key={mv.id_movimiento} className="py-2.5 flex items-center gap-3">
                      <span className={`shrink-0 px-2 py-1 rounded-lg text-xs font-bold ${mv.tipo === 'abono' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                        {mv.tipo === 'abono' ? '↓ Abono' : '↑ Préstamo'}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-gray-800">{fmt(mv.monto)}</p>
                        <p className="text-xs text-gray-400 truncate">
                          {fechaCorta(mv.fecha)} · {mv.registrado_por?.nombre}
                          {mv.observaciones ? ` · ${mv.observaciones}` : ''}
                        </p>
                      </div>
                      <p className="text-xs text-gray-500 shrink-0">Saldo: {fmt(mv.saldo_nuevo)}</p>
                      <button type="button" onClick={() => imprimir(datosTicket(mv, detalle.nombre))} title="Reimprimir comprobante"
                        className="shrink-0 text-gray-400 hover:text-gray-700 text-sm px-1">🖨️</button>
                      {mv.tiene_foto ? (
                        <button type="button" onClick={() => abrirFoto(mv)} title="Ver foto"
                          className="shrink-0 text-lg px-1 hover:scale-110 transition">📷</button>
                      ) : (
                        <label title="Agregar foto" className="shrink-0 text-xs text-gray-400 hover:text-gray-700 cursor-pointer px-1 whitespace-nowrap">
                          {subiendoFotoId === mv.id_movimiento ? '…' : '+📷'}
                          <input type="file" accept="image/*" className="hidden" disabled={subiendoFotoId !== null}
                            onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; subirFotoMovimiento(mv, file) }} />
                        </label>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Visor de foto de evidencia */}
      {verFoto && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[60] p-4" onClick={() => setVerFoto(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[95svh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="sticky top-0 bg-white border-b border-gray-100 px-5 py-3 flex items-center justify-between rounded-t-2xl">
              <div>
                <p className="font-bold text-gray-800">{verFoto.mv.tipo === 'abono' ? '↓ Abono' : '↑ Préstamo'} de {fmt(verFoto.mv.monto)}</p>
                <p className="text-xs text-gray-500">{fechaCorta(verFoto.mv.fecha)} · {verFoto.mv.registrado_por?.nombre}{verFoto.mv.observaciones ? ` · ${verFoto.mv.observaciones}` : ''}</p>
              </div>
              <button onClick={() => setVerFoto(null)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">✕</button>
            </div>
            <div className="p-4">
              {verFoto.cargando ? <p className="text-center text-gray-400 py-12">Cargando foto…</p>
                : verFoto.error ? <p className="text-center text-red-600 py-12">{verFoto.error}</p>
                : <img src={verFoto.foto} alt="Evidencia" className="w-full rounded-lg" />}
              {!verFoto.cargando && (
                <label className="mt-3 inline-block text-xs text-emerald-700 hover:text-emerald-900 font-medium cursor-pointer">
                  {subiendoFotoId === verFoto.mv.id_movimiento ? 'Subiendo…' : 'Cambiar foto'}
                  <input type="file" accept="image/*" className="hidden" disabled={subiendoFotoId !== null}
                    onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; subirFotoMovimiento(verFoto.mv, file) }} />
                </label>
              )}
            </div>
          </div>
        </div>
      )}
    </Layout>
  )
}
