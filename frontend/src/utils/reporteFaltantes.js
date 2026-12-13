// PDF (hoja imprimible) de faltantes de Supervisión: incluye anomalías POR
// ACLARAR y faltantes CONFIRMADOS, agrupados por cobrador. Mismo criterio que
// el recuadro "💰 Faltante" de la pantalla: solo diferencias positivas
// (la tarjeta marca menos deuda que el sistema); las anomalías sin monto se
// listan aparte para revisarlas una por una.
import { cargarRecursosTicket } from './ticket.js'

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const fmt = n => `$${parseFloat(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fmtFecha = f => f ? new Date(f).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' }) : '—'

const esFaltante = a => ['anomalia', 'confirmada'].includes(a.estado)

function motivoSinMonto(a) {
  const m = []
  if (a.abono_no_registrado) m.push('Abono en tarjeta sin registrar')
  if (a.cliente_reporta_inconsistencia) m.push('Cliente reporta pagos no reflejados')
  const dif = parseFloat(a.diferencia)
  if (a.diferencia != null && dif < 0) m.push(`Sistema marca ${fmt(-dif)} menos que la tarjeta`)
  return m.join(' · ') || 'Anomalía'
}

export async function imprimirReporteFaltantes(lista, { titulo = '', noReportados = [] } = {}) {
  // Abrir en el mismo clic (si no, el navegador bloquea el popup)
  const ventana = window.open('', '_blank', 'width=1000,height=900')
  if (!ventana) throw new Error('Popup bloqueado')
  const { logo } = await cargarRecursosTicket()

  const todas = lista.filter(esFaltante)
  const conMonto = todas.filter(a => parseFloat(a.diferencia) > 0)
  const sinMonto = todas.filter(a => !(parseFloat(a.diferencia) > 0))

  const grupos = {}
  conMonto.forEach(a => {
    const k = a.cobrador?.nombre || '—'
    ;(grupos[k] ??= []).push(a)
  })
  const ordenCuenta = (x, y) => (x.cuenta?.numero_cuenta || '').localeCompare(y.cuenta?.numero_cuenta || '', 'es', { numeric: true, sensitivity: 'base' })
  const suma = (arr, est) => arr.filter(a => !est || a.estado === est).reduce((t, a) => t + parseFloat(a.diferencia), 0)

  // Abonos no reportados (sin los aclarados): suma lo que el arqueo no contaba ya
  const nr = noReportados.filter(r => r.estado !== 'aclarado').map(r => ({ ...r, extra: parseFloat(r.monto) - parseFloat(r.monto_en_arqueo || 0) }))
  const sumaNR = (arr, est) => arr.filter(r => !est || r.estado === est).reduce((t, r) => t + r.extra, 0)
  const totalArqueo = suma(conMonto), totalNR = sumaNR(nr)
  const total = totalArqueo + totalNR, confirmado = suma(conMonto, 'confirmada') + sumaNR(nr, 'confirmado')

  const filas = arr => arr.sort(ordenCuenta).map(a => `
    <tr>
      <td class="nw">${esc(a.cuenta?.numero_cuenta || a.cuenta?.folio_cuenta)}</td>
      <td>${esc(a.cliente?.nombre)}<div class="sub">${esc([a.cliente?.colonia, a.cliente?.municipio].filter(Boolean).join(', '))}</div></td>
      <td class="nw">${fmtFecha(a.fecha_auditoria)}</td>
      <td class="num">${fmt(a.saldo_sistema)}</td>
      <td class="num">${fmt(a.saldo_tarjeta)}</td>
      <td class="num">${a.monto_ultimo_abono_tarjeta != null ? `${fmt(a.monto_ultimo_abono_tarjeta)}<div class="sub">${fmtFecha(a.fecha_ultimo_abono_tarjeta)}</div>` : '—'}</td>
      <td class="num b">${fmt(a.diferencia)}</td>
      <td class="nw"><span class="est ${a.estado}">${a.estado === 'confirmada' ? 'Confirmado' : 'Por aclarar'}</span></td>
      <td class="com">${esc(a.comentario || '')}${a.nota_resolucion ? `<div class="sub">Admin: ${esc(a.nota_resolucion)}</div>` : ''}</td>
    </tr>`).join('')

  const bloques = Object.entries(grupos)
    .sort((x, y) => suma(y[1]) - suma(x[1]))
    .map(([nombre, arr]) => `
    <h3>${esc(nombre)} <span>${arr.length} cuenta(s) · Por aclarar ${fmt(suma(arr, 'anomalia'))} · Confirmado ${fmt(suma(arr, 'confirmada'))} · <b>Total ${fmt(suma(arr))}</b></span></h3>
    <table>
      <thead><tr><th>Cuenta</th><th>Cliente</th><th>Arqueo</th><th>Saldo sistema</th><th>Saldo tarjeta</th><th>Últ. abono tarjeta</th><th>Faltante</th><th>Estado</th><th>Comentario</th></tr></thead>
      <tbody>${filas(arr)}</tbody>
    </table>`).join('')

  const tablaSinMonto = sinMonto.length ? `
    <h3>Anomalías sin monto calculable <span>${sinMonto.length} — revisar una por una</span></h3>
    <table>
      <thead><tr><th>Cuenta</th><th>Cliente</th><th>Cobrador</th><th>Arqueo</th><th>Motivo</th><th>Estado</th><th>Comentario</th></tr></thead>
      <tbody>${sinMonto.sort(ordenCuenta).map(a => `
        <tr>
          <td class="nw">${esc(a.cuenta?.numero_cuenta || a.cuenta?.folio_cuenta)}</td>
          <td>${esc(a.cliente?.nombre)}<div class="sub">${esc([a.cliente?.colonia, a.cliente?.municipio].filter(Boolean).join(', '))}</div></td>
          <td>${esc(a.cobrador?.nombre)}</td>
          <td class="nw">${fmtFecha(a.fecha_auditoria)}</td>
          <td>${esc(motivoSinMonto(a))}</td>
          <td class="nw"><span class="est ${a.estado}">${a.estado === 'confirmada' ? 'Confirmado' : 'Por aclarar'}</span></td>
          <td class="com">${esc(a.comentario || '')}</td>
        </tr>`).join('')}</tbody>
    </table>` : ''

  const gruposNR = {}
  nr.forEach(r => { (gruposNR[r.cobrador?.nombre || '—'] ??= []).push(r) })
  const tablaNR = nr.length ? `
    <h3>💸 Abonos no reportados <span>${nr.length} abono(s) · Por aclarar ${fmt(sumaNR(nr, 'por_aclarar'))} · Confirmado ${fmt(sumaNR(nr, 'confirmado'))} · <b>Total ${fmt(totalNR)}</b></span></h3>
    ${Object.entries(gruposNR).sort((x, y) => sumaNR(y[1]) - sumaNR(x[1])).map(([nombre, arr]) => `
    <h4>${esc(nombre)} <span>${arr.length} abono(s) · <b>${fmt(sumaNR(arr))}</b></span></h4>
    <table>
      <thead><tr><th>Cuenta</th><th>Cliente</th><th>Fecha anotada</th><th>Monto</th><th>Ya en arqueo</th><th>Faltante</th><th>Estado</th><th>Registró</th><th>Comentario</th></tr></thead>
      <tbody>${arr.sort(ordenCuenta).map(r => `
        <tr>
          <td class="nw">${esc(r.cuenta?.numero_cuenta || r.cuenta?.folio_cuenta)}</td>
          <td>${esc(r.cliente?.nombre)}<div class="sub">${esc([r.cliente?.colonia, r.cliente?.municipio].filter(Boolean).join(', '))}</div></td>
          <td class="nw">${fmtFecha(r.fecha_abono)}</td>
          <td class="num">${fmt(r.monto)}</td>
          <td class="num">${parseFloat(r.monto_en_arqueo) > 0 ? fmt(r.monto_en_arqueo) : '—'}</td>
          <td class="num b">${fmt(r.extra)}</td>
          <td class="nw"><span class="est ${r.estado === 'confirmado' ? 'confirmada' : 'anomalia'}">${r.estado === 'confirmado' ? 'Confirmado' : 'Por aclarar'}</span></td>
          <td>${esc(r.registro?.nombre || '')}</td>
          <td class="com">${esc(r.comentario || '')}${r.nota_resolucion ? `<div class="sub">Admin: ${esc(r.nota_resolucion)}</div>` : ''}</td>
        </tr>`).join('')}</tbody>
    </table>`).join('')}` : ''

  const generado = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'long', timeStyle: 'short' })

  ventana.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Faltantes de supervisión${titulo ? ` — ${esc(titulo)}` : ''}</title>
<style>
  @page { size: letter landscape; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; padding: 6mm; font-size: 11px; }
  .enc { display: flex; align-items: center; gap: 4mm; border-bottom: 2px solid #b91c1c; padding-bottom: 3mm; }
  .enc img { height: 16mm; }
  .enc h1 { font-size: 18px; margin: 0; }
  .enc .meta { font-size: 11px; color: #555; }
  .tot { display: flex; gap: 6mm; margin: 4mm 0; }
  .tot div { border: 1px solid #ddd; border-radius: 3mm; padding: 2mm 4mm; }
  .tot b { display: block; font-size: 16px; }
  .tot .rojo b { color: #b91c1c; }
  .nota { font-size: 10px; color: #666; margin-bottom: 3mm; }
  h3 { font-size: 13px; margin: 5mm 0 1.5mm; }
  h4 { font-size: 12px; margin: 3mm 0 1mm; }
  h4 span { font-weight: normal; font-size: 11px; color: #444; margin-left: 2mm; }
  h3 span { font-weight: normal; font-size: 11px; color: #444; margin-left: 2mm; }
  table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th { background: #f3f4f6; text-align: left; font-size: 10px; padding: 1.5mm; border-bottom: 1px solid #ccc; }
  td { padding: 1.5mm; border-bottom: 1px solid #eee; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  .nw { white-space: nowrap; }
  .b { font-weight: bold; color: #b91c1c; }
  .sub { font-size: 9px; color: #777; }
  .com { max-width: 60mm; font-size: 10px; }
  .est { padding: .5mm 2mm; border-radius: 2mm; font-size: 9px; font-weight: bold; }
  .est.anomalia { background: #fee2e2; color: #b91c1c; }
  .est.confirmada { background: #b91c1c; color: #fff; }
  .btn { display: block; margin: 6mm auto; padding: 3mm 10mm; background: #1d4ed8; color: #fff; border: 0; border-radius: 4px; font-size: 14px; cursor: pointer; }
  @media print { .btn { display: none; } }
</style></head>
<body>
  <div class="enc">
    <img src="${logo}" alt="">
    <div>
      <h1>Faltantes de supervisión${titulo ? ` — ${esc(titulo)}` : ''}</h1>
      <div class="meta">Novedades Cancún · Generado el ${esc(generado)}</div>
    </div>
  </div>
  <div class="tot">
    <div class="rojo">Faltante total<b>${fmt(total)}</b></div>
    <div>Por aclarar<b>${fmt(total - confirmado)}</b></div>
    <div>Confirmado<b>${fmt(confirmado)}</b></div>
    <div>En arqueos<b>${fmt(totalArqueo)}</b></div>
    <div>Abonos no reportados<b>${fmt(totalNR)}</b></div>
    <div>Registros<b>${conMonto.length + nr.length}</b></div>
  </div>
  <div class="nota">"Por aclarar" = anomalía detectada en el arqueo que el administrador todavía no aclara ni confirma. Faltante de arqueo = saldo del sistema − saldo de la tarjeta. Abono no reportado = abono anotado en la tarjeta que el cobrador no registró ni entregó (si un arqueo de la misma cuenta ya lo contaba, no se suma dos veces).</div>
  ${bloques || (nr.length ? '' : '<p>No hay faltantes con monto.</p>')}
  ${tablaNR}
  ${tablaSinMonto}
  <button class="btn" onclick="window.print()">Imprimir / Guardar PDF</button>
  <script>window.onload = function () { setTimeout(function () { window.print() }, 300) }</script>
</body></html>`)
  ventana.document.close()
}
