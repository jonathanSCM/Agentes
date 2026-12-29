'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { partes } = require('../lib/services/consultas');
const { respuestaPorReglas } = require('../lib/services/modoSinIA');
const citasIA = require('../lib/services/citasIA');

const config = { mediosPago: ['YAPE'], aceptaEfectivo: true, direccionTienda: 'Av. Larco 123' };
const empresa = { nombre: 'Tienda', moneda: 'PEN' };
const shampoo = { nombre: 'Shampoo', precio: 25, stock: 3, variantes: [] };

test('separa las preguntas de un mensaje y descarta saludos', () => {
  assert.equal(partes('Hola, ¿cuánto cuesta el shampoo y aceptan Yape?').length, 2);
  assert.equal(partes('buenas tardes').length, 0);
});

test('contesta todas las preguntas con los datos del negocio', () => {
  const r = respuestaPorReglas('¿Cuánto cuesta el shampoo y aceptan Yape?', { config, empresa, producto: shampoo });
  assert.match(r, /Shampoo cuesta S\/ 25/);
  assert.match(r, /Yape/);
});

test('si una parte no sale de los datos, no contesta a medias', () => {
  assert.equal(respuestaPorReglas('¿Aceptan Yape? ¿Las zapatillas sirven para correr?', { config, empresa }), null);
});

test('marca cuando falta el dato', () => {
  const r = respuestaPorReglas('¿Dónde están ubicados?', { config: {}, empresa, detalle: true });
  assert.equal(r.faltan, true);
});

test('en citas detecta la pregunta que quedó sin cubrir', () => {
  const faltan = citasIA.sinCubrir('¿Cuánto cuesta y tienen estacionamiento?', { servicios: [], config: {} });
  assert.equal(faltan.length, 1);
  assert.match(faltan[0], /estacionamiento/);
  assert.deepEqual(citasIA.sinCubrir('Quiero una cita el sábado a las 10, cuánto cuesta y puedo pagar con Yape?', { servicios: [], config: {} }), []);
});

test('«atienden» solo es una consulta de horario si habla de hora o de día', () => {
  for (const q of ['¿A qué hora atienden?', '¿Atienden los sábados?', '¿Hasta qué hora atienden?', '¿Atienden mañana?', '¿Atienden por la tarde?', '¿Atienden el fin de semana?', '¿Qué días atienden?', '¿El domingo atienden?', '¿Atienden?']) {
    assert.ok(citasIA.temasDe(q).includes('horario'), q);
  }
  for (const q of ['¿Atienden a niños con alergias al tinte?', '¿Atienden hombres?', '¿Atienden con seguro?']) {
    assert.ok(!citasIA.temasDe(q).includes('horario'), q);
  }
});
