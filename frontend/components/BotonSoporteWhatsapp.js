"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { linkWhatsapp } from "@/lib/whatsapp";
import AsistenteAyuda from "@/components/AsistenteAyuda";

// Icono flotante de ayuda de EMPREMAS (la plataforma, no el comercio
// cliente) - visible en el login y en todo el panel de cada tenant, pero
// nunca en /admin (el super-admin no necesita contactarse a si mismo).
// Con sesion iniciada abre el asistente de ayuda (que a su vez ofrece el
// WhatsApp de soporte); sin sesion (login/registro) va directo al WhatsApp.
export default function BotonSoporteWhatsapp() {
  const pathname = usePathname();
  const [numero, setNumero] = useState(null);
  const [logueado, setLogueado] = useState(false);
  const [abierto, setAbierto] = useState(false);

  useEffect(() => {
    const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";
    fetch(`${BASE_URL}/api/configuracion/soporte`)
      .then((r) => r.json())
      .then((d) => setNumero(d.whatsappSoporte))
      .catch(() => {});
  }, []);

  useEffect(() => {
    setLogueado(!!localStorage.getItem("empremas_token"));
  }, [pathname]);

  // /turnos: la pagina publica de Reservas la ve la clienta del salon, no
  // el dueño del comercio - no tiene sentido ofrecerle soporte de EMPREMAS.
  if (pathname?.startsWith("/admin") || pathname?.startsWith("/turnos")) return null;

  const claseBoton =
    "fixed bottom-5 right-5 z-[60] flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500 text-3xl text-white shadow-lg transition hover:bg-emerald-600";

  if (logueado) {
    return (
      <>
        {abierto ? <AsistenteAyuda numeroSoporte={numero} onCerrar={() => setAbierto(false)} /> : null}
        <button
          type="button"
          onClick={() => setAbierto((v) => !v)}
          title={abierto ? "Cerrar la ayuda" : "Ayuda: preguntale al asistente cómo usar EMPREMAS"}
          aria-label="Ayuda"
          className={claseBoton}
        >
          {abierto ? "✕" : "💬"}
        </button>
      </>
    );
  }

  if (!numero) return null;
  const link = linkWhatsapp(numero, "Hola, necesito ayuda con EMPREMAS");
  if (!link) return null;

  return (
    <a href={link} target="_blank" rel="noopener noreferrer" title="Soporte EMPREMAS por WhatsApp" className={claseBoton}>
      💬
    </a>
  );
}
