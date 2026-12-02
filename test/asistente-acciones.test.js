// Aplicar un cambio de precios desde el asistente: solo en el negocio que lo confirma, con validación y auditoría.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const Acc = require('../lib/services/asistenteAcciones');

const SLUG_A = 'test-acciones-a';
const SLUG_B = 'test-acciones-b';
let a; let b; let pA; let pB; let pInactivo; let vA;

const precio = async (id) => Number((await prisma.producto.findUnique({ where: { id } })).precio);

before(async () => {
  await prisma.empresa.deleteMany({ where: { slug: { in: [SLUG_A, SLUG_B] } } });
  a = await prisma.empresa.create({ data: { nombre: 'Negocio A acciones', slug: SLUG_A } });
  b = await prisma.empresa.create({ data: { nombre: 'Negocio B acciones', slug: SLUG_B } });
  pA = await prisma.producto.create({ data: { empresaId: a.id, nombre: 'Polera A', precio: 100, stock: 1 } });
  pInactivo = await prisma.producto.create({ data: { empresaId: a.id, nombre: 'Descontinuada A', precio: 50, stock: 0, activo: false } });
  vA = await prisma.variante.create({ data: { productoId: pA.id, atributos: { Talla: 'M' }, precio: 200, stock: 1 } });
  pB = await prisma.producto.create({ data: { empresaId: b.id, nombre: 'Polera B', precio: 100, stock: 1 } });
});

after(async () => {
  await prisma.empresa.deleteMany({ where: { id: { in: [a.id, b.id] } } });
});

describe('cambio de precios aplicado por el asistente', () => {
  test('sube el precio de los productos activos de su negocio y de sus variantes', async () => {
    const r = await Acc.aplicarCambioPrecios({ empresaId: a.id, porcentaje: 10 });
    assert.equal(r.productos, 1);
    assert.equal(r.variantes, 1);
    assert.equal(await precio(pA.id), 110);
    assert.equal(Number((await prisma.variante.findUnique({ where: { id: vA.id } })).precio), 220);
  });

  test('no toca productos inactivos', async () => {
    assert.equal(await precio(pInactivo.id), 50);
  });

  test('no cambia nada de otro negocio', async () => {
    assert.equal(await precio(pB.id), 100);
  });

  test('rechaza porcentajes inválidos sin cambiar precios', async () => {
    await assert.rejects(() => Acc.aplicarCambioPrecios({ empresaId: a.id, porcentaje: 0 }), /distinto de 0/);
    await assert.rejects(() => Acc.aplicarCambioPrecios({ empresaId: a.id, porcentaje: 150 }), /entre/);
    await assert.rejects(() => Acc.aplicarCambioPrecios({ empresaId: a.id, porcentaje: 'mucho' }), /entre|distinto/);
    assert.equal(await precio(pA.id), 110);
  });

  test('baja el precio y nunca deja un precio negativo', async () => {
    await Acc.aplicarCambioPrecios({ empresaId: a.id, porcentaje: -50 });
    assert.equal(await precio(pA.id), 55);
  });

  test('queda registrado en la auditoría del negocio', async () => {
    const filas = await prisma.auditoria.findMany({ where: { empresaId: a.id, accion: 'PRECIOS_CAMBIADOS' } });
    assert.ok(filas.length >= 2);
  });
});
