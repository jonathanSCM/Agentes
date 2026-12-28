// Recuperar contraseña: el enlace vence, sirve una sola vez y la pagina no revela quien tiene cuenta.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'secreto-de-prueba';
const { prisma } = require('../lib/db');
const R = require('../lib/services/recuperarClave');

const EMAIL = 'recuperar-prueba@ejemplo.test';
let usuario;
before(async () => {
  await prisma.usuario.deleteMany({ where: { email: EMAIL } });
  usuario = await prisma.usuario.create({ data: { email: EMAIL, nombre: 'Ana', passwordHash: 'x:y' } });
});
after(async () => { await prisma.usuario.deleteMany({ where: { email: EMAIL } }); });

test('el enlace solo se envia a cuentas que existen, sin decir cuales', async () => {
  const enviados = [];
  const opciones = { baseUrl: 'https://ejemplo.test', enviar: async (m) => enviados.push(m) };
  await R.solicitar('nadie@ejemplo.test', opciones);
  await R.solicitar(EMAIL.toUpperCase(), opciones);
  await R.solicitar(EMAIL, opciones); // repetido enseguida: no se reenvia
  assert.equal(enviados.length, 1);
  assert.match(enviados[0].text, /https:\/\/ejemplo\.test\/restablecer\?t=/);
});

test('vence, no se puede alterar y sirve una sola vez', async () => {
  const token = R.crearToken(usuario);
  assert.equal((await R.usuarioDeToken(token)).id, usuario.id);
  assert.equal(await R.usuarioDeToken(token, Date.now() + 2 * 3600 * 1000), null);
  assert.equal(await R.usuarioDeToken(`${usuario.id + 1}.${token.split('.')[1]}.${token.split('.')[2]}`), null);
  assert.equal((await R.cambiar(token, 'corta')).ok, false);
  assert.equal((await R.cambiar(token, 'una-clave-larga-1')).ok, true);
  assert.equal((await R.cambiar(token, 'otra-clave-larga-2')).ok, false);
});

test('el correo sale por Resend con la clave del servidor y un fallo no repite datos', async () => {
  const antes = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = 'clave-de-prueba';
  const pedidos = [];
  await R.enviarPorResend({ to: EMAIL, subject: 's', text: 't' }, async (url, o) => { pedidos.push({ url, o }); return { ok: true }; });
  assert.equal(pedidos[0].url, 'https://api.resend.com/emails');
  assert.equal(pedidos[0].o.headers.Authorization, 'Bearer clave-de-prueba');
  assert.deepEqual(JSON.parse(pedidos[0].o.body).to, [EMAIL]);
  await assert.rejects(R.enviarPorResend({ to: EMAIL, subject: 's', text: 't' }, async () => ({ ok: false, status: 403 })), /^Error: Resend respondio 403$/);
  if (antes === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = antes;
});
