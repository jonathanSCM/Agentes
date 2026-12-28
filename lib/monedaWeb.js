'use strict';
// Moneda en que el visitante VE los precios de Proshop (se cobra en dolares): la elegida (cookie) o la de su pais (IP).
const monedas = require('./services/monedas');
const { detectarPais } = require('./services/geo');
const { MONEDAS } = require('./services/paises');

const FIJAS = [['BOB', 'BO'], ['USD', 'US'], ['PEN', 'PE'], ['ARS', 'AR'], ['COP', 'CO']];
const CON_BANDERA = new Set(['AR', 'BO', 'BR', 'CL', 'CO', 'CR', 'DO', 'EC', 'ES', 'EU', 'GB', 'GT', 'HN', 'IN', 'MX', 'NI', 'PA', 'PE', 'PY', 'SV', 'US', 'UY', 'VE']);
const NOMBRES_EXTRA = { INR: 'Rupias', GBP: 'Libras', CAD: 'Dólares canadienses', AUD: 'Dólares australianos', JPY: 'Yenes', CNY: 'Yuanes' };
// Cambio oficial usado solo para los montos de EJEMPLO de la landing (no son precios).
const BS_POR_USD_EJEMPLO = 11.68;

const bandera = (pais, moneda) => {
  const p = moneda === 'EUR' ? 'EU' : pais;
  return p && CON_BANDERA.has(p) ? `/img/banderas/${p.toLowerCase()}.svg` : null;
};

const leerCookie = (req, nombre) => {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${nombre}=([A-Z]{3})(?:;|$)`));
  return m ? m[1] : null;
};

async function monedaWeb(req, res, next) {
  try {
    const tasas = await monedas.tasas();
    const pais = detectarPais(req.ip);
    const delPais = pais ? monedas.monedaDePais(pais) : 'BOB';
    const valida = (m) => m && (m === 'USD' || tasas[m] > 0);
    const elegida = leerCookie(req, 'moneda');
    const moneda = valida(elegida) ? elegida : (valida(delPais) ? delPais : 'USD');

    // Arma todo lo que las vistas usan para mostrar precios en una moneda.
    const aplicar = (moneda) => {
      const lista = FIJAS.slice();
      for (const [m, p] of [[delPais, pais], [moneda, null]]) if (valida(m) && !lista.some((x) => x[0] === m)) lista.push([m, p]);
      const opciones = lista.filter(([m]) => valida(m)).map(([m, p]) => ({
        codigo: m, simbolo: monedas.simbolo(m), nombre: (MONEDAS[m] && MONEDAS[m].nombre) || NOMBRES_EXTRA[m] || m,
        bandera: bandera(p, m), activo: m === moneda,
      }));

      // `origen`: en que moneda esta el monto. Los precios propios por pais (ya en su moneda) se muestran tal cual.
      const partes = (monto, origen = 'USD', opts) => (origen === 'USD'
        ? monedas.convertir(monto, moneda, tasas, opts)
        : { monto: Number(monto), moneda: origen, simbolo: monedas.simbolo(origen) });
      const texto = (r) => `${r.simbolo} ${monedas.numero(r.monto)}`;

      res.locals.monedaVer = moneda;
      res.locals.paisVisitante = pais;
      res.locals.opcionesMoneda = opciones;
      res.locals.partesPrecio = partes;
      res.locals.verPrecio = (monto, origen, opts) => texto(partes(monto, origen, opts));
      res.locals.ejemploBs = (bs) => (moneda === 'BOB' ? `Bs ${monedas.numero(bs)}` : texto(monedas.convertir(bs / BS_POR_USD_EJEMPLO, moneda, tasas)));
    };
    aplicar(moneda);
    // Dentro del panel manda el pais de la cuenta, salvo que la persona haya elegido otra moneda.
    res.locals.monedaDeCuenta = (codigoPais) => {
      const deCuenta = codigoPais ? monedas.monedaDePais(codigoPais) : null;
      if (!valida(elegida) && valida(deCuenta) && deCuenta !== res.locals.monedaVer) aplicar(deCuenta);
    };
    next();
  } catch (err) { next(err); }
}

/** GET /moneda/:codigo: recuerda la eleccion y vuelve a la pagina de la que venia (solo rutas de este sitio). */
function elegirMoneda(req, res) {
  const codigo = String(req.params.codigo || '').toUpperCase();
  if (/^[A-Z]{3}$/.test(codigo)) res.cookie('moneda', codigo, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax' });
  let volver = '/';
  try {
    const u = new URL(req.get('referer') || '/', 'http://x');
    if (/^\/(?!\/)/.test(u.pathname)) volver = u.pathname + u.search;
  } catch { /* referer invalido */ }
  res.redirect(volver);
}

module.exports = { monedaWeb, elegirMoneda, bandera };
