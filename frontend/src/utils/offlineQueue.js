import api from '../api.js'

const QUEUE_KEY = 'cobranza_offline_queue'

// ── Leer / escribir cola ──────────────────────────────────────────────────────

export function getQueue() {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]')
  } catch {
    return []
  }
}

function saveQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue))
  } catch {
    // Sin espacio en localStorage (típicamente por una foto de comprobante
    // grande). Se sueltan las imágenes de la cola para no perder los pagos:
    // el pago/visita se sincroniza igual, solo sin comprobante adjunto.
    const sinImagenes = queue.map(op => {
      if (op?.datos?.comprobante_base64) return { ...op, datos: { ...op.datos, comprobante_base64: undefined, _comprobante_descartado: true } }
      if (op?.datos?.payload?.foto_tarjeta) return { ...op, datos: { ...op.datos, payload: { ...op.datos.payload, foto_tarjeta: undefined }, _foto_descartada: true } }
      return op
    })
    localStorage.setItem(QUEUE_KEY, JSON.stringify(sinImagenes))
  }
  window.dispatchEvent(new Event('offline-queue-changed'))
}

export function queueCount() {
  return getQueue().filter(op => !op.sincronizado).length
}

// Operaciones que el servidor rechazó de verdad (no un simple fallo de red) —
// se siguen reintentando en segundo plano pero probablemente nunca se resuelvan
// solas; alguien debe revisarlas.
export function queueErrorCount() {
  return getQueue().filter(op => !op.sincronizado && op.error && !op.errorEsDeRed).length
}

// ── Agregar operación a la cola ───────────────────────────────────────────────

export function encolarPago(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_PAGO',
    datos,
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

export function encolarVisita(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_VISITA',
    datos,
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

export function encolarCambioDia(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'PUT_DIA',
    datos, // { id_cliente, dia_cobranza }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

export function encolarUbicacion(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'PUT_UBICACION',
    datos, // { id_cliente, latitud, longitud, plus_code }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Ubicación con etiqueta (Domicilio, Trabajo...) del panel de ubicaciones —
// distinta de encolarUbicacion(), que solo corrige lat/lng del cliente.
export function encolarUbicacionNombrada(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'UBICACION_NOMBRADA',
    datos, // { idCliente, editando (id_ubicacion o null), payload }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Completar datos del cliente (teléfono, referencias, día de cobro...) desde
// Primera visita — PUT /clientes/:id espera el objeto completo, no un parche.
export function encolarClienteCompleto(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'PUT_CLIENTE_COMPLETO',
    datos, // { id_cliente, form }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Frecuencia/fecha de primer cobro de una cuenta (Primera visita y Cobranza).
export function encolarFrecuencia(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'PUT_FRECUENCIA',
    datos, // { id_cuenta, cambios }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Liquidación anticipada con descuento (Cobranza.jsx) — a diferencia de un
// pago normal, siempre deja la cuenta en $0/liquidada, así que se puede
// calcular y mostrar un ticket provisional completo sin esperar a sincronizar.
export function encolarLiquidacionAnticipada(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_LIQUIDACION_ANTICIPADA',
    datos, // { id_cuenta, idempotency_key, origen_pago }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Primer filtro / segundo visto bueno / regresar de Primera visita.
export function encolarVerificacion(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_VERIFICACION',
    datos, // { id_cuenta, accion: 'visitar' | 'aprobar-final' | 'regresar', aprobar, notas }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Arqueo de tarjeta (Supervisión). Lleva idempotency_key en el payload.
export function encolarArqueo(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'PUT_ARQUEO',
    datos, // { id_auditoria, payload }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Reporte de devolución (Cobranza). Lleva idempotency_key.
export function encolarDevolucion(datos) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_DEVOLUCION',
    datos, // { id_cuenta, motivo, comentario, idempotency_key, _meta }
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Alta de cliente sin señal (jefe de grupo en campo). Lleva idempotency_key;
// `_grupo` = esa misma clave, para que una venta a este cliente nuevo se suba
// después de él (van en la misma fila de la cola).
export function encolarCliente(payload) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_CLIENTE',
    datos:        { payload, _grupo: payload.idempotency_key, _meta: { cliente_nombre: payload.nombre } },
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Venta sin señal. `cliente_local` = idempotency_key del alta del cliente si
// todavía no se sube (se resuelve al sincronizar). Lleva idempotency_key propia.
export function encolarVenta(payload, { cliente_local = null, cliente_nombre = '' } = {}) {
  const queue = getQueue()
  const operacion = {
    id:           crypto.randomUUID(),
    tipo:         'POST_VENTA',
    datos:        { payload, cliente_local, _grupo: cliente_local || `venta-${payload.idempotency_key}`, _meta: { cliente_nombre } },
    timestamp:    Date.now(),
    sincronizado: false,
    error:        null,
  }
  queue.push(operacion)
  saveQueue(queue)
  return operacion
}

// Clientes dados de alta sin señal que ya se subieron: clave local -> id_cliente
const CLAVE_CLIENTES_LOCALES = 'clientes_locales_subidos'
function guardarClienteSubido(clave, id) {
  try {
    const m = JSON.parse(localStorage.getItem(CLAVE_CLIENTES_LOCALES) || '{}')
    m[clave] = id
    localStorage.setItem(CLAVE_CLIENTES_LOCALES, JSON.stringify(m))
  } catch { /* no crítico */ }
}
export function idClienteSubido(clave) {
  try { return JSON.parse(localStorage.getItem(CLAVE_CLIENTES_LOCALES) || '{}')[clave] ?? null } catch { return null }
}
// Altas y ventas que siguen en la cola (para mostrarlas como "por subir")
export function clientesEnCola() {
  return getQueue().filter(op => op.tipo === 'POST_CLIENTE' && !op.sincronizado).map(op => ({ ...op.datos.payload, _op: op }))
}
export function ventasEnCola() {
  return getQueue().filter(op => op.tipo === 'POST_VENTA' && !op.sincronizado)
}

// ── Sincronizar la cola completa ──────────────────────────────────────────────

// Envía UNA operación de la cola. Devuelve { sincronizado, error, errorEsDeRed }.
async function enviarOperacion(op) {
  try {
    if (op.tipo === 'POST_PAGO') {
      await api.post('/pagos', op.datos, { timeout: 20000 })
    } else if (op.tipo === 'POST_VISITA') {
      await api.post('/visitas', op.datos, { timeout: 20000 })
    } else if (op.tipo === 'PUT_DIA') {
      await api.put(`/clientes/${op.datos.id_cliente}/dia-cobranza`, { dia_cobranza: op.datos.dia_cobranza }, { timeout: 20000 })
    } else if (op.tipo === 'PUT_UBICACION') {
      await api.put(`/clientes/${op.datos.id_cliente}/coordenadas`, {
        latitud: op.datos.latitud, longitud: op.datos.longitud, plus_code: op.datos.plus_code
      }, { timeout: 20000 })
    } else if (op.tipo === 'UBICACION_NOMBRADA') {
      const { idCliente, editando, payload } = op.datos
      if (editando) {
        await api.put(`/clientes/${idCliente}/ubicaciones/${editando}`, payload, { timeout: 20000 })
      } else {
        await api.post(`/clientes/${idCliente}/ubicaciones`, payload, { timeout: 20000 })
      }
    } else if (op.tipo === 'PUT_CLIENTE_COMPLETO') {
      await api.put(`/clientes/${op.datos.id_cliente}`, op.datos.form, { timeout: 20000 })
    } else if (op.tipo === 'PUT_FRECUENCIA') {
      await api.put(`/pagos/cuenta/${op.datos.id_cuenta}/frecuencia`, op.datos.cambios, { timeout: 20000 })
    } else if (op.tipo === 'POST_VERIFICACION') {
      const { id_cuenta, accion, aprobar, notas } = op.datos
      await api.post(`/cuentas/${id_cuenta}/verificacion/${accion}`, { aprobar, notas }, { timeout: 20000 })
    } else if (op.tipo === 'PUT_ARQUEO') {
      await api.put(`/auditorias/${op.datos.id_auditoria}/registrar`, op.datos.payload, { timeout: 30000 })
    } else if (op.tipo === 'POST_DEVOLUCION') {
      const { _meta, ...payload } = op.datos
      await api.post('/devoluciones', payload, { timeout: 20000 })
    } else if (op.tipo === 'POST_CLIENTE') {
      const r = await api.post('/clientes', op.datos.payload, { timeout: 20000 })
      guardarClienteSubido(op.datos.payload.idempotency_key, r.data.id_cliente)
    } else if (op.tipo === 'POST_VENTA') {
      const payload = { ...op.datos.payload }
      if (op.datos.cliente_local) {
        const id = idClienteSubido(op.datos.cliente_local)
        if (!id) return { sincronizado: false, error: 'El cliente de esta venta todavía no se sube (revisa su alta)', errorEsDeRed: false }
        payload.id_cliente = id
      }
      await api.post('/ventas', payload, { timeout: 30000 })
    } else if (op.tipo === 'POST_LIQUIDACION_ANTICIPADA') {
      const { id_cuenta, idempotency_key, origen_pago } = op.datos
      await api.post(`/cuentas/${id_cuenta}/liquidar-anticipado`, { idempotency_key, origen_pago }, { timeout: 20000 })
    }
    return { sincronizado: true, error: null, errorEsDeRed: false }
  } catch (err) {
    // Sin err.response = fallo de red/tiempo agotado (se reintentará solo).
    // Con err.response = el servidor lo rechazó de verdad (necesita revisión).
    return {
      sincronizado: false,
      error: err.response?.data?.error || 'Error de red',
      errorEsDeRed: !err.response,
    }
  }
}

// Clave para serializar: dos operaciones sobre la MISMA cuenta/cliente van una
// tras otra (evita pisarse el saldo); las de cuentas distintas van en paralelo.
function claveOrden(op) {
  return String(op.datos?._grupo ?? op.datos?.id_cuenta ?? op.datos?.id_cliente ?? op.datos?.idCliente ?? op.id)
}

// `onProgreso(hecho, total)` — para mostrar avance. `concurrencia` = cuántas
// cuentas distintas se suben a la vez.
export async function sincronizarCola(onProgreso, concurrencia = 5) {
  const pendientes = getQueue().filter(op => !op.sincronizado)
  if (pendientes.length === 0) return { sincronizados: 0, errores: 0, red: 0 }

  // Agrupar por cuenta/cliente; dentro de un grupo es secuencial, entre grupos
  // se procesan hasta `concurrencia` grupos a la vez.
  const grupos = new Map()
  for (const op of pendientes) {
    const k = claveOrden(op)
    if (!grupos.has(k)) grupos.set(k, [])
    grupos.get(k).push(op)
  }
  const colas = [...grupos.values()]

  const resultados = {}
  let hecho = 0
  const total = pendientes.length
  let siguiente = 0

  const worker = async () => {
    while (siguiente < colas.length) {
      const grupo = colas[siguiente++]
      for (const op of grupo) {
        const r = await enviarOperacion(op)
        resultados[op.id] = r
        hecho++
        if (onProgreso) onProgreso(hecho, total)
        // Si este grupo fallo por red, no seguir con el resto del grupo:
        // probablemente todos van a fallar y perdemos tiempo.
        if (r.errorEsDeRed) {
          for (let i = grupo.indexOf(op) + 1; i < grupo.length; i++) {
            resultados[grupo[i].id] = { sincronizado: false, error: 'Error de red', errorEsDeRed: true }
            hecho++
            if (onProgreso) onProgreso(hecho, total)
          }
          break
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrencia, colas.length) }, worker))

  // Fusionar contra la cola actual (releída) — el usuario pudo encolar más
  // mientras esto corría.
  const actual = getQueue()
  const actualizada = actual
    .map(op => resultados[op.id] ? { ...op, ...resultados[op.id] } : op)
    .filter(op => !op.sincronizado)
  saveQueue(actualizada)

  const vals = Object.values(resultados)
  return {
    sincronizados: vals.filter(r => r.sincronizado).length,
    errores:       vals.filter(r => !r.sincronizado && !r.errorEsDeRed).length,
    red:           vals.filter(r => r.errorEsDeRed).length,
  }
}

// ── Revisar operaciones rechazadas (aviso "rechazado(s) por el servidor") ───

export function operacionesRechazadas() {
  return getQueue().filter(op => !op.sincronizado && op.error && !op.errorEsDeRed)
}

// Reintenta una sola operación. Devuelve el resultado de enviarOperacion.
export async function reintentarOperacion(id) {
  const op = getQueue().find(o => o.id === id)
  if (!op) return { sincronizado: true, error: null, errorEsDeRed: false }
  const r = await enviarOperacion(op)
  saveQueue(getQueue().map(o => o.id === id ? { ...o, ...r } : o).filter(o => !o.sincronizado))
  return r
}

export function descartarOperacion(id) {
  saveQueue(getQueue().filter(o => o.id !== id))
}

// ── Limpiar operaciones con error manualmente ─────────────────────────────────

export function limpiarErrores() {
  const queue = getQueue().filter(op => !op.error)
  saveQueue(queue)
}

// ── Listener de reconexión ────────────────────────────────────────────────────
// Se llama desde el componente que quiera reaccionar al evento online.
// Retorna una función para cancelar el listener.

export function onReconexion(callback) {
  const handler = async () => {
    if (navigator.onLine) {
      const resultado = await sincronizarCola()
      callback(resultado)
    }
  }
  window.addEventListener('online', handler)
  return () => window.removeEventListener('online', handler)
}
