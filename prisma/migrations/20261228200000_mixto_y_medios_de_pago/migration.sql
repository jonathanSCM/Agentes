-- Negocios que venden y agendan a la vez, y medios de pago propios del pais.
ALTER TYPE "ModeloNegocio" ADD VALUE IF NOT EXISTS 'MIXTO';
ALTER TABLE "agente_config" ADD COLUMN IF NOT EXISTS "mediosPago" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
