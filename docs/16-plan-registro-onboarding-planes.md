# Plan: registro, onboarding, prueba gratis y plan a medida

Estado: **fases A a F implementadas** (01/12/2026). Ver la sección 9.

## 1. Competencia revisada

| | Vendfy (Santa Cruz) | Slive.AI |
|---|---|---|
| Qué es | Caja, inventario, tienda online y WhatsApp con IA | ERP con IA para retail y operadores |
| Precio | USD 10 (sin agente de WhatsApp) / USD 20 (con agente) al mes | USD 7.95 por usuario al mes anual (11.95 mensual), mínimo 3 usuarios |
| Registro | Nombre, correo, teléfono, contraseña o Google; anuncia onboarding guiado y sin tarjeta | Google, Microsoft o correo |
| Destaca | Onboarding en menos de 5 minutos, catálogo desde foto/Excel/PDF, asistente por voz, campañas de Meta, apps | Todos los módulos incluidos, agentes de IA especializados, puntos de venta ilimitados |

No se vio el onboarding de Vendfy por dentro (pide cuenta).

**Qué tomamos:** registro corto, onboarding de pocos minutos, sin tarjeta, carga de catálogo por archivo (Excel ya; PDF y foto más adelante).

## 2. Flujo nuevo

| # | Pantalla | Contenido |
|---|---|---|
| 1 | Crear cuenta | Nombre del negocio, tu nombre, correo, contraseña |
| 2 | Tu país | Selector con bandera; moneda, código telefónico y zona horaria se proponen solos y se pueden cambiar |
| 3 | Tu negocio | Tipo (vende productos / agenda citas) y rubro |
| 4 | Qué vas a usar | Armar el plan: marcar módulos y ver el precio al instante |
| 5 | WhatsApp | Conectar, pedir ayuda o dejar para después |
| 6 | Ajustes del negocio | Dirección, horario, formas de pago, logo |
| 7 | Tu asistente | Nombre, tono, saludo, con vista previa |
| 8 | Carga guiada | Productos: categorías y productos (o Excel). Citas: servicios, equipo, horarios. Con explicación en cada paso |
| 9 | Prueba y listo | Chat de prueba y activación |
| 10 | Recorrido | Recorrido por el panel, solo de lo que tiene habilitado |

Obligatorios: 1 a 4. El resto se puede dejar para después y queda como pendiente en Inicio. El progreso se guarda en cada paso.

## 3. Prueba gratis

| Regla | Propuesta | Hoy |
|---|---|---|
| Duración | 30 días desde el registro | 14 días |
| Créditos | 500 una sola vez (unas 38 conversaciones) | 1,300 equivalentes |
| Panel comercial | Incluido | No |
| Punto de venta | No incluido | No |
| Otros límites | Solo créditos (productos y servicios con tope amplio) | 10 productos, 3 servicios |
| Se acaban los créditos | El agente deja de contestar y se avisa al dueño del negocio | En modo créditos sigue con menús, sin IA |
| Terminan los 30 días | El agente deja de atender, se bloquea el panel comercial y se pide contratar | El agente deja de atender |
| Repetición | Nunca: una por negocio, correo y número de WhatsApp | Una por empresa |

- Los datos nunca se borran: al contratar vuelve todo.
- Pantalla de bloqueo: "El panel comercial no está en tu plan" con botón para agregarlo.
- Hay que revisar que al vencer se quiten de verdad los módulos (hoy el aviso dice que el panel sigue disponible).
- Las pruebas ya iniciadas conservan sus condiciones.

## 4. Plan a medida (en vez de paquetes fijos)

La persona marca módulos y el precio se suma.

| Módulo | Precio mensual |
|---|---|
| Agente de ventas **o** Agenda bot (base) | Bs 490 |
| Punto de venta | + Bs 500 |
| Panel comercial | + Bs 400 |
| Créditos extra | Paquetes actuales |

Combinaciones: solo base Bs 490; con punto de venta Bs 990; con panel comercial Bs 890; todo Bs 1,390 (antes Bs 1,990).

- El superadministrador edita precio, créditos incluidos y límites de cada módulo.
- Créditos incluidos (propuesta por confirmar): base 3,900; punto de venta suma 2,600; panel comercial no suma. El resto se compra en paquetes.
- Suscripciones ya contratadas: conservan condiciones hasta que se decida pasarlas al precio nuevo.
- Se mantienen 2 o 3 combinaciones sugeridas ("Recomendado") para quien no quiera armarlo.
- La suscripción ya guarda su copia de módulos y límites; faltan el catálogo de módulos con precio y la pantalla.
- Contratar sigue siendo pedido + pago confirmado por Proshop.
- La landing y "Cambiar de plan" usan el mismo armador.
- Vender y agendar a la vez: **fuera de alcance**, posible adaptación futura.

## 4b. Países y monedas

Adaptable a cualquier país de la lista, empezando por Latinoamérica: Argentina, Bolivia, Brasil, Chile, Colombia, Costa Rica, Ecuador, El Salvador, Guatemala, Honduras, México, Nicaragua, Panamá, Paraguay, Perú, República Dominicana, Uruguay, Venezuela (y Estados Unidos y España).

- Un solo catálogo de países: nombre, bandera, moneda, decimales, código telefónico y zonas horarias. Agregar un país es agregar una fila.
- Banderas como imágenes propias: en Windows los emojis de bandera se ven como letras.
- Decimales según la moneda (CLP y PYG sin decimales).
- Quitar los valores fijos de Bolivia (591, hora de La Paz, solo BOB/USD/PEN) en registro, WhatsApp, agenda, reservas, reportes y landing.
- La moneda del negocio es la de sus productos y ventas. La moneda en que Proshop cobra el plan es aparte (propuesta: Bs en Bolivia, USD fuera).

## 5. Formato de números

Coma para miles y punto solo para decimales: `1,500` y `Bs 1,990.50`.

- Una sola función de formato para servidor, vistas, navegador, mensajes de WhatsApp, recibos, PDF y Excel (hoy hay cerca de 100 usos de `es-BO`).
- Revisar la entrada: que `1,500` se lea como mil quinientos en formularios, importación de Excel y lo que escribe el cliente por chat.
- Los datos guardados no cambian.

## 6. Fases

| Fase | Contenido | Depende de |
|---|---|---|
| A | Formato de números (usar `public/js/formato.js`) | — |
| B | Prueba de 30 días, 500 créditos, panel incluido, agente detenido sin créditos con aviso, bloqueo al vencer | Créditos en `ACTIVO` |
| C | Catálogo de módulos y armador de plan (administrador, panel y landing) | Créditos por módulo |
| D | Catálogo de países y registro/onboarding, pasos 1 a 4, con progreso guardado | B y C |
| E | Pasos 5 a 9 (WhatsApp, ajustes, asistente, carga guiada, prueba) | D |
| F | Recorrido según módulos y pulido visual | E |

Cada fase se prueba (permisos, separación entre empresas, retomar, celular) y se sube por separado.

## 7. Riesgos

- WhatsApp automático depende de la aprobación de Meta; mientras tanto, "pedir conexión".
- El chat de prueba hoy activa el agente: separar probar de activar.
- Cuentas existentes: no ven la guía y conservan plan y precio.
- Varias cuentas para repetir la prueba: el control por número de WhatsApp lo reduce, no lo impide.

## 8. Decisiones

Tomadas (01/12/2026): 500 créditos de prueba; sin créditos el agente deja de contestar y se avisa; precios 490 / +500 / +400; vender y agendar a la vez queda a futuro; países adaptables con bandera.

Pendientes:

1. Créditos incluidos por módulo.
2. Planes pagados sin créditos: ¿también deja de contestar o sigue con menús?
3. Moneda de cobro fuera de Bolivia y precios en esa moneda.

## 9. Como quedo

- Prueba: `planesCliente.iniciarPrueba` (30 dias, 500 creditos, `suscripciones.pruebaCreditos`). Se cobra en creditos aunque `CREDITOS_MODO` no sea ACTIVO.
- Plan a medida: `lib/services/planModulos.js`, tabla `modulos_precio`, `/admin/modulos`. Creditos por modulo: 3,900 / +2,600 / +0.
- Paises: `lib/services/paises.js` y banderas en `public/img/banderas/` (simplificadas, sin escudos).
- Guia: `/panel/guia` (`lib/services/onboarding.js`, `lib/rutasGuia.js`). Solo cuentas nuevas.
- Planes pagados sin creditos: siguen con menus sin IA (no se cambio).

Queda: precios en otra moneda fuera de Bolivia; monedas sin decimales (CLP, PYG) se muestran con dos; textos del panel en "vos" para todos los paises; carga de catalogo desde PDF o foto.
