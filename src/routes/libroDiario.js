import { Router } from 'express';
import { autenticar } from '../middleware/autenticar.js';
import { permitirRoles } from '../middleware/permitirRoles.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { obtenerLibroDiario, obtenerCuentas, guardarCuentas } from '../controllers/libroDiarioController.js';

const router = Router();

router.use(autenticar);

// Lo ve el dueño, el encargado y el contador de la empresa (rol de solo lectura).
router.get('/', permitirRoles('dueno', 'encargado', 'contador'), asyncHandler(obtenerLibroDiario));
router.get('/cuentas', permitirRoles('dueno', 'encargado', 'contador'), asyncHandler(obtenerCuentas));
// El plan de cuentas lo ajusta el dueño o su contador.
router.put('/cuentas', permitirRoles('dueno', 'contador'), asyncHandler(guardarCuentas));

export default router;
