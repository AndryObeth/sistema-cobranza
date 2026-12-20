// Normaliza texto para busquedas: minusculas, sin acentos/diacriticos y sin
// espacios sobrantes. "Maria Nunez" <- "María Núñez".
// Asi una busqueda escrita sin acentos igual encuentra los nombres acentuados
// (y viceversa).
export function sinAcentos(s) {
  return (s ?? '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Contiene `termino`, ignorando acentos y mayusculas.
// Con varias palabras basta que esten todas, en cualquier orden
// ("alejo genoveva" encuentra "Genoveva  Alejo Guerra").
export function incluyeTexto(texto, termino) {
  const t = sinAcentos(texto)
  const q = sinAcentos(termino)
  if (t.includes(q)) return true
  const palabras = q.split(' ').filter(Boolean)
  return palabras.length > 1 && palabras.every(p => t.includes(p))
}

// Empieza con `termino`, ignorando acentos y mayusculas.
// Util para numeros de cuenta ("1-C" no debe casar con "11-C").
export function empiezaCon(texto, termino) {
  return sinAcentos(texto).startsWith(sinAcentos(termino))
}

// Normalizacion "fonetica" para nombres capturados con faltas de ortografia
// comunes en la zona: s/z/x/c(e,i), b/v, h muda, ll/y, qu/k/c, letras dobles.
// "Dominga Hernadez Juares" y "Dominga Hernádez Juarez" quedan iguales.
export function fonetico(s) {
  return sinAcentos(s)
    .replace(/[^a-zñ0-9 ]/g, ' ')
    .replace(/ll/g, 'y')
    .replace(/qu/g, 'k')
    .replace(/c([ei])/g, 's$1')
    .replace(/[zx]/g, 's')
    .replace(/c/g, 'k')
    .replace(/v/g, 'b')
    .replace(/h/g, '')
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

// Cada palabra del termino aparece (foneticamente) en el texto, en cualquier orden.
export function coincideNombre(texto, termino) {
  const t = fonetico(texto)
  return fonetico(termino).split(' ').filter(Boolean).every(p => t.includes(p))
}
