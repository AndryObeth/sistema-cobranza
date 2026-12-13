const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const { PrismaClient } = require('@prisma/client')
const prisma = new PrismaClient()
const { calcularSemanasAtraso, calcularEstadoPorAtraso } = require('../utils/atraso')

// GET /api/pagos/cartera/:id_cobrador — cartera del cobrador
router.get('/cartera/:id_cobrador', auth, async (req, res) => {
  try {
    const cuentas = await prisma.cuenta.findMany({
      where: {
        estado_cuenta: { in: ['activa', 'atraso', 'moroso'] },
        estado_verificacion: 'aprobada',
        venta: { id_cobrador: parseInt(req.params.id_cobrador) }
      },
      include: {
        cliente: { select: {
          id_cliente: true, numero_expediente: true, nombre: true, alias: true,
          telefono: true, municipio: true, colonia: true, direccion: true,
          referencias: true, ruta: true, estado_cliente: true, nivel_riesgo: true,
          observaciones_generales: true, latitud: true, longitud: true,
          plus_code: true, dia_cobranza: true, activo: true,
          ubicaciones: { where: { es_principal: true, activo: true }, take: 1,
            select: { latitud: true, longitud: true, plus_code: true } }
        }},
        venta: { include: { detalles: true } }
      },
      orderBy: { semanas_atraso: 'desc' }
    })
    res.json(cuentas)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cartera', detalle: error.message })
  }
})

// GET /api/pagos/cuenta/:id_cuenta — detalle de una cuenta
router.get('/cuenta/:id_cuenta', auth, async (req, res) => {
  try {
    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta: parseInt(req.params.id_cuenta) },
      include: {
        cliente: { select: {
          id_cliente: true, numero_expediente: true, nombre: true, alias: true,
          telefono: true, municipio: true, colonia: true, direccion: true,
          referencias: true, ruta: true, estado_cliente: true, nivel_riesgo: true,
          observaciones_generales: true, latitud: true, longitud: true,
          plus_code: true, dia_cobranza: true, activo: true,
        }},
        venta: { include: {
          // producto_rel: necesario para que el frontend pueda calcular la
          // elegibilidad de liquidación anticipada sin conexión (replica la
          // lógica de cuentas.js con los datos ya cacheados por la PWA).
          detalles: { include: { producto_rel: { select: {
            aplica_2_meses: true, precio_2_meses: true, aplica_3_meses: true, precio_3_meses: true,
          } } } },
          vendedor: { select: { nombre: true } }, jefe_camioneta: { select: { nombre: true } },
        } },
        pagos: {
          orderBy: { fecha_pago: 'desc' },
          take: 10,
          include: { cobrador: true, comprobante: { select: { id_comprobante: true } } }
        }
      }
    })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })
    res.json(cuenta)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cuenta' })
  }
})

// GET /api/pagos/todas-cuentas — todas las cuentas activas (para admin/cobrador)
router.get('/todas-cuentas', auth, async (req, res) => {
  try {
    // Cuentas nuevas que todavía no pasan la primera visita del supervisor +
    // segundo visto bueno del admin no se muestran aquí (ni a cobradores ni a
    // nadie más) — solo aparecen en la cola dedicada de /cuentas/verificacion.
    const where = { estado_cuenta: { in: ['activa', 'atraso', 'moroso'] }, estado_verificacion: 'aprobada' }
    // El supervisor solo hace primera visita (ver /cuentas/verificacion) — no
    // debe ver la cartera general. Si no tiene rutas asignadas, no ve nada
    // (antes, sin rutas, veía TODO por el && rutas.length; ahora el filtro se
    // aplica siempre para estos dos roles y un arreglo vacío no matchea nada).
    if (['cobrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      where.cliente = { ruta: { in: req.usuario.rutas_asignadas || [] } }
    }
    const cuentas = await prisma.cuenta.findMany({
      where,
      include: {
        cliente: { select: {
          id_cliente: true, numero_expediente: true, nombre: true, alias: true,
          telefono: true, municipio: true, colonia: true, direccion: true,
          referencias: true, ruta: true, estado_cliente: true, nivel_riesgo: true,
          observaciones_generales: true, latitud: true, longitud: true,
          plus_code: true, dia_cobranza: true, activo: true,
          ubicaciones: { where: { es_principal: true, activo: true }, take: 1,
            select: { latitud: true, longitud: true, plus_code: true } }
        }},
        venta: { include: {
          vendedor: true, cobrador: true, jefe_camioneta: { select: { nombre: true } },
          // Datos de la compra para el ticket y la ficha de la parada en el
          // modo ruta (también funciona offline: este endpoint es el que
          // cachea la PWA). producto_rel: para que el frontend calcule la
          // elegibilidad de liquidación anticipada sin conexión.
          detalles: { select: {
            producto: true, cantidad: true, precio_final_unitario: true,
            producto_rel: { select: {
              aplica_2_meses: true, precio_2_meses: true, aplica_3_meses: true, precio_3_meses: true,
            } },
          } },
        } },
        // Último abono real (fecha + monto) para la ficha de la parada en
        // modo ruta — fecha_ultimo_pago ya está en la cuenta, pero no el monto.
        pagos: { orderBy: { fecha_pago: 'desc' }, take: 1, select: { fecha_pago: true, monto_pago: true } },
      },
      orderBy: { semanas_atraso: 'desc' }
    })
    res.json(cuentas)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cuentas' })
  }
})

// GET /api/pagos/por-fecha?fecha=YYYY-MM-DD
router.get('/por-fecha', auth, async (req, res) => {
  try {
    const { fecha } = req.query
    if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      return res.status(400).json({ error: 'Se requiere fecha en formato YYYY-MM-DD' })
    }
    // México City es UTC-6 permanente desde nov 2022 (eliminó horario de verano)
    const inicio = new Date(fecha + 'T00:00:00.000-06:00')
    const fin    = new Date(fecha + 'T23:59:59.999-06:00')

    // Ajustes administrativos (fusión/anexo de cuentas, enganche inicial al
    // vender) no son cobranza real — no deben aparecer en cobros por fecha.
    const where = { fecha_pago: { gte: inicio, lte: fin }, tipo_pago: { notIn: ['pago_extra', 'enganche_inicial', 'descuento', 'abono_no_reportado', 'ajuste_faltante'] } }
    if (req.usuario.rol === 'cobrador') where.id_cobrador = req.usuario.id

    const pagos = await prisma.pago.findMany({
      where,
      include: {
        cuenta: { include: { cliente: { select: { nombre: true, numero_expediente: true } } } },
        cobrador: { select: { nombre: true } },
        comprobante: { select: { id_comprobante: true } }
      },
      orderBy: { fecha_pago: 'asc' }
    })

    const total = pagos.reduce((s, p) => s + parseFloat(p.monto_pago), 0)

    const porCobrador = {}
    pagos.forEach(p => {
      const nombre = p.cobrador?.nombre || 'Sin cobrador'
      if (!porCobrador[nombre]) porCobrador[nombre] = { total: 0, cantidad: 0 }
      porCobrador[nombre].total    += parseFloat(p.monto_pago)
      porCobrador[nombre].cantidad += 1
    })

    res.json({
      fecha,
      total:    parseFloat(total.toFixed(2)),
      cantidad: pagos.length,
      por_cobrador: Object.entries(porCobrador)
        .map(([nombre, d]) => ({ nombre, total: parseFloat(d.total.toFixed(2)), cantidad: d.cantidad }))
        .sort((a, b) => b.total - a.total),
      pagos: pagos.map(p => ({
        id_pago:           p.id_pago,
        fecha_pago:        p.fecha_pago,
        monto_pago:        parseFloat(p.monto_pago),
        tipo_pago:         p.tipo_pago,
        origen_pago:       p.origen_pago,
        metodo_pago:       p.metodo_pago,
        tiene_comprobante: !!p.comprobante,
        cliente_nombre:    p.cuenta?.cliente?.nombre,
        numero_expediente: p.cuenta?.cliente?.numero_expediente,
        cobrador_nombre:   p.cobrador?.nombre || '—',
      }))
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener pagos por fecha', detalle: error.message })
  }
})

// GET /api/pagos/:id/comprobante — imagen del comprobante de deposito (binario)
router.get('/:id/comprobante', auth, async (req, res) => {
  try {
    const comp = await prisma.comprobantePago.findUnique({
      where: { id_pago: parseInt(req.params.id) },
      select: { imagen: true },
    })
    if (!comp?.imagen) return res.status(404).json({ error: 'Sin comprobante' })
    const match = comp.imagen.match(/^data:(.+);base64,(.+)$/)
    if (!match) return res.status(500).json({ error: 'Formato inválido' })
    const [, mimeType, base64Data] = match
    res.setHeader('Content-Type', mimeType)
    res.setHeader('Cache-Control', 'private, max-age=86400')
    res.send(Buffer.from(base64Data, 'base64'))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener comprobante' })
  }
})

// GET /api/pagos/comentarios — pagos con observaciones del cobrador, para admin/supervisor
router.get('/comentarios', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para ver comentarios de pagos' })
    }

    // Ajustes administrativos (enganche inicial, fusión/anexo, descuento)
    // siempre traen una observación automática — no son comentarios reales
    // del cobrador en campo, solo generan ruido en este panel.
    const filtroConComentario = {
      NOT: [{ observaciones: null }, { observaciones: '' }],
      tipo_pago: { notIn: ['enganche_inicial', 'pago_extra', 'descuento', 'abono_no_reportado', 'ajuste_faltante'] }
    }

    const [no_leidos, comentarios] = await Promise.all([
      prisma.pago.count({ where: { ...filtroConComentario, observacion_leida: false } }),
      prisma.pago.findMany({
        where: filtroConComentario,
        include: {
          cuenta: { select: { numero_cuenta: true, folio_cuenta: true } },
          cliente: { select: { nombre: true } },
          cobrador: { select: { nombre: true } }
        },
        orderBy: { fecha_pago: 'desc' },
        take: 50
      })
    ])

    res.json({
      no_leidos,
      comentarios: comentarios.map(p => ({
        id_pago: p.id_pago,
        id_cuenta: p.id_cuenta,
        cliente: p.cliente.nombre,
        numero_cuenta: p.cuenta?.numero_cuenta || p.cuenta?.folio_cuenta || null,
        cobrador: p.cobrador?.nombre || '—',
        monto: parseFloat(p.monto_pago),
        observaciones: p.observaciones,
        observacion_leida: p.observacion_leida,
        fecha_pago: p.fecha_pago
      }))
    })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener comentarios', detalle: error.message })
  }
})

// PUT /api/pagos/comentarios/marcar-todos-leidos
router.put('/comentarios/marcar-todos-leidos', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción' })
    }
    await prisma.pago.updateMany({
      where: { NOT: [{ observaciones: null }, { observaciones: '' }], observacion_leida: false },
      data: { observacion_leida: true }
    })
    res.json({ mensaje: 'Comentarios marcados como leídos' })
  } catch (error) {
    res.status(500).json({ error: 'Error al marcar comentarios', detalle: error.message })
  }
})

// PUT /api/pagos/:id/marcar-leido
router.put('/:id/marcar-leido', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción' })
    }
    await prisma.pago.update({
      where: { id_pago: parseInt(req.params.id) },
      data: { observacion_leida: true }
    })
    res.json({ mensaje: 'Comentario marcado como leído' })
  } catch (error) {
    res.status(500).json({ error: 'Error al marcar comentario', detalle: error.message })
  }
})

// PUT /api/pagos/cuenta/:id/frecuencia — actualizar frecuencia y horario
router.put('/cuenta/:id/frecuencia', auth, async (req, res) => {
  try {
    const id_cuenta = parseInt(req.params.id)
    const { fecha_primer_cobro, horario_preferido, frecuencia_pago, numero_cuenta, dias_fijos_mes, abono_semanal } = req.body

    const data = {}
    if (frecuencia_pago    !== undefined) data.frecuencia_pago    = frecuencia_pago
    if (horario_preferido  !== undefined) data.horario_preferido  = horario_preferido
    if (fecha_primer_cobro !== undefined) data.fecha_primer_cobro = fecha_primer_cobro ? new Date(fecha_primer_cobro) : null
    if (numero_cuenta      !== undefined) data.numero_cuenta      = numero_cuenta || null
    if (abono_semanal      !== undefined) data.abono_semanal      = abono_semanal !== '' && abono_semanal != null ? parseFloat(abono_semanal) : null
    if (dias_fijos_mes     !== undefined) {
      data.dias_fijos_mes = Array.isArray(dias_fijos_mes)
        ? dias_fijos_mes.map(n => parseInt(n)).filter(n => Number.isInteger(n) && n >= 1 && n <= 31)
        : []
    }

    const cuenta = await prisma.cuenta.update({
      where: { id_cuenta },
      data
    })
    res.json({ mensaje: 'Cuenta actualizada', cuenta })
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar frecuencia', detalle: error.message })
  }
})

// POST /api/pagos — registrar pago
router.post('/', auth, async (req, res) => {
  try {
    const { id_cuenta, monto_pago, tipo_pago, origen_pago, observaciones, fecha_pago, idempotency_key, metodo_pago, comprobante_base64, id_cobrador: id_cobrador_body, id_auditoria: id_auditoria_body } = req.body
    const metodo = metodo_pago === 'deposito' ? 'deposito' : 'efectivo'
    if (tipo_pago === 'ajuste_faltante') return res.status(400).json({ error: 'Los ajustes por faltante se aplican desde Supervisión' })
    if (tipo_pago === 'abono_no_reportado') return res.status(400).json({ error: 'Los abonos no reportados se registran desde Supervisión' })
    const esAdmin = ['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)
    // Abono cobrado durante un arqueo de Supervisión: siempre con fecha de hoy y
    // a nombre de quien lo cobra (el supervisor), que se lleva la comisión.
    const id_auditoria = id_auditoria_body ? parseInt(id_auditoria_body) : null
    const fechaPago = esAdmin && fecha_pago && !id_auditoria ? new Date(fecha_pago + 'T12:00:00') : new Date()
    // Captura de pagos históricos: el admin/supervisor puede atribuir el pago
    // al cobrador que en realidad lo cobró (para que su comisión y su corte
    // salgan correctos), en vez de quedar a nombre de quien lo está tecleando.
    const id_cobrador = esAdmin && id_cobrador_body && !id_auditoria ? parseInt(id_cobrador_body) : req.usuario.id

    // Idempotencia: con señal intermitente, el pago puede llegar y guardarse
    // en el servidor pero la respuesta se pierde antes de llegar al cobrador;
    // la app lo reintenta (o el usuario reintenta) creyendo que falló, y sin
    // esto se duplica el pago. Si ya existe uno con esta misma clave, se
    // devuelve el existente en vez de crear otro.
    if (idempotency_key) {
      const existente = await prisma.pago.findUnique({
        where: { idempotency_key },
        include: { comision_cobrador: true, cuenta: { select: { estado_cuenta: true } } }
      })
      if (existente) {
        return res.status(200).json({
          mensaje: 'Pago ya registrado',
          pago: existente,
          saldo_nuevo: parseFloat(existente.saldo_nuevo),
          estado_nuevo: existente.cuenta?.estado_cuenta,
          comision_cobrador: parseFloat(existente.comision_cobrador?.comision_generada || 0)
        })
      }
    }

    const monto = parseFloat(monto_pago)

    // Validación: monto debe ser mayor a cero
    if (!monto_pago || isNaN(monto) || monto <= 0) {
      return res.status(400).json({ error: 'El monto debe ser mayor a cero' })
    }

    const cuenta = await prisma.cuenta.findUnique({
      where: { id_cuenta: parseInt(id_cuenta) }
    })

    if (!cuenta) {
      return res.status(404).json({ error: 'Cuenta no encontrada' })
    }

    // Validación: no permitir pagos en cuentas liquidadas o canceladas
    if (cuenta.estado_cuenta === 'liquidada') {
      return res.status(400).json({ error: 'Esta cuenta ya está liquidada' })
    }
    if (cuenta.estado_cuenta === 'cancelada') {
      return res.status(400).json({ error: 'No se puede registrar un pago en una cuenta cancelada' })
    }

    // El supervisor solo cobra el primer abono de una cuenta NUEVA (todavía
    // en el flujo de primera visita) — no debe poder cobrar en cuentas que ya
    // pasaron verificación y son del cobrador asignado. Esto no depende de
    // qué pantalla lo llame ni de si tiene rutas asignadas: se bloquea aquí
    // para que no haya forma de saltárselo.
    // Excepción: el abono que el cliente da durante un arqueo de tarjeta. Solo
    // vale si ese arqueo es de este supervisor, de esta cuenta y YA se capturó
    // la tarjeta (así el abono nunca altera lo que se comparó); uno por arqueo.
    if (id_auditoria) {
      const a = await prisma.auditoriaCuenta.findUnique({
        where: { id_auditoria },
        select: { id_cuenta: true, id_supervisor: true, estado: true, resultado: true, fecha_auditoria: true },
      })
      if (!a || a.id_cuenta !== cuenta.id_cuenta) return res.status(400).json({ error: 'El arqueo no corresponde a esta cuenta' })
      if (req.usuario.rol !== 'administrador' && a.id_supervisor !== req.usuario.id) return res.status(403).json({ error: 'Este arqueo lo tiene asignado otro usuario' })
      if (['por_visitar', 'cancelada', 'no_realizada'].includes(a.estado)) {
        return res.status(400).json({ error: 'Primero guarda el arqueo de la tarjeta; el abono se registra después' })
      }
      if (Date.now() - new Date(a.fecha_auditoria).getTime() > 7 * 24 * 3600 * 1000) {
        return res.status(400).json({ error: 'Este arqueo es de hace más de una semana' })
      }
      const yaCobrado = await prisma.pago.findFirst({ where: { id_auditoria }, select: { id_pago: true } })
      if (yaCobrado) return res.status(400).json({ error: 'Ya se registró un abono en este arqueo' })
    } else if (req.usuario.rol === 'supervisor_cobranza' && cuenta.estado_verificacion === 'aprobada') {
      return res.status(403).json({ error: 'El supervisor solo puede registrar pagos en cuentas nuevas pendientes de verificación' })
    }

    const saldo_anterior = parseFloat(cuenta.saldo_actual)

    // Validación: monto no puede superar el saldo actual
    if (monto > saldo_anterior) {
      return res.status(400).json({
        error: `El monto ($${monto.toFixed(2)}) no puede ser mayor al saldo actual ($${saldo_anterior.toFixed(2)})`
      })
    }

    const saldo_nuevo = parseFloat((saldo_anterior - monto).toFixed(2))
    const comision = parseFloat((monto * 0.12).toFixed(2))

    // Un pago histórico (fecha retroactiva, captura de admin) puede ser MÁS
    // VIEJO que el último pago que ya tenía la cuenta — por ejemplo, se le
    // está completando el historial con un abono que faltaba de hace meses,
    // mientras que la cuenta ya tiene pagos más recientes registrados. En ese
    // caso fecha_ultimo_pago y el cálculo de atraso NO deben retroceder a esa
    // fecha vieja, o una cuenta al corriente se veía atrasada solo por
    // capturar un pago faltante del pasado. Solo cuando el pago es realmente
    // el más reciente (el caso normal) se usa su fecha como referencia.
    const fechaUltimoPagoEfectiva = (cuenta.fecha_ultimo_pago && cuenta.fecha_ultimo_pago > fechaPago)
      ? cuenta.fecha_ultimo_pago
      : fechaPago

    // Semanas de atraso reales: se recalculan por fecha (no por el contador viejo).
    const semanas_atraso_nueva = saldo_nuevo === 0 ? 0 : calcularSemanasAtraso({
      fecha_primer_cobro: cuenta.fecha_primer_cobro,
      fecha_ultimo_pago:  fechaUltimoPagoEfectiva,
      frecuencia_pago:    cuenta.frecuencia_pago,
    })

    const nuevo_estado = saldo_nuevo === 0 ? 'liquidada' : calcularEstadoPorAtraso(semanas_atraso_nueva)

    // Si es recuperación de enganche, cargar la venta para obtener id_vendedor y enganche_regado
    const esRecuperacion = tipo_pago === 'recuperacion_enganche'
    let venta = null
    if (esRecuperacion) {
      venta = await prisma.venta.findUnique({
        where: { id_venta: cuenta.id_venta },
        select: {
          id_venta: true,
          id_vendedor: true,
          id_jefe_camioneta: true,
          enganche_regado: true,
          vendedor: { select: { rol: true } }
        }
      })
    }

    const aplica_a_enganche_regado  = esRecuperacion
    const monto_aplicado_enganche   = esRecuperacion ? monto : 0
    const monto_aplicado_saldo      = esRecuperacion ? 0 : monto

    // Crear pago
    const pago = await prisma.pago.create({
      data: {
        id_cuenta: parseInt(id_cuenta),
        id_cliente: cuenta.id_cliente,
        id_cobrador,
        fecha_pago: fechaPago,
        monto_pago: monto,
        saldo_anterior,
        saldo_nuevo,
        tipo_pago: tipo_pago || 'abono',
        origen_pago: origen_pago || 'domicilio',
        metodo_pago: metodo,
        aplica_a_enganche_regado,
        monto_aplicado_enganche_regado: monto_aplicado_enganche,
        monto_aplicado_saldo,
        observaciones,
        id_auditoria,
        idempotency_key: idempotency_key || null
      }
    })

    // Comprobante del deposito (opcional). Si falla el guardado de la imagen no
    // se aborta el pago — el comprobante es recomendado, no obligatorio.
    if (metodo === 'deposito' && typeof comprobante_base64 === 'string' && comprobante_base64.startsWith('data:image/')) {
      try {
        await prisma.comprobantePago.create({ data: { id_pago: pago.id_pago, imagen: comprobante_base64 } })
      } catch (e) {
        console.error('No se pudo guardar el comprobante del pago', pago.id_pago, e.message)
      }
    }

    // Actualizar cuenta
    await prisma.cuenta.update({
      where: { id_cuenta: parseInt(id_cuenta) },
      data: {
        saldo_actual: saldo_nuevo,
        fecha_ultimo_pago: fechaUltimoPagoEfectiva,
        estado_cuenta: nuevo_estado,
        semanas_atraso: semanas_atraso_nueva
      }
    })

    // Si se liquidó, sincronizar estatus de la venta
    if (saldo_nuevo === 0) {
      await prisma.venta.update({
        where: { id_venta: cuenta.id_venta },
        data: { estatus_venta: 'liquidada' }
      })
    }

    // Registrar comisión del cobrador
    await prisma.comisionCobrador.create({
      data: {
        id_pago: pago.id_pago,
        id_cobrador,
        monto_cobrado: monto,
        comision_generada: comision
      }
    })

    // Si es recuperación de enganche: crear RecuperacionEnganche
    // Funciona igual para vendedor y jefe_camioneta (ambos son id_vendedor de la venta)
    if (esRecuperacion && venta) {
      const comision_cob   = parseFloat((monto * 0.12).toFixed(2))
      const neto_vendedor  = parseFloat((monto - comision_cob).toFixed(2))
      // Regla: si hay un vendedor real asignado (rol='vendedor'), él recibe el enganche.
      // Si no hay vendedor real (solo jefe de grupo), el jefe recibe el enganche.
      const tieneVendedorReal = venta.vendedor?.rol === 'vendedor' || venta.vendedor?.rol === 'cobrador'
      const id_beneficiario = tieneVendedorReal
        ? venta.id_vendedor
        : (venta.id_jefe_camioneta || venta.id_vendedor)
      await prisma.recuperacionEnganche.create({
        data: {
          id_venta:            venta.id_venta,
          id_pago:             pago.id_pago,
          id_vendedor:         id_beneficiario,
          id_cobrador,
          monto_recuperado:    monto,
          comision_cobrador:   comision_cob,
          monto_neto_vendedor: neto_vendedor,
          estado_corte:        'pendiente_corte'
        }
      })
    }

    res.status(201).json({
      mensaje: 'Pago registrado',
      pago,
      saldo_nuevo,
      estado_nuevo: nuevo_estado,
      comision_cobrador: comision,
      ...(esRecuperacion && { recuperacion_enganche: true })
    })
  } catch (error) {
    // Dos intentos casi simultáneos con la misma idempotency_key (ej. reintento
    // automático mientras el manual sigue en vuelo): el segundo choca con el
    // índice único; se devuelve el pago que sí se creó en vez de un error 500.
    if (error.code === 'P2002' && error.meta?.target?.includes('idempotency_key') && req.body.idempotency_key) {
      const existente = await prisma.pago.findUnique({
        where: { idempotency_key: req.body.idempotency_key },
        include: { comision_cobrador: true, cuenta: { select: { estado_cuenta: true } } }
      })
      if (existente) {
        return res.status(200).json({
          mensaje: 'Pago ya registrado',
          pago: existente,
          saldo_nuevo: parseFloat(existente.saldo_nuevo),
          estado_nuevo: existente.cuenta?.estado_cuenta,
          comision_cobrador: parseFloat(existente.comision_cobrador?.comision_generada || 0)
        })
      }
    }
    res.status(500).json({ error: 'Error al registrar pago', detalle: error.message })
  }
})

// Un pago ya reconciliado en un corte (cobrador o vendedor) no se puede
// editar/eliminar sin romper esos totales — hay que reabrir el corte primero.
async function pagoEnCorteCerrado(id_pago) {
  const enCorteCobrador = await prisma.detalleCorteCorador.findFirst({ where: { id_pago } })
  if (enCorteCobrador) return 'Este pago ya está incluido en un corte de cobrador cerrado — reabre el corte antes de editarlo o eliminarlo.'
  const recuperacion = await prisma.recuperacionEnganche.findUnique({
    where: { id_pago },
    include: { detalles_corte_vendedor: { select: { id_detalle_corte_vendedor: true } } }
  })
  if (recuperacion?.detalles_corte_vendedor?.length > 0) {
    return 'Este pago ya está incluido en un corte de vendedor cerrado — reabre el corte antes de editarlo o eliminarlo.'
  }
  return null
}

// PUT /api/pagos/:id — editar un pago ya registrado (solo administrador).
// Permite corregir monto, fecha, observaciones y método. Reacomoda la
// cadena de saldo_anterior/saldo_nuevo de los pagos POSTERIORES de la misma
// cuenta (por id_pago) y el saldo_actual de la cuenta, con el mismo criterio
// que ya se usaba a mano en los scripts de corrección de pagos duplicados.
router.put('/:id', auth, async (req, res) => {
  try {
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede editar pagos' })
    }
    const id_pago = parseInt(req.params.id)
    const { monto_pago, fecha_pago, observaciones, metodo_pago } = req.body

    const pago = await prisma.pago.findUnique({ where: { id_pago } })
    if (!pago) return res.status(404).json({ error: 'Pago no encontrado' })

    const bloqueo = await pagoEnCorteCerrado(id_pago)
    if (bloqueo) return res.status(400).json({ error: bloqueo })

    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta: pago.id_cuenta } })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })

    const nuevoMonto = monto_pago != null ? parseFloat(monto_pago) : parseFloat(pago.monto_pago)
    if (!nuevoMonto || isNaN(nuevoMonto) || nuevoMonto <= 0) {
      return res.status(400).json({ error: 'El monto debe ser mayor a cero' })
    }
    const nuevaFecha = fecha_pago ? new Date(fecha_pago + 'T12:00:00') : pago.fecha_pago

    // delta > 0 si el monto bajó (se "devuelve" saldo); < 0 si subió (se cobra más)
    const delta = parseFloat((parseFloat(pago.monto_pago) - nuevoMonto).toFixed(2))
    const nuevoSaldoNuevoPago = parseFloat((parseFloat(pago.saldo_anterior) - nuevoMonto).toFixed(2))

    const posteriores = await prisma.pago.findMany({
      where: { id_cuenta: pago.id_cuenta, id_pago: { gt: id_pago } },
      orderBy: { id_pago: 'asc' }
    })
    const nuevoSaldoActualCuenta = parseFloat((parseFloat(cuenta.saldo_actual) + delta).toFixed(2))

    // Validar que ningún punto de la cadena (este pago ni los posteriores)
    // quede en negativo con el nuevo monto.
    const saldosResultantes = [nuevoSaldoNuevoPago, ...posteriores.map(p => parseFloat((parseFloat(p.saldo_nuevo) + delta).toFixed(2)))]
    if (saldosResultantes.some(s => s < -0.01)) {
      return res.status(400).json({ error: 'Ese monto dejaría un saldo negativo en la cuenta (hay pagos posteriores que ya aplicaron contra el saldo anterior).' })
    }

    // fecha_ultimo_pago / atraso: recalcular con la fecha más reciente entre
    // todos los pagos de la cuenta, usando la fecha NUEVA para este pago.
    const todosLosPagos = await prisma.pago.findMany({
      where: { id_cuenta: pago.id_cuenta },
      select: { id_pago: true, fecha_pago: true }
    })
    const fechaMasReciente = todosLosPagos.reduce((max, p) => {
      const f = p.id_pago === id_pago ? nuevaFecha : p.fecha_pago
      return f > max ? f : max
    }, new Date(0))

    const semanas_atraso_nueva = nuevoSaldoActualCuenta === 0 ? 0 : calcularSemanasAtraso({
      fecha_primer_cobro: cuenta.fecha_primer_cobro,
      fecha_ultimo_pago:  fechaMasReciente,
      frecuencia_pago:    cuenta.frecuencia_pago,
    })
    const nuevoEstadoCuenta = nuevoSaldoActualCuenta === 0 ? 'liquidada' : calcularEstadoPorAtraso(semanas_atraso_nueva)

    await prisma.$transaction(async tx => {
      await tx.pago.update({
        where: { id_pago },
        data: {
          monto_pago: nuevoMonto,
          saldo_nuevo: nuevoSaldoNuevoPago,
          fecha_pago: nuevaFecha,
          ...(observaciones !== undefined && { observaciones }),
          ...(metodo_pago !== undefined && { metodo_pago: metodo_pago === 'deposito' ? 'deposito' : 'efectivo' }),
        }
      })

      if (delta !== 0) {
        for (const p of posteriores) {
          await tx.pago.update({
            where: { id_pago: p.id_pago },
            data: {
              saldo_anterior: parseFloat((parseFloat(p.saldo_anterior) + delta).toFixed(2)),
              saldo_nuevo:    parseFloat((parseFloat(p.saldo_nuevo)    + delta).toFixed(2)),
            }
          })
        }

        const comision = await tx.comisionCobrador.findUnique({ where: { id_pago } })
        if (comision) {
          await tx.comisionCobrador.update({
            where: { id_pago },
            data: { monto_cobrado: nuevoMonto, comision_generada: parseFloat((nuevoMonto * 0.12).toFixed(2)) }
          })
        }
      }

      await tx.cuenta.update({
        where: { id_cuenta: pago.id_cuenta },
        data: {
          saldo_actual: nuevoSaldoActualCuenta,
          fecha_ultimo_pago: fechaMasReciente,
          estado_cuenta: nuevoEstadoCuenta,
          semanas_atraso: semanas_atraso_nueva,
        }
      })

      if (nuevoSaldoActualCuenta === 0 && cuenta.estado_cuenta !== 'liquidada') {
        await tx.venta.update({ where: { id_venta: cuenta.id_venta }, data: { estatus_venta: 'liquidada' } })
      } else if (nuevoSaldoActualCuenta > 0 && cuenta.estado_cuenta === 'liquidada') {
        await tx.venta.update({ where: { id_venta: cuenta.id_venta }, data: { estatus_venta: 'activa' } })
      }
    })

    const pagoActualizado = await prisma.pago.findUnique({ where: { id_pago }, include: { comision_cobrador: true } })
    res.json({ mensaje: 'Pago actualizado', pago: pagoActualizado })
  } catch (error) {
    res.status(500).json({ error: 'Error al editar el pago', detalle: error.message })
  }
})

// DELETE /api/pagos/:id — eliminar un pago (solo administrador). Reacomoda
// la cadena de saldos de los pagos posteriores y de la cuenta, igual que
// PUT de arriba.
router.delete('/:id', auth, async (req, res) => {
  try {
    if (req.usuario.rol !== 'administrador') {
      return res.status(403).json({ error: 'Solo el administrador puede eliminar pagos' })
    }
    const id_pago = parseInt(req.params.id)
    const pago = await prisma.pago.findUnique({ where: { id_pago } })
    if (!pago) return res.status(404).json({ error: 'Pago no encontrado' })

    const bloqueo = await pagoEnCorteCerrado(id_pago)
    if (bloqueo) return res.status(400).json({ error: bloqueo })

    const cuenta = await prisma.cuenta.findUnique({ where: { id_cuenta: pago.id_cuenta } })
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada' })

    const monto = parseFloat(pago.monto_pago)
    const nuevoSaldoActualCuenta = parseFloat((parseFloat(cuenta.saldo_actual) + monto).toFixed(2))

    const posteriores = await prisma.pago.findMany({
      where: { id_cuenta: pago.id_cuenta, id_pago: { gt: id_pago } },
      orderBy: { id_pago: 'asc' }
    })

    const pagosRestantes = await prisma.pago.findMany({
      where: { id_cuenta: pago.id_cuenta, id_pago: { not: id_pago } },
      select: { fecha_pago: true }
    })
    const hayPagosRestantes = pagosRestantes.length > 0
    const fechaMasReciente = hayPagosRestantes
      ? pagosRestantes.reduce((max, p) => p.fecha_pago > max ? p.fecha_pago : max, pagosRestantes[0].fecha_pago)
      : null

    const semanas_atraso_nueva = (nuevoSaldoActualCuenta === 0 || !hayPagosRestantes) ? 0 : calcularSemanasAtraso({
      fecha_primer_cobro: cuenta.fecha_primer_cobro,
      fecha_ultimo_pago:  fechaMasReciente,
      frecuencia_pago:    cuenta.frecuencia_pago,
    })
    const nuevoEstadoCuenta = nuevoSaldoActualCuenta === 0 ? 'liquidada' : calcularEstadoPorAtraso(semanas_atraso_nueva)

    await prisma.$transaction(async tx => {
      await tx.comisionCobrador.deleteMany({ where: { id_pago } })
      await tx.recuperacionEnganche.deleteMany({ where: { id_pago } })
      await tx.comprobantePago.deleteMany({ where: { id_pago } })

      for (const p of posteriores) {
        await tx.pago.update({
          where: { id_pago: p.id_pago },
          data: {
            saldo_anterior: parseFloat((parseFloat(p.saldo_anterior) + monto).toFixed(2)),
            saldo_nuevo:    parseFloat((parseFloat(p.saldo_nuevo)    + monto).toFixed(2)),
          }
        })
      }

      await tx.pago.delete({ where: { id_pago } })

      await tx.cuenta.update({
        where: { id_cuenta: pago.id_cuenta },
        data: {
          saldo_actual: nuevoSaldoActualCuenta,
          fecha_ultimo_pago: fechaMasReciente,
          estado_cuenta: nuevoEstadoCuenta,
          semanas_atraso: semanas_atraso_nueva,
        }
      })

      if (nuevoSaldoActualCuenta === 0 && cuenta.estado_cuenta !== 'liquidada') {
        await tx.venta.update({ where: { id_venta: cuenta.id_venta }, data: { estatus_venta: 'liquidada' } })
      } else if (nuevoSaldoActualCuenta > 0 && cuenta.estado_cuenta === 'liquidada') {
        await tx.venta.update({ where: { id_venta: cuenta.id_venta }, data: { estatus_venta: 'activa' } })
      }
    })

    res.json({ mensaje: 'Pago eliminado', saldo_actual: nuevoSaldoActualCuenta })
  } catch (error) {
    res.status(500).json({ error: 'Error al eliminar el pago', detalle: error.message })
  }
})

module.exports = router
