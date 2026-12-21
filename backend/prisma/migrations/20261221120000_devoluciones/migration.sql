-- CreateEnum
CREATE TYPE "EstadoDevolucion" AS ENUM ('pendiente', 'recibida', 'no_procede');

-- CreateTable
CREATE TABLE "devoluciones" (
    "id_devolucion" SERIAL NOT NULL,
    "id_cuenta" INTEGER NOT NULL,
    "id_cliente" INTEGER NOT NULL,
    "numero_cuenta" TEXT NOT NULL,
    "nombre_cliente" TEXT NOT NULL,
    "direccion" TEXT,
    "producto" TEXT NOT NULL,
    "ruta" TEXT,
    "saldo_al_reportar" DECIMAL(10,2) NOT NULL,
    "motivo" TEXT NOT NULL,
    "comentario" TEXT,
    "id_reporta" INTEGER NOT NULL,
    "id_jefe_grupo" INTEGER,
    "id_promotor" INTEGER,
    "fecha_ingreso" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "estado" "EstadoDevolucion" NOT NULL DEFAULT 'pendiente',
    "fecha_salida" TIMESTAMP(3),
    "estado_mercancia" TEXT,
    "notas_cierre" TEXT,
    "id_cerro" INTEGER,
    "estado_cuenta_anterior" "EstadoCuenta" NOT NULL,
    "estatus_venta_anterior" "EstatusVenta" NOT NULL,
    "idempotency_key" TEXT,

    CONSTRAINT "devoluciones_pkey" PRIMARY KEY ("id_devolucion")
);

-- CreateIndex
CREATE UNIQUE INDEX "devoluciones_idempotency_key_key" ON "devoluciones"("idempotency_key");

-- CreateIndex
CREATE INDEX "devoluciones_estado_idx" ON "devoluciones"("estado");

-- CreateIndex
CREATE INDEX "devoluciones_id_cuenta_idx" ON "devoluciones"("id_cuenta");

-- AddForeignKey
ALTER TABLE "devoluciones" ADD CONSTRAINT "devoluciones_id_cuenta_fkey" FOREIGN KEY ("id_cuenta") REFERENCES "cuentas"("id_cuenta") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devoluciones" ADD CONSTRAINT "devoluciones_id_cliente_fkey" FOREIGN KEY ("id_cliente") REFERENCES "clientes"("id_cliente") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devoluciones" ADD CONSTRAINT "devoluciones_id_reporta_fkey" FOREIGN KEY ("id_reporta") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devoluciones" ADD CONSTRAINT "devoluciones_id_jefe_grupo_fkey" FOREIGN KEY ("id_jefe_grupo") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devoluciones" ADD CONSTRAINT "devoluciones_id_promotor_fkey" FOREIGN KEY ("id_promotor") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devoluciones" ADD CONSTRAINT "devoluciones_id_cerro_fkey" FOREIGN KEY ("id_cerro") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;
