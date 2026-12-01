'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const legal = require('../lib/services/legal');

const render = (pagina, env) => ejs.renderFile(path.join(__dirname, '..', 'views', 'legal.ejs'), {
  title: 't', pagina, paginas: legal.PAGINAS, legal: legal.datosLegales(env),
  site: { name: 'Proshop', tagline: '', email: 'x@y.z', phone: '1', location: 'l', whatsapp: '1', whatsappUrl: '#', year: 2026 },
});

test('las tres paginas legales dicen que Agentes es de Graphie', async () => {
  for (const pagina of Object.keys(legal.PAGINAS)) {
    const html = await render(pagina, {});
    assert.match(html, /Agentes es un sistema hecho por Graphie/);
    assert.match(html, /href="\/eliminacion-de-datos"/);
  }
});

test('sin datos cargados no se inventa correo ni razon social', async () => {
  const html = await render('eliminacion', {});
  assert.match(html, /formulario de contacto/);
  assert.doesNotMatch(html, /Identificación fiscal|Dirección:/);
});

test('los datos de Graphie cargados aparecen en la pagina', async () => {
  const html = await render('privacidad', { LEGAL_RAZON_SOCIAL: 'Razon de Prueba', LEGAL_EMAIL: 'legal@graphie.test' });
  assert.match(html, /Razon de Prueba/);
  assert.match(html, /mailto:legal@graphie\.test/);
});
