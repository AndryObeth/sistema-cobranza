-- CreateTable
CREATE TABLE "recibos_deposito" (
    "id_recibo" SERIAL NOT NULL,
    "recibido_de" TEXT NOT NULL,
    "importe" DECIMAL(10,2) NOT NULL,
    "concepto" TEXT NOT NULL,
    "fecha" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelado" BOOLEAN NOT NULL DEFAULT false,
    "motivo_cancelacion" TEXT,
    "fecha_cancelacion" TIMESTAMP(3),
    "fecha_creacion" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "id_usuario_registro" INTEGER NOT NULL,

    CONSTRAINT "recibos_deposito_pkey" PRIMARY KEY ("id_recibo")
);

-- CreateIndex
CREATE INDEX "recibos_deposito_fecha_idx" ON "recibos_deposito"("fecha");

-- AddForeignKey
ALTER TABLE "recibos_deposito" ADD CONSTRAINT "recibos_deposito_id_usuario_registro_fkey" FOREIGN KEY ("id_usuario_registro") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

