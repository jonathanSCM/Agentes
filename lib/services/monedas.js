'use strict';
// lib/services/monedas.js
//
// PRECIOS DE PROSHOP: se cargan y se cobran en DOLARES; aca se convierten a la moneda del visitante solo para mostrarlos.
// Cuantas unidades vale un dolar sale de, en orden:
//   NextWave (dolar real de Bolivia, el paralelo, y mercado P2P de Peru, Argentina, Chile, Colombia y Venezuela),
//   open.er-api.com (el resto de las monedas, y respaldo si NextWave falla).
// Si no hay tasa de una moneda, el precio se muestra en dolares: nunca se inventa un numero.
// (El cambio OFICIAL para la contabilidad sigue en tipoCambio.js y no se toca.)

const { prisma } = require('../db');
const { PAISES, MONEDAS } = require('./paises');

const URL_NEXTWAVE = process.env.TIPO_CAMBIO_URL_NEXTWAVE || 'https://wavesoft.cloud/api/v1';
const URL_MUNDO = process.env.TIPO_CAMBIO_URL_API || 'https://open.er-api.com/v6/latest/USD';

const EURO = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK'];
const OTRAS = { IN: 'INR', GB: 'GBP', CA: 'CAD', AU: 'AUD', NZ: 'NZD', JP: 'JPY', CN: 'CNY', CH: 'CHF', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', ZA: 'ZAR', AE: 'AED', TR: 'TRY', KR: 'KRW', PR: 'USD' };
const SIMBOLOS_EXTRA = { INR: '₹', GBP: '£', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', JPY: '¥', CNY: 'CN¥', CHF: 'CHF', TRY: '₺', KRW: '₩' };

function monedaDePais(pais) {
  const c = String(pais || '').toUpperCase();
  const p = PAISES.find((x) => x.codigo === c);
  if (p) return p.moneda;
  if (EURO.includes(c)) return 'EUR';
  return OTRAS[c] || 'USD';
}

const simbolo = (moneda) => (MONEDAS[moneda] ? MONEDAS[moneda].simbolo : SIMBOLOS_EXTRA[moneda] || moneda);

/** Redondeo para que no salga "S/ 147,27": sin decimales y, en montos grandes, a la decena o centena. */
function redondear(n, moneda) {
  if (moneda === 'USD') return Math.round(n * 100) / 100;
  if (n >= 100000) return Math.round(n / 1000) * 1000;
  if (n >= 10000) return Math.round(n / 100) * 100;
  if (n >= 1000) return Math.round(n / 10) * 10;
  return n >= 10 ? Math.round(n) : Math.round(n * 100) / 100;
}

/**
 * Convierte un monto en dolares. `tasas` = { BOB: 11.87, PEN: 3.5, ... } (unidades por dolar).
 * @returns {{ monto: number, moneda: string, simbolo: string }}
 */
function convertir(usd, moneda, tasas = {}, { exacto = false } = {}) {
  const tasa = moneda === 'USD' ? 1 : Number(tasas[moneda]);
  const destino = Number.isFinite(tasa) && tasa > 0 ? moneda : 'USD';
  const crudo = Number(usd) * (destino === 'USD' ? 1 : tasa);
  const monto = exacto ? Math.round(crudo * 100) / 100 : redondear(crudo, destino);
  return { monto, moneda: destino, simbolo: simbolo(destino) };
}

const numero = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const formatear = (usd, moneda, tasas, opciones) => {
  const r = convertir(usd, moneda, tasas, opciones);
  return `${r.simbolo} ${numero(r.monto)}`;
};

// ---------- tasas ----------
let cache = { tasas: {}, cuando: 0 };

async function tasas(db = prisma, { maximoMs = 10 * 60 * 1000 } = {}) {
  if (Date.now() - cache.cuando < maximoMs) return cache.tasas;
  try {
    const filas = await db.tasaCambio.findMany();
    cache = { tasas: Object.fromEntries(filas.map((f) => [f.moneda, Number(f.porUsd)])), cuando: Date.now() };
  } catch (err) { console.error('[monedas] no se pudieron leer las tasas:', err.message); }
  return cache.tasas;
}

async function pedir(http, url, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await http(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Proshop/1.0 (tipo de cambio)', ...headers } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}

const positivo = (n) => Number.isFinite(n) && n > 0;

/** Junta las tasas de las fuentes. No toca la base. @returns {{ tasas: Object<string,{valor,fuente}>, errores: string[] }} */
async function consultar({ http = globalThis.fetch, token = process.env.TIPO_CAMBIO_NEXTWAVE_TOKEN } = {}) {
  const out = {};
  const errores = [];
  try {
    const j = await pedir(http, URL_MUNDO);
    if (j.result !== 'success') throw new Error('respuesta sin cotizaciones');
    for (const [moneda, v] of Object.entries(j.rates || {})) if (moneda !== 'USD' && positivo(Number(v))) out[moneda] = { valor: Number(v), fuente: 'MUNDO' };
  } catch (err) { errores.push(`open.er-api: ${err.message}`); }
  if (!token) return { tasas: out, errores };
  // Una tasa de NextWave muy lejos de la mundial es un error de lectura, no un precio real.
  const poner = (moneda, valor) => {
    if (!positivo(valor)) return;
    const base = out[moneda] && out[moneda].valor;
    if (base && (valor < base / 3 || valor > base * 3)) { errores.push(`NextWave: ${moneda} fuera de rango (${valor})`); return; }
    out[moneda] = { valor, fuente: 'NEXTWAVE' };
  };
  const auth = { Authorization: `Bearer ${token}` };
  try {
    const p2p = await pedir(http, `${URL_NEXTWAVE}/p2p`, auth);
    for (const m of p2p.markets || []) poner(m.fiat, Number(m.referencePrice));
  } catch (err) { errores.push(`NextWave P2P: ${err.message}`); }
  try {
    const tc = await pedir(http, `${URL_NEXTWAVE}/tc`, auth);
    poner('BOB', Number(tc.parallel && tc.parallel.average));
  } catch (err) { errores.push(`NextWave: ${err.message}`); }
  return { tasas: out, errores };
}

async function actualizar({ http, token, db = prisma } = {}) {
  const r = await consultar({ http, token });
  for (const [moneda, t] of Object.entries(r.tasas)) {
    const datos = { porUsd: t.valor, fuente: t.fuente, actualizadoAt: new Date() };
    await db.tasaCambio.upsert({ where: { moneda }, update: datos, create: { moneda, ...datos } });
  }
  cache.cuando = 0;
  return { cantidad: Object.keys(r.tasas).length, bob: r.tasas.BOB || null, errores: r.errores };
}

/** Trabajo automatico: al arrancar y cada hora. Nunca tumba el servidor. */
function iniciarJob({ cadaMs = 60 * 60 * 1000 } = {}) {
  if (process.env.NODE_TEST_CONTEXT || process.env.TIPO_CAMBIO_JOB === '0') return null;
  const ciclo = async () => {
    try {
      const r = await actualizar();
      console.log(`[monedas] ${r.cantidad} monedas${r.bob ? `, Bs ${r.bob.valor} por USD (${r.bob.fuente})` : ''}${r.errores.length ? ` | ${r.errores.join(' | ')}` : ''}`);
    } catch (err) { console.error('[monedas] error:', err.message); }
  };
  const inicio = setTimeout(ciclo, 3000); if (inicio.unref) inicio.unref();
  const t = setInterval(ciclo, cadaMs); if (t.unref) t.unref();
  return t;
}

module.exports = { monedaDePais, simbolo, redondear, convertir, formatear, numero, tasas, consultar, actualizar, iniciarJob };
