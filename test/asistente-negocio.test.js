// Asistente del negocio: simulación de precios, respuestas sin IA, base de conocimiento y revisión de cifras.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const A = require('../lib/services/asistenteNegocio');
const C = require('../lib/services/asistenteConocimiento');

const SLUG = 'test-asistente-negocio';
let empresaId;

const datosFijos = {
  moneda: 'BOB', simbolo: 'Bs',
  hoy: { periodo: 'Hoy', ingresos: 150, ventas: 2, ticketPromedio: 75, utilidad: null, margen: null, variacionIngresos: null, canal: { mostrador: { ventas: 1, ingresos: 50 }, whatsapp: { ventas: 1, ingresos: 100 } }, serie: [], masVendidos: [], porCobrar: { pedidos: 0, monto: 0 }, embudo: {} },
  semana: { periodo: '7d', ingresos: 900, ventas: 9, ticketPromedio: 100, utilidad: 300, margen: 33.3, variacionIngresos: 12.5, canal: { mostrador: { ventas: 4, ingresos: 400 }, whatsapp: { ventas: 5, ingresos: 500 } }, serie: [{ dia: '2026-12-01', total: 300 }, { dia: '2026-12-02', total: 600 }], masVendidos: [{ nombre: 'Polera básica', unidades: 6, ingresos: 600 }], porCobrar: { pedidos: 2, monto: 250 }, embudo: {} },
  mes: { periodo: '30d', ingresos: 3600, ventas: 36, ticketPromedio: 100, utilidad: 1200, margen: 33.3, variacionIngresos: -4, canal: { mostrador: { ventas: 16, ingresos: 1600 }, whatsapp: { ventas: 20, ingresos: 2000 } }, serie: [], masVendidos: [], porCobrar: { pedidos: 0, monto: 0 }, embudo: {} },
  stockBajo: [{ nombre: 'Gorra', stock: 2 }],
};

before(async () => {
  await prisma.empresa.deleteMany({ where: { slug: SLUG } });
  const e = await prisma.empresa.create({ data: { nombre: 'Tienda de prueba asistente', slug: SLUG } });
  empresaId = e.id;
  await prisma.producto.create({ data: { empresaId, nombre: 'Polera básica', precio: 100, stock: 5, fotos: ['https://ejemplo.test/polera.jpg'] } });
  await prisma.producto.create({ data: { empresaId, nombre: 'Gorra', precio: 50, stock: 2 } });
});

after(async () => {
  await prisma.empresa.deleteMany({ where: { slug: SLUG } });
});

describe('simulación de precios', () => {
  test('entiende subir o bajar un porcentaje', () => {
    assert.deepEqual(A.detectarSimulacion('¿qué pasa si subo todos los precios un 10%?'), { porcentaje: 10 });
    assert.deepEqual(A.detectarSimulacion('bajar precios 5%'), { porcentaje: -5 });
    assert.deepEqual(A.detectarSimulacion('y si aumento los precios un 7,5 por ciento'), { porcentaje: 7.5 });
  });

  test('no confunde una simulación con otra pregunta', () => {
    assert.equal(A.detectarSimulacion('vendí 10% más esta semana'), null);
    assert.equal(A.detectarSimulacion('subí los precios'), null);
    assert.equal(A.detectarSimulacion('cuántos precios tengo cargados'), null);
    assert.equal(A.detectarSimulacion('subir precios 0%'), null);
  });
});

describe('respuestas sin IA', () => {
  test('ventas de hoy, de la semana y del mes', () => {
    assert.match(A.respuestaRapida('¿cómo van mis ventas hoy?', datosFijos).texto, /Hoy: Bs 150/);
    assert.deepEqual(A.respuestaRapida('ventas de hoy', datosFijos).artefacto, { tipo: 'resumen', periodo: 'hoy' });
    assert.equal(A.respuestaRapida('ventas de la semana', datosFijos).artefacto.periodo, 'semana');
    assert.equal(A.respuestaRapida('cuánto vendí este mes', datosFijos).artefacto.periodo, 'mes');
  });

  test('stock, cobros, más vendidos y gráfico', () => {
    assert.equal(A.respuestaRapida('qué me conviene reponer', datosFijos).artefacto.tipo, 'stock');
    assert.equal(A.respuestaRapida('cuánto me deben', datosFijos).artefacto.tipo, 'cobros');
    assert.equal(A.respuestaRapida('qué es lo que más vendo', datosFijos).artefacto.tipo, 'ranking');
    assert.equal(A.respuestaRapida('ventas por día', datosFijos).artefacto.tipo, 'tendencia');
  });

  test('una pregunta que no es de números no se responde aquí', () => {
    assert.equal(A.respuestaRapida('hola, buen día', datosFijos), null);
  });
});

describe('artefactos con cifras reales', () => {
  test('el ranking trae la foto del producto', async () => {
    const a = await A.construirArtefacto('ranking', empresaId, datosFijos);
    assert.equal(a.filas[0].foto, 'https://ejemplo.test/polera.jpg');
    const html = await A.htmlDeArtefacto(a);
    assert.match(html, /Polera básica/);
    assert.match(html, /arte-foto/);
  });

  test('la simulación calcula el precio nuevo sin cambiar nada', async () => {
    const a = await A.simularPrecios(empresaId, 10, datosFijos);
    const polera = a.filas.find((f) => f.nombre === 'Polera básica');
    assert.equal(polera.antes, 100);
    assert.equal(polera.despues, 110);
    assert.equal((await prisma.producto.findFirst({ where: { empresaId, nombre: 'Polera básica' } })).precio.toString(), '100');
  });
});

describe('base de conocimiento', () => {
  const base = [
    { id: 1, activo: true, titulo: 'Stock', palabras: ['stock bajo'], respuesta: 'r1', artefacto: 'stock' },
    { id: 2, activo: true, titulo: 'Stock y ventas', palabras: ['stock bajo', 'ventas'], respuesta: 'r2', artefacto: null },
    { id: 3, activo: false, titulo: 'Apagada', palabras: ['pedidos'], respuesta: 'r3', artefacto: null },
  ];

  test('elige la entrada con más palabras que calzan y ignora las apagadas', () => {
    assert.equal(C.coincidencia('¿tengo stock bajo y cómo van las ventas?', base).id, 2);
    assert.equal(C.coincidencia('tengo stock bajo', base).id, 1);
    assert.equal(C.coincidencia('mis pedidos de hoy', base), null);
  });

  test('una palabra clave calza por palabras completas, no por pedazos', () => {
    assert.equal(C.coincidencia('estoy chequeando el stockbajito', base), null);
  });

  test('no se puede guardar sin palabras clave ni respuesta', () => {
    assert.throws(() => C.validar({ titulo: 'X', palabras: [], respuesta: 'hola' }), /palabra clave/);
    assert.throws(() => C.validar({ titulo: 'X', palabras: ['x'], respuesta: '' }), /respuesta/);
    assert.equal(C.validar({ titulo: 'X', palabras: 'Stock Bajo, ventas', respuesta: 'hola', artefacto: 'inventado' }).artefacto, null);
  });
});

describe('preguntas completas', () => {
  test('una entrada de la base responde sin IA y trae su artefacto', async () => {
    const entradas = [{ id: 9, activo: true, titulo: 'Stock', palabras: ['reponer'], respuesta: 'Mirá el stock.', artefacto: 'stock' }];
    const r = await A.preguntar({ empresaId, pregunta: 'qué debo reponer', base: entradas, ia: async () => { throw new Error('no debería llamarse'); } });
    assert.equal(r.origen, 'rapida');
    const previo = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
    const r2 = await A.preguntar({ empresaId, pregunta: 'consejos para mi tienda', base: entradas, ia: async () => { throw new Error('no debería llamarse'); } });
    assert.equal(r2.origen, 'sin_ia');
    if (previo !== undefined) process.env.OPENAI_API_KEY = previo;
  });

  test('si la IA inventa una cifra, se descarta y se responde con el resumen', async () => {
    const previo = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'clave-de-prueba';
    try {
      const r = await A.preguntar({ empresaId, pregunta: 'dame un consejo para vender más', base: [], ia: async () => 'Deberías vender 987.654 unidades más.' });
      assert.equal(r.origen, 'sin_ia');
      const buena = await A.preguntar({ empresaId, pregunta: 'dame un consejo para vender más', base: [], ia: async () => 'Empezá por promocionar los productos de la semana.' });
      assert.equal(buena.origen, 'ia');
    } finally {
      if (previo === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previo;
    }
  });

  test('sin IA ni coincidencia, responde con temas que sí puede contestar', async () => {
    const previo = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const r = await A.preguntar({ empresaId, pregunta: 'quiero un consejo raro', base: [] });
      assert.equal(r.origen, 'sin_ia');
      assert.match(r.respuesta, /No tengo una respuesta/);
    } finally {
      if (previo !== undefined) process.env.OPENAI_API_KEY = previo;
    }
  });

  test('una simulación de precios llega como artefacto', async () => {
    const r = await A.preguntar({ empresaId, pregunta: '¿qué pasa si subo todos los precios un 10%?', base: [] });
    assert.equal(r.origen, 'simulacion');
    assert.equal(r.artefacto.tipo, 'simulacion_precios');
    assert.match(r.artefactoHtml, /arte-cambio/);
  });
});
