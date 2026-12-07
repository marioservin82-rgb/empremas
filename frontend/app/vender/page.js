"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import { useDebounced } from "@/lib/useDebounced";
import { avanzarConEnter } from "@/lib/avanzarConEnter";
import { redondearGs } from "@/lib/redondeo";
import { precioDe, subtotalDe, descuentoMembresiaDe } from "@/lib/preciosVenta";
import CampoCantidad from "@/components/CampoCantidad";
import SelectorCuenta from "@/components/SelectorCuenta";
import InsigniaMembresia from "@/components/InsigniaMembresia";
import { useCuentasPago, nombreDeCuenta } from "@/lib/cuentasPago";
import Recibo from "./Recibo";
import SorteoVenta from "./SorteoVenta";

const formatoGs = new Intl.NumberFormat("es-PY");

const CLAVE_VENTA_EN_CURSO = "empremas_venta_en_curso";

const TIPOS_PAGO = [
  { valor: "contado", etiqueta: "Contado" },
  { valor: "credito", etiqueta: "Crédito" },
  { valor: "mayorista", etiqueta: "Mayorista" },
];

const FORMAS_PAGO = [
  { valor: "efectivo", etiqueta: "Efectivo" },
  { valor: "transferencia", etiqueta: "Transferencia" },
  { valor: "tarjeta_credito", etiqueta: "Tarjeta de crédito" },
  { valor: "tarjeta_debito", etiqueta: "Tarjeta de débito" },
];

const TIPOS_COMPROBANTE = [
  { valor: "ticket_comun", etiqueta: "Ticket común", icono: "🧾" },
  { valor: "a4", etiqueta: "Hoja A4", icono: "📄" },
  { valor: "sin_comprobante", etiqueta: "Sin comprobante", icono: "🚫" },
];

const ICONO_FORMA_PAGO = {
  efectivo: "💵",
  transferencia: "🏦",
  tarjeta_credito: "💳",
  tarjeta_debito: "💳",
};

const ETIQUETA_FORMA_PAGO = Object.fromEntries(FORMAS_PAGO.map((f) => [f.valor, f.etiqueta]));

function colorSaldo(disponible, linea) {
  if (linea <= 0) return "text-slate-400";
  if (disponible <= 0) return "text-red-600";
  if (disponible / linea < 0.2) return "text-amber-600";
  return "text-emerald-600";
}

export default function Vender() {
  const router = useRouter();
  const [listo, setListo] = useState(false);

  const [tipoPago, setTipoPago] = useState("contado");
  const [tipoComprobante, setTipoComprobante] = useState("ticket_comun");
  const [presupuestoId, setPresupuestoId] = useState(null);
  // Venta anulada de la que se reutilizo la carga (permite mantener sus precios).
  const [ventaOrigenId, setVentaOrigenId] = useState(null);
  // Cobro de la cuota de una membresia (modulo Membresias).
  const [membresiaId, setMembresiaId] = useState(null);
  const [citaId, setCitaId] = useState(null);
  const [reparacionId, setReparacionId] = useState(null);
  const [internacionId, setInternacionId] = useState(null);
  const [remisionId, setRemisionId] = useState(null);
  // Venta a credito con los precios de contado (opcional). Sale prendida sola si el
  // cliente esta marcado asi en su ficha (ej. instituciones publicas).
  const [precioContadoCredito, setPrecioContadoCredito] = useState(false);

  const [busquedaCliente, setBusquedaCliente] = useState("");
  const [resultadosCliente, setResultadosCliente] = useState([]);
  const [cliente, setCliente] = useState(null);
  // Beneficios del cliente para el precio: categoria de fidelizacion + descuento en
  // servicios de su membresia (0 si no tiene, esta vencida o es el cobro de la cuota).
  const usaPrecioContadoEnCredito = tipoPago === "credito" && !!cliente && precioContadoCredito;
  const beneficiosCliente = cliente
    ? {
        ...(cliente.categoriaCliente || {}),
        membresiaPct: membresiaId ? 0 : cliente.membresia?.descuentoServiciosPct || 0,
        precioContadoEnCredito: usaPrecioContadoEnCredito,
      }
    : null;
  const [buscandoClienteOpcional, setBuscandoClienteOpcional] = useState(false);
  // Stop antes de emitir una Factura Legal sin cliente: guarda los pagos
  // pendientes hasta que el cajero decida (agregar cliente o emitir igual).
  const [avisoSinNombre, setAvisoSinNombre] = useState(null);
  // Sorteo con cupones (modulo por empresa): campana activa, sobrante
  // acumulado del cliente elegido, y la ventana que pide nombre y celular
  // cuando la compra suma cupones y el cliente no esta identificado.
  const [sorteoInfo, setSorteoInfo] = useState({ sorteo: null, pendiente: 0 });
  const [modalSorteo, setModalSorteo] = useState(null);
  // Participante identificado por celular desde el recuadro del sorteo (sin
  // elegir un cliente de la lista): { nombre, celular, pendiente }.
  const [participante, setParticipante] = useState(null);
  const [datosSorteo, setDatosSorteo] = useState({ nombre: "", celular: "" });
  // Productos mas comprados historicamente por el cliente elegido - capa
  // aparte de la sugerencia de venta cruzada (esa es sobre el producto,
  // esta es sobre la persona).
  const [productosFrecuentes, setProductosFrecuentes] = useState([]);

  // Alta rápida de cliente sin salir de Vender - para cuando el cliente
  // todavía no está cargado y no tiene sentido mandar al cajero a otra
  // pantalla en medio de una venta.
  const [creandoClienteRapido, setCreandoClienteRapido] = useState(false);
  const [nuevoClienteNombre, setNuevoClienteNombre] = useState("");
  const [nuevoClienteDocumento, setNuevoClienteDocumento] = useState("");
  const [nuevoClienteCelular, setNuevoClienteCelular] = useState("");
  const [nuevoClienteLineaCredito, setNuevoClienteLineaCredito] = useState("");
  const [creandoCliente, setCreandoCliente] = useState(false);
  const [buscandoRucCliente, setBuscandoRucCliente] = useState(false);
  const [avisoRucCliente, setAvisoRucCliente] = useState("");

  const [busquedaProducto, setBusquedaProducto] = useState("");
  const [resultadosProducto, setResultadosProducto] = useState([]);
  const [carrito, setCarrito] = useState([]);
  const [sugerencia, setSugerencia] = useState(null);

  // Pagos ya confirmados para esta venta (puede haber más de uno: ej. una
  // parte efectivo, otra parte tarjeta) + el que se está por agregar.
  const [pagos, setPagos] = useState([]);
  const [nuevoPagoForma, setNuevoPagoForma] = useState("");
  const [nuevoPagoMonto, setNuevoPagoMonto] = useState("");
  // Cuenta (y N° de operacion) cuando la forma elegida es transferencia.
  const { cuentas, principalId } = useCuentasPago();
  const [nuevoPagoCuenta, setNuevoPagoCuenta] = useState("");
  const [nuevoPagoNro, setNuevoPagoNro] = useState("");

  const [error, setError] = useState("");
  const [enviando, setEnviando] = useState(false);
  // Aviso de por qué Factura Legal está bloqueada - antes solo vivía en un
  // title (tooltip), invisible al tocar en el celular.
  const [avisoFacturaLegalBloqueada, setAvisoFacturaLegalBloqueada] = useState(false);

  const [empresaInfo, setEmpresaInfo] = useState(null);
  const [yo, setYo] = useState(null);
  // Plazo de crédito de ESTA venta puntual - vacío = usa el default (el
  // ciclo de facturación del cliente si tiene, si no el plazo de la
  // empresa). Se resetea a vacío cada vez que cambia el cliente para no
  // arrastrar un override pensado para el cliente anterior.
  const [diasCreditoOverride, setDiasCreditoOverride] = useState("");
  const [vendedores, setVendedores] = useState([]);
  const [vendedorId, setVendedorId] = useState("");
  const [recibo, setRecibo] = useState(null);
  const [restaurado, setRestaurado] = useState(false);
  const [sifenConfigurado, setSifenConfigurado] = useState(false);
  // Distinto de sifenConfigurado: la consulta a la DNIT (para el alta
  // rapida de cliente) solo funciona vía el conector, no con Sifende
  // directo - mismo criterio ya usado en compras/nueva para proveedores.
  const [viaConector, setViaConector] = useState(false);
  // null = todavia no se sabe, false = no hay caja abierta, true = si.
  // Sin caja abierta no se puede vender - cada dia hay que abrirla y
  // cerrarla, para que el arqueo de caja tenga sentido.
  const [cajaAbierta, setCajaAbierta] = useState(null);

  // Un override de plazo pensado para un cliente no debe quedar pegado si
  // se cambia de cliente a mitad de la venta.
  useEffect(() => {
    setDiasCreditoOverride("");
  }, [cliente?.id]);

  useEffect(() => {
    if (!localStorage.getItem("empremas_token")) return;
    apiFetch(`/api/sorteos/actual${cliente?.id ? `?clienteId=${cliente.id}` : ""}`)
      .then((d) => setSorteoInfo({ sorteo: d.sorteo, pendiente: d.pendiente || 0 }))
      .catch(() => setSorteoInfo({ sorteo: null, pendiente: 0 }));
  }, [cliente?.id, recibo]);

  useEffect(() => {
    if (!localStorage.getItem("empremas_token")) {
      router.push("/");
      return;
    }
    apiFetch("/api/empresas/actual")
      .then(setEmpresaInfo)
      .catch((err) => setError(err.message));
    apiFetch("/api/usuarios/yo").then(setYo).catch(() => {});
    apiFetch("/api/empresas/sifen")
      .then((c) => {
        setSifenConfigurado(c.configurado);
        setViaConector(c.via === "conector");
      })
      .catch(() => {});
    apiFetch("/api/turnos/actual")
      .then((t) => setCajaAbierta(Boolean(t)))
      .catch(() => setCajaAbierta(false));

    // ¿Venís a facturar una Nota de Remisión? Se precarga el cliente y los
    // ítems y se fuerza Factura Legal. Tiene prioridad sobre el borrador guardado.
    const remId = new URLSearchParams(window.location.search).get("remision");
    if (remId) {
      localStorage.removeItem(CLAVE_VENTA_EN_CURSO);
      (async () => {
        try {
          const r = await apiFetch(`/api/remisiones/${remId}`);
          if (r.facturada) {
            setError("Esta remisión ya fue facturada.");
            return;
          }
          setRemisionId(r.id);
          setTipoComprobante("factura_legal");
          if (r.cliente_id) {
            const c = await apiFetch(`/api/clientes/${r.cliente_id}`).catch(() => null);
            if (c) setCliente(c);
          }
          const prods = await Promise.all(
            r.items.map((it) => apiFetch(`/api/productos/${it.producto_id}`).catch(() => null)),
          );
          setCarrito(
            r.items
              .map((it, idx) => {
                const p = prods[idx];
                if (!p) return null;
                return {
                  productoId: it.producto_id,
                  nombre: p.nombre,
                  unidadMedida: p.unidad_medida,
                  cantidad: Number(it.cantidad),
                  precios: {
                    contado: Number(p.precio_contado),
                    credito: Number(p.precio_credito),
                    mayorista: Number(p.precio_mayorista),
                  },
                  esMayorista: false,
                  esServicio: !!p.es_servicio,
                };
              })
              .filter(Boolean),
          );
        } catch (e) {
          setError(e.message);
        }
      })();
      setRestaurado(true);
      setListo(true);
      return;
    }

    // Si había una venta a medio cargar (ej. se fue a Stock a corregir un
    // precio), la recupera antes de que el efecto de guardado de abajo
    // pueda pisarla con el estado vacío inicial.
    const guardada = localStorage.getItem(CLAVE_VENTA_EN_CURSO);
    if (guardada) {
      try {
        const datos = JSON.parse(guardada);
        setTipoPago(datos.tipoPago ?? "contado");
        setTipoComprobante(datos.tipoComprobante ?? "ticket_comun");
        setPresupuestoId(datos.presupuestoId ?? null);
        setVentaOrigenId(datos.ventaOrigenId ?? null);
        setMembresiaId(datos.membresiaId ?? null);
        setCitaId(datos.citaId ?? null);
        setReparacionId(datos.reparacionId ?? null);
        setInternacionId(datos.internacionId ?? null);
        setRemisionId(datos.remisionId ?? null);
        setPrecioContadoCredito(!!datos.precioContadoCredito);
        setCliente(datos.cliente ?? null);
        setCarrito(datos.carrito ?? []);
        setPagos(datos.pagos ?? []);
        setVendedorId(datos.vendedorId ?? "");
        // El precio de cada item se guardó como foto del momento en que se
        // agregó al carrito. Si el carrito viene de "Ir a Stock a corregir
        // un precio", ese precio puede estar desactualizado — se refresca
        // contra el catálogo actual (salvo los que tienen precioFijo, que
        // vienen de un presupuesto cotizado y no se deben tocar).
        refrescarPreciosCarrito(datos.carrito ?? []);
      } catch {
        localStorage.removeItem(CLAVE_VENTA_EN_CURSO);
      }
    }

    setRestaurado(true);
    setListo(true);
  }, [router]);

  // Un carrito que viene de otra pantalla (presupuesto, remision, venta anulada...)
  // puede no traer la marca de servicio de cada item: si el cliente tiene descuento
  // de membresia hace falta saberla para calcular el total igual que el servidor.
  useEffect(() => {
    const pct = cliente?.membresia?.descuentoServiciosPct || 0;
    if (!(pct > 0) || membresiaId) return;
    const faltan = carrito.filter((i) => i.esServicio === undefined);
    if (faltan.length === 0) return;
    Promise.all(
      faltan.map((i) =>
        apiFetch(`/api/productos/${i.productoId}`)
          .then((p) => ({ id: i.productoId, esServicio: !!p.es_servicio }))
          .catch(() => ({ id: i.productoId, esServicio: false }))
      )
    ).then((resultados) =>
      setCarrito((actual) =>
        actual.map((i) => {
          const r = resultados.find((x) => x.id === i.productoId);
          return r && i.esServicio === undefined ? { ...i, esServicio: r.esServicio } : i;
        })
      )
    );
  }, [carrito, cliente, membresiaId]);

  // Un carrito que viene de otra pantalla (presupuesto, remision, venta anulada...)
  // no sabe si un producto es un servicio con precio y costo libres (flete): se
  // consulta una vez por item para mostrar los campos de precio y costo.
  useEffect(() => {
    const faltan = carrito.filter((i) => i.precioLibre === undefined);
    if (faltan.length === 0) return;
    Promise.all(
      faltan.map((i) =>
        apiFetch(`/api/productos/${i.productoId}`)
          .then((p) => ({ id: i.productoId, libre: !!p.precio_libre }))
          .catch(() => ({ id: i.productoId, libre: false }))
      )
    ).then((resultados) =>
      setCarrito((actual) =>
        actual.map((i) => {
          const r = resultados.find((x) => x.id === i.productoId);
          if (!r || i.precioLibre !== undefined) return i;
          return r.libre
            ? { ...i, precioLibre: true, precioFijo: i.precioFijo ?? 0, costoLibre: i.costoLibre ?? "" }
            : { ...i, precioLibre: false };
        })
      )
    );
  }, [carrito]);

  // Modulo de Vendedores por comision: lista de vendedores activos para
  // que el cajero elija a quien atribuir la venta cuando el cliente no
  // tiene uno propio asignado (ver seleccionarCliente).
  useEffect(() => {
    if (empresaInfo?.comisiones_habilitadas) {
      apiFetch("/api/vendedores?activo=true")
        .then(setVendedores)
        .catch(() => {});
    }
  }, [empresaInfo]);

  async function refrescarPreciosCarrito(carritoRestaurado) {
    const aRefrescar = carritoRestaurado.filter((i) => i.precioFijo == null);
    if (aRefrescar.length === 0) return;

    const actualizaciones = await Promise.all(
      aRefrescar.map(async (i) => {
        try {
          const p = await apiFetch(`/api/productos/${i.productoId}`);
          return {
            productoId: i.productoId,
            precios: {
              contado: Number(p.precio_contado),
              credito: Number(p.precio_credito),
              mayorista: Number(p.precio_mayorista),
            },
          };
        } catch {
          return null;
        }
      })
    );

    setCarrito((actual) =>
      actual.map((i) => {
        const actualizacion = actualizaciones.find((a) => a?.productoId === i.productoId);
        return actualizacion ? { ...i, precios: actualizacion.precios } : i;
      })
    );
  }

  // Guarda la venta en curso en cada cambio, para poder ir a otra pantalla
  // (ej. Stock, a corregir un precio) y volver sin perder el carrito.
  useEffect(() => {
    if (!restaurado) return;
    // A diferencia de una cita/presupuesto (que siempre llegan con al
    // menos un item precargado), cobrar una reparacion o una internacion
    // arranca con el carrito vacio a proposito (el precio recien se sabe
    // acá) - no hay que perder el cliente/reparacionId/internacionId solo
    // porque el carrito este vacio, o se pierde la referencia antes de que
    // el cajero cargue el primer producto.
    if (carrito.length === 0 && !reparacionId && !internacionId) {
      localStorage.removeItem(CLAVE_VENTA_EN_CURSO);
      return;
    }
    localStorage.setItem(
      CLAVE_VENTA_EN_CURSO,
      JSON.stringify({
        tipoPago, tipoComprobante, presupuestoId, ventaOrigenId, membresiaId, citaId, reparacionId, internacionId, remisionId, precioContadoCredito, cliente, carrito, pagos, vendedorId,
      })
    );
  }, [
    restaurado, tipoPago, tipoComprobante, presupuestoId, ventaOrigenId, membresiaId, citaId, reparacionId, internacionId, remisionId, precioContadoCredito, cliente,
    carrito, pagos, vendedorId,
  ]);

  function cambiarTipoPago(valor) {
    if (valor === tipoPago) return;
    // Cambiar Contado/Crédito/Mayorista borra el cliente y los pagos ya
    // cargados (cada tipo maneja su propio flujo) - un toque accidental en
    // pleno cobro no debería perder eso sin avisar.
    const hayAlgoQuePerder = pagos.length > 0 || !!cliente;
    if (hayAlgoQuePerder && !window.confirm("Cambiar el tipo de venta borra el cliente y los pagos que ya cargaste. ¿Continuar?")) {
      return;
    }
    setTipoPago(valor);
    setCliente(null);
    setParticipante(null);
    setPrecioContadoCredito(false);
    setProductosFrecuentes([]);
    setBuscandoClienteOpcional(false);
    setVendedorId("");
    setPagos([]);
    setNuevoPagoForma("");
    setNuevoPagoMonto("");
  }

  async function ejecutarBusquedaCliente(q) {
    if (!q) {
      setResultadosCliente([]);
      return;
    }
    try {
      setResultadosCliente(await apiFetch(`/api/clientes?q=${encodeURIComponent(q)}`));
    } catch (err) {
      setError(err.message);
    }
  }

  function buscarCliente(e) {
    e.preventDefault();
    ejecutarBusquedaCliente(busquedaCliente);
  }

  const busquedaClienteDebounced = useDebounced(busquedaCliente);
  useEffect(() => {
    ejecutarBusquedaCliente(busquedaClienteDebounced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busquedaClienteDebounced]);

  function abrirClienteRapido() {
    setCreandoClienteRapido(true);
    setNuevoClienteNombre(busquedaCliente);
    setNuevoClienteDocumento("");
    setNuevoClienteCelular("");
    setNuevoClienteLineaCredito("");
    setAvisoRucCliente("");
  }

  async function buscarRucClienteRapido() {
    const numero = (nuevoClienteDocumento || "").trim();
    if (!numero) return;
    setBuscandoRucCliente(true);
    setAvisoRucCliente("");
    setError("");
    try {
      const r = await apiFetch(`/api/clientes/consultar-ruc?numero=${encodeURIComponent(numero)}`);
      if (r.encontrado) {
        setNuevoClienteNombre(r.razonSocial || nuevoClienteNombre);
        if (r.documento) setNuevoClienteDocumento(r.documento);
        setAvisoRucCliente(`${r.razonSocial}${r.estado ? ` · ${r.estado}` : ""}`);
      } else {
        setAvisoRucCliente("No figura en el padrón de la DNIT — cargá el nombre a mano.");
      }
    } catch (err) {
      setAvisoRucCliente(err.message);
    } finally {
      setBuscandoRucCliente(false);
    }
  }

  async function crearClienteRapido(e) {
    e.preventDefault();
    setError("");
    setCreandoCliente(true);
    try {
      const nuevoCliente = await apiFetch("/api/clientes", {
        method: "POST",
        body: JSON.stringify({
          nombre: nuevoClienteNombre,
          documento: nuevoClienteDocumento || undefined,
          celular: nuevoClienteCelular || undefined,
          lineaCredito: Number(nuevoClienteLineaCredito) || 0,
        }),
      });
      setCreandoClienteRapido(false);
      seleccionarCliente(nuevoCliente);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreandoCliente(false);
    }
  }

  function seleccionarCliente(c) {
    setCliente(c);
    setParticipante(null);
    setPrecioContadoCredito(!!c.precio_contado_en_credito);
    setResultadosCliente([]);
    setBusquedaCliente("");
    setBuscandoClienteOpcional(false);
    setCreandoClienteRapido(false);
    setVendedorId("");
    cargarProductosFrecuentes(c);
  }

  // Capa personalizada de sugerencia: que productos compra siempre ESTE
  // cliente en particular (distinto de la venta cruzada general, que es
  // sobre el producto). No bloquea ni retrasa la seleccion del cliente.
  // Apagable desde Perfil de Empresa (algunos dueños la encuentran molesta
  // para una venta rapida) - default true, ya existia antes del casillero.
  async function cargarProductosFrecuentes(c) {
    if (empresaInfo?.sugerencias_venta_habilitadas === false) return;
    try {
      const productos = await apiFetch(`/api/clientes/${c.id}/productos-frecuentes`);
      setProductosFrecuentes(productos);
    } catch {
      setProductosFrecuentes([]);
    }
  }

  async function ejecutarBusquedaProducto(q) {
    if (!q) {
      setResultadosProducto([]);
      return;
    }
    try {
      setResultadosProducto(await apiFetch(`/api/productos?excluirInsumos=true&q=${encodeURIComponent(q)}`));
    } catch (err) {
      setError(err.message);
    }
  }

  // Al tipear y tocar "Buscar" (o al leer un código con el lector, que
  // manda el mismo Enter) - si lo escrito matchea el código de barras
  // exacto de un solo producto, es una lectura de código, no una
  // búsqueda por nombre: se agrega directo al carrito (sumando si ya
  // estaba, vía agregarAlCarrito) sin exigir un clic extra por cada
  // unidad leída. Si hay varios resultados o ninguno matchea exacto,
  // sigue mostrando la lista para elegir a mano, como antes.
  async function buscarProducto(e) {
    e.preventDefault();
    const q = busquedaProducto;
    if (!q) return;
    try {
      const resultados = await apiFetch(`/api/productos?excluirInsumos=true&q=${encodeURIComponent(q)}`);
      const porCodigoExacto = resultados.filter((p) => p.codigo_barras === q);
      if (porCodigoExacto.length === 1) {
        agregarAlCarrito(porCodigoExacto[0]);
      } else {
        setResultadosProducto(resultados);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  const busquedaProductoDebounced = useDebounced(busquedaProducto);
  useEffect(() => {
    ejecutarBusquedaProducto(busquedaProductoDebounced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busquedaProductoDebounced]);

  function agregarAlCarrito(p) {
    setCarrito((actual) => {
      const yaExiste = actual.find((i) => i.productoId === p.id);
      if (yaExiste) {
        return actual.map((i) =>
          i.productoId === p.id ? { ...i, cantidad: i.cantidad + 1 } : i
        );
      }
      return [
        {
          productoId: p.id,
          nombre: p.nombre,
          unidadMedida: p.unidad_medida,
          cantidad: 1,
          precios: {
            contado: Number(p.precio_contado),
            credito: Number(p.precio_credito),
            mayorista: Number(p.precio_mayorista),
          },
          esMayorista: false,
          esServicio: !!p.es_servicio,
          // Servicio con precio y costo libres (flete): el cajero los escribe en la linea.
          ...(p.precio_libre ? { precioLibre: true, precioFijo: 0, costoLibre: "" } : { precioLibre: false }),
        },
        ...actual,
      ];
    });
    setResultadosProducto([]);
    setBusquedaProducto("");
    cargarSugerencia(p);
  }

  // Venta cruzada: al agregar un producto, si tiene asociados configurados
  // (a mano o aprobados desde las sugerencias automáticas), se los ofrece
  // al cajero con un toque para sumarlos. No bloquea ni retrasa el agregado
  // al carrito - es un fetch aparte que reemplaza la sugerencia anterior
  // (o la limpia, si el producto recién agregado no tiene asociados).
  // Apagable desde Perfil de Empresa - ver cargarProductosFrecuentes.
  async function cargarSugerencia(p) {
    if (empresaInfo?.sugerencias_venta_habilitadas === false) return;
    try {
      const asociados = await apiFetch(`/api/productos/${p.id}/asociados`);
      setSugerencia(asociados.length > 0 ? { productoBase: p, asociados } : null);
    } catch {
      setSugerencia(null);
    }
  }

  function cambiarCantidad(productoId, cantidad) {
    setCarrito((actual) =>
      actual.map((i) => (i.productoId === productoId ? { ...i, cantidad: Number(cantidad) || 0 } : i))
    );
  }

  // Servicio con precio y costo libres (flete): precio y costo por unidad que
  // escribe el cajero en esta venta. El precio usa precioFijo (igual que un precio
  // cotizado), el costo queda como texto hasta enviar.
  function cambiarPrecioLibre(productoId, valor) {
    setError("");
    setCarrito((actual) =>
      actual.map((i) => (i.productoId === productoId ? { ...i, precioFijo: Math.max(Number(valor) || 0, 0) } : i))
    );
  }

  function cambiarCostoLibre(productoId, valor) {
    setError("");
    setCarrito((actual) => actual.map((i) => (i.productoId === productoId ? { ...i, costoLibre: valor } : i)));
  }

  // Marca/desmarca un producto puntual del carrito para venderlo a precio
  // mayorista - solo tiene efecto real con tipoPago "contado" (ver
  // precioDe), pensado para cuando el cliente compra al menudeo pero se
  // lleva un producto puntual por cantidad (ej. una caja de cerveza).
  function alternarMayorista(productoId) {
    setCarrito((actual) =>
      actual.map((i) => (i.productoId === productoId ? { ...i, esMayorista: !i.esMayorista } : i))
    );
  }

  function quitarDelCarrito(productoId) {
    setCarrito((actual) => actual.filter((i) => i.productoId !== productoId));
  }

  // Descuento manual por línea (ej. "regalo" de cumpleaños en un salón de
  // belleza: la cita ocupa el horario pero no entra efectivo en caja) - un
  // solo editor abierto a la vez, identificado por productoId. Se guarda
  // recién al tocar "Aplicar", no en cada tecla, para no mandar un
  // descuento a medio escribir si el cajero cambia de idea.
  const [descuentoAbierto, setDescuentoAbierto] = useState(null);
  const [descuentoMontoTexto, setDescuentoMontoTexto] = useState("");
  const [descuentoMotivoTexto, setDescuentoMotivoTexto] = useState("");
  const [pinDescuento, setPinDescuento] = useState("");

  function abrirDescuento(item) {
    setDescuentoAbierto(item.productoId);
    setDescuentoMontoTexto(item.descuentoMonto ? String(item.descuentoMonto) : "");
    setDescuentoMotivoTexto(item.descuentoMotivo || "");
  }

  function marcarComoRegalo(item) {
    setDescuentoMontoTexto(String(Math.round(precioDe(item, tipoPago, beneficiosCliente) * item.cantidad)));
    setDescuentoMotivoTexto((actual) => actual || "Regalo");
  }

  function aplicarDescuento(productoId) {
    const monto = Number(descuentoMontoTexto) || 0;
    setCarrito((actual) =>
      actual.map((i) =>
        i.productoId === productoId
          ? { ...i, descuentoMonto: monto, descuentoMotivo: monto > 0 ? descuentoMotivoTexto.trim() : null }
          : i
      )
    );
    setDescuentoAbierto(null);
  }

  function quitarDescuento(productoId) {
    setCarrito((actual) =>
      actual.map((i) => (i.productoId === productoId ? { ...i, descuentoMonto: 0, descuentoMotivo: null } : i))
    );
    setDescuentoAbierto(null);
  }

  const total = carrito.reduce(
    (acumulado, i) => acumulado + subtotalDe(i, tipoPago, beneficiosCliente),
    0
  );

  const totalPagado = pagos.reduce((acumulado, p) => acumulado + Number(p.monto), 0);
  const restante = total - totalPagado;

  // Cupones del sorteo que sumaria esta compra (solo contado, campana vigente).
  // La cuota de una membresia no suma cupones del sorteo.
  const sorteoVigente = tipoPago === "contado" && !membresiaId && sorteoInfo.sorteo?.vigenteHoy ? sorteoInfo.sorteo : null;
  const sorteoPendiente = cliente ? sorteoInfo.pendiente : participante ? participante.pendiente : 0;
  const cuponesProyectados = sorteoVigente ? Math.floor((sorteoPendiente + total) / sorteoVigente.montoPorCupon) : 0;

  function elegirFormaNuevoPago(valor) {
    setNuevoPagoForma(valor);
    // En credito la entrega inicial arranca vacia: precargar el total dejaba
    // la venta "a credito" pero pagada completa sin que el cajero lo notara.
    setNuevoPagoMonto(tipoPago === "credito" ? "" : String(Math.max(restante, 0)));
    setNuevoPagoCuenta(valor === "transferencia" ? principalId : "");
    setNuevoPagoNro("");
  }

  // Con cuentas cargadas, una transferencia no se puede agregar sin elegir cuenta.
  const faltaCuenta = nuevoPagoForma === "transferencia" && cuentas.length > 0 && !nuevoPagoCuenta;

  const excedeNoEfectivo =
    nuevoPagoForma && nuevoPagoForma !== "efectivo" && Number(nuevoPagoMonto) > restante;

  function agregarPago() {
    if (!nuevoPagoForma || !(Number(nuevoPagoMonto) > 0) || excedeNoEfectivo || faltaCuenta) return;
    const esTransferencia = nuevoPagoForma === "transferencia";
    setPagos((actual) => [
      ...actual,
      {
        formaPago: nuevoPagoForma,
        monto: Number(nuevoPagoMonto),
        ...(esTransferencia && nuevoPagoCuenta ? { cuentaId: nuevoPagoCuenta } : {}),
        ...(esTransferencia && nuevoPagoNro.trim() ? { nroOperacion: nuevoPagoNro.trim() } : {}),
      },
    ]);
    setNuevoPagoForma("");
    setNuevoPagoMonto("");
    setNuevoPagoCuenta("");
    setNuevoPagoNro("");
  }

  function quitarPago(indice) {
    setPagos((actual) => actual.filter((_, i) => i !== indice));
  }

  const puedeAgregarProductos = tipoPago !== "credito" || cliente;
  // total === 0 (venta totalmente descontada, ej. regalo de cumpleaños): no
  // hay nada que cobrar, se puede confirmar directo sin elegir forma de pago.
  const puedeConfirmar =
    carrito.length > 0 && (tipoPago === "credito" || total === 0 || (pagos.length > 0 && restante <= 0));

  // pagosParaEnviar por parametro (en vez de leer el estado "pagos"
  // directo) porque el cierre rapido (Ctrl+Enter) agrega el pago en
  // efectivo y confirma en el mismo gesto - si confirmarVenta leyera el
  // estado, todavia veria los pagos de antes de ese agregado (setState
  // es asincrono, no se refleja en el mismo tick).
  async function confirmarVenta(pagosParaEnviar = pagos, forzarSinNombre = false, opcionesSorteo = null) {
    // Servicio con precio y costo libres (flete): sin precio o sin costo no se cierra.
    for (const i of carrito) {
      if (!i.precioLibre) continue;
      if (!(Number(i.precioFijo) > 0)) {
        setError(`Cargá el precio de "${i.nombre}"`);
        return;
      }
      if (i.costoLibre === "" || i.costoLibre == null || !(Number(i.costoLibre) >= 0)) {
        setError(`Cargá el costo de "${i.nombre}" (poné 0 si no te cuesta nada)`);
        return;
      }
    }
    // Stop: una Factura Legal sin cliente sale a "Consumidor Final" y no se
    // le puede hacer Nota de Crédito después. Se frena para que el cajero
    // decida en vez de emitirla sin querer.
    if (!forzarSinNombre && tipoComprobante === "factura_legal" && !cliente) {
      setAvisoSinNombre(pagosParaEnviar);
      return;
    }
    // Sorteo: si esta compra suma cupones y no hay cliente con celular, se
    // piden nombre y celular (o se marca que no participa) antes de cerrar.
    // Cliente ya identificado por celular en el recuadro del sorteo: no hace falta pedirlo de nuevo.
    if (!opcionesSorteo && !cliente && participante && sorteoVigente) {
      opcionesSorteo = { clienteSorteo: { nombre: participante.nombre, celular: participante.celular } };
    }
    if (cuponesProyectados > 0 && !opcionesSorteo && (!cliente || !(cliente.celular || cliente.telefono))) {
      setDatosSorteo({ nombre: cliente?.nombre || "", celular: "" });
      setModalSorteo({ pagos: pagosParaEnviar });
      return;
    }
    // Venta a credito: confirmar antes de cerrar, sobre todo si lo cargado
    // como entrega cubre todo el total (queda pagada, no fiada).
    if (tipoPago === "credito") {
      const entrega = pagosParaEnviar.reduce((suma, p) => suma + Number(p.monto), 0);
      const nombre = cliente?.nombre || "el cliente";
      const mensaje =
        entrega >= total && total > 0
          ? `ATENCIÓN: elegiste venta a CRÉDITO pero cargaste pagos por el total (Gs ${formatoGs.format(entrega)}).

La venta quedará PAGADA y ${nombre} NO quedará debiendo nada.

Si querías fiarla, tocá Cancelar y quitá el pago.

¿Confirmás que ya pagó todo?`
          : entrega > 0
            ? `Venta a crédito de Gs ${formatoGs.format(total)}.
Entrega ahora: Gs ${formatoGs.format(entrega)}.
Queda fiado a ${nombre}: Gs ${formatoGs.format(total - entrega)}.

¿Confirmás?`
            : `Venta a crédito: se fía TODO, Gs ${formatoGs.format(total)}, a ${nombre}.

¿Confirmás?`;
      if (!window.confirm(mensaje)) return;
    }
    setError("");
    setEnviando(true);
    try {
      const venta = await apiFetch("/api/ventas", {
        method: "POST",
        body: JSON.stringify({
          tipoPago,
          tipoComprobante,
          presupuestoId,
          ventaOrigenId,
          membresiaId,
          citaId,
          reparacionId,
          internacionId,
          remisionId,
          precioContadoEnCredito: usaPrecioContadoEnCredito || undefined,
          clienteId: cliente?.id,
          clienteSorteo: opcionesSorteo?.clienteSorteo,
          sinCupones: opcionesSorteo?.sinCupones || undefined,
          vendedorId: cliente?.vendedorAsignado?.id || vendedorId || null,
          pagos: pagosParaEnviar,
          pin: pinDescuento || undefined,
          diasCredito: tipoPago === "credito" && diasCreditoOverride ? Number(diasCreditoOverride) : undefined,
          items: carrito.map((i) => ({
            productoId: i.productoId,
            cantidad: i.cantidad,
            precioUnitario: i.precioFijo,
            ...(i.precioLibre ? { precioLibre: Number(i.precioFijo), costoLibre: Number(i.costoLibre) } : {}),
            esMayorista: i.esMayorista,
            descuentoMonto: i.descuentoMonto || 0,
            descuentoMotivo: i.descuentoMotivo || undefined,
          })),
        }),
      });
      localStorage.removeItem(CLAVE_VENTA_EN_CURSO);
      setRecibo({
        venta,
        formato: tipoComprobante,
        cliente: cliente
          ? { nombre: cliente.nombre, documento: cliente.documento, celular: cliente.celular, direccion: cliente.direccion }
          : venta.clienteNombre
            ? { nombre: venta.clienteNombre, celular: venta.clienteCelular }
            : { nombre: "Consumidor Final" },
        items: carrito.map((i) => ({
          productoId: i.productoId,
          nombre: i.nombre,
          cantidad: i.cantidad,
          precioUnitario: precioDe(i, tipoPago, beneficiosCliente),
          unidadMedida: i.unidadMedida,
          esMayorista: tipoPago === "contado" && !!i.esMayorista,
          // El ticket muestra tambien el descuento de membresia (como una linea de descuento).
          descuentoMonto: (i.descuentoMonto || 0) + descuentoMembresiaDe(i, tipoPago, beneficiosCliente),
          descuentoMotivo:
            [
              i.descuentoMonto > 0 ? i.descuentoMotivo : null,
              descuentoMembresiaDe(i, tipoPago, beneficiosCliente) > 0
                ? `Membresía ${cliente.membresia.plan} (${beneficiosCliente.membresiaPct}%)`
                : null,
            ]
              .filter(Boolean)
              .join(" + ") || null,
        })),
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  }

  // Atajo de cierre rápido, un solo gesto de teclado sin bajar con el
  // cursor hasta el botón. Contado/mayorista (Ctrl+Enter): completa el
  // pago en efectivo por lo que falte y confirma - si ya se cargó algún
  // pago a mano (parcial o con otra forma de pago), no lo pisa, solo
  // cubre el resto con efectivo. Crédito (Ctrl+Shift+Enter, el Shift de
  // más a propósito - fiar toda la venta es una acción de más peso que
  // cobrar en efectivo, no conviene que salga con la misma combinación
  // liviana): confirma directo con los pagos ya cargados (si no se cargó
  // ninguno, el total completo queda fiado - ya es lo que hace el botón
  // "Confirmar venta" en este caso, el atajo solo evita tener que
  // clickearlo).
  function cierreRapido() {
    if (enviando || carrito.length === 0) return;
    if (tipoPago === "credito") {
      confirmarVenta(pagos);
      return;
    }
    const pagosFinal = restante > 0 ? [...pagos, { formaPago: "efectivo", monto: restante }] : pagos;
    setPagos(pagosFinal);
    confirmarVenta(pagosFinal);
  }

  useEffect(() => {
    function alPresionarTecla(e) {
      if (!(e.ctrlKey && e.key === "Enter")) return;
      // Si el foco está en un campo de texto (ej. cargando un descuento, el
      // teléfono de un cliente nuevo, una búsqueda) NO se dispara el cierre
      // rápido - tocar Ctrl+Enter ahí por error cobraría y cerraría la venta
      // sin querer. El atajo solo actúa cuando no se está escribiendo nada.
      const activo = document.activeElement;
      if (activo && (activo.tagName === "INPUT" || activo.tagName === "TEXTAREA")) return;
      if (tipoPago === "credito" && !e.shiftKey) return;
      if (tipoPago !== "credito" && e.shiftKey) return;
      e.preventDefault();
      if (recibo || cajaAbierta === false) return;
      cierreRapido();
    }
    window.addEventListener("keydown", alPresionarTecla);
    return () => window.removeEventListener("keydown", alPresionarTecla);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enviando, carrito, tipoPago, restante, pagos, recibo, cajaAbierta]);

  function nuevaVenta() {
    localStorage.removeItem(CLAVE_VENTA_EN_CURSO);
    setRecibo(null);
    setCarrito([]);
    setCliente(null);
    setParticipante(null);
    setProductosFrecuentes([]);
    setBuscandoClienteOpcional(false);
    setVendedorId("");
    setPagos([]);
    setNuevoPagoForma("");
    setNuevoPagoMonto("");
    setTipoPago("contado");
    setTipoComprobante("ticket_comun");
    setPresupuestoId(null);
    setVentaOrigenId(null);
    setMembresiaId(null);
    // citaId no se limpiaba acá (quedaba en memoria hasta el proximo reload
    // completo, aunque localStorage ya estuviera limpio) - se corrige de
    // paso, mismo criterio que presupuestoId/remisionId.
    setCitaId(null);
    setReparacionId(null);
    setInternacionId(null);
    setRemisionId(null);
    setPrecioContadoCredito(false);
    setError("");
  }

  if (!listo) return null;

  if (cajaAbierta === false) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm rounded-2xl bg-white p-8 text-center shadow-lg shadow-slate-200">
          <p className="text-5xl">🔒</p>
          <h1 className="mt-4 text-xl font-bold text-navy">Abrí la caja para vender</h1>
          <p className="mt-2 text-slate-500">
            Todavía no abriste la caja hoy. Cada día hay que abrirla antes de vender y cerrarla al terminar.
          </p>
          <Link
            href="/caja"
            className="mt-6 inline-block w-full rounded-xl bg-brand py-3 font-semibold text-white hover:bg-brand-light"
          >
            Abrir caja
          </Link>
          <Link href="/panel" className="mt-3 block text-sm font-medium text-slate-500 hover:text-slate-700">
            ← Volver al panel
          </Link>
        </div>
      </main>
    );
  }

  if (recibo) {
    return (
      <main className="flex flex-1 flex-col items-center p-6">
        <div className="w-full max-w-2xl">
          <div className="py-6">
            <Link href="/panel" className="text-sm font-medium text-slate-500 hover:text-slate-700">
              ← Volver
            </Link>
            <h1 className="text-2xl font-bold text-navy">Venta registrada</h1>
          </div>
          {empresaInfo && (
            <Recibo
              empresa={empresaInfo}
              venta={recibo.venta}
              cliente={recibo.cliente}
              items={recibo.items}
              formato={recibo.formato}
              autoImprimir
              onNuevaVenta={nuevaVenta}
            />
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="flex flex-1 flex-col items-center p-6">
      <div className="w-full max-w-2xl">
        <div className="flex items-start justify-between py-6">
          <div>
            <Link href="/panel" className="text-sm font-medium text-slate-500 hover:text-slate-700">
              ← Volver
            </Link>
            <h1 className="text-2xl font-bold text-navy">Vender</h1>
          </div>
          <div className="text-right">
            {carrito.length > 0 && (
              <Link
                href="/stock"
                className="block text-sm font-semibold text-navy hover:text-brand"
              >
                Ir a Stock a corregir un precio
                <br />
                <span className="font-normal text-slate-400">tu carrito queda guardado</span>
              </Link>
            )}
            <Link href="/presupuestos" className="block text-sm font-semibold text-navy hover:text-brand">
              Presupuestos
            </Link>
            <Link href="/ventas" className="block text-sm font-semibold text-navy hover:text-brand">
              Ventas
            </Link>
          </div>
        </div>

        {remisionId && (
          <div className="mb-4 rounded-2xl border border-navy/30 bg-navy/5 px-5 py-3 text-sm font-semibold text-navy">
            Estás facturando una Nota de Remisión — la mercadería ya salió, esto no vuelve a
            descontar stock.
          </div>
        )}

        {membresiaId && (
          <div className="mb-4 rounded-2xl border border-brand/30 bg-brand/5 px-5 py-3 text-sm font-semibold text-navy">
            Cobrando la cuota de la membresía de {cliente?.nombre || "el cliente"} — pagala al contado o por
            transferencia; al confirmar se renueva el vencimiento.
          </div>
        )}

        {citaId && (
          <div className="mb-4 rounded-2xl border border-brand/30 bg-brand/5 px-5 py-3 text-sm font-semibold text-navy">
            Cobrando la cita de {cliente?.nombre || "el cliente"} — si pidió algún servicio más, buscalo abajo y
            agregalo antes de confirmar la venta.
          </div>
        )}

        {reparacionId && (
          <div className="mb-4 rounded-2xl border border-brand/30 bg-brand/5 px-5 py-3 text-sm font-semibold text-navy">
            Cobrando la reparación de {cliente?.nombre || "el cliente"} — buscá abajo lo que corresponda cobrar
            (servicio, repuestos) y agregalo antes de confirmar la venta.
          </div>
        )}

        {internacionId && (
          <div className="mb-4 rounded-2xl border border-brand/30 bg-brand/5 px-5 py-3 text-sm font-semibold text-navy">
            Cobrando la internación de {cliente?.nombre || "el cliente"} — cargá abajo el total que corresponda
            (días de estadía, tratamientos, productos) antes de confirmar la venta.
          </div>
        )}

        {carrito.length > 0 && (
          <div className="sticky top-0 z-30 mb-4 flex items-center justify-between rounded-2xl border border-slate-200 bg-white/95 px-5 py-3 shadow-md backdrop-blur lg:hidden">
            <p className="text-sm font-semibold text-slate-500">Total</p>
            <p className="text-2xl font-extrabold text-navy">Gs {formatoGs.format(total)}</p>
          </div>
        )}

        <div className="mb-4 flex gap-2">
          {TIPOS_PAGO.map((t) => (
            <button
              key={t.valor}
              onClick={() => cambiarTipoPago(t.valor)}
              className={`flex-1 rounded-xl py-3 text-lg font-bold transition ${
                tipoPago === t.valor
                  ? "bg-navy text-white"
                  : "bg-white text-slate-600 hover:bg-slate-100"
              }`}
            >
              {t.etiqueta}
            </button>
          ))}
        </div>

        {tipoPago === "credito" && !cliente && (
          <div className="mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200">
            <p className="mb-3 font-semibold text-slate-700">
              Elegí el cliente antes de cargar productos
            </p>
            <form onSubmit={buscarCliente} className="flex gap-2">
              <input
                value={busquedaCliente}
                onChange={(e) => setBusquedaCliente(e.target.value)}
                placeholder="Buscar por nombre, cédula o RUC..."
                className="flex-1 rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
              />
              <button type="submit" className="rounded-xl bg-brand px-6 py-3 font-semibold text-white hover:bg-brand-light">
                Buscar
              </button>
            </form>
            {resultadosCliente.length > 0 && (
              <div className="mt-3 flex flex-col gap-2">
                {resultadosCliente.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => seleccionarCliente(c)}
                    className="rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50"
                  >
                    <span className="font-semibold">{c.nombre}</span>{" "}
                    <span className="text-sm text-slate-400">{c.documento}</span>
                  </button>
                ))}
              </div>
            )}

            {creandoClienteRapido ? (
              <form onSubmit={crearClienteRapido} onKeyDown={avanzarConEnter} className="mt-3 rounded-xl border border-slate-200 p-3">
                <p className="mb-2 text-sm font-semibold text-slate-700">Cliente nuevo</p>

                <div className="mb-1 flex gap-2">
                  <input
                    value={nuevoClienteDocumento}
                    onChange={(e) => setNuevoClienteDocumento(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (viaConector) buscarRucClienteRapido();
                      }
                    }}
                    placeholder="Cédula/RUC (opcional)"
                    autoFocus
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                  />
                  {viaConector && (
                    <button
                      type="button"
                      onClick={buscarRucClienteRapido}
                      disabled={buscandoRucCliente || !nuevoClienteDocumento.trim()}
                      className="shrink-0 rounded-lg bg-navy px-3 py-2 text-sm font-semibold text-white hover:bg-navy-2 disabled:opacity-50"
                    >
                      {buscandoRucCliente ? "Buscando…" : "Buscar"}
                    </button>
                  )}
                </div>
                {avisoRucCliente && <p className="mb-2 text-xs text-slate-500">{avisoRucCliente}</p>}

                <input
                  required
                  value={nuevoClienteNombre}
                  onChange={(e) => setNuevoClienteNombre(e.target.value)}
                  placeholder="Nombre y apellido"
                  className="mb-2 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                />
                <input
                  value={nuevoClienteCelular}
                  onChange={(e) => setNuevoClienteCelular(e.target.value)}
                  placeholder="Celular (opcional)"
                  className="mb-2 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                />
                <input
                  type="number"
                  min="0"
                  value={nuevoClienteLineaCredito}
                  onChange={(e) => setNuevoClienteLineaCredito(e.target.value)}
                  placeholder="Línea de crédito (Gs)"
                  className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setCreandoClienteRapido(false)}
                    className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={creandoCliente}
                    className="flex-1 rounded-lg bg-brand py-2 text-sm font-semibold text-white hover:bg-brand-light disabled:opacity-60"
                  >
                    {creandoCliente ? "Creando..." : "Crear y usar este cliente"}
                  </button>
                </div>
              </form>
            ) : (
              <button onClick={abrirClienteRapido} className="mt-3 text-sm font-semibold text-navy hover:text-brand">
                + Crear cliente nuevo
              </button>
            )}
          </div>
        )}

        {tipoPago === "credito" && cliente && (
          <div className="mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200">
            <div className="flex items-center justify-between">
              <div>
                <p className="flex items-center gap-2 text-lg font-bold text-slate-800">
                  {cliente.nombre}
                  {cliente.categoriaCliente && (
                    <span className="rounded-full bg-navy/10 px-2 py-0.5 text-xs font-semibold text-navy">
                      {cliente.categoriaCliente.nombre}
                    </span>
                  )}
                  <InsigniaMembresia membresia={cliente.membresia} />
                </p>
                {empresaInfo?.comisiones_habilitadas &&
                  (cliente.vendedorAsignado ? (
                    <p className="text-xs text-slate-400">Vendedor: {cliente.vendedorAsignado.nombre}</p>
                  ) : (
                    vendedores.length > 0 && (
                      <select
                        value={vendedorId}
                        onChange={(e) => setVendedorId(e.target.value)}
                        className="mb-1 rounded-lg border border-slate-300 px-2 py-1 text-xs"
                      >
                        <option value="">Vendedor (opcional)</option>
                        {vendedores.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.nombre}
                          </option>
                        ))}
                      </select>
                    )
                  ))}
                <button
                  onClick={() => {
                    setCliente(null);
                    setProductosFrecuentes([]);
                    setVendedorId("");
                  }}
                  className="text-sm font-medium text-navy hover:text-brand"
                >
                  Cambiar cliente
                </button>
              </div>
              <div className="text-right">
                <p className={`text-3xl font-extrabold ${colorSaldo(cliente.saldo_disponible, cliente.linea_credito)}`}>
                  Gs {formatoGs.format(cliente.saldo_disponible)}
                </p>
                <p className="text-sm text-slate-400">crédito disponible</p>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <label className="text-sm text-slate-500">Plazo (días):</label>
              <input
                type="number"
                min="1"
                value={diasCreditoOverride}
                onChange={(e) => setDiasCreditoOverride(e.target.value)}
                placeholder={cliente.ciclo_facturacion === "semanal" ? "7 (semanal)" : `${empresaInfo?.plazo_credito_dias ?? 30}`}
                className="w-28 rounded-lg border border-slate-300 px-2 py-1 text-sm"
              />
              <span className="text-xs text-slate-400">Vacío = default del cliente/empresa</span>
            </div>
            <label className="mt-3 flex items-start gap-2">
              <input
                type="checkbox"
                checked={precioContadoCredito}
                onChange={(e) => setPrecioContadoCredito(e.target.checked)}
                className="mt-0.5 h-5 w-5"
              />
              <span className="text-sm text-slate-600">
                <span className="font-semibold text-slate-800">Usar precios de contado</span> aunque la venta sea a crédito
                {cliente.precio_contado_en_credito && <span className="text-slate-400"> (este cliente está marcado así)</span>}
              </span>
            </label>
            {productosFrecuentes.length > 0 && (
              <div className="mt-3 rounded-xl bg-tint p-3">
                <p className="mb-2 text-sm text-navy">Este cliente suele llevar:</p>
                <div className="flex flex-wrap gap-2">
                  {productosFrecuentes.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => agregarAlCarrito(p)}
                      className="rounded-xl border border-navy/30 bg-white px-3 py-2 text-sm font-semibold text-navy hover:bg-navy/10"
                    >
                      + {p.nombre}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {puedeAgregarProductos && (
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
                      {p.precio_libre ? (
                        <span className="block text-xs font-semibold text-navy">Precio y costo libres</span>
                      ) : (
                        <>
                          <span className="block">Gs {formatoGs.format(p[`precio_${usaPrecioContadoEnCredito ? "contado" : tipoPago}`])}</span>
                          <span className="block text-xs">stock {formatoGs.format(p.stock)} {p.unidad_medida}</span>
                        </>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {sugerencia && (
              <div className="mb-4 rounded-xl bg-tint p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm text-navy">
                    Los clientes que llevan <span className="font-semibold">{sugerencia.productoBase.nombre}</span> también
                    compran:
                  </p>
                  <button onClick={() => setSugerencia(null)} className="text-sm text-slate-400 hover:text-slate-600">
                    ✕
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {sugerencia.asociados.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => agregarAlCarrito(a)}
                      className="rounded-xl border border-navy/30 bg-white px-3 py-2 text-sm font-semibold text-navy hover:bg-navy/10"
                    >
                      + {a.nombre}
                      {!a.precio_libre && <> · Gs {formatoGs.format(a[`precio_${usaPrecioContadoEnCredito ? "contado" : tipoPago}`])}</>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {carrito.length === 0 ? (
              <p className="py-10 text-center text-slate-400">Carrito vacío — buscá un producto para empezar</p>
            ) : (
              <div className="flex flex-col divide-y divide-slate-100">
                {carrito.map((i) => (
                  <div key={i.productoId} className="py-3">
                    <div className="flex items-center gap-3">
                      <div className="flex-1">
                        <p className="font-semibold text-slate-800">{i.nombre}</p>
                        {i.precioLibre ? (
                          <p className="text-sm text-slate-400">Servicio con precio y costo libres</p>
                        ) : (
                          <p className="text-sm text-slate-400">
                            Gs {formatoGs.format(precioDe(i, tipoPago, beneficiosCliente))} / {i.unidadMedida}
                            {i.precioFijo != null && <span className="ml-1 text-navy">(precio cotizado)</span>}
                          </p>
                        )}
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {tipoPago === "contado" && i.precioFijo == null && (
                            <button
                              onClick={() => alternarMayorista(i.productoId)}
                              className={`rounded-full px-2 py-0.5 text-xs font-semibold transition ${
                                i.esMayorista ? "bg-navy text-white" : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                              }`}
                            >
                              {i.esMayorista ? "✓ A precio mayorista" : "Vender a precio mayorista"}
                            </button>
                          )}
                          <button
                            onClick={() => abrirDescuento(i)}
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold transition ${
                              i.descuentoMonto > 0
                                ? "bg-brand text-white"
                                : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                            }`}
                          >
                            {i.descuentoMonto > 0 ? `🏷️ -Gs ${formatoGs.format(i.descuentoMonto)}` : "🏷️ Descuento"}
                          </button>
                        </div>
                        {i.descuentoMonto > 0 && i.descuentoMotivo && (
                          <p className="mt-0.5 text-xs text-slate-400">Motivo: {i.descuentoMotivo}</p>
                        )}
                        {descuentoMembresiaDe(i, tipoPago, beneficiosCliente) > 0 && (
                          <p className="mt-0.5 text-xs font-semibold text-emerald-600">
                            ⭐ Membresía {cliente.membresia.plan}: −Gs {formatoGs.format(descuentoMembresiaDe(i, tipoPago, beneficiosCliente))}
                          </p>
                        )}
                      </div>
                      <CampoCantidad
                        value={i.cantidad}
                        onChange={(valor) => cambiarCantidad(i.productoId, valor)}
                        className="w-20 rounded-lg border border-slate-300 px-2 py-2 text-center text-lg"
                      />
                      <p className="w-28 text-right font-bold text-slate-800">
                        Gs {formatoGs.format(subtotalDe(i, tipoPago, beneficiosCliente))}
                      </p>
                      <button
                        onClick={() => quitarDelCarrito(i.productoId)}
                        className="text-red-500 hover:text-red-700"
                      >
                        ✕
                      </button>
                    </div>

                    {i.precioLibre && (
                      <div className="mt-2 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3">
                        <div>
                          <label className="mb-0.5 block text-xs font-medium text-slate-500">Precio al cliente (Gs)</label>
                          <input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            value={i.precioFijo || ""}
                            onChange={(e) => cambiarPrecioLibre(i.productoId, e.target.value)}
                            placeholder="0"
                            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                          />
                        </div>
                        <div>
                          <label className="mb-0.5 block text-xs font-medium text-slate-500">Costo para vos (Gs)</label>
                          <input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            value={i.costoLibre ?? ""}
                            onChange={(e) => cambiarCostoLibre(i.productoId, e.target.value)}
                            placeholder="0"
                            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                          />
                        </div>
                        <p className="col-span-2 text-xs text-slate-400">
                          Por cada {i.unidadMedida || "unidad"}. Ganancia:{" "}
                          <span
                            className={
                              i.costoLibre !== "" && i.costoLibre != null && Number(i.precioFijo) - Number(i.costoLibre) < 0
                                ? "font-semibold text-red-600"
                                : "font-semibold text-slate-600"
                            }
                          >
                            {i.costoLibre !== "" && i.costoLibre != null
                              ? `Gs ${formatoGs.format((Number(i.precioFijo) - Number(i.costoLibre)) * i.cantidad)}`
                              : "cargá el costo"}
                          </span>
                        </p>
                      </div>
                    )}

                    {descuentoAbierto === i.productoId && (
                      <div className="mt-2 rounded-xl bg-slate-50 p-3">
                        <label className="mb-1 block text-xs font-medium text-slate-500">Descuento (Gs)</label>
                        <input
                          type="number"
                          min="0"
                          value={descuentoMontoTexto}
                          onChange={(e) => setDescuentoMontoTexto(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                          placeholder="0"
                        />
                        <button
                          onClick={() => marcarComoRegalo(i)}
                          className="mt-2 rounded-full bg-brand/10 px-3 py-1 text-xs font-semibold text-brand hover:bg-brand/20"
                        >
                          🎁 Regalo — sin cargo
                        </button>
                        <label className="mb-1 mt-2 block text-xs font-medium text-slate-500">
                          Motivo del descuento
                        </label>
                        <input
                          value={descuentoMotivoTexto}
                          onChange={(e) => setDescuentoMotivoTexto(e.target.value)}
                          placeholder="Ej: Regalo de cumpleaños"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                        />
                        <div className="mt-3 flex gap-2">
                          <button
                            onClick={() => aplicarDescuento(i.productoId)}
                            disabled={Number(descuentoMontoTexto) > 0 && !descuentoMotivoTexto.trim()}
                            className="flex-1 rounded-xl bg-navy py-2 font-semibold text-white hover:bg-navy-2 disabled:opacity-50"
                          >
                            Aplicar
                          </button>
                          {i.descuentoMonto > 0 && (
                            <button
                              onClick={() => quitarDescuento(i.productoId)}
                              className="rounded-xl bg-slate-200 px-3 py-2 font-semibold text-slate-600 hover:bg-slate-300"
                            >
                              Quitar
                            </button>
                          )}
                          <button
                            onClick={() => setDescuentoAbierto(null)}
                            className="rounded-xl px-3 py-2 font-semibold text-slate-500 hover:text-slate-700"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {carrito.length > 0 && (
              <div className="mt-4 lg:mt-0 lg:sticky lg:top-6 rounded-2xl bg-white p-5 shadow shadow-slate-200">
                {carrito.length > 0 && tipoPago !== "credito" && (
                  <div className="mb-4 border-b border-slate-200 pb-4">
                    {cliente ? (
                      <div>
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-sm text-slate-400">Cliente</p>
                            <p className="flex items-center gap-2 font-semibold text-slate-800">
                              {cliente.nombre}
                              {cliente.categoriaCliente && (
                                <span className="rounded-full bg-navy/10 px-2 py-0.5 text-xs font-semibold text-navy">
                                  {cliente.categoriaCliente.nombre}
                                </span>
                              )}
                              <InsigniaMembresia membresia={cliente.membresia} />
                            </p>
                            {empresaInfo?.comisiones_habilitadas &&
                              (cliente.vendedorAsignado ? (
                                <p className="text-xs text-slate-400">Vendedor: {cliente.vendedorAsignado.nombre}</p>
                              ) : (
                                vendedores.length > 0 && (
                                  <select
                                    value={vendedorId}
                                    onChange={(e) => setVendedorId(e.target.value)}
                                    className="mt-1 rounded-lg border border-slate-300 px-2 py-1 text-xs"
                                  >
                                    <option value="">Vendedor (opcional)</option>
                                    {vendedores.map((v) => (
                                      <option key={v.id} value={v.id}>
                                        {v.nombre}
                                      </option>
                                    ))}
                                  </select>
                                )
                              ))}
                          </div>
                          <button
                            onClick={() => {
                              setCliente(null);
                              setProductosFrecuentes([]);
                              setVendedorId("");
                            }}
                            className="text-sm font-medium text-red-500 hover:text-red-700"
                          >
                            Quitar
                          </button>
                        </div>
                        {productosFrecuentes.length > 0 && (
                          <div className="mt-3 rounded-xl bg-tint p-3">
                            <p className="mb-2 text-sm text-navy">Este cliente suele llevar:</p>
                            <div className="flex flex-wrap gap-2">
                              {productosFrecuentes.map((p) => (
                                <button
                                  key={p.id}
                                  onClick={() => agregarAlCarrito(p)}
                                  className="rounded-xl border border-navy/30 bg-white px-3 py-2 text-sm font-semibold text-navy hover:bg-navy/10"
                                >
                                  + {p.nombre}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : buscandoClienteOpcional ? (
                      <div>
                        <form onSubmit={buscarCliente} className="flex gap-2">
                          <input
                            value={busquedaCliente}
                            onChange={(e) => setBusquedaCliente(e.target.value)}
                            placeholder="Buscar por nombre, cédula o RUC..."
                            autoFocus
                            className="flex-1 rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                          />
                          <button type="submit" className="rounded-xl bg-brand px-6 py-3 font-semibold text-white hover:bg-brand-light">
                            Buscar
                          </button>
                        </form>
                        {resultadosCliente.length > 0 && (
                          <div className="mt-3 flex flex-col gap-2">
                            {resultadosCliente.map((c) => (
                              <button
                                key={c.id}
                                onClick={() => seleccionarCliente(c)}
                                className="rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50"
                              >
                                <span className="font-semibold">{c.nombre}</span>{" "}
                                <span className="text-sm text-slate-400">{c.documento}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {creandoClienteRapido ? (
                          <form onSubmit={crearClienteRapido} onKeyDown={avanzarConEnter} className="mt-3 rounded-xl border border-slate-200 p-3">
                            <p className="mb-2 text-sm font-semibold text-slate-700">Cliente nuevo</p>

                            <div className="mb-1 flex gap-2">
                              <input
                                value={nuevoClienteDocumento}
                                onChange={(e) => setNuevoClienteDocumento(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (viaConector) buscarRucClienteRapido();
                                  }
                                }}
                                placeholder="Cédula/RUC (opcional)"
                                autoFocus
                                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                              />
                              {viaConector && (
                                <button
                                  type="button"
                                  onClick={buscarRucClienteRapido}
                                  disabled={buscandoRucCliente || !nuevoClienteDocumento.trim()}
                                  className="shrink-0 rounded-lg bg-navy px-3 py-2 text-sm font-semibold text-white hover:bg-navy-2 disabled:opacity-50"
                                >
                                  {buscandoRucCliente ? "Buscando…" : "Buscar"}
                                </button>
                              )}
                            </div>
                            {avisoRucCliente && <p className="mb-2 text-xs text-slate-500">{avisoRucCliente}</p>}

                            <input
                              required
                              value={nuevoClienteNombre}
                              onChange={(e) => setNuevoClienteNombre(e.target.value)}
                              placeholder="Nombre y apellido"
                              className="mb-2 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                            />
                            <input
                              value={nuevoClienteCelular}
                              onChange={(e) => setNuevoClienteCelular(e.target.value)}
                              placeholder="Celular (opcional)"
                              className="mb-2 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                            />
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setCreandoClienteRapido(false)}
                                className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200"
                              >
                                Cancelar
                              </button>
                              <button
                                type="submit"
                                disabled={creandoCliente}
                                className="flex-1 rounded-lg bg-brand py-2 text-sm font-semibold text-white hover:bg-brand-light disabled:opacity-60"
                              >
                                {creandoCliente ? "Creando..." : "Crear y usar este cliente"}
                              </button>
                            </div>
                          </form>
                        ) : (
                          <button onClick={abrirClienteRapido} className="mt-3 text-sm font-semibold text-navy hover:text-brand">
                            + Crear cliente nuevo
                          </button>
                        )}
                      </div>
                    ) : tipoComprobante === "factura_legal" ? (
                      <button
                        onClick={() => setBuscandoClienteOpcional(true)}
                        className="flex w-full items-center justify-between rounded-xl bg-amber-50 px-4 py-3 text-left text-sm font-semibold text-amber-800 hover:bg-amber-100"
                      >
                        <span>⚠️ Factura Legal necesita un cliente asociado</span>
                        <span className="underline">Asociar →</span>
                      </button>
                    ) : (
                      <button
                        onClick={() => setBuscandoClienteOpcional(true)}
                        className="text-sm font-semibold text-navy hover:text-brand"
                      >
                        + Asociar un cliente a esta venta (opcional)
                      </button>
                    )}
                  </div>
                )}
                <p className="mb-2 text-sm font-medium text-slate-500">
                      {tipoPago === "credito" ? "Entrega inicial (opcional)" : "Forma de cobro"}
                    </p>
                    {tipoPago === "credito" && (
                      <p className="mb-2 text-xs text-slate-400">
                        Si el cliente paga una parte ahora, cargá acá cuánto — el resto queda fiado.
                      </p>
                    )}

                    {pagos.length > 0 && (
                      <div className="mb-3 flex flex-col gap-2">
                        {pagos.map((p, indice) => (
                          <div
                            key={indice}
                            className="flex items-center justify-between rounded-xl bg-slate-100 px-4 py-2"
                          >
                            <span className="flex items-center gap-2 font-semibold text-slate-700">
                              {ETIQUETA_FORMA_PAGO[p.formaPago]}
                              {p.cuentaId && (
                                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-600">
                                  {nombreDeCuenta(cuentas, p.cuentaId)}
                                </span>
                              )}
                              {p.anticipoId && (
                                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-700">
                                  Anticipo
                                </span>
                              )}
                            </span>
                            <div className="flex items-center gap-3">
                              <span className="font-semibold text-slate-700">
                                Gs {formatoGs.format(p.monto)}
                              </span>
                              <button
                                onClick={() => quitarPago(indice)}
                                className="text-red-500 hover:text-red-700"
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {restante > 0 ? (
                      <>
                        {pagos.length > 0 && (
                          <p className="mb-2 text-sm font-semibold text-amber-600">
                            {tipoPago === "credito"
                              ? `Queda fiado: Gs ${formatoGs.format(restante)}`
                              : `Falta cubrir: Gs ${formatoGs.format(restante)}`}
                          </p>
                        )}
                        <div className="grid grid-cols-4 gap-1.5">
                          {FORMAS_PAGO.map((f) => (
                            <button
                              key={f.valor}
                              onClick={() => elegirFormaNuevoPago(f.valor)}
                              className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 transition ${
                                nuevoPagoForma === f.valor
                                  ? "bg-navy text-white"
                                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                              }`}
                            >
                              <span className="text-lg leading-none">{ICONO_FORMA_PAGO[f.valor]}</span>
                              {/* Sin lg:sr-only a propósito: "Tarjeta de crédito" y "Tarjeta de
                                  débito" comparten el mismo ícono (💳) - ocultar el texto en
                                  pantalla grande los volvía indistinguibles antes de tocar. */}
                              <span className="text-center text-[11px] font-semibold leading-tight">{f.etiqueta}</span>
                            </button>
                          ))}
                        </div>

                        {nuevoPagoForma && (
                          <div className="mt-3">
                            <label className="mb-1 block text-sm font-medium text-slate-700">
                              Monto {ETIQUETA_FORMA_PAGO[nuevoPagoForma].toLowerCase()} (Gs)
                            </label>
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
                                etiqueta="¿A qué cuenta entró?"
                              />
                            )}
                            {excedeNoEfectivo && (
                              <p className="mt-2 text-sm font-semibold text-red-600">
                                No podés cobrar más del total con {ETIQUETA_FORMA_PAGO[nuevoPagoForma].toLowerCase()} — el excedente solo se puede dar como vuelto en efectivo
                              </p>
                            )}
                            {nuevoPagoForma === "efectivo" &&
                              Number(nuevoPagoMonto) > restante && (
                                <p className="mt-2 text-sm font-semibold text-emerald-600">
                                  Vuelto: Gs {formatoGs.format(Number(nuevoPagoMonto) - restante)}
                                </p>
                              )}
                            <button
                              onClick={agregarPago}
                              disabled={!(Number(nuevoPagoMonto) > 0) || excedeNoEfectivo || faltaCuenta}
                              className="mt-3 w-full rounded-xl bg-brand py-3 font-semibold text-white transition hover:bg-brand-light disabled:opacity-50"
                            >
                              Agregar {ETIQUETA_FORMA_PAGO[nuevoPagoForma].toLowerCase()}
                            </button>
                          </div>
                        )}
                      </>
                    ) : pagos.length > 0 ? (
                      <p className="text-lg font-bold text-emerald-600">
                        {restante < 0
                          ? `Vuelto: Gs ${formatoGs.format(-restante)}`
                          : tipoPago === "credito"
                          ? "Se cobra todo ahora — no queda saldo fiado"
                          : "Total cubierto"}
                      </p>
                    ) : total === 0 && carrito.length > 0 ? (
                      <p className="text-sm font-semibold text-brand">
                        🎁 Venta totalmente descontada — no hay nada para cobrar
                      </p>
                    ) : null}

                <div className="mt-4 border-t border-slate-200 pt-4">
                  <p className="mb-2 text-sm font-medium text-slate-500">Comprobante</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {TIPOS_COMPROBANTE.map((t) => (
                      <button
                        key={t.valor}
                        onClick={() => {
                          setTipoComprobante(t.valor);
                          setAvisoFacturaLegalBloqueada(false);
                        }}
                        className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 transition ${
                          tipoComprobante === t.valor
                            ? "bg-navy text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        <span className="text-lg leading-none">{t.icono}</span>
                        <span className="text-center text-[11px] font-semibold leading-tight">{t.etiqueta}</span>
                      </button>
                    ))}
                    <button
                      onClick={() => {
                        if (!sifenConfigurado) {
                          setAvisoFacturaLegalBloqueada(true);
                          return;
                        }
                        setTipoComprobante("factura_legal");
                      }}
                      className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 transition ${
                        !sifenConfigurado
                          ? "cursor-not-allowed bg-slate-50 text-slate-300"
                          : tipoComprobante === "factura_legal"
                          ? "bg-navy text-white"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                      }`}
                    >
                      <span className="text-lg leading-none">📋</span>
                      <span className="text-center text-[11px] font-semibold leading-tight">
                        Factura Legal{!sifenConfigurado ? " (no config.)" : ""}
                      </span>
                    </button>
                  </div>
                  {avisoFacturaLegalBloqueada && (
                    <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                      Para emitir Factura Legal primero hay que configurar SIFEN en Configuración → Facturación
                      electrónica.
                    </p>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-4">
                  <p className="text-lg font-semibold text-slate-600">Total</p>
                  <p className="text-3xl font-extrabold text-navy">Gs {formatoGs.format(total)}</p>
                </div>

                {sorteoVigente && (
                  <SorteoVenta
                    sorteo={sorteoVigente}
                    cliente={cliente}
                    participante={participante}
                    onParticipante={setParticipante}
                    pendiente={sorteoPendiente}
                    total={total}
                    cupones={cuponesProyectados}
                  />
                )}

                {carrito.some((i) => i.descuentoMonto > 0 || i.precioLibre) && yo?.rol === "cajero" && (
                  <div className="mt-4 border-t border-slate-200 pt-4">
                    <label className="mb-1 block text-sm font-medium text-slate-500">
                      PIN de autorización {carrito.some((i) => i.descuentoMonto > 0) ? "del descuento" : "del precio libre"} (dueño/encargado)
                    </label>
                    <input
                      value={pinDescuento}
                      onChange={(e) => setPinDescuento(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      placeholder="Pedile el PIN a un dueño o encargado"
                      inputMode="numeric"
                      className="w-full rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
                    />
                  </div>
                )}

                {error && (
                  <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
                )}
                {tipoPago !== "credito" && pagos.length === 0 && total > 0 ? (
                  // Sin nada cargado todavia, cobrar el total exacto en
                  // efectivo (el caso más común) es un solo toque - antes
                  // hacían falta 3 (elegir Efectivo, confirmar el monto,
                  // Confirmar venta). Mismo camino que ya usa el atajo
                  // Ctrl+Enter, ahora también visible para el celular.
                  <button
                    onClick={cierreRapido}
                    disabled={enviando || carrito.length === 0}
                    className="mt-4 w-full rounded-xl bg-brand py-4 text-xl font-bold text-white transition hover:bg-brand-light disabled:opacity-60"
                  >
                    {enviando ? "Guardando..." : `Cobrar Gs ${formatoGs.format(total)} en efectivo`}
                  </button>
                ) : (
                  <button
                    onClick={() => confirmarVenta()}
                    disabled={enviando || !puedeConfirmar}
                    className="mt-4 w-full rounded-xl bg-brand py-4 text-xl font-bold text-white transition hover:bg-brand-light disabled:opacity-60"
                  >
                    {enviando ? "Guardando..." : "Confirmar venta"}
                  </button>
                )}
                <p className="mt-2 text-center text-xs text-slate-400">
                  {tipoPago === "credito"
                    ? "Atajo: Ctrl+Shift+Enter fía toda la venta y confirma de una"
                    : "Atajo: Ctrl+Enter cobra en efectivo y confirma de una"}
                </p>
              </div>
          )}
          </div>
        )}
      </div>

      {modalSorteo !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
            <p className="text-lg font-bold text-navy">
              🎟 Esta compra suma {cuponesProyectados} {cuponesProyectados === 1 ? "cupón" : "cupones"}
            </p>
            <p className="mt-1 text-sm text-slate-500">
              Cargá el nombre y el celular del cliente: van impresos en el cupón para llamarlo si gana.
            </p>
            <label className="mb-1 mt-4 block text-sm font-medium text-slate-700">Nombre</label>
            <input
              value={datosSorteo.nombre}
              disabled={!!cliente}
              onChange={(e) => setDatosSorteo({ ...datosSorteo, nombre: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20 disabled:bg-slate-100"
              placeholder="Nombre y apellido"
              autoFocus={!cliente}
            />
            <label className="mb-1 mt-3 block text-sm font-medium text-slate-700">Celular</label>
            <input
              type="tel"
              inputMode="numeric"
              value={datosSorteo.celular}
              onChange={(e) => setDatosSorteo({ ...datosSorteo, celular: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-lg outline-none focus:border-navy focus:ring-2 focus:ring-navy/20"
              placeholder="0981 123 456"
              autoFocus={!!cliente}
            />
            <div className="mt-4 flex flex-col gap-2">
              <button
                disabled={
                  !datosSorteo.nombre.trim() || datosSorteo.celular.replace(/\D/g, "").length < 9 || enviando
                }
                onClick={() => {
                  const pagosPend = modalSorteo.pagos;
                  setModalSorteo(null);
                  confirmarVenta(pagosPend, true, {
                    clienteSorteo: { nombre: datosSorteo.nombre.trim(), celular: datosSorteo.celular.trim() },
                  });
                }}
                className="rounded-xl bg-brand py-3 font-semibold text-white hover:bg-brand-light disabled:cursor-not-allowed disabled:opacity-40"
              >
                Confirmar venta y emitir cupones
              </button>
              <button
                onClick={() => {
                  const pagosPend = modalSorteo.pagos;
                  setModalSorteo(null);
                  confirmarVenta(pagosPend, true, { sinCupones: true });
                }}
                className="rounded-xl bg-slate-100 py-3 font-semibold text-slate-600 hover:bg-slate-200"
              >
                El cliente no participa
              </button>
              <button
                onClick={() => setModalSorteo(null)}
                className="py-1 text-sm font-medium text-slate-400 hover:text-slate-600"
              >
                Volver
              </button>
            </div>
          </div>
        </div>
      )}

      {avisoSinNombre !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
            <p className="text-lg font-bold text-amber-700">Factura Legal sin cliente</p>
            <p className="mt-2 text-sm text-slate-600">
              Esta factura va a salir a nombre de <strong>Consumidor Final</strong>. Si el cliente
              después necesita devolver algo, <strong>no vas a poder hacerle una Nota de Crédito</strong>.
            </p>
            <p className="mt-2 text-sm text-slate-600">
              Si te van a pedir factura legal, conviene cargar el cliente con su RUC o cédula.
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                onClick={() => {
                  setAvisoSinNombre(null);
                  setBuscandoClienteOpcional(true);
                }}
                className="rounded-xl bg-brand py-3 font-semibold text-white hover:bg-brand-light"
              >
                Agregar cliente
              </button>
              <button
                onClick={() => {
                  const pagosPend = avisoSinNombre;
                  setAvisoSinNombre(null);
                  confirmarVenta(pagosPend, true);
                }}
                className="rounded-xl bg-slate-100 py-3 font-semibold text-slate-600 hover:bg-slate-200"
              >
                Emitir a Consumidor Final igual
              </button>
              <button
                onClick={() => setAvisoSinNombre(null)}
                className="py-1 text-sm font-medium text-slate-400 hover:text-slate-600"
              >
                Volver
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
