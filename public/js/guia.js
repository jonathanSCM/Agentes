// Guia de configuracion: mejoras de pantalla. Sin JavaScript los formularios funcionan igual.
(function () {
  var form = document.getElementById('guiaForm');
  if (!form) return;
  var todos = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var id = function (x) { return document.getElementById(x); };
  var marcado = function (nombre) { var i = form.querySelector('input[name="' + nombre + '"]:checked'); return i ? i.value : ''; };
  var alCambiar = function (nombre, fn) { todos('input[name="' + nombre + '"]').forEach(function (r) { r.addEventListener('change', fn); }); fn(); };

  // Enter en un campo = "Continuar" (y no "Lo hago despues").
  form.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.target.id === 'guiaMensaje') return;
    var principal = form.querySelector('button[value="continuar"]');
    if (principal) { e.preventDefault(); principal.click(); }
  });

  // Pais: propone la moneda y muestra la zona horaria si hay mas de una.
  var pais = id('pais');
  function zonas() { todos('[data-zona]').forEach(function (d) { d.hidden = !pais || d.dataset.zona !== pais.value; }); }
  if (pais) pais.addEventListener('change', function () {
    var op = pais.options[pais.selectedIndex];
    id('moneda').value = op.dataset.moneda;
    id('paisBandera').src = op.dataset.bandera;
    zonas();
  });
  zonas();

  // Negocio: muestra los rubros del tipo elegido.
  alCambiar('modeloNegocio', function () { var m = marcado('modeloNegocio'); todos('[data-modelo]').forEach(function (f) { f.hidden = f.dataset.modelo !== m; }); });

  // Oferta: rellena los nombres de ejemplo en los campos vacios (el precio lo escribe el dueño).
  var ejemplos = id('btnEjemplos');
  if (ejemplos) ejemplos.addEventListener('click', function () {
    todos('[data-ejemplo]').forEach(function (i) { if (!i.value && i.dataset.ejemplo) i.value = i.dataset.ejemplo; });
  });

  // Datos: direccion y mapa solo con local; horario general o por dia; QR solo si se marco.
  alCambiar('local', function () { var no = marcado('local') === 'no'; todos('[data-local]').forEach(function (d) { d.hidden = no; }); });
  var dias = id('diasAtencion');
  if (dias) {
    var horas = function () {
      var porDia = dias.value === 'personalizado';
      todos('[data-horas]').forEach(function (d) { d.hidden = (d.dataset.horas === 'personalizado') !== porDia; });
    };
    dias.addEventListener('change', horas);
    horas();
  }
  var qr = id('aceptaQr');
  if (qr) {
    var verQr = function () { todos('[data-qr]').forEach(function (d) { d.hidden = !qr.checked; }); };
    qr.addEventListener('change', verQr);
    verQr();
  }
  todos('.guia-subir input[type="file"]').forEach(function (campo) {
    campo.addEventListener('change', function () {
      var archivo = campo.files && campo.files[0];
      if (!archivo) return;
      var caja = campo.parentNode;
      caja.querySelector('[data-nombre]').textContent = archivo.name;
      var previa = caja.querySelector('[data-previa]');
      if (previa) { previa.src = URL.createObjectURL(archivo); previa.hidden = false; }
    });
  });

  // Mapa: se carga recien cuando se pide (Leaflet + OpenStreetMap, igual que en Configuracion).
  var botonMapa = id('btnMapa');
  if (botonMapa) {
    var mapa = null;
    var marcador = null;
    var fijar = function (lat, lng) {
      lat = Number(lat.toFixed(6)); lng = Number(lng.toFixed(6));
      if (marcador) marcador.setLatLng([lat, lng]);
      else {
        marcador = window.L.marker([lat, lng], { draggable: true }).addTo(mapa);
        marcador.on('dragend', function () { var p = marcador.getLatLng(); fijar(p.lat, p.lng); });
      }
      id('tiendaLat').value = lat; id('tiendaLng').value = lng;
      id('ubicacionTexto').textContent = 'Ubicación seleccionada.';
    };
    var armar = function () {
      var lat = parseFloat(id('tiendaLat').value);
      var lng = parseFloat(id('tiendaLng').value);
      var hay = !isNaN(lat) && !isNaN(lng);
      mapa = window.L.map('mapaTienda').setView(hay ? [lat, lng] : [-16.5, -64.5], hay ? 15 : 5);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(mapa);
      if (hay) fijar(lat, lng);
      mapa.on('click', function (e) { fijar(e.latlng.lat, e.latlng.lng); });
    };
    botonMapa.addEventListener('click', function () {
      id('mapaCaja').hidden = false;
      botonMapa.hidden = true;
      if (window.L) { armar(); return; }
      var css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      css.integrity = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='; css.crossOrigin = '';
      document.head.appendChild(css);
      var js = document.createElement('script');
      js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
      js.integrity = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='; js.crossOrigin = '';
      js.onload = armar;
      js.onerror = function () { id('ubicacionTexto').textContent = 'No se pudo cargar el mapa. Puedes continuar solo con la dirección.'; id('mapaCaja').hidden = true; botonMapa.hidden = false; };
      document.head.appendChild(js);
    });
    id('btnMiUbicacion').addEventListener('click', function () {
      var texto = id('ubicacionTexto');
      if (!navigator.geolocation) { texto.textContent = 'Tu navegador no permite compartir la ubicación.'; return; }
      texto.textContent = 'Buscando tu ubicación…';
      navigator.geolocation.getCurrentPosition(
        function (pos) { if (!mapa) return; fijar(pos.coords.latitude, pos.coords.longitude); mapa.setView([pos.coords.latitude, pos.coords.longitude], 16); },
        function () { texto.textContent = 'No pudimos obtener tu ubicación. Toca el punto en el mapa.'; }
      );
    });
  }

  // Asistente: la vista previa cambia mientras se edita (sin consumir creditos).
  var previa = id('previa');
  if (previa) {
    var pintar = function () {
      var nombre = id('nombre').value.trim() || 'tu asistente';
      var saludo = id('mensajeBienvenida').value.trim();
      var trato = marcado('registro');
      var tono = marcado('tono');
      var emojis = form.querySelector('input[name="emojis"]').checked;
      var pregunta = trato === 'usted' ? '¿En qué puedo ayudarle?' : (trato === 'vos' ? '¿En qué te puedo ayudar?' : '¿En qué puedo ayudarte?');
      var entrada = tono === 'divertido y casual' ? '¡Holaa! ' : (tono === 'cercano y amable' ? '¡Hola! ' : 'Hola, ');
      var cara = !emojis ? '' : (tono === 'cordial y profesional' ? '✅ ' : (tono === 'cercano y amable' ? '😊 ' : '👋 '));
      var texto = saludo || (entrada + cara + (tono === 'cordial y profesional' ? 'soy ' : 'Soy ') + nombre + ', de ' + previa.dataset.negocio + '. ' + pregunta);
      previa.textContent = emojis ? texto : texto.replace(/\p{Extended_Pictographic}️?/gu, '').trim();
    };
    form.addEventListener('input', pintar);
    form.addEventListener('change', pintar);
    pintar();
  }

  // Ultimo paso: chat de prueba (no activa el asistente).
  var chat = id('guiaChat');
  if (chat) {
    var campo = id('guiaMensaje');
    var boton = id('guiaEnviar');
    var burbuja = function (clase, texto) { var d = document.createElement('div'); d.className = 'guia-burbuja ' + clase; d.textContent = texto; chat.appendChild(d); chat.scrollTop = chat.scrollHeight; return d; };
    var enviar = function (texto) {
      if (!texto || boton.disabled) return;
      boton.disabled = true; campo.value = '';
      burbuja('cliente', texto);
      var espera = burbuja('asistente', 'Escribiendo…');
      fetch('/panel/agente/mensaje', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telefono: 'demo', mensaje: texto }) })
        .then(function (r) { return r.json(); })
        .then(function (d) { espera.textContent = d.ok ? (d.respuesta || 'Sin respuesta.') : d.error; })
        .catch(function () { espera.textContent = 'No hay conexión. Inténtalo de nuevo.'; })
        .then(function () { boton.disabled = false; chat.scrollTop = chat.scrollHeight; });
    };
    todos('.guia-sugerida').forEach(function (b) { b.addEventListener('click', function () { enviar(b.textContent); }); });
    boton.addEventListener('click', function () { enviar(campo.value.trim()); });
    campo.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); enviar(campo.value.trim()); } });
  }
}());
