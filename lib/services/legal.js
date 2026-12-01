'use strict';
// lib/services/legal.js
//
// Datos del titular que aparecen en las paginas legales (/terminos, /privacidad
// y /eliminacion-de-datos), las que se cargan en la app de Meta. El titular es
// Graphie, el proveedor de tecnologia (Tech Provider). Los datos que todavia no
// se cargaron NO se muestran: nunca se publica una razon social, direccion o
// correo inventados.

const PAGINAS = {
  terminos: { ruta: '/terminos', titulo: 'Términos y condiciones' },
  privacidad: { ruta: '/privacidad', titulo: 'Política de privacidad' },
  eliminacion: { ruta: '/eliminacion-de-datos', titulo: 'Eliminación de datos' },
};

// Direcciones en ingles que redirigen a la pagina en espanol.
const ALIAS = { '/terms': '/terminos', '/privacy': '/privacidad', '/data-deletion': '/eliminacion-de-datos' };

const ACTUALIZADO = '27 de noviembre de 2026';

const limpio = (v) => String(v || '').trim() || null;

/** Datos del titular desde las variables de entorno. */
function datosLegales(env = process.env) {
  return {
    sistema: 'Agentes',
    empresa: 'Graphie',
    razonSocial: limpio(env.LEGAL_RAZON_SOCIAL),
    identificacion: limpio(env.LEGAL_IDENTIFICACION),
    direccion: limpio(env.LEGAL_DIRECCION),
    pais: limpio(env.LEGAL_PAIS),
    // El correo de ejemplo de .env.example nunca se publica.
    correo: limpio(env.LEGAL_EMAIL) || (env.CONTACT_EMAIL === 'contacto@proshop.com' ? null : limpio(env.CONTACT_EMAIL)),
    sitio: (limpio(env.APP_BASE_URL) || 'https://agentes.proshop.lat').replace(/\/+$/, ''),
    actualizado: ACTUALIZADO,
  };
}

/** Variables que conviene completar antes de enviar las paginas a Meta. */
function datosFaltantes(env = process.env) {
  return ['LEGAL_RAZON_SOCIAL', 'LEGAL_IDENTIFICACION', 'LEGAL_DIRECCION', 'LEGAL_PAIS', 'LEGAL_EMAIL'].filter((k) => !limpio(env[k]));
}

module.exports = { PAGINAS, ALIAS, datosLegales, datosFaltantes };
