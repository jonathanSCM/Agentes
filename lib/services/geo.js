// Deteccion de pais por IP con una base de datos local (DB-IP Lite, CC BY 4.0), sin servicios externos: se resuelve en
// el servidor antes de armar el HTML. (Antes: geoip-lite, que daba Brasil a conexiones bolivianas.)
// La licencia pide mencionar a DB-IP donde se usa el dato: ver views/partials/footer.ejs.
const fs = require('fs');
const maxmind = require('maxmind');

const lector = new maxmind.Reader(fs.readFileSync(require.resolve('@ip-location-db/dbip-country-mmdb/dbip-country.mmdb')));

// Devuelve el codigo de pais ISO 3166-1 alpha-2 (ej "BO", "PE"), o null si no
// se pudo resolver (IP privada/localhost, rango no mapeado, etc). Un null se
// trata igual que "pais sin precio configurado" en lib/services/precios.js.
function detectarPais(ip) {
  if (!ip) return null;
  // req.ip a veces viene con el prefijo IPv4-mapeado-en-IPv6 ("::ffff:1.2.3.4").
  const limpio = String(ip).replace(/^::ffff:/, '');
  if (!maxmind.validate(limpio)) return null;
  const r = lector.get(limpio);
  return (r && (r.country_code || (r.country && r.country.iso_code))) || null;
}

module.exports = { detectarPais };
