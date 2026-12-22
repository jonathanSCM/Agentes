// Prueba gratis: 15 días, 500 créditos una sola vez, todo el acceso; sin créditos o vencida, el agente no contesta.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const { registrarCliente } = require('../lib/services/auth');
const P = require('../lib/services/planesCliente');
const C = require('../lib/services/creditos');
const K = require('../lib/services/creditosConsumo');
const { procesarMensajeEntrante, atenderMensaje } = require('../lib/services/conversaciones');

const empresas = [];
const dia = 24 * 60 * 60 * 1000;
let n = 0;

async function nueva() {
  n += 1;
  const { empresa } = await registrarCliente({ empresa: `Prueba Gratis ${n}`, nombre: 'Ana', email: `prueba-gratis-${Date.now()}-${n}@test.local`, password: 'clave-segura-1' });
  empresas.push(empresa.id);
  await P.comenzarPrueba(empresa.id); // el dueno la comienza al final del onboarding
  const agente = await prisma.agente.update({ where: { id: (await prisma.agente.findFirst({ where: { empresaId: empresa.id } })).id }, data: { estado: 'ACTIVO' } });
  return { empresa, agente };
}
const saldo = async (id) => (await C.saldo(id)).total;
const gastarTodo = async (id) => C.consumir({ empresaId: id, cantidad: await saldo(id), accion: 'TURNO_IA', clave: `todo-${id}-${Math.random()}` });
const mensaje = (agente, telefono, extra = {}) => procesarMensajeEntrante({ agenteId: agente.id, telefonoCliente: telefono, contenido: 'hola', ...extra });

after(async () => {
  await prisma.pruebaNumero.deleteMany({ where: { empresaId: { in: empresas } } });
  await prisma.empresa.deleteMany({ where: { id: { in: empresas } } });
});

describe('prueba gratis con créditos', () => {
  test('entrega 500 créditos una sola vez y cobra aunque el modo global no sea ACTIVO', async () => {
    const { empresa, agente } = await nueva();
    assert.equal(await saldo(empresa.id), P.CREDITOS_PRUEBA);
    await K.otorgarPlanes(new Date(Date.now() + 29 * dia), { empresaId: empresa.id });
    assert.equal(await saldo(empresa.id), P.CREDITOS_PRUEBA);
    assert.equal((await mensaje(agente, '59171000001')).ok, true);
    assert.equal(await saldo(empresa.id), P.CREDITOS_PRUEBA - 5);
  });

  test('sin créditos deja de contestar y avisa al dueño', async () => {
    const { empresa, agente } = await nueva();
    const abierta = await mensaje(agente, '59171000002');
    assert.equal(abierta.ok, true);
    await gastarTodo(empresa.id);
    const r = await atenderMensaje({ agenteId: agente.id, telefonoCliente: '59171000002', contenido: 'precio?' });
    assert.equal(r.respuesta, null);
    assert.equal((await mensaje(agente, '59171000003')).motivo, 'SIN_CREDITOS');
    const avisos = await prisma.notificacion.findMany({ where: { empresaId: empresa.id, tipo: 'USO_CREDITOS' } });
    assert.ok(avisos.some((a) => /dej/.test(`${a.titulo} ${a.mensaje}`)));
  });

  test('al terminar los 30 días no hay gracia: se bloquea el panel y el agente', async () => {
    const { empresa, agente } = await nueva();
    await prisma.suscripcion.update({ where: { empresaId: empresa.id }, data: { planFin: new Date(Date.now() - 2 * dia), periodoFin: new Date(Date.now() - 2 * dia) } });
    const v = await P.valoresDe(empresa.id);
    assert.equal(v.pruebaVencida, true);
    assert.deepEqual(v.modulos, ['AGENTE']);
    assert.equal((await mensaje(agente, '59171000004')).motivo, 'PERIODO_VENCIDO');
  });

  test('el chat de prueba no necesita ni activa el agente', async () => {
    const { empresa, agente } = await nueva();
    await prisma.agente.update({ where: { id: agente.id }, data: { estado: 'BORRADOR' } });
    assert.equal((await mensaje(agente, 'demo')).motivo, 'AGENTE_INACTIVO');
    assert.equal((await mensaje(agente, 'demo', { modoPrueba: true })).ok, true);
    assert.equal((await prisma.agente.findUnique({ where: { id: agente.id } })).estado, 'BORRADOR');
    assert.ok(await saldo(empresa.id) <= P.CREDITOS_PRUEBA);
  });

  test('un número de WhatsApp tiene una sola prueba', async () => {
    const a = await nueva(); const b = await nueva();
    for (const x of [a, b]) await prisma.conexionWhatsApp.create({ data: { agenteId: x.agente.id, numeroVisible: '+591 71999999' } });
    assert.equal((await mensaje(a.agente, '59171000005')).ok, true);
    assert.equal((await mensaje(b.agente, '59171000006')).motivo, 'PRUEBA_REPETIDA');
  });

  test('al contratar un plan deja de ser prueba y vuelve el panel', async () => {
    const { empresa } = await nueva();
    const plan = await prisma.plan.findFirst({ where: { codigo: 'AGENTE_POS_PANEL' } });
    const r = await P.asignarPlan(empresa.id, plan.id, { meses: 1 });
    assert.equal(r.suscripcion.pruebaCreditos, false);
    assert.ok(r.valores.modulos.includes('PANEL'));
  });
});
