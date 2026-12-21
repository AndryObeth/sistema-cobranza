const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const bcrypt = require('bcryptjs')
const { PrismaClient } = require('@prisma/client')
const prisma = new PrismaClient()

const SELECT_USUARIO = {
  id_usuario: true,
  nombre: true,
  usuario: true,
  rol: true,
  rutas_asignadas: true,
  activo: true,
  fecha_creacion: true
}

// Crear/editar/borrar usuarios y cambiar contraseñas: solo administrador.
// (Antes no se verificaba: cualquier usuario con sesión podía hacerlo
// llamando a la API directo, aunque la pantalla solo la viera el admin.)
const soloAdmin = (req, res) => {
  if (req.usuario.rol === 'administrador') return false
  res.status(403).json({ error: 'Solo el administrador puede administrar usuarios' })
  return true
}

// Todo lo que puede colgar de un usuario. Si tiene cualquiera de estos, no se
// borra (se perdería quién vendió/cobró/aprobó): se desactiva.
const RELACIONES = {
  ventas_como_vendedor: 'ventas como vendedor', ventas_como_cobrador: 'ventas como cobrador',
  ventas_como_jefe_camioneta: 'ventas como jefe de camioneta', clientes_registrados: 'clientes registrados',
  pagos_registrados: 'pagos', seguimientos: 'visitas/seguimientos', comisiones_vendedor: 'comisiones de vendedor',
  comisiones_cobrador: 'comisiones de cobrador', cortes_cobrador: 'cortes de cobrador', cortes_vendedor: 'cortes de vendedor',
  utilidades_contado: 'utilidades de contado', cuentas_visitadas: 'primeras visitas', cuentas_aprobadas: 'cuentas aprobadas',
  auditorias_como_cobrador: 'arqueos (como cobrador)', auditorias_como_supervisor: 'arqueos (como supervisor)',
  auditorias_resueltas: 'arqueos resueltos', lista_negra_registros: 'registros en Lista Negra',
  mayoristas_registrados: 'mayoristas', movimientos_mayoristas_registrados: 'movimientos de mayoristas',
  prestamos_como_empleado: 'préstamos a su nombre', prestamos_registrados: 'préstamos registrados',
  movimientos_prestamos_registrados: 'movimientos de préstamos',
  recibos_deposito_registrados: 'recibos de depósito',
  abonos_nr_como_cobrador: 'abonos no reportados',
  abonos_nr_registrados: 'abonos no reportados registrados',
  abonos_nr_resueltos: 'abonos no reportados resueltos',
  devoluciones_reportadas: 'devoluciones reportadas', devoluciones_como_jefe: 'devoluciones (jefe de grupo)',
  devoluciones_como_promotor: 'devoluciones (promotor)', devoluciones_cerradas: 'devoluciones cerradas',
}

// GET /api/usuarios — listar todos (activos e inactivos); ?rol=vendedor para filtrar
router.get('/', auth, async (req, res) => {
  try {
    const where = {}
    if (req.query.rol) where.rol = req.query.rol
    const usuarios = await prisma.usuario.findMany({
      where,
      orderBy: { nombre: 'asc' },
      select: SELECT_USUARIO
    })
    res.json(usuarios)
  } catch {
    res.status(500).json({ error: 'Error al obtener usuarios' })
  }
})

// POST /api/usuarios — crear nuevo usuario
router.post('/', auth, async (req, res) => {
  try {
    if (soloAdmin(req, res)) return
    const { nombre, usuario, contrasena, rol, rutas_asignadas } = req.body

    const existe = await prisma.usuario.findUnique({ where: { usuario } })
    if (existe) {
      return res.status(400).json({ error: 'El nombre de usuario ya existe' })
    }

    const hash = await bcrypt.hash(contrasena, 10)

    const nuevo = await prisma.usuario.create({
      data: { nombre, usuario, contrasena: hash, rol, rutas_asignadas: rutas_asignadas || [] },
      select: SELECT_USUARIO
    })
    res.status(201).json(nuevo)
  } catch (error) {
    res.status(500).json({ error: 'Error al crear usuario', detalle: error.message })
  }
})

// GET /api/usuarios/mi-orden?dia=lunes — orden de ruta guardado del cobrador autenticado para ese día
// (dia='general' cuando el cobrador no usa enrutado por día)
router.get('/mi-orden', auth, async (req, res) => {
  try {
    const dia = req.query.dia || 'general'
    const u = await prisma.usuario.findUnique({
      where: { id_usuario: req.usuario.id },
      select: { orden_ruta: true }
    })
    const guardado = u?.orden_ruta
    let orden = []
    if (Array.isArray(guardado)) {
      // Formato antiguo (un solo orden global, previo al enrutado por día)
      if (dia === 'general') orden = guardado
    } else if (guardado && typeof guardado === 'object') {
      orden = guardado[dia] ?? []
    }
    res.json({ orden })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener orden de ruta', detalle: error.message })
  }
})

// PUT /api/usuarios/mi-orden — guardar orden de ruta del cobrador autenticado para un día
router.put('/mi-orden', auth, async (req, res) => {
  try {
    const { orden, dia } = req.body
    if (!Array.isArray(orden)) return res.status(400).json({ error: 'orden debe ser un array' })
    const clave = dia || 'general'
    const u = await prisma.usuario.findUnique({
      where: { id_usuario: req.usuario.id },
      select: { orden_ruta: true }
    })
    const actual = (u?.orden_ruta && !Array.isArray(u.orden_ruta)) ? u.orden_ruta : {}
    await prisma.usuario.update({
      where: { id_usuario: req.usuario.id },
      data: { orden_ruta: { ...actual, [clave]: orden } }
    })
    res.json({ ok: true })
  } catch (error) {
    res.status(500).json({ error: 'Error al guardar orden de ruta', detalle: error.message })
  }
})

// PUT /api/usuarios/mi-ubicacion — el usuario autenticado reporta su posición GPS actual
// (mientras tiene la app abierta y con señal; no es rastreo en segundo plano)
router.put('/mi-ubicacion', auth, async (req, res) => {
  try {
    const { lat, lng } = req.body
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      return res.status(400).json({ error: 'lat y lng son requeridos' })
    }
    await prisma.usuario.update({
      where: { id_usuario: req.usuario.id },
      data: { ultima_lat: lat, ultima_lng: lng, ultima_ubicacion_fecha: new Date() }
    })
    res.json({ ok: true })
  } catch (error) {
    res.status(500).json({ error: 'Error al guardar ubicación', detalle: error.message })
  }
})

// GET /api/usuarios/ubicaciones — última posición conocida de cobradores/supervisor, solo administrador
router.get('/ubicaciones', auth, async (req, res) => {
  if (req.usuario.rol !== 'administrador') {
    return res.status(403).json({ error: 'No autorizado' })
  }
  try {
    const usuarios = await prisma.usuario.findMany({
      where: {
        activo: true,
        rol: { in: ['cobrador', 'supervisor_cobranza'] },
        ultima_lat: { not: null },
        ultima_lng: { not: null },
      },
      select: {
        id_usuario: true, nombre: true, rol: true, rutas_asignadas: true,
        ultima_lat: true, ultima_lng: true, ultima_ubicacion_fecha: true,
      },
      orderBy: { nombre: 'asc' }
    })
    res.json(usuarios)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener ubicaciones', detalle: error.message })
  }
})

// PUT /api/usuarios/:id — editar datos del usuario
router.put('/:id', auth, async (req, res) => {
  try {
    if (soloAdmin(req, res)) return
    const id = parseInt(req.params.id)
    const { nombre, usuario, rol, rutas_asignadas, activo } = req.body

    // Verificar que el nombre de usuario no esté tomado por otro
    if (usuario) {
      const existe = await prisma.usuario.findFirst({
        where: { usuario, NOT: { id_usuario: id } }
      })
      if (existe) {
        return res.status(400).json({ error: 'El nombre de usuario ya está en uso' })
      }
    }

    const actualizado = await prisma.usuario.update({
      where: { id_usuario: id },
      data: {
        ...(nombre        !== undefined && { nombre }),
        ...(usuario       !== undefined && { usuario }),
        ...(rol             !== undefined && { rol }),
        ...(rutas_asignadas !== undefined && { rutas_asignadas }),
        ...(activo          !== undefined && { activo }),
      },
      select: SELECT_USUARIO
    })
    res.json(actualizado)
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar usuario', detalle: error.message })
  }
})

// PUT /api/usuarios/:id/password — cambiar contraseña
router.put('/:id/password', auth, async (req, res) => {
  try {
    if (soloAdmin(req, res)) return
    const id = parseInt(req.params.id)
    const { nueva_contrasena } = req.body

    if (!nueva_contrasena || nueva_contrasena.trim() === '') {
      return res.status(400).json({ error: 'La nueva contraseña no puede estar vacía' })
    }

    const hash = await bcrypt.hash(nueva_contrasena, 10)
    await prisma.usuario.update({
      where: { id_usuario: id },
      data: { contrasena: hash }
    })
    res.json({ mensaje: 'Contraseña actualizada correctamente' })
  } catch (error) {
    res.status(500).json({ error: 'Error al cambiar contraseña', detalle: error.message })
  }
})

// DELETE /api/usuarios/:id — borra un usuario SOLO si no tiene historial
// (ej. uno creado por error o de prueba). Con historial se rechaza y hay que
// desactivarlo: borrarlo dejaría ventas/pagos/cortes sin saber de quién son.
router.delete('/:id', auth, async (req, res) => {
  try {
    if (soloAdmin(req, res)) return
    const id = parseInt(req.params.id)
    if (id === req.usuario.id) return res.status(400).json({ error: 'No puedes eliminar tu propio usuario' })

    const u = await prisma.usuario.findUnique({
      where: { id_usuario: id },
      select: { nombre: true, _count: { select: Object.fromEntries(Object.keys(RELACIONES).map(k => [k, true])) } },
    })
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' })

    const tiene = Object.entries(u._count).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${RELACIONES[k]}`)
    if (tiene.length) {
      return res.status(400).json({
        error: `${u.nombre} no se puede eliminar porque tiene historial (${tiene.join(', ')}). Desactívalo para que ya no pueda entrar.`,
        puede_desactivar: true,
      })
    }

    await prisma.usuario.delete({ where: { id_usuario: id } })
    res.json({ mensaje: `Usuario ${u.nombre} eliminado` })
  } catch (error) {
    if (error.code === 'P2003') return res.status(400).json({ error: 'Este usuario tiene registros ligados; desactívalo en lugar de eliminarlo', puede_desactivar: true })
    res.status(500).json({ error: 'Error al eliminar usuario', detalle: error.message })
  }
})

module.exports = router
