'use strict';
// lib/services/modeloNegocio.js
//
// Que hace un negocio: vende productos, agenda citas o las dos cosas (MIXTO).
// Todo el que pregunte "es de citas?" o "vende?" pasa por aca.

const MODELOS = ['PRODUCTOS', 'CITAS', 'MIXTO'];
const vende = (modelo) => modelo !== 'CITAS';
const agendaCitas = (modelo) => modelo === 'CITAS' || modelo === 'MIXTO';

module.exports = { MODELOS, vende, agendaCitas };
