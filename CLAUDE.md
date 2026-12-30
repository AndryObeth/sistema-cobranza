# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Descripción del Proyecto

Sistema ERP de gestión de crédito y cobranza para **Novedades Cancún** (Tuxtepec, Oaxaca). Maneja ventas a crédito de productos del hogar, cobranza en ruta, comisiones, cortes semanales y seguimiento de clientes.

## Despliegue

| Servicio | Plataforma | URL / ID |
|---|---|---|
| Frontend | Vercel | https://sistema-cobranza-hazel.vercel.app |
| Backend | Render | `cobranza-backend-p8gs` → `https://cobranza-backend-p8gs.onrender.com` |
| Base de datos | Supabase (PostgreSQL) | AWS Sa-East-1 |

### Variables de entorno

**Frontend (Vercel):**
- `VITE_GOOGLE_MAPS_KEY` — API Key de Google Maps (mapas interactivos, geocodificación, Plus Codes)
- `VITE_API_URL` — URL del backend en Render (`/api` incluido)

**Backend (Render):**
- `DATABASE_URL` — Supabase pooling (PgBouncer, puerto 6543)
- `DIRECT_URL` — Supabase directo (puerto 5432, para migraciones)
- `JWT_SECRET` — Firma de tokens JWT
- `GOOGLE_MAPS_KEY` — Geocodificación server-side
- `PORT` — 3000

## Comandos frecuentes

```bash
# Backend
cd backend
npm run dev          # nodemon src/index.js
npm start            # prisma migrate deploy && node src/index.js (producción)

# Migraciones
cd backend
npx prisma migrate dev --name nombre_migracion   # nueva migración (desarrollo)
npx prisma migrate deploy                         # aplicar en producción
npx prisma generate                               # regenerar cliente Prisma

# Frontend
cd frontend
npm run dev          # Vite dev server
npm run build        # build de producción
```

## Stack Tecnológico

**Frontend:** React 18 + Vite + Tailwind CSS + React Router v7 + Axios + `@react-google-maps/api` + `open-location-code` + vite-plugin-pwa (Workbox)

**Backend:** Node.js + Express 5 + Prisma 6 + bcryptjs + jsonwebtoken + multer + xlsx

**DB:** PostgreSQL vía Supabase + Prisma ORM

## Arquitectura

```
sistema-cobranza/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma          # 19 modelos de datos
│   │   └── migrations/
│   └── src/
│       ├── index.js               # Entry point Express
│       ├── middlewares/auth.js    # JWT middleware → req.usuario
│       └── routes/                # Un archivo por recurso
│           ├── auth.js, clientes.js, ventas.js, pagos.js
│           ├── cuentas.js, productos.js, usuarios.js
│           ├── cortes.js, visitas.js, dashboard.js, uploads.js
└── frontend/
    └── src/
        ├── api.js                 # Axios instance con baseURL y token interceptor
        ├── context/AuthContext.jsx
        ├── components/Layout.jsx
        └── pages/
            ├── auth/Login.jsx
            ├── clientes/Clientes.jsx   # CRUD + geocodificación + Plus Codes + XLSX import
            ├── ventas/Ventas.jsx
            ├── cobranza/Cobranza.jsx   # Vista dedicada para cobradores
            ├── mapa/Mapa.jsx           # Google Maps con marcadores de clientes
            ├── cortes/Cortes.jsx
            ├── visitas/Visitas.jsx
            ├── productos/Productos.jsx
            ├── usuarios/Usuarios.jsx
            ├── dashboard/Dashboard.jsx
            └── listado/Listado.jsx
```

## Rutas del Backend

Todas las rutas excepto `POST /api/auth/login` requieren `Authorization: Bearer <token>`.

El middleware `auth.js` solo usa el JWT para probar identidad (`decoded.id`); en cada request vuelve a leer `rol`, `rutas_asignadas` (array, un cobrador puede tener varias rutas) y `activo` frescos de la BD e inyecta `req.usuario = { id, nombre, rol, rutas_asignadas }`. Así un cambio de rol/rutas/desactivación hecho por el admin aplica de inmediato, sin esperar a que expire el token viejo (12h).

| Método | Ruta | Notas |
|---|---|---|
| POST | `/api/auth/login` | Devuelve JWT válido 12h |
| GET/POST/PUT | `/api/clientes` | Cobradores ven solo sus rutas asignadas |
| POST | `/api/clientes/importar-lote` | Solo admin, formato XLSX |
| POST | `/api/clientes/geocodificar-lote` | Google Geocoding server-side |
| PUT | `/api/clientes/:id/coordenadas` | Guardar lat/lng |
| PUT | `/api/clientes/:id/plus-code` | Generar/guardar Plus Code desde coordenadas |
| GET/POST/PUT | `/api/ventas` | |
| GET | `/api/pagos/cartera/:id_cobrador` | Cuentas activas/atraso/moroso del cobrador |
| GET | `/api/pagos/cuenta/:id` | Detalle con últimos 10 pagos |
| GET | `/api/pagos/todas-cuentas` | Filtrado por rutas si es cobrador |
| GET | `/api/pagos/por-fecha?fecha=YYYY-MM-DD` | Cobros del día agrupados por cobrador (admin/supervisor/secretaria) |
| POST | `/api/pagos` | Registrar pago, actualiza saldo y comisiones. Acepta `idempotency_key` opcional (ver Confiabilidad offline) e `id_auditoria` (abono cobrado por el supervisor en un arqueo, ver Supervisión) |
| GET | `/api/pagos/comentarios` | Pagos con `observaciones` no leídas, admin/supervisor (para el panel de Dashboard) |
| PUT | `/api/pagos/:id/marcar-leido` | Marca un comentario de pago como leído |
| PUT | `/api/pagos/comentarios/marcar-todos-leidos` | Marca todos los comentarios pendientes como leídos |
| PUT | `/api/pagos/cuenta/:id/frecuencia` | Frecuencia + horario preferido |
| GET/POST/PUT | `/api/cuentas` | Cambio de plan, reestructuras |
| POST | `/api/cuentas/:id/cancelar` | Admin/supervisor. `motivo`, `notas`, `enviar_mp` opcional (manda a Lista Negra con saldo y último abono) |
| GET/POST/PUT/DELETE | `/api/lista-negra` | GET todos los roles; escritura solo admin (DELETE = baja lógica) |
| GET/POST/PUT/DELETE | `/api/prestamos-empleados`, `/:id/movimientos` | Préstamos a Empleados, solo admin (ver sección) |
| GET/POST/PUT | `/api/productos` | POST/PUT solo admin (precios) |
| GET/POST/PUT/DELETE | `/api/usuarios` | Escritura solo admin (antes no se verificaba rol). DELETE solo borra usuarios sin historial (ventas, pagos, cortes, arqueos…); con historial responde `puede_desactivar` y la pantalla ofrece desactivarlo. Las contraseñas son bcrypt: no se pueden ver, solo cambiar (la pantalla muestra una vez la recién puesta para copiar/enviar) |
| GET | `/api/dashboard/resumen` | KPIs del día |
| GET/POST | `/api/cortes` | Cortes cobrador y vendedor |
| GET | `/api/cortes/grafica-rutas?periodo=semana|quincena|mes|bimestre&n=12&dia_semana=1&dia=1` | Solo admin. Cobranza por ruta (la del cliente) y periodo (hora México). El admin elige dónde empieza: semana `dia_semana` (0=dom…6=sáb, default lunes); quincena `dia` 1–13 (empieza el `dia` y el `dia+15`); mes/bimestre `dia` 1–28 (bimestre en pares ene–feb…). En semanal, `rutas_semana={"E":0}` da a cada ruta su propio día de inicio (cobradores que trabajan dom–vie, sáb–jue…; el día de descanso cae en la semana que termina) y devuelve sus periodos en `por_ruta`; el total suma por posición. Devuelve inicios (`semanas`) y `fines`; la pantalla recuerda la elección (incluido "⚙️ Días por ruta", inicio y fin por ruta) en localStorage, sin enganches/descuentos/ajustes/no reportados. La usa Cortes → 📈 Gráfica rutas (`TabGraficaRutas.jsx`): barras por periodo, total y una por ruta; un periodo terminado que se aleja ±25% del promedio de sus 4 anteriores se marca ▼ bajó / ▲ subió |
| GET | `/api/cortes/cobrador/resumen/:id_cobrador?fecha_inicio&fecha_fin` | Sin parámetros = semana actual (lun-dom, calculada en horario México); con parámetros = rango libre |
| GET/POST | `/api/visitas` | Seguimientos y visitas programadas. POST acepta `idempotency_key` opcional |
| POST/GET | `/api/uploads/fachada/:id` | Foto de fachada en base64 |
| GET | `/api/auditorias?vista=por_visitar\|anomalias\|historial` | Arqueos. Supervisor ve solo los suyos; admin todos. Sin foto ni saldo en listas |
| GET | `/api/auditorias/conteo`, `/api/auditorias/cobradores` | Badge del menú / resumen por cobrador |
| POST | `/api/auditorias/tarjetero` | `{ id_cobrador }` agrega TODO el tarjetero del cobrador como `por_visitar` (un `id_lote` por supervisión) |
| GET | `/api/auditorias/revisiones` | Avance de cada supervisión con pendientes (total, revisadas, cuadran, anomalías) |
| PUT | `/api/auditorias/revisiones/:id_lote/cerrar` | Solo admin: termina la supervisión, lo no visitado queda `cancelada` |
| GET/POST | `/api/auditorias/buscar?q=`, `/api/auditorias` | Agregar una cuenta específica (origen manual) |
| GET | `/api/auditorias/:id` | Detalle con foto y últimos 20 pagos (pagos solo si ya se realizó) |
| PUT | `/api/auditorias/:id/registrar` | Captura en campo; servidor compara. Acepta `idempotency_key` |
| PUT | `/api/auditorias/:id/resolver`, `/:id/cancelar` | Solo admin |
| POST | `/api/devoluciones` | Reportar devolución (cobrador/supervisor en sus rutas, admin). `{ id_cuenta, motivo, comentario, idempotency_key }`; cancela la cuenta al instante |
| GET | `/api/devoluciones?estado=&q=&id_jefe=`, `/conteo` | Admin (todas) y jefe_camioneta (solo donde es jefe de grupo o promotor). Lista y badge de pendientes |
| GET/POST | `/api/devoluciones/buscar-cuenta?q=`, `/:id/mp` | Solo admin: buscar cuenta para registrar (incluye canceladas) y mandar al cliente a MP |
| PUT | `/api/devoluciones/:id`, `/:id/recibir`, `/:id/no-procede` | Solo admin: cambiar jefe de grupo/promotor, registrar mercancía recibida, regresar (reactiva la cuenta) |

## Roles y Acceso

| Rol | Acceso |
|---|---|
| `administrador` | Todo |
| `supervisor_cobranza` | Cobranza, Agenda, Mapa, Lista Negra (lectura), Cortes, **Primera visita** (primer filtro de cuentas nuevas) y **Supervisión** (arqueos a cobradores). Redirige a `/cobranza` al login. Solo ve cartera/agenda de sus `rutas_asignadas`; solo puede cobrar en cuentas pendientes de verificación o el abono que da el cliente durante un arqueo. **No puede** cancelar cuentas, aplicar descuentos ni aprobar/reabrir cortes (solo admin, bloqueado en backend) |
| `secretaria` | Clientes, Productos, Ventas, Autorizar clientes |
| `vendedor` | Clientes, Productos, Ventas |
| `cobrador` | Cobranza, Visitas, Mapa (filtrado por `rutas_asignadas`) |
| `jefe_camioneta` | **Mis registros** (en vez de Clientes: solo los clientes que él registró y la oficina aún no autoriza, ver "Autorización de clientes de campo"), Productos (solo lectura), Ventas (solo las suyas: `id_jefe_camioneta` o `id_vendedor` = él, también en `GET /ventas/:id`), Mapa, Lista Negra (lectura) y Devoluciones (solo lectura, las que tiene como jefe de grupo o promotor, con badge de pendientes) |

Cobradores y jefe_camioneta reciben datos filtrados por `rutas_asignadas` (array — un cobrador puede tener más de una ruta) en clientes, cuentas y mapa.

## Reglas del Negocio

### Ventas y Enganche
- **Enganche objetivo** = 10% del `precio_final_total`
- Si `enganche_recibido < enganche_objetivo` → el resto queda como **enganche regado** (pendiente de recuperar)
- **Sobreenganche** = `enganche_recibido - enganche_objetivo` (si pagó de más)
- `monto_reportado_negocio` = `precio_final_total - enganche_para_vendedor`
- Planes: `contado_directo`, `un_mes`, `dos_meses`, `tres_meses`, `largo_plazo`

### Descuentos por Plan
- **Plan 1 mes (`un_mes`):** 30% de descuento sobre `precio_original_total`
- `precio_final_total` = `precio_original_total × 0.70`
- `saldo_inicial` = `precio_final_total - abono_inicial`
- `saldo_actual` = `precio_final_total - total_abonado` (enganche + pagos registrados)
- **Plan 2/3 meses (`dos_meses`, `tres_meses`):** precio tomado del producto (`precio_2_meses`, `precio_3_meses`). Ojo: `precio_3_meses` suele ser el pago semanal redondeado hacia arriba × 12, no el 20% exacto (ej. $3,500 → $240×12 = $2,880, no $2,800)
- **Liquidación anticipada de 3 meses:** usa **20% exacto** sobre `precio_original_total` (`precioLiquidacionAnticipada()` en `cuentas.js` y su réplica en `frontend/src/utils/liquidacionAnticipada.js`), NO el `precio_3_meses` del producto. Cambios de plan y ventas nuevas a 3 meses siguen usando el precio del producto

### Lista Negra (MP / mala paga)
- Modelo `ListaNegra`, página `/lista-negra`. Alta manual solo admin (`POST /api/lista-negra`)
- Al cancelar una cuenta en Cobranza (`POST /cuentas/:id/cancelar`, admin/supervisor) se puede marcar **"Mandar a MP"** (`enviar_mp: true`): en la misma transacción crea el registro con datos del cliente + `id_cliente`, `numero_cuenta`, `saldo_pendiente`, `ultimo_abono_monto`, `ultimo_abono_fecha` (campos opcionales, vacíos en altas manuales)
- **MP en Clientes** (`Clientes.jsx`, solo frontend): pestañas Todos / Activos / MP con contador (Activos = cuentas reales sin MP). Cada registro de Lista Negra se liga a un cliente por `id_cliente`, o en altas manuales por nombre fonético igual (`fonetico()` en `utils/texto.js`). Una coincidencia solo por nombre se confirma con teléfono (últimos 10 dígitos, tolera 1 dígito distinto) o colonia; si no coincide ninguno se marca **"⚠ ¿MP?"** en ámbar con los datos del MP para verificar (homónimos). Registros MP sin expediente también aparecen en la lista (no editables, al tocarlos muestran el motivo)
- **Localidades en Lista Negra**: selectores municipio → colonia con conteo y tarjetas agrupadas por municipio. Municipio/colonia se agrupan por clave normalizada (sin estado "Oax/Veracruz", sin "Jose/Villa", sin artículos, fonética), porque se capturan de muchas formas. "Generar lista" abre hoja imprimible/PDF de "NO VENDER" (municipio > colonia, con casilla ☐) para jefes de grupo; "Compartir" manda el mismo listado en texto (`navigator.share`, o portapapeles en escritorio)
- Búsqueda de nombres tolerante: `fonetico()`/`coincideNombre()` en `utils/texto.js` ignoran acentos, s/z/x/c(e,i), b/v, h muda, ll/y, qu/k, letras dobles y orden de palabras. Se usa en Clientes (caso real: "Juares" en MP vs "Juarez" en Clientes no se encontraba)

### Comisiones
- **Cobrador:** 12% de cada pago registrado (por defecto)
- **Vendedor:** Comisión basada en recuperación de enganche regado
  - Estados: `pendiente_recuperacion` → `lista_para_corte` → `pagada`
- Cortes de vendedor: tipo `cinco` (día 5) o `veinte` (día 20)

### Cuentas
- Al crear una venta a plazo se genera automáticamente una `Cuenta`
- `semanas_atraso` se incrementa si no hay pagos en tiempo
- `nivel_reestructura` registra cuántas veces se reestructuró la cuenta
- `beneficio_vigente` = false si el cliente no cumple condiciones de plan

### Supervisión — arqueo de tarjeta (`/supervision`, modelo `AuditoriaCuenta`)
- Objetivo: detectar cobradores que cobran y no registran (o registran tarde / de menos). El cliente tiene una **tarjeta física** de abonos; el supervisor la revisa en su domicilio.
- **Supervisión de tarjetero completo** (`POST /auditorias/tarjetero`): el supervisor elige un cobrador y durante la semana recorre **todas** sus cuentas (no una muestra). Se crean todas como `por_visitar` con el mismo `id_lote` (las que ya estaban pendientes no se duplican). La lista se ordena por `dia_cobranza` → colonia → nombre, con filtro por día (default: hoy) y búsqueda; arriba una barra de avance por supervisión. Las señales de riesgo (sin pagos en 21+ días, 2+ visitas sin cobro en 30 días, atraso, casi liquidada) se guardan en `motivos_seleccion` solo como aviso "poner atención". Además se puede agregar una cuenta suelta (`origen: manual`).
- **Rutas compartidas** (ej. D/F/G entre varios cobradores): la cuenta se atribuye a quien registró su **último cobro** (`ultimoCobradorPorCuenta()`), no solo a quien tiene la ruta.
- **Captura a ciegas**: el formulario no muestra el saldo del sistema. Se captura resultado (`revisada` / `sin_tarjeta` / `no_localizado`), saldo de la tarjeta, último abono (fecha y monto), si el cliente reporta pagos no reflejados, foto de la tarjeta y GPS del celular.
- **Comparación (backend)**: saldo del sistema *al momento de la visita* = `saldo_actual` + lo que bajaron los pagos con `created_at` posterior a la visita (así un abono registrado justo después de que pasó el supervisor igual se detecta; se guardan como `pagos_posteriores`). Anomalía si `|saldo_sistema − saldo_tarjeta| ≥ $1`, si la tarjeta tiene un abono más reciente que el último pago registrado, o si el cliente reporta inconsistencia.
- **Faltante acumulado**: suma de diferencias **positivas** (tarjeta con menos deuda que el sistema) en anomalías pendientes + confirmadas; las aclaradas y las diferencias negativas no suman. Se muestra en la barra de avance de cada supervisión, en un recuadro arriba de Anomalías/Historial (desglosado por cobrador) y en la tarjeta de cada cobrador (`faltante_pendiente`, `faltante_confirmado`, `faltante_total`). Ese recuadro tiene **"📄 PDF de faltantes"** (`utils/reporteFaltantes.js`): hoja carta horizontal con los faltantes por aclarar y confirmados, agrupados por cobrador con subtotales (respeta el filtro de cobrador de la pantalla) y aparte las anomalías sin monto.
- Búsqueda en la lista: si lo escrito tiene números se busca como número de cuenta exacto o sin letra ("80" → "80-E"), nunca por contener el texto ("80-E" no trae "480-E"); la cuenta exacta sale primero.
- **Abono en supervisión**: si el cliente quiere abonar, el supervisor primero guarda el arqueo y después usa "💵 El cliente quiere abonar". Es un `POST /pagos` con `id_auditoria`: el backend solo lo acepta si el arqueo es de ese supervisor y de esa cuenta, ya se capturó (no `por_visitar`/`no_realizada`/`cancelada`), tiene menos de 7 días y es el único abono de ese arqueo. Es la única excepción al bloqueo de cobro del supervisor en cuentas aprobadas. El pago queda a nombre del supervisor, con su comisión del 12% y en su corte, y con `Pago.id_auditoria` (migración `20261205200000_pago_en_supervision`). Como se crea después de la visita, la comparación ya lo descuenta. `ultimoCobradorPorCuenta()` lo ignora para no "quitarle" la cuenta al cobrador, y en el detalle del arqueo sale como "💵 en supervisión", no como registro tardío. Sin señal, el arqueo se encola con `id_cuenta` para que la cola lo suba antes que el abono.
- **💸 Abonos no reportados** (pestaña en Supervisión, modelo `AbonoNoReportado`, `routes/abonosNoReportados.js` en `/api/abonos-no-reportados`, migración `20261212180000_abonos_no_reportados`): abonos que el cliente sí pagó (anotados en la tarjeta del cobrador o del cliente) y que el cobrador no registró ni entregó. Los capturan supervisor o admin (cuenta, cobrador responsable —sugerido por último cobro/ruta—, fecha anotada, monto, foto, comentario). Bajan el saldo del cliente con un `Pago` tipo **`abono_no_reportado`** a nombre del cobrador y con la fecha de la tarjeta: **sin comisión**, fuera de cortes, dashboard, cobros por fecha y comentarios (`POST /pagos` rechaza ese tipo). Suman al faltante (por aclarar → `confirmado` | `aclarado`, solo admin): en `sumasFaltante()` (tarjeta del cobrador, `faltante_no_reportado`), en el recuadro de faltantes y en el PDF. Si un arqueo de la misma cuenta, visitado después de la fecha del abono, ya tenía diferencia positiva, esa parte se guarda en `monto_en_arqueo` y no se suma dos veces. El supervisor ve solo los que él capturó.
- **Faltantes cobrados al cobrador** (`utils/faltantes.js`, migración `20261214120000_faltantes_cobrador`): el faltante es dinero que el cliente sí pagó, así que se le cobra al cobrador. Al **confirmar** una anomalía con diferencia positiva (`PUT /auditorias/:id/resolver`), en la misma transacción: (1) el saldo del cliente baja hasta lo que marca su tarjeta con un `Pago` tipo **`ajuste_faltante`** (sin comisión, fuera de cortes, dashboard y cobros por fecha; `POST /pagos` lo rechaza; no mueve `fecha_ultimo_pago`), descontando lo que un abono no reportado ya bajó por ese arqueo (`monto_en_arqueo`); (2) el faltante se carga como `prestamo` en la cuenta del cobrador en **Préstamos a Empleados** (la crea si no tiene). Un abono no reportado confirmado solo se carga (`monto − monto_en_arqueo`), porque su saldo ya se había bajado. Si otro arqueo de la misma cuenta ya se cobró después de esta visita, esa parte no se cobra dos veces (es el mismo dinero). Queda en `faltante_aplicado`, `monto_ajuste_saldo`, `monto_cargo_cobrador`, `id_pago_ajuste` e `id_movimiento_prestamo`. Los confirmados de antes se aplican con el botón "Aplicar faltantes confirmados" (`GET /auditorias/faltantes/sin-aplicar`, `POST /auditorias/faltantes/aplicar`, solo admin).
- **Repaso de no localizadas**: en "Por visitar" el chip "🔁 Repaso no localizadas" (o el botón en el detalle de un arqueo `no_realizada`) vuelve a abrir la captura. `PUT /auditorias/:id/registrar` con `repaso: true` acepta un arqueo `no_realizada` y lo recaptura; la 1ª visita queda anotada en `comentario`. Ya recapturado, el abono en supervisión funciona igual (se avisa al supervisor que capture el saldo de la tarjeta de antes de su abono).
- **Agregar domicilio**: si el cliente no tiene coordenadas, la tarjeta "Por visitar" lo avisa y el arqueo (antes y después de guardar) muestra "📍 agregar domicilio". El supervisor toma el GPS en la casa (muestra la precisión) más dirección/referencias opcionales y se guarda como ubicación principal "Domicilio" (`POST /clientes/:id/ubicaciones`, que también pone lat/lng/plus_code al cliente). Sin señal entra a la cola (`UBICACION_NOMBRADA`).
- **Supervisión cerrada** (`AuditoriaCuenta.supervision_cerrada`, migración `20261213180000_supervision_cerrada`): al cerrarla el admin, todo el lote queda marcado. El supervisor ya no ve sus anomalías, repaso ni abonos no reportados (el historial sí); el admin los sigue viendo hasta resolverlos, pero sin repaso.
- Estados: `por_visitar → sin_anomalia | anomalia | no_realizada` (`no_realizada → sin_anomalia | anomalia` por repaso); `anomalia → aclarada | confirmada` (solo admin, con nota); `por_visitar → cancelada` (solo admin).
- Funciona sin señal: lista cacheada (`api-auditorias`) y el registro entra a la cola offline (`PUT_ARQUEO`).

### Depósitos — recibos (`Cortes → 🏦 Depósitos`, modelo `ReciboDeposito`)
- Reemplaza el talonario físico "He recibido de / Importe / Cantidad con letra / En concepto de". Enfocado en cobradores: "He recibido de" es una lista solo de cobradores y supervisores activos; al elegirlo se pone su ruta (`ReciboDeposito.ruta`, migración `20261209190000_recibo_deposito_ruta`; si tiene varias se elige), y sale impresa. Solo administrador (`/api/depositos`: GET con `q`/`desde`/`hasta`, POST, `PUT /:id/cancelar` con motivo).
- **Forma de pago** (`monto_efectivo`, `transferencias` JSON `[{ monto, referencia }]`, migración `20261215120000_recibo_forma_pago`): se captura el efectivo y una o varias transferencias (con referencia, ej. la cuenta del cliente); el importe es la suma. Sale desglosada en hoja, ticket e imagen RawBT, y la lista muestra totales de efectivo y transferencia. Los recibos de antes quedan sin desglose.
- Folio = `id_recibo` (consecutivo desde 0001). No se borran, se **cancelan** (quedan con sello CANCELADO) para que no haya huecos en la numeración.
- Impresión (`utils/reciboDeposito.js`): hoja carta con **original y copia** (línea para recortar, firmas Entregó/Recibió), ticket 58mm y texto RawBT. Importe con letra con `utils/numeroALetras.js`. Datos fiscales/dirección de la empresa en `EMPRESA` del mismo archivo.
- Migración `20261209180000_recibos_deposito`.

### Devoluciones (`/devoluciones`, modelo `Devolucion`, `routes/devoluciones.js`, migración `20261221120000_devoluciones`)
- Sustituye el formato físico "Control de Devoluciones" (N° cuenta, jefe de grupo, promotor, cliente, dirección, producto, fecha de ingreso, firma, fecha de salida, firma); antes la tarjeta física se perdía.
- **Reporte** (Cobranza → "📦 Devolución" en la cuenta; cobrador, supervisor —solo sus rutas— y admin): motivo + comentario. En la misma transacción la cuenta y la venta se **cancelan** ("Producto devuelto — motivo"), así deja de salir en cobranza; los abonos se quedan como están. Sin señal entra a la cola offline (`POST_DEVOLUCION`, con `idempotency_key`).
- Se copian al reportar: número de cuenta, cliente, dirección, producto, ruta y saldo (el formato no cambia si luego se edita el cliente). **Jefe de grupo** = `venta.id_jefe_camioneta`, **promotor** = `venta.id_vendedor`; el admin los puede cambiar mientras está pendiente. Se guardan `estado_cuenta_anterior` y `estatus_venta_anterior`.
- Estados: `pendiente` → `recibida` (admin registra fecha de salida y cómo llegó: completa / incompleta / dañada, con nota obligatoria si no está completa) | `no_procede` (el cliente se queda con el producto: la cuenta y la venta vuelven a su estado anterior). Una cuenta solo puede tener una devolución pendiente.
- Pantalla (solo admin, badge naranja de pendientes): pestañas por estado, filtro por jefe de grupo, días desde el reporte (rojo a 7+). "🖨️ Imprimir control" (`utils/controlDevoluciones.js`) saca la hoja carta horizontal con las columnas del formato para firmar a mano.
- Nombres en pantalla: `fecha_ingreso` (BD) = **fecha de reporte**; `fecha_salida` (BD) = **fecha de ingreso a bodega** (la mercancía regresa a bodega). Los campos de BD no se renombraron.
- **Registrar desde la pantalla** (admin, "+ Registrar devolución"): busca la cuenta (`GET /devoluciones/buscar-cuenta?q=`, número exacto o sin letra, o nombre) y la registra con el mismo `POST /devoluciones`. El admin puede registrar cuentas **ya canceladas** a mano (no se vuelven a cancelar ni se toca el motivo de la venta; `estado_cuenta_anterior = cancelada`, así "no procede" las deja canceladas).
- **Devolución + MP** (mala paga que además devuelve el producto): `enviar_mp: true` en el POST (solo admin; de cobrador/supervisor se ignora) o después `POST /devoluciones/:id/mp` (`{ notas }`). Crea el registro en Lista Negra como "Cancelar cuenta → MP": saldo al reportar, último abono, `id_cliente`, `numero_cuenta` y en observaciones el folio y producto. No duplica si el cliente ya está en MP activo. La lista trae `en_mp` (chip "🚫 En MP").
- Folio `DEV-0001` (= `id_devolucion`). Al registrar el ingreso a bodega el modal se queda abierto con "🧾 Compartir ticket (RawBT)" (`utils/ticketDevolucion.js`, texto 32 columnas sin acentos: folio, fechas, cuenta, cliente, producto, cómo llegó, motivo, promotor, jefe de grupo, quién recibió y firmas Entregó/Recibió). Se reimprime con "🧾 Ticket" en las recibidas.

### Autorización de clientes de campo (`/autorizar-clientes`, migración `20261230120000_autorizacion_clientes`)
- Un cliente que da de alta un jefe de grupo (`POST /clientes` con rol `jefe_camioneta`) queda con `datos_autorizados = false`. Los de los demás roles quedan autorizados (default `true`; los clientes de antes también).
- El jefe ya no ve Clientes: su menú "Mis registros" (`/clientes`) solo trae sus pendientes (`GET /clientes` filtra `id_vendedor_alta = él`), y los puede corregir mientras no se autoricen; `GET /clientes/:id` solo los suyos. Al vender sí elige cualquier cliente (`/clientes/opciones`, solo nombre y expediente) y puede vender a uno pendiente (la cuenta pasa por Primera visita igual).
- Los pendientes no salen en Clientes para los demás roles hasta autorizarse.
- Pantalla "✅ Autorizar clientes" (admin y secretaria, badge verde): `GET /clientes/por-autorizar` (con `mismo_telefono` contra clientes autorizados), `/por-autorizar/conteo`, `PUT /clientes/:id/autorizar` (campos corregidos opcionales + `notas`; guarda `fecha_autorizacion`, `id_autorizo`, `notas_autorizacion`). Avisa también mismo nombre fonético que otro expediente y posible MP.

### Crédito Mayoristas (`/mayoristas`, modelos `Mayorista` y `MovimientoMayorista`)
- Cuenta corriente por mayorista: `cargo` (se le fía) sube el saldo, `abono` lo baja. Solo admin.
- **Foto de evidencia** (`MovimientoMayorista.foto`, data URI comprimido en el frontend, migración `20261209120000_foto_movimiento_mayorista`): al registrar un cargo se puede tomar foto de los productos que se lleva. El historial (`GET /mayoristas/:id/movimientos`) no trae la foto, solo `tiene_foto`; se pide con `GET /mayoristas/movimientos/:idMov/foto` y se agrega/cambia después con `PUT` a esa misma ruta (botón "+📷" en cargos sin foto).

### Préstamos a Empleados (`/prestamos-empleados`, modelos `PrestamoEmpleado` y `MovimientoPrestamoEmpleado`)
- Misma mecánica que Crédito Mayoristas: una cuenta corriente por empleado; movimiento `prestamo` sube el saldo, `abono` lo baja. Sin interés. Solo administrador.
- El empleado puede ligarse a un usuario del sistema (`id_usuario_empleado`, máximo una cuenta activa por usuario: los préstamos nuevos van a la misma cuenta) o registrarse solo con nombre si no tiene usuario (chofer, ayudante).
- Los abonos se capturan a mano (efectivo, "descontado de su comisión", etc. en observaciones): **no** se descuentan solos de cortes ni comisiones.
- Un abono no puede pasar de lo que debe; la baja solo se permite con saldo en $0.
- Comprobantes: reutiliza `utils/ticketMayorista.js` con `titulo`/`etiqueta`/`prefijo` (`PRE-`). Con `tipo: 'prestamo'` el ticket dice "MONTO PRESTADO" y agrega leyenda "Recibí… me comprometo a pagarla" con **línea de firma del solicitante**. Al dar de alta el primer préstamo el modal se queda abierto con el botón de imprimir (el `POST /` devuelve `movimientos`); también sale tras cada préstamo nuevo, y cualquier movimiento se reimprime con 🖨️ en el historial.
- **Foto de evidencia** por movimiento (`MovimientoPrestamoEmpleado.foto`, migración `20261210120000_foto_movimiento_prestamo`), igual que en Mayoristas: al dar de alta, al registrar préstamo/abono, o después con "+📷" en el historial (útil para guardar el comprobante ya firmado). `GET/PUT /prestamos-empleados/movimientos/:idMov/foto`; el historial solo trae `tiene_foto`.
- Migración `20261208180000_prestamos_empleados`. Las relaciones con `Usuario` cuentan como historial en `DELETE /usuarios/:id`.

### Comentarios de cobranza
- El campo `Pago.observaciones` (texto libre que deja el cobrador al registrar un pago) tiene un flag `observacion_leida` (default `false`). Admin/supervisor lo ven en el Dashboard (panel "Comentarios de cobranza") y en el badge del menú lateral, para enterarse sin depender de que el cobrador avise aparte.
- Los pagos históricos previos a esta función se marcaron `observacion_leida = true` en la migración (no generan backlog falso al activarla).

### Plus Codes
- Se generan en el **frontend** con `open-location-code` (sin llamada a API)
- El backend puede generarlos desde coordenadas almacenadas vía `PUT /clientes/:id/plus-code`
- La misma `VITE_GOOGLE_MAPS_KEY` sirve para el mapa, geocodificación y Plus Codes

### PWA Offline
- Cachea: `/api/pagos/todas-cuentas`, `/api/clientes` (y `/opciones`, `/valores-distintos` aparte), `/api/productos`, `/api/usuarios`, `/api/devoluciones`, `/api/lista-negra`, `/api/pagos/cuenta/:id`, `/api/ventas`, `/api/visitas/cuenta/:id`, `/api/visitas` (agenda), `/api/cuentas/verificacion/*`, `/api/auditorias` (lista de arqueos)
- Strategy: `NetworkFirst` con timeout de 5s, fallback a caché
- Crítico para cobradores que trabajan sin conexión estable
- Cola de escritura offline (`frontend/src/utils/offlineQueue.js`): pagos, visitas, cambios de día de cobranza, ubicaciones y liquidación anticipada se guardan en `localStorage` cuando falla la red (`navigator.onLine === false` o timeout/error sin `err.response`) y se reintentan solos al reconectar o cada 60s. Distingue error de red (`errorEsDeRed: true`, se reintenta en silencio) de rechazo real del servidor (`errorEsDeRed: false`, se muestra al usuario para revisión manual).
- **Jefe de grupo en campo** (migración `20261230180000_cliente_idempotencia`): el alta de cliente (`POST_CLIENTE`, con `Cliente.idempotency_key`) y la venta (`POST_VENTA`, con `Venta.idempotency_key`) entran a la cola sin señal. Se le puede vender a un cliente que sigue en la cola: la venta lleva `cliente_local` (la clave del alta) y comparte `_grupo` con el alta, así se sube después y toma el `id_cliente` real (`idClienteSubido()`, localStorage `clientes_locales_subidos`). Clientes y Ventas los muestran "⏳ por subir". `POST /clientes` reintenta el número de expediente si dos altas chocan. Se cachean también productos, usuarios (`?rol=`), devoluciones, lista negra y `/clientes/opciones`·`valores-distintos` (en `api-clientes-aux`, antes compartían la única entrada de `api-clientes` y se borraban entre sí); esos catálogos (`CACHES_CATALOGO` en `Layout.jsx`) se conservan al actualizar y no se borran al sincronizar.
- "Actualizar app" (botón en el sidebar) borra el service worker y cachés de código, pero preserva las cachés de datos (`CACHES_DE_DATOS` en `Layout.jsx`) para no dejar a un cobrador sin nada guardado si se queda sin señal justo después.

### Confiabilidad de escrituras — idempotencia
- Con señal intermitente (no offline total), un `POST /pagos` o `POST /visitas` puede llegar a guardarse en el servidor pero la respuesta se pierde antes de volver al cliente; la app lo interpreta como fallo y lo reintenta (directo o vía cola offline), duplicando el registro.
- Ambos modelos (`Pago`, `SeguimientoCliente`) tienen `idempotency_key String? @unique`. El frontend genera un `crypto.randomUUID()` una sola vez por intento de guardado (antes del primer `try`) y lo reutiliza en todos los reintentos de ese mismo intento (directo, cola, resincronización).
- El backend, si recibe un `idempotency_key` que ya existe, devuelve el registro existente (200) en vez de crear uno nuevo — tanto en una verificación previa como en el `catch` (por si dos reintentos chocan casi al mismo tiempo contra el índice único, error P2002).
- **Pendiente conocido:** esto no cubre una condición de carrera distinta y no resuelta — en `POST /pagos` el saldo de la cuenta se lee y se escribe en dos pasos separados sin transacción/lock; dos pagos *reales y distintos* casi simultáneos en la misma cuenta podrían pisarse el saldo. Baja probabilidad con el volumen actual de cobradores, pero si crece el equipo conviene envolver ese bloque en `prisma.$transaction`.

## Convenciones de Código

- Backend: CommonJS (`require/module.exports`), un `PrismaClient` por archivo de ruta
- Frontend: ESModules, componentes funcionales con hooks, Tailwind para estilos
- IDs en BD: prefijo descriptivo (`id_cliente`, `id_venta`, `id_cobrador`, etc.)
- Todos los montos monetarios: `Decimal @db.Decimal(10,2)` en Prisma
- Fechas: siempre guardadas en UTC, mostradas en `es-MX` con `timeZone: 'America/Mexico_City'` explícito
- México City es UTC-6 permanente (eliminó horario de verano en nov 2022); los filtros de fecha usan offset `-06:00`
- El frontend usa `api.js` (Axios) para todas las llamadas — nunca `fetch` directamente excepto Google Maps API

## Scripts de corrección de datos

Scripts `.cjs` en `backend/` para correcciones puntuales de BD. Se ejecutan con `node <script>.cjs` desde la carpeta `backend/`. Requieren `.env` con `DATABASE_URL`. Convención: mostrar estado actual y cálculo antes de aplicar; abortar si hay condición inesperada.

## Estado Actual

- Plus Codes implementados: campo en formulario, botón GPS local (open-location-code), verificación, mapa y expediente
- PWA configurada con caché offline para cobradores
- Importación masiva de clientes desde XLSX
- Foto de fachada de clientes (base64 en BD)
- Listado de cuentas con exportación CSV
- Ordenamiento en listado de cuentas
- Rol `supervisor_cobranza` implementado (migración aplicada en BD); reenfocado a supervisar cobradores: ya no cancela cuentas, ni da descuentos, ni aprueba/reabre cortes
- Supervisión de cobradores con arqueo de tarjeta (migración `20261205180000_auditoria_cuentas`) — ver sección "Supervisión"
- Límite de body JSON subido a 5mb en `index.js` (el default de 100kb podía rechazar fotos base64 de comprobantes/tarjetas)
- Filtros y ordenamiento en Cobranza (municipio, colonia, nombre, saldo, estado)
- Modo cobranza con checklist de clientes visitados (in-memory, sin persistencia)
- Consulta de cobros por fecha en Dashboard (admin/supervisor/secretaria)
- Ticket de comprobante al registrar pago (popup HTML imprimible); popup bloqueado no causa error falso
- Zona horaria: todos los `toLocaleDateString` usan `timeZone:'America/Mexico_City'`; `GET /pagos/por-fecha` filtra con offset `-06:00`
- Logo de Novedades Cancún en ticket HTML imprimible (cargado desde `/logo.png` vía `window.location.origin`)
- Compartir ticket con RawBT: texto plano (sin imagen para evitar marca de agua de versión gratuita)
- Auto-procesamiento de planes vencidos al abrir Dashboard: admin/supervisor llama `POST /cuentas/procesar-vencimientos` si `planes_vencidos > 0`; muestra banner verde con conteo de cuentas actualizadas
- Fix enganche objetivo: usa `precio_final_total` como base (no `precio_original`) tanto en frontend (`useMemo`) como en backend (`ventas.js`)
- Fix cálculo de ventas en tiempo real: reemplazado `useEffect + setState` por `useMemo` en `Ventas.jsx` para eliminar estado obsoleto (stale closure)
- Cobrador puede tener varias `rutas_asignadas` (antes solo una `ruta_asignada`)
- Día de cobranza por cliente (`dia_cobranza`) con "Organizar mi tarjetero" en Cobranza: orden manual por día de la semana
- Búsqueda por número de cuenta en Ventas/Listado: fix de coincidencia por prefijo (antes "1-C" también matcheaba "11-C", "21-C", "101-C")
- Cambios de rol/rutas hechos por el admin aplican de inmediato (antes requerían que el usuario afectado cerrara sesión) — `auth.js` revalida contra la BD en cada request en vez de confiar en el payload del JWT
- Endurecimiento offline: timeouts explícitos en llamadas de escritura, cola offline también se activa ante error de red con `navigator.onLine === true` (señal débil, no solo offline total), fallback a datos ya cargados en lista cuando el detalle de una cuenta no está en caché, reintento periódico de sincronización cada 60s, "Actualizar app" ya no borra las cachés de datos
- Idempotencia en `POST /pagos` y `POST /visitas` (`idempotency_key`) para eliminar pagos/visitas duplicados por reintentos con señal intermitente — ver sección "Confiabilidad de escrituras"
- Corrección puntual de datos: eliminados 20 pagos duplicados históricos (14 cuentas, ~$2,100) causados por este mismo problema, antes de tener la protección
- Fix ticket de liquidación: si el navegador bloqueaba el popup, el modal ya se había cerrado y el error quedaba invisible; ahora el modal permanece abierto y usa el mismo botón "Ver comprobante" que un pago normal
- Teléfono de la empresa en el pie del ticket de pago
- Dashboard: "Consultar cobros por fecha" con detalle expandible por cobrador individual (antes mostraba todos los pagos juntos)
- Panel "Comentarios de cobranza" + badge de no leídos en el menú (ver sección "Comentarios de cobranza")
- Corte cobrador: columna de número de cuenta y hora del pago; exportación a PDF (vía ventana de impresión, mismo patrón que el ticket); columna "Saldo actual" en vez de "Comisión"; pagos ordenados por número de cuenta ascendente (no alfabético); selector de rango de fechas libre (antes fijo a la semana en curso) con cálculo de semana en horario México (antes usaba la hora cruda del servidor, se podía recorrer de semana cerca de medianoche)
- Fix zona horaria "hoy" en `GET /dashboard/resumen` (Ventas hoy/Cobrado hoy mostraban $0 después de las 6pm hora México) y en los `date` inputs de Dashboard/Cobranza/Ventas/Listado — todos usan fecha local en vez de `toISOString()` (que refleja la zona del servidor/navegador)
- Liquidación anticipada con descuento (cuenta vendida a largo plazo que el cliente liquida dentro de la ventana de 1/2/3 meses) funciona sin conexión: `GET /cuentas/:id/liquidacion-anticipada` no se cachea (depende de "hoy"), así que si falla, el frontend calcula la elegibilidad localmente (`frontend/src/utils/liquidacionAnticipada.js`, réplica de la lógica de `cuentas.js`) con los datos que ya vienen cacheados en el detalle de la cuenta (`venta.detalles.producto_rel` agregado a `/pagos/cuenta/:id` y `/pagos/todas-cuentas` para que el cálculo de 2/3 meses también funcione offline). Aplicar la liquidación (`POST /cuentas/:id/liquidar-anticipado`) ahora entra a la misma cola offline que pagos/visitas si no hay señal
- "Mandar a MP" al cancelar cuenta: el cliente queda en Lista Negra con saldo pendiente y último abono; las tarjetas de Lista Negra muestran esos datos (migración `20261113180000_lista_negra_datos_cuenta`)
- Fix liquidación anticipada de 3 meses: antes usaba `precio_3_meses` del producto (semanal redondeado × 12) y el descuento salía menor al 20% (caso cuenta 353-E: $620 en vez de $700); ahora es 20% exacto del precio original
- Monto del pago en Cobranza: flechas (botones y teclado) suben/bajan en múltiplos de 50 con tope en el saldo; la captura manual sigue aceptando cualquier monto con centavos (`step` 0.01, spinner nativo oculto)
- Clientes MP visibles en Clientes con pestañas Activos/MP y etiqueta visual; búsqueda tolerante a faltas de ortografía (ver "Lista Negra")
- Lista Negra: filtro por municipio/colonia, generación de lista imprimible y compartible de "no vender" por localidad
- Préstamos a Empleados (menú "Préstamos Empleados", solo admin) — ver sección

## Scripts de utilidad (raíz del proyecto)

- `generar-catalogo.js` — genera `catalogo-novedades-cancun-2026.pdf` con puppeteer
  - Lee productos activos de la BD agrupados por categoría
  - Una página A4 por producto: placeholder de imagen, precios, pagos semanales por plan
  - **Precio Credicontado** = `precio_original × 0.70` (30% descuento contado)
  - Pago 1 mes = `Math.ceil(precio_original × 0.70 / 4)` (redondeado arriba, sin centavos)
  - Pagos 2/3 meses y largo plazo: leídos de campos del producto (`pago_semanal_2_meses`, etc.)
  - Dependencias: puppeteer en `node_modules/` raíz, dotenv y Prisma desde `backend/node_modules/`
  - Ejecutar: `node generar-catalogo.js` desde la raíz (cerrar el PDF antes de regenerar)
