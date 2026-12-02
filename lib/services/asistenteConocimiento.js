'use strict';
// lib/services/asistenteConocimiento.js
//
// Base de conocimiento del asistente del negocio. La administra el superadmin (/admin/asistente).
//   - Cada entrada tiene PALABRAS CLAVE: si la pregunta del dueño las contiene, se responde sin IA.
//   - Puede llevar un ARTEFACTO (gráfico, ranking, stock, simulación...): la vista visual que se arma con cifras reales.
//   - Lo que no encaja con ninguna entrada va a la IA (si está disponible), con estas entradas como contexto.

const { prisma } = require('../db');

/** Vistas predeterminadas de los artefactos. Cada una la arma asistenteNegocio.js con datos reales. */
const TIPOS = {
  resumen: 'Resumen con cifras y canales',
  tendencia: 'Ventas por día (gráfico)',
  ranking: 'Lo que más se vende (con fotos)',
  stock: 'Stock bajo (con fotos)',
  cobros: 'Pedidos por cobrar',
  simulacion_precios: 'Simulación de cambio de precios',
};

class ErrorConocimiento extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'CONOCIMIENTO'; }
}

/** Texto comparable: minúsculas, sin tildes ni signos. Conserva el % (para "10%"). */
function normalizar(texto) {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9%\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * La entrada que mejor calza con la pregunta, o null.
 * Una palabra clave calza si aparece completa en la pregunta (por palabras, no por pedazos).
 * Gana la entrada con más palabras clave que calzan; en empate, la de palabra clave más larga.
 */
function coincidencia(pregunta, entradas) {
  const texto = ` ${normalizar(pregunta)} `;
  let mejor = null;
  for (const e of entradas) {
    if (!e.activo) continue;
    const calzan = (e.palabras || []).map(normalizar).filter(Boolean).filter((p) => texto.includes(` ${p} `));
    if (!calzan.length) continue;
    const largo = Math.max(...calzan.map((p) => p.length));
    if (!mejor || calzan.length > mejor.puntos || (calzan.length === mejor.puntos && largo > mejor.largo)) {
      mejor = { entrada: e, puntos: calzan.length, largo };
    }
  }
  return mejor ? mejor.entrada : null;
}

const limpiarPalabras = (v) => {
  const lista = Array.isArray(v) ? v : String(v || '').split(',');
  return [...new Set(lista.map((p) => normalizar(p)).filter(Boolean))].slice(0, 20);
};

function validar(datos = {}) {
  const titulo = String(datos.titulo || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const respuesta = String(datos.respuesta || '').trim().slice(0, 1500);
  const palabras = limpiarPalabras(datos.palabras);
  const artefacto = datos.artefacto && TIPOS[datos.artefacto] ? datos.artefacto : null;
  if (!titulo) throw new ErrorConocimiento('Ponele un título a la entrada.');
  if (!palabras.length) throw new ErrorConocimiento('Escribí al menos una palabra clave (separadas por coma).');
  if (respuesta.length < 3) throw new ErrorConocimiento('Escribí la respuesta.');
  return {
    titulo, respuesta, palabras, artefacto,
    activo: datos.activo === undefined ? true : Boolean(datos.activo),
    orden: Number.isInteger(Number(datos.orden)) ? Number(datos.orden) : 0,
  };
}

const listar = () => prisma.asistenteConocimiento.findMany({ orderBy: [{ orden: 'asc' }, { id: 'asc' }] });
const activas = () => prisma.asistenteConocimiento.findMany({ where: { activo: true }, orderBy: [{ orden: 'asc' }, { id: 'asc' }] });

async function guardar(id, datos) {
  const limpio = validar(datos);
  if (id) return prisma.asistenteConocimiento.update({ where: { id: Number(id) }, data: limpio });
  return prisma.asistenteConocimiento.create({ data: limpio });
}

const eliminar = (id) => prisma.asistenteConocimiento.delete({ where: { id: Number(id) } });

module.exports = { TIPOS, ErrorConocimiento, normalizar, coincidencia, validar, listar, activas, guardar, eliminar };
