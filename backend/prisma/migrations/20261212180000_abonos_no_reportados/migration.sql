-- CreateEnum
CREATE TYPE "EstadoAbonoNoReportado" AS ENUM ('por_aclarar', 'confirmado', 'aclarado');

-- AlterEnum
ALTER TYPE "TipoPago" ADD VALUE 'abono_no_reportado';

-- CreateTable
CREATE TABLE "abonos_no_reportados" (
    "id_abono_nr" SERIAL NOT NULL,
    "id_cuenta" INTEGER NOT NULL,
    "id_cliente" INTEGER NOT NULL,
    "id_cobrador" INTEGER NOT NULL,
    "id_registro" INTEGER NOT NULL,
    "id_pago" INTEGER NOT NULL,
    "id_auditoria" INTEGER,
    "fecha_abono" TIMESTAMP(3) NOT NULL,
    "monto" DECIMAL(10,2) NOT NULL,
    "monto_en_arqueo" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "comentario" TEXT,
    "foto" TEXT,
    "estado" "EstadoAbonoNoReportado" NOT NULL DEFAULT 'por_aclarar',
    "nota_resolucion" TEXT,
    "id_resolvio" INTEGER,
    "fecha_resolucion" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abonos_no_reportados_pkey" PRIMARY KEY ("id_abono_nr")
);

-- CreateIndex
CREATE UNIQUE INDEX "abonos_no_reportados_id_pago_key" ON "abonos_no_reportados"("id_pago");

-- CreateIndex
CREATE INDEX "abonos_no_reportados_id_cobrador_idx" ON "abonos_no_reportados"("id_cobrador");

-- CreateIndex
CREATE INDEX "abonos_no_reportados_id_cuenta_idx" ON "abonos_no_reportados"("id_cuenta");

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_cuenta_fkey" FOREIGN KEY ("id_cuenta") REFERENCES "cuentas"("id_cuenta") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_cliente_fkey" FOREIGN KEY ("id_cliente") REFERENCES "clientes"("id_cliente") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_cobrador_fkey" FOREIGN KEY ("id_cobrador") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_registro_fkey" FOREIGN KEY ("id_registro") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_resolvio_fkey" FOREIGN KEY ("id_resolvio") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_pago_fkey" FOREIGN KEY ("id_pago") REFERENCES "pagos"("id_pago") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abonos_no_reportados" ADD CONSTRAINT "abonos_no_reportados_id_auditoria_fkey" FOREIGN KEY ("id_auditoria") REFERENCES "auditorias_cuenta"("id_auditoria") ON DELETE SET NULL ON UPDATE CASCADE;

