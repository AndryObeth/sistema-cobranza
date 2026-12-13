-- AlterEnum
ALTER TYPE "TipoPago" ADD VALUE 'ajuste_faltante';

-- AlterTable
ALTER TABLE "auditorias_cuenta" ADD COLUMN     "faltante_aplicado" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "fecha_faltante_aplicado" TIMESTAMP(3),
ADD COLUMN     "id_movimiento_prestamo" INTEGER,
ADD COLUMN     "id_pago_ajuste" INTEGER,
ADD COLUMN     "monto_ajuste_saldo" DECIMAL(10,2),
ADD COLUMN     "monto_cargo_cobrador" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "abonos_no_reportados" ADD COLUMN     "id_movimiento_prestamo" INTEGER;

