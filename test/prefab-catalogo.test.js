// Pedidos de catálogo: si la IA no resuelve el mensaje de compra, se muestra el menú de categorías en vez de derivar.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../lib/services/turnoPrefab');

describe('pedido de catálogo', () => {
  test('reconoce las formas en que el cliente pide ver productos', () => {
    for (const t of [
      'Quiero comprar un producto de su catálogo',
      'Que productos vendes?',
      '¿Qué productos tienen?',
      'quiero ver el catálogo',
      'que vendes',
      'Muéstrame lo que tienen',
    ]) assert.equal(T.esPedidoDeCatalogo(t), true, t);
  });

  test('no confunde otros mensajes con un pedido de catálogo', () => {
    for (const t of ['hola', 'gracias', 'cuánto cuesta el envío', 'a qué hora abren']) {
      assert.equal(T.esPedidoDeCatalogo(t), false, t);
    }
  });
});
