import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      devOptions: { enabled: true },
      manifest: {
        id: '/',
        name: 'Novedades Cancún - Cobranza',
        short_name: 'Cobranza',
        description: 'Sistema de cobranza Novedades Cancún',
        lang: 'es-MX',
        theme_color: '#1e3a5f',
        background_color: '#f3f4f6',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        ],
      },
      workbox: {
        // Cachear todos los assets estáticos generados por Vite
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // Rutas de navegación (SPA fallback)
        navigateFallback: '/index.html',
        // Cachear respuestas de la API que el cobrador necesita
        runtimeCaching: [
          {
            // GET /api/pagos/todas-cuentas
            urlPattern: ({ url }) => url.pathname.includes('/api/pagos/todas-cuentas'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cuentas',
              // Más margen que el resto: esta es la lista principal que se
              // carga al entrar a Cobranza — con señal lenta (no mala) 5s no
              // alcanzaba y mostraba la versión vieja hasta refrescar.
              networkTimeoutSeconds: 10,
              // 7 días (antes 24h): con señal intermitente, un cobrador puede
              // pasar más de un día sin lograr ni una descarga completa de la
              // lista — si el caché vencía a las 24h, se quedaba sin nada
              // guardado justo al llegar a una zona sin señal, aunque el día
              // anterior sí hubiera sincronizado bien.
              expiration: { maxEntries: 1, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/clientes/:id/ubicaciones — debe ir ANTES que la regla
            // general de /api/clientes (workbox usa la primera que haga match).
            // Antes compartía caché con la lista completa (maxEntries:1) y se
            // borraban entre sí — un cliente nuevo evictaba al anterior, así
            // que con mala señal "no cargaba" si no era el último visitado.
            urlPattern: ({ url }) => /\/api\/clientes\/\d+\/ubicaciones/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-ubicaciones-cliente',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 800, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Lista ligera para elegir cliente en Ventas y municipios/colonias del formulario.
            // Va ANTES que la regla general: antes compartían la única entrada de
            // api-clientes y se borraban entre sí (abrir Ventas tiraba la lista de Clientes).
            urlPattern: ({ url }) => /\/api\/clientes\/(opciones|valores-distintos)/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-clientes-aux',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 5, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/clientes
            urlPattern: ({ url }) => url.pathname.includes('/api/clientes') && !url.pathname.includes('/importar'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-clientes',
              networkTimeoutSeconds: 10,
              // Lista + algunos expedientes abiertos (con 1, abrir un expediente tiraba la lista)
              expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/pagos/cuenta/:id  — detalle de cuenta individual
            // maxEntries alto: un cobrador puede tener cientos de cuentas en su ruta;
            // con un límite bajo, las primeras que consulta se expulsan del caché
            // a medida que abre más y dejan de estar disponibles sin conexión.
            urlPattern: ({ url }) => url.pathname.includes('/api/pagos/cuenta/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cuenta-detalle',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 800, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/ventas — listado de ventas
            urlPattern: ({ url }) => url.pathname.includes('/api/ventas'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-ventas',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 1, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/visitas/cuenta/:id — historial de visitas de una cuenta
            urlPattern: ({ url }) => url.pathname.includes('/api/visitas/cuenta/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-visitas-cuenta',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 800, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/visitas/* — Agenda (pendientes, cobros sugeridos, etc.)
            urlPattern: ({ url }) => url.pathname.includes('/api/visitas') && !url.pathname.includes('/api/visitas/cuenta/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-visitas-agenda',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 12 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // GET /api/cuentas/verificacion/* — Primera visita (pendientes-visita,
            // pendientes-aprobacion, conteo). El supervisor puede estar en la
            // misma zona sin señal que los cobradores.
            // networkTimeoutSeconds a 20 (subido de 10): admin/supervisor
            // reportaron tener que recargar la página para que aparecieran
            // cuentas que sí existían — al entrar a esta pantalla se disparan
            // varias peticiones a la vez (badges, Dashboard, esta lista) y en
            // Render (free/hobby) un arranque en frío del backend puede tardar
            // más de 10s; con el timeout corto, el Service Worker se rendía
            // antes de tiempo y servía una versión vieja del caché (a veces
            // vacía) como si fuera buena. Ver también limpiarCachesDeDatos en
            // Layout.jsx, que borra este caché apenas se confirma señal.
            urlPattern: ({ url }) => url.pathname.includes('/api/cuentas/verificacion/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-verificacion',
              networkTimeoutSeconds: 20,
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 12 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Catálogo de productos (capturar ventas en campo sin señal)
            urlPattern: ({ url }) => url.pathname.includes('/api/productos'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-productos',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 5, maxAgeSeconds: 60 * 60 * 24 * 14 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Vendedores / jefes de grupo / cobradores para el formulario de venta (?rol=...)
            urlPattern: ({ url }) => /\/api\/usuarios\/?$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-usuarios',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 14 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Devoluciones (el jefe de grupo las consulta en campo)
            urlPattern: ({ url }) => /\/api\/devoluciones(\/conteo)?\/?$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-devoluciones',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Lista Negra (no venderle a un MP en campo)
            urlPattern: ({ url }) => /\/api\/lista-negra\/?$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-lista-negra',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 2, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Arqueos por visitar del supervisor (Supervisión) — para poder
            // abrir la lista en campo sin señal. El detalle con foto no se cachea.
            urlPattern: ({ url }) => /\/api\/auditorias(\/cobradores|\/revisiones)?$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-auditorias',
              networkTimeoutSeconds: 10,
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 3 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
})
