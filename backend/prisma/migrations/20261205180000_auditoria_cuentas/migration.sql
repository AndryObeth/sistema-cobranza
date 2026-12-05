-- CreateEnum
CREATE TYPE "OrigenAuditoria" AS ENUM ('tarjetero', 'manual');

-- CreateEnum
CREATE TYPE "EstadoAuditoria" AS ENUM ('por_visitar', 'sin_anomalia', 'anomalia', 'aclarada', 'confirmada', 'no_realizada', 'cancelada');

-- CreateEnum
CREATE TYPE "ResultadoAuditoria" AS ENUM ('revisada', 'sin_tarjeta', 'no_localizado');

-- CreateTable
CREATE TABLE "auditorias_cuenta" (
    "id_auditoria" SERIAL NOT NULL,
    "id_cuenta" INTEGER NOT NULL,
    "id_cliente" INTEGER NOT NULL,
    "id_cobrador" INTEGER NOT NULL,
    "id_supervisor" INTEGER NOT NULL,
    "origen" "OrigenAuditoria" NOT NULL DEFAULT 'tarjetero',
    "id_lote" TEXT,
    "motivos_seleccion" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "estado" "EstadoAuditoria" NOT NULL DEFAULT 'por_visitar',
    "fecha_asignacion" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_auditoria" TIMESTAMP(3),
    "resultado" "ResultadoAuditoria",
    "saldo_tarjeta" DECIMAL(10,2),
    "fecha_ultimo_abono_tarjeta" TIMESTAMP(3),
    "monto_ultimo_abono_tarjeta" DECIMAL(10,2),
    "cliente_reporta_inconsistencia" BOOLEAN NOT NULL DEFAULT false,
    "comentario" TEXT,
    "foto_tarjeta" TEXT,
    "latitud" DOUBLE PRECISION,
    "longitud" DOUBLE PRECISION,
    "saldo_sistema" DECIMAL(10,2),
    "diferencia" DECIMAL(10,2),
    "ultimo_pago_sistema_fecha" TIMESTAMP(3),
    "ultimo_pago_sistema_monto" DECIMAL(10,2),
    "abono_no_registrado" BOOLEAN NOT NULL DEFAULT false,
    "pagos_posteriores" INTEGER NOT NULL DEFAULT 0,
    "monto_pagos_posteriores" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "nota_resolucion" TEXT,
    "id_resolvio" INTEGER,
    "fecha_resolucion" TIMESTAMP(3),
    "idempotency_key" TEXT,

    CONSTRAINT "auditorias_cuenta_pkey" PRIMARY KEY ("id_auditoria")
);

-- CreateIndex
CREATE UNIQUE INDEX "auditorias_cuenta_idempotency_key_key" ON "auditorias_cuenta"("idempotency_key");

-- CreateIndex
CREATE INDEX "auditorias_cuenta_estado_idx" ON "auditorias_cuenta"("estado");

-- CreateIndex
CREATE INDEX "auditorias_cuenta_id_cuenta_idx" ON "auditorias_cuenta"("id_cuenta");

-- CreateIndex
CREATE INDEX "auditorias_cuenta_id_cobrador_idx" ON "auditorias_cuenta"("id_cobrador");

-- CreateIndex
CREATE INDEX "auditorias_cuenta_id_lote_idx" ON "auditorias_cuenta"("id_lote");

-- AddForeignKey
ALTER TABLE "auditorias_cuenta" ADD CONSTRAINT "auditorias_cuenta_id_cuenta_fkey" FOREIGN KEY ("id_cuenta") REFERENCES "cuentas"("id_cuenta") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditorias_cuenta" ADD CONSTRAINT "auditorias_cuenta_id_cliente_fkey" FOREIGN KEY ("id_cliente") REFERENCES "clientes"("id_cliente") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditorias_cuenta" ADD CONSTRAINT "auditorias_cuenta_id_cobrador_fkey" FOREIGN KEY ("id_cobrador") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditorias_cuenta" ADD CONSTRAINT "auditorias_cuenta_id_supervisor_fkey" FOREIGN KEY ("id_supervisor") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditorias_cuenta" ADD CONSTRAINT "auditorias_cuenta_id_resolvio_fkey" FOREIGN KEY ("id_resolvio") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;

