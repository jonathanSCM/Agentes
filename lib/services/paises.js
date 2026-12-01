'use strict';
// lib/services/paises.js
//
// UNICO catalogo de paises: de aca salen la moneda, el codigo telefonico, las zonas horarias y la bandera
// (public/img/banderas/<codigo>.svg). Agregar un pais es agregar una fila y su bandera. Puro: no toca la base.
//
// `zonas`: [id IANA, nombre]. La primera es la que se propone.

const PAISES = [
  { codigo: 'BO', nombre: 'Bolivia', moneda: 'BOB', telefono: '591', zonas: [['America/La_Paz', 'La Paz']] },
  { codigo: 'AR', nombre: 'Argentina', moneda: 'ARS', telefono: '54', zonas: [['America/Argentina/Buenos_Aires', 'Buenos Aires']] },
  { codigo: 'BR', nombre: 'Brasil', moneda: 'BRL', telefono: '55', zonas: [['America/Sao_Paulo', 'São Paulo'], ['America/Manaus', 'Manaos']] },
  { codigo: 'CL', nombre: 'Chile', moneda: 'CLP', telefono: '56', zonas: [['America/Santiago', 'Santiago']] },
  { codigo: 'CO', nombre: 'Colombia', moneda: 'COP', telefono: '57', zonas: [['America/Bogota', 'Bogotá']] },
  { codigo: 'CR', nombre: 'Costa Rica', moneda: 'CRC', telefono: '506', zonas: [['America/Costa_Rica', 'San José']] },
  { codigo: 'EC', nombre: 'Ecuador', moneda: 'USD', telefono: '593', zonas: [['America/Guayaquil', 'Guayaquil']] },
  { codigo: 'SV', nombre: 'El Salvador', moneda: 'USD', telefono: '503', zonas: [['America/El_Salvador', 'San Salvador']] },
  { codigo: 'GT', nombre: 'Guatemala', moneda: 'GTQ', telefono: '502', zonas: [['America/Guatemala', 'Ciudad de Guatemala']] },
  { codigo: 'HN', nombre: 'Honduras', moneda: 'HNL', telefono: '504', zonas: [['America/Tegucigalpa', 'Tegucigalpa']] },
  { codigo: 'MX', nombre: 'México', moneda: 'MXN', telefono: '52', zonas: [['America/Mexico_City', 'Ciudad de México'], ['America/Tijuana', 'Tijuana'], ['America/Cancun', 'Cancún']] },
  { codigo: 'NI', nombre: 'Nicaragua', moneda: 'NIO', telefono: '505', zonas: [['America/Managua', 'Managua']] },
  { codigo: 'PA', nombre: 'Panamá', moneda: 'USD', telefono: '507', zonas: [['America/Panama', 'Ciudad de Panamá']] },
  { codigo: 'PY', nombre: 'Paraguay', moneda: 'PYG', telefono: '595', zonas: [['America/Asuncion', 'Asunción']] },
  { codigo: 'PE', nombre: 'Perú', moneda: 'PEN', telefono: '51', zonas: [['America/Lima', 'Lima']] },
  { codigo: 'DO', nombre: 'República Dominicana', moneda: 'DOP', telefono: '1', zonas: [['America/Santo_Domingo', 'Santo Domingo']] },
  { codigo: 'UY', nombre: 'Uruguay', moneda: 'UYU', telefono: '598', zonas: [['America/Montevideo', 'Montevideo']] },
  { codigo: 'VE', nombre: 'Venezuela', moneda: 'VES', telefono: '58', zonas: [['America/Caracas', 'Caracas']] },
  { codigo: 'US', nombre: 'Estados Unidos', moneda: 'USD', telefono: '1', zonas: [['America/New_York', 'Nueva York'], ['America/Chicago', 'Chicago'], ['America/Los_Angeles', 'Los Ángeles']] },
  { codigo: 'ES', nombre: 'España', moneda: 'EUR', telefono: '34', zonas: [['Europe/Madrid', 'Madrid']] },
];

const MONEDAS = {
  BOB: { simbolo: 'Bs', nombre: 'Bolivianos' },
  USD: { simbolo: 'US$', nombre: 'Dólares' },
  ARS: { simbolo: 'AR$', nombre: 'Pesos argentinos' },
  BRL: { simbolo: 'R$', nombre: 'Reales' },
  CLP: { simbolo: 'CLP$', nombre: 'Pesos chilenos' },
  COP: { simbolo: 'COL$', nombre: 'Pesos colombianos' },
  CRC: { simbolo: '₡', nombre: 'Colones' },
  GTQ: { simbolo: 'Q', nombre: 'Quetzales' },
  HNL: { simbolo: 'L', nombre: 'Lempiras' },
  MXN: { simbolo: 'MX$', nombre: 'Pesos mexicanos' },
  NIO: { simbolo: 'C$', nombre: 'Córdobas' },
  PYG: { simbolo: '₲', nombre: 'Guaraníes' },
  PEN: { simbolo: 'S/', nombre: 'Soles' },
  DOP: { simbolo: 'RD$', nombre: 'Pesos dominicanos' },
  UYU: { simbolo: '$U', nombre: 'Pesos uruguayos' },
  VES: { simbolo: 'Bs.S', nombre: 'Bolívares' },
  EUR: { simbolo: '€', nombre: 'Euros' },
};

const porCodigo = (codigo) => PAISES.find((p) => p.codigo === String(codigo || '').toUpperCase()) || null;

/** Pais de una zona horaria (null si no es de ninguno). */
const paisDeZona = (zona) => PAISES.find((p) => p.zonas.some(([id]) => id === zona)) || null;

const ZONAS = PAISES.flatMap((p) => p.zonas.map(([id, ciudad]) => ({ id, nombre: `${p.nombre} (${ciudad})`, pais: p.codigo })));

const bandera = (codigo) => `/img/banderas/${String(codigo).toLowerCase()}.svg`;

module.exports = { PAISES, MONEDAS, ZONAS, porCodigo, paisDeZona, bandera };
