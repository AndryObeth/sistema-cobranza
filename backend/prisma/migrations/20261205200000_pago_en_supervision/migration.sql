-- AlterTable
ALTER TABLE "pagos" ADD COLUMN     "id_auditoria" INTEGER;

-- CreateIndex
CREATE INDEX "pagos_id_auditoria_idx" ON "pagos"("id_auditoria");

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_id_auditoria_fkey" FOREIGN KEY ("id_auditoria") REFERENCES "auditorias_cuenta"("id_auditoria") ON DELETE SET NULL ON UPDATE CASCADE;

