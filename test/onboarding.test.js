// Guía de configuración, catálogo de países y plan a medida.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { prisma } = require('../lib/db');
const { registrarCliente } = require('../lib/services/auth');
const G = require('../lib/services/onboarding');
const M = require('../lib/services/planModulos');
const paises = require('../lib/services/paises');
const solicitudes = require('../lib/services/solicitudesPlan');
const { esZonaValida } = require('../lib/services/tiempo');

const empresas = [];
let n = 0;
async function nueva() {
  n += 1;
  const { empresa } = await registrarCliente({ empresa: `Guia ${n}`, nombre: 'Ana', email: `guia-${Date.now()}-${n}@test.local`, password: 'clave-segura-1' });
  empresas.push(empresa.id);
  await G.iniciar(empresa.id);
  return empresa.id;
}
const empresaDe = (id) => prisma.empresa.findUnique({ where: { id } });

after(async () => { await prisma.empresa.deleteMany({ where: { id: { in: empresas } } }); });

describe('países', () => {
  test('cada país tiene bandera, moneda y zonas válidas', () => {
    for (const p of paises.PAISES) {
      assert.ok(paises.MONEDAS[p.moneda], p.codigo);
      assert.ok(p.zonas.every(([z]) => esZonaValida(z)), p.codigo);
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', paises.bandera(p.codigo))), p.codigo);
    }
  });
});

describe('plan a medida', () => {
  before(async () => {
    for (const [codigo, precioUsd, creditosMes] of [['AGENTE', 490, 3900], ['POS', 500, 2600], ['PANEL', 400, 0]]) await M.guardarPrecio(codigo, { precioUsd, creditosMes });
  });

  test('el agente va siempre y el precio es la suma o el del plan visible', async () => {
    assert.deepEqual(M.normalizar(['PANEL', 'cualquiera']), ['AGENTE', 'PANEL']);
    const { combos } = await M.combinaciones();
    assert.equal(combos.length, 4);
    assert.equal(combos.find((c) => c.clave === 'AGENTE_PANEL').precioUsd, 890);
  });

  test('pedir una combinación sin plan visible crea un plan oculto', async () => {
    const id = await nueva();
    const s = await solicitudes.crear(id, { meses: 1, modulos: ['PANEL'] });
    const plan = await prisma.plan.findUnique({ where: { id: s.planId } });
    assert.equal(plan.oculto, true);
    assert.equal(Number(plan.mensualidadUsd), 890);
    assert.deepEqual(plan.modulos, ['AGENTE', 'PANEL']);
    // Un plan oculto no se puede pedir por su número.
    await assert.rejects(() => solicitudes.crear(id, { meses: 1, planId: plan.id }), /no está disponible/);
  });
});

describe('guía de configuración', () => {
  test('no deja saltar los pasos obligatorios ni omitirlos', async () => {
    const id = await nueva();
    const estado = G.estadoDe(await empresaDe(id));
    assert.equal(G.siguientePaso(estado), 'pais');
    assert.equal(G.pasoPermitido(estado, 'listo'), 'pais');
    await assert.rejects(() => G.omitir(id, 'plan'), /necesario/);
  });

  test('una tienda queda configurada y solo entonces puede activar', async () => {
    const id = await nueva();
    await G.guardar(id, 'pais', { pais: 'AR', moneda: 'ARS', zona_AR: 'America/Argentina/Buenos_Aires' });
    await G.guardar(id, 'negocio', { modeloNegocio: 'PRODUCTOS', rubro_PRODUCTOS: 'ropa' });
    await G.guardar(id, 'plan', { modulos: ['AGENTE', 'POS'] });
    await G.guardar(id, 'whatsapp', { modo: 'COEXISTENCE' });
    await G.guardar(id, 'ajustes', { aceptaEfectivo: '1' });
    await G.guardar(id, 'asistente', { nombre: 'Sofi', tono: 'cercano y amable', registro: 'vos' });
    await G.guardar(id, 'oferta', { categorias: ['Poleras'], otrasCategorias: 'Gorras', prod_nombre_0: 'Polera básica', prod_precio_0: '1,500.50', prod_stock_0: '3', prod_categoria_0: 'Poleras' });
    const e = await empresaDe(id);
    assert.deepEqual([e.pais, e.moneda, e.rubro], ['AR', 'ARS', 'ropa']);
    assert.deepEqual(G.estadoDe(e).modulos, ['AGENTE', 'POS']);
    const producto = await prisma.producto.findFirst({ where: { empresaId: id } });
    assert.equal(Number(producto.precio), 1500.5);
    assert.equal(await prisma.categoria.count({ where: { empresaId: id } }), 2);
    await assert.rejects(() => G.terminar(id, { activar: true }), /WhatsApp/);
    const agente = await G.agenteDe(id);
    await prisma.conexionWhatsApp.create({ data: { agenteId: agente.id, estado: 'CONECTADO', numeroVisible: '+54 11 2345-6789' } });
    await G.terminar(id, { activar: true });
    assert.equal(G.pendiente(await empresaDe(id)), false);
    assert.equal((await prisma.agente.findFirst({ where: { empresaId: id } })).estado, 'ACTIVO');
  });

  test('un negocio de citas carga servicios, equipo y horario sin repetirlos', async () => {
    const id = await nueva();
    await G.guardar(id, 'pais', { pais: 'PE' });
    await G.guardar(id, 'negocio', { modeloNegocio: 'CITAS', rubro_CITAS: 'salon' });
    const datos = { serv_nombre_0: 'Corte', serv_duracion_0: '30', serv_precio_0: '40', recurso: 'Carla', dias: ['1', '2'], desde: '09:00', hasta: '18:00' };
    await G.guardar(id, 'oferta', datos);
    await G.guardar(id, 'oferta', datos);
    assert.equal(await prisma.servicio.count({ where: { empresaId: id } }), 1);
    assert.equal(await prisma.recurso.count({ where: { empresaId: id } }), 1);
    assert.equal(await prisma.horarioAtencion.count({ where: { empresaId: id } }), 2);
    await assert.rejects(() => G.guardar(id, 'oferta', { dias: ['1'], desde: '18:00', hasta: '09:00' }), /horario/);
  });

  test('las cuentas anteriores no usan la guía', async () => {
    assert.equal(G.pendiente({ onboarding: null }), false);
  });
});
