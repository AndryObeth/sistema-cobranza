import { useState, useEffect } from 'react'
import Layout from '../../components/Layout.jsx'
import api from '../../api.js'
import { incluyeTexto } from '../../utils/texto.js'

const ROLES = [
  { value: 'administrador',  label: 'Administrador' },
  { value: 'supervisor_cobranza', label: 'Supervisor' },
  { value: 'secretaria',     label: 'Secretaria' },
  { value: 'vendedor',       label: 'Vendedor' },
  { value: 'cobrador',       label: 'Cobrador' },
  { value: 'jefe_camioneta', label: 'Jefe de camioneta' },
]

const rolColor = {
  administrador:  'bg-purple-100 text-purple-700',
  supervisor_cobranza: 'bg-indigo-100 text-indigo-700',
  secretaria:     'bg-blue-100 text-blue-700',
  vendedor:       'bg-green-100 text-green-700',
  cobrador:       'bg-orange-100 text-orange-700',
  jefe_camioneta: 'bg-teal-100 text-teal-700',
}

const rolLabel = {
  administrador:  'Administrador',
  supervisor_cobranza: 'Supervisor',
  secretaria:     'Secretaria',
  vendedor:       'Vendedor',
  cobrador:       'Cobrador',
  jefe_camioneta: 'Jefe de camioneta',
}

const formVacio = {
  nombre: '', usuario: '', contrasena: '', rol: 'vendedor', rutas_asignadas: [], activo: true
}

export default function Usuarios() {
  const [usuarios, setUsuarios] = useState([])
  const [busqueda, setBusqueda] = useState('')
  const [cargando, setCargando] = useState(true)
  const [modalAbierto, setModalAbierto] = useState(false)
  const [modoEdicion, setModoEdicion] = useState(false)
  const [usuarioEditando, setUsuarioEditando] = useState(null)
  const [form, setForm] = useState(formVacio)
  const [nuevaContrasena, setNuevaContrasena] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [rutasDisponibles, setRutasDisponibles] = useState([])
  const [verInactivos, setVerInactivos] = useState(false)
  const [verPass, setVerPass] = useState(false)
  // Contraseña recién puesta: se muestra UNA vez para copiarla/enviarla.
  // Después no se puede volver a ver (se guarda encriptada).
  const [credenciales, setCredenciales] = useState(null)

  useEffect(() => { cargarUsuarios(); cargarRutasDisponibles() }, [])

  const cargarUsuarios = async () => {
    try {
      const res = await api.get('/usuarios')
      setUsuarios(res.data)
    } catch {
      console.error('Error al cargar usuarios')
    } finally {
      setCargando(false)
    }
  }

  const cargarRutasDisponibles = async () => {
    try {
      const res = await api.get('/clientes/valores-distintos')
      setRutasDisponibles(res.data.rutas.map(r => r.valor).sort((a, b) => a.localeCompare(b, 'es')))
    } catch {
      console.error('Error al cargar rutas')
    }
  }

  const toggleRutaForm = (ruta) => {
    setForm(prev => ({
      ...prev,
      rutas_asignadas: prev.rutas_asignadas.includes(ruta)
        ? prev.rutas_asignadas.filter(r => r !== ruta)
        : [...prev.rutas_asignadas, ruta]
    }))
  }

  const abrirNuevo = () => {
    setModoEdicion(false)
    setUsuarioEditando(null)
    setForm(formVacio)
    setNuevaContrasena('')
    setError('')
    setModalAbierto(true)
  }

  const abrirEdicion = (u) => {
    setModoEdicion(true)
    setUsuarioEditando(u)
    setForm({
      nombre:          u.nombre,
      usuario:         u.usuario,
      contrasena:      '',
      rol:             u.rol,
      rutas_asignadas: u.rutas_asignadas || [],
      activo:          u.activo,
    })
    setNuevaContrasena('')
    setError('')
    setModalAbierto(true)
  }

  const cerrarModal = () => {
    setModalAbierto(false)
    setVerPass(false)
    setError('')
    setForm(formVacio)
    setNuevaContrasena('')
    setModoEdicion(false)
    setUsuarioEditando(null)
  }

  const handleGuardar = async (e) => {
    e.preventDefault()
    setGuardando(true)
    setError('')
    try {
      if (modoEdicion) {
        await api.put(`/usuarios/${usuarioEditando.id_usuario}`, {
          nombre:          form.nombre,
          usuario:         form.usuario,
          rol:             form.rol,
          rutas_asignadas: form.rutas_asignadas,
          activo:          form.activo,
        })
        if (nuevaContrasena.trim() !== '') {
          await api.put(`/usuarios/${usuarioEditando.id_usuario}/password`, {
            nueva_contrasena: nuevaContrasena
          })
        }
      } else {
        await api.post('/usuarios', {
          nombre:          form.nombre,
          usuario:         form.usuario,
          contrasena:      form.contrasena,
          rol:             form.rol,
          rutas_asignadas: form.rutas_asignadas,
        })
      }
      const passPuesta = modoEdicion ? nuevaContrasena.trim() : form.contrasena
      if (passPuesta) setCredenciales({ nombre: form.nombre, usuario: form.usuario, contrasena: passPuesta, nueva: !modoEdicion })
      cerrarModal()
      cargarUsuarios()
    } catch (err) {
      setError(err.response?.data?.error || 'Error al guardar usuario')
    } finally {
      setGuardando(false)
    }
  }

  const eliminar = async () => {
    const u = usuarioEditando
    if (!confirm(`¿Eliminar a ${u.nombre} (${u.usuario})? No se puede deshacer.`)) return
    setGuardando(true); setError('')
    try {
      await api.delete(`/usuarios/${u.id_usuario}`, { timeout: 15000 })
      cerrarModal()
      cargarUsuarios()
    } catch (err) {
      const d = err.response?.data
      if (d?.puede_desactivar && u.activo) {
        if (confirm(`${d.error}\n\n¿Desactivarlo ahora?`)) {
          try {
            await api.put(`/usuarios/${u.id_usuario}`, { activo: false })
            cerrarModal(); cargarUsuarios()
            return
          } catch (e2) { setError(e2.response?.data?.error || 'No se pudo desactivar') }
        } else setError(d.error)
      } else setError(d?.error || 'No se pudo eliminar (revisa tu conexión)')
    } finally { setGuardando(false) }
  }

  const textoCredenciales = c => `Novedades Cancún - acceso al sistema\nUsuario: ${c.usuario}\nContraseña: ${c.contrasena}\n${window.location.origin}`
  const copiarCredenciales = async () => {
    try { await navigator.clipboard.writeText(textoCredenciales(credenciales)); alert('Copiado') }
    catch { alert('No se pudo copiar; anótala a mano') }
  }

  const inactivos = usuarios.filter(u => !u.activo).length
  const usuariosFiltrados = usuarios.filter(u => verInactivos || u.activo).filter(u =>
    incluyeTexto(u.nombre, busqueda) ||
    incluyeTexto(u.usuario, busqueda) ||
    incluyeTexto(u.rol, busqueda)
  )

  return (
    <Layout>
      {/* Encabezado */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Usuarios</h2>
          <p className="text-gray-500 text-sm mt-1">{usuarios.length} usuarios registrados</p>
        </div>
        <button
          onClick={abrirNuevo}
          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition"
        >
          + Nuevo usuario
        </button>
      </div>

      {credenciales && (
        <div className="mb-4 bg-green-50 border border-green-300 rounded-2xl p-4 text-sm text-green-900">
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">🔑 {credenciales.nueva ? 'Usuario creado' : 'Contraseña cambiada'}: {credenciales.nombre}</p>
            <button onClick={() => setCredenciales(null)} className="text-green-700 hover:text-green-900">✕</button>
          </div>
          <p className="mt-1">Usuario: <span className="font-mono font-bold">{credenciales.usuario}</span> · Contraseña: <span className="font-mono font-bold">{credenciales.contrasena}</span></p>
          <p className="text-xs text-green-700 mt-1">Cópiala o envíala ahora: por seguridad se guarda encriptada y después ya no se puede volver a ver (solo cambiarla).</p>
          <div className="flex gap-2 mt-3">
            <button onClick={copiarCredenciales} className="px-3 py-1.5 bg-white border border-green-400 rounded-lg text-xs font-medium hover:bg-green-100">📋 Copiar</button>
            <a href={`https://wa.me/?text=${encodeURIComponent(textoCredenciales(credenciales))}`} target="_blank" rel="noopener noreferrer"
              className="px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-medium hover:bg-green-700">📲 Enviar por WhatsApp</a>
          </div>
        </div>
      )}

      {/* Buscador */}
      <div className="mb-4 space-y-2">
        <input
          type="text"
          placeholder="Buscar por nombre, usuario o rol..."
          value={busqueda}
          onChange={e => setBusqueda(e.target.value)}
          className="w-full border border-gray-300 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        {inactivos > 0 && (
          <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer w-fit">
            <input type="checkbox" checked={verInactivos} onChange={e => setVerInactivos(e.target.checked)} />
            Mostrar inactivos ({inactivos})
          </label>
        )}
      </div>

      {cargando ? (
        <div className="bg-white rounded-2xl shadow p-12 text-center text-gray-500">Cargando...</div>
      ) : usuariosFiltrados.length === 0 ? (
        <div className="bg-white rounded-2xl shadow p-12 text-center text-gray-400">No hay usuarios registrados</div>
      ) : (
        <>
          {/* Cards — móvil */}
          <div className="sm:hidden space-y-3">
            {usuariosFiltrados.map(u => (
              <div key={u.id_usuario} className={`bg-white rounded-2xl shadow p-4 ${!u.activo ? 'opacity-60' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium text-gray-800 truncate">{u.nombre}</p>
                    <p className="text-xs text-gray-400 font-mono truncate">{u.usuario}</p>
                  </div>
                  <button
                    onClick={() => abrirEdicion(u)}
                    className="shrink-0 text-blue-600 hover:text-blue-800 text-xs font-semibold px-2 py-1"
                  >
                    Editar
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-3">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${rolColor[u.rol] || 'bg-gray-100 text-gray-700'}`}>
                    {rolLabel[u.rol] || u.rol}
                  </span>
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${u.activo ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-600'}`}>
                    {u.activo ? 'Activo' : 'Inactivo'}
                  </span>
                </div>
                <div className="flex items-center justify-between mt-2 text-xs text-gray-400">
                  <span>{u.rutas_asignadas?.length ? `Ruta${u.rutas_asignadas.length > 1 ? 's' : ''} ${u.rutas_asignadas.join(', ')}` : 'Sin rutas'}</span>
                  <span>{new Date(u.fecha_creacion).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Tabla — desktop */}
          <div className="hidden sm:block bg-white rounded-2xl shadow overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="text-left px-6 py-3 text-gray-600 font-medium">Nombre</th>
                    <th className="text-left px-6 py-3 text-gray-600 font-medium">Usuario</th>
                    <th className="text-left px-6 py-3 text-gray-600 font-medium">Rol</th>
                    <th className="text-left px-6 py-3 text-gray-600 font-medium">Rutas asignadas</th>
                    <th className="text-left px-6 py-3 text-gray-600 font-medium">Estado</th>
                    <th className="text-left px-6 py-3 text-gray-600 font-medium">Fecha registro</th>
                    <th className="px-6 py-3"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {usuariosFiltrados.map(u => (
                    <tr key={u.id_usuario} className={`hover:bg-gray-50 transition ${!u.activo ? 'opacity-60' : ''}`}>
                      <td className="px-6 py-4 font-medium text-gray-800">{u.nombre}</td>
                      <td className="px-6 py-4 font-mono text-gray-500">{u.usuario}</td>
                      <td className="px-6 py-4">
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${rolColor[u.rol] || 'bg-gray-100 text-gray-700'}`}>
                          {rolLabel[u.rol] || u.rol}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-gray-600">{u.rutas_asignadas?.length ? u.rutas_asignadas.join(', ') : '—'}</td>
                      <td className="px-6 py-4">
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${u.activo ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-600'}`}>
                          {u.activo ? 'Activo' : 'Inactivo'}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-gray-500">
                        {new Date(u.fecha_creacion).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}
                      </td>
                      <td className="px-6 py-4">
                        <button
                          onClick={() => abrirEdicion(u)}
                          className="text-blue-600 hover:text-blue-800 text-xs font-medium transition"
                        >
                          Editar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Modal */}
      {modalAbierto && (
        <div className="fixed inset-0 bg-black bg-opacity-40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-lg font-bold text-gray-800">
                {modoEdicion ? 'Editar usuario' : 'Nuevo usuario'}
              </h3>
              <button onClick={cerrarModal} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
            </div>

            <form onSubmit={handleGuardar} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Nombre completo *</label>
                <input
                  type="text" required
                  value={form.nombre}
                  onChange={e => setForm({ ...form, nombre: e.target.value })}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Usuario (login) *</label>
                <input
                  type="text" required
                  value={form.usuario}
                  onChange={e => setForm({ ...form, usuario: e.target.value })}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {!modoEdicion && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Contraseña *</label>
                  <div className="relative">
                    <input
                      type={verPass ? 'text' : 'password'} required
                      value={form.contrasena}
                      onChange={e => setForm({ ...form, contrasena: e.target.value })}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 pr-10 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button type="button" onClick={() => setVerPass(v => !v)} title={verPass ? 'Ocultar' : 'Ver'}
                      className="absolute inset-y-0 right-0 px-3 text-gray-500 hover:text-gray-700">{verPass ? '🙈' : '👁'}</button>
                  </div>
                </div>
              )}

              {modoEdicion && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Nueva contraseña <span className="text-gray-400 font-normal">(dejar vacío para no cambiar)</span>
                  </label>
                  <div className="relative">
                    <input
                      type={verPass ? 'text' : 'password'}
                      value={nuevaContrasena}
                      onChange={e => setNuevaContrasena(e.target.value)}
                      placeholder="••••••••"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 pr-10 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button type="button" onClick={() => setVerPass(v => !v)} title={verPass ? 'Ocultar' : 'Ver'}
                      className="absolute inset-y-0 right-0 px-3 text-gray-500 hover:text-gray-700">{verPass ? '🙈' : '👁'}</button>
                  </div>
                  <p className="text-xs text-gray-400 mt-1">La contraseña actual no se puede ver (se guarda encriptada). Si el usuario la olvidó, ponle una nueva aquí.</p>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Rol *</label>
                <select
                  required
                  value={form.rol}
                  onChange={e => setForm({ ...form, rol: e.target.value })}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                >
                  {ROLES.map(r => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Rutas asignadas <span className="text-gray-400 font-normal">(puede tener más de una)</span>
                </label>
                {rutasDisponibles.length === 0 ? (
                  <p className="text-xs text-gray-400">No hay rutas registradas todavía en Clientes</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {rutasDisponibles.map(r => (
                      <label key={r} className={`px-3 py-1.5 rounded-lg text-sm border cursor-pointer transition ${
                        form.rutas_asignadas.includes(r)
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-gray-600 border-gray-300 hover:border-blue-400'
                      }`}>
                        <input type="checkbox" className="hidden"
                          checked={form.rutas_asignadas.includes(r)}
                          onChange={() => toggleRutaForm(r)} />
                        {r}
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {modoEdicion && (
                <div className="flex items-center gap-3">
                  <label className="text-sm font-medium text-gray-700">Estado</label>
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, activo: !form.activo })}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition ${
                      form.activo
                        ? 'bg-green-100 text-green-700 hover:bg-green-200'
                        : 'bg-red-100 text-red-600 hover:bg-red-200'
                    }`}
                  >
                    {form.activo ? 'Activo — clic para desactivar' : 'Inactivo — clic para activar'}
                  </button>
                </div>
              )}

              {error && <p className="text-red-500 text-sm">{error}</p>}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={cerrarModal}
                  className="flex-1 border border-gray-300 text-gray-700 py-2 rounded-lg text-sm hover:bg-gray-50 transition"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={guardando}
                  className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-2 rounded-lg text-sm font-medium transition disabled:opacity-50"
                >
                  {guardando ? 'Guardando...' : modoEdicion ? 'Guardar cambios' : 'Guardar usuario'}
                </button>
              </div>
              {modoEdicion && (
                <button type="button" onClick={eliminar} disabled={guardando}
                  className="w-full text-xs text-red-600 hover:text-red-800 font-medium pt-1 disabled:opacity-50">
                  🗑️ Eliminar usuario
                </button>
              )}
            </form>
          </div>
        </div>
      )}
    </Layout>
  )
}
