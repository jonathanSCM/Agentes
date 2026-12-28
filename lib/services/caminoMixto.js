'use strict';
// lib/services/caminoMixto.js
//
// Un negocio que vende productos Y agenda citas atiende con un solo numero. Aca se decide, sin IA, si un
// mensaje va al bot de citas o al vendedor: boton de citas, palabras de agenda, un servicio nombrado o una
// reserva a medio hacer. Todo lo demas va al vendedor.

const { prisma } = require('../db');

async function vaACitas(empresaId, { telefono, texto, idBoton }) {
  if (idBoton) return String(idBoton).startsWith('ct:');
  const bot = require('./botCitas');
  const intencion = bot.intencionDe(texto);
  // Un saludo abre el menu, que ofrece las dos cosas.
  if (['agendar', 'micita', 'cancelar', 'reprogramar', 'menu'].includes(intencion)) return true;
  // Preguntas propias de la agenda: servicios, horario, citas o turnos.
  const temas = require('./citasIA').temasDe(texto);
  if (temas.includes('servicios') || temas.includes('horario') || /\b(citas?|turnos?|reservas?)\b/i.test(String(texto || ''))) return true;
  const servicios = await prisma.servicio.findMany({ where: { empresaId, activo: true } });
  if (bot.buscarPorNombre(texto, servicios)) return true;
  // Reserva a medio hacer: el nombre que falta, o el numero de una opcion que se le mostro.
  const cliente = await prisma.clienteFinal.findUnique({ where: { empresaId_telefono: { empresaId, telefono } }, select: { contexto: true } });
  const estado = cliente && cliente.contexto && cliente.contexto.citas;
  if (!estado || Date.now() - (estado.ts || 0) >= bot.TTL_ESTADO_MS) return false;
  return estado.paso === 'nombre' || (/^\d{1,2}$/.test(String(texto || '').trim()) && (estado.ultimas || []).length > 0);
}

module.exports = { vaACitas };
