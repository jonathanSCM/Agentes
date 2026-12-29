// Proshop - servidor web (Express)
// Sirve la landing, la API de contacto (leads) y el panel de administracion.
const formato = require('./public/js/formato');
const { dinero } = formato;
const path = require('path');
const fs = require('fs');

// Ruta absoluta al .env: si el proceso se arranca desde otro directorio de
// trabajo (ej. un launcher externo), dotenv no debe depender del cwd.
require('dotenv').config({ path: path.join(__dirname, '.env') });

// Todo el negocio opera en Bolivia (un solo huso horario, UTC-4, sin horario
// de verano). Sin esto, el contenedor corre en UTC por defecto: las horas
// que se muestran en el panel (conversaciones, pedidos) quedan corridas
// varias horas, y los cortes de "hoy" para las estadisticas (inicioDeHoy)
// tambien calculan el dia equivocado. Se puede overridear con la variable
// de entorno TZ si hiciera falta (ej. para otro pais). Tiene que ir ANTES
// de cualquier "new Date()"/"toLocaleString" de la app.
process.env.TZ = process.env.TZ || 'America/La_Paz';

// Esta validacion va ANTES de cualquier require de la app a proposito: si va
// despues, el primer modulo que necesite una variable (lib/crypto.js) revienta
// con su propio error y solo se entera de UNA variable por deploy fallido.
// Aca se listan todas juntas y el operador arregla todo de una vez.
//
// En produccion no se permite arrancar con los valores de ejemplo: un panel
// con admin/proshop123 esta abierto para cualquiera que conozca el proyecto, y
// una APP_ENCRYPTION_KEY por defecto hace descifrables los tokens de WhatsApp.
if (process.env.NODE_ENV === 'production') {
  const faltantes = [];
  if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD === 'proshop123') faltantes.push('ADMIN_PASSWORD');
  if (!process.env.APP_ENCRYPTION_KEY) faltantes.push('APP_ENCRYPTION_KEY');
  if (!process.env.SESSION_SECRET) faltantes.push('SESSION_SECRET');
  if (faltantes.length) {
    console.error('\n  ERROR DE CONFIGURACION: faltan variables de entorno obligatorias en produccion.');
    for (const v of faltantes) console.error(`    - ${v}`);
    console.error('\n  Cargalas TODAS en el servidor y volve a desplegar.');
    console.error('  OJO con APP_ENCRYPTION_KEY: tiene que ser la MISMA con la que se cifraron');
    console.error('  los tokens de WhatsApp que ya estan guardados. Si esta app venia corriendo');
    console.error('  sin esa variable, el valor que estaba en uso era el de desarrollo:');
    console.error('  "clave-de-desarrollo-cambia-esto-en-produccion" (ver lib/crypto.js).');
    console.error('  Poner una clave nueva sin re-cifrar los tokens desconecta a los agentes.\n');
    process.exit(1);
  }
}

const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const multer = require('multer');
const sharp = require('sharp');

const leads = require('./lib/leads');
const { prisma } = require('./lib/db');
const { enviarSalidaPorWhatsApp } = require('./lib/services/salidaWhatsApp');
const pendientes = require('./lib/services/pendientes');
const { Prisma } = require('./lib/generated/prisma');
const { faqDesdeFormulario, horarioDesdeFormulario } = require('./lib/services/faq');
const {
  obtenerEstadoConsumo,
  obtenerResumenEmpresa,
  registrarCompraPaquete,
  puedeEditarCatalogo,
} = require('./lib/services/suscripciones');
const planesCliente = require('./lib/services/planesCliente');
const solicitudesConv = require('./lib/services/solicitudesConv');
const solicitudesPlan = require('./lib/services/solicitudesPlan');
const menuPanel = require('./lib/services/menuPanel');
const bandeja = require('./lib/services/bandeja');
const stockSrv = require('./lib/services/stock');
const codigosBarras = require('./lib/services/codigosBarras');
const caja = require('./lib/services/caja');
const ventasEsperaSrv = require('./lib/services/ventasEspera');
const ventasSrv = require('./lib/services/ventas');
const ventaCalculo = require('./lib/services/ventaCalculo');
const posCatalogo = require('./lib/services/posCatalogo');
const { requireModulo } = require('./lib/services/modulos');
const googleAcceso = require('./lib/services/googleAcceso');
const metaAjustes = require('./lib/services/metaAjustes');
const whatsappCredenciales = require('./lib/services/whatsappCredenciales');
metaAjustes.cargar().catch(() => {});
const asistenteNegocio = require('./lib/services/asistenteNegocio');
const asistenteConocimiento = require('./lib/services/asistenteConocimiento');
const asistenteAcciones = require('./lib/services/asistenteAcciones');
const { registrarCliente, autenticar } = require('./lib/services/auth');
const { procesarMensajeEntrante, atenderMensaje, generarYRegistrarRespuesta, conversacionParaCarritoWeb, conBloqueoDeCliente } = require('./lib/services/conversaciones');
const { encolarRespuesta } = require('./lib/services/bufferMensajes');
const wa = require('./lib/services/whatsapp');
const { analizarImagenProducto, transcribirAudio, fichaProducto } = require('./lib/services/agente');
const { iniciarJobFacturacion } = require('./lib/jobs/facturacion');
const { iniciarJobRecordatorios } = require('./lib/jobs/recordatorios');
const { initSocket, emitMensaje, emitConversacion } = require('./lib/services/realtime');
const { detectarPais } = require('./lib/services/geo');
const { monedaWeb, elegirMoneda } = require('./lib/monedaWeb');
const monedasSrv = require('./lib/services/monedas');
const { precioPlanParaPais, precioPaqueteParaPais, simboloMoneda } = require('./lib/services/precios');
const { buscarProductosFiltrados, fotoParaMostrar, coloresConFotoDeVariantes, mensajeWhatsappProducto } = require('./lib/services/catalogo');
const { guardarEmbeddingDeProducto } = require('./lib/services/embeddings');

// Texto fuente para el embedding de busqueda semantica: todo lo que describe
// que ES el producto, sin datos operativos (precio/stock no ayudan a
// encontrarlo por significado).
function textoParaEmbedding(p) {
  const atributos = Object.entries(p.atributos || {}).map(([k, v]) => `${k}: ${v}`).join(', ');
  return [p.nombre, p.descripcion, atributos, (p.caracteristicas || []).join(', ')].filter(Boolean).join('. ');
}
const { generarTokenSesion, verificarTokenSesion } = require('./lib/services/sesionWeb');
const { resolverCoordenadas, extraerUrlDeMaps } = require('./lib/services/ubicacion');
const { carritoDe, guardarCarrito, agregarItem } = require('./lib/services/carrito');
const { generarPlantillaExcel, parsearFilasExcel, importarCatalogo } = require('./lib/services/catalogoExcel');
const { transicionValida, requiereRestock, dentroDeVentana24h } = require('./lib/services/pedidos');
const { costoUSD } = require('./lib/services/costoIA');
const { yaProcesado } = require('./lib/services/dedupe');
const compression = require('compression');
const catalogoCache = require('./lib/services/catalogoCache');
const { parsearVariantesJson, sinLasExistentes } = require('./lib/services/variantesForm');
const { pasosIniciales, tareasDeGuia } = require('./lib/services/primerosPasos');
const { vocabularioDe, lista: listaRubros, cargarEjemplo } = require('./lib/services/rubros');
const { agendaDe, ZONAS_HORARIAS } = require('./lib/services/configAgenda');
const { parsearNegocio } = require('./lib/services/miNegocio');
const limitesCitas = require('./lib/services/limitesCitas');
const { esClaveDeOpcion } = require('./lib/services/seleccionProducto');
const avisoCarritoWeb = require('./lib/services/avisoCarritoWeb');
const ogImagen = require('./lib/services/ogImagen');
const { fijarCantidad, totalCarrito } = require('./lib/services/carrito');

if (process.env.SIMULAR_CAIDA_IA) console.warn(`[ATENCION] SIMULAR_CAIDA_IA=${process.env.SIMULAR_CAIDA_IA}: la IA está simulada como caída; los clientes se atienden en modo menú.`);

const app = express();
// Formato de numeros en todas las vistas: coma para miles, punto para decimales.
Object.assign(app.locals, { dinero, num: formato.num });
Object.assign(app.locals, { waApiPublica: process.env.WA_API_PUBLICA === "1" }); // API oculta para el público hasta que se active (ver partials/whatsapp-opciones.ejs)
const PORT = process.env.PORT || 3000;

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true, service: 'proshop' });
});

// ---- Configuracion del negocio (editable por variables de entorno) ----
// wa.me solo acepta digitos: un '+' o espacios en la variable dejan el enlace roto.
const numeroWa = String(process.env.WHATSAPP_NUMBER || '').replace(/\D/g, '') || '51900534161';
const enlaceWa = String(process.env.WHATSAPP_URL || '').trim()
  .replace(/^(https:\/\/wa\.me\/)([^?]*)/, (_, base, numero) => base + decodeURIComponent(numero).replace(/\D/g, ''));
const site = {
  name: 'Proshop',
  tagline: 'Agente de ventas y citas por WhatsApp',
  // Numero de WhatsApp en formato internacional SIN el signo +, ej: 51900534161
  whatsapp: numeroWa,
  whatsappUrl: enlaceWa || `https://wa.me/${numeroWa}`,
  email: process.env.CONTACT_EMAIL || 'soporte@proshop.lat',
  // Sin CONTACT_PHONE se muestra el mismo numero que abre el enlace: el texto y el destino nunca se contradicen.
  phone: process.env.CONTACT_PHONE || `+${(/wa\.me\/(\d+)/.exec(enlaceWa) || [])[1] || numeroWa}`,
  location: process.env.CONTACT_LOCATION || 'Lima, Peru',
  year: new Date().getFullYear(),
};

// ---- Credenciales del panel admin (cambiar en .env) ----
// La validacion de que estas variables existan en produccion vive arriba de
// todo, antes de los require (ver el comentario ahi).
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'proshop123';

// ---- Subida de fotos de producto ----
// Se guardan en public/uploads (servidas como archivos estaticos publicos:
// el agente las manda por WhatsApp con su URL, asi que deben ser accesibles
// sin sesion). Toda foto se convierte a JPEG porque WhatsApp Cloud API no
// entrega imagenes WEBP en el chat.
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
});

const { convertirFotosAJpg: convertirAJpg } = require('./lib/services/fotosJpg');
const convertirFotosAJpg = (files) => convertirAJpg(files, UPLOADS_DIR);

// Mismo tratamiento que convertirFotosAJpg, pero partiendo de una URL en vez
// de un archivo subido (para el import de catalogo desde Excel: el dueno
// pega links de fotos, no puede adjuntar archivos por fila). Nunca revienta
// el import si una URL falla o no es una imagen real - devuelve null y esa
// foto puntual se salta (se reporta aparte, ver server.js ruta de import).
async function descargarYConvertirFotoDesdeUrl(req, url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return null;
  const controlador = new AbortController();
  const timeout = setTimeout(() => controlador.abort(), 8000);
  try {
    const resp = await fetch(url, { signal: controlador.signal });
    if (!resp.ok) return null;
    const buffer = Buffer.from(await resp.arrayBuffer());
    const nombreJpg = `${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
    await sharp(buffer).rotate().jpeg({ quality: 85 }).toFile(path.join(UPLOADS_DIR, nombreJpg));
    return urlPublicaDeArchivo(req, nombreJpg);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// ---- Middlewares ----
// Confia en el primer hop del proxy (Coolify) para que req.ip sea la IP real
// del visitante y no la IP interna del proxy - lo necesita la deteccion de
// pais por IP (lib/services/geo.js). Asume que solo el proxy propio de
// Coolify puede hablarle directo a esta app; si el setup de red cambiara,
// revisar este valor.
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(compression());
// Las fotos subidas tienen nombre unico (timestamp + aleatorio, ver multer
// mas abajo): nunca se reemplazan en el mismo nombre, asi que el navegador y
// cualquier CDN las pueden guardar por mucho tiempo. El resto de public/ (css,
// js) conserva el nombre entre deploys y se sigue revalidando.
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), { maxAge: '30d', immutable: true }));
app.use(express.static(path.join(__dirname, 'public')));
// Se guarda el cuerpo CRUDO de los webhooks de Meta: la firma X-Hub-Signature-256 se calcula sobre esos bytes.
app.use(express.json({ verify: (req, _res, buf) => { if (req.originalUrl && req.originalUrl.startsWith('/webhooks/')) req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));

// Sesiones guardadas en Postgres (tabla "session", se crea sola la primera
// vez): antes vivian solo en memoria del proceso, asi que un reinicio del
// servidor (deploy, crash, redeploy) desconectaba a TODOS los usuarios sin
// aviso. Ahora sobreviven a un reinicio. El secreto de firma tambien debe
// ser fijo (ver SESSION_SECRET en .env): si no, cambia en cada arranque y
// invalida igual todas las cookies aunque la sesion siga guardada.
if (!process.env.SESSION_SECRET) {
  console.warn('ADVERTENCIA: falta SESSION_SECRET en el .env. Usando uno aleatorio (los usuarios se desconectaran en cada reinicio del servidor).');
}
const sessionStore = new pgSession({
  pool: new Pool({ connectionString: process.env.DATABASE_URL }),
  tableName: 'session',
  createTableIfMissing: true,
});

// Duracion de la cookie: mas larga si el usuario marco "Recordarme" en el
// login (ver rutas /ingresar y /admin/login), 8 horas por defecto.
const SESION_CORTA_MS = 1000 * 60 * 60 * 8; // 8 h
const SESION_LARGA_MS = 1000 * 60 * 60 * 24 * 30; // 30 dias

// Guardada en su propia variable para poder compartirla con Socket.IO (el
// inbox en tiempo real solo debe aceptar conexiones de gente ya logueada).
const sessionMiddleware = session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || crypto.randomBytes(24).toString('hex'),
  resave: false,
  saveUninitialized: false,
  rolling: true, // cada visita renueva el vencimiento mientras este activo
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESION_CORTA_MS },
});
app.use(sessionMiddleware);
// El boton de Google solo aparece si el servidor tiene las credenciales.
app.use(monedaWeb);
app.get('/moneda/:codigo', elegirMoneda);
app.use((req, res, next) => { res.locals.googleActivo = googleAcceso.configurado(); next(); });

// Hace disponible "site" en todas las vistas
app.use((req, res, next) => {
  res.locals.site = site;
  // Como paga un negocio su plan o sus creditos (COBRO_MEDIOS y COBRO_PLAZO).
  res.locals.cobro = { medios: process.env.COBRO_MEDIOS || 'QR o transferencia', plazo: process.env.COBRO_PLAZO || 'menos de 24 horas' };
  res.locals.U = require('./lib/services/unidad').unidad();
  next();
});

// Comparacion de credenciales resistente a timing
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// Protege las rutas del panel
function requireAuth(req, res, next) {
  if (req.session && req.session.authed) return next();
  return res.redirect('/admin/login');
}

// ============================ SITIO PUBLICO ============================
app.get('/', async (req, res, next) => {
  try {
    const [planesDb, paquetesDb, catalogoCaracteristicas] = await Promise.all([
      prisma.plan.findMany({ where: { activo: true, oculto: false }, orderBy: { orden: 'asc' }, include: { preciosPais: true, caracteristicas: true } }),
      prisma.paquete.findMany({ where: { activo: true }, orderBy: { cantidad: 'asc' }, include: { preciosPais: true } }),
      prisma.caracteristica.findMany({ orderBy: { orden: 'asc' } }),
    ]);
    const pais = res.locals.monedaVer === monedasSrv.monedaDePais(res.locals.paisVisitante) ? res.locals.paisVisitante : null;
    const planes = planesDb.map((p) => ({ ...p, precio: precioPlanParaPais(p, pais, p.preciosPais) }));
    const paquetes = paquetesDb.map((p) => ({ ...p, precio: precioPaqueteParaPais(p, pais, p.preciosPais) }));

    // Destacados de cada tarjeta de categoria en la landing: union de las
    // caracteristicas que tiene AL MENOS UN plan de ese grupo, en el orden
    // del catalogo, limitado a 8 para que la tarjeta no quede gigante.
    function destacadasDe(categoria) {
      const idsIncluidos = new Set();
      for (const p of planesDb) {
        if (p.categoria !== categoria) continue;
        for (const pc of p.caracteristicas) if (pc.incluida) idsIncluidos.add(pc.caracteristicaId);
      }
      return catalogoCaracteristicas.filter((c) => idsIncluidos.has(c.id)).slice(0, 8).map((c) => c.nombre);
    }
    const destacadasPersonal = destacadasDe('PERSONAL');
    const destacadasEmpresarial = destacadasDe('EMPRESARIAL');

    // Calculadora de creditos: precios vigentes del tarifario.
    const cred = require('./lib/services/creditos');
    const tarifa = res.locals.U.activo ? {
      conversacion: (await cred.precio('CONVERSACION_NUEVA')) ?? 5,
      turno: (await cred.precio('TURNO_IA')) ?? 1,
      plantilla: (await cred.precio('PLANTILLA_SALIENTE')) ?? 2,
    } : null;

    res.render('index', {
      title: `${site.name} - ${site.tagline}`, planes, paquetes, pais, simboloMoneda, tarifa,
      destacadasPersonal, destacadasEmpresarial,
      armador: await require('./lib/services/planModulos').combinaciones(),
      prefijoTelefono: `+${(require('./lib/services/paises').porCodigo(res.locals.paisVisitante) || { telefono: '51' }).telefono}`,
    });
  } catch (err) { next(err); }
});

// Carrito del cliente que entro al catalogo con su link (token de sesion): lo
// mismo que ve el bot. Sin token valido no hay carrito que mostrar.
async function cargarCarritoWeb(empresa, sesion) {
  if (!sesion || sesion.empresaId !== empresa.id) return null;
  const cliente = await prisma.clienteFinal.findUnique({ where: { empresaId_telefono: { empresaId: empresa.id, telefono: sesion.telefono } } });
  if (!cliente) return { items: [], cantidad: 0, total: 0 };
  const convId = await conversacionParaCarritoWeb(empresa.id, sesion.telefono);
  const items = carritoDe(cliente.contexto || {}, convId);
  return { items, cantidad: items.reduce((n, i) => n + i.cantidad, 0), total: totalCarrito(items), conversacionId: convId, clienteId: cliente.id };
}

// Las 4 plantillas visuales del catalogo web (ver views/catalogo-*.ejs).
// Lista blanca explicita: nunca se usa el valor de la config directo como
// nombre de vista, para no depender de que ese campo este bien saneado.
const PLANTILLAS_CATALOGO = ['clasica', 'banner', 'grid-denso', 'revista'];
function vistaCatalogo(config) {
  const elegida = config && config.plantillaCatalogo;
  return PLANTILLAS_CATALOGO.includes(elegida) ? elegida : 'clasica';
}

// Tema de la pagina de detalle de producto (independiente de la plantilla
// del listado, que ya tiene su propio esquema por diseño).
const TEMAS_PRODUCTO = ['oscuro', 'claro'];

// Acortador propio: el bot manda "/l/<codigo>" en vez del link largo con el
// token de sesion (ver linkCatalogoWeb en agente.js). Redirect real (302),
// nunca inventa un destino - si el codigo no existe, 404.
app.get('/l/:codigo', async (req, res, next) => {
  try {
    const id = parseInt(req.params.codigo, 36);
    const link = Number.isFinite(id) ? await prisma.linkCorto.findUnique({ where: { id } }) : null;
    if (!link) return res.status(404).render('404', { title: 'Link no encontrado' });
    res.redirect(link.destino);
  } catch (err) { next(err); }
});

// Catalogo publico de una empresa (sin login): el agente manda este link
// cuando el cliente pide "el catálogo" en general, en vez de un producto
// puntual. Reutiliza el slug de la empresa (el mismo que ya usa cada tenant).
// Carga el catalogo completo de una empresa (lo unico que cuesta de
// /catalogo/:slug). Va por catalogoCache: ver lib/services/catalogoCache.js.
async function cargarCatalogoPublico(slug) {
  const empresa = await prisma.empresa.findUnique({
    where: { slug },
    include: { agentes: { take: 1, include: { config: true } } },
  });
  if (!empresa) return null;

  const productosDb = await prisma.producto.findMany({
    where: { empresaId: empresa.id, activo: true },
    orderBy: [{ categoria: { nombre: 'asc' } }, { nombre: 'asc' }],
    // El vector de busqueda semantica pesa (1536 numeros por producto) y solo
    // lo usa el bot: la web publica nunca lo necesita.
    omit: { embedding: true },
    include: { variantes: { where: { activa: true } }, categoria: { include: { padre: true } } },
  });
  // Si el producto tiene variantes, el stock real es la suma de sus
  // variantes (Producto.stock queda en 0 a proposito en ese caso) - mismo
  // criterio que /panel/productos, si no el catalogo publico muestra
  // "Agotado" en productos que si tienen stock real.
  const productos = productosDb.map((p) => ({
    ...p,
    stockMostrado: p.variantes.length ? p.variantes.reduce((suma, v) => suma + v.stock, 0) : p.stock,
  }));
  const agente = empresa.agentes[0];
  return { empresaId: empresa.id, empresa, productos, agente, config: agente ? agente.config : null };
}

// Pagina publica de reservas para negocios de CITAS (sin login): /reservar/:slug
app.use('/reservar', require('./lib/rutasReservas'));

app.get('/catalogo/:slug', async (req, res, next) => {
  try {
    const catalogo = await catalogoCache.obtenerCatalogo(req.params.slug, () => cargarCatalogoPublico(req.params.slug));
    if (!catalogo) return res.status(404).render('404', { title: 'Página no encontrada' });
    // Lo cacheado se comparte entre visitas: solo se lee, nunca se modifica.
    const { empresa, productos, agente, config } = catalogo;

    // El bot manda links con filtro real (categoria/color/talla/marca):
    // mismas funciones que ya usa el chat, para que la web nunca muestre un
    // criterio distinto al del bot. Sin filtros, se ve el catalogo entero
    // agrupado por categoria (comportamiento de siempre).
    const filtro = {
      categoria: (req.query.categoria || '').trim(),
      color: (req.query.color || '').trim(),
      talla: (req.query.talla || '').trim(),
      marca: (req.query.marca || '').trim(),
    };
    const hayFiltro = Boolean(filtro.categoria || filtro.color || filtro.talla || filtro.marca);
    const productosAMostrar = hayFiltro
      ? buscarProductosFiltrados(
          productos,
          { categoriaInteres: filtro.categoria || null, color: filtro.color || null, talla: filtro.talla || null, marca: filtro.marca || null },
          { estrictoColor: true, estrictoMarca: true }
        )
      : productos;

    // Agrupa por categoria (orden alfabetico, "Otros" al final para
    // productos sin categoria) para que el catalogo se pueda navegar por
    // secciones en vez de una sola lista larga. Con filtro activo se
    // muestra todo en una sola seccion (ya es un resultado acotado).
    const grupos = new Map();
    for (const p of productosAMostrar) {
      const cat = hayFiltro ? 'Resultados' : (p.categoria?.padre?.nombre || p.categoria?.nombre || 'Otros');
      if (!grupos.has(cat)) grupos.set(cat, []);
      grupos.get(cat).push(p);
    }
    const categorias = [...grupos.entries()]
      .sort(([a], [b]) => (a === 'Otros' ? 1 : b === 'Otros' ? -1 : a.localeCompare(b, 'es')))
      .map(([nombre, items]) => ({ nombre, productos: items }));

    // El token de sesion (si vino uno valido en la URL) se propaga a los
    // links de "ver producto" para que la pagina de detalle sepa quien es
    // sin pedirle nada al cliente.
    const sesion = verificarTokenSesion(req.query.s);

    // Open Graph: para que WhatsApp (y cualquier otra app) arme una vista
    // previa real cuando alguien comparte este link - complementa (no
    // reemplaza) la tarjeta con foto real que ya manda el bot.
    const ogTitle = hayFiltro ? `${filtro.categoria || 'Catálogo'} · ${empresa.marca || empresa.nombre}` : `Catálogo · ${empresa.marca || empresa.nombre}`;
    const ogDescripcion = `${productosAMostrar.length} producto${productosAMostrar.length === 1 ? '' : 's'} disponible${productosAMostrar.length === 1 ? '' : 's'} en ${empresa.marca || empresa.nombre}`;
    // Imagen 1200x630 liviana generada por nosotros (ver ogImagen.js), no la foto cruda del negocio.
    const ogImagenUrl = `${req.protocol}://${req.get('host')}/catalogo/${empresa.slug}/og.jpg`;
    const ogUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;

    res.render(`catalogo-${vistaCatalogo(config)}`, {
      title: `Catálogo · ${empresa.marca || empresa.nombre}`,
      empresa, config, productos: productosAMostrar, categorias,
      simboloCatalogo: simboloMoneda(empresa.moneda),
      numeroWhatsapp: agente ? agente.numeroWhatsapp : null,
      filtro, hayFiltro, tokenSesion: sesion ? req.query.s : null,
      carritoWeb: await cargarCarritoWeb(empresa, sesion), agregado: false, aviso: false,
      ogTitle, ogDescripcion, ogImagen: ogImagenUrl, ogUrl,
    });
  } catch (err) { next(err); }
});

// Ficha de UN producto puntual: foto(s), descripcion completa, selector de
// variante con stock real, y "agregar al carrito" si vino con un token de
// sesion valido (lo manda el bot cuando ya hay interes real en ESE
// producto). Sin token se puede mirar pero no agregar nada.
app.get('/catalogo/:slug/producto/:id', async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({
      where: { slug: req.params.slug },
      include: { agentes: { take: 1, include: { config: true } } },
    });
    if (!empresa) return res.status(404).render('404', { title: 'Página no encontrada' });

    const producto = await prisma.producto.findFirst({
      where: { id: Number(req.params.id), empresaId: empresa.id, activo: true },
      omit: { embedding: true },
      include: { variantes: { where: { activa: true } }, categoria: true },
    });
    if (!producto) return res.status(404).render('404', { title: 'Producto no encontrado' });

    const agente = empresa.agentes[0];
    const config = agente ? agente.config : null;
    const sesion = verificarTokenSesion(req.query.s);

    // Vista previa al compartir el link: precio en el titulo y disponibilidad (con tallas/colores
    // reales) en la descripcion, para que se entienda sin abrir la pagina.
    const desde = producto.variantes.length
      ? Math.min(...producto.variantes.map((v) => Number(v.precio != null ? v.precio : producto.precio)))
      : Number(producto.precio);
    const stockTotal = producto.variantes.length ? producto.variantes.reduce((n, v) => n + v.stock, 0) : producto.stock;
    const unicos = (clave) => [...new Set(producto.variantes.filter((v) => v.stock > 0 && v.atributos && v.atributos[clave]).map((v) => String(v.atributos[clave])))];
    const tallasOg = unicos('Talla'); const coloresOg = unicos('Color');
    const ogTitle = `${producto.nombre} · ${simboloMoneda(empresa.moneda)} ${dinero(desde)}`;
    const ogDescripcion = [
      stockTotal > 0 ? 'Disponible' : 'Agotado',
      tallasOg.length ? `Tallas ${tallasOg.slice(0, 8).join(', ')}` : null,
      coloresOg.length ? `Colores ${coloresOg.slice(0, 5).join(', ')}` : null,
      producto.descripcion ? producto.descripcion.slice(0, 90) : null,
      empresa.marca || empresa.nombre,
    ].filter(Boolean).join(' · ');
    const ogImagenUrl = `${req.protocol}://${req.get('host')}/catalogo/${empresa.slug}/producto/${producto.id}/og.jpg`;
    const ogUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;

    const colores = coloresConFotoDeVariantes(producto);

    // Mismo filtro (categoria/color/talla/marca) que ya usa /catalogo/:slug:
    // si el cliente llego aca desde una vista filtrada, "Volver al catalogo"
    // tiene que devolverlo a ESA vista, no al catalogo entero (bug real
    // reportado: se perdia el filtro al entrar al detalle de un producto).
    const filtro = {
      categoria: (req.query.categoria || '').trim(),
      color: (req.query.color || '').trim(),
      talla: (req.query.talla || '').trim(),
      marca: (req.query.marca || '').trim(),
    };
    const hayFiltro = Boolean(filtro.categoria || filtro.color || filtro.talla || filtro.marca);

    // El link "volver a WhatsApp" lleva un mensaje ya armado: si el cliente
    // recien agrego esto al carrito, el mensaje refleja EXACTAMENTE que
    // eligio (variante y cantidad reales, no lo que dijo el modelo) - asi
    // llega a la conversacion real diciendo lo mismo que ya confirmo aca.
    const agregado = req.query.agregado === '1';
    const varianteAgregada = agregado && req.query.idVariante
      ? producto.variantes.find((v) => v.id === Number(req.query.idVariante))
      : null;
    const mensajeWhatsapp = mensajeWhatsappProducto(producto, {
      variante: varianteAgregada,
      cantidad: agregado ? Math.max(1, Number(req.query.cantidad) || 1) : null,
      accion: agregado ? 'Quiero' : 'Estoy viendo',
    });

    res.render('catalogo-producto', {
      title: `${producto.nombre} · ${empresa.marca || empresa.nombre}`,
      empresa, config, producto, colores,
      simboloCatalogo: simboloMoneda(empresa.moneda),
      numeroWhatsapp: agente ? agente.numeroWhatsapp : null,
      tokenSesion: sesion ? req.query.s : null,
      agregado, aviso: req.query.aviso === '1',
      carritoWeb: await cargarCarritoWeb(empresa, sesion),
      mensajeWhatsapp,
      filtro, hayFiltro,
      ogTitle, ogDescripcion, ogImagen: ogImagenUrl, ogUrl,
    });
  } catch (err) { next(err); }
});

// Rate-limit minimo, en memoria, para la primera ruta publica que escribe
// datos (agregar al carrito sin login). No frena a un cliente real, solo
// evita que alguien la use para saturar la base.
const intentosCarritoWeb = new Map();
// "tipo" separa los contadores: agregar (20 por minuto) y editar cantidades
// (60 por minuto: tocar ➖/➕ varias veces es normal).
function crearLimiteCarritoWeb(tipo, maximo) {
  return function limite(req, res, next) {
    const clave = `${tipo}:${req.ip}:${req.params.slug}`;
    const ahora = Date.now();
    const ventana = 60 * 1000;
    const registro = intentosCarritoWeb.get(clave) || { cuenta: 0, desde: ahora };
    if (ahora - registro.desde > ventana) {
      registro.cuenta = 0;
      registro.desde = ahora;
    }
    registro.cuenta += 1;
    intentosCarritoWeb.set(clave, registro);
    if (registro.cuenta > maximo) {
      return res.status(429).send('Demasiados intentos, esperá un momento.');
    }
    next();
  };
}
const limiteCarritoWeb = crearLimiteCarritoWeb('agregar', 20);
const limiteEdicionCarritoWeb = crearLimiteCarritoWeb('editar', 60);

// Agregar al carrito desde la web: mismo carrito real que usa el bot
// (ClienteFinal.contexto.carrito), asi que cuando el cliente vuelve a
// escribir por WhatsApp ya lo tiene ahi.
app.post('/catalogo/:slug/producto/:id/carrito', limiteCarritoWeb, async (req, res, next) => {
  try {
    const sesion = verificarTokenSesion((req.body || {}).s || req.query.s);
    if (!sesion) return res.status(401).send('Este link ya venció. Vuelve a pedirlo por WhatsApp.');

    const empresa = await prisma.empresa.findUnique({ where: { slug: req.params.slug } });
    if (!empresa || empresa.id !== sesion.empresaId) return res.status(404).send('No encontrado.');

    const producto = await prisma.producto.findFirst({
      where: { id: Number(req.params.id), empresaId: empresa.id, activo: true },
      include: { variantes: { where: { activa: true } } },
    });
    if (!producto) return res.status(404).send('Producto no encontrado.');

    const idVariante = (req.body || {}).idVariante ? Number(req.body.idVariante) : null;
    const cantidad = Math.max(1, Number((req.body || {}).cantidad) || 1);

    let variante = null;
    if (producto.variantes.length) {
      if (!idVariante) return res.status(400).send('Elige una combinación (talla/color).');
      variante = producto.variantes.find((v) => v.id === idVariante);
      if (!variante) return res.status(400).send('Esa combinación no existe.');
      if (variante.stock < cantidad) return res.status(400).send('No hay stock suficiente de esa combinación.');
    } else if (producto.stock < cantidad) {
      return res.status(400).send('No hay stock suficiente.');
    }

    const clienteFinal = await prisma.clienteFinal.upsert({
      where: { empresaId_telefono: { empresaId: empresa.id, telefono: sesion.telefono } },
      update: {},
      create: { empresaId: empresa.id, telefono: sesion.telefono },
    });

    const precioUnitario = Number(variante ? (variante.precio ?? producto.precio) : producto.precio);
    const nombreItem = variante
      ? `${producto.nombre} (${Object.entries(variante.atributos || {}).map(([k, v]) => `${k}: ${v}`).join(', ')})`
      : producto.nombre;
    // El id de conversacion firmado en el link puede ser de una conversacion
    // vieja (el link dura 24 h, la conversacion se renueva a las 6 h): se usa
    // la conversacion ABIERTA del cliente, o null (carrito adoptable por la
    // proxima). Ver conversacionParaCarritoWeb.
    const conversacionIdCarrito = await conversacionParaCarritoWeb(empresa.id, sesion.telefono);
    const itemsActuales = carritoDe(clienteFinal.contexto || {}, conversacionIdCarrito);
    const itemsNuevos = agregarItem(itemsActuales, {
      productoId: producto.id, varianteId: variante ? variante.id : null, nombre: nombreItem, precio: precioUnitario, cantidad,
      agregadoEn: new Date().toISOString(),
    });

    await prisma.clienteFinal.update({
      where: { id: clienteFinal.id },
      data: {
        contexto: {
          ...guardarCarrito(clienteFinal.contexto || {}, conversacionIdCarrito, itemsNuevos),
          // El bot no vio este cambio (paso afuera de una tool call): esta
          // marca le avisa en el proximo turno para que reaccione solo, sin
          // que el cliente tenga que repetirselo (ver generarRespuesta).
          carritoWebPendiente: { productoId: producto.id, varianteId: variante ? variante.id : null, agregadoEn: new Date().toISOString() },
        },
        productoFavoritoId: producto.id,
        varianteFavoritaId: variante ? variante.id : null,
        estadoConversacion: 'INTENCION_DE_COMPRA',
      },
    });

    // Aviso por WhatsApp con el detalle (agrupado: si agrega varias cosas seguidas
    // se manda UN mensaje). Si no se puede (fuera de las 24 h, sin conexion),
    // devuelve false y la web se arregla sola con su propio aviso.
    const avisoPorWhatsApp = await avisoCarritoWeb.programarAviso({ empresaId: empresa.id, telefono: sesion.telefono }).catch(() => false);

    const paramsVuelta = new URLSearchParams({ s: req.body.s || req.query.s, agregado: '1', cantidad: String(cantidad) });
    if (avisoPorWhatsApp) paramsVuelta.set('aviso', '1');
    if (variante) paramsVuelta.set('idVariante', String(variante.id));
    // El filtro (categoria/color/talla/marca) viaja en campos ocultos del
    // form: sin esto, agregar al carrito perdia el filtro con el que el
    // cliente habia llegado (mismo bug que "Volver al catalogo").
    for (const campo of ['categoria', 'color', 'talla', 'marca']) {
      if (req.body[campo]) paramsVuelta.set(campo, req.body[campo]);
    }
    res.redirect(`/catalogo/${req.params.slug}/producto/${req.params.id}?${paramsVuelta.toString()}`);
  } catch (err) { next(err); }
});

// ---- Imagenes de vista previa (Open Graph) ----
// Portada del catalogo (1200x630, liviana). WhatsApp la usa al pegar el link.
app.get('/catalogo/:slug/og.jpg', async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { slug: req.params.slug }, include: { agentes: { take: 1, include: { config: true } } } });
    if (!empresa) return res.status(404).end();
    const config = empresa.agentes[0] ? empresa.agentes[0].config : null;
    const buf = await ogImagen.conCache(`portada:${empresa.id}:${(config && config.colorPrimario) || ''}`, async () => {
      const [cantidad, conFoto] = await Promise.all([
        prisma.producto.count({ where: { empresaId: empresa.id, activo: true } }),
        prisma.producto.findMany({ where: { empresaId: empresa.id, activo: true, NOT: { fotos: { isEmpty: true } } }, select: { fotos: true }, orderBy: { id: 'asc' }, take: 3 }),
      ]);
      return ogImagen.portadaCatalogo({ nombre: empresa.marca || empresa.nombre, cantidad, colorPrimario: config && config.colorPrimario, urlsFotos: conFoto.map((p) => p.fotos[0]) });
    });
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' }).send(buf);
  } catch (err) { next(err); }
});

// Foto de un producto en 1200x630 (si no tiene foto utilizable, la portada del catalogo).
app.get('/catalogo/:slug/producto/:id/og.jpg', async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { slug: req.params.slug } });
    if (!empresa) return res.status(404).end();
    const producto = await prisma.producto.findFirst({ where: { id: Number(req.params.id), empresaId: empresa.id, activo: true }, select: { id: true, fotos: true } });
    if (!producto) return res.status(404).end();
    const buf = producto.fotos && producto.fotos[0]
      ? await ogImagen.conCache(`producto:${producto.id}:${producto.fotos[0]}`, () => ogImagen.fotoProducto(producto.fotos[0]))
      : null;
    if (!buf) return res.redirect(302, `/catalogo/${empresa.slug}/og.jpg`);
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' }).send(buf);
  } catch (err) { next(err); }
});

// ---- Carrito en la web ----
// Pagina del carrito con cantidades editables. Misma fuente de verdad que el
// bot (ClienteFinal.contexto.carrito): lo que se cambia aca lo ve el chat.
app.get('/catalogo/:slug/carrito', async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { slug: req.params.slug }, include: { agentes: { take: 1, include: { config: true } } } });
    if (!empresa) return res.status(404).render('404', { title: 'Página no encontrada' });
    const sesion = verificarTokenSesion(req.query.s);
    const agente = empresa.agentes[0];
    const carritoWeb = await cargarCarritoWeb(empresa, sesion);
    res.render('catalogo-carrito', {
      title: `Tu carrito · ${empresa.marca || empresa.nombre}`,
      empresa, config: agente ? agente.config : null, numeroWhatsapp: agente ? agente.numeroWhatsapp : null,
      simboloCatalogo: simboloMoneda(empresa.moneda),
      tokenSesion: sesion ? req.query.s : null, carritoWeb,
      mensaje: req.query.msg || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// +1 / -1 / quitar una linea del carrito desde la web.
app.post('/catalogo/:slug/carrito/linea', limiteEdicionCarritoWeb, async (req, res, next) => {
  try {
    const body = req.body || {};
    const sesion = verificarTokenSesion(body.s || req.query.s);
    if (!sesion) return res.status(401).send('Este link ya venció. Vuelve a pedirlo por WhatsApp.');
    const empresa = await prisma.empresa.findUnique({ where: { slug: req.params.slug } });
    if (!empresa || empresa.id !== sesion.empresaId) return res.status(404).send('No encontrado.');
    const volver = (extra) => res.redirect(`/catalogo/${req.params.slug}/carrito?${new URLSearchParams({ s: body.s, ...extra }).toString()}`);

    const carrito = await cargarCarritoWeb(empresa, sesion);
    if (!carrito || !carrito.clienteId) return volver({});
    const productoId = Number(body.productoId);
    const varianteId = Number(body.varianteId) || null;
    const seleccion = body.seleccion ? String(body.seleccion) : null;
    const linea = carrito.items.find((i) => i.productoId === productoId && (i.varianteId || null) === varianteId && (i.seleccion || null) === seleccion);
    if (!linea) return volver({ err: 'Ese producto ya no está en tu carrito.' });

    let items = carrito.items;
    const op = String(body.op || '');
    if (op === 'quitar') {
      items = items.filter((i) => i !== linea);
    } else if (op === 'menos') {
      items = fijarCantidad(items, { productoId, varianteId, seleccion }, linea.cantidad - 1);
    } else if (op === 'mas') {
      const fila = varianteId
        ? await prisma.variante.findUnique({ where: { id: varianteId }, select: { stock: true } })
        : await prisma.producto.findUnique({ where: { id: productoId }, select: { stock: true } });
      if (fila && linea.cantidad + 1 > fila.stock) return volver({ err: `No hay más stock: quedan ${fila.stock}.` });
      items = fijarCantidad(items, { productoId, varianteId, seleccion }, linea.cantidad + 1);
    } else {
      return volver({});
    }
    const cliente = await prisma.clienteFinal.findUnique({ where: { id: carrito.clienteId } });
    await prisma.clienteFinal.update({ where: { id: cliente.id }, data: { contexto: guardarCarrito(cliente.contexto || {}, carrito.conversacionId, items) } });
    return volver({});
  } catch (err) { next(err); }
});

// Tabla comparativa publica de planes, agrupados por categoria (los planes
// SOLO se comparan contra otros de su mismo grupo, nunca personal vs
// empresarial mezclados - ver plan de "calculadora + comparador").
// ==================== PAGINAS LEGALES (publicas: se cargan en la app de Meta) ====================
const legalSrv = require('./lib/services/legal');
for (const [pagina, { ruta, titulo }] of Object.entries(legalSrv.PAGINAS)) {
  app.get(ruta, (_req, res) => {
    res.render('legal', { title: `${titulo} - Agentes, de Graphie`, pagina, paginas: legalSrv.PAGINAS, legal: legalSrv.datosLegales() });
  });
}
for (const [alias, destino] of Object.entries(legalSrv.ALIAS)) app.get(alias, (_req, res) => res.redirect(301, destino));

app.get('/planes/:categoria', async (req, res, next) => {
  try {
    const categoria = String(req.params.categoria || '').toUpperCase();
    if (categoria !== 'PERSONAL' && categoria !== 'EMPRESARIAL') {
      return res.status(404).render('404', { title: 'Página no encontrada' });
    }
    const [planesDb, todasCaracteristicas] = await Promise.all([
      prisma.plan.findMany({
        where: { activo: true, oculto: false, categoria },
        orderBy: { orden: 'asc' },
        include: { preciosPais: true, caracteristicas: true },
      }),
      prisma.caracteristica.findMany({ orderBy: { orden: 'asc' } }),
    ]);
    const pais = res.locals.monedaVer === monedasSrv.monedaDePais(res.locals.paisVisitante) ? res.locals.paisVisitante : null;
    const planes = planesDb.map((p) => ({
      ...p,
      precio: precioPlanParaPais(p, pais, p.preciosPais),
      incluye: new Set(p.caracteristicas.filter((pc) => pc.incluida).map((pc) => pc.caracteristicaId)),
    }));
    res.render('planes', {
      title: `Planes ${categoria === 'PERSONAL' ? 'personales' : 'empresariales'} - ${site.name}`,
      categoria, planes, todasCaracteristicas, simboloMoneda,
    });
  } catch (err) { next(err); }
});

// Recepcion de leads del formulario de contacto
app.post('/api/contacto', (req, res) => {
  const { nombre, email, telefono, servicio, mensaje } = req.body || {};

  if (!nombre || !email || !mensaje) {
    return res.status(400).json({
      ok: false,
      error: 'Faltan campos obligatorios: nombre, email y mensaje.',
    });
  }

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (!emailOk) {
    return res.status(400).json({ ok: false, error: 'El email no es valido.' });
  }

  let lead;
  try {
    lead = leads.addLead({
      nombre: String(nombre).trim().slice(0, 120),
      email: String(email).trim().slice(0, 160),
      telefono: telefono ? String(telefono).trim().slice(0, 40) : '',
      servicio: servicio ? String(servicio).trim().slice(0, 80) : '',
      mensaje: String(mensaje).trim().slice(0, 2000),
      ip: req.ip,
    });
  } catch (err) {
    console.error('Error guardando lead:', err);
    return res.status(500).json({ ok: false, error: 'No se pudo registrar tu mensaje. Intenta de nuevo.' });
  }

  // Arma un enlace de WhatsApp listo para continuar la conversacion
  const texto = encodeURIComponent(
    `Hola ${site.name}, soy ${lead.nombre}.` +
      (lead.servicio ? ` Me interesa: ${lead.servicio}.` : '') +
      ` ${lead.mensaje}`
  );
  const whatsappUrl = `https://wa.me/${site.whatsapp}?text=${texto}`;

  return res.json({ ok: true, mensaje: 'Gracias, te contactaremos pronto.', whatsappUrl });
});

// ==================== REGISTRO E INGRESO DE CLIENTES ====================
app.get('/registro', async (req, res, next) => {
  try {
    if (req.session && req.session.clienteId) return res.redirect('/panel');
    res.render('registro', { title: 'Crear cuenta - Proshop', error: null, datos: {}, diasPrueba: planesCliente.DIAS_PRUEBA });
  } catch (err) { next(err); }
});

app.post('/registro', async (req, res, next) => {
  const { empresa, nombre, email, password } = req.body || {};
  try {
    const volverConError = (msg) =>
      res.status(400).render('registro', {
        title: 'Crear cuenta - Proshop', error: msg, datos: { empresa, nombre, email }, diasPrueba: planesCliente.DIAS_PRUEBA,
      });

    if (!empresa || !nombre || !email || !password) {
      return volverConError('Completa todos los campos obligatorios.');
    }
    if (String(password).length < 8) {
      return volverConError('La contraseña debe tener al menos 8 caracteres.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return volverConError('El correo no es válido.');
    }

    const { usuario } = await registrarCliente({ empresa, nombre, email, password });

    // Inicia sesion automaticamente
    req.session.clienteId = usuario.id;
    req.session.empresaId = usuario.empresaId;
    req.session.clienteNombre = usuario.nombre;
    req.session.clienteRol = usuario.rol;
    // Un negocio nuevo arranca en la guia de configuracion.
    await require('./lib/services/onboarding').iniciar(usuario.empresaId);
    res.redirect('/panel/guia');
  } catch (err) {
    if (err.codigo === 'EMAIL_DUPLICADO') {
      return res.status(400).render('registro', {
        title: 'Crear cuenta - Proshop', error: err.message, datos: { empresa, nombre, email }, diasPrueba: planesCliente.DIAS_PRUEBA,
      });
    }
    next(err);
  }
});

app.get('/ingresar', (req, res) => {
  if (req.session && req.session.clienteId) return res.redirect('/panel');
  res.render('ingresar', { title: 'Ingresar - Proshop', error: req.query.err || null, aviso: req.query.ok || null });
});

app.post('/ingresar', async (req, res, next) => {
  const { email, password, recordar } = req.body || {};
  try {
    const usuario = await autenticar(email || '', password || '');
    if (!usuario) {
      return res.status(401).render('ingresar', {
        title: 'Ingresar - Proshop', error: 'Correo o contraseña incorrectos.', aviso: null,
      });
    }
    req.session.clienteId = usuario.id;
    req.session.empresaId = usuario.empresaId;
    req.session.clienteNombre = usuario.nombre;
    req.session.clienteRol = usuario.rol;
    if (recordar === '1') req.session.cookie.maxAge = SESION_LARGA_MS;
    res.redirect('/panel');
  } catch (err) { next(err); }
});

// ==================== RECUPERAR CONTRASEÑA ====================
const recuperarClave = require('./lib/services/recuperarClave');
const vistaRecuperar = (res, datos = {}, status = 200) => res.status(status).render('recuperar', {
  title: 'Recuperar contraseña - Proshop', token: null, enviado: false, error: null, porCorreo: recuperarClave.configurado(), ...datos,
});
app.get('/olvide', (req, res) => vistaRecuperar(res));
app.post('/olvide', async (req, res, next) => {
  try {
    if (!recuperarClave.configurado()) return vistaRecuperar(res);
    // La direccion del enlace sale de la configuracion, nunca de la cabecera Host del pedido.
    await recuperarClave.solicitar((req.body || {}).email, { baseUrl: (process.env.APP_BASE_URL || 'https://agentes.proshop.lat').replace(/\/$/, '') });
    vistaRecuperar(res, { enviado: true });
  } catch (err) { next(err); }
});
app.get('/restablecer', async (req, res, next) => {
  try {
    const token = String(req.query.t || '');
    res.set('Referrer-Policy', 'no-referrer');
    if (!(await recuperarClave.usuarioDeToken(token))) return vistaRecuperar(res, { error: 'El enlace venció o ya se usó. Pide uno nuevo.' }, 400);
    vistaRecuperar(res, { token });
  } catch (err) { next(err); }
});
app.post('/restablecer', async (req, res, next) => {
  try {
    const { t, password } = req.body || {};
    const r = await recuperarClave.cambiar(t, password);
    if (!r.ok) return vistaRecuperar(res, { token: (await recuperarClave.usuarioDeToken(t)) ? t : null, error: r.error }, 400);
    res.redirect('/ingresar?ok=' + encodeURIComponent('Contraseña cambiada. Ya puedes ingresar.'));
  } catch (err) { next(err); }
});

// ==================== ENTRAR O CREAR CUENTA CON GOOGLE ====================
const volverAIngresar = (res, mensaje) => res.redirect('/ingresar?err=' + encodeURIComponent(mensaje));

app.get('/auth/google', (req, res) => {
  if (!googleAcceso.configurado()) return volverAIngresar(res, 'El inicio con Google no está disponible en este momento.');
  const estado = googleAcceso.nuevoEstado();
  req.session.googleEstado = estado;
  res.redirect(googleAcceso.urlInicio({ estado }));
});

app.get('/auth/google/callback', async (req, res, next) => {
  try {
    const esperado = req.session.googleEstado;
    delete req.session.googleEstado;
    if (!esperado || req.query.state !== esperado) return volverAIngresar(res, 'No pudimos verificar el inicio de sesión. Prueba de nuevo.');
    if (req.query.error || !req.query.code) return volverAIngresar(res, 'Cancelaste el inicio de sesión con Google.');
    const perfil = await googleAcceso.perfilDesdeCodigo({ codigo: String(req.query.code) });
    const usuario = await prisma.usuario.findUnique({ where: { email: perfil.email } });
    if (usuario) {
      if (!usuario.empresaId) return volverAIngresar(res, 'Esa cuenta no es de un negocio. Ingresa con tu correo y contraseña.');
      req.session.clienteId = usuario.id;
      req.session.empresaId = usuario.empresaId;
      req.session.clienteNombre = usuario.nombre;
      req.session.clienteRol = usuario.rol;
      return res.redirect('/panel');
    }
    // Cuenta nueva: falta el nombre del negocio.
    req.session.googlePerfil = perfil;
    res.redirect('/registro/google');
  } catch (err) {
    if (err.codigo === 'GOOGLE') return volverAIngresar(res, err.message);
    next(err);
  }
});

app.get('/registro/google', (req, res) => {
  const perfil = req.session.googlePerfil;
  if (!perfil) return res.redirect('/registro');
  res.render('registro-google', { title: 'Último paso - Proshop', correo: perfil.email, nombre: perfil.nombre, error: null, datos: {}, diasPrueba: planesCliente.DIAS_PRUEBA });
});

app.post('/registro/google', async (req, res, next) => {
  const perfil = req.session.googlePerfil;
  if (!perfil) return res.redirect('/registro');
  const empresa = String((req.body || {}).empresa || '').trim();
  const nombre = String((req.body || {}).nombre || perfil.nombre).trim();
  if (!empresa || !nombre) {
    return res.status(400).render('registro-google', { title: 'Último paso - Proshop', correo: perfil.email, nombre, error: 'Completa el nombre del negocio y el tuyo.', datos: { empresa }, diasPrueba: planesCliente.DIAS_PRUEBA });
  }
  try {
    // La contraseña es aleatoria: la cuenta entra con Google.
    const { usuario } = await registrarCliente({ empresa, nombre, email: perfil.email, password: crypto.randomBytes(32).toString('hex') });
    delete req.session.googlePerfil;
    req.session.clienteId = usuario.id;
    req.session.empresaId = usuario.empresaId;
    req.session.clienteNombre = usuario.nombre;
    req.session.clienteRol = usuario.rol;
    await require('./lib/services/onboarding').iniciar(usuario.empresaId);
    res.redirect('/panel/guia');
  } catch (err) {
    if (err.codigo === 'EMAIL_DUPLICADO') return volverAIngresar(res, 'Ya existe una cuenta con ese correo. Ingresa con Google.');
    next(err);
  }
});

app.post('/panel/salir', (req, res) => {
  req.session.destroy(() => res.redirect('/ingresar?ok=' + encodeURIComponent('Sesión cerrada.')));
});

// ==================== PANEL DEL CLIENTE ====================
function requireCliente(req, res, next) {
  if (req.session && req.session.clienteId) return next();
  return res.redirect('/ingresar');
}

// Solo el dueño (OWNER) administra el equipo y ve/toca plata (consumo,
// compra de paquetes, historial de compras). OWNER y ADMIN pueden configurar
// el agente y el negocio (Agente IA, Configuración); STAFF no. Todos los
// roles logueados pueden operar el dia a dia (conversaciones, pedidos,
// productos, categorias, clientes, inventario, WhatsApp, reportes).
function requireRol(...rolesPermitidos) {
  return (req, res, next) => {
    if (req.session && rolesPermitidos.includes(req.session.clienteRol)) return next();
    return res.status(403).render('403', { title: 'Sin permiso - Proshop' });
  };
}

// Datos comunes de las vistas del panel del cliente
const notif = require('./lib/services/notificaciones');

// Invalidacion de la cache del catalogo publico (ver catalogoCache.js): todo
// lo que cambia productos, variantes, stock, categorias o config sale por un
// POST/PUT/DELETE del panel (o del admin), asi que en vez de recordar cada
// ruta se invalida al terminar cualquier escritura. Cuesta una recarga extra
// del catalogo por edicion, nada mas. Los cambios que NO pasan por aca (el bot
// descontando stock al crear un pedido) invalidan en agente.js.
function invalidarCatalogoAlTerminarEscritura(obtenerEmpresaId) {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      res.on('finish', () => {
        const empresaId = obtenerEmpresaId(req);
        if (empresaId) catalogoCache.invalidarEmpresa(empresaId);
        else if (empresaId === null) catalogoCache.invalidarTodo();
      });
    }
    next();
  };
}
app.use('/panel', invalidarCatalogoAlTerminarEscritura((req) => (req.session && req.session.empresaId) || undefined));
// El admin toca cualquier empresa (marca, slug, moneda): se descarta todo.
app.use('/admin', invalidarCatalogoAlTerminarEscritura(() => null));

app.use('/panel', async (req, res, next) => {
  if (!req.session || !req.session.clienteId) return next();
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    res.locals.usuarioNombre = req.session.clienteNombre;
    res.locals.usuarioRol = req.session.clienteRol;
    res.locals.empresaNombre = empresa ? empresa.nombre : '';
    // Que hace el negocio (productos o citas): el menu y las pantallas se arman segun eso.
    res.locals.modeloNegocio = empresa ? empresa.modeloNegocio : 'PRODUCTOS';
    res.locals.vocab = vocabularioDe(empresa);
    res.locals.negocioCfg = { rubros: listaRubros(), zonas: ZONAS_HORARIAS, agenda: agendaDe(empresa) };
    // Moneda real del catalogo: todas las vistas del panel escriben los
    // precios con esta, nunca con un "Bs" hardcodeado.
    res.locals.moneda = empresa ? empresa.moneda : 'BOB';
    // Zona horaria del negocio: con ella se escriben las fechas y horas del panel.
    res.locals.zona = (empresa && empresa.zonaHoraria) || 'America/La_Paz';
    if (empresa && res.locals.monedaDeCuenta) res.locals.monedaDeCuenta(empresa.pais);
    res.locals.simboloCatalogo = simboloMoneda(empresa ? empresa.moneda : 'BOB');
    // Notificaciones para la campanita
    const [notificaciones, notifCount] = await Promise.all([
      notif.listar(req.session.empresaId),
      notif.contarNoLeidas(req.session.empresaId),
    ]);
    res.locals.notificaciones = notificaciones;
    res.locals.notifCount = notifCount;
    // Menu lateral: depende del modelo de negocio, del rol y de los MODULOS del plan.
    const agenteIdsMenu = await agenteIdsDe(req.session.empresaId);
    const [valoresPlan, pedidosNuevos, noLeidosMenu] = await Promise.all([
      planesCliente.valoresDe(req.session.empresaId),
      prisma.pedido.count({ where: { empresaId: req.session.empresaId, estado: 'NUEVO' } }),
      bandeja.contarNoLeidos(agenteIdsMenu),
    ]);
    res.locals.modulos = valoresPlan.modulos;
    res.locals.guiaPendiente = req.session.clienteRol === 'OWNER' && require('./lib/services/onboarding').pendiente(empresa);
    if (valoresPlan.pruebaCreditos) res.locals.U = require('./lib/services/unidad').unidad({ CREDITOS_MODO: 'ACTIVO' });
    res.locals.topeTexto = planesCliente.topeTexto; // 'Ilimitado' si no hay tope
    // Solo importa en negocios de citas: si nunca cargo productos ni abrio caja, el menu queda corto.
    let usaCobros = true;
    if (res.locals.modeloNegocio === 'CITAS') {
      const donde = { where: { empresaId: req.session.empresaId }, select: { id: true } };
      usaCobros = Boolean(await prisma.producto.findFirst(donde) || await prisma.sesionCaja.findFirst(donde) || await prisma.venta.findFirst(donde));
    }
    res.locals.menu = menuPanel.construirMenu({
      usaCobros,
      esCitas: res.locals.modeloNegocio === 'CITAS', mixto: res.locals.modeloNegocio === 'MIXTO', rol: req.session.clienteRol,
      modulos: valoresPlan.modulos, vocab: res.locals.vocab, creditos: res.locals.U.activo, badges: { pedidos: pedidosNuevos, conversaciones: noLeidosMenu },
    });
    res.locals.menuPlan = {
      nombre: valoresPlan.planNombre,
      vence: valoresPlan.planFin ? new Date(valoresPlan.planFin).toLocaleDateString('es-BO', { timeZone: res.locals.zona, day: '2-digit', month: '2-digit' }) : null,
    };
    res.locals.menuUsuario = { iniciales: menuPanel.iniciales(req.session.clienteNombre), rol: menuPanel.etiquetaRol(req.session.clienteRol) };
    next();
  } catch (err) { next(err); }
});

// El CAJERO solo ve el punto de venta, la caja y las ventas. Se aplica en el SERVIDOR (no solo en el menu).
const RUTAS_DEL_CAJERO = ['/pos', '/caja', '/ventas', '/cuentas', '/salir', '/notificaciones'];
// El PROFESIONAL (citas) solo ve su agenda: su calendario y marcar sus propias citas.
const RUTAS_DEL_PROFESIONAL = ['/mi-agenda', '/salir', '/notificaciones'];
const ROLES_CONFINADOS = { CAJERO: { inicio: '/panel/pos', permitidas: RUTAS_DEL_CAJERO }, PROFESIONAL: { inicio: '/panel/mi-agenda', permitidas: RUTAS_DEL_PROFESIONAL } };
app.use('/panel', (req, res, next) => {
  const conf = req.session && ROLES_CONFINADOS[req.session.clienteRol];
  if (!conf) return next();
  // El cajero de un negocio de citas empieza en las cuentas (no hay mostrador de productos).
  const inicio = req.session.clienteRol === 'CAJERO' && res.locals.modeloNegocio === 'CITAS' ? '/panel/cuentas' : conf.inicio;
  if (req.path === '/') return res.redirect(inicio);
  if (conf.permitidas.some((r) => req.path === r || req.path.startsWith(`${r}/`))) return next();
  if (req.method === 'GET') return res.redirect(inicio);
  return res.status(403).render('403', { title: 'Sin permiso - Proshop' });
});

// Marcar una / todas como leidas
app.post('/panel/notificaciones/:id/leida', requireCliente, async (req, res, next) => {
  try {
    await notif.marcarLeida(req.session.empresaId, Number(req.params.id));
    res.redirect(req.get('referer') || '/panel');
  } catch (err) { next(err); }
});

app.post('/panel/notificaciones/leer-todas', requireCliente, async (req, res, next) => {
  try {
    await notif.marcarTodasLeidas(req.session.empresaId);
    res.redirect(req.get('referer') || '/panel');
  } catch (err) { next(err); }
});

// Helpers para el panel del cliente
function inicioDeHoy() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
async function agenteIdsDe(empresaId) {
  const ags = await prisma.agente.findMany({ where: { empresaId }, select: { id: true } });
  return ags.map((a) => a.id);
}

// ===== INICIO (dashboard operativo) =====
app.get('/panel', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    let resumen = await obtenerResumenEmpresa(empresaId);
    // La prueba empieza al activar el asistente: quien termino la guia sin activar entra igual a su panel.
    let sinPrueba = false;
    if (!resumen && req.session.clienteRol === 'OWNER') {
      const onboarding = require('./lib/services/onboarding');
      const estado = onboarding.estadoDe(await prisma.empresa.findUnique({ where: { id: empresaId }, select: { onboarding: true } }));
      // Sin guia terminada vuelve a ella; sin esto /panel e /ingresar se redirigen en bucle.
      if (!estado || !estado.completado) return res.redirect('/panel/guia');
      sinPrueba = true;
      resumen = { consumo: { totalDisponible: 0, porcentajeUsado: 0, extraDisponible: 0, ilimitado: false } };
    }
    if (!resumen) {
      // Colaborador de un negocio sin prueba: no puede entrar todavia. Cerramos la sesion para no rebotar entre /panel e /ingresar.
      return req.session.destroy(() => res.redirect('/ingresar?err=' + encodeURIComponent('Tu negocio todavia no tiene la prueba activa. Pídele al dueno que la comience.')));
    }

    const agenteIds = await agenteIdsDe(empresaId);
    const hoy = inicioDeHoy();

    const hace30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // El chat de prueba del panel usa telefonos 'demo...': no son clientes.
    const reales = { NOT: { telefonoCliente: { startsWith: 'demo' } } };

    const [clientesHoy, pedidosHoy, ventasAgg, convTotal, convConIA, atencion, stockBajo, ventasAnunciosAgg] = await Promise.all([
      prisma.conversacion.count({ where: { ...reales, agenteId: { in: agenteIds }, createdAt: { gte: hoy } } }),
      prisma.pedido.count({ where: { empresaId, createdAt: { gte: hoy } } }),
      prisma.pedido.aggregate({ where: { empresaId, estado: { not: 'CANCELADO' }, createdAt: { gte: hoy } }, _sum: { total: true } }),
      prisma.conversacion.count({ where: { ...reales, agenteId: { in: agenteIds } } }),
      prisma.conversacion.count({ where: { ...reales, agenteId: { in: agenteIds }, mensajes: { some: { rol: 'AGENTE' } } } }),
      // Conversaciones SIN respuesta del agente = necesitan atencion humana
      prisma.conversacion.findMany({
        where: { agenteId: { in: agenteIds }, mensajes: { none: { rol: 'AGENTE' } } },
        orderBy: { ultimoMensajeAt: 'desc' }, take: 5,
      }),
      // El stock de un producto con variantes vive en las variantes, no en
      // el producto (que queda en 0 a proposito) - no se puede filtrar por
      // stock a nivel de base de datos sin contarlas.
      prisma.producto.findMany({
        where: { empresaId, activo: true },
        include: { variantes: { where: { activa: true }, select: { stock: true } } },
      }),
      // Pedidos cuya conversacion de origen tiene datos de un anuncio de
      // Meta (ver Conversacion.anuncioId, capturado del webhook de WhatsApp).
      prisma.pedido.aggregate({
        where: { empresaId, estado: { not: 'CANCELADO' }, createdAt: { gte: hace30 }, conversacion: { anuncioId: { not: null } } },
        _sum: { total: true },
        _count: true,
      }),
    ]);
    const stockBajoConVariantes = stockBajo
      .map((p) => ({ ...p, stockMostrado: p.variantes.length ? p.variantes.reduce((s, v) => s + v.stock, 0) : p.stock }))
      .filter((p) => p.stockMostrado <= 5)
      .sort((a, b) => a.stockMostrado - b.stockMostrado)
      .slice(0, 5);

    const resueltasIA = convTotal > 0 ? Math.round((convConIA / convTotal) * 100) : 0;
    const credPanel = await require('./lib/services/creditosPanel').resumenCliente(empresaId);
    const prueba_ = await prisma.suscripcion.findUnique({ where: { empresaId }, select: { pruebaCreditos: true } });
    const avisoSaldo = sinPrueba ? null : credPanel
      ? (credPanel.total <= 0 ? (prueba_ && prueba_.pruebaCreditos ? 'Te quedaste sin créditos: tu agente dejó de contestar.' : 'Te quedaste sin créditos: tu agente sigue atendiendo con menús, pero sin IA.') : (credPanel.diasAlcanza !== null && credPanel.diasAlcanza <= 3 ? 'Tus créditos alcanzan para unos ' + credPanel.diasAlcanza + ' días al ritmo actual.' : null))
      : resumen.consumo.totalDisponible === 0
      ? (res.locals.U.activo ? 'Te quedaste sin créditos.' : 'Te quedaste sin conversaciones: tu agente dejó de atender.')
      : (resumen.consumo.porcentajeUsado >= 80 && resumen.consumo.extraDisponible === 0
        ? 'Ya usaste el ' + resumen.consumo.porcentajeUsado + '% de tu plan.' : null);

    // "Primeros pasos": lo minimo para que el agente venda. Cada paso se marca
    // solo cuando de verdad esta hecho; con los tres hechos la tarjeta no sale.
    const [totalProductos, agentePrincipal] = await Promise.all([
      prisma.producto.count({ where: { empresaId } }),
      prisma.agente.findFirst({ where: { empresaId }, orderBy: { id: 'asc' }, include: { conexion: true } }),
    ]);
    const [totalServicios, totalRecursos, totalHorarios] = await Promise.all([
      prisma.servicio.count({ where: { empresaId, activo: true } }),
      prisma.recurso.count({ where: { empresaId, activo: true } }),
      prisma.horarioAtencion.count({ where: { empresaId } }),
    ]);
    const primerosPasos = pasosIniciales({
      modelo: res.locals.modeloNegocio, servicios: totalServicios, recursos: totalRecursos, horarios: totalHorarios,
      productos: totalProductos,
      ...tareasDeGuia(await prisma.empresa.findUnique({ where: { id: empresaId }, select: { onboarding: true } })),
      whatsappConectado: Boolean(agentePrincipal && agentePrincipal.conexion && agentePrincipal.conexion.estado === 'CONECTADO'),
      agenteActivo: Boolean(agentePrincipal && agentePrincipal.estado === 'ACTIVO'),
    });

    const sub = await prisma.suscripcion.findUnique({ where: { empresaId } });
    const prueba = sub && sub.estado === 'PRUEBA' && sub.planFin
      ? { dias: Math.max(0, Math.ceil((sub.planFin.getTime() - Date.now()) / 86400000)), creditos: credPanel ? credPanel.total : resumen.consumo.totalDisponible }
      : null;

    res.render('cliente/inicio', {
      title: 'Inicio - Proshop', tituloPagina: 'Inicio', activo: 'inicio',
      prueba,
      sinPrueba, diasPrueba: planesCliente.DIAS_PRUEBA,
      primerosPasos,
      creditos: credPanel,
      consumo: resumen.consumo,
      avisoSaldo,
      kpi: {
        clientesHoy, pedidosHoy,
        ventasHoy: Number(ventasAgg._sum.total || 0),
        resueltasIA,
      },
      ventasAnuncios: { cantidad: ventasAnunciosAgg._count, total: Number(ventasAnunciosAgg._sum.total || 0) },
      atencion, stockBajo: stockBajoConVariantes,
    });
  } catch (err) { next(err); }
});

// ===== Mi consumo (movido a Plan y facturación) =====
// Plan y facturacion es solo del OWNER: STAFF y ADMIN operan el dia a dia
// pero no ven ni tocan plata (consumo, compra de paquetes, historial de compras).
app.get('/panel/consumo', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const resumen = await obtenerResumenEmpresa(req.session.empresaId);
    if (!resumen) return res.redirect('/panel/plan');
    res.render('cliente/consumo', {
      title: 'Mi consumo - Proshop', tituloPagina: 'Mi consumo', activo: 'consumo',
      plan: resumen.plan, suscripcion: resumen.suscripcion, consumo: resumen.consumo,
      valores: resumen.valores, nombresModulo: planesCliente.NOMBRES_MODULO, topeTexto: planesCliente.topeTexto,
      creditos: await require('./lib/services/creditosPanel').resumenCliente(req.session.empresaId),
      quienContesto: await require('./lib/services/creditosPanel').quienContesto(req.session.empresaId),
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// ===== Conversaciones =====
// ---- Bandeja de conversaciones (CRM): lista | chat | ficha ----
function opcionesDeLista(req) {
  const filtro = bandeja.FILTROS.includes(String(req.query.filtro || '')) ? String(req.query.filtro) : 'todas';
  const q = String(req.query.q || '').slice(0, 80);
  return { filtro, q };
}

app.get('/panel/conversaciones', requireCliente, async (req, res, next) => {
  try {
    const agenteIds = await agenteIdsDe(req.session.empresaId);
    const hoy = inicioDeHoy();
    const { filtro, q } = opcionesDeLista(req);
    const [lista, total, hoyCount, mensajes] = await Promise.all([
      bandeja.listar(req.session.empresaId, agenteIds, { filtro, q }),
      prisma.conversacion.count({ where: { agenteId: { in: agenteIds } } }),
      prisma.conversacion.count({ where: { agenteId: { in: agenteIds }, createdAt: { gte: hoy } } }),
      prisma.mensaje.count({ where: { conversacion: { agenteId: { in: agenteIds } } } }),
    ]);
    res.render('cliente/bandeja', {
      title: 'Conversaciones - Proshop', tituloPagina: 'Conversaciones', activo: 'conversaciones', hojas: ['/css/bandeja.css'],
      lista, filtro, q, abierta: null, stats: { total, hoy: hoyCount, mensajes }, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// Solo las filas de la lista (la bandeja las pide de nuevo cuando llega un mensaje en vivo).
app.get('/panel/conversaciones/lista', requireCliente, async (req, res, next) => {
  try {
    const agenteIds = await agenteIdsDe(req.session.empresaId);
    const { filtro, q } = opcionesDeLista(req);
    const lista = await bandeja.listar(req.session.empresaId, agenteIds, { filtro, q });
    res.render('cliente/partials/conv-lista', { lista, filtro, q, abierta: String(req.query.abierta || '') });
  } catch (err) { next(err); }
});

app.post('/panel/conversaciones/:telefono/leido', requireCliente, async (req, res, next) => {
  try {
    await bandeja.marcarLeida(await agenteIdsDe(req.session.empresaId), decodeURIComponent(req.params.telefono));
    res.status(204).end();
  } catch (err) { next(err); }
});

async function cargarConversacionesDelCliente(req) {
  const agenteIds = await agenteIdsDe(req.session.empresaId);
  const telefono = decodeURIComponent(req.params.telefono);
  return prisma.conversacion.findMany({
    where: { telefonoCliente: telefono, agenteId: { in: agenteIds } },
    orderBy: { createdAt: 'asc' },
    include: {
      mensajes: { orderBy: { createdAt: 'asc' }, include: { usuario: true } },
      agente: { include: { conexion: true } },
      tomadaPor: true,
    },
  });
}

app.get('/panel/conversaciones/:telefono', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const ultimaConversacion = conversaciones[conversaciones.length - 1];

    const cliente = await prisma.clienteFinal.findFirst({
      where: { empresaId: req.session.empresaId, telefono: ultimaConversacion.telefonoCliente },
    });
    // Si la direccion es un link pegado por el cliente (lo mas comun en la
    // practica), se muestra como link corto en vez de la URL cruda - evita
    // el desborde de la tarjeta y es mas util igual.
    const direccionLink = cliente && cliente.direccionEntrega ? extraerUrlDeMaps(cliente.direccionEntrega) : null;

    // Todos los mensajes de TODAS las sesiones, en un solo hilo cronologico,
    // con un divisor antes de los mensajes de cada sesion para que se vea
    // donde termino una conversacion cobrada y empezo la siguiente.
    const itemsUnificados = [];
    conversaciones.forEach((conv, i) => {
      itemsUnificados.push({ tipo: 'divisor', numero: i + 1, esPrimera: i === 0, createdAt: conv.createdAt, origen: conv.origen });
      conv.mensajes.forEach((m) => itemsUnificados.push({ tipo: 'mensaje', mensaje: m }));
    });
    const totalMensajes = conversaciones.reduce((n, c) => n + c.mensajes.length, 0);

    // Abrir el chat lo marca como leido para todo el equipo.
    const agenteIds = await agenteIdsDe(req.session.empresaId);
    await bandeja.marcarLeida(agenteIds, ultimaConversacion.telefonoCliente);
    // El contador del menu se calcula antes de abrir el chat: se actualiza con lo que queda sin leer.
    const itemConversaciones = (res.locals.menu || []).flatMap((g) => g.items).find((i) => i.clave === 'conversaciones');
    if (itemConversaciones) itemConversaciones.badge = await bandeja.contarNoLeidos(agenteIds);
    const { filtro, q } = opcionesDeLista(req);
    const [lista, ficha, configAgente] = await Promise.all([
      bandeja.listar(req.session.empresaId, agenteIds, { filtro, q }),
      bandeja.ficha(req.session.empresaId, ultimaConversacion.telefonoCliente),
      prisma.agenteConfig.findUnique({ where: { agenteId: ultimaConversacion.agenteId }, select: { tiendaLat: true, tiendaLng: true } }),
    ]);
    const tiendaConUbicacion = Boolean(configAgente && configAgente.tiendaLat !== null && configAgente.tiendaLng !== null);
    const filaAbierta = lista.find((f) => f.telefono === ultimaConversacion.telefonoCliente)
      || (await bandeja.listar(req.session.empresaId, agenteIds)).find((f) => f.telefono === ultimaConversacion.telefonoCliente) || null;

    res.render('cliente/bandeja', {
      title: 'Conversación - Proshop', tituloPagina: 'Conversaciones', activo: 'conversaciones', hojas: ['/css/bandeja.css'],
      lista, filtro, q, abierta: ultimaConversacion.telefonoCliente, filaAbierta, ficha, stats: null, tiendaConUbicacion, aceptados: require('./lib/services/chatHumano').ACEPTADOS,
      conversaciones, ultimaConversacion, itemsUnificados, totalMensajes, cliente, direccionLink,
      pendiente: ultimaConversacion.modo === 'HUMANO' ? null : await pendientes.pendienteDe(ultimaConversacion.id),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// "Que el agente responda": contesta lo que la IA no pudo entender (ver lib/services/pendientes.js).
app.post('/panel/conversaciones/:telefono/responder-pendiente', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const conversacion = conversaciones[conversaciones.length - 1];
    const r = await pendientes.recuperar({ conversacionId: conversacion.id, baseUrl: `${req.protocol}://${req.get('host')}`, forzar: true });
    const textos = {
      NADA_PENDIENTE: 'No hay nada pendiente en este chat.',
      EN_MANOS_HUMANAS: 'Este chat lo tiene una persona del equipo: devolvelo al agente primero.',
      SIN_WHATSAPP: 'WhatsApp no está conectado, no se puede enviar.',
      IA_NO_DISPONIBLE: 'La IA todavía no responde. En cuanto vuelva, el agente contesta solo; también puedes escribirle vos al cliente.',
      ENVIO_FALLIDO: 'WhatsApp rechazó el mensaje. Prueba de nuevo o escribile vos.',
      NO_EXISTE: 'No se encontró la conversación.',
    };
    const base = `/panel/conversaciones/${req.params.telefono}`;
    res.redirect(r.ok ? `${base}?ok=` + encodeURIComponent('Listo: el agente le contestó.') : `${base}?err=` + encodeURIComponent(textos[r.motivo] || 'No se pudo responder.'));
  } catch (err) { next(err); }
});

// Tomar el control: la IA deja de responder este chat puntual hasta que
// alguien del equipo lo devuelva manualmente. Actua sobre la sesion mas
// reciente del cliente (la unica que tiene sentido "tomar" ahora mismo).
app.post('/panel/conversaciones/:telefono/control', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const conversacion = conversaciones[conversaciones.length - 1];
    await prisma.conversacion.update({
      where: { id: conversacion.id },
      data: { modo: 'HUMANO', tomadaPorId: req.session.clienteId },
    });
    emitConversacion(req.session.empresaId, { conversacionId: conversacion.id, modo: 'HUMANO', tomadaPorNombre: req.session.clienteNombre });
    res.redirect(`/panel/conversaciones/${req.params.telefono}?ok=` + encodeURIComponent('Tomaste el control. La IA no responderá este chat hasta que lo devuelvas.'));
  } catch (err) { next(err); }
});

app.post('/panel/conversaciones/:telefono/liberar', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const conversacion = conversaciones[conversaciones.length - 1];
    await prisma.conversacion.update({
      where: { id: conversacion.id },
      data: { modo: 'IA', tomadaPorId: null },
    });
    emitConversacion(req.session.empresaId, { conversacionId: conversacion.id, modo: 'IA', tomadaPorNombre: null });
    res.redirect(`/panel/conversaciones/${req.params.telefono}?ok=` + encodeURIComponent('Devuelto al agente de IA.'));
  } catch (err) { next(err); }
});

// Reiniciar la memoria del cliente (categoria, presupuesto, favorito,
// productos ya mostrados, etc.), sin tocar el consumo/facturacion ni borrar
// el historial de mensajes. Util para pruebas, o cuando un cliente quiere
// arrancar de cero una busqueda distinta.
// Reinicia la memoria de TODOS los clientes de esta empresa de una sola vez
// (mismo reset que el reinicio individual, aplicado a todos). Pensado como
// herramienta temporal para pruebas - no borra mensajes ni pedidos.
app.post('/panel/conversaciones/reiniciar-todas', requireCliente, async (req, res, next) => {
  try {
    const agenteIds = await agenteIdsDe(req.session.empresaId);

    await prisma.clienteFinal.updateMany({
      where: { empresaId: req.session.empresaId },
      data: {
        categoriaInteres: null,
        categoriaId: null,
        presupuesto: null,
        cantidad: null,
        marca: null,
        talla: null,
        color: null,
        observaciones: null,
        productoFavoritoId: null,
        varianteFavoritaId: null,
        productosDescartados: [],
        productosMostrados: [],
        estadoConversacion: 'EXPLORANDO',
        estadoLead: 'NUEVO',
        nivelInteres: 'FRIO',
        contexto: {},
      },
    });
    await prisma.conversacion.updateMany({
      where: { agenteId: { in: agenteIds } },
      data: { modo: 'IA', tomadaPorId: null },
    });
    res.redirect('/panel/conversaciones?ok=' + encodeURIComponent('Se reinició la memoria de todos los clientes: el agente los va a tratar como charlas nuevas desde el próximo mensaje.'));
  } catch (err) { next(err); }
});

app.post('/panel/conversaciones/:telefono/reiniciar', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const telefono = decodeURIComponent(req.params.telefono);
    const ultimaConversacion = conversaciones[conversaciones.length - 1];

    await prisma.clienteFinal.updateMany({
      where: { empresaId: req.session.empresaId, telefono },
      data: {
        categoriaInteres: null,
        categoriaId: null,
        presupuesto: null,
        cantidad: null,
        marca: null,
        talla: null,
        color: null,
        observaciones: null,
        productoFavoritoId: null,
        varianteFavoritaId: null,
        productosDescartados: [],
        productosMostrados: [],
        estadoConversacion: 'EXPLORANDO',
        estadoLead: 'NUEVO',
        nivelInteres: 'FRIO',
        contexto: {},
      },
    });
    await prisma.conversacion.update({
      where: { id: ultimaConversacion.id },
      data: { modo: 'IA', tomadaPorId: null },
    });
    emitConversacion(req.session.empresaId, { conversacionId: ultimaConversacion.id, modo: 'IA', tomadaPorNombre: null });
    res.redirect(`/panel/conversaciones/${req.params.telefono}?ok=` + encodeURIComponent('Se reinició la memoria del cliente: el agente lo tratará como una charla nueva desde el próximo mensaje.'));
  } catch (err) { next(err); }
});

// Borra COMPLETAMENTE la conversacion y al cliente: todos los mensajes, todas
// las conversaciones que haya tenido ese telefono con esta empresa, y el
// registro de ClienteFinal (memoria, categoria, favoritos, carrito, etc.) -
// no queda ni rastro en la base. Los pedidos ya creados NO se borran (son
// registros de negocio reales), pero quedan sin cliente asociado.
app.post('/panel/conversaciones/:telefono/eliminar', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');

    const agenteIds = await agenteIdsDe(req.session.empresaId);
    const telefono = decodeURIComponent(req.params.telefono);

    await prisma.$transaction([
      prisma.mensaje.deleteMany({ where: { conversacion: { agenteId: { in: agenteIds }, telefonoCliente: telefono } } }),
      prisma.conversacion.deleteMany({ where: { agenteId: { in: agenteIds }, telefonoCliente: telefono } }),
      prisma.clienteFinal.deleteMany({ where: { empresaId: req.session.empresaId, telefono } }),
    ]);

    res.redirect('/panel/conversaciones?ok=' + encodeURIComponent('Se borró por completo la conversación y los datos de ese cliente.'));
  } catch (err) { next(err); }
});

// Mandar un mensaje real por WhatsApp como humano (solo si ya se tomo el
// control de este chat).
app.post('/panel/conversaciones/:telefono/mensaje', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const conversacion = conversaciones[conversaciones.length - 1];
    if (conversacion.modo !== 'HUMANO') {
      return res.redirect(`/panel/conversaciones/${req.params.telefono}?err=` + encodeURIComponent('Primero tienes que tomar el control de este chat.'));
    }
    const texto = String((req.body || {}).texto || '').trim();
    if (!texto) return res.redirect(`/panel/conversaciones/${req.params.telefono}`);

    const conexion = conversacion.agente.conexion;
    if (conexion && conexion.estado === 'CONECTADO') {
      await wa.enviarTexto(conexion, conversacion.telefonoCliente, texto);
    }
    await prisma.$transaction([
      prisma.mensaje.create({
        data: { conversacionId: conversacion.id, rol: 'AGENTE', contenido: texto, usuarioId: req.session.clienteId },
      }),
      prisma.conversacion.update({ where: { id: conversacion.id }, data: { ultimoMensajeAt: new Date() } }),
    ]);
    emitMensaje(req.session.empresaId, {
      conversacionId: conversacion.id, rol: 'AGENTE', contenido: texto, createdAt: new Date(),
      usuarioNombre: req.session.clienteNombre,
    });

    res.redirect(`/panel/conversaciones/${req.params.telefono}`);
  } catch (err) { next(err); }
});

// ---- Archivos y ubicaciones desde el chat (como en WhatsApp) ----
// Un humano con el control del chat puede mandar foto, video, audio, documento o una ubicación. Las reglas (qué se acepta,
// tamaños, coordenadas) viven en lib/services/chatHumano.js. Lo mandado se guarda y se empuja al chat igual que el texto.
const chatHumano = require('./lib/services/chatHumano');
const uploadChat = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => cb(null, `chat-${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')}`),
  }),
  limits: { fileSize: chatHumano.MAX_BYTES, files: 1 },
});

/** La conversación abierta del cliente, solo si el usuario tiene el control (modo HUMANO). Si no, responde el error. */
async function conversacionHumana(req, res) {
  const conversaciones = await cargarConversacionesDelCliente(req);
  if (!conversaciones.length) { res.status(404).json({ ok: false, error: 'Esa conversación no existe.' }); return null; }
  const conversacion = conversaciones[conversaciones.length - 1];
  if (conversacion.modo !== 'HUMANO') { res.status(400).json({ ok: false, error: 'Primero tienes que tomar el control de este chat.' }); return null; }
  return conversacion;
}

/** Guarda lo que mandó el humano y lo empuja al chat en vivo. */
async function registrarMensajeHumano(req, conversacion, { contenido, mediaUrl = null, mediaTipo = null, meta = null }) {
  const [guardado] = await prisma.$transaction([
    prisma.mensaje.create({ data: { conversacionId: conversacion.id, rol: 'AGENTE', contenido, mediaUrl, mediaTipo, meta: meta || undefined, usuarioId: req.session.clienteId } }),
    prisma.conversacion.update({ where: { id: conversacion.id }, data: { ultimoMensajeAt: new Date() } }),
  ]);
  emitMensaje(req.session.empresaId, {
    conversacionId: conversacion.id, rol: 'AGENTE', contenido, mediaUrl, mediaTipo, meta, createdAt: guardado.createdAt, usuarioNombre: req.session.clienteNombre,
  });
  return guardado;
}

const quitarArchivo = (nombre) => { try { fs.unlinkSync(path.join(UPLOADS_DIR, nombre)); } catch { /* ya no estaba */ } };

app.post('/panel/conversaciones/:telefono/archivo', requireCliente, (req, res, next) => {
  uploadChat.single('archivo')(req, res, (err) => {
    if (!err) return next();
    const pesado = err.code === 'LIMIT_FILE_SIZE';
    res.status(400).json({ ok: false, error: pesado ? 'El archivo pesa más de 16 MB.' : 'No se pudo subir el archivo.' });
  });
}, async (req, res) => {
  const subido = req.file;
  try {
    const conversacion = await conversacionHumana(req, res);
    if (!conversacion) { if (subido) quitarArchivo(subido.filename); return; }
    if (!subido) return res.status(400).json({ ok: false, error: 'Elige un archivo.' });
    let info;
    try { info = chatHumano.clasificarArchivo({ nombre: subido.originalname, bytes: subido.size }); } catch (err) { quitarArchivo(subido.filename); return res.status(400).json({ ok: false, error: err.message }); }

    // Las fotos se pasan a JPG (WhatsApp no acepta WebP) y se enderezan según la orientación de la cámara.
    let nombreFinal = subido.filename;
    if (info.tipo === 'imagen') [nombreFinal] = await convertirFotosAJpg([subido]);
    const url = urlPublicaDeArchivo(req, nombreFinal);
    const caption = info.tipo === 'audio' ? '' : String((req.body || {}).caption || '').trim().slice(0, 1024);

    const conexion = conversacion.agente.conexion;
    if (conexion && conexion.estado === 'CONECTADO') {
      const envio = await wa.enviarMedia(conexion, conversacion.telefonoCliente, info.waTipo, { url, caption, filename: info.nombre });
      if (!envio.ok) { quitarArchivo(nombreFinal); return res.status(400).json({ ok: false, error: chatHumano.mensajeDeError(envio.error, envio.codigo) }); }
    }
    await registrarMensajeHumano(req, conversacion, { contenido: caption, mediaUrl: url, mediaTipo: info.tipo, meta: { nombre: info.nombre, bytes: subido.size } });
    res.json({ ok: true });
  } catch (err) {
    if (subido) quitarArchivo(subido.filename);
    console.error('[chat] error al mandar archivo:', err);
    res.status(500).json({ ok: false, error: 'No se pudo enviar por un problema técnico. Prueba de nuevo.' });
  }
});

app.post('/panel/conversaciones/:telefono/ubicacion', requireCliente, async (req, res) => {
  try {
    const conversacion = await conversacionHumana(req, res);
    if (!conversacion) return;
    const config = await prisma.agenteConfig.findUnique({ where: { agenteId: conversacion.agenteId }, select: { tiendaLat: true, tiendaLng: true, direccionTienda: true } });
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId }, select: { nombre: true } });
    let ubicacion;
    try {
      ubicacion = await chatHumano.normalizarUbicacion(req.body || {}, config ? { lat: config.tiendaLat, lng: config.tiendaLng, direccion: config.direccionTienda, nombre: empresa && empresa.nombre } : null);
    } catch (err) {
      if (err.codigo === 'CHAT') return res.status(400).json({ ok: false, error: err.message });
      throw err;
    }
    const conexion = conversacion.agente.conexion;
    if (conexion && conexion.estado === 'CONECTADO') {
      const envio = await wa.enviarUbicacion(conexion, conversacion.telefonoCliente, ubicacion);
      if (!envio.ok) return res.status(400).json({ ok: false, error: chatHumano.mensajeDeError(envio.error, envio.codigo) });
    }
    const resumen = ['📍 Ubicación', ubicacion.nombre, ubicacion.direccion].filter(Boolean).join(' · ');
    await registrarMensajeHumano(req, conversacion, { contenido: resumen, mediaUrl: chatHumano.mapsUrl(ubicacion.lat, ubicacion.lng), mediaTipo: 'ubicacion', meta: ubicacion });
    res.json({ ok: true });
  } catch (err) {
    console.error('[chat] error al mandar ubicación:', err);
    res.status(500).json({ ok: false, error: 'No se pudo enviar por un problema técnico. Prueba de nuevo.' });
  }
});

// Buscador de productos para mandar una tarjeta manual (solo devuelve lo
// minimo para la lista: el backend decide y filtra, nunca se manda el
// catalogo completo al navegador).
app.get('/panel/conversaciones/:telefono/productos-buscar', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.status(404).json([]);
    const q = String(req.query.q || '').trim();

    const productos = await prisma.producto.findMany({
      where: {
        empresaId: req.session.empresaId,
        activo: true,
        ...(q ? { nombre: { contains: q, mode: 'insensitive' } } : {}),
      },
      orderBy: { nombre: 'asc' },
      take: 20,
      select: { id: true, nombre: true, precio: true, fotos: true },
    });

    res.json(productos.map((p) => ({ id: p.id, nombre: p.nombre, precio: p.precio, foto: p.fotos?.[0] || null })));
  } catch (err) { next(err); }
});

// Manda una tarjeta de producto real (imagen + ficha), reusando exactamente
// el mismo mecanismo que usa el agente IA (fichaProducto + fotoParaMostrar +
// wa.enviarImagen), solo que disparado a mano por un humano con el control
// tomado.
app.post('/panel/conversaciones/:telefono/producto', requireCliente, async (req, res, next) => {
  try {
    const conversaciones = await cargarConversacionesDelCliente(req);
    if (!conversaciones.length) return res.redirect('/panel/conversaciones');
    const conversacion = conversaciones[conversaciones.length - 1];
    if (conversacion.modo !== 'HUMANO') {
      return res.redirect(`/panel/conversaciones/${req.params.telefono}?err=` + encodeURIComponent('Primero tienes que tomar el control de este chat.'));
    }
    const productoId = Number((req.body || {}).productoId);
    const producto = await prisma.producto.findFirst({
      where: { id: productoId, empresaId: req.session.empresaId },
      include: { variantes: { where: { activa: true }, orderBy: { id: 'asc' } } },
    });
    if (!producto) return res.redirect(`/panel/conversaciones/${req.params.telefono}?err=` + encodeURIComponent('Ese producto ya no existe.'));

    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const caption = fichaProducto(producto, {}, empresa.moneda || 'BOB');
    const foto = fotoParaMostrar(producto, {});
    const mediaUrl = foto.url || null;

    const conexion = conversacion.agente.conexion;
    let envioOk = true;
    if (conexion && conexion.estado === 'CONECTADO' && mediaUrl) {
      const envio = await wa.enviarImagen(conexion, conversacion.telefonoCliente, mediaUrl, caption);
      envioOk = envio.ok;
    } else if (conexion && conexion.estado === 'CONECTADO') {
      const envio = await wa.enviarTexto(conexion, conversacion.telefonoCliente, caption);
      envioOk = envio.ok;
    }
    if (!envioOk) {
      return res.redirect(`/panel/conversaciones/${req.params.telefono}?err=` + encodeURIComponent('No se pudo enviar el producto por WhatsApp.'));
    }

    const mensajeGuardado = await prisma.mensaje.create({
      data: {
        conversacionId: conversacion.id, rol: 'AGENTE', contenido: caption,
        mediaUrl, mediaTipo: mediaUrl ? 'imagen' : null, usuarioId: req.session.clienteId,
      },
    });
    await prisma.conversacion.update({ where: { id: conversacion.id }, data: { ultimoMensajeAt: new Date() } });
    emitMensaje(req.session.empresaId, {
      conversacionId: conversacion.id, rol: 'AGENTE', contenido: caption, mediaUrl,
      mediaTipo: mensajeGuardado.mediaTipo, createdAt: mensajeGuardado.createdAt, usuarioNombre: req.session.clienteNombre,
    });

    res.redirect(`/panel/conversaciones/${req.params.telefono}`);
  } catch (err) { next(err); }
});

// ===== Pedidos =====
app.get('/panel/pedidos', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const [pedidos, total, nuevos, agg] = await Promise.all([
      prisma.pedido.findMany({ where: { empresaId }, include: { cliente: true, items: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
      prisma.pedido.count({ where: { empresaId } }),
      prisma.pedido.count({ where: { empresaId, estado: 'NUEVO' } }),
      prisma.pedido.aggregate({ where: { empresaId, estado: { not: 'CANCELADO' } }, _sum: { total: true } }),
    ]);
    res.render('cliente/pedidos', {
      title: 'Pedidos - Proshop', tituloPagina: 'Pedidos', activo: 'pedidos',
      pedidos, stats: { total, nuevos, total_bs: Number(agg._sum.total || 0) },
      mensaje: req.query.ok || null, errorEstado: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// Avisa por WhatsApp que el pedido cambio de estado (confirmado / entregado /
// cancelado), SOLO si el cliente escribio hace menos de 24hs (fuera de esa
// ventana, Meta no deja mandar texto libre, solo plantillas aprobadas - eso
// no esta implementado aca). Si algo falla (sin conexion, fuera de ventana,
// error de red) simplemente no se notifica - el cambio de estado ya se guardo
// igual, esto es un extra.
const TEXTOS_CAMBIO_DE_ESTADO = {
  CONFIRMADO: '¡Tu pedido fue confirmado! ✅ Ya lo estamos preparando y coordinando la entrega. Cualquier duda, escríbenos por aquí.',
  ENTREGADO: '¡Tu pedido fue entregado! 📦 Esperamos que lo disfrutes. Cualquier duda o problema con lo que recibiste, escríbenos por aquí.',
  CANCELADO: 'Tu pedido fue cancelado. Si tenes alguna duda o queres volver a hacerlo, escríbenos por aquí.',
};
async function notificarCambioDeEstadoPedido(empresaId, pedido, estadoNuevo) {
  // Pedir un comentario (si el negocio lo activó) no depende de que el aviso de "entregado" haya salido.
  if (estadoNuevo === 'ENTREGADO') opinionesSrv.programar({ empresaId, clienteId: pedido.clienteId, tipo: 'PEDIDO', refId: pedido.id }).catch(() => {});
  try {
    const texto = TEXTOS_CAMBIO_DE_ESTADO[estadoNuevo];
    if (!texto) return false; // estado sin mensaje definido, no hay nada que avisar
    if (!pedido.clienteId) return false;
    const cliente = await prisma.clienteFinal.findUnique({ where: { id: pedido.clienteId } });
    if (!cliente) return false;

    const agente = await prisma.agente.findFirst({ where: { empresaId }, include: { conexion: true } });
    if (!agente || !agente.conexion || agente.conexion.estado !== 'CONECTADO') return false;

    const conversacion = await prisma.conversacion.findFirst({
      where: { agenteId: agente.id, telefonoCliente: cliente.telefono },
      orderBy: { ultimoMensajeAt: 'desc' },
    });
    if (!conversacion || !dentroDeVentana24h(conversacion.ultimoMensajeAt)) return false;

    await wa.enviarTexto(agente.conexion, cliente.telefono, texto);

    const mensajeGuardado = await prisma.mensaje.create({
      data: { conversacionId: conversacion.id, rol: 'SISTEMA', contenido: texto },
    });
    emitMensaje(empresaId, {
      conversacionId: conversacion.id, rol: 'SISTEMA', contenido: texto, mediaUrl: null, mediaTipo: null, createdAt: mensajeGuardado.createdAt,
    });
    return true;
  } catch (err) {
    console.error('No se pudo notificar el cambio de estado del pedido por WhatsApp:', err);
    return false;
  }
}

// Cambia el estado de un pedido (Confirmar / Marcar entregado / Cancelar).
// Al cancelar se devuelve el stock que se habia descontado al crear el
// pedido (ver crear_pedido en lib/services/agente.js) - confirmar/entregar
// NO tocan el stock, ya se reservo al crearse.
app.post('/panel/pedidos/:id/estado', requireCliente, async (req, res, next) => {
  // La lista y el detalle comparten esta misma accion: cada form manda de
  // vuelta a donde estaba parado el usuario (hidden input "volver"), asi no
  // lo saca del detalle del pedido que esta gestionando.
  const volverA = req.body.volver === 'detalle' ? `/panel/pedidos/${req.params.id}` : '/panel/pedidos';
  try {
    const empresaId = req.session.empresaId;
    const pedido = await prisma.pedido.findFirst({
      where: { id: Number(req.params.id), empresaId },
      include: { items: true },
    });
    if (!pedido) return res.redirect('/panel/pedidos');

    const estadoNuevo = String(req.body.estado || '').toUpperCase();
    if (estadoNuevo === 'CANCELADO' && await prisma.venta.findFirst({ where: { empresaId, pedidoId: pedido.id, estado: 'COMPLETADA' }, select: { id: true } })) {
      return res.redirect(`${volverA}?err=` + encodeURIComponent('Ese pedido ya se cobró en el mostrador: para cancelarlo, anulá primero la venta desde Ventas.'));
    }
    if (!transicionValida(pedido.estado, estadoNuevo)) {
      return res.redirect(`${volverA}?err=` + encodeURIComponent('Ese cambio de estado no es válido.'));
    }

    try {
      await prisma.$transaction(async (tx) => {
        // Se "reclama" el cambio de estado: si dos personas cancelan a la vez, solo una repone el stock.
        const reclamo = await tx.pedido.updateMany({ where: { id: pedido.id, estado: pedido.estado }, data: { estado: estadoNuevo } });
        if (reclamo.count === 0) throw Object.assign(new Error('Ese pedido ya cambió de estado. Actualiza la página.'), { codigo: 'PEDIDO_CAMBIO' });
        if (estadoNuevo === 'CANCELADO') {
          await auditoriaSrv.registrar(tx, { empresaId, actor: { id: req.session.clienteId }, accion: 'PEDIDO_CANCELADO', entidad: 'Pedido', entidadId: pedido.id, detalle: { total: Number(pedido.total), estadoAnterior: pedido.estado } });
        }
        if (requiereRestock(pedido.estado, estadoNuevo)) {
          // Se vuelven a leer las líneas ya reclamado el pedido: si alguien lo editó justo antes, se repone lo que de verdad tiene.
          const itemsAhora = await tx.pedidoItem.findMany({ where: { pedidoId: pedido.id } });
          const lineas = itemsAhora.filter((i) => i.productoId || i.varianteId).map((i) => ({ productoId: i.productoId, varianteId: i.varianteId, cantidad: i.cantidad }));
          if (lineas.length) {
            await stockSrv.reponer(tx, { empresaId, lineas, tipo: 'CANCELACION_PEDIDO', referenciaTipo: 'Pedido', referenciaId: pedido.id, usuarioId: req.session.clienteId });
          }
        }
      });
    } catch (err) {
      if (err.codigo === 'PEDIDO_CAMBIO') return res.redirect(`${volverA}?err=` + encodeURIComponent(err.message));
      throw err;
    }

    let mensajeOk = 'Pedido actualizado.';
    if (TEXTOS_CAMBIO_DE_ESTADO[estadoNuevo]) {
      const ETIQUETAS_ESTADO = { CONFIRMADO: 'confirmado', ENTREGADO: 'marcado como entregado', CANCELADO: 'cancelado' };
      const notificado = await notificarCambioDeEstadoPedido(empresaId, pedido, estadoNuevo);
      const etiqueta = ETIQUETAS_ESTADO[estadoNuevo];
      mensajeOk = notificado ? `Pedido ${etiqueta} y cliente avisado por WhatsApp.` : `Pedido ${etiqueta} (no se pudo avisar por WhatsApp: sin conexión o fuera de la ventana de 24hs).`;
    }

    if (estadoNuevo === 'CANCELADO' && Number(pedido.pagadoMonto) > 0) mensajeOk += ` Ojo: el cliente ya había pagado ${dinero(Number(pedido.pagadoMonto))} (${String(pedido.pagoMetodo || '').toLowerCase()}): hay que devolverle el dinero.`;
    res.redirect(`${volverA}?ok=` + encodeURIComponent(mensajeOk));
  } catch (err) { next(err); }
});

// Detalle de un pedido: items desglosados con precio real por linea,
// entrega (con mini-mapa si hay coordenadas), forma de pago.
app.get('/panel/pedidos/:id', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const pedido = await prisma.pedido.findFirst({
      where: { id: Number(req.params.id), empresaId },
      include: { items: true, cliente: true },
    });
    if (!pedido) return res.redirect('/panel/pedidos');

    // Pedidos viejos, de antes de esta funcion: si la direccion tiene pinta
    // de link de Google Maps pero todavia no se resolvio a coordenadas, se
    // intenta ahora y se guarda para no repetir la resolucion cada vez que
    // se abre esta pagina. Nunca inventa nada: si no se puede, sigue igual.
    if (pedido.tipoEntrega !== 'RECOJO' && !pedido.entregaLat && pedido.direccionEntrega) {
      const resuelto = await resolverCoordenadas(pedido.direccionEntrega);
      if (resuelto) {
        await prisma.pedido.update({ where: { id: pedido.id }, data: { entregaLat: resuelto.lat, entregaLng: resuelto.lng } });
        pedido.entregaLat = resuelto.lat;
        pedido.entregaLng = resuelto.lng;
      }
    }

    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
    res.render('cliente/pedido-detalle', {
      title: `Pedido #${pedido.id} - Proshop`, tituloPagina: 'Pedidos', activo: 'pedidos',
      pedido, simboloCatalogo: simboloMoneda(empresa.moneda),
      mensaje: req.query.ok || null, errorEstado: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// ===== Clientes =====
app.get('/panel/clientes', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const hoy = inicioDeHoy();
    const agenteIds = await agenteIdsDe(empresaId);
    const [clientes, total, nuevosHoy, comprado, actividad, conPedido] = await Promise.all([
      prisma.clienteFinal.findMany({ where: { empresaId }, include: { _count: { select: { pedidos: true } } }, orderBy: { createdAt: 'desc' }, take: 300 }),
      prisma.clienteFinal.count({ where: { empresaId } }),
      prisma.clienteFinal.count({ where: { empresaId, createdAt: { gte: hoy } } }),
      // Cuanto compro cada cliente (sin contar lo cancelado) y cuando hablo por ultima vez.
      prisma.pedido.groupBy({ by: ['clienteId'], where: { empresaId, estado: { not: 'CANCELADO' }, clienteId: { not: null } }, _sum: { total: true } }),
      prisma.conversacion.groupBy({ by: ['telefonoCliente'], where: { agenteId: { in: agenteIds } }, _max: { ultimoMensajeAt: true } }),
      prisma.pedido.groupBy({ by: ['clienteId'], where: { empresaId, estado: { not: 'CANCELADO' }, clienteId: { not: null } }, _count: true }),
    ]);
    const gastoDe = new Map(comprado.map((x) => [x.clienteId, Number(x._sum.total || 0)]));
    const ultimaDe = new Map(actividad.map((x) => [x.telefonoCliente, x._max.ultimoMensajeAt]));
    const filas = clientes.map((c) => ({
      ...c, comprado: gastoDe.get(c.id) || 0, ultimaActividad: ultimaDe.get(c.telefono) || c.createdAt,
      titulo: c.nombre || c.nombrePerfil || c.telefono, iniciales: bandeja.inicialesDe(c.nombre || c.nombrePerfil, c.telefono), color: bandeja.colorDe(c.telefono),
    })).sort((a, b) => new Date(b.ultimaActividad) - new Date(a.ultimaActividad));
    res.render('cliente/clientes', {
      title: 'Clientes - Proshop', tituloPagina: 'Clientes', activo: 'clientes',
      clientes: filas, stats: { total, nuevosHoy, compradores: conPedido.length, comprado: [...gastoDe.values()].reduce((t, n) => t + n, 0) },
    });
  } catch (err) { next(err); }
});

// ===== Inventario =====
app.get('/panel/inventario', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const productosDb = await prisma.producto.findMany({
      where: { empresaId },
      include: { variantes: { where: { activa: true }, select: { stock: true } }, categoria: { select: { nombre: true } } },
    });
    // Si el producto tiene variantes, el stock real es la suma de sus
    // variantes (el stock del producto en si queda en 0 a proposito) - ver
    // la misma logica en /panel/productos.
    const productos = productosDb
      .map((p) => ({
        ...p,
        stockMostrado: p.variantes.length ? p.variantes.reduce((suma, v) => suma + v.stock, 0) : p.stock,
        tieneVariantes: p.variantes.length > 0,
      }))
      .sort((a, b) => a.stockMostrado - b.stockMostrado);

    res.render('cliente/inventario', {
      title: 'Inventario - Proshop', tituloPagina: 'Inventario', activo: 'inventario',
      productos,
      stats: {
        total: productos.length,
        bajo: productos.filter((p) => p.stockMostrado > 0 && p.stockMostrado <= 5).length,
        agotados: productos.filter((p) => p.stockMostrado === 0).length,
      },
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// Historial de stock (kardex): todo lo que entro y salio, con antes y despues.
app.get('/panel/inventario/movimientos', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const tipo = stockSrv.TIPOS.includes(String(req.query.tipo || '')) ? String(req.query.tipo) : '';
    const productoId = Number(req.query.productoId) || '';
    const [movimientos, productos] = await Promise.all([
      stockSrv.listarMovimientos(empresaId, { tipo: tipo || null, productoId: productoId || null, limite: 200 }),
      prisma.producto.findMany({ where: { empresaId }, select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } }),
    ]);
    res.render('cliente/inventario-movimientos', {
      title: 'Historial de stock - Proshop', tituloPagina: 'Historial de stock', activo: 'inventario',
      movimientos, productos, tipo, productoId, etiquetas: stockSrv.ETIQUETAS,
      tipos: stockSrv.TIPOS.map((clave) => ({ clave, etiqueta: stockSrv.ETIQUETAS[clave] })),
    });
  } catch (err) { next(err); }
});

app.post('/panel/inventario/:id', requireCliente, async (req, res, next) => {
  try {
    const producto = await prisma.producto.findFirst({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      include: { variantes: { where: { activa: true }, select: { id: true } } },
    });
    if (!producto) return res.redirect('/panel/inventario');
    if (producto.variantes.length) {
      // El stock de un producto con variantes se edita por combinacion, no
      // como un solo numero: se redirige a donde si se puede ajustar.
      return res.redirect(`/panel/productos/${producto.id}/editar?err=` + encodeURIComponent('Este producto tiene variantes: ajusta el stock de cada combinación ahí abajo, no un número único.'));
    }
    const stock = Math.max(0, parseInt(req.body.stock, 10) || 0);
    await prisma.$transaction(async (tx) => {
      await stockSrv.fijar(tx, { empresaId: req.session.empresaId, productoId: producto.id, stock, tipo: 'AJUSTE', usuarioId: req.session.clienteId, nota: 'Desde Inventario' });
      if (stock !== producto.stock) {
        await auditoriaSrv.registrar(tx, { empresaId: req.session.empresaId, actor: { id: req.session.clienteId }, accion: 'STOCK_AJUSTADO', entidad: 'Producto', entidadId: producto.id, detalle: { producto: producto.nombre, antes: producto.stock, despues: stock } });
      }
    });
    res.redirect('/panel/inventario?ok=' + encodeURIComponent('Stock actualizado.'));
  } catch (err) { next(err); }
});

// ===== Resumen comercial (módulo PANEL) =====
// Ventas, utilidad y canales con datos reales. Solo dueño/admin: muestra costos y márgenes.
const resumenSrv = require('./lib/services/resumenComercial');
const auditoriaSrv = require('./lib/services/auditoria');
app.get('/panel/resumen', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId }, select: { moneda: true } });
    const datos = await resumenSrv.resumen(req.session.empresaId, String(req.query.periodo || ''));
    res.render('cliente/resumen', {
      title: 'Resumen comercial - Proshop', tituloPagina: 'Resumen comercial', activo: 'resumen',
      r: datos, periodos: resumenSrv.PERIODOS, simboloCatalogo: simboloMoneda(empresa.moneda),
    });
  } catch (err) { next(err); }
});

// ==================== ASISTENTE DEL NEGOCIO (chat con artefactos) ====================
const MAX_HISTORIAL = 12;

app.get('/panel/asistente', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const historial = await Promise.all((req.session.asistenteChat || []).map(async (m) => (m.artefacto
      ? { ...m, html: await asistenteNegocio.htmlDeArtefacto(m.artefacto) }
      : m)));
    res.render('cliente/asistente', {
      title: 'Asistente del negocio - Proshop', tituloPagina: 'Asistente', activo: 'asistente', historial, ia: asistenteNegocio.estadoIA(),
    });
  } catch (err) { next(err); }
});

app.post('/panel/asistente/preguntar', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const pregunta = String((req.body || {}).pregunta || '').slice(0, asistenteNegocio.MAX_PREGUNTA);
    const historial = req.session.asistenteChat || [];
    const r = await asistenteNegocio.preguntar({ empresaId: req.session.empresaId, pregunta, historial });
    // Si fue una simulación de precios, queda pendiente hasta que el dueño la confirme (vence a los 10 minutos).
    req.session.asistentePendiente = r.simulacion ? { porcentaje: r.simulacion.porcentaje, en: Date.now() } : null;
    req.session.asistenteChat = [
      ...historial,
      { rol: 'user', contenido: pregunta },
      { rol: 'assistant', contenido: r.respuesta, artefacto: r.artefacto || null, origen: r.origen, creditos: r.creditos || 0 },
    ].slice(-MAX_HISTORIAL);
    res.json({ ok: true, respuesta: r.respuesta, origen: r.origen, creditos: r.creditos || 0, artefactoHtml: r.artefactoHtml, simulacion: r.simulacion || null });
  } catch (err) {
    if (err.codigo === 'ASISTENTE') return res.status(400).json({ ok: false, error: err.message });
    next(err);
  }
});

// El dueño confirma el cambio de precios que simuló el asistente. Cobra 3 créditos y aplica solo a su negocio.
app.post('/panel/asistente/aplicar-precios', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const pend = req.session.asistentePendiente;
    const pct = Number((req.body || {}).porcentaje);
    if (!pend || pend.porcentaje !== pct || Date.now() - pend.en > 10 * 60 * 1000) {
      return res.status(400).json({ ok: false, error: 'Esa simulación ya no está vigente. Vuelve a preguntar el cambio.' });
    }
    const costo = { creditos: asistenteNegocio.COSTO.cambioPrecio, motivo: 'cambio de precios' };
    const c = await asistenteNegocio.cobrar(req.session.empresaId, costo);
    if (c.sinSaldo) return res.status(400).json({ ok: false, error: asistenteNegocio.MSG_SIN_CREDITOS });
    let r;
    try {
      r = await asistenteAcciones.aplicarCambioPrecios({ empresaId: req.session.empresaId, porcentaje: pct, actor: { nombre: req.session.clienteNombre, rol: req.session.clienteRol } });
    } catch (err) {
      if (c.clave) await require('./lib/services/creditos').devolver({ empresaId: req.session.empresaId, clave: c.clave, nota: 'No se pudo aplicar el cambio de precios' }).catch(() => {});
      if (err.codigo === 'ACCION') return res.status(400).json({ ok: false, error: err.message });
      throw err;
    }
    delete req.session.asistentePendiente;
    const signo = pct > 0 ? 'sube' : 'bajé';
    res.json({
      ok: true, origen: 'accion', creditos: c.clave ? costo.creditos : 0,
      respuesta: `Listo: ${signo} ${Math.abs(pct)} % los precios de ${r.productos} producto${r.productos === 1 ? '' : 's'}${r.variantes ? ` y de ${r.variantes} variante${r.variantes === 1 ? '' : 's'}` : ''}. Puedes revisarlos en Productos.`,
    });
  } catch (err) { next(err); }
});

app.get('/panel/resumen/ventas.xlsx', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const ExcelJS = require('exceljs');
    const { rango, filas } = await resumenSrv.filasParaExcel(req.session.empresaId, String(req.query.periodo || ''));
    const libro = new ExcelJS.Workbook();
    const hoja = libro.addWorksheet('Ventas');
    hoja.columns = [
      { header: 'Fecha', key: 'fecha', width: 18 }, { header: 'Canal', key: 'canal', width: 12 },
      { header: 'Referencia', key: 'referencia', width: 14 }, { header: 'Producto', key: 'producto', width: 38 },
      { header: 'Cantidad', key: 'cantidad', width: 10 }, { header: 'Ingreso', key: 'ingreso', width: 12 },
      { header: 'Costo', key: 'costo', width: 12 }, { header: 'Utilidad', key: 'utilidad', width: 12 },
    ];
    hoja.getRow(1).font = { bold: true };
    // Un texto que empieza con = + - @ se tomaría como fórmula al abrir el Excel: se neutraliza.
    const seguro = (t) => (typeof t === 'string' && /^[=+\-@]/.test(t) ? `'${t}` : t);
    for (const f of filas) hoja.addRow({ ...f, producto: seguro(f.producto) });
    for (const col of ['ingreso', 'costo', 'utilidad']) hoja.getColumn(col).numFmt = '#,##0.00';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ventas-${rango.periodo}.xlsx"`);
    await libro.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// ===== Auditoría (módulo PANEL): quién hizo qué =====
app.get('/panel/auditoria', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const T = require('./lib/services/tiempo');
    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { moneda: true, zonaHoraria: true } });
    const zona = empresa.zonaHoraria || 'America/La_Paz';
    const dia = (v) => (T.esFecha(String(v || '')) ? String(v) : '');
    const desde = dia(req.query.desde); const hasta = dia(req.query.hasta);
    const lista = await auditoriaSrv.listar(empresaId, {
      grupo: String(req.query.grupo || ''),
      usuarioId: req.query.usuario ? Number(req.query.usuario) : null,
      desde: desde ? T.aInstante(desde, '00:00', zona) : null,
      hasta: hasta ? T.aInstante(T.sumarDias(hasta, 1), '00:00', zona) : null,
      pagina: req.query.pagina,
    });
    const usuarios = await prisma.usuario.findMany({ where: { empresaId }, select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } });
    const simbolo = simboloMoneda(empresa.moneda);
    res.render('cliente/auditoria', {
      title: 'Auditoría - Proshop', tituloPagina: 'Auditoría', activo: 'auditoria',
      lista, usuarios, zona, acciones: auditoriaSrv.ACCIONES,
      grupos: [...new Set(Object.values(auditoriaSrv.ACCIONES).map((a) => a.grupo))],
      filtros: { grupo: String(req.query.grupo || ''), usuario: String(req.query.usuario || ''), desde, hasta },
      resumenDe: (f) => auditoriaSrv.resumenDe(f, simbolo),
    });
  } catch (err) { next(err); }
});

// ===== Reportes =====
app.get('/panel/reportes', requireCliente, requireModulo('PANEL'), async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const agenteIds = await agenteIdsDe(empresaId);
    const hace7 = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
    hace7.setHours(0, 0, 0, 0);

    const hace30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [conversaciones, conv7, convConIA, clientes, pedidos, convRecientes, pedidosDeAnuncios] = await Promise.all([
      prisma.conversacion.count({ where: { agenteId: { in: agenteIds } } }),
      prisma.conversacion.count({ where: { agenteId: { in: agenteIds }, createdAt: { gte: hace7 } } }),
      prisma.conversacion.count({ where: { agenteId: { in: agenteIds }, mensajes: { some: { rol: 'AGENTE' } } } }),
      prisma.clienteFinal.count({ where: { empresaId } }),
      prisma.pedido.count({ where: { empresaId } }),
      prisma.conversacion.findMany({ where: { agenteId: { in: agenteIds }, createdAt: { gte: hace7 } }, select: { createdAt: true } }),
      // Ventas atribuidas a un anuncio de Meta (Click to WhatsApp), ver
      // Conversacion.anuncioId. Se trae todo y se agrupa en JS: son pocos
      // pedidos por empresa, no vale la pena un groupBy sobre una relacion.
      prisma.pedido.findMany({
        where: { empresaId, estado: { not: 'CANCELADO' }, createdAt: { gte: hace30 }, conversacion: { anuncioId: { not: null } } },
        select: { total: true, conversacion: { select: { anuncioId: true, anuncioTitulo: true, anuncioImagenUrl: true } } },
      }),
    ]);

    // Serie de los últimos 7 días
    const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
    const serie = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      const fin = new Date(d); fin.setDate(fin.getDate() + 1);
      const total = convRecientes.filter((c) => c.createdAt >= d && c.createdAt < fin).length;
      serie.push({ etiqueta: dias[d.getDay()], total });
    }

    // Agrupa las ventas por anuncio de origen, ordenado de mas a menos ventas.
    const anunciosMap = new Map();
    for (const p of pedidosDeAnuncios) {
      const c = p.conversacion;
      const clave = c.anuncioId;
      if (!anunciosMap.has(clave)) {
        anunciosMap.set(clave, { anuncioId: clave, titulo: c.anuncioTitulo, imagenUrl: c.anuncioImagenUrl, ventas: 0, total: 0 });
      }
      const fila = anunciosMap.get(clave);
      fila.ventas += 1;
      fila.total += Number(p.total);
    }
    const anuncios = [...anunciosMap.values()].sort((a, b) => b.ventas - a.ventas);

    res.render('cliente/reportes', {
      title: 'Reportes - Proshop', tituloPagina: 'Reportes', activo: 'reportes',
      r: {
        conversaciones, conversaciones7: conv7, clientes, pedidos, serie,
        resueltasIA: conversaciones > 0 ? Math.round((convConIA / conversaciones) * 100) : 0,
        anuncios,
        ventasAnuncios: { cantidad: pedidosDeAnuncios.length, total: pedidosDeAnuncios.reduce((s, p) => s + Number(p.total), 0) },
      },
    });
  } catch (err) { next(err); }
});

// ===== Inteligencia de negocio (módulo PANEL) =====
// Datos reales y reglas en código (lib/services/inteligencia.js): cero IA. Solo dueño/admin.
const inteligenciaSrv = require('./lib/services/inteligencia');
const opinionesSrv = require('./lib/services/opiniones');
app.get('/panel/inteligencia', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { nombre: true, marca: true, moneda: true } });
    const datos = await inteligenciaSrv.panorama(empresaId);
    const nombreNegocio = empresa.marca || empresa.nombre;
    datos.clientes.clientes = datos.clientes.clientes.map((c) => ({ ...c, mensaje: inteligenciaSrv.mensajeSugerido(c, nombreNegocio) }));
    res.render('cliente/inteligencia', {
      title: 'Inteligencia de negocio - Proshop', tituloPagina: 'Inteligencia de negocio', activo: 'inteligencia', subvista: 'resumen',
      d: datos, simbolo: simboloMoneda(empresa.moneda),
    });
  } catch (err) { next(err); }
});

// ===== Buscador de comentarios: mensajes reales de los clientes por WhatsApp =====
app.get('/panel/inteligencia/comentarios', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const { palabras, resultados } = q ? await inteligenciaSrv.buscarComentarios(req.session.empresaId, q) : { palabras: [], resultados: [] };
    res.render('cliente/inteligencia-comentarios', {
      title: 'Buscador de comentarios - Proshop', tituloPagina: 'Buscador de comentarios', activo: 'inteligencia', subvista: 'comentarios',
      q, palabras, resultados, opiniones: await opinionesSrv.resumen(req.session.empresaId),
      pedirOpiniones: Boolean((await prisma.empresa.findUnique({ where: { id: req.session.empresaId }, select: { pedirOpiniones: true } })).pedirOpiniones),
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// Activar o apagar el pedido automatico de comentarios (mensajes salientes a los clientes del negocio).
app.post('/panel/inteligencia/comentarios/pedir', requireCliente, requireModulo('PANEL'), requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const activo = String(req.body.activo) === '1';
    await opinionesSrv.activar(req.session.empresaId, activo);
    res.redirect('/panel/inteligencia/comentarios?ok=' + encodeURIComponent(activo ? 'Listo: a partir de ahora se pide un comentario después de cada pedido entregado o cita completada.' : 'Listo: se dejó de pedir comentarios.'));
  } catch (err) { next(err); }
});

// ===== Cambiar de plan (solo el dueño) =====
// El cliente elige un plan y una duración y envía el pedido al buzón del superadmin (/admin/solicitudes).
// Pedir NO cambia el plan: se asigna cuando el superadmin aprueba (hasta que haya pasarela de pago).
async function renderPlan(req, res, { error = null, datos = null, status = 200 } = {}) {
  const empresaId = req.session.empresaId;
  const [resumen, valores, planes, solicitudes] = await Promise.all([
    obtenerResumenEmpresa(empresaId),
    planesCliente.valoresDe(empresaId),
    solicitudesPlan.disponibles(),
    solicitudesPlan.delCliente(empresaId),
  ]);
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId }, select: { nombre: true } });
  res.status(status).render('cliente/plan', {
    title: 'Cambiar de plan - Proshop', tituloPagina: 'Cambiar de plan', activo: 'plan',
    valores, consumo: resumen ? resumen.consumo : null, estado: resumen ? resumen.suscripcion.estado : null,
    armador: await planModulos.combinaciones(), marcados: datos && datos.modulos ? [].concat(datos.modulos) : valores.modulos,
    planActualId: resumen ? resumen.suscripcion.planId : null, planes, solicitudes, meses: solicitudesPlan.MESES,
    nombresModulo: planesCliente.NOMBRES_MODULO, topeTexto: planesCliente.topeTexto, empresaNombre: empresa.nombre,
    mensaje: req.query.ok || null, error: error || req.query.err || null, datos,
  });
}
// Guia de configuracion de un negocio nuevo (/panel/guia).
const onboarding = require('./lib/services/onboarding');
require('./lib/rutasGuia')(app, {
  requireCliente, requireRol,
  datosWhatsapp: async (req, agente) => {
    const ent = await metaAjustes.entorno();
    return {
      coexistence: { ...metaCoexistence.configuracion(ent), parametros: metaCoexistence.parametrosParaNavegador(ent) },
      callbackUrl: datosWebhook(req).callbackUrl,
      verifyToken: await metaAjustes.verifyToken(),
      puedeConectar: true,
      conexion: agente.conexion,
    };
  },
  subirImagenes: upload.fields([{ name: 'qr', maxCount: 1 }, { name: 'logo', maxCount: 1 }]),
  publicar: async (req) => {
    const una = async (campo) => { const n = await convertirFotosAJpg((req.files && req.files[campo]) || []); return n.length ? urlPublicaDeArchivo(req, n[0]) : null; };
    return { qr: await una('qr'), logo: await una('logo') };
  },
});

// Plan a medida por modulos.
const planModulos = require('./lib/services/planModulos');
app.get('/panel/plan', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try { await renderPlan(req, res); } catch (err) { next(err); }
});
app.post('/panel/plan/solicitar', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const aMedida = req.body.aMedida === '1';
    await solicitudesPlan.crear(req.session.empresaId, { planId: req.body.planId, meses: req.body.meses, nota: req.body.nota, modulos: aMedida ? [].concat(req.body.modulos || []) : undefined });
    res.redirect('/panel/plan?ok=' + encodeURIComponent('Pedido enviado. Apenas confirmemos tu pago, cambiamos tu plan y te avisamos.'));
  } catch (err) {
    if (err.codigo === 'SOLICITUD') return renderPlan(req, res, { error: err.message, datos: req.body, status: 400 });
    next(err);
  }
});

async function renderPaquetes(req, res, { error = null, datos = null, status = 200 } = {}) {
  const [resumen, paquetesDb, solicitudes] = await Promise.all([
    obtenerResumenEmpresa(req.session.empresaId),
    prisma.paquete.findMany({ where: { activo: true }, orderBy: { cantidad: 'asc' }, include: { preciosPais: true } }),
    solicitudesConv.delCliente(req.session.empresaId),
  ]);
  // Sin plan (estado base) no hay conversaciones que ampliar: primero se elige un plan.
  if (!resumen) return res.redirect('/panel/plan?err=' + encodeURIComponent(`Para pedir más ${res.locals.U.plural} primero elige un plan.`));
  const pais = res.locals.monedaVer === monedasSrv.monedaDePais(res.locals.paisVisitante) ? res.locals.paisVisitante : null;
  const cred = require('./lib/services/creditos');
  const enCreditos = res.locals.U.activo && !resumen.consumo.ilimitado;
  const paquetes = paquetesDb.map((p) => ({ ...p, unidades: enCreditos ? (p.creditos || p.cantidad * cred.EQUIVALENCIA) : p.cantidad, precio: precioPaqueteParaPais(p, pais, p.preciosPais) }));
  const saldoCreditos = enCreditos ? (await cred.saldo(req.session.empresaId)).total : null;
  res.status(status).render('cliente/paquetes', {
    title: enCreditos ? 'Pedir créditos - Proshop' : 'Pedir conversaciones - Proshop', tituloPagina: enCreditos ? 'Pedir créditos' : 'Pedir conversaciones', activo: 'paquetes',
    enCreditos, saldoCreditos,
    paquetes, consumo: resumen.consumo, simboloMoneda, solicitudes, minimo: solicitudesConv.MIN_CANTIDAD * (enCreditos ? cred.EQUIVALENCIA : 1),
    mensaje: req.query.ok || null, error: error || req.query.err || null, datos,
  });
}

app.get('/panel/paquetes', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try { await renderPaquetes(req, res); } catch (err) { next(err); }
});

// El cliente pide una cantidad con una nota; llega al buzon del superadmin (/admin/solicitudes).
// Pedir NO da saldo: se acredita cuando el superadmin aprueba.
app.post('/panel/paquetes/pedir', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    await solicitudesConv.crear(req.session.empresaId, { cantidad: req.body.cantidad, nota: req.body.nota });
    res.redirect('/panel/paquetes?ok=' + encodeURIComponent(`Pedido enviado. Apenas confirmemos tu pago, tus ${res.locals.U.plural} se cargan a tu saldo.`));
  } catch (err) {
    if (err.codigo === 'SOLICITUD') return renderPaquetes(req, res, { error: err.message, datos: req.body, status: 400 });
    next(err);
  }
});

app.get('/panel/compras', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const compras = await prisma.compraPaquete.findMany({
      where: { empresaId: req.session.empresaId },
      include: { paquete: true },
      orderBy: { fechaCompra: 'desc' },
    });
    res.render('cliente/compras', {
      title: 'Mis compras - Proshop', tituloPagina: 'Mis compras', activo: 'compras',
      compras, mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// -------- Categorias en dos niveles: RUBRO -> subcategorias --------
// La lista muestra SOLO los rubros (lo que el bot le ofrece primero al
// cliente). Las subcategorias se cargan dentro de cada rubro, en su pagina de
// detalle: asi no se crea sin querer un rubro nuevo al querer agregar un tipo.
app.get('/panel/categorias', requireCliente, async (req, res, next) => {
  try {
    const categorias = await prisma.categoria.findMany({
      where: { empresaId: req.session.empresaId, padreId: null },
      orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
      include: {
        _count: { select: { atributos: true, productos: true } },
        hijas: {
          orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
          include: { _count: { select: { productos: true } } },
        },
      },
    });
    res.render('cliente/categorias', {
      title: 'Categorías - Proshop', tituloPagina: 'Categorías', activo: 'categorias',
      categorias, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.post('/panel/categorias', requireCliente, async (req, res, next) => {
  try {
    const nombre = String(req.body.nombre || '').trim().slice(0, 120);
    if (!nombre) return res.redirect('/panel/categorias?err=' + encodeURIComponent('El nombre es obligatorio.'));

    if (!(await puedeEditarCatalogo(req.session.empresaId))) {
      return res.redirect('/panel/categorias?err=' + encodeURIComponent('Tu suscripción no está al día: regularizá el pago para poder agregar categorías nuevas.'));
    }

    // Si se eligio un rubro padre, se crea directo como subcategoria (mismo
    // criterio que /panel/categorias/:id/subcategorias). Antes esta ruta
    // SIEMPRE creaba un rubro de primer nivel: si alguien cargaba un subtipo
    // ("Jeans", "Cuello V") desde aca en vez de "agregar subcategoria" dentro
    // del rubro, quedaba huerfano - causa real de un bug reportado (el menu
    // de categorias del bot mezclaba niveles y mostraba listas incoherentes).
    const empresaId = req.session.empresaId;
    let padreId = null;
    const padreIdSolicitado = Number(req.body.padreId);
    if (req.body.padreId && Number.isInteger(padreIdSolicitado)) {
      const padre = await prisma.categoria.findFirst({ where: { id: padreIdSolicitado, empresaId, padreId: null } });
      if (padre) padreId = padre.id;
    }

    const categoria = await prisma.categoria.create({ data: { empresaId, nombre, padreId } });
    // Directo a su pagina de detalle: ahi es donde se cargan los atributos.
    res.redirect(`/panel/categorias/${categoria.id}?ok=` + encodeURIComponent('Categoría agregada. Ahora carga sus atributos.'));
  } catch (err) {
    if (err.code === 'P2002') return res.redirect('/panel/categorias?err=' + encodeURIComponent('Ya existe una categoría con ese nombre.'));
    next(err);
  }
});

app.get('/panel/categorias/:id(\\d+)', requireCliente, async (req, res, next) => {
  try {
    const categoria = await prisma.categoria.findFirst({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      include: {
        atributos: { orderBy: { orden: 'asc' } },
        padre: true,
        hijas: {
          orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
          include: { _count: { select: { productos: true } } },
        },
      },
    });
    if (!categoria) return res.redirect('/panel/categorias');
    const rubrosDisponibles = await prisma.categoria.findMany({
      where: { empresaId: req.session.empresaId, padreId: null, NOT: { id: categoria.id } },
      orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
      select: { id: true, nombre: true },
    });
    res.render('cliente/categoria-detalle', {
      title: `${categoria.nombre} - Categorías - Proshop`, tituloPagina: 'Categorías', activo: 'categorias',
      categoria, rubrosDisponibles, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// ":id(\\d+)": solo numeros. Sin esto "plantilla" entraba aca como si fuera un
// id (esta ruta se registra antes que /panel/categorias/plantilla) y el boton
// de cargar la estructura de ropa nunca llegaba a su ruta.
app.post('/panel/categorias/:id(\\d+)', requireCliente, upload.single('imagen'), async (req, res, next) => {
  try {
    const nombre = String(req.body.nombre || '').trim().slice(0, 120);
    if (!nombre) return res.redirect(`/panel/categorias/${req.params.id}?err=` + encodeURIComponent('El nombre es obligatorio.'));

    const categoriaActual = await prisma.categoria.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!categoriaActual) return res.redirect('/panel/categorias');

    const nombresArchivoImagen = await convertirFotosAJpg(req.file ? [req.file] : []);
    const imagenUrl = nombresArchivoImagen.length
      ? urlPublicaDeArchivo(req, nombresArchivoImagen[0])
      : (req.body.quitarImagen === '1' ? null : categoriaActual.imagenUrl);

    await prisma.categoria.updateMany({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      data: { nombre, imagenUrl },
    });
    res.redirect(`/panel/categorias/${req.params.id}?ok=` + encodeURIComponent('Categoría actualizada.'));
  } catch (err) {
    if (err.code === 'P2002') return res.redirect(`/panel/categorias/${req.params.id}?err=` + encodeURIComponent('Ya existe una categoría con ese nombre.'));
    next(err);
  }
});

app.post('/panel/categorias/:id/eliminar', requireCliente, async (req, res, next) => {
  try {
    await prisma.categoria.deleteMany({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    res.redirect('/panel/categorias?ok=' + encodeURIComponent('Categoría eliminada.'));
  } catch (err) { next(err); }
});

// Estructura sugerida para una tienda de ropa y calzado. Existe porque toda
// tienda nueva arranca con el panel vacio y armar 7 rubros con sus tipos a
// mano es media hora de trabajo repetido en cada alta. No inventa productos:
// solo crea las carpetas, el negocio despues acomoda lo suyo.
const PLANTILLAS_CATEGORIAS = {
  ropa: {
    nombre: 'Tienda de ropa y calzado',
    rubros: [
      { nombre: 'Calzado', hijas: ['Zapatillas urbanas', 'Zapatillas deportivas', 'Botas y botines', 'Zapatos de vestir', 'Sandalias'] },
      { nombre: 'Prendas de arriba', hijas: ['Poleras', 'Camisas', 'Blusas', 'Tops'] },
      { nombre: 'Prendas de abajo', hijas: ['Jeans', 'Pantalones', 'Shorts', 'Faldas'] },
      { nombre: 'Abrigos', hijas: ['Casacas y abrigos', 'Chompas y chalecos'] },
      { nombre: 'Vestidos y enterizos', hijas: [] },
      { nombre: 'Ropa deportiva', hijas: [] },
      { nombre: 'Ropa de baño', hijas: [] },
      { nombre: 'Accesorios', hijas: ['Mochilas y bolsos', 'Gorras', 'Cinturones'] },
    ],
  },
};

app.post('/panel/categorias/plantilla', requireCliente, async (req, res, next) => {
  try {
    const plantilla = PLANTILLAS_CATEGORIAS[req.body.plantilla];
    if (!plantilla) return res.redirect('/panel/categorias?err=' + encodeURIComponent('Esa plantilla no existe.'));
    const empresaId = req.session.empresaId;

    // Nunca pisa lo que ya existe: si el negocio ya tiene una categoria con
    // ese nombre, se respeta tal cual esta (puede tener productos cargados).
    const existentes = new Set(
      (await prisma.categoria.findMany({ where: { empresaId }, select: { nombre: true } })).map((c) => c.nombre.toLowerCase()),
    );

    let creadas = 0;
    for (const [i, rubro] of plantilla.rubros.entries()) {
      let padre = await prisma.categoria.findFirst({ where: { empresaId, nombre: rubro.nombre } });
      if (!padre) {
        padre = await prisma.categoria.create({ data: { empresaId, nombre: rubro.nombre, orden: i + 1 } });
        creadas += 1;
      }
      for (const [j, hija] of rubro.hijas.entries()) {
        if (existentes.has(hija.toLowerCase())) continue;
        await prisma.categoria.create({ data: { empresaId, nombre: hija, padreId: padre.id, orden: j + 1 } });
        creadas += 1;
      }
    }

    const msg = creadas
      ? (existentes.size === 0
        ? `Listo, armamos ${creadas} categorías para tu tienda. Ahora puedes agregar tu primer producto.`
        : `Se agregaron ${creadas} categorías. Las que ya tenías quedaron intactas: movelas a la categoría que corresponda desde su página.`)
      : 'Ya tenías todas esas categorías: no se creó ninguna.';
    res.redirect('/panel/categorias?ok=' + encodeURIComponent(msg));
  } catch (err) { next(err); }
});

// Mover una categoria dentro de un rubro (o sacarla al primer nivel). Sin
// esto, una categoria creada antes de tener rubros se quedaba suelta para
// siempre.
app.post('/panel/categorias/:id/mover', requireCliente, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const categoria = await prisma.categoria.findFirst({ where: { id: Number(req.params.id), empresaId } });
    if (!categoria) return res.redirect('/panel/categorias');

    const destino = req.body.padreId ? Number(req.body.padreId) : null;
    if (destino) {
      const padre = await prisma.categoria.findFirst({ where: { id: destino, empresaId, padreId: null } });
      // Solo se cuelga de un rubro real, y nunca de si misma: eso dejaria la
      // categoria fuera del arbol y sus productos invisibles para el bot.
      if (!padre || padre.id === categoria.id) {
        return res.redirect(`/panel/categorias/${categoria.id}?err=` + encodeURIComponent('Esa categoría no es válida.'));
      }
      // Una categoria que tiene subcategorias no puede volverse subcategoria:
      // solo se manejan dos niveles.
      const tieneHijas = await prisma.categoria.count({ where: { padreId: categoria.id } });
      if (tieneHijas) {
        return res.redirect(`/panel/categorias/${categoria.id}?err=` + encodeURIComponent('Esta categoría tiene tipos propios: sacáselos antes de moverla.'));
      }
    }

    await prisma.categoria.update({ where: { id: categoria.id }, data: { padreId: destino } });
    res.redirect(`/panel/categorias/${categoria.id}?ok=` + encodeURIComponent(destino ? 'Categoría movida.' : 'Ahora es una categoría principal.'));
  } catch (err) { next(err); }
});

// Agregar una subcategoria SIEMPRE pasa por su rubro: no hay forma de crear
// un rubro nuevo sin querer desde aca (la ruta exige un padre que ya exista y
// que sea de la empresa).
app.post('/panel/categorias/:id/subcategorias', requireCliente, async (req, res, next) => {
  try {
    const padre = await prisma.categoria.findFirst({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId, padreId: null },
    });
    if (!padre) return res.redirect('/panel/categorias');

    const nombre = String(req.body.nombre || '').trim().slice(0, 120);
    if (!nombre) return res.redirect(`/panel/categorias/${padre.id}?err=` + encodeURIComponent('El nombre del tipo es obligatorio.'));

    const ultima = await prisma.categoria.findFirst({ where: { padreId: padre.id }, orderBy: { orden: 'desc' } });
    await prisma.categoria.create({
      data: { empresaId: req.session.empresaId, nombre, padreId: padre.id, orden: (ultima?.orden || 0) + 1 },
    });
    res.redirect(`/panel/categorias/${padre.id}?ok=` + encodeURIComponent('Subcategoría agregada.'));
  } catch (err) {
    if (err.code === 'P2002') return res.redirect(`/panel/categorias/${req.params.id}?err=` + encodeURIComponent('Ya existe una categoría con ese nombre.'));
    next(err);
  }
});

// Tres niveles reales, no un checkbox: OBLIGATORIO bloquea que el bot muestre
// productos hasta saberlo, RECOMENDADO lo pregunta si la charla da pie, y
// OPCIONAL solo filtra si el cliente lo menciona por su cuenta.
const NIVELES_ATRIBUTO = ['OBLIGATORIO', 'RECOMENDADO', 'OPCIONAL'];
function nivelAtributoDesdeForm(valor) {
  return NIVELES_ATRIBUTO.includes(valor) ? valor : 'OPCIONAL';
}

app.post('/panel/categorias/:id/atributos', requireCliente, async (req, res, next) => {
  try {
    const categoria = await prisma.categoria.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!categoria) return res.redirect('/panel/categorias');
    const nombre = String(req.body.nombre || '').trim().slice(0, 60);
    if (!nombre) return res.redirect(`/panel/categorias/${categoria.id}?err=` + encodeURIComponent('El nombre del atributo es obligatorio.'));
    await prisma.categoriaAtributo.create({
      data: {
        categoriaId: categoria.id,
        nombre,
        nivel: nivelAtributoDesdeForm(req.body.nivel),
        esDeVariante: req.body.esDeVariante === '1',
        orden: parseInt(req.body.orden, 10) || 0,
      },
    });
    res.redirect(`/panel/categorias/${categoria.id}?ok=` + encodeURIComponent('Atributo agregado.'));
  } catch (err) {
    if (err.code === 'P2002') return res.redirect(`/panel/categorias/${req.params.id}?err=` + encodeURIComponent('Esa categoría ya tiene un atributo con ese nombre.'));
    next(err);
  }
});

app.post('/panel/categorias/:id/atributos/:atributoId', requireCliente, async (req, res, next) => {
  try {
    const categoria = await prisma.categoria.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!categoria) return res.redirect('/panel/categorias');
    await prisma.categoriaAtributo.updateMany({
      where: { id: Number(req.params.atributoId), categoriaId: categoria.id },
      data: {
        nombre: String(req.body.nombre || '').trim().slice(0, 60),
        nivel: nivelAtributoDesdeForm(req.body.nivel),
        esDeVariante: req.body.esDeVariante === '1',
        orden: parseInt(req.body.orden, 10) || 0,
      },
    });
    res.redirect(`/panel/categorias/${categoria.id}?ok=` + encodeURIComponent('Atributo actualizado.'));
  } catch (err) { next(err); }
});

app.post('/panel/categorias/:id/atributos/:atributoId/eliminar', requireCliente, async (req, res, next) => {
  try {
    const categoria = await prisma.categoria.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!categoria) return res.redirect('/panel/categorias');
    await prisma.categoriaAtributo.deleteMany({ where: { id: Number(req.params.atributoId), categoriaId: categoria.id } });
    res.redirect(`/panel/categorias/${categoria.id}?ok=` + encodeURIComponent('Atributo eliminado.'));
  } catch (err) { next(err); }
});

// -------- Catalogo de productos del cliente (CRUD) --------
async function planDeEmpresa(empresaId) {
  // Se rige por la copia del plan del cliente (o el estado base si no tiene plan).
  const v = await planesCliente.valoresDe(empresaId);
  return {
    codigo: v.planCodigo, nombre: v.planNombre, modulos: v.modulos, ilimitado: v.ilimitado,
    maxProductos: planesCliente.topeNumerico(v.limites.maxProductos),
    maxUsuarios: planesCliente.topeNumerico(v.limites.maxUsuarios),
  };
}

app.get('/panel/productos', requireCliente, async (req, res, next) => {
  try {
    const [productosDb, plan] = await Promise.all([
      prisma.producto.findMany({
        where: { empresaId: req.session.empresaId },
        orderBy: { createdAt: 'desc' },
        include: { variantes: { where: { activa: true }, select: { stock: true } }, categoria: { include: { padre: true } } },
      }),
      planDeEmpresa(req.session.empresaId),
    ]);
    // Si el producto tiene variantes, el stock real es la suma de sus
    // variantes (el stock del producto en si queda en 0 a proposito). Se
    // calcula aca para que la lista no muestre "0" enganosamente.
    // Un producto puede estar cargado y aun asi ser invisible para el agente.
    // Antes eso solo se descubria hablando con el bot y viendo que no lo
    // ofrecia; ahora la lista dice el motivo exacto.
    const subcategoriasPorRubro = await prisma.categoria.groupBy({
      by: ['padreId'], where: { empresaId: req.session.empresaId, padreId: { not: null } }, _count: true,
    });
    const rubrosDivididos = new Set(subcategoriasPorRubro.map((r) => r.padreId));

    const productos = productosDb.map((p) => {
      const stockMostrado = p.variantes.length ? p.variantes.reduce((suma, v) => suma + v.stock, 0) : p.stock;
      let motivoOculto = null;
      if (!p.activo) motivoOculto = 'Está desactivado.';
      else if (stockMostrado <= 0) motivoOculto = 'No tiene stock: el agente nunca ofrece algo agotado.';
      else if (!p.categoriaId) motivoOculto = 'No tiene categoría, así que el agente no sabe cuándo ofrecerlo.';
      else if (rubrosDivididos.has(p.categoriaId)) {
        motivoOculto = `"${p.categoria.nombre}" está dividida en tipos, y el cliente siempre elige uno. Mové el producto al tipo que corresponda.`;
      }
      return { ...p, stockMostrado, tieneVariantes: p.variantes.length > 0, motivoOculto };
    });
    res.render('cliente/productos', {
      title: 'Mis productos - Proshop', tituloPagina: 'Mis productos', activo: 'productos',
      productos, maxProductos: plan ? plan.maxProductos : 10, mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// Categorias reales de la tienda (con sus atributos), para el <select> del
// formulario de productos y para saber que atributos son obligatorios.
// Devuelve el arbol: rubros de primer nivel con sus subcategorias adentro. El
// formulario de producto lo usa para que se elija la HOJA (un producto cuelga
// de la subcategoria cuando el rubro esta dividido).
async function categoriasExistentes(empresaId) {
  return prisma.categoria.findMany({
    where: { empresaId, padreId: null },
    orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
    include: {
      atributos: { orderBy: { orden: 'asc' } },
      hijas: {
        orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
        include: { atributos: { orderBy: { orden: 'asc' } } },
      },
    },
  });
}

// Atributos de nivel producto (esDeVariante: false) que la categoria elegida
// marca como obligatorios y no vinieron cargados en el formulario. Devuelve
// los nombres que faltan (vacio = todo bien). Los de nivel variante NO se
// validan aca (son guia, no bloqueo - ver plan de categorias).
async function atributosObligatoriosFaltantes(categoriaId, atributosProducto) {
  if (!categoriaId) return [];
  const obligatorios = await prisma.categoriaAtributo.findMany({
    where: { categoriaId: Number(categoriaId), nivel: 'OBLIGATORIO', esDeVariante: false },
  });
  // Comparacion case-insensitive: bug real con datos reales, un producto
  // quedo con "talla" en vez de "Talla" (distinto de lo configurado en la
  // categoria) y la comparacion exacta lo dejo pasar como si estuviera
  // completo. Las claves reales del formulario no cambian (se guardan tal
  // cual las tipeo el usuario) - solo la comparacion ignora mayusculas.
  const clavesCargadas = new Set(Object.keys(atributosProducto || {}).map((k) => k.toLowerCase()));
  return obligatorios.filter((a) => !clavesCargadas.has(a.nombre.toLowerCase())).map((a) => a.nombre);
}

app.get('/panel/productos/nuevo', requireCliente, async (req, res, next) => {
  try {
    res.render('cliente/producto-form', {
      title: 'Agregar producto - Proshop', tituloPagina: 'Agregar producto', activo: 'productos',
      producto: null, error: null, categoriasExistentes: await categoriasExistentes(req.session.empresaId),
    });
  } catch (err) { next(err); }
});

// Arma el objeto {clave: valor} a partir de las filas dinamicas del
// formulario (atributoClave[] / atributoValor[], una fila por atributo:
// Marca, Voltaje, Material, lo que cargue cada negocio segun su rubro).
function atributosDesdeForm(body) {
  const claves = [].concat(body.atributoClave || []);
  const valores = [].concat(body.atributoValor || []);
  const atributos = {};
  claves.forEach((clave, i) => {
    const k = String(clave || '').trim().slice(0, 60);
    const v = String(valores[i] ?? '').trim().slice(0, 120);
    if (k && v) atributos[k] = v;
  });
  return atributos;
}

// La talla y el color son SIEMPRE variantes (cada combinacion con su stock y
// con su talla/color en el pedido). Como "datos extra" del producto no tienen
// donde guardar que eligio el cliente: asi salio el pedido #26, "2x ... " sin
// talla. Se rechaza con un mensaje que dice donde cargarlos.
function errorPorOpcionesSueltas(atributos) {
  const claves = Object.keys(atributos || {}).filter(esClaveDeOpcion);
  if (!claves.length) return null;
  return `"${claves.join('" y "')}" no va en "Datos extra". La talla y el color se cargan como opciones del producto (arriba, en "¿Viene en varias opciones?"), así cada una tiene su stock y sale en el pedido.`;
}

// Convierte los campos de texto libre del formulario (categoria,
// caracteristicas por coma, atributos por filas) a los tipos que espera Prisma.
function datosCatalogoDesdeForm(body) {
  const caracteristicas = (body.caracteristicas || '').split(',').map((c) => c.trim()).filter(Boolean);
  return {
    categoriaId: body.categoriaId ? Number(body.categoriaId) : null,
    sku: body.sku ? String(body.sku).trim().slice(0, 60) : null,
    costo: body.costo !== undefined && String(body.costo).trim() !== '' && Number(body.costo) >= 0 ? Number(body.costo) : null,
    codigoBarras: codigosBarras.normalizar(body.codigoBarras),
    caracteristicas,
    atributos: atributosDesdeForm(body),
  };
}

// El formulario guiado deja escribir una categoria nueva sin salir de la
// pantalla ("categoriaNueva"). Si ya existe un rubro con ese nombre (sin
// importar mayusculas) se usa ese, para no duplicar el menu del bot.
async function resolverCategoriaId(empresaId, body) {
  if (body.categoriaId) return Number(body.categoriaId);
  const nombre = String(body.categoriaNueva || '').trim().slice(0, 120);
  if (!nombre) return null;
  const rubros = await prisma.categoria.findMany({ where: { empresaId, padreId: null }, select: { id: true, nombre: true } });
  const existente = rubros.find((c) => c.nombre.trim().toLowerCase() === nombre.toLowerCase());
  if (existente) return existente.id;
  const creada = await prisma.categoria.create({ data: { empresaId, nombre } });
  return creada.id;
}

function urlPublicaDeArchivo(req, filename) {
  return `${req.protocol}://${req.get('host')}/uploads/${filename}`;
}

// Si algun valor de atributo trae una lista separada por comas (ej: Talla =
// "38, 39, 40"), expande en una combinacion de atributos por cada valor de
// esa lista, repitiendo el resto de atributos igual en todas - asi se puede
// cargar un rango de tallas de un mismo color en un solo paso, todas
// compartiendo las mismas fotos. Si ningun atributo trae coma, devuelve una
// sola combinacion (comportamiento de siempre).
function expandirAtributosPorListas(atributos) {
  let combinaciones = [{}];
  for (const [clave, valor] of Object.entries(atributos)) {
    const valores = valor.includes(',') ? valor.split(',').map((v) => v.trim()).filter(Boolean) : [valor];
    const nuevas = [];
    for (const combo of combinaciones) {
      for (const v of valores) nuevas.push({ ...combo, [clave]: v });
    }
    combinaciones = nuevas;
  }
  return combinaciones;
}

app.post('/panel/productos', requireCliente, upload.array('fotos', 8), async (req, res, next) => {
  const { nombre, descripcion, precio, stock, activo } = req.body || {};
  try {
    if (!(await puedeEditarCatalogo(req.session.empresaId))) {
      return res.redirect('/panel/productos?ok=' + encodeURIComponent('Tu suscripción no está al día: regularizá el pago para poder agregar productos nuevos.'));
    }
    const plan = await planDeEmpresa(req.session.empresaId);
    const total = await prisma.producto.count({ where: { empresaId: req.session.empresaId } });
    if (plan && total >= plan.maxProductos) {
      return res.redirect('/panel/productos?ok=' + encodeURIComponent('Alcanzaste el límite de productos de tu plan.'));
    }
    if (!nombre || precio === undefined || precio === '') {
      return res.status(400).render('cliente/producto-form', {
        title: 'Agregar producto - Proshop', tituloPagina: 'Agregar producto', activo: 'productos',
        producto: null, borrador: req.body, error: 'El nombre y el precio son obligatorios.',
        categoriasExistentes: await categoriasExistentes(req.session.empresaId),
      });
    }
    const variantesForm = parsearVariantesJson((req.body || {}).variantesJson);
    if (!variantesForm.ok) {
      return res.status(400).render('cliente/producto-form', {
        title: 'Agregar producto - Proshop', tituloPagina: 'Agregar producto', activo: 'productos',
        producto: null, borrador: req.body, error: variantesForm.error,
        categoriasExistentes: await categoriasExistentes(req.session.empresaId),
      });
    }
    const datosCatalogo = datosCatalogoDesdeForm(req.body || {});
    const errorBarras = await codigosBarras.duplicado(req.session.empresaId, datosCatalogo.codigoBarras);
    const errorOpciones = errorPorOpcionesSueltas(datosCatalogo.atributos) || errorBarras;
    if (errorOpciones) {
      return res.status(400).render('cliente/producto-form', {
        title: 'Agregar producto - Proshop', tituloPagina: 'Agregar producto', activo: 'productos',
        producto: null, borrador: req.body, error: errorOpciones,
        categoriasExistentes: await categoriasExistentes(req.session.empresaId),
      });
    }
    const faltantes = await atributosObligatoriosFaltantes(datosCatalogo.categoriaId || null, datosCatalogo.atributos);
    if (faltantes.length) {
      return res.status(400).render('cliente/producto-form', {
        title: 'Agregar producto - Proshop', tituloPagina: 'Agregar producto', activo: 'productos',
        producto: null, borrador: req.body, error: `Esta categoría requiere estos atributos: ${faltantes.join(', ')}.`,
        categoriasExistentes: await categoriasExistentes(req.session.empresaId),
      });
    }
    // La categoria nueva se crea recien ahora que el resto ya valido: un error
    // de arriba no deja rubros huerfanos.
    datosCatalogo.categoriaId = await resolverCategoriaId(req.session.empresaId, req.body || {});
    const nombresArchivos = await convertirFotosAJpg(req.files);
    const fotos = nombresArchivos.map((n) => urlPublicaDeArchivo(req, n));
    const tieneVariantes = variantesForm.variantes.length > 0;
    const nuevoProducto = await prisma.producto.create({
      data: {
        empresaId: req.session.empresaId,
        nombre: String(nombre).trim().slice(0, 120),
        descripcion: descripcion ? String(descripcion).trim().slice(0, 200) : null,
        precio: Number(precio) || 0,
        // Con variantes el stock vive en cada una (el del producto queda en 0
        // a proposito, ver Producto.stock en el catalogo).
        stock: tieneVariantes ? 0 : (parseInt(stock, 10) || 0),
        activo: activo === '1',
        fotos,
        ...datosCatalogo,
        ...(tieneVariantes ? {
          variantes: { create: variantesForm.variantes.map((v) => ({ atributos: v.atributos, stock: v.stock, precio: v.precio })) },
        } : {}),
      },
    });
    await prisma.$transaction((tx) => stockSrv.registrarInicialDeProducto(tx, { empresaId: req.session.empresaId, productoId: nuevoProducto.id, usuarioId: req.session.clienteId }));
    // No se espera (no bloquea el guardado ni tarda la respuesta): si falla
    // (sin API key, red caida), el producto queda igual guardado, solo sin
    // busqueda semantica hasta el proximo backfill.
    guardarEmbeddingDeProducto(nuevoProducto.id, textoParaEmbedding(nuevoProducto)).catch(() => {});
    res.redirect('/panel/productos?ok=' + encodeURIComponent('Producto agregado.'));
  } catch (err) { next(err); }
});

// ---- Importar catalogo desde Excel ----
// Primera subida de un archivo que NO es una foto: multer aparte, en
// memoria (el .xlsx se procesa y se descarta, nunca se guarda en disco).
const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const esXlsx = /\.xlsx$/i.test(file.originalname)
      || file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    cb(esXlsx ? null : new Error('El archivo tiene que ser un Excel (.xlsx).'), esXlsx);
  },
});

app.get('/panel/productos/importar/plantilla', requireCliente, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const categorias = await prisma.categoria.findMany({
      where: { empresaId: req.session.empresaId },
      select: { nombre: true },
      orderBy: { nombre: 'asc' },
    });
    const buffer = await generarPlantillaExcel(empresa, categorias);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla-catalogo.xlsx"');
    res.send(buffer);
  } catch (err) { next(err); }
});

app.post('/panel/productos/importar', requireCliente, (req, res, next) => {
  uploadExcel.single('archivo')(req, res, (err) => {
    if (err) return res.redirect('/panel/productos?ok=' + encodeURIComponent(err.message || 'No se pudo leer el archivo.'));
    next();
  });
}, async (req, res, next) => {
  try {
    if (!req.file) return res.redirect('/panel/productos?ok=' + encodeURIComponent('Sube un archivo .xlsx.'));

    const { productos, variantes, erroresDeFormato } = await parsearFilasExcel(req.file.buffer);
    const plan = await planDeEmpresa(req.session.empresaId);
    const reporte = await importarCatalogo(prisma, req.session.empresaId, { productos, variantes }, {
      maxProductos: plan ? plan.maxProductos : 10,
      descargarFoto: (url) => descargarYConvertirFotoDesdeUrl(req, url),
      onProductoGuardado: (producto) => {
        guardarEmbeddingDeProducto(producto.id, textoParaEmbedding(producto)).catch(() => {});
      },
    });
    reporte.erroresDeFormato = erroresDeFormato;

    res.render('cliente/productos-importar-resultado', {
      title: 'Importar catálogo - Proshop', tituloPagina: 'Mis productos', activo: 'productos',
      reporte,
    });
  } catch (err) { next(err); }
});

app.get('/panel/productos/:id/editar', requireCliente, async (req, res, next) => {
  try {
    const producto = await prisma.producto.findFirst({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      include: { variantes: { orderBy: { id: 'asc' } } },
    });
    if (!producto) return res.redirect('/panel/productos');
    res.render('cliente/producto-form', {
      title: 'Editar producto - Proshop', tituloPagina: 'Editar producto', activo: 'productos',
      producto, error: null, mensaje: req.query.ok || null, errorVariante: req.query.err || null,
      categoriasExistentes: await categoriasExistentes(req.session.empresaId),
    });
  } catch (err) { next(err); }
});

app.post('/panel/productos/:id/variantes', requireCliente, upload.array('fotos', 8), async (req, res, next) => {
  try {
    const producto = await prisma.producto.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!producto) return res.redirect('/panel/productos');

    // Formulario guiado: llega la tabla de combinaciones ya armada (cada una con
    // su stock y precio). Las que el producto ya tiene se saltean, para que
    // volver a generar "Talla x Color" no duplique nada.
    if ((req.body || {}).variantesJson !== undefined) {
      const form = parsearVariantesJson(req.body.variantesJson);
      if (!form.ok) return res.redirect(`/panel/productos/${producto.id}/editar?err=` + encodeURIComponent(form.error));
      const existentes = await prisma.variante.findMany({ where: { productoId: producto.id }, select: { atributos: true } });
      const nuevas = sinLasExistentes(form.variantes, existentes);
      if (!nuevas.length) {
        const msg = form.variantes.length ? 'Esas combinaciones ya estaban cargadas.' : 'Agrega al menos una combinación (ej: Talla 42).';
        return res.redirect(`/panel/productos/${producto.id}/editar?err=` + encodeURIComponent(msg));
      }
      await prisma.variante.createMany({
        data: nuevas.map((v) => ({ productoId: producto.id, atributos: v.atributos, stock: v.stock, precio: v.precio, fotos: [] })),
      });
      await prisma.$transaction((tx) => stockSrv.registrarInicialDeProducto(tx, { empresaId: req.session.empresaId, productoId: producto.id, usuarioId: req.session.clienteId }));
      // El stock del producto pasa a vivir en las variantes (queda en 0).
      // Si la talla/color estaban guardados como datos sueltos del producto
      // (producto viejo), ya quedaron convertidos en variantes: se sacan de
      // los datos para no tenerlos duplicados.
      const atributosLimpios = {};
      for (const [k, v] of Object.entries(producto.atributos || {})) if (!esClaveDeOpcion(k)) atributosLimpios[k] = v;
      await prisma.producto.update({ where: { id: producto.id }, data: { stock: 0, atributos: atributosLimpios } });
      guardarEmbeddingDeProducto(producto.id, textoParaEmbedding({ ...producto, atributos: atributosLimpios })).catch(() => {});
      const msg = nuevas.length === 1 ? 'Variante agregada.' : `${nuevas.length} variantes agregadas.`;
      return res.redirect(`/panel/productos/${producto.id}/editar?ok=` + encodeURIComponent(msg));
    }

    const atributos = atributosDesdeForm(req.body || {});
    if (Object.keys(atributos).length === 0) {
      return res.redirect(`/panel/productos/${producto.id}/editar?err=` + encodeURIComponent('Carga al menos un atributo de la variante, ej: Talla = 42.'));
    }
    const nombresArchivos = await convertirFotosAJpg(req.files);
    const fotos = nombresArchivos.map((n) => urlPublicaDeArchivo(req, n));
    const precio = req.body.precio ? Number(req.body.precio) : null;
    const stock = parseInt(req.body.stock, 10) || 0;

    // Si algun atributo vino con una lista separada por comas (ej: Talla =
    // "38, 39, 40"), se crea una variante por cada valor, todas con el mismo
    // precio/stock/fotos (rango de tallas de un mismo color, ver plan).
    const combinaciones = expandirAtributosPorListas(atributos);
    await prisma.variante.createMany({
      data: combinaciones.map((atrib) => ({ productoId: producto.id, atributos: atrib, precio, stock, fotos })),
    });
    await prisma.$transaction((tx) => stockSrv.registrarInicialDeProducto(tx, { empresaId: req.session.empresaId, productoId: producto.id, usuarioId: req.session.clienteId }));

    const mensaje = combinaciones.length > 1 ? `${combinaciones.length} variantes agregadas.` : 'Variante agregada.';
    res.redirect(`/panel/productos/${producto.id}/editar?ok=` + encodeURIComponent(mensaje));
  } catch (err) { next(err); }
});

app.post('/panel/productos/:id/variantes/:varianteId', requireCliente, upload.array('fotos', 8), async (req, res, next) => {
  try {
    const producto = await prisma.producto.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!producto) return res.redirect('/panel/productos');

    const varianteActual = await prisma.variante.findFirst({ where: { id: Number(req.params.varianteId), productoId: producto.id } });
    if (!varianteActual) return res.redirect(`/panel/productos/${producto.id}/editar`);

    const nombresArchivos = await convertirFotosAJpg(req.files);
    const fotosNuevas = nombresArchivos.map((n) => urlPublicaDeArchivo(req, n));
    const fotosExistentes = req.body.quitarFotos === '1' ? [] : varianteActual.fotos;
    const fotos = [...fotosExistentes, ...fotosNuevas];

    const codigoVariante = codigosBarras.normalizar(req.body.codigoBarras);
    const errorCodigo = await codigosBarras.duplicado(req.session.empresaId, codigoVariante, { excluirVarianteId: varianteActual.id });
    if (errorCodigo) return res.redirect(`/panel/productos/${producto.id}/editar?err=` + encodeURIComponent(errorCodigo));
    await prisma.variante.updateMany({
      where: { id: Number(req.params.varianteId), productoId: producto.id },
      data: {
        atributos: atributosDesdeForm(req.body || {}),
        precio: req.body.precio ? Number(req.body.precio) : null,
        codigoBarras: codigoVariante,
        fotos,
      },
    });
    await prisma.$transaction((tx) => stockSrv.fijar(tx, { empresaId: req.session.empresaId, productoId: producto.id, varianteId: varianteActual.id, stock: Math.max(0, parseInt(req.body.stock, 10) || 0), tipo: 'AJUSTE', usuarioId: req.session.clienteId, nota: 'Editar variante' }));
    res.redirect(`/panel/productos/${producto.id}/editar?ok=` + encodeURIComponent('Variante actualizada.'));
  } catch (err) { next(err); }
});

// Copia las fotos de una variante a todas las demas del mismo producto que
// compartan el mismo atributo Color - asi no hay que subir la misma foto de
// nuevo para cada talla si la variante no se creo con el flujo de "rango de
// tallas" de arriba (ej: variantes viejas, cargadas una por una).
app.post('/panel/productos/:id/variantes/:varianteId/copiar-fotos', requireCliente, async (req, res, next) => {
  try {
    const producto = await prisma.producto.findFirst({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      include: { variantes: true },
    });
    if (!producto) return res.redirect('/panel/productos');

    const origen = producto.variantes.find((v) => v.id === Number(req.params.varianteId));
    const color = origen?.atributos?.Color;
    if (!origen || !color || !origen.fotos.length) {
      return res.redirect(`/panel/productos/${producto.id}/editar?err=` + encodeURIComponent('Esa variante necesita tener Color y fotos cargadas para poder copiarlas.'));
    }
    const colorNormalizado = String(color).trim().toLowerCase();
    const hermanas = producto.variantes.filter(
      (v) => v.id !== origen.id && String(v.atributos?.Color || '').trim().toLowerCase() === colorNormalizado
    );

    await prisma.$transaction(hermanas.map((v) => prisma.variante.update({ where: { id: v.id }, data: { fotos: origen.fotos } })));

    const mensaje = hermanas.length ? `Fotos copiadas a ${hermanas.length} variante(s) del color "${color}".` : `No hay otras variantes con color "${color}".`;
    res.redirect(`/panel/productos/${producto.id}/editar?ok=` + encodeURIComponent(mensaje));
  } catch (err) { next(err); }
});

app.post('/panel/productos/:id/variantes/:varianteId/eliminar', requireCliente, async (req, res, next) => {
  try {
    const producto = await prisma.producto.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!producto) return res.redirect('/panel/productos');
    await prisma.variante.deleteMany({ where: { id: Number(req.params.varianteId), productoId: producto.id } });
    res.redirect(`/panel/productos/${producto.id}/editar?ok=` + encodeURIComponent('Variante eliminada.'));
  } catch (err) { next(err); }
});

app.post('/panel/productos/:id', requireCliente, upload.array('fotos', 8), async (req, res, next) => {
  const { nombre, descripcion, precio, stock, activo } = req.body || {};
  try {
    const producto = await prisma.producto.findFirst({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      include: { variantes: { orderBy: { id: 'asc' } } },
    });
    if (!producto) return res.redirect('/panel/productos');

    const datosCatalogo = datosCatalogoDesdeForm(req.body || {});
    const errorBarras = await codigosBarras.duplicado(req.session.empresaId, datosCatalogo.codigoBarras, { excluirProductoId: producto.id });
    const errorOpciones = errorPorOpcionesSueltas(datosCatalogo.atributos) || errorBarras;
    if (errorOpciones) {
      return res.status(400).render('cliente/producto-form', {
        title: 'Editar producto - Proshop', tituloPagina: 'Editar producto', activo: 'productos',
        producto: { ...producto, ...req.body }, error: errorOpciones,
        categoriasExistentes: await categoriasExistentes(req.session.empresaId),
      });
    }
    // Productos viejos que guardaron Talla/Color como datos sueltos: el
    // formulario ya no los muestra ahi (se convierten en opciones), pero hasta
    // que se conviertan NO se pierden al guardar otros cambios.
    const opcionesSueltasViejas = {};
    for (const [k, v] of Object.entries(producto.atributos || {})) if (esClaveDeOpcion(k)) opcionesSueltasViejas[k] = v;
    datosCatalogo.atributos = { ...datosCatalogo.atributos, ...opcionesSueltasViejas };
    const faltantes = await atributosObligatoriosFaltantes(datosCatalogo.categoriaId, datosCatalogo.atributos);
    if (faltantes.length) {
      return res.status(400).render('cliente/producto-form', {
        title: 'Editar producto - Proshop', tituloPagina: 'Editar producto', activo: 'productos',
        producto: { ...producto, ...req.body }, error: `Esta categoría requiere estos atributos: ${faltantes.join(', ')}.`,
        categoriasExistentes: await categoriasExistentes(req.session.empresaId),
      });
    }
    datosCatalogo.categoriaId = await resolverCategoriaId(req.session.empresaId, req.body || {});

    const nombresArchivos = await convertirFotosAJpg(req.files);
    const fotosNuevas = nombresArchivos.map((n) => urlPublicaDeArchivo(req, n));
    const fotosExistentes = req.body.quitarFotos === '1'
      ? []
      : (req.body.fotosExistentes ? JSON.parse(req.body.fotosExistentes) : producto.fotos);
    const fotos = [...fotosExistentes, ...fotosNuevas];

    // updateMany con empresaId evita editar productos de otra empresa
    const datosActualizados = {
      nombre: String(nombre).trim().slice(0, 120),
      descripcion: descripcion ? String(descripcion).trim().slice(0, 200) : null,
      precio: Number(precio) || 0,
      activo: activo === '1',
      fotos,
      ...datosCatalogo,
    };
    await prisma.producto.updateMany({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
      data: datosActualizados,
    });
    // El stock se cambia por el servicio (queda en el historial). Con variantes, el stock vive en cada una.
    if (!(await prisma.variante.count({ where: { productoId: Number(req.params.id) } }))) {
      await prisma.$transaction((tx) => stockSrv.fijar(tx, { empresaId: req.session.empresaId, productoId: Number(req.params.id), stock: Math.max(0, parseInt(stock, 10) || 0), tipo: 'AJUSTE', usuarioId: req.session.clienteId, nota: 'Editar producto' }));
    }
    // Se re-genera porque nombre/descripcion/atributos pudieron cambiar; no
    // se espera, mismo motivo que al crear.
    guardarEmbeddingDeProducto(Number(req.params.id), textoParaEmbedding({ ...producto, ...datosActualizados })).catch(() => {});
    res.redirect('/panel/productos?ok=' + encodeURIComponent('Producto actualizado.'));
  } catch (err) { next(err); }
});

app.post('/panel/productos/:id/eliminar', requireCliente, async (req, res, next) => {
  try {
    const existente = await prisma.producto.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId }, select: { id: true, nombre: true } });
    await prisma.producto.deleteMany({
      where: { id: Number(req.params.id), empresaId: req.session.empresaId },
    });
    if (existente) await auditoriaSrv.registrarSinRiesgo({ empresaId: req.session.empresaId, actor: { id: req.session.clienteId }, accion: 'PRODUCTO_ELIMINADO', entidad: 'Producto', entidadId: existente.id, detalle: { producto: existente.nombre } });
    res.redirect('/panel/productos?ok=' + encodeURIComponent('Producto eliminado.'));
  } catch (err) { next(err); }
});

// -------- Configuracion del agente (nombre, numero de WhatsApp, tono...) --------
// Devuelve el agente de la empresa, creandolo si no existe.
async function obtenerAgente(empresaId) {
  let agente = await prisma.agente.findFirst({
    where: { empresaId },
    include: { config: true },
  });
  if (!agente) {
    agente = await prisma.agente.create({
      data: {
        empresaId,
        nombre: 'Mi agente',
        config: { create: {} },
      },
      include: { config: true },
    });
  } else if (!agente.config) {
    await prisma.agenteConfig.create({ data: { agenteId: agente.id } });
    agente = await prisma.agente.findUnique({ where: { id: agente.id }, include: { config: true } });
  }
  return agente;
}

// Configuracion y Agente IA: OWNER y ADMIN operan el negocio de verdad, STAFF no las toca.
app.get('/panel/configuracion', requireCliente, requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const agente = await obtenerAgente(req.session.empresaId);
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    res.render('cliente/configuracion', {
      title: 'Configuración del agente - Proshop', tituloPagina: 'Configuración', activo: 'configuracion',
      agente, config: agente.config || {}, empresa, monedas: MONEDAS_CATALOGO,
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// Monedas en las que un negocio puede tener cargado su catalogo. El bot
// escribe los precios con la que este elegida aca y nunca convierte a otra.
const MONEDAS_CATALOGO = Object.keys(require('./lib/services/paises').MONEDAS);

app.post('/panel/configuracion', requireCliente, requireRol('OWNER', 'ADMIN'), upload.fields([{ name: 'qr', maxCount: 1 }, { name: 'logo', maxCount: 1 }]), async (req, res, next) => {
  const { nombre, numeroWhatsapp, mensajeBienvenida, tono, estado, instrucciones, derivarAHumano, aceptaEfectivo, aceptaTarjeta, aceptaQr, flujoDeterminista, mensajesPrefabricados, quitarQr, moneda, direccionTienda, tiendaLat, tiendaLng, preguntasIniciales, colorPrimario, colorSecundario, quitarLogo, plantillaCatalogo, temaProducto } = req.body || {};
  try {
    const agente = await obtenerAgente(req.session.empresaId);

    // "Mi negocio": que hace el negocio, rubro, zona horaria, vocabulario y reglas de agenda.
    const empresaActual = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const negocio = req.body.modeloNegocio !== undefined ? parsearNegocio(req.body, empresaActual) : null;
    if (negocio && negocio.errores.length) {
      return res.status(400).render('cliente/configuracion', {
        title: 'Configuración del agente - Proshop', tituloPagina: 'Configuración', activo: 'configuracion',
        agente, config: agente.config || {}, empresa: empresaActual, monedas: MONEDAS_CATALOGO,
        error: negocio.errores.join(' '), mensaje: null,
      });
    }
    // El numero: solo digitos (quita +, espacios, guiones)
    const numero = numeroWhatsapp ? String(numeroWhatsapp).replace(/\D/g, '').slice(0, 20) : null;
    if (numero && numero.length < 8) {
      return res.status(400).render('cliente/configuracion', {
        title: 'Configuración del agente - Proshop', tituloPagina: 'Configuración', activo: 'configuracion',
        agente, config: agente.config || {},
        empresa: await prisma.empresa.findUnique({ where: { id: req.session.empresaId } }),
        monedas: MONEDAS_CATALOGO,
        error: 'El número de WhatsApp parece incompleto. Usa el formato internacional (ej: 59171234567).',
        mensaje: null,
      });
    }

    await prisma.agente.update({
      where: { id: agente.id },
      data: {
        nombre: nombre ? String(nombre).trim().slice(0, 60) : agente.nombre,
        numeroWhatsapp: numero,
        estado: ['ACTIVO', 'PAUSADO', 'BORRADOR'].includes(estado) ? estado : agente.estado,
      },
    });
    // La prueba gratis empieza cuando el asistente se activa.
    if (estado === 'ACTIVO') await require('./lib/services/onboarding').alActivar(req.session.empresaId);

    const archivosQr = (req.files && req.files.qr) || [];
    const archivosLogo = (req.files && req.files.logo) || [];
    const nombresArchivoQr = await convertirFotosAJpg(archivosQr);
    const nombresArchivoLogo = await convertirFotosAJpg(archivosLogo);
    const qrCobroUrl = nombresArchivoQr.length
      ? urlPublicaDeArchivo(req, nombresArchivoQr[0])
      : (quitarQr === '1' ? null : agente.config?.qrCobroUrl);
    const logoUrl = nombresArchivoLogo.length
      ? urlPublicaDeArchivo(req, nombresArchivoLogo[0])
      : (quitarLogo === '1' ? null : agente.config?.logoUrl);

    // Colores del catalogo web: solo se guarda si viene un hex valido, para
    // no dejar la variable CSS del catalogo con basura si alguien manda
    // cualquier cosa en el input.
    const hexValido = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());

    await prisma.agenteConfig.update({
      where: { agenteId: agente.id },
      data: {
        mensajeBienvenida: mensajeBienvenida ? String(mensajeBienvenida).trim().slice(0, 200) : undefined,
        tono: tono ? String(tono).slice(0, 60) : undefined,
        instrucciones: instrucciones ? String(instrucciones).trim().slice(0, 200) : null,
        derivarAHumano: derivarAHumano === '1',
        ...(req.body.emojisCampo ? { permitirEmojis: req.body.permitirEmojis === '1' } : {}),
        aceptaEfectivo: aceptaEfectivo === '1',
        aceptaTarjeta: false, // Tarjeta fuera de los métodos de pago por ahora (solo efectivo y QR).
        aceptaQr: aceptaQr === '1',
        flujoDeterminista: flujoDeterminista === '1',
        // La IA solo elige mensajes del catalogo (M1); exige el flujo con botones.
        mensajesPrefabricados: flujoDeterminista === '1' && mensajesPrefabricados === '1',
        // Como habla el agente (vos / tu): ver lib/services/mensajes.js
        ...(negocio && negocio.registro ? { registro: negocio.registro } : {}),
        qrCobroUrl,
        logoUrl,
        colorPrimario: hexValido(colorPrimario) ? colorPrimario.trim() : (agente.config?.colorPrimario || null),
        colorSecundario: hexValido(colorSecundario) ? colorSecundario.trim() : (agente.config?.colorSecundario || null),
        plantillaCatalogo: PLANTILLAS_CATALOGO.includes(plantillaCatalogo) ? plantillaCatalogo : (agente.config?.plantillaCatalogo || 'clasica'),
        temaProducto: TEMAS_PRODUCTO.includes(temaProducto) ? temaProducto : (agente.config?.temaProducto || 'oscuro'),
        // Ubicacion real del local: si esta vacia, el bot directamente no
        // ofrece retiro en tienda (nunca inventa una direccion).
        // Lo que el bot pregunta antes de mostrar nada. Se guarda como lista
        // de nombres de atributo, en el orden en que se van a preguntar.
        preguntasIniciales: String(preguntasIniciales || '')
          .split(',').map((t) => t.trim()).filter(Boolean).slice(0, 5),
        // Preguntas frecuentes, horario y notas: lo que el bot contesta SIN IA (lib/services/faq.js).
        faq: faqDesdeFormulario(req.body),
        horarioAtencion: horarioDesdeFormulario(req.body) || Prisma.JsonNull,
        conocimiento: req.body.conocimiento ? String(req.body.conocimiento).trim().slice(0, 1500) : null,
        direccionTienda: direccionTienda ? String(direccionTienda).trim().slice(0, 200) : null,
        tiendaLat: tiendaLat ? Number(tiendaLat) : null,
        tiendaLng: tiendaLng ? Number(tiendaLng) : null,
      },
    });

    if (negocio) await prisma.empresa.update({ where: { id: req.session.empresaId }, data: negocio.empresa });

    // La moneda del catalogo vive en la empresa: es la que el bot usa para
    // escribir CUALQUIER precio (nunca la elige el modelo).
    if (MONEDAS_CATALOGO.includes(moneda)) {
      await prisma.empresa.update({ where: { id: req.session.empresaId }, data: { moneda } });
    }

    res.redirect('/panel/configuracion?ok=' + encodeURIComponent('Configuración guardada.'));
  } catch (err) { next(err); }
});

// Carga los datos de ejemplo del rubro (servicios, equipo y horario) SOLO donde el negocio todavia
// no tiene nada, sin pasarse del tope de servicios de su plan. Todo queda editable.
app.post('/panel/negocio/ejemplo', requireCliente, requireRol('OWNER', 'ADMIN'), upload.none(), async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const rubro = ['clinica', 'salon', 'restaurante', 'inmobiliaria', 'otro'].includes(req.body.rubro) ? req.body.rubro : null;
    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
    if (!rubro) return res.redirect('/panel/configuracion?err=' + encodeURIComponent('Elige primero el rubro de tu negocio.'));
    await prisma.empresa.update({ where: { id: empresaId }, data: { rubro, modeloNegocio: 'CITAS' } });
    const { servicios } = await limitesCitas.estadoDeLimites(empresaId);
    const r = await cargarEjemplo(empresaId, rubro, { topeServicios: servicios.tope });
    const partes = [];
    if (r.servicios) partes.push(`${r.servicios} servicio${r.servicios === 1 ? '' : 's'}`);
    if (r.recursos) partes.push(`${r.recursos} en el equipo`);
    if (r.horarios) partes.push('el horario de atención');
    let mensaje = partes.length ? `Listo, cargué ${partes.join(', ')}. Todo se puede cambiar o borrar.` : 'Ya tenías servicios, equipo y horarios cargados: no cambié nada.';
    if (r.omitidosPorTope) mensaje += ` Tu plan permite ${servicios.tope} servicios: dejé afuera ${r.omitidosPorTope} del ejemplo.`;
    res.redirect('/panel/atencion/servicios?ok=' + encodeURIComponent(mensaje));
  } catch (err) { next(err); }
});

// ============================ ATENCION (modelo de CITAS) ============================
// Servicios, equipo, horarios y cierres del negocio que agenda citas (docs/09).
// Ver, cualquier rol; cambiar, solo dueño y administradores.
const atencion = require('./lib/services/atencion');
const feriadosSrv = require('./lib/services/feriados');
const { paisDe } = require('./lib/services/configAgenda');
const T = require('./lib/services/tiempo');

function soloCitas(req, res, next) {
  if (require('./lib/services/modeloNegocio').agendaCitas(res.locals.modeloNegocio)) return next();
  return res.redirect('/panel/configuracion?err=' + encodeURIComponent('Para usar esta sección elige "Agendo citas" en Mi negocio.'));
}
const puedeEditarAtencion = requireRol('OWNER', 'ADMIN');

// ===== Agenda (citas del negocio) =====
const citasPanel = require('./lib/services/citasPanel');
app.get('/panel/citas', requireCliente, soloCitas, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const hoy = T.hoy(empresa.zonaHoraria);
    const fecha = T.esFecha(String(req.query.fecha || '')) ? String(req.query.fecha) : hoy;
    const [citas, ind] = await Promise.all([citasPanel.delDia(empresa, fecha), citasPanel.indicadores(empresa)]);
    res.render('cliente/citas', {
      title: 'Agenda - Proshop', tituloPagina: 'Agenda', activo: 'citas', fecha, anterior: T.sumarDias(fecha, -1), siguiente: T.sumarDias(fecha, 1),
      diaLegible: (fecha === hoy ? 'Hoy, ' : '') + T.diaLegible(fecha, empresa.zonaHoraria), citas, ind,
      linkReserva: `${req.protocol}://${req.get('host')}/reservar/${empresa.slug}`, reservaActiva: require('./lib/services/configAgenda').agendaDe(empresa).reservaPublica, vocab: res.locals.vocab || require('./lib/services/rubros').vocabularioDe(empresa),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
// ---- Recordatorios de citas (solo dueño/admin) ----
const recordatoriosSrv = require('./lib/services/recordatorios');
app.get('/panel/citas/recordatorios', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const conexion = await prisma.conexionWhatsApp.findFirst({ where: { agente: { empresaId: empresa.id } }, select: { estado: true, wabaId: true } });
    res.render('cliente/citas-recordatorios', {
      title: 'Recordatorios - Proshop', tituloPagina: 'Recordatorios', activo: 'citas',
      cfg: require('./lib/services/configAgenda').agendaDe(empresa), plantilla: (empresa.configAgenda && empresa.configAgenda.plantilla) || null,
      def: recordatoriosSrv.PLANTILLA, conexion, vocab: res.locals.vocab || require('./lib/services/rubros').vocabularioDe(empresa),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.post('/panel/citas/recordatorios', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const actual = (await prisma.empresa.findUnique({ where: { id: req.session.empresaId }, select: { configAgenda: true } })).configAgenda || {};
    const b = req.body || {};
    await prisma.empresa.update({ where: { id: req.session.empresaId }, data: { configAgenda: { ...actual, recordatorios: { activo: b.activo === '1', h24: b.h24 === '1', h2: b.h2 === '1' } } } });
    res.redirect('/panel/citas/recordatorios?ok=' + encodeURIComponent('Guardado.'));
  } catch (err) { next(err); }
});
const accionPlantilla = (fn, okTexto) => async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const r = await fn(empresa);
    res.redirect('/panel/citas/recordatorios?' + (r.ok ? 'ok=' + encodeURIComponent(okTexto) : 'err=' + encodeURIComponent(r.error)));
  } catch (err) { next(err); }
};
app.post('/panel/citas/recordatorios/plantilla', requireCliente, soloCitas, puedeEditarAtencion, accionPlantilla((e) => recordatoriosSrv.crearPlantillaEnMeta(e), 'Plantilla enviada a Meta. Suele aprobarse en minutos u horas: toca "Actualizar estado" para ver cómo va.'));
app.post('/panel/citas/recordatorios/plantilla/estado', requireCliente, soloCitas, puedeEditarAtencion, accionPlantilla((e) => recordatoriosSrv.actualizarEstadoPlantilla(e), 'Estado actualizado.'));

// ---- Calendario (semana / mes / dia) ----
const calendarioSrv = require('./lib/services/calendarioCitas');
const accionesPermitidas = (e, soloCierre) => (soloCierre
  ? (e.puedeCerrar ? ['COMPLETADA', 'NO_ASISTIO'] : [])
  : (citasPanel.TRANSICIONES[e.estado] || []).filter((a) => !['COMPLETADA', 'NO_ASISTIO'].includes(a) || e.yaEmpezo));
async function renderCalendario(req, res, { empresa, recursoId, propio, base, accionEstado, profesionales }) {
  const vista = calendarioSrv.VISTAS.includes(String(req.query.vista || '')) ? String(req.query.vista) : 'semana';
  const cal = await calendarioSrv.calendario(empresa, vista, String(req.query.fecha || ''), { recursoId });
  for (const d of cal.dias) for (const e of d.eventos) e.acciones = accionesPermitidas(e, propio);
  const vec = calendarioSrv.vecinas(cal.rango.vista, cal.rango.fecha, empresa.zonaHoraria);
  const ahora = require('luxon').DateTime.now().setZone(empresa.zonaHoraria);
  res.render('cliente/calendario', {
    title: propio ? 'Mi agenda - Proshop' : 'Calendario - Proshop', tituloPagina: propio ? 'Mi agenda' : 'Calendario', activo: propio ? 'mi-agenda' : 'calendario',
    cal, titulo: calendarioSrv.tituloDe(cal.rango, empresa.zonaHoraria), vec, propio, base, accionEstado, profesionales: profesionales || [], recursoId: recursoId || '',
    ahoraMin: ahora.hour * 60 + ahora.minute, vocab: res.locals.vocab || require('./lib/services/rubros').vocabularioDe(empresa),
    mensaje: req.query.ok || null, error: req.query.err || null,
  });
}
app.get('/panel/citas/calendario', requireCliente, soloCitas, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const profesionales = await prisma.recurso.findMany({ where: { empresaId: empresa.id, activo: true }, orderBy: { nombre: 'asc' }, select: { id: true, nombre: true } });
    const recursoId = profesionales.some((p) => p.id === Number(req.query.profesional)) ? Number(req.query.profesional) : null;
    await renderCalendario(req, res, { empresa, recursoId, propio: false, base: '/panel/citas/calendario', accionEstado: '/panel/citas', profesionales });
  } catch (err) { next(err); }
});
// El PROFESIONAL: solo su agenda. El recurso sale de SU usuario (no de la URL): no puede ver la de otro.
async function recursoDelProfesional(req) {
  const u = await prisma.usuario.findUnique({ where: { id: req.session.clienteId }, select: { recursoId: true } });
  return u && u.recursoId ? u.recursoId : null;
}
app.get('/panel/mi-agenda', requireCliente, requireRol('PROFESIONAL'), async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const recursoId = await recursoDelProfesional(req);
    if (!recursoId) return res.render('cliente/calendario-sin-vinculo', { title: 'Mi agenda - Proshop', tituloPagina: 'Mi agenda', activo: 'mi-agenda' });
    await renderCalendario(req, res, { empresa, recursoId, propio: true, base: '/panel/mi-agenda', accionEstado: '/panel/mi-agenda' });
  } catch (err) { next(err); }
});
app.post('/panel/mi-agenda/:id(\\d+)/estado', requireCliente, requireRol('PROFESIONAL'), async (req, res, next) => {
  const volver = `/panel/mi-agenda?vista=${calendarioSrv.VISTAS.includes(String(req.body.vista)) ? req.body.vista : 'semana'}${T.esFecha(String(req.body.fecha || '')) ? `&fecha=${req.body.fecha}` : ''}`;
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const recursoId = await recursoDelProfesional(req);
    const cita = await prisma.cita.findFirst({ where: { id: Number(req.params.id), empresaId: empresa.id }, select: { id: true, recursoId: true } });
    // Solo SUS citas, y solo marcar si vino o no vino (cancelar o mover es del negocio).
    if (!cita || !recursoId || cita.recursoId !== recursoId || !['COMPLETADA', 'NO_ASISTIO'].includes(String(req.body.estado))) {
      return res.redirect(volver + '&err=' + encodeURIComponent('No puedes cambiar esa cita.'));
    }
    await citasPanel.cambiarEstado(empresa, cita.id, String(req.body.estado), { id: req.session.clienteId, rol: req.session.clienteRol });
    res.redirect(volver + '&ok=' + encodeURIComponent('Listo, actualizado.'));
  } catch (err) {
    if (err.codigo === 'CITA') return res.redirect(volver + '&err=' + encodeURIComponent(err.message));
    next(err);
  }
});

app.post('/panel/citas/:id(\\d+)/estado', requireCliente, soloCitas, async (req, res, next) => {
  const fecha = T.esFecha(String(req.body.fecha || '')) ? `&fecha=${req.body.fecha}` : '';
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const cita = await citasPanel.cambiarEstado(empresa, req.params.id, String(req.body.estado || ''), { id: req.session.clienteId, rol: req.session.clienteRol });
    let mensaje = 'Listo, actualizado.';
    // Si el NEGOCIO cancela, se le avisa al cliente por WhatsApp (solo posible si escribio en las ultimas 24 h).
    if (cita.estado === 'CANCELADA') {
      const aviso = await recordatoriosSrv.avisarCancelacion(empresa, cita).catch(() => ({ avisado: false }));
      mensaje += aviso.avisado ? ' Le avisamos al cliente por WhatsApp.' : ' No pudimos avisarle por WhatsApp (no escribió en las últimas 24 h): avisale vos.';
    }
    // Si la accion vino del calendario, se vuelve al calendario (misma vista y fecha).
    if (/^\/panel\/citas\/calendario\?[\w=&%.-]*$/.test(String(req.body.volver || ''))) return res.redirect(`${req.body.volver}&ok=${encodeURIComponent(mensaje)}`);
    res.redirect('/panel/citas?ok=' + encodeURIComponent(mensaje) + fecha);
  } catch (err) {
    if (err.codigo === 'CITA') return res.redirect('/panel/citas?err=' + encodeURIComponent(err.message) + fecha);
    next(err);
  }
});
const volver = (res, ruta, { ok, err }) => res.redirect(`${ruta}?${ok ? 'ok=' + encodeURIComponent(ok) : 'err=' + encodeURIComponent(err)}`);
const idDe = (req) => Number(req.params.id);

// ---- Servicios
// ---------------------------------------------------------------- mensajes del agente (M2)
// ===================== PUNTO DE VENTA (docs/11 F5) =====================
// Todas las rutas exigen el modulo POS en el plan (en el servidor). Los errores de negocio
// (caja, venta, stock) llegan como mensajes claros; el cajero siempre sale de la sesion.
const POS = [requireCliente, requireModulo('POS')];
const usuarioPos = (req) => ({ id: req.session.clienteId, rol: req.session.clienteRol });
const esErrorDeNegocio = (err) => err && ['VENTA', 'CAJA', 'STOCK'].includes(err.codigo);

app.get('/panel/pos', ...POS, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const sesion = await caja.sesionAbierta(empresaId);
    // Modo CAMBIO (solo dueño/admin): se llega desde el detalle de una venta.
    let cambio = null;
    if (req.query.cambio) {
      if (!ventasSrv.ROLES_QUE_ANULAN.includes(req.session.clienteRol)) return res.redirect('/panel/pos?err=' + encodeURIComponent('Solo el dueño o un administrador puede hacer un cambio.'));
      cambio = await ventasSrv.pendientesDeCambio(empresaId, req.query.cambio);
      if (!cambio || !cambio.items.length) return res.redirect(`/panel/ventas/${Number(req.query.cambio) || ''}?err=` + encodeURIComponent('Esa venta no tiene productos para cambiar.'));
    }
    res.render('cliente/pos', {
      title: 'Punto de venta - Proshop', tituloPagina: 'Punto de venta', activo: 'pos', hojas: ['/css/pos.css'], cambio,
      sesion, empresaId, mensaje: req.query.ok || null, error: req.query.err || null,
      metodos: ventaCalculo.METODOS.map((m) => ({ clave: m, etiqueta: ventaCalculo.ETIQUETAS_METODO[m] })),
    });
  } catch (err) { next(err); }
});

app.post('/panel/pos/caja/abrir', ...POS, async (req, res, next) => {
  try {
    await caja.abrir(req.session.empresaId, req.session.clienteId, req.body.efectivoInicial, req.body.notas);
    res.redirect(`${req.body.volver === 'caja' ? '/panel/caja' : '/panel/pos'}?ok=` + encodeURIComponent('Caja abierta. ¡A vender!'));
  } catch (err) {
    if (esErrorDeNegocio(err)) return res.redirect(`${req.body.volver === 'caja' ? '/panel/caja' : '/panel/pos'}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});

// Busqueda del POS (nombre, SKU o codigo de barras): devuelve JSON.
app.get('/panel/pos/buscar', ...POS, async (req, res, next) => {
  try { res.json(await posCatalogo.buscar(req.session.empresaId, req.query.q)); } catch (err) { next(err); }
});

// Cobrar una venta. El navegador manda producto, opcion, cantidad, descuento y pagos; el servidor recalcula todo.
app.post('/panel/pos/venta', ...POS, async (req, res) => {
  try {
    const b = req.body || {};
    const lineas = (Array.isArray(b.lineas) ? b.lineas : []).map((l) => ({ productoId: l.productoId, varianteId: l.varianteId || null, cantidad: l.cantidad, descuento: l.descuento }));
    const pagos = (Array.isArray(b.pagos) ? b.pagos : []).map((p) => ({ metodo: p.metodo, monto: p.monto, recibido: p.recibido, referencia: p.referencia }));
    const { venta, repetida } = await ventasSrv.crear(req.session.empresaId, usuarioPos(req), {
      lineas, pagos, descuento: b.descuento, clienteNombre: b.clienteNombre, clienteId: b.clienteId || null, claveIdempotencia: b.claveIdempotencia,
    });
    const vuelto = venta.pagos.reduce((t, p) => t + Number(p.vuelto || 0), 0);
    res.json({ ok: true, repetida, venta: { id: venta.id, numero: venta.numero, total: Number(venta.total), vuelto, token: venta.tokenRecibo, reciboUrl: `/recibo/${venta.tokenRecibo}` } });
  } catch (err) {
    if (esErrorDeNegocio(err)) return res.status(400).json({ ok: false, error: err.message });
    console.error('[pos] error al cobrar:', err);
    res.status(500).json({ ok: false, error: 'No se pudo cobrar por un problema técnico. Prueba de nuevo: si ya se cobró, no se cobra dos veces.' });
  }
});

// ---- Ventas en espera (cualquiera del mostrador) ----
const errorJson = (res, err, tecnico) => {
  if (esErrorDeNegocio(err)) return res.status(400).json({ ok: false, error: err.message });
  console.error(tecnico, err);
  return res.status(500).json({ ok: false, error: 'No se pudo por un problema técnico. Prueba de nuevo.' });
};
app.get('/panel/pos/espera', ...POS, async (req, res) => {
  try { res.json({ ok: true, ventas: await ventasEsperaSrv.listar(req.session.empresaId) }); } catch (err) { errorJson(res, err, '[pos] espera:'); }
});
app.post('/panel/pos/espera', ...POS, async (req, res) => {
  try {
    const b = req.body || {};
    const lineas = (Array.isArray(b.lineas) ? b.lineas : []).map((l) => ({ productoId: l.productoId, varianteId: l.varianteId || null, cantidad: l.cantidad, descuento: l.descuento }));
    const v = await ventasEsperaSrv.guardar(req.session.empresaId, usuarioPos(req), { lineas, descuento: b.descuento, clienteId: b.clienteId || null, clienteNombre: b.clienteNombre, etiqueta: b.etiqueta });
    res.json({ ok: true, id: v.id });
  } catch (err) { errorJson(res, err, '[pos] guardar espera:'); }
});
app.post('/panel/pos/espera/:id(\\d+)/retomar', ...POS, async (req, res) => {
  try { res.json({ ok: true, ...(await ventasEsperaSrv.retomar(req.session.empresaId, req.params.id)) }); } catch (err) { errorJson(res, err, '[pos] retomar espera:'); }
});
app.post('/panel/pos/espera/:id(\\d+)/eliminar', ...POS, async (req, res) => {
  try { await ventasEsperaSrv.eliminar(req.session.empresaId, req.params.id); res.json({ ok: true }); } catch (err) { errorJson(res, err, '[pos] eliminar espera:'); }
});

// ---- Cambio de producto (solo dueño/admin; el servicio lo vuelve a comprobar) ----
const itemsDeCambio = (b) => (Array.isArray(b.devuelven) ? b.devuelven : []).map((x) => ({ ventaItemId: Number(x.ventaItemId), cantidad: Number(x.cantidad) })).filter((x) => x.cantidad > 0);
app.post('/panel/pos/cambio/calcular', ...POS, async (req, res) => {
  try {
    const b = req.body || {};
    const r = await ventasSrv.calcularCredito(req.session.empresaId, b.ventaId, itemsDeCambio(b));
    res.json({ ok: true, creditoCentavos: r.creditoCentavos });
  } catch (err) {
    // Aun no eligió nada: no es un error, el crédito es 0.
    if (esErrorDeNegocio(err) && /Elige qué productos/.test(err.message)) return res.json({ ok: true, creditoCentavos: 0 });
    errorJson(res, err, '[pos] calcular cambio:');
  }
});
app.post('/panel/pos/cambio', ...POS, async (req, res) => {
  try {
    const b = req.body || {};
    const lineas = (Array.isArray(b.lineas) ? b.lineas : []).map((l) => ({ productoId: l.productoId, varianteId: l.varianteId || null, cantidad: l.cantidad, descuento: l.descuento }));
    const pagos = (Array.isArray(b.pagos) ? b.pagos : []).map((p) => ({ metodo: p.metodo, monto: p.monto, recibido: p.recibido, referencia: p.referencia }));
    const r = await ventasSrv.cambiar(req.session.empresaId, usuarioPos(req), b.ventaId, {
      items: itemsDeCambio(b), motivo: b.motivo, repone: b.repone, lineas, descuento: b.descuento, pagos, clienteNombre: b.clienteNombre, claveIdempotencia: b.claveIdempotencia,
    });
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    const venta = r.venta;
    const vuelto = venta.pagos.reduce((t, p) => t + Number(p.vuelto || 0), 0);
    res.json({ ok: true, repetida: r.repetida, aDevolver: r.aDevolver, venta: { id: venta.id, numero: venta.numero, total: Number(venta.total), credito: Number(venta.creditoCambio), vuelto, token: venta.tokenRecibo, reciboUrl: `/recibo/${venta.tokenRecibo}` } });
  } catch (err) { errorJson(res, err, '[pos] cambio:'); }
});

// ---- Caja ----
async function datosDeCaja(empresaId) {
  const sesion = await caja.sesionAbierta(empresaId);
  return { sesion, resumen: sesion ? await caja.resumen(sesion.id) : null, historial: await caja.historial(empresaId, 20) };
}

app.get('/panel/caja', ...POS, async (req, res, next) => {
  try {
    res.render('cliente/caja', {
      title: 'Caja - Proshop', tituloPagina: 'Caja', activo: 'caja', hojas: ['/css/pos.css'],
      ...(await datosDeCaja(req.session.empresaId)), detalle: null, mensaje: req.query.ok || null, error: req.query.err || null, formato: ventaCalculo.formatoMonto,
    });
  } catch (err) { next(err); }
});

app.get('/panel/caja/:id(\\d+)', ...POS, async (req, res, next) => {
  try {
    const sesion = await prisma.sesionCaja.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (!sesion) return res.redirect('/panel/caja');
    // El cajero solo ve la caja que acaba de cerrar él mismo (las de otros turnos son del dueño/admin).
    if (req.session.clienteRol === 'CAJERO' && sesion.cerradaPorId !== req.session.clienteId) return res.redirect('/panel/caja');
    const [resumen, ventas, historial] = await Promise.all([caja.resumen(sesion.id), ventasSrv.listar(req.session.empresaId, { sesionId: sesion.id, limite: 500 }), caja.historial(req.session.empresaId, 20)]);
    res.render('cliente/caja', {
      title: 'Caja - Proshop', tituloPagina: 'Caja', activo: 'caja', hojas: ['/css/pos.css'],
      sesion: null, resumen: null, historial, detalle: { sesion, resumen, ventas }, mensaje: req.query.ok || null, error: req.query.err || null, formato: ventaCalculo.formatoMonto,
    });
  } catch (err) { next(err); }
});

const accionCaja = (okTexto, fn, destino = () => '/panel/caja') => async (req, res, next) => {
  try {
    const r = await fn(req);
    res.redirect(`${destino(r)}?ok=` + encodeURIComponent(okTexto));
  } catch (err) {
    if (esErrorDeNegocio(err)) return res.redirect('/panel/caja?err=' + encodeURIComponent(err.message));
    next(err);
  }
};
app.post('/panel/caja/movimiento', ...POS, accionCaja('Movimiento registrado.', (req) => caja.registrarMovimiento(req.session.empresaId, req.session.clienteId, { tipo: req.body.tipo, monto: req.body.monto, nota: req.body.nota })));
app.post('/panel/caja/cerrar', ...POS, accionCaja('Caja cerrada.', (req) => caja.cerrar(req.session.empresaId, req.session.clienteId, { efectivoContado: req.body.efectivoContado, notas: req.body.notas }), (r) => `/panel/caja/${r.sesion.id}`));

// ---- Ventas ----
app.get('/panel/ventas', ...POS, async (req, res, next) => {
  try {
    const estado = ['COMPLETADA', 'ANULADA'].includes(String(req.query.estado)) ? String(req.query.estado) : '';
    const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.dia || '')) ? String(req.query.dia) : '';
    const desde = dia ? new Date(`${dia}T00:00:00`) : null;
    const hasta = dia ? new Date(new Date(`${dia}T00:00:00`).getTime() + 24 * 3600 * 1000) : null;
    const ventas = await ventasSrv.listar(req.session.empresaId, { estado: estado || null, desde, hasta, limite: 200 });
    const completadas = ventas.filter((v) => v.estado === 'COMPLETADA');
    res.render('cliente/ventas', {
      title: 'Ventas - Proshop', tituloPagina: 'Ventas', activo: 'ventas', hojas: ['/css/pos.css'],
      ventas, estado, dia, totalVendido: completadas.reduce((t, v) => t + Number(v.total), 0), cantidad: completadas.length,
      etiquetas: ventaCalculo.ETIQUETAS_METODO, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.get('/panel/ventas/:id(\\d+)', ...POS, async (req, res, next) => {
  try {
    const venta = await ventasSrv.detalle(req.session.empresaId, req.params.id);
    if (!venta) return res.redirect('/panel/ventas');
    const devueltas = (await ventasSrv.devueltoDe(prisma, venta.id)).porItem;
    res.render('cliente/venta-detalle', {
      title: `Venta #${venta.numero} - Proshop`, tituloPagina: 'Venta', activo: 'ventas', hojas: ['/css/pos.css'],
      venta, etiquetas: ventaCalculo.ETIQUETAS_METODO, puedeAnular: ventasSrv.ROLES_QUE_ANULAN.includes(req.session.clienteRol),
      pendientes: venta.items.map((i) => ({ id: i.id, nombre: i.nombre, quedan: i.cantidad - (devueltas.get(i.id) || 0) })).filter((i) => i.quedan > 0),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.post('/panel/ventas/:id(\\d+)/anular', ...POS, async (req, res, next) => {
  try {
    await ventasSrv.anular(req.session.empresaId, usuarioPos(req), req.params.id, req.body.motivo);
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    res.redirect(`/panel/ventas/${req.params.id}?ok=` + encodeURIComponent('Venta anulada: se devolvió el stock.'));
  } catch (err) {
    if (esErrorDeNegocio(err)) return res.redirect(`/panel/ventas/${req.params.id}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});

// ---- Devoluciones (solo dueño/admin; el servicio lo vuelve a comprobar) ----
app.post('/panel/ventas/:id(\\d+)/devolver', ...POS, async (req, res, next) => {
  const volver = `/panel/ventas/${req.params.id}`;
  try {
    const items = Object.keys(req.body || {})
      .filter((k) => /^cant_\d+$/.test(k) && Number(req.body[k]) > 0)
      .map((k) => ({ ventaItemId: Number(k.slice(5)), cantidad: Number(req.body[k]) }));
    await ventasSrv.devolver(req.session.empresaId, usuarioPos(req), req.params.id, { items, metodo: req.body.metodo, motivo: req.body.motivo, repone: req.body.repone === '1' });
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    res.redirect(`${volver}?ok=` + encodeURIComponent('Devolución registrada.'));
  } catch (err) {
    if (esErrorDeNegocio(err)) return res.redirect(`${volver}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});

// ===================== PROVEEDORES Y COMPRAS (POS P3) =====================
// Solo dueño y administrador (el servicio lo vuelve a comprobar). Requiere el modulo POS del plan.
const comprasSrv = require('./lib/services/compras');
const COMPRAS = [...POS, requireRol('OWNER', 'ADMIN')];
const esErrorDeCompra = (err) => err && ['COMPRA', 'STOCK', 'CAJA'].includes(err.codigo);

app.get('/panel/proveedores', ...COMPRAS, async (req, res, next) => {
  try {
    const proveedores = await comprasSrv.listarProveedores(req.session.empresaId);
    const editar = req.query.editar ? proveedores.find((p) => p.id === Number(req.query.editar)) || null : null;
    res.render('cliente/proveedores', {
      title: 'Proveedores - Proshop', tituloPagina: 'Proveedores', activo: 'proveedores', hojas: ['/css/pos.css', '/css/compras.css'],
      proveedores, editar, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.post('/panel/proveedores', ...COMPRAS, async (req, res, next) => {
  try {
    await comprasSrv.crearProveedor(req.session.empresaId, usuarioPos(req), req.body || {});
    res.redirect('/panel/proveedores?ok=' + encodeURIComponent('Proveedor agregado.'));
  } catch (err) {
    if (esErrorDeCompra(err)) return res.redirect('/panel/proveedores?err=' + encodeURIComponent(err.message));
    next(err);
  }
});
app.post('/panel/proveedores/:id(\\d+)', ...COMPRAS, async (req, res, next) => {
  try {
    await comprasSrv.actualizarProveedor(req.session.empresaId, usuarioPos(req), req.params.id, req.body || {});
    res.redirect('/panel/proveedores?ok=' + encodeURIComponent('Proveedor actualizado.'));
  } catch (err) {
    if (esErrorDeCompra(err)) return res.redirect(`/panel/proveedores?editar=${req.params.id}&err=` + encodeURIComponent(err.message));
    next(err);
  }
});
app.post('/panel/proveedores/:id(\\d+)/estado', ...COMPRAS, async (req, res, next) => {
  try {
    const activo = req.body.activo === '1';
    await comprasSrv.cambiarEstadoProveedor(req.session.empresaId, usuarioPos(req), req.params.id, activo);
    res.redirect('/panel/proveedores?ok=' + encodeURIComponent(activo ? 'Proveedor activado.' : 'Proveedor desactivado: sus compras viejas se conservan.'));
  } catch (err) {
    if (esErrorDeCompra(err)) return res.redirect('/panel/proveedores?err=' + encodeURIComponent(err.message));
    next(err);
  }
});

app.get('/panel/compras-proveedor', ...COMPRAS, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const filtro = String(req.query.f || '');
    const opciones = filtro === 'porPagar' ? { pago: 'PENDIENTE' } : filtro === 'anuladas' ? { estado: 'ANULADA' } : {};
    const proveedorId = Number(req.query.proveedor) || null;
    const [compras, totales, proveedores] = await Promise.all([comprasSrv.listar(empresaId, { ...opciones, proveedorId }), comprasSrv.totales(empresaId), comprasSrv.listarProveedores(empresaId)]);
    res.render('cliente/compras-proveedor', {
      title: 'Compras a proveedores - Proshop', tituloPagina: 'Compras a proveedores', activo: 'compras-proveedor', hojas: ['/css/pos.css', '/css/compras.css'],
      compras, totales, proveedores, filtro, proveedorId, codigoDe: comprasSrv.codigoDe, etiquetasPago: comprasSrv.ETIQUETAS_PAGO,
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.get('/panel/compras-proveedor/nueva', ...COMPRAS, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const [proveedores, sesion] = await Promise.all([comprasSrv.listarProveedores(empresaId, { incluirInactivos: false }), caja.sesionAbierta(empresaId)]);
    res.render('cliente/compra-nueva', {
      title: 'Nueva compra - Proshop', tituloPagina: 'Nueva compra', activo: 'compras-proveedor', hojas: ['/css/pos.css', '/css/compras.css'],
      proveedores, cajaAbierta: Boolean(sesion), proveedorId: Number(req.query.proveedor) || '', error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.get('/panel/compras-proveedor/buscar', ...COMPRAS, async (req, res, next) => {
  try { res.json({ productos: await comprasSrv.buscarMercaderia(req.session.empresaId, req.query.q) }); } catch (err) { next(err); }
});
app.post('/panel/compras-proveedor', ...COMPRAS, async (req, res) => {
  try {
    const b = req.body || {};
    const items = (Array.isArray(b.items) ? b.items : []).map((i) => ({ productoId: i.productoId, varianteId: i.varianteId || null, cantidad: i.cantidad, costo: i.costo }));
    const { compra, repetida } = await comprasSrv.crear(req.session.empresaId, usuarioPos(req), { proveedorId: b.proveedorId || null, referencia: b.referencia, notas: b.notas, pago: b.pago, items, claveIdempotencia: b.claveIdempotencia });
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    res.json({ ok: true, repetida, id: compra.id, url: `/panel/compras-proveedor/${compra.id}` });
  } catch (err) {
    if (esErrorDeCompra(err)) return res.status(400).json({ ok: false, error: err.message });
    console.error('[compras] error al registrar:', err);
    res.status(500).json({ ok: false, error: 'No se pudo registrar por un problema técnico. Prueba de nuevo: si ya se registró, no se duplica.' });
  }
});

app.get('/panel/compras-proveedor/:id(\\d+)', ...COMPRAS, async (req, res, next) => {
  try {
    const compra = await comprasSrv.detalle(req.session.empresaId, req.params.id);
    if (!compra) return res.redirect('/panel/compras-proveedor');
    res.render('cliente/compra-detalle', {
      title: `Compra ${comprasSrv.codigoDe(compra.numero)} - Proshop`, tituloPagina: 'Compra', activo: 'compras-proveedor', hojas: ['/css/pos.css', '/css/compras.css'],
      compra, codigo: comprasSrv.codigoDe(compra.numero), etiquetasPago: comprasSrv.ETIQUETAS_PAGO, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.post('/panel/compras-proveedor/:id(\\d+)/pagar', ...COMPRAS, async (req, res, next) => {
  const volver = `/panel/compras-proveedor/${req.params.id}`;
  try {
    await comprasSrv.pagar(req.session.empresaId, usuarioPos(req), req.params.id, req.body.metodo);
    res.redirect(`${volver}?ok=` + encodeURIComponent('Compra marcada como pagada.'));
  } catch (err) {
    if (esErrorDeCompra(err)) return res.redirect(`${volver}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});
app.post('/panel/compras-proveedor/:id(\\d+)/anular', ...COMPRAS, async (req, res, next) => {
  const volver = `/panel/compras-proveedor/${req.params.id}`;
  try {
    await comprasSrv.anular(req.session.empresaId, usuarioPos(req), req.params.id, req.body.motivo);
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    res.redirect(`${volver}?ok=` + encodeURIComponent('Compra anulada: se devolvió el stock.'));
  } catch (err) {
    if (esErrorDeCompra(err)) return res.redirect(`${volver}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});

// ---- Clientes para la venta (busqueda por nombre o telefono, solo de esta empresa) ----
app.get('/panel/pos/clientes', ...POS, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (q.length < 2) return res.json({ clientes: [] });
    const clientes = await prisma.clienteFinal.findMany({
      where: { empresaId: req.session.empresaId, OR: [{ nombre: { contains: q, mode: 'insensitive' } }, { nombrePerfil: { contains: q, mode: 'insensitive' } }, { telefono: { contains: q } }] },
      select: { id: true, nombre: true, nombrePerfil: true, telefono: true }, orderBy: { createdAt: 'desc' }, take: 8,
    });
    res.json({ clientes: clientes.map((c) => ({ id: c.id, texto: `${c.nombre || c.nombrePerfil || 'Cliente'} · ${c.telefono}` })) });
  } catch (err) { next(err); }
});

// ---- Cobrar en el mostrador un pedido que tomo el bot ----
app.get('/panel/pos/pedidos', ...POS, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const pedidos = await prisma.pedido.findMany({
      where: { empresaId, estado: { in: ['NUEVO', 'CONFIRMADO'] } }, orderBy: { createdAt: 'asc' }, take: 100,
      include: { cliente: { select: { nombre: true, nombrePerfil: true, telefono: true } }, items: { select: { nombre: true, cantidad: true } } },
    });
    res.render('cliente/pos-pedidos', {
      title: 'Pedidos por cobrar - Proshop', tituloPagina: 'Pedidos por cobrar', activo: 'pos-pedidos', hojas: ['/css/pos.css'],
      pedidos, sesion: await caja.sesionAbierta(empresaId), etiquetasPago: { QR: 'QR', TARJETA: 'tarjeta', TRANSFERENCIA: 'transferencia' }, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.get('/panel/pos/pedidos/:id(\\d+)', ...POS, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const pedido = await prisma.pedido.findFirst({ where: { id: Number(req.params.id), empresaId }, include: { items: true, cliente: true } });
    if (!pedido) return res.redirect('/panel/pos/pedidos');
    res.render('cliente/pos-pedido', {
      title: `Cobrar pedido #${pedido.id} - Proshop`, tituloPagina: 'Cobrar pedido', activo: 'pos-pedidos', hojas: ['/css/pos.css'],
      pedido, sesion: await caja.sesionAbierta(empresaId), pago: pedidosPagoSrv.estadoDePago(pedido), etiquetasPago: pedidosPagoSrv.ETIQUETAS,
      ventaDelPedido: await prisma.venta.findFirst({ where: { empresaId, pedidoId: pedido.id, estado: 'COMPLETADA' }, select: { id: true, numero: true, tokenRecibo: true } }),
      metodos: ventaCalculo.METODOS.map((m) => ({ clave: m, etiqueta: ventaCalculo.ETIQUETAS_METODO[m] })),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.post('/panel/pos/pedidos/:id(\\d+)/cobrar', ...POS, async (req, res) => {
  try {
    const b = req.body || {};
    const pagos = (Array.isArray(b.pagos) ? b.pagos : []).map((p) => ({ metodo: p.metodo, monto: p.monto, recibido: p.recibido, referencia: p.referencia }));
    const entregar = b.entregar === true;
    const { venta, repetida } = await ventasSrv.cobrarPedido(req.session.empresaId, usuarioPos(req), req.params.id, { pagos, claveIdempotencia: b.claveIdempotencia, clienteNombre: b.clienteNombre, entregar });
    // Cobrar NO es entregar: el aviso de "entregado" solo sale si se entrego de verdad (igual que al marcarlo entregado en Pedidos).
    if (!repetida && entregar) {
      const pedido = await prisma.pedido.findFirst({ where: { id: venta.pedidoId, empresaId: req.session.empresaId } });
      if (pedido) notificarCambioDeEstadoPedido(req.session.empresaId, pedido, 'ENTREGADO').catch(() => {});
    }
    const vuelto = venta.pagos.reduce((t, p) => t + Number(p.vuelto || 0), 0);
    res.json({ ok: true, repetida, entregado: entregar, venta: { id: venta.id, numero: venta.numero, total: Number(venta.total), vuelto, token: venta.tokenRecibo, reciboUrl: `/recibo/${venta.tokenRecibo}` } });
  } catch (err) {
    if (esErrorDeNegocio(err)) return res.status(400).json({ ok: false, error: err.message });
    console.error('[pos] error al cobrar pedido:', err);
    res.status(500).json({ ok: false, error: 'No se pudo cobrar por un problema técnico. Prueba de nuevo: si ya se cobró, no se cobra dos veces.' });
  }
});

// ---- Pago previo y edicion de pedidos (A y B) ----
// Un pedido pagado antes (QR, tarjeta, transferencia) lo confirma una persona y ya no se cobra de nuevo: solo se entrega.
const pedidosPagoSrv = require('./lib/services/pedidosPago');
const esErrorDePedido = (err) => err && ['PEDIDO', 'STOCK'].includes(err.codigo);
async function accionDePago(req, res, volverA) {
  try {
    const empresaId = req.session.empresaId;
    if (String(req.body.accion) === 'quitar') {
      await pedidosPagoSrv.quitarPago(empresaId, usuarioPos(req), req.params.id);
      return res.redirect(`${volverA}?ok=` + encodeURIComponent('Pago quitado: el pedido vuelve a estar por cobrar.'));
    }
    await pedidosPagoSrv.confirmarPago(empresaId, usuarioPos(req), req.params.id, req.body.metodo);
    return res.redirect(`${volverA}?ok=` + encodeURIComponent('Pago confirmado: ya no se cobra de nuevo, solo se entrega.'));
  } catch (err) {
    if (esErrorDePedido(err)) return res.redirect(`${volverA}?err=` + encodeURIComponent(err.message));
    throw err;
  }
}
app.post('/panel/pedidos/:id(\\d+)/pago', requireCliente, requireRol('OWNER', 'ADMIN', 'STAFF'), (req, res, next) => accionDePago(req, res, `/panel/pedidos/${req.params.id}`).catch(next));
app.post('/panel/pos/pedidos/:id(\\d+)/pago', ...POS, (req, res, next) => accionDePago(req, res, `/panel/pos/pedidos/${req.params.id}`).catch(next));

app.get('/panel/pos/pedidos/:id(\\d+)/editar', ...POS, async (req, res, next) => {
  try {
    const pedido = await prisma.pedido.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId }, include: { items: { orderBy: { id: 'asc' } }, cliente: true } });
    if (!pedido) return res.redirect('/panel/pos/pedidos');
    if (!pedidosPagoSrv.ABIERTOS.includes(pedido.estado)) return res.redirect(`/panel/pos/pedidos/${pedido.id}?err=` + encodeURIComponent('Ese pedido ya no se puede editar.'));
    res.render('cliente/pos-pedido-editar', {
      title: `Editar pedido #${pedido.id} - Proshop`, tituloPagina: 'Editar pedido', activo: 'pos-pedidos', hojas: ['/css/pos.css', '/css/compras.css'],
      pedido, pago: pedidosPagoSrv.estadoDePago(pedido), etiquetasPago: pedidosPagoSrv.ETIQUETAS,
    });
  } catch (err) { next(err); }
});
app.post('/panel/pos/pedidos/:id(\\d+)/editar', ...POS, async (req, res) => {
  try {
    const items = (Array.isArray(req.body && req.body.items) ? req.body.items : []).map((i) => ({ itemId: i.itemId || null, productoId: i.productoId || null, varianteId: i.varianteId || null, cantidad: i.cantidad }));
    const r = await pedidosPagoSrv.editar(req.session.empresaId, usuarioPos(req), req.params.id, { items });
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    res.json({ ok: true, totalAntes: r.totalAntes, totalDespues: r.totalDespues, url: `/panel/pos/pedidos/${r.pedido.id}?ok=` + encodeURIComponent('Pedido actualizado: el stock y el total ya están al día.') });
  } catch (err) {
    if (esErrorDePedido(err)) return res.status(400).json({ ok: false, error: err.message });
    console.error('[pos] error al editar pedido:', err);
    res.status(500).json({ ok: false, error: 'No se pudo guardar por un problema técnico. Prueba de nuevo.' });
  }
});

// ===================== CUENTAS: cita + extras en una sola cuenta =====================
// El servicio de la cita y lo que se suma en el local (otros servicios, productos) se cobran juntos. Requiere el modulo POS.
const cuentasSrv = require('./lib/services/cuentas');
const esErrorDeCuenta = (err) => err && ['CUENTA', 'VENTA', 'CAJA', 'STOCK'].includes(err.codigo);
const jsonCuenta = (fn) => async (req, res) => {
  try { res.json({ ok: true, ...(await fn(req)) }); } catch (err) {
    if (esErrorDeCuenta(err)) return res.status(400).json({ ok: false, error: err.message });
    console.error('[cuentas] error:', err);
    res.status(500).json({ ok: false, error: 'No se pudo por un problema técnico. Prueba de nuevo.' });
  }
};

app.get('/panel/cuentas', ...POS, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const [abiertas, citas, sesion] = await Promise.all([cuentasSrv.listarAbiertas(empresa.id), cuentasSrv.citasDeHoySinCuenta(empresa), caja.sesionAbierta(empresa.id)]);
    res.render('cliente/cuentas', {
      title: 'Cuentas - Proshop', tituloPagina: 'Cuentas', activo: 'cuentas', hojas: ['/css/pos.css', '/css/compras.css'],
      abiertas, citas, sesion, vocab: res.locals.vocab, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.post('/panel/cuentas/cita/:citaId(\\d+)', ...POS, async (req, res, next) => {
  try {
    const c = await cuentasSrv.abrirDeCita(req.session.empresaId, usuarioPos(req), req.params.citaId);
    res.redirect(`/panel/cuentas/${c.id}`);
  } catch (err) {
    if (esErrorDeCuenta(err)) return res.redirect('/panel/cuentas?err=' + encodeURIComponent(err.message));
    next(err);
  }
});
app.post('/panel/cuentas/nueva', ...POS, async (req, res, next) => {
  try {
    const c = await cuentasSrv.abrirLibre(req.session.empresaId, usuarioPos(req), { clienteNombre: req.body.clienteNombre, clienteId: req.body.clienteId || null });
    res.redirect(`/panel/cuentas/${c.id}`);
  } catch (err) {
    if (esErrorDeCuenta(err)) return res.redirect('/panel/cuentas?err=' + encodeURIComponent(err.message));
    next(err);
  }
});
app.get('/panel/cuentas/:id(\\d+)', ...POS, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const cuenta = await cuentasSrv.detalle(empresaId, req.params.id);
    if (!cuenta) return res.redirect('/panel/cuentas');
    const [catalogo, sesion] = await Promise.all([cuentasSrv.catalogoParaCuenta(empresaId), caja.sesionAbierta(empresaId)]);
    res.render('cliente/cuenta', {
      title: `Cuenta ${cuenta.codigo} - Proshop`, tituloPagina: 'Cuenta', activo: 'cuentas', hojas: ['/css/pos.css', '/css/compras.css'],
      cuenta, catalogo, sesion, metodos: ventaCalculo.METODOS.map((m) => ({ clave: m, etiqueta: ventaCalculo.ETIQUETAS_METODO[m] })),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.post('/panel/cuentas/:id(\\d+)/servicio', ...POS, jsonCuenta(async (req) => {
  await cuentasSrv.agregarServicio(req.session.empresaId, usuarioPos(req), req.params.id, { servicioId: req.body.servicioId, cantidad: req.body.cantidad || 1, recursoId: req.body.recursoId || null });
  return {};
}));
app.post('/panel/cuentas/:id(\\d+)/producto', ...POS, jsonCuenta(async (req) => {
  await cuentasSrv.agregarProducto(req.session.empresaId, usuarioPos(req), req.params.id, { productoId: req.body.productoId, varianteId: req.body.varianteId || null, cantidad: req.body.cantidad || 1 });
  return {};
}));
app.post('/panel/cuentas/:id(\\d+)/linea/:itemId(\\d+)', ...POS, jsonCuenta(async (req) => {
  const b = req.body || {};
  if (b.precio !== undefined) await cuentasSrv.ponerPrecio(req.session.empresaId, usuarioPos(req), req.params.id, req.params.itemId, b.precio);
  else await cuentasSrv.cambiarCantidad(req.session.empresaId, usuarioPos(req), req.params.id, req.params.itemId, b.cantidad);
  return {};
}));
app.post('/panel/cuentas/:id(\\d+)/cancelar', ...POS, async (req, res, next) => {
  try {
    await cuentasSrv.cancelar(req.session.empresaId, usuarioPos(req), req.params.id, req.body.motivo);
    res.redirect('/panel/cuentas?ok=' + encodeURIComponent('Cuenta cancelada: no se cobró nada.'));
  } catch (err) {
    if (esErrorDeCuenta(err)) return res.redirect(`/panel/cuentas/${req.params.id}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});
app.post('/panel/cuentas/:id(\\d+)/cobrar', ...POS, async (req, res) => {
  try {
    const b = req.body || {};
    const pagos = (Array.isArray(b.pagos) ? b.pagos : []).map((p) => ({ metodo: p.metodo, monto: p.monto, recibido: p.recibido, referencia: p.referencia }));
    const { venta, repetida } = await cuentasSrv.cobrar(req.session.empresaId, usuarioPos(req), req.params.id, { pagos, claveIdempotencia: b.claveIdempotencia });
    catalogoCache.invalidarEmpresa(req.session.empresaId);
    const vuelto = venta.pagos.reduce((t, p) => t + Number(p.vuelto || 0), 0);
    res.json({ ok: true, repetida, venta: { id: venta.id, numero: venta.numero, total: Number(venta.total), vuelto, token: venta.tokenRecibo, reciboUrl: `/recibo/${venta.tokenRecibo}` } });
  } catch (err) {
    if (esErrorDeCuenta(err)) return res.status(400).json({ ok: false, error: err.message });
    console.error('[cuentas] error al cobrar:', err);
    res.status(500).json({ ok: false, error: 'No se pudo cobrar por un problema técnico. Prueba de nuevo: si ya se cobró, no se cobra dos veces.' });
  }
});

// ---- Recibo publico (sin login): solo se abre con el token de la venta ----
app.get('/recibo/:token', async (req, res, next) => {
  try {
    const datos = await ventasSrv.reciboPorToken(req.params.token);
    if (!datos) return res.status(404).render('404', { title: 'Recibo no encontrado' });
    res.set('Cache-Control', 'private, no-store');
    res.render('recibo', {
      ...datos, simbolo: simboloMoneda(datos.empresa.moneda), etiquetas: ventaCalculo.ETIQUETAS_METODO,
      formato: req.query.formato === 'a4' ? 'a4' : 'termico', imprimir: req.query.imprimir === '1', title: `Recibo V-${String(datos.venta.numero).padStart(4, '0')}`,
    });
  } catch (err) { next(err); }
});

const mensajesPanel = require('./lib/services/mensajesPanel');
app.get('/panel/mensajes', requireCliente, async (req, res, next) => {
  try {
    const datos = await mensajesPanel.listar(req.session.empresaId);
    res.render('cliente/mensajes', {
      title: 'Mensajes - Proshop', tituloPagina: 'Mensajes', activo: 'mensajes', ...datos,
      mensaje: req.query.ok || null, error: req.query.err || null, puedeEditar: ['OWNER', 'ADMIN'].includes(req.session.clienteRol),
    });
  } catch (err) { next(err); }
});
const accionMensajes = (okTexto, fn) => async (req, res, next) => {
  try { await fn(req.session.empresaId, req); volver(res, '/panel/mensajes', { ok: okTexto }); } catch (err) { if (err.codigo) return volver(res, '/panel/mensajes', { err: err.message }); return next(err); }
};
app.post('/panel/mensajes/texto', requireCliente, puedeEditarAtencion, accionMensajes('Mensaje guardado.', (e, r) => mensajesPanel.guardarTexto(e, r.body.clave, r.body.texto)));
app.post('/panel/mensajes/restaurar', requireCliente, puedeEditarAtencion, accionMensajes('Volvió al mensaje original.', (e, r) => mensajesPanel.restaurar(e, r.body.clave)));
app.post('/panel/mensajes/propios', requireCliente, puedeEditarAtencion, accionMensajes('Mensaje creado.', (e, r) => mensajesPanel.crearPropio(e, r.body)));
app.post('/panel/mensajes/propios/:clave', requireCliente, puedeEditarAtencion, accionMensajes('Mensaje guardado.', (e, r) => mensajesPanel.editarPropio(e, r.params.clave, { descripcion: r.body.descripcion, texto: r.body.texto, activo: r.body.activo === '1' })));
app.post('/panel/mensajes/propios/:clave/eliminar', requireCliente, puedeEditarAtencion, accionMensajes('Mensaje borrado.', (e, r) => mensajesPanel.eliminarPropio(e, r.params.clave)));
app.post('/panel/mensajes/datos', requireCliente, puedeEditarAtencion, accionMensajes('Dato guardado.', (e, r) => mensajesPanel.guardarDato(e, r.body)));
app.post('/panel/mensajes/datos/:clave/eliminar', requireCliente, puedeEditarAtencion, accionMensajes('Dato borrado.', (e, r) => mensajesPanel.eliminarDato(e, r.params.clave)));
app.get('/panel/sin-respuesta', requireCliente, async (req, res, next) => {
  try {
    res.render('cliente/sin-respuesta', { title: 'Sin respuesta - Proshop', tituloPagina: 'Sin respuesta', activo: 'sin-respuesta', items: await mensajesPanel.sinRespuesta(req.session.empresaId) });
  } catch (err) { next(err); }
});

app.get('/panel/atencion/servicios', requireCliente, soloCitas, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const [servicios, lim, empresa] = await Promise.all([
      prisma.servicio.findMany({ where: { empresaId }, orderBy: [{ activo: 'desc' }, { orden: 'asc' }, { id: 'asc' }], include: { _count: { select: { citas: true } } } }),
      limitesCitas.estadoDeLimites(empresaId),
      prisma.empresa.findUnique({ where: { id: empresaId } }),
    ]);
    res.render('cliente/atencion-servicios', {
      title: 'Servicios - Proshop', tituloPagina: 'Servicios', activo: 'servicios',
      servicios, limites: lim.servicios, empresa, mensaje: req.query.ok || null, error: req.query.err || null,
      puedeEditar: ['OWNER', 'ADMIN'].includes(req.session.clienteRol),
    });
  } catch (err) { next(err); }
});

app.post('/panel/atencion/servicios', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const v = atencion.validarServicio(req.body);
    if (v.errores.length) return volver(res, '/panel/atencion/servicios', { err: v.errores.join(' ') });
    await atencion.crearServicio(req.session.empresaId, v.datos);
    volver(res, '/panel/atencion/servicios', { ok: 'Servicio agregado.' });
  } catch (err) { if (err.codigo) return volver(res, '/panel/atencion/servicios', { err: err.message }); return next(err); }
});

app.post('/panel/atencion/servicios/:id', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const v = atencion.validarServicio(req.body);
    if (v.errores.length) return volver(res, '/panel/atencion/servicios', { err: v.errores.join(' ') });
    await atencion.actualizarServicio(req.session.empresaId, idDe(req), v.datos);
    volver(res, '/panel/atencion/servicios', { ok: 'Cambios guardados.' });
  } catch (err) { return volver(res, '/panel/atencion/servicios', { err: err.message }); }
});

app.post('/panel/atencion/servicios/:id/activo', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const activar = req.body.activo === '1';
    await atencion.cambiarActivoServicio(req.session.empresaId, idDe(req), activar);
    volver(res, '/panel/atencion/servicios', { ok: activar ? 'Servicio activado.' : 'Servicio desactivado: ya no se ofrece, pero se conserva su historial.' });
  } catch (err) { return volver(res, '/panel/atencion/servicios', { err: err.message }); }
});

app.post('/panel/atencion/servicios/:id/eliminar', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    await atencion.eliminarServicio(req.session.empresaId, idDe(req));
    volver(res, '/panel/atencion/servicios', { ok: 'Servicio eliminado.' });
  } catch (err) { return volver(res, '/panel/atencion/servicios', { err: err.message }); }
});

// ---- Equipo (personas o recursos que atienden)
app.get('/panel/atencion/equipo', requireCliente, soloCitas, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const [recursos, servicios] = await Promise.all([
      prisma.recurso.findMany({ where: { empresaId }, orderBy: [{ activo: 'desc' }, { id: 'asc' }], include: { servicios: true, _count: { select: { citas: true } } } }),
      prisma.servicio.findMany({ where: { empresaId, activo: true }, orderBy: [{ orden: 'asc' }, { id: 'asc' }] }),
    ]);
    res.render('cliente/atencion-equipo', {
      title: 'Equipo - Proshop', tituloPagina: res.locals.vocab.profesionales, activo: 'atencion-equipo',
      recursos, servicios, mensaje: req.query.ok || null, error: req.query.err || null,
      puedeEditar: ['OWNER', 'ADMIN'].includes(req.session.clienteRol),
    });
  } catch (err) { next(err); }
});

app.post('/panel/atencion/equipo', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const v = atencion.validarRecurso(req.body);
    if (v.errores.length) return volver(res, '/panel/atencion/equipo', { err: v.errores.join(' ') });
    await atencion.crearRecurso(req.session.empresaId, v.datos, req.body.servicios);
    volver(res, '/panel/atencion/equipo', { ok: 'Agregado al equipo.' });
  } catch (err) { next(err); }
});

app.post('/panel/atencion/equipo/:id', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const v = atencion.validarRecurso(req.body);
    if (v.errores.length) return volver(res, '/panel/atencion/equipo', { err: v.errores.join(' ') });
    await atencion.actualizarRecurso(req.session.empresaId, idDe(req), v.datos, req.body.servicios);
    volver(res, '/panel/atencion/equipo', { ok: 'Cambios guardados.' });
  } catch (err) { return volver(res, '/panel/atencion/equipo', { err: err.message }); }
});

app.post('/panel/atencion/equipo/:id/activo', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    await prisma.recurso.updateMany({ where: { id: idDe(req), empresaId: req.session.empresaId }, data: { activo: req.body.activo === '1' } });
    volver(res, '/panel/atencion/equipo', { ok: req.body.activo === '1' ? 'Activado.' : 'Desactivado: ya no se le agendan citas nuevas.' });
  } catch (err) { next(err); }
});

app.post('/panel/atencion/equipo/:id/eliminar', requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    await atencion.eliminarRecurso(req.session.empresaId, idDe(req));
    volver(res, '/panel/atencion/equipo', { ok: 'Eliminado del equipo.' });
  } catch (err) { return volver(res, '/panel/atencion/equipo', { err: err.message }); }
});

// ---- Horarios, cierres y feriados
const HORARIOS = '/panel/atencion/horarios';

// Proximos feriados nacionales del pais del negocio (del cache; con un tope de espera para no trabar la pantalla).
async function proximosFeriados(empresa, cuantos = 8) {
  const pais = paisDe(empresa);
  if (!pais || process.env.FERIADOS_OFFLINE) return [];
  const hoy = T.hoy(empresa.zonaHoraria);
  const anio = Number(hoy.slice(0, 4));
  try {
    const espera = new Promise((resolve) => setTimeout(() => resolve(null), 2500));
    const datos = await Promise.race([Promise.all([feriadosSrv.feriadosDelAnio(pais, anio), feriadosSrv.feriadosDelAnio(pais, anio + 1)]), espera]);
    if (!datos) return [];
    return datos.flatMap((d) => d.feriados).filter((f) => !f.regional && f.fecha >= hoy).sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).slice(0, cuantos);
  } catch (_) { return []; }
}

app.get(HORARIOS, requireCliente, soloCitas, async (req, res, next) => {
  try {
    const empresaId = req.session.empresaId;
    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
    const [horarios, recursos, bloqueos, feriados] = await Promise.all([
      prisma.horarioAtencion.findMany({ where: { empresaId }, orderBy: [{ diaSemana: 'asc' }, { horaInicio: 'asc' }] }),
      prisma.recurso.findMany({ where: { empresaId, activo: true }, orderBy: { id: 'asc' } }),
      prisma.bloqueoAgenda.findMany({ where: { empresaId, fin: { gt: new Date() } }, orderBy: { inicio: 'asc' }, include: { recurso: true } }),
      proximosFeriados(empresa),
    ]);
    const porDia = (filas) => { const m = {}; for (let d = 0; d <= 6; d += 1) m[d] = filas.filter((h) => h.diaSemana === d); return m; };
    res.render('cliente/atencion-horarios', {
      title: 'Horarios - Proshop', tituloPagina: 'Horarios', activo: 'horarios',
      empresa, general: porDia(horarios.filter((h) => h.recursoId === null)),
      recursos: recursos.map((r) => ({ ...r, propio: porDia(horarios.filter((h) => h.recursoId === r.id)), tienePropio: horarios.some((h) => h.recursoId === r.id) })),
      bloqueos: bloqueos.map((b) => ({ ...b, desdeTxt: T.legible(b.inicio, empresa.zonaHoraria), hastaTxt: T.legible(b.fin, empresa.zonaHoraria) })),
      feriados, feriadosAbiertos: agendaDe(empresa).feriadosAbiertos, cerrarFeriados: agendaDe(empresa).cerrarFeriados,
      mensaje: req.query.ok || null, error: req.query.err || null,
      puedeEditar: ['OWNER', 'ADMIN'].includes(req.session.clienteRol),
    });
  } catch (err) { next(err); }
});

app.post(`${HORARIOS}/general`, requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const { filas, errores } = atencion.parsearHorarioSemana(req.body);
    if (errores.length) return volver(res, HORARIOS, { err: errores.join(' ') });
    await atencion.guardarHorario(req.session.empresaId, null, filas);
    volver(res, HORARIOS, { ok: 'Horario general guardado.' });
  } catch (err) { next(err); }
});

app.post(`${HORARIOS}/recurso/:id`, requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const { filas, errores } = req.body.quitar === '1' ? { filas: [], errores: [] } : atencion.parsearHorarioSemana(req.body);
    if (errores.length) return volver(res, HORARIOS, { err: errores.join(' ') });
    await atencion.guardarHorario(req.session.empresaId, idDe(req), filas);
    volver(res, HORARIOS, { ok: filas.length ? 'Horario propio guardado.' : 'Ya no tiene horario propio: usa el general.' });
  } catch (err) { return volver(res, HORARIOS, { err: err.message }); }
});

app.post(`${HORARIOS}/bloqueos`, requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const v = atencion.validarBloqueo(req.body, empresa.zonaHoraria);
    if (v.errores.length) return volver(res, HORARIOS, { err: v.errores.join(' ') });
    await atencion.crearBloqueo(req.session.empresaId, v.datos);
    volver(res, HORARIOS, { ok: 'Cierre agregado: en ese período no se ofrecen horarios.' });
  } catch (err) { return volver(res, HORARIOS, { err: err.message }); }
});

app.post(`${HORARIOS}/bloqueos/:id/eliminar`, requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    await atencion.eliminarBloqueo(req.session.empresaId, idDe(req));
    volver(res, HORARIOS, { ok: 'Cierre eliminado.' });
  } catch (err) { next(err); }
});

// Feriados en que SI se trabaja (el resto de los nacionales cierra la agenda solo).
app.post(`${HORARIOS}/feriados`, requireCliente, soloCitas, puedeEditarAtencion, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.session.empresaId } });
    const abiertos = [].concat(req.body.abierto === undefined ? [] : req.body.abierto).filter((f) => T.esFecha(f));
    await prisma.empresa.update({ where: { id: empresa.id }, data: { configAgenda: { ...(empresa.configAgenda || {}), feriadosAbiertos: abiertos } } });
    volver(res, HORARIOS, { ok: 'Feriados guardados.' });
  } catch (err) { next(err); }
});

// -------- Mi equipo (invitar colaboradores, solo el dueño) --------
const { crearInvitacion, obtenerInvitacionPorToken, aceptarInvitacion } = require('./lib/services/auth');
const limitesRol = require('./lib/services/limitesRol');

app.get('/panel/equipo', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const [usuarios, invitaciones, recursos, valores] = await Promise.all([
      prisma.usuario.findMany({ where: { empresaId: req.session.empresaId }, orderBy: { createdAt: 'asc' } }),
      prisma.invitacion.findMany({ where: { empresaId: req.session.empresaId, aceptada: false }, orderBy: { createdAt: 'desc' } }),
      prisma.recurso.findMany({ where: { empresaId: req.session.empresaId, activo: true }, orderBy: { nombre: 'asc' }, select: { id: true, nombre: true, especialidad: true } }),
      planesCliente.valoresDe(req.session.empresaId),
    ]);
    res.render('cliente/equipo', {
      title: 'Mi equipo - Proshop', tituloPagina: 'Mi equipo', activo: 'equipo',
      usuarios, invitaciones, recursos, esCitas: require('./lib/services/modeloNegocio').agendaCitas(res.locals.modeloNegocio), etiquetaRol: menuPanel.etiquetaRol,
      cupo: { usados: usuarios.length + invitaciones.length, tope: planesCliente.topeNumerico(valores.limites.maxUsuarios), topeTexto: planesCliente.topeTexto(valores.limites.maxUsuarios) },
      porRol: limitesRol.estadoPorRol(usuarios, invitaciones.filter((i) => i.expiraEn > new Date()), valores.limites).filter((r) => r.rol !== 'PROFESIONAL' || res.locals.modeloNegocio === 'CITAS'),
      mensaje: req.query.ok || null, error: req.query.err || null,
      linkInvitacion: req.query.link || null, usuarioActualId: req.session.clienteId,
    });
  } catch (err) { next(err); }
});

app.post('/panel/equipo/invitar', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  const { email, rol, recursoId } = req.body || {};
  try {
    if (!email || !String(email).trim()) {
      return res.redirect('/panel/equipo?err=' + encodeURIComponent('Ingresa un correo.'));
    }
    // Un profesional solo existe en negocios de citas.
    if (rol === 'PROFESIONAL' && !require('./lib/services/modeloNegocio').agendaCitas(res.locals.modeloNegocio)) {
      return res.redirect('/panel/equipo?err=' + encodeURIComponent('El rol Profesional es para negocios que agendan citas.'));
    }
    // Tope de usuarios del plan (cuenta a los que ya estan y a las invitaciones pendientes).
    const [cantidad, pendientes, valoresPlan] = await Promise.all([
      prisma.usuario.count({ where: { empresaId: req.session.empresaId } }),
      prisma.invitacion.count({ where: { empresaId: req.session.empresaId, aceptada: false, expiraEn: { gt: new Date() } } }),
      planesCliente.valoresDe(req.session.empresaId),
    ]);
    // Limite por rol (administradores, colaboradores, cajeros, profesionales) dentro del total.
    const [usuariosRol, invitacionesRol] = await Promise.all([
      prisma.usuario.findMany({ where: { empresaId: req.session.empresaId }, select: { rol: true } }),
      prisma.invitacion.findMany({ where: { empresaId: req.session.empresaId, aceptada: false, expiraEn: { gt: new Date() } }, select: { rol: true } }),
    ]);
    const porRol = limitesRol.puedeSumar(rol, usuariosRol, invitacionesRol, valoresPlan.limites);
    if (!porRol.ok) return res.redirect('/panel/equipo?err=' + encodeURIComponent(porRol.mensaje));
    const tope = planesCliente.topeNumerico(valoresPlan.limites.maxUsuarios);
    if (cantidad + pendientes >= tope) {
      return res.redirect('/panel/equipo?err=' + encodeURIComponent(`Tu plan permite ${planesCliente.topeTexto(valoresPlan.limites.maxUsuarios)} usuario${tope === 1 ? '' : 's'} (contando las invitaciones pendientes). Para sumar más personas, cambia de plan o escríbenos.`));
    }
    const invitacion = await crearInvitacion({ empresaId: req.session.empresaId, email, rol, recursoId });
    await auditoriaSrv.registrarSinRiesgo({ empresaId: req.session.empresaId, actor: { id: req.session.clienteId }, accion: 'EQUIPO_INVITADO', entidad: 'Invitacion', entidadId: invitacion.id, detalle: { email: String(email).trim().toLowerCase(), rol: invitacion.rol || rol } });
    const link = `${req.protocol}://${req.get('host')}/invitacion/${invitacion.token}`;
    res.redirect('/panel/equipo?ok=' + encodeURIComponent('Invitación creada. Compártele este link a la persona:') + '&link=' + encodeURIComponent(link));
  } catch (err) {
    if (err.codigo === 'EMAIL_DUPLICADO' || err.codigo === 'RECURSO_INVALIDO') {
      return res.redirect('/panel/equipo?err=' + encodeURIComponent(err.message));
    }
    next(err);
  }
});

// Cambiar a qué profesional de la agenda corresponde un usuario PROFESIONAL.
app.post('/panel/equipo/:id(\\d+)/recurso', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const recurso = await prisma.recurso.findFirst({ where: { id: Number(req.body.recursoId) || 0, empresaId: req.session.empresaId, activo: true }, select: { id: true } });
    if (!recurso) return res.redirect('/panel/equipo?err=' + encodeURIComponent('Elige un profesional de la agenda.'));
    const r = await prisma.usuario.updateMany({ where: { id: Number(req.params.id), empresaId: req.session.empresaId, rol: 'PROFESIONAL' }, data: { recursoId: recurso.id } });
    res.redirect('/panel/equipo?' + (r.count ? 'ok=' + encodeURIComponent('Listo: esa persona ahora ve la agenda de ese profesional.') : 'err=' + encodeURIComponent('Esa persona no es un profesional.')));
  } catch (err) { next(err); }
});

app.post('/panel/equipo/invitaciones/:id/revocar', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const inv = await prisma.invitacion.findFirst({ where: { id: Number(req.params.id), empresaId: req.session.empresaId }, select: { id: true, email: true } });
    await prisma.invitacion.deleteMany({ where: { id: Number(req.params.id), empresaId: req.session.empresaId } });
    if (inv) await auditoriaSrv.registrarSinRiesgo({ empresaId: req.session.empresaId, actor: { id: req.session.clienteId }, accion: 'EQUIPO_INVITACION_REVOCADA', entidad: 'Invitacion', entidadId: inv.id, detalle: { email: inv.email } });
    res.redirect('/panel/equipo?ok=' + encodeURIComponent('Invitación revocada.'));
  } catch (err) { next(err); }
});

app.post('/panel/equipo/:id/eliminar', requireCliente, requireRol('OWNER'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (id === req.session.clienteId) {
      return res.redirect('/panel/equipo?err=' + encodeURIComponent('No puedes quitarte a ti mismo del equipo.'));
    }
    const quitado = await prisma.usuario.findFirst({ where: { id, empresaId: req.session.empresaId, rol: { not: 'OWNER' } }, select: { id: true, nombre: true, rol: true } });
    await prisma.usuario.deleteMany({ where: { id, empresaId: req.session.empresaId, rol: { not: 'OWNER' } } });
    if (quitado) await auditoriaSrv.registrarSinRiesgo({ empresaId: req.session.empresaId, actor: { id: req.session.clienteId }, accion: 'EQUIPO_ELIMINADO', entidad: 'Usuario', entidadId: quitado.id, detalle: { nombre: quitado.nombre, rol: quitado.rol } });
    res.redirect('/panel/equipo?ok=' + encodeURIComponent('Se quitó a la persona del equipo.'));
  } catch (err) { next(err); }
});

// Aceptar invitacion (publico, sin sesion): la persona invitada define su
// nombre y contraseña, y queda logueada directo.
app.get('/invitacion/:token', async (req, res, next) => {
  try {
    const invitacion = await obtenerInvitacionPorToken(req.params.token);
    if (!invitacion) {
      return res.status(400).render('invitacion', { title: 'Invitación - Proshop', invitacion: null, error: 'Esta invitación ya no es válida (venció o ya fue usada).' });
    }
    res.render('invitacion', { title: 'Invitación - Proshop', invitacion, error: null });
  } catch (err) { next(err); }
});

app.post('/invitacion/:token', async (req, res, next) => {
  const { nombre, password } = req.body || {};
  try {
    const invitacion = await obtenerInvitacionPorToken(req.params.token);
    if (!invitacion) {
      return res.status(400).render('invitacion', { title: 'Invitación - Proshop', invitacion: null, error: 'Esta invitación ya no es válida (venció o ya fue usada).' });
    }
    if (!nombre || !password || String(password).length < 8) {
      return res.status(400).render('invitacion', { title: 'Invitación - Proshop', invitacion, error: 'Completa tu nombre y una contraseña de al menos 8 caracteres.' });
    }

    const usuario = await aceptarInvitacion(req.params.token, { nombre, password });
    req.session.clienteId = usuario.id;
    req.session.empresaId = usuario.empresaId;
    req.session.clienteNombre = usuario.nombre;
    req.session.clienteRol = usuario.rol;
    res.redirect('/panel?ok=' + encodeURIComponent('¡Bienvenido al equipo!'));
  } catch (err) {
    if (err.codigo === 'INVITACION_INVALIDA' || err.codigo === 'EMAIL_DUPLICADO') {
      return res.status(400).render('invitacion', { title: 'Invitación - Proshop', invitacion: null, error: err.message });
    }
    next(err);
  }
});

// -------- Conectar WhatsApp (datos de Meta que registra el cliente) --------
const cripto = require('./lib/crypto');
const metaCoexistence = require('./lib/services/metaCoexistence');
const mediaEntrante = require('./lib/services/mediaEntrante');

function datosWebhook(req) {
  const host = req.get('host');
  const proto = req.protocol; // en produccion (detras de proxy) sera https
  return {
    callbackUrl: `${proto}://${host}/webhooks/whatsapp`,
    verifyToken: metaAjustes.verifyTokenSync(),
  };
}

app.get('/panel/whatsapp', requireCliente, async (req, res, next) => {
  try {
    const agente = await obtenerAgente(req.session.empresaId);
    const conexion = await prisma.conexionWhatsApp.findUnique({ where: { agenteId: agente.id } });
    const wh = datosWebhook(req);
    const ent = await metaAjustes.entorno();
    res.render('cliente/whatsapp', {
      title: 'Conectar WhatsApp - Proshop', tituloPagina: 'Conectar WhatsApp', activo: 'whatsapp',
      conexion,
      asistenteActivo: agente.estado === 'ACTIVO',
      tokenEnmascarado: conexion ? cripto.enmascarar(cripto.descifrar(conexion.tokenCifrado)) : '',
      callbackUrl: wh.callbackUrl, verifyToken: wh.verifyToken,
      coexistence: { ...metaCoexistence.configuracion(ent), parametros: metaCoexistence.parametrosParaNavegador(ent), campos: metaCoexistence.CAMPOS_WEBHOOK },
      puedeConectar: ['OWNER', 'ADMIN'].includes(req.session.clienteRol),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// Conectar el numero por COEXISTENCE (Embedded Signup de Meta): el navegador manda el codigo de Meta y el id de la cuenta de WhatsApp Business.
app.post('/panel/whatsapp/coexistence', requireCliente, requireRol('OWNER', 'ADMIN'), async (req, res) => {
  try {
    const b = req.body || {};
    const agente = await obtenerAgente(req.session.empresaId);
    const r = await metaCoexistence.conectar(agente.id, { code: b.code, wabaId: b.wabaId, phoneNumberId: b.phoneNumberId || null }, { env: await metaAjustes.entorno() });
    await auditoriaSrv.registrarSinRiesgo({ empresaId: req.session.empresaId, actor: { id: req.session.clienteId, rol: req.session.clienteRol }, accion: 'WHATSAPP_CONECTADO', entidad: 'ConexionWhatsApp', entidadId: r.conexion.id, detalle: { numero: r.numero.numero, modo: 'COEXISTENCE' } });
    res.json({ ok: true, numero: r.numero.numero, sincronizacion: r.sincronizacion, pasos: r.pasos });
  } catch (err) {
    if (err.codigo === 'META') return res.status(400).json({ ok: false, error: err.message });
    console.error('[whatsapp] error al conectar por coexistence:', err);
    res.status(500).json({ ok: false, error: 'No se pudo conectar por un problema técnico. Prueba de nuevo.' });
  }
});

// Solicitar conexion (modelo manual: Proshop la completa despues)
app.post('/panel/whatsapp/solicitar', requireCliente, async (req, res, next) => {
  const { numeroVisible } = req.body || {};
  try {
    if (!numeroVisible || !String(numeroVisible).trim()) {
      return res.redirect('/panel/whatsapp?err=' + encodeURIComponent('Ingresa tu número de WhatsApp.'));
    }
    const agente = await obtenerAgente(req.session.empresaId);
    const numero = String(numeroVisible).trim().slice(0, 20);
    const existente = await prisma.conexionWhatsApp.findUnique({ where: { agenteId: agente.id } });
    if (existente) {
      await prisma.conexionWhatsApp.update({
        where: { agenteId: agente.id },
        data: { numeroVisible: numero, estado: 'EN_PROCESO' },
      });
    } else {
      await prisma.conexionWhatsApp.create({
        data: { agenteId: agente.id, numeroVisible: numero, estado: 'EN_PROCESO' },
      });
    }
    res.redirect('/panel/whatsapp?ok=' + encodeURIComponent('¡Solicitud recibida! Estamos conectando tu número. Puede tardar unas horas.'));
  } catch (err) { next(err); }
});

// Guardar credenciales manualmente (config avanzada / self-service)
app.post('/panel/whatsapp', requireCliente, async (req, res, next) => {
  const b = req.body || {};
  try {
    const agente = await obtenerAgente(req.session.empresaId);
    const r = await whatsappCredenciales.guardarApi({ agenteId: agente.id, phoneNumberId: b.phoneNumberId, wabaId: b.wabaId, token: b.token });
    if (!r.ok) return res.redirect('/panel/whatsapp?err=' + encodeURIComponent(r.error));
    res.redirect('/panel/whatsapp?ok=' + encodeURIComponent('Datos de la API guardados.'));
  } catch (err) { next(err); }
});

// Enviar mensaje de prueba (usa la API real de WhatsApp)
app.post('/panel/whatsapp/prueba', requireCliente, async (req, res, next) => {
  try {
    const agente = await obtenerAgente(req.session.empresaId);
    const conexion = await prisma.conexionWhatsApp.findUnique({ where: { agenteId: agente.id } });
    if (!conexion || conexion.estado !== 'CONECTADO') {
      return res.redirect('/panel/whatsapp?err=' + encodeURIComponent('Tu WhatsApp aún no está conectado.'));
    }
    const wa = require('./lib/services/whatsapp');
    const destino = (conexion.numeroVisible || '').replace(/\D/g, '');
    const r = await wa.enviarTexto(conexion, destino, 'Mensaje de prueba de tu agente Proshop. ¡La conexión funciona! ✅');
    if (r.ok) {
      res.redirect('/panel/whatsapp?ok=' + encodeURIComponent('Mensaje de prueba enviado a ' + conexion.numeroVisible + '.'));
    } else {
      res.redirect('/panel/whatsapp?err=' + encodeURIComponent('No se pudo enviar: ' + r.error));
    }
  } catch (err) { next(err); }
});

// Probar conexion (consulta la Graph API)
app.post('/panel/whatsapp/probar', requireCliente, async (req, res, next) => {
  try {
    const agente = await obtenerAgente(req.session.empresaId);
    const conexion = await prisma.conexionWhatsApp.findUnique({ where: { agenteId: agente.id } });
    const wa = require('./lib/services/whatsapp');
    const r = await wa.verificarConexion(conexion);
    if (r.ok) {
      res.redirect('/panel/whatsapp?ok=' + encodeURIComponent('Conexión OK. Número verificado: ' + (r.numero || '')));
    } else {
      res.redirect('/panel/whatsapp?err=' + encodeURIComponent('La prueba falló: ' + r.error));
    }
  } catch (err) { next(err); }
});

app.post('/panel/whatsapp/eliminar', requireCliente, async (req, res, next) => {
  try {
    const agente = await obtenerAgente(req.session.empresaId);
    await prisma.conexionWhatsApp.deleteMany({ where: { agenteId: agente.id } });
    res.redirect('/panel/whatsapp?ok=' + encodeURIComponent('Número desconectado.'));
  } catch (err) { next(err); }
});

// -------- Probar el agente (chat de prueba) --------
app.get('/panel/agente', requireCliente, requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const productos = await prisma.producto.count({
      where: { empresaId: req.session.empresaId, activo: true },
    });
    const { proveedorActivo } = require('./lib/services/agente');
    res.render('cliente/agente', {
      title: 'Probar mi agente - Proshop', tituloPagina: 'Probar mi agente', activo: 'agente',
      productos, iaActiva: proveedorActivo() !== 'demo',
      // Cuanto descuenta una conversacion nueva (null = no descuenta: cuenta sin prueba o sin creditos).
      costoPrueba: await (async () => {
        const cr = require('./lib/services/creditos');
        const conPlan = await prisma.suscripcion.findUnique({ where: { empresaId: req.session.empresaId }, select: { id: true } });
        return conPlan && await cr.activoEmpresa(req.session.empresaId) ? cr.precio(cr.ACCIONES.CONVERSACION_NUEVA) : null;
      })(),
    });
  } catch (err) { next(err); }
});

// Activar el asistente desde Inicio. Con la primera activacion empieza la prueba gratis.
app.post('/panel/agente/activar', requireCliente, requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  try {
    const prueba = await require('./lib/services/onboarding').activar(req.session.empresaId);
    res.redirect('/panel?ok=' + encodeURIComponent(prueba ? '¡Tu asistente está atendiendo y tu prueba gratis empezó!' : '¡Tu asistente está atendiendo!'));
  } catch (err) {
    if (err.codigo === 'GUIA') return res.redirect('/panel?err=' + encodeURIComponent(err.message));
    next(err);
  }
});

app.post('/panel/agente/mensaje', requireCliente, requireRol('OWNER', 'ADMIN'), async (req, res, next) => {
  const { telefono, mensaje } = req.body || {};
  try {
    if (!mensaje || !String(mensaje).trim()) {
      return res.status(400).json({ ok: false, error: 'Mensaje vacío.' });
    }
    // Toma (o crea) un agente de la empresa. Probar NO lo activa.
    let agente = await prisma.agente.findFirst({ where: { empresaId: req.session.empresaId } });
    if (!agente) {
      agente = await prisma.agente.create({
        data: { empresaId: req.session.empresaId, nombre: 'Mi agente' },
      });
    }

    const r = await atenderMensaje({
      agenteId: agente.id,
      telefonoCliente: String(telefono || 'demo').slice(0, 40),
      contenido: String(mensaje).slice(0, 1000),
      baseUrl: `${req.protocol}://${req.get('host')}`,
      // Este endpoint es EXCLUSIVO del chat de prueba del panel (telefono
      // sintetico, nunca un numero real - ver comentario de atenderMensaje
      // en lib/services/conversaciones.js). Bug real: si la empresa ya tenia
      // WhatsApp conectado de verdad, las tools intentaban un envio real
      // contra ese telefono falso - ninguna foto llegaba a fotosParaMostrar
      // y el chat de prueba nunca mostraba imagenes.
      modoPrueba: true,
    });

    // Revisa si hay que avisar (plan por acabar / sin saldo). No bloquea la respuesta.
    notif.verificarAvisos(req.session.empresaId).catch((e) => console.error('verificarAvisos:', e.message));

    if (!r.ok) {
      const motivos = {
        SIN_SALDO: `Te quedaste sin ${res.locals.U.plural}. Compra un paquete para seguir probando.`,
        PERIODO_VENCIDO: 'Tu suscripción venció.',
        SIN_CREDITOS: 'Te quedaste sin créditos. Contratá un plan o pide créditos para seguir.',
        PRUEBA_REPETIDA: 'Este número de WhatsApp ya usó la prueba gratis. Contratá un plan para seguir.',
        SUSCRIPCION_INACTIVA: 'Tu suscripción no está activa.',
        LIMITE_ENSAYO: 'Llegaste al límite de mensajes de ensayo. Comienza tu prueba gratuita para seguir probando.',
      };
      return res.json({ ok: false, error: motivos[r.motivo] || 'No se pudo atender el mensaje.' });
    }
    res.json({ ok: true, respuesta: r.respuesta, cobrada: r.cobrada, demo: r.demo, fotos: r.fotos || [] });
  } catch (err) { next(err); }
});

// ==================== WEBHOOK DE WHATSAPP (mensajes reales) ====================
// Un solo endpoint recibe los mensajes de TODOS los agentes (multi-tenant):
// cada evento trae el phone_number_id de Meta, que se busca en
// ConexionWhatsApp para saber a que agente/empresa pertenece. Asi cada
// cliente de Proshop puede tener su propio numero sin webhooks separados.

// Verificacion del webhook (requerida por Meta al configurar la app).
app.get('/webhooks/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const verifyToken = metaAjustes.verifyTokenSync();

  if (mode === 'subscribe' && token === verifyToken) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// Convierte CUALQUIER tipo de mensaje entrante de WhatsApp (texto, foto,
// audio, ubicacion, o una opcion elegida de un menu interactivo) a un texto
// natural en español. Ese texto es lo unico que ve el motor de ventas: asi
// el reconocimiento de fotos, la transcripcion de audio y la ubicacion NO
// duplican el flujo de conversacion, solo alimentan la misma puerta de
// entrada que un mensaje escrito a mano.
// Manda por WhatsApp lo que armo el motor: lista, pedido de ubicacion, botones
// o texto. Si WhatsApp rechaza un mensaje interactivo (titulo demasiado largo,
// etc.) se cae a texto plano con las opciones, para que el cliente nunca se
// quede sin respuesta.
// (enviarSalidaPorWhatsApp vive en lib/services/salidaWhatsApp.js: tambien lo usa la recuperacion de mensajes pendientes)

async function interpretarMensajeEntrante(mensaje, conexion, telefonoCliente) {
  if (mensaje.text?.body?.trim()) return mensaje.text.body.trim();
  // Para el historial y el panel se devuelve el TITULO legible que toco el
  // cliente ("Calzado"), no el ID tecnico ("rubro:12"); el ID viaja aparte
  // (idBoton, ver el handler del webhook) para que el flujo determinista lo use.
  if (mensaje.interactive?.list_reply?.id) return mensaje.interactive.list_reply.title || mensaje.interactive.list_reply.id;
  if (mensaje.interactive?.button_reply?.id) return mensaje.interactive.button_reply.title || mensaje.interactive.button_reply.id;
  if (mensaje.type === 'button' && mensaje.button) return mensaje.button.text || mensaje.button.payload || null;

  if (mensaje.type === 'image' && mensaje.image?.id) {
    const media = await wa.obtenerMedia(conexion, mensaje.image.id);
    if (!media) return mensaje.image.caption?.trim() || '(el cliente envio una foto que no se pudo descargar)';

    const productos = await prisma.producto.findMany({
      where: { empresaId: conexion.agente.empresaId, activo: true },
      take: 200,
    });
    const descripcion = await analizarImagenProducto(media.buffer, media.mimeType, productos);
    const caption = mensaje.image.caption?.trim();
    const partes = [];
    if (caption) partes.push(caption);
    partes.push(descripcion ? `[Foto enviada por el cliente. Lo que se ve: ${descripcion}]` : '[El cliente envio una foto, pero no se pudo analizar su contenido]');
    return partes.join('\n');
  }

  if (mensaje.type === 'audio' && mensaje.audio?.id) {
    const media = await wa.obtenerMedia(conexion, mensaje.audio.id);
    if (!media) return '(el cliente envio un audio que no se pudo descargar; pidele amablemente que lo escriba)';

    const transcripcion = await transcribirAudio(media.buffer, media.mimeType);
    return transcripcion || '(el cliente envio un audio que no se pudo transcribir; pidele amablemente que lo escriba en texto)';
  }

  if (mensaje.type === 'location' && mensaje.location) {
    const { latitude, longitude, name, address } = mensaje.location;
    const direccionTexto = [name, address].filter(Boolean).join(' - ') || `https://www.google.com/maps?q=${latitude},${longitude}`;

    // Se guarda directo en la BD (dato estructurado real), sin depender de
    // que el modelo "entienda" coordenadas: mas confiable que un texto libre.
    await prisma.clienteFinal.upsert({
      where: { empresaId_telefono: { empresaId: conexion.agente.empresaId, telefono: telefonoCliente } },
      update: { direccionEntrega: direccionTexto, ubicacionLat: latitude, ubicacionLng: longitude },
      create: { empresaId: conexion.agente.empresaId, telefono: telefonoCliente, direccionEntrega: direccionTexto, ubicacionLat: latitude, ubicacionLng: longitude },
    });

    return `[El cliente compartio su ubicacion de entrega: ${direccionTexto}]`;
  }

  return null; // sticker, video, documento, etc.: no soportado por ahora
}

// Eventos de COEXISTENCE: lo que el dueño escribe desde la app del celular (ecos) y la sincronizacion de contactos/historial.
// En conexiones por coexistence (nuestra app de Meta) se exige la firma del webhook; las conexiones manuales usan la app de cada
// cliente (otro secreto) y siguen como siempre.
async function manejarEventoCoexistence(cambio, req) {
  const valor = cambio.value || {};
  const phoneNumberId = valor.metadata && valor.metadata.phone_number_id;
  if (!phoneNumberId) return;
  const conexion = await prisma.conexionWhatsApp.findUnique({ where: { phoneNumberId }, include: { agente: true } });
  if (!conexion || !conexion.agente) return;
  const firma = metaCoexistence.verificarFirma(req.rawBody, req.get('x-hub-signature-256'), metaAjustes.secretoAppSync());
  if (conexion.modo === 'COEXISTENCE' && !firma.ok) { console.warn(`--- webhook: firma inválida en ${cambio.field}, se ignora`); return; }
  if (cambio.field === 'smb_message_echoes') {
    const guardados = await metaCoexistence.registrarEcos(conexion.agente, metaCoexistence.leerEcos(valor), {
      yaVisto: (id) => yaProcesado(`eco:${id}`),
      emitir: (conv, payload) => { emitMensaje(conexion.agente.empresaId, payload); emitConversacion(conexion.agente.empresaId, { conversacionId: conv.id }); },
    });
    if (guardados) console.log(`--- webhook: ${guardados} mensaje(s) enviados desde la app de WhatsApp registrados (agente ${conexion.agente.id})`);
    return;
  }
  // smb_app_state_sync (contactos) e history (mensajes viejos): por ahora solo se deja constancia de que llegaron.
  const n = (valor.state_sync || valor.history || []).length;
  console.log(`--- webhook: ${cambio.field} recibido (${n} elementos) para el agente ${conexion.agente.id}`);
}

app.post('/webhooks/whatsapp', (req, res) => {
  res.sendStatus(200); // responder rapido a Meta, procesar despues

  (async () => {
    try {
      for (const cambioCoex of (req.body.entry || []).flatMap((e) => e.changes || [])) {
        if (['smb_message_echoes', 'smb_app_state_sync', 'history'].includes(cambioCoex.field)) {
          await manejarEventoCoexistence(cambioCoex, req).catch((err) => console.error('Error en evento de coexistence:', err.message));
        }
      }
      const entry = req.body.entry?.[0];
      const cambio = entry?.changes?.[0]?.value;
      const mensaje = cambio?.messages?.[0];
      if (!mensaje) return; // eventos de status (entregado/leido), ignorar
      // Meta puede reenviar el mismo mensaje: con comandos que cambian estado
      // (botones +1/Confirmar) repetirlo no es inocuo.
      if (yaProcesado(mensaje.id)) {
        console.log(`--- webhook: mensaje duplicado ignorado (${mensaje.id})`);
        return;
      }

      const phoneNumberId = cambio?.metadata?.phone_number_id;
      if (!phoneNumberId) return;

      const conexion = await prisma.conexionWhatsApp.findUnique({
        where: { phoneNumberId },
        include: { agente: true },
      });
      if (!conexion || !conexion.agente) {
        console.log(`--- webhook: no hay ningun agente conectado al phone_number_id ${phoneNumberId}`);
        return;
      }
      if (conexion.modo === 'COEXISTENCE' && !metaCoexistence.verificarFirma(req.rawBody, req.get('x-hub-signature-256'), metaAjustes.secretoAppSync()).ok) {
        console.warn('--- webhook: firma inválida en un mensaje de una conexión por coexistence, se ignora');
        return;
      }
      if (conexion.agente.estado !== 'ACTIVO') return;

      // Marca "leido" + "escribiendo..." antes de procesar - es un extra de
      // UX (el cliente ve que el mensaje llego mientras se arma la
      // respuesta), nunca debe frenar el procesamiento real si falla.
      wa.marcarLeidoYEscribiendo(conexion, mensaje.id).catch(() => {});

      const telefonoCliente = mensaje.from;

      // SOLO TEXTO: audios, fotos, videos, documentos y stickers no se descargan ni se envian a ningun modelo (costo cero); se le pide
      // al cliente que escriba. Sin conversacion abierta no se abre una (no se cobra). Reactivable con MEDIA_ENTRANTE_ACTIVA=1.
      const tipoMedia = mediaEntrante.tipoNoSoportado(mensaje);
      if (tipoMedia && !mediaEntrante.mediaActiva()) {
        const aviso = await mediaEntrante.responder({ conexion, telefono: telefonoCliente, tipo: tipoMedia });
        if (aviso.respondido && aviso.conversacionId) {
          emitMensaje(conexion.agente.empresaId, { conversacionId: aviso.conversacionId, rol: 'AGENTE', contenido: aviso.texto, createdAt: new Date() });
        }
        return;
      }
      // ID tecnico del boton/lista que toco el cliente (null si escribio texto).
      // (los botones de una plantilla llegan como mensaje tipo "button" con su payload)
      const idBoton = mensaje.interactive?.list_reply?.id || mensaje.interactive?.button_reply?.id || (mensaje.type === 'button' ? mensaje.button?.payload : null) || null;
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      await prisma.conexionWhatsApp.update({ where: { id: conexion.id }, data: { ultimoMensajeAt: new Date() } });

      // Nombre de perfil de WhatsApp (Meta lo manda en "contacts", junto a
      // "messages", en cada webhook con mensaje entrante) - se guarda para
      // mostrarlo en el panel aunque el cliente todavia no dio su nombre
      // real para el pedido. Nunca bloquea nada si falla o no viene.
      const nombrePerfil = cambio?.contacts?.[0]?.profile?.name || null;
      if (nombrePerfil) {
        prisma.clienteFinal.upsert({
          where: { empresaId_telefono: { empresaId: conexion.agente.empresaId, telefono: telefonoCliente } },
          update: { nombrePerfil },
          create: { empresaId: conexion.agente.empresaId, telefono: telefonoCliente, nombrePerfil },
        }).catch(() => {});
      }

      const texto = await interpretarMensajeEntrante(mensaje, conexion, telefonoCliente);
      if (!texto) return; // tipo de mensaje no soportado (sticker, video, documento...) o vacio

      // Se cobra y se guarda el mensaje YA (nunca se demora la parte contable).
      // Solo se demora GENERAR la respuesta, por si el cliente manda mas
      // mensajes seguidos sobre la misma idea (ver bufferMensajes.js).
      const entrada = await procesarMensajeEntrante({ agenteId: conexion.agente.id, telefonoCliente, contenido: texto, referral: mensaje.referral });

      if (!entrada.ok) {
        console.log(`--- webhook: mensaje no atendido (${entrada.motivo}) para agente ${conexion.agente.id}`);
        notif.avisarMensajeNoAtendido(conexion.agente.empresaId, entrada.motivo).catch((e) => console.error('avisarMensajeNoAtendido:', e.message));
        return;
      }

      // Empuja el mensaje del cliente al panel en vivo, sin esperar a que la
      // IA responda (asi el equipo lo ve entrar al instante).
      emitMensaje(conexion.agente.empresaId, {
        conversacionId: entrada.conversacionId, rol: 'CLIENTE', contenido: texto, createdAt: new Date(),
      });

      // Un humano del equipo tiene tomado el control de este chat: la IA no
      // contesta (el mensaje ya quedo guardado arriba, solo se salta la
      // generacion de respuesta automatica).
      if (entrada.modo === 'HUMANO') return;

      const claveCliente = `${conexion.agente.id}:${telefonoCliente}`;
      const generarYEnviar = async () => {
        const salida = await generarYRegistrarRespuesta(conexion.agente.id, telefonoCliente, entrada.conversacionId, texto, baseUrl, false, { idBoton });
        if (salida.ok && salida.respuesta) {
          // Si el backend armo lista/botones/pedido de ubicacion (flujo
          // determinista, o el bloque preemptivo de forma de pago de
          // agente.js), se manda como mensaje interactivo en vez de texto
          // plano - el cliente toca en vez de tipear, y el ID que vuelve es
          // el que espera el motor (idBoton).
          const envio = await enviarSalidaPorWhatsApp(conexion, telefonoCliente, salida);
          if (!envio.ok) {
            console.error(`--- webhook: fallo el envio por WhatsApp a ${telefonoCliente} (agente ${conexion.agente.id}): ${envio.error}`);
          }
          emitMensaje(conexion.agente.empresaId, {
            conversacionId: entrada.conversacionId, rol: 'AGENTE', contenido: salida.textoRegistro || salida.respuesta, createdAt: new Date(),
          });
        }
        notif.verificarAvisos(conexion.agente.empresaId).catch((e) => console.error('verificarAvisos:', e.message));
      };
      // Todo lo que genera/envia respuesta de ESTE cliente corre en serie
      // (clave "gen:"): un comando de boton y una respuesta de texto nunca
      // tocan el carrito a la vez ni crean un pedido doble.
      const enSerie = () => conBloqueoDeCliente(`gen:${claveCliente}`, generarYEnviar);
      if (idBoton) {
        // Un toque de boton/lista es un COMANDO (+1, Quitar, Confirmar...), no
        // texto para agrupar: se ejecuta de inmediato y sin debounce, si no el
        // segundo toque pisaria al primero (ver bufferMensajes.js).
        enSerie().catch((err) => console.error('Error generando respuesta de boton:', err));
      } else {
        encolarRespuesta(claveCliente, enSerie);
      }
    } catch (err) {
      console.error('Error procesando webhook de WhatsApp:', err);
    }
  })();
});

// ============================ PANEL ADMIN ============================
app.get('/admin/login', (req, res) => {
  if (req.session && req.session.authed) return res.redirect('/admin');
  res.render('admin/login', { title: 'Ingreso - Panel Proshop', error: null });
});

app.post('/admin/login', (req, res) => {
  const { usuario, password, recordar } = req.body || {};
  const ok = safeEqual(usuario || '', ADMIN_USER) && safeEqual(password || '', ADMIN_PASSWORD);
  if (!ok) {
    return res
      .status(401)
      .render('admin/login', { title: 'Ingreso - Panel Proshop', error: 'Usuario o contraseña incorrectos.' });
  }
  req.session.authed = true;
  req.session.usuario = ADMIN_USER;
  if (recordar === '1') req.session.cookie.maxAge = SESION_LARGA_MS;
  res.redirect('/admin');
});

app.post('/admin/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/admin/login'));
});

// Datos comunes a todas las vistas del panel (usuario y contador del menu)
app.use('/admin', (req, res, next) => {
  if (req.session && req.session.authed) {
    res.locals.usuario = req.session.usuario;
    res.locals.badgeMensajes = leads.stats().nuevos;
  }
  next();
});

// --- Resumen ---
app.get('/admin', requireAuth, async (req, res, next) => {
  try {
    const [empresas, agentes, conversaciones, planes, paquetes, suscripciones, pagos] =
      await Promise.all([
        prisma.empresa.count(),
        prisma.agente.count(),
        prisma.conversacion.count(),
        prisma.plan.count({ where: { activo: true } }),
        prisma.paquete.count(),
        prisma.suscripcion.count(),
        prisma.pago.count(),
      ]);

    res.render('admin/resumen', {
      title: 'Panel Proshop - Resumen',
      tituloPagina: 'Resumen',
      activo: 'resumen',
      stats: {
        empresas, agentes, conversaciones, planes, paquetes, suscripciones, pagos,
        mensajesNuevos: leads.stats().nuevos,
      },
    });
  } catch (err) { next(err); }
});

// --- Mensajes de contacto (leads del sitio) ---
app.get('/admin/mensajes', requireAuth, (req, res) => {
  const lista = leads.readLeads().sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
  res.render('admin/mensajes', {
    title: 'Panel Proshop - Mensajes',
    tituloPagina: 'Mensajes',
    activo: 'mensajes',
    leads: lista,
    stats: leads.stats(),
  });
});

// --- Costo real de IA (tokens que Proshop le paga a OpenAI/Anthropic) ---
// Salud de la IA: estado del cortacircuitos, ultimo error, alertas y prueba del canal de avisos.
app.get('/admin/estado-ia', requireAuth, (req, res) => {
  const salud = require('./lib/services/saludIA');
  res.render('admin/estado-ia', {
    title: 'Panel Proshop - Estado de la IA',
    tituloPagina: 'Estado de la IA',
    activo: 'estado-ia',
    salud: salud.resumen(),
    ok: req.query.ok || null,
    err: req.query.err || null,
  });
});

app.post('/admin/estado-ia/probar-alerta', requireAuth, async (req, res) => {
  const salud = require('./lib/services/saludIA');
  if (!salud.canalesConfigurados().length) {
    return res.redirect('/admin/estado-ia?err=' + encodeURIComponent('No hay ningún canal de alertas configurado (ver variables ALERTA_* en Coolify).'));
  }
  const r = await salud.alertar('prueba:' + Date.now(), '🔔 Prueba de alerta de Proshop', 'Si lees esto, los avisos de caída de la IA te van a llegar.');
  res.redirect('/admin/estado-ia?' + (r.enviada ? 'ok=' + encodeURIComponent('Alerta de prueba enviada por: ' + r.canales.join(', ')) : 'err=' + encodeURIComponent('No se pudo enviar la alerta de prueba (revisa los logs).')));
});

// Informe de costo REAL de IA (fase 2 del planning): usa el costo guardado en cada solicitud (tarifa vigente en su fecha), con fallidas, servicios,
// modelos, costo por conversacion y por mensaje, y el total en Bs con el tipo de cambio de cada dia.
const tarifasSrv = require('./lib/services/tarifasIA');
const tipoCambioSrv = require('./lib/services/tipoCambio');
app.get('/admin/costo-ia', requireAuth, async (req, res, next) => {
  try {
    const hace7 = new Date(); hace7.setHours(0, 0, 0, 0); hace7.setDate(hace7.getDate() - 6);
    const hace30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const completadas = { createdAt: { gte: hace30 }, estado: 'COMPLETADA' };
    const [total, sinTarifa, fallidas, porEmpresa, porEmpresaFallidas, porModelo, filas7, mensajesCliente, convDistintas, reintentos, porDia, tc, tarifas] = await Promise.all([
      prisma.usoIA.aggregate({ where: completadas, _sum: { costoUsd: true, promptTokens: true, completionTokens: true }, _count: true, _avg: { latenciaMs: true } }),
      prisma.usoIA.count({ where: { ...completadas, costoUsd: null } }),
      prisma.usoIA.groupBy({ by: ['error'], where: { createdAt: { gte: hace30 }, estado: 'FALLIDA' }, _count: true }),
      prisma.usoIA.groupBy({ by: ['empresaId'], where: completadas, _sum: { costoUsd: true, promptTokens: true, cachedTokens: true, completionTokens: true }, _count: true }),
      prisma.usoIA.groupBy({ by: ['empresaId'], where: { createdAt: { gte: hace30 }, estado: 'FALLIDA' }, _count: true }),
      prisma.usoIA.groupBy({ by: ['proveedor', 'modelo', 'servicio'], where: completadas, _sum: { costoUsd: true, promptTokens: true, completionTokens: true }, _count: true }),
      prisma.usoIA.findMany({ where: { createdAt: { gte: hace7 }, estado: 'COMPLETADA' }, select: { createdAt: true, costoUsd: true } }),
      prisma.mensaje.count({ where: { rol: 'CLIENTE', createdAt: { gte: hace30 } } }),
      prisma.$queryRaw`SELECT COUNT(DISTINCT "conversacionId")::int AS n FROM "usos_ia" WHERE "createdAt" >= ${hace30} AND "estado" = 'COMPLETADA' AND "servicio" = 'chat' AND "conversacionId" IS NOT NULL`,
      prisma.usoIA.aggregate({ where: { ...completadas, proposito: 'reintento_forzado' }, _sum: { costoUsd: true } }),
      prisma.$queryRaw`SELECT (("createdAt" AT TIME ZONE 'America/La_Paz')::date)::text AS dia, COALESCE(SUM("costoUsd"), 0)::float AS usd FROM "usos_ia" WHERE "createdAt" >= ${hace30} AND "estado" = 'COMPLETADA' GROUP BY 1 ORDER BY 1`,
      tipoCambioSrv.delDia(),
      tarifasSrv.listar(),
    ]);

    const costoTotal = Number(total._sum.costoUsd || 0);
    // Total en Bs: cada dia con SU tipo de cambio (no con el de hoy).
    let totalBs = 0; let diasSinCambio = 0;
    for (const d of porDia) {
      const bs = await tipoCambioSrv.usdABs(d.usd, d.dia);
      if (bs === null) diasSinCambio += 1; else totalBs += bs;
    }
    const empresas = await prisma.empresa.findMany({ where: { id: { in: porEmpresa.map((f) => f.empresaId) } }, select: { id: true, nombre: true } });
    const nombreEmpresa = new Map(empresas.map((e) => [e.id, e.nombre]));
    const fallidasPorEmpresa = new Map(porEmpresaFallidas.map((f) => [f.empresaId, f._count]));
    const filasEmpresa = porEmpresa.map((f) => ({
      empresaId: f.empresaId, nombre: nombreEmpresa.get(f.empresaId) || `Empresa #${f.empresaId}`, llamadas: f._count, fallidas: fallidasPorEmpresa.get(f.empresaId) || 0,
      promptTokens: f._sum.promptTokens || 0, cachedTokens: f._sum.cachedTokens || 0, completionTokens: f._sum.completionTokens || 0, costo: Number(f._sum.costoUsd || 0),
    })).sort((a, b) => b.costo - a.costo);
    const filasModelo = porModelo.map((m) => ({ proveedor: m.proveedor, modelo: m.modelo, servicio: m.servicio, llamadas: m._count, tokens: (m._sum.promptTokens || 0) + (m._sum.completionTokens || 0), costo: Number(m._sum.costoUsd || 0) })).sort((a, b) => b.costo - a.costo);

    const dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
    const serie = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      const fin = new Date(d); fin.setDate(fin.getDate() + 1);
      serie.push({ etiqueta: dias[d.getDay()], total: filas7.filter((x) => x.createdAt >= d && x.createdAt < fin).reduce((acc, x) => acc + Number(x.costoUsd || 0), 0) });
    }
    const nConversaciones = (convDistintas[0] && convDistintas[0].n) || 0;
    const totalFallidas = fallidas.reduce((acc, f) => acc + f._count, 0);
    res.render('admin/costo-ia', {
      title: 'Panel Proshop - Costo de IA', tituloPagina: 'Costo de IA', activo: 'costo-ia',
      stats: {
        costoTotal, totalBs, diasSinCambio, totalLlamadas: total._count, totalFallidas, sinTarifa, latenciaMs: Math.round(total._avg.latenciaMs || 0),
        llamadasPorMensaje: mensajesCliente > 0 ? total._count / mensajesCliente : 0,
        costoPorMensaje: mensajesCliente > 0 ? costoTotal / mensajesCliente : null, costoPorConversacion: nConversaciones > 0 ? costoTotal / nConversaciones : null, conversaciones: nConversaciones,
        pctReintentos: costoTotal > 0 ? Math.round((Number(reintentos._sum.costoUsd || 0) / costoTotal) * 100) : 0,
      },
      serie, empresas: filasEmpresa, modelos: filasModelo, fallidasPorTipo: fallidas.map((f) => ({ tipo: f.error || 'ERROR', n: f._count })).sort((a, b) => b.n - a.n),
      tipoCambio: tc, tarifas, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

// ---- Centro de IA: resumen de salud, fallas e historial de turnos (solo lectura) ----
const centroIA = require('./lib/services/centroIA');
const periodoIA = (v) => ([1, 7, 30, 120].includes(Number(v)) ? Number(v) : 7);
app.get('/admin/ia', requireAuth, async (req, res, next) => {
  try {
    const r = await centroIA.resumen({ dias: periodoIA(req.query.dias) });
    res.render('admin/ia', { title: 'Panel Proshop - Centro de IA', tituloPagina: 'Centro de IA', activo: 'ia', r, retencion: require('./lib/services/trazaIA').RETENCION_DIAS });
  } catch (err) { next(err); }
});
app.get('/admin/ia/turnos', requireAuth, async (req, res, next) => {
  try {
    const filtros = { dias: periodoIA(req.query.dias), resultado: req.query.resultado || '', ruta: req.query.ruta || '', empresaId: req.query.empresaId || '', soloProblemas: req.query.problemas === '1', pagina: req.query.pagina };
    const [lista, empresas] = await Promise.all([centroIA.listarTurnos(filtros), prisma.empresa.findMany({ select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } })]);
    res.render('admin/ia-turnos', { title: 'Panel Proshop - Fallas e historial de IA', tituloPagina: 'Fallas e historial', activo: 'ia-turnos', lista, filtros, empresas, RESULTADOS: centroIA.RESULTADOS, RUTAS: centroIA.RUTAS });
  } catch (err) { next(err); }
});
app.get('/admin/ia/turnos/:id(\\d+)', requireAuth, async (req, res, next) => {
  try {
    const d = await centroIA.detalleTurno(req.params.id);
    if (!d) return res.status(404).send('Turno no encontrado (puede haberse borrado por la retención de 120 días).');
    res.render('admin/ia-turno', { title: 'Panel Proshop - Turno de IA', tituloPagina: `Turno #${d.turno.id}`, activo: 'ia-turnos', ...d });
  } catch (err) { next(err); }
});

// ---- Rentabilidad por empresa: pagos confirmados (Bs) frente al costo de IA convertido a Bs ----
app.get('/admin/rentabilidad', requireAuth, async (req, res, next) => {
  try {
    const dias = [30, 60, 90, 365].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
    const r = await require('./lib/services/rentabilidad').porEmpresa({ dias });
    res.render('admin/rentabilidad', { title: 'Panel Proshop - Rentabilidad', tituloPagina: 'Rentabilidad', activo: 'rentabilidad', r, tipoCambio: await tipoCambioSrv.delDia() });
  } catch (err) { next(err); }
});

// ---- Creditos (superadmin): tarifario, comparacion en modo sombra, saldo/libro por empresa y ajustes con motivo ----
const creditosSrv = require('./lib/services/creditos');
const creditosPanelSrv = require('./lib/services/creditosPanel');
app.get('/admin/creditos', requireAuth, async (req, res, next) => {
  try {
    const [tarifario, sombra, empresas, costoReal] = await Promise.all([
      creditosSrv.tarifario(), creditosSrv.informeSombra({ dias: periodoIA(req.query.dias) }),
      prisma.empresa.findMany({ select: { id: true, nombre: true }, orderBy: { nombre: 'asc' } }),
      prisma.$queryRaw`SELECT COALESCE(SUM("costoUsd"),0)::float AS usd, COUNT(*)::int AS n FROM "usos_ia" WHERE "estado" = 'COMPLETADA' AND "servicio" = 'chat' AND "createdAt" >= ${new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)}`,
    ]);
    res.render('admin/creditos', {
      title: 'Panel Proshop - Créditos', tituloPagina: 'Créditos', activo: 'creditos', modo: creditosSrv.modo(), equivalencia: creditosSrv.EQUIVALENCIA,
      tarifario, sombra, empresas, costoRealTurno: costoReal[0] && costoReal[0].n ? costoReal[0].usd / costoReal[0].n : null,
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
app.get('/admin/creditos/historico', requireAuth, async (req, res, next) => {
  try {
    const r = await require('./lib/services/creditosHistorico').informe({ meses: Number(req.query.meses) || 6 });
    res.render('admin/creditos-historico', { title: 'Panel Proshop - Créditos: lo que habría pasado', tituloPagina: 'Créditos: histórico', activo: 'creditos', r });
  } catch (err) { next(err); }
});
app.post('/admin/creditos/tarifario', requireAuth, async (req, res, next) => {
  try {
    await creditosSrv.cambiarPrecio({ accion: req.body.accion, creditos: req.body.creditos, nota: req.body.nota });
    res.redirect('/admin/creditos?ok=' + encodeURIComponent('Precio guardado: rige desde ahora; lo ya cobrado no cambia.'));
  } catch (err) {
    if (err.codigo) return res.redirect('/admin/creditos?err=' + encodeURIComponent(err.message));
    next(err);
  }
});
app.get('/admin/creditos/empresa/:id(\\d+)', requireAuth, async (req, res, next) => {
  try {
    const d = await creditosPanelSrv.detalleEmpresa(Number(req.params.id), { pagina: req.query.pagina });
    if (!d.empresa) return res.redirect('/admin/creditos');
    res.render('admin/creditos-empresa', { title: 'Panel Proshop - Créditos de empresa', tituloPagina: `Créditos · ${d.empresa.nombre}`, activo: 'creditos', modo: creditosSrv.modo(), etqTipo: creditosPanelSrv.ETQ_TIPO, ...d, mensaje: req.query.ok || null, error: req.query.err || null });
  } catch (err) { next(err); }
});
app.post('/admin/creditos/empresa/:id(\\d+)/ajustar', requireAuth, async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    const r = await creditosSrv.ajustar({ empresaId: id, cantidad: req.body.cantidad, motivo: req.body.motivo, quien: 'Proshop (administración)' });
    await auditoriaSrv.registrarSinRiesgo({ empresaId: id, actor: { nombre: 'Proshop (administración)', rol: 'PROSHOP_ADMIN' }, accion: 'CREDITOS_AJUSTADOS', entidad: 'Creditos', detalle: { cantidad: Number(req.body.cantidad), motivo: String(req.body.motivo).slice(0, 200) } });
    if (Number(req.body.cantidad) > 0) await require('./lib/services/creditosConsumo').reiniciarAvisos(id);
    res.redirect(`/admin/creditos/empresa/${id}?ok=` + encodeURIComponent('Ajuste registrado en el libro.'));
  } catch (err) {
    if (err.codigo) return res.redirect(`/admin/creditos/empresa/${id}?err=` + encodeURIComponent(err.message));
    next(err);
  }
});

// Tipo de cambio: actualizar ahora (BCB, con respaldo) o poner un valor a mano.
// Ajustes (se usan poco, por eso no estan en la pantalla principal): tarifas de IA y tipo de cambio.
app.get('/admin/costo-ia/ajustes', requireAuth, async (req, res, next) => {
  try {
    const [tarifas, tc] = await Promise.all([tarifasSrv.listar(), tipoCambioSrv.delDia()]);
    res.render('admin/costo-ia-ajustes', { title: 'Panel Proshop - Ajustes de costos', tituloPagina: 'Ajustes de costos de IA', activo: 'costo-ia', tarifas, tipoCambio: tc, mensaje: req.query.ok || null, error: req.query.err || null });
  } catch (err) { next(err); }
});
// Detalle de una empresa: en que se fue su costo (tipo de token, para que se uso, herramientas, modelos, dias, turnos mas caros).
app.get('/admin/costo-ia/empresa/:id(\\d+)', requireAuth, async (req, res, next) => {
  try {
    const d = await require('./lib/services/costoIAEmpresa').detalle(Number(req.params.id), { dias: req.query.dias });
    if (!d) return res.redirect('/admin/costo-ia');
    res.render('admin/costo-ia-empresa', { title: 'Panel Proshop - Costo de IA de una empresa', tituloPagina: `Costo de IA · ${d.empresa.nombre}`, activo: 'costo-ia', d });
  } catch (err) { next(err); }
});
app.post('/admin/costo-ia/tipo-cambio/actualizar', requireAuth, async (req, res, next) => {
  try {
    const r = await tipoCambioSrv.actualizar();
    res.redirect('/admin/costo-ia/ajustes?' + (r.ok ? 'ok=' + encodeURIComponent(`Tipo de cambio actualizado: Bs ${dinero(r.valor)} (${r.fuente}, ${r.fecha}).`) : 'err=' + encodeURIComponent('No se pudo actualizar: ' + r.errores.join(' | '))));
  } catch (err) { next(err); }
});
app.post('/admin/costo-ia/tipo-cambio/manual', requireAuth, async (req, res, next) => {
  try {
    const f = await tipoCambioSrv.ponerManual({ valor: req.body.valor, fecha: req.body.fecha || null, nota: req.body.nota || null });
    res.redirect('/admin/costo-ia/ajustes?ok=' + encodeURIComponent(`Tipo de cambio manual guardado: Bs ${dinero(Number(f.bobPorUsd))}.`));
  } catch (err) {
    if (err.codigo === 'CAMBIO') return res.redirect('/admin/costo-ia/ajustes?err=' + encodeURIComponent(err.message));
    next(err);
  }
});
// Tarifas de IA versionadas: cambiar un precio cierra la tarifa vigente y abre la nueva (lo ya registrado no se mueve).
app.post('/admin/costo-ia/tarifas', requireAuth, async (req, res, next) => {
  try {
    await tarifasSrv.cambiar({ proveedor: req.body.proveedor, modelo: req.body.modelo, servicio: req.body.servicio, entradaUsdPorM: req.body.entradaUsdPorM, cacheUsdPorM: req.body.cacheUsdPorM, salidaUsdPorM: req.body.salidaUsdPorM, desde: req.body.desde || null, nota: req.body.nota });
    res.redirect('/admin/costo-ia/ajustes?ok=' + encodeURIComponent('Tarifa guardada: desde ahora se usa para las solicitudes nuevas.') + '#tarifas');
  } catch (err) {
    if (err.codigo === 'TARIFA') return res.redirect('/admin/costo-ia/ajustes?err=' + encodeURIComponent(err.message) + '#tarifas');
    next(err);
  }
});

// ---------- Utilidades ----------
function slugify(texto) {
  return String(texto)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'empresa';
}
function fechaInput(d) {
  return d ? new Date(d).toISOString().slice(0, 10) : '';
}
// Agrega el consumo calculado a una lista de empresas
async function conConsumo(lista) {
  return Promise.all(
    lista.map(async (e) => ({
      ...e,
      consumo: e.suscripcion ? await obtenerEstadoConsumo(e.suscripcion.id) : null,
    }))
  );
}

// ============ REGISTRADOS (empresas cliente) - CRUD ============
app.get('/admin/registrados', requireAuth, async (req, res, next) => {
  try {
    const lista = await prisma.empresa.findMany({
      include: { suscripcion: { include: { plan: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const empresas = await conConsumo(lista);
    const activos = empresas.filter(
      (e) => e.suscripcion && ['ACTIVA', 'PRUEBA'].includes(e.suscripcion.estado)
    ).length;

    res.render('admin/registrados', {
      title: 'Panel Proshop - Registrados',
      tituloPagina: 'Registrados',
      activo: 'registrados',
      empresas,
      stats: { total: empresas.length, activos, inactivos: empresas.length - activos },
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// ---- Clientes: alta, edicion y PLAN (se asigna una plantilla, se copia, y el cliente se rige por su copia) ----
const duracionDeForm = (body) => (
  body.meses === 'personalizada' || (!body.meses && body.fechaFin)
    ? { fechaFin: body.fechaFin ? new Date(`${body.fechaFin}T23:59:59Z`) : null }
    : body.meses === 'dias' ? { dias: Number(body.dias) || 0 } : { meses: Number(body.meses) || null }
);
const planesParaAsignar = () => prisma.plan.findMany({ where: { activo: true }, orderBy: [{ oculto: 'asc' }, { orden: 'asc' }] });

async function renderClienteForm(res, { empresa = null, error = null, mensaje = null, status = 200 } = {}) {
  const planes = await planesParaAsignar();
  const valores = empresa ? await planesCliente.valoresDe(empresa.id) : null;
  const consumo = empresa && empresa.suscripcion ? await obtenerEstadoConsumo(empresa.suscripcion.id) : null;
  res.status(status).render('admin/registrado-form', {
    title: empresa ? 'Editar empresa' : 'Agregar empresa', tituloPagina: empresa ? 'Editar empresa' : 'Agregar empresa', activo: 'registrados',
    empresa, planes, error, mensaje, valores, consumo,
    nombresModulo: planesCliente.NOMBRES_MODULO, topeTexto: planesCliente.topeTexto,
  });
}

app.get('/admin/registrados/nuevo', requireAuth, async (req, res, next) => {
  try { await renderClienteForm(res); } catch (err) { next(err); }
});

app.post('/admin/registrados', requireAuth, async (req, res, next) => {
  const { nombre, planId, marca } = req.body || {};
  try {
    if (!nombre || !planId) return await renderClienteForm(res, { error: 'El nombre y el plan son obligatorios.', status: 400 });
    let slug = slugify(nombre);
    if (await prisma.empresa.findUnique({ where: { slug } })) slug = `${slug}-${Date.now().toString(36)}`;
    const empresa = await prisma.empresa.create({
      data: { nombre: String(nombre).trim().slice(0, 120), slug, marca: marca ? String(marca).trim().slice(0, 120) : null },
    });
    try {
      await planesCliente.asignarPlan(empresa.id, Number(planId), duracionDeForm(req.body));
    } catch (err) {
      if (!err.codigo) throw err;
      await prisma.empresa.delete({ where: { id: empresa.id } }); // no queda un cliente sin plan por un dato mal cargado
      return await renderClienteForm(res, { error: err.message, status: 400 });
    }
    res.redirect('/admin/registrados?ok=' + encodeURIComponent('Empresa creada correctamente.'));
  } catch (err) { next(err); }
});

app.get('/admin/registrados/:id/editar', requireAuth, async (req, res, next) => {
  try {
    const empresa = await prisma.empresa.findUnique({ where: { id: Number(req.params.id) }, include: { suscripcion: true } });
    if (!empresa) return res.redirect('/admin/registrados');
    await renderClienteForm(res, { empresa, mensaje: req.query.ok || null, error: req.query.err || null });
  } catch (err) { next(err); }
});

app.post('/admin/registrados/:id', requireAuth, async (req, res, next) => {
  const id = Number(req.params.id);
  const { nombre, estado, marca } = req.body || {};
  try {
    await prisma.empresa.update({
      where: { id },
      data: { nombre: String(nombre).trim().slice(0, 120), marca: marca ? String(marca).trim().slice(0, 120) : null },
    });
    if (['PRUEBA', 'ACTIVA', 'MOROSA', 'CANCELADA'].includes(estado)) {
      await prisma.suscripcion.updateMany({ where: { empresaId: id }, data: { estado } });
    }
    res.redirect('/admin/registrados?ok=' + encodeURIComponent('Cambios guardados.'));
  } catch (err) { next(err); }
});

// Acciones de plan: devuelven al mismo formulario con el resultado.
const accionPlan = (okTexto, fn, accionAuditoria = 'PLAN_EDITADO') => async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    await fn(id, req.body || {});
    const sub = await prisma.suscripcion.findUnique({ where: { empresaId: id }, select: { planNombre: true, planFin: true } });
    await auditoriaSrv.registrarSinRiesgo({
      empresaId: id, actor: { nombre: 'Proshop (administración)', rol: 'PROSHOP_ADMIN' }, accion: accionAuditoria, entidad: 'Suscripcion',
      detalle: { plan: sub && sub.planNombre, hasta: sub && sub.planFin ? sub.planFin.toISOString().slice(0, 10) : null },
    });
    res.redirect(`/admin/registrados/${id}/editar?ok=` + encodeURIComponent(okTexto));
  } catch (err) {
    if (err.codigo === 'PLAN') return res.redirect(`/admin/registrados/${id}/editar?err=` + encodeURIComponent(err.message));
    next(err);
  }
};
app.post('/admin/registrados/:id/plan', requireAuth, accionPlan('Plan asignado: se copiaron sus valores y empieza hoy.', (id, b) => planesCliente.asignarPlan(id, Number(b.planId), duracionDeForm(b)), 'PLAN_ASIGNADO'));
app.post('/admin/registrados/:id/renovar', requireAuth, accionPlan('Plan renovado.', (id, b) => planesCliente.renovar(id, duracionDeForm(b)), 'PLAN_RENOVADO'));
app.post('/admin/registrados/:id/valores', requireAuth, accionPlan('Valores de este cliente guardados.', (id, b) => planesCliente.editarCopia(id, {
  modulos: [].concat(b.modulos || []), ilimitado: b.ilimitado === '1',
  convIncluidas: b.convIncluidas, maxProductos: b.maxProductos, maxUsuarios: b.maxUsuarios,
  maxAdmins: b.maxAdmins, maxStaff: b.maxStaff, maxCajeros: b.maxCajeros, maxProfesionales: b.maxProfesionales,
  maxMensajesPropios: b.maxMensajesPropios, maxServicios: b.maxServicios, maxCitasMes: b.maxCitasMes,
})));

// Atajo de un click para MOROSA/CANCELADA: mismo POST de edicion de arriba,
// pero sin tener que abrir el formulario completo (pedido explicito: hacer
// mas visible la reactivacion, que hoy esta perdida dentro del form).
app.post('/admin/registrados/:id/reactivar', requireAuth, async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    await planesCliente.renovar(id, 1);
    await prisma.suscripcion.update({ where: { empresaId: id }, data: { estado: 'ACTIVA' } });
    res.redirect('/admin/registrados?ok=' + encodeURIComponent('Suscripción reactivada por 1 mes.'));
  } catch (err) { next(err); }
});

// Simula conversaciones entrantes para verificar el consumo desde el panel.
app.post('/admin/registrados/:id/simular', requireAuth, async (req, res, next) => {
  try {
    const empresaId = Number(req.params.id);
    const cantidad = Math.min(Math.max(parseInt(req.body.cantidad, 10) || 1, 1), 500);

    const empresa = await prisma.empresa.findUnique({
      where: { id: empresaId },
      include: { agentes: true, suscripcion: true },
    });
    if (!empresa || !empresa.suscripcion) {
      return res.redirect('/admin/registrados?ok=' +
        encodeURIComponent('Esa empresa no tiene suscripción.'));
    }

    // Asegura que exista un agente ACTIVO que pueda atender
    let agente = empresa.agentes[0];
    if (!agente) {
      agente = await prisma.agente.create({
        data: { empresaId, nombre: `Agente de ${empresa.nombre}`, estado: 'ACTIVO' },
      });
    } else if (agente.estado !== 'ACTIVO') {
      agente = await prisma.agente.update({ where: { id: agente.id }, data: { estado: 'ACTIVO' } });
    }

    const marca = Date.now().toString().slice(-6);
    let plan = 0, extra = 0, bloqueadas = 0;

    for (let i = 1; i <= cantidad; i++) {
      const r = await procesarMensajeEntrante({
        agenteId: agente.id,
        telefonoCliente: `5917${marca}${String(i).padStart(3, '0')}`,
        contenido: 'Mensaje de prueba (simulación)',
      });
      if (!r.ok) bloqueadas++;
      else if (r.origen === 'EXTRA') extra++;
      else plan++;
    }

    const detalle = [];
    if (plan) detalle.push(`${plan} del plan`);
    if (extra) detalle.push(`${extra} de paquetes`);
    if (bloqueadas) detalle.push(`${bloqueadas} bloqueadas por falta de saldo`);
    const msg = `Simuladas ${cantidad} conversaciones: ${detalle.join(' · ')}`;

    res.redirect('/admin/registrados?ok=' + encodeURIComponent(msg));
  } catch (err) { next(err); }
});

app.post('/admin/registrados/:id/eliminar', requireAuth, async (req, res, next) => {
  try {
    await prisma.empresa.delete({ where: { id: Number(req.params.id) } });
    res.redirect('/admin/registrados?ok=' + encodeURIComponent('Empresa eliminada.'));
  } catch (err) { next(err); }
});

// ============ ACTIVOS ============
app.get('/admin/activos', requireAuth, async (req, res, next) => {
  try {
    const lista = await prisma.empresa.findMany({
      where: { suscripcion: { estado: { in: ['ACTIVA', 'PRUEBA'] } } },
      include: { suscripcion: { include: { plan: true } } },
      orderBy: { nombre: 'asc' },
    });
    const empresas = await conConsumo(lista);
    res.render('admin/activos', {
      title: 'Panel Proshop - Activos', tituloPagina: 'Activos', activo: 'activos',
      empresas,
      stats: {
        activos: empresas.length,
        convDisponibles: empresas.reduce((s, e) => s + (e.consumo ? e.consumo.totalDisponible : 0), 0),
        alLimite: empresas.filter((e) => e.consumo && e.consumo.porcentajeUsado >= 80).length,
      },
    });
  } catch (err) { next(err); }
});

// ============ REGISTRO DE PAQUETES (compras) - CRUD ============
app.get('/admin/compras', requireAuth, async (req, res, next) => {
  try {
    const [compras, empresas] = await Promise.all([
      prisma.compraPaquete.findMany({
        include: { empresa: true, paquete: true },
        orderBy: { fechaCompra: 'desc' },
      }),
      prisma.empresa.findMany({ orderBy: { nombre: 'asc' } }),
    ]);
    const en7dias = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    res.render('admin/compras', {
      title: 'Panel Proshop - Registro de paquetes',
      tituloPagina: 'Registro de paquetes', activo: 'compras',
      compras, empresas,
      stats: {
        total: compras.length,
        saldoTotal: compras
          .filter((c) => c.estado === 'ACTIVA')
          .reduce((s, c) => s + (c.cantidad - c.consumidas), 0),
        porVencer: compras.filter(
          (c) => c.estado === 'ACTIVA' && c.fechaRenovacion <= en7dias
        ).length,
      },
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// Enviar un aviso manual (notificacion con campanita) a un cliente
app.post('/admin/notificaciones', requireAuth, async (req, res, next) => {
  const { empresaId, titulo, mensaje, conBotones } = req.body || {};
  try {
    if (!empresaId || !mensaje) {
      return res.redirect('/admin/compras?ok=' + encodeURIComponent('Falta el cliente o el mensaje.'));
    }
    await notif.crear(Number(empresaId), {
      titulo: titulo ? String(titulo).slice(0, 120) : 'Aviso de Proshop',
      mensaje: String(mensaje).slice(0, 500),
      tipo: 'MANUAL',
      conBotones: conBotones === '1',
    });
    res.redirect('/admin/compras?ok=' + encodeURIComponent('Aviso enviado al cliente. Le aparecerá en su campanita.'));
  } catch (err) { next(err); }
});

app.get('/admin/compras/nueva', requireAuth, async (req, res, next) => {
  try {
    const [empresas, paquetes] = await Promise.all([
      prisma.empresa.findMany({ orderBy: { nombre: 'asc' } }),
      prisma.paquete.findMany({ where: { activo: true }, orderBy: { cantidad: 'asc' } }),
    ]);
    res.render('admin/compra-form', {
      title: 'Registrar compra', tituloPagina: 'Registrar compra', activo: 'compras',
      compra: null, empresas, paquetes, error: null,
      fechaRenovacionValor: fechaInput(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
  } catch (err) { next(err); }
});

app.post('/admin/compras', requireAuth, async (req, res, next) => {
  const { empresaId, paqueteId, cantidad, precioUsd, fechaRenovacion, nota } = req.body || {};
  try {
    const cant = parseInt(cantidad, 10);
    if (!empresaId || !Number.isInteger(cant) || cant <= 0) {
      const [empresas, paquetes] = await Promise.all([
        prisma.empresa.findMany({ orderBy: { nombre: 'asc' } }),
        prisma.paquete.findMany({ where: { activo: true }, orderBy: { cantidad: 'asc' } }),
      ]);
      return res.status(400).render('admin/compra-form', {
        title: 'Registrar compra', tituloPagina: 'Registrar compra', activo: 'compras',
        compra: null, empresas, paquetes,
        error: 'Selecciona un cliente e indica una cantidad válida de conversaciones.',
        fechaRenovacionValor: fechaRenovacion || '',
      });
    }

    await registrarCompraPaquete({
      empresaId: Number(empresaId),
      paqueteId: paqueteId ? Number(paqueteId) : undefined,
      cantidad: cant,
      precioUsd: precioUsd ? Number(precioUsd) : 0,
      fechaRenovacion: fechaRenovacion ? new Date(fechaRenovacion) : undefined,
      nota: nota ? String(nota).slice(0, 200) : undefined,
    });
    res.redirect('/admin/compras?ok=' + encodeURIComponent('Compra registrada correctamente.'));
  } catch (err) { next(err); }
});

app.get('/admin/compras/:id/editar', requireAuth, async (req, res, next) => {
  try {
    const compra = await prisma.compraPaquete.findUnique({ where: { id: Number(req.params.id) } });
    if (!compra) return res.redirect('/admin/compras');
    const [empresas, paquetes] = await Promise.all([
      prisma.empresa.findMany({ orderBy: { nombre: 'asc' } }),
      prisma.paquete.findMany({ where: { activo: true }, orderBy: { cantidad: 'asc' } }),
    ]);
    res.render('admin/compra-form', {
      title: 'Editar compra', tituloPagina: 'Editar compra', activo: 'compras',
      compra, empresas, paquetes, error: null,
      fechaRenovacionValor: fechaInput(compra.fechaRenovacion),
    });
  } catch (err) { next(err); }
});

app.post('/admin/compras/:id', requireAuth, async (req, res, next) => {
  const { empresaId, paqueteId, cantidad, precioUsd, fechaRenovacion, nota, consumidas } = req.body || {};
  try {
    const cant = parseInt(cantidad, 10);
    const usadas = Math.max(0, Math.min(parseInt(consumidas, 10) || 0, cant));
    await prisma.compraPaquete.update({
      where: { id: Number(req.params.id) },
      data: {
        empresaId: Number(empresaId),
        paqueteId: paqueteId ? Number(paqueteId) : null,
        cantidad: cant,
        consumidas: usadas,
        precioUsd: precioUsd ? Number(precioUsd) : 0,
        fechaRenovacion: new Date(fechaRenovacion),
        nota: nota ? String(nota).slice(0, 200) : null,
        estado: usadas >= cant ? 'AGOTADA' : 'ACTIVA',
      },
    });
    res.redirect('/admin/compras?ok=' + encodeURIComponent('Compra actualizada.'));
  } catch (err) { next(err); }
});

app.post('/admin/compras/:id/eliminar', requireAuth, async (req, res, next) => {
  try {
    await prisma.compraPaquete.delete({ where: { id: Number(req.params.id) } });
    res.redirect('/admin/compras?ok=' + encodeURIComponent('Registro eliminado.'));
  } catch (err) { next(err); }
});

// --- Conexiones de WhatsApp (Proshop las conecta manualmente) ---
app.get('/admin/conexiones', requireAuth, async (req, res, next) => {
  try {
    const conexiones = await prisma.conexionWhatsApp.findMany({
      include: { agente: { include: { empresa: true } } },
      orderBy: [{ estado: 'asc' }, { createdAt: 'desc' }],
    });
    res.render('admin/conexiones', {
      title: 'Panel Proshop - Conexiones', tituloPagina: 'Conexiones WhatsApp', activo: 'conexiones',
      conexiones,
      stats: {
        total: conexiones.length,
        enProceso: conexiones.filter((c) => c.estado !== 'CONECTADO').length,
        conectadas: conexiones.filter((c) => c.estado === 'CONECTADO').length,
      },
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

app.post('/admin/conexiones/:id', requireAuth, async (req, res, next) => {
  const { numeroVisible, phoneNumberId, wabaId, token, conectado } = req.body || {};
  try {
    const id = Number(req.params.id);
    const actual = await prisma.conexionWhatsApp.findUnique({ where: { id } });
    if (!actual) return res.redirect('/admin/conexiones');

    const datos = {
      numeroVisible: numeroVisible ? String(numeroVisible).trim().slice(0, 20) : null,
      phoneNumberId: phoneNumberId ? String(phoneNumberId).trim().slice(0, 60) : null,
      wabaId: wabaId ? String(wabaId).trim().slice(0, 60) : null,
      estado: conectado === '1' ? 'CONECTADO' : 'EN_PROCESO',
      verificado: conectado === '1',
    };
    if (token && String(token).trim()) {
      datos.tokenCifrado = cripto.cifrar(String(token).trim());
    }
    await prisma.conexionWhatsApp.update({ where: { id }, data: datos });
    res.redirect('/admin/conexiones?ok=' + encodeURIComponent('Conexión actualizada.'));
  } catch (err) { next(err); }
});

app.post('/admin/conexiones/:id/eliminar', requireAuth, async (req, res, next) => {
  try {
    await prisma.conexionWhatsApp.delete({ where: { id: Number(req.params.id) } });
    res.redirect('/admin/conexiones?ok=' + encodeURIComponent('Conexión eliminada.'));
  } catch (err) { next(err); }
});

// --- Usuarios y planes ---
app.get('/admin/usuarios', requireAuth, async (req, res, next) => {
  try {
    const usuarios = await prisma.usuario.findMany({
      where: { rol: { not: 'PROSHOP_ADMIN' } },
      include: { empresa: { include: { suscripcion: { include: { plan: true } } } } },
      orderBy: { createdAt: 'desc' },
    });
    const conPlan = usuarios.filter((u) => u.empresa && u.empresa.suscripcion).length;
    const dePago = usuarios.filter(
      (u) => u.empresa && u.empresa.suscripcion && Number(u.empresa.suscripcion.plan.mensualidadUsd ?? u.empresa.suscripcion.plan.mensualidadBs) > 0
    ).length;
    res.render('admin/usuarios', {
      title: 'Panel Proshop - Usuarios', tituloPagina: 'Usuarios', activo: 'usuarios',
      usuarios, stats: { total: usuarios.length, conPlan, dePago },
    });
  } catch (err) { next(err); }
});

// --- Seguimiento de mensajes (conversaciones restantes por cliente) ---
app.get('/admin/seguimiento', requireAuth, async (req, res, next) => {
  try {
    const empresas = await prisma.empresa.findMany({
      where: { suscripcion: { isNot: null } },
      include: {
        suscripcion: { include: { plan: true } },
        comprasPaquete: { orderBy: { fechaCompra: 'desc' } },
      },
      orderBy: { nombre: 'asc' },
    });

    const filas = await Promise.all(
      empresas.map(async (e) => ({
        empresa: e,
        plan: e.suscripcion.plan,
        suscripcion: e.suscripcion,
        consumo: await obtenerEstadoConsumo(e.suscripcion.id),
        paquetes: e.comprasPaquete.filter((c) => c.estado !== 'VENCIDA'),
      }))
    );

    res.render('admin/seguimiento', {
      title: 'Panel Proshop - Seguimiento', tituloPagina: 'Seguimiento de mensajes', activo: 'seguimiento',
      filas,
      stats: {
        clientes: filas.length,
        totalDisponible: filas.reduce((s, f) => s + f.consumo.totalDisponible, 0),
        sinSaldo: filas.filter((f) => f.consumo.totalDisponible === 0).length,
      },
    });
  } catch (err) { next(err); }
});

// --- Empresas cliente ---
app.get('/admin/empresas', requireAuth, async (req, res, next) => {
  try {
    const lista = await prisma.empresa.findMany({
      include: { suscripcion: { include: { plan: true } } },
      orderBy: { createdAt: 'desc' },
    });
    // Calcula el consumo de cada empresa que tenga suscripcion
    const empresas = await Promise.all(
      lista.map(async (e) => ({
        ...e,
        consumo: e.suscripcion ? await obtenerEstadoConsumo(e.suscripcion.id) : null,
      }))
    );
    res.render('admin/empresas', {
      title: 'Panel Proshop - Empresas',
      tituloPagina: 'Empresas',
      activo: 'empresas',
      empresas,
    });
  } catch (err) { next(err); }
});

// --- Agentes ---
app.get('/admin/agentes', requireAuth, async (req, res, next) => {
  try {
    const agentes = await prisma.agente.findMany({
      include: { empresa: true, conexion: true, _count: { select: { conversaciones: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.render('admin/agentes', {
      title: 'Panel Proshop - Agentes',
      tituloPagina: 'Agentes',
      activo: 'agentes',
      agentes,
    });
  } catch (err) { next(err); }
});

// --- Planes ---
// Muestra TODOS los planes (activos e inactivos): esta es la pantalla de
// gestion, no la vitrina publica (esa sigue filtrando por activo en "/").
// Precio y creditos de cada modulo del plan a medida (superadmin).
app.get('/admin/modulos', requireAuth, async (req, res, next) => {
  try {
    res.render('admin/modulos', { title: 'Módulos - Proshop', tituloPagina: 'Módulos', activo: 'modulos', ...(await planModulos.combinaciones()), mensaje: req.query.ok || null, error: req.query.err || null });
  } catch (err) { next(err); }
});
app.post('/admin/modulos/:codigo', requireAuth, async (req, res, next) => {
  try {
    await planModulos.guardarPrecio(req.params.codigo, req.body || {});
    res.redirect('/admin/modulos?ok=' + encodeURIComponent('Precio guardado.'));
  } catch (err) {
    if (err.codigo === 'SOLICITUD') return res.redirect('/admin/modulos?err=' + encodeURIComponent(err.message));
    next(err);
  }
});

// ---- Base de conocimiento del asistente (superadmin)
const FORM_CONOCIMIENTO = 'admin/asistente-form';
const datosFormulario = (body = {}) => ({
  id: body.id ? Number(body.id) : null,
  titulo: body.titulo || '',
  palabras: String(body.palabras || '').split(',').map((p) => p.trim()).filter(Boolean),
  respuesta: body.respuesta || '',
  artefacto: body.artefacto || null,
  activo: body.activo === '1',
  orden: Number(body.orden) || 0,
});

app.get('/admin/asistente', requireAuth, async (req, res, next) => {
  try {
    res.render('admin/asistente', {
      title: 'Asistente - Proshop', tituloPagina: 'Asistente del negocio', activo: 'asistente',
      entradas: await asistenteConocimiento.listar(), tipos: asistenteConocimiento.TIPOS,
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.get('/admin/asistente/nueva', requireAuth, (req, res) => {
  res.render(FORM_CONOCIMIENTO, { title: 'Nueva entrada - Proshop', tituloPagina: 'Asistente del negocio', activo: 'asistente', e: { activo: true, orden: 0, palabras: [] }, tipos: asistenteConocimiento.TIPOS, error: null });
});

app.get('/admin/asistente/:id(\\d+)', requireAuth, async (req, res, next) => {
  try {
    const e = (await asistenteConocimiento.listar()).find((x) => x.id === Number(req.params.id));
    if (!e) return res.redirect('/admin/asistente?err=' + encodeURIComponent('Esa entrada no existe.'));
    res.render(FORM_CONOCIMIENTO, { title: 'Editar entrada - Proshop', tituloPagina: 'Asistente del negocio', activo: 'asistente', e, tipos: asistenteConocimiento.TIPOS, error: null });
  } catch (err) { next(err); }
});

const guardarConocimiento = async (req, res, next) => {
  const datos = datosFormulario({ ...req.body, id: req.params.id });
  try {
    await asistenteConocimiento.guardar(datos.id, { ...datos, id: undefined });
    res.redirect('/admin/asistente?ok=' + encodeURIComponent('Entrada guardada.'));
  } catch (err) {
    if (err.codigo === 'CONOCIMIENTO') {
      return res.status(400).render(FORM_CONOCIMIENTO, { title: 'Asistente - Proshop', tituloPagina: 'Asistente del negocio', activo: 'asistente', e: datos, tipos: asistenteConocimiento.TIPOS, error: err.message });
    }
    next(err);
  }
};
app.post('/admin/asistente', requireAuth, guardarConocimiento);
app.post('/admin/asistente/:id(\\d+)', requireAuth, guardarConocimiento);

app.post('/admin/asistente/:id(\\d+)/activo', requireAuth, async (req, res, next) => {
  try {
    const e = (await asistenteConocimiento.listar()).find((x) => x.id === Number(req.params.id));
    if (!e) return res.redirect('/admin/asistente?err=' + encodeURIComponent('Esa entrada no existe.'));
    await asistenteConocimiento.guardar(e.id, { ...e, activo: !e.activo });
    res.redirect('/admin/asistente?ok=' + encodeURIComponent(e.activo ? 'Entrada apagada.' : 'Entrada activada.'));
  } catch (err) { next(err); }
});

// ---- Coexistence de WhatsApp (superadmin): app de Meta y verify token
app.get('/admin/meta', requireAuth, async (req, res, next) => {
  try {
    res.render('admin/meta', { title: 'Coexistence - Proshop', tituloPagina: 'Coexistence de WhatsApp', activo: 'meta', vista: await metaAjustes.vista(), mensaje: req.query.ok || null, error: req.query.err || null });
  } catch (err) { next(err); }
});

app.post('/admin/meta', requireAuth, async (req, res, next) => {
  try {
    await metaAjustes.guardar(req.body || {});
    res.redirect('/admin/meta?ok=' + encodeURIComponent('Configuración guardada.'));
  } catch (err) {
    if (err.codigo !== 'AJUSTES') return next(err);
    res.status(400).render('admin/meta', { title: 'Coexistence - Proshop', tituloPagina: 'Coexistence de WhatsApp', activo: 'meta', vista: await metaAjustes.vista(), mensaje: null, error: err.message });
  }
});

app.get('/admin/planes', requireAuth, async (req, res, next) => {
  try {
    const planes = await prisma.plan.findMany({ orderBy: { orden: 'asc' } });
    res.render('admin/planes', {
      title: 'Panel Proshop - Planes',
      tituloPagina: 'Planes',
      activo: 'planes',
      planes,
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

app.get('/admin/planes/nuevo', requireAuth, (req, res) => {
  res.render('admin/plan-form', {
    title: 'Nuevo plan - Proshop', tituloPagina: 'Nuevo plan', activo: 'planes',
    plan: null, error: null,
  });
});

function datosPlanDesdeForm(body) {
  // Los *Usd son opcionales (default para paises "extra" sin precio propio):
  // si el campo viene vacio, se guarda null, NO 0 (0 se mostraria como
  // "gratis" a cualquier pais sin configurar, que no es lo que se quiere).
  const usdOpcional = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : Number(v));
  return {
    codigo: String(body.codigo || '').trim().toUpperCase().slice(0, 30),
    nombre: String(body.nombre || '').trim().slice(0, 80),
    mensualidadBs: Number(body.mensualidadBs) || 0,
    implementacionBs: Number(body.implementacionBs) || 0,
    primerPagoBs: Number(body.primerPagoBs) || 0,
    mensualidadUsd: usdOpcional(body.mensualidadUsd),
    implementacionUsd: usdOpcional(body.implementacionUsd),
    primerPagoUsd: usdOpcional(body.primerPagoUsd),
    convIncluidas: parseInt(body.convIncluidas, 10) || 0,
    creditosMes: body.creditosMes === undefined || String(body.creditosMes).trim() === '' ? null : Math.max(0, parseInt(body.creditosMes, 10) || 0),
    maxProductos: parseInt(body.maxProductos, 10) || 0,
    maxUsuarios: parseInt(body.maxUsuarios, 10) || 1,
    maxAdmins: limitesRol.leerTope(body.maxAdmins, 'Administradores'),
    maxStaff: limitesRol.leerTope(body.maxStaff, 'Colaboradores'),
    maxCajeros: limitesRol.leerTope(body.maxCajeros, 'Cajeros'),
    maxProfesionales: limitesRol.leerTope(body.maxProfesionales, 'Profesionales'),
    maxServicios: parseInt(body.maxServicios, 10) || 10,
    maxCitasMes: parseInt(body.maxCitasMes, 10) || 200,
    maxMensajesPropios: Number.isFinite(parseInt(body.maxMensajesPropios, 10)) ? parseInt(body.maxMensajesPropios, 10) : 30,
    modeloIa: String(body.modeloIa || 'claude-haiku-4-5').trim().slice(0, 60),
    marcaBlanca: body.marcaBlanca === '1',
    // Modulos que incluye (Agente siempre), plan oculto (solo superadmin) y acceso total sin topes.
    modulos: [...new Set(['AGENTE', ...[].concat(body.modulos || []).map(String).filter((m) => planesCliente.MODULOS.includes(m))])],
    oculto: body.oculto === '1',
    ilimitado: body.ilimitado === '1',
    recomendado: body.recomendado === '1',
    orden: parseInt(body.orden, 10) || 0,
    features: (body.features || '').split('\n').map((f) => f.trim()).filter(Boolean),
    categoria: String(body.categoria || '').toUpperCase() === 'EMPRESARIAL' ? 'EMPRESARIAL' : 'PERSONAL',
  };
}

// Se cobra en dolares. Las columnas en Bs se guardan solo como referencia, al cambio oficial del dia.
async function completarBs(datos) {
  for (const campo of ['mensualidad', 'implementacion', 'primerPago']) {
    const usd = datos[`${campo}Usd`];
    if (usd !== null) datos[`${campo}Bs`] = (await tipoCambioSrv.usdABs(usd)) ?? datos[`${campo}Bs`];
  }
  return datos;
}

app.post('/admin/planes', requireAuth, async (req, res, next) => {
  try {
    const datos = await completarBs(datosPlanDesdeForm(req.body || {}));
    if (!datos.codigo || !datos.nombre) {
      return res.status(400).render('admin/plan-form', {
        title: 'Nuevo plan - Proshop', tituloPagina: 'Nuevo plan', activo: 'planes',
        plan: req.body, error: 'El código y el nombre son obligatorios.',
      });
    }
    await prisma.plan.create({ data: datos });
    res.redirect('/admin/planes?ok=' + encodeURIComponent('Plan creado.'));
  } catch (err) {
    if (err.code === 'P2002') {
      return res.status(400).render('admin/plan-form', {
        title: 'Nuevo plan - Proshop', tituloPagina: 'Nuevo plan', activo: 'planes',
        plan: req.body, error: 'Ya existe un plan con ese código.',
      });
    }
    next(err);
  }
});

app.get('/admin/planes/:id/editar', requireAuth, async (req, res, next) => {
  try {
    const [plan, todasCaracteristicas] = await Promise.all([
      prisma.plan.findUnique({
        where: { id: Number(req.params.id) },
        include: { preciosPais: { orderBy: { pais: 'asc' } }, caracteristicas: true },
      }),
      prisma.caracteristica.findMany({ orderBy: { orden: 'asc' } }),
    ]);
    if (!plan) return res.redirect('/admin/planes');
    const idsIncluidas = new Set(plan.caracteristicas.filter((pc) => pc.incluida).map((pc) => pc.caracteristicaId));
    res.render('admin/plan-form', {
      title: 'Editar plan - Proshop', tituloPagina: 'Editar plan', activo: 'planes',
      plan, error: null, mensaje: req.query.ok || null, errorPrecioPais: req.query.err || null,
      todasCaracteristicas, idsIncluidas,
    });
  } catch (err) { next(err); }
});

app.post('/admin/planes/:id', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await prisma.plan.update({ where: { id }, data: await completarBs(datosPlanDesdeForm(req.body || {})) });
    // Opcional: llevar los cambios a los clientes que ya tienen este plan (cada dueno recibe un aviso).
    let extra = '';
    if (req.body && req.body.propagar === '1') {
      const r = await planesCliente.propagarCambiosDePlan(id);
      extra = ` Se aplicó a ${r.actualizados} cliente(s) y se les avisó.`;
    }
    res.redirect('/admin/planes?ok=' + encodeURIComponent('Plan actualizado.' + extra));
  } catch (err) { next(err); }
});

// Precio propio de un pais para este plan (crea si no existe, actualiza si
// ya existe - mismo pais+plan es unico en el schema).
app.post('/admin/planes/:id/precios-pais', requireAuth, async (req, res, next) => {
  try {
    const planId = Number(req.params.id);
    const pais = String(req.body.pais || '').trim().toUpperCase().slice(0, 2);
    const moneda = String(req.body.moneda || '').trim().toUpperCase().slice(0, 3);
    const mensualidad = Number(req.body.mensualidad) || 0;
    const implementacion = Number(req.body.implementacion) || 0;
    const primerPago = Number(req.body.primerPago) || 0;
    if (!pais || !moneda) {
      return res.redirect(`/admin/planes/${planId}/editar?err=` + encodeURIComponent('País y moneda son obligatorios.'));
    }
    await prisma.planPrecioPais.upsert({
      where: { planId_pais: { planId, pais } },
      create: { planId, pais, moneda, mensualidad, implementacion, primerPago },
      update: { moneda, mensualidad, implementacion, primerPago },
    });
    res.redirect(`/admin/planes/${planId}/editar?ok=` + encodeURIComponent(`Precio para ${pais} guardado.`));
  } catch (err) { next(err); }
});

app.post('/admin/planes/:id/precios-pais/:precioPaisId/eliminar', requireAuth, async (req, res, next) => {
  try {
    await prisma.planPrecioPais.deleteMany({ where: { id: Number(req.params.precioPaisId), planId: Number(req.params.id) } });
    res.redirect(`/admin/planes/${req.params.id}/editar?ok=` + encodeURIComponent('Precio eliminado.'));
  } catch (err) { next(err); }
});

// Guarda de una sola vez que caracteristicas del catalogo tiene este plan
// (checklist completo: lo que viene marcado en el body queda "incluida",
// lo que no, se desmarca - nunca se borra la fila de PlanCaracteristica,
// solo se prende/apaga, asi el admin puede reactivarla despues sin perder nada).
app.post('/admin/planes/:id/caracteristicas', requireAuth, async (req, res, next) => {
  try {
    const planId = Number(req.params.id);
    const todasCaracteristicas = await prisma.caracteristica.findMany({ select: { id: true } });
    const marcadas = new Set([].concat(req.body.caracteristicaId || []).map(Number));
    await prisma.$transaction(
      todasCaracteristicas.map((c) =>
        prisma.planCaracteristica.upsert({
          where: { planId_caracteristicaId: { planId, caracteristicaId: c.id } },
          create: { planId, caracteristicaId: c.id, incluida: marcadas.has(c.id) },
          update: { incluida: marcadas.has(c.id) },
        })
      )
    );
    res.redirect(`/admin/planes/${planId}/editar?ok=` + encodeURIComponent('Características actualizadas.'));
  } catch (err) { next(err); }
});

// Los planes no se borran (quedan referenciados por suscripciones existentes):
// se activan/desactivan. Un plan inactivo desaparece de la vitrina publica
// del sitio pero las empresas que ya lo tienen contratado no se ven afectadas.
app.post('/admin/planes/:id/activo', requireAuth, async (req, res, next) => {
  try {
    const plan = await prisma.plan.findUnique({ where: { id: Number(req.params.id) } });
    if (!plan) return res.redirect('/admin/planes');
    await prisma.plan.update({ where: { id: plan.id }, data: { activo: !plan.activo } });
    res.redirect('/admin/planes?ok=' + encodeURIComponent(plan.activo ? 'Plan desactivado.' : 'Plan activado.'));
  } catch (err) { next(err); }
});

// --- Catalogo de caracteristicas comparables (filas de la tabla publica de
// comparacion /planes/:categoria). Compartido entre todos los planes: cada
// fila se prende/apaga por plan desde el checklist en /admin/planes/:id/editar. ---
app.get('/admin/caracteristicas', requireAuth, async (req, res, next) => {
  try {
    const caracteristicas = await prisma.caracteristica.findMany({
      orderBy: { orden: 'asc' },
      include: { planes: { where: { incluida: true }, include: { plan: { select: { nombre: true } } } } },
    });
    res.render('admin/caracteristicas', {
      title: 'Panel Proshop - Características', tituloPagina: 'Características', activo: 'caracteristicas',
      caracteristicas, mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.post('/admin/caracteristicas', requireAuth, async (req, res, next) => {
  try {
    const nombre = String(req.body.nombre || '').trim().slice(0, 150);
    const orden = parseInt(req.body.orden, 10) || 0;
    if (!nombre) {
      return res.redirect('/admin/caracteristicas?err=' + encodeURIComponent('El nombre es obligatorio.'));
    }
    await prisma.caracteristica.create({ data: { nombre, orden } });
    res.redirect('/admin/caracteristicas?ok=' + encodeURIComponent('Característica creada. Ahora marcala en cada plan que corresponda.'));
  } catch (err) {
    if (err.code === 'P2002') {
      return res.redirect('/admin/caracteristicas?err=' + encodeURIComponent('Ya existe una característica con ese nombre.'));
    }
    next(err);
  }
});

app.post('/admin/caracteristicas/:id', requireAuth, async (req, res, next) => {
  try {
    const nombre = String(req.body.nombre || '').trim().slice(0, 150);
    const orden = parseInt(req.body.orden, 10) || 0;
    if (!nombre) {
      return res.redirect('/admin/caracteristicas?err=' + encodeURIComponent('El nombre es obligatorio.'));
    }
    await prisma.caracteristica.update({ where: { id: Number(req.params.id) }, data: { nombre, orden } });
    res.redirect('/admin/caracteristicas?ok=' + encodeURIComponent('Característica actualizada.'));
  } catch (err) { next(err); }
});

app.post('/admin/caracteristicas/:id/eliminar', requireAuth, async (req, res, next) => {
  try {
    // onDelete: Cascade en PlanCaracteristica se encarga de borrar sus filas.
    await prisma.caracteristica.deleteMany({ where: { id: Number(req.params.id) } });
    res.redirect('/admin/caracteristicas?ok=' + encodeURIComponent('Característica eliminada.'));
  } catch (err) { next(err); }
});

// --- Paquetes ---
app.get('/admin/paquetes', requireAuth, async (req, res, next) => {
  try {
    const paquetes = await prisma.paquete.findMany({ orderBy: { cantidad: 'asc' } });
    res.render('admin/paquetes', {
      title: 'Panel Proshop - Paquetes',
      tituloPagina: 'Paquetes',
      activo: 'paquetes',
      paquetes,
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

app.get('/admin/paquetes/nuevo', requireAuth, (req, res) => {
  res.render('admin/paquete-form', {
    title: 'Nuevo paquete - Proshop', tituloPagina: 'Nuevo paquete', activo: 'paquetes',
    paquete: null, error: null,
  });
});

function datosPaqueteDesdeForm(body) {
  return {
    cantidad: parseInt(body.cantidad, 10) || 0,
    precioUsd: Number(body.precioUsd) || 0,
    costoUnitarioUsd: Number(body.costoUnitarioUsd) || 0,
    creditos: body.creditos === undefined || String(body.creditos).trim() === '' ? null : Math.max(0, parseInt(body.creditos, 10) || 0) || null,
  };
}

app.post('/admin/paquetes', requireAuth, async (req, res, next) => {
  try {
    const datos = datosPaqueteDesdeForm(req.body || {});
    if (datos.cantidad <= 0 || datos.precioUsd <= 0) {
      return res.status(400).render('admin/paquete-form', {
        title: 'Nuevo paquete - Proshop', tituloPagina: 'Nuevo paquete', activo: 'paquetes',
        paquete: req.body, error: 'La cantidad y el precio deben ser mayores a cero.',
      });
    }
    await prisma.paquete.create({ data: datos });
    res.redirect('/admin/paquetes?ok=' + encodeURIComponent('Paquete creado.'));
  } catch (err) { next(err); }
});

app.get('/admin/paquetes/:id/editar', requireAuth, async (req, res, next) => {
  try {
    const paquete = await prisma.paquete.findUnique({
      where: { id: Number(req.params.id) },
      include: { preciosPais: { orderBy: { pais: 'asc' } } },
    });
    if (!paquete) return res.redirect('/admin/paquetes');
    res.render('admin/paquete-form', {
      title: 'Editar paquete - Proshop', tituloPagina: 'Editar paquete', activo: 'paquetes',
      paquete, error: null, mensaje: req.query.ok || null, errorPrecioPais: req.query.err || null,
    });
  } catch (err) { next(err); }
});

app.post('/admin/paquetes/:id', requireAuth, async (req, res, next) => {
  try {
    await prisma.paquete.update({ where: { id: Number(req.params.id) }, data: datosPaqueteDesdeForm(req.body || {}) });
    res.redirect('/admin/paquetes?ok=' + encodeURIComponent('Paquete actualizado.'));
  } catch (err) { next(err); }
});

// Precio propio de un pais para este paquete (crea si no existe, actualiza si ya existe).
app.post('/admin/paquetes/:id/precios-pais', requireAuth, async (req, res, next) => {
  try {
    const paqueteId = Number(req.params.id);
    const pais = String(req.body.pais || '').trim().toUpperCase().slice(0, 2);
    const moneda = String(req.body.moneda || '').trim().toUpperCase().slice(0, 3);
    const precio = Number(req.body.precio) || 0;
    const costoUnitario = Number(req.body.costoUnitario) || 0;
    if (!pais || !moneda) {
      return res.redirect(`/admin/paquetes/${paqueteId}/editar?err=` + encodeURIComponent('País y moneda son obligatorios.'));
    }
    await prisma.paquetePrecioPais.upsert({
      where: { paqueteId_pais: { paqueteId, pais } },
      create: { paqueteId, pais, moneda, precio, costoUnitario },
      update: { moneda, precio, costoUnitario },
    });
    res.redirect(`/admin/paquetes/${paqueteId}/editar?ok=` + encodeURIComponent(`Precio para ${pais} guardado.`));
  } catch (err) { next(err); }
});

app.post('/admin/paquetes/:id/precios-pais/:precioPaisId/eliminar', requireAuth, async (req, res, next) => {
  try {
    await prisma.paquetePrecioPais.deleteMany({ where: { id: Number(req.params.precioPaisId), paqueteId: Number(req.params.id) } });
    res.redirect(`/admin/paquetes/${req.params.id}/editar?ok=` + encodeURIComponent('Precio eliminado.'));
  } catch (err) { next(err); }
});

// Los paquetes tampoco se borran (compras existentes los referencian): se
// activan/desactivan. Inactivo = deja de ofrecerse en "Comprar paquete".
app.post('/admin/paquetes/:id/activo', requireAuth, async (req, res, next) => {
  try {
    const paquete = await prisma.paquete.findUnique({ where: { id: Number(req.params.id) } });
    if (!paquete) return res.redirect('/admin/paquetes');
    await prisma.paquete.update({ where: { id: paquete.id }, data: { activo: !paquete.activo } });
    res.redirect('/admin/paquetes?ok=' + encodeURIComponent(paquete.activo ? 'Paquete desactivado.' : 'Paquete activado.'));
  } catch (err) { next(err); }
});

// --- Pagos ---
// ---- Buzon de pedidos de conversaciones ----
app.get('/admin/solicitudes', requireAuth, async (req, res, next) => {
  try {
    res.render('admin/solicitudes', {
      title: 'Panel Proshop - Pedidos de clientes', tituloPagina: 'Pedidos de clientes', activo: 'solicitudes',
      solicitudes: await solicitudesConv.listar(), solicitudesPlan: await solicitudesPlan.listar(),
      mensaje: req.query.ok || null, error: req.query.err || null,
    });
  } catch (err) { next(err); }
});
const accionSolicitud = (okTexto, fn) => async (req, res, next) => {
  try {
    await fn(Number(req.params.id), req.body || {});
    res.redirect('/admin/solicitudes?ok=' + encodeURIComponent(okTexto));
  } catch (err) {
    if (err.codigo === 'SOLICITUD' || err.codigo === 'PLAN') return res.redirect('/admin/solicitudes?err=' + encodeURIComponent(err.message));
    next(err);
  }
};
app.post('/admin/solicitudes/:id/aprobar', requireAuth, accionSolicitud('Pedido aprobado: se cargó el saldo al cliente.', (id, b) => solicitudesConv.aprobar(id, { cantidad: b.cantidad, vigenciaDias: b.vigenciaDias || undefined, respuesta: b.respuesta })));
app.post('/admin/solicitudes/:id/rechazar', requireAuth, accionSolicitud('Pedido rechazado.', (id, b) => solicitudesConv.rechazar(id, { respuesta: b.respuesta })));
app.post('/admin/solicitudes-plan/:id/aprobar', requireAuth, accionSolicitud('Pedido aprobado: el plan del cliente ya está cambiado.', (id, b) => solicitudesPlan.aprobar(id, { meses: b.meses || null, respuesta: b.respuesta })));
app.post('/admin/solicitudes-plan/:id/rechazar', requireAuth, accionSolicitud('Pedido de plan rechazado.', (id, b) => solicitudesPlan.rechazar(id, { respuesta: b.respuesta })));

app.get('/admin/pagos', requireAuth, async (req, res, next) => {
  try {
    const pagos = await prisma.pago.findMany({
      include: { empresa: true },
      orderBy: { fecha: 'desc' },
      take: 100,
    });
    res.render('admin/pagos', {
      title: 'Panel Proshop - Pagos',
      tituloPagina: 'Pagos',
      activo: 'pagos',
      pagos,
      mensaje: req.query.ok || null,
    });
  } catch (err) { next(err); }
});

// Confirmar un pago pendiente: activa lo que corresponda segun el tipo.
// Antes esta pantalla era solo de lectura, un pago quedaba "PENDIENTE" para
// siempre y jamas pasaba nada (los paquetes ya se acreditaban solos al
// comprar, sin relacion real con si se pagaba o no).
app.post('/admin/pagos/:id/confirmar', requireAuth, async (req, res, next) => {
  try {
    const pago = await prisma.pago.findUnique({ where: { id: Number(req.params.id) } });
    if (!pago || pago.estado !== 'PENDIENTE') return res.redirect('/admin/pagos');

    await prisma.pago.update({ where: { id: pago.id }, data: { estado: 'CONFIRMADO' } });

    if (pago.tipo === 'PRIMER_PAGO' || pago.tipo === 'MENSUALIDAD') {
      const suscripcion = await prisma.suscripcion.findUnique({ where: { empresaId: pago.empresaId } });
      if (suscripcion) {
        await prisma.suscripcion.update({
          where: { id: suscripcion.id },
          data: {
            estado: 'ACTIVA',
            periodoInicio: new Date(),
            periodoFin: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          },
        });
      }
      await notif.crear(pago.empresaId, {
        titulo: 'Tu pago fue confirmado',
        mensaje: 'Confirmamos tu pago: tu plan ya está activo por 30 días más.',
        tipo: 'PAGO_CONFIRMADO',
      });
    } else if (pago.tipo === 'PAQUETE' && pago.compraPaqueteId) {
      await prisma.compraPaquete.update({ where: { id: pago.compraPaqueteId }, data: { estado: 'ACTIVA' } });
      await require('./lib/services/creditosConsumo').acreditarCompra(pago.compraPaqueteId);
      await notif.crear(pago.empresaId, {
        titulo: 'Tu paquete ya está disponible',
        mensaje: 'Confirmamos tu pago: tu paquete ya se sumó a tu saldo.',
        tipo: 'PAGO_CONFIRMADO',
      });
    }

    res.redirect('/admin/pagos?ok=' + encodeURIComponent('Pago confirmado.'));
  } catch (err) { next(err); }
});

// Rechazar un pago pendiente: si era de un paquete, revoca esa compra (nunca
// llego a dar saldo real gracias a que se crea en PENDIENTE).
app.post('/admin/pagos/:id/rechazar', requireAuth, async (req, res, next) => {
  try {
    const pago = await prisma.pago.findUnique({ where: { id: Number(req.params.id) } });
    if (!pago || pago.estado !== 'PENDIENTE') return res.redirect('/admin/pagos');

    await prisma.pago.update({ where: { id: pago.id }, data: { estado: 'FALLIDO' } });

    if (pago.tipo === 'PAQUETE' && pago.compraPaqueteId) {
      await prisma.compraPaquete.update({ where: { id: pago.compraPaqueteId }, data: { estado: 'RECHAZADA' } });
    }

    await notif.crear(pago.empresaId, {
      titulo: 'No pudimos confirmar tu pago',
      mensaje: 'Tu pago no pudo confirmarse. Contáctanos para resolverlo y activar tu servicio.',
      tipo: 'PAGO_RECHAZADO',
    });

    res.redirect('/admin/pagos?ok=' + encodeURIComponent('Pago marcado como fallido.'));
  } catch (err) { next(err); }
});

app.post('/admin/leads/:id/estado', requireAuth, (req, res) => {
  const nuevoEstado = req.body.estado === 'atendido' ? 'atendido' : 'nuevo';
  leads.updateLead(req.params.id, { estado: nuevoEstado });
  res.redirect('/admin/mensajes');
});

app.post('/admin/leads/:id/eliminar', requireAuth, (req, res) => {
  leads.deleteLead(req.params.id);
  res.redirect('/admin/mensajes');
});

// 404
app.use((req, res) => {
  res.status(404).render('404', { title: 'Pagina no encontrada' });
});

// Servidor HTTP explicito (en vez de app.listen) para poder colgarle
// Socket.IO encima y que comparta el mismo puerto.
const http = require('http');
const httpServer = http.createServer(app);
initSocket(httpServer, sessionMiddleware);

// Cada pocos minutos, si la IA ya volvio, contesta lo que quedo pendiente (lib/services/pendientes.js).
pendientes.iniciarJobPendientes();

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  ${site.name} corriendo en http://0.0.0.0:${PORT}`);
  console.log(`  Panel admin: http://0.0.0.0:${PORT}/admin`);
  console.log(`  [DIAGNOSTICO] OPENAI_API_KEY presente: ${Boolean(process.env.OPENAI_API_KEY)} (largo: ${(process.env.OPENAI_API_KEY || '').length})`);
  console.log(`  [DIAGNOSTICO] ANTHROPIC_API_KEY presente: ${Boolean(process.env.ANTHROPIC_API_KEY)}\n`);
  iniciarJobFacturacion();
  iniciarJobRecordatorios();
  tipoCambioSrv.iniciarJob();
  monedasSrv.iniciarJob();
  require('./lib/services/trazaIA').iniciarJob();
  require('./lib/services/creditosConsumo').iniciarJob();
});
