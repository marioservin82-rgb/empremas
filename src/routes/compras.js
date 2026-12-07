import { Router } from 'express';
import { autenticar } from '../middleware/autenticar.js';
import { permitirRolesOPermiso } from '../middleware/permitirRoles.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { importarFacturaCompra } from '../controllers/comprasImportarController.js';
import { crearCompra, listarCompras, resumenCompras, obtenerCompra, anularCompra, editarCompra, ultimosPreciosCompra, verificarFacturaCompra } from '../controllers/comprasController.js';

const router = Router();

router.use(autenticar);

// Registrar una compra (afecta costo y stock) es cosa de dueno/encargado,
// igual que editar precios o linea de credito.
router.post('/', permitirRolesOPermiso(['dueno', 'encargado'], 'gestionar_compras'), asyncHandler(crearCompra));
// Importar una factura electronica de un proveedor (CDC o XML). Solo lectura,
// pero muestra costos: mismo permiso que registrar compras.
router.post('/importar-factura', permitirRolesOPermiso(['dueno', 'encargado'], 'gestionar_compras'), asyncHandler(importarFacturaCompra));
router.get('/', asyncHandler(listarCompras));
router.get('/resumen', asyncHandler(resumenCompras));
// Ultimo precio pagado por producto (muestra costos: dueno/encargado, como registrar compras).
router.get('/ultimos-precios', permitirRolesOPermiso(['dueno', 'encargado'], 'gestionar_compras'), asyncHandler(ultimosPreciosCompra));
// Avisa si esa factura (numero) del proveedor ya esta cargada.
router.get('/verificar-factura', permitirRolesOPermiso(['dueno', 'encargado'], 'gestionar_compras'), asyncHandler(verificarFacturaCompra));
router.get('/:id', asyncHandler(obtenerCompra));
router.patch('/:id', permitirRolesOPermiso(['dueno', 'encargado'], 'gestionar_compras'), asyncHandler(editarCompra));
router.post('/:id/anular', permitirRolesOPermiso(['dueno', 'encargado'], 'gestionar_compras'), asyncHandler(anularCompra));

export default router;
