'use strict';
// lib/services/asistenteNegocio.js
//
// Chat del dueño con su negocio. Principio del proyecto: el backend calcula, la IA solo redacta.
// Cada respuesta puede traer un ARTEFACTO: una vista visual (gráfico, ranking con fotos, stock, simulación)
// armada con cifras reales. Orden para responder:
//   1. Simulación de precios ("¿qué pasa si subo todo un 10%?"): cálculo en código, no cambia nada.
//   2. Preguntas frecuentes del negocio (ventas, stock, cobros, más vendidos, reporte): código.
//   3. Base de conocimiento del superadmin (palabras clave): sin IA.
//   4. IA (si está disponible), con la base de conocimiento como contexto. Su respuesta se revisa:
//      si escribe un monto que no está en los datos, se descarta.
//   5. Sin IA y sin coincidencia: sugerencias de temas que sí puede responder.
// Solo lo ve el dueño o administrador con el módulo Dashboard inteligente.

const ejs = require('ejs');
const path = require('node:path');
const resumenSrv = require('./resumenComercial');
const { dinero, leerNumero } = require('../../public/js/formato');
const { simboloMoneda } = require('./precios');
const guardia = require('./guardia');
const saludIA = require('./saludIA');
const conocimiento = require('./asistenteConocimiento');
const { prisma } = require('../db');
const cr = require('./creditos');

const MAX_PREGUNTA = 500;
const TURNOS_RECORDADOS = 6;
const RUTA_ARTEFACTO = path.join(__dirname, '..', '..', 'views', 'cliente', 'partials', 'artefacto.ejs');

class ErrorAsistente extends Error {
  constructor(mensaje) { super(mensaje); this.codigo = 'ASISTENTE'; }
}

// ------------------------------------------------------------------ datos

/** Cifras del negocio (ya calculadas) para hoy, la semana y el mes. */
async function datosDelNegocio(empresaId, opciones = {}) {
  const [hoy, semana, mes] = await Promise.all([
    resumenSrv.resumen(empresaId, 'hoy', opciones),
    resumenSrv.resumen(empresaId, '7d', opciones),
    resumenSrv.resumen(empresaId, '30d', opciones),
  ]);
  const compacto = (r) => ({
    periodo: r.rango.etiqueta,
    ingresos: r.ingresos,
    ventas: r.ventas,
    ticketPromedio: r.ticketPromedio,
    utilidad: r.utilidad,
    margen: r.margen,
    variacionIngresos: r.vsAnterior.ingresos,
    canal: r.canal,
    serie: r.serie,
    masVendidos: r.masVendidos.slice(0, 5),
    porCobrar: r.porCobrar,
    embudo: r.embudo,
  });
  return {
    moneda: hoy.moneda,
    simbolo: simboloMoneda(hoy.moneda),
    hoy: compacto(hoy),
    semana: compacto(semana),
    mes: compacto(mes),
    stockBajo: semana.stockBajo.slice(0, 8),
  };
}

// ------------------------------------------------------------------ textos

const money = (datos, n) => `${datos.simbolo} ${dinero(Number(n || 0))}`;
const textoPct = (n) => (Number.isInteger(n) ? String(n) : dinero(n, 1));
const porcentaje = (v) => (v === null || v === undefined || v === 0 ? '' : ` (${v > 0 ? '+' : ''}${dinero(v, 1)} % frente al período anterior)`);
const PERIODO = { hoy: 'Hoy', semana: 'Últimos 7 días', mes: 'Últimos 30 días' };

function textoPeriodo(datos, clave) {
  const p = datos[clave];
  const lineas = [
    `${PERIODO[clave]}: ${money(datos, p.ingresos)} en ${p.ventas} venta${p.ventas === 1 ? '' : 's'}${porcentaje(p.variacionIngresos)}.`,
    `Ticket promedio: ${money(datos, p.ticketPromedio)}.`,
  ];
  if (p.utilidad !== null) lineas.push(`Utilidad: ${money(datos, p.utilidad)}${p.margen !== null ? ` (margen ${dinero(p.margen, 1)} %)` : ''}.`);
  return lineas.join(' ');
}

const textoStock = (datos) => (datos.stockBajo.length
  ? `Con stock bajo (5 o menos): ${datos.stockBajo.map((p) => `${p.nombre} (${p.stock})`).join(', ')}.`
  : 'No tenés productos con stock bajo.');

const textoCobros = (datos) => (datos.semana.porCobrar.pedidos
  ? `Tenés ${datos.semana.porCobrar.pedidos} pedido${datos.semana.porCobrar.pedidos === 1 ? '' : 's'} por cobrar, por ${money(datos, datos.semana.porCobrar.monto)}.`
  : 'No tenés pedidos por cobrar.');

// ------------------------------------------------------------------ simulación de precios

const PORCENTAJE = /(-?\d+(?:[.,]\d+)?)\s*(?:%|por ?ciento)/;

/** "¿Qué pasa si subo todos los precios un 10%?" -> { porcentaje: 10 }. Null si no es una simulación. */
function detectarSimulacion(texto) {
  const t = conocimiento.normalizar(texto);
  if (!/\bprecios?\b/.test(t)) return null;
  const m = String(texto || '').toLowerCase().match(PORCENTAJE);
  if (!m) return null;
  const valor = Number(String(m[1]).replace(',', '.'));
  if (!Number.isFinite(valor) || valor === 0 || Math.abs(valor) > 100) return null;
  const baja = /\b(bajar|bajo|reducir|rebajar|baja|reduccion|descuento)\b/.test(t);
  const sube = /\b(subir|subo|aumentar|aumento|incrementar|suba|sube)\b/.test(t);
  if (!baja && !sube) return null;
  return { porcentaje: baja ? -Math.abs(valor) : Math.abs(valor) };
}

async function simularPrecios(empresaId, porcentaje, datos) {
  const productos = await prisma.producto.findMany({
    where: { empresaId, activo: true },
    orderBy: [{ precio: 'desc' }, { id: 'asc' }],
    select: { nombre: true, precio: true, fotos: true, stock: true },
    take: 300,
  });
  const factor = 1 + porcentaje / 100;
  const filas = productos.slice(0, 10).map((p) => ({
    nombre: p.nombre,
    antes: Number(p.precio),
    despues: Math.round(Number(p.precio) * factor * 100) / 100,
    foto: (p.fotos && p.fotos[0]) || null,
  }));
  const promedio = (lista) => (lista.length ? lista.reduce((s, x) => s + x, 0) / lista.length : 0);
  const antesProm = promedio(productos.map((p) => Number(p.precio)));
  const despuesProm = antesProm * factor;
  return {
    tipo: 'simulacion_precios',
    titulo: `Si cambian los precios un ${textoPct(Math.abs(porcentaje))} % ${porcentaje > 0 ? 'hacia arriba' : 'hacia abajo'}`,
    kpis: [
      { etiqueta: 'Productos afectados', valor: String(productos.length) },
      { etiqueta: 'Precio promedio hoy', valor: money(datos, antesProm) },
      { etiqueta: 'Precio promedio nuevo', valor: money(datos, despuesProm) },
      {
        etiqueta: 'Impacto estimado en 30 días',
        valor: `${porcentaje > 0 ? '+' : '-'}${money(datos, Math.abs(datos.mes.ingresos * porcentaje / 100))}`,
        nota: 'Si vendés lo mismo que el último mes',
      },
    ],
    filas,
    nota: 'Muestra los 10 productos más caros. No se cambia ningún precio: es solo una simulación.',
  };
}

// ------------------------------------------------------------------ artefactos

/** Arma el artefacto de un tipo, con cifras reales. */
async function construirArtefacto(tipo, empresaId, datos, extra = {}) {
  if (tipo === 'resumen') {
    const clave = extra.periodo || 'semana';
    const p = datos[clave];
    const total = p.canal.mostrador.ingresos + p.canal.whatsapp.ingresos;
    const pct = (v) => (total ? Math.round((v / total) * 1000) / 10 : 0);
    return {
      tipo, titulo: PERIODO[clave],
      kpis: [
        { etiqueta: 'Ingresos', valor: money(datos, p.ingresos), nota: porcentaje(p.variacionIngresos).trim() || null },
        { etiqueta: 'Ventas', valor: String(p.ventas) },
        { etiqueta: 'Ticket promedio', valor: money(datos, p.ticketPromedio) },
        ...(p.utilidad !== null ? [{ etiqueta: 'Utilidad', valor: money(datos, p.utilidad), nota: p.margen !== null ? `Margen ${dinero(p.margen, 1)} %` : null }] : []),
      ],
      barras: [
        { etiqueta: 'Mostrador', valor: p.canal.mostrador.ingresos, valorTexto: money(datos, p.canal.mostrador.ingresos), pct: pct(p.canal.mostrador.ingresos) },
        { etiqueta: 'WhatsApp', valor: p.canal.whatsapp.ingresos, valorTexto: money(datos, p.canal.whatsapp.ingresos), pct: pct(p.canal.whatsapp.ingresos) },
      ],
    };
  }
  if (tipo === 'tendencia') {
    const serie = datos.semana.serie;
    const max = Math.max(1, ...serie.map((d) => d.total));
    return {
      tipo, titulo: 'Ventas por día',
      barras: serie.map((d) => ({
        etiqueta: new Date(`${d.dia}T12:00:00`).toLocaleDateString('es', { weekday: 'short', day: 'numeric' }),
        valor: d.total, valorTexto: money(datos, d.total), pct: Math.round((d.total / max) * 100),
      })),
    };
  }
  if (tipo === 'ranking') {
    const lista = datos.semana.masVendidos;
    const fotos = await fotosDe(empresaId, lista.map((p) => p.nombre));
    return {
      tipo, titulo: 'Lo que más se vende esta semana',
      filas: lista.map((p) => ({ nombre: p.nombre, detalle: `${p.unidades} unidad${p.unidades === 1 ? '' : 'es'}`, valor: money(datos, p.ingresos), foto: fotos.get(p.nombre) || null })),
      vacio: 'Todavía no hay ventas esta semana.',
    };
  }
  if (tipo === 'stock') {
    const fotos = await fotosDe(empresaId, datos.stockBajo.map((p) => p.nombre));
    return {
      tipo, titulo: 'Stock bajo',
      filas: datos.stockBajo.map((p) => ({ nombre: p.nombre, detalle: `${p.stock} en stock`, valor: null, foto: fotos.get(p.nombre) || null })),
      vacio: 'No tenés productos con stock bajo.',
    };
  }
  if (tipo === 'cobros') {
    const c = datos.semana.porCobrar;
    return {
      tipo, titulo: 'Pedidos por cobrar',
      kpis: [
        { etiqueta: 'Pedidos sin cobrar', valor: String(c.pedidos) },
        { etiqueta: 'Monto', valor: money(datos, c.monto) },
      ],
    };
  }
  throw new ErrorAsistente('Ese artefacto no existe.');
}

/** Foto del primer producto con ese nombre (si la tiene). */
async function fotosDe(empresaId, nombres) {
  const unicos = [...new Set(nombres)];
  if (!unicos.length) return new Map();
  const productos = await prisma.producto.findMany({ where: { empresaId, nombre: { in: unicos } }, select: { nombre: true, fotos: true } });
  const mapa = new Map();
  for (const p of productos) if (!mapa.has(p.nombre) && p.fotos && p.fotos[0]) mapa.set(p.nombre, p.fotos[0]);
  return mapa;
}

/** HTML de un artefacto con la estética del sistema (la vista está en views/cliente/partials/artefacto.ejs). */
const htmlDeArtefacto = (a) => ejs.renderFile(RUTA_ARTEFACTO, { a });

// ------------------------------------------------------------------ respuestas sin IA

/**
 * Respuesta directa a las preguntas frecuentes, con su artefacto.
 * Devuelve { texto, artefacto: { tipo, periodo? } } o null si no hay una clara.
 */
function respuestaRapida(pregunta, datos) {
  const t = conocimiento.normalizar(pregunta);
  const sinVentas = /\b(venta|vend|ingres|factur|cuanto)\w*/.test(t);
  if (/\b(stock|reponer|reposicion|agota|inventario)\b/.test(t)) return { texto: textoStock(datos), artefacto: { tipo: 'stock' } };
  if (/\b(cobrar|deuda|pendiente de pago|me deben)\b/.test(t)) return { texto: textoCobros(datos), artefacto: { tipo: 'cobros' } };
  if (/\b(mas vend\w*|top|ranking|que se vende)\b/.test(t) && !/\bhoy\b/.test(t)) {
    return { texto: 'Esto es lo que más se vendió esta semana.', artefacto: { tipo: 'ranking' } };
  }
  if (/\b(grafico|tendencia|por dia|evolucion)\b/.test(t)) return { texto: 'Así se reparten tus ventas día por día.', artefacto: { tipo: 'tendencia' } };
  if (/\bhoy\b/.test(t) && sinVentas) return { texto: textoPeriodo(datos, 'hoy'), artefacto: { tipo: 'resumen', periodo: 'hoy' } };
  if (/\b(semana|7 dias|siete dias)\b/.test(t) && sinVentas) return { texto: textoPeriodo(datos, 'semana'), artefacto: { tipo: 'resumen', periodo: 'semana' } };
  if (/\b(mes|30 dias|treinta dias)\b/.test(t) && sinVentas) return { texto: textoPeriodo(datos, 'mes'), artefacto: { tipo: 'resumen', periodo: 'mes' } };
  if (/\b(reporte|resumen|como (van|vamos|va)|estado)\b/.test(t)) {
    return { texto: `${textoPeriodo(datos, 'semana')} ${textoStock(datos)}`, artefacto: { tipo: 'resumen', periodo: 'semana' } };
  }
  return null;
}

// ------------------------------------------------------------------ IA

const INSTRUCCION = `Sos el asesor comercial de un negocio que vende por WhatsApp y en mostrador.
Respondé al dueño en español, breve y claro (máximo 6 frases o una lista corta).
Usá SOLO las cifras del bloque DATOS. Nunca inventes montos, cantidades, productos ni porcentajes.
Si el bloque BASE trae una respuesta que sirve, usala como guía. Si falta un dato, decí que no lo tenés.
Escribí los montos con el símbolo de la moneda y con coma para los miles.
Solo tenés datos de hoy, de los últimos 7 días y de los últimos 30 días. Si piden otro período (un año, un mes calendario...), decilo claramente y ofrecé los que sí tenés. No respondas con un período distinto como si fuera el pedido.`;

/** Llamada real a la IA (la misma que usa el agente). Lanza error si no hay proveedor o falla. */
async function llamarIA(pregunta, datos, historial, base = []) {
  const contexto = `DATOS:\n${JSON.stringify(datos)}\n\nBASE:\n${base.map((e) => `- ${e.titulo}: ${e.respuesta}`).join('\n') || '(vacía)'}`;
  const mensajes = [
    ...historial.slice(-TURNOS_RECORDADOS),
    { rol: 'user', contenido: `${contexto}\n\nPREGUNTA: ${pregunta}` },
  ];
  if (process.env.OPENAI_API_KEY) {
    const OpenAI = require('openai');
    const cliente = new OpenAI();
    const r = await cliente.chat.completions.create({
      model: 'gpt-4o-mini', max_tokens: 400,
      messages: [{ role: 'system', content: INSTRUCCION }, ...mensajes.map((m) => ({ role: m.rol === 'user' ? 'user' : 'assistant', content: m.contenido }))],
    }, { timeout: saludIA.cfg.timeoutMs, maxRetries: 1 });
    return r.choices[0].message.content?.trim() || '';
  }
  if (process.env.ANTHROPIC_API_KEY) {
    const Anthropic = require('@anthropic-ai/sdk');
    const cliente = new Anthropic();
    const r = await cliente.messages.create({
      model: 'claude-haiku-4-5', max_tokens: 400, system: INSTRUCCION,
      messages: mensajes.map((m) => ({ role: m.rol === 'user' ? 'user' : 'assistant', content: m.contenido })),
    }, { timeout: saludIA.cfg.timeoutMs, maxRetries: 1 });
    return r.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
  }
  throw new ErrorAsistente('No hay un proveedor de IA configurado.');
}

/** ¿La IA puede responder en este servidor? (hay clave y no está apagada con ASISTENTE_IA=0). */
const iaActiva = () => process.env.ASISTENTE_IA !== '0' && Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);

/** Estado de la IA del asistente, para mostrarlo en pantalla. */
function estadoIA() {
  if (process.env.ASISTENTE_IA === '0') return { activa: false, motivo: 'Apagada en la configuración (ASISTENTE_IA=0).', proveedor: null };
  if (process.env.OPENAI_API_KEY) return { activa: true, motivo: null, proveedor: 'OpenAI' };
  if (process.env.ANTHROPIC_API_KEY) return { activa: true, motivo: null, proveedor: 'Anthropic' };
  return { activa: false, motivo: 'Falta la clave del proveedor (OPENAI_API_KEY o ANTHROPIC_API_KEY).', proveedor: null };
}

/** Cifras de un texto que no están en los datos (los números chicos, de 1 a 10, se dejan: son cantidades de la frase). */
function cifrasInventadas(texto, datos) {
  const permitidos = new Set(numerosDe(datos).map((n) => Math.round(n * 100) / 100));
  const encontrados = String(texto || '').match(/\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g) || [];
  return encontrados
    .map((t) => leerNumero(t))
    .filter((n) => Number.isFinite(n) && n > 10)
    .filter((n) => !permitidos.has(Math.round(n * 100) / 100));
}

/** Todos los números que aparecen en los datos: los únicos que la IA puede escribir. */
function numerosDe(obj, acumulado = []) {
  if (typeof obj === 'number' && Number.isFinite(obj)) acumulado.push(obj);
  else if (obj && typeof obj === 'object') Object.values(obj).forEach((v) => numerosDe(v, acumulado));
  return acumulado;
}

const sugerencias = (entradas) => {
  const temas = entradas.slice(0, 5).map((e) => e.titulo);
  return temas.length
    ? `No tengo una respuesta para eso. Puedo ayudarte con: ${temas.join(', ')}.`
    : 'No tengo una respuesta para eso. Probá preguntarme por tus ventas de hoy, la semana o el stock bajo.';
};

// Costos en créditos según qué respondió el asistente.
//   sistema: respuesta del sistema, solo texto · ia: respondió la IA · artefacto: con gráfico, ranking, stock, etc.
//   cambioPrecio: simulación de cambio de precios · periodos largos: 3 meses y 1 año (se cobran por la pregunta).
//   accionAsistente: (futuro) que el asistente haga un cambio en el negocio.
const COSTO = {
  sistema: 1,
  ia: 2,
  artefacto: 3,
  cambioPrecio: 3,
  periodoTrimestre: 4,
  periodoAnio: 6,
  accionAsistente: 3,
};

/** Período largo que pide la pregunta: 'anio', 'trimestre' o null. */
function periodoLargo(pregunta) {
  const t = conocimiento.normalizar(pregunta);
  if (/\b(anio|ano|12 meses|doce meses)\b/.test(t)) return 'anio';
  if (/\b(trimestre|3 meses|tres meses)\b/.test(t)) return 'trimestre';
  return null;
}

/**
 * Cuánto cuesta una respuesta. Pura.
 * origen: 'ia' | 'simulacion' | 'rapida' | 'base' | 'sin_ia'. conArtefacto: si la respuesta trae un artefacto.
 */
function costoDeRespuesta({ pregunta = '', origen, conArtefacto = false }) {
  const periodo = periodoLargo(pregunta);
  if (periodo === 'anio') return { creditos: COSTO.periodoAnio, motivo: 'período de un año' };
  if (periodo === 'trimestre') return { creditos: COSTO.periodoTrimestre, motivo: 'período de tres meses' };
  if (origen === 'simulacion') return { creditos: COSTO.cambioPrecio, motivo: 'cambio de precios' };
  if (conArtefacto) return { creditos: COSTO.artefacto, motivo: 'respuesta con artefacto' };
  if (origen === 'ia') return { creditos: COSTO.ia, motivo: 'respuesta de la IA' };
  return { creditos: COSTO.sistema, motivo: 'respuesta del sistema' };
}

/**
 * Descuenta `costo.creditos` del saldo. Solo cobra donde los créditos están activos.
 * @returns {Promise<{ clave?: string, sinSaldo?: boolean }>}
 */
async function cobrar(empresaId, costo, referencia = 'asistente') {
  if (!(await cr.activoEmpresa(empresaId))) return {};
  const clave = `asistente:${empresaId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  const r = await cr.consumir({ empresaId, accion: cr.ACCIONES.TURNO_IA, cantidad: costo.creditos, clave, referencia });
  if (r.ok) return { clave };
  if (r.motivo === 'SIN_SALDO') return { sinSaldo: true };
  console.error('[asistente] no se pudo cobrar:', r.motivo);
  return {};
}

const MSG_SIN_CREDITOS = 'Te quedaste sin créditos. Pedí créditos para que el asistente vuelva a responder.';

/**
 * Responde una pregunta del dueño. `ia`, `base` y `opciones` se pueden reemplazar en pruebas.
 * Cada respuesta cobra según lo que contestó (ver costoDeRespuesta). Sin saldo no responde.
 * @returns {Promise<{ respuesta: string, origen: string, artefacto: object|null, artefactoHtml: string|null, creditos: number }>}
 */
async function preguntar({ empresaId, pregunta, historial = [], ahora, ia = llamarIA, base, opciones = {} }) {
  const texto = String(pregunta || '').replace(/\s+/g, ' ').trim().slice(0, MAX_PREGUNTA);
  if (texto.length < 2) throw new ErrorAsistente('Escribí una pregunta.');
  const datos = await datosDelNegocio(empresaId, { ahora: ahora || new Date(), ...opciones });
  const entradas = base || await conocimiento.activas();

  const armar = async (origen, respuesta, artefacto, creditos) => {
    const a = artefacto ? await construirArtefacto(artefacto.tipo, empresaId, datos, artefacto) : null;
    return { respuesta, origen, artefacto: a, artefactoHtml: a ? await htmlDeArtefacto(a) : null, creditos };
  };
  const sinCreditos = () => ({ respuesta: MSG_SIN_CREDITOS, origen: 'sin_ia', artefacto: null, artefactoHtml: null, creditos: 0 });

  // Respuesta del sistema: se cobra según si trae artefacto o no, y solo si alcanza el saldo.
  const respondeSistema = async (origen, respuesta, artefacto) => {
    const costo = costoDeRespuesta({ pregunta: texto, origen, conArtefacto: Boolean(artefacto) });
    const c = await cobrar(empresaId, costo);
    if (c.sinSaldo) return sinCreditos();
    return armar(origen, respuesta, artefacto, c.clave ? costo.creditos : 0);
  };

  const simulacion = detectarSimulacion(texto);
  if (simulacion) {
    const costo = costoDeRespuesta({ pregunta: texto, origen: 'simulacion', conArtefacto: true });
    const c = await cobrar(empresaId, costo);
    if (c.sinSaldo) return sinCreditos();
    const a = await simularPrecios(empresaId, simulacion.porcentaje, datos);
    const signo = simulacion.porcentaje > 0 ? 'sube' : 'baja';
    return {
      respuesta: `Si los precios ${signo} un ${textoPct(Math.abs(simulacion.porcentaje))} %, así quedarían. Todavía no cambió nada: si querés aplicarlo, confirmalo abajo.`,
      origen: 'simulacion', artefacto: a, artefactoHtml: await htmlDeArtefacto(a), creditos: c.clave ? costo.creditos : 0,
      simulacion: { porcentaje: simulacion.porcentaje },
    };
  }

  const rapida = respuestaRapida(texto, datos);
  if (rapida) return respondeSistema('rapida', rapida.texto, { tipo: rapida.artefacto.tipo, periodo: rapida.artefacto.periodo });

  const coincide = conocimiento.coincidencia(texto, entradas);
  if (coincide) return respondeSistema('base', coincide.respuesta, coincide.artefacto ? { tipo: coincide.artefacto } : null);

  if (iaActiva()) {
    // La IA cobra antes de contestar (sin saldo no se la llama). Si no responde bien, el cobro se devuelve.
    const costoIA = costoDeRespuesta({ pregunta: texto, origen: 'ia' });
    const cobro = await cobrar(empresaId, costoIA);
    if (cobro.sinSaldo) return sinCreditos();
    let salida = null;
    try {
      salida = await saludIA.proteger(() => ia(texto, datos, historial, entradas));
    } catch (err) {
      console.error('[asistente] IA no disponible:', err.message);
    }
    if (salida) {
      const problemas = guardia.auditarSalida(salida, { permitidos: guardia.montosPermitidos({ extras: numerosDe(datos) }) });
      const inventadas = cifrasInventadas(salida, datos);
      if (!problemas.length && !inventadas.length) return armar('ia', salida, null, cobro.clave ? costoIA.creditos : 0);
      console.error('[asistente] respuesta descartada:', [...problemas, ...inventadas.map((n) => `cifra ${n}`)].join('; '));
    }
    if (cobro.clave) await cr.devolver({ empresaId, clave: cobro.clave, nota: 'El asistente no pudo responder con IA' }).catch(() => {});
  }

  // Sin IA o sin respuesta válida: resumen de la semana y temas que sí puede responder.
  return respondeSistema('sin_ia', sugerencias(entradas), { tipo: 'resumen', periodo: 'semana' });
}

module.exports = {
  ErrorAsistente, MAX_PREGUNTA, datosDelNegocio, respuestaRapida, detectarSimulacion, construirArtefacto, simularPrecios, cifrasInventadas,
  htmlDeArtefacto, preguntar, llamarIA, iaActiva, estadoIA, cobrar, costoDeRespuesta, periodoLargo, COSTO, MSG_SIN_CREDITOS, numerosDe, sugerencias,
};
