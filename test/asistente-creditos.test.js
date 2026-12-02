// El asistente cobra créditos según lo que responde: sistema 1, IA 2, artefacto 3, cambio de precios 3, período 3 meses 4, año 6.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const A = require('../lib/services/asistenteNegocio');
const C = require('../lib/services/creditos');

const SLUG = 'test-asistente-creditos';
let empresaId;
const saldo = async () => (await C.saldo(empresaId)).total;
const ia = async () => 'Empezá por promocionar los productos de la semana.';
const noLlamar = async () => { throw new Error('no debería llamarse'); };

before(async () => {
  await prisma.empresa.deleteMany({ where: { slug: SLUG } });
  const e = await prisma.empresa.create({ data: { nombre: 'Tienda créditos asistente', slug: SLUG } });
  empresaId = e.id;
  await C.otorgar({ empresaId, origen: "COMPRA", cantidad: 500, clave: "saldo-inicial-asistente" });
  process.env.OPENAI_API_KEY = 'clave-de-prueba';
  process.env.CREDITOS_MODO = 'ACTIVO';
});

after(async () => {
  delete process.env.CREDITOS_MODO;
  delete process.env.OPENAI_API_KEY;
  await prisma.empresa.deleteMany({ where: { slug: SLUG } });
});

describe('costo por tipo de respuesta', () => {
  test('sistema 1, IA 2, artefacto 3, cambio de precios 3, 3 meses 4, año 6', () => {
    assert.equal(A.costoDeRespuesta({ pregunta: 'dame un consejo', origen: 'base' }).creditos, 1);
    assert.equal(A.costoDeRespuesta({ pregunta: 'dame un consejo', origen: 'ia' }).creditos, 2);
    assert.equal(A.costoDeRespuesta({ pregunta: 'ventas de hoy', origen: 'rapida', conArtefacto: true }).creditos, 3);
    assert.equal(A.costoDeRespuesta({ pregunta: 'subo precios 10%', origen: 'simulacion', conArtefacto: true }).creditos, 3);
    assert.equal(A.costoDeRespuesta({ pregunta: 'reporte de los últimos 3 meses', origen: 'ia' }).creditos, 4);
    assert.equal(A.costoDeRespuesta({ pregunta: 'reporte del último año', origen: 'ia' }).creditos, 6);
  });

  test('una respuesta del sistema sin artefacto cuesta 1 y la de IA 2', async () => {
    const antes = await saldo();
    const r = await A.preguntar({ empresaId, pregunta: 'quiero cargar producto', base: [{ id: 1, activo: true, titulo: 'Cargar', palabras: ['cargar producto'], respuesta: 'Entrá a Productos.', artefacto: null }], ia: noLlamar });
    assert.equal(r.origen, 'base');
    assert.equal(r.creditos, 1);
    assert.equal(await saldo(), antes - 1);

    const antes2 = await saldo();
    const r2 = await A.preguntar({ empresaId, pregunta: 'dame un consejo para vender más', base: [], ia });
    assert.equal(r2.origen, 'ia');
    assert.equal(r2.creditos, 2);
    assert.equal(await saldo(), antes2 - 2);
  });

  test('una respuesta con artefacto cuesta 3', async () => {
    const antes = await saldo();
    const r = await A.preguntar({ empresaId, pregunta: '¿cómo van mis ventas hoy?', base: [], ia: noLlamar });
    assert.equal(r.origen, 'rapida');
    assert.equal(r.creditos, 3);
    assert.equal(await saldo(), antes - 3);
  });

  test('la simulación de precios cuesta 3', async () => {
    const antes = await saldo();
    const r = await A.preguntar({ empresaId, pregunta: '¿qué pasa si subo todos los precios un 10%?', base: [], ia: noLlamar });
    assert.equal(r.origen, 'simulacion');
    assert.equal(r.creditos, 3);
    assert.equal(await saldo(), antes - 3);
  });

  test('una pregunta por el último año a la IA cuesta 6', async () => {
    const antes = await saldo();
    const r = await A.preguntar({ empresaId, pregunta: 'dame un consejo sobre el último año', base: [], ia });
    assert.equal(r.origen, 'ia');
    assert.equal(r.creditos, 6);
    assert.equal(await saldo(), antes - 6);
  });
});

describe('sin saldo o con falla de la IA', () => {
  test('sin saldo no se llama a la IA y no se responde con un artefacto', async () => {
    const actual = await saldo();
    await C.consumir({ empresaId, cantidad: actual, accion: 'TURNO_IA', clave: `vaciar-${Date.now()}` });
    let llamadas = 0;
    const r = await A.preguntar({ empresaId, pregunta: 'dame un consejo para vender más', base: [], ia: async () => { llamadas += 1; return ia(); } });
    assert.equal(llamadas, 0);
    assert.equal(r.origen, 'sin_ia');
    assert.equal(r.artefacto, null);
    assert.equal(r.respuesta, A.MSG_SIN_CREDITOS);
  });

  test('si la IA no responde, el cobro se devuelve', async () => {
    await C.otorgar({ empresaId, origen: 'COMPRA', cantidad: 20, clave: `compra-falla-${Date.now()}` });
    const antes = await saldo();
    const r = await A.preguntar({ empresaId, pregunta: 'otro consejo para mi tienda', base: [], ia: async () => { throw new Error('caída'); } });
    assert.equal(r.origen, 'sin_ia');
    // La respuesta de respaldo (con artefacto) sí se cobra: 3.
    assert.equal(await saldo(), antes - 3);
  });
});
