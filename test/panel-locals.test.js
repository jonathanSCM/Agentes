const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const leer = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

// Regresion: un renombrado dejo sin `moneda` al panel y el formulario de productos respondia 500.
test('el panel define las variables que sus vistas usan sin que la ruta las pase', () => {
  const server = leer('server.js');
  assert.match(leer('views', 'cliente', 'producto-form.ejs'), /<%= moneda %>/);
  assert.match(server, /res\.locals\.moneda = empresa \? empresa\.moneda/);
  assert.match(server, /res\.locals\.zona = /);
});

test('las fechas del panel se escriben con la zona del negocio, no con la del servidor', () => {
  const carpeta = path.join(__dirname, '..', 'views', 'cliente');
  const sinZona = [];
  for (const f of fs.readdirSync(carpeta, { recursive: true }).filter((x) => String(x).endsWith('.ejs'))) {
    leer('views', 'cliente', String(f)).split('\n').forEach((l, i) => {
      if (/new Date\b.*toLocale(Date|Time)?String\('es/.test(l) && !l.includes('timeZone')) sinZona.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(sinZona, []);
});
