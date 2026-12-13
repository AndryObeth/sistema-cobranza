-- AlterTable
ALTER TABLE "abonos_no_reportados" ADD COLUMN     "id_lote" TEXT;

-- CreateIndex
CREATE INDEX "abonos_no_reportados_id_lote_idx" ON "abonos_no_reportados"("id_lote");


-- Ligar los ya registrados a la supervisión activa de su cobrador
UPDATE "abonos_no_reportados" a SET "id_lote" = (
  SELECT ac."id_lote" FROM "auditorias_cuenta" ac
  WHERE ac."id_cobrador" = a."id_cobrador" AND ac."estado" = 'por_visitar' AND ac."id_lote" IS NOT NULL
  ORDER BY ac."fecha_asignacion" DESC LIMIT 1
) WHERE a."id_lote" IS NULL;
