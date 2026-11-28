"use client";

import { useState, useTransition } from "react";

import { marcarLimpiezaProfunda, marcarVencidas } from "./actions";

export function ToggleLimpieza({
  maquinaId,
  pendiente,
}: {
  maquinaId: string;
  pendiente: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex flex-col items-end gap-0.5">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const r = await marcarLimpiezaProfunda({
              maquinaId,
              pendiente: !pendiente,
            });
            if (!r.ok) setError(r.message);
          })
        }
        className={`rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
          pendiente
            ? "border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200"
            : "border-zinc-300 bg-white text-zinc-600 hover:bg-zinc-50"
        }`}
      >
        {pending ? "…" : pendiente ? "Marcada ✓" : "Marcar"}
      </button>
      {error && <span className="text-[10px] text-red-600">{error}</span>}
    </div>
  );
}

export function MarcarVencidasButton() {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await marcarVencidas();
            setMsg(r.message);
          })
        }
        className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
      >
        {pending ? "Marcando…" : "Marcar todas las vencidas"}
      </button>
      {msg && <span className="text-xs text-zinc-600">{msg}</span>}
    </div>
  );
}
