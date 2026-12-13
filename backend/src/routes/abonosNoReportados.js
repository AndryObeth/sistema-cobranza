const express = require('express')
const router = express.Router()
const { PrismaClient } = require('@prisma/client')
const auth = require('../middlewares/auth')
const { calcularSemanasAtraso, calcularEstadoPorAtraso } = require('../utils/atraso')
const prisma = new PrismaClient()
const { aplicarFaltanteNR, OPC_TX } = require('../utils/faltantes')

// Abonos no reportados (Supervisión → 💸 No reportados).
// Abonos que el cliente SÍ pagó —anotados en la tarjeta del cobrador o del
// cliente— pero que el cobrador nunca registró en el sistema ni entregó.
// Al capturarlo:
//  - se baja el saldo del cliente con un Pago tipo `abono_no_reportado`
//    (a nombre del cobrador, con la fecha de la tarjeta, SIN comisión y fuera
//    de cortes / cobrado del día);
//  - suma al faltante del cobrador (por aclarar → confirmado | aclarado, admin).
// Si un arqueo de esa cuenta ya había detectado la diferencia, esa parte se
// guarda en `monto_en_arqueo` para no contarla dos veces.

const puedeAuditar = rol => ['administrador', 'supervisor_cobranza'].includes(rol)
const esAdmin = rol => rol === 'administrador'
const ESTADOS_CARTERA = ['activa', 'atraso', 'moroso']
const fotoValida = f => typeof f === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(f) && f.length < 4_000_000
const fmt = n => `$${parseFloat(n).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`

const INCLUDE = {
  cuenta:   { select: { id_cuenta: true, numero_cuenta: true, folio_cuenta: true, saldo_actual: true, estado_cuenta: true } },
  cliente:  { select: { nombre: true, colonia: true, municipio: true, ruta: true } },
  cobrador: { select: { id_usuario: true, nombre: true } },
  registro: { select: { nombre: true } },
  resolvio: { select: { nombre: true } },
  pago:     { select: { id_pago: true, saldo_anterior: true, saldo_nuevo: true } },
}
const conFlag = r => {
  if (!r) return r
  const { foto, ...resto } = r
  return { ...resto, tiene_foto: !!foto }
}

// Cobrador responsable por defecto: el del último cobro (si es cobrador
// activo); si no, el que tiene la ruta del cliente; si no, el de la venta.
async function cobradorDeCuenta(cuenta) {
  const ultimo = await prisma.pago.findFirst({
    where: { id_cuenta: cuenta.id_cuenta, tipo_pago: { notIn: ['descuento', 'enganche_inicial', 'ajuste_faltante'] }, id_auditoria: null },
    orderBy: { fecha_pago: 'desc' },
    select: { cobrador: { select: { id_usuario: true, rol: true, activo: true } } },
  })
  if (ultimo?.cobrador?.rol === 'cobrador' && ultimo.cobrador.activo) return ultimo.cobrador.id_usuario
  if (cuenta.cliente?.ruta) {
    const c = await prisma.usuario.findFirst({
      where: { rol: 'cobrador', activo: true, rutas_asignadas: { has: cuenta.cliente.ruta } },
      select: { id_usuario: true },
    })
    if (c) return c.id_usuario
  }
  return cuenta.venta?.id_cobrador || null
}

// GET /api/abonos-no-reportados?id_cobrador= — el supervisor ve los que capturó; el admin todos
router.get('/', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const where = {}
    if (!esAdmin(req.usuario.rol)) {
      where.id_registro = req.usuario.id
      // Los de una supervisión ya cerrada solo los sigue viendo el admin
      const cerrados = await prisma.auditoriaCuenta.findMany({
        where: { supervision_cerrada: true, id_lote: { not: null } }, distinct: ['id_lote'], select: { id_lote: true },
      })
      if (cerrados.length) where.OR = [{ id_lote: null }, { id_lote: { notIn: cerrados.map(c => c.id_lote) } }]
    }
    if (req.query.id_cobrador) where.id_cobrador = parseInt(req.query.id_cobrador)
    const lista = await prisma.abonoNoReportado.findMany({
      where, include: INCLUDE, orderBy: { created_at: 'desc' }, take: 500,
    })
    res.json(lista.map(conFlag))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener abonos no reportados', detalle: error.message })
  }
})

// GET /api/abonos-no-reportados/cuenta/:id — datos para capturar: saldo y cobrador sugerido
router.get('/cuenta/:id', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta: parseInt(req.params.id) },
      select: { id_cuenta: true, saldo_actual: true, estado_cuenta: true, cliente: { select: { ruta: true } }, venta: { select: { id_cobrador: true } } },
    })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    res.json({ saldo_actual: cuenta.saldo_actual, estado_cuenta: cuenta.estado_cuenta, id_cobrador_sugerido: await cobradorDeCuenta(cuenta) })
  } catch (error) {
    res.status(500).json({ error: 'Error al consultar la cuenta', detalle: error.message })
  }
})

// POST /api/abonos-no-reportados — { id_cuenta, id_cobrador?, monto, fecha_abono, comentario, foto, idempotency_key }
router.post('/', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const { comentario, foto, idempotency_key } = req.body
    const id_cuenta = parseInt(req.body.id_cuenta)
    const monto = parseFloat(req.body.monto)
    const fechaStr = /^\d{4}-\d{2}-\d{2}$/.test(req.body.fecha_abono || '') ? req.body.fecha_abono : null

    // Reintento del mismo guardado: devolver el que ya se creó
    if (idempotency_key) {
      const ya = await prisma.pago.findUnique({ where: { idempotency_key }, select: { abono_no_reportado: { include: INCLUDE } } })
      if (ya?.abono_no_reportado) return res.json({ mensaje: 'Ya se había registrado', abono: conFlag(ya.abono_no_reportado) })
    }

    if (!monto || monto <= 0) return res.status(400).json({ error: 'Captura el monto del abono' })
    if (!fechaStr) return res.status(400).json({ error: 'Captura la fecha que tiene anotada el abono' })
    const fechaAbono = new Date(`${fechaStr}T12:00:00-06:00`)
    if (fechaAbono > new Date(Date.now() + 86400000)) return res.status(400).json({ error: 'La fecha del abono no puede ser futura' })
    if (foto && !fotoValida(foto)) return res.status(400).json({ error: 'Foto no válida' })

    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta },
      include: { cliente: { select: { ruta: true } }, venta: { select: { id_cobrador: true } } },
    })
    if (!cuenta || !ESTADOS_CARTERA.includes(cuenta.estado_cuenta)) return res.status(400).json({ error: 'Cuenta no encontrada o no está activa' })

    let id_cobrador = req.body.id_cobrador ? parseInt(req.body.id_cobrador) : await cobradorDeCuenta(cuenta)
    if (!id_cobrador) return res.status(400).json({ error: 'Elige el cobrador responsable' })
    const cob = await prisma.usuario.findUnique({ where: { id_usuario: id_cobrador }, select: { rol: true, nombre: true } })
    if (!cob || cob.rol !== 'cobrador') return res.status(400).json({ error: 'El responsable debe ser un cobrador' })

    // ¿Un arqueo de esta cuenta ya contaba esta diferencia? (visita posterior
    // al abono, con faltante): esa parte no se vuelve a sumar.
    const arqueo = await prisma.auditoriaCuenta.findFirst({
      where: { id_cuenta, estado: { in: ['anomalia', 'confirmada'] }, diferencia: { gt: 0 }, fecha_auditoria: { gte: fechaAbono } },
      orderBy: { fecha_auditoria: 'desc' },
      select: { id_auditoria: true, diferencia: true },
    })
    let monto_en_arqueo = 0
    if (arqueo) {
      const usado = await prisma.abonoNoReportado.aggregate({
        where: { id_auditoria: arqueo.id_auditoria, estado: { not: 'aclarado' } }, _sum: { monto_en_arqueo: true },
      })
      const libre = parseFloat(arqueo.diferencia) - parseFloat(usado._sum.monto_en_arqueo || 0)
      monto_en_arqueo = Math.max(0, Math.min(monto, parseFloat(libre.toFixed(2))))
    }

    // Supervisión de tarjetero activa de ese cobrador: el abono suma a su faltante
    const loteActivo = await prisma.auditoriaCuenta.findFirst({
      where: { id_cobrador, estado: 'por_visitar', id_lote: { not: null } },
      orderBy: { fecha_asignacion: 'desc' }, select: { id_lote: true },
    })

    const resultado = await prisma.$transaction(async tx => {
      const c = await tx.cuenta.findUnique({ where: { id_cuenta } })
      const saldo_anterior = parseFloat(c.saldo_actual)
      if (monto > saldo_anterior) throw Object.assign(new Error(`El abono (${fmt(monto)}) es mayor al saldo de la cuenta (${fmt(saldo_anterior)})`), { status: 400 })
      const saldo_nuevo = parseFloat((saldo_anterior - monto).toFixed(2))

      // Como en POST /pagos: un abono viejo no hace retroceder fecha_ultimo_pago
      const fechaUltimo = c.fecha_ultimo_pago && c.fecha_ultimo_pago > fechaAbono ? c.fecha_ultimo_pago : fechaAbono
      const semanas = saldo_nuevo === 0 ? 0 : calcularSemanasAtraso({ fecha_primer_cobro: c.fecha_primer_cobro, fecha_ultimo_pago: fechaUltimo, frecuencia_pago: c.frecuencia_pago })
      const estado = saldo_nuevo === 0 ? 'liquidada' : calcularEstadoPorAtraso(semanas)

      const pago = await tx.pago.create({
        data: {
          id_cuenta, id_cliente: c.id_cliente, id_cobrador,
          fecha_pago: fechaAbono, monto_pago: monto, saldo_anterior, saldo_nuevo,
          tipo_pago: 'abono_no_reportado', origen_pago: 'domicilio', metodo_pago: 'efectivo',
          monto_aplicado_saldo: monto,
          observaciones: `Abono no reportado por ${cob.nombre.trim()} (anotado en tarjeta el ${fechaAbono.toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}). Detectado en supervisión por ${req.usuario.nombre.trim()}${comentario?.trim() ? ` — ${comentario.trim()}` : ''}`,
          observacion_leida: true,
          idempotency_key: idempotency_key || null,
        },
      })
      await tx.cuenta.update({
        where: { id_cuenta },
        data: { saldo_actual: saldo_nuevo, fecha_ultimo_pago: fechaUltimo, estado_cuenta: estado, semanas_atraso: semanas },
      })
      if (saldo_nuevo === 0) await tx.venta.update({ where: { id_venta: c.id_venta }, data: { estatus_venta: 'liquidada' } })

      return tx.abonoNoReportado.create({
        data: {
          id_cuenta, id_cliente: c.id_cliente, id_cobrador, id_registro: req.usuario.id,
          id_pago: pago.id_pago, id_auditoria: monto_en_arqueo > 0 ? arqueo.id_auditoria : null,
          fecha_abono: fechaAbono, monto, monto_en_arqueo, id_lote: loteActivo?.id_lote || null,
          comentario: comentario?.trim() || null,
        },
        select: { id_abono_nr: true },
      })
      // Margen amplio: la BD está lejos del servidor y el límite por defecto
      // de Prisma (5 s) cancelaba la transacción.
    }, { maxWait: 15000, timeout: 30000 })

    // La foto (pesada) se guarda fuera de la transacción
    if (foto) await prisma.abonoNoReportado.update({ where: { id_abono_nr: resultado.id_abono_nr }, data: { foto } })
    const completo = await prisma.abonoNoReportado.findUnique({ where: { id_abono_nr: resultado.id_abono_nr }, include: INCLUDE })
    res.status(201).json({
      mensaje: monto_en_arqueo > 0
        ? `Registrado. ${fmt(monto_en_arqueo)} ya estaban contados en el arqueo de esta cuenta y no se suman dos veces.`
        : 'Abono no reportado registrado',
      abono: conFlag(completo),
    })
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message })
    if (error.code === 'P2002' && req.body.idempotency_key) {
      const ya = await prisma.pago.findUnique({ where: { idempotency_key: req.body.idempotency_key }, select: { abono_no_reportado: { include: INCLUDE } } })
      if (ya?.abono_no_reportado) return res.json({ mensaje: 'Ya se había registrado', abono: conFlag(ya.abono_no_reportado) })
    }
    res.status(500).json({ error: 'Error al registrar el abono no reportado', detalle: error.message })
  }
})

// PUT /api/abonos-no-reportados/:id/resolver — { decision: confirmado|aclarado, nota } solo admin
router.put('/:id/resolver', auth, async (req, res) => {
  try {
    if (!esAdmin(req.usuario.rol)) return res.status(403).json({ error: 'Solo el administrador puede resolver' })
    const { decision, nota } = req.body
    if (!['confirmado', 'aclarado'].includes(decision)) return res.status(400).json({ error: 'Decisión no válida' })
    if (!nota?.trim()) return res.status(400).json({ error: 'Escribe una nota de cómo se resolvió' })
    const id = parseInt(req.params.id)
    const r = await prisma.abonoNoReportado.findUnique({ where: { id_abono_nr: id }, select: { estado: true } })
    if (!r) return res.status(404).json({ error: 'No encontrado' })
    if (r.estado !== 'por_aclarar') return res.status(400).json({ error: 'Ya estaba resuelto' })
    let aplicado = null
    await prisma.$transaction(async tx => {
      await tx.abonoNoReportado.update({
        where: { id_abono_nr: id },
        data: { estado: decision, nota_resolucion: nota.trim(), id_resolvio: req.usuario.id, fecha_resolucion: new Date() },
      })
      // Confirmado: se carga al préstamo del cobrador (el saldo del cliente ya se había bajado)
      if (decision === 'confirmado') aplicado = await aplicarFaltanteNR(tx, id, req.usuario.id)
    }, OPC_TX)
    const act = await prisma.abonoNoReportado.findUnique({ where: { id_abono_nr: id }, include: INCLUDE })
    let mensaje = decision === 'confirmado' ? 'Faltante confirmado' : 'Aclarado'
    if (aplicado?.cargo > 0) mensaje += ` — $${aplicado.cargo.toLocaleString('es-MX')} cargados al préstamo del cobrador`
    res.json({ mensaje, abono: conFlag(act) })
  } catch (error) {
    res.status(500).json({ error: 'Error al resolver', detalle: error.message })
  }
})

// GET/PUT /api/abonos-no-reportados/:id/foto
router.get('/:id/foto', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const r = await prisma.abonoNoReportado.findUnique({ where: { id_abono_nr: parseInt(req.params.id) }, select: { foto: true, id_registro: true } })
    if (!r) return res.status(404).json({ error: 'No encontrado' })
    if (!esAdmin(req.usuario.rol) && r.id_registro !== req.usuario.id) return res.status(403).json({ error: 'No autorizado' })
    res.json({ foto: r.foto })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener la foto', detalle: error.message })
  }
})
router.put('/:id/foto', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    if (!fotoValida(req.body.foto)) return res.status(400).json({ error: 'Foto no válida' })
    const id = parseInt(req.params.id)
    const r = await prisma.abonoNoReportado.findUnique({ where: { id_abono_nr: id }, select: { id_registro: true } })
    if (!r) return res.status(404).json({ error: 'No encontrado' })
    if (!esAdmin(req.usuario.rol) && r.id_registro !== req.usuario.id) return res.status(403).json({ error: 'No autorizado' })
    await prisma.abonoNoReportado.update({ where: { id_abono_nr: id }, data: { foto: req.body.foto } })
    res.json({ ok: true })
  } catch (error) {
    res.status(500).json({ error: 'Error al guardar la foto', detalle: error.message })
  }
})

module.exports = router
