# Planning: ventas y citas al mismo tiempo

Estado: **planning, sin implementar** (02/12/2026). Reemplaza la decisión de 01/12 ("vender y agendar a la vez queda a futuro") a pedido del dueño.

## 1. Cómo funciona hoy

Un negocio es de **productos** o de **citas**, nunca de las dos cosas. Esa decisión vive en `Empresa.modeloNegocio` y se usa en:

| Pieza | Qué decide |
|---|---|
| `lib/services/conversaciones.js` (`agenteSiEsDeCitas`) | Si el mensaje lo atiende `botCitas.js` (listas y botones, sin IA) o `agente.js` (catálogo, carrito, pedidos, con IA). |
| `server.js` (menú, rutas, roles) | Qué secciones ve el dueño: Productos/Pedidos o Servicios/Equipo/Horarios/Citas. |
| `onboarding.js`, `miNegocio.js` | Qué pasos de configuración se piden. |
| `reservaPublica.js` | Si existe la página pública de reservas. |

Los datos también son separados: **productos, variantes, carrito y pedidos** por un lado; **servicios, equipo (recursos), horarios y citas** por el otro. Hoy no hay conflicto porque nunca conviven en la misma cuenta.

## 2. Qué se quiere

Un mismo número de WhatsApp que, según lo que pida el cliente, **vende productos** o **agenda una cita**, y que el panel muestre las dos partes según los módulos del plan.

## 3. Enfoque recomendado

### 3.1 Dos capacidades en vez de un modelo
Reemplazar el valor único por dos interruptores en la empresa:

- `vendeProductos` (catálogo, carrito, pedidos, POS)
- `agendaCitas` (servicios, equipo, horarios, citas, reservas)

Un negocio puede tener uno, otro o ambos. El menú del panel, el onboarding y la página pública se arman según esos dos interruptores. `modeloNegocio` queda como dato histórico durante la migración.

### 3.2 Entrada con menú de dos opciones
Al primer mensaje (y cuando el cliente escribe "menú"), el bot ofrece botones:

> ¿Qué necesitás?
> [Ver productos] [Agendar una cita]

Después cada camino usa su bot actual (`agente.js` para ventas, `botCitas.js` para citas). Ventaja: no depende de la IA para decidir, funciona aunque la IA esté caída (regla del proyecto: determinista primero) y reutiliza lo que ya funciona. Si el cliente escribe libre ("quiero un corte mañana" o "tienen zapatillas"), una **detección por palabras clave** lo manda al camino correcto; si no es claro, se pregunta con los botones.

### 3.3 Un solo estado por conversación
Hoy cada conversación tiene un modo y un contexto. Hay que separar el estado de **cada camino** (carrito y pedido en uno, reserva en otro), para que una reserva a medio hacer no pise un carrito y viceversa. Se propone un campo de "flujo activo" (`VENTA` | `CITA` | `NINGUNO`) y que cada flujo guarde su propio contexto.

### 3.4 Memoria compartida del cliente
El nombre, teléfono y datos que el cliente ya dio (por ejemplo "soy Ana") se comparten entre los dos caminos: no le preguntamos dos veces.

## 4. Panel y permisos

- Un dueño con los dos módulos ve el menú completo: Productos, Pedidos, Servicios, Equipo, Horarios y Citas.
- Los **roles** siguen igual: un profesional solo ve su agenda; un cajero solo el mostrador. El cajero del negocio mixto ve el POS y las cuentas.
- **Inicio** muestra dos bloques: ventas de hoy y citas de hoy.
- La **guía de configuración** pregunta en el paso 2 "¿Vendés productos, agendás citas o las dos?" en vez de elegir una sola opción.

## 5. Planes

Hoy el plan no distingue entre ventas y citas. Propuesta:

- **Agente de ventas** (Bs 490): vende productos.
- **Agenda bot** (precio por definir): agenda citas.
- **Ventas + citas** (precio por definir): ambos, con un descuento frente a la suma. El armador de planes (`planModulos.js`) ya permite sumar módulos; hay que agregar "Agenda" como módulo.

Los topes de productos y servicios siguen separados. Los créditos se consumen igual, un solo saldo para los dos caminos.

## 6. Riesgos

| Riesgo | Cómo se controla |
|---|---|
| Cliente que se confunde entre venta y cita | Menú de botones al inicio y siempre disponible con "menú". |
| Dos flujos pisándose en la misma conversación | Estado por flujo (3.3) y pruebas de cruce. |
| Reserva que usa stock o carrito que usa horarios | Son recursos independientes; la reserva solo toca horarios y el carrito solo toca stock. |
| Migrar negocios existentes | Migración que deja `vendeProductos` o `agendaCitas` según el `modeloNegocio` actual; nadie pierde datos. |
| Costo de IA | El camino de citas no usa IA; el de ventas sigue como hoy. |

## 7. Fases

| Fase | Contenido | Se puede subir sola |
|---|---|---|
| A | Dos interruptores en la base y migración. Menú y roles según los interruptores. | Sí |
| B | Menú de entrada del bot y separación de estado por flujo. | Sí |
| C | Detección por palabras clave para mandar al camino correcto. | Sí |
| D | Panel: Inicio con dos bloques y guía con la pregunta de dos opciones. | Sí |
| E | Planes con el módulo Agenda y precio combinado. | Sí |
| F | Pruebas de cruce (venta y cita en la misma conversación) con casos reales y revisión en celular. | Sí |

Cada fase lleva pruebas (permisos, separación entre empresas, retomar la conversación, cruce entre flujos).

## 8. Decisiones que necesito

1. ¿Cuánto cuesta el módulo **Agenda** por sí solo? (Propuesta: Bs 490, igual que el agente de ventas.)
2. ¿Cuánto cuesta el **plan combinado** ventas + citas? (Propuesta: Bs 890 si el panel comercial va incluido, es decir, la suma menos un descuento.)
3. Cuando el cliente escribe algo que no es ni venta ni cita, ¿qué hace el bot? (Propuesta: muestra el menú de botones.)
4. ¿Un negocio mixto ve la **página pública de reservas**? (Propuesta: sí, junto con el catálogo web.)
