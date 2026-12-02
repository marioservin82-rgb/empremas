"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/api";

const opciones = [
  {
    nombre: "Balance del mes",
    descripcion: "¿Este mes ganaste o perdiste? El número grande, de un vistazo",
    href: "/gastos/balance",
    color: "bg-brand hover:bg-brand-light",
  },
  {
    nombre: "Por pagar",
    descripcion: "Luz, agua, internet… confirmá cada pago con el monto real",
    href: "/gastos/por-pagar",
    color: "bg-red-600 hover:bg-red-700",
    porPagar: true,
  },
  {
    nombre: "Gastos",
    descripcion: "Ver y cargar gastos puntuales (servicios, personal, vehículo, equipos...)",
    href: "/gastos/nuevo",
    color: "bg-amber-600 hover:bg-amber-700",
  },
  {
    nombre: "Gastos recurrentes",
    descripcion: "Plantillas de lo que pagás todos los meses — aparecen en Por pagar con su monto estimado",
    href: "/gastos/recurrentes",
    color: "bg-brand hover:bg-brand-light",
  },
  {
    nombre: "Préstamos",
    descripcion: "Saldo pendiente, cuota mensual y próximo vencimiento",
    href: "/gastos/prestamos",
    color: "bg-slate-700 hover:bg-slate-800",
  },
];

export default function Gastos() {
  const router = useRouter();
  const [listo, setListo] = useState(false);
  const [pendientes, setPendientes] = useState(0);

  useEffect(() => {
    if (!localStorage.getItem("empremas_token")) {
      router.push("/");
      return;
    }
    apiFetch("/api/usuarios/yo")
      .then((u) => {
        if (u.rol !== "dueno") router.push("/panel");
        else {
          setListo(true);
          apiFetch("/api/gastos/por-pagar")
            .then((d) => setPendientes(d.pendientes.length))
            .catch(() => {});
        }
      })
      .catch(() => router.push("/panel"));
  }, [router]);

  if (!listo) return null;

  return (
    <main className="flex flex-1 flex-col items-center p-6">
      <div className="w-full max-w-2xl">
        <div className="py-6">
          <Link href="/panel" className="text-sm font-medium text-slate-500 hover:text-slate-700">
            ← Volver
          </Link>
          <h1 className="text-2xl font-bold text-navy">Gastos del negocio</h1>
        </div>

        <div className="flex flex-col gap-3">
          {opciones.map((o) => (
            <Link
              key={o.href}
              href={o.href}
              className={`rounded-2xl p-5 text-white shadow-lg transition ${o.color}`}
            >
              <p className="text-lg font-bold">
                {o.nombre}
                {o.porPagar && pendientes > 0 && (
                  <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-xs font-bold text-red-600">
                    {pendientes} {pendientes === 1 ? "pendiente" : "pendientes"}
                  </span>
                )}
              </p>
              <p className="text-sm text-white/80">{o.descripcion}</p>
            </Link>
          ))}
        </div>
      </div>
    </main>
  );
}
