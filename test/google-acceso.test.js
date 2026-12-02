// Acceso con Google: adonde se manda a la persona y como se valida la cuenta que vuelve.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../lib/services/googleAcceso');

const env = { GOOGLE_CLIENT_ID: 'id-prueba.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secreto-prueba', APP_BASE_URL: 'https://agentes.proshop.lat' };

/** Respuestas falsas de Google: primero el canje del código, luego los datos de la cuenta. */
function googleFalso({ token = { ok: true, body: { access_token: 'acceso' } }, perfil = { ok: true, body: { email: 'Dueña@Ejemplo.com', email_verified: true, name: 'Ana' } } } = {}) {
  const llamadas = [];
  const fn = async (url, opciones = {}) => {
    llamadas.push({ url, opciones });
    const r = String(url).includes('oauth2.googleapis.com') ? token : perfil;
    return { ok: r.ok, json: async () => r.body };
  };
  return { fn, llamadas };
}

describe('acceso con Google', () => {
  test('sin credenciales el botón no aparece y no se puede iniciar', () => {
    assert.equal(G.configurado({}), false);
    assert.throws(() => G.urlInicio({ estado: 'x', env: {} }), /no está configurado/);
  });

  test('la dirección de inicio pide solo correo, nombre y el estado de seguridad', () => {
    const url = new URL(G.urlInicio({ estado: 'abc123', env }));
    assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(url.searchParams.get('client_id'), env.GOOGLE_CLIENT_ID);
    assert.equal(url.searchParams.get('redirect_uri'), 'https://agentes.proshop.lat/auth/google/callback');
    assert.equal(url.searchParams.get('scope'), 'openid email profile');
    assert.equal(url.searchParams.get('state'), 'abc123');
  });

  test('canjea el código y devuelve el correo en minúsculas', async () => {
    const g = googleFalso();
    const perfil = await G.perfilDesdeCodigo({ codigo: 'codigo-de-google', env, fetchFn: g.fn });
    assert.deepEqual(perfil, { email: 'dueña@ejemplo.com', nombre: 'Ana' });
    assert.equal(g.llamadas.length, 2);
    assert.match(String(g.llamadas[0].opciones.body), /code=codigo-de-google/);
  });

  test('no acepta un correo que Google no verificó', async () => {
    const g = googleFalso({ perfil: { ok: true, body: { email: 'x@ejemplo.com', email_verified: false } } });
    await assert.rejects(() => G.perfilDesdeCodigo({ codigo: 'c', env, fetchFn: g.fn }), /no está verificado/);
  });

  test('si Google rechaza el código, no entra nadie', async () => {
    const g = googleFalso({ token: { ok: false, body: {} } });
    await assert.rejects(() => G.perfilDesdeCodigo({ codigo: 'malo', env, fetchFn: g.fn }), /no aceptó/);
  });
});
