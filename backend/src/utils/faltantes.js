// Faltantes de Supervisión cobrados al cobrador.
// Un faltante confirmado (arqueo con la tarjeta debiendo MENOS que el sistema,
// o un abono no reportado) es dinero que el cliente sí pagó: se le cobra al
// cobrador, no al cliente. Al confirmarlo:
//  - el saldo del cliente baja hasta lo que marca su tarjeta con un Pago tipo
//    `ajuste_faltante` (sin comisión, fuera de cortes / cobrado del día);
//  - el monto se carga como préstamo a la cuenta del cobrador en
//    Préstamos a Empleados (ahí se registra lo que vaya pagando).
// Los abonos no reportados ya bajaron el saldo al capturarse: solo se cargan.

const r2 = n => parseFloat(Number(n).toFixed(2))
const fmt = n => `$${parseFloat(n).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
const fechaTxt = d => new Date(d).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })

// Cuenta de préstamo activa del cobrador (la crea si no tiene) y le carga el monto.
async function cargarAlCobrador(tx, id_cobrador, monto, observaciones, id_admin) {
  let cta = await tx.prestamoEmpleado.findFirst({ where: { id_usuario_empleado: id_cobrador, activo: true } })
  if (!cta) {
    const u = await tx.usuario.findUnique({ where: { id_usuario: id_cobrador }, select: { nombre: true } })
    cta = await tx.prestamoEmpleado.create({
      data: { nombre: u.nombre.trim(), id_usuario_empleado: id_cobrador, id_usuario_registro: id_admin, notas: 'Creada por faltantes de supervisión' },
    })
  }
  const saldo_anterior = parseFloat(cta.saldo_actual)
  const saldo_nuevo = r2(saldo_anterior + monto)
  const mov = await tx.movimientoPrestamoEmpleado.create({
    data: { id_prestamo_empleado: cta.id_prestamo_empleado, tipo: 'prestamo', monto, saldo_anterior, saldo_nuevo, observaciones, id_usuario: id_admin },
  })
  await tx.prestamoEmpleado.update({ where: { id_prestamo_empleado: cta.id_prestamo_empleado }, data: { saldo_actual: saldo_nuevo } })
  return mov.id_movimiento
}

// Aplica un arqueo confirmado. Devuelve { cargo, ajuste } o null si no aplica.
async function aplicarFaltanteArqueo(tx, id_auditoria, id_admin) {
  const a = await tx.auditoriaCuenta.findUnique({
    where: { id_auditoria },
    select: { id_auditoria: true, estado: true, diferencia: true, id_cuenta: true, id_cobrador: true, fecha_auditoria: true, faltante_aplicado: true, cuenta: { select: { numero_cuenta: true, folio_cuenta: true } } },
  })
  if (!a || a.estado !== 'confirmada' || a.faltante_aplicado || !(parseFloat(a.diferencia) > 0)) return null

  // Otro arqueo de la misma cuenta ya cobrado DESPUÉS de esta visita: esta
  // diferencia lo incluía (es el mismo dinero), no se cobra dos veces.
  const otros = await tx.auditoriaCuenta.findMany({
    where: { id_cuenta: a.id_cuenta, faltante_aplicado: true, id_auditoria: { not: a.id_auditoria }, fecha_faltante_aplicado: { gt: a.fecha_auditoria } },
    select: { monto_cargo_cobrador: true },
  })
  const yaCobrado = otros.reduce((s, o) => s + parseFloat(o.monto_cargo_cobrador || 0), 0)
  const cargo = r2(Math.max(0, parseFloat(a.diferencia) - yaCobrado))

  // Lo que un abono no reportado ya bajó del saldo por este arqueo
  const nr = await tx.abonoNoReportado.aggregate({ where: { id_auditoria, estado: { not: 'aclarado' } }, _sum: { monto_en_arqueo: true } })
  const cuenta = await tx.cuenta.findUnique({ where: { id_cuenta: a.id_cuenta } })
  const saldo_anterior = parseFloat(cuenta.saldo_actual)
  const ajuste = r2(Math.min(saldo_anterior, Math.max(0, cargo - parseFloat(nr._sum.monto_en_arqueo || 0))))
  const cta = a.cuenta.numero_cuenta || a.cuenta.folio_cuenta
  const visita = fechaTxt(a.fecha_auditoria)

  let id_pago_ajuste = null
  if (ajuste > 0) {
    const saldo_nuevo = r2(saldo_anterior - ajuste)
    const pago = await tx.pago.create({
      data: {
        id_cuenta: a.id_cuenta, id_cliente: cuenta.id_cliente, id_cobrador: a.id_cobrador,
        fecha_pago: new Date(), monto_pago: ajuste, saldo_anterior, saldo_nuevo,
        tipo_pago: 'ajuste_faltante', origen_pago: 'oficina', metodo_pago: 'efectivo', monto_aplicado_saldo: ajuste,
        observaciones: `Ajuste por faltante del arqueo del ${visita}: el cliente ya lo había pagado; se le cobra al cobrador. Saldo igual a su tarjeta.`,
        observacion_leida: true,
      },
    })
    id_pago_ajuste = pago.id_pago
    const data = { saldo_actual: saldo_nuevo }
    if (saldo_nuevo === 0) Object.assign(data, { estado_cuenta: 'liquidada', semanas_atraso: 0 })
    await tx.cuenta.update({ where: { id_cuenta: a.id_cuenta }, data })
    if (saldo_nuevo === 0) await tx.venta.update({ where: { id_venta: cuenta.id_venta }, data: { estatus_venta: 'liquidada' } })
  }
  const id_movimiento_prestamo = cargo > 0
    ? await cargarAlCobrador(tx, a.id_cobrador, cargo, `Faltante supervisión · Cta. ${cta} · arqueo del ${visita}`, id_admin)
    : null
  await tx.auditoriaCuenta.update({
    where: { id_auditoria },
    data: { faltante_aplicado: true, fecha_faltante_aplicado: new Date(), monto_ajuste_saldo: ajuste, monto_cargo_cobrador: cargo, id_pago_ajuste, id_movimiento_prestamo },
  })
  return { cargo, ajuste }
}

// Abono no reportado confirmado: su saldo ya se bajó; se carga lo que no
// estaba ya contado en un arqueo.
async function aplicarFaltanteNR(tx, id_abono_nr, id_admin) {
  const r = await tx.abonoNoReportado.findUnique({
    where: { id_abono_nr },
    select: { estado: true, monto: true, monto_en_arqueo: true, id_cobrador: true, fecha_abono: true, id_movimiento_prestamo: true, cuenta: { select: { numero_cuenta: true, folio_cuenta: true } } },
  })
  if (!r || r.estado !== 'confirmado' || r.id_movimiento_prestamo) return null
  const cargo = r2(parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0))
  if (cargo <= 0) return { cargo: 0 }
  const id_mov = await cargarAlCobrador(tx, r.id_cobrador, cargo,
    `Abono no reportado · Cta. ${r.cuenta.numero_cuenta || r.cuenta.folio_cuenta} · anotado el ${fechaTxt(r.fecha_abono)}`, id_admin)
  await tx.abonoNoReportado.update({ where: { id_abono_nr }, data: { id_movimiento_prestamo: id_mov } })
  return { cargo }
}

const OPC_TX = { maxWait: 15000, timeout: 30000 }

module.exports = { aplicarFaltanteArqueo, aplicarFaltanteNR, OPC_TX, fmt }
