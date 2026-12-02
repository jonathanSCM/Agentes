'use strict';
// lib/services/metaAjustes.js
//
// Configuración de Meta de la PLATAFORMA: la app que usa la conexión por coexistence (App ID, App Secret, Config ID)
// y el verify token del webhook. La carga el superadmin en /admin/meta. Si todavía no se cargó algo, se usa la variable de entorno.
// El secreto se guarda cifrado; nunca se muestra completo.
//
// Las lecturas síncronas (para los webhooks) usan una copia que se refresca cada minuto y al guardar.

const { prisma } = require('../db');
const cripto = require('../crypto');

const VERIFY_POR_DEFECTO = 'proshop-verify-token';
const REFRESCO_MS = 60 * 1000;

let copia = { appId: null, appSecret: null, configId: null, verifyToken: null, secretoGuardado: false };

class ErrorAjustes extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'AJUSTES'; }
}

/** Lee la fila de la base y la deja en la copia. Si la base no responde, sigue con la última copia. */
async function cargar() {
  try {
    const f = await prisma.metaConfiguracion.findUnique({ where: { id: 1 } });
    let secreto = null;
    if (f && f.appSecretCifrado) {
      try { secreto = cripto.descifrar(f.appSecretCifrado); } catch (_) { secreto = null; }
    }
    copia = {
      appId: (f && f.appId) || null,
      appSecret: secreto,
      configId: (f && f.configId) || null,
      verifyToken: (f && f.verifyToken) || null,
      secretoGuardado: Boolean(f && f.appSecretCifrado),
    };
  } catch (err) {
    console.error('[meta] no se pudo leer la configuración:', err.message);
  }
  return copia;
}

/** Valores efectivos (base primero, variables de entorno después). Síncrono. */
function entornoSync(env = process.env) {
  return {
    META_APP_ID: copia.appId || env.META_APP_ID || '',
    META_APP_SECRET: copia.appSecret || env.META_APP_SECRET || '',
    META_EMBEDDED_SIGNUP_CONFIG_ID: copia.configId || env.META_EMBEDDED_SIGNUP_CONFIG_ID || '',
    WHATSAPP_GRAPH_VERSION: env.WHATSAPP_GRAPH_VERSION || 'v21.0',
  };
}

const verifyTokenSync = (env = process.env) => copia.verifyToken || env.WHATSAPP_VERIFY_TOKEN || VERIFY_POR_DEFECTO;
const secretoAppSync = (env = process.env) => entornoSync(env).META_APP_SECRET;

/** Lee la base y devuelve los valores efectivos. */
async function entorno(env = process.env) {
  await cargar();
  return entornoSync(env);
}

async function verifyToken(env = process.env) {
  await cargar();
  return verifyTokenSync(env);
}

/** Lo que ve el superadmin: el secreto nunca completo. */
async function vista(env = process.env) {
  await cargar();
  const e = entornoSync(env);
  return {
    appId: e.META_APP_ID,
    configId: e.META_EMBEDDED_SIGNUP_CONFIG_ID,
    verifyToken: verifyTokenSync(env),
    secretoGuardado: copia.secretoGuardado || Boolean(env.META_APP_SECRET),
    origenSecreto: copia.secretoGuardado ? 'base' : (env.META_APP_SECRET ? 'variable de entorno' : null),
    listo: Boolean(e.META_APP_ID && e.META_APP_SECRET && e.META_EMBEDDED_SIGNUP_CONFIG_ID),
  };
}

const NUMERO = /^\d{5,30}$/;
const TOKEN_VERIFICACION = /^[A-Za-z0-9_.\-]{8,128}$/;

/**
 * Guarda la configuración. Un campo vacío no cambia lo que había, salvo App ID y Config ID, que se pueden borrar.
 * El App Secret vacío conserva el guardado.
 */
async function guardar(datos = {}) {
  const appId = String(datos.appId || '').trim();
  const configId = String(datos.configId || '').trim();
  const verifyToken = String(datos.verifyToken || '').trim();
  const appSecret = String(datos.appSecret || '').trim();
  if (appId && !NUMERO.test(appId)) throw new ErrorAjustes('El App ID es el número de la app en Meta (solo dígitos).');
  if (configId && !NUMERO.test(configId)) throw new ErrorAjustes('El Config ID es el número de la configuración de Embedded Signup (solo dígitos).');
  if (verifyToken && !TOKEN_VERIFICACION.test(verifyToken)) throw new ErrorAjustes('El verify token tiene entre 8 y 128 letras, números, guiones o puntos.');
  if (appSecret && (appSecret.length < 16 || appSecret.length > 200)) throw new ErrorAjustes('El App Secret no parece válido (revisá que lo copiaste completo).');

  const actual = await prisma.metaConfiguracion.findUnique({ where: { id: 1 } });
  const data = {
    appId: appId || null,
    configId: configId || null,
    verifyToken: verifyToken || (actual && actual.verifyToken) || null,
    appSecretCifrado: appSecret ? cripto.cifrar(appSecret) : (actual ? actual.appSecretCifrado : null),
  };
  await prisma.metaConfiguracion.upsert({ where: { id: 1 }, update: data, create: { id: 1, ...data } });
  await cargar();
  return vista();
}

// Refresco periódico de la copia (no retiene el proceso).
const temporizador = setInterval(() => { cargar().catch(() => {}); }, REFRESCO_MS);
if (temporizador.unref) temporizador.unref();

module.exports = { ErrorAjustes, VERIFY_POR_DEFECTO, cargar, entorno, entornoSync, verifyToken, verifyTokenSync, secretoAppSync, vista, guardar };
