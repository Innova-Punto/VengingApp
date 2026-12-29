"use client";

import { useMemo, useState } from "react";

import {
  HORAS_MAX,
  HORAS_MIN,
  techoParadas,
  type ConfigCorrida,
  type ModoCorrida,
  type PapelHoy,
  TECHO_SUPERVISOR_COMO_OPERADOR,
  TECHO_SUPERVISOR_COMO_OPERADOR_SABADO,
} from "@/lib/ruteo/config";

import GenerarButton from "./GenerarButton";

export type OperadorOpcion = {
  operador_id: string;
  nombre: string;
  puesto: string;
  vehiculo_id: string | null;
  max_paradas: number;
  horas_default: number;
  /**
   * Si viene palomeado al abrir. false para quien sale a ruta solo cuando
   * planeación lo decide: aparece en la lista, pero no marcado, para que nadie
   * tenga que acordarse de desmarcarlo cada mañana.
   */
  incluir_por_default: boolean;
};

export type VehiculoOpcion = {
  id: string;
  identificador: string;
  tipo: string | null;
};

export type MaquinaOpcion = {
  id: string;
  etiqueta: string;
};

type FilaOperador = {
  incluido: boolean;
  horas: string;
  vehiculo_id: string | null;
  papel: PapelHoy;
};

/**
 * La capacidad del día, antes de correr el agente.
 *
 * Existe porque el equipo cambia: hay días con alguien menos, días en que el
 * supervisor sale temprano, y días en que hay que pasar por una máquina sí o
 * sí. Antes todo eso vivía en el catálogo, que es donde van los cambios
 * permanentes, no las variaciones de un martes.
 *
 * Se pre-llena con el catálogo a propósito y NO recuerda la última corrida: si
 * un día te equivocaste, el error no se arrastra al siguiente.
 */
export default function ConfigForm({
  operadores,
  vehiculos,
  maquinas,
  horasBase,
  esSabado,
  modoSugerido,
  visitasNecesarias,
  accion,
}: {
  operadores: OperadorOpcion[];
  vehiculos: VehiculoOpcion[];
  maquinas: MaquinaOpcion[];
  horasBase: number;
  esSabado: boolean;
  /** `ronda` cuando el parque viene atrasado: se pre-selecciona ése. */
  modoSugerido: ModoCorrida;
  /** Visitas que pediría el parque al día, para contrastar con la capacidad. */
  visitasNecesarias: number;
  accion: (config: ConfigCorrida) => Promise<void>;
}) {
  const [filas, setFilas] = useState<Record<string, FilaOperador>>(() =>
    Object.fromEntries(
      operadores.map((o) => [
        o.operador_id,
        {
          incluido: o.incluir_por_default,
          horas: String(o.horas_default),
          vehiculo_id: o.vehiculo_id,
          papel: (o.puesto === "supervisor" ? "supervisor" : "operador") as PapelHoy,
        },
      ]),
    ),
  );
  const [obligatorias, setObligatorias] = useState<
    { maquina_id: string; motivo: string }[]
  >([]);
  const [porAgregar, setPorAgregar] = useState("");
  const [modo, setModo] = useState<ModoCorrida>(modoSugerido);

  function setFila(id: string, patch: Partial<FilaOperador>) {
    setFilas((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }

  const incluidos = operadores.filter((o) => filas[o.operador_id]?.incluido);
  /**
   * El techo de catálogo vale mientras haga su papel. Si el supervisor sale a
   * surtir, su techo es el de alguien que surte en camioneta, no el que tiene
   * reservado para supervisar.
   */
  function techoDe(o: OperadorOpcion): number {
    const f = filas[o.operador_id];
    if (o.puesto === "supervisor" && f?.papel === "operador") {
      return esSabado
        ? TECHO_SUPERVISOR_COMO_OPERADOR_SABADO
        : TECHO_SUPERVISOR_COMO_OPERADOR;
    }
    return o.max_paradas;
  }

  const capacidad = useMemo(
    () =>
      incluidos.reduce((s, o) => {
        const h = Number(filas[o.operador_id]?.horas) || 0;
        return s + techoParadas(techoDe(o), h, horasBase);
      }, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [incluidos, filas, horasBase, esSabado],
  );

  const sinAgregar = maquinas.filter(
    (m) => !obligatorias.some((o) => o.maquina_id === m.id),
  );

  const config: ConfigCorrida = {
    modo,
    operadores: incluidos.map((o) => ({
      operador_id: o.operador_id,
      horas: Number(filas[o.operador_id]?.horas) || o.horas_default,
      vehiculo_id: filas[o.operador_id]?.vehiculo_id ?? null,
      papel: filas[o.operador_id]?.papel,
    })),
    obligatorias: obligatorias.filter((o) => o.motivo.trim()),
  };

  const sinMotivo = obligatorias.some((o) => !o.motivo.trim());

  return (
    <form action={() => accion(config)} className="space-y-4">
      <div className="rounded-lg border border-zinc-200 bg-white">
        <div className="border-b border-zinc-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-zinc-900">
            Objetivo de hoy
          </h2>
        </div>
        <div className="grid gap-2 p-4 sm:grid-cols-2">
          {(
            [
              {
                v: "ronda" as const,
                t: "Cerrar la ronda",
                d: "Primero las que más ciclos llevan sin que nadie las pise, agrupadas por zona. Para cuando la gente no alcanza y hay máquinas olvidadas.",
              },
              {
                v: "urgencia" as const,
                t: "Urgencia de inventario",
                d: "Primero las que están por vaciarse. Es como operó el agente hasta ahora; sirve cuando la capacidad alcanza para cubrir el parque.",
              },
            ] satisfies { v: ModoCorrida; t: string; d: string }[]
          ).map((o) => (
            <label
              key={o.v}
              className={`cursor-pointer rounded-lg border p-3 transition ${
                modo === o.v
                  ? "border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900"
                  : "border-zinc-200 hover:border-zinc-300"
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="radio"
                  name="modo"
                  checked={modo === o.v}
                  onChange={() => setModo(o.v)}
                  className="h-4 w-4"
                />
                <span className="text-sm font-medium text-zinc-900">{o.t}</span>
                {modoSugerido === o.v && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-800">
                    sugerido
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs leading-snug text-zinc-600">{o.d}</p>
            </label>
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-zinc-200 bg-white">
        <div className="flex items-baseline justify-between border-b border-zinc-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-zinc-900">
            Capacidad de hoy
          </h2>
          <span className="text-xs text-zinc-500">
            {incluidos.length} {incluidos.length === 1 ? "persona" : "personas"} ·
            hasta <strong className="tabular-nums">{capacidad}</strong> paradas
            {esSabado && " · sábado, media jornada"}
            {visitasNecesarias > 0 && (
              <span
                className={
                  capacidad < visitasNecesarias
                    ? "font-medium text-amber-700"
                    : "text-zinc-500"
                }
              >
                {" "}
                · el parque pide {visitasNecesarias}
              </span>
            )}
          </span>
        </div>

        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="w-10 px-4 py-2 font-medium" />
              <th className="px-3 py-2 font-medium">Operador</th>
              <th className="px-3 py-2 font-medium">Horas</th>
              <th className="px-3 py-2 font-medium">Vehículo</th>
              <th className="px-3 py-2 font-medium">Hoy hace</th>
              <th className="px-3 py-2 text-right font-medium">Paradas</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {operadores.map((o) => {
              const f = filas[o.operador_id];
              const h = Number(f?.horas) || 0;
              return (
                <tr key={o.operador_id} className={f?.incluido ? "" : "opacity-45"}>
                  <td className="px-4 py-2">
                    <input
                      type="checkbox"
                      checked={f?.incluido ?? false}
                      onChange={(e) =>
                        setFila(o.operador_id, { incluido: e.target.checked })
                      }
                      className="h-4 w-4 rounded border-zinc-300"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <span className="font-medium text-zinc-900">{o.nombre}</span>
                    {o.puesto === "supervisor" && (
                      <span className="ml-1.5 text-xs text-zinc-500">
                        supervisor
                      </span>
                    )}
                    {!o.incluir_por_default && (
                      <span className="ml-1.5 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-600">
                        apoyo
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="number"
                      min={HORAS_MIN}
                      max={HORAS_MAX}
                      step={0.5}
                      value={f?.horas ?? ""}
                      disabled={!f?.incluido}
                      onChange={(e) =>
                        setFila(o.operador_id, { horas: e.target.value })
                      }
                      className="w-20 rounded-md border border-zinc-300 px-2 py-1 text-sm tabular-nums focus:border-zinc-900 focus:outline-none disabled:bg-zinc-50"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <select
                      value={f?.vehiculo_id ?? ""}
                      disabled={!f?.incluido}
                      onChange={(e) =>
                        setFila(o.operador_id, {
                          vehiculo_id: e.target.value || null,
                        })
                      }
                      className="rounded-md border border-zinc-300 px-2 py-1 text-sm focus:border-zinc-900 focus:outline-none disabled:bg-zinc-50"
                    >
                      <option value="">Sin vehículo</option>
                      {vehiculos.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.identificador}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    {o.puesto === "supervisor" ? (
                      <select
                        value={f?.papel ?? "supervisor"}
                        disabled={!f?.incluido}
                        onChange={(e) =>
                          setFila(o.operador_id, {
                            papel: e.target.value as PapelHoy,
                          })
                        }
                        className="rounded-md border border-zinc-300 px-2 py-1 text-sm focus:border-zinc-900 focus:outline-none disabled:bg-zinc-50"
                      >
                        <option value="supervisor">Supervisión</option>
                        <option value="operador">Surtido</option>
                      </select>
                    ) : (
                      <span className="text-sm text-zinc-500">Surtido</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-zinc-700">
                    {f?.incluido ? techoParadas(techoDe(o), h, horasBase) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-500">
          El techo de paradas se recalcula solo con las horas y con lo que haga
          ese día: el supervisor que sale a surtir lleva más paradas que el que
          sale a supervisar, porque no necesita holgura para incidencias. Desmarcar a
          alguien es para hoy — si ya no trabaja aquí, hay que darlo de baja en
          el catálogo de ruteo.
        </p>
      </div>

      <div className="rounded-lg border border-zinc-200 bg-white">
        <div className="flex items-baseline justify-between border-b border-zinc-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-zinc-900">
            Paradas obligatorias
          </h2>
          <span className="text-xs text-zinc-500">
            {obligatorias.length === 0
              ? "ninguna"
              : `${obligatorias.length} · entran sí o sí`}
          </span>
        </div>

        <div className="space-y-2 p-4">
          {obligatorias.map((o, i) => {
            const m = maquinas.find((x) => x.id === o.maquina_id);
            return (
              <div key={o.maquina_id} className="flex items-start gap-2">
                <span className="w-56 shrink-0 truncate pt-1.5 text-sm font-medium text-zinc-900">
                  {m?.etiqueta ?? o.maquina_id}
                </span>
                <input
                  type="text"
                  value={o.motivo}
                  placeholder="¿Por qué hay que ir? (obligatorio)"
                  onChange={(e) =>
                    setObligatorias((prev) =>
                      prev.map((x, j) =>
                        j === i ? { ...x, motivo: e.target.value } : x,
                      ),
                    )
                  }
                  className={`flex-1 rounded-md border px-2 py-1 text-sm focus:outline-none ${
                    o.motivo.trim()
                      ? "border-zinc-300 focus:border-zinc-900"
                      : "border-amber-400 bg-amber-50"
                  }`}
                />
                <button
                  type="button"
                  onClick={() =>
                    setObligatorias((prev) => prev.filter((_, j) => j !== i))
                  }
                  className="shrink-0 rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-50"
                >
                  Quitar
                </button>
              </div>
            );
          })}

          <div className="flex gap-2">
            <select
              value={porAgregar}
              onChange={(e) => setPorAgregar(e.target.value)}
              className="flex-1 rounded-md border border-zinc-300 px-2 py-1.5 text-sm focus:border-zinc-900 focus:outline-none"
            >
              <option value="">Agregar una máquina…</option>
              {sinAgregar.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.etiqueta}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!porAgregar}
              onClick={() => {
                setObligatorias((prev) => [
                  ...prev,
                  { maquina_id: porAgregar, motivo: "" },
                ]);
                setPorAgregar("");
              }}
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40"
            >
              Agregar
            </button>
          </div>

          <p className="text-xs text-zinc-500">
            El agente decide a quién se la da y en qué punto de su ruta, pero no
            si va: va. Si no cabe en la jornada de nadie, la pone igual y lo dice
            en las notas.
          </p>
        </div>
      </div>

      {incluidos.length === 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Marca al menos a una persona para poder generar la propuesta.
        </p>
      )}
      {sinMotivo && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Escribe el motivo de cada parada obligatoria: sin él no se manda al
          agente.
        </p>
      )}

      <GenerarButton deshabilitado={incluidos.length === 0 || sinMotivo} />
    </form>
  );
}
