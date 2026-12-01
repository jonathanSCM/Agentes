'use strict';
// Formato de numeros: coma para miles y punto solo para decimales.

const test = require('node:test');
const assert = require('node:assert');
const { num, dinero, leerNumero } = require('../public/js/formato');
const { aCentavos } = require('../lib/services/ventaCalculo');
const { montosDe, numerosDe } = require('../lib/services/guardia');
const { interpretarPresupuesto, parsePrecio } = require('../lib/services/catalogo');

test('escribe miles con coma y decimales con punto', () => {
  assert.strictEqual(num(1500), '1,500');
  assert.strictEqual(num(19500), '19,500');
  assert.strictEqual(dinero(1990.5), '1,990.50');
  assert.strictEqual(dinero('1234567.891'), '1,234,567.89');
  assert.strictEqual(dinero(0.12345, 4), '0.1235');
  assert.strictEqual(dinero(-0), '0.00');
});

test('lee lo que escribe una persona', () => {
  const casos = {
    '1,500': 1500, '1,990.50': 1990.5, '1,234,567': 1234567, '1500': 1500, '12.5': 12.5,
    // la coma decimal se sigue aceptando
    '12,50': 12.5, '1.500,50': 1500.5, '0,500': 0.5,
  };
  for (const [texto, valor] of Object.entries(casos)) assert.strictEqual(leerNumero(texto), valor, texto);
  for (const malo of ['', 'abc', '1,50,0', '12 50']) assert.ok(Number.isNaN(leerNumero(malo)), malo);
});

test('los cobros entienden la coma de miles', () => {
  assert.strictEqual(aCentavos('1,500'), 150000);
  assert.strictEqual(aCentavos('1,990.50'), 199050);
  assert.strictEqual(aCentavos(1500), 150000);
});

test('la guardia del bot lee bien los montos con miles', () => {
  assert.deepStrictEqual(montosDe('Cuesta Bs 1,500.00 y el otro 2,000 Bs'), [1500, 2000]);
  assert.deepStrictEqual(montosDe('Sale Bs 12,50'), [12.5]);
  assert.deepStrictEqual(numerosDe('tengo 1,500 para 2 cosas'), [1500, 2]);
});

test('el presupuesto del cliente con miles', () => {
  assert.strictEqual(parsePrecio('Bs 1,500.00').monto, 1500);
  assert.deepStrictEqual(interpretarPresupuesto('entre 1,500 y 2,000'), { min: 1500, max: 2000 });
});
