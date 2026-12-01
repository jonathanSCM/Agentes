'use strict';
// lib/services/onboarding.js
//
// GUIA DE CONFIGURACION de un negocio nuevo (docs/16): un tema por pantalla y se guarda al avanzar.
// `Empresa.onboarding` = { hechos: [], omitidos: [], modulos: [], completado }. null = cuenta que no usa la guia.
// Todo se guarda con la empresa de la sesion; nada de lo que se muestra de ejemplo se guarda sin que la persona lo confirme.

const { prisma } = require('../db');
const { leerNumero } = require('../../public/js/formato');
const paises = require('./paises');
const { RUBROS, RUBROS_PRODUCTOS } = require('./rubros');
const atencion = require('./atencion');
const planesCliente = require('./planesCliente');
const planModulos = require('./planModulos');

const PASOS = [
  { id: 'pais', titulo: '¿Dónde está tu negocio?', corto: 'País', obligatorio: true },
  { id: 'negocio', titulo: '¿Qué hace tu negocio?', corto: 'Negocio', obligatorio: true },
  { id: 'plan', titulo: '¿Qué vas a usar?', corto: 'Plan', obligatorio: true },
  { id: 'whatsapp', titulo: 'Tu número de WhatsApp', corto: 'WhatsApp' },
  { id: 'ajustes', titulo: 'Datos de tu negocio', corto: 'Ajustes' },
  { id: 'asistente', titulo: 'Tu asistente', corto: 'Asistente' },
  { id: 'carga', titulo: 'Lo que ofrecés', corto: 'Catálogo' },
  { id: 'listo', titulo: 'Probalo', corto: 'Probar' },
];
const IDS = PASOS.map((p) => p.id);
const TONOS = ['cordial y profesional', 'cercano y amable', 'divertido y casual'];
const REGISTROS = ['vos', 'tu', 'usted'];
const DIAS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']];

class ErrorGuia extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'GUIA'; }
}

const limpiar = (s, max) => String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const lista = (v) => [].concat(v === undefined || v === null ? [] : v).map(String);

function estadoDe(empresa) {
  const o = empresa && empresa.onboarding;
  if (!o || typeof o !== 'object') return null;
  return { hechos: o.hechos || [], omitidos: o.omitidos || [], modulos: o.modulos || [], completado: Boolean(o.completado) };
}

/** ¿Hay que recordarle que termine la guia? */
const pendiente = (empresa) => { const e = estadoDe(empresa); return Boolean(e && !e.completado); };

/** El primer paso sin hacer ni dejar para despues. */
function siguientePaso(estado) {
  const vistos = new Set([...(estado ? estado.hechos : []), ...(estado ? estado.omitidos : [])]);
  return IDS.find((id) => !vistos.has(id)) || 'listo';
}

/** No se puede saltar por la direccion a un paso posterior sin haber hecho los obligatorios. */
function pasoPermitido(estado, paso) {
  const falta = PASOS.find((p) => p.obligatorio && !(estado && estado.hechos.includes(p.id)));
  return !falta || IDS.indexOf(paso) <= IDS.indexOf(falta.id) ? paso : falta.id;
}

async function marcar(empresaId, paso, { omitido = false, extra = {} } = {}) {
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
  const e = estadoDe(empresa) || { hechos: [], omitidos: [], modulos: [], completado: false };
  const sin = (l) => l.filter((x) => x !== paso);
  const nuevo = {
    ...e, ...extra,
    hechos: omitido ? e.hechos : [...sin(e.hechos), paso],
    omitidos: omitido ? [...sin(e.omitidos), paso] : sin(e.omitidos),
  };
  await prisma.empresa.update({ where: { id: empresaId }, data: { onboarding: nuevo } });
  return nuevo;
}

const iniciar = (empresaId) => prisma.empresa.update({ where: { id: empresaId }, data: { onboarding: { hechos: [], omitidos: [], modulos: [], completado: false } } });

async function omitir(empresaId, paso) {
  const p = PASOS.find((x) => x.id === paso);
  if (!p || p.obligatorio) throw new ErrorGuia('Este paso es necesario para continuar.');
  return marcar(empresaId, paso, { omitido: true });
}

const agenteDe = async (empresaId) => (await prisma.agente.findFirst({ where: { empresaId }, orderBy: { id: 'asc' }, include: { config: true, conexion: true } }))
  || prisma.agente.create({ data: { empresaId, nombre: 'Mi agente' }, include: { config: true, conexion: true } });

const guardarConfig = (agenteId, datos) => prisma.agenteConfig.upsert({ where: { agenteId }, update: datos, create: { agenteId, ...datos } });

// ------------------------------------------------------------------ un guardado por paso

const GUARDAR = {
  async pais(empresaId, body) {
    const pais = paises.porCodigo(body.pais);
    if (!pais) throw new ErrorGuia('Elegí tu país.');
    const moneda = paises.MONEDAS[body.moneda] ? body.moneda : pais.moneda;
    const zonaHoraria = pais.zonas.some(([id]) => id === body[`zona_${pais.codigo}`]) ? body[`zona_${pais.codigo}`] : pais.zonas[0][0];
    await prisma.empresa.update({ where: { id: empresaId }, data: { pais: pais.codigo, moneda, zonaHoraria } });
  },

  async negocio(empresaId, body) {
    const modeloNegocio = ['PRODUCTOS', 'CITAS'].includes(body.modeloNegocio) ? body.modeloNegocio : null;
    if (!modeloNegocio) throw new ErrorGuia('Elegí si vendés productos o agendás citas.');
    const rubros = modeloNegocio === 'CITAS' ? RUBROS : RUBROS_PRODUCTOS;
    const rubro = String(body[`rubro_${modeloNegocio}`] || '');
    if (!Object.prototype.hasOwnProperty.call(rubros, rubro)) throw new ErrorGuia('Elegí tu rubro.');
    await prisma.empresa.update({ where: { id: empresaId }, data: { modeloNegocio, rubro } });
  },

  async plan(empresaId, body) {
    return { modulos: planModulos.normalizar(body.modulos) };
  },

  async whatsapp(empresaId, body) {
    const numero = String(body.numero || '').replace(/\D/g, '');
    const codigo = String(body.codigo || '').replace(/\D/g, '');
    if (numero.length < 6 || numero.length > 15) throw new ErrorGuia('Escribí tu número de WhatsApp (solo números), o dejalo para después.');
    const completo = (codigo && !numero.startsWith(codigo) ? codigo + numero : numero).slice(0, 20);
    const agente = await agenteDe(empresaId);
    // Un numero ya conectado no se toca desde la guia.
    if (agente.conexion && agente.conexion.estado === 'CONECTADO') return;
    await prisma.conexionWhatsApp.upsert({
      where: { agenteId: agente.id },
      update: { numeroVisible: completo, estado: 'EN_PROCESO' },
      create: { agenteId: agente.id, numeroVisible: completo, estado: 'EN_PROCESO' },
    });
    await prisma.agente.update({ where: { id: agente.id }, data: { numeroWhatsapp: completo } });
  },

  /** `imagenes` = { qr, logo } con las direcciones publicas ya subidas (o null). */
  async ajustes(empresaId, body, { imagenes = {} } = {}) {
    const efectivo = body.aceptaEfectivo === '1';
    const tarjeta = body.aceptaTarjeta === '1';
    const agente = await agenteDe(empresaId);
    const qr = imagenes.qr || (agente.config && agente.config.qrCobroUrl) || null;
    const aceptaQr = body.aceptaQr === '1';
    if (!efectivo && !tarjeta && !aceptaQr) throw new ErrorGuia('Marcá al menos una forma de pago.');
    if (aceptaQr && !qr) throw new ErrorGuia('Para cobrar con QR subí la imagen de tu QR (o desmarcalo por ahora).');
    await guardarConfig(agente.id, {
      aceptaEfectivo: efectivo, aceptaTarjeta: tarjeta, aceptaQr, qrCobroUrl: qr,
      direccionTienda: limpiar(body.direccionTienda, 200) || null,
      ...(imagenes.logo ? { logoUrl: imagenes.logo } : {}),
    });
  },

  async asistente(empresaId, body) {
    const nombre = limpiar(body.nombre, 60);
    if (!nombre) throw new ErrorGuia('Ponele un nombre a tu asistente.');
    const agente = await agenteDe(empresaId);
    await prisma.agente.update({ where: { id: agente.id }, data: { nombre } });
    await guardarConfig(agente.id, {
      tono: TONOS.includes(body.tono) ? body.tono : TONOS[0],
      registro: REGISTROS.includes(body.registro) ? body.registro : 'tu',
      mensajeBienvenida: limpiar(body.mensajeBienvenida, 200) || null,
    });
  },

  async carga(empresaId, body) {
    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
    return empresa.modeloNegocio === 'CITAS' ? cargarCitas(empresaId, body) : cargarProductos(empresaId, body);
  },
};

async function cargarProductos(empresaId, body) {
  const nombres = [...new Set([...lista(body.categorias), ...String(body.otrasCategorias || '').split(',')].map((c) => limpiar(c, 60)).filter(Boolean))].slice(0, 30);
  const filas = [];
  for (let i = 0; i < 5; i += 1) {
    const nombre = limpiar(body[`prod_nombre_${i}`], 120);
    const precioTexto = String(body[`prod_precio_${i}`] || '').trim();
    if (!nombre && !precioTexto) continue;
    const precio = leerNumero(precioTexto);
    const stockTexto = String(body[`prod_stock_${i}`] || '').trim();
    const stock = stockTexto ? leerNumero(stockTexto) : 0;
    if (!nombre) throw new ErrorGuia(`Falta el nombre del producto ${i + 1}.`);
    if (!Number.isFinite(precio) || precio < 0 || precio > 99999999) throw new ErrorGuia(`Revisá el precio de "${nombre}".`);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) throw new ErrorGuia(`Revisá el stock de "${nombre}".`);
    filas.push({ nombre, precio, stock, categoria: limpiar(body[`prod_categoria_${i}`], 60) });
  }
  const { limites } = await planesCliente.valoresDe(empresaId);
  const existentes = await prisma.producto.findMany({ where: { empresaId }, select: { nombre: true } });
  const nuevas = filas.filter((f) => !existentes.some((p) => p.nombre.toLowerCase() === f.nombre.toLowerCase()));
  if (existentes.length + nuevas.length > planesCliente.topeNumerico(limites.maxProductos)) throw new ErrorGuia(`Tu plan permite ${limites.maxProductos} productos.`);
  const idCategoria = {};
  for (const nombre of [...new Set([...nombres, ...nuevas.map((f) => f.categoria).filter(Boolean)])]) {
    const c = await prisma.categoria.upsert({ where: { empresaId_nombre: { empresaId, nombre } }, update: {}, create: { empresaId, nombre } });
    idCategoria[nombre] = c.id;
  }
  for (const f of nuevas) {
    await prisma.producto.create({ data: { empresaId, nombre: f.nombre, precio: f.precio, stock: f.stock, categoriaId: idCategoria[f.categoria] || null } });
  }
}

async function cargarCitas(empresaId, body) {
  const servicios = [];
  for (let i = 0; i < 5; i += 1) {
    if (!limpiar(body[`serv_nombre_${i}`], 80)) continue;
    const v = atencion.validarServicio({ nombre: body[`serv_nombre_${i}`], duracionMin: body[`serv_duracion_${i}`], precio: body[`serv_precio_${i}`] });
    if (v.errores.length) throw new ErrorGuia(v.errores.join(' '));
    servicios.push(v.datos);
  }
  const dias = lista(body.dias).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const desde = String(body.desde || '');
  const hasta = String(body.hasta || '');
  const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (dias.length && !(HORA.test(desde) && HORA.test(hasta) && desde < hasta)) throw new ErrorGuia('Revisá el horario: la hora de inicio tiene que ser anterior a la de cierre.');

  const ya = await prisma.servicio.findMany({ where: { empresaId }, select: { nombre: true } });
  for (const s of servicios) {
    if (ya.some((x) => x.nombre.toLowerCase() === s.nombre.toLowerCase())) continue;
    try { await atencion.crearServicio(empresaId, s); } catch (err) { if (err.codigo === 'TOPE_SERVICIOS') throw new ErrorGuia(err.message); throw err; }
  }
  const quien = limpiar(body.recurso, 80);
  if (quien && !(await prisma.recurso.count({ where: { empresaId } }))) await atencion.crearRecurso(empresaId, atencion.validarRecurso({ nombre: quien }).datos, []);
  // El horario general solo se carga si todavia no hay uno (despues se edita en Horarios).
  if (dias.length && !(await prisma.horarioAtencion.count({ where: { empresaId, recursoId: null } }))) {
    await prisma.horarioAtencion.createMany({ data: dias.map((diaSemana) => ({ empresaId, diaSemana, horaInicio: desde, horaFin: hasta })) });
  }
}

/** Guarda un paso y lo marca como hecho. */
async function guardar(empresaId, paso, body = {}, opciones = {}) {
  if (!GUARDAR[paso]) throw new ErrorGuia('Ese paso no existe.');
  const extra = await GUARDAR[paso](empresaId, body, opciones);
  return marcar(empresaId, paso, { extra: extra || {} });
}

/** Lo que ya esta cargado, para el paso final y para activar. */
async function resumen(empresaId) {
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
  const agente = await agenteDe(empresaId);
  const [productos, servicios, horarios] = await Promise.all([
    prisma.producto.count({ where: { empresaId, activo: true } }),
    prisma.servicio.count({ where: { empresaId, activo: true } }),
    prisma.horarioAtencion.count({ where: { empresaId } }),
  ]);
  const citas = empresa.modeloNegocio === 'CITAS';
  const catalogoListo = citas ? servicios > 0 && horarios > 0 : productos > 0;
  const whatsapp = agente.conexion ? agente.conexion.estado : null;
  const faltan = [];
  if (!catalogoListo) faltan.push(citas ? 'cargar al menos un servicio y tu horario' : 'cargar al menos un producto');
  if (whatsapp !== 'CONECTADO') faltan.push(whatsapp ? 'que terminemos de conectar tu WhatsApp' : 'conectar tu WhatsApp');
  return { empresa, agente, citas, productos, servicios, horarios, whatsapp, faltan, activo: agente.estado === 'ACTIVO', puedeActivar: !faltan.length };
}

/** Cierra la guia; con `activar`, publica el asistente (solo si no falta nada). */
async function terminar(empresaId, { activar = false } = {}) {
  if (activar) {
    const r = await resumen(empresaId);
    if (!r.puedeActivar) throw new ErrorGuia(`Antes de activar falta ${r.faltan.join(' y ')}.`);
    await prisma.agente.update({ where: { id: r.agente.id }, data: { estado: 'ACTIVO' } });
  }
  return marcar(empresaId, 'listo', { extra: { completado: true } });
}

module.exports = { PASOS, IDS, TONOS, REGISTROS, DIAS, ErrorGuia, estadoDe, pendiente, siguientePaso, pasoPermitido, iniciar, omitir, guardar, resumen, terminar, agenteDe };
