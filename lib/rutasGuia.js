'use strict';
// lib/rutasGuia.js
//
// Rutas de la guia de configuracion (/panel/guia). Solo el dueño. La logica esta en services/onboarding.js.

const { prisma } = require('./db');
const guia = require('./services/onboarding');
const paises = require('./services/paises');
const planModulos = require('./services/planModulos');
const planesCliente = require('./services/planesCliente');
const { RUBROS, RUBROS_PRODUCTOS } = require('./services/rubros');

module.exports = function rutasGuia(app, { requireCliente, requireRol, subirImagenes, publicar, datosWhatsapp }) {
  const solo = [requireCliente, requireRol('OWNER')];

  async function mostrar(req, res, paso, { error = null, datos = null, status = 200 } = {}) {
    const empresaId = req.session.empresaId;
    const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
    const estado = guia.estadoDe(empresa) || { hechos: [], omitidos: [], modulos: [], completado: false };
    const agente = await guia.agenteDe(empresaId);
    const indice = guia.IDS.indexOf(paso);
    const info = { empresa, agente, config: agente.config || {}, datos: datos || {} };
    if (paso === 'plan') {
      info.armador = await planModulos.combinaciones();
      info.marcados = estado.modulos.length ? estado.modulos : ['AGENTE', 'PANEL'];
      info.creditosPrueba = planesCliente.CREDITOS_PRUEBA;
      info.diasPrueba = planesCliente.DIAS_PRUEBA;
    }
    if (paso === 'carga') {
      info.categorias = await prisma.categoria.findMany({ where: { empresaId }, orderBy: { nombre: 'asc' } });
      info.conteo = await guia.resumen(empresaId);
    }
    if (paso === 'listo') info.resumen = await guia.resumen(empresaId);
    if (paso === 'whatsapp') info.wa = { ...(await datosWhatsapp(req, agente)), enGuia: true };
    res.status(status).render('guia', {
      title: 'Configurá tu negocio - Proshop', paso, indice, info, estado, error,
      pasos: guia.PASOS, actual: guia.PASOS[indice], anterior: indice > 0 ? guia.IDS[indice - 1] : null,
      paises, RUBROS, RUBROS_PRODUCTOS, TONOS: guia.TONOS, DIAS: guia.DIAS,
    });
  }

  const estadoActual = async (req) => guia.estadoDe(await prisma.empresa.findUnique({ where: { id: req.session.empresaId } }));

  app.get('/panel/guia', ...solo, async (req, res, next) => {
    try {
      const estado = await estadoActual(req);
      res.redirect(estado ? `/panel/guia/${guia.siguientePaso(estado)}` : '/panel');
    } catch (err) { next(err); }
  });

  app.get('/panel/guia/:paso', ...solo, async (req, res, next) => {
    try {
      const { paso } = req.params;
      if (!guia.IDS.includes(paso)) return res.redirect('/panel/guia');
      const estado = await estadoActual(req);
      if (!estado) return res.redirect('/panel');
      const permitido = guia.pasoPermitido(estado, paso);
      if (permitido !== paso) return res.redirect(`/panel/guia/${permitido}`);
      await mostrar(req, res, paso);
    } catch (err) { next(err); }
  });

  app.post('/panel/guia/:paso', ...solo, subirImagenes, async (req, res, next) => {
    const { paso } = req.params;
    const body = req.body || {};
    try {
      if (!guia.IDS.includes(paso)) return res.redirect('/panel/guia');
      const estado = await estadoActual(req);
      if (!estado) return res.redirect('/panel');
      const permitido = guia.pasoPermitido(estado, paso);
      if (permitido !== paso) return res.redirect(`/panel/guia/${permitido}`);
      const empresaId = req.session.empresaId;
      if (paso === 'listo') {
        await guia.terminar(empresaId, { activar: body.accion === 'activar' });
        const ok = body.accion === 'activar' ? '¡Listo! Tu asistente ya está activo.' : 'Guardamos tu configuración. Podés activar tu asistente cuando quieras.';
        return res.redirect(`/panel?tour=1&ok=${encodeURIComponent(ok)}`);
      }
      if (body.accion === 'despues') await guia.omitir(empresaId, paso);
      else await guia.guardar(empresaId, paso, body, { imagenes: paso === 'ajustes' ? await publicar(req) : {} });
      res.redirect(`/panel/guia/${guia.IDS[guia.IDS.indexOf(paso) + 1]}`);
    } catch (err) {
      if (err.codigo === 'GUIA') return mostrar(req, res, paso, { error: err.message, datos: body, status: 400 }).catch(next);
      next(err);
    }
  });
};
