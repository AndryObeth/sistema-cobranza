-- AlterTable
ALTER TABLE "auditorias_cuenta" ADD COLUMN     "supervision_cerrada" BOOLEAN NOT NULL DEFAULT false;

-- Supervisiones que el admin ya cerró: sin cuentas por visitar y con canceladas
UPDATE "auditorias_cuenta" SET "supervision_cerrada" = true
WHERE "id_lote" IN (
  SELECT "id_lote" FROM "auditorias_cuenta" WHERE "id_lote" IS NOT NULL
  GROUP BY "id_lote"
  HAVING COUNT(*) FILTER (WHERE "estado" = 'por_visitar') = 0
     AND COUNT(*) FILTER (WHERE "estado" = 'cancelada') > 0
);
