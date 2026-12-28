const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectarPais } = require('../lib/services/geo');

test('país por IP: direcciones conocidas, IPv4 mapeada y casos sin país', () => {
  assert.equal(detectarPais('8.8.8.8'), 'US');
  assert.equal(detectarPais('::ffff:8.8.8.8'), 'US');
  for (const ip of [null, '', '127.0.0.1', '::1', 'no-es-una-ip']) assert.equal(detectarPais(ip), null, String(ip));
});
