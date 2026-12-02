// Chat del asistente del negocio. Las respuestas con artefacto dejan una tarjeta en el chat;
// al tocarla (o al llegar la respuesta) el artefacto se abre en el panel de la derecha, que se puede cerrar.
(function () {
  var hilo = document.getElementById('asisHilo');
  var form = document.getElementById('asisForm');
  var vista = document.getElementById('asisVista');
  var panel = document.getElementById('artePanel');
  var panelTitulo = document.getElementById('artePanelTitulo');
  var panelCuerpo = document.getElementById('artePanelCuerpo');
  var panelCerrar = document.getElementById('artePanelCerrar');
  if (!hilo || !form || !vista || !panel) return;
  var campo = document.getElementById('asisPregunta');
  var boton = document.getElementById('asisEnviar');
  var abierto = null; // id del artefacto que esta en el panel
  var contador = 0;

  function burbuja(clase, texto) {
    var d = document.createElement('div');
    d.className = 'asis-burbuja ' + clase;
    d.textContent = texto;
    hilo.appendChild(d);
    hilo.scrollTop = hilo.scrollHeight;
    return d;
  }

  function marcar(id) {
    Array.prototype.forEach.call(hilo.querySelectorAll('[data-abrir]'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.abrir === id));
    });
  }

  function abrir(id) {
    var plantilla = document.getElementById('arte-' + id);
    if (!plantilla) return;
    panelCuerpo.innerHTML = '';
    panelCuerpo.appendChild(plantilla.content.cloneNode(true));
    panelTitulo.textContent = plantilla.dataset.titulo || 'Vista';
    panel.hidden = false;
    panel.setAttribute('aria-hidden', 'false');
    vista.classList.add('con-panel');
    abierto = id;
    marcar(id);
    panelCerrar.focus();
  }

  function cerrar() {
    panel.hidden = true;
    panel.setAttribute('aria-hidden', 'true');
    vista.classList.remove('con-panel');
    panelCuerpo.innerHTML = '';
    marcar(null);
    if (abierto !== null) {
      var tarjeta = hilo.querySelector('[data-abrir="' + abierto + '"]');
      abierto = null;
      if (tarjeta) tarjeta.focus();
    }
  }

  // Tarjeta nueva en el chat: el contenido queda en una plantilla para abrirlo cuando se quiera.
  function agregarArtefacto(html) {
    var id = 'n' + (++contador);
    var plantilla = document.createElement('template');
    plantilla.id = 'arte-' + id;
    plantilla.innerHTML = html;
    var h4 = plantilla.content.querySelector('h4');
    var titulo = h4 ? h4.textContent : 'Vista';
    plantilla.dataset.titulo = titulo;
    hilo.appendChild(plantilla);
    var tarjeta = document.createElement('button');
    tarjeta.type = 'button';
    tarjeta.className = 'asis-tarjeta';
    tarjeta.dataset.abrir = id;
    tarjeta.setAttribute('aria-controls', 'artePanel');
    tarjeta.innerHTML = '<span class="asis-tarjeta-titulo"></span><span class="asis-tarjeta-accion">Abrir</span>';
    tarjeta.querySelector('.asis-tarjeta-titulo').textContent = titulo;
    hilo.appendChild(tarjeta);
    hilo.scrollTop = hilo.scrollHeight;
    abrir(id);
  }

  function mostrarRespuesta(nodo, d) {
    nodo.classList.remove('es-espera');
    if (!d.ok) { nodo.textContent = d.error; return; }
    nodo.textContent = d.respuesta;
    if (d.artefactoHtml) agregarArtefacto(d.artefactoHtml);
  }

  function enviar(texto) {
    texto = String(texto || '').trim();
    if (texto.length < 2 || boton.disabled) return;
    var vacio = hilo.querySelector('.asis-vacio');
    if (vacio) vacio.remove();
    boton.disabled = true;
    campo.value = '';
    burbuja('es-dueno', texto);
    var espera = burbuja('es-asistente es-espera', 'Revisando tus cifras…');
    fetch('/panel/asistente/preguntar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pregunta: texto }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) { mostrarRespuesta(espera, d); })
      .catch(function () { mostrarRespuesta(espera, { ok: false, error: 'No hay conexión. Probá de nuevo.' }); })
      .then(function () { boton.disabled = false; campo.focus(); hilo.scrollTop = hilo.scrollHeight; });
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); enviar(campo.value); });
  Array.prototype.forEach.call(document.querySelectorAll('[data-frase]'), function (b) {
    b.addEventListener('click', function () { enviar(b.dataset.frase); });
  });

  // Tarjetas del historial y de las respuestas nuevas.
  hilo.addEventListener('click', function (e) {
    var tarjeta = e.target.closest && e.target.closest('[data-abrir]');
    if (tarjeta) abrir(tarjeta.dataset.abrir);
  });
  panelCerrar.addEventListener('click', cerrar);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !panel.hidden) cerrar();
  });

  hilo.scrollTop = hilo.scrollHeight;
}());
