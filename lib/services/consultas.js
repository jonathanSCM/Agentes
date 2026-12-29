'use strict';
// lib/services/consultas.js
//
// Un mensaje puede traer varias preguntas ("¿cuánto cuesta y aceptan Yape?"). Aca se separan, para contestar
// todas, y se anota lo que quedo sin contestar para que el dueño lo vea en "Sin respuesta".

const { prisma } = require('../db');

const sinTildes = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const limpiar = (s) => s.replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim();

const PREGUNTA = '(cuanto|como|donde|a que|que|cual|aceptan|puedo|se puede|tienen|hacen|hay|atienden|abren|cierran|envian)';
const CORTE = new RegExp(`[?¿.!¡;\\n]+|,\\s*|\\s+(?:y|e)\\s+(?=${PREGUNTA}\\b)|\\s+(?:tambien|ademas)\\s+(?=${PREGUNTA}\\b)`);
const RELLENO = /^(hola|holi|ola|buenas|buenos dias|buen dia|buenas tardes|buenas noches|saludos|hey|gracias|muchas gracias|por favor|porfa|porfavor|una consulta|consulta|disculpe|disculpa|oye|ok|y|e)$/;
const SALUDO_INICIAL = /^(hola|holi|ola|buenas tardes|buenas noches|buenos dias|buen dia|buenas|disculpe|disculpa|oye|y|e|tambien|ademas)\s+/;

/** Las preguntas de un mensaje, en minusculas y sin tildes. Los saludos no cuentan. */
function partes(texto) {
  return sinTildes(texto).split(CORTE)
    .filter((p) => typeof p === 'string')
    .map((p) => limpiar(p))
    .filter((p) => !RELLENO.test(p))
    .map((p) => p.replace(SALUDO_INICIAL, ''))
    .filter((p) => p.length > 2 && !RELLENO.test(p) && !RELLENO.test(p.replace(/^(muy )/, '')) && !new RegExp(`^${PREGUNTA}$`).test(p));
}

/** ¿Esa parte esta preguntando algo? (no un nombre, una fecha suelta ni un "quiero..."). */
const esPregunta = (parte) => new RegExp(`\\b${PREGUNTA}\\b`).test(parte);

/** Anota una consulta sin contestar. La misma del mismo cliente en los ultimos 10 minutos no se repite. */
async function registrarSinRespuesta(empresaId, telefono, texto) {
  const quien = String(telefono || '').startsWith('demo') ? 'Chat de prueba' : `El cliente ${telefono}`;
  const mensaje = `${quien} preguntó: "${String(texto || '').trim().slice(0, 300)}"`;
  const ya = await prisma.notificacion.findFirst({ where: { empresaId, tipo: 'SIN_RESPUESTA', mensaje, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } }, select: { id: true } });
  if (ya) return null;
  return prisma.notificacion.create({ data: { empresaId, tipo: 'SIN_RESPUESTA', titulo: 'El agente no supo contestar', mensaje } });
}

module.exports = { partes, esPregunta, registrarSinRespuesta };
