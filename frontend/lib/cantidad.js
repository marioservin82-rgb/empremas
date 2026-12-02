// Cantidades (stock, ventas, recetas) vienen de la base como NUMERIC(14,3),
// o sea el texto "2.000" para 2 unidades. Mostrarlas tal cual se lee como
// "dos mil": se convierten a número y se formatean sin ceros de más
// (2 -> "2", 1,5 -> "1,5", 1000 -> "1.000").
const formato = new Intl.NumberFormat("es-PY", { minimumFractionDigits: 0, maximumFractionDigits: 3 });

export function formatoCantidad(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? formato.format(n) : String(valor ?? "");
}
