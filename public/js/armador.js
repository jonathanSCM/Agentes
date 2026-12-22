// Armador de plan: al marcar modulos muestra el precio y los creditos de esa combinacion (calculados en el servidor).
(function () {
  var ORDEN = ['AGENTE', 'POS', 'PANEL'];
  document.querySelectorAll('[data-armador]').forEach(function (caja) {
    if (caja.dataset.listo) return;
    caja.dataset.listo = '1';
    var combos = JSON.parse(caja.dataset.combos);
    function pintar() {
      // Sin total visible (p. ej. paso de interes sin precios) no hay nada que pintar.
      if (!caja.querySelector('[data-total]')) return;
      var marcados = Array.prototype.map.call(caja.querySelectorAll('input[name="modulos"]:checked'), function (i) { return i.value; });
      var clave = ORDEN.filter(function (m) { return m === 'AGENTE' || marcados.indexOf(m) !== -1; }).join('_');
      var combo = combos.filter(function (c) { return c.clave === clave; })[0];
      if (!combo) return;
      caja.querySelector('[data-total]').textContent = combo.precioBs.toLocaleString('en-US');
      var cantidad = caja.dataset.creditos === '1' ? combo.creditosMes : Math.round(combo.creditosMes / 13);
      caja.querySelector('[data-incluye]').textContent = 'Incluye ' + cantidad.toLocaleString('en-US') + (caja.dataset.creditos === '1' ? ' créditos' : ' conversaciones') + ' por mes';
    }
    caja.addEventListener('change', pintar);
    pintar();
  });
}());
