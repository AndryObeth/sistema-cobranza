const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const { PrismaClient } = require('@prisma/client')
const prisma = new PrismaClient()

// Recibos de depósito (Cortes → Depósitos). Sustituyen el talonario físico:
// "He recibido de ___ Importe $___ En concepto de ___". Folio = id_recibo.
// Solo administrador. No se borran, se cancelan (la numeración queda completa).

const soloAdmin = (req, res, next) => {
  if (req.usuario.rol !== 'administrador') {
    return res.status(403).json({ error: 'Solo el administrador puede hacer recibos de depósito' })
  }
  next()
}

const INCLUDE = { registrado_por: { select: { nombre: true } } }

// Fecha capturada (YYYY-MM-DD, hora México). Si es hoy se usa la hora real.
const hoyMX = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })
const fechaRecibo = fecha =>
  fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha !== hoyMX() ? new Date(fecha + 'T12:00:00-06:00') : new Date()

// GET /api/depositos?q=&desde=YYYY-MM-DD&hasta=YYYY-MM-DD — más reciente primero
router.get('/', auth, soloAdmin, async (req, res) => {
  try {
    const { q, desde, hasta } = req.query
    const where = {}
    if (desde || hasta) {
      where.fecha = {
        ...(desde && { gte: new Date(desde + 'T00:00:00-06:00') }),
        ...(hasta && { lte: new Date(hasta + 'T23:59:59.999-06:00') }),
      }
    }
    const texto = q?.trim()
    if (texto) {
      const folio = /^\d+$/.test(texto) ? parseInt(texto) : null
      where.OR = [
        ...(folio ? [{ id_recibo: folio }] : []),
        { recibido_de: { contains: texto, mode: 'insensitive' } },
        { ruta: { equals: texto, mode: 'insensitive' } },
        { concepto: { contains: texto, mode: 'insensitive' } },
      ]
    }
    const recibos = await prisma.reciboDeposito.findMany({
      where,
      orderBy: { id_recibo: 'desc' },
      take: 200,
      include: INCLUDE,
    })
    res.json(recibos)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener recibos', detalle: error.message })
  }
})

// POST /api/depositos — { recibido_de, ruta, concepto, fecha, efectivo, transferencias: [{ monto, referencia }] }
// Con efectivo/transferencias el importe es su suma; sin ellos se acepta `importe` (compatibilidad).
router.post('/', auth, soloAdmin, async (req, res) => {
  try {
    const { recibido_de, concepto, fecha, ruta } = req.body
    const conDesglose = req.body.efectivo !== undefined || Array.isArray(req.body.transferencias)
    let importe = parseFloat(req.body.importe)
    let monto_efectivo = null, transferencias = null
    if (conDesglose) {
      monto_efectivo = Math.round((parseFloat(req.body.efectivo) || 0) * 100) / 100
      if (monto_efectivo < 0) return res.status(400).json({ error: 'El efectivo no puede ser negativo' })
      transferencias = []
      for (const t of req.body.transferencias || []) {
        const monto = Math.round((parseFloat(t?.monto) || 0) * 100) / 100
        const referencia = String(t?.referencia || '').trim().slice(0, 120)
        if (!monto && !referencia) continue
        if (monto <= 0) return res.status(400).json({ error: 'Cada transferencia debe tener un monto mayor a 0' })
        transferencias.push({ monto, referencia })
      }
      importe = Math.round((monto_efectivo + transferencias.reduce((s, t) => s + t.monto, 0)) * 100) / 100
    }
    if (!recibido_de?.trim()) return res.status(400).json({ error: 'Escribe de quién se recibe' })
    if (!importe || importe <= 0) return res.status(400).json({ error: 'El importe debe ser mayor a 0' })
    if (!concepto?.trim()) return res.status(400).json({ error: 'Escribe el concepto' })

    const recibo = await prisma.reciboDeposito.create({
      data: {
        recibido_de: recibido_de.trim(),
        ruta: ruta?.trim() || null,
        importe,
        monto_efectivo,
        transferencias: transferencias ?? undefined,
        concepto: concepto.trim(),
        fecha: fechaRecibo(fecha),
        id_usuario_registro: req.usuario.id,
      },
      include: INCLUDE,
    })
    res.status(201).json(recibo)
  } catch (error) {
    res.status(500).json({ error: 'Error al guardar el recibo', detalle: error.message })
  }
})

// PUT /api/depositos/:id/cancelar — { motivo }
router.put('/:id/cancelar', auth, soloAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id)
    const motivo = req.body.motivo?.trim()
    if (!motivo) return res.status(400).json({ error: 'Escribe el motivo de la cancelación' })
    const r = await prisma.reciboDeposito.findUnique({ where: { id_recibo: id }, select: { cancelado: true } })
    if (!r) return res.status(404).json({ error: 'Recibo no encontrado' })
    if (r.cancelado) return res.status(400).json({ error: 'El recibo ya estaba cancelado' })
    const actualizado = await prisma.reciboDeposito.update({
      where: { id_recibo: id },
      data: { cancelado: true, motivo_cancelacion: motivo, fecha_cancelacion: new Date() },
      include: INCLUDE,
    })
    res.json(actualizado)
  } catch (error) {
    res.status(500).json({ error: 'Error al cancelar el recibo', detalle: error.message })
  }
})

module.exports = router
