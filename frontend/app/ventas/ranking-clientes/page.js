"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/api";

const formatoGs = new Intl.NumberFormat("es-PY");
const formatoPct = new Intl.NumberFormat("es-PY", { maximumFractionDigits: 1 });

function fechaISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function periodo(nombre) {
  const hoy = new Date();
  if (nombre === "mes") return { desde: fechaISO(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta: fechaISO(hoy) };
  if (nombre === "mesPasado") {
    return {
      desde: fechaISO(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)),
      hasta: fechaISO(new Date(hoy.getFullYear(), hoy.getMonth(), 0)),
    };
  }
  return { desde: fechaISO(new Date(hoy.getTime() - 89 * 86400000)), hasta: fechaISO(hoy) };
}

function haceDias(iso) {
  const dias = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  return `hace ${dias} días`;
}

const ORDENES = [
  { valor: "ganancia", etiqueta: "Más ganancia" },
  { valor: "compras", etiqueta: "Más compras" },
  { valor: "margen", etiqueta: "Mejor margen" },
  { valor: "ticket", etiqueta: "Ticket promedio" },
];

function Tarjeta({ titulo, valor, ayuda }) {
  return (
    <div className="rounded-2xl bg-white p-4 text-center shadow shadow-slate-200">
      <p className="text-xs text-slate-400">{titulo}</p>
      <p className="text-lg font-extrabold text-navy">{valor}</p>
      {ayuda && <p className="mt-0.5 text-[11px] text-slate-400">{ayuda}</p>}
    </div>
  );
}

export default function RankingClientes() {
  const router = useRouter();
  const [periodoActivo, setPeriodoActivo] = useState("mes");
  const [desde, setDesde] = useState(periodo("mes").desde);
  const [hasta, setHasta] = useState(periodo("mes").hasta);
  const [soloContado, setSoloContado] = useState(false);
  const [orden, setOrden] = useState("ganancia");
  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  const cargar = useCallback(async (d, h, contado) => {
    setCargando(true);
    setError("");
    try {
      setDatos(await apiFetch(`/api/ventas/ranking-clientes?desde=${d}&hasta=${h}&soloContado=${contado ? 1 : 0}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    if (!localStorage.getItem("empremas_token")) {
      router.push("/");
      return;
    }
    cargar(desde, hasta, soloContado);
  }, [desde, hasta, soloContado, cargar, router]);

  function elegirPeriodo(nombre) {
    setPeriodoActivo(nombre);
    const p = periodo(nombre);
    setDesde(p.desde);
    setHasta(p.hasta);
  }

  const lista = useMemo(() => {
    if (!datos) return [];
    const clave = { ganancia: "ganancia", compras: "compras", margen: "margenPct", ticket: "ticketPromedio" }[orden];
    return [...datos.clientes].sort((a, b) => b[clave] - a[clave]);
  }, [datos, orden]);

  const boton = (activo) =>
    `rounded-xl py-2 text-sm font-semibold transition ${activo ? "bg-navy text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`;

  return (
    <main className="flex flex-1 flex-col items-center p-6">
      <div className="w-full max-w-3xl">
        <div className="py-6">
          <Link href="/ventas" className="text-sm font-medium text-slate-500 hover:text-slate-700">
            ← Volver
          </Link>
          <h1 className="text-2xl font-bold text-navy">Ranking de clientes</h1>
          <p className="text-sm text-slate-500">
            Quiénes te compran más y quiénes te dejan más ganancia. La ganancia es sin IVA (lo cobrado menos el costo de la
            mercadería al vender). Las ventas a Consumidor Final no se atribuyen a ningún cliente.
          </p>
        </div>

        <div className="mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200">
          <p className="mb-2 text-sm font-medium text-slate-500">Período</p>
          <div className="mb-3 grid grid-cols-3 gap-2">
            {[
              { valor: "mes", etiqueta: "Este mes" },
              { valor: "mesPasado", etiqueta: "Mes pasado" },
              { valor: "90", etiqueta: "Últimos 90 días" },
            ].map((p) => (
              <button key={p.valor} onClick={() => elegirPeriodo(p.valor)} className={boton(periodoActivo === p.valor)}>
                {p.etiqueta}
              </button>
            ))}
          </div>
          <div className="mb-3 grid grid-cols-2 gap-2">
            <input
              type="date"
              value={desde}
              onChange={(e) => {
                setPeriodoActivo("");
                e.target.value && setDesde(e.target.value);
              }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              aria-label="Desde"
            />
            <input
              type="date"
              value={hasta}
              onChange={(e) => {
                setPeriodoActivo("");
                e.target.value && setHasta(e.target.value);
              }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              aria-label="Hasta"
            />
          </div>
          <p className="mb-2 text-sm font-medium text-slate-500">Ventas que cuentan</p>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => setSoloContado(false)} className={boton(!soloContado)}>
              Todas
            </button>
            <button onClick={() => setSoloContado(true)} className={boton(soloContado)}>
              Solo contado
            </button>
          </div>
          {soloContado && <p className="mt-2 text-xs text-slate-400">Incluye las ventas al contado y mayoristas, que se cobran en el momento.</p>}
        </div>

        {error && <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {cargando && <p className="py-8 text-center text-slate-400">Cargando...</p>}

        {datos && !cargando && (
          <>
            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Tarjeta titulo="Clientes con compras" valor={datos.clientes.length} />
              <Tarjeta titulo="Comprado" valor={`Gs ${formatoGs.format(datos.general.compras)}`} ayuda="con IVA" />
              <Tarjeta titulo="Ganancia" valor={`Gs ${formatoGs.format(datos.general.ganancia)}`} ayuda="sin IVA" />
              <Tarjeta titulo="Margen general" valor={`${formatoPct.format(datos.general.margenPct)} %`} />
            </div>

            {datos.truncado && (
              <p className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-700">
                Hay más de 1.000 clientes en este período y no entran todos. Elegí un período más corto.
              </p>
            )}

            <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {ORDENES.map((o) => (
                <button key={o.valor} onClick={() => setOrden(o.valor)} className={boton(orden === o.valor)}>
                  {o.etiqueta}
                </button>
              ))}
            </div>

            {lista.length === 0 ? (
              <p className="rounded-2xl bg-white p-8 text-center text-slate-400 shadow shadow-slate-200">
                No hay compras de clientes identificados en este período.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 rounded-2xl bg-white shadow shadow-slate-200">
                {lista.map((c, i) => (
                  <Link key={c.id} href={`/clientes/${c.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                    <span className="w-6 shrink-0 text-center text-sm font-bold text-slate-400">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-800">{c.nombre}</p>
                      <p className="text-xs text-slate-400">
                        {c.visitas} {c.visitas === 1 ? "compra" : "compras"} · ticket Gs {formatoGs.format(c.ticketPromedio)} · última {haceDias(c.ultimaCompra)}
                      </p>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {c.margenBajo && (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                            Compra mucho, deja poco margen
                          </span>
                        )}
                        {c.lineasSinCosto > 0 && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                            Hay productos sin costo cargado: la ganancia puede estar inflada
                          </span>
                        )}
                        {c.pendiente > 0 && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                            Debe Gs {formatoGs.format(c.pendiente)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-sm font-bold text-navy">Gs {formatoGs.format(c.ganancia)}</p>
                      <p className="text-xs text-slate-500">de Gs {formatoGs.format(c.compras)}</p>
                      <p className={`text-xs font-semibold ${c.margenBajo ? "text-red-600" : "text-emerald-700"}`}>
                        margen {formatoPct.format(c.margenPct)} %
                      </p>
                    </div>
                  </Link>
                ))}
              </div>
            )}

            {datos.sinIdentificar && (
              <div className="mt-4 rounded-2xl bg-slate-50 p-4 text-sm text-slate-600">
                <p className="font-semibold text-slate-700">Sin cliente identificado (Consumidor Final)</p>
                <p>
                  {datos.sinIdentificar.visitas} ventas · Gs {formatoGs.format(datos.sinIdentificar.compras)} · ganancia Gs{" "}
                  {formatoGs.format(datos.sinIdentificar.ganancia)}. Si elegís al cliente al cobrar, estas compras se suman a su
                  ranking.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
