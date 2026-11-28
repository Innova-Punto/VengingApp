import { requireRole } from "@/lib/auth";
import { fmtCDMX } from "@/lib/datetime";
import { createClient } from "@/lib/supabase/server";

import { MarcarVencidasButton, ToggleLimpieza } from "./Controles";

export const metadata = { title: "Limpieza profunda · Innovaypunto" };
export const dynamic = "force-dynamic";

/** Filas de v_limpieza_profunda_maquinas. Tipado a mano: la vista es nueva y
 *  database.types.ts se regenera al aplicar la migración. */
type FilaMaquina = {
  maquina_id: string;
  serie: string;
  alias: string | null;
  ubicacion: string | null;
  cliente: string | null;
  limpieza_profunda_pendiente: boolean;
  ultima_limpieza_profunda_at: string | null;
  dias_desde_limpieza: number | null;
  vencida: boolean;
  ultimo_operador: string | null;
};

type Emb<T> = T | T[] | null;
type FilaLimpieza = {
  id: string;
  folio: string | null;
  fecha: string;
  estado: string;
  motivo_diferida: string | null;
  maquina: Emb<{ serie: string; alias: string | null }>;
  operador: Emb<{ full_name: string | null }>;
};
const uno = <T,>(v: Emb<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);

export default async function LimpiezaProfundaPage() {
  await requireRole("admin", "direccion", "planeador");
  const supabase = createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any;

  const [{ data: maquinas }, { data: recientes }] = await Promise.all([
    db
      .from("v_limpieza_profunda_maquinas")
      .select("*")
      .order("vencida", { ascending: false })
      .order("dias_desde_limpieza", { ascending: false, nullsFirst: true })
      .order("serie"),
    db
      .from("limpiezas_profundas")
      .select(
        `id, folio, fecha, estado, motivo_diferida,
         maquina:maquinas(serie, alias),
         operador:profiles(full_name)`,
      )
      .order("fecha", { ascending: false })
      .limit(25),
  ]);

  const filas = (maquinas ?? []) as FilaMaquina[];
  const pendientes = filas.filter((m) => m.limpieza_profunda_pendiente);
  const vencidas = filas.filter((m) => m.vencida);
  const nunca = filas.filter((m) => m.ultima_limpieza_profunda_at === null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Limpieza profunda
        </h1>
        <p className="mt-1 text-sm text-zinc-600">
          Desarmar batidores, tolvas y compresor, limpiar por detrás y lavar la
          garrafa. Es trabajo adicional a la ruta. Las Smart Energy no entran.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Máquinas", filas.length, "text-zinc-900"],
          ["Marcadas hoy", pendientes.length, "text-amber-700"],
          ["Vencidas (+30 d)", vencidas.length, "text-red-700"],
          ["Nunca limpiadas", nunca.length, "text-red-700"],
        ].map(([label, valor, cls]) => (
          <div
            key={label as string}
            className="rounded-lg border border-zinc-200 bg-white p-3"
          >
            <div className="text-xs uppercase tracking-wide text-zinc-500">
              {label}
            </div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${cls}`}>
              {valor}
            </div>
          </div>
        ))}
      </div>

      <MarcarVencidasButton />

      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="px-3 py-2 font-medium">Máquina</th>
              <th className="px-3 py-2 font-medium">Ubicación</th>
              <th className="px-3 py-2 text-right font-medium">
                Última limpieza
              </th>
              <th className="px-3 py-2 text-right font-medium">Días</th>
              <th className="px-3 py-2 font-medium">Quién</th>
              <th className="px-3 py-2 text-right font-medium">Pendiente</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {filas.map((m) => (
              <tr
                key={m.maquina_id}
                className={m.vencida ? "bg-red-50/40" : undefined}
              >
                <td className="px-3 py-2">
                  <div className="font-mono text-xs font-medium">{m.serie}</div>
                  {m.alias && (
                    <div className="text-xs text-zinc-500">{m.alias}</div>
                  )}
                </td>
                <td className="px-3 py-2 text-xs text-zinc-600">
                  {m.cliente ? `${m.cliente} · ` : ""}
                  {m.ubicacion ?? "—"}
                </td>
                <td className="px-3 py-2 text-right text-xs text-zinc-700">
                  {m.ultima_limpieza_profunda_at
                    ? fmtCDMX(m.ultima_limpieza_profunda_at, {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                      })
                    : "—"}
                </td>
                <td
                  className={`px-3 py-2 text-right text-xs tabular-nums ${
                    m.vencida ? "font-semibold text-red-700" : "text-zinc-600"
                  }`}
                >
                  {m.dias_desde_limpieza ?? "nunca"}
                </td>
                <td className="px-3 py-2 text-xs text-zinc-600">
                  {m.ultimo_operador ?? "—"}
                </td>
                <td className="px-3 py-2">
                  <ToggleLimpieza
                    maquinaId={m.maquina_id}
                    pendiente={m.limpieza_profunda_pendiente}
                  />
                </td>
              </tr>
            ))}
            {filas.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-sm text-zinc-500">
                  No hay máquinas activas.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-zinc-900">
          Últimas limpiezas registradas
        </h2>
        <div className="mt-2 space-y-2">
          {((recientes ?? []) as FilaLimpieza[]).map((l) => {
            const maq = uno(l.maquina);
            const op = uno(l.operador);
            const diferida = l.estado === "diferida";
            return (
              <div
                key={l.id}
                className={`rounded-lg border p-3 text-sm ${
                  diferida
                    ? "border-amber-200 bg-amber-50"
                    : "border-zinc-200 bg-white"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-zinc-700">
                    {l.folio ?? "—"}
                  </span>
                  <span className="font-mono text-xs font-medium">
                    {maq?.serie ?? "—"}
                  </span>
                  <span className="text-xs text-zinc-500">
                    {op?.full_name ?? "—"}
                  </span>
                  <span className="text-xs text-zinc-500">
                    {fmtCDMX(l.fecha, {
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  {diferida && (
                    <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                      diferida
                    </span>
                  )}
                </div>
                {diferida && l.motivo_diferida && (
                  <p className="mt-1 text-xs text-amber-900">
                    {l.motivo_diferida}
                  </p>
                )}
              </div>
            );
          })}
          {(recientes ?? []).length === 0 && (
            <p className="text-sm text-zinc-500">
              Todavía no se registra ninguna limpieza profunda.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
