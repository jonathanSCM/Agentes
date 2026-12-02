'use strict';
// lib/services/googleAcceso.js
//
// Entrar o crear cuenta con Google (OAuth 2.0, flujo de código). Sin dependencias: se usa fetch.
// Hace falta en el servidor:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   (de Google Cloud Console)
//   GOOGLE_REDIRECT_URI  (opcional; por defecto APP_BASE_URL + /auth/google/callback)
// Sin esas variables el botón no aparece y todo sigue igual.

const crypto = require('node:crypto');

const URL_AUTORIZACION = 'https://accounts.google.com/o/oauth2/v2/auth';
const URL_TOKEN = 'https://oauth2.googleapis.com/token';
const URL_PERFIL = 'https://openidconnect.googleapis.com/v1/userinfo';

class ErrorGoogle extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'GOOGLE'; }
}

const configurado = (env = process.env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

function urlDeRetorno(env = process.env) {
  if (env.GOOGLE_REDIRECT_URI) return env.GOOGLE_REDIRECT_URI;
  const base = (env.APP_BASE_URL || 'https://agentes.proshop.lat').replace(/\/+$/, '');
  return `${base}/auth/google/callback`;
}

const nuevoEstado = () => crypto.randomBytes(24).toString('hex');

/** Adonde se manda a la persona para que elija su cuenta de Google. */
function urlInicio({ estado, env = process.env }) {
  if (!configurado(env)) throw new ErrorGoogle('Google no está configurado.');
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: urlDeRetorno(env),
    response_type: 'code',
    scope: 'openid email profile',
    state: estado,
    prompt: 'select_account',
  });
  return `${URL_AUTORIZACION}?${params.toString()}`;
}

/**
 * Cambia el código de Google por los datos de la cuenta. Solo acepta correos verificados.
 * @returns {Promise<{ email: string, nombre: string }>}
 */
async function perfilDesdeCodigo({ codigo, env = process.env, fetchFn = fetch }) {
  if (!configurado(env)) throw new ErrorGoogle('Google no está configurado.');
  const token = await fetchFn(URL_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: codigo,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: urlDeRetorno(env),
      grant_type: 'authorization_code',
    }),
  });
  if (!token.ok) throw new ErrorGoogle('Google no aceptó el inicio de sesión. Probá de nuevo.');
  const { access_token: accesoToken } = await token.json();
  if (!accesoToken) throw new ErrorGoogle('Google no devolvió acceso.');

  const resp = await fetchFn(URL_PERFIL, { headers: { Authorization: `Bearer ${accesoToken}` } });
  if (!resp.ok) throw new ErrorGoogle('No pudimos leer tu cuenta de Google.');
  const datos = await resp.json();
  if (!datos.email || datos.email_verified !== true) throw new ErrorGoogle('Tu correo de Google no está verificado.');
  return { email: String(datos.email).toLowerCase(), nombre: String(datos.name || datos.given_name || datos.email.split('@')[0]).slice(0, 120) };
}

module.exports = { ErrorGoogle, configurado, urlDeRetorno, nuevoEstado, urlInicio, perfilDesdeCodigo };
