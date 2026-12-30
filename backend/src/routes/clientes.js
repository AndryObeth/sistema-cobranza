const express = require('express')
const router = express.Router()
const auth = require('../middlewares/auth')
const { PrismaClient } = require('@prisma/client')
const prisma = new PrismaClient()

// Autorización de clientes de campo: lo que registra un jefe de grupo queda
// "por autorizar"; la oficina (admin/secretaria) revisa los datos y lo autoriza.
const PUEDEN_AUTORIZAR = ['administrador', 'secretaria']
const esJefe = (u) => u.rol === 'jefe_camioneta'
// El jefe solo ve sus registros pendientes; los demás no ven los pendientes en Clientes
const filtroAutorizacion = (u) => esJefe(u)
  ? { id_vendedor_alta: u.id, datos_autorizados: false }
  : { datos_autorizados: true }
const CAMPOS_CLIENTE = ['nombre', 'alias', 'telefono', 'municipio', 'colonia', 'direccion', 'referencias', 'ruta', 'dia_cobranza', 'observaciones_generales']

const GMAPS_KEY = process.env.GOOGLE_MAPS_KEY || 'AIzaSyCyxJz71a1Sxghckwxiq00PKckjbSeK0vg'

async function geocodearPlusCode(plusCode) {
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(plusCode)}&key=${GMAPS_KEY}`
    const resp = await fetch(url)
    const data = await resp.json()
    if (data.status === 'OK' && data.results?.[0]) {
      return data.results[0].geometry.location // { lat, lng }
    }
  } catch {}
  return null
}

async function plusCodeDesdeCoordenadas(lat, lng) {
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${GMAPS_KEY}`
    const resp = await fetch(url)
    const data = await resp.json()
    if (data.status === 'OK') {
      return data.plus_code?.global_code || null
    }
  } catch {}
  return null
}

// GET /api/clientes — listar todos (el jefe de grupo: solo sus registros por autorizar)
router.get('/', auth, async (req, res) => {
  try {
    const where = { activo: true, ...filtroAutorizacion(req.usuario) }
    if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
      where.ruta = { in: req.usuario.rutas_asignadas }
    }
    const clientes = await prisma.cliente.findMany({
      where,
      orderBy: { nombre: 'asc' },
      select: {
        id_cliente: true, numero_expediente: true, nombre: true, alias: true,
        telefono: true, municipio: true, colonia: true, direccion: true,
        referencias: true, ruta: true, estado_cliente: true, nivel_riesgo: true,
        observaciones_generales: true, latitud: true, longitud: true,
        plus_code: true, dia_cobranza: true, activo: true,
        datos_autorizados: true, fecha_alta: true,
      }
    })
    res.json(clientes)
  } catch {
    res.status(500).json({ error: 'Error al obtener clientes' })
  }
})

// GET /api/clientes/opciones — lista ligera (id, nombre, expediente) para
// elegir cliente al registrar una venta. La lista completa es pesada y con
// señal lenta la app terminaba mostrando una copia vieja sin los clientes nuevos.
router.get('/opciones', auth, async (req, res) => {
  try {
    const where = { activo: true }
    if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
      where.ruta = { in: req.usuario.rutas_asignadas }
    }
    const clientes = await prisma.cliente.findMany({
      where, orderBy: { nombre: 'asc' },
      select: { id_cliente: true, nombre: true, numero_expediente: true },
    })
    res.json(clientes)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener clientes', detalle: error.message })
  }
})

// GET /api/clientes/valores-distintos — municipios y colonias distintos con conteo
// (para detectar y corregir errores de ortografía que dividen un mismo lugar en varios)
router.get('/valores-distintos', auth, async (req, res) => {
  try {
    const where = { activo: true }
    if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
      where.ruta = { in: req.usuario.rutas_asignadas }
    }
    const clientes = await prisma.cliente.findMany({
      where,
      select: { municipio: true, colonia: true, ruta: true }
    })
    const contar = (campo) => {
      const mapa = new Map()
      clientes.forEach(c => {
        const v = c[campo]?.trim()
        if (!v) return
        mapa.set(v, (mapa.get(v) || 0) + 1)
      })
      return [...mapa.entries()].map(([valor, count]) => ({ valor, count }))
    }
    res.json({ municipios: contar('municipio'), colonias: contar('colonia'), rutas: contar('ruta') })
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener valores', detalle: error.message })
  }
})

// GET /api/clientes/por-autorizar — clientes de campo pendientes (admin/secretaria)
router.get('/por-autorizar', auth, async (req, res) => {
  try {
    if (!PUEDEN_AUTORIZAR.includes(req.usuario.rol)) return res.status(403).json({ error: 'Sin permiso' })
    const pendientes = await prisma.cliente.findMany({
      where: { activo: true, datos_autorizados: false },
      orderBy: { fecha_alta: 'asc' },
      select: {
        id_cliente: true, numero_expediente: true, nombre: true, alias: true, telefono: true,
        municipio: true, colonia: true, direccion: true, referencias: true, ruta: true,
        dia_cobranza: true, observaciones_generales: true, latitud: true, longitud: true,
        fecha_alta: true, foto_fachada: false,
        vendedor_alta: { select: { id_usuario: true, nombre: true } },
        cuentas: { select: { numero_cuenta: true, estado_cuenta: true, estado_verificacion: true } },
      },
    })
    // Posibles duplicados por teléfono (últimos 10 dígitos) contra clientes ya autorizados
    const tel = t => String(t || '').replace(/\D/g, '').slice(-10)
    const tels = [...new Set(pendientes.map(c => tel(c.telefono)).filter(t => t.length === 10))]
    const conTel = tels.length ? await prisma.cliente.findMany({
      where: { activo: true, datos_autorizados: true, telefono: { not: null } },
      select: { id_cliente: true, numero_expediente: true, nombre: true, telefono: true },
    }) : []
    const porTel = new Map()
    conTel.forEach(c => { const t = tel(c.telefono); if (tels.includes(t)) porTel.set(t, [...(porTel.get(t) || []), c]) })
    res.json(pendientes.map(c => ({ ...c, mismo_telefono: porTel.get(tel(c.telefono)) || [] })))
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener clientes por autorizar', detalle: error.message })
  }
})

// GET /api/clientes/por-autorizar/conteo — badge del menú
router.get('/por-autorizar/conteo', auth, async (req, res) => {
  try {
    if (!PUEDEN_AUTORIZAR.includes(req.usuario.rol)) return res.json({ pendientes: 0 })
    res.json({ pendientes: await prisma.cliente.count({ where: { activo: true, datos_autorizados: false } }) })
  } catch (error) {
    res.status(500).json({ error: 'Error al contar' })
  }
})

// PUT /api/clientes/:id/autorizar — { ...datos corregidos, notas } (admin/secretaria)
router.put('/:id/autorizar', auth, async (req, res) => {
  try {
    if (!PUEDEN_AUTORIZAR.includes(req.usuario.rol)) return res.status(403).json({ error: 'Solo administrador o secretaria pueden autorizar' })
    const id = parseInt(req.params.id)
    const actual = await prisma.cliente.findUnique({ where: { id_cliente: id }, select: { datos_autorizados: true } })
    if (!actual) return res.status(404).json({ error: 'Cliente no encontrado' })
    if (actual.datos_autorizados) return res.status(400).json({ error: 'Este cliente ya estaba autorizado' })
    const b = req.body || {}
    const data = {}
    for (const k of CAMPOS_CLIENTE) {
      if (b[k] === undefined) continue
      data[k] = k === 'nombre' ? String(b[k] || '').replace(/\s+/g, ' ').trim() : (b[k] || null)
    }
    if (data.nombre === '') return res.status(400).json({ error: 'El nombre no puede quedar vacío' })
    const cliente = await prisma.cliente.update({
      where: { id_cliente: id },
      data: {
        ...data,
        datos_autorizados: true, fecha_autorizacion: new Date(), id_autorizo: req.usuario.id,
        notas_autorizacion: (b.notas || '').trim() || null,
      },
      select: { id_cliente: true, numero_expediente: true, nombre: true },
    })
    res.json(cliente)
  } catch (error) {
    res.status(500).json({ error: 'Error al autorizar cliente', detalle: error.message })
  }
})

// GET /api/clientes/:id — detalle de un cliente
router.get('/:id', auth, async (req, res) => {
  try {
    const cliente = await prisma.cliente.findFirst({
      where: { id_cliente: parseInt(req.params.id), ...(esJefe(req.usuario) ? { id_vendedor_alta: req.usuario.id } : {}) },
      include: {
        cuentas: {
          orderBy: { fecha_inicio: 'desc' }
        },
        ventas: {
          orderBy: { fecha_venta: 'desc' },
          include: {
            detalles: true,
            vendedor: { select: { nombre: true } }
          }
        },
        seguimientos: {
          orderBy: { fecha_registro: 'desc' },
          take: 10,
          include: {
            usuario: { select: { nombre: true } }
          }
        },
        cambios: {
          orderBy: { fecha_cambio: 'desc' }
        }
      }
    })
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' })
    res.json(cliente)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener cliente', detalle: error.message })
  }
})

// ── Historial de cambios del cliente (ruta, número de cuenta, producto,
// plan, traspasos entre perfiles, etc.) — solo administrador puede
// registrar/editar/eliminar; cualquiera que vea el expediente puede leerlo
// (ya viene incluido en GET /:id).

const TIPOS_CAMBIO = ['ruta', 'numero_cuenta', 'producto', 'plan', 'traspaso_cuenta', 'otro']

router.post('/:id/cambios', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede registrar cambios' })
    }
    const id_cliente = parseInt(req.params.id)
    const { tipo_cambio, numero_cuenta, descripcion, valor_anterior, valor_nuevo, fecha_cambio } = req.body

    if (!TIPOS_CAMBIO.includes(tipo_cambio)) {
      return res.status(400).json({ error: `tipo_cambio inválido. Debe ser uno de: ${TIPOS_CAMBIO.join(', ')}` })
    }
    if (!descripcion || !descripcion.trim()) {
      return res.status(400).json({ error: 'Se requiere una descripción del cambio' })
    }

    const cliente = await prisma.cliente.findUnique({ where: { id_cliente } })
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' })

    const cambio = await prisma.cambioCliente.create({
      data: {
        id_cliente,
        tipo_cambio,
        numero_cuenta: numero_cuenta || null,
        descripcion: descripcion.trim(),
        valor_anterior: valor_anterior || null,
        valor_nuevo: valor_nuevo || null,
        fecha_cambio: fecha_cambio ? new Date(fecha_cambio + 'T12:00:00') : new Date(),
        registrado_por: req.usuario.nombre,
      }
    })
    res.status(201).json(cambio)
  } catch (error) {
    res.status(500).json({ error: 'Error al registrar el cambio', detalle: error.message })
  }
})

router.put('/cambios/:id_cambio', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede editar cambios' })
    }
    const id_cambio = parseInt(req.params.id_cambio)
    const { tipo_cambio, numero_cuenta, descripcion, valor_anterior, valor_nuevo, fecha_cambio } = req.body

    if (tipo_cambio && !TIPOS_CAMBIO.includes(tipo_cambio)) {
      return res.status(400).json({ error: `tipo_cambio inválido. Debe ser uno de: ${TIPOS_CAMBIO.join(', ')}` })
    }
    const existente = await prisma.cambioCliente.findUnique({ where: { id_cambio } })
    if (!existente) return res.status(404).json({ error: 'Cambio no encontrado' })

    const cambio = await prisma.cambioCliente.update({
      where: { id_cambio },
      data: {
        ...(tipo_cambio && { tipo_cambio }),
        ...(numero_cuenta !== undefined && { numero_cuenta: numero_cuenta || null }),
        ...(descripcion && { descripcion: descripcion.trim() }),
        ...(valor_anterior !== undefined && { valor_anterior: valor_anterior || null }),
        ...(valor_nuevo !== undefined && { valor_nuevo: valor_nuevo || null }),
        ...(fecha_cambio && { fecha_cambio: new Date(fecha_cambio + 'T12:00:00') }),
      }
    })
    res.json(cambio)
  } catch (error) {
    res.status(500).json({ error: 'Error al editar el cambio', detalle: error.message })
  }
})

router.delete('/cambios/:id_cambio', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede eliminar cambios' })
    }
    const id_cambio = parseInt(req.params.id_cambio)
    const existente = await prisma.cambioCliente.findUnique({ where: { id_cambio } })
    if (!existente) return res.status(404).json({ error: 'Cambio no encontrado' })
    await prisma.cambioCliente.delete({ where: { id_cambio } })
    res.json({ mensaje: 'Cambio eliminado' })
  } catch (error) {
    res.status(500).json({ error: 'Error al eliminar el cambio', detalle: error.message })
  }
})

// POST /api/clientes/importar-lote — inserción masiva (debe ir antes de /:id)
router.post('/importar-lote', auth, async (req, res) => {
  if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
    return res.status(403).json({ error: 'Solo el administrador puede importar clientes' })
  }
  const clientes = req.body // array de clientes
  if (!Array.isArray(clientes) || clientes.length === 0) {
    return res.status(400).json({ error: 'Se requiere un array de clientes' })
  }

  const resultados = { creados: 0, reactivados: 0, omitidos: [], errores: [] }

  for (const data of clientes) {
    if (!data.numero_expediente) { resultados.errores.push({ cliente: data.nombre, error: 'Falta numero_expediente' }); continue }
    try {
      const existente = await prisma.cliente.findUnique({ where: { numero_expediente: data.numero_expediente } })
      if (existente) {
        if (existente.activo) {
          resultados.omitidos.push({ numero_expediente: data.numero_expediente, nombre: data.nombre, motivo: 'Ya existe y está activo' })
          continue
        }
        await prisma.cliente.update({
          where: { id_cliente: existente.id_cliente },
          data: { ...data, activo: true, id_vendedor_alta: req.usuario.id }
        })
        resultados.reactivados++
      } else {
        await prisma.cliente.create({
          data: { ...data, id_vendedor_alta: req.usuario.id }
        })
        resultados.creados++
      }
    } catch (e) {
      resultados.errores.push({ cliente: data.nombre, error: e.message })
    }
  }

  res.status(201).json({ mensaje: 'Importación completada', ...resultados })
})

// POST /api/clientes — crear cliente
router.post('/', auth, async (req, res) => {
  try {
    const b = req.body

    // Idempotencia: el alta hecha sin señal se reintenta desde la cola offline
    // con la misma clave; si ya llegó, se devuelve el cliente que se creó.
    const idempotency_key = typeof b.idempotency_key === 'string' && b.idempotency_key ? b.idempotency_key : null
    if (idempotency_key) {
      const existente = await prisma.cliente.findUnique({ where: { idempotency_key } })
      if (existente) return res.status(200).json(existente)
    }

    const data = {
      idempotency_key,
      nombre:                  String(b.nombre || '').replace(/\s+/g, ' ').trim(),
      alias:                   b.alias                   || null,
      telefono:                b.telefono                || null,
      municipio:               b.municipio               || null,
      colonia:                 b.colonia                 || null,
      direccion:               b.direccion               || null,
      referencias:             b.referencias             || null,
      ruta:                    b.ruta                    || null,
      estado_cliente:          b.estado_cliente          || 'activo',
      nivel_riesgo:            b.nivel_riesgo            || null,
      observaciones_generales: b.observaciones_generales || null,
      dia_cobranza:            b.dia_cobranza            || null,
      id_vendedor_alta:        req.usuario.id,
      // Lo que registra un jefe de grupo en campo lo revisa la oficina
      datos_autorizados:       !esJefe(req.usuario),
    }

    // Campos agregados en migraciones posteriores — solo incluir si el cliente los conoce
    if (b.latitud  != null) data.latitud  = parseFloat(b.latitud)
    if (b.longitud != null) data.longitud = parseFloat(b.longitud)
    if (b.plus_code)        data.plus_code = b.plus_code

    // Al subir la cola varias altas pueden llegar juntas y tomar el mismo
    // número de expediente (choca con el índice único): se reintenta con el siguiente.
    let cliente
    for (let intento = 0; ; intento++) {
      const ultimo = await prisma.cliente.findFirst({
        orderBy: { numero_expediente: 'desc' },
        select:  { numero_expediente: true }
      })
      const siguiente = (ultimo ? parseInt(ultimo.numero_expediente, 10) + 1 : 1) + intento
      try {
        cliente = await prisma.cliente.create({ data: { ...data, numero_expediente: String(siguiente).padStart(4, '0') } })
        break
      } catch (e) {
        if (e.code === 'P2002' && String(e.meta?.target).includes('numero_expediente') && intento < 5) continue
        throw e
      }
    }
    res.status(201).json(cliente)
  } catch (error) {
    if (error.code === 'P2002' && String(error.meta?.target).includes('idempotency_key') && req.body.idempotency_key) {
      const existente = await prisma.cliente.findUnique({ where: { idempotency_key: req.body.idempotency_key } })
      if (existente) return res.status(200).json(existente)
    }
    res.status(500).json({ error: 'Error al crear cliente', detalle: error.message })
  }
})

// POST /api/clientes/geocodificar-lote — geocodifica clientes sin coordenadas (server-side)
router.post('/geocodificar-lote', auth, async (req, res) => {
  const apiKey = process.env.GOOGLE_MAPS_KEY
  if (!apiKey) return res.status(500).json({ error: 'GOOGLE_MAPS_KEY no configurada en el servidor' })

  const where = { activo: true, OR: [{ latitud: null }, { longitud: null }] }
  if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
    where.ruta = { in: req.usuario.rutas_asignadas }
  }
  const clientes = await prisma.cliente.findMany({
    where,
    select: { id_cliente: true, nombre: true, direccion: true, colonia: true, municipio: true }
  })

  let exitosos = 0
  const fallidos = []
  const errores_detalle = []

  for (const c of clientes) {
    const intentos = [
      [c.direccion, c.colonia, c.municipio, 'Oaxaca, México'].filter(Boolean).join(', '),
      [c.municipio, 'Oaxaca, México'].filter(Boolean).join(', '),
    ]

    let colocado = false
    let ultimoStatus = null
    for (const dir of intentos) {
      if (!dir.trim() || colocado) continue
      try {
        const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(dir)}&key=${apiKey}`
        const resp = await fetch(url)
        const data = await resp.json()
        ultimoStatus = data.status
        if (data.status === 'OK' && data.results?.[0]) {
          const { lat, lng } = data.results[0].geometry.location
          await prisma.cliente.update({
            where: { id_cliente: c.id_cliente },
            data: { latitud: lat, longitud: lng }
          })
          exitosos++
          colocado = true
        }
      } catch (err) {
        ultimoStatus = err.message
      }
    }
    if (!colocado) {
      fallidos.push(c.nombre)
      errores_detalle.push({ nombre: c.nombre, status: ultimoStatus })
    }
  }

  res.json({ total: clientes.length, exitosos, fallidos, errores_detalle })
})

// GET /api/clientes/sin-coordenadas — clientes sin lat/lng
router.get('/sin-coordenadas', auth, async (req, res) => {
  try {
    const where = { activo: true, OR: [{ latitud: null }, { longitud: null }] }
    if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
      where.ruta = { in: req.usuario.rutas_asignadas }
    }
    const clientes = await prisma.cliente.findMany({
      where,
      select: { id_cliente: true, nombre: true, direccion: true, municipio: true, colonia: true, ruta: true }
    })
    res.json(clientes)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener clientes', detalle: error.message })
  }
})

// PUT /api/clientes/:id/dia-cobranza — cambiar el día de cobranza de un cliente
// (el cobrador puede reacomodar su propia ruta entre días, sin depender del admin)
router.put('/:id/dia-cobranza', auth, async (req, res) => {
  try {
    const { dia_cobranza } = req.body
    const DIAS_VALIDOS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo']
    if (dia_cobranza != null && !DIAS_VALIDOS.includes(dia_cobranza)) {
      return res.status(400).json({ error: 'Día inválido' })
    }
    const idCliente = parseInt(req.params.id)

    if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
      const actual = await prisma.cliente.findUnique({ where: { id_cliente: idCliente }, select: { ruta: true } })
      if (!actual || !req.usuario.rutas_asignadas.includes(actual.ruta)) {
        return res.status(403).json({ error: 'No puedes modificar clientes fuera de tu ruta' })
      }
    }

    const cliente = await prisma.cliente.update({
      where: { id_cliente: idCliente },
      data: { dia_cobranza: dia_cobranza || null }
    })
    res.json({ dia_cobranza: cliente.dia_cobranza })
  } catch (error) {
    res.status(500).json({ error: 'Error al cambiar el día de cobranza', detalle: error.message })
  }
})

// PUT /api/clientes/:id/coordenadas — guardar lat/lng (y plus_code opcional) de un cliente
router.put('/:id/coordenadas', auth, async (req, res) => {
  try {
    const { latitud, longitud, plus_code } = req.body
    if (latitud == null || longitud == null) {
      return res.status(400).json({ error: 'Se requieren latitud y longitud' })
    }
    const data = { latitud: parseFloat(latitud), longitud: parseFloat(longitud) }
    if (plus_code) data.plus_code = plus_code
    const cliente = await prisma.cliente.update({
      where: { id_cliente: parseInt(req.params.id) },
      data
    })
    res.json({ ok: true, latitud: cliente.latitud, longitud: cliente.longitud, plus_code: cliente.plus_code })
  } catch (error) {
    res.status(500).json({ error: 'Error al guardar coordenadas', detalle: error.message })
  }
})

// PUT /api/clientes/:id/plus-code — guardar plus_code y opcionalmente geocodear
router.put('/:id/plus-code', auth, async (req, res) => {
  try {
    const { plus_code } = req.body
    const data = { plus_code: plus_code || null }

    // Si tiene coordenadas el cliente, generar plus_code desde ellas si no se proveyó
    if (!plus_code) {
      const actual = await prisma.cliente.findUnique({
        where: { id_cliente: parseInt(req.params.id) },
        select: { latitud: true, longitud: true }
      })
      if (actual?.latitud && actual?.longitud) {
        data.plus_code = await plusCodeDesdeCoordenadas(actual.latitud, actual.longitud)
      }
    }

    const cliente = await prisma.cliente.update({
      where: { id_cliente: parseInt(req.params.id) },
      data
    })
    res.json({ plus_code: cliente.plus_code })
  } catch (error) {
    res.status(500).json({ error: 'Error al guardar plus code', detalle: error.message })
  }
})

// ── Ubicaciones ──────────────────────────────────────────────────────────────

// GET /api/clientes/:id/ubicaciones
router.get('/:id/ubicaciones', auth, async (req, res) => {
  try {
    const ubicaciones = await prisma.ubicacionCliente.findMany({
      where: { id_cliente: parseInt(req.params.id), activo: true },
      orderBy: [{ es_principal: 'desc' }, { id_ubicacion: 'asc' }]
    })
    res.json(ubicaciones)
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener ubicaciones', detalle: error.message })
  }
})

// POST /api/clientes/:id/ubicaciones
router.post('/:id/ubicaciones', auth, async (req, res) => {
  try {
    const { etiqueta, nombre_contacto, descripcion, latitud, longitud, plus_code, es_principal, idempotency_key } = req.body
    if (!etiqueta?.trim()) return res.status(400).json({ error: 'La etiqueta es requerida' })
    const idCliente = parseInt(req.params.id)

    // Idempotencia: misma razón que pagos/visitas/ventas — con señal
    // intermitente la ubicación puede guardarse pero la confirmación se
    // pierde, y el reintento la duplicaba.
    if (idempotency_key) {
      const existente = await prisma.ubicacionCliente.findUnique({ where: { idempotency_key } })
      if (existente) return res.status(200).json(existente)
    }

    if (es_principal) {
      await prisma.ubicacionCliente.updateMany({
        where: { id_cliente: idCliente, es_principal: true },
        data:  { es_principal: false }
      })
    }
    const data = { id_cliente: idCliente, etiqueta: etiqueta.trim(),
      nombre_contacto: nombre_contacto || null, descripcion: descripcion || null,
      es_principal: !!es_principal, idempotency_key: idempotency_key || null }
    if (latitud  != null) data.latitud   = parseFloat(latitud)
    if (longitud != null) data.longitud  = parseFloat(longitud)
    if (plus_code)        data.plus_code = plus_code
    const ubicacion = await prisma.ubicacionCliente.create({ data })
    // Sincronizar coordenadas al cliente cuando es ubicación principal
    if (es_principal && (latitud != null || plus_code)) {
      const clienteData = {}
      if (latitud  != null) clienteData.latitud  = parseFloat(latitud)
      if (longitud != null) clienteData.longitud = parseFloat(longitud)
      if (plus_code)        clienteData.plus_code = plus_code
      await prisma.cliente.update({ where: { id_cliente: idCliente }, data: clienteData })
    }
    res.status(201).json(ubicacion)
  } catch (error) {
    if (error.code === 'P2002' && error.meta?.target?.includes('idempotency_key') && req.body.idempotency_key) {
      const existente = await prisma.ubicacionCliente.findUnique({ where: { idempotency_key: req.body.idempotency_key } })
      if (existente) return res.status(200).json(existente)
    }
    res.status(500).json({ error: 'Error al crear ubicación', detalle: error.message })
  }
})

// PUT /api/clientes/:id/ubicaciones/:uid
router.put('/:id/ubicaciones/:uid', auth, async (req, res) => {
  try {
    const { etiqueta, nombre_contacto, descripcion, latitud, longitud, plus_code, es_principal } = req.body
    const idCliente = parseInt(req.params.id)
    const idUbic    = parseInt(req.params.uid)
    if (es_principal) {
      await prisma.ubicacionCliente.updateMany({
        where: { id_cliente: idCliente, es_principal: true, id_ubicacion: { not: idUbic } },
        data:  { es_principal: false }
      })
    }
    const data = {}
    if (etiqueta)                    data.etiqueta        = etiqueta.trim()
    if (nombre_contacto !== undefined) data.nombre_contacto = nombre_contacto || null
    if (descripcion     !== undefined) data.descripcion     = descripcion     || null
    if (latitud  != null) data.latitud   = parseFloat(latitud)
    if (longitud != null) data.longitud  = parseFloat(longitud)
    if (plus_code !== undefined) data.plus_code = plus_code || null
    if (es_principal !== undefined)  data.es_principal    = !!es_principal
    const ubicacion = await prisma.ubicacionCliente.update({ where: { id_ubicacion: idUbic }, data })
    // Sincronizar coordenadas al cliente cuando es ubicación principal
    if (es_principal && (latitud != null || plus_code)) {
      const clienteData = {}
      if (data.latitud  != null) clienteData.latitud  = data.latitud
      if (data.longitud != null) clienteData.longitud = data.longitud
      if (data.plus_code)        clienteData.plus_code = data.plus_code
      if (Object.keys(clienteData).length > 0) {
        await prisma.cliente.update({ where: { id_cliente: idCliente }, data: clienteData })
      }
    }
    res.json(ubicacion)
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar ubicación', detalle: error.message })
  }
})

// DELETE /api/clientes/:id/ubicaciones/:uid
router.delete('/:id/ubicaciones/:uid', auth, async (req, res) => {
  try {
    await prisma.ubicacionCliente.update({
      where: { id_ubicacion: parseInt(req.params.uid) },
      data:  { activo: false }
    })
    res.json({ ok: true })
  } catch (error) {
    res.status(500).json({ error: 'Error al eliminar ubicación', detalle: error.message })
  }
})

// PUT /api/clientes/asignar-dia-lote — asignar día de cobranza a todos los clientes de una zona
router.put('/asignar-dia-lote', auth, async (req, res) => {
  try {
    const { municipio, colonia, dia_cobranza } = req.body
    if (!municipio && !colonia) {
      return res.status(400).json({ error: 'Se requiere municipio o colonia' })
    }
    const DIAS_VALIDOS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo']
    if (dia_cobranza != null && !DIAS_VALIDOS.includes(dia_cobranza)) {
      return res.status(400).json({ error: 'Día inválido' })
    }
    const where = { activo: true }
    if (req.usuario.rol === 'cobrador' && req.usuario.rutas_asignadas?.length) {
      where.ruta = { in: req.usuario.rutas_asignadas }
    }
    if (municipio) where.municipio = municipio
    if (colonia)   where.colonia   = colonia

    const resultado = await prisma.cliente.updateMany({
      where,
      data: { dia_cobranza: dia_cobranza || null }
    })
    res.json({ actualizados: resultado.count })
  } catch (error) {
    res.status(500).json({ error: 'Error al asignar día de cobranza', detalle: error.message })
  }
})

// PUT /api/clientes/fusionar-valor — corregir ortografía de municipio/colonia en lote
router.put('/fusionar-valor', auth, async (req, res) => {
  try {
    if (!['administrador', 'supervisor_cobranza'].includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'Solo el administrador puede corregir estos datos' })
    }
    const { campo, valores_originales, valor_final } = req.body
    if (!['municipio', 'colonia', 'ruta'].includes(campo)) {
      return res.status(400).json({ error: 'Campo inválido' })
    }
    if (!Array.isArray(valores_originales) || valores_originales.length === 0) {
      return res.status(400).json({ error: 'Se requiere al menos un valor original' })
    }
    if (!valor_final?.trim()) {
      return res.status(400).json({ error: 'Se requiere el valor final' })
    }

    // Los valores originales llegan recortados (así los agrupa /valores-distintos),
    // pero el dato real en la BD puede tener espacios al inicio/final que rompen
    // una comparación exacta — por eso se compara recortando ambos lados en JS
    // en vez de un "where: { in: valores_originales } }" directo.
    // Rutas distintas nunca se fusionan (solo "c" / "C " → "C"): una fusión
    // A/C/D/E/F/G → E dejó a los cobradores sin cartera.
    if (campo === 'ruta') {
      const norm = v => String(v).trim().toUpperCase()
      if (valores_originales.some(v => norm(v) !== norm(valor_final))) {
        return res.status(400).json({ error: 'No se pueden juntar rutas distintas. Para cambiar la ruta de clientes, edítalos uno por uno.' })
      }
    }

    const buscados = new Set(valores_originales.map(v => v.trim()))
    const candidatos = await prisma.cliente.findMany({
      where: { [campo]: { not: null } },
      select: { id_cliente: true, [campo]: true }
    })
    const idsCoincidentes = candidatos
      .filter(c => buscados.has(c[campo].trim()))
      .map(c => c.id_cliente)

    const resultado = await prisma.cliente.updateMany({
      where: { id_cliente: { in: idsCoincidentes } },
      data: { [campo]: valor_final.trim() }
    })
    res.json({ actualizados: resultado.count })
  } catch (error) {
    res.status(500).json({ error: 'Error al corregir valores', detalle: error.message })
  }
})

// PUT /api/clientes/:id — actualizar cliente
router.put('/:id', auth, async (req, res) => {
  try {
    const b = req.body
    // El jefe de grupo solo corrige sus registros que aún no autoriza la oficina
    if (esJefe(req.usuario)) {
      const propio = await prisma.cliente.findFirst({ where: { id_cliente: parseInt(req.params.id), id_vendedor_alta: req.usuario.id } })
      if (!propio) return res.status(403).json({ error: 'Solo puedes corregir los clientes que tú registraste' })
      if (propio.datos_autorizados) return res.status(403).json({ error: 'Ya lo autorizó la oficina; pide ahí cualquier corrección' })
    }

    const data = {
      nombre:                  String(b.nombre || '').replace(/\s+/g, ' ').trim(),
      alias:                   b.alias                   || null,
      telefono:                b.telefono                || null,
      municipio:               b.municipio               || null,
      colonia:                 b.colonia                 || null,
      direccion:               b.direccion               || null,
      referencias:             b.referencias             || null,
      ruta:                    b.ruta                    || null,
      estado_cliente:          b.estado_cliente          || 'activo',
      nivel_riesgo:            b.nivel_riesgo            || null,
      observaciones_generales: b.observaciones_generales || null,
      dia_cobranza:            b.dia_cobranza            || null,
    }

    if (b.latitud  != null) data.latitud  = parseFloat(b.latitud)
    if (b.longitud != null) data.longitud = parseFloat(b.longitud)
    if (b.plus_code) {
      data.plus_code = b.plus_code
      if (!b.latitud) {
        const coords = await geocodearPlusCode(b.plus_code)
        if (coords) { data.latitud = coords.lat; data.longitud = coords.lng }
      }
    }

    const cliente = await prisma.cliente.update({
      where: { id_cliente: parseInt(req.params.id) },
      data
    })
    res.json(cliente)
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar cliente', detalle: error.message })
  }
})

module.exports = router