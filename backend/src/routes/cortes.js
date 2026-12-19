const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const { PrismaClient, Prisma } = require('@prisma/client')
const prisma = new PrismaClient()

// Helpers de fecha en zona horaria de México (UTC-6 fijo, sin horario de verano)
function fechaMexicoISO(date = new Date()) {
  return new Date(date.getTime() - 6 * 60 * 60 * 1000).toISOString().slice(0, 10)
}
function sumarDiasISO(fechaISO, dias) {
  const [y, m, d] = fechaISO.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10)
}
function diaSemanaISO(fechaISO) {
  const [y, m, d] = fechaISO.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() // 0=domingo
}
function inicioDiaMexico(fechaISO) {
  return new Date(fechaISO + 'T00:00:00.000-06:00')
}
function finDiaMexico(fechaISO) {
  return new Date(fechaISO + 'T23:59:59.999-06:00')
}

// Ajustes administrativos que mueven saldo (fusión/anexo de cuentas, enganche
// inicial registrado al vender) no son cobranza real de un cobrador en ruta —
// no deben contar en sus totales de "cobrado" ni pagarle comisión.
const TIPOS_PAGO_NO_COBRANZA = ['pago_extra', 'enganche_inicial', 'descuento', 'abono_no_reportado', 'ajuste_faltante']

// Helper: inicio y fin de la semana actual en México (lunes–domingo)
function semanaActual() {
  const hoyISO = fechaMexicoISO()
  const dia = diaSemanaISO(hoyISO)
  const diffLunes = dia === 0 ? -6 : 1 - dia
  const lunesISO = sumarDiasISO(hoyISO, diffLunes)
  const domingoISO = sumarDiasISO(lunesISO, 6)
  return { inicio: inicioDiaMexico(lunesISO), fin: finDiaMexico(domingoISO) }
}

// ─────────────────────────────────────────
// CORTES COBRADOR
// ─────────────────────────────────────────

// 1. GET /api/cortes/cobrador/resumen/:id_cobrador
// GET /api/cortes/grafica-rutas?periodo=semana|quincena|mes|bimestre&n=12&dia_semana=1&dia=1&rutas_semana={"E":0}
// Cobranza por ruta y periodo (hora México) para la gráfica de Cortes. Solo admin.
// El admin elige dónde empieza cada periodo:
//   semana   → dia_semana (0=domingo … 6=sábado; default lunes)
//   quincena → dia (1–13): quincenas que empiezan el día `dia` y el `dia+15` (default 1 y 16)
//   mes      → dia (1–28): del día `dia` al día anterior del mes siguiente
//   bimestre → dia (1–28): igual que mes, en pares ene–feb, mar–abr…
// Ruta = la del cliente (actual). Misma regla que los cortes: no cuenta
// enganches, descuentos, ajustes ni abonos no reportados.
const MAX_PERIODOS = { semana: 52, quincena: 48, mes: 36, bimestre: 24 }
const isoUTC = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10)

// Inicio del periodo que contiene `iso`, y el inicio del siguiente
function inicioPeriodo(iso, periodo, op) {
  const [y, m, d] = iso.split('-').map(Number)
  if (periodo === 'semana') return sumarDiasISO(iso, -((diaSemanaISO(iso) - op.diaSemana + 7) % 7))
  if (periodo === 'quincena') {
    const a = op.dia, b = op.dia + 15
    return d >= b ? isoUTC(y, m, b) : d >= a ? isoUTC(y, m, a) : isoUTC(y, m - 1, b)
  }
  const mesIni = d >= op.dia ? [y, m] : [m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1]
  if (periodo === 'mes') return isoUTC(mesIni[0], mesIni[1], op.dia)
  return isoUTC(mesIni[0], Math.floor((mesIni[1] - 1) / 2) * 2 + 1, op.dia)
}
function periodoSiguiente(iso, periodo, op) {
  const [y, m, d] = iso.split('-').map(Number)
  if (periodo === 'semana') return sumarDiasISO(iso, 7)
  if (periodo === 'quincena') return d === op.dia ? isoUTC(y, m, op.dia + 15) : isoUTC(y, m + 1, op.dia)
  return isoUTC(y, m + (periodo === 'mes' ? 1 : 2), op.dia)
}
function periodoAnterior(iso, periodo, op) {
  const [y, m, d] = iso.split('-').map(Number)
  if (periodo === 'semana') return sumarDiasISO(iso, -7)
  if (periodo === 'quincena') return d === op.dia ? isoUTC(y, m - 1, op.dia + 15) : isoUTC(y, m, op.dia)
  return isoUTC(y, m - (periodo === 'mes' ? 1 : 2), op.dia)
}
// Misma regla que inicioPeriodo, en SQL sobre f = fecha local (date)
function sqlPeriodo(periodo, op) {
  // op.dia / op.diaSemana ya vienen validados como enteros chicos: se escriben
  // como literales (con parámetros, Postgres los toma como bigint y no casan)
  const n = v => Prisma.raw(String(parseInt(v)))
  const dd = Prisma.sql`EXTRACT(DAY FROM f)::int`
  const dias = v => Prisma.sql`interval '1 day' * ${n(v)}`
  const mesIni = Prisma.sql`(CASE WHEN ${dd} >= ${n(op.dia)} THEN date_trunc('month', f) ELSE date_trunc('month', f) - interval '1 month' END)`
  if (periodo === 'semana') {
    // Cada ruta puede tener su propio día de inicio (op.porRuta); las demás usan el general
    const casos = Object.entries(op.porRuta || {})
    const dow = casos.length
      ? Prisma.sql`(CASE ruta ${Prisma.join(casos.map(([r, d]) => Prisma.sql`WHEN ${r} THEN ${n(d)}`), ' ')} ELSE ${n(op.diaSemana)} END)`
      : n(op.diaSemana)
    return Prisma.sql`(f - ((EXTRACT(DOW FROM f)::int - ${dow} + 7) % 7))`
  }
  if (periodo === 'quincena') return Prisma.sql`(CASE WHEN ${dd} >= ${n(op.dia + 15)} THEN date_trunc('month', f) + ${dias(op.dia + 14)}
    WHEN ${dd} >= ${n(op.dia)} THEN date_trunc('month', f) + ${dias(op.dia - 1)}
    ELSE date_trunc('month', f) - interval '1 month' + ${dias(op.dia + 14)} END)`
  if (periodo === 'mes') return Prisma.sql`(${mesIni} + ${dias(op.dia - 1)})`
  return Prisma.sql`(make_date(EXTRACT(YEAR FROM ${mesIni})::int, ((EXTRACT(MONTH FROM ${mesIni})::int - 1) / 2) * 2 + 1, ${n(op.dia)}))`
}

router.get('/grafica-rutas', auth, async (req, res) => {
  try {
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede ver la gráfica' })
    }
    const periodo = MAX_PERIODOS[req.query.periodo] ? req.query.periodo : 'semana'
    const n = Math.min(MAX_PERIODOS[periodo], Math.max(3, parseInt(req.query.n) || 12))
    const ds = parseInt(req.query.dia_semana)
    const op = {
      diaSemana: ds >= 0 && ds <= 6 ? ds : 1,
      dia: Math.min(periodo === 'quincena' ? 13 : 28, Math.max(1, parseInt(req.query.dia) || 1)),
      porRuta: {},
    }
    // rutas_semana = {"E":0,"B":6}: día en que empieza la semana de cada ruta
    // (cobradores que trabajan domingo–viernes, sábado–jueves…). Solo semanal.
    if (periodo === 'semana' && req.query.rutas_semana) {
      try {
        for (const [r, d] of Object.entries(JSON.parse(req.query.rutas_semana))) {
          const ruta = String(r).trim().toUpperCase().slice(0, 30), dia = parseInt(d)
          if (ruta && dia >= 0 && dia <= 6 && dia !== op.diaSemana) op.porRuta[ruta] = dia
        }
      } catch { /* parámetro inválido: se ignora */ }
    }
    const armarLista = o => {
      const actual = inicioPeriodo(fechaMexicoISO(), periodo, o)
      const lista = [actual]
      while (lista.length < n) lista.unshift(periodoAnterior(lista[0], periodo, o))
      // fin = día anterior al inicio del siguiente periodo
      return { semanas: lista, fines: lista.map(ini => sumarDiasISO(periodoSiguiente(ini, periodo, o), -1)), semana_actual: actual }
    }
    const general = armarLista(op)
    const lista = general.semanas, fines = general.fines, actual = general.semana_actual
    const porRuta = Object.fromEntries(Object.entries(op.porRuta).map(([r, d]) => [r, armarLista({ ...op, diaSemana: d })]))
    const desde = [lista[0], ...Object.values(porRuta).map(x => x.semanas[0])].sort()[0]
    const filas = await prisma.$queryRaw`
      WITH x AS (
        SELECT COALESCE(NULLIF(TRIM(UPPER(cl.ruta)), ''), 'SIN RUTA') AS ruta,
               (p.fecha_pago - interval '6 hours')::date AS f,
               p.monto_pago, p.id_cuenta
        FROM pagos p
        JOIN cuentas c ON c.id_cuenta = p.id_cuenta
        JOIN clientes cl ON cl.id_cliente = c.id_cliente
        WHERE p.fecha_pago >= ${inicioDiaMexico(desde)}
          AND p.tipo_pago::text NOT IN (${Prisma.join(TIPOS_PAGO_NO_COBRANZA)})
      )
      SELECT ruta,
             to_char(${sqlPeriodo(periodo, op)}, 'YYYY-MM-DD') AS semana,
             SUM(monto_pago)::float AS monto,
             COUNT(*)::int AS pagos,
             COUNT(DISTINCT id_cuenta)::int AS cuentas
      FROM x
      GROUP BY 1, 2
      ORDER BY 1, 2`
    // "semana(s)" se conserva como nombre de campo: es el inicio de cada periodo
    // por_ruta: periodos propios de las rutas con otro día de inicio (mismo número de periodos,
    // alineados por posición con los generales para sumar el total)
    // (se quitan los pedazos de periodo que quedan antes del primero de cada ruta)
    const validos = r => new Set((porRuta[r] || general).semanas)
    const filasOk = filas.filter(f => validos(f.ruta).has(f.semana))
    res.json({ periodo, dia_semana: op.diaSemana, dia: op.dia, semanas: lista, fines, semana_actual: actual, por_ruta: porRuta, filas: filasOk })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener la gráfica', detalle: error.message })
  }
})

router.get('/cobrador/resumen/:id_cobrador', auth, async (req, res) => {
  try {
    // Un cobrador solo puede ver su propio resumen
    const id_cobrador = req.usuario.rol === 'cobrador'
      ? req.usuario.id
      : parseInt(req.params.id_cobrador)
    const { fecha_inicio, fecha_fin } = req.query

    const { inicio, fin } = (fecha_inicio && fecha_fin)
      ? { inicio: inicioDiaMexico(fecha_inicio), fin: finDiaMexico(fecha_fin) }
      : semanaActual()

    const pagos = await prisma.pago.findMany({
      where: {
        id_cobrador,
        fecha_pago: { gte: inicio, lte: fin },
        detalles_corte: { none: {} }, // ya incluido en un corte cerrado: no se vuelve a mostrar
        tipo_pago: { notIn: TIPOS_PAGO_NO_COBRANZA }
      },
      include: {
        cliente: { select: { nombre: true } },
        cuenta:  { select: { numero_cuenta: true, folio_cuenta: true } },
        comision_cobrador: true,
        comprobante: { select: { id_comprobante: true } }
      },
      orderBy: { fecha_pago: 'asc' }
    })

    const total_cobrado = pagos.reduce((sum, p) => sum + parseFloat(p.monto_pago), 0)
    // Depositos directos: el cliente deposito a la empresa, el cobrador NO trae
    // ese dinero fisico. Cuentan para comision pero no para el efectivo a entregar.
    const total_deposito = pagos
      .filter(p => p.metodo_pago === 'deposito')
      .reduce((sum, p) => sum + parseFloat(p.monto_pago), 0)
    const total_efectivo = parseFloat((total_cobrado - total_deposito).toFixed(2))
    const total_comisiones = pagos.reduce(
      (sum, p) => sum + parseFloat(p.comision_cobrador?.comision_generada || 0), 0
    )

    const detalle = pagos.map(p => ({
      id_pago: p.id_pago,
      cliente: p.cliente.nombre,
      numero_cuenta: p.cuenta?.numero_cuenta || p.cuenta?.folio_cuenta || null,
      monto: parseFloat(p.monto_pago),
      comision_generada: parseFloat(p.comision_cobrador?.comision_generada || 0),
      saldo_nuevo: parseFloat(p.saldo_nuevo),
      fecha_pago: p.fecha_pago,
      origen_pago: p.origen_pago,
      metodo_pago: p.metodo_pago,
      tiene_comprobante: !!p.comprobante
    }))

    res.json({
      semana_inicio: inicio,
      semana_fin: fin,
      total_cobrado,
      total_deposito,
      total_efectivo,
      total_comisiones,
      cantidad_pagos: pagos.length,
      detalle
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener resumen', detalle: error.message })
  }
})

// 2. POST /api/cortes/cobrador/cerrar
// - Un cobrador solo puede cerrar SU propio corte, y queda "en_revision"
//   (el admin lo aprueba después).
// - Admin/supervisor cierra el de cualquiera y queda "cerrado" directo.
router.post('/cobrador/cerrar', auth, async (req, res) => {
  try {
    const esCobrador = req.usuario.rol === 'cobrador'
    const id_cobrador = esCobrador ? req.usuario.id : req.body.id_cobrador
    const { fecha_inicio, fecha_fin, total_depositado, observaciones } = req.body
    if (!id_cobrador) return res.status(400).json({ error: 'Falta id_cobrador' })

    const pagos = await prisma.pago.findMany({
      where: {
        id_cobrador,
        fecha_pago: {
          gte: new Date(fecha_inicio),
          lte: new Date(fecha_fin)
        },
        detalles_corte: { none: {} }, // no volver a cerrar pagos ya incluidos en otro corte
        tipo_pago: { notIn: TIPOS_PAGO_NO_COBRANZA }
      },
      include: { comision_cobrador: true }
    })

    if (pagos.length === 0) {
      return res.status(400).json({ error: 'No hay pagos nuevos para cerrar en este periodo (ya fueron incluidos en otro corte, o no hay pagos registrados).' })
    }

    const total_cobrado = pagos.reduce((sum, p) => sum + parseFloat(p.monto_pago), 0)
    const total_deposito = pagos
      .filter(p => p.metodo_pago === 'deposito')
      .reduce((sum, p) => sum + parseFloat(p.monto_pago), 0)
    const total_efectivo = parseFloat((total_cobrado - total_deposito).toFixed(2))
    const comision_total = pagos.reduce(
      (sum, p) => sum + parseFloat(p.comision_cobrador?.comision_generada || 0), 0
    )
    // La diferencia cuadra el EFECTIVO: lo que el cobrador cobro en efectivo vs
    // lo que entrego/deposito. Los depositos directos no entran (nunca los tuvo).
    const diferencia = parseFloat((total_efectivo - parseFloat(total_depositado)).toFixed(2))

    const corte = await prisma.corteCobrador.create({
      data: {
        id_cobrador,
        fecha_inicio: new Date(fecha_inicio),
        fecha_fin: new Date(fecha_fin),
        total_cobrado,
        total_deposito,
        total_depositado: parseFloat(total_depositado),
        diferencia,
        comision_total,
        estado_corte: esCobrador ? 'en_revision' : 'cerrado',
        cerrado_por: req.usuario.id,
        observaciones,
        detalles: {
          create: pagos.map(p => ({
            id_pago: p.id_pago,
            monto_pago: parseFloat(p.monto_pago),
            comision_generada: parseFloat(p.comision_cobrador?.comision_generada || 0)
          }))
        }
      },
      include: { detalles: true }
    })

    res.status(201).json({
      mensaje: esCobrador ? 'Corte entregado para revisión' : 'Corte cerrado exitosamente',
      corte,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al cerrar corte', detalle: error.message })
  }
})

// 3. GET /api/cortes/cobrador/historial/:id_cobrador
router.get('/cobrador/historial/:id_cobrador', auth, async (req, res) => {
  try {
    const id_cobrador = req.usuario.rol === 'cobrador'
      ? req.usuario.id
      : parseInt(req.params.id_cobrador)

    const cortes = await prisma.corteCobrador.findMany({
      where: { id_cobrador },
      include: {
        cobrador: { select: { nombre: true } },
        detalles: {
          include: {
            pago: {
              select: {
                fecha_pago: true, origen_pago: true, saldo_nuevo: true, metodo_pago: true,
                cliente: { select: { nombre: true } },
                cuenta: { select: { numero_cuenta: true, folio_cuenta: true } },
                comprobante: { select: { id_comprobante: true } }
              }
            }
          }
        }
      },
      orderBy: { created_at: 'desc' }
    })

    // quién lo cerró/entregó (nombre) para mostrarlo en el historial
    const idsCerrado = [...new Set(cortes.map(c => c.cerrado_por).filter(Boolean))]
    const usuarios = idsCerrado.length
      ? await prisma.usuario.findMany({ where: { id_usuario: { in: idsCerrado } }, select: { id_usuario: true, nombre: true, rol: true } })
      : []
    const mapaU = Object.fromEntries(usuarios.map(u => [u.id_usuario, u]))

    res.json(cortes.map(c => ({
      ...c,
      cerrado_por_nombre: c.cerrado_por ? (mapaU[c.cerrado_por]?.nombre || null) : null,
      cerrado_por_el_cobrador: c.cerrado_por === c.id_cobrador,
    })))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener historial', detalle: error.message })
  }
})

// 3b. PUT /api/cortes/cobrador/:id/aprobar — el admin aprueba un corte
// que el cobrador dejó "en_revision". Puede ajustar total_depositado y notas.
router.put('/cobrador/:id/aprobar', auth, async (req, res) => {
  try {
    // Solo el admin: el supervisor ahora audita a los cobradores (arqueos),
    // no debe poder dar por bueno el mismo dinero que revisa.
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede aprobar cortes' })
    }
    const id = parseInt(req.params.id)
    const corte = await prisma.corteCobrador.findUnique({ where: { id_corte_cobrador: id } })
    if (!corte) return res.status(404).json({ error: 'Corte no encontrado' })
    if (corte.estado_corte !== 'en_revision') {
      return res.status(400).json({ error: `El corte está "${corte.estado_corte}", no "en_revision"` })
    }

    const data = { estado_corte: 'cerrado' }
    if (req.body.total_depositado != null && req.body.total_depositado !== '') {
      const nuevoDepositado = parseFloat(req.body.total_depositado)
      const totalEfectivo = parseFloat((parseFloat(corte.total_cobrado) - parseFloat(corte.total_deposito)).toFixed(2))
      data.total_depositado = nuevoDepositado
      data.diferencia = parseFloat((totalEfectivo - nuevoDepositado).toFixed(2))
    }
    if (typeof req.body.observaciones === 'string') data.observaciones = req.body.observaciones

    const actualizado = await prisma.corteCobrador.update({ where: { id_corte_cobrador: id }, data })
    res.json({ mensaje: 'Corte aprobado', corte: actualizado })
  } catch (error) {
    res.status(500).json({ error: 'Error al aprobar corte', detalle: error.message })
  }
})

// 3c. DELETE /api/cortes/cobrador/:id — el admin reabre (borra) un corte.
// Los pagos quedan libres para incluirse en otro corte. No se puede si ya está "pagado".
router.delete('/cobrador/:id', auth, async (req, res) => {
  try {
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede reabrir cortes' })
    }
    const id = parseInt(req.params.id)
    const corte = await prisma.corteCobrador.findUnique({ where: { id_corte_cobrador: id } })
    if (!corte) return res.status(404).json({ error: 'Corte no encontrado' })
    if (corte.estado_corte === 'pagado') {
      return res.status(400).json({ error: 'No se puede reabrir un corte ya pagado' })
    }
    await prisma.$transaction([
      prisma.detalleCorteCorador.deleteMany({ where: { id_corte_cobrador: id } }),
      prisma.corteCobrador.delete({ where: { id_corte_cobrador: id } }),
    ])
    res.json({ mensaje: 'Corte reabierto — los pagos quedaron libres' })
  } catch (error) {
    res.status(500).json({ error: 'Error al reabrir corte', detalle: error.message })
  }
})

// ─────────────────────────────────────────
// CORTES VENDEDOR
// ─────────────────────────────────────────

// 4. GET /api/cortes/vendedor/pendientes
router.get('/vendedor/pendientes', auth, async (req, res) => {
  try {
    const recuperaciones = await prisma.recuperacionEnganche.findMany({
      where: { estado_corte: 'pendiente_corte' },
      include: {
        venta: {
          include: {
            vendedor:        { select: { id_usuario: true, nombre: true } },
            jefe_camioneta:  { select: { nombre: true } },
            cliente:         { select: { nombre: true } }
          }
        }
      },
      orderBy: { fecha_recuperacion: 'asc' }
    })

    // Agrupar por vendedor
    const porVendedor = {}
    for (const rec of recuperaciones) {
      const id_v = rec.id_vendedor
      if (!porVendedor[id_v]) {
        porVendedor[id_v] = {
          id_vendedor: id_v,
          nombre_vendedor: rec.venta.vendedor.nombre,
          total_a_pagar: 0,
          cantidad_recuperaciones: 0,
          recuperaciones: []
        }
      }
      porVendedor[id_v].total_a_pagar += parseFloat(rec.monto_neto_vendedor)
      porVendedor[id_v].cantidad_recuperaciones++
      porVendedor[id_v].recuperaciones.push({
        id_recuperacion: rec.id_recuperacion,
        cliente: rec.venta.cliente.nombre,
        jefe_camioneta: rec.venta.jefe_camioneta?.nombre || null,
        monto_recuperado: parseFloat(rec.monto_recuperado),
        comision_cobrador: parseFloat(rec.comision_cobrador),
        monto_neto_vendedor: parseFloat(rec.monto_neto_vendedor),
        fecha_recuperacion: rec.fecha_recuperacion
      })
    }

    res.json(Object.values(porVendedor))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener pendientes', detalle: error.message })
  }
})

// 5. POST /api/cortes/vendedor/pagar
router.post('/vendedor/pagar', auth, async (req, res) => {
  try {
    const { id_vendedor, tipo_corte, ids_recuperaciones } = req.body

    const ids = ids_recuperaciones.map(Number)

    const recuperaciones = await prisma.recuperacionEnganche.findMany({
      where: { id_recuperacion: { in: ids } }
    })

    const total_pagado = recuperaciones.reduce(
      (sum, r) => sum + parseFloat(r.monto_neto_vendedor), 0
    )

    const corte = await prisma.corteVendedor.create({
      data: {
        id_vendedor,
        tipo_corte,
        total_pagado,
        estado_corte: 'pagado',
        detalles: {
          create: recuperaciones.map(r => ({
            id_recuperacion: r.id_recuperacion,
            monto_pagado: parseFloat(r.monto_neto_vendedor)
          }))
        }
      },
      include: { detalles: true }
    })

    await prisma.recuperacionEnganche.updateMany({
      where: { id_recuperacion: { in: ids } },
      data: { estado_corte: 'pagado' }
    })

    res.status(201).json({ mensaje: 'Corte de vendedor registrado', corte })
  } catch (error) {
    res.status(500).json({ error: 'Error al pagar corte vendedor', detalle: error.message })
  }
})

// 6. GET /api/cortes/vendedor/historial/:id_vendedor
router.get('/vendedor/historial/:id_vendedor', auth, async (req, res) => {
  try {
    const id_vendedor = parseInt(req.params.id_vendedor)

    const cortes = await prisma.corteVendedor.findMany({
      where: { id_vendedor },
      include: {
        vendedor: { select: { nombre: true } },
        detalles: {
          include: {
            recuperacion: {
              include: {
                venta: {
                  include: { cliente: { select: { nombre: true } } }
                }
              }
            }
          }
        }
      },
      orderBy: { fecha_corte: 'desc' }
    })

    res.json(cortes)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener historial vendedor', detalle: error.message })
  }
})

module.exports = router
