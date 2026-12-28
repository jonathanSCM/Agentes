'use strict';
// lib/services/planModulos.js
//
// PLAN A MEDIDA: el negocio marca los modulos que va a usar y el precio se suma.
//   - `modulos_precio` guarda el precio y los creditos de cada modulo (los edita el superadmin).
//   - Si hay un plan visible con exactamente esos modulos, ese es el que se ofrece (con su precio).
//     Si no, se usa un plan oculto "a medida" cuyos valores salen de la suma de los modulos.
//   - Pedirlo sigue el camino de siempre: solicitud + confirmacion del pago por Proshop.
// El Agente (o Agenda bot) es la base y va siempre.

const { prisma } = require('../db');
const cr = require('./creditos');
const tipoCambio = require('./tipoCambio');

const MODULOS = ['AGENTE', 'POS', 'PANEL'];
const BASE = 'AGENTE';
const INFO = {
  AGENTE: { nombre: 'Agente de ventas o Agenda bot', detalle: 'Atiende tu WhatsApp las 24 horas: responde, muestra tu catálogo y cierra ventas, o agenda citas según tu negocio. Va incluido siempre.' },
  POS: { nombre: 'Punto de venta', detalle: 'Caja para vender en el local: cobros, recibos, lector de códigos y el mismo stock que usa tu agente.' },
  PANEL: { nombre: 'Dashboard inteligente', detalle: 'Tus números en un solo lugar: ventas, utilidad, margen, qué se vende más y reportes en Excel.' },
};

class ErrorModulos extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'SOLICITUD'; }
}

/** Modulos pedidos (de un formulario) ya limpios y en orden, siempre con la base. */
function normalizar(modulos) {
  const pedidos = new Set([].concat(modulos || []).map(String));
  return MODULOS.filter((m) => m === BASE || pedidos.has(m));
}

const clave = (modulos) => normalizar(modulos).join('_');

async function precios(db = prisma) {
  const filas = await db.moduloPrecio.findMany();
  return MODULOS.map((codigo) => {
    const f = filas.find((x) => x.codigo === codigo);
    return { codigo, ...INFO[codigo], precioUsd: f && f.precioUsd !== null ? Number(f.precioUsd) : 0, creditosMes: f ? f.creditosMes : 0 };
  });
}

async function guardarPrecio(codigo, { precioUsd, creditosMes }, db = prisma) {
  if (!MODULOS.includes(codigo)) throw new ErrorModulos('Ese módulo no existe.');
  const precio = Number(precioUsd);
  const creditos = Number(creditosMes);
  if (!Number.isFinite(precio) || precio < 0 || precio > 1000000) throw new ErrorModulos('El precio no es válido.');
  if (!Number.isInteger(creditos) || creditos < 0 || creditos > 10000000) throw new ErrorModulos('Los créditos tienen que ser un número entero de 0 o más.');
  const datos = { precioUsd: precio, precioBs: (await tipoCambio.usdABs(precio, null, db)) ?? 0, creditosMes: creditos };
  return db.moduloPrecio.upsert({ where: { codigo }, update: datos, create: { codigo, ...datos } });
}

const mismos = (a, b) => normalizar(a).join() === normalizar(b).join() && a.length === normalizar(a).length;

const planVisibleCon = (planes, modulos) => planes.find((p) => mismos(p.modulos, modulos)) || null;

const visibles = (db) => db.plan.findMany({ where: { activo: true, oculto: false, ilimitado: false }, orderBy: [{ orden: 'asc' }, { id: 'asc' }] });

/** Todas las combinaciones posibles con su precio y creditos, para el armador (y la landing). */
async function combinaciones(db = prisma) {
  const [lista, planes] = await Promise.all([precios(db), visibles(db)]);
  const opcionales = MODULOS.filter((m) => m !== BASE);
  const combos = [];
  for (let mascara = 0; mascara < 2 ** opcionales.length; mascara += 1) {
    const modulos = normalizar(opcionales.filter((_, i) => mascara & (1 << i)));
    const plan = planVisibleCon(planes, modulos);
    const suma = (campo) => modulos.reduce((s, m) => s + lista.find((x) => x.codigo === m)[campo], 0);
    combos.push({
      clave: clave(modulos), modulos, planId: plan ? plan.id : null,
      precioUsd: plan && plan.mensualidadUsd !== null ? Number(plan.mensualidadUsd) : suma('precioUsd'),
      creditosMes: plan ? (plan.creditosMes ?? plan.convIncluidas * cr.EQUIVALENCIA) : suma('creditosMes'),
    });
  }
  return { modulos: lista, combos };
}

/** El plan (existente o a medida) para un conjunto de modulos. */
async function planPara(modulos, db = prisma) {
  const mods = normalizar(modulos);
  const planes = await visibles(db);
  const existente = planVisibleCon(planes, mods);
  if (existente) return existente;
  const lista = await precios(db);
  const de = (m) => lista.find((x) => x.codigo === m);
  const precio = mods.reduce((s, m) => s + de(m).precioUsd, 0);
  if (precio <= 0) throw new ErrorModulos('Todavía no están cargados los precios de los módulos.');
  const creditos = mods.reduce((s, m) => s + de(m).creditosMes, 0);
  // Los topes salen del plan con punto de venta si lo incluye; si no, del plan base.
  const modelo = await db.plan.findUnique({ where: { codigo: mods.includes('POS') ? 'AGENTE_POS' : 'AGENTE' } });
  const topes = modelo || { maxProductos: 100, maxUsuarios: 1, maxServicios: 10, maxCitasMes: 200, maxMensajesPropios: 30, modeloIa: 'gpt-4.1-mini' };
  const datos = {
    nombre: mods.map((m) => (m === BASE ? 'Agente' : INFO[m].nombre)).join(' + '),
    mensualidadUsd: precio, implementacionUsd: 0, primerPagoUsd: precio,
    mensualidadBs: (await tipoCambio.usdABs(precio, null, db)) ?? 0, implementacionBs: 0, primerPagoBs: (await tipoCambio.usdABs(precio, null, db)) ?? 0,
    creditosMes: creditos, convIncluidas: Math.round(creditos / cr.EQUIVALENCIA),
    maxProductos: topes.maxProductos, maxUsuarios: mods.includes('PANEL') ? Math.max(topes.maxUsuarios, 3) : topes.maxUsuarios,
    maxServicios: topes.maxServicios, maxCitasMes: topes.maxCitasMes, maxMensajesPropios: topes.maxMensajesPropios,
    modeloIa: topes.modeloIa, modulos: mods, oculto: true, activo: true,
  };
  const codigo = `MEDIDA_${mods.join('_')}`;
  return db.plan.upsert({ where: { codigo }, update: datos, create: { codigo, ...datos } });
}

module.exports = { MODULOS, INFO, ErrorModulos, normalizar, clave, precios, guardarPrecio, combinaciones, planPara };
