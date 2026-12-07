-- Sorteo: el monto por cupon pasa a ser editable aunque ya haya cupones
-- emitidos. Cada cupon guarda el monto con el que se emitio, para devolver bien
-- el sobrante si despues se anula la venta. Los cupones viejos quedan en NULL:
-- al cambiar el monto, el servidor les completa el monto anterior del sorteo.
ALTER TABLE sorteo_cupones ADD COLUMN IF NOT EXISTS monto_por_cupon NUMERIC(14,2);
