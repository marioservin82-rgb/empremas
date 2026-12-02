import { Router } from 'express';
import { autenticar } from '../middleware/autenticar.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { preguntarAyuda } from '../controllers/ayudaController.js';

const router = Router();

// Sin permitirRoles: dueño, encargado, cajero y contador pueden usar el
// asistente de ayuda (solo explica cómo usar el sistema).
router.use(autenticar);

router.post('/', asyncHandler(preguntarAyuda));

export default router;
