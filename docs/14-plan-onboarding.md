# Plan: configuración guiada para negocios nuevos (onboarding)

Estado: **propuesta, sin implementar** (26/11/2026).

## 1. Objetivo

Que una persona recién registrada deje su asistente probado y casi listo en unos 5 minutos, sin tener que descubrir el panel.

Reglas para que no canse:

- Una sola decisión o tema por pantalla, con pocos campos.
- Todo lo posible viene precargado según el rubro: la persona corrige, no escribe desde cero.
- Solo es obligatorio lo imprescindible (tipo de negocio, rubro y nombre del asistente). El resto tiene "Lo hago después".
- Cada paso se guarda al avanzar. Si cierra la ventana, retoma donde quedó.
- Barra de progreso y botón "Atrás" siempre visibles.

## 2. Qué existe hoy

| Pieza | Situación |
|---|---|
| Registro | Pide negocio, nombre, correo y contraseña; entra directo a `/panel`. Crea la empresa, el agente y la prueba gratis. |
| "Primeros pasos" en Inicio | Lista de 3 (productos) o 5 (citas) tareas con enlaces a las pantallas normales (`primerosPasos.js`). Se queda como recordatorio de lo pendiente. |
| Recorrido guiado | `partials/tour.ejs` (Driver.js). Explica pantallas, no configura. Ya no arranca solo. |
| Datos de ejemplo de citas | `rubros.js`: clínica, salón, restaurante, inmobiliaria, otro. |
| Plantillas de categorías | Solo ropa y calzado. |
| Chat de prueba | `/panel/agente`. **Al enviar un mensaje pone el agente en ACTIVO.** |

## 3. Flujo

Al terminar el registro (o al ingresar el dueño con la guía sin terminar) se abre `/panel/guia`, a pantalla completa, sin menú lateral.

### Pasos comunes

| # | Pantalla | Qué hace la persona | Guarda en |
|---|---|---|---|
| 0 | Bienvenida | Ve qué se va a configurar y cuánto tarda | — |
| 1 | ¿Qué hace tu negocio? | Dos tarjetas grandes: **Vendo productos** / **Agendo citas** | `Empresa.modeloNegocio` |
| 2 | Tu rubro | Tarjetas con ícono | `Empresa.rubro`, vocabulario |
| 3 | Tu negocio | Moneda, dirección, horario de atención, logo (opcional) | `Empresa`, `AgenteConfig` |
| 4 | Tu asistente | Nombre, tono (Cercano / Profesional / Divertido), vos o tú, saludo. Vista previa del chat que cambia en vivo | `Agente`, `AgenteConfig` |

### Rama "Vendo productos"

| # | Pantalla | Qué hace | Guarda en |
|---|---|---|---|
| 5 | Categorías | Chips sugeridas según el rubro: marcar, quitar, agregar | `Categoria` |
| 6 | Productos | Tres caminos: cargar hasta 3 rápidos (nombre, precio, categoría, foto), importar Excel, o después | `Producto` |
| 7 | Formas de pago | Efectivo, tarjeta, QR (subir imagen) | `AgenteConfig` |

### Rama "Agendo citas"

| # | Pantalla | Qué hace | Guarda en |
|---|---|---|---|
| 5 | Servicios | Lista sugerida editable (nombre, minutos, precio) | `Servicio` |
| 6 | Equipo | Quién atiende. Atajo "Solo yo" | `Recurso` |
| 7 | Horarios | Días y horas, con "copiar a todos los días" | `HorarioAtencion` |

### Cierre

| # | Pantalla | Qué hace |
|---|---|---|
| 8 | Probalo | Chat simulado con sus propios datos y frases sugeridas |
| 9 | WhatsApp | Conectar ahora, pedir que Proshop lo conecte, o después |
| 10 | Listo | Resumen de lo hecho y lo pendiente. Botón **Activar mi asistente** (solo si hay WhatsApp y datos mínimos) y oferta del recorrido por el panel |

## 4. Diseño

```
┌──────────────────────────────────────────────────────────────┐
│ Proshop     ███████░░░░░  Paso 4 de 10        Salir y seguir │
├────────────────────────────────┬─────────────────────────────┤
│ ¿Cómo se llama tu asistente?   │   ┌─── vista previa ──────┐ │
│ [ Sofi                       ] │   │ Hola 👋               │ │
│                                │   │ ¡Hola! Soy Sofi, de   │ │
│ Cómo habla                     │   │ Barbería Central.     │ │
│ (Cercano) (Profesional) (...)  │   │ [Agendar] [Ubicación] │ │
│                                │   └───────────────────────┘ │
│ ‹ Atrás    Lo hago después   [ Continuar ]                   │
└──────────────────────────────────────────────────────────────┘
```

- Mismos colores y tipografías de `tokens.css`, tema claro y oscuro, sin degradados.
- La **vista previa del chat** es el elemento protagonista: se va llenando con lo que la persona carga.
- Transición corta entre pasos; se respeta "reducir movimiento".
- En celular, la vista previa queda plegada bajo un botón "Ver cómo se ve".
- Una sola celebración, en la pantalla final.

## 5. Parte técnica

- **Base de datos** (una migración): `empresas.onboarding` (JSON: paso actual y pasos omitidos) y `empresas.onboardingCompletadoAt`. La migración marca como completadas **todas las empresas existentes**, para no interrumpir a nadie.
- **Servicio** `lib/services/onboarding.js`: define los pasos por modelo, calcula el siguiente y valida cada formulario, reutilizando `miNegocio.js`, `atencion.js` y la lógica actual de categorías y productos.
- **Rutas** `GET/POST /panel/guia/:paso`, solo rol `OWNER`. Funcionan como formularios normales; el JavaScript solo mejora la vista previa y las transiciones.
- **Contenido por rubro**: agregar rubros de productos (ropa, comida, tecnología, belleza, hogar/ferretería, otro) con sus categorías. Hay que ampliar la validación de rubro de `miNegocio.js`.
- **Sin datos inventados**: los ejemplos se muestran precargados en el formulario y solo se guarda lo que la persona confirma (hoy `cargarEjemplo` crea profesionales ficticios como "Dra. Ana Rojas").
- **Chat de prueba**: separar la prueba de la activación, para que probar no ponga el agente en ACTIVO.
- **Límites del plan**: respetar tope de productos y servicios, y ofrecer solo lo que el plan incluye.
- **Sin IA obligatoria**: la guía funciona igual si la IA está caída.
- Cambiar el modelo (productos/citas) dentro de la guía no borra datos.

## 6. Fases

| Fase | Contenido | Resultado |
|---|---|---|
| 1 | Migración, estructura, progreso, pasos 0–4 y cierre | Guía recorrible de punta a punta |
| 2 | Rama productos (categorías, productos, pagos) y rubros nuevos | Una tienda queda configurada |
| 3 | Rama citas (servicios, equipo, horarios) | Un negocio de citas queda configurado |
| 4 | Chat de prueba, WhatsApp, activación y pulido visual | Experiencia completa |

Cada fase lleva tests (rutas, permisos, aislamiento entre empresas, retomar el progreso) y revisión en claro, oscuro y celular.

## 7. Más adelante (fuera de esta versión)

- "Contame tu negocio" y que la IA proponga categorías, servicios y saludo (consume créditos).
- Cargar productos a partir de fotos o de la lista de precios.
- Medir en qué paso abandona la gente.

## 8. Decisiones pendientes

1. ¿Obligatoria o se puede cerrar? Propuesta: se puede salir; queda un aviso "Terminar configuración" en Inicio.
2. ¿Las cuentas actuales la ven? Propuesta: no; se agrega "Volver a ver la guía" en Configuración.
3. ¿WhatsApp dentro de la guía? Propuesta: sí, pero siempre se puede dejar para después.
