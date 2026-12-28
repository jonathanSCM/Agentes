// El superadmin puede asignar y renovar un plan por días, además de por meses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vig = require('../lib/services/vigenciaPlan');

const desde = new Date('2026-01-10T12:00:00Z');

test('asignar por días suma exactamente esa cantidad', () => {
  assert.equal(vig.calcularFin({ desde, dias: 15 }).toISOString(), '2026-01-25T12:00:00.000Z');
  for (const dias of [0, -3, 1.5, 731]) assert.throws(() => vig.calcularFin({ desde, dias }), /días/);
});

test('renovar por días cuenta desde el vencimiento, o desde hoy si ya venció', () => {
  const vigente = vig.renovarFin({ planFin: '2026-02-01T00:00:00Z', dias: 15, ahora: desde });
  assert.equal(vigente.toISOString(), '2026-02-16T00:00:00.000Z');
  const vencido = vig.renovarFin({ planFin: '2026-01-01T00:00:00Z', dias: 2, ahora: desde });
  assert.equal(vencido.toISOString(), '2026-01-12T12:00:00.000Z');
});
