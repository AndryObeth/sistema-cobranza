// Hoja imprimible "Control de Devoluciones": mismas columnas que el formato
// físico (N° de cuenta, Jefe de grupo, Promotor, Cliente, Dirección,
// Producto, Fecha de reporte, Firma, Fecha de ingreso a bodega, Firma). Las
// firmas se hacen a mano: al entregar la tarjeta al jefe de grupo (reporte) y
// cuando la mercancía entra a bodega (ingreso).
import { cargarRecursosTicket } from './ticket.js'

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const fmtFecha = f => f ? new Date(f).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: '2-digit', year: '2-digit' }) : ''
const MERCANCIA = { completa: 'completa', incompleta: 'incompleta', danada: 'dañada' }

export async function imprimirControlDevoluciones(lista, { subtitulo = '', filasVacias = 3 } = {}) {
  // Abrir en el mismo clic (si no, el navegador bloquea el popup)
  const ventana = window.open('', '_blank', 'width=1100,height=800')
  if (!ventana) throw new Error('Popup bloqueado')
  const { logo } = await cargarRecursosTicket()

  const filas = lista.map(d => `
    <tr>
      <td class="nw b">${esc(d.numero_cuenta)}<div class="sub">DEV-${String(d.id_devolucion).padStart(4, '0')}</div></td>
      <td>${esc(d.jefe_grupo?.nombre?.trim() || '')}</td>
      <td>${esc(d.promotor?.nombre?.trim() || '')}</td>
      <td>${esc(d.nombre_cliente)}</td>
      <td class="dir">${esc(d.direccion || '')}</td>
      <td>${esc(d.producto)}<div class="sub">Motivo: ${esc(d.motivo)}</div></td>
      <td class="nw c">${fmtFecha(d.fecha_ingreso)}</td>
      <td></td>
      <td class="nw c">${d.estado === 'recibida' ? fmtFecha(d.fecha_salida) + (d.estado_mercancia && d.estado_mercancia !== 'completa' ? `<div class="sub">${MERCANCIA[d.estado_mercancia]}</div>` : '') : d.estado === 'no_procede' ? '<div class="sub">No procedió</div>' : ''}</td>
      <td></td>
    </tr>`).join('') + Array.from({ length: filasVacias }, () => '<tr class="vacia">' + '<td></td>'.repeat(10) + '</tr>').join('')

  const generado = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'long', timeStyle: 'short' })

  ventana.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Control de Devoluciones</title>
<style>
  @page { size: letter landscape; margin: 8mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; padding: 4mm; font-size: 10px; }
  .enc { display: flex; align-items: center; justify-content: space-between; margin-bottom: 3mm; }
  .enc img { height: 13mm; }
  .enc h1 { font-size: 17px; margin: 0; font-weight: normal; text-align: center; flex: 1; }
  .enc .meta { font-size: 9px; color: #555; text-align: right; min-width: 45mm; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  tr { page-break-inside: avoid; }
  th { font-weight: normal; font-size: 11px; padding: 1.5mm 1mm; border: 1px solid #000; text-align: center; }
  td { font-size: 10px; padding: 1.2mm; border: 1px solid #000; vertical-align: middle; height: 13mm; word-wrap: break-word; }
  tr.vacia td { height: 11mm; }
  .nw { white-space: nowrap; }
  .c { text-align: center; }
  .b { font-weight: bold; }
  .dir { font-size: 9px; }
  .sub { font-size: 8px; color: #555; margin-top: .5mm; }
  .btn { display: block; margin: 6mm auto; padding: 3mm 10mm; background: #1d4ed8; color: #fff; border: 0; border-radius: 4px; font-size: 14px; cursor: pointer; }
  @media print { .btn { display: none; } }
</style></head><body>
  <div class="enc">
    ${logo ? `<img src="${logo}" alt="">` : '<span></span>'}
    <h1>Control de Devoluciones</h1>
    <div class="meta">${subtitulo ? `${esc(subtitulo)}<br>` : ''}${lista.length} devolución(es)<br>Generado: ${esc(generado)}</div>
  </div>
  <table>
    <colgroup>
      <col style="width:7%"><col style="width:10%"><col style="width:9%"><col style="width:12%"><col style="width:17%">
      <col style="width:15%"><col style="width:7.5%"><col style="width:7.5%"><col style="width:7.5%"><col style="width:7.5%">
    </colgroup>
    <thead><tr>
      <th>N° De<br>Cuenta</th><th>Jefe de<br>Grupo</th><th>Promotor</th><th>Nombre Del Cliente</th><th>Dirección</th>
      <th>Producto</th><th>Fecha De<br>Reporte</th><th>Firma</th><th>Fecha Ingreso<br>a Bodega</th><th>Firma</th>
    </tr></thead>
    <tbody>${filas}</tbody>
  </table>
  <button class="btn" onclick="window.print()">🖨️ Imprimir / Guardar PDF</button>
</body></html>`)
  ventana.document.close()
}
