-- Proshop cobra en dolares. Los montos en bolivianos se conservan (historico).
ALTER TABLE "modulos_precio" ADD COLUMN "precioUsd" DECIMAL(10,2);

UPDATE "modulos_precio" SET "precioUsd" = CASE "codigo"
  WHEN 'AGENTE' THEN 42 WHEN 'POS' THEN 43 WHEN 'PANEL' THEN 35 END;

-- Planes sin precio en dolares: los montos conocidos usan la tabla aprobada; el resto, el cambio oficial (11,68).
UPDATE "planes" SET
  "mensualidadUsd" = CASE "mensualidadBs"
    WHEN 490 THEN 42 WHEN 990 THEN 85 WHEN 890 THEN 77 WHEN 1390 THEN 120
    ELSE ROUND("mensualidadBs" / 11.68) END,
  "implementacionUsd" = ROUND("implementacionBs" / 11.68),
  "primerPagoUsd" = CASE "primerPagoBs"
    WHEN 490 THEN 42 WHEN 990 THEN 85 WHEN 890 THEN 77 WHEN 1390 THEN 120
    ELSE ROUND("primerPagoBs" / 11.68) END
WHERE "mensualidadUsd" IS NULL;

-- Cuantas unidades de cada moneda vale un dolar (para mostrar precios al visitante).
CREATE TABLE "tasas_cambio" (
  "moneda" TEXT NOT NULL,
  "porUsd" DECIMAL(18,6) NOT NULL,
  "fuente" TEXT NOT NULL,
  "actualizadoAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tasas_cambio_pkey" PRIMARY KEY ("moneda")
);
