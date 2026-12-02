'use strict';
// lib/services/whatsappCredenciales.js
//
// Credenciales de la API de WhatsApp Business que pega el negocio (opción 2: "API").
// La usan la página de WhatsApp y el paso de WhatsApp del onboarding, así que la regla es la misma en los dos lados.
// El token se guarda cifrado. Un campo vacío no borra lo que ya estaba.

const { prisma } = require('../db');
const cripto = require('../crypto');

const NUMERO_META = /^\d{5,30}$/;

/**
 * @returns {Promise<{ ok: true, estado: string } | { ok: false, error: string }>}
 */
async function guardarApi({ agenteId, phoneNumberId, wabaId, token }) {
  const phone = String(phoneNumberId || '').trim();
  const waba = String(wabaId || '').trim();
  const tokenNuevo = String(token || '').trim();
  if (phone && !NUMERO_META.test(phone)) return { ok: false, error: 'El Phone Number ID es el número que te da Meta (solo dígitos).' };
  if (waba && !NUMERO_META.test(waba)) return { ok: false, error: 'El WhatsApp Business Account ID es el número que te da Meta (solo dígitos).' };
  if (tokenNuevo && tokenNuevo.length > 1000) return { ok: false, error: 'El token de acceso no parece válido.' };

  if (phone) {
    const choque = await prisma.conexionWhatsApp.findUnique({ where: { phoneNumberId: phone } });
    if (choque && choque.agenteId !== agenteId) return { ok: false, error: 'Ese Phone Number ID ya está registrado por otra cuenta.' };
  }

  const existente = await prisma.conexionWhatsApp.findUnique({ where: { agenteId } });
  const datos = {
    phoneNumberId: phone || null,
    wabaId: waba || null,
    ...(tokenNuevo ? { tokenCifrado: cripto.cifrar(tokenNuevo) } : {}),
  };
  if (phone) datos.modo = 'MANUAL';
  const tieneToken = Boolean(tokenNuevo) || Boolean(existente && existente.tokenCifrado);
  datos.estado = phone && tieneToken ? 'CONECTADO' : (existente ? existente.estado : 'EN_PROCESO');

  if (existente) await prisma.conexionWhatsApp.update({ where: { agenteId }, data: datos });
  else await prisma.conexionWhatsApp.create({ data: { agenteId, ...datos } });
  return { ok: true, estado: datos.estado };
}

module.exports = { guardarApi };
