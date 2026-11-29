"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/api";

const formatoGs = new Intl.NumberFormat("es-PY");

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function mesActual() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function moverMes(mes, delta) {
  const [a, m] = mes.split("-").map(Number);
  const d = new Date(a, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function rangoDelMes(mes) {
  const [a, m] = mes.split("-").map(Number);
  const ultimo = new Date(a, m, 0).getDate();
  return { desde: `${mes}-01`, hasta: `${mes}-${String(ultimo).padStart(2, "0")}` };
}

function etiquetaMes(mes) {
  const [a, m] = mes.split("-").map(Number);
  const nombre = MESES[m - 1];
  return `${nombre[0].toUpperCase()}${nombre.slice(1)} de ${a}`;
}

function fechaCorta(f) {
  const [a, m, d] = f.split("-");
  return `${d}/${m}/${a}`;
}

const ETIQUETA_TIPO = { factura: "Factura", nota_credito: "Nota de crédito", nota_debito: "Nota de débito" };
const ESTILO_TIPO = {
  factura: "bg-emerald-100 text-emerald-700",
  nota_credito: "bg-amber-100 text-amber-700",
  nota_debito: "bg-sky-100 text-sky-700",
};

function Tarjeta({ titulo, valor }) {
  return (
    <div className="rounded-2xl bg-white p-4 text-center shadow shadow-slate-200">
      <p className="text-xs text-slate-400">{titulo}</p>
      <p className="text-lg font-extrabold text-navy">{valor}</p>
    </div>
  );
}

// Excel en español (Paraguay) separa columnas con ";" y necesita el BOM para
// abrir bien los acentos.
function celdaCsv(v) {
  const s = String(v ?? "");
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function descargarExcel(datos, mes) {
  const filas = [["Asiento", "Fecha", "Tipo", "Documento", "Cliente", "RUC/CI", "Glosa", "Código", "Cuenta", "Debe", "Haber"]];
  for (const a of datos.asientos) {
    const base = [a.numero, fechaCorta(a.fecha), ETIQUETA_TIPO[a.tipo], a.documento, a.cliente, a.ruc, a.glosa];
    if (a.lineas.length === 0) filas.push([...base, "", "", 0, 0]);
    for (const l of a.lineas) filas.push([...base, l.codigo, l.nombre, l.debe, l.haber]);
  }
  filas.push([]);
  filas.push(["", "", "", "", "", "", "TOTALES", "", "", datos.totales.debe, datos.totales.haber]);
  const csv = "﻿" + filas.map((f) => f.map(celdaCsv).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `libro-diario-${mes}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function LibroDiario() {
  const router = useRouter();
  const [mes, setMes] = useState(mesActual());
  const [datos, setDatos] = useState(null);
  const [yo, setYo] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [editando, setEditando] = useState(false);
  const [cuentasEdit, setCuentasEdit] = useState([]);
  const [guardando, setGuardando] = useState(false);
  const [mensajeCuentas, setMensajeCuentas] = useState("");

  const cargar = useCallback(async (m) => {
    setCargando(true);
    setError("");
    try {
      const { desde, hasta } = rangoDelMes(m);
      setDatos(await apiFetch(`/api/libro-diario?desde=${desde}&hasta=${hasta}`));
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
    apiFetch("/api/usuarios/yo").then(setYo).catch(() => {});
  }, [router]);

  useEffect(() => {
    if (localStorage.getItem("empremas_token")) cargar(mes);
  }, [mes, cargar]);

  const puedeEditarCuentas = yo?.rol === "dueno" || yo?.rol === "contador";
  const esContador = yo?.rol === "contador";

  function abrirEdicion() {
    setCuentasEdit(datos.cuentas.map((c) => ({ ...c })));
    setMensajeCuentas("");
    setEditando(true);
  }

  async function guardarCuentas() {
    setGuardando(true);
    setMensajeCuentas("");
    try {
      await apiFetch("/api/libro-diario/cuentas", { method: "PUT", body: JSON.stringify({ cuentas: cuentasEdit }) });
      setEditando(false);
      await cargar(mes);
    } catch (err) {
      setMensajeCuentas(err.message);
    } finally {
      setGuardando(false);
    }
  }

  function cerrarSesion() {
    localStorage.removeItem("empremas_token");
    router.push("/");
  }

  const campo = "w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 outline-none focus:border-brand";

  return (
    <main className="flex flex-1 flex-col items-center p-6">
      <div className="w-full max-w-4xl">
        <div className="flex items-start justify-between gap-3 py-6">
          <div>
            {esContador ? (
              <p className="text-sm font-medium text-slate-500">Acceso de contador</p>
            ) : (
              <Link href="/ventas" className="text-sm font-medium text-slate-500 hover:text-slate-700">
                ← Volver
              </Link>
            )}
            <h1 className="text-2xl font-bold text-navy">Libro Diario</h1>
            <p className="text-sm text-slate-500">
              Asientos de las Facturas Legales emitidas (aprobadas por SIFEN), con sus notas de crédito y débito. Las facturas
              anuladas figuran con importe cero para no perder el número. No incluye el costo de ventas ni los cobros
              posteriores de ventas a crédito.
              {datos?.empresa && (
                <span className="block text-slate-400">
                  {datos.empresa.razon_social} · RUC {datos.empresa.ruc}
                </span>
              )}
            </p>
          </div>
          {esContador && (
            <button onClick={cerrarSesion} className="shrink-0 rounded-xl bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200">
              Cerrar sesión
            </button>
          )}
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl bg-white p-4 shadow shadow-slate-200">
          <button onClick={() => setMes(moverMes(mes, -1))} className="rounded-xl bg-slate-100 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-200" aria-label="Mes anterior">
            ←
          </button>
          <div className="min-w-0 flex-1 text-center">
            <p className="font-bold text-navy">{etiquetaMes(mes)}</p>
          </div>
          <button onClick={() => setMes(moverMes(mes, 1))} className="rounded-xl bg-slate-100 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-200" aria-label="Mes siguiente">
            →
          </button>
          <input
            type="month"
            value={mes}
            onChange={(e) => e.target.value && setMes(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"
            aria-label="Elegir mes"
          />
          <button
            onClick={() => descargarExcel(datos, mes)}
            disabled={!datos || datos.asientos.length === 0}
            className="rounded-xl bg-brand px-4 py-2 font-semibold text-white hover:bg-brand-light disabled:opacity-40"
          >
            Descargar Excel
          </button>
        </div>

        {error && <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {cargando && <p className="py-8 text-center text-slate-400">Cargando...</p>}

        {datos && !cargando && (
          <>
            {datos.truncado && (
              <p className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-700">
                Hay más de 5.000 facturas en este mes y no entran todas. Elegí un período más corto.
              </p>
            )}

            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Tarjeta titulo="Facturas" valor={datos.totales.facturas} />
              <Tarjeta titulo="Anuladas" valor={datos.totales.anuladas} />
              <Tarjeta titulo="Notas de crédito/débito" valor={datos.totales.notas} />
              <Tarjeta titulo="Total del Debe = Haber" valor={`Gs ${formatoGs.format(datos.totales.debe)}`} />
            </div>

            {datos.resumenCuentas.length > 0 && (
              <div className="mb-4 rounded-2xl bg-white p-5 shadow shadow-slate-200">
                <p className="mb-2 text-sm font-medium text-slate-500">Resumen por cuenta del mes</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead>
                      <tr className="text-left text-xs text-slate-400">
                        <th className="py-1 pr-3 font-medium">Código</th>
                        <th className="py-1 pr-3 font-medium">Cuenta</th>
                        <th className="py-1 pr-3 text-right font-medium">Debe</th>
                        <th className="py-1 text-right font-medium">Haber</th>
                      </tr>
                    </thead>
                    <tbody>
                      {datos.resumenCuentas.map((c) => (
                        <tr key={c.clave} className="border-t border-slate-100">
                          <td className="py-1.5 pr-3 text-slate-500">{c.codigo}</td>
                          <td className="py-1.5 pr-3 text-slate-800">{c.nombre}</td>
                          <td className="py-1.5 pr-3 text-right">{c.debe ? formatoGs.format(c.debe) : ""}</td>
                          <td className="py-1.5 text-right">{c.haber ? formatoGs.format(c.haber) : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {datos.asientos.length === 0 ? (
              <p className="rounded-2xl bg-white p-8 text-center text-slate-400 shadow shadow-slate-200">
                No hay Facturas Legales aprobadas en {etiquetaMes(mes)}.
              </p>
            ) : (
              <div className="space-y-3">
                {datos.asientos.map((a) => (
                  <div key={`${a.numero}-${a.documento}`} className="rounded-2xl bg-white p-4 shadow shadow-slate-200">
                    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-sm font-bold text-navy">Asiento {a.numero}</span>
                      <span className="text-sm text-slate-500">{fechaCorta(a.fecha)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${ESTILO_TIPO[a.tipo]}`}>{ETIQUETA_TIPO[a.tipo]}</span>
                      {a.anulada && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">Anulada</span>}
                    </div>
                    <p className="text-sm text-slate-700">{a.glosa}</p>
                    <p className="mb-2 text-xs text-slate-400">
                      {a.cliente}
                      {a.ruc ? ` · ${a.ruc}` : ""}
                    </p>
                    {a.lineas.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm tabular-nums">
                          <tbody>
                            {a.lineas.map((l, i) => (
                              <tr key={i} className="border-t border-slate-100">
                                <td className="w-20 py-1.5 pr-3 text-slate-400">{l.codigo}</td>
                                <td className={`py-1.5 pr-3 text-slate-800 ${l.haber ? "pl-6" : ""}`}>{l.nombre}</td>
                                <td className="w-28 py-1.5 pr-3 text-right">{l.debe ? formatoGs.format(l.debe) : ""}</td>
                                <td className="w-28 py-1.5 text-right">{l.haber ? formatoGs.format(l.haber) : ""}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {puedeEditarCuentas && (
              <div className="mt-6 rounded-2xl bg-white p-5 shadow shadow-slate-200">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-navy">Cuentas contables</p>
                    <p className="text-xs text-slate-400">Cambiá los códigos y nombres para que coincidan con el plan de cuentas de la empresa.</p>
                  </div>
                  {!editando && (
                    <button onClick={abrirEdicion} className="shrink-0 rounded-xl bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200">
                      Editar
                    </button>
                  )}
                </div>
                {editando && (
                  <div className="mt-4 space-y-2">
                    {cuentasEdit.map((c, i) => (
                      <div key={c.clave} className="grid grid-cols-[7rem_1fr] gap-2">
                        <input
                          value={c.codigo}
                          onChange={(e) => setCuentasEdit(cuentasEdit.map((x, j) => (j === i ? { ...x, codigo: e.target.value } : x)))}
                          className={campo}
                          aria-label={`Código de ${c.nombre}`}
                        />
                        <input
                          value={c.nombre}
                          onChange={(e) => setCuentasEdit(cuentasEdit.map((x, j) => (j === i ? { ...x, nombre: e.target.value } : x)))}
                          className={campo}
                          aria-label="Nombre de la cuenta"
                        />
                      </div>
                    ))}
                    {mensajeCuentas && <p className="text-sm text-red-600">{mensajeCuentas}</p>}
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={guardarCuentas}
                        disabled={guardando}
                        className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-light disabled:opacity-50"
                      >
                        {guardando ? "Guardando..." : "Guardar cuentas"}
                      </button>
                      <button onClick={() => setEditando(false)} className="rounded-xl bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-200">
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
