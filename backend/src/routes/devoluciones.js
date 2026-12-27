const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const { PrismaClient } = require('@prisma/client')
const prisma = new PrismaClient()

// Control de devoluciones (sustituye el formato físico). Flujo:
//  1. Cobrador / supervisor / admin la reporta desde Cobranza → la cuenta se
//     cancela ("Producto devuelto") y deja de salir en cobranza; los abonos se
//     quedan como están. La tarjeta física queda a cargo del jefe de grupo.
//  2. El jefe de grupo va con el promotor a recoger la mercancía.
//  3. El admin marca "mercancía recibida" (fecha de salida) → recibida.
//     Si no procede (el cliente se queda con el producto), el admin la
//     regresa y la cuenta vuelve a su estado anterior.

const PUEDEN_REPORTAR = ['cobrador', 'supervisor_cobranza', 'administrador']
const ESTADOS_CARTERA = ['activa', 'atraso', 'moroso']
const ESTADOS_MERCANCIA = ['completa', 'incompleta', 'danada']

const soloAdmin = (req, res, next) => {
  if (req.usuario.rol !== 'administrador') {
    return res.status(403).json({ error: 'Solo el administrador puede administrar devoluciones' })
  }
  next()
}

const INCLUDE = {
  jefe_grupo: { select: { id_usuario: true, nombre: true } },
  promotor:   { select: { id_usuario: true, nombre: true } },
  reporta:    { select: { id_usuario: true, nombre: true, rol: true } },
  cerro:      { select: { id_usuario: true, nombre: true } },
}

const hoyMX = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const hoyTexto = () => new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })
const agregarNota = (obs, nota) => (obs ? `${obs} | ${nota}` : nota)

// POST /api/devoluciones — reportar { id_cuenta, motivo, comentario, idempotency_key }
router.post('/', auth, async (req, res) => {
  try {
    if (!PUEDEN_REPORTAR.includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para reportar devoluciones' })
    }
    const { motivo, comentario, idempotency_key } = req.body
    const id_cuenta = parseInt(req.body.id_cuenta)
    if (!id_cuenta) return res.status(400).json({ error: 'Falta la cuenta' })
    if (!motivo || !String(motivo).trim()) return res.status(400).json({ error: 'Indica el motivo de la devolución' })

    if (idempotency_key) {
      const existente = await prisma.devolucion.findUnique({ where: { idempotency_key }, include: INCLUDE })
      if (existente) return res.status(200).json(existente)
    }

    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta },
      include: {
        cliente: { select: { id_cliente: true, nombre: true, direccion: true, colonia: true, municipio: true, ruta: true } },
        venta:   { select: { id_venta: true, id_vendedor: true, id_jefe_camioneta: true, estatus_venta: true, detalles: { select: { producto: true, cantidad: true } } } },
      },
    })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })

    // Cobrador y supervisor solo en sus rutas (mismo criterio que su cartera)
    if (['cobrador', 'supervisor_cobranza'].includes(req.usuario.rol) &&
        !(req.usuario.rutas_asignadas || []).includes(cuenta.cliente?.ruta)) {
      return res.status(403).json({ error: 'La cuenta no es de tus rutas' })
    }
    if (!ESTADOS_CARTERA.includes(cuenta.estado_cuenta)) {
      return res.status(400).json({ error: `La cuenta ya está ${cuenta.estado_cuenta}` })
    }
    const yaPendiente = await prisma.devolucion.findFirst({ where: { id_cuenta, estado: 'pendiente' } })
    if (yaPendiente) return res.status(400).json({ error: 'Esta cuenta ya tiene una devolución pendiente' })

    const numCuenta = cuenta.numero_cuenta || cuenta.folio_cuenta
    const direccion = [cuenta.cliente?.direccion, cuenta.cliente?.colonia, cuenta.cliente?.municipio]
      .map(x => (x || '').trim()).filter(Boolean).join(', ')
    const producto = (cuenta.venta?.detalles || [])
      .map(d => `${d.cantidad > 1 ? `${d.cantidad} ` : ''}${d.producto}`).join(', ') || '—'
    const motivoTxt = String(motivo).trim()
    const comentarioTxt = comentario ? String(comentario).trim() : ''
    const motivoCompleto = `Producto devuelto — ${motivoTxt}${comentarioTxt ? ` (${comentarioTxt})` : ''}`
    const nota = `En devolución desde el ${hoyTexto()}, reportada por ${req.usuario.nombre}: ${motivoTxt}. Saldo al reportar: $${parseFloat(cuenta.saldo_actual).toFixed(2)}`

    const devolucion = await prisma.$transaction(async (tx) => {
      const d = await tx.devolucion.create({
        data: {
          id_cuenta, id_cliente: cuenta.id_cliente,
          numero_cuenta: numCuenta, nombre_cliente: cuenta.cliente?.nombre || '',
          direccion: direccion || null, producto, ruta: cuenta.cliente?.ruta || null,
          saldo_al_reportar: cuenta.saldo_actual,
          motivo: motivoTxt, comentario: comentarioTxt || null,
          id_reporta: req.usuario.id,
          id_jefe_grupo: cuenta.venta?.id_jefe_camioneta ?? null,
          id_promotor: cuenta.venta?.id_vendedor ?? null,
          estado_cuenta_anterior: cuenta.estado_cuenta,
          estatus_venta_anterior: cuenta.venta?.estatus_venta || 'activa',
          idempotency_key: idempotency_key || null,
        },
        include: INCLUDE,
      })
      await tx.cuenta.update({
        where: { id_cuenta },
        data: { estado_cuenta: 'cancelada', observaciones: agregarNota(cuenta.observaciones, nota) },
      })
      await tx.venta.update({
        where: { id_venta: cuenta.id_venta },
        data: { estatus_venta: 'cancelada', motivo_cancelacion: motivoCompleto },
      })
      return d
    })

    res.status(201).json(devolucion)
  } catch (error) {
    if (error.code === 'P2002' && req.body.idempotency_key) {
      const existente = await prisma.devolucion.findUnique({ where: { idempotency_key: req.body.idempotency_key }, include: INCLUDE })
      if (existente) return res.status(200).json(existente)
    }
    res.status(500).json({ error: 'Error al reportar la devolución', detalle: error.message })
  }
})

// GET /api/devoluciones?estado=pendiente|recibida|no_procede|todas&q=&id_jefe=
router.get('/', auth, soloAdmin, async (req, res) => {
  try {
    const { estado, q, id_jefe } = req.query
    const where = {}
    if (estado && estado !== 'todas') where.estado = estado
    if (id_jefe === 'sin') where.id_jefe_grupo = null
    else if (id_jefe) where.id_jefe_grupo = parseInt(id_jefe)
    if (q && q.trim()) {
      const t = q.trim()
      where.OR = [
        { numero_cuenta: { startsWith: t, mode: 'insensitive' } },
        { nombre_cliente: { contains: t, mode: 'insensitive' } },
        { producto: { contains: t, mode: 'insensitive' } },
      ]
    }
    const lista = await prisma.devolucion.findMany({
      where, include: INCLUDE,
      orderBy: [{ fecha_ingreso: 'desc' }],
      take: 500,
    })
    res.json(lista)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener devoluciones', detalle: error.message })
  }
})

// GET /api/devoluciones/conteo — pendientes (badge del menú)
router.get('/conteo', auth, soloAdmin, async (req, res) => {
  try {
    res.json({ pendientes: await prisma.devolucion.count({ where: { estado: 'pendiente' } }) })
  } catch (error) {
    res.status(500).json({ error: 'Error al contar devoluciones' })
  }
})

// PUT /api/devoluciones/:id — cambiar jefe de grupo / promotor (solo pendientes)
router.put('/:id', auth, soloAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const dev = await prisma.devolucion.findUnique({ where: { id_devolucion: id } })
    if (!dev) return res.status(404).json({ error: 'Devolución no encontrada' })
    if (dev.estado !== 'pendiente') return res.status(400).json({ error: 'La devolución ya está cerrada' })
    const data = {}
    if (req.body.id_jefe_grupo !== undefined) data.id_jefe_grupo = req.body.id_jefe_grupo ? parseInt(req.body.id_jefe_grupo) : null
    if (req.body.id_promotor !== undefined) data.id_promotor = req.body.id_promotor ? parseInt(req.body.id_promotor) : null
    const actualizada = await prisma.devolucion.update({ where: { id_devolucion: id }, data, include: INCLUDE })
    res.json(actualizada)
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar la devolución', detalle: error.message })
  }
})

// PUT /api/devoluciones/:id/recibir — regresó la mercancía
// { fecha_salida: 'YYYY-MM-DD', estado_mercancia: completa|incompleta|danada, notas }
router.put('/:id/recibir', auth, soloAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const { fecha_salida, estado_mercancia, notas } = req.body
    if (!ESTADOS_MERCANCIA.includes(estado_mercancia)) {
      return res.status(400).json({ error: 'Indica cómo llegó la mercancía' })
    }
    if (['incompleta', 'danada'].includes(estado_mercancia) && !(notas && notas.trim())) {
      return res.status(400).json({ error: 'Anota qué falta o qué daño tiene' })
    }
    const dev = await prisma.devolucion.findUnique({ where: { id_devolucion: id } })
    if (!dev) return res.status(404).json({ error: 'Devolución no encontrada' })
    if (dev.estado !== 'pendiente') return res.status(400).json({ error: 'La devolución ya está cerrada' })

    let fecha = new Date()
    if (fecha_salida && /^\d{4}-\d{2}-\d{2}$/.test(fecha_salida) && fecha_salida !== hoyMX()) {
      fecha = new Date(fecha_salida + 'T12:00:00-06:00')
    }
    const ingresoMX = new Date(dev.fecha_ingreso).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
    if (fecha_salida && fecha_salida < ingresoMX) {
      return res.status(400).json({ error: 'La fecha de ingreso a bodega no puede ser antes del reporte' })
    }
    if (fecha > new Date()) return res.status(400).json({ error: 'La fecha de ingreso a bodega no puede ser futura' })

    const actualizada = await prisma.devolucion.update({
      where: { id_devolucion: id },
      data: {
        estado: 'recibida', fecha_salida: fecha, estado_mercancia,
        notas_cierre: notas?.trim() || null, id_cerro: req.usuario.id,
      },
      include: INCLUDE,
    })
    res.json(actualizada)
  } catch (error) {
    res.status(500).json({ error: 'Error al registrar la mercancía', detalle: error.message })
  }
})

// PUT /api/devoluciones/:id/no-procede — el cliente se queda con el producto:
// la cuenta y la venta vuelven a su estado anterior. { notas } obligatorio.
router.put('/:id/no-procede', auth, soloAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const notas = (req.body.notas || '').trim()
    if (!notas) return res.status(400).json({ error: 'Anota por qué no procede' })
    const dev = await prisma.devolucion.findUnique({
      where: { id_devolucion: id },
      include: { cuenta: { select: { id_cuenta: true, id_venta: true, estado_cuenta: true, observaciones: true } } },
    })
    if (!dev) return res.status(404).json({ error: 'Devolución no encontrada' })
    if (dev.estado !== 'pendiente') return res.status(400).json({ error: 'La devolución ya está cerrada' })
    if (dev.cuenta.estado_cuenta !== 'cancelada') {
      return res.status(400).json({ error: `La cuenta ya no está cancelada (está ${dev.cuenta.estado_cuenta}); revísala antes` })
    }

    const nota = `Devolución no procedió (${hoyTexto()}, ${req.usuario.nombre}): ${notas}. Cuenta reactivada`
    const actualizada = await prisma.$transaction(async (tx) => {
      await tx.cuenta.update({
        where: { id_cuenta: dev.id_cuenta },
        data: { estado_cuenta: dev.estado_cuenta_anterior, observaciones: agregarNota(dev.cuenta.observaciones, nota) },
      })
      await tx.venta.update({
        where: { id_venta: dev.cuenta.id_venta },
        data: { estatus_venta: dev.estatus_venta_anterior, motivo_cancelacion: null },
      })
      return tx.devolucion.update({
        where: { id_devolucion: id },
        data: { estado: 'no_procede', fecha_salida: new Date(), notas_cierre: notas, id_cerro: req.usuario.id },
        include: INCLUDE,
      })
    })
    res.json(actualizada)
  } catch (error) {
    res.status(500).json({ error: 'Error al regresar la devolución', detalle: error.message })
  }
})

module.exports = router
