// Auditoría de cuentas — "arqueo de tarjeta".
//
// El supervisor recorre durante la semana el tarjetero COMPLETO de un
// cobrador y en cada domicilio captura lo que marca la tarjeta física de
// abonos SIN ver lo que dice el sistema. Al registrar, el servidor compara contra los pagos
// que estaban capturados al momento de la visita; si no cuadra, la auditoría
// queda como "anomalia" para que el administrador la aclare o la confirme.
//
// Flujo de estados:
//   por_visitar -> sin_anomalia | anomalia | no_realizada
//   anomalia    -> aclarada | confirmada   (solo admin)
//   por_visitar -> cancelada               (solo admin)
const express = require('express')
const router = express.Router()
const { PrismaClient } = require('@prisma/client')
const auth = require('../middlewares/auth')
const crypto = require('crypto')
const prisma = new PrismaClient()
const { aplicarFaltanteArqueo, aplicarFaltanteNR, OPC_TX, fmt: fmtF$ } = require('../utils/faltantes')

const puedeAuditar = rol => ['administrador', 'supervisor_cobranza'].includes(rol)
const esAdmin      = rol => rol === 'administrador'

const ESTADOS_CARTERA = ['activa', 'atraso', 'moroso']
const TOLERANCIA = 1            // diferencia en pesos que se considera "cuadra"

// Faltante = diferencia POSITIVA (la tarjeta marca menos deuda que el
// sistema: el cliente pagó y no se registró). Una diferencia negativa no es
// dinero faltante, así que no suma. "Pendiente" = anomalía sin resolver;
// "confirmado" = el admin confirmó el faltante. Las aclaradas no cuentan.
const WHERE_FALTANTE = { diferencia: { gt: 0 }, estado: { in: ['anomalia', 'confirmada'] } }
// Abonos no reportados (ver routes/abonosNoReportados.js) también suman:
// monto − monto_en_arqueo (lo que el arqueo ya contaba no se repite).
function sumasFaltante(grupos, filtro = () => true, gruposNR = []) {
  const suma = e => grupos.filter(g => g.estado === e && filtro(g)).reduce((t, g) => t + parseFloat(g._sum.diferencia || 0), 0)
  const sumaNR = e => gruposNR.filter(g => g.estado === e).reduce((t, g) => t + parseFloat(g._sum.monto || 0) - parseFloat(g._sum.monto_en_arqueo || 0), 0)
  const pendiente = parseFloat((suma('anomalia') + sumaNR('por_aclarar')).toFixed(2))
  const confirmado = parseFloat((suma('confirmada') + sumaNR('confirmado')).toFixed(2))
  const no_reportado = parseFloat((sumaNR('por_aclarar') + sumaNR('confirmado')).toFixed(2))
  return { faltante_pendiente: pendiente, faltante_confirmado: confirmado, faltante_total: parseFloat((pendiente + confirmado).toFixed(2)), faltante_no_reportado: no_reportado }
}

// Fecha YYYY-MM-DD en horario de México (mismo criterio que el resto del sistema).
const fechaMX = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' })

// Cuentas de la cartera de un cobrador: las de sus rutas asignadas (así es
// como las ve en Cobranza). Si no tiene rutas, las ventas donde quedó como cobrador.
function whereCartera(cobrador) {
  const base = { estado_cuenta: { in: ESTADOS_CARTERA }, estado_verificacion: 'aprobada' }
  if (cobrador.rutas_asignadas?.length) return { ...base, cliente: { ruta: { in: cobrador.rutas_asignadas } } }
  return { ...base, venta: { id_cobrador: cobrador.id_usuario } }
}

// Hay rutas compartidas entre cobradores (ej. D/F/G). El responsable real
// de una cuenta es quien registró su último cobro; si nadie le ha cobrado,
// quien tiene la ruta. Devuelve { id_cuenta: id_cobrador } del último pago.
async function ultimoCobradorPorCuenta(ids) {
  if (ids.length === 0) return {}
  const pagos = await prisma.pago.findMany({
    // Sin los abonos que cobró un supervisor en un arqueo: no lo hacen "dueño" de la cuenta.
    where: { id_cuenta: { in: ids }, tipo_pago: { notIn: ['descuento', 'enganche_inicial', 'ajuste_faltante'] }, id_auditoria: null },
    distinct: ['id_cuenta'],
    orderBy: [{ id_cuenta: 'asc' }, { fecha_pago: 'desc' }],
    select: { id_cuenta: true, id_cobrador: true },
  })
  return Object.fromEntries(pagos.map(p => [p.id_cuenta, p.id_cobrador]))
}

const SELECT_CLIENTE = {
  id_cliente: true, numero_expediente: true, nombre: true, alias: true, telefono: true,
  municipio: true, colonia: true, direccion: true, referencias: true, ruta: true,
  latitud: true, longitud: true, plus_code: true, dia_cobranza: true,
  ubicaciones: { where: { es_principal: true, activo: true }, take: 1, select: { latitud: true, longitud: true, plus_code: true } },
}

// Lo que se manda en listas. Sin foto (pesada) y — mientras está por
// visitar — sin ningún dato de saldo/pagos: el arqueo es "a ciegas".
const INCLUDE_LISTA = {
  cliente:    { select: SELECT_CLIENTE },
  cuenta:     { select: { id_cuenta: true, numero_cuenta: true, folio_cuenta: true, plan_actual: true, estado_cuenta: true } },
  cobrador:   { select: { id_usuario: true, nombre: true } },
  supervisor: { select: { id_usuario: true, nombre: true } },
  resolvio:   { select: { nombre: true } },
}
const OMITIR_LISTA = { foto_tarjeta: true }

// GET /api/auditorias/conteo — badge del menú
router.get('/conteo', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.json({ por_visitar: 0, anomalias: 0 })
    const [por_visitar, anomalias] = await Promise.all([
      prisma.auditoriaCuenta.count({ where: { estado: 'por_visitar', id_supervisor: req.usuario.id } }),
      esAdmin(req.usuario.rol) ? prisma.auditoriaCuenta.count({ where: { estado: 'anomalia' } }) : 0,
    ])
    res.json({ por_visitar, anomalias })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener el conteo', detalle: error.message })
  }
})

// GET /api/auditorias/cobradores — cobradores auditables con su resumen
router.get('/cobradores', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const cobradores = await prisma.usuario.findMany({
      where: { rol: 'cobrador', activo: true },
      select: { id_usuario: true, nombre: true, rutas_asignadas: true },
      orderBy: { nombre: 'asc' },
    })
    const desde90 = new Date(Date.now() - 90 * 86400000)
    const resultado = await Promise.all(cobradores.map(async c => {
      const [cuentas, grupos, ultima, faltantes, faltantesNR] = await Promise.all([
        prisma.cuenta.count({ where: whereCartera(c) }),
        prisma.auditoriaCuenta.groupBy({
          by: ['estado'],
          where: { id_cobrador: c.id_usuario, OR: [{ fecha_auditoria: { gte: desde90 } }, { estado: 'por_visitar' }] },
          _count: { _all: true },
        }),
        prisma.auditoriaCuenta.findFirst({
          where: { id_cobrador: c.id_usuario, fecha_auditoria: { not: null } },
          orderBy: { fecha_auditoria: 'desc' }, select: { fecha_auditoria: true },
        }),
        // Faltante histórico del cobrador (sin límite de fechas)
        prisma.auditoriaCuenta.groupBy({ by: ['estado'], where: { id_cobrador: c.id_usuario, ...WHERE_FALTANTE }, _sum: { diferencia: true } }),
        prisma.abonoNoReportado.groupBy({ by: ['estado'], where: { id_cobrador: c.id_usuario, estado: { not: 'aclarado' } }, _sum: { monto: true, monto_en_arqueo: true } }),
      ])
      const n = e => grupos.find(g => g.estado === e)?._count._all || 0
      return {
        ...c,
        cuentas_cartera: cuentas,
        por_visitar: n('por_visitar'),
        auditadas_90d: n('sin_anomalia') + n('anomalia') + n('aclarada') + n('confirmada'),
        cuadran_90d: n('sin_anomalia') + n('aclarada'),
        anomalias_pendientes: n('anomalia'),
        confirmadas_90d: n('confirmada'),
        ultima_auditoria: ultima?.fecha_auditoria || null,
        ...sumasFaltante(faltantes, undefined, faltantesNR),
      }
    }))
    res.json(resultado)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cobradores', detalle: error.message })
  }
})

// POST /api/auditorias/tarjetero — supervisión del tarjetero COMPLETO de un
// cobrador (el supervisor recorre durante la semana todas las cuentas que
// ese cobrador cobra). Todas quedan "por_visitar" agrupadas en un lote
// (id_lote) para ver el avance; las que ya estaban pendientes no se duplican.
router.post('/tarjetero', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const id_cobrador = parseInt(req.body.id_cobrador)

    const cobrador = await prisma.usuario.findUnique({
      where: { id_usuario: id_cobrador },
      select: { id_usuario: true, nombre: true, rol: true, rutas_asignadas: true },
    })
    if (!cobrador || cobrador.rol !== 'cobrador') return res.status(400).json({ error: 'Cobrador no válido' })

    const cuentas = await prisma.cuenta.findMany({
      where: whereCartera(cobrador),
      select: {
        id_cuenta: true, id_cliente: true, saldo_actual: true, precio_plan_actual: true,
        semanas_atraso: true, fecha_ultimo_pago: true, fecha_primer_cobro: true, fecha_inicio: true,
        cliente: { select: { ruta: true } },
      },
    })

    // Rutas compartidas: si el último cobro de la cuenta lo hizo OTRO
    // cobrador que también tiene esa ruta, la cuenta es de él, no de éste.
    const otros = await prisma.usuario.findMany({
      where: { rol: 'cobrador', activo: true, id_usuario: { not: cobrador.id_usuario } },
      select: { id_usuario: true, rutas_asignadas: true },
    })
    const ultimo = await ultimoCobradorPorCuenta(cuentas.map(c => c.id_cuenta))
    const deOtro = c => {
      const u = ultimo[c.id_cuenta]
      if (!u || u === cobrador.id_usuario) return false
      return otros.some(o => o.id_usuario === u && o.rutas_asignadas.includes(c.cliente?.ruta))
    }
    const propias = cuentas.filter(c => !deOtro(c))
    if (propias.length === 0) return res.status(400).json({ error: 'Este cobrador no tiene cuentas activas en su tarjetero' })
    const ids = propias.map(c => c.id_cuenta)

    const hace30 = new Date(Date.now() - 30 * 86400000)
    const [pendientes, seguimientosNeg] = await Promise.all([
      prisma.auditoriaCuenta.findMany({ where: { id_cuenta: { in: ids }, estado: 'por_visitar' }, select: { id_cuenta: true } }),
      prisma.seguimientoCliente.groupBy({
        by: ['id_cuenta'],
        where: { id_cuenta: { in: ids }, fecha_registro: { gte: hace30 }, tipo_seguimiento: { in: ['no_localizado', 'casa_cerrada', 'se_nego'] } },
        _count: { _all: true },
      }),
    ])
    const yaPendiente = new Set(pendientes.map(p => p.id_cuenta))
    const negPorCuenta = Object.fromEntries(seguimientosNeg.map(g => [g.id_cuenta, g._count._all]))

    const nuevas = propias.filter(c => !yaPendiente.has(c.id_cuenta))
    if (nuevas.length === 0) return res.status(400).json({ error: 'Todo el tarjetero de este cobrador ya está en supervisión' })

    // Señales de riesgo: no cambian qué se revisa (se revisa todo), solo se
    // muestran en la tarjeta para que el supervisor ponga más atención.
    const ahora = Date.now()
    const motivosDe = c => {
      const m = []
      const ref = c.fecha_ultimo_pago || c.fecha_primer_cobro || c.fecha_inicio
      const diasSinPago = ref ? Math.floor((ahora - new Date(ref).getTime()) / 86400000) : 0
      if (diasSinPago > 21) m.push(`Sin pagos registrados hace ${diasSinPago} días`)
      if ((negPorCuenta[c.id_cuenta] || 0) >= 2) m.push(`${negPorCuenta[c.id_cuenta]} visitas sin cobro en 30 días`)
      if (c.semanas_atraso >= 2) m.push(`${c.semanas_atraso} semanas de atraso`)
      if (parseFloat(c.saldo_actual) <= parseFloat(c.precio_plan_actual) * 0.15) m.push('Casi liquidada')
      return m
    }

    const id_lote = crypto.randomUUID()
    await prisma.auditoriaCuenta.createMany({
      data: nuevas.map(c => ({
        id_cuenta: c.id_cuenta, id_cliente: c.id_cliente,
        id_cobrador: cobrador.id_usuario, id_supervisor: req.usuario.id,
        origen: 'tarjetero', id_lote, motivos_seleccion: motivosDe(c),
      })),
    })
    const omitidas = propias.length - nuevas.length
    res.json({
      mensaje: `Tarjetero de ${cobrador.nombre}: ${nuevas.length} cuenta(s) por revisar${omitidas ? ` (${omitidas} ya estaban pendientes)` : ''}`,
      id_lote, cantidad: nuevas.length,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al armar el tarjetero', detalle: error.message })
  }
})

// GET /api/auditorias/revisiones — avance de cada supervisión de tarjetero
// que todavía tiene cuentas pendientes. Supervisor: solo las suyas.
router.get('/revisiones', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const filtroSup = esAdmin(req.usuario.rol) ? {} : { id_supervisor: req.usuario.id }
    const abiertos = await prisma.auditoriaCuenta.findMany({
      where: { ...filtroSup, estado: 'por_visitar', id_lote: { not: null } },
      distinct: ['id_lote'],
      select: { id_lote: true },
    })
    const lotes = abiertos.map(l => l.id_lote)
    if (lotes.length === 0) return res.json([])
    const [grupos, cabeceras, faltantes, faltantesNR] = await Promise.all([
      prisma.auditoriaCuenta.groupBy({ by: ['id_lote', 'estado'], where: { id_lote: { in: lotes } }, _count: { _all: true } }),
      prisma.auditoriaCuenta.findMany({
        where: { id_lote: { in: lotes } },
        distinct: ['id_lote'],
        orderBy: [{ id_lote: 'asc' }, { fecha_asignacion: 'asc' }],
        select: { id_lote: true, fecha_asignacion: true, cobrador: { select: { id_usuario: true, nombre: true } }, supervisor: { select: { nombre: true } } },
      }),
      prisma.auditoriaCuenta.groupBy({ by: ['id_lote', 'estado'], where: { id_lote: { in: lotes }, ...WHERE_FALTANTE }, _sum: { diferencia: true } }),
      // Abonos no reportados registrados durante la supervisión
      prisma.abonoNoReportado.groupBy({ by: ['id_lote', 'estado'], where: { id_lote: { in: lotes }, estado: { not: 'aclarado' } }, _sum: { monto: true, monto_en_arqueo: true }, _count: { _all: true } }),
    ])
    res.json(cabeceras.map(h => {
      const n = e => grupos.find(g => g.id_lote === h.id_lote && g.estado === e)?._count._all || 0
      const total = grupos.filter(g => g.id_lote === h.id_lote && g.estado !== 'cancelada').reduce((s, g) => s + g._count._all, 0)
      return {
        ...h, total,
        por_visitar: n('por_visitar'),
        cuadran: n('sin_anomalia') + n('aclarada'),
        anomalias: n('anomalia') + n('confirmada'),
        no_realizadas: n('no_realizada'),
        no_reportados: faltantesNR.filter(g => g.id_lote === h.id_lote).reduce((s, g) => s + g._count._all, 0),
        ...sumasFaltante(faltantes, g => g.id_lote === h.id_lote, faltantesNR.filter(g => g.id_lote === h.id_lote)),
      }
    }))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener revisiones', detalle: error.message })
  }
})

// PUT /api/auditorias/revisiones/:id_lote/cerrar — el admin da por terminada
// una supervisión: las cuentas que quedaron sin visitar pasan a canceladas.
router.put('/revisiones/:id_lote/cerrar', auth, async (req, res) => {
  try {
    if (!esAdmin(req.usuario.rol)) return res.status(403).json({ error: 'Solo el administrador puede cerrar una supervisión' })
    const r = await prisma.auditoriaCuenta.updateMany({
      where: { id_lote: req.params.id_lote, estado: 'por_visitar' },
      data: { estado: 'cancelada' },
    })
    await prisma.auditoriaCuenta.updateMany({ where: { id_lote: req.params.id_lote }, data: { supervision_cerrada: true } })
    res.json({ mensaje: `Supervisión cerrada — ${r.count} cuenta(s) sin visitar quedaron canceladas` })
  } catch (error) {
    res.status(500).json({ error: 'Error al cerrar la supervisión', detalle: error.message })
  }
})

// GET /api/auditorias/buscar?q= — para auditar una cuenta específica (aviso
// de un cliente, sospecha puntual). Sin saldo: el arqueo sigue siendo a ciegas.
router.get('/buscar', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const q = String(req.query.q || '').trim()
    if (q.length < 2) return res.json([])
    const cuentas = await prisma.cuenta.findMany({
      where: {
        estado_cuenta: { in: ESTADOS_CARTERA }, estado_verificacion: 'aprobada',
        OR: [
          { numero_cuenta: { equals: q, mode: 'insensitive' } },
          { numero_cuenta: { startsWith: q + '-', mode: 'insensitive' } },
          { cliente: { nombre: { contains: q, mode: 'insensitive' } } },
          { cliente: { numero_expediente: { equals: q, mode: 'insensitive' } } },
        ],
      },
      select: {
        id_cuenta: true, numero_cuenta: true, folio_cuenta: true,
        cliente: { select: { nombre: true, colonia: true, municipio: true, ruta: true } },
      },
      take: 20,
    })
    // El número de cuenta exacto primero (buscar "80-E" no debe dejarlo
    // debajo de otras coincidencias por nombre).
    const exacta = c => (c.numero_cuenta || '').toLowerCase() === q.toLowerCase() ? 0 : 1
    cuentas.sort((a, b) => exacta(a) - exacta(b))
    res.json(cuentas)
  } catch (error) {
    res.status(500).json({ error: 'Error al buscar cuentas', detalle: error.message })
  }
})

// POST /api/auditorias — agregar una cuenta específica (origen manual)
router.post('/', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const id_cuenta = parseInt(req.body.id_cuenta)
    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta },
      select: { id_cuenta: true, id_cliente: true, estado_cuenta: true, cliente: { select: { ruta: true } }, venta: { select: { id_cobrador: true } } },
    })
    if (!cuenta || !ESTADOS_CARTERA.includes(cuenta.estado_cuenta)) return res.status(400).json({ error: 'Cuenta no encontrada o no está activa' })

    const pendiente = await prisma.auditoriaCuenta.findFirst({ where: { id_cuenta, estado: 'por_visitar' } })
    if (pendiente) return res.status(400).json({ error: 'Esta cuenta ya está en la lista de arqueos por visitar' })

    // Cobrador auditado = quien registró el último cobro (si es cobrador
    // activo); si no, el que tiene la ruta del cliente; si nadie la tiene,
    // el que quedó como cobrador en la venta.
    let id_cobrador = null
    const ultimoId = (await ultimoCobradorPorCuenta([id_cuenta]))[id_cuenta]
    if (ultimoId) {
      const u = await prisma.usuario.findUnique({ where: { id_usuario: ultimoId }, select: { rol: true, activo: true } })
      if (u?.rol === 'cobrador' && u.activo) id_cobrador = ultimoId
    }
    if (!id_cobrador && cuenta.cliente?.ruta) {
      const c = await prisma.usuario.findFirst({
        where: { rol: 'cobrador', activo: true, rutas_asignadas: { has: cuenta.cliente.ruta } },
        select: { id_usuario: true },
      })
      id_cobrador = c?.id_usuario || null
    }
    id_cobrador = id_cobrador || cuenta.venta?.id_cobrador
    if (!id_cobrador) return res.status(400).json({ error: 'No se pudo determinar el cobrador de esta cuenta (sin ruta asignada ni cobrador en la venta)' })

    const nueva = await prisma.auditoriaCuenta.create({
      data: {
        id_cuenta, id_cliente: cuenta.id_cliente, id_cobrador, id_supervisor: req.usuario.id,
        origen: 'manual', motivos_seleccion: ['Elegida a mano'],
      },
    })
    res.json({ mensaje: 'Cuenta agregada para arqueo', auditoria: nueva })
  } catch (error) {
    res.status(500).json({ error: 'Error al agregar la cuenta', detalle: error.message })
  }
})

// GET /api/auditorias?vista=por_visitar|anomalias|historial&id_cobrador=
// El supervisor solo ve sus propios arqueos; el admin ve todos.
router.get('/', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const vista = req.query.vista || 'por_visitar'
    const where = {}
    if (vista === 'por_visitar') where.estado = 'por_visitar'
    else if (vista === 'anomalias') where.estado = 'anomalia'
    else where.estado = { notIn: ['por_visitar', 'cancelada'] }
    if (!esAdmin(req.usuario.rol)) {
      where.id_supervisor = req.usuario.id
      // Supervisión ya cerrada: el supervisor deja de ver anomalías y repaso (el admin sí, hasta resolver)
      if (vista !== 'historial') where.supervision_cerrada = false
    }
    if (req.query.id_cobrador) where.id_cobrador = parseInt(req.query.id_cobrador)

    const auditorias = await prisma.auditoriaCuenta.findMany({
      where,
      include: INCLUDE_LISTA,
      omit: OMITIR_LISTA,
      orderBy: vista === 'por_visitar' ? { fecha_asignacion: 'asc' } : { fecha_auditoria: 'desc' },
      take: vista === 'historial' ? 1500 : undefined,
    })
    res.json(auditorias)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener auditorías', detalle: error.message })
  }
})

// GET /api/auditorias/:id — detalle con foto y, ya realizada, los pagos de
// la cuenta para que el admin juzgue la anomalía.
router.get('/:id', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const a = await prisma.auditoriaCuenta.findUnique({
      where: { id_auditoria: parseInt(req.params.id) },
      include: INCLUDE_LISTA,
    })
    if (!a) return res.status(404).json({ error: 'Auditoría no encontrada' })
    if (!esAdmin(req.usuario.rol) && a.id_supervisor !== req.usuario.id) return res.status(403).json({ error: 'No autorizado' })

    let pagos = []
    if (a.estado !== 'por_visitar') {
      pagos = await prisma.pago.findMany({
        where: { id_cuenta: a.id_cuenta },
        orderBy: { fecha_pago: 'desc' },
        take: 20,
        select: {
          id_pago: true, fecha_pago: true, created_at: true, monto_pago: true, tipo_pago: true,
          saldo_anterior: true, saldo_nuevo: true, observaciones: true, id_auditoria: true,
          cobrador: { select: { nombre: true } },
        },
      })
    }
    res.json({ ...a, pagos })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener la auditoría', detalle: error.message })
  }
})

// PUT /api/auditorias/:id/registrar — captura en campo. Acepta idempotency_key
// (mismo patrón que pagos/visitas) porque puede llegar desde la cola offline.
router.put('/:id/registrar', auth, async (req, res) => {
  try {
    if (!puedeAuditar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const id_auditoria = parseInt(req.params.id)
    const {
      resultado, saldo_tarjeta, fecha_ultimo_abono_tarjeta, monto_ultimo_abono_tarjeta,
      cliente_reporta_inconsistencia, comentario, foto_tarjeta, latitud, longitud,
      fecha_auditoria, idempotency_key, repaso,
    } = req.body

    const a = await prisma.auditoriaCuenta.findUnique({ where: { id_auditoria } })
    if (!a) return res.status(404).json({ error: 'Auditoría no encontrada' })
    if (!esAdmin(req.usuario.rol) && a.id_supervisor !== req.usuario.id) return res.status(403).json({ error: 'Este arqueo lo tiene asignado otro usuario' })
    // Repaso: una cuenta que quedó 'no localizada' se puede volver a capturar
    // (el supervisor regresó y sí encontró al cliente). La primera visita
    // queda anotada en el comentario.
    if (repaso === true && a.supervision_cerrada && a.idempotency_key !== idempotency_key) {
      return res.status(409).json({ error: 'Esa supervisión ya se cerró; ya no se puede hacer repaso' })
    }
    const esRepaso = repaso === true && a.estado === 'no_realizada'
    if (a.estado !== 'por_visitar' && !(esRepaso && a.idempotency_key !== idempotency_key)) {
      if (idempotency_key && a.idempotency_key === idempotency_key) {
        return res.json({ mensaje: 'Este arqueo ya se había registrado', auditoria: { ...a, foto_tarjeta: undefined } })
      }
      return res.status(400).json({ error: 'Este arqueo ya fue registrado o cancelado' })
    }
    if (!['revisada', 'sin_tarjeta', 'no_localizado'].includes(resultado)) return res.status(400).json({ error: 'Resultado no válido' })

    // Momento de la visita: el del celular (puede sincronizar horas después
    // desde la cola offline), siempre que sea razonable.
    const ahora = new Date()
    let t = fecha_auditoria ? new Date(fecha_auditoria) : ahora
    if (isNaN(t) || t > new Date(ahora.getTime() + 5 * 60000) || t < a.fecha_asignacion) t = ahora
    if (esRepaso && a.fecha_auditoria && t < a.fecha_auditoria) t = ahora

    const fmtF = f => new Date(f).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' })
    const notaPrevia = esRepaso ? `1ª visita ${a.fecha_auditoria ? fmtF(a.fecha_auditoria) : ''}: no localizado${a.comentario ? ' — ' + a.comentario : ''}` : null
    const comentarioFinal = [comentario?.trim(), notaPrevia].filter(Boolean).join(' | ') || null

    const comunes = {
      fecha_auditoria: t,
      resultado,
      comentario: comentarioFinal,
      latitud:  typeof latitud === 'number' ? latitud : null,
      longitud: typeof longitud === 'number' ? longitud : null,
      foto_tarjeta: typeof foto_tarjeta === 'string' && foto_tarjeta.startsWith('data:image/') ? foto_tarjeta : null,
      idempotency_key: idempotency_key || null,
    }

    if (resultado === 'no_localizado') {
      const actualizada = await prisma.auditoriaCuenta.update({
        where: { id_auditoria },
        data: { ...comunes, estado: 'no_realizada' },
        omit: OMITIR_LISTA,
      })
      return res.json({ mensaje: 'Arqueo marcado como no realizado', auditoria: actualizada })
    }

    const saldoTarjeta = saldo_tarjeta === '' || saldo_tarjeta == null ? null : parseFloat(saldo_tarjeta)
    if (resultado === 'revisada' && (saldoTarjeta == null || isNaN(saldoTarjeta) || saldoTarjeta < 0)) {
      return res.status(400).json({ error: 'Captura el saldo que marca la tarjeta' })
    }
    const montoUltimo = monto_ultimo_abono_tarjeta === '' || monto_ultimo_abono_tarjeta == null ? null : parseFloat(monto_ultimo_abono_tarjeta)
    const fechaUltimoStr = /^\d{4}-\d{2}-\d{2}$/.test(fecha_ultimo_abono_tarjeta || '') ? fecha_ultimo_abono_tarjeta : null

    // Saldo del sistema AL MOMENTO de la visita: el actual más lo que bajaron
    // los pagos capturados después. Así, si el cobrador registra el abono
    // "atrasado" justo después de que pasó el supervisor, igual se nota.
    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta: a.id_cuenta }, select: { saldo_actual: true } })
    const [posteriores, ultimoPago] = await Promise.all([
      prisma.pago.findMany({ where: { id_cuenta: a.id_cuenta, created_at: { gt: t } }, select: { saldo_anterior: true, saldo_nuevo: true, monto_pago: true } }),
      prisma.pago.findFirst({
        where: { id_cuenta: a.id_cuenta, created_at: { lte: t }, tipo_pago: { notIn: ['descuento', 'ajuste_faltante'] } },
        orderBy: { fecha_pago: 'desc' },
        select: { fecha_pago: true, monto_pago: true },
      }),
    ])
    const ajuste = posteriores.reduce((s, p) => s + (parseFloat(p.saldo_anterior) - parseFloat(p.saldo_nuevo)), 0)
    const saldoSistema = parseFloat((parseFloat(cuenta.saldo_actual) + ajuste).toFixed(2))
    const montoPosteriores = parseFloat(posteriores.reduce((s, p) => s + parseFloat(p.monto_pago), 0).toFixed(2))

    const diferencia = saldoTarjeta != null ? parseFloat((saldoSistema - saldoTarjeta).toFixed(2)) : null
    // La tarjeta marca un abono MÁS RECIENTE que el último pago registrado
    // antes de la visita → alguien cobró y no lo capturó (a tiempo).
    const abonoNoRegistrado = !!fechaUltimoStr && (!ultimoPago || fechaUltimoStr > fechaMX(ultimoPago.fecha_pago))
    const reporta = cliente_reporta_inconsistencia === true

    const hayAnomalia = (diferencia != null && Math.abs(diferencia) >= TOLERANCIA) || abonoNoRegistrado || reporta

    const actualizada = await prisma.auditoriaCuenta.update({
      where: { id_auditoria },
      data: {
        ...comunes,
        estado: hayAnomalia ? 'anomalia' : 'sin_anomalia',
        saldo_tarjeta: saldoTarjeta,
        fecha_ultimo_abono_tarjeta: fechaUltimoStr ? new Date(`${fechaUltimoStr}T12:00:00-06:00`) : null,
        monto_ultimo_abono_tarjeta: montoUltimo != null && !isNaN(montoUltimo) ? montoUltimo : null,
        cliente_reporta_inconsistencia: reporta,
        saldo_sistema: saldoSistema,
        diferencia,
        ultimo_pago_sistema_fecha: ultimoPago?.fecha_pago || null,
        ultimo_pago_sistema_monto: ultimoPago?.monto_pago ?? null,
        abono_no_registrado: abonoNoRegistrado,
        pagos_posteriores: posteriores.length,
        monto_pagos_posteriores: montoPosteriores,
      },
      omit: OMITIR_LISTA,
    })
    res.json({ mensaje: hayAnomalia ? 'Arqueo registrado — se detectó una anomalía' : 'Arqueo registrado — la tarjeta cuadra', auditoria: actualizada })
  } catch (error) {
    if (error.code === 'P2002' && req.body.idempotency_key) {
      const existente = await prisma.auditoriaCuenta.findUnique({ where: { idempotency_key: req.body.idempotency_key }, omit: OMITIR_LISTA })
      if (existente) return res.json({ mensaje: 'Este arqueo ya se había registrado', auditoria: existente })
    }
    res.status(500).json({ error: 'Error al registrar el arqueo', detalle: error.message })
  }
})

// PUT /api/auditorias/:id/resolver — el admin aclara o confirma una anomalía
router.put('/:id/resolver', auth, async (req, res) => {
  try {
    if (!esAdmin(req.usuario.rol)) return res.status(403).json({ error: 'Solo el administrador puede resolver anomalías' })
    const { decision, nota } = req.body
    if (!['aclarada', 'confirmada'].includes(decision)) return res.status(400).json({ error: 'Decisión no válida' })
    if (!nota?.trim()) return res.status(400).json({ error: 'Escribe una nota de cómo se resolvió' })
    const id_auditoria = parseInt(req.params.id)
    const a = await prisma.auditoriaCuenta.findUnique({ where: { id_auditoria }, select: { estado: true } })
    if (!a) return res.status(404).json({ error: 'Auditoría no encontrada' })
    if (a.estado !== 'anomalia') return res.status(400).json({ error: 'Esta auditoría no tiene una anomalía pendiente' })
    let aplicado = null
    const actualizada = await prisma.$transaction(async tx => {
      await tx.auditoriaCuenta.update({
        where: { id_auditoria },
        data: { estado: decision, nota_resolucion: nota.trim(), id_resolvio: req.usuario.id, fecha_resolucion: new Date() },
      })
      // Confirmado: el saldo del cliente queda igual a su tarjeta y se carga al cobrador
      if (decision === 'confirmada') aplicado = await aplicarFaltanteArqueo(tx, id_auditoria, req.usuario.id)
      return tx.auditoriaCuenta.findUnique({ where: { id_auditoria }, omit: OMITIR_LISTA })
    }, OPC_TX)
    let mensaje = decision === 'confirmada' ? 'Faltante confirmado' : 'Anomalía aclarada'
    if (aplicado?.cargo > 0) mensaje += ` — saldo del cliente ajustado ${fmtF$(aplicado.ajuste)}; ${fmtF$(aplicado.cargo)} cargados al préstamo del cobrador`
    res.json({ mensaje, auditoria: actualizada })
  } catch (error) {
    res.status(500).json({ error: 'Error al resolver', detalle: error.message })
  }
})

// GET /api/auditorias/faltantes/sin-aplicar — confirmados que todavía no se
// cobraron al cobrador (confirmados antes de existir esta función). Solo admin.
router.get('/faltantes/sin-aplicar', auth, async (req, res) => {
  try {
    if (!esAdmin(req.usuario.rol)) return res.json({ arqueos: 0, no_reportados: 0, monto: 0 })
    const [arq, nr] = await Promise.all([
      prisma.auditoriaCuenta.findMany({ where: { estado: 'confirmada', faltante_aplicado: false, diferencia: { gt: 0 } }, select: { diferencia: true } }),
      prisma.abonoNoReportado.findMany({ where: { estado: 'confirmado', id_movimiento_prestamo: null }, select: { monto: true, monto_en_arqueo: true } }),
    ])
    const nrCon = nr.filter(r => parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0) > 0)
    const monto = arq.reduce((s, a) => s + parseFloat(a.diferencia), 0) + nrCon.reduce((s, r) => s + parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0), 0)
    res.json({ arqueos: arq.length, no_reportados: nrCon.length, monto: parseFloat(monto.toFixed(2)) })
  } catch (error) {
    res.status(500).json({ error: 'Error al revisar faltantes', detalle: error.message })
  }
})

// POST /api/auditorias/faltantes/aplicar — aplica todos los confirmados
// pendientes (del más antiguo al más reciente). Solo admin.
router.post('/faltantes/aplicar', auth, async (req, res) => {
  try {
    if (!esAdmin(req.usuario.rol)) return res.status(403).json({ error: 'Solo el administrador' })
    const [arq, nr] = await Promise.all([
      prisma.auditoriaCuenta.findMany({ where: { estado: 'confirmada', faltante_aplicado: false, diferencia: { gt: 0 } }, orderBy: { fecha_auditoria: 'asc' }, select: { id_auditoria: true } }),
      prisma.abonoNoReportado.findMany({ where: { estado: 'confirmado', id_movimiento_prestamo: null }, select: { id_abono_nr: true } }),
    ])
    let cargo = 0, ajuste = 0, n = 0
    const errores = []
    for (const a of arq) {
      try {
        const r = await prisma.$transaction(tx => aplicarFaltanteArqueo(tx, a.id_auditoria, req.usuario.id), OPC_TX)
        if (r) { cargo += r.cargo; ajuste += r.ajuste; n++ }
      } catch (e) { errores.push(`arqueo ${a.id_auditoria}: ${e.message}`) }
    }
    for (const x of nr) {
      try {
        const r = await prisma.$transaction(tx => aplicarFaltanteNR(tx, x.id_abono_nr, req.usuario.id), OPC_TX)
        if (r?.cargo > 0) { cargo += r.cargo; n++ }
      } catch (e) { errores.push(`no reportado ${x.id_abono_nr}: ${e.message}`) }
    }
    res.json({
      mensaje: `${n} faltante(s) aplicados: ${fmtF$(ajuste)} ajustados a saldos de clientes y ${fmtF$(cargo)} cargados a préstamos de cobradores`,
      errores,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al aplicar faltantes', detalle: error.message })
  }
})

// PUT /api/auditorias/:id/cancelar — el admin quita un arqueo pendiente
router.put('/:id/cancelar', auth, async (req, res) => {
  try {
    if (!esAdmin(req.usuario.rol)) return res.status(403).json({ error: 'Solo el administrador puede cancelar arqueos' })
    const id_auditoria = parseInt(req.params.id)
    const a = await prisma.auditoriaCuenta.findUnique({ where: { id_auditoria }, select: { estado: true } })
    if (!a) return res.status(404).json({ error: 'Auditoría no encontrada' })
    if (a.estado !== 'por_visitar') return res.status(400).json({ error: 'Solo se pueden cancelar arqueos pendientes' })
    await prisma.auditoriaCuenta.update({ where: { id_auditoria }, data: { estado: 'cancelada' } })
    res.json({ mensaje: 'Arqueo cancelado' })
  } catch (error) {
    res.status(500).json({ error: 'Error al cancelar', detalle: error.message })
  }
})

module.exports = router
