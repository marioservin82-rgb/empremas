"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import SelectorCuenta from "@/components/SelectorCuenta";
import { useCuentasPago } from "@/lib/cuentasPago";

const formatoGs = new Intl.NumberFormat("es-PY");

const ETIQUETA_CATEGORIA = {
  servicios_fijos: "Servicios fijos",
  software_suscripciones: "Software y suscripciones",
  personal: "Personal",
  vehiculo_transporte: "Vehículo / Transporte",
  equipos_inversion: "Equipos e inversión",
  otros: "Otros",
};

const FORMAS_PAGO = [
  { valor: "efectivo", etiqueta: "Efectivo" },
  { valor: "transferencia", etiqueta: "Transferencia" },
  { valor: "tarjeta_credito", etiqueta: "Tarjeta de crédito" },
  { valor: "tarjeta_debito", etiqueta: "Tarjeta de débito" },
];
const ETIQUETA_FORMA_PAGO = Object.fromEntries(FORMAS_PAGO.map((f) => [f.valor, f.etiqueta]));

function fechaISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fechaCorta(f) {
  return new Date(`${f.slice(0, 10)}T00:00:00`).toLocaleDateString("es-PY");
}

function nombreMes(f) {
  const t = new Date(`${f.slice(0, 10)}T00:00:00`).toLocaleDateString("es-PY", { month: "long", year: "numeric" });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// Estado del vencimiento: { texto, clase } o null si el gasto no tiene fecha.
function estadoVencimiento(venc) {
  if (!venc) return null;
  const hoy = new Date(`${fechaISO(new Date())}T00:00:00`);
  const dias = Math.round((new Date(`${venc.slice(0, 10)}T00:00:00`) - hoy) / 86400000);
  if (dias < 0) return { texto: `Vencido hace ${-dias} ${dias === -1 ? "día" : "días"}`, clase: "bg-red-100 text-red-700" };
  if (dias === 0) return { texto: "Vence hoy", clase: "bg-red-100 text-red-700" };
  if (dias <= 3) return { texto: `Vence en ${dias} ${dias === 1 ? "día" : "días"}`, clase: "bg-amber-100 text-amber-700" };
  return { texto: `Vence el ${fechaCorta(venc)}`, clase: "bg-slate-100 text-slate-600" };
}

function FormularioPago({ gasto, hayTurnoAbierto, onListo, onCancelar }) {
  const { cuentas, principalId } = useCuentasPago();
  const [monto, setMonto] = useState(String(Math.round(Number(gasto.monto))));
  const [fechaPago, setFechaPago] = useState(fechaISO(new Date()));
  const [formaPago, setFormaPago] = useState("");
  const [origen, setOrigen] = useState(hayTurnoAbierto ? "caja" : "administracion");
  const [cuentaId, setCuentaId] = useState("");
  const [nroOperacion, setNroOperacion] = useState("");
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);

  const campo = "mb-3 w-full rounded-xl border border-slate-300 px-4 py-2 text-lg outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-100";
  const etiqueta = "mb-1 block text-sm font-medium text-slate-700";

  async function confirmar(e) {
    e.preventDefault();
    setError("");
    if (!(Number(monto) > 0)) {
      setError("Poné el monto real que pagaste");
      return;
    }
    if (!formaPago) {
      setError("Indicá cómo se pagó");
      return;
    }
    if (formaPago === "transferencia" && cuentas.length > 0 && !cuentaId) {
      setError("Elegí de qué cuenta salió la transferencia");
      return;
    }
    setGuardando(true);
    try {
      await apiFetch(`/api/gastos/${gasto.id}/confirmar-pago`, {
        method: "POST",
        body: JSON.stringify({
          monto: Number(monto),
          fechaPago,
          formaPago,
          origen: formaPago === "efectivo" ? origen : undefined,
          ...(formaPago === "transferencia" ? { cuentaId: cuentaId || undefined, nroOperacion: nroOperacion.trim() || undefined } : {}),
        }),
      });
      onListo();
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <form onSubmit={confirmar} className="mt-3 rounded-xl bg-slate-50 p-4">
      <label className={etiqueta}>Monto real que pagaste (Gs)</label>
      <input type="number" min="1" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} />
      {Number(monto) > 0 && Number(monto) !== Number(gasto.monto_estimado ?? gasto.monto) && (
        <p className="-mt-2 mb-3 text-xs text-slate-500">
          Estimado: Gs {formatoGs.format(gasto.monto_estimado ?? gasto.monto)} · diferencia{" "}
          {Number(monto) > Number(gasto.monto_estimado ?? gasto.monto) ? "+" : "−"}Gs{" "}
          {formatoGs.format(Math.abs(Number(monto) - Number(gasto.monto_estimado ?? gasto.monto)))}
        </p>
      )}

      <label className={etiqueta}>Fecha de pago</label>
      <input type="date" value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} className={campo} />

      <p className={etiqueta}>¿Cómo se pagó?</p>
      <div className="mb-3 grid grid-cols-2 gap-2">
        {FORMAS_PAGO.map((f) => (
          <button
            key={f.valor}
            type="button"
            onClick={() => {
              setFormaPago(f.valor);
              setCuentaId(f.valor === "transferencia" ? principalId : "");
              setNroOperacion("");
            }}
            className={`rounded-xl py-2 text-sm font-semibold transition ${
              formaPago === f.valor ? "bg-amber-600 text-white" : "bg-white text-slate-600 hover:bg-slate-200"
            }`}
          >
            {f.etiqueta}
          </button>
        ))}
      </div>

      {formaPago === "transferencia" && (
        <div className="mb-3">
          <SelectorCuenta
            cuentas={cuentas}
            cuentaId={cuentaId}
            onCuentaId={setCuentaId}
            nroOperacion={nroOperacion}
            onNroOperacion={setNroOperacion}
            etiqueta="¿De qué cuenta salió?"
          />
        </div>
      )}

      {formaPago === "efectivo" && (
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
                onClick={() => setOrigen(o.valor)}
                disabled={o.valor === "caja" && !hayTurnoAbierto}
                className={`rounded-xl py-2 text-sm font-semibold transition ${
                  origen === o.valor ? "bg-navy text-white" : "bg-white text-slate-600 hover:bg-slate-200"
                } disabled:opacity-40`}
              >
                {o.texto}
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {!hayTurnoAbierto
              ? "No hay una caja abierta — este pago va como administración."
              : origen === "caja"
              ? "Se registra solo como retiro de caja, no hace falta cargarlo aparte."
              : "No afecta la caja."}
          </p>
        </div>
      )}

      {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="submit"
          disabled={guardando}
          className="rounded-xl bg-amber-600 py-3 font-semibold text-white transition hover:bg-amber-700 disabled:opacity-60"
        >
          {guardando ? "Guardando..." : "Confirmar pago"}
        </button>
        <button type="button" onClick={onCancelar} className="rounded-xl bg-white py-3 font-semibold text-slate-600 hover:bg-slate-200">
          Cancelar
        </button>
      </div>
    </form>
  );
}

function TarjetaGasto({ gasto, abierto, onAbrir, onCerrar, hayTurnoAbierto, onCambio, onOmitir, etiquetaBoton, nota }) {
  const venc = estadoVencimiento(gasto.fecha_vencimiento);
  return (
    <div className="rounded-2xl bg-white p-4 shadow shadow-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-slate-800">{gasto.descripcion}</p>
          <p className="text-xs text-slate-400">
            {ETIQUETA_CATEGORIA[gasto.categoria]} · {nombreMes(gasto.fecha_gasto)}
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            {venc && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${venc.clase}`}>{venc.texto}</span>}
            {nota && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">{nota}</span>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-bold text-slate-800">Gs {formatoGs.format(gasto.monto)}</p>
          <p className="text-[11px] text-slate-400">estimado</p>
        </div>
      </div>
      {!abierto && (
        <div className="mt-3 flex items-center justify-between gap-2">
          <button onClick={onAbrir} className="rounded-xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700">
            {etiquetaBoton}
          </button>
          {onOmitir && (
            <button onClick={onOmitir} className="text-xs font-semibold text-slate-400 hover:text-slate-600">
              Este mes no llegó / no se paga
            </button>
          )}
        </div>
      )}
      {abierto && <FormularioPago gasto={gasto} hayTurnoAbierto={hayTurnoAbierto} onListo={onCambio} onCancelar={onCerrar} />}
    </div>
  );
}

export default function PorPagar() {
  const router = useRouter();
  const [datos, setDatos] = useState(null);
  const [abierto, setAbierto] = useState(null);
  const [hayTurnoAbierto, setHayTurnoAbierto] = useState(false);
  const [error, setError] = useState("");

  const cargar = useCallback(() => {
    apiFetch("/api/gastos/por-pagar")
      .then((d) => {
        setDatos(d);
        setAbierto(null);
      })
      .catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!localStorage.getItem("empremas_token")) {
      router.push("/");
      return;
    }
    cargar();
    apiFetch("/api/turnos/actual")
      .then((t) => setHayTurnoAbierto(!!t))
      .catch(() => {});
  }, [router, cargar]);

  async function accion(id, ruta) {
    setError("");
    try {
      await apiFetch(`/api/gastos/${id}/${ruta}`, { method: "POST", body: JSON.stringify({}) });
      cargar();
    } catch (err) {
      setError(err.message);
    }
  }

  const totalEstimado = datos ? datos.pendientes.reduce((s, g) => s + Number(g.monto), 0) : 0;

  return (
    <main className="flex flex-1 flex-col items-center p-6">
      <div className="w-full max-w-md">
        <div className="py-6">
          <Link href="/gastos" className="text-sm font-medium text-slate-500 hover:text-slate-700">
            ← Volver
          </Link>
          <h1 className="text-2xl font-bold text-navy">Por pagar</h1>
          <p className="mt-1 text-sm text-slate-500">
            Los gastos fijos de cada mes aparecen acá con un monto estimado. No cuentan en el balance hasta que confirmás el
            pago con el monto real.
          </p>
        </div>

        {error && <p className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {!datos && !error && <p className="text-slate-500">Cargando...</p>}

        {datos && (
          <>
            <div className="mb-4 rounded-2xl bg-white p-5 text-center shadow shadow-slate-200">
              <p className="text-xs text-slate-400">Falta pagar (estimado)</p>
              <p className="text-3xl font-extrabold text-navy">Gs {formatoGs.format(totalEstimado)}</p>
              <p className="text-xs text-slate-400">
                {datos.pendientes.length} {datos.pendientes.length === 1 ? "gasto pendiente" : "gastos pendientes"}
              </p>
            </div>

            {datos.pendientes.length === 0 ? (
              <p className="mb-6 rounded-2xl bg-emerald-50 p-4 text-center text-sm font-medium text-emerald-700">
                No tenés gastos fijos pendientes. Todo al día.
              </p>
            ) : (
              <div className="mb-6 flex flex-col gap-3">
                {datos.pendientes.map((g) => (
                  <TarjetaGasto
                    key={g.id}
                    gasto={g}
                    abierto={abierto === g.id}
                    onAbrir={() => setAbierto(g.id)}
                    onCerrar={() => setAbierto(null)}
                    hayTurnoAbierto={hayTurnoAbierto}
                    onCambio={cargar}
                    onOmitir={() => accion(g.id, "omitir")}
                    etiquetaBoton="Confirmar pago"
                  />
                ))}
              </div>
            )}

            {datos.sinDatos.length > 0 && (
              <>
                <h2 className="mb-1 text-sm font-medium text-slate-500">Cargados antes, sin datos de pago</h2>
                <p className="mb-2 text-xs text-slate-400">
                  Se precargaron solos antes de este control: ya cuentan en el balance con el monto estimado. Completá el pago
                  real para dejar el monto, la forma de pago y la caja o cuenta bien registrados.
                </p>
                <div className="mb-6 flex flex-col gap-3">
                  {datos.sinDatos.map((g) => (
                    <TarjetaGasto
                      key={g.id}
                      gasto={g}
                      abierto={abierto === g.id}
                      onAbrir={() => setAbierto(g.id)}
                      onCerrar={() => setAbierto(null)}
                      hayTurnoAbierto={hayTurnoAbierto}
                      onCambio={cargar}
                      etiquetaBoton="Completar pago"
                      nota="Ya cuenta en el balance"
                    />
                  ))}
                </div>
              </>
            )}

            {datos.confirmados.length > 0 && (
              <>
                <h2 className="mb-2 text-sm font-medium text-slate-500">Pagados este mes</h2>
                <div className="flex flex-col gap-2">
                  {datos.confirmados.map((g) => (
                    <div key={g.id} className="flex items-center justify-between gap-3 rounded-xl bg-white p-4 shadow shadow-slate-200">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-800">{g.descripcion}</p>
                        <p className="text-xs text-slate-400">
                          {g.fecha_pago ? `Pagado el ${fechaCorta(g.fecha_pago)}` : "Pagado"} · {ETIQUETA_FORMA_PAGO[g.forma_pago]}
                          {g.origen === "caja" && " (de la caja)"}
                        </p>
                        {g.monto_estimado && Number(g.monto_estimado) !== Number(g.monto) && (
                          <p className="text-[11px] text-slate-400">Estimado Gs {formatoGs.format(g.monto_estimado)}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className="font-bold text-slate-800">Gs {formatoGs.format(g.monto)}</span>
                        <button
                          onClick={() => accion(g.id, "deshacer-pago")}
                          className="text-xs font-semibold text-slate-400 hover:text-slate-600"
                        >
                          Deshacer
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
