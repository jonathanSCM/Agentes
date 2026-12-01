-- Prueba gratis con creditos, plan a medida por modulos y guia de configuracion.

-- La prueba nueva se cobra en creditos (las pruebas ya iniciadas quedan como estaban).
ALTER TABLE "suscripciones" ADD COLUMN "pruebaCreditos" BOOLEAN NOT NULL DEFAULT false;

-- Guia de configuracion: NULL = esa empresa no la usa (todas las existentes).
ALTER TABLE "empresas" ADD COLUMN "onboarding" JSONB;

-- Numeros de WhatsApp que ya usaron una prueba gratis.
CREATE TABLE "pruebas_numeros" (
  "telefono" TEXT NOT NULL,
  "empresaId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pruebas_numeros_pkey" PRIMARY KEY ("telefono")
);

-- Precio y creditos de cada modulo del plan a medida.
CREATE TABLE "modulos_precio" (
  "codigo" TEXT NOT NULL,
  "precioBs" DECIMAL(10,2) NOT NULL,
  "creditosMes" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "modulos_precio_pkey" PRIMARY KEY ("codigo")
);
INSERT INTO "modulos_precio" ("codigo", "precioBs", "creditosMes") VALUES
  ('AGENTE', 490, 3900), ('POS', 500, 2600), ('PANEL', 400, 0);

-- El plan completo pasa de Bs 1.990 a Bs 1.390 (490 + 500 + 400) y a 500 conversaciones (6.500 creditos).
-- Solo si sigue con el precio anterior: si ya se cambio a mano, no se toca. Las suscripciones tienen su copia.
UPDATE "planes" SET "mensualidadBs" = 1390, "primerPagoBs" = 1390 + "implementacionBs", "convIncluidas" = 500
  WHERE "codigo" = 'AGENTE_POS_PANEL' AND "mensualidadBs" = 1990;
