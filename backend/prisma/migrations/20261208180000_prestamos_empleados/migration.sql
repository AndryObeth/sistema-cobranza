-- CreateEnum
CREATE TYPE "TipoMovimientoPrestamo" AS ENUM ('prestamo', 'abono');

-- CreateTable
CREATE TABLE "prestamos_empleados" (
    "id_prestamo_empleado" SERIAL NOT NULL,
    "nombre" TEXT NOT NULL,
    "telefono" TEXT,
    "notas" TEXT,
    "saldo_actual" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "fecha_creacion" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "id_usuario_empleado" INTEGER,
    "id_usuario_registro" INTEGER NOT NULL,

    CONSTRAINT "prestamos_empleados_pkey" PRIMARY KEY ("id_prestamo_empleado")
);

-- CreateTable
CREATE TABLE "movimientos_prestamos_empleados" (
    "id_movimiento" SERIAL NOT NULL,
    "id_prestamo_empleado" INTEGER NOT NULL,
    "tipo" "TipoMovimientoPrestamo" NOT NULL,
    "monto" DECIMAL(10,2) NOT NULL,
    "saldo_anterior" DECIMAL(10,2) NOT NULL,
    "saldo_nuevo" DECIMAL(10,2) NOT NULL,
    "fecha" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "observaciones" TEXT,
    "id_usuario" INTEGER NOT NULL,

    CONSTRAINT "movimientos_prestamos_empleados_pkey" PRIMARY KEY ("id_movimiento")
);

-- CreateIndex
CREATE INDEX "prestamos_empleados_id_usuario_empleado_idx" ON "prestamos_empleados"("id_usuario_empleado");

-- CreateIndex
CREATE INDEX "movimientos_prestamos_empleados_id_prestamo_empleado_idx" ON "movimientos_prestamos_empleados"("id_prestamo_empleado");

-- AddForeignKey
ALTER TABLE "prestamos_empleados" ADD CONSTRAINT "prestamos_empleados_id_usuario_empleado_fkey" FOREIGN KEY ("id_usuario_empleado") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prestamos_empleados" ADD CONSTRAINT "prestamos_empleados_id_usuario_registro_fkey" FOREIGN KEY ("id_usuario_registro") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "movimientos_prestamos_empleados" ADD CONSTRAINT "movimientos_prestamos_empleados_id_usuario_fkey" FOREIGN KEY ("id_usuario") REFERENCES "usuarios"("id_usuario") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "movimientos_prestamos_empleados" ADD CONSTRAINT "movimientos_prestamos_empleados_id_prestamo_empleado_fkey" FOREIGN KEY ("id_prestamo_empleado") REFERENCES "prestamos_empleados"("id_prestamo_empleado") ON DELETE RESTRICT ON UPDATE CASCADE;

