// public/js/formato.js
//
// Formato de numeros de toda la plataforma: coma para los miles y punto SOLO para
// los decimales ("1,500", "1,990.50"). Lo usan el servidor (require), las vistas
// (app.locals) y el navegador (window.Formato).
(function (raiz) {
  'use strict';

  /** Cantidad: 1500 -> "1,500". Sin decimales de relleno. */
  function num(n) {
    return (Number(n) + 0).toLocaleString('en-US');
  }

  /** Monto con decimales fijos: 1990.5 -> "1,990.50". */
  function dinero(n, decimales) {
    var d = decimales === undefined ? 2 : decimales;
    return (Number(n) + 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  /** Expresion para encontrar numeros dentro de un texto ("1,500.50", "12,5", "300"). */
  var PATRON = '\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?';

  /**
   * Lee un numero escrito por una persona. "1,500" es mil quinientos. Se sigue
   * aceptando la coma decimal ("12,50", "1.500,50") porque no se confunde con
   * los miles. Devuelve NaN si no es un numero.
   */
  function leerNumero(valor) {
    if (typeof valor === 'number') return valor;
    var t = String(valor === null || valor === undefined ? '' : valor).trim();
    if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ''));
    if (/^-?[1-9]\d{0,2}(\.\d{3})+,\d{1,2}$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
    if (/^-?\d+,\d+$/.test(t)) return Number(t.replace(',', '.'));
    if (/^-?(\d+(\.\d*)?|\.\d+)$/.test(t)) return Number(t);
    return NaN;
  }

  var api = { num: num, dinero: dinero, leerNumero: leerNumero, PATRON: PATRON };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.Formato = api;
}(this));
