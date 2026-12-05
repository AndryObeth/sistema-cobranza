const express = require('express')
const router  = express.Router()
const auth    = require('../middlewares/auth')
const { PrismaClient } = require('@prisma/client')
const prisma  = new PrismaClient()
const { DIAS_POR_FRECUENCIA, calcularSemanasAtraso, calcularEstadoPorAtraso } = require('../utils/atraso')

// ── Helpers ──────────────────────────────────────────────────────────────────

const SEMANAS_POR_PLAN = {
  un_mes:     4,
  dos_meses:  8,
  tres_meses: 12,
  largo_plazo: 52,
}

const LABEL_PLAN = {
  un_mes:     '1 mes',
  dos_meses:  '2 meses',
  tres_meses: '3 meses',
  largo_plazo: 'Largo plazo',
}

// Verifica si TODOS los productos de la venta soportan el plan solicitado
function planAplicaEnDetalles(detalles, nuevoPlan) {
  if (nuevoPlan === 'largo_plazo') return true
  if (nuevoPlan === 'un_mes')      return true // descuento fijo del 30%, no depende del producto
  if (nuevoPlan === 'dos_meses')   return detalles.every(d => d.producto_rel?.aplica_2_meses && d.producto_rel?.precio_2_meses)
  if (nuevoPlan === 'tres_meses')  return detalles.every(d => d.producto_rel?.aplica_3_meses && d.producto_rel?.precio_3_meses)
  return false
}

// Calcula el precio total para el nuevo plan sumando todos los productos
function calcularPrecioNuevoPlan(detalles, nuevoPlan, precio_original_total) {
  if (nuevoPlan === 'largo_plazo') return parseFloat(precio_original_total)
  if (nuevoPlan === 'un_mes')      return parseFloat(precio_original_total) * 0.70
  if (nuevoPlan === 'dos_meses')   return detalles.reduce((s, d) => s + parseFloat(d.producto_rel.precio_2_meses  || 0) * d.cantidad, 0)
  if (nuevoPlan === 'tres_meses')  return detalles.reduce((s, d) => s + parseFloat(d.producto_rel.precio_3_meses  || 0) * d.cantidad, 0)
  return 0
}

// Liquidación anticipada: una cuenta vendida a largo plazo (precio completo,
// sin descuento) puede liquidarse con el descuento de 1/2/3 meses si el
// cliente paga dentro de esa ventana de semanas desde el inicio de la cuenta
// — en vez de que el admin tenga que calcular y aplicar el descuento a mano
// (POST /:id/descuento) cada vez que esto pasa.
const TIERS_LIQUIDACION_ANTICIPADA = ['un_mes', 'dos_meses', 'tres_meses']

// En liquidación anticipada el tier de 3 meses es 20% exacto sobre el precio
// original — NO el precio_3_meses del producto, que es el pago semanal
// redondeado hacia arriba × 12 (ej. $3,500 → $240×12 = $2,880 en vez de
// $2,800). Cambios de plan y ventas nuevas a 3 meses siguen usando el del producto.
function precioLiquidacionAnticipada(detalles, tier, precio_original_total) {
  if (tier === 'tres_meses') return parseFloat(precio_original_total) * 0.80
  return calcularPrecioNuevoPlan(detalles, tier, precio_original_total)
}

function calcularElegibilidadLiquidacionAnticipada(cuenta, detalles) {
  if (cuenta.plan_inicial !== 'largo_plazo' || cuenta.nivel_reestructura !== 0) {
    return { elegible: false, motivo: 'Esta cuenta no aplica: no se vendió a largo plazo desde el inicio, o ya tuvo un cambio de plan.' }
  }
  if (['liquidada', 'cancelada'].includes(cuenta.estado_cuenta)) {
    return { elegible: false, motivo: `Esta cuenta ya está ${cuenta.estado_cuenta}.` }
  }

  const semanasTranscurridas = (Date.now() - new Date(cuenta.fecha_inicio).getTime()) / (7 * 24 * 60 * 60 * 1000)

  let tier = null
  for (const candidato of TIERS_LIQUIDACION_ANTICIPADA) {
    if (semanasTranscurridas <= SEMANAS_POR_PLAN[candidato]) { tier = candidato; break }
  }
  if (!tier) {
    return { elegible: false, motivo: `Ya pasaron más de ${SEMANAS_POR_PLAN.tres_meses} semanas desde el inicio de la cuenta — fuera del rango para descuento por liquidación anticipada.` }
  }
  if (!planAplicaEnDetalles(detalles, tier)) {
    return { elegible: false, motivo: `Los productos de esta venta no tienen precio configurado para el plan de ${LABEL_PLAN[tier]}.` }
  }

  const saldoActual        = parseFloat(cuenta.saldo_actual)
  const precioConDescuento = parseFloat(precioLiquidacionAnticipada(detalles, tier, cuenta.precio_original_total).toFixed(2))
  const descuentoMonto     = parseFloat((parseFloat(cuenta.precio_plan_actual) - precioConDescuento).toFixed(2))

  if (descuentoMonto <= 0) {
    return { elegible: false, motivo: 'No hay ahorro disponible: el precio con descuento no es menor al precio actual de la cuenta.' }
  }

  // Si el cliente ya abonó más de lo que debería bajo el plan con descuento
  // (caso raro, ej. enganche grande), el descuento se limita a lo que falta.
  const descuento       = Math.min(descuentoMonto, saldoActual)
  const monto_a_pagar_hoy = Math.max(0, parseFloat((saldoActual - descuento).toFixed(2)))

  return {
    elegible: true,
    tier,
    tier_label: LABEL_PLAN[tier],
    semanas_transcurridas: Math.round(semanasTranscurridas * 10) / 10,
    semanas_limite: SEMANAS_POR_PLAN[tier],
    precio_original: parseFloat(cuenta.precio_plan_actual),
    precio_con_descuento: precioConDescuento,
    saldo_actual: saldoActual,
    descuento,
    monto_a_pagar_hoy,
  }
}

// Devuelve el siguiente plan aplicable según la progresión del negocio
function siguientePlanAplicable(planActual, detalles) {
  const progresion = {
    un_mes:      ['dos_meses', 'tres_meses', 'largo_plazo'],
    dos_meses:   ['tres_meses', 'largo_plazo'],
    tres_meses:  ['largo_plazo'],
    largo_plazo: [],
  }
  for (const plan of (progresion[planActual] || [])) {
    if (planAplicaEnDetalles(detalles, plan)) return plan
  }
  return null
}

// Carga una cuenta con todos los datos necesarios para calcular el cambio de plan
async function cargarCuentaCompleta(id_cuenta) {
  return prisma.cuenta.findUnique({
    where: { id_cuenta },
    include: {
      cliente: { select: { nombre: true, numero_expediente: true } },
      venta: {
        include: {
          detalles: {
            include: {
              producto_rel: {
                select: {
                  aplica_2_meses: true, precio_2_meses: true,
                  aplica_3_meses: true, precio_3_meses: true,
                  abono_semanal_largo: true,
                }
              }
            }
          }
        }
      }
    }
  })
}

// ── 0. GET /api/cuentas/estado-cumplimiento/:id_cuenta ───────────────────────

router.get('/estado-cumplimiento/:id_cuenta', auth, async (req, res) => {
  try {
    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta: parseInt(req.params.id_cuenta) },
      select: {
        id_cuenta: true,
        frecuencia_pago: true,
        fecha_primer_cobro: true,
        fecha_ultimo_pago: true,
        estado_cuenta: true,
        saldo_actual: true,
      }
    })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })

    if (!cuenta.fecha_primer_cobro) {
      return res.json({
        id_cuenta: cuenta.id_cuenta,
        esta_al_corriente: null,
        fecha_proximo_pago: null,
        periodos_sin_pagar: 0,
      })
    }

    const dias = DIAS_POR_FRECUENCIA[cuenta.frecuencia_pago] || 7
    // Antes del primer pago regular, fecha_primer_cobro YA ES la fecha del
    // próximo pago esperado — no sumarle otro periodo (ver utils/atraso.js).
    let fechaProximo
    if (cuenta.fecha_ultimo_pago) {
      fechaProximo = new Date(cuenta.fecha_ultimo_pago)
      fechaProximo.setHours(0, 0, 0, 0)
      fechaProximo.setDate(fechaProximo.getDate() + dias)
    } else {
      fechaProximo = new Date(cuenta.fecha_primer_cobro)
      fechaProximo.setHours(0, 0, 0, 0)
    }

    const periodosSinPagar = calcularSemanasAtraso(cuenta, new Date())

    res.json({
      id_cuenta:          cuenta.id_cuenta,
      fecha_ultimo_pago:  cuenta.fecha_ultimo_pago,
      fecha_proximo_pago: fechaProximo,
      esta_al_corriente:  periodosSinPagar === 0,
      periodos_sin_pagar: periodosSinPagar,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al calcular cumplimiento', detalle: error.message })
  }
})

// ── 1. GET /api/cuentas/verificar-vencimientos ────────────────────────────────

router.get('/verificar-vencimientos', auth, async (req, res) => {
  try {
    const ahora = new Date()

    const cuentas = await prisma.cuenta.findMany({
      where: {
        estado_cuenta:  { in: ['activa', 'atraso', 'moroso'] },
        plan_actual:    { not: 'largo_plazo' },
        fecha_limite:   { lt: ahora },
      },
      include: {
        cliente: { select: { nombre: true, numero_expediente: true } },
        venta: {
          include: {
            detalles: {
              include: {
                producto_rel: {
                  select: {
                    aplica_2_meses: true, precio_2_meses: true,
                    aplica_3_meses: true, precio_3_meses: true,
                  }
                }
              }
            }
          }
        }
      },
      orderBy: { semanas_atraso: 'desc' }
    })

    const resultado = cuentas.map(c => {
      const detalles      = c.venta?.detalles || []
      const nuevoPlan     = siguientePlanAplicable(c.plan_actual, detalles)
      const totalAbonado  = parseFloat(c.precio_plan_actual) - parseFloat(c.saldo_actual)
      const precioNuevo   = nuevoPlan ? calcularPrecioNuevoPlan(detalles, nuevoPlan, c.precio_original_total) : null
      const nuevoSaldo    = nuevoPlan ? Math.max(0, precioNuevo - totalAbonado) : null

      return {
        id_cuenta:          c.id_cuenta,
        folio_cuenta:       c.folio_cuenta,
        cliente:            c.cliente,
        plan_actual:        c.plan_actual,
        semanas_atraso:     c.semanas_atraso,
        fecha_limite:       c.fecha_limite,
        saldo_actual:       parseFloat(c.saldo_actual),
        nuevo_plan_sugerido: nuevoPlan,
        precio_nuevo_plan:  precioNuevo,
        nuevo_saldo:        nuevoSaldo,
      }
    })

    res.json(resultado)
  } catch (error) {
    res.status(500).json({ error: 'Error al verificar vencimientos', detalle: error.message })
  }
})

// ── 2. POST /api/cuentas/:id/cambiar-plan ─────────────────────────────────────

router.post('/:id/cambiar-plan', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede cambiar el plan' })
    }

    const id_cuenta = parseInt(req.params.id)
    const { nuevo_plan } = req.body

    if (!nuevo_plan) return res.status(400).json({ error: 'Se requiere nuevo_plan' })

    const cuenta = await cargarCuentaCompleta(id_cuenta)
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })

    if (cuenta.estado_cuenta === 'liquidada' || cuenta.estado_cuenta === 'cancelada') {
      return res.status(400).json({ error: `No se puede cambiar el plan de una cuenta ${cuenta.estado_cuenta}` })
    }

    if (cuenta.plan_actual === 'largo_plazo') {
      return res.status(400).json({ error: 'El plan largo plazo es el último nivel y no puede cambiarse' })
    }

    const detalles = cuenta.venta?.detalles || []

    if (!planAplicaEnDetalles(detalles, nuevo_plan)) {
      return res.status(400).json({ error: `Los productos de esta venta no aplican para el plan ${LABEL_PLAN[nuevo_plan] || nuevo_plan}` })
    }

    const totalAbonado   = parseFloat(cuenta.precio_plan_actual) - parseFloat(cuenta.saldo_actual)
    const precioNuevoPlan = calcularPrecioNuevoPlan(detalles, nuevo_plan, cuenta.precio_original_total)
    const nuevoSaldo      = Math.max(0, parseFloat((precioNuevoPlan - totalAbonado).toFixed(2)))
    const nuevasSemanas   = SEMANAS_POR_PLAN[nuevo_plan] || 52
    const nuevaFechaLimite = new Date(Date.now() + nuevasSemanas * 7 * 24 * 60 * 60 * 1000)
    const nuevoEstado     = nuevoSaldo === 0 ? 'liquidada' : cuenta.estado_cuenta

    const hoyStr = new Date().toLocaleDateString('es-MX')
    const notaObs = `Plan cambiado de ${LABEL_PLAN[cuenta.plan_actual]} a ${LABEL_PLAN[nuevo_plan]} el ${hoyStr} por incumplimiento.`
    const obsActualizada = cuenta.observaciones
      ? `${cuenta.observaciones} | ${notaObs}`
      : notaObs

    const cuentaActualizada = await prisma.cuenta.update({
      where: { id_cuenta },
      data: {
        plan_actual:         nuevo_plan,
        precio_plan_actual:  precioNuevoPlan,
        saldo_actual:        nuevoSaldo,
        semanas_plazo:       nuevasSemanas,
        fecha_limite:        nuevaFechaLimite,
        beneficio_vigente:   false,
        nivel_reestructura:  cuenta.nivel_reestructura + 1,
        estado_cuenta:       nuevoEstado,
        observaciones:       obsActualizada,
      }
    })

    // Si quedó en $0, sincronizar estatus de la venta
    if (nuevoSaldo === 0) {
      await prisma.venta.update({
        where: { id_venta: cuenta.id_venta },
        data:  { estatus_venta: 'liquidada' }
      })
    }

    res.json({
      mensaje:        'Plan actualizado correctamente',
      plan_anterior:  cuenta.plan_actual,
      plan_nuevo:     nuevo_plan,
      precio_anterior: parseFloat(cuenta.precio_plan_actual),
      precio_nuevo:   precioNuevoPlan,
      saldo_anterior: parseFloat(cuenta.saldo_actual),
      saldo_nuevo:    nuevoSaldo,
      cuenta:         cuentaActualizada,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al cambiar plan', detalle: error.message })
  }
})

// ── 3. POST /api/cuentas/procesar-vencimientos ────────────────────────────────

router.post('/procesar-vencimientos', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede procesar vencimientos' })
    }

    const ahora = new Date()
    const cuentasVencidas = await prisma.cuenta.findMany({
      where: {
        estado_cuenta: { in: ['activa', 'atraso', 'moroso'] },
        plan_actual:   { not: 'largo_plazo' },
        fecha_limite:  { lt: ahora },
      },
      include: {
        venta: {
          include: {
            detalles: {
              include: {
                producto_rel: {
                  select: {
                    aplica_2_meses: true, precio_2_meses: true,
                    aplica_3_meses: true, precio_3_meses: true,
                  }
                }
              }
            }
          }
        }
      }
    })

    let procesadas = 0
    let omitidas   = 0
    const errores  = []

    for (const cuenta of cuentasVencidas) {
      const detalles  = cuenta.venta?.detalles || []
      const nuevoPlan = siguientePlanAplicable(cuenta.plan_actual, detalles)

      if (!nuevoPlan) { omitidas++; continue }

      try {
        const totalAbonado    = parseFloat(cuenta.precio_plan_actual) - parseFloat(cuenta.saldo_actual)
        const precioNuevoPlan = calcularPrecioNuevoPlan(detalles, nuevoPlan, cuenta.precio_original_total)
        const nuevoSaldo      = Math.max(0, parseFloat((precioNuevoPlan - totalAbonado).toFixed(2)))
        const nuevasSemanas   = SEMANAS_POR_PLAN[nuevoPlan] || 52
        const nuevaFechaLimite = new Date(Date.now() + nuevasSemanas * 7 * 24 * 60 * 60 * 1000)
        const nuevoEstado     = nuevoSaldo === 0 ? 'liquidada' : cuenta.estado_cuenta

        const hoyStr = new Date().toLocaleDateString('es-MX')
        const notaObs = `Plan cambiado de ${LABEL_PLAN[cuenta.plan_actual]} a ${LABEL_PLAN[nuevoPlan]} el ${hoyStr} por incumplimiento.`
        const obsActualizada = cuenta.observaciones ? `${cuenta.observaciones} | ${notaObs}` : notaObs

        await prisma.cuenta.update({
          where: { id_cuenta: cuenta.id_cuenta },
          data: {
            plan_actual:        nuevoPlan,
            precio_plan_actual: precioNuevoPlan,
            saldo_actual:       nuevoSaldo,
            semanas_plazo:      nuevasSemanas,
            fecha_limite:       nuevaFechaLimite,
            beneficio_vigente:  false,
            nivel_reestructura: cuenta.nivel_reestructura + 1,
            estado_cuenta:      nuevoEstado,
            observaciones:      obsActualizada,
          }
        })

        if (nuevoSaldo === 0) {
          await prisma.venta.update({
            where: { id_venta: cuenta.id_venta },
            data:  { estatus_venta: 'liquidada' }
          })
        }

        procesadas++
      } catch (e) {
        errores.push({ id_cuenta: cuenta.id_cuenta, error: e.message })
      }
    }

    res.json({ mensaje: 'Proceso completado', procesadas, omitidas, errores })
  } catch (error) {
    res.status(500).json({ error: 'Error al procesar vencimientos', detalle: error.message })
  }
})

// ── 3b. POST /api/cuentas/recalcular-atrasos ──────────────────────────────────
// Recalcula semanas_atraso/estado_cuenta por fecha para cuentas que no tuvieron
// movimiento reciente (nadie registró pago, así que pagos.js nunca las tocó).

router.post('/recalcular-atrasos', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede recalcular atrasos' })
    }

    const cuentas = await prisma.cuenta.findMany({
      where: {
        estado_cuenta:      { in: ['activa', 'atraso', 'moroso'] },
        fecha_primer_cobro: { not: null },
      },
      select: {
        id_cuenta: true, estado_cuenta: true, semanas_atraso: true,
        fecha_primer_cobro: true, fecha_ultimo_pago: true, frecuencia_pago: true,
      }
    })

    let actualizadas = 0
    const ahora = new Date()

    for (const cuenta of cuentas) {
      const semanasReales = calcularSemanasAtraso(cuenta, ahora)
      const estadoReal     = calcularEstadoPorAtraso(semanasReales)

      if (semanasReales === cuenta.semanas_atraso && estadoReal === cuenta.estado_cuenta) continue

      await prisma.cuenta.update({
        where: { id_cuenta: cuenta.id_cuenta },
        data:  { semanas_atraso: semanasReales, estado_cuenta: estadoReal }
      })
      actualizadas++
    }

    res.json({ mensaje: 'Recálculo completado', revisadas: cuentas.length, actualizadas })
  } catch (error) {
    res.status(500).json({ error: 'Error al recalcular atrasos', detalle: error.message })
  }
})

// ── 4. GET /api/cuentas/cliente/:id_cliente — cuentas activas de un cliente ───

router.get('/cliente/:id_cliente', auth, async (req, res) => {
  try {
    const cuentas = await prisma.cuenta.findMany({
      where: {
        id_cliente: parseInt(req.params.id_cliente),
        estado_cuenta: { in: ['activa', 'atraso', 'moroso'] }
      },
      select: {
        id_cuenta:      true,
        numero_cuenta:  true,
        folio_cuenta:   true,
        saldo_actual:   true,
        plan_actual:    true,
        estado_cuenta:  true,
      }
    })
    res.json(cuentas)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cuentas del cliente' })
  }
})

// ── 5. POST /api/cuentas/fusionar ─────────────────────────────────────────────

router.post('/fusionar', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede fusionar cuentas' })
    }

    const { id_cuenta_principal, id_cuentas_secundarias } = req.body

    if (!id_cuenta_principal || !Array.isArray(id_cuentas_secundarias) || id_cuentas_secundarias.length === 0) {
      return res.status(400).json({ error: 'Se requiere id_cuenta_principal y al menos una cuenta secundaria' })
    }

    // Cargar cuenta principal
    const principal = await prisma.cuenta.findUnique({
      where: { id_cuenta: parseInt(id_cuenta_principal) }
    })
    if (!principal) return res.status(404).json({ error: 'Cuenta principal no encontrada' })

    // Cargar cuentas secundarias y validar que sean del mismo cliente
    const secundarias = await prisma.cuenta.findMany({
      where: { id_cuenta: { in: id_cuentas_secundarias.map(Number) } }
    })

    const clienteDistinto = secundarias.find(c => c.id_cliente !== principal.id_cliente)
    if (clienteDistinto) {
      return res.status(400).json({ error: 'Todas las cuentas deben pertenecer al mismo cliente' })
    }

    const saldo_a_sumar = secundarias.reduce((s, c) => s + parseFloat(c.saldo_actual), 0)
    const nuevo_saldo   = parseFloat((parseFloat(principal.saldo_actual) + saldo_a_sumar).toFixed(2))

    const hoyStr  = new Date().toLocaleDateString('es-MX')
    const cuentasStr = secundarias.map(c => c.numero_cuenta || c.folio_cuenta).join(', ')
    const nota    = `Fusión el ${hoyStr}: se anexaron cuentas [${cuentasStr}] — saldo sumado: $${saldo_a_sumar.toFixed(2)}`
    const obsNueva = principal.observaciones ? `${principal.observaciones} | ${nota}` : nota

    await prisma.$transaction(async (tx) => {
      // Actualizar cuenta principal
      await tx.cuenta.update({
        where: { id_cuenta: principal.id_cuenta },
        data: {
          saldo_actual:  nuevo_saldo,
          saldo_inicial: parseFloat(principal.saldo_inicial) + saldo_a_sumar,
          observaciones: obsNueva,
        }
      })

      // Cancelar cuentas secundarias
      for (const sec of secundarias) {
        await tx.cuenta.update({
          where: { id_cuenta: sec.id_cuenta },
          data: {
            estado_cuenta:  'cancelada',
            saldo_actual:   0,
            observaciones:  `Fusionada con cuenta ${principal.numero_cuenta || principal.folio_cuenta} el ${hoyStr}`,
          }
        })
      }

      // Registrar pago de ajuste por fusión
      await tx.pago.create({
        data: {
          id_cuenta:             principal.id_cuenta,
          id_cliente:            principal.id_cliente,
          id_cobrador:           req.usuario.id,
          fecha_pago:            new Date(),
          monto_pago:            saldo_a_sumar,
          saldo_anterior:        parseFloat(principal.saldo_actual),
          saldo_nuevo:           nuevo_saldo,
          tipo_pago:             'pago_extra',
          monto_aplicado_saldo:  saldo_a_sumar,
          observaciones:         `Fusión: cuentas anexadas [${cuentasStr}]`,
          origen_pago:           'oficina',
        }
      })
    })

    res.json({
      mensaje:           'Cuentas fusionadas correctamente',
      saldo_anterior:    parseFloat(principal.saldo_actual),
      saldo_sumado:      saldo_a_sumar,
      saldo_nuevo:       nuevo_saldo,
      cuentas_canceladas: secundarias.length,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al fusionar cuentas', detalle: error.message })
  }
})

// ── 6. GET /api/cuentas/listado-simple ───────────────────────────────────────

router.get('/listado-simple', auth, async (req, res) => {
  try {
    const { orderBy = 'numero_cuenta' } = req.query

    // Determinar ordenamiento en DB (para campos simples)
    let dbOrderBy = {}
    if (orderBy === 'nombre_cliente') dbOrderBy = { cliente: { nombre: 'asc' } }
    else if (orderBy === 'saldo')     dbOrderBy = { saldo_actual: 'desc' }
    else if (orderBy === 'ultimo_pago') dbOrderBy = { fecha_ultimo_pago: 'desc' }
    // numero_cuenta se ordena en JS (es texto con formato "10-D", "2-D", etc.)

    const cuentas = await prisma.cuenta.findMany({
      where: { estado_cuenta: { in: ['activa', 'atraso', 'moroso'] } },
      select: {
        id_cuenta:        true,
        numero_cuenta:    true,
        folio_cuenta:     true,
        saldo_actual:     true,
        plan_actual:      true,
        estado_cuenta:    true,
        fecha_ultimo_pago: true,
        cliente: {
          select: { nombre: true, numero_expediente: true, ruta: true }
        }
      },
      orderBy: Object.keys(dbOrderBy).length ? dbOrderBy : undefined
    })

    let listado = cuentas.map(c => ({
      id_cuenta:          c.id_cuenta,
      numero_cuenta:      c.numero_cuenta || c.folio_cuenta,
      nombre_cliente:     c.cliente?.nombre || '',
      numero_expediente:  c.cliente?.numero_expediente || '',
      ruta:              c.cliente?.ruta || '',
      saldo_actual:       parseFloat(c.saldo_actual),
      plan_actual:        c.plan_actual,
      estado_cuenta:      c.estado_cuenta,
      fecha_ultimo_pago:  c.fecha_ultimo_pago,
    }))

    // Orden numérico por numero_cuenta ("2-D" < "10-D" < "100-D")
    if (orderBy === 'numero_cuenta') {
      const numPart = str => parseInt((str || '').replace(/\D.*/, ''), 10) || 0
      listado.sort((a, b) => numPart(a.numero_cuenta) - numPart(b.numero_cuenta))
    }

    res.json(listado)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener listado', detalle: error.message })
  }
})

// ── 7. POST /api/cuentas/:id/anexar ──────────────────────────────────────────

router.post('/:id/anexar', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede anexar cuentas' })
    }

    const id_cuenta_origen  = parseInt(req.params.id)
    const id_cuenta_destino = parseInt(req.body.id_cuenta_destino)

    if (!id_cuenta_destino || isNaN(id_cuenta_destino)) {
      return res.status(400).json({ error: 'Se requiere id_cuenta_destino' })
    }
    if (id_cuenta_origen === id_cuenta_destino) {
      return res.status(400).json({ error: 'La cuenta origen y destino no pueden ser la misma' })
    }

    const [origen, destino] = await Promise.all([
      prisma.cuenta.findUnique({
        where:   { id_cuenta: id_cuenta_origen },
        include: { cliente: { select: { nombre: true } } },
      }),
      prisma.cuenta.findUnique({
        where:   { id_cuenta: id_cuenta_destino },
        include: { cliente: { select: { nombre: true } } },
      }),
    ])

    if (!origen)  return res.status(404).json({ error: 'Cuenta origen no encontrada' })
    if (!destino) return res.status(404).json({ error: 'Cuenta destino no encontrada' })

    if (['liquidada', 'cancelada'].includes(origen.estado_cuenta)) {
      return res.status(400).json({ error: `La cuenta origen ya está ${origen.estado_cuenta}` })
    }
    if (['liquidada', 'cancelada'].includes(destino.estado_cuenta)) {
      return res.status(400).json({ error: `La cuenta destino está ${destino.estado_cuenta}` })
    }

    const saldo_transferido   = parseFloat(origen.saldo_actual)
    const nuevo_saldo_destino = parseFloat((parseFloat(destino.saldo_actual) + saldo_transferido).toFixed(2))

    const hoyStr    = new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })
    const numOrigen = origen.numero_cuenta  || origen.folio_cuenta
    const numDest   = destino.numero_cuenta || destino.folio_cuenta

    const notaDestino = `Anexo el ${hoyStr}: incorporado $${saldo_transferido.toFixed(2)} de cuenta ${numOrigen} (${origen.cliente.nombre})`
    const notaOrigen  = `Anexada a cuenta ${numDest} (${destino.cliente.nombre}) el ${hoyStr}. Saldo transferido: $${saldo_transferido.toFixed(2)}`

    await prisma.$transaction(async (tx) => {
      await tx.cuenta.update({
        where: { id_cuenta: id_cuenta_destino },
        data: {
          saldo_actual:  nuevo_saldo_destino,
          saldo_inicial: parseFloat(destino.saldo_inicial) + saldo_transferido,
          observaciones: destino.observaciones ? `${destino.observaciones} | ${notaDestino}` : notaDestino,
        },
      })

      await tx.cuenta.update({
        where: { id_cuenta: id_cuenta_origen },
        data: {
          estado_cuenta: 'cancelada',
          saldo_actual:  0,
          observaciones: notaOrigen,
        },
      })

      // Registrar entrada en historial de pagos de la cuenta destino
      await tx.pago.create({
        data: {
          id_cuenta:            id_cuenta_destino,
          id_cliente:           destino.id_cliente,
          id_cobrador:          req.usuario.id,
          fecha_pago:           new Date(),
          monto_pago:           saldo_transferido,
          saldo_anterior:       parseFloat(destino.saldo_actual),
          saldo_nuevo:          nuevo_saldo_destino,
          tipo_pago:            'pago_extra',
          monto_aplicado_saldo: saldo_transferido,
          observaciones:        `Anexo: cuenta ${numOrigen} (${origen.cliente.nombre}) — $${saldo_transferido.toFixed(2)}`,
          origen_pago:          'oficina',
        },
      })
    })

    res.json({
      mensaje:             'Cuenta anexada correctamente',
      cuenta_origen:       numOrigen,
      cuenta_destino:      numDest,
      saldo_transferido,
      saldo_nuevo_destino: nuevo_saldo_destino,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al anexar cuenta', detalle: error.message })
  }
})

// ── 7b. POST /api/cuentas/:id/descuento ──────────────────────────────────────
// Condona parte del saldo (ej. descuento por promoción, buena voluntad) sin
// que cuente como dinero cobrado — antes esto se hacía registrando un abono
// "de mentiras" y explicando el descuento en observaciones.

router.post('/:id/descuento', auth, async (req, res) => {
  try {
    // El supervisor audita cuentas (arqueos) — no debe poder mover saldos.
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede aplicar descuentos' })
    }

    const id_cuenta = parseInt(req.params.id)
    const { monto, motivo } = req.body
    const montoDescuento = parseFloat(monto)

    if (!montoDescuento || isNaN(montoDescuento) || montoDescuento <= 0) {
      return res.status(400).json({ error: 'El monto debe ser mayor a cero' })
    }
    if (!motivo || !motivo.trim()) {
      return res.status(400).json({ error: 'Se requiere el motivo del descuento' })
    }

    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta } })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    if (['liquidada', 'cancelada'].includes(cuenta.estado_cuenta)) {
      return res.status(400).json({ error: `Esta cuenta ya está ${cuenta.estado_cuenta}` })
    }

    const saldo_anterior = parseFloat(cuenta.saldo_actual)
    if (montoDescuento > saldo_anterior) {
      return res.status(400).json({
        error: `El descuento ($${montoDescuento.toFixed(2)}) no puede ser mayor al saldo actual ($${saldo_anterior.toFixed(2)})`
      })
    }

    const saldo_nuevo = parseFloat((saldo_anterior - montoDescuento).toFixed(2))
    const nuevo_estado = saldo_nuevo === 0 ? 'liquidada' : cuenta.estado_cuenta

    await prisma.$transaction(async (tx) => {
      await tx.pago.create({
        data: {
          id_cuenta,
          id_cliente:            cuenta.id_cliente,
          id_cobrador:           req.usuario.id,
          fecha_pago:            new Date(),
          monto_pago:            montoDescuento,
          saldo_anterior,
          saldo_nuevo,
          tipo_pago:             'descuento',
          monto_aplicado_saldo:  montoDescuento,
          observaciones:         motivo.trim(),
          origen_pago:           'oficina',
        }
      })

      await tx.cuenta.update({
        where: { id_cuenta },
        data: { saldo_actual: saldo_nuevo, estado_cuenta: nuevo_estado }
      })

      if (nuevo_estado === 'liquidada') {
        await tx.venta.update({
          where: { id_venta: cuenta.id_venta },
          data: { estatus_venta: 'liquidada' }
        })
      }
    })

    res.json({
      mensaje:        'Descuento aplicado correctamente',
      saldo_anterior,
      monto_descuento: montoDescuento,
      saldo_nuevo,
      estado_nuevo:   nuevo_estado,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al aplicar descuento', detalle: error.message })
  }
})

// ── 7b. Liquidación anticipada (cuenta vendida a largo plazo que paga rápido) ─

// GET /api/cuentas/:id/liquidacion-anticipada — ¿esta cuenta puede liquidarse
// ahora con el descuento de 1/2/3 meses? Lo puede consultar cualquier usuario
// que vea la cuenta (cobrador incluido), para mostrarle la opción sin tener
// que pedírselo al admin.
router.get('/:id/liquidacion-anticipada', auth, async (req, res) => {
  try {
    const id_cuenta = parseInt(req.params.id)
    const cuenta = await cargarCuentaCompleta(id_cuenta)
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    const detalles = cuenta.venta?.detalles || []
    res.json(calcularElegibilidadLiquidacionAnticipada(cuenta, detalles))
  } catch (error) {
    res.status(500).json({ error: 'Error al calcular liquidación anticipada', detalle: error.message })
  }
})

// POST /api/cuentas/:id/liquidar-anticipado — aplica la liquidación con
// descuento: registra el descuento y, si todavía falta efectivo por cobrar,
// el pago final que deja la cuenta en $0 — todo en una sola operación, sin
// que el admin tenga que calcularlo ni aplicarlo a mano.
router.post('/:id/liquidar-anticipado', auth, async (req, res) => {
  try {
    const id_cuenta = parseInt(req.params.id)
    const { idempotency_key, origen_pago, metodo_pago } = req.body

    if (idempotency_key) {
      const existente = await prisma.pago.findUnique({ where: { idempotency_key } })
      if (existente) return res.status(200).json({ mensaje: 'Liquidación ya registrada', pago: existente })
    }

    const cuenta = await cargarCuentaCompleta(id_cuenta)
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    const detalles = cuenta.venta?.detalles || []
    const calculo = calcularElegibilidadLiquidacionAnticipada(cuenta, detalles)
    if (!calculo.elegible) return res.status(400).json({ error: calculo.motivo })

    const fechaHoy = new Date()
    const metodo = metodo_pago === 'deposito' ? 'deposito' : 'efectivo'
    const notaDescuento = `Descuento por liquidación anticipada (plan ${calculo.tier_label}, ${calculo.semanas_transcurridas} semanas transcurridas de ${calculo.semanas_limite}).`
    const saldoTrasDescuento = parseFloat((calculo.saldo_actual - calculo.descuento).toFixed(2))

    const resultado = await prisma.$transaction(async tx => {
      const pagoDescuento = await tx.pago.create({
        data: {
          id_cuenta, id_cliente: cuenta.id_cliente, id_cobrador: req.usuario.id,
          fecha_pago: fechaHoy, monto_pago: calculo.descuento,
          saldo_anterior: calculo.saldo_actual, saldo_nuevo: saldoTrasDescuento,
          tipo_pago: 'descuento', origen_pago: origen_pago || 'domicilio',
          monto_aplicado_saldo: calculo.descuento, observaciones: notaDescuento,
          idempotency_key: idempotency_key || null,
        }
      })

      let pagoFinal = null
      if (calculo.monto_a_pagar_hoy > 0) {
        pagoFinal = await tx.pago.create({
          data: {
            id_cuenta, id_cliente: cuenta.id_cliente, id_cobrador: req.usuario.id,
            fecha_pago: fechaHoy, monto_pago: calculo.monto_a_pagar_hoy,
            saldo_anterior: saldoTrasDescuento, saldo_nuevo: 0,
            tipo_pago: 'liquidacion', origen_pago: origen_pago || 'domicilio',
            metodo_pago: metodo, monto_aplicado_saldo: calculo.monto_a_pagar_hoy,
          }
        })
        await tx.comisionCobrador.create({
          data: {
            id_pago: pagoFinal.id_pago, id_cobrador: req.usuario.id,
            monto_cobrado: calculo.monto_a_pagar_hoy,
            comision_generada: parseFloat((calculo.monto_a_pagar_hoy * 0.12).toFixed(2)),
          }
        })
      }

      await tx.cuenta.update({
        where: { id_cuenta },
        data: { saldo_actual: 0, estado_cuenta: 'liquidada', fecha_ultimo_pago: fechaHoy, semanas_atraso: 0 }
      })
      await tx.venta.update({ where: { id_venta: cuenta.id_venta }, data: { estatus_venta: 'liquidada' } })

      return { pagoDescuento, pagoFinal }
    })

    res.status(201).json({
      mensaje: `Cuenta liquidada con descuento de ${calculo.tier_label}`,
      tier: calculo.tier,
      tier_label: calculo.tier_label,
      descuento: calculo.descuento,
      monto_pagado: calculo.monto_a_pagar_hoy,
      pago_descuento: resultado.pagoDescuento,
      pago_final: resultado.pagoFinal,
    })
  } catch (error) {
    if (error.code === 'P2002' && error.meta?.target?.includes('idempotency_key') && req.body.idempotency_key) {
      const existente = await prisma.pago.findUnique({ where: { idempotency_key: req.body.idempotency_key } })
      if (existente) return res.status(200).json({ mensaje: 'Liquidación ya registrada', pago: existente })
    }
    res.status(500).json({ error: 'Error al liquidar la cuenta', detalle: error.message })
  }
})

// ── 8. POST /api/cuentas/:id/cancelar ────────────────────────────────────────

const MOTIVOS_CANCELACION = [
  'No cumplió con los pagos',
  'Cliente problemático',
  'Cliente se arrepintió',
  'Producto devuelto',
  'Domicilio no localizado',
  'Otro',
]

router.post('/:id/cancelar', auth, async (req, res) => {
  try {
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede cancelar cuentas' })
    }

    const id_cuenta = parseInt(req.params.id)
    const { motivo, notas, enviar_mp } = req.body

    if (!motivo || !motivo.trim()) {
      return res.status(400).json({ error: 'Se requiere un motivo de cancelación' })
    }

    const cuenta = await prisma.cuenta.findUnique({
      where:   { id_cuenta },
      include: {
        cliente: { select: { id_cliente: true, nombre: true, alias: true, telefono: true, municipio: true, colonia: true } },
        pagos:   { orderBy: { fecha_pago: 'desc' }, take: 1, select: { monto_pago: true, fecha_pago: true } },
      },
    })

    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })

    if (['liquidada', 'cancelada'].includes(cuenta.estado_cuenta)) {
      return res.status(400).json({ error: `La cuenta ya está ${cuenta.estado_cuenta}` })
    }

    const hoyStr     = new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })
    const motivoCompleto = notas?.trim()
      ? `${motivo} — ${notas.trim()}`
      : motivo
    const nota = `Cancelada el ${hoyStr} por: ${motivoCompleto}. Saldo pendiente al cancelar: $${parseFloat(cuenta.saldo_actual).toFixed(2)}`
    const obsActualizada = cuenta.observaciones
      ? `${cuenta.observaciones} | ${nota}`
      : nota

    await prisma.$transaction(async (tx) => {
      await tx.cuenta.update({
        where: { id_cuenta },
        data: {
          estado_cuenta: 'cancelada',
          observaciones: obsActualizada,
        },
      })

      await tx.venta.update({
        where: { id_venta: cuenta.id_venta },
        data:  { estatus_venta: 'cancelada', motivo_cancelacion: motivoCompleto },
      })

      // Mandar a MP (lista negra / mala paga) con su último saldo y abono
      if (enviar_mp) {
        const ultimoPago = cuenta.pagos[0]
        const numCuenta  = cuenta.numero_cuenta || cuenta.folio_cuenta
        const abonoStr   = ultimoPago
          ? `$${parseFloat(ultimoPago.monto_pago).toFixed(2)} el ${new Date(ultimoPago.fecha_pago).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })}`
          : 'sin abonos'
        await tx.listaNegra.create({
          data: {
            nombre:        cuenta.cliente.nombre,
            alias:         cuenta.cliente.alias,
            telefono:      cuenta.cliente.telefono,
            municipio:     cuenta.cliente.municipio,
            colonia:       cuenta.cliente.colonia,
            motivo:        motivoCompleto,
            observaciones: `Cuenta ${numCuenta} cancelada el ${hoyStr}. Saldo pendiente: $${parseFloat(cuenta.saldo_actual).toFixed(2)}. Último abono: ${abonoStr}`,
            id_cliente:         cuenta.cliente.id_cliente,
            numero_cuenta:      numCuenta,
            saldo_pendiente:    cuenta.saldo_actual,
            ultimo_abono_monto: ultimoPago?.monto_pago ?? null,
            ultimo_abono_fecha: ultimoPago?.fecha_pago ?? null,
            id_usuario_registro: req.usuario.id,
          },
        })
      }
    })

    res.json({
      mensaje:         enviar_mp ? 'Cuenta cancelada y enviada a MP' : 'Cuenta cancelada correctamente',
      motivo:          motivoCompleto,
      saldo_al_cancelar: parseFloat(cuenta.saldo_actual),
      enviada_mp:      !!enviar_mp,
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al cancelar cuenta', detalle: error.message })
  }
})

// ─────────────────────────────────────────────────────────────────────────
// Primera visita del supervisor: control de calidad antes de que una cuenta
// nueva sea visible/cobrable para el cobrador. Dos filtros en cadena:
//   pendiente_visita -> (supervisor) -> en_revision_admin -> (admin) -> aprobada
// Rechazar en cualquiera de los dos pasos cancela la cuenta y la venta,
// igual que POST /cuentas/:id/cancelar.
// ─────────────────────────────────────────────────────────────────────────

// El supervisor es el PRIMER filtro (primera visita); el segundo visto bueno
// (activar la cuenta o regresarla) es exclusivo del administrador — antes
// ambos endpoints aceptaban a los dos roles y el supervisor podía darse a sí
// mismo el segundo visto bueno, saltándose el filtro doble.
const puedeVisitar      = (rol) => ['administrador', 'supervisor_cobranza'].includes(rol)
const puedeAprobarFinal = (rol) => rol === 'administrador'

// abono_semanal siempre guarda la base SEMANAL (así lo trata calcPagoPeriodico
// en Cobranza.jsx) — para comparar contra lo que de verdad se cobra por
// periodo hay que multiplicarlo según la frecuencia, igual que allá.
const MULTIPLICADOR_FRECUENCIA = { semanal: 1, quincenal: 2, mensual: 4, dos_meses: 8 }

// Calcula las alertas automáticas de una cuenta: cuántas otras cuentas
// activas tiene el mismo cliente, y si el abono quedó por debajo de lo
// sugerido (mismo cálculo que abono_semanal_sugerido en Ventas.jsx),
// ambos ya expresados en el monto real por periodo, no semanal.
async function calcularAlertas(cuenta) {
  const otrasCuentasActivas = await prisma.cuenta.count({
    where: {
      id_cliente: cuenta.id_cliente,
      id_cuenta:  { not: cuenta.id_cuenta },
      estado_cuenta: { in: ['activa', 'atraso', 'moroso'] },
    }
  })
  const semanas = cuenta.semanas_plazo || 1
  const multiplicador = MULTIPLICADOR_FRECUENCIA[cuenta.frecuencia_pago] || 1
  const abonoSemanalSugerido = Math.max(100, Math.ceil(parseFloat(cuenta.precio_plan_actual) / semanas))
  const abonoSemanalCapturado = cuenta.abono_semanal ? parseFloat(cuenta.abono_semanal) : abonoSemanalSugerido
  const abono_sugerido = abonoSemanalSugerido * multiplicador
  const abono_actual   = abonoSemanalCapturado * multiplicador
  return {
    otras_cuentas_activas: otrasCuentasActivas,
    cliente_con_varias_cuentas: otrasCuentasActivas > 0,
    abono_sugerido,
    abono_actual,
    abono_bajo: abono_actual < abono_sugerido * 0.85,
  }
}

const INCLUDE_VERIFICACION = {
  cliente: true,
  venta: {
    include: {
      vendedor: { select: { nombre: true } },
      detalles: { select: { producto: true, cantidad: true, precio_final_unitario: true } },
    }
  },
  supervisor_visita: { select: { nombre: true } },
  admin_aprobacion:  { select: { nombre: true } },
}

// GET /api/cuentas/verificacion/conteo — para el badge del menú (liviano, sin alertas)
router.get('/verificacion/conteo', auth, async (req, res) => {
  try {
    if (!puedeVisitar(req.usuario.rol)) return res.json({ pendientes_visita: 0, pendientes_aprobacion: 0 })
    const pendientes_visita = await prisma.cuenta.count({ where: { estado_verificacion: 'pendiente_visita' } })
    // El conteo de "por aprobar" es del segundo filtro, exclusivo del admin —
    // el supervisor solo ve su propia cola (primera visita).
    const pendientes_aprobacion = puedeAprobarFinal(req.usuario.rol)
      ? await prisma.cuenta.count({ where: { estado_verificacion: 'en_revision_admin' } })
      : 0
    res.json({ pendientes_visita, pendientes_aprobacion })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener el conteo', detalle: error.message })
  }
})

// GET /api/cuentas/verificacion/pendientes-visita — cola del supervisor
router.get('/verificacion/pendientes-visita', auth, async (req, res) => {
  try {
    if (!puedeVisitar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const cuentas = await prisma.cuenta.findMany({
      where: { estado_verificacion: 'pendiente_visita' },
      include: INCLUDE_VERIFICACION,
      orderBy: { fecha_inicio: 'asc' },
    })
    const conAlertas = await Promise.all(cuentas.map(async c => ({ ...c, alertas: await calcularAlertas(c) })))
    res.json(conAlertas)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cuentas pendientes de visita', detalle: error.message })
  }
})

// GET /api/cuentas/verificacion/pendientes-aprobacion — cola del segundo visto bueno
router.get('/verificacion/pendientes-aprobacion', auth, async (req, res) => {
  try {
    if (!puedeAprobarFinal(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const cuentas = await prisma.cuenta.findMany({
      where: { estado_verificacion: 'en_revision_admin' },
      include: INCLUDE_VERIFICACION,
      orderBy: { fecha_primera_visita: 'asc' },
    })
    const conAlertas = await Promise.all(cuentas.map(async c => ({ ...c, alertas: await calcularAlertas(c) })))
    res.json(conAlertas)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cuentas pendientes de aprobación', detalle: error.message })
  }
})

// POST /api/cuentas/:id/verificacion/visitar — primer filtro (supervisor)
router.post('/:id/verificacion/visitar', auth, async (req, res) => {
  try {
    if (!puedeVisitar(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const id_cuenta = parseInt(req.params.id)
    const { aprobar, notas } = req.body

    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta } })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    if (cuenta.estado_verificacion !== 'pendiente_visita') {
      // No hay idempotency_key aquí (a diferencia de /pagos y /visitas) — con
      // señal mala, la respuesta se puede perder después de guardar y el
      // cliente reintenta creyendo que falló. Si el estado actual es
      // justo el que ESTA llamada habría producido, es casi seguro ese
      // reintento: se responde 200 en vez de 400 para no ensuciar la cola
      // offline con un "error" que en realidad ya se guardó bien.
      const yaQuedoIgual = (aprobar && cuenta.estado_verificacion === 'en_revision_admin')
        || (!aprobar && cuenta.estado_verificacion === 'rechazada')
      if (yaQuedoIgual) return res.json({ mensaje: 'Esta visita ya se había registrado', cuenta })
      return res.status(400).json({ error: 'Esta cuenta ya no está pendiente de primera visita' })
    }

    if (aprobar) {
      const actualizada = await prisma.cuenta.update({
        where: { id_cuenta },
        data: {
          estado_verificacion:  'en_revision_admin',
          notas_primera_visita: notas || null,
          id_supervisor_visita: req.usuario.id,
          fecha_primera_visita: new Date(),
        }
      })
      return res.json({ mensaje: 'Visita registrada — enviada a aprobación final', cuenta: actualizada })
    }

    if (!notas?.trim()) return res.status(400).json({ error: 'Se requiere el motivo del rechazo' })
    const hoyStr = new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })
    const nota = `Rechazada en primera visita el ${hoyStr} por: ${notas.trim()}`
    const obsActualizada = cuenta.observaciones ? `${cuenta.observaciones} | ${nota}` : nota

    await prisma.$transaction([
      prisma.cuenta.update({
        where: { id_cuenta },
        data: {
          estado_cuenta: 'cancelada',
          estado_verificacion: 'rechazada',
          observaciones: obsActualizada,
          notas_primera_visita: notas.trim(),
          id_supervisor_visita: req.usuario.id,
          fecha_primera_visita: new Date(),
        }
      }),
      prisma.venta.update({
        where: { id_venta: cuenta.id_venta },
        data:  { estatus_venta: 'cancelada', motivo_cancelacion: nota },
      }),
    ])
    res.json({ mensaje: 'Cuenta rechazada y cancelada' })
  } catch (error) {
    res.status(500).json({ error: 'Error al registrar la visita', detalle: error.message })
  }
})

// POST /api/cuentas/:id/verificacion/aprobar-final — segundo visto bueno (admin)
router.post('/:id/verificacion/aprobar-final', auth, async (req, res) => {
  try {
    if (!puedeAprobarFinal(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const id_cuenta = parseInt(req.params.id)
    const { aprobar, notas } = req.body

    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta } })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    if (cuenta.estado_verificacion !== 'en_revision_admin') {
      // Mismo criterio que en /visitar: un reintento sin idempotency_key por
      // respuesta perdida no debe verse como error si el estado ya es el
      // que esta llamada habría dejado.
      const yaQuedoIgual = (aprobar && cuenta.estado_verificacion === 'aprobada')
        || (!aprobar && cuenta.estado_verificacion === 'rechazada')
      if (yaQuedoIgual) return res.json({ mensaje: 'Esta aprobación ya se había registrado', cuenta })
      return res.status(400).json({ error: 'Esta cuenta no está pendiente de aprobación final' })
    }

    if (aprobar) {
      const actualizada = await prisma.cuenta.update({
        where: { id_cuenta },
        data: {
          estado_verificacion:    'aprobada',
          notas_aprobacion_admin: notas || null,
          id_admin_aprobacion:    req.usuario.id,
          fecha_aprobacion:       new Date(),
        }
      })
      return res.json({ mensaje: 'Cuenta aprobada — ya es visible para el cobrador', cuenta: actualizada })
    }

    if (!notas?.trim()) return res.status(400).json({ error: 'Se requiere el motivo del rechazo' })
    const hoyStr = new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })
    const nota = `Rechazada en aprobación final el ${hoyStr} por: ${notas.trim()}`
    const obsActualizada = cuenta.observaciones ? `${cuenta.observaciones} | ${nota}` : nota

    await prisma.$transaction([
      prisma.cuenta.update({
        where: { id_cuenta },
        data: {
          estado_cuenta: 'cancelada',
          estado_verificacion: 'rechazada',
          observaciones: obsActualizada,
          notas_aprobacion_admin: notas.trim(),
          id_admin_aprobacion: req.usuario.id,
          fecha_aprobacion: new Date(),
        }
      }),
      prisma.venta.update({
        where: { id_venta: cuenta.id_venta },
        data:  { estatus_venta: 'cancelada', motivo_cancelacion: nota },
      }),
    ])
    res.json({ mensaje: 'Cuenta rechazada y cancelada' })
  } catch (error) {
    res.status(500).json({ error: 'Error al registrar la aprobación', detalle: error.message })
  }
})

// POST /api/cuentas/:id/verificacion/regresar — admin la regresa al supervisor
router.post('/:id/verificacion/regresar', auth, async (req, res) => {
  try {
    if (!puedeAprobarFinal(req.usuario.rol)) return res.status(403).json({ error: 'No autorizado' })
    const id_cuenta = parseInt(req.params.id)
    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta } })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    if (cuenta.estado_verificacion !== 'en_revision_admin') {
      if (cuenta.estado_verificacion === 'pendiente_visita') {
        return res.json({ mensaje: 'Esta cuenta ya se había regresado al supervisor', cuenta })
      }
      return res.status(400).json({ error: 'Esta cuenta no está pendiente de aprobación final' })
    }
    const actualizada = await prisma.cuenta.update({
      where: { id_cuenta },
      data:  { estado_verificacion: 'pendiente_visita' },
    })
    res.json({ mensaje: 'Cuenta regresada al supervisor', cuenta: actualizada })
  } catch (error) {
    res.status(500).json({ error: 'Error al regresar la cuenta', detalle: error.message })
  }
})

module.exports = router
