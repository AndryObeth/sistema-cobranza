-- Clientes registrados por jefes de grupo en campo: quedan por autorizar
ALTER TABLE "clientes" ADD COLUMN "datos_autorizados" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "clientes" ADD COLUMN "fecha_autorizacion" TIMESTAMP(3);
ALTER TABLE "clientes" ADD COLUMN "id_autorizo" INTEGER;
ALTER TABLE "clientes" ADD COLUMN "notas_autorizacion" TEXT;

ALTER TABLE "clientes" ADD CONSTRAINT "clientes_id_autorizo_fkey" FOREIGN KEY ("id_autorizo") REFERENCES "usuarios"("id_usuario") ON DELETE SET NULL ON UPDATE CASCADE;

