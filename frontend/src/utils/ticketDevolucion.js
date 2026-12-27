// Ticket de ingreso a bodega de una devolución, para compartir a RawBT
// (texto de 32 columnas sin acentos, igual que el ticket de pago: sin imagen
// para no llevar la marca de agua de la versión gratuita).
import { TELEFONO_EMPRESA_FMT } from './ticket.js'

const W = 32
const sinAcentos = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '')
const center = s => ' '.repeat(Math.max(0, Math.floor((W - s.length) / 2))) + s
const fecha = f => new Date(f).toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Mexico_City' })
const MERCANCIA = { completa: 'COMPLETA', incompleta: 'INCOMPLETA', danada: 'DANADA' }

export const folioDevolucion = id => `DEV-${String(id).padStart(4, '0')}`

function partir(texto, ancho = W) {
  const lineas = []
  let actual = ''
  for (const p of sinAcentos(texto).split(/\s+/).filter(Boolean)) {
    if ((actual + ' ' + p).trim().length > ancho) { if (actual) lineas.push(actual); actual = p.slice(0, ancho) }
    else actual = (actual + ' ' + p).trim()
  }
  if (actual) lineas.push(actual)
  return lineas
}

// Etiqueta a la izquierda y el valor a la derecha; si no cabe, va abajo.
function campo(etiqueta, valor) {
  const v = sinAcentos(valor || '-').trim() || '-'
  if (etiqueta.length + 1 + v.length <= W) return [etiqueta + ' '.repeat(W - etiqueta.length - v.length) + v]
  return [etiqueta, ...partir('  ' + v)]
}

export function textoTicketDevolucion(d) {
  const sep = '='.repeat(W), das = '-'.repeat(W)
  const jefe = d.jefe_grupo?.nombre?.trim() || ''
  const ahora = new Date()
  return [
    sep,
    center('NOVEDADES CANCUN'),
    center('INGRESO A BODEGA'),
    center('DEVOLUCION DE MERCANCIA'),
    center(folioDevolucion(d.id_devolucion)),
    sep,
    ...campo('Fecha ingreso:', fecha(d.fecha_salida)),
    ...campo('Fecha reporte:', fecha(d.fecha_ingreso)),
    das,
    ...campo('No. cuenta:', d.numero_cuenta),
    ...campo('Cliente:', d.nombre_cliente),
    ...(d.ruta ? campo('Ruta:', d.ruta) : []),
    das,
    'Producto:',
    ...partir(d.producto),
    ...campo('Llego:', MERCANCIA[d.estado_mercancia] || d.estado_mercancia),
    ...(d.notas_cierre ? ['Notas:', ...partir(d.notas_cierre)] : []),
    ...campo('Motivo:', d.motivo),
    das,
    ...campo('Promotor:', d.promotor?.nombre?.trim()),
    ...campo('Jefe de grupo:', jefe),
    ...campo('Recibio:', d.cerro?.nombre?.trim()),
    '', '', '',
    center('______________________'),
    center('Entrego (jefe de grupo)'),
    ...(jefe ? partir(jefe).map(center) : []),
    '', '', '',
    center('______________________'),
    center('Recibio en bodega'),
    ...(d.cerro?.nombre ? partir(d.cerro.nombre.trim()).map(center) : []),
    sep,
    center(sinAcentos(`Impreso ${fecha(ahora)} ${ahora.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' })}`)),
    center(`Tel ${TELEFONO_EMPRESA_FMT}`),
    '', '', '',
  ].join('\n')
}

// Debe llamarse dentro del clic (navigator.share pide gesto del usuario).
// Sin navigator.share (computadora) se copia al portapapeles.
export async function compartirTicketDevolucion(d) {
  const texto = textoTicketDevolucion(d)
  if (navigator.share) {
    try {
      await navigator.share({ title: folioDevolucion(d.id_devolucion), text: texto })
      return 'compartido'
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelado'
      throw e
    }
  }
  await navigator.clipboard.writeText(texto)
  return 'copiado'
}
