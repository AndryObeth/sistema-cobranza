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

// El jefe de grupo consulta (solo lectura) las devoluciones donde es jefe de grupo o promotor
const adminOJefe = (req, res, next) => {
  if (!['administrador', 'jefe_camioneta'].includes(req.usuario.rol)) {
    return res.status(403).json({ error: 'No tienes acceso a devoluciones' })
  }
  next()
}
const filtroJefe = (u) => u.rol === 'jefe_camioneta'
  ? { OR: [{ id_jefe_grupo: u.id }, { id_promotor: u.id }] }
  : {}

const INCLUDE = {
  jefe_grupo: { select: { id_usuario: true, nombre: true } },
  promotor:   { select: { id_usuario: true, nombre: true } },
  reporta:    { select: { id_usuario: true, nombre: true, rol: true } },
  cerro:      { select: { id_usuario: true, nombre: true } },
}

const hoyMX = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const hoyTexto = () => new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })
const agregarNota = (obs, nota) => (obs ? `${obs} | ${nota}` : nota)
const folio = id => `DEV-${String(id).padStart(4, '0')}`
const fmtMonto = n => '$' + parseFloat(n || 0).toFixed(2)

// Manda a MP (Lista Negra) al cliente de una devolución: devuelve el producto
// pero quedó debiendo / es mala paga. Mismos datos que "Cancelar cuenta → MP".
async function crearMP(tx, dev, id_usuario, notaExtra) {
  const cliente = await tx.cliente.findUnique({
    where: { id_cliente: dev.id_cliente },
    select: { nombre: true, alias: true, telefono: true, municipio: true, colonia: true },
  })
  const ultimo = await tx.pago.findFirst({
    where: { id_cuenta: dev.id_cuenta, tipo_pago: { notIn: ['descuento', 'abono_no_reportado', 'ajuste_faltante'] } },
    orderBy: { fecha_pago: 'desc' }, select: { monto_pago: true, fecha_pago: true },
  })
  const abonoStr = ultimo
    ? `${fmtMonto(ultimo.monto_pago)} el ${new Date(ultimo.fecha_pago).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}`
    : 'sin abonos'
  return tx.listaNegra.create({
    data: {
      nombre: cliente?.nombre || dev.nombre_cliente, alias: cliente?.alias, telefono: cliente?.telefono,
      municipio: cliente?.municipio, colonia: cliente?.colonia,
      motivo: `Mala paga — devolución (${dev.motivo})`,
      observaciones: `Cuenta ${dev.numero_cuenta}, devolución ${folio(dev.id_devolucion)} (${dev.producto}). Saldo pendiente: ${fmtMonto(dev.saldo_al_reportar)}. Último abono: ${abonoStr}${notaExtra ? `. ${notaExtra}` : ''}`,
      id_cliente: dev.id_cliente, numero_cuenta: dev.numero_cuenta,
      saldo_pendiente: dev.saldo_al_reportar,
      ultimo_abono_monto: ultimo?.monto_pago ?? null, ultimo_abono_fecha: ultimo?.fecha_pago ?? null,
      id_usuario_registro: id_usuario,
    },
  })
}

// Clientes (de la lista) que ya están en MP activo
async function idsEnMP(idsCliente) {
  if (!idsCliente.length) return new Set()
  const mp = await prisma.listaNegra.findMany({ where: { activo: true, id_cliente: { in: idsCliente } }, select: { id_cliente: true } })
  return new Set(mp.map(m => m.id_cliente))
}

// POST /api/devoluciones — reportar { id_cuenta, motivo, comentario, idempotency_key }
router.post('/', auth, async (req, res) => {
  try {
    if (!PUEDEN_REPORTAR.includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para reportar devoluciones' })
    }
    const { motivo, comentario, idempotency_key } = req.body
    const esAdmin = req.usuario.rol === 'administrador'
    const enviarMP = esAdmin && !!req.body.enviar_mp   // mandar a MP: solo admin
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
    // El admin puede registrar la devolución de una cuenta que ya se había
    // cancelado a mano (antes de este módulo): no se vuelve a cancelar.
    const yaCancelada = esAdmin && cuenta.estado_cuenta === 'cancelada'
    if (!ESTADOS_CARTERA.includes(cuenta.estado_cuenta) && !yaCancelada) {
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
      if (!yaCancelada) {
        await tx.venta.update({
          where: { id_venta: cuenta.id_venta },
          data: { estatus_venta: 'cancelada', motivo_cancelacion: motivoCompleto },
        })
      }
      if (enviarMP) await crearMP(tx, d, req.usuario.id)
      return d
    })

    res.status(201).json({ ...devolucion, en_mp: enviarMP })
  } catch (error) {
    if (error.code === 'P2002' && req.body.idempotency_key) {
      const existente = await prisma.devolucion.findUnique({ where: { idempotency_key: req.body.idempotency_key }, include: INCLUDE })
      if (existente) return res.status(200).json(existente)
    }
    res.status(500).json({ error: 'Error al reportar la devolución', detalle: error.message })
  }
})

// GET /api/devoluciones?estado=pendiente|recibida|no_procede|todas&q=&id_jefe=
router.get('/', auth, adminOJefe, async (req, res) => {
  try {
    const { estado, q, id_jefe } = req.query
    const where = filtroJefe(req.usuario)
    if (estado && estado !== 'todas') where.estado = estado
    if (id_jefe === 'sin') where.id_jefe_grupo = null
    else if (id_jefe) where.id_jefe_grupo = parseInt(id_jefe)
    if (q && q.trim()) {
      const t = q.trim()
      where.AND = [{ OR: [
        { numero_cuenta: { startsWith: t, mode: 'insensitive' } },
        { nombre_cliente: { contains: t, mode: 'insensitive' } },
        { producto: { contains: t, mode: 'insensitive' } },
      ] }]
    }
    const lista = await prisma.devolucion.findMany({
      where, include: INCLUDE,
      orderBy: [{ fecha_ingreso: 'desc' }],
      take: 500,
    })
    const enMP = await idsEnMP([...new Set(lista.map(d => d.id_cliente))])
    res.json(lista.map(d => ({ ...d, en_mp: enMP.has(d.id_cliente) })))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener devoluciones', detalle: error.message })
  }
})

// GET /api/devoluciones/buscar-cuenta?q=120-E — para registrar desde esta
// pantalla (incluye cuentas ya canceladas). Número exacto o sin letra.
router.get('/buscar-cuenta', auth, soloAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim()
    if (!q) return res.json([])
    const cuentas = await prisma.cuenta.findMany({
      where: { OR: [
        { numero_cuenta: { equals: q, mode: 'insensitive' } },
        { numero_cuenta: { startsWith: q + '-', mode: 'insensitive' } },
        { cliente: { nombre: { contains: q, mode: 'insensitive' } } },
      ] },
      select: {
        id_cuenta: true, numero_cuenta: true, estado_cuenta: true, saldo_actual: true, id_cliente: true,
        cliente: { select: { nombre: true, ruta: true } },
        venta: { select: { detalles: { select: { producto: true, cantidad: true } } } },
        devoluciones: { where: { estado: 'pendiente' }, select: { id_devolucion: true } },
      },
      orderBy: { id_cuenta: 'desc' }, take: 15,
    })
    const enMP = await idsEnMP([...new Set(cuentas.map(c => c.id_cliente))])
    res.json(cuentas.map(c => ({
      id_cuenta: c.id_cuenta, numero_cuenta: c.numero_cuenta, estado_cuenta: c.estado_cuenta,
      saldo_actual: c.saldo_actual, nombre: c.cliente?.nombre, ruta: c.cliente?.ruta,
      producto: (c.venta?.detalles || []).map(d => `${d.cantidad > 1 ? `${d.cantidad} ` : ''}${d.producto}`).join(', '),
      devolucion_pendiente: c.devoluciones.length > 0,
      en_mp: enMP.has(c.id_cliente),
    })))
  } catch (error) {
    res.status(500).json({ error: 'Error al buscar la cuenta', detalle: error.message })
  }
})

// POST /api/devoluciones/:id/mp — mandar a MP al cliente de una devolución
router.post('/:id/mp', auth, soloAdmin, async (req, res) => {
  try {
    const dev = await prisma.devolucion.findUnique({ where: { id_devolucion: parseInt(req.params.id) } })
    if (!dev) return res.status(404).json({ error: 'Devolución no encontrada' })
    if ((await idsEnMP([dev.id_cliente])).size) return res.status(400).json({ error: 'El cliente ya está en MP' })
    const notas = (req.body.notas || '').trim()
    await prisma.$transaction(tx => crearMP(tx, dev, req.usuario.id, notas))
    const act = await prisma.devolucion.findUnique({ where: { id_devolucion: dev.id_devolucion }, include: INCLUDE })
    res.json({ ...act, en_mp: true })
  } catch (error) {
    res.status(500).json({ error: 'Error al mandar a MP', detalle: error.message })
  }
})

// GET /api/devoluciones/conteo — pendientes (badge del menú)
router.get('/conteo', auth, adminOJefe, async (req, res) => {
  try {
    res.json({ pendientes: await prisma.devolucion.count({ where: { estado: 'pendiente', ...filtroJefe(req.usuario) } }) })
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

    // Si la cuenta ya estaba cancelada antes de la devolución, se queda cancelada
    const reactiva = dev.estado_cuenta_anterior !== 'cancelada'
    const nota = `Devolución no procedió (${hoyTexto()}, ${req.usuario.nombre}): ${notas}.${reactiva ? ' Cuenta reactivada' : ''}`
    const actualizada = await prisma.$transaction(async (tx) => {
      await tx.cuenta.update({
        where: { id_cuenta: dev.id_cuenta },
        data: { estado_cuenta: dev.estado_cuenta_anterior, observaciones: agregarNota(dev.cuenta.observaciones, nota) },
      })
      if (reactiva) {
        await tx.venta.update({
          where: { id_venta: dev.cuenta.id_venta },
          data: { estatus_venta: dev.estatus_venta_anterior, motivo_cancelacion: null },
        })
      }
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
