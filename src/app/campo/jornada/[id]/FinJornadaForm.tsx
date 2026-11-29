"use client";

import { useState, useTransition } from "react";

import { cerrarJornada } from "./actions";

type Etapa = "idle" | "ubicando" | "enviando" | "motivo" | "error";

/**
 * El cierre del día, en el CEDIS.
 *
 * Pide la ubicación y la manda: el servidor compara contra el CEDIS y decide
 * si hace falta explicación. La validación vive allá y no aquí a propósito —
 * el radio es una regla de negocio, y una que se puede editar desde el
 * navegador no es una regla.
 */
export default function FinJornadaForm({
  asignacionId,
  pendientes,
}: {
  asignacionId: string;
  pendientes: number;
}) {
  const [etapa, setEtapa] = useState<Etapa>("idle");
  const [error, setError] = useState<string | null>(null);
  const [motivo, setMotivo] = useState("");
  const [, startTransition] = useTransition();

  function enviar(
    lat: number | null,
    lng: number | null,
    motivoLejos: string | null,
  ) {
    setEtapa("enviando");
    startTransition(async () => {
      const r = await cerrarJornada({ asignacionId, lat, lng, motivoLejos });
      if (!r.ok) {
        setError(r.message);
        // El servidor pide explicación cuando el cierre no fue en el CEDIS.
        // Se abre el campo en vez de dejar al operador atorado con un error.
        setEtapa(r.message.includes("CEDIS") ? "motivo" : "error");
      }
    });
  }

  function cerrar(motivoLejos: string | null) {
    setError(null);

    if (!navigator.geolocation) {
      enviar(null, null, motivoLejos);
      return;
    }

    setEtapa("ubicando");
    navigator.geolocation.getCurrentPosition(
      (pos) => enviar(pos.coords.latitude, pos.coords.longitude, motivoLejos),
      () => enviar(null, null, motivoLejos),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
    );
  }

  const trabajando = etapa === "ubicando" || etapa === "enviando";

  return (
    <div className="space-y-3 rounded-lg border-2 border-zinc-900 bg-white p-4">
      <div>
        <div className="text-sm font-semibold text-zinc-900">
          🏁 Terminar jornada en el CEDIS
        </div>
        <p className="mt-1 text-xs text-zinc-600">
          Al regresar al CEDIS marca aquí el fin de tu día. Se registra la hora
          y la ubicación.
        </p>
      </div>

      {pendientes > 0 && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
          Te quedan {pendientes} máquina{pendientes === 1 ? "" : "s"} sin
          visitar. Puedes cerrar tu jornada igual, pero la ruta queda
          incompleta.
        </p>
      )}

      {etapa === "motivo" && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3">
          <div className="text-xs font-medium text-amber-900">
            {error ?? "El cierre no fue en el CEDIS."}
          </div>
          <textarea
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            rows={2}
            placeholder="¿Por qué no cerraste en el CEDIS?"
            className="w-full rounded-md border border-amber-300 px-2 py-1 text-sm focus:border-amber-500 focus:outline-none"
          />
        </div>
      )}

      <button
        type="button"
        disabled={trabajando || (etapa === "motivo" && !motivo.trim())}
        onClick={() => cerrar(etapa === "motivo" ? motivo.trim() : null)}
        className="w-full rounded-md bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white shadow-sm active:bg-zinc-800 disabled:opacity-60"
      >
        {etapa === "ubicando"
          ? "Obteniendo ubicación…"
          : etapa === "enviando"
            ? "Cerrando jornada…"
            : etapa === "motivo"
              ? "Cerrar de todos modos"
              : "Terminé mi jornada"}
      </button>

      {etapa === "error" && error && (
        <p className="text-xs text-red-700">{error}</p>
      )}
    </div>
  );
}
