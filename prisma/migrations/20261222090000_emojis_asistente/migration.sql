-- El negocio decide si su asistente puede usar emojis.
ALTER TABLE "agente_config" ADD COLUMN "permitirEmojis" BOOLEAN NOT NULL DEFAULT true;
