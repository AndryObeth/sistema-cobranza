// Importe con letra para recibos: 1500.5 → "MIL QUINIENTOS PESOS 50/100 M.N."
const UNIDADES = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE']
const DIEZ_A_VEINTINUEVE = [
  'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE',
  'VEINTE', 'VEINTIÚN', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE',
]
const DECENAS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA']
const CENTENAS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS']

// 0–999
function centenas(n) {
  if (n === 0) return ''
  if (n === 100) return 'CIEN'
  const c = Math.floor(n / 100), r = n % 100
  const partes = []
  if (c) partes.push(CENTENAS[c])
  if (r >= 10 && r < 30) partes.push(DIEZ_A_VEINTINUEVE[r - 10])
  else if (r >= 30) {
    const d = Math.floor(r / 10), u = r % 10
    partes.push(u ? `${DECENAS[d]} Y ${UNIDADES[u]}` : DECENAS[d])
  } else if (r > 0) partes.push(UNIDADES[r])
  return partes.join(' ')
}

// Entero 0–999,999,999
function entero(n) {
  if (n === 0) return 'CERO'
  const millones = Math.floor(n / 1_000_000)
  const miles = Math.floor((n % 1_000_000) / 1000)
  const resto = n % 1000
  const partes = []
  if (millones) partes.push(millones === 1 ? 'UN MILLÓN' : `${centenas(millones)} MILLONES`)
  if (miles) partes.push(miles === 1 ? 'MIL' : `${centenas(miles)} MIL`)
  if (resto) partes.push(centenas(resto))
  return partes.join(' ')
}

export function numeroALetras(monto) {
  const total = Math.round(parseFloat(monto || 0) * 100)
  const pesos = Math.floor(total / 100)
  const centavos = String(total % 100).padStart(2, '0')
  // "UN MILLÓN DE PESOS", "DOS MILLONES DE PESOS" (millones exactos llevan "DE")
  const letras = entero(pesos)
  const de = pesos >= 1_000_000 && pesos % 1_000_000 === 0 ? ' DE' : ''
  return `${letras}${de} ${pesos === 1 ? 'PESO' : 'PESOS'} ${centavos}/100 M.N.`
}
