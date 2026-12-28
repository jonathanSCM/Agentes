'use strict';
// lib/rutasGuia.js
//
// Rutas de la guia de configuracion (/panel/guia). Solo el dueño. La logica esta en services/onboarding.js.

const { prisma } = require('./db');
const guia = require('./services/onboarding');
const paises = require('./services/paises');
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
    // Sin pais elegido se propone el de la conexion.
    if (paso === 'pais' && !empresa.pais) empresa.paisDetectado = require('./services/geo').detectarPais(req.ip);
    const info = { empresa, agente, config: agente.config || {}, datos: datos || {} };
    info.tienePrueba = Boolean(await prisma.suscripcion.findUnique({ where: { empresaId } }));
    info.creditosPrueba = planesCliente.CREDITOS_PRUEBA;
    info.diasPrueba = planesCliente.DIAS_PRUEBA;
    if (paso === 'listo') info.resumen = await guia.resumen(empresaId);
    info.contacto = (res.app.locals.site && res.app.locals.site.whatsappUrl) || '';
    // Creditos de la prueba traducidos a algo entendible.
    info.conversacionesAprox = Math.round(planesCliente.CREDITOS_PRUEBA / 13);
    if (paso === 'whatsapp') info.wa = { ...(await datosWhatsapp(req, agente)), enGuia: true };
    res.status(status).render('guia', {
      title: 'Configura tu negocio - Proshop', paso, indice, info, estado, error,
      mediosPago: require('./services/mediosPago'), modeloNegocio: require('./services/modeloNegocio'),
      pasos: guia.PASOS, actual: guia.PASOS[indice], anterior: indice > 0 ? guia.IDS[indice - 1] : null,
      paises, RUBROS, RUBROS_PRODUCTOS, TONOS: guia.TONOS, DIAS: guia.DIAS,
    });
  }

  // Un dueno sin estado de guia (negocio creado sin el registro normal) arranca la guia en vez de rebotar al panel.
  const estadoActual = async (req) => {
    const empresaId = req.session.empresaId;
    const estado = guia.estadoDe(await prisma.empresa.findUnique({ where: { id: empresaId } }));
    if (estado || req.session.clienteRol !== 'OWNER') return estado;
    await guia.iniciar(empresaId);
    return guia.estadoDe(await prisma.empresa.findUnique({ where: { id: empresaId } }));
  };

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
        const { prueba } = await guia.terminar(empresaId, { activar: body.accion === 'activar' });
        const ok = prueba ? `¡Tu asistente está atendiendo y tu prueba de ${planesCliente.DIAS_PRUEBA} días empezó! Tienes ${planesCliente.CREDITOS_PRUEBA} créditos.`
          : body.accion === 'activar' ? '¡Tu asistente está atendiendo!'
          : 'Guardamos tu configuración.';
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
