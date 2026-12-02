---
name: manual-usuario
description: Genera o actualiza el Manual de Usuario de EMPREMAS (Word con capturas reales, para entregar a los clientes). Usalo cuando Mario pida crear, actualizar o revisar el manual, o cuando se agregue una función nueva que deba quedar documentada.
---

# Manual de usuario de EMPREMAS

El manual vive en `docs/EMPREMAS_Manual_de_Usuario.docx` (y su PDF). Se genera con scripts guardados en `docs/manual/`. Mario no usa la terminal: ejecutá todo vos y entregale el archivo final.

## Qué hay en `docs/manual/`
- `gen-manual.cjs` — **todo el contenido del manual** (texto, pasos, figuras) y el armado del .docx (librería `docx`). Para cambiar o agregar texto se edita acá.
- `seed-demo.mjs` — crea la empresa ficticia "Comercial Demo S.A." (10 productos, 5 clientes, 2 proveedores, cuenta bancaria, caja abierta, ventas, compra, gastos y plantillas recurrentes) por la API local.
- `shots.mjs` + `shots-final.json` — sacan las capturas con Chrome headless (CDP). `shots-final.json` lista cada pantalla (ruta, ancho, recorte `clip`, JS previo `pre` para simular clics).
- `img/` — capturas generadas (no se versionan). `.gitignore` ya excluye `node_modules`, `img`, PDFs y tokens.

## Pasos para actualizar el manual
1. **Levantar el sistema local**: backend (`node src/server.js`, puerto 3001) y frontend (`npm run dev --prefix frontend`, puerto 3000) — usar `preview_start` / procesos en background, nunca dejar colgado el shell.
2. **Datos de demostración**: si la empresa "Comercial Demo S.A." (email `demo.manual@example.com`, clave `demo1234`) ya existe en la base local, NO correr `seed-demo.mjs` otra vez (duplicaría productos y ventas). Obtener el token con `POST /api/auth/login`. Una segunda empresa vacía (`demo.manual2@example.com`) sirve para la captura de "Abrir caja".
3. **Capturas**: `node shots.mjs <TOKEN> ./img [nombre1,nombre2]` (con `ALT_TOKEN=<token empresa vacía>` para `caja-abrir`). Chrome tarda unos segundos en abrir; si falla con ECONNREFUSED, reintentar. Revisar visualmente las imágenes nuevas (Read) antes de armar el documento.
4. **Texto**: editar `gen-manual.cjs`. Reglas:
   - Español rioplatense con voseo ("tocá", "elegí"), frases cortas, pasos numerados.
   - Nombres de botones y campos **exactamente** como están en la pantalla (en negrita con `**…**`).
   - No inventar comportamiento: verificar en el código o en la pantalla antes de escribirlo (roles, PIN, límites de crédito, etc.).
   - Mario quiere el alcance "esencial para todo negocio"; los módulos por rubro (citas, mesas, mascotas, producción, reparaciones, membresías, sorteos) quedan para una guía aparte.
5. **Generar**: `node gen-manual.cjs ../EMPREMAS_Manual_de_Usuario.docx` (primero `npm i` si falta `node_modules`).
   `gen-manual.cjs` también escribe `src/ayuda/manual.md`: el mismo contenido en texto, que es lo que lee el **asistente de ayuda** (chat dentro de EMPREMAS, `src/controllers/ayudaController.js`). Ese archivo SÍ se versiona: al actualizar el manual hay que commitearlo, y recién con el deploy el asistente "se entera" de lo nuevo.
6. **Revisar el resultado**: exportar a PDF con Word por COM en PowerShell (`Documents.Open` → `TablesOfContents.Item(1).Update()` → `SaveAs2(<pdf>, 17)`), y mirar páginas con `pymupdf` (`pip install pymupdf`; armar hojas de contacto de 8 páginas). Corregir cortes de imágenes y páginas vacías.
7. **Entregar**: copiar el PDF a `docs/` y enviar el .docx y el PDF a Mario con `SendUserFile`. Subir la versión en la portada (`VERSION` en `gen-manual.cjs`).

## Ojo
- Las capturas usan solo datos ficticios; no usar empresas reales de prueba.
- El soporte que figura en el manual es el WhatsApp 0982 407 284.
- Cualquier función nueva (ej.: "Por pagar" en Gastos, Libro Diario) debería sumarse al manual en su capítulo correspondiente; preguntale a Mario si quiere actualizarlo después de cada novedad grande.
