'use strict';
// lib/services/asistenteAcciones.js
//
// Acciones que el asistente puede hacer en el negocio, siempre con confirmación explícita del dueño.
// Hoy: aplicar un cambio de precios en porcentaje. Solo toca productos y variantes de ESA empresa.

const { prisma } = require('../db');
const auditoria = require('./auditoria');

const MAX_PORCENTAJE = 100;

class ErrorAccion extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'ACCION'; }
}

const redondear = (n) => Math.round(n * 100) / 100;

/**
 * Aplica un cambio de precios en porcentaje a los productos ACTIVOS de `empresaId` y a sus variantes con precio propio.
 * Atómico: si algo falla no queda a medias. No toca ningún otro negocio.
 * @returns {Promise<{ productos: number, variantes: number, porcentaje: number }>}
 */
async function aplicarCambioPrecios({ empresaId, porcentaje, actor = null }) {
  const p = Number(porcentaje);
  if (!Number.isFinite(p) || p === 0 || Math.abs(p) > MAX_PORCENTAJE) {
    throw new ErrorAccion(`El porcentaje tiene que ser distinto de 0 y entre -${MAX_PORCENTAJE} y ${MAX_PORCENTAJE}.`);
  }
  const factor = 1 + p / 100;

  const resultado = await prisma.$transaction(async (tx) => {
    const productos = await tx.producto.findMany({ where: { empresaId, activo: true }, select: { id: true, precio: true } });
    let nProductos = 0;
    for (const pr of productos) {
      const nuevo = Math.max(0, redondear(Number(pr.precio) * factor));
      await tx.producto.update({ where: { id: pr.id }, data: { precio: nuevo } });
      nProductos += 1;
    }
    const variantes = await tx.variante.findMany({
      where: { precio: { not: null }, producto: { empresaId, activo: true } },
      select: { id: true, precio: true },
    });
    let nVariantes = 0;
    for (const v of variantes) {
      const nuevo = Math.max(0, redondear(Number(v.precio) * factor));
      await tx.variante.update({ where: { id: v.id }, data: { precio: nuevo } });
      nVariantes += 1;
    }
    return { productos: nProductos, variantes: nVariantes, porcentaje: p };
  });

  await auditoria.registrarSinRiesgo({
    empresaId,
    actor: actor || { nombre: 'Asistente del negocio (confirmado por el dueño)', rol: 'OWNER' },
    accion: 'PRECIOS_CAMBIADOS',
    entidad: 'Producto',
    detalle: { porcentaje: p, productos: resultado.productos, variantes: resultado.variantes, origen: 'asistente' },
  });
  return resultado;
}

module.exports = { ErrorAccion, MAX_PORCENTAJE, aplicarCambioPrecios };
