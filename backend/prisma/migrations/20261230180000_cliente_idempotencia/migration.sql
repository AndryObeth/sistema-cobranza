-- Alta de cliente sin señal (cola offline): evita duplicados al reintentar
ALTER TABLE "clientes" ADD COLUMN "idempotency_key" TEXT;

CREATE UNIQUE INDEX "clientes_idempotency_key_key" ON "clientes"("idempotency_key");
