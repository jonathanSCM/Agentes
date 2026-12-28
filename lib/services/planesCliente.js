'use strict';
// lib/services/planesCliente.js
//
// El PLAN de un cliente (empresa): asignar, renovar, editar su copia y leer sus valores.
// docs/11-plan-planes-pos-panel-y-rediseno.md §11.
//
//   - Un plan es una PLANTILLA. Al asignarlo se COPIAN sus valores a la suscripcion del cliente y
//     el cliente se rige por esa copia (no consulta el plan en cada uso). El superadmin puede
//     ajustar la copia de un cliente puntual.
//   - Sin suscripcion, la empresa queda en el ESTADO BASE: solo el modulo AGENTE, sin
//     conversaciones incluidas.
//   - El plan "ilimitado" (oculto, solo superadmin) abre todos los modulos y quita los topes.
//
// Un tope `null` significa SIN LIMITE. Quien lo lea debe tratarlo asi.

const { prisma } = require('../db');
const vig = require('./vigenciaPlan');

const MODULOS = ['AGENTE', 'POS', 'PANEL'];
const NOMBRES_MODULO = { AGENTE: 'Agente', POS: 'Punto de venta', PANEL: 'Dashboard inteligente' };
const CODIGO_PRUEBA = 'PRUEBA';
// Prueba gratis: 15 dias con todos los modulos. La prueba se limita por creditos (una sola entrega); el resto de topes es amplio.
const DIAS_PRUEBA = 15;
const CREDITOS_PRUEBA = 500;
const PRUEBA = Object.freeze({
  modulos: ['AGENTE', 'POS', 'PANEL'], creditosMes: CREDITOS_PRUEBA, maxProductos: 500, maxUsuarios: 3, maxServicios: 30, maxCitasMes: 1000,
});

// Estado base (sin suscripcion): el agente se puede configurar, pero no hay conversaciones incluidas.
const BASE = Object.freeze({
  planNombre: 'Base (sin suscripción)',
  modulos: ['AGENTE'],
  limites: Object.freeze({
    convIncluidas: 0, maxProductos: 10, maxUsuarios: 1, maxMensajesPropios: 30, maxServicios: 10, maxCitasMes: 200,
    maxAdmins: null, maxStaff: null, maxCajeros: null, maxProfesionales: null,
  }),
  modeloIa: null,
  marcaBlanca: false,
});

const CAMPOS_LIMITE = ['convIncluidas', 'maxProductos', 'maxUsuarios', 'maxMensajesPropios', 'maxServicios', 'maxCitasMes', 'maxAdmins', 'maxStaff', 'maxCajeros', 'maxProfesionales'];

/**
 * Valores EFECTIVOS de una suscripcion (con su plan incluido, si se lo trajo). Pura: no toca la base.
 * @returns {{ origen, planNombre, planCodigo, modulos, limites, modeloIa, marcaBlanca, ilimitado, planInicio, planFin, vigencia, estado }}
 */
function valoresDeSuscripcion(sub, ahora = new Date()) {
  if (!sub) {
    return {
      origen: 'BASE', planNombre: BASE.planNombre, planCodigo: null, modulos: [...BASE.modulos], limites: { ...BASE.limites },
      modeloIa: BASE.modeloIa, marcaBlanca: false, ilimitado: false, planInicio: null, planFin: null,
      vigencia: vig.estadoVigencia({ planFin: null, ahora }), estado: null,
    };
  }
  const plan = sub.plan || {};
  const ilimitado = Boolean(sub.ilimitado);
  const limites = {};
  // Con copia (planNombre guardado), `null` en un tope significa SIN LIMITE. Sin copia
  // (suscripciones anteriores), se usa lo que diga el plan.
  const tieneCopia = sub.planNombre != null;
  for (const k of CAMPOS_LIMITE) {
    if (ilimitado) limites[k] = null;
    else if (tieneCopia) limites[k] = sub[k] === undefined ? (plan[k] ?? BASE.limites[k]) : sub[k];
    else limites[k] = sub[k] ?? plan[k] ?? BASE.limites[k];
  }
  const modulos = ilimitado ? [...MODULOS] : (sub.modulos && sub.modulos.length ? sub.modulos : (plan.modulos && plan.modulos.length ? plan.modulos : [...BASE.modulos]));
  // periodoFin queda como respaldo de suscripciones anteriores a la copia del plan.
  const planFin = ilimitado ? null : (sub.planFin ?? sub.periodoFin ?? null);
  // La prueba gratis no tiene dias de gracia: al terminar se bloquea el dashboard inteligente y el agente deja de atender.
  let vigencia = vig.estadoVigencia({ planFin, ahora });
  const pruebaVencida = Boolean(sub.pruebaCreditos) && ['GRACIA', 'VENCIDO'].includes(vigencia.estado);
  if (pruebaVencida) vigencia = { ...vigencia, estado: 'VENCIDO', puedeUsarAgente: false };
  return {
    origen: 'PLAN',
    planNombre: sub.planNombre || plan.nombre || BASE.planNombre,
    planCodigo: plan.codigo || null,
    pruebaCreditos: Boolean(sub.pruebaCreditos), pruebaVencida,
    modulos: pruebaVencida ? ['AGENTE'] : modulos, limites,
    modeloIa: sub.modeloIa ?? plan.modeloIa ?? null,
    marcaBlanca: Boolean(sub.marcaBlanca || plan.marcaBlanca),
    ilimitado,
    planInicio: sub.planInicio ?? sub.periodoInicio ?? null,
    planFin,
    vigencia,
    estado: sub.estado,
  };
}

const SIN_TOPE = 1000000000;
/** Un tope `null` (ilimitado) como numero alto, para comparar con `<`/`>=` sin casos especiales. */
const topeNumerico = (v) => (v === null || v === undefined ? SIN_TOPE : v);
/** Texto para mostrar un tope en pantalla. */
const topeTexto = (v) => (v === null || v === undefined || v >= SIN_TOPE ? 'Ilimitado' : Number(v).toLocaleString('en-US'));

/** Valores efectivos de una empresa (lee su suscripcion). */
async function valoresDe(empresaId, ahora = new Date()) {
  const sub = await prisma.suscripcion.findUnique({ where: { empresaId }, include: { plan: true } });
  return valoresDeSuscripcion(sub, ahora);
}

async function tieneModulo(empresaId, modulo) {
  return (await valoresDe(empresaId)).modulos.includes(modulo);
}

class ErrorPlan extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'PLAN'; }
}

function copiaDePlan(plan) {
  return {
    planId: plan.id,
    planNombre: plan.nombre,
    modulos: plan.ilimitado ? [...MODULOS] : (plan.modulos && plan.modulos.length ? [...plan.modulos] : ['AGENTE']),
    convIncluidas: plan.ilimitado ? null : plan.convIncluidas,
    creditosMes: plan.ilimitado ? null : (plan.creditosMes ?? null),
    maxProductos: plan.ilimitado ? null : plan.maxProductos,
    maxUsuarios: plan.ilimitado ? null : plan.maxUsuarios,
    maxMensajesPropios: plan.ilimitado ? null : plan.maxMensajesPropios,
    maxServicios: plan.ilimitado ? null : plan.maxServicios,
    maxCitasMes: plan.ilimitado ? null : plan.maxCitasMes,
    // Por rol: null = sin limite por rol (solo manda el total de usuarios).
    maxAdmins: plan.ilimitado ? null : (plan.maxAdmins ?? null),
    maxStaff: plan.ilimitado ? null : (plan.maxStaff ?? null),
    maxCajeros: plan.ilimitado ? null : (plan.maxCajeros ?? null),
    maxProfesionales: plan.ilimitado ? null : (plan.maxProfesionales ?? null),
    modeloIa: plan.modeloIa,
    marcaBlanca: Boolean(plan.marcaBlanca),
    ilimitado: Boolean(plan.ilimitado),
  };
}

/**
 * Pasar a un plan SIN Punto de venta no se permite con una caja abierta (hay dinero sin cerrar en el mostrador):
 * primero se cierra la caja. Los datos del POS nunca se borran al bajar de plan, solo se bloquea el acceso.
 */
async function verificarQuePuedeDejarElPos(empresaId, modulosNuevos, ilimitado) {
  if (ilimitado || modulosNuevos.includes('POS')) return;
  const abierta = await prisma.sesionCaja.findFirst({ where: { empresaId, estado: 'ABIERTA' }, select: { id: true } });
  if (abierta) throw new ErrorPlan('Hay una caja abierta: cerrala antes de pasar a un plan sin Punto de venta.');
}

/**
 * Asigna un plan a un cliente: copia los valores, empieza HOY y vence en `meses` (1, 2, 3, 6, 12)
 * o en `fechaFin`. Un plan "ilimitado" no vence salvo que se le ponga fecha.
 */
async function asignarPlan(empresaId, planId, { meses = null, dias = null, fechaFin = null, ahora = new Date(), actor = null } = {}) {
  const plan = await prisma.plan.findUnique({ where: { id: Number(planId) } });
  if (!plan) throw new ErrorPlan('Ese plan no existe.');
  const empresa = await prisma.empresa.findUnique({ where: { id: empresaId } });
  if (!empresa) throw new ErrorPlan('Ese cliente no existe.');

  let planFin = null;
  if (meses || fechaFin || dias !== null) {
    try { planFin = vig.calcularFin({ desde: ahora, meses, dias, fechaPersonalizada: fechaFin }); } catch (err) { throw new ErrorPlan(err.message); }
  } else if (!plan.ilimitado) {
    throw new ErrorPlan('Elige la duración: en meses, en días o con una fecha de fin.');
  }

  const copia = copiaDePlan(plan);
  await verificarQuePuedeDejarElPos(empresaId, copia.modulos || plan.modulos || [], plan.ilimitado);
  const estado = plan.codigo === CODIGO_PRUEBA ? 'PRUEBA' : 'ACTIVA';
  const datos = {
    ...copia, estado, planInicio: ahora, planFin,
    // Compatibilidad: el resto del sistema todavia lee estas dos fechas.
    periodoInicio: ahora, periodoFin: planFin || vig.sumarMeses(ahora, 1200),
    avisosEnviados: {},
    pruebaCreditos: false,
  };
  const sub = await prisma.suscripcion.upsert({
    where: { empresaId },
    create: { empresaId, ...datos },
    update: datos,
    include: { plan: true },
  });
  return { suscripcion: sub, valores: valoresDeSuscripcion(sub, ahora), actor };
}

/** Renovar: suma meses (o `{ dias }`) al fin vigente (si ya vencio, cuenta desde hoy) y reinicia los avisos de corte. */
async function renovar(empresaId, duracion, { ahora = new Date() } = {}) {
  const { meses, dias = null } = typeof duracion === 'object' && duracion ? duracion : { meses: duracion };
  const sub = await prisma.suscripcion.findUnique({ where: { empresaId } });
  if (!sub) throw new ErrorPlan('Este cliente todavía no tiene un plan: asignale uno primero.');
  let planFin;
  try { planFin = vig.renovarFin({ planFin: sub.planFin, meses, dias, ahora }); } catch (err) { throw new ErrorPlan(err.message); }
  const enviados = { ...(sub.avisosEnviados || {}) };
  for (const k of Object.keys(enviados)) if (k.startsWith('corte')) delete enviados[k];
  return prisma.suscripcion.update({
    where: { empresaId },
    data: { planFin, periodoFin: planFin, estado: sub.estado === 'PRUEBA' ? 'PRUEBA' : 'ACTIVA', avisosEnviados: enviados },
  });
}

const aEntero = (v, nombre) => {
  if (v === '' || v === null || v === undefined) return null; // vacio = sin limite
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new ErrorPlan(`"${nombre}" tiene que ser un número entero (o vacío para sin límite).`);
  return n;
};

/** El superadmin ajusta la COPIA de un cliente (no toca el plan ni a otros clientes). */
async function editarCopia(empresaId, valores = {}) {
  const sub = await prisma.suscripcion.findUnique({ where: { empresaId } });
  if (!sub) throw new ErrorPlan('Este cliente todavía no tiene un plan.');
  const data = {};
  for (const k of CAMPOS_LIMITE) if (k in valores) data[k] = aEntero(valores[k], k);
  if ('modulos' in valores) {
    const m = [...new Set((valores.modulos || []).map(String))];
    if (!m.length || !m.includes('AGENTE') || m.some((x) => !MODULOS.includes(x))) throw new ErrorPlan('Los módulos tienen que incluir Agente y ser Agente, POS o Panel.');
    data.modulos = m;
    await verificarQuePuedeDejarElPos(empresaId, m, 'ilimitado' in valores ? Boolean(valores.ilimitado) : sub.ilimitado);
  }
  if ('ilimitado' in valores) data.ilimitado = Boolean(valores.ilimitado);
  if ('marcaBlanca' in valores) data.marcaBlanca = Boolean(valores.marcaBlanca);
  if ('modeloIa' in valores) data.modeloIa = valores.modeloIa ? String(valores.modeloIa) : null;
  if ('planFin' in valores) {
    if (!valores.planFin) { data.planFin = null; data.periodoFin = vig.sumarMeses(new Date(), 1200); } else {
      const f = new Date(valores.planFin);
      if (Number.isNaN(f.getTime())) throw new ErrorPlan('La fecha de fin no es válida.');
      data.planFin = f; data.periodoFin = f; data.avisosEnviados = {};
    }
  }
  return prisma.suscripcion.update({ where: { empresaId }, data });
}

const ETIQUETAS_LIMITE = {
  get convIncluidas() { return require('./creditos').modo() === 'ACTIVO' ? 'Créditos por mes' : 'Conversaciones por mes'; }, maxProductos: 'Productos', maxUsuarios: 'Usuarios',
  maxMensajesPropios: 'Mensajes propios', maxServicios: 'Servicios', maxCitasMes: 'Citas por mes',
  maxAdmins: 'Administradores', maxStaff: 'Colaboradores', maxCajeros: 'Cajeros', maxProfesionales: 'Profesionales',
};

/**
 * Lleva los valores ACTUALES de un plan a los clientes que lo tienen asignado (opcion del superadmin al
 * editar el plan). Solo se toca lo que cambia (no las fechas), y a cada dueño se le avisa SOLO si a su
 * cliente le cambia algo. Si un tope baja por debajo del uso actual nadie pierde nada: solo no puede agregar mas.
 */
async function propagarCambiosDePlan(planId) {
  const plan = await prisma.plan.findUnique({ where: { id: Number(planId) } });
  if (!plan) throw new ErrorPlan('Ese plan no existe.');
  const nueva = copiaDePlan(plan);
  const subs = await prisma.suscripcion.findMany({ where: { planId: plan.id } });
  let actualizados = 0;
  for (const sub of subs) {
    const cambios = [];
    const data = {};
    for (const k of CAMPOS_LIMITE) {
      if ((sub[k] ?? null) !== (nueva[k] ?? null)) {
        data[k] = nueva[k];
        const f = (v) => (v === null ? 'Sin límite' : Number(v).toLocaleString('en-US'));
        cambios.push(`${ETIQUETAS_LIMITE[k]}: ${f(sub[k])} → ${f(nueva[k])}`);
      }
    }
    const modActual = [...(sub.modulos || [])].sort().join(',');
    const modNuevo = [...nueva.modulos].sort().join(',');
    if (modActual !== modNuevo) {
      data.modulos = nueva.modulos;
      cambios.push(`Módulos: ${(sub.modulos || []).map((m) => NOMBRES_MODULO[m] || m).join(' + ')} → ${nueva.modulos.map((m) => NOMBRES_MODULO[m] || m).join(' + ')}`);
    }
    if (Boolean(sub.ilimitado) !== nueva.ilimitado) { data.ilimitado = nueva.ilimitado; cambios.push(nueva.ilimitado ? 'Acceso total activado' : 'Acceso total desactivado'); }
    if (Boolean(sub.marcaBlanca) !== nueva.marcaBlanca) { data.marcaBlanca = nueva.marcaBlanca; cambios.push(nueva.marcaBlanca ? 'Marca blanca activada' : 'Marca blanca desactivada'); }
    if ((sub.modeloIa ?? null) !== (nueva.modeloIa ?? null)) data.modeloIa = nueva.modeloIa; // interno: no se avisa
    if (sub.planNombre !== nueva.planNombre) data.planNombre = nueva.planNombre;
    if (!Object.keys(data).length) continue;
    await prisma.suscripcion.update({ where: { id: sub.id }, data });
    actualizados += 1;
    if (cambios.length) {
      await prisma.notificacion.create({
        data: { empresaId: sub.empresaId, tipo: 'PLAN_CAMBIO', titulo: 'Tu plan cambió', mensaje: `Actualizamos tu plan ${nueva.planNombre}. ${cambios.join(' · ')}.` },
      });
    }
  }
  return { actualizados, total: subs.length };
}

/**
 * Crea la suscripcion de prueba de un cliente nuevo: todos los modulos por DIAS_PRUEBA dias, con
 * CREDITOS_PRUEBA creditos que se entregan una sola vez (una prueba por empresa).
 * Si todavia no existe la plantilla "PRUEBA", queda en el estado base (sin suscripcion).
 */
/**
 * Comienza la prueba cuando el dueño pulsa "Comenzar mi prueba gratuita" en el onboarding.
 * Solo si el negocio todavia no tiene suscripcion: una prueba por negocio.
 */
async function comenzarPrueba(empresaId, opciones = {}) {
  const sub = await prisma.suscripcion.findUnique({ where: { empresaId } });
  if (sub) return null;
  return iniciarPrueba(empresaId, opciones);
}

async function iniciarPrueba(empresaId, { ahora = new Date() } = {}) {
  const plantilla = await prisma.plan.findUnique({ where: { codigo: CODIGO_PRUEBA } });
  if (!plantilla) return null;
  const fin = new Date(ahora.getTime() + DIAS_PRUEBA * 24 * 60 * 60 * 1000);
  await asignarPlan(empresaId, plantilla.id, { fechaFin: fin, ahora });
  const sub = await prisma.suscripcion.update({ where: { empresaId }, data: { ...PRUEBA, pruebaCreditos: true }, include: { plan: true } });
  // calcularFin puede llevar el fin al cierre del dia: los creditos vencen junto con la prueba.
  await require('./creditos').otorgar({ empresaId, origen: 'PLAN', cantidad: CREDITOS_PRUEBA, vence: sub.planFin, referencia: `prueba:${empresaId}`, clave: `prueba:${empresaId}`, nota: 'Créditos de la prueba gratis' });
  return { suscripcion: sub, valores: valoresDeSuscripcion(sub, ahora), actor: null };
}

module.exports = {
  MODULOS, NOMBRES_MODULO, CODIGO_PRUEBA, DIAS_PRUEBA, CREDITOS_PRUEBA, BASE, CAMPOS_LIMITE, SIN_TOPE, topeNumerico, topeTexto,
  ErrorPlan, valoresDeSuscripcion, valoresDe, tieneModulo, copiaDePlan, asignarPlan, renovar, editarCopia, iniciarPrueba, comenzarPrueba, propagarCambiosDePlan,
};
