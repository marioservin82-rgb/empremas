// Empresa de demostracion para las capturas del manual (datos ficticios).
const B = 'http://localhost:3001';
const call = async (m, p, b, t) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j; try { j = await r.json(); } catch { j = null; }
  if (r.status >= 400) console.log('!!', m, p, r.status, JSON.stringify(j).slice(0, 200));
  return j;
};

let tok;
const reg = await call('POST', '/api/auth/registro', { razonSocial: 'Comercial Demo S.A.', ruc: '80099001-5', nombreDueno: 'María González', email: 'demo.manual@example.com', password: 'demo1234' });
tok = reg?.token;
if (!tok) tok = (await call('POST', '/api/auth/login', { identificador: 'demo.manual@example.com', password: 'demo1234' })).token;
console.log('token ok', !!tok);
const T = tok;

const prods = [
  ['Arroz tipo 1 - 1 kg', 6500, 8500, 9000, 8000, 5, 60],
  ['Aceite de girasol 900 ml', 11000, 14500, 15500, 13800, 10, 40],
  ['Fideo tallarín 500 g', 3200, 4500, 4900, 4200, 10, 80],
  ['Azúcar blanca 1 kg', 4800, 6500, 7000, 6200, 10, 50],
  ['Gaseosa cola 2 litros', 9000, 12000, 12800, 11500, 10, 36],
  ['Yerba mate 1 kg', 16000, 21000, 22500, 20000, 10, 30],
  ['Leche entera 1 litro', 6800, 8900, 9500, 8500, 10, 48],
  ['Detergente líquido 750 ml', 9500, 13500, 14500, 12800, 10, 24],
  ['Galletitas dulces 300 g', 4200, 6000, 6500, 5700, 10, 45],
  ['Jabón de tocador', 2500, 3800, 4200, 3500, 10, 70],
];
const ids = [];
for (const [nombre, costo, contado, credito, mayor, iva, stock] of prods) {
  const r = await call('POST', '/api/productos', { nombre, unidadMedida: 'unidad', precioCosto: costo, precioContado: contado, precioCredito: credito, precioMayorista: mayor, tasaIva: iva, stock, stockMinimo: 10 }, T);
  ids.push(r?.id);
}
console.log('productos', ids.filter(Boolean).length);

const cli = [['Juan Pérez', '1234567'], ['Lucía Benítez', '2345678'], ['Carlos Ramírez', '3456789'], ['Ana Duarte', '4567890'], ['Pedro Giménez', '5678901']];
const cids = [];
for (const [nombre, documento] of cli) {
  const r = await call('POST', '/api/clientes', { nombre, documento, celular: '0981 000 000', lineaCredito: 500000 }, T);
  cids.push(r?.id);
}
const provs = [['Distribuidora Central S.A.', '80011111-2'], ['Mayorista del Este S.R.L.', '80022222-3']];
const pids = [];
for (const [nombre, documento] of provs) {
  const r = await call('POST', '/api/proveedores', { nombre, documento, telefono: '0971 111 222' }, T);
  pids.push(r?.id);
}
const cta = await call('POST', '/api/cuentas', { nombre: 'Cuenta Comercial', banco: 'Banco Familiar', tipo: 'cuenta_corriente', alias: 'comercial.demo' }, T);
console.log('clientes', cids.filter(Boolean).length, 'prov', pids.filter(Boolean).length, 'cuenta', !!cta?.id);

await call('POST', '/api/turnos/abrir', { montoInicial: 200000 }, T);

// Ventas de ejemplo
const venta = (items, extra) => call('POST', '/api/ventas', { items: items.map(([i, c]) => ({ productoId: ids[i], cantidad: c })), ...extra }, T);
const efec = (m) => [{ formaPago: 'efectivo', monto: m }];
await venta([[0, 2], [1, 1]], { tipoPago: 'contado', pagos: efec(31500 + 3500) });
await venta([[4, 2], [8, 3]], { tipoPago: 'contado', pagos: efec(24000 + 18000) });
await venta([[5, 1], [6, 4]], { tipoPago: 'contado', pagos: [{ formaPago: 'transferencia', monto: 21000 + 35600, cuentaId: cta?.id }], clienteId: cids[0] });
await venta([[2, 6], [3, 2], [9, 4]], { tipoPago: 'contado', pagos: efec(27000 + 13000 + 15200) });
await venta([[7, 2], [0, 5]], { tipoPago: 'contado', pagos: [{ formaPago: 'tarjeta_debito', monto: 27000 + 42500 }], clienteId: cids[1] });
await venta([[1, 3], [5, 2]], { tipoPago: 'credito', clienteId: cids[2], diasCredito: 30 });
await venta([[4, 6], [8, 6]], { tipoPago: 'credito', clienteId: cids[3], diasCredito: 15 });
await venta([[6, 3]], { tipoPago: 'contado', pagos: efec(26700) });
console.log('ventas listas');

// Compra a proveedor (a credito) y gastos
await call('POST', '/api/compras', { proveedorId: pids[0], tipoPago: 'credito', numeroFactura: '001-001-0004521', items: [{ productoId: ids[0], cantidad: 40, precioUnitario: 6500 }, { productoId: ids[5], cantidad: 20, precioUnitario: 16000 }] }, T);
await call('POST', '/api/gastos', { categoria: 'servicios_fijos', descripcion: 'Factura de luz (noviembre)', monto: 380000, formaPago: 'efectivo', origen: 'administracion' }, T);
await call('POST', '/api/gastos', { categoria: 'otros', descripcion: 'Bolsas y artículos de limpieza', monto: 85000, formaPago: 'efectivo', origen: 'caja' }, T);
await call('POST', '/api/gastos/recurrentes', { categoria: 'servicios_fijos', descripcion: 'Luz (ANDE)', montoAproximado: 380000, diaVencimiento: 15 }, T);
await call('POST', '/api/gastos/recurrentes', { categoria: 'servicios_fijos', descripcion: 'Internet', montoAproximado: 250000, diaVencimiento: 10 }, T);
await call('POST', '/api/gastos/recurrentes', { categoria: 'servicios_fijos', descripcion: 'Agua (ESSAP)', montoAproximado: 90000, diaVencimiento: 20 }, T);
console.log('TOKEN=' + T);
