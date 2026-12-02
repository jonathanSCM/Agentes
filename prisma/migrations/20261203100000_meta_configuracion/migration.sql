-- Configuración de Meta de la PLATAFORMA (una sola fila): app de Meta para la conexión por coexistence y verify token del webhook.
-- El secreto de la app se guarda cifrado (APP_ENCRYPTION_KEY). Si una fila no existe, se usan las variables de entorno.

CREATE TABLE "meta_configuracion" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "appId" TEXT,
  "appSecretCifrado" TEXT,
  "configId" TEXT,
  "verifyToken" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "meta_configuracion_pkey" PRIMARY KEY ("id")
);
