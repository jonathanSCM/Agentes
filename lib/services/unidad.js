'use strict';
// lib/services/unidad.js
//
// En que unidad se le habla al cliente: "conversaciones" o, con CREDITOS_MODO=ACTIVO,
// "creditos". Las pantallas publicas y del panel preguntan aca, asi todo cambia a la
// vez al activar los creditos y vuelve atras si se desactivan.

const cr = require('./creditos');

/** Creditos mensuales de un plan: los cargados en el plan o sus conversaciones por la equivalencia. */
function creditosDePlan(plan) {
  if (plan.creditosMes !== null && plan.creditosMes !== undefined) return plan.creditosMes;
  return plan.convIncluidas ? plan.convIncluidas * cr.EQUIVALENCIA : plan.convIncluidas;
}

/** Creditos de un paquete (o de una compra). */
const creditosDePaquete = (p) => p.creditos || p.cantidad * cr.EQUIVALENCIA;

function unidad(env = process.env) {
  const activo = cr.modo(env) === 'ACTIVO';
  return {
    activo,
    plural: activo ? 'créditos' : 'conversaciones',
    delPlan: (p) => (activo ? creditosDePlan(p) : p.convIncluidas),
    delPaquete: (p) => (activo ? creditosDePaquete(p) : p.cantidad),
  };
}

module.exports = { unidad, creditosDePlan, creditosDePaquete };
