// Servicio de conversaciones.
//
// Regla comercial: "Una conversacion puede contener varios mensajes intercambiados
// entre el cliente y el agente". Por eso NO se cobra por mensaje: los mensajes de un
// mismo telefono dentro de una ventana de tiempo pertenecen a la misma conversacion
// y se cobran una sola vez.
//
// Al recibir un mensaje:
//   - Si hay una conversacion abierta (dentro de la ventana) -> se agrega, no cobra.
//   - Si no hay -> se intenta consumir 1 conversacion y se abre una nueva.
//   - Si no hay saldo -> no se atiende y se avisa para que compren un paquete.

const { prisma } = require('../db');
const avisosPlan = require('./avisosPlan');
const { consumirConversacion } = require('./suscripciones');

// Ventana de agrupacion: cuanto tiempo sin mensajes hace falta para que la
// proxima vez que escriba el cliente se cobre como una conversacion nueva.
// Antes eran 24h (la ventana de sesion de WhatsApp), pero eso agrupaba
// demasiado - un cliente que escribia a la manana y volvia a la tarde
// seguia contando como la misma conversacion. Se bajo a 6h para que el
// cobro refleje mejor conversaciones realmente distintas.
const VENTANA_HORAS = Number(process.env.CONVERSATION_WINDOW_HOURS || 6);
const VENTANA_MS = VENTANA_HORAS * 60 * 60 * 1000;

// Mutex en memoria por (agente + telefono): si el mismo cliente manda 2
// mensajes casi al mismo tiempo (tipico: manda 2 seguidos antes de que el
// primero termine de procesarse), sin esto ambos podrian ver "no hay
// conversacion abierta todavia" y cobrar 2 conversaciones por lo que
// deberia ser 1 sola. Serializa el procesamiento de un mismo cliente sin
// bloquear a los demas.
const colasPorCliente = new Map();

function conBloqueoDeCliente(clave, tarea) {
  const anterior = colasPorCliente.get(clave) || Promise.resolve();
  const actual = anterior.then(tarea, tarea).finally(() => {
    if (colasPorCliente.get(clave) === actual) colasPorCliente.delete(clave);
  });
  colasPorCliente.set(clave, actual);
  return actual;
}

/**
 * Devuelve la conversacion abierta del cliente, o null si la ventana expiro.
 */
async function buscarConversacionAbierta(agenteId, telefonoCliente) {
  const ultima = await prisma.conversacion.findFirst({
    where: { agenteId, telefonoCliente },
    orderBy: { ultimoMensajeAt: 'desc' },
  });

  if (!ultima) return null;
  const dentroDeVentana = Date.now() - ultima.ultimoMensajeAt.getTime() < VENTANA_MS;
  return dentroDeVentana ? ultima : null;
}

/**
 * Id de la conversacion a la que pertenece el carrito que se arma desde el
 * catalogo web: la conversacion ABIERTA del cliente (cualquiera de los
 * agentes de la empresa), o null si no hay ninguna abierta.
 *
 * El link del catalogo vive 24 h pero una conversacion se renueva a las 6 h:
 * usar el id que quedo firmado en el link guardaba el carrito bajo una
 * conversacion vieja (invisible para el bot) y pisaba el de la actual. Con
 * null el carrito queda "adoptable" por la proxima conversacion (ver
 * carritoDe en carrito.js: solo se rechaza si el id guardado existe y es
 * distinto).
 */
async function conversacionParaCarritoWeb(empresaId, telefonoCliente) {
  const agentes = await prisma.agente.findMany({ where: { empresaId }, select: { id: true } });
  let masReciente = null;
  for (const { id } of agentes) {
    const abierta = await buscarConversacionAbierta(id, telefonoCliente);
    if (abierta && (!masReciente || abierta.ultimoMensajeAt > masReciente.ultimoMensajeAt)) masReciente = abierta;
  }
  return masReciente ? masReciente.id : null;
}

/**
 * Procesa un mensaje entrante del cliente final.
 *
 * @returns {{
 *   ok:boolean, motivo?:string, cobrada:boolean,
 *   conversacionId?:number, origen?:string
 * }}
 */
const MENSAJES_DE_ENSAYO = 10;

async function procesarMensajeEntrante({ agenteId, telefonoCliente, contenido, referral, modoPrueba = false }) {
  return conBloqueoDeCliente(`${agenteId}:${telefonoCliente}`, () =>
    procesarMensajeEntranteInterno({ agenteId, telefonoCliente, contenido, referral, modoPrueba })
  );
}

async function procesarMensajeEntranteInterno({ agenteId, telefonoCliente, contenido, referral, modoPrueba }) {
  const agente = await prisma.agente.findUnique({
    where: { id: agenteId },
    include: { empresa: { include: { suscripcion: true } } },
  });

  if (!agente) return { ok: false, motivo: 'AGENTE_NO_EXISTE', cobrada: false };
  // El chat de prueba del panel funciona sin activar el agente: probar no es publicar.
  if (agente.estado !== 'ACTIVO' && !modoPrueba) return { ok: false, motivo: 'AGENTE_INACTIVO', cobrada: false };

  const suscripcion = agente.empresa.suscripcion;
  // Antes de comenzar la prueba, el dueño puede ensayar en el chat de la guía: no arranca el reloj ni descuenta
  // créditos, y tiene un tope de mensajes para controlar el costo. Nunca aplica a mensajes reales de WhatsApp.
  const ensayo = !suscripcion && modoPrueba && Boolean(agente.empresa.onboarding);
  if (!suscripcion && !ensayo) return { ok: false, motivo: 'SIN_SUSCRIPCION', cobrada: false };
  if (ensayo) {
    const usados = await prisma.mensaje.count({ where: { rol: 'CLIENTE', conversacion: { agenteId } } });
    if (usados >= MENSAJES_DE_ENSAYO) return { ok: false, motivo: 'LIMITE_ENSAYO', cobrada: false };
  }

  // 1) Continuar una conversacion ya abierta: no se cobra
  const abierta = await buscarConversacionAbierta(agenteId, telefonoCliente);
  if (abierta) {
    await prisma.$transaction([
      prisma.mensaje.create({
        data: { conversacionId: abierta.id, rol: 'CLIENTE', contenido },
      }),
      prisma.conversacion.update({
        where: { id: abierta.id },
        data: { ultimoMensajeAt: new Date() },
      }),
    ]);
    return { ok: true, cobrada: false, conversacionId: abierta.id, origen: abierta.origen, modo: abierta.modo };
  }

  if (ensayo) {
    await prisma.clienteFinal.upsert({
      where: { empresaId_telefono: { empresaId: agente.empresaId, telefono: telefonoCliente } },
      update: {}, create: { empresaId: agente.empresaId, telefono: telefonoCliente },
    });
    const nueva = await prisma.conversacion.create({
      data: { agenteId, telefonoCliente, ultimoMensajeAt: new Date(), mensajes: { create: { rol: 'CLIENTE', contenido } } },
    });
    return { ok: true, cobrada: false, conversacionId: nueva.id, origen: nueva.origen, modo: nueva.modo };
  }

  // 2) Conversacion nueva: hay que cobrarla
  // Con CREDITOS_MODO=ACTIVO se cobra en creditos (sin saldo el agente sigue, sin IA); si no, rige el sistema de conversaciones.
  const creditosCons = require('./creditosConsumo');
  const cobroCreditos = await creditosCons.cobrarConversacionNueva({ suscripcion, empresaId: agente.empresaId, referencia: `${agenteId}:${telefonoCliente}` });
  const cobro = cobroCreditos.usaCreditos ? cobroCreditos : await consumirConversacion(
    suscripcion.id,
    `Conversacion con ${telefonoCliente}`
  );
  if (!cobro.ok) {
    return { ok: false, motivo: cobro.motivo, cobrada: false };
  }
  // Avisos de uso (80 % y 95 %): sin esperar y sin que un fallo afecte la atencion.
  if (!process.env.NODE_TEST_CONTEXT) {
    if (cobroCreditos.usaCreditos) { creditosCons.revisarAvisos(agente.empresaId); if (cobroCreditos.sinCreditos) creditosCons.avisarSinCreditos(agente.empresaId); } else avisosPlan.revisarUso(agente.empresaId);
  }

  // Una conversacion nueva es una "sesion de venta" nueva: se resetean los
  // productos ya mostrados (contexto.fotosEnviadas / productosMostrados),
  // que son anti-spam DENTRO de un chat activo, no un bloqueo permanente.
  // Sin esto, un cliente que vuelve dias despues (o que se prueba varias
  // veces con el mismo numero) se queda para siempre sin poder ver fichas
  // que ya se le mandaron una vez. La categoria/presupuesto/marca/talla/etc.
  // SI se mantienen: esa memoria entre visitas es la que queremos.
  // OJO: no pisar contexto entero con {} — eso borraba tambien el carrito
  // en curso (bug real, un pedido se quedo sin uno de sus productos porque
  // justo en el medio se abrio una conversacion "nueva"). Solo se resetea
  // lo que es anti-spam de verdad.
  const clienteExistente = await prisma.clienteFinal.findUnique({
    where: { empresaId_telefono: { empresaId: agente.empresaId, telefono: telefonoCliente } },
  });
  const contextoPrevio = (clienteExistente && clienteExistente.contexto) || {};
  await prisma.clienteFinal.upsert({
    where: { empresaId_telefono: { empresaId: agente.empresaId, telefono: telefonoCliente } },
    update: {
      contexto: { ...contextoPrevio, fotosEnviadas: [], tarjetasCategoriaMostradas: [] },
      productosMostrados: [],
    },
    create: { empresaId: agente.empresaId, telefono: telefonoCliente },
  });

  // referral: solo llega en el primer mensaje de una conversacion que
  // arranco desde un anuncio "Click to WhatsApp" de Meta. Se guarda una
  // sola vez, al crear la conversacion (ver Conversacion.anuncioId).
  let conversacion;
  try {
    conversacion = await prisma.conversacion.create({
      data: {
        agenteId,
        telefonoCliente,
        origen: cobro.origen,
        ultimoMensajeAt: new Date(),
        anuncioId: referral?.source_id || null,
        anuncioTitulo: referral?.headline || null,
        anuncioImagenUrl: referral?.image_url || referral?.thumbnail_url || null,
        mensajes: { create: { rol: 'CLIENTE', contenido } },
      },
    });
  } catch (err) {
    // Si no se pudo abrir la conversacion, lo cobrado en creditos se devuelve.
    if (cobroCreditos.usaCreditos && cobroCreditos.clave) await require('./creditos').devolver({ empresaId: agente.empresaId, clave: cobroCreditos.clave, nota: 'No se pudo abrir la conversación' }).catch(() => {});
    throw err;
  }
  creditosCons.anotarSombraConversacion({ empresaId: agente.empresaId, conversacionId: conversacion.id });

  return { ok: true, cobrada: true, conversacionId: conversacion.id, origen: cobro.origen, modo: conversacion.modo };
}

/**
 * Guarda la respuesta del agente dentro de la conversacion (no cobra).
 */
async function registrarRespuestaAgente(conversacionId, contenido, meta = null) {
  await prisma.$transaction([
    prisma.mensaje.create({ data: { conversacionId, rol: 'AGENTE', contenido, ...(meta ? { meta } : {}) } }),
    prisma.conversacion.update({
      where: { id: conversacionId },
      data: { ultimoMensajeAt: new Date() },
    }),
  ]);
}

/**
 * Historial de una conversacion, para dar contexto a la IA.
 */
async function obtenerHistorial(conversacionId, limite = 20) {
  const mensajes = await prisma.mensaje.findMany({
    where: { conversacionId },
    orderBy: { createdAt: 'desc' },
    take: limite,
  });
  return mensajes.reverse().map((m) => ({ rol: m.rol, contenido: m.contenido }));
}

/** El agente con su empresa y su configuracion, solo si el negocio es de CITAS (si no, null: una consulta liviana). */
async function agenteSiEsDeCitas(agenteId, mensaje = null) {
  const empresa = await prisma.empresa.findFirst({ where: { agentes: { some: { id: agenteId } } }, select: { id: true, modeloNegocio: true } });
  if (!empresa || !require('./modeloNegocio').agendaCitas(empresa.modeloNegocio)) return null;
  // Un negocio que vende y agenda: el camino se decide por lo que dice el cliente (sin IA).
  if (empresa.modeloNegocio === 'MIXTO' && mensaje && !(await require('./caminoMixto').vaACitas(empresa.id, mensaje))) return null;
  const agente = await prisma.agente.findUnique({ where: { id: agenteId }, include: { empresa: true, config: true } });
  return agente || null;
}

/**
 * Genera la respuesta del agente para una conversacion YA registrada (el
 * mensaje del cliente ya esta persistido y cobrado) y la guarda. Separado de
 * atenderMensaje para que el webhook de WhatsApp real pueda demorar este
 * paso (agrupar varios mensajes seguidos del cliente) sin tocar el cobro ni
 * el registro del mensaje, que deben pasar de inmediato.
 */
async function generarYRegistrarRespuesta(agenteId, telefonoCliente, conversacionId, contenido, baseUrl, modoPrueba = false, extra = {}) {
  const { generarRespuesta } = require('./agente');
  // Negocio de CITAS: responde el bot de citas (listas y botones, sin IA). El de productos queda como siempre.
  const agenteDeCitas = await agenteSiEsDeCitas(agenteId, { telefono: telefonoCliente, texto: contenido, idBoton: extra.idBoton || null });
  let historial = await obtenerHistorial(conversacionId);
  // El mensaje actual del cliente ya quedo persistido (se cobra/guarda de
  // inmediato, antes de este paso), asi que ya viene incluido como el
  // ultimo item del historial. Se excluye aca para no mandarselo dos veces
  // al motor (una vez dentro del historial, otra vez como mensaje actual).
  if (historial.length && historial[historial.length - 1].rol === 'CLIENTE' && historial[historial.length - 1].contenido === contenido) {
    historial = historial.slice(0, -1);
  }
  const empresaTraza = agenteDeCitas ? agenteDeCitas.empresaId : ((await prisma.agente.findUnique({ where: { id: agenteId }, select: { empresaId: true } })) || {}).empresaId;
  // Prueba gratis terminada o sin creditos: el mensaje queda guardado en la bandeja, pero no se contesta.
  if (!modoPrueba && empresaTraza) {
    const cons = require('./creditosConsumo');
    const bloqueo = await cons.pruebaBloqueada(empresaTraza);
    if (bloqueo) {
      if (bloqueo === 'SIN_CREDITOS') await cons.avisarSinCreditos(empresaTraza);
      return { ok: false, motivo: bloqueo, respuesta: null };
    }
  }
  const atender = async () => {
    const s = await (agenteDeCitas
      ? require('./botCitas').responderCitas({ empresa: agenteDeCitas.empresa, config: agenteDeCitas.config, telefonoCliente, texto: contenido, idBoton: extra.idBoton || null })
      : generarRespuesta(agenteId, telefonoCliente, historial, contenido, conversacionId, { baseUrl, modoPrueba, ...extra, ...(String(extra.idBoton || '').startsWith('mx:') ? { idBoton: null } : {}) }));
    // Creditos: un turno que uso la IA cuesta (en modo sombra solo se anota). Nunca rompe la respuesta.
    await require('./creditosConsumo').cobrarTurnoIA({ empresaId: empresaTraza, modoPrueba });
    return s;
  };
  // Historial de actividad: un turno por mensaje atendido (ver trazaIA.js).
  const salida = empresaTraza
    ? await require('./trazaIA').conTurno({ empresaId: empresaTraza, agenteId, conversacionId, telefono: telefonoCliente, entrada: extra.idBoton ? 'BOTON' : 'TEXTO', prueba: modoPrueba, citas: Boolean(agenteDeCitas) }, atender)
    : await atender();

  // Lo que no se pudo contestar queda en "Sin respuesta" (tambien lo del chat de prueba, marcado como tal).
  if (salida.ok && empresaTraza && (salida.sinRespuesta || salida.pendienteIA) && !extra.idBoton) {
    await require('./consultas').registrarSinRespuesta(empresaTraza, telefonoCliente, contenido).catch((e) => console.error('sin respuesta:', e.message));
  }

  if (salida.ok && salida.respuesta) {
    // textoRegistro: cuando la respuesta salio como lista/botones, se guarda el
    // texto CON las opciones - asi el historial que lee la IA (y el panel) sabe
    // que le ofrecimos al cliente.
    //
    // Si la IA no pudo entender un texto libre (menu del modo sin IA, o un fallo
    // tecnico), la pregunta del cliente queda SIN CONTESTAR: se marca para
    // recuperarla cuando la IA vuelva (lib/services/pendientes.js). Un toque de
    // boton nunca queda pendiente (lo resuelve el sistema) y el chat de prueba tampoco.
    let meta = null;
    if ((salida.pendienteIA || salida.error === true) && !modoPrueba && !extra.idBoton) {
      const ultimoCliente = await prisma.mensaje.findFirst({ where: { conversacionId, rol: 'CLIENTE' }, orderBy: { id: 'desc' }, select: { id: true } });
      meta = { pendienteIA: true, hasta: ultimoCliente ? ultimoCliente.id : null, texto: String(contenido).slice(0, 300) };
    }
    await registrarRespuestaAgente(conversacionId, salida.textoRegistro || salida.respuesta, meta);
  }
  return salida;
}

/**
 * Flujo completo: recibe un mensaje del cliente, lo cobra si corresponde,
 * genera la respuesta del agente con IA y la registra. Devuelve la respuesta.
 * Pensado para un solo mensaje aislado (ej. el chat de prueba del panel). El
 * webhook de WhatsApp real NO usa esto directamente: agrupa mensajes
 * seguidos primero (ver lib/services/bufferMensajes.js).
 */
async function atenderMensaje({ agenteId, telefonoCliente, contenido, baseUrl, modoPrueba = false }) {
  const entrada = await procesarMensajeEntrante({ agenteId, telefonoCliente, contenido, modoPrueba });
  if (!entrada.ok) return { ...entrada, respuesta: null };

  // Un humano del equipo tiene tomado el control de este chat: la IA no
  // contesta hasta que alguien lo devuelva (ver /panel/conversaciones/:id/control).
  if (entrada.modo === 'HUMANO') return { ...entrada, respuesta: null, tomadaPorHumano: true };

  const salida = await generarYRegistrarRespuesta(agenteId, telefonoCliente, entrada.conversacionId, contenido, baseUrl, modoPrueba);

  return {
    ...entrada,
    // El bot de citas contesta con listas y botones: en este canal de texto (chat de prueba del panel) se muestran con sus opciones.
    respuesta: salida.modelo === 'citas' ? (salida.textoRegistro || salida.respuesta) : salida.respuesta,
    demo: salida.demo,
    modelo: salida.modelo,
    fotos: salida.fotos || [],
  };
}

module.exports = {
  MENSAJES_DE_ENSAYO,
  VENTANA_HORAS,
  buscarConversacionAbierta,
  conversacionParaCarritoWeb,
  conBloqueoDeCliente,
  procesarMensajeEntrante,
  registrarRespuestaAgente,
  obtenerHistorial,
  generarYRegistrarRespuesta,
  atenderMensaje,
};
