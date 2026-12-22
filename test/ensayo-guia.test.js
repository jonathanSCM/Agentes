// El ensayo del chat en la guía, antes de comenzar la prueba: gratis, con tope y solo desde el panel.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const { registrarCliente } = require('../lib/services/auth');
const G = require('../lib/services/onboarding');
const C = require('../lib/services/conversaciones');

const empresas = [];
after(async () => { await prisma.empresa.deleteMany({ where: { id: { in: empresas } } }); });

test('antes de la prueba se puede ensayar gratis, con un tope, y nunca con mensajes reales', async () => {
  const { empresa } = await registrarCliente({ empresa: 'Ensayo', nombre: 'Ana', email: `ensayo-${Date.now()}@test.local`, password: 'clave-segura-1' });
  empresas.push(empresa.id);
  await G.iniciar(empresa.id);
  const agente = await prisma.agente.findFirst({ where: { empresaId: empresa.id } });
  const enviar = (modoPrueba) => C.procesarMensajeEntrante({ agenteId: agente.id, telefonoCliente: 'demo', contenido: 'Hola', modoPrueba });

  assert.equal((await enviar(false)).motivo, 'AGENTE_INACTIVO');
  await prisma.agente.update({ where: { id: agente.id }, data: { estado: 'ACTIVO' } });
  const real = await enviar(false);
  assert.equal(real.motivo, 'SIN_SUSCRIPCION');
  for (let i = 0; i < C.MENSAJES_DE_ENSAYO; i += 1) {
    const r = await enviar(true);
    assert.equal(r.ok, true);
    assert.equal(r.cobrada, false);
  }
  assert.equal((await enviar(true)).motivo, 'LIMITE_ENSAYO');
  assert.equal(await prisma.suscripcion.count({ where: { empresaId: empresa.id } }), 0);
});
