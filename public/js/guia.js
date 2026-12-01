// Guia de configuracion: mejoras de pantalla. Sin JavaScript los formularios funcionan igual.
(function () {
  var form = document.getElementById('guiaForm');
  if (!form) return;
  var todos = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var marcado = function (nombre) { var i = form.querySelector('input[name="' + nombre + '"]:checked'); return i ? i.value : ''; };

  // Enter en un campo = "Continuar" (y no "Lo hago despues").
  form.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.target.id === 'guiaMensaje') return;
    var principal = form.querySelector('button[value="continuar"]');
    if (principal) { e.preventDefault(); principal.click(); }
  });

  // Pais: propone la moneda y muestra la zona horaria si hay mas de una.
  function zonas() { var p = marcado('pais'); todos('[data-zona]').forEach(function (d) { d.hidden = d.dataset.zona !== p; }); }
  todos('input[name="pais"]').forEach(function (r) {
    r.addEventListener('change', function () { document.getElementById('moneda').value = r.dataset.moneda; zonas(); });
  });
  zonas();

  // Negocio: muestra los rubros del tipo elegido.
  function rubros() { var m = marcado('modeloNegocio'); todos('[data-modelo]').forEach(function (f) { f.hidden = f.dataset.modelo !== m; }); }
  todos('input[name="modeloNegocio"]').forEach(function (r) { r.addEventListener('change', rubros); });
  rubros();

  // Asistente: vista previa del saludo.
  var previa = document.getElementById('previa');
  if (previa) {
    var pintar = function () {
      var nombre = document.getElementById('nombre').value.trim() || 'tu asistente';
      var saludo = document.getElementById('mensajeBienvenida').value.trim();
      var trato = marcado('registro');
      var pregunta = trato === 'usted' ? '¿En qué puedo ayudarle?' : (trato === 'vos' ? '¿En qué te puedo ayudar?' : '¿En qué puedo ayudarte?');
      var entrada = marcado('tono') === 'divertido y casual' ? '¡Holaa! 👋 ' : (marcado('tono') === 'cercano y amable' ? '¡Hola! 😊 ' : 'Hola. ');
      previa.textContent = saludo || (entrada + 'Soy ' + nombre + ', de ' + previa.dataset.negocio + '. ' + pregunta);
    };
    form.addEventListener('input', pintar);
    form.addEventListener('change', pintar);
    pintar();
  }

  // Probar: chat de prueba (no activa el asistente).
  var chat = document.getElementById('guiaChat');
  if (chat) {
    var campo = document.getElementById('guiaMensaje');
    var boton = document.getElementById('guiaEnviar');
    var burbuja = function (clase, texto) { var d = document.createElement('div'); d.className = 'guia-burbuja ' + clase; d.textContent = texto; chat.appendChild(d); chat.scrollTop = chat.scrollHeight; return d; };
    var enviar = function (texto) {
      if (!texto || boton.disabled) return;
      boton.disabled = true; campo.value = '';
      burbuja('cliente', texto);
      var espera = burbuja('asistente', 'Escribiendo…');
      fetch('/panel/agente/mensaje', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefono: 'demo', mensaje: texto }) })
        .then(function (r) { return r.json(); })
        .then(function (d) { espera.textContent = d.ok ? (d.respuesta || 'Sin respuesta.') : d.error; })
        .catch(function () { espera.textContent = 'No hay conexión. Probá de nuevo.'; })
        .then(function () { boton.disabled = false; chat.scrollTop = chat.scrollHeight; });
    };
    boton.addEventListener('click', function () { enviar(campo.value.trim()); });
    campo.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); enviar(campo.value.trim()); } });
    todos('[data-frase]').forEach(function (b) { b.addEventListener('click', function () { enviar(b.dataset.frase); }); });
  }
}());
