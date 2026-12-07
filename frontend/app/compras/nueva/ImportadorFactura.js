"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { useDebounced } from "@/lib/useDebounced";

const formatoGs = new Intl.NumberFormat("es-PY", { maximumFractionDigits: 2 });
const formatoPct = new Intl.NumberFormat("es-PY", { maximumFractionDigits: 1 });

const redondear = (n, decimales) => {
  const f = 10 ** decimales;
  return Math.round(n * f) / f;
};

// /api/productos devuelve snake_case; el importador (y el alta) usan camelCase.
function normalizarProducto(p) {
  return {
    id: p.id,
    nombre: p.nombre,
    codigoBarras: p.codigo_barras || p.codigoBarras || null,
    unidadMedida: p.unidad_medida || p.unidadMedida || "UN",
    precioCosto: Number(p.precio_costo ?? p.precioCosto) || 0,
    precioContado: Number(p.precio_contado ?? p.precioContado) || 0,
    precioCredito: Number(p.precio_credito ?? p.precioCredito) || 0,
    precioMayorista: Number(p.precio_mayorista ?? p.precioMayorista) || 0,
  };
}

// Costo de referencia para saber si "subio": la ultima compra de ese producto,
// y si nunca se compro, el costo que tiene cargado.
function costoReferencia(linea) {
  if (linea.ultimoCosto > 0) return linea.ultimoCosto;
  return linea.producto?.precioCosto > 0 ? linea.producto.precioCosto : null;
}

const redondeoPrecio = (n) => Math.ceil(n / 50) * 50;

// "Subir manteniendo el margen": solo si el costo subio, cada precio de venta
// sube en la misma proporcion que el costo (redondeado hacia arriba a 50 Gs).
// Nunca baja un precio. Es una sugerencia: despues se edita en cada producto.
function precioAjustado(precio, ratio) {
  return precio > 0 && ratio > 1 ? redondeoPrecio(precio * ratio) : precio;
}

function calculoLinea(l) {
  const u = Number(l.unidades) || 0;
  return {
    unidades: u,
    cantidad: redondear(l.cantidad * u, 3),
    costoUnidad: u > 0 ? redondear(l.costoNeto / u, 4) : 0,
  };
}

function BuscadorProducto({ linea, onElegir, onCrear }) {
  const [q, setQ] = useState("");
  const [resultados, setResultados] = useState([]);
  const [creando, setCreando] = useState(false);
  const [nombre, setNombre] = useState(linea.descripcion);
  const [codigoBarras, setCodigoBarras] = useState(linea.codigoBarras || "");
  const [precioContado, setPrecioContado] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");
  const qDebounced = useDebounced(q);

  useEffect(() => {
    const texto = qDebounced.trim();
    if (!texto) {
      setResultados([]);
      return;
    }
    apiFetch(`/api/productos?q=${encodeURIComponent(texto)}`)
      .then((r) => setResultados(r.slice(0, 6)))
      .catch(() => setResultados([]));
  }, [qDebounced]);

  async function crear(e) {
    e.preventDefault();
    setError("");
    setGuardando(true);
    try {
      const nuevo = await apiFetch("/api/productos", {
        method: "POST",
        body: JSON.stringify({
          nombre,
          codigoBarras: codigoBarras || undefined,
          unidadMedida: "UN",
          precioContado: Number(precioContado) || 0,
          ...([0, 5, 10].includes(linea.tasaIva) ? { tasaIva: linea.tasaIva } : {}),
        }),
      });
      onCrear(normalizarProducto(nuevo));
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  }

  if (creando) {
    return (
      <form onSubmit={crear} className="mt-2 rounded-lg border border-slate-200 bg-white p-3">
        <p className="mb-2 text-sm font-semibold text-slate-700">Producto nuevo (se vende por unidad)</p>
        <label className="mb-1 block text-xs text-slate-400">Nombre</label>
        <input
          required
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          className="mb-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-navy"
        />
        <div className="mb-2 grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Código de barras</label>
            <input
              value={codigoBarras}
              onChange={(e) => setCodigoBarras(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-navy"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Precio de venta contado (Gs)</label>
            <input
              required
              type="number"
              min="1"
              value={precioContado}
              onChange={(e) => setPrecioContado(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-navy"
            />
          </div>
        </div>
        {error && <p className="mb-2 text-xs text-red-600">{error}</p>}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setCreando(false)}
            className="rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={guardando}
            className="flex-1 rounded-lg bg-brand py-2 text-sm font-semibold text-white hover:bg-brand-light disabled:opacity-60"
          >
            {guardando ? "Creando..." : "Crear y usar"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="mt-2">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar mi producto por nombre o código..."
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-navy"
      />
      {resultados.length > 0 && (
        <div className="mt-1 flex flex-col gap-1">
          {resultados.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onElegir(normalizarProducto(p))}
              className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <span className="font-semibold">{p.nombre}</span>
              <span className="text-xs text-slate-400">{p.codigo_barras || "sin código"}</span>
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={() => setCreando(true)}
        className="mt-2 w-full rounded-lg border border-dashed border-slate-300 py-2 text-sm font-semibold text-navy hover:bg-tint"
      >
        + Crear producto nuevo con estos datos
      </button>
    </div>
  );
}

const ETIQUETA_UNIDADES = {
  vinculo: { texto: "recordado de la vez anterior", clase: "text-emerald-600" },
  producto: { texto: "de la ficha del producto", clase: "text-emerald-600" },
  descripcion: { texto: "sugerido por el nombre: verificalo", clase: "text-amber-600" },
  defecto: { texto: "completá cuántas unidades trae", clase: "text-slate-400" },
};

// Import de una factura electronica de un proveedor: CDC (consulta al SIFEN) o
// XML que mando el proveedor. Ubica los productos, convierte paquetes a unidades
// y arma las lineas de la compra; las cantidades y precios se terminan de
// ajustar en la pantalla de compra de siempre.
export default function ImportadorFactura({ onCargar }) {
  const [cdcTexto, setCdcTexto] = useState("");
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState("");
  const [datos, setDatos] = useState(null);
  const [lineas, setLineas] = useState([]);
  const [modoPrecios, setModoPrecios] = useState("mantener");
  const [aplicando, setAplicando] = useState(false);

  async function importar(cuerpo) {
    setError("");
    setCargando(true);
    try {
      const r = await apiFetch("/api/compras/importar-factura", { method: "POST", body: JSON.stringify(cuerpo) });
      setDatos(r);
      setLineas(r.items.map((it) => ({ ...it, unidades: String(it.unidadesPorPaquete), quitada: false })));
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  }

  function buscarPorCdc(e) {
    e.preventDefault();
    // Acepta los 44 digitos pegados con espacios, o el link completo del QR.
    const limpio = cdcTexto.replace(/[\s-]/g, "");
    const cdc = /\d{44}/.exec(limpio)?.[0];
    if (!cdc) {
      setError("El CDC tiene 44 dígitos. Copialo de la factura (abajo, donde dice CDC) o pegá el link del QR.");
      return;
    }
    importar({ cdc });
  }

  async function subirXml(e) {
    const archivo = e.target.files?.[0];
    e.target.value = "";
    if (!archivo) return;
    importar({ xml: await archivo.text() });
  }

  function actualizarLinea(indice, cambios) {
    setLineas((actual) => actual.map((l) => (l.indice === indice ? { ...l, ...cambios } : l)));
  }

  function cancelar() {
    setDatos(null);
    setLineas([]);
    setError("");
  }

  const activas = lineas.filter((l) => !l.quitada);
  const listas = activas.length > 0 && activas.every((l) => l.producto && Number(l.unidades) > 0);
  const totalCargado = activas.reduce((s, l) => s + l.totalLinea, 0);

  async function cargarALaCompra() {
    setError("");
    setAplicando(true);
    try {
      let proveedor = datos.proveedor;
      if (!proveedor) {
        proveedor = await apiFetch("/api/proveedores", {
          method: "POST",
          body: JSON.stringify({ nombre: datos.factura.emisor.razonSocial, documento: datos.factura.emisor.documento }),
        });
      }

      // Un mismo producto en dos lineas: se suman las cantidades y el costo
      // queda ponderado; los dos codigos del proveedor se recuerdan.
      const porProducto = new Map();
      for (const l of activas) {
        const { unidades, cantidad, costoUnidad } = calculoLinea(l);
        const p = l.producto;
        const referencia = costoReferencia(l);
        const ratio = modoPrecios === "subir" && referencia ? costoUnidad / referencia : 1;
        const vinculo = { codigoProveedor: l.clave, descripcionProveedor: l.descripcion, unidadesPorPaquete: unidades };
        const existente = porProducto.get(p.id);
        if (existente) {
          const total = existente.cantidad + cantidad;
          existente.precioUnitario = redondear((existente.precioUnitario * existente.cantidad + costoUnidad * cantidad) / total, 4);
          existente.cantidad = redondear(total, 3);
          existente.vinculos.push(vinculo);
          continue;
        }
        porProducto.set(p.id, {
          productoId: p.id,
          nombre: p.nombre,
          unidadMedida: p.unidadMedida,
          cantidad,
          precioUnitario: costoUnidad,
          precioContado: precioAjustado(p.precioContado, ratio),
          precioCredito: precioAjustado(p.precioCredito, ratio),
          precioMayorista: precioAjustado(p.precioMayorista, ratio),
          unidadCompra: null,
          equivalenciaUnidadCompra: null,
          cantidadUnidadCompra: "",
          recienCreado: !!l.recienCreado,
          vinculos: [vinculo],
          importado: {
            descripcion: l.descripcion,
            codigo: l.codigo,
            cantidadFactura: l.cantidad,
            costoFactura: l.costoNeto,
            unidadesPorPaquete: unidades,
            subio: referencia ? costoUnidad > referencia * 1.0005 : false,
          },
        });
      }

      onCargar({
        proveedor,
        fechaCompra: datos.factura.fechaEmision,
        timbrado: datos.factura.timbrado || "",
        numeroFactura: datos.factura.numero,
        cdc: datos.factura.cdc,
        resumen: {
          numero: datos.factura.numero,
          emisor: datos.factura.emisor.razonSocial,
          condicion: datos.factura.condicion,
          total: datos.factura.totales.total,
          fuente: datos.fuente,
          precios: modoPrecios,
        },
        items: [...porProducto.values()],
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setAplicando(false);
    }
  }

  const caja = "mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200";

  if (!datos) {
    return (
      <div className={caja}>
        <p className="mb-1 font-semibold text-slate-700">Cargar desde una factura electrónica</p>
        <p className="mb-3 text-sm text-slate-500">
          Pegá el CDC de la factura del proveedor (los 44 dígitos que figuran en la factura) y se cargan solos los productos,
          cantidades y costos.
        </p>
        <form onSubmit={buscarPorCdc} className="flex gap-2">
          <input
            value={cdcTexto}
            onChange={(e) => setCdcTexto(e.target.value)}
            placeholder="CDC de 44 dígitos"
            inputMode="numeric"
            className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
          />
          <button
            type="submit"
            disabled={cargando || !cdcTexto.trim()}
            className="shrink-0 rounded-xl bg-navy px-5 py-3 font-semibold text-white hover:bg-navy-2 disabled:opacity-50"
          >
            {cargando ? "Buscando…" : "Buscar"}
          </button>
        </form>
        <label className="mt-3 block cursor-pointer text-sm font-semibold text-navy hover:text-brand">
          …o subir el XML que te mandó el proveedor
          <input type="file" accept=".xml,text/xml,application/xml" onChange={subirXml} className="hidden" />
        </label>
        {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </div>
    );
  }

  const f = datos.factura;
  const diferencia = redondear(totalCargado - f.totales.total, 2);
  const mostrarDiferencia = activas.length === lineas.length && Math.abs(diferencia) > 1;

  return (
    <div className={caja}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-slate-800">{f.emisor.razonSocial}</p>
          <p className="text-sm text-slate-500">
            Factura {f.numero} · {f.fechaEmision.split("-").reverse().join("/")} · {f.condicion === "credito" ? "Crédito" : "Contado"} ·
            Total Gs {formatoGs.format(f.totales.total)}
          </p>
          <p className="text-xs text-slate-400">
            Emitida a: {f.receptor.razonSocial || "—"} {f.receptor.documento ? `(${f.receptor.documento})` : ""}
          </p>
        </div>
        <button onClick={cancelar} className="shrink-0 text-sm font-medium text-navy hover:text-brand">
          Cambiar
        </button>
      </div>

      {datos.fuente === "xml" ? (
        <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Leída del archivo XML: no se verificó con el SIFEN. Revisá que sea la factura correcta.
        </p>
      ) : (
        <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">Factura verificada en el SIFEN.</p>
      )}

      {datos.yaCargada && (
        <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
          Esta factura ya está cargada como compra (fecha {datos.yaCargada.fecha.split("-").reverse().join("/")}). No se puede cargar dos
          veces; si fue un error, anulá esa compra primero.
        </p>
      )}

      {datos.proveedor ? (
        <p className="mb-3 text-sm text-slate-600">
          Proveedor: <b>{datos.proveedor.nombre}</b>
        </p>
      ) : (
        <p className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
          Este proveedor todavía no está cargado: se va a crear como <b>{f.emisor.razonSocial}</b> (RUC {f.emisor.documento}).
        </p>
      )}

      <div className="flex flex-col gap-3">
        {lineas.map((l) => {
          if (l.quitada) {
            return (
              <div key={l.indice} className="flex items-center justify-between rounded-xl border border-dashed border-slate-200 px-4 py-2 text-sm text-slate-400">
                <span className="line-through">{l.descripcion}</span>
                <button onClick={() => actualizarLinea(l.indice, { quitada: false })} className="font-semibold text-navy">
                  Volver a incluir
                </button>
              </div>
            );
          }
          const c = calculoLinea(l);
          const referencia = costoReferencia(l);
          const variacion = referencia && c.costoUnidad > 0 ? ((c.costoUnidad - referencia) / referencia) * 100 : null;
          const etiqueta = ETIQUETA_UNIDADES[l.unidadesOrigen] || ETIQUETA_UNIDADES.defecto;
          return (
            <div key={l.indice} className="rounded-xl border border-slate-200 p-4">
              <div className="mb-2 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-800">{l.descripcion}</p>
                  <p className="text-xs text-slate-400">
                    {l.codigo ? `Cód. ${l.codigo}` : ""}
                    {l.codigo && l.codigoBarras ? " · " : ""}
                    {l.codigoBarras ? `Barras ${l.codigoBarras}` : ""}
                  </p>
                  <p className="mt-1 text-sm text-slate-600">
                    Factura: {formatoGs.format(l.cantidad)} {l.unidadMedida || "un."} × Gs {formatoGs.format(l.costoNeto)}
                    {l.descuento > 0 && <span className="text-slate-400"> (ya con Gs {formatoGs.format(l.descuento)} de descuento)</span>}
                  </p>
                </div>
                <button onClick={() => actualizarLinea(l.indice, { quitada: true })} className="text-red-500 hover:text-red-700" title="No cargar esta línea">
                  ✕
                </button>
              </div>

              {l.producto ? (
                <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      <span className="text-emerald-600">✔</span> <b>{l.producto.nombre}</b>
                      <span className="ml-1 text-xs text-slate-400">
                        {l.origen === "vinculo" ? "· recordado" : l.origen === "codigo_barras" ? "· por código de barras" : ""}
                      </span>
                    </span>
                    <button
                      onClick={() => actualizarLinea(l.indice, { producto: null, origen: null, ultimoCosto: null, recienCreado: false })}
                      className="shrink-0 text-xs font-semibold text-navy hover:text-brand"
                    >
                      Cambiar
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-semibold text-amber-700">No encontré este producto en tu stock: elegilo o creálo.</p>
                  <BuscadorProducto
                    linea={l}
                    onElegir={(p) => actualizarLinea(l.indice, { producto: p, origen: null })}
                    onCrear={(p) => actualizarLinea(l.indice, { producto: p, origen: null, recienCreado: true })}
                  />
                </div>
              )}

              {l.producto && (
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Unidades por paquete</label>
                    <input
                      type="number"
                      min="0.001"
                      step="any"
                      value={l.unidades}
                      onChange={(e) => actualizarLinea(l.indice, { unidades: e.target.value, unidadesOrigen: "defecto" })}
                      className={`w-24 rounded-lg border px-2 py-2 text-center ${c.unidades > 0 ? "border-slate-300" : "border-red-400 bg-red-50"}`}
                    />
                    <p className={`mt-1 text-xs ${etiqueta.clase}`}>{etiqueta.texto}</p>
                  </div>
                  <div className="pb-5 text-sm text-slate-700">
                    = <b>{formatoGs.format(c.cantidad)}</b> {l.producto.unidadMedida} a <b>Gs {formatoGs.format(c.costoUnidad)}</b> c/u
                    {variacion !== null && Math.abs(variacion) >= 0.05 && (
                      <span className={`ml-2 text-xs font-semibold ${variacion > 0 ? "text-red-600" : "text-green-700"}`}>
                        {variacion > 0 ? "▲ subió" : "▼ bajó"} {formatoPct.format(Math.abs(variacion))} %
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-4 rounded-xl bg-tint p-4">
        <p className="mb-2 text-sm font-semibold text-navy">Precios de venta cuando el costo sube</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {[
            { valor: "mantener", titulo: "Mantener mis precios", detalle: "No toco ningún precio de venta. Los ajustás vos después." },
            {
              valor: "subir",
              titulo: "Subir manteniendo el margen",
              detalle: "Si el costo subió, sube el precio en la misma proporción (a múltiplos de 50 Gs). Nunca baja un precio.",
            },
          ].map((o) => (
            <button
              key={o.valor}
              type="button"
              onClick={() => setModoPrecios(o.valor)}
              className={`flex-1 rounded-xl border p-3 text-left text-sm transition ${
                modoPrecios === o.valor ? "border-navy bg-white shadow" : "border-transparent bg-white/60 hover:bg-white"
              }`}
            >
              <span className="block font-semibold text-slate-800">
                {modoPrecios === o.valor ? "● " : "○ "}
                {o.titulo}
              </span>
              <span className="block text-xs text-slate-500">{o.detalle}</span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">Es solo una sugerencia: en la pantalla siguiente podés cambiar cualquier precio.</p>
      </div>

      {mostrarDiferencia && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Las líneas suman Gs {formatoGs.format(totalCargado)} y la factura dice Gs {formatoGs.format(f.totales.total)}.
        </p>
      )}
      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <button
        type="button"
        onClick={cargarALaCompra}
        disabled={!listas || aplicando || !!datos.yaCargada}
        className="mt-4 w-full rounded-xl bg-brand py-3 text-lg font-semibold text-white transition hover:bg-brand-light disabled:opacity-50"
      >
        {aplicando ? "Cargando…" : "Cargar a la compra"}
      </button>
      {!listas && activas.length > 0 && (
        <p className="mt-2 text-center text-xs text-slate-400">Falta ubicar algún producto o completar las unidades por paquete.</p>
      )}
    </div>
  );
}
