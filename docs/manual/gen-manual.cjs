// Genera EMPREMAS_Manual_de_Usuario.docx
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType, BorderStyle,
  AlignmentType, HeadingLevel, ShadingType, TableOfContents, Header, Footer, PageNumber, LevelFormat,
  PageBreak, VerticalAlign,
} = require('docx');

const IMG = path.join(__dirname, 'img');
const OUT = process.argv[2] || path.join(__dirname, 'EMPREMAS_Manual_de_Usuario.docx');
const VERSION = 'Versión 1.0 · Diciembre de 2026';
const SOPORTE = '0982 407 284';

const NAVY = '0B2545', ORANGE = 'F26A0E', GRIS = '5B6B7F', CLARO = 'F2F5F9';
const FUENTE = 'Calibri';

// ---------- helpers ----------
function runs(text, base = {}) {
  // **negrita** inline
  const out = [];
  String(text).split(/(\*\*[^*]+\*\*)/).forEach((t) => {
    if (!t) return;
    if (t.startsWith('**')) out.push(new TextRun({ text: t.slice(2, -2), bold: true, font: FUENTE, ...base }));
    else out.push(new TextRun({ text: t, font: FUENTE, ...base }));
  });
  return out;
}
const body = [];
const numberings = [];
let figN = 0;
// Version en texto (Markdown) del mismo contenido: la usa el asistente de ayuda de EMPREMAS (src/ayuda/manual.md).
const md = [];
const mdAdd = (...lineas) => { md.push(...lineas); return false; };

const p = (text, opts = {}) => mdAdd(text, '') || body.push(new Paragraph({ children: runs(text, { size: 22 }), spacing: { after: 120, line: 300 }, ...opts }));
const h1 = (text) => mdAdd('', '# ' + text, '') || body.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [new TextRun({ text, font: FUENTE, bold: true, size: 36, color: NAVY })], spacing: { after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: ORANGE, space: 6 } } }));
const h2 = (text) => mdAdd('', '## ' + text, '') || body.push(new Paragraph({ heading: HeadingLevel.HEADING_2, keepNext: true, children: [new TextRun({ text, font: FUENTE, bold: true, size: 27, color: NAVY })], spacing: { before: 260, after: 100 } }));
const h3 = (text) => mdAdd('', '### ' + text, '') || body.push(new Paragraph({ keepNext: true, children: [new TextRun({ text, font: FUENTE, bold: true, size: 23, color: ORANGE })], spacing: { before: 160, after: 60 } }));

const bullets = (items) => mdAdd(...items.map((t) => '- ' + t), '') || items.forEach((t) => body.push(new Paragraph({ numbering: { reference: 'vinetas', level: 0 }, children: runs(t, { size: 22 }), spacing: { after: 60, line: 290 } })));
function steps(items) {
  mdAdd(...items.map((t, i) => `${i + 1}. ${t}`), '');
  const ref = 'pasos' + numberings.length;
  numberings.push({ reference: ref, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 500, hanging: 360 } }, run: { bold: true, color: ORANGE, font: FUENTE } } }] });
  items.forEach((t) => body.push(new Paragraph({ numbering: { reference: ref, level: 0 }, children: runs(t, { size: 22 }), spacing: { after: 80, line: 290 } })));
}
function callout(tipo, text) {
  mdAdd(`> **${{ tip: 'Consejo', ojo: 'Ojo', dueno: 'Solo dueño' }[tipo]}:** ${text}`, '');
  const cfg = { tip: ['Consejo', 'E8F5EC', '2E9E5B'], ojo: ['Ojo', 'FFF4E5', 'E08A00'], dueno: ['Solo dueño', 'E9EEF7', NAVY] }[tipo];
  const borde = (c, s = 4) => ({ style: BorderStyle.SINGLE, size: s, color: c });
  body.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [new TableRow({ cantSplit: true, children: [new TableCell({
      shading: { type: ShadingType.CLEAR, fill: cfg[1], color: 'auto' },
      margins: { top: 100, bottom: 100, left: 160, right: 140 },
      borders: { top: borde(cfg[1]), bottom: borde(cfg[1]), right: borde(cfg[1]), left: borde(cfg[2], 24) },
      children: [new Paragraph({ children: [new TextRun({ text: cfg[0] + ': ', bold: true, color: cfg[2], font: FUENTE, size: 21 }), ...runs(text, { size: 21 })], spacing: { line: 280 } })],
    })] })],
  }));
  body.push(new Paragraph({ children: [], spacing: { after: 100 } }));
}
function dims(file) {
  const b = fs.readFileSync(path.join(IMG, file + '.png'));
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function imagen(file, anchoCm, altoMaxCm) {
  const { w, h } = dims(file);
  let wc = anchoCm; let hc = wc * h / w;
  if (hc > altoMaxCm) { hc = altoMaxCm; wc = hc * w / h; }
  return new ImageRun({ type: 'png', data: fs.readFileSync(path.join(IMG, file + '.png')), transformation: { width: Math.round(wc * 37.8), height: Math.round(hc * 37.8) }, altText: { title: file, description: file, name: file } });
}
const sinBorde = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const bordesNinguno = { top: sinBorde, bottom: sinBorde, left: sinBorde, right: sinBorde };
const marco = { style: BorderStyle.SINGLE, size: 6, color: 'D5DBE4' };
function figura(file, caption, anchoCm = 8, altoMaxCm = 14) {
  figN += 1;
  body.push(new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 120, after: 40 }, children: [imagen(file, anchoCm, altoMaxCm)] }));
  body.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 180 }, children: [new TextRun({ text: `Figura ${figN}. ${caption}`, italics: true, size: 19, color: GRIS, font: FUENTE })] }));
}
function par(items, anchoCm = 7.4, altoMaxCm = 13) {
  // items: [[file, caption], [file, caption]]
  const celdas = items.map(([file, cap]) => {
    figN += 1;
    return new TableCell({
      borders: bordesNinguno, width: { size: 50, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.TOP,
      children: [
        new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 80, after: 40 }, children: [imagen(file, anchoCm, altoMaxCm)] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 }, children: [new TextRun({ text: `Figura ${figN}. ${cap}`, italics: true, size: 19, color: GRIS, font: FUENTE })] }),
      ],
    });
  });
  body.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, borders: { ...bordesNinguno, insideHorizontal: sinBorde, insideVertical: sinBorde }, rows: [new TableRow({ cantSplit: true, children: celdas })] }));
  body.push(new Paragraph({ children: [], spacing: { after: 100 } }));
}

// ---------- PORTADA ----------
body.push(new Paragraph({ children: [], spacing: { before: 2600 } }));
body.push(new Paragraph({ children: [new TextRun({ text: 'EMPREMAS', font: FUENTE, bold: true, size: 120, color: NAVY })], spacing: { after: 120 } }));
body.push(new Paragraph({ children: [new TextRun({ text: 'Manual de usuario', font: FUENTE, size: 64, color: ORANGE })], spacing: { after: 360 }, border: { bottom: { style: BorderStyle.SINGLE, size: 18, color: ORANGE, space: 12 } } }));
body.push(new Paragraph({ children: [new TextRun({ text: 'Guía paso a paso para el dueño y el personal de tu negocio: vender, cobrar, controlar la caja, el stock, los gastos y mucho más.', font: FUENTE, size: 28, color: GRIS })], spacing: { before: 360, after: 1800 } }));
body.push(new Paragraph({ children: [new TextRun({ text: VERSION, font: FUENTE, size: 24, color: NAVY, bold: true })], spacing: { after: 80 } }));
body.push(new Paragraph({ children: [new TextRun({ text: `Soporte por WhatsApp: ${SOPORTE}`, font: FUENTE, size: 24, color: GRIS })] }));

// ---------- ÍNDICE ----------
body.push(new Paragraph({ children: [new PageBreak()] }));
body.push(new Paragraph({ children: [new TextRun({ text: 'Contenido', font: FUENTE, bold: true, size: 36, color: NAVY })], spacing: { after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: ORANGE, space: 6 } } }));
body.push(new TableOfContents('Contenido', { hyperlink: true, headingStyleRange: '1-2' }));

// ---------- CÓMO USAR ESTE MANUAL ----------
h1('Antes de empezar');
h2('Qué es EMPREMAS');
p('EMPREMAS es el sistema para llevar tu negocio ordenado: vendés, cobrás, controlás el stock y la caja, ves cuánto te deben y cuánto debés, y emitís facturas electrónicas, todo desde el celular, la tablet o la computadora, con una sola cuenta.');
p('No tenés que instalar nada. Entrás desde el navegador con tu email o teléfono y tu contraseña, y tus datos están siempre al día, estés donde estés.');
h2('Cómo leer este manual');
bullets([
  'Cada capítulo explica una tarea con **pasos numerados** y capturas de pantalla reales.',
  'Los botones y campos se escriben **en negrita**, tal como aparecen en el sistema.',
  'Los recuadros verdes son consejos, los naranjas son avisos para no equivocarte y los azules indican funciones que solo ve el dueño.',
  'Las capturas usan una empresa de ejemplo ("Comercial Demo S.A."). Tu pantalla va a mostrar tus propios datos.',
  'Este manual cubre lo esencial de cualquier negocio. Los módulos especiales por rubro (agenda de citas, mesas, mascotas, producción, etc.) tienen su propia guía.',
]);
h2('Quién puede hacer qué');
p('Cada persona entra con su propio usuario y ve solo lo que le corresponde según su rol:');
bullets([
  '**Dueño:** ve y hace todo, incluyendo gastos, ganancias, empleados y configuración.',
  '**Encargado:** vende, maneja stock, compras, clientes y reportes de ventas. No ve los gastos del negocio ni las ganancias.',
  '**Cajero:** vende, cobra y maneja su caja. Para anular una venta o dar un descuento necesita el PIN de autorización del dueño o del encargado.',
  '**Contador:** solo puede ver el Libro Diario de ventas con facturas legales, para su trabajo contable. No puede modificar nada.',
]);

// ---------- 1. ENTRAR ----------
h1('1. Entrar al sistema y conocer el panel');
h2('Iniciar sesión');
steps([
  'Abrí EMPREMAS en el navegador de tu celular o computadora.',
  'Escribí tu **Email o teléfono** y tu **Contraseña**. Con **Ver** podés comprobar lo que escribiste.',
  'Tocá **Entrar**.',
]);
figura('login', 'Pantalla de ingreso.', 6.2, 11);
callout('tip', 'Si olvidaste tu contraseña, tocá **¿Olvidaste tu contraseña?** y seguí los pasos. Si todavía no tenés cuenta, usá **Registrá tu empresa**.');
h2('El panel principal');
p('Después de entrar llegás al **panel**: la pantalla de inicio desde la que vas a todas partes. Arriba ves tu nombre y rol, y los accesos a **Empleados**, **Mi Empresa** y **Documentos electrónicos**.');
figura('panel', 'Panel principal del dueño.', 14, 11);
p('El recuadro verde de arriba es el **semáforo de tu negocio**. De un vistazo te dice tres cosas:');
bullets([
  '**Por cobrar:** lo que tus clientes te deben por ventas a crédito.',
  '**Por pagar:** lo que vos le debés a tus proveedores.',
  '**Efectivo:** el efectivo esperado en tu caja abierta.',
]);
p('Debajo están los botones grandes de lo que más usás (**Vender**, **Crédito**, **Stock / Compras**, **Caja**) y, más abajo, las secciones **General** (Gastos, Cuentas bancarias) y **Reportes** (Ventas de hoy, Crédito cobrado hoy, Cuentas por cobrar y pagar).');
callout('tip', 'Para volver al panel desde cualquier pantalla, tocá **← Volver** hasta llegar al inicio.');

// ---------- 2. PRODUCTOS ----------
h1('2. Productos y stock');
p('En **Stock / Compras** cargás los productos que vendés, ves cuánto tenés de cada uno y a qué precio. Es lo primero que tenés que dejar listo antes de vender.');
h2('Ver tus productos');
steps([
  'En el panel tocá **Stock / Compras**.',
  'Vas a ver el **valor de tu stock a costo** y la lista de productos con su cantidad, su costo y sus tres precios.',
  'Usá el buscador para encontrar un producto por nombre o código de barras.',
]);
figura('stock', 'Lista de productos con su stock y precios.', 7.6, 13.5);
p('Al lado del costo aparece en porcentaje cuánto ganás sobre él (por ejemplo, **+32 %**). Si tenés muchos productos, el menú **Más** te lleva a Compras, Proveedores e Importar productos desde un archivo CSV.');
h2('Agregar un producto');
steps([
  'En **Stock** tocá **+ Agregar producto**.',
  'Completá el **Nombre** (ej.: "Arroz tipo 1 - 1 kg"). El **Código de barras** es opcional: si tenés un lector, podés escanear el producto directamente en ese campo.',
  'Elegí la **Unidad de medida** (unidad, kilo, metro, caja…).',
  'Cargá el **Precio de costo** (lo que vos pagaste) y los precios de venta: **contado**, **crédito** y **mayorista**. Todos incluyen IVA.',
  'Elegí la **Tasa de IVA**: 10 %, 5 % o Exento.',
  'Escribí el **Stock inicial** (cuántas unidades tenés hoy).',
  'Tocá **Guardar producto**.',
]);
par([['stock-nuevo-a', 'Nuevo producto: datos básicos.'], ['stock-nuevo-b', 'Precios, IVA y stock inicial.']], 7.4, 13.5);
callout('ojo', 'El **precio de costo** solo lo ven el dueño y el encargado. Nunca aparece en lo que se imprime para el cliente.');
h2('Corregir un producto o su precio');
steps([
  'En **Stock** buscá el producto y tocá **Editar**.',
  'Cambiá lo que necesites y guardá.',
]);
callout('tip', 'Si estás en medio de una venta y notás un precio mal cargado, en **Vender** tocá **Ir a Stock a corregir un precio**. Tu carrito queda guardado y lo encontrás cuando volvés.');
h2('Etiquetas, inventario y ajustes');
bullets([
  '**Etiqueta:** marcá el producto (☑) y tocá **🏷️ Etiqueta** para imprimir su etiqueta con precio y código.',
  '**Inventario:** el botón **Inventario** tiene tres herramientas: **Ajuste de inventario** (corregir el stock de un producto por conteo físico, rotura o vencimiento), **Inventario valorizado** (cuánto vale todo tu stock, a costo y a precio de venta) e **Inventario de cantidades** (la lista de productos y cantidades, para imprimir y contar).',
  '**Importar CSV:** si ya tenés tus productos en una planilla, el menú **Más → Importar productos** los carga todos juntos.',
]);

// ---------- 3. VENDER ----------
h1('3. Vender');
callout('ojo', 'Para vender tenés que tener la **caja abierta**. Si no, el sistema te muestra "Abrí la caja para vender". Mirá el capítulo 4.');
h2('Hacer una venta al contado');
steps([
  'En el panel tocá **Vender**.',
  'Dejá marcado **Contado** (arriba hay tres opciones: Contado, Crédito y Mayorista).',
  'Escribí el nombre del producto, o escaneá su código de barras, y tocá **Buscar**.',
  'Tocá el producto en los resultados para agregarlo al carrito. Repetí con cada producto.',
  'En el carrito podés cambiar la **cantidad** de cada producto o quitarlo con la ✕ roja.',
  'Elegí la **Forma de cobro**: Efectivo, Transferencia, Tarjeta de crédito o Tarjeta de débito.',
  'Elegí el **Comprobante** (ver más abajo).',
  'Tocá el botón naranja **Cobrar Gs …**.',
]);
par([['vender-busqueda', 'Buscar un producto y agregarlo.'], ['carrito-a', 'El carrito con tres productos.']], 7.4, 13);
par([['carrito-b', 'Forma de cobro, comprobante y botón de cobrar.'], ['vender-listo', 'Venta registrada, lista para imprimir.']], 7.4, 13);
callout('tip', 'Atajo para vender rápido: **Ctrl + Enter** cobra en efectivo y confirma de una. El carrito también se guarda solo, así que si se corta la luz o cerrás el navegador no perdés lo cargado.');
h2('Tipos de venta');
bullets([
  '**Contado:** el cliente paga en el momento. Usa el precio contado.',
  '**Crédito:** el cliente se lleva la mercadería y paga después. Hay que elegir al cliente. Usa el precio crédito. Mirá el capítulo 5.',
  '**Mayorista:** usa el precio mayorista para ventas por cantidad.',
]);
h2('Elegir el comprobante');
bullets([
  '**Ticket común:** el comprobante interno de venta (no es factura electrónica).',
  '**Hoja A4:** el mismo comprobante en tamaño hoja.',
  '**Sin comprobante:** registra la venta sin imprimir nada.',
  '**Factura Legal:** factura electrónica con validez ante la DNIT (SIFEN). Aparece deshabilitada hasta que tu empresa tenga configurada la facturación electrónica (capítulo 10).',
]);
h2('Descuentos, cliente y pagos combinados');
bullets([
  '**Descuento:** en cada producto del carrito hay un botón **Descuento**. Podés poner un monto y el motivo (por ejemplo, "Regalo de cumpleaños"). Queda registrado en la venta. Si quien vende es un cajero, el sistema le pide el PIN de un dueño o encargado.',
  '**Cliente:** si querés asociar la venta a un cliente (para su historial o su crédito), tocá **+ Asociar un cliente a esta venta**. Si no, queda como Consumidor Final.',
  '**Pago combinado:** podés cobrar parte en efectivo y parte con tarjeta o transferencia: agregá un pago por cada forma hasta cubrir el total.',
  '**Transferencia:** si tu empresa cargó cuentas bancarias, elegí a qué cuenta entró la plata e ingresá el número de operación (capítulo 9).',
]);
h2('Después de cobrar');
p('Aparece **Venta registrada** con el comprobante. Desde ahí podés **Imprimir**, **Descargar imagen** (para mandarlo por WhatsApp) o empezar otra con **+ Nueva venta**.');
h2('Ver y revisar ventas');
steps([
  'En **Vender** tocá **Ventas** (arriba a la derecha).',
  'Filtrá por **Hoy**, **Ayer**, **Mes** o por fechas, o buscá por cliente.',
  'Tocá una venta para ver su detalle, reimprimirla o enviar su imagen.',
]);
par([['ventas', 'Lista de ventas con filtros por período.'], ['venta-detalle', 'Detalle de una venta (con la ganancia, solo para el dueño).']], 7.4, 13);
callout('dueno', 'En el detalle de cada venta ves **cuánto ganaste** en ella, sin IVA. Los cajeros y encargados no ven esa información.');
h2('Anular una venta');
p('Si te equivocaste, abrí la venta desde **Ventas**, tocá **Anular venta**, escribí el motivo (por ejemplo, "el cliente se arrepintió") y confirmá. La venta deja de contar en tus reportes. Si quien anula es un cajero, el sistema le pide el **PIN de un dueño o encargado**.');
callout('ojo', 'Una venta a crédito que ya tiene cobros aplicados no se puede anular directamente.');
callout('dueno', 'Creá tu PIN de 4 dígitos en **Mi PIN de autorización**. El dueño y el encargado lo usan para autorizar anulaciones y descuentos de un cajero.');

// ---------- 4. CAJA ----------
h1('4. Caja y turnos');
p('La caja funciona por **turnos**: abrís al empezar el día, registrás las salidas de efectivo y cerrás al terminar, contando lo que hay. Así sabés siempre si el efectivo cuadra.');
h2('Abrir la caja');
steps([
  'En el panel tocá **Caja**.',
  'Escribí el **Monto inicial (Gs)**: el efectivo con el que arrancás (el cambio).',
  'Tocá **Abrir caja**. Ya podés vender.',
]);
figura('caja-abrir', 'Abrir caja con el monto inicial.', 7.2, 11);
h2('Retirar efectivo de la caja');
p('Cada vez que sacás plata de la caja (para pagar a un proveedor, un gasto chico, etc.), tenés que registrarlo para que el cierre cuadre.');
steps([
  'En **Caja** tocá **+ Retiro de efectivo**.',
  'Escribí el **Monto**.',
  'Elegí el **Motivo**: Pago a proveedor, Gasto puntual, Retiro personal del dueño, Envío con un tercero u Otro.',
  'Escribí **quién retira o recibe el efectivo**.',
  'Tocá **Registrar retiro**.',
]);
figura('caja-retiro', 'Registrar un retiro de efectivo.', 7.2, 12);
callout('tip', 'Si cargás un gasto o pagás una compra en efectivo "de la caja" desde Gastos o Compras, el retiro se registra solo. No lo cargues dos veces.');
h2('Cerrar la caja');
steps([
  'En **Caja** mirá el **Efectivo esperado en caja**: es lo que debería haber según el sistema (monto inicial + ventas en efectivo − retiros).',
  'Contá el efectivo que realmente hay y escribilo en **Contá el efectivo de la caja y poné cuánto hay (Gs)**.',
  'Tocá **Cerrar caja**. Si lo que contaste no coincide con lo esperado, el sistema te muestra la diferencia y te pide confirmar el cierre con **Confirmar cierre**.',
]);
figura('caja', 'Turno abierto con sus movimientos y el efectivo esperado.', 7.4, 12);
p('El sistema te dice el resultado: **Cuadra perfecto**, **Sobran Gs …** o **Faltan Gs …**. En el **Historial** de Caja podés ver todos los cierres anteriores.');
callout('ojo', 'El efectivo esperado cuenta solo el **efectivo**. Las transferencias y las tarjetas no forman parte de ese monto.');

// ---------- 5. CLIENTES ----------
h1('5. Clientes y crédito');
p('Desde **Crédito** manejás tus clientes y lo que te deben. Es la forma de vender "al fiado" con control: cada cliente tiene una línea de crédito y el sistema no deja pasarse del límite.');
h2('Agregar un cliente');
steps([
  'En el panel tocá **Crédito** y luego **+ Agregar cliente**.',
  'Completá **Cédula o RUC**, **Nombre y apellido**, **Celular** y lo demás que quieras.',
  'Si le vas a dar crédito, escribí la **Línea de crédito (Gs)**: el máximo que puede deber.',
  'Si ya te debía algo antes de usar EMPREMAS, cargalo en **Saldo inicial (Gs)**.',
  'Tocá **Guardar cliente**.',
]);
par([['clientes', 'Lista de clientes con su crédito disponible y su deuda.'], ['clientes-nuevo', 'Formulario de nuevo cliente.']], 7.4, 13);
callout('tip', 'Si tenés tus clientes en una planilla, usá **Importar CSV** para cargarlos todos de una vez. Con **Cumpleaños** ves quién cumple años para ofrecerle algo especial.');
h2('Vender a crédito');
steps([
  'En **Vender** elegí **Crédito**.',
  'Buscá y elegí al cliente (o creá uno nuevo desde ahí mismo).',
  'Agregá los productos al carrito como en una venta normal.',
  'Revisá el **Plazo (días)**: si lo dejás vacío se usa el plazo del cliente o de tu empresa.',
  'Tocá el botón de cobrar para registrar la venta a crédito.',
]);
callout('ojo', 'Si la venta supera la línea de crédito disponible del cliente, el sistema te avisa y no la registra.');
h2('Cobrar una deuda');
steps([
  'En **Crédito** buscá al cliente y tocá **Cobrar**.',
  'Vas a ver **Te debe** y sus **Facturas pendientes**. Marcá a cuál(es) corresponde el pago.',
  'En **¿Cómo te paga?** elegí efectivo, transferencia o tarjeta, y el monto.',
  'Tocá **Confirmar cobro**.',
]);
figura('cobro', 'Cobro de una deuda de un cliente.', 7.4, 12);
h2('Extracto del cliente');
p('Con **Extracto** ves todas las ventas y cobros de un cliente, su deuda actual y su crédito disponible. Podés **Imprimir** o **Descargar imagen** para mandárselo por WhatsApp. **Resumen de crédito** muestra la deuda de todos tus clientes juntos.');

// ---------- 6. COMPRAS Y PROVEEDORES ----------
h1('6. Compras y proveedores');
p('Cada vez que le comprás mercadería a un proveedor, la registrás en EMPREMAS. Así el stock sube solo, tus costos se actualizan y sabés cuánto le debés a cada uno.');
h2('Agregar un proveedor');
steps([
  'En **Stock / Compras** tocá **Más → Proveedores** y luego **+ Agregar proveedor**.',
  'Completá su nombre, RUC o cédula y teléfono, y guardá.',
]);
h2('Registrar una compra');
steps([
  'En **Proveedores** tocá **+ Registrar compra**.',
  'Elegí el proveedor (buscá por nombre o RUC, o creá uno con **+ Crear proveedor nuevo**).',
  'Agregá los productos con su **cantidad** y el **precio de costo** de esta compra.',
  'Elegí si es **al contado** o **a crédito** (queda como deuda con el proveedor).',
  'Si tenés el número de factura del proveedor, cargalo.',
  'Guardá la compra.',
]);
par([['proveedores', 'Proveedores con lo que les debés.'], ['compras-nueva', 'Registrar una compra.']], 7.4, 12);
callout('tip', 'Si tu proveedor te dio una **factura electrónica**, pegá su **CDC** (los 44 dígitos) o subí el XML en "Cargar desde una factura electrónica": los productos, cantidades y costos se cargan solos.');
callout('tip', 'Al agregar un producto a la compra, el sistema te muestra el **último precio que pagaste** por él, para que veas enseguida si subió o bajó.');
h2('Pagar a un proveedor');
steps([
  'En **Proveedores** tocá **Pagar** en el proveedor al que le vas a pagar.',
  'Indicá el monto y cómo pagás (efectivo, transferencia…).',
  'Confirmá. Su deuda baja y queda registrado el pago.',
]);
p('En **Extracto** ves el historial de compras y pagos de cada proveedor, y en **Resumen de deudas** todo lo que debés.');
h2('Pedido inteligente');
p('Desde el panel, **Pedido inteligente** te arma una lista de lo que conviene pedirle a cada proveedor según lo que se vende y el stock que te queda, para no quedarte sin mercadería ni comprar de más.');

// ---------- 7. GASTOS ----------
h1('7. Gastos del negocio');
callout('dueno', 'La sección de Gastos solo la ve y maneja el dueño.');
p('En **Gastos** registrás todo lo que el negocio paga (luz, alquiler, sueldos, internet…) para saber de verdad si estás ganando o perdiendo. Desde el panel, tocá **Gastos**.');
h2('Cargar un gasto');
steps([
  'Tocá **Gastos** y elegí la **Categoría** (Servicios fijos, Software y suscripciones, Personal, Vehículo / Transporte, Equipos e inversión u Otros).',
  'Escribí la **Descripción** y el **Monto (Gs)**. La **Fecha** es hoy si no la cambiás.',
  'En **¿Cómo se pagó?** elegí efectivo, transferencia o tarjeta.',
  'Si fue en efectivo, indicá si salió **De la caja** (se registra solo como retiro de caja) o **De administración** (no afecta la caja).',
  'Tocá **Guardar gasto**.',
]);
h2('Gastos fijos que se repiten: "Por pagar"');
p('La luz, el agua, el internet y otros gastos llegan todos los meses pero **el monto cambia** y **el pago no es automático**. Por eso EMPREMAS no los da por pagados: los deja pendientes hasta que vos confirmes el pago real.');
steps([
  'Una sola vez, en **Gastos recurrentes**, cargá una plantilla por cada gasto fijo: categoría, descripción, **monto aproximado** y, si querés, el **día de vencimiento**.',
  'Cada mes, esos gastos aparecen en **Por pagar** con el monto estimado y su vencimiento ("Vence el 15/12", "Vence en 2 días", "Vencido hace 3 días").',
  'Cuando pagues la factura, tocá **Confirmar pago** y completá el **monto real**, la **fecha de pago** y **cómo se pagó** (efectivo de caja o de administración, o transferencia con su cuenta y número de operación).',
  'Si ese mes no llega la factura, tocá **Este mes no llegó / no se paga** y desaparece.',
  'Si confirmaste algo mal, en "Pagados este mes" tocá **Deshacer** y vuelve a pendiente.',
]);
par([['gastos-nuevo', 'Cargar un gasto puntual.'], ['gastos-por-pagar', 'Por pagar: gastos fijos del mes sin confirmar.']], 7.4, 13);
callout('ojo', 'Un gasto pendiente **no cuenta** en el Balance del mes hasta que lo confirmás con su monto real. En el balance ves un aviso con lo que falta confirmar.');
h2('Balance del mes');
p('**Balance del mes** responde la pregunta más importante: ¿este mes ganaste o perdiste? Muestra un número grande (verde si ganaste, rojo si perdiste) y debajo el detalle: tus ingresos, cada categoría de gasto, el costo de la mercadería vendida, el consumo interno y la merma.');
figura('gastos-balance', 'Balance del mes con el aviso de gastos por confirmar.', 7.6, 14);
h2('Préstamos');
p('En **Préstamos** llevás el saldo pendiente, la cuota mensual y el próximo vencimiento de tus préstamos bancarios. Al pagar una cuota, tocá **Pagar cuota** para que el saldo se actualice. Los préstamos se muestran aparte y no cambian el resultado del mes.');
h2('Consumo interno');
p('Cuando sacás mercadería del stock para uso del propio negocio (por ejemplo, un producto de limpieza), registralo en **Consumo interno** desde el panel. Así el stock queda correcto y ese costo se refleja en el balance.');

// ---------- 8. REPORTES ----------
h1('8. Reportes: cómo va tu negocio');
h2('Ventas de hoy');
p('En el panel, **Ventas de hoy** muestra el total vendido en el día, separado en **contado** y **crédito**, la cantidad de ventas y el desglose por forma de pago. También lista cada venta. Con **Imprimir resumen del día** obtenés una hoja para guardar. Podés ver también **Ayer** o elegir una fecha puntual.');
h2('Reporte de ventas');
p('Dentro de **Ventas → Reporte** elegís un período (Hoy, Ayer, Mes o fechas) y ves el total vendido, el **ticket promedio**, los **productos más vendidos** y el reparto por tipo de venta y forma de pago.');
par([['resumen-dia', 'Ventas de hoy.'], ['reporte-ventas', 'Reporte de ventas por período.']], 7.4, 13);
h2('Ganancia');
callout('dueno', 'La ganancia solo la ve el dueño.');
p('En **Ventas → Ganancia** ves lo que realmente ganaste: lo cobrado menos lo que te costaba la mercadería **al momento de vender**, todo **sin IVA** (el IVA se paga a la DNIT, no es tuyo). Muestra el margen en porcentaje, el IVA incluido y lo que todavía no cobraste por ventas a crédito. Abajo, la lista **venta por venta**, que podés ordenar por mayor o menor ganancia o margen.');
figura('ganancia', 'Ganancia por ventas.', 7.4, 13);
callout('ojo', 'La ganancia no incluye los gastos generales (alquiler, sueldos). Esos los ves en el **Balance del mes**.');
h2('Otros reportes');
bullets([
  '**Crédito cobrado hoy:** lo que cobraste hoy de ventas a crédito.',
  '**Cuentas por cobrar y pagar:** lo que te deben tus clientes y lo que debés a tus proveedores, en un solo lugar.',
  '**Ranking de clientes** (dueño): quiénes te compran más y quiénes te dejan más ganancia.',
]);

// ---------- 9. CUENTAS ----------
h1('9. Cuentas bancarias');
p('Si cobrás o pagás por transferencia, cargá tus cuentas en EMPREMAS. Así sabés cuánto entró y salió por cada banco.');
steps([
  'En el panel tocá **Cuentas bancarias** (sección General).',
  'Tocá **+ Agregar cuenta** y completá el nombre, banco, tipo de cuenta y **alias**.',
  'Guardá. La primera cuenta queda como **Principal** y viene preseleccionada.',
]);
p('Desde entonces, cada vez que cobrás o pagás por **Transferencia** elegís la cuenta e ingresás el **número de operación**. En **Movimientos por cuenta** ves todo lo que entró y salió, y podés copiar el alias con **Copiar** para pasárselo a un cliente.');
par([['cuentas', 'Cuentas bancarias.'], ['empleados', 'Lista de empleados.']], 7.4, 9);

// ---------- 10. EQUIPO Y EMPRESA ----------
h1('10. Tu equipo y tu empresa');
h2('Agregar un empleado');
callout('dueno', 'Solo el dueño puede crear y administrar usuarios.');
steps([
  'En el panel tocá **Empleados** y luego **+ Agregar empleado**.',
  'Escribí su **nombre**, su **email** y una **contraseña** inicial.',
  'Elegí su **rol**: Cajero, Encargado o Contador.',
  'Guardá. Pasale su email y su contraseña para que entre; después puede cambiarla desde **Mi contraseña**.',
]);
callout('tip', 'Cada persona debe tener su propio usuario. Así queda registrado quién hizo cada venta y cada cierre de caja.');
h2('Tu PIN de autorización');
p('Cuando un cajero necesita anular una venta o dar un descuento, el sistema le pide el PIN de un dueño o encargado. Creá el tuyo en **Mi PIN de autorización** (4 dígitos) y no lo compartas con nadie más.');
h2('Datos de tu empresa');
p('En **Mi Empresa** cargás los datos fiscales (razón social, RUC, dirección), los de contacto y tu logo. También ahí podés:');
bullets([
  'Elegir un **Acceso rápido favorito**: un sexto botón grande en el panel con la función que más usás.',
  'Activar o apagar las **Sugerencias inteligentes en Vender**, que muestran qué se suele comprar junto con cada producto.',
  'Decidir si se permite **vender sin stock**.',
]);
figura('perfil-empresa', 'Mi Empresa: datos fiscales y de contacto.', 7.4, 13);

h2('Facturación electrónica (SIFEN)');
p('Con la facturación electrónica podés emitir **Factura Legal**, válida ante la DNIT, directamente desde **Vender**. Para usarla, tu empresa tiene que estar habilitada y configurada en **Documentos electrónicos**.');
steps([
  'En el panel tocá **Documentos electrónicos**.',
  'Completá los datos que se piden y guardá.',
  'Desde ese momento, en **Vender** el comprobante **Factura Legal** queda disponible.',
]);
callout('ojo', 'Mientras la facturación electrónica no esté configurada, el botón **Factura Legal** aparece deshabilitado. Si necesitás ayuda con la habilitación, escribinos al soporte.');
p('En **Ventas → Facturas electrónicas** ves todas las facturas emitidas y su estado. Si una venta se hizo con ticket común y el cliente después necesita factura, usá **Convertir a Factura Legal** desde **Ventas**.');

// ---------- 11. QUÉ HACER SI ----------
h1('11. ¿Qué hago si…?');
const faq = [
  ['Me equivoqué en una venta.', 'Abrí la venta desde **Ventas** y tocá **Anular venta**. Si sos cajero, pedile el PIN al dueño o al encargado. Después hacé la venta de nuevo, bien.'],
  ['El efectivo de la caja no cuadra al cerrar.', 'Revisá que hayas registrado todos los **retiros** del turno (pagos a proveedores, gastos chicos). Recordá que solo cuenta el efectivo, no las transferencias ni las tarjetas. En el **Historial** de Caja ves los movimientos de cada turno.'],
  ['Un producto tiene mal el precio.', 'En **Stock**, buscá el producto, tocá **Editar** y corregilo. Si estás en plena venta, usá **Ir a Stock a corregir un precio** y volvés con el carrito intacto.'],
  ['No puedo vender: dice que abra la caja.', 'Entrá a **Caja**, escribí el monto inicial y tocá **Abrir caja**.'],
  ['El cliente no aparece al vender a crédito.', 'Buscalo por su cédula o nombre; si no existe, creálo con **Cliente nuevo** desde la misma pantalla o en **Crédito → + Agregar cliente**.'],
  ['La venta a crédito no me deja registrarla.', 'Probablemente supera la **línea de crédito** del cliente. Cobrale algo de su deuda o aumentá su línea desde **Editar**.'],
  ['Cargué mal una compra.', 'Abrila desde **Historial de compras**: podés corregirla o anularla, y el stock se ajusta.'],
  ['Cargué mal el pago de un gasto fijo.', 'En **Por pagar**, en "Pagados este mes", tocá **Deshacer** y confirmalo de nuevo con los datos correctos.'],
  ['Me olvidé la contraseña.', 'En la pantalla de ingreso tocá **¿Olvidaste tu contraseña?**. Si no te llega el mensaje, escribinos al soporte.'],
  ['Un empleado dejó de trabajar con nosotros.', 'En **Empleados**, tocá su nombre y elegí **Desactivar empleado**: no podrá entrar más, pero sus ventas y cierres anteriores se conservan.'],
];
faq.forEach(([q, a]) => { h3(q); p(a); });

// ---------- ANEXO A ----------
h1('Anexo A. Guía rápida del cajero');
p('Una hoja para tener a mano en el mostrador.');
h3('Al empezar el día');
steps(['Entrá con tu usuario.', 'Tocá **Caja** → escribí el **Monto inicial** → **Abrir caja**.']);
h3('Para cada venta');
steps([
  'Tocá **Vender**.',
  'Buscá o escaneá cada producto y tocá para agregarlo.',
  'Revisá las cantidades.',
  'Elegí la forma de cobro y el comprobante.',
  'Tocá **Cobrar** (o **Ctrl + Enter** para efectivo).',
  'Entregá el comprobante y el vuelto.',
]);
h3('Si pagan a crédito');
steps(['Tocá **Crédito** arriba.', 'Elegí al cliente.', 'Agregá los productos y cobrá.']);
h3('Si sacás plata de la caja');
steps(['**Caja → + Retiro de efectivo** → monto, motivo y quién retira → **Registrar retiro**.']);
h3('Al terminar');
steps(['**Caja** → contá el efectivo → escribilo → **Cerrar caja** → **Confirmar cierre**.', 'Avisale al dueño si **sobra o falta** plata.']);
callout('ojo', 'Para **anular una venta** necesitás el PIN del dueño o del encargado.');

// ---------- ANEXO B ----------
h1('Anexo B. Ayuda y soporte');
p('Si algo no te sale o tenés una duda, escribinos y te ayudamos:');
bullets([
  `**WhatsApp de soporte:** ${SOPORTE}`,
  'Contanos qué estabas haciendo y, si podés, mandanos una captura de la pantalla: nos ayuda a resolverlo más rápido.',
]);
p('Tu información es tuya: cada empresa ve únicamente sus propios datos y cada empleado solo lo que su rol permite.');
h2('Glosario');
bullets([
  '**CDC:** código de 44 dígitos que identifica una factura electrónica.',
  '**IVA:** impuesto al valor agregado (10 %, 5 % o exento). Los precios del sistema lo incluyen.',
  '**Línea de crédito:** el máximo que un cliente puede deber.',
  '**Margen:** el porcentaje que ganás sobre lo que te costó la mercadería.',
  '**SIFEN:** sistema de facturación electrónica de la DNIT.',
  '**Turno:** el período entre que abrís y cerrás la caja.',
]);

// ---------- DOCUMENTO ----------
const doc = new Document({
  creator: 'EMPREMAS', title: 'EMPREMAS — Manual de usuario', description: VERSION,
  features: { updateFields: true },
  styles: {
    default: { document: { run: { font: FUENTE, size: 22 } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 36, bold: true, font: FUENTE, color: NAVY }, paragraph: { spacing: { before: 240, after: 200 }, outlineLevel: 0 } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 27, bold: true, font: FUENTE, color: NAVY }, paragraph: { spacing: { before: 260, after: 100 }, outlineLevel: 1 } },
    ],
  },
  numbering: { config: [
    { reference: 'vinetas', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 500, hanging: 280 } }, run: { color: ORANGE, bold: true } } }] },
    ...numberings,
  ] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1300, bottom: 1200, left: 1250, right: 1250 } } },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: 'EMPREMAS · Manual de usuario', font: FUENTE, size: 18, color: GRIS })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Página ', font: FUENTE, size: 18, color: GRIS }), new TextRun({ children: [PageNumber.CURRENT], font: FUENTE, size: 18, color: GRIS }), new TextRun({ text: `   ·   ${VERSION}`, font: FUENTE, size: 18, color: GRIS })] })] }) },
    children: body,
  }],
});

const RUTA_MD = process.argv[3] || path.join(__dirname, '..', '..', 'src', 'ayuda', 'manual.md');
fs.mkdirSync(path.dirname(RUTA_MD), { recursive: true });
const SALTO = String.fromCharCode(10);
const textoMd = md.join(SALTO).split(SALTO).reduce((acc, linea) => {
  if (linea === '' && acc[acc.length - 1] === '') return acc; // sin lineas en blanco repetidas
  acc.push(linea);
  return acc;
}, []).join(SALTO).trim() + SALTO;
fs.writeFileSync(RUTA_MD, textoMd);
console.log('MD', RUTA_MD);

Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(OUT, buf); console.log('OK', OUT, (buf.length / 1024).toFixed(0) + ' KB', 'figuras:', figN); });
