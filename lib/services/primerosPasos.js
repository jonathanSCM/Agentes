// "Primeros pasos" de la pantalla de Inicio: lo minimo que un negocio nuevo
// tiene que hacer para que el agente empiece a vender. Funcion pura: recibe
// lo que ya esta hecho y devuelve la lista para mostrar.

/**
 * @param {{ productos:number, whatsappConectado:boolean, agenteActivo:boolean }} estado
 * @returns {{ pasos:Array<{clave:string,titulo:string,detalle:string,href:string,boton:string,hecho:boolean}>, hechos:number, total:number, completo:boolean, siguiente:object|null }}
 */
function pasosIniciales({ productos, whatsappConectado, agenteActivo, modelo = 'PRODUCTOS', servicios = 0, recursos = 0, horarios = 0, datosListos, asistenteListo }) {
  const conectar = {
    clave: 'whatsapp',
    titulo: 'Conectar WhatsApp',
    detalle: 'Así tus clientes te escriben al número de siempre y el agente les responde.',
    href: '/panel/whatsapp',
    boton: 'Conectar WhatsApp',
    hecho: Boolean(whatsappConectado),
  };
  const activar = {
    clave: 'agente',
    titulo: 'Probar y activar asistente',
    detalle: 'Mientras esté en borrador no contesta a nadie. Cuando todo esté listo, actívalo.',
    href: '/panel/configuracion',
    boton: 'Activar agente',
    hecho: Boolean(agenteActivo),
  };
  const pasos = modelo === 'CITAS' ? [
    { clave: 'servicios', titulo: 'Cargar servicios', detalle: 'Los servicios con su duración y precio: es lo que tus clientes van a poder reservar. Si quieres, empieza con los datos de ejemplo de tu rubro.', href: '/panel/atencion/servicios', boton: 'Cargar servicios', hecho: servicios > 0 },
    { clave: 'equipo', titulo: 'Armar tu equipo', detalle: 'Quién (o qué sala o mesa) atiende. Con uno alcanza para empezar.', href: '/panel/atencion/equipo', boton: 'Armar equipo', hecho: recursos > 0 },
    { clave: 'horarios', titulo: 'Definir horarios', detalle: 'Los días y horas en que atiendes. El agente solo ofrece horarios libres de verdad.', href: '/panel/atencion/horarios', boton: 'Definir horarios', hecho: horarios > 0 },
    conectar,
    activar,
  ] : [
    {
      clave: 'producto',
      titulo: 'Cargar productos',
      detalle: 'Es lo que tu agente va a ofrecer. Solo necesitas nombre, precio y una foto.',
      href: '/panel/productos/nuevo',
      boton: 'Agregar producto',
      hecho: productos > 0,
    },
    {
      clave: 'whatsapp',
      titulo: 'Conectar WhatsApp',
      detalle: 'Así tus clientes te escriben al número de siempre y el agente les responde.',
      href: '/panel/whatsapp',
      boton: 'Conectar WhatsApp',
      hecho: Boolean(whatsappConectado),
    },
    {
      clave: 'agente',
      titulo: 'Probar y activar asistente',
      detalle: 'Mientras esté en borrador no contesta a nadie. Cuando todo esté listo, actívalo.',
      href: '/panel/configuracion',
      boton: 'Activar agente',
      hecho: Boolean(agenteActivo),
    },
  ];
  // Lo que se pregunto en la guia: aparece primero, marcado como listo o pendiente.
  if (datosListos !== undefined) {
    pasos.unshift(
      { clave: 'datos', titulo: 'Datos del negocio', detalle: 'Dirección, horarios y formas de pago que tu asistente comparte.', href: '/panel/configuracion', boton: 'Completar datos', hecho: Boolean(datosListos) },
      { clave: 'asistente', titulo: 'Personalizar asistente', detalle: 'Su nombre, cómo habla y cómo saluda.', href: '/panel/configuracion', boton: 'Personalizar', hecho: Boolean(asistenteListo) },
    );
    const i = pasos.findIndex((p) => p.clave === 'whatsapp');
    const j = pasos.findIndex((p) => p.clave === 'producto');
    if (j !== -1 && i > j) pasos.splice(j, 0, ...pasos.splice(i, 1));
  }
  const hechos = pasos.filter((p) => p.hecho).length;
  return {
    pasos,
    hechos,
    total: pasos.length,
    completo: hechos === pasos.length,
    siguiente: pasos.find((p) => !p.hecho) || null,
  };
}

/** Para las cuentas que usaron la guia: que quedo hecho. Las anteriores no suman tareas. */
function tareasDeGuia(empresa) {
  const o = empresa && empresa.onboarding;
  if (!o || !Array.isArray(o.hechos)) return {};
  return { datosListos: o.hechos.includes('ajustes'), asistenteListo: o.hechos.includes('asistente') };
}

module.exports = { pasosIniciales, tareasDeGuia };
