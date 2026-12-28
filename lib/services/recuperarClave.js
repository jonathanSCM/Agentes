'use strict';
// lib/services/recuperarClave.js
//
// "¿Olvidaste tu contraseña?". El enlace lleva una firma sobre el usuario, el vencimiento y su clave actual:
// no hace falta guardar nada, vence en una hora y deja de servir apenas la clave cambia.
// El correo sale por Resend (RESEND_API_KEY). Sin la clave la pagina deriva a una persona.

const crypto = require('crypto');
const { prisma } = require('../db');
const { hashPassword } = require('./auth');

const VIGENCIA_MS = 60 * 60 * 1000;
const MIN_CLAVE = 8;

const configurado = () => Boolean(process.env.RESEND_API_KEY && process.env.SESSION_SECRET);

const firmar = (usuario, vence) => crypto.createHmac('sha256', process.env.SESSION_SECRET || '')
  .update(`${usuario.id}|${vence}|${usuario.passwordHash}`).digest('base64url');

function crearToken(usuario, ahora = Date.now()) {
  const vence = ahora + VIGENCIA_MS;
  return `${usuario.id}.${vence}.${firmar(usuario, vence)}`;
}

/** El usuario del enlace, o null si vencio, ya se uso o fue alterado. */
async function usuarioDeToken(token, ahora = Date.now()) {
  const [id, vence, firma] = String(token || '').split('.');
  if (!/^\d+$/.test(id) || !/^\d+$/.test(vence) || !firma || Number(vence) < ahora) return null;
  const usuario = await prisma.usuario.findUnique({ where: { id: Number(id) } });
  if (!usuario) return null;
  const esperada = Buffer.from(firmar(usuario, Number(vence)));
  const recibida = Buffer.from(firma);
  return esperada.length === recibida.length && crypto.timingSafeEqual(esperada, recibida) ? usuario : null;
}

async function enviarPorResend({ to, subject, text }, pedir = fetch) {
  const r = await pedir('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.RESEND_FROM || 'ProShop <soporte@proshop.lat>', to: [to], subject, text }),
    signal: AbortSignal.timeout(10000),
  });
  // Solo el codigo: la respuesta puede repetir el correo del usuario.
  if (!r.ok) throw new Error(`Resend respondio ${r.status}`);
}

// Un pedido por correo cada 2 minutos: nadie puede llenarle la casilla a otro.
const pedidos = new Map();

/** Siempre termina igual exista o no la cuenta: la pagina no revela quien esta registrado. */
async function solicitar(email, { baseUrl, enviar = enviarPorResend, ahora = Date.now() } = {}) {
  const correo = String(email || '').trim().toLowerCase().slice(0, 200);
  if (!correo || ahora - (pedidos.get(correo) || 0) < 2 * 60 * 1000) return;
  pedidos.set(correo, ahora);
  if (pedidos.size > 5000) pedidos.clear();
  const usuario = await prisma.usuario.findUnique({ where: { email: correo } });
  if (!usuario) return;
  const enlace = `${baseUrl}/restablecer?t=${crearToken(usuario, ahora)}`;
  try {
    await enviar({ to: usuario.email, subject: 'Cambia tu contraseña de ProShop', text: `Hola ${usuario.nombre}:\n\nPara poner una contraseña nueva abre este enlace (vale por una hora):\n${enlace}\n\nSi no lo pediste, ignora este correo: tu contraseña no cambia.` });
  } catch (err) { console.error('[recuperarClave] no se pudo enviar el correo:', err.message); }
}

/** Devuelve { ok, error? }. */
async function cambiar(token, password) {
  const usuario = await usuarioDeToken(token);
  if (!usuario) return { ok: false, error: 'El enlace venció o ya se usó. Pide uno nuevo.' };
  if (String(password || '').length < MIN_CLAVE) return { ok: false, error: `La contraseña necesita al menos ${MIN_CLAVE} caracteres.` };
  await prisma.usuario.update({ where: { id: usuario.id }, data: { passwordHash: hashPassword(String(password)) } });
  return { ok: true };
}

module.exports = { configurado, enviarPorResend, crearToken, usuarioDeToken, solicitar, cambiar, MIN_CLAVE };
