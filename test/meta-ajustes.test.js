// Configuración de Meta de la plataforma (superadmin) y credenciales de la API de WhatsApp.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const M = require('../lib/services/metaAjustes');
const W = require('../lib/services/whatsappCredenciales');
const { registrarCliente } = require('../lib/services/auth');
const cripto = require('../lib/crypto');

const SECRETO = 'secreto-de-prueba-123456';
const empresas = [];

before(async () => {
  await prisma.metaConfiguracion.deleteMany({ where: { id: 1 } });
});

after(async () => {
  await prisma.metaConfiguracion.deleteMany({ where: { id: 1 } });
  await prisma.empresa.deleteMany({ where: { id: { in: empresas } } });
});

describe('configuración de Meta (superadmin)', () => {
  test('sin nada cargado usa las variables de entorno', async () => {
    await M.cargar();
    const env = { META_APP_ID: '111111', META_APP_SECRET: 'env-secreto-123456', WHATSAPP_VERIFY_TOKEN: 'verificar-del-entorno' };
    assert.equal(M.entornoSync(env).META_APP_ID, '111111');
    assert.equal(M.verifyTokenSync(env), 'verificar-del-entorno');
    assert.equal(M.verifyTokenSync({}), M.VERIFY_POR_DEFECTO);
  });

  test('lo guardado en la base gana sobre el entorno y el secreto va cifrado', async () => {
    await M.guardar({ appId: '2222222', appSecret: SECRETO, configId: '3333333', verifyToken: 'token-de-proshop-1' });
    const env = { META_APP_ID: '111111' };
    const e = M.entornoSync(env);
    assert.equal(e.META_APP_ID, '2222222');
    assert.equal(e.META_APP_SECRET, SECRETO);
    assert.equal(e.META_EMBEDDED_SIGNUP_CONFIG_ID, '3333333');
    assert.equal(M.verifyTokenSync(env), 'token-de-proshop-1');
    const fila = await prisma.metaConfiguracion.findUnique({ where: { id: 1 } });
    assert.notEqual(fila.appSecretCifrado, SECRETO);
    assert.equal(cripto.descifrar(fila.appSecretCifrado), SECRETO);
  });

  test('dejar el secreto vacío conserva el guardado', async () => {
    const v = await M.guardar({ appId: '2222222', appSecret: '', configId: '3333333', verifyToken: 'token-de-proshop-1' });
    assert.equal(v.secretoGuardado, true);
    assert.equal(M.secretoAppSync({}), SECRETO);
  });

  test('la vista nunca muestra el secreto completo', async () => {
    const v = await M.vista({});
    assert.equal(JSON.stringify(v).includes(SECRETO), false);
    assert.equal(v.listo, true);
  });

  test('valida lo que se escribe', async () => {
    await assert.rejects(() => M.guardar({ appId: 'abc' }), /App ID/);
    await assert.rejects(() => M.guardar({ configId: '12' }), /Config ID/);
    await assert.rejects(() => M.guardar({ verifyToken: 'corto' }), /verify token/);
    await assert.rejects(() => M.guardar({ appSecret: 'muy-corto' }), /App Secret/);
  });
});

describe('credenciales de la API de WhatsApp', () => {
  let agenteId;
  before(async () => {
    const { empresa } = await registrarCliente({ empresa: 'Negocio Meta', nombre: 'Ana', email: `meta-${Date.now()}@test.local`, password: 'clave-segura-1' });
    empresas.push(empresa.id);
    agenteId = (await prisma.agente.findFirst({ where: { empresaId: empresa.id } })).id;
  });

  test('guarda el número, el WABA y el token cifrado; con número y token queda conectado', async () => {
    const r = await W.guardarApi({ agenteId, phoneNumberId: '123456789012345', wabaId: '987654321098765', token: 'token-api-de-prueba' });
    assert.deepEqual(r, { ok: true, estado: 'CONECTADO' });
    const c = await prisma.conexionWhatsApp.findUnique({ where: { agenteId } });
    assert.equal(c.modo, 'MANUAL');
    assert.equal(cripto.descifrar(c.tokenCifrado), 'token-api-de-prueba');
  });

  test('un campo vacío no borra el token guardado', async () => {
    const r = await W.guardarApi({ agenteId, phoneNumberId: '123456789012345', wabaId: '', token: '' });
    assert.equal(r.estado, 'CONECTADO');
    const c = await prisma.conexionWhatsApp.findUnique({ where: { agenteId } });
    assert.equal(cripto.descifrar(c.tokenCifrado), 'token-api-de-prueba');
  });

  test('rechaza un Phone Number ID que no es numérico', async () => {
    const r = await W.guardarApi({ agenteId, phoneNumberId: '+591 7123', token: '' });
    assert.equal(r.ok, false);
    assert.match(r.error, /Phone Number ID/);
  });
});
