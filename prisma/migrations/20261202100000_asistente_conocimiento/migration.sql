-- Base de conocimiento del asistente del negocio (la administra el superadmin).
-- Cada entrada tiene palabras clave (responden sin IA), una respuesta escrita y, opcionalmente, un artefacto visual.

CREATE TABLE "asistente_conocimiento" (
  "id" SERIAL NOT NULL,
  "titulo" TEXT NOT NULL,
  "palabras" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "respuesta" TEXT NOT NULL,
  "artefacto" TEXT,
  "activo" BOOLEAN NOT NULL DEFAULT true,
  "orden" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "asistente_conocimiento_pkey" PRIMARY KEY ("id")
);

INSERT INTO "asistente_conocimiento" ("titulo", "palabras", "respuesta", "artefacto", "orden") VALUES
  ('Ventas por día', ARRAY['ventas por dia', 'grafico de ventas', 'tendencia', 'evolucion de ventas'],
   'Así se reparten tus ventas día por día en los últimos 7 días.', 'tendencia', 1),
  ('Lo que más se vende', ARRAY['mas vendido', 'que se vende mas', 'top productos', 'ranking de productos'],
   'Estos son los productos que más se vendieron esta semana.', 'ranking', 2),
  ('Stock bajo', ARRAY['stock bajo', 'que reponer', 'sin stock', 'se me acaba'],
   'Estos productos tienen 5 unidades o menos. Conviene reponerlos antes de que se agoten.', 'stock', 3),
  ('Pedidos por cobrar', ARRAY['por cobrar', 'me deben', 'deuda de clientes'],
   'Estos son los pedidos que todavía no están pagados.', 'cobros', 4),
  ('Subir o bajar precios', ARRAY['subir precios', 'aumentar precios', 'bajar precios', 'rebajar precios'],
   'Te muestro cómo quedarían tus precios con el porcentaje que indiques. Es solo una simulación: no cambia nada.', 'simulacion_precios', 5),
  ('Cómo cargar productos', ARRAY['cargar producto', 'agregar producto', 'nuevo producto'],
   'Entrá a Productos y tocá "Agregar producto". Pedí nombre, precio y stock; las fotos y las tallas o colores se agregan después.', NULL, 6),
  ('Qué es un crédito', ARRAY['que es un credito', 'creditos', 'que son los creditos'],
   'Un crédito es lo que gasta tu agente al atender. Una conversación nueva cuesta 5 créditos, cada respuesta con IA 1 y cada plantilla 2.', NULL, 7);
