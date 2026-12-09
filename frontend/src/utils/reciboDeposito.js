// Recibo de depósito (Cortes → Depósitos). Reemplaza el talonario físico.
// Dos formatos: hoja (original + copia con línea para recortar) y ticket
// de 58mm / texto para RawBT, igual que los comprobantes de pago.
import { cargarRecursosTicket } from './ticket.js'
import { numeroALetras } from './numeroALetras.js'

export const EMPRESA = {
  nombre: 'NOVEDADES CANCÚN',
  direccion: 'Azucenas lt 2 Mza 34 Col. La Moderna Sección la Mediana',
  rfc: 'RABA951126627',
  ciudad: 'Tuxtepec, Oax.',
  sucursal: 'Sucursal 26',
  telefono: '564 643 04 74',
  whatsapp: '961 641 62 51',
}

export const folioRecibo = id => String(id).padStart(4, '0')

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const fmtMXN = n => `$${parseFloat(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fechaLarga = f => new Date(f).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Mexico_City' })

// Abre la ventana en el mismo clic (si no, el navegador bloquea el popup)
async function abrirVentana(html, ancho = 900, alto = 900) {
  const ventana = window.open('', '_blank', `width=${ancho},height=${alto}`)
  if (!ventana) throw new Error('Popup bloqueado')
  const recursos = await cargarRecursosTicket()
  ventana.document.write(html(recursos))
  ventana.document.close()
}

// ─── Hoja: original + copia ───────────────────────
function bloqueRecibo(r, etiqueta, logo) {
  const cancelado = r.cancelado ? `<div class="sello">CANCELADO</div>` : ''
  return `
  <div class="recibo">
    ${cancelado}
    <div class="enc">
      <img src="${logo}" class="logo" alt="">
      <div class="emp">
        <div class="emp-nombre">${EMPRESA.nombre}</div>
        <div>${EMPRESA.direccion}</div>
        <div>R.F.C. ${EMPRESA.rfc} &nbsp; ${EMPRESA.ciudad.toUpperCase()} &nbsp; ${EMPRESA.sucursal.toUpperCase()}</div>
        <div>TEL: ${EMPRESA.telefono} &nbsp; WhatsApp: ${EMPRESA.whatsapp}</div>
      </div>
      <div class="folio-caja">
        <div class="folio-tit">RECIBO</div>
        <div class="folio">N° ${folioRecibo(r.id_recibo)}</div>
        <div class="copia">${etiqueta}</div>
      </div>
    </div>

    <div class="linea"><span class="lbl">He recibido de</span><span class="val">${esc(r.recibido_de)}</span>${r.ruta ? `<span class="lbl" style="min-width:0">Ruta</span><span class="val" style="flex:0 0 22mm;text-align:center;font-weight:700">${esc(r.ruta)}</span>` : ''}</div>
    <div class="caja"><span class="lbl">Importe</span><span class="val grande">${fmtMXN(r.importe)}</span></div>
    <div class="caja"><span class="lbl">Cantidad con letra</span><span class="val">${numeroALetras(r.importe)}</span></div>
    <div class="linea"><span class="lbl">En concepto de</span><span class="val">${esc(r.concepto)}</span></div>
    <div class="fecha">${EMPRESA.ciudad}, a ${fechaLarga(r.fecha)}</div>

    <div class="firmas">
      <div class="firma"><div class="raya"></div>Entregó<br><b>${esc(r.recibido_de)}</b></div>
      <div class="firma"><div class="raya"></div>Recibió<br><b>${esc(r.registrado_por?.nombre || '')}</b></div>
    </div>
    ${r.cancelado ? `<div class="motivo">Cancelado: ${esc(r.motivo_cancelacion)}</div>` : ''}
  </div>`
}

function buildHojaHtml(r, recursos) {
  const logo = recursos?.logo || `${window.location.origin}/logo.png`
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8">
<title>Recibo ${folioRecibo(r.id_recibo)}</title>
<style>
  @page { size: letter portrait; margin: 10mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0b3d91; background: #fff; }
  .hoja { max-width: 196mm; margin: 0 auto; }
  .recibo { position: relative; border: 2px solid #1d6fb8; border-radius: 6px; padding: 5mm 6mm; height: 122mm; overflow: hidden; }
  .enc { display: flex; align-items: center; gap: 4mm; border-bottom: 2px solid #1d6fb8; padding-bottom: 3mm; margin-bottom: 4mm; }
  .logo { width: 26mm; height: auto; }
  .emp { flex: 1; font-size: 9.5px; line-height: 1.35; }
  .emp-nombre { font-size: 20px; font-weight: 800; letter-spacing: 1px; }
  .folio-caja { border: 1.5px solid #1d6fb8; border-radius: 4px; padding: 2mm 3mm; text-align: center; min-width: 32mm; }
  .folio-tit { font-size: 10px; font-weight: 700; letter-spacing: 2px; }
  .folio { font-size: 22px; font-weight: 800; color: #b91c1c; font-family: 'Courier New', monospace; }
  .copia { font-size: 9px; color: #555; margin-top: 1mm; }
  .linea, .caja { display: flex; align-items: flex-end; gap: 3mm; margin-bottom: 3.5mm; font-size: 13px; }
  .linea .val { flex: 1; border-bottom: 1px solid #1d6fb8; padding: 0 2mm 1mm; color: #000; }
  .caja { align-items: center; }
  .caja .val { flex: 1; border: 1.5px solid #1d6fb8; border-radius: 4px; padding: 2mm 3mm; color: #000; }
  .lbl { white-space: nowrap; font-weight: 700; min-width: 34mm; }
  .grande { font-size: 18px; font-weight: 800; }
  .fecha { text-align: right; font-size: 12px; color: #000; margin: 2mm 0 0; }
  .firmas { display: flex; gap: 14mm; margin-top: 14mm; }
  .firma { flex: 1; text-align: center; font-size: 11px; }
  .firma b { color: #000; }
  .raya { border-top: 1px solid #000; margin-bottom: 1mm; }
  .corte { border-top: 1.5px dashed #888; margin: 6mm 0; position: relative; }
  .corte span { position: absolute; left: 50%; top: -7px; transform: translateX(-50%); background: #fff; padding: 0 3mm; font-size: 10px; color: #888; }
  .sello { position: absolute; top: 45%; left: 50%; transform: translate(-50%, -50%) rotate(-18deg); font-size: 64px; font-weight: 900; color: rgba(185, 28, 28, .25); border: 6px solid rgba(185, 28, 28, .25); padding: 2mm 8mm; pointer-events: none; }
  .motivo { font-size: 10px; color: #b91c1c; margin-top: 2mm; }
  .btn { display: block; margin: 6mm auto; padding: 3mm 10mm; background: #1d4ed8; color: #fff; border: 0; border-radius: 4px; font-size: 14px; cursor: pointer; }
  @media print { .btn { display: none; } }
</style></head>
<body>
  <div class="hoja">
    ${bloqueRecibo(r, 'ORIGINAL', logo)}
    <div class="corte"><span>✂ recortar</span></div>
    ${bloqueRecibo(r, 'COPIA', logo)}
    <button class="btn" onclick="window.print()">Imprimir</button>
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print() }, 300) }</script>
</body></html>`
}

export function imprimirReciboHoja(r) {
  return abrirVentana(rec => buildHojaHtml(r, rec))
}

// ─── Ticket 58mm ───────────────────────────────
function buildTicketHtml(r, recursos) {
  const { logo, f400, f700 } = recursos || {}
  const f = new Date(r.fecha)
  const hora = f.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Recibo ${folioRecibo(r.id_recibo)}</title>
<style>
  @font-face { font-family: 'Comic Neue'; font-weight: 400; src: url('${f400 || window.location.origin + '/fonts/comic-neue-400.woff2'}') format('woff2'); }
  @font-face { font-family: 'Comic Neue'; font-weight: 700; src: url('${f700 || window.location.origin + '/fonts/comic-neue-700.woff2'}') format('woff2'); }
  @page { size: 58mm auto; margin: 2mm 0; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Comic Neue', 'Comic Sans MS', cursive; font-size: 11px; width: 58mm; max-width: 58mm; margin: 0 auto; padding: 3mm; color: #000; }
  .c { text-align: center; } .b { font-weight: bold; }
  .sm { font-size: 9px; color: #444; }
  .sep { border-top: 1px solid #000; margin: 4px 0; } .das { border-top: 1px dashed #666; margin: 4px 0; }
  .lbl { font-size: 9px; color: #555; margin-top: 3px; }
  .monto { font-size: 22px; font-weight: bold; text-align: center; margin: 3px 0; }
  .raya { border-top: 1px solid #000; margin: 14mm 3mm 1px; }
  .btn { display: block; width: 100%; padding: 8px; margin-top: 12px; background: #1d4ed8; color: #fff; border: none; border-radius: 4px; font-size: 13px; }
  @media print { .btn { display: none; } }
</style></head>
<body>
  <div class="c">
    ${logo ? `<img src="${logo}" style="width:38mm;display:block;margin:0 auto 2mm;">` : `<div class="b">${EMPRESA.nombre}</div>`}
    <div class="sm">${EMPRESA.direccion}</div>
    <div class="sm">Tel ${EMPRESA.telefono} · WA ${EMPRESA.whatsapp}</div>
    <div class="b" style="margin-top:3px;">RECIBO DE DEPÓSITO</div>
    <div class="b" style="font-size:14px;">N° ${folioRecibo(r.id_recibo)}</div>
    <div class="sm">${fechaLarga(r.fecha)} ${hora}</div>
    ${r.cancelado ? '<div class="b" style="font-size:16px;margin-top:3px;">*** CANCELADO ***</div>' : ''}
  </div>
  <div class="sep"></div>
  <div class="lbl">He recibido de:</div><div class="b">${esc(r.recibido_de)}</div>${r.ruta ? `<div class="lbl">Ruta: <span class="b" style="color:#000;font-size:11px;">${esc(r.ruta)}</span></div>` : ''}
  <div class="das"></div>
  <div class="lbl c">IMPORTE</div>
  <div class="monto">${fmtMXN(r.importe)}</div>
  <div class="c sm">${numeroALetras(r.importe)}</div>
  <div class="das"></div>
  <div class="lbl">En concepto de:</div><div>${esc(r.concepto)}</div>
  ${r.cancelado ? `<div class="das"></div><div class="sm">Motivo: ${esc(r.motivo_cancelacion)}</div>` : ''}
  <div class="raya"></div><div class="c sm">Entregó: ${esc(r.recibido_de)}</div>
  <div class="raya"></div><div class="c sm">Recibió: ${esc(r.registrado_por?.nombre || '')}</div>
  <div class="sep"></div>
  <div class="c sm">Conserve este recibo</div>
  <button class="btn" onclick="window.print()">Imprimir</button>
  <script>window.onload = function () { window.print() }</script>
</body></html>`
}

export function imprimirReciboTicket(r) {
  return abrirVentana(rec => buildTicketHtml(r, rec), 350, 700)
}

// ─── Texto para RawBT (32 columnas, sin acentos) ─────
const sinAcentos = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')

function partirLineas(texto, ancho) {
  const palabras = sinAcentos(texto).split(/\s+/).filter(Boolean)
  const lineas = []
  let actual = ''
  for (const p of palabras) {
    if ((actual + ' ' + p).trim().length > ancho) { if (actual) lineas.push(actual); actual = p }
    else actual = (actual + ' ' + p).trim()
  }
  if (actual) lineas.push(actual)
  return lineas
}

function textoRecibo(r) {
  const W = 32
  const sep = '='.repeat(W), das = '-'.repeat(W)
  const center = s => ' '.repeat(Math.max(0, Math.floor((W - s.length) / 2))) + s
  const f = new Date(r.fecha)
  const fecha = f.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Mexico_City' })
  const hora = f.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })
  return [
    sep,
    center('NOVEDADES CANCUN'),
    center('RECIBO DE DEPOSITO'),
    center(`No. ${folioRecibo(r.id_recibo)}`),
    center(`${fecha}  ${hora}`),
    ...(r.cancelado ? [center('*** CANCELADO ***')] : []),
    sep,
    'He recibido de:',
    ...partirLineas(r.recibido_de, W),
    ...(r.ruta ? [sinAcentos('Ruta: ' + r.ruta)] : []),
    das,
    center('IMPORTE'),
    center(`$${parseFloat(r.importe).toFixed(2)}`),
    ...partirLineas(numeroALetras(r.importe), W).map(center),
    das,
    'En concepto de:',
    ...partirLineas(r.concepto, W),
    ...(r.cancelado ? [das, ...partirLineas('Motivo: ' + r.motivo_cancelacion, W)] : []),
    '', '', '',
    center('______________________'),
    center('Entrego'),
    center(sinAcentos(r.recibido_de).slice(0, W)),
    '', '', '',
    center('______________________'),
    center('Recibio'),
    center(sinAcentos(r.registrado_por?.nombre || '').slice(0, W)),
    sep,
    center(`Tel ${EMPRESA.telefono}`),
    '', '', '',
  ].join('\n')
}

export async function compartirRecibo(r) {
  try {
    await navigator.share({ title: `Recibo ${folioRecibo(r.id_recibo)}`, text: textoRecibo(r) })
  } catch (e) {
    if (e.name !== 'AbortError') alert('No se pudo compartir: ' + e.message)
  }
}
