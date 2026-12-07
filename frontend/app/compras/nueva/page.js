"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import { useDebounced } from "@/lib/useDebounced";
import { avanzarConEnter } from "@/lib/avanzarConEnter";
import CampoCantidad from "@/components/CampoCantidad";
import SelectorCuenta from "@/components/SelectorCuenta";
import ImportadorFactura from "./ImportadorFactura";
import { useCuentasPago, nombreDeCuenta } from "@/lib/cuentasPago";

const formatoGs = new Intl.NumberFormat("es-PY");

const FORMAS_PAGO = [
  { valor: "efectivo", etiqueta: "Efectivo" },
  { valor: "transferencia", etiqueta: "Transferencia" },
  { valor: "tarjeta_credito", etiqueta: "Tarjeta de crédito" },
  { valor: "tarjeta_debito", etiqueta: "Tarjeta de débito" },
];

const ETIQUETA_FORMA_PAGO = Object.fromEntries(FORMAS_PAGO.map((f) => [f.valor, f.etiqueta]));

function hoyISO() {
  return new Date().toISOString().slice(0, 10);
}

const formatoPct = new Intl.NumberFormat("es-PY", { maximumFractionDigits: 1 });

// Cuanto cambio el costo que se esta cargando respecto de una compra anterior.
function textoVariacion(actual, referencia) {
  if (!(actual > 0) || !(referencia > 0)) return null;
  const pct = ((actual - referencia) / referencia) * 100;
  if (Math.abs(pct) < 0.05) return { texto: "= igual", clase: "font-semibold text-slate-500" };
  const n = formatoPct.format(Math.abs(pct));
  return pct > 0
    ? { texto: `▲ subió ${n} %`, clase: "font-semibold text-red-600" }
    : { texto: `▼ bajó ${n} %`, clase: "font-semibold text-green-700" };
}

function fechaCorta(iso) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

function haceDias(iso) {
  const dias = Math.round((Date.now() - new Date(`${iso}T12:00:00`).getTime()) / 86400000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  return `hace ${dias} días`;
}

// Ultimo precio pagado por este producto (y a este proveedor), para ver al
// cargar la compra si subio o bajo. `datos` viene de /api/compras/ultimos-precios.
function UltimaCompra({ item, datos, hayProveedor, onUsar }) {
  if (!datos) return null;
  const u = datos.ultima;
  if (!u) {
    return <p className="mb-3 text-xs text-slate-400">Primera compra registrada de este producto: no hay precio anterior para comparar.</p>;
  }
  const v = textoVariacion(item.precioUnitario, u.precio);
  const p = datos.delProveedor;
  const otroProveedor = hayProveedor && p && p.proveedorId !== u.proveedorId;
  const vProv = otroProveedor ? textoVariacion(item.precioUnitario, p.precio) : null;
  const boton = "font-semibold text-navy underline hover:text-brand";
  return (
    <div className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          Última compra: <b className="text-slate-800">Gs {formatoGs.format(u.precio)}</b> · {haceDias(u.fecha)} ({fechaCorta(u.fecha)}) ·{" "}
          {u.proveedorNombre}
          {datos.anterior && <span className="text-slate-400"> · antes Gs {formatoGs.format(datos.anterior.precio)}</span>}
        </span>
        {v && <span className={v.clase}>{v.texto}</span>}
      </div>
      {item.precioUnitario !== u.precio && (
        <button type="button" onClick={() => onUsar(u.precio)} className={`mt-1 ${boton}`}>
          Usar el precio de la última compra
        </button>
      )}
      {otroProveedor && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
          <span>
            A <b>{p.proveedorNombre}</b> la última vez: <b className="text-slate-800">Gs {formatoGs.format(p.precio)}</b> ({fechaCorta(p.fecha)})
          </span>
          {vProv && <span className={vProv.clase}>{vProv.texto}</span>}
        </div>
      )}
      {hayProveedor && !p && (
        <p className="mt-2 border-t border-slate-200 pt-2 text-slate-400">Todavía no le compraste este producto a este proveedor.</p>
      )}
    </div>
  );
}

function margen(costo, precioVenta) {
  if (!(costo > 0)) return null;
  return Math.round(((precioVenta - costo) / costo) * 100);
}

// Un precio de venta cargado (> 0) que quede por debajo del costo de esta
// compra casi siempre es un error de tipeo. Un precio en 0 = "sin configurar",
// no cuenta. El mayorista no se controla acá a proposito (vender al costo al
// por mayor puede ser deliberado).
function precioBajoCosto(costo, precioVenta) {
  return costo > 0 && precioVenta > 0 && precioVenta < costo;
}

function itemTienePrecioBajoCosto(i) {
  return (
    precioBajoCosto(i.precioUnitario, i.precioContado) ||
    precioBajoCosto(i.precioUnitario, i.precioCredito)
  );
}

export default function NuevaCompra() {
  const router = useRouter();
  const [listo, setListo] = useState(false);

  const [busquedaProveedor, setBusquedaProveedor] = useState("");
  const [resultadosProveedor, setResultadosProveedor] = useState([]);
  const [proveedor, setProveedor] = useState(null);
  const [creandoProveedorRapido, setCreandoProveedorRapido] = useState(false);
  const [nuevoProveedorNombre, setNuevoProveedorNombre] = useState("");
  const [nuevoProveedorDocumento, setNuevoProveedorDocumento] = useState("");
  const [nuevoProveedorTelefono, setNuevoProveedorTelefono] = useState("");
  const [sifenConfigurado, setSifenConfigurado] = useState(false);
  const [buscandoRucProv, setBuscandoRucProv] = useState(false);
  const [avisoRucProv, setAvisoRucProv] = useState("");
  const [creandoProveedor, setCreandoProveedor] = useState(false);

  const [fechaCompra, setFechaCompra] = useState(hoyISO());
  const [timbrado, setTimbrado] = useState("");
  const [numeroFactura, setNumeroFactura] = useState("");
  // Compra ya cargada con ese numero de factura de este proveedor: { fecha, total } o null.
  const [facturaRepetida, setFacturaRepetida] = useState(null);

  const [busquedaProducto, setBusquedaProducto] = useState("");
  const [resultadosProducto, setResultadosProducto] = useState([]);
  const [carrito, setCarrito] = useState([]);
  const [creandoProductoRapido, setCreandoProductoRapido] = useState(false);
  const [nuevoProductoNombre, setNuevoProductoNombre] = useState("");
  const [nuevoProductoCodigoBarras, setNuevoProductoCodigoBarras] = useState("");
  const [nuevoProductoUnidadMedida, setNuevoProductoUnidadMedida] = useState("unidad");
  const [nuevoProductoPrecioContado, setNuevoProductoPrecioContado] = useState("");
  const [creandoProducto, setCreandoProducto] = useState(false);

  const [pagos, setPagos] = useState([]);
  const [nuevoPagoForma, setNuevoPagoForma] = useState("");
  const [nuevoPagoMonto, setNuevoPagoMonto] = useState("");
  const [nuevoPagoOrigen, setNuevoPagoOrigen] = useState("administracion");
  const { cuentas, principalId } = useCuentasPago();
  const [nuevoPagoCuenta, setNuevoPagoCuenta] = useState("");
  const [nuevoPagoNro, setNuevoPagoNro] = useState("");
  const [hayTurnoAbierto, setHayTurnoAbierto] = useState(false);

  const [error, setError] = useState("");
  const [exito, setExito] = useState("");
  const [ultimaCompraId, setUltimaCompraId] = useState(null);
  const [enviando, setEnviando] = useState(false);

  // Compra cargada desde una factura electronica del proveedor (ver ImportadorFactura).
  const [importada, setImportada] = useState(null);

  const [margenHabilitado, setMargenHabilitado] = useState(false);
  const [recomendaciones, setRecomendaciones] = useState({});
  // Ultimo precio pagado por cada producto del carrito (ver UltimaCompra).
  const [ultimosPrecios, setUltimosPrecios] = useState({});
  const idsCarrito = carrito.slice(0, 100).map((i) => i.productoId).join(",");
  useEffect(() => {
    if (!idsCarrito) return;
    const q = new URLSearchParams({ productoIds: idsCarrito });
    if (proveedor?.id) q.set("proveedorId", proveedor.id);
    apiFetch(`/api/compras/ultimos-precios?${q.toString()}`)
      .then((r) => setUltimosPrecios((actual) => ({ ...actual, ...r })))
      .catch(() => {
        // Es solo una referencia: si falla, la compra se carga igual.
      });
  }, [idsCarrito, proveedor?.id]);

  useEffect(() => {
    if (!localStorage.getItem("empremas_token")) {
      router.push("/");
      return;
    }
    setListo(true);
    apiFetch("/api/turnos/actual")
      .then((t) => {
        const abierto = !!t;
        setHayTurnoAbierto(abierto);
        setNuevoPagoOrigen(abierto ? "caja" : "administracion");
      })
      .catch(() => {});
    apiFetch("/api/empresas/sifen")
      .then((c) => setSifenConfigurado(!!c.configurado && c.via === "conector"))
      .catch(() => {});
    apiFetch("/api/empresas/actual")
      .then((e) => setMargenHabilitado(!!e.recomendacion_margen_habilitada))
      .catch(() => {});
  }, [router]);

  async function cargarRecomendacion(productoId) {
    try {
      const r = await apiFetch(`/api/productos/${productoId}/recomendacion-margen`);
      setRecomendaciones((actual) => ({ ...actual, [productoId]: r }));
    } catch {
      // Silencioso a proposito: es solo una sugerencia, nunca debe romper
      // la carga de la compra si falla.
    }
  }

  async function elegirRotacionManual(productoId, categoria) {
    try {
      await apiFetch(`/api/productos/${productoId}`, {
        method: "PATCH",
        body: JSON.stringify({ categoriaRotacionManual: categoria }),
      });
      cargarRecomendacion(productoId);
    } catch (err) {
      setError(err.message);
    }
  }

  async function buscarRucProveedorRapido() {
    const numero = (nuevoProveedorDocumento || "").trim();
    if (!numero) return;
    setBuscandoRucProv(true);
    setAvisoRucProv("");
    setError("");
    try {
      const r = await apiFetch(`/api/proveedores/consultar-ruc?numero=${encodeURIComponent(numero)}`);
      if (r.encontrado) {
        setNuevoProveedorNombre(r.razonSocial || nuevoProveedorNombre);
        if (r.documento) setNuevoProveedorDocumento(r.documento);
        setAvisoRucProv(`${r.razonSocial}${r.estado ? ` · ${r.estado}` : ""}`);
      } else {
        setAvisoRucProv("No figura en el padrón de la DNIT — cargá el nombre a mano.");
      }
    } catch (err) {
      setAvisoRucProv(err.message);
    } finally {
      setBuscandoRucProv(false);
    }
  }

  async function ejecutarBusquedaProveedor(q) {
    if (!q) {
      setResultadosProveedor([]);
      return;
    }
    try {
      setResultadosProveedor(await apiFetch(`/api/proveedores?q=${encodeURIComponent(q)}`));
    } catch (err) {
      setError(err.message);
    }
  }

  function buscarProveedor(e) {
    e.preventDefault();
    ejecutarBusquedaProveedor(busquedaProveedor);
  }

  const busquedaProveedorDebounced = useDebounced(busquedaProveedor);
  useEffect(() => {
    ejecutarBusquedaProveedor(busquedaProveedorDebounced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busquedaProveedorDebounced]);

  function seleccionarProveedor(p) {
    setProveedor(p);
    setResultadosProveedor([]);
    setBusquedaProveedor("");
    setExito("");
    setCreandoProveedorRapido(false);
  }

  function abrirProveedorRapido() {
    setCreandoProveedorRapido(true);
    setNuevoProveedorNombre(busquedaProveedor);
    setNuevoProveedorDocumento("");
    setNuevoProveedorTelefono("");
  }

  async function crearProveedorRapido(e) {
    e.preventDefault();
    setError("");
    setCreandoProveedor(true);
    try {
      const nuevo = await apiFetch("/api/proveedores", {
        method: "POST",
        body: JSON.stringify({
          nombre: nuevoProveedorNombre,
          documento: nuevoProveedorDocumento || undefined,
          telefono: nuevoProveedorTelefono || undefined,
        }),
      });
      seleccionarProveedor(nuevo);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreandoProveedor(false);
    }
  }

  // Evita agregar el mismo codigo dos veces cuando la busqueda automatica
  // (mientras se escribe/escanea) y el envio del formulario (Enter) llegan
  // a dispararse los dos para el mismo escaneo.
  const codigoYaAgregadoRef = useRef(null);

  async function ejecutarBusquedaProducto(qCrudo) {
    // trim(): algunos lectores de código de barras mandan un salto de
    // línea o espacio de más al final - sin esto, el código nunca
    // coincide exacto contra lo guardado. El chequeo de código exacto va
    // ACÁ (no solo al enviar el formulario) para que dispare también con
    // la búsqueda automática mientras se escribe/escanea - si dependiera
    // solo del Enter, un lector configurado para no mandar un Enter real
    // (algunos mandan el salto de línea como caracter de texto) dejaría
    // el producto encontrado en la lista pero nunca lo cargaría solo.
    const q = qCrudo.trim();
    if (!q) {
      codigoYaAgregadoRef.current = null;
      setResultadosProducto([]);
      return;
    }
    try {
      const resultado = await apiFetch(`/api/productos?q=${encodeURIComponent(q)}`);
      const porCodigoExacto = resultado.filter((p) => p.codigo_barras === q);
      if (porCodigoExacto.length === 1) {
        if (codigoYaAgregadoRef.current === q) return;
        codigoYaAgregadoRef.current = q;
        agregarAlCarrito(porCodigoExacto[0]);
        setResultadosProducto([]);
        setBusquedaProducto("");
      } else {
        setResultadosProducto(resultado);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  function buscarProducto(e) {
    e.preventDefault();
    ejecutarBusquedaProducto(busquedaProducto);
  }

  const busquedaProductoDebounced = useDebounced(busquedaProducto);
  useEffect(() => {
    ejecutarBusquedaProducto(busquedaProductoDebounced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busquedaProductoDebounced]);

  function agregarAlCarrito(p, { recienCreado = false } = {}) {
    setCarrito((actual) => {
      if (actual.find((i) => i.productoId === p.id)) return actual;
      return [
        {
          productoId: p.id,
          nombre: p.nombre,
          unidadMedida: p.unidad_medida,
          cantidad: 1,
          precioUnitario: Number(p.precio_costo) || 0,
          precioContado: Number(p.precio_contado) || 0,
          precioCredito: Number(p.precio_credito) || 0,
          precioMayorista: Number(p.precio_mayorista) || 0,
          unidadCompra: p.unidad_compra || null,
          equivalenciaUnidadCompra: p.equivalencia_unidad_compra ? Number(p.equivalencia_unidad_compra) : null,
          cantidadUnidadCompra: "",
          // El alta rápida solo carga nombre/código/unidad/precio contado -
          // sin esto, ese producto queda para siempre sin IVA/stock mínimo
          // real sin que nadie se entere (hallazgo de la auditoría de
          // usabilidad). Se avisa en el carrito con link directo a completarlo.
          recienCreado,
        },
        ...actual,
      ];
    });
    setResultadosProducto([]);
    setBusquedaProducto("");
    if (margenHabilitado) cargarRecomendacion(p.id);
  }

  // Recibe del importador el proveedor, los datos de la factura y las lineas ya
  // convertidas a unidades; desde aca se edita todo como una compra normal.
  function cargarDesdeFactura(r) {
    setProveedor(r.proveedor);
    setResultadosProveedor([]);
    setFechaCompra(r.fechaCompra || hoyISO());
    setTimbrado(r.timbrado);
    setNumeroFactura(r.numeroFactura);
    setCarrito(r.items);
    setImportada({ ...r.resumen, cdc: r.cdc, proveedorId: r.proveedor.id });
    setExito("");
    setError("");
    if (margenHabilitado) r.items.forEach((i) => cargarRecomendacion(i.productoId));
  }

  function abrirProductoRapido() {
    setCreandoProductoRapido(true);
    setNuevoProductoNombre(busquedaProducto);
    setNuevoProductoCodigoBarras("");
    setNuevoProductoUnidadMedida("unidad");
    setNuevoProductoPrecioContado("");
  }

  async function crearProductoRapido(e) {
    e.preventDefault();
    setError("");
    setCreandoProducto(true);
    try {
      const nuevo = await apiFetch("/api/productos", {
        method: "POST",
        body: JSON.stringify({
          nombre: nuevoProductoNombre,
          codigoBarras: nuevoProductoCodigoBarras || undefined,
          unidadMedida: nuevoProductoUnidadMedida,
          precioContado: Number(nuevoProductoPrecioContado) || 0,
        }),
      });
      agregarAlCarrito(nuevo, { recienCreado: true });
      setCreandoProductoRapido(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreandoProducto(false);
    }
  }

  function actualizarItem(productoId, campo, valor) {
    setCarrito((actual) => actual.map((i) => (i.productoId === productoId ? { ...i, [campo]: valor } : i)));
  }

  // Ayuda de carga (modulo de Produccion): si el insumo se compra en una
  // unidad distinta a la que se consume (ej. "bolsa" vs "kg"), cargar
  // "cuantas bolsas" calcula sola la cantidad real (unidad base) que va
  // al item - nunca cambia el payload que ya se manda, solo autocompleta
  // el campo cantidad.
  function actualizarCantidadPorUnidadCompra(productoId, cantidadUnidadCompra) {
    setCarrito((actual) =>
      actual.map((i) =>
        i.productoId === productoId
          ? {
              ...i,
              cantidadUnidadCompra,
              cantidad: cantidadUnidadCompra * (i.equivalenciaUnidadCompra || 0),
            }
          : i
      )
    );
  }

  function quitarDelCarrito(productoId) {
    setCarrito((actual) => actual.filter((i) => i.productoId !== productoId));
  }

  // A 2 decimales: con costos por unidad de un paquete (ej. 16.340 / 6) la suma
  // trae decimales de mas que no tienen sentido en guaranies.
  const sumaItems = Math.round(carrito.reduce((acumulado, i) => acumulado + i.cantidad * i.precioUnitario, 0) * 100) / 100;
  // Compra cargada desde una factura electronica: si la suma difiere de lo que
  // dice la factura por menos de 1 Gs (redondeo del costo por unidad), el total
  // es exactamente el de la factura. El backend aplica la misma regla.
  const totalFacturaAjustable =
    importada && proveedor && proveedor.id === importada.proveedorId && Math.abs(sumaItems - Number(importada.total)) < 1
      ? Number(importada.total)
      : null;
  const total = totalFacturaAjustable ?? sumaItems;
  const totalPagado = pagos.reduce((acumulado, p) => acumulado + Number(p.monto), 0);
  const restante = total - totalPagado;

  function elegirFormaNuevoPago(valor) {
    setNuevoPagoForma(valor);
    setNuevoPagoMonto(String(Math.max(restante, 0)));
    setNuevoPagoCuenta(valor === "transferencia" ? principalId : "");
    setNuevoPagoNro("");
  }

  // Con cuentas cargadas, una transferencia no se puede agregar sin elegir cuenta.
  const faltaCuenta = nuevoPagoForma === "transferencia" && cuentas.length > 0 && !nuevoPagoCuenta;

  function agregarPago() {
    if (!nuevoPagoForma || !(Number(nuevoPagoMonto) > 0) || faltaCuenta) return;
    const pago = { formaPago: nuevoPagoForma, monto: Number(nuevoPagoMonto) };
    if (nuevoPagoForma === "efectivo") pago.origen = nuevoPagoOrigen;
    if (nuevoPagoForma === "transferencia") {
      if (nuevoPagoCuenta) pago.cuentaId = nuevoPagoCuenta;
      if (nuevoPagoNro.trim()) pago.nroOperacion = nuevoPagoNro.trim();
    }
    setPagos((actual) => [...actual, pago]);
    setNuevoPagoForma("");
    setNuevoPagoMonto("");
    setNuevoPagoCuenta("");
    setNuevoPagoNro("");
  }

  function quitarPago(indice) {
    setPagos((actual) => actual.filter((_, i) => i !== indice));
  }

  const carritoValido = carrito.every((i) => i.cantidad > 0 && i.precioUnitario >= 0);
  const itemsBajoCosto = carrito.filter(itemTienePrecioBajoCosto);
  const hayPreciosBajoCosto = itemsBajoCosto.length > 0;
  const puedeConfirmarCredito =
    proveedor && carrito.length > 0 && carritoValido && !hayPreciosBajoCosto;
  const puedeConfirmarContado = puedeConfirmarCredito && pagos.length > 0 && restante === 0;

  // Aviso apenas se escribe el numero: ¿esa factura de ese proveedor ya esta cargada?
  const numeroFacturaDebounced = useDebounced(numeroFactura);
  useEffect(() => {
    const digitos = numeroFacturaDebounced.replace(/\D/g, "");
    if (!proveedor?.id || digitos.length < 4) {
      setFacturaRepetida(null);
      return;
    }
    let vigente = true;
    apiFetch(
      `/api/compras/verificar-factura?proveedorId=${proveedor.id}&numeroFactura=${encodeURIComponent(numeroFacturaDebounced)}`
    )
      .then((d) => vigente && setFacturaRepetida(d.repetida))
      .catch(() => vigente && setFacturaRepetida(null));
    return () => {
      vigente = false;
    };
  }, [proveedor?.id, numeroFacturaDebounced]);

  async function confirmarCompra(tipoPago, confirmarFacturaRepetida = false) {
    setError("");
    setEnviando(true);
    try {
      const compra = await apiFetch("/api/compras", {
        method: "POST",
        body: JSON.stringify({
          proveedorId: proveedor.id,
          tipoPago,
          fechaCompra,
          timbrado: timbrado || null,
          numeroFactura: numeroFactura || null,
          confirmarFacturaRepetida: confirmarFacturaRepetida || undefined,
          pagos: tipoPago === "contado" ? pagos : [],
          // Solo si el proveedor sigue siendo el de la factura importada.
          cdc: importada && proveedor.id === importada.proveedorId ? importada.cdc : undefined,
          totalFactura: totalFacturaAjustable ?? undefined,
          items: carrito.map((i) => ({
            productoId: i.productoId,
            cantidad: i.cantidad,
            precioUnitario: i.precioUnitario,
            vinculos: importada && proveedor.id === importada.proveedorId ? i.vinculos : undefined,
            precioContado: i.precioContado,
            precioCredito: i.precioCredito,
            precioMayorista: i.precioMayorista,
          })),
        }),
      });
      setExito(`Compra registrada — total Gs ${formatoGs.format(compra.total)}`);
      setUltimaCompraId(compra.id);
      setCarrito([]);
      setProveedor(null);
      setPagos([]);
      setFechaCompra(hoyISO());
      setTimbrado("");
      setNumeroFactura("");
      setImportada(null);
      setFacturaRepetida(null);
    } catch (err) {
      if (err.datos?.facturaRepetida) {
        // Misma factura ya cargada: se pregunta antes de duplicarla.
        setEnviando(false);
        if (window.confirm(`${err.message}\n\nSi la cargás de nuevo se duplica el stock y la deuda.\n\n¿Querés cargarla igual?`)) {
          return await confirmarCompra(tipoPago, true);
        }
        return;
      }
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  }

  if (!listo) return null;

  const campoPrecio =
    "w-24 rounded-lg border border-slate-300 px-2 py-2 text-right text-sm outline-none focus:border-navy";

  return (
    <main className="flex flex-1 flex-col items-center p-6">
      <div className="w-full max-w-2xl">
        <div className="py-6">
          <Link href="/proveedores" className="text-sm font-medium text-slate-500 hover:text-slate-700">
            ← Volver
          </Link>
          <h1 className="text-2xl font-bold text-navy">Registrar compra</h1>
        </div>

        {carrito.length > 0 && (
          <div className="sticky top-0 z-30 mb-4 flex items-center justify-between rounded-2xl border border-slate-200 bg-white/95 px-5 py-3 shadow-md backdrop-blur lg:hidden">
            <p className="text-sm font-semibold text-slate-500">Total</p>
            <p className="text-2xl font-extrabold text-navy">Gs {formatoGs.format(total)}</p>
          </div>
        )}

        {exito && (
          <div className="mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            <p>{exito}</p>
            {ultimaCompraId && (
              <Link
                href={`/compras/${ultimaCompraId}`}
                className="mt-1 inline-block font-semibold text-emerald-700 underline hover:text-emerald-900"
              >
                Ver / editar / anular esta compra →
              </Link>
            )}
          </div>
        )}

        {importada && carrito.length > 0 && (
          <div className="mb-4 rounded-xl bg-tint px-4 py-3 text-sm text-navy">
            <p>
              Cargada desde la factura <b>{importada.numero}</b> de {importada.emisor} ({importada.condicion === "credito" ? "a crédito" : "contado"}
              ). La factura dice <b>Gs {formatoGs.format(importada.total)}</b>
              {Math.abs(total - importada.total) > 1 ? (
                <span className="font-semibold text-amber-700"> y acá suma Gs {formatoGs.format(total)}: revisá las cantidades y costos.</span>
              ) : (
                <span className="font-semibold text-emerald-700"> ✔ coincide.</span>
              )}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Revisá las cantidades y los precios de venta de abajo y confirmá. Los precios de venta están en modo{" "}
              {importada.precios === "subir" ? "“subir manteniendo el margen”" : "“mantener mis precios”"}.
            </p>
          </div>
        )}

        {carrito.length === 0 && <ImportadorFactura onCargar={cargarDesdeFactura} />}

        {!proveedor ? (
          <div className="mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200">
            <p className="mb-3 font-semibold text-slate-700">Elegí el proveedor</p>
            <form onSubmit={buscarProveedor} className="flex gap-2">
              <input
                value={busquedaProveedor}
                onChange={(e) => setBusquedaProveedor(e.target.value)}
                placeholder="Buscar por nombre o RUC..."
                className="flex-1 rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
              />
              <button type="submit" className="rounded-xl bg-brand px-6 py-3 font-semibold text-white hover:bg-brand-light">
                Buscar
              </button>
            </form>
            {resultadosProveedor.length > 0 && (
              <div className="mt-3 flex flex-col gap-2">
                {resultadosProveedor.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => seleccionarProveedor(p)}
                    className="rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50"
                  >
                    <span className="font-semibold">{p.nombre}</span>{" "}
                    <span className="text-sm text-slate-400">{p.documento}</span>
                  </button>
                ))}
              </div>
            )}

            {creandoProveedorRapido ? (
              <form onSubmit={crearProveedorRapido} onKeyDown={avanzarConEnter} className="mt-3 rounded-xl border border-slate-200 p-4">
                <p className="mb-3 font-semibold text-slate-700">Proveedor nuevo</p>

                <label className="mb-1 block text-xs text-slate-400">RUC (opcional)</label>
                <div className="mb-1 flex gap-2">
                  <input
                    autoFocus
                    value={nuevoProveedorDocumento}
                    onChange={(e) => setNuevoProveedorDocumento(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (sifenConfigurado) buscarRucProveedorRapido();
                      }
                    }}
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                  />
                  {sifenConfigurado && (
                    <button
                      type="button"
                      onClick={buscarRucProveedorRapido}
                      disabled={buscandoRucProv || !nuevoProveedorDocumento.trim()}
                      className="shrink-0 rounded-lg bg-navy px-3 py-2 text-sm font-semibold text-white hover:bg-navy-2 disabled:opacity-50"
                    >
                      {buscandoRucProv ? "Buscando…" : "Buscar"}
                    </button>
                  )}
                </div>
                {avisoRucProv && <p className="mb-3 text-xs text-slate-500">{avisoRucProv}</p>}
                {!avisoRucProv && <div className="mb-3" />}

                <label className="mb-1 block text-xs text-slate-400">Nombre / Razón social</label>
                <input
                  required
                  value={nuevoProveedorNombre}
                  onChange={(e) => setNuevoProveedorNombre(e.target.value)}
                  className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                />

                <div className="mb-3">
                  <label className="mb-1 block text-xs text-slate-400">Teléfono (opcional)</label>
                  <input
                    value={nuevoProveedorTelefono}
                    onChange={(e) => setNuevoProveedorTelefono(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setCreandoProveedorRapido(false)}
                    className="rounded-xl bg-slate-100 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-200"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={creandoProveedor}
                    className="flex-1 rounded-xl bg-brand py-2 font-semibold text-white transition hover:bg-brand-light disabled:opacity-60"
                  >
                    {creandoProveedor ? "Creando..." : "Crear y usar este proveedor"}
                  </button>
                </div>
              </form>
            ) : (
              <button
                onClick={abrirProveedorRapido}
                className="mt-3 w-full rounded-xl border border-dashed border-slate-300 py-3 font-semibold text-navy hover:bg-tint"
              >
                + Crear proveedor nuevo
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200" onKeyDown={avanzarConEnter}>
              <div className="mb-4 flex items-center justify-between">
                <p className="text-lg font-bold text-slate-800">{proveedor.nombre}</p>
                <button onClick={() => setProveedor(null)} className="text-sm font-medium text-navy hover:text-brand">
                  Cambiar proveedor
                </button>
              </div>

              <p className="mb-2 text-sm font-medium text-slate-500">Datos de la factura (opcional)</p>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-400">Fecha de compra</label>
                  <input
                    type="date"
                    value={fechaCompra}
                    onChange={(e) => setFechaCompra(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm outline-none focus:border-navy"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-400">Timbrado</label>
                  <input
                    value={timbrado}
                    onChange={(e) => setTimbrado(e.target.value)}
                    placeholder="XXXXXXXX"
                    className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm outline-none focus:border-navy"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-400">Nro. Factura</label>
                  <input
                    value={numeroFactura}
                    onChange={(e) => setNumeroFactura(e.target.value)}
                    placeholder="XXX-XXX-XXXXXXX"
                    className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm outline-none focus:border-navy"
                  />
                </div>
              </div>
              {facturaRepetida && (
                <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">
                  Ojo: ya cargaste la factura {numeroFactura} de este proveedor (compra del {facturaRepetida.fecha} por Gs{" "}
                  {formatoGs.format(facturaRepetida.total)}). Si es la misma, no la cargues de nuevo.
                </p>
              )}
            </div>

            <div className={carrito.length > 0 ? "lg:grid lg:grid-cols-[1fr_320px] lg:items-start lg:gap-6" : ""}>
            <div className="rounded-2xl bg-white p-5 shadow shadow-slate-200" onKeyDown={avanzarConEnter}>
              <form onSubmit={buscarProducto} className="mb-3 flex gap-2">
                <input
                  value={busquedaProducto}
                  onChange={(e) => setBusquedaProducto(e.target.value)}
                  placeholder="Buscar producto por nombre o código de barras..."
                  className="flex-1 rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                />
                <button type="submit" className="rounded-xl bg-brand px-6 py-3 font-semibold text-white hover:bg-brand-light">
                  Buscar
                </button>
              </form>

              {resultadosProducto.length > 0 && (
                <div className="mb-4 flex flex-col gap-2">
                  {resultadosProducto.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => agregarAlCarrito(p)}
                      className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50"
                    >
                      <span className="font-semibold">{p.nombre}</span>
                      <span className="text-right text-slate-500">
                        <span className="block">costo actual Gs {formatoGs.format(p.precio_costo)}</span>
                        <span className="block text-xs">stock {formatoGs.format(p.stock)} {p.unidad_medida}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {creandoProductoRapido ? (
                <form onSubmit={crearProductoRapido} onKeyDown={avanzarConEnter} className="mb-4 rounded-xl border border-slate-200 p-4">
                  <p className="mb-3 font-semibold text-slate-700">Producto nuevo</p>
                  <label className="mb-1 block text-xs text-slate-400">Nombre</label>
                  <input
                    required
                    autoFocus
                    value={nuevoProductoNombre}
                    onChange={(e) => setNuevoProductoNombre(e.target.value)}
                    className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                  />
                  <div className="mb-3 grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-xs text-slate-400">Código de barras</label>
                      <input
                        value={nuevoProductoCodigoBarras}
                        onChange={(e) => setNuevoProductoCodigoBarras(e.target.value)}
                        placeholder="Opcional (podés escanear acá)"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-slate-400">Unidad de medida</label>
                      <input
                        value={nuevoProductoUnidadMedida}
                        onChange={(e) => setNuevoProductoUnidadMedida(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                      />
                    </div>
                  </div>
                  <label className="mb-1 block text-xs text-slate-400">Precio de venta contado (Gs)</label>
                  <input
                    required
                    name="nuevoProductoPrecioContado"
                    type="number"
                    min="1"
                    value={nuevoProductoPrecioContado}
                    onChange={(e) => setNuevoProductoPrecioContado(e.target.value)}
                    className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy"
                    placeholder="0"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setCreandoProductoRapido(false)}
                      className="rounded-xl bg-slate-100 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-200"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={creandoProducto}
                      className="flex-1 rounded-xl bg-brand py-2 font-semibold text-white transition hover:bg-brand-light disabled:opacity-60"
                    >
                      {creandoProducto ? "Creando..." : "Crear y agregar a la compra"}
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  onClick={abrirProductoRapido}
                  className="mb-4 w-full rounded-xl border border-dashed border-slate-300 py-3 font-semibold text-navy hover:bg-tint"
                >
                  + Crear producto nuevo
                </button>
              )}

              {carrito.length === 0 ? (
                <p className="py-10 text-center text-slate-400">Todavía no agregaste productos</p>
              ) : (
                <div className="flex flex-col gap-4">
                  {carrito.map((i) => (
                    <div key={i.productoId} className="rounded-xl border border-slate-200 p-4">
                      <div className="mb-3 flex items-start justify-between gap-3">
                        <div>
                          <p className="font-semibold text-slate-800">{i.nombre}</p>
                          <p className="text-sm text-slate-400">{i.unidadMedida}</p>
                        </div>
                        <button onClick={() => quitarDelCarrito(i.productoId)} className="text-red-500 hover:text-red-700">
                          ✕
                        </button>
                      </div>

                      {i.importado && (
                        <p className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                          De la factura: {formatoGs.format(i.importado.cantidadFactura)} × Gs {formatoGs.format(i.importado.costoFactura)}
                          {i.importado.unidadesPorPaquete !== 1 && <> · {formatoGs.format(i.importado.unidadesPorPaquete)} unidades por paquete</>}
                          {i.importado.codigo && <> · cód. proveedor {i.importado.codigo}</>}
                        </p>
                      )}

                      {i.recienCreado && (
                        <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                          Se creó con datos mínimos — le falta costo real, IVA y stock mínimo.{" "}
                          <Link href={`/stock/${i.productoId}/editar`} target="_blank" className="font-semibold underline hover:text-amber-900">
                            Completarlo en Stock →
                          </Link>
                        </p>
                      )}

                      {i.unidadCompra && i.equivalenciaUnidadCompra > 0 && (
                        <div className="mb-3">
                          <label className="mb-1 block text-xs text-slate-400">
                            ¿Cuántas {i.unidadCompra}? (1 {i.unidadCompra} = {i.equivalenciaUnidadCompra} {i.unidadMedida})
                          </label>
                          <CampoCantidad
                            value={i.cantidadUnidadCompra}
                            onChange={(valor) => actualizarCantidadPorUnidadCompra(i.productoId, valor)}
                            className="w-32 rounded-lg border border-slate-300 px-2 py-2 text-center text-lg"
                            placeholder="Opcional"
                          />
                        </div>
                      )}

                      <div className="mb-3 flex items-center gap-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-400">Cantidad ({i.unidadMedida})</label>
                          <CampoCantidad
                            value={i.cantidad}
                            onChange={(valor) => actualizarItem(i.productoId, "cantidad", Number(valor) || 0)}
                            className={`w-20 rounded-lg border px-2 py-2 text-center text-lg ${
                              i.cantidad > 0 ? "border-slate-300" : "border-red-400 bg-red-50"
                            }`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-400">Costo unitario</label>
                          <input
                            type="number"
                            min="0"
                            value={i.precioUnitario}
                            onChange={(e) => actualizarItem(i.productoId, "precioUnitario", Number(e.target.value) || 0)}
                            className="w-28 rounded-lg border border-slate-300 px-2 py-2 text-center text-lg"
                          />
                        </div>
                        <p className="ml-auto text-right font-bold text-slate-800">
                          Gs {formatoGs.format(i.cantidad * i.precioUnitario)}
                        </p>
                      </div>

                      <UltimaCompra
                        item={i}
                        datos={ultimosPrecios[i.productoId]}
                        hayProveedor={!!proveedor}
                        onUsar={(precio) => actualizarItem(i.productoId, "precioUnitario", precio)}
                      />

                      <div className="border-t border-dashed border-slate-200 pt-3">
                        <p className="mb-2 text-xs font-medium text-slate-500">
                          Precios de venta (se guardan al confirmar la compra)
                        </p>

                        {margenHabilitado && recomendaciones[i.productoId] && (
                          <div className="mb-3 rounded-xl bg-tint p-3 text-sm">
                            {recomendaciones[i.productoId].clasificado ? (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-navy">
                                  💡 Sugerencia (rotación {recomendaciones[i.productoId].categoria}): margen ~
                                  {Math.round(recomendaciones[i.productoId].margenSugeridoPct * 100)}% → precio
                                  contado sugerido{" "}
                                  <span className="font-bold">
                                    Gs {formatoGs.format(recomendaciones[i.productoId].precioSugerido)}
                                  </span>
                                </p>
                                <button
                                  type="button"
                                  onClick={() =>
                                    actualizarItem(i.productoId, "precioContado", recomendaciones[i.productoId].precioSugerido)
                                  }
                                  className="shrink-0 rounded-lg bg-navy px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy-2"
                                >
                                  Usar precio sugerido
                                </button>
                              </div>
                            ) : recomendaciones[i.productoId].habilitado ? (
                              <div>
                                <p className="text-slate-500">{recomendaciones[i.productoId].motivo}</p>
                                {recomendaciones[i.productoId].motivo?.includes("elegí a mano") && (
                                  <div className="mt-2 flex flex-wrap gap-2">
                                    {[
                                      { valor: "alta", texto: "Alta (se vende seguido)" },
                                      { valor: "media", texto: "Media" },
                                      { valor: "baja", texto: "Baja (se vende poco)" },
                                    ].map((cat) => (
                                      <button
                                        key={cat.valor}
                                        type="button"
                                        onClick={() => elegirRotacionManual(i.productoId, cat.valor)}
                                        className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-navy hover:bg-navy hover:text-white"
                                      >
                                        {cat.texto}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ) : null}
                          </div>
                        )}

                        <div className="flex flex-wrap gap-3">
                          {[
                            ["precioContado", "Contado"],
                            ["precioCredito", "Crédito"],
                            ["precioMayorista", "Mayorista"],
                          ].map(([campo, etiqueta]) => {
                            const m = margen(i.precioUnitario, i[campo]);
                            const bloquea =
                              campo !== "precioMayorista" && precioBajoCosto(i.precioUnitario, i[campo]);
                            return (
                              <div key={campo}>
                                <label className="mb-1 block text-xs text-slate-400">{etiqueta}</label>
                                <input
                                  type="number"
                                  min="0"
                                  value={i[campo]}
                                  onChange={(e) => actualizarItem(i.productoId, campo, Number(e.target.value) || 0)}
                                  className={
                                    bloquea
                                      ? "w-24 rounded-lg border border-red-400 bg-red-50 px-2 py-2 text-right text-sm outline-none focus:border-red-500"
                                      : campoPrecio
                                  }
                                />
                                {bloquea ? (
                                  <p className="mt-1 text-xs font-semibold text-red-600">Bajo el costo</p>
                                ) : (
                                  m !== null && (
                                    <p className={`mt-1 text-xs ${m >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                                      {m >= 0 ? "+" : ""}
                                      {m}%
                                    </p>
                                  )
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

            </div>

            {carrito.length > 0 && (
              <div className="mt-4 lg:mt-0 lg:sticky lg:top-6 rounded-2xl bg-white p-5 shadow shadow-slate-200">
                    <p className="mb-2 text-sm font-medium text-slate-500">
                      Si la pagás ahora, indicá cómo (opcional si va a crédito)
                    </p>

                    {pagos.length > 0 && (
                      <div className="mb-3 flex flex-col gap-2">
                        {pagos.map((p, indice) => (
                          <div
                            key={indice}
                            className="flex items-center justify-between rounded-xl bg-slate-100 px-4 py-2"
                          >
                            <span className="font-semibold text-slate-700">
                              {ETIQUETA_FORMA_PAGO[p.formaPago]}
                              {p.formaPago === "efectivo" && (
                                <span className="ml-1 text-xs font-normal text-slate-400">
                                  · {p.origen === "caja" ? "de la caja" : "de administración"}
                                </span>
                              )}
                              {p.cuentaId && (
                                <span className="ml-1 text-xs font-normal text-slate-400">
                                  · {nombreDeCuenta(cuentas, p.cuentaId)}
                                </span>
                              )}
                            </span>
                            <div className="flex items-center gap-3">
                              <span className="font-semibold text-slate-700">Gs {formatoGs.format(p.monto)}</span>
                              <button onClick={() => quitarPago(indice)} className="text-red-500 hover:text-red-700">
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {restante !== 0 ? (
                      <>
                        {pagos.length > 0 && (
                          <p
                            className={`mb-2 text-sm font-semibold ${
                              restante > 0 ? "text-amber-600" : "text-red-600"
                            }`}
                          >
                            {restante > 0
                              ? `Falta cubrir: Gs ${formatoGs.format(restante)}`
                              : `Sobra Gs ${formatoGs.format(-restante)} — ajustá los montos`}
                          </p>
                        )}
                        <div className="grid grid-cols-2 gap-2">
                          {FORMAS_PAGO.map((f) => (
                            <button
                              key={f.valor}
                              onClick={() => elegirFormaNuevoPago(f.valor)}
                              className={`rounded-xl py-3 font-semibold transition ${
                                nuevoPagoForma === f.valor
                                  ? "bg-navy text-white"
                                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                              }`}
                            >
                              {f.etiqueta}
                            </button>
                          ))}
                        </div>
                        {nuevoPagoForma && (
                          <div className="mt-3">
                            {nuevoPagoForma === "efectivo" && (
                              <div className="mb-3">
                                <p className="mb-1 text-sm font-medium text-slate-500">¿De dónde sale el efectivo?</p>
                                <div className="grid grid-cols-2 gap-2">
                                  {[
                                    { valor: "caja", texto: "De la caja" },
                                    { valor: "administracion", texto: "De administración" },
                                  ].map((o) => (
                                    <button
                                      key={o.valor}
                                      type="button"
                                      onClick={() => setNuevoPagoOrigen(o.valor)}
                                      disabled={o.valor === "caja" && !hayTurnoAbierto}
                                      className={`rounded-xl py-2 text-sm font-semibold transition ${
                                        nuevoPagoOrigen === o.valor
                                          ? "bg-navy text-white"
                                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                                      } disabled:opacity-40`}
                                    >
                                      {o.texto}
                                    </button>
                                  ))}
                                </div>
                                <p className="mt-1 text-xs text-slate-400">
                                  {!hayTurnoAbierto
                                    ? "No hay una caja abierta — este pago va como administración."
                                    : nuevoPagoOrigen === "caja"
                                    ? "Se registra solo como retiro de caja, no hace falta cargarlo aparte."
                                    : "No afecta la caja."}
                                </p>
                              </div>
                            )}
                            <input
                              type="number"
                              min="0"
                              value={nuevoPagoMonto}
                              onChange={(e) => setNuevoPagoMonto(e.target.value)}
                              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                              placeholder="0"
                            />
                            {nuevoPagoForma === "transferencia" && (
                              <SelectorCuenta
                                cuentas={cuentas}
                                cuentaId={nuevoPagoCuenta}
                                onCuentaId={setNuevoPagoCuenta}
                                nroOperacion={nuevoPagoNro}
                                onNroOperacion={setNuevoPagoNro}
                                etiqueta="¿De qué cuenta salió el pago?"
                              />
                            )}
                            <button
                              onClick={agregarPago}
                              disabled={!(Number(nuevoPagoMonto) > 0) || faltaCuenta}
                              className="mt-3 w-full rounded-xl bg-brand py-3 font-semibold text-white transition hover:bg-brand-light disabled:opacity-50"
                            >
                              Agregar {ETIQUETA_FORMA_PAGO[nuevoPagoForma].toLowerCase()}
                            </button>
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="text-lg font-bold text-emerald-600">Total cubierto</p>
                    )}

                  <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-4">
                    <p className="text-lg font-semibold text-slate-600">Total</p>
                    <p className="text-3xl font-extrabold text-navy">Gs {formatoGs.format(total)}</p>
                  </div>

                  {!carritoValido && (
                    <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                      Falta la cantidad de algún producto (marcado en rojo arriba) — completala para poder confirmar.
                    </p>
                  )}

                  {hayPreciosBajoCosto && (
                    <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                      El precio de venta quedó más bajo que el costo de compra en{" "}
                      <span className="font-semibold">{itemsBajoCosto.map((i) => i.nombre).join(", ")}</span> (marcado en
                      rojo arriba). Corregilo para poder confirmar la compra.
                    </p>
                  )}

                  {error && <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

                  <div className="mt-4 flex gap-2">
                    <button
                      onClick={() => confirmarCompra("credito")}
                      disabled={enviando || !puedeConfirmarCredito}
                      className="flex-1 rounded-xl bg-amber-600 py-4 text-lg font-bold text-white transition hover:bg-amber-700 disabled:opacity-60"
                    >
                      A crédito
                    </button>
                    <button
                      onClick={() => confirmarCompra("contado")}
                      disabled={enviando || !puedeConfirmarContado}
                      className="flex-1 rounded-xl bg-brand py-4 text-lg font-bold text-white transition hover:bg-brand-light disabled:opacity-60"
                    >
                      A contado
                    </button>
                  </div>
              </div>
            )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
