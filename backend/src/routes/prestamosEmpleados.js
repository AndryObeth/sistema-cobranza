const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const { PrismaClient } = require('@prisma/client')
const prisma = new PrismaClient()

// Préstamos a empleados — mismo esquema que Crédito Mayoristas (cuenta
// corriente por empleado). "prestamo" sube el saldo, "abono" lo baja.
// Sin interés; los abonos se registran a mano. Solo administrador.

const soloAdmin = (req, res, next) => {
  if (req.usuario.rol !== 'administrador') {
    return res.status(403).json({ error: 'Solo el administrador puede acceder a Préstamos a Empleados' })
  }
  next()
}

const INCLUDE = {
  empleado:       { select: { id_usuario: true, nombre: true, rol: true, activo: true } },
  registrado_por: { select: { nombre: true } },
}

// Fecha capturada (YYYY-MM-DD, hora México). Si es hoy se usa la hora real,
// para que el historial quede en el orden en que se registró.
const hoyMX = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const fechaMovimiento = fecha =>
  fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha !== hoyMX() ? new Date(fecha + 'T12:00:00-06:00') : new Date()

// Foto de evidencia: data URI de imagen, máx ~3 MB (el frontend la comprime antes)
const fotoValida = foto => typeof foto === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(foto) && foto.length < 4_000_000

// Un usuario del sistema solo puede tener UNA cuenta de préstamo activa
// (los préstamos nuevos se suman a la misma cuenta).
async function validarUsuario(id_usuario_empleado, excluirId) {
  if (!id_usuario_empleado) return { usuario: null }
  const usuario = await prisma.usuario.findUnique({ where: { id_usuario: id_usuario_empleado }, select: { id_usuario: true, nombre: true } })
  if (!usuario) return { error: 'El usuario seleccionado no existe' }
  const otra = await prisma.prestamoEmpleado.findFirst({
    where: { id_usuario_empleado, activo: true, ...(excluirId && { NOT: { id_prestamo_empleado: excluirId } }) },
    select: { id_prestamo_empleado: true },
  })
  if (otra) return { error: `${usuario.nombre} ya tiene una cuenta de préstamos; registra el préstamo nuevo en esa misma cuenta` }
  return { usuario }
}

// GET /api/prestamos-empleados — cuentas activas con su saldo
router.get('/', auth, soloAdmin, async (req, res) => {
  try {
    const cuentas = await prisma.prestamoEmpleado.findMany({
      where: { activo: true },
      orderBy: { nombre: 'asc' },
      include: INCLUDE,
    })
    res.json(cuentas)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener préstamos', detalle: error.message })
  }
})

// POST /api/prestamos-empleados — alta del empleado con su primer préstamo (opcional)
router.post('/', auth, soloAdmin, async (req, res) => {
  try {
    const { nombre, telefono, notas, monto_inicial, fecha, observaciones, foto } = req.body
    if (foto && !fotoValida(foto)) return res.status(400).json({ error: 'Foto inválida o demasiado grande' })
    const id_usuario_empleado = req.body.id_usuario_empleado ? parseInt(req.body.id_usuario_empleado) : null

    const v = await validarUsuario(id_usuario_empleado)
    if (v.error) return res.status(400).json({ error: v.error })
    const nombreFinal = nombre?.trim() || v.usuario?.nombre?.trim()
    if (!nombreFinal) return res.status(400).json({ error: 'Elige un usuario o escribe el nombre del empleado' })

    const monto = parseFloat(monto_inicial) || 0
    if (monto < 0) return res.status(400).json({ error: 'El monto no puede ser negativo' })

    const cuenta = await prisma.$transaction(async (tx) => {
      const creada = await tx.prestamoEmpleado.create({
        data: {
          nombre: nombreFinal,
          telefono: telefono?.trim() || null,
          notas: notas?.trim() || null,
          saldo_actual: monto,
          id_usuario_empleado,
          id_usuario_registro: req.usuario.id,
        },
      })
      if (monto > 0) {
        await tx.movimientoPrestamoEmpleado.create({
          data: {
            id_prestamo_empleado: creada.id_prestamo_empleado,
            tipo: 'prestamo',
            monto,
            saldo_anterior: 0,
            saldo_nuevo: monto,
            fecha: fechaMovimiento(fecha),
            observaciones: observaciones?.trim() || null,
            foto: foto || null,
            id_usuario: req.usuario.id,
          },
        })
      }
      // Incluye el movimiento inicial: la pantalla lo usa para imprimir el
      // comprobante del préstamo con la firma del solicitante
      return tx.prestamoEmpleado.findUnique({
        where: { id_prestamo_empleado: creada.id_prestamo_empleado },
        include: { ...INCLUDE, movimientos: { omit: { foto: true }, include: { registrado_por: { select: { nombre: true } } } } },
      })
    })
    if (cuenta.movimientos[0]) cuenta.movimientos[0].tiene_foto = !!foto
    res.status(201).json(cuenta)
  } catch (error) {
    res.status(500).json({ error: 'Error al registrar el préstamo', detalle: error.message })
  }
})

// PUT /api/prestamos-empleados/:id — editar datos (el saldo solo cambia con movimientos)
router.put('/:id', auth, soloAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const { nombre, telefono, notas } = req.body
    const data = {}
    if (req.body.id_usuario_empleado !== undefined) {
      const id_usuario_empleado = req.body.id_usuario_empleado ? parseInt(req.body.id_usuario_empleado) : null
      const v = await validarUsuario(id_usuario_empleado, id)
      if (v.error) return res.status(400).json({ error: v.error })
      data.id_usuario_empleado = id_usuario_empleado
    }
    if (nombre !== undefined) {
      if (!nombre.trim()) return res.status(400).json({ error: 'El nombre es obligatorio' })
      data.nombre = nombre.trim()
    }
    if (telefono !== undefined) data.telefono = telefono?.trim() || null
    if (notas !== undefined) data.notas = notas?.trim() || null

    const actualizado = await prisma.prestamoEmpleado.update({ where: { id_prestamo_empleado: id }, data, include: INCLUDE })
    res.json(actualizado)
  } catch (error) {
    res.status(500).json({ error: 'Error al editar', detalle: error.message })
  }
})

// DELETE /api/prestamos-empleados/:id — dar de baja (solo si ya no debe nada;
// el historial se conserva)
router.delete('/:id', auth, soloAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const c = await prisma.prestamoEmpleado.findUnique({ where: { id_prestamo_empleado: id }, select: { saldo_actual: true } })
    if (!c) return res.status(404).json({ error: 'No encontrado' })
    if (parseFloat(c.saldo_actual) > 0) {
      return res.status(400).json({ error: `Todavía debe $${parseFloat(c.saldo_actual).toFixed(2)}; solo se puede dar de baja con saldo en $0` })
    }
    await prisma.prestamoEmpleado.update({ where: { id_prestamo_empleado: id }, data: { activo: false } })
    res.json({ mensaje: 'Dado de baja' })
  } catch (error) {
    res.status(500).json({ error: 'Error al dar de baja', detalle: error.message })
  }
})

// GET /api/prestamos-empleados/:id/movimientos — historial, más reciente primero
router.get('/:id/movimientos', auth, soloAdmin, async (req, res) => {
  try {
    // Sin la foto (pesada): solo `tiene_foto`; se pide aparte con GET .../foto
    const id_prestamo_empleado = parseInt(req.params.id)
    const [movimientos, conFoto] = await Promise.all([
      prisma.movimientoPrestamoEmpleado.findMany({
        where: { id_prestamo_empleado },
        orderBy: [{ fecha: 'desc' }, { id_movimiento: 'desc' }],
        omit: { foto: true },
        include: { registrado_por: { select: { nombre: true } } },
      }),
      prisma.movimientoPrestamoEmpleado.findMany({ where: { id_prestamo_empleado, foto: { not: null } }, select: { id_movimiento: true } }),
    ])
    const ids = new Set(conFoto.map(m => m.id_movimiento))
    res.json(movimientos.map(m => ({ ...m, tiene_foto: ids.has(m.id_movimiento) })))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener movimientos', detalle: error.message })
  }
})

// POST /api/prestamos-empleados/:id/movimientos — préstamo nuevo o abono
router.post('/:id/movimientos', auth, soloAdmin, async (req, res) => {
  try {
    const id_prestamo_empleado = parseInt(req.params.id)
    const { tipo, monto, fecha, observaciones, foto } = req.body
    if (foto && !fotoValida(foto)) return res.status(400).json({ error: 'Foto inválida o demasiado grande' })
    if (!['prestamo', 'abono'].includes(tipo)) return res.status(400).json({ error: 'tipo debe ser "prestamo" o "abono"' })
    const montoNum = parseFloat(monto)
    if (!montoNum || montoNum <= 0) return res.status(400).json({ error: 'El monto debe ser mayor a 0' })

    const movimiento = await prisma.$transaction(async (tx) => {
      const cuenta = await tx.prestamoEmpleado.findUnique({ where: { id_prestamo_empleado } })
      if (!cuenta || !cuenta.activo) throw new Error('NOT_FOUND')
      const saldoAnterior = parseFloat(cuenta.saldo_actual)
      if (tipo === 'abono' && montoNum > saldoAnterior + 0.001) throw new Error('EXCEDE:' + saldoAnterior.toFixed(2))
      const saldoNuevo = parseFloat((tipo === 'prestamo' ? saldoAnterior + montoNum : saldoAnterior - montoNum).toFixed(2))

      const mov = await tx.movimientoPrestamoEmpleado.create({
        data: {
          id_prestamo_empleado, tipo, monto: montoNum,
          saldo_anterior: saldoAnterior, saldo_nuevo: saldoNuevo,
          fecha: fechaMovimiento(fecha),
          observaciones: observaciones?.trim() || null,
          foto: foto || null,
          id_usuario: req.usuario.id,
        },
        omit: { foto: true },
        include: { registrado_por: { select: { nombre: true } } },
      })
      await tx.prestamoEmpleado.update({ where: { id_prestamo_empleado }, data: { saldo_actual: saldoNuevo } })
      return { ...mov, tiene_foto: !!foto }
    })
    res.status(201).json(movimiento)
  } catch (error) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ error: 'Cuenta de préstamo no encontrada' })
    if (error.message.startsWith('EXCEDE:')) return res.status(400).json({ error: `El abono no puede ser mayor a lo que debe ($${error.message.slice(7)})` })
    res.status(500).json({ error: 'Error al registrar el movimiento', detalle: error.message })
  }
})

// GET /api/prestamos-empleados/movimientos/:idMov/foto
router.get('/movimientos/:idMov/foto', auth, soloAdmin, async (req, res) => {
  try {
    const m = await prisma.movimientoPrestamoEmpleado.findUnique({ where: { id_movimiento: parseInt(req.params.idMov) }, select: { foto: true } })
    if (!m?.foto) return res.status(404).json({ error: 'Este movimiento no tiene foto' })
    res.json({ foto: m.foto })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener la foto', detalle: error.message })
  }
})

// PUT /api/prestamos-empleados/movimientos/:idMov/foto — agregar o cambiar la
// foto de un movimiento ya registrado (p. ej. el comprobante ya firmado)
router.put('/movimientos/:idMov/foto', auth, soloAdmin, async (req, res) => {
  try {
    if (!fotoValida(req.body.foto)) return res.status(400).json({ error: 'Foto inválida o demasiado grande' })
    await prisma.movimientoPrestamoEmpleado.update({ where: { id_movimiento: parseInt(req.params.idMov) }, data: { foto: req.body.foto } })
    res.json({ ok: true })
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ error: 'Movimiento no encontrado' })
    res.status(500).json({ error: 'Error al guardar la foto', detalle: error.message })
  }
})

module.exports = router
