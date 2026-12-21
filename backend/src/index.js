const express = require('express')
const cors = require('cors')
require('dotenv').config()

const app = express()
// Render está detrás de un proxy inverso; sin esto, Express no puede leer
// la IP real del cliente desde X-Forwarded-For (necesario para el rate limit de login).
app.set('trust proxy', 1)
app.use(cors())
// Límite por defecto de Express es 100kb — una foto comprimida en base64
// (comprobante de depósito, tarjeta del arqueo) puede pasarlo y se rechazaba
// con 413 antes de llegar a la ruta.
app.use(express.json({ limit: '5mb' }))

// Rutas
app.use('/api/auth',      require('./routes/auth'))
app.use('/api/clientes',  require('./routes/clientes'))
app.use('/api/productos', require('./routes/productos'))
app.use('/api/ventas',    require('./routes/ventas'))
app.use('/api/pagos',     require('./routes/pagos'))
app.use('/api/usuarios',  require('./routes/usuarios'))
app.use('/api/visitas',    require('./routes/visitas'))
app.use('/api/dashboard', require('./routes/dashboard'))
app.use('/api/cortes',   require('./routes/cortes'))
app.use('/api/cuentas',  require('./routes/cuentas'))
app.use('/api/uploads',     require('./routes/uploads'))
app.use('/api/lista-negra', require('./routes/listaNegra'))
app.use('/api/mayoristas', require('./routes/mayoristas'))
app.use('/api/prestamos-empleados', require('./routes/prestamosEmpleados'))
app.use('/api/depositos', require('./routes/depositos'))
app.use('/api/abonos-no-reportados', require('./routes/abonosNoReportados'))
app.use('/api/auditorias', require('./routes/auditorias'))
app.use('/api/devoluciones', require('./routes/devoluciones'))

app.get('/', (req, res) => {
  res.json({ mensaje: 'Sistema cobranza activo ✅' })
})

const PORT = process.env.PORT || 3000
app.listen(PORT, () => {
  console.log(`Servidor corriendo en http://localhost:${PORT}`)
})