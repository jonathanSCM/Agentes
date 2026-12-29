// Preguntas a un negocio de citas (auditoria PAVP-11, puntos 3, 4 y 15) y negocios que venden y agendan a la vez.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { prisma } = require('../lib/db');
const Bot = require('../lib/services/botCitas');
const citasIA = require('../lib/services/citasIA');
const { vaACitas } = require('../lib/services/caminoMixto');

const SLUG = 'test-citas-preguntas';
let empresa; let config; let seq = 0;
const tel = () => `5918${String(Date.now()).slice(-5)}${String(seq += 1).padStart(2, '0')}`;
const di = (texto, telefonoCliente = tel()) => Bot.responderCitas({ empresa, config, telefonoCliente, texto, idBoton: null });

before(async () => {
  await prisma.empresa.deleteMany({ where: { slug: SLUG } });
  empresa = await prisma.empresa.create({ data: { nombre: 'Ginger Prueba', slug: SLUG, modeloNegocio: 'CITAS', rubro: 'otro', moneda: 'PEN', pais: 'PE', onboarding: { hechos: ['ajustes'] } } });
  // Domingo sin horario: cerrado.
  for (let d = 1; d <= 5; d++) await prisma.horarioAtencion.create({ data: { empresaId: empresa.id, diaSemana: d, horaInicio: '09:00', horaFin: '18:00' } });
  await prisma.servicio.create({ data: { empresaId: empresa.id, nombre: 'Asesoria', duracionMin: 60, precio: 120 } });
  config = { aceptaEfectivo: true, aceptaQr: true, mediosPago: ['YAPE'] };
});
after(async () => { await prisma.empresa.deleteMany({ where: { slug: SLUG } }); });

test('que horario y que servicios: contesta las dos cosas y no dice que falta la direccion', async () => {
  const r = await di('¿A qué hora atienden y qué servicios ofrecen?');
  assert.match(r.respuesta, /Asesoria: 60 min/);
  assert.match(r.respuesta, /horario/i);
  assert.doesNotMatch(r.respuesta, /direcci[oó]n/i);
});

test('cita + precio + Yape en un mensaje: responde precio y pago, avisa el dia cerrado y sigue la reserva', async () => {
  const r = await di('Quiero una cita el domingo a las 10. ¿Cuánto cuesta y puedo pagar con Yape?');
  assert.match(r.respuesta, /S\/ 120/);
  assert.match(r.respuesta, /Yape/);
  assert.match(r.respuesta, /domingo no atendemos/i);
  assert.ok((r.lista && r.lista.secciones.length) || (r.botones && r.botones.length), 'ofrece seguir reservando');
});

test('un medio que no se acepta se dice, sin inventar', async () => {
  const r = await di('¿Puedo pagar con tarjeta?');
  assert.match(r.respuesta, /No tenemos tarjeta/);
});

test('lo que no sale de los datos queda como pregunta sin contestar', async () => {
  const r = await di('¿Tienen estacionamiento para bicicletas?');
  assert.equal(r.pendienteIA, true);
});

test('la IA solo elige: el texto sale siempre de los datos del negocio', async () => {
  const conFaq = { ...config, faq: [{ pregunta: '¿Atienden niños?', respuesta: 'Sí, desde los 6 años.' }] };
  const servicios = await prisma.servicio.findMany({ where: { empresaId: empresa.id } });
  const preguntar = (texto) => citasIA.preguntar({ empresa, config: conFaq, telefono: tel(), m: null }, 'x', { servicios, horario: null, ia: async () => ({ texto }) });
  assert.equal(await preguntar('{"temas": [], "pregunta": 1}'), 'Sí, desde los 6 años.');
  // Lo que la IA escriba por su cuenta se descarta.
  assert.equal(await preguntar('Sí, claro, tenemos garaje y el paquete cuesta S/ 999.'), null);
  assert.equal(await preguntar('{"temas": ["garaje"], "pregunta": 7}'), null);
});

test('vende y agenda: cada mensaje va a su camino', async () => {
  const telefono = tel();
  assert.equal(await vaACitas(empresa.id, { telefono, texto: 'quiero agendar una cita' }), true);
  assert.equal(await vaACitas(empresa.id, { telefono, texto: 'cuanto sale la asesoria' }), true);
  assert.equal(await vaACitas(empresa.id, { telefono, texto: 'tienen zapatillas?' }), false);
  assert.equal(await vaACitas(empresa.id, { telefono, texto: 'x', idBoton: 'mx:productos' }), false);
  assert.equal(await vaACitas(empresa.id, { telefono, texto: 'x', idBoton: 'ct:agendar:0:0:1:0::' }), true);
});

test('«atienden a niños» no se contesta con el horario; «atienden los lunes» sí', async () => {
  const otra = await di('¿Atienden a niños con alergias al tinte?');
  assert.doesNotMatch(JSON.stringify(otra), /09:00/);
  assert.equal(otra.pendienteIA, true, 'queda como pregunta sin contestar');
  for (const q of ['¿Atienden los lunes?', '¿A qué hora atienden?', '¿Atienden por la tarde?']) {
    assert.match((await di(q)).respuesta, /09:00/, q);
  }
});
