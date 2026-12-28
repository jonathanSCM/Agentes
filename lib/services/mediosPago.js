'use strict';
// lib/services/mediosPago.js
//
// Medios de pago que un negocio acepta. Efectivo y QR en todos los paises; en Peru ademas Yape, Plin,
// transferencia y tarjeta. El asistente solo nombra los que el dueño marco.

const EXTRAS = { PE: [['YAPE', 'Yape'], ['PLIN', 'Plin'], ['TRANSFERENCIA', 'Transferencia']] };
const extrasDe = (pais) => EXTRAS[pais] || [];
const conTarjeta = (pais) => pais === 'PE';
const NOMBRES = { YAPE: 'Yape', PLIN: 'Plin', TRANSFERENCIA: 'transferencia' };

/** Nombres de los medios que acepta el negocio, para decirselos al cliente. */
function nombresDe(config) {
  const c = config || {};
  const lista = (c.mediosPago || []).map((m) => NOMBRES[m]).filter(Boolean);
  if (c.aceptaQr) lista.push('QR');
  if (!config || c.aceptaEfectivo !== false) lista.push('efectivo');
  if (c.aceptaTarjeta) lista.push('tarjeta');
  return lista;
}

module.exports = { extrasDe, conTarjeta, nombresDe, CODIGOS: Object.keys(NOMBRES) };
