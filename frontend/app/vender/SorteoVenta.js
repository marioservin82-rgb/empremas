"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";

const formatoGs = new Intl.NumberFormat("es-PY");

// Recuadro del sorteo en la pantalla de Vender: muestra cuanto lleva
// acumulado el cliente y cuanto le falta para el proximo cupon, y permite
// identificar al cliente por celular (sin elegirlo de la lista) para que
// tambien las compras chicas sumen al sorteo.
//   sorteo      campana vigente ({ nombre, montoPorCupon })
//   cliente     cliente elegido en la venta (o null)
//   participante  { nombre, celular, pendiente } identificado por celular (o null)
//   pendiente   Gs que ya lleva acumulados quien este identificado
//   cupones     cupones que sumaria esta compra
export default function SorteoVenta({ sorteo, cliente, participante, onParticipante, pendiente, total, cupones }) {
  const [celular, setCelular] = useState("");
  const [nombre, setNombre] = useState("");
  const [paso, setPaso] = useState("celular"); // "celular" | "nombre"
  const [buscando, setBuscando] = useState(false);
  const [error, setError] = useState("");

  const monto = Number(sorteo.montoPorCupon);
  const identificado = !!cliente || !!participante;
  const quien = cliente?.nombre || participante?.nombre;
  const queda = pendiente + total - cupones * monto;
  const falta = monto - queda;
  const celularValido = celular.replace(/\D/g, "").length >= 9;

  async function buscar(e) {
    e.preventDefault();
    if (!celularValido || buscando) return;
    setBuscando(true);
    setError("");
    try {
      const d = await apiFetch(`/api/sorteos/actual?celular=${encodeURIComponent(celular)}`);
      if (d.participante?.existe) {
        onParticipante({ nombre: d.participante.nombre, celular: d.participante.celular, pendiente: d.participante.pendiente });
        setCelular("");
      } else {
        setPaso("nombre");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBuscando(false);
    }
  }

  function usarNuevo(e) {
    e.preventDefault();
    if (!nombre.trim()) return;
    onParticipante({ nombre: nombre.trim(), celular: celular.trim(), pendiente: 0 });
    setCelular("");
    setNombre("");
    setPaso("celular");
  }

  const campo =
    "min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-navy focus:ring-2 focus:ring-navy/20";

  return (
    <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
      <p className={`font-semibold ${cupones > 0 ? "text-emerald-700" : "text-slate-600"}`}>
        🎟 {sorteo.nombre}: cada Gs {formatoGs.format(monto)} de compras al contado = 1 cupón
      </p>

      {identificado ? (
        <div className="mt-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-slate-700">
              <b>{quien}</b> lleva acumulado Gs {formatoGs.format(pendiente)}.{" "}
              {cupones > 0 ? (
                <span className="font-semibold text-emerald-700">
                  Esta compra suma {cupones} {cupones === 1 ? "cupón" : "cupones"}
                  {queda > 0 ? ` y le sobran Gs ${formatoGs.format(queda)}.` : "."}
                </span>
              ) : (
                <span>
                  Con esta compra queda en Gs {formatoGs.format(queda)}: le faltan Gs {formatoGs.format(falta)} para el próximo cupón.
                </span>
              )}
            </p>
            {participante && !cliente && (
              <button type="button" onClick={() => onParticipante(null)} className="shrink-0 text-xs font-medium text-red-500 hover:text-red-700">
                Quitar
              </button>
            )}
          </div>
        </div>
      ) : paso === "celular" ? (
        <form onSubmit={buscar} className="mt-1">
          <p className="mb-1 text-slate-500">Sin identificar al cliente, esta compra no suma al sorteo.</p>
          <div className="flex gap-2">
            <input
              type="tel"
              inputMode="numeric"
              value={celular}
              onChange={(e) => setCelular(e.target.value)}
              placeholder="Celular del cliente"
              className={campo}
            />
            <button
              type="submit"
              disabled={!celularValido || buscando}
              className="shrink-0 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-2 disabled:opacity-40"
            >
              {buscando ? "Buscando…" : "Identificar"}
            </button>
          </div>
          {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
        </form>
      ) : (
        <form onSubmit={usarNuevo} className="mt-1">
          <p className="mb-1 text-slate-500">No hay un cliente con el celular {celular}. Cargá el nombre para anotarlo en el sorteo.</p>
          <div className="flex gap-2">
            <input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Nombre y apellido" autoFocus className={campo} />
            <button
              type="submit"
              disabled={!nombre.trim()}
              className="shrink-0 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-light disabled:opacity-40"
            >
              Usar
            </button>
            <button
              type="button"
              onClick={() => setPaso("celular")}
              className="shrink-0 rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200"
            >
              Atrás
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
