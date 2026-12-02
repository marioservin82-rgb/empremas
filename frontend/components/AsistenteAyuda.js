"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { linkWhatsapp } from "@/lib/whatsapp";

const SUGERENCIAS = [
  "¿Cómo agrego un producto?",
  "¿Cómo abro la caja?",
  "¿Cómo registro un gasto?",
  "¿Cómo le cobro a un cliente que me debe?",
];

const SALUDO = {
  rol: "asistente",
  saludo: true,
  texto: "¡Hola! Soy el asistente de EMPREMAS. Preguntame cómo hacer algo en el sistema y te explico paso a paso.",
};

// Muestra **negrita** y respeta los saltos de línea (pasos numerados) sin
// usar HTML crudo.
function Texto({ texto }) {
  return texto.split("\n").map((linea, i) => (
    <div key={i} className={/^\d+\.\s/.test(linea) ? "pl-4 -indent-4" : ""}>
      {linea.split(/(\*\*[^*]+\*\*)/).map((trozo, j) =>
        trozo.startsWith("**") && trozo.endsWith("**") && trozo.length > 4 ? (
          <strong key={j}>{trozo.slice(2, -2)}</strong>
        ) : (
          <span key={j}>{trozo}</span>
        )
      )}
      {linea === "" ? <br /> : null}
    </div>
  ));
}

// Chat de ayuda: responde "¿cómo hago X?" con el manual de usuario. Si no
// sabe, ofrece escribir a soporte por WhatsApp con la pregunta ya escrita.
export default function AsistenteAyuda({ numeroSoporte, onCerrar }) {
  const [mensajes, setMensajes] = useState([SALUDO]);
  const [texto, setTexto] = useState("");
  const [cargando, setCargando] = useState(false);
  const [restantes, setRestantes] = useState(null);
  const finRef = useRef(null);

  useEffect(() => {
    finRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [mensajes, cargando]);

  async function enviar(pregunta) {
    const consulta = pregunta.trim();
    if (!consulta || cargando) return;
    const historial = mensajes
      .filter((m) => !m.saludo && !m.error)
      .slice(-6)
      .map((m) => ({ rol: m.rol, texto: m.texto }));
    setMensajes((prev) => [...prev, { rol: "usuario", texto: consulta }]);
    setTexto("");
    setCargando(true);
    try {
      const d = await apiFetch("/api/ayuda", {
        method: "POST",
        body: JSON.stringify({ pregunta: consulta, historial }),
      });
      setMensajes((prev) => [...prev, { rol: "asistente", texto: d.respuesta, soporte: !d.resuelta, pregunta: consulta }]);
      setRestantes(d.restantes);
    } catch (e) {
      setMensajes((prev) => [...prev, { rol: "asistente", texto: e.message, soporte: true, error: true, pregunta: consulta }]);
    } finally {
      setCargando(false);
    }
  }

  const linkSoporte = (pregunta) =>
    linkWhatsapp(numeroSoporte, pregunta ? `Hola, necesito ayuda con EMPREMAS: ${pregunta}` : "Hola, necesito ayuda con EMPREMAS");

  const soloSaludo = mensajes.length === 1;

  return (
    <div
      role="dialog"
      aria-label="Asistente de ayuda de EMPREMAS"
      className="fixed bottom-24 left-3 right-3 z-[60] flex h-[70vh] max-h-[600px] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200 sm:left-auto sm:right-5 sm:w-96"
    >
      <div className="flex items-center justify-between bg-navy px-4 py-3 text-white">
        <div>
          <p className="font-bold leading-tight">Asistente de ayuda</p>
          <p className="text-xs text-slate-300">Te explica cómo usar EMPREMAS</p>
        </div>
        <button onClick={onCerrar} aria-label="Cerrar" className="rounded-full px-2 py-1 text-xl leading-none hover:bg-white/10">
          ✕
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto bg-cream p-3 text-sm">
        {mensajes.map((m, i) => (
          <div key={i} className={m.rol === "usuario" ? "flex justify-end" : "flex justify-start"}>
            <div className="max-w-[88%]">
              <div
                className={
                  m.rol === "usuario"
                    ? "rounded-2xl rounded-br-sm bg-navy px-3 py-2 text-white"
                    : `rounded-2xl rounded-bl-sm px-3 py-2 shadow-sm ${m.error ? "bg-red-50 text-red-800" : "bg-white text-slate-800"}`
                }
              >
                <Texto texto={m.texto} />
              </div>
              {m.soporte && linkSoporte(m.pregunta) ? (
                <a
                  href={linkSoporte(m.pregunta)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-emerald-600"
                >
                  💬 Consultar a soporte por WhatsApp
                </a>
              ) : null}
            </div>
          </div>
        ))}

        {soloSaludo ? (
          <div className="flex flex-wrap gap-2">
            {SUGERENCIAS.map((s) => (
              <button
                key={s}
                onClick={() => enviar(s)}
                className="rounded-full border border-navy/20 bg-white px-3 py-1.5 text-left text-xs font-medium text-navy hover:bg-navy hover:text-white"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}

        {cargando ? (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-bl-sm bg-white px-3 py-2 text-slate-500 shadow-sm">Pensando…</div>
          </div>
        ) : null}
        <div ref={finRef} />
      </div>

      <div className="border-t border-slate-200 bg-white p-3">
        {restantes !== null && restantes <= 10 ? (
          <p className="mb-1 text-xs text-slate-500">
            {restantes === 0 ? "Ya usaron todas las consultas de hoy." : `Quedan ${restantes} consultas hoy en tu empresa.`}
          </p>
        ) : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            enviar(texto);
          }}
          className="flex gap-2"
        >
          <input
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            maxLength={500}
            placeholder="Escribí tu pregunta…"
            disabled={cargando}
            className="min-w-0 flex-1 rounded-full border border-slate-300 px-4 py-2 text-sm text-slate-900 outline-none focus:border-brand"
          />
          <button
            type="submit"
            disabled={cargando || !texto.trim()}
            className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-light disabled:opacity-50"
          >
            Enviar
          </button>
        </form>
        {linkSoporte() ? (
          <a
            href={linkSoporte()}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 block text-center text-xs font-medium text-slate-500 hover:text-slate-700"
          >
            ¿Preferís hablar con una persona? Soporte por WhatsApp
          </a>
        ) : null}
      </div>
    </div>
  );
}
