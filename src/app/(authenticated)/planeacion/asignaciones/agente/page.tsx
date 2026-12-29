import Link from "next/link";

import { requireRole } from "@/lib/auth";
import { fmtCDMX } from "@/lib/datetime";
import { gastoDelMesUsd, topeUsdMes, type PlanRuta } from "@/lib/ruteo/correr";
import { createClient } from "@/lib/supabase/server";

import DescartarForm from "./DescartarForm";
import { COLORES } from "./colores";
import type { FueraMapa, RutaMapa } from "./MapaRutas";
import MapaRutasLazy from "./MapaRutasLazy";
import ConfigForm, {
  type MaquinaOpcion,
  type OperadorOpcion,
  type VehiculoOpcion,
} from "./ConfigForm";
import { aceptarPropuesta, generarPropuesta } from "./actions";

export const metadata = { title: "Propuesta del agente · Innovaypunto" };
export const dynamic = "force-dynamic";
/**
 * El botón corre el agente dentro de esta ruta. Sin este techo, la función se
 * moría a media corrida: el usuario veía la animación para siempre y en la
 * base no aparecía nada, ni siquiera el error, porque el proceso se mataba
 * antes de poder escribirlo.
 *
 * Estaba en 300 y la corrida del 19-oct tardó **287 segundos**: trece de
 * margen. Las corridas de septiembre que parecían holgadas (165 s) eran de un
 * sábado, cuando la jornada vale la mitad y el agente arma rutas de cuatro
 * paradas. El lunes armó 38 paradas contra 15.7 del sábado — misma entrada,
 * 2.4 veces más plan. Ese es el día normal, y 287 s es su piso, no su techo.
 *
 * 800 es el máximo que permite Vercel con Fluid compute. Si el plan no llega,
 * el límite efectivo se queda donde el plan diga: la prueba lo va a decir.
 *
 * Esto compra tiempo, no resuelve. El arreglo de fondo es sacar la corrida del
 * request —que corra en segundo plano y la pantalla muestre el resultado
 * cuando esté— porque así no hay techo de reloj que perseguir.
 */
export const maxDuration = 800;

type MaquinaRef = {
  serie: string;
  alias: string | null;
  lat: number | null;
  lng: number | null;
};

export default async function AgentePage({
  searchParams,
}: {
  searchParams: { error?: string };
}) {
  await requireRole("admin", "direccion", "planeador");
  const supabase = createClient();

  const [gastoMes, tope] = await Promise.all([gastoDelMesUsd(), topeUsdMes()]);

  // ── Capacidad del día ─────────────────────────────────────────────────────
  // El formulario se pre-llena con el catálogo de activos, no con la última
  // corrida: si un día hubo un dedazo, no se arrastra al siguiente.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any;
  const [opsRes, vehRes, maqRes, paramRes] = await Promise.all([
    db
      .from("operadores_ruteo")
      .select(
        "operador_id, puesto, vehiculo_id, max_paradas, max_paradas_sabado, incluir_por_default, operador:profiles(full_name)",
      )
      .eq("activo", true),
    db
      .from("vehiculos")
      .select("id, identificador, tipo")
      .eq("activo", true)
      .order("identificador"),
    db
      .from("maquinas")
      .select("id, serie, alias, tipo, ubicacion:ubicaciones(nombre)")
      .eq("activo", true)
      .neq("tipo", "servicio")
      .order("alias"),
    db
      .from("config_global")
      .select("valor")
      .eq("clave", "ruteo_horas_jornada")
      .is("vigente_hasta", null)
      .maybeSingle(),
  ]);

  const esSabado = new Date(
    new Date().toLocaleString("en-US", { timeZone: "America/Mexico_City" }),
  ).getDay() === 6;
  const horasBase = Number(paramRes.data?.valor) || 8;

  type Emb<T> = T | T[] | null;
  const uno = <T,>(v: Emb<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
  const lista = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

  const operadoresOpc: OperadorOpcion[] = lista(
    opsRes.data as unknown as {
      operador_id: string;
      puesto: string | null;
      vehiculo_id: string | null;
      max_paradas: number | null;
      max_paradas_sabado: number | null;
      incluir_por_default: boolean | null;
      operador: Emb<{ full_name: string | null }>;
    }[] | null,
  )
    .map((o) => ({
      operador_id: o.operador_id,
      nombre: uno(o.operador)?.full_name ?? "—",
      puesto: o.puesto ?? "operador",
      vehiculo_id: o.vehiculo_id,
      max_paradas: Number(
        (esSabado ? o.max_paradas_sabado : o.max_paradas) ?? 9,
      ),
      horas_default: esSabado ? horasBase / 2 : horasBase,
      incluir_por_default: o.incluir_por_default ?? true,
    }))
    // Primero quienes salen a diario, luego el supervisor, y hasta abajo los de
    // apoyo: el orden de la lista es el orden en que se decide el día.
    .sort((a, b) => {
      if (a.incluir_por_default !== b.incluir_por_default) {
        return a.incluir_por_default ? -1 : 1;
      }
      if (a.puesto !== b.puesto) return a.puesto === "supervisor" ? 1 : -1;
      return a.nombre.localeCompare(b.nombre, "es");
    });

  const vehiculosOpc: VehiculoOpcion[] = lista(
    vehRes.data as unknown as VehiculoOpcion[] | null,
  );

  const maquinasOpc: MaquinaOpcion[] = lista(
    maqRes.data as unknown as {
      id: string;
      serie: string;
      alias: string | null;
      ubicacion: Emb<{ nombre: string | null }>;
    }[] | null,
  ).map((m) => ({
    id: m.id,
    etiqueta: `${m.alias ?? m.serie}${
      uno(m.ubicacion)?.nombre ? ` · ${uno(m.ubicacion)!.nombre}` : ""
    }`,
  }));

  // ¿Viene atrasado el parque? Si hay máquinas que se pasaron de dos ciclos sin
  // visita, se sugiere el modo ronda. No se impone: Mariana puede cambiarlo.
  const { data: atraso } = await db.rpc("ruteo_atraso_parque").maybeSingle();
  const visitasNecesarias = Math.round(Number(atraso?.visitas_dia ?? 0));
  const modoSugerido: "urgencia" | "ronda" =
    Number(atraso?.abandonadas ?? 0) > 0 ? "ronda" : "urgencia";

  const errorConfig =
    opsRes.error?.message ??
    vehRes.error?.message ??
    maqRes.error?.message ??
    null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: propuesta } = await (supabase as any)
    .from("propuestas_ruteo")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // Nombres de máquina: el plan guarda ids, y un uuid no le dice nada a nadie.
  const plan = (propuesta?.plan ?? []) as PlanRuta[];
  const ids = new Set<string>();
  for (const r of plan) {
    for (const p of r.paradas) ids.add(p.maquina_id);
    // Las recortadas también llevan nombre: un pedazo de uuid no le dice nada
    // a nadie, y son justo las que hay que mirar para decidir si mover algo.
    for (const c of r.recortadas) ids.add(c.maquina_id);
  }
  for (const e of (propuesta?.escalamientos ?? []) as { maquina_id: string }[]) {
    ids.add(e.maquina_id);
  }
  for (const s of (propuesta?.sin_atender ?? []) as { maquina_id: string }[]) {
    ids.add(s.maquina_id);
  }

  const { data: maquinas } = ids.size
    ? await supabase
        .from("maquinas")
        .select("id, serie, alias, ubicacion:ubicaciones(lat, lng)")
        .in("id", Array.from(ids))
    : { data: [] };
  const porId = new Map<string, MaquinaRef>(
    (maquinas ?? []).map((m) => {
      const u = Array.isArray(m.ubicacion) ? m.ubicacion[0] : m.ubicacion;
      return [
        m.id,
        {
          serie: m.serie,
          alias: m.alias,
          lat: u?.lat ?? null,
          lng: u?.lng ?? null,
        },
      ];
    }),
  );
  const nombre = (id: string) => {
    const m = porId.get(id);
    return m ? `${m.serie} ${m.alias ?? ""}`.trim() : id.slice(0, 8);
  };

  const totalParadas = plan.reduce((s, r) => s + r.paradas.length, 0);
  const totalKm = Math.round(plan.reduce((s, r) => s + r.km_total, 0) * 10) / 10;
  const recortadas = plan.flatMap((r) =>
    r.recortadas.map((c) => ({ ...c, operador: r.operador_nombre })),
  );

  // ── Mapa ──────────────────────────────────────────────────────────────────
  // El CEDIS es de donde salen todas y a donde cierra la camioneta: sin él la
  // secuencia no se entiende, porque la primera parada no es el principio.
  const { data: cedisRow } = await supabase
    .from("centros_distribucion")
    .select("lat, lng")
    .eq("activo", true)
    .limit(1)
    .maybeSingle();
  const cedis = cedisRow
    ? { lat: Number(cedisRow.lat), lng: Number(cedisRow.lng) }
    : null;

  const conCoords = (id: string) => {
    const m = porId.get(id);
    return m?.lat != null && m?.lng != null
      ? { lat: m.lat, lng: m.lng }
      : null;
  };

  const rutasMapa: RutaMapa[] = plan.map((r) => ({
    operador_id: r.operador_id,
    operador_nombre: r.operador_nombre,
    vehiculo: r.vehiculo,
    lleva_agua: r.lleva_agua,
    km_total: r.km_total,
    horas_estimadas: r.horas_estimadas,
    // Hoy solo la camioneta cierra en el CEDIS; se deduce de quién lleva agua.
    regresa_a_resguardo: r.lleva_agua,
    paradas: r.paradas.flatMap((p) => {
      const c = conCoords(p.maquina_id);
      return c
        ? [{
            maquina_id: p.maquina_id,
            nombre: nombre(p.maquina_id),
            orden: p.orden,
            motivo: p.motivo,
            km_desde_anterior: p.km_desde_anterior,
            ...c,
          }]
        : [];
    }),
  }));

  const sinAtenderMapa: FueraMapa[] = (
    (propuesta?.sin_atender ?? []) as { maquina_id: string; motivo: string }[]
  ).flatMap((f) => {
    const c = conCoords(f.maquina_id);
    return c
      ? [{ maquina_id: f.maquina_id, nombre: nombre(f.maquina_id), motivo: f.motivo, ...c }]
      : [];
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            href="/planeacion/asignaciones"
            className="text-sm text-zinc-600 hover:text-zinc-900"
          >
            ← Asignaciones
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            🤖 Propuesta del agente
          </h1>
          <p className="text-sm text-zinc-600">
            El agente propone; tú decides. Si no te sirve, descártala y arma la
            ruta como siempre — nada se bloquea.
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          {/*
            El gasto a la vista. No es un semáforo para frenar a nadie —correr
            el agente cuesta centavos frente a lo que mueve una ruta—, es para
            que el número exista sin tener que ir a buscarlo a otra consola.
          */}
          <div className="text-right text-[11px] leading-tight text-zinc-500">
            <span className="tabular-nums">
              ${gastoMes.toFixed(2)} USD gastados este mes
            </span>
            <span className="text-zinc-400"> · alarma en ${tope.toFixed(0)}</span>
          </div>
        </div>
      </div>

      {/* La capacidad del día, antes de correr. Va arriba de la propuesta
          porque es lo primero que hay que decidir: con quién se cuenta hoy. */}
      {errorConfig ? (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          No se pudo cargar la capacidad: {errorConfig}
        </p>
      ) : operadoresOpc.length === 0 ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          No hay nadie activo en el catálogo de ruteo. Agrega al menos un
          operador antes de correr el agente.
        </p>
      ) : (
        <ConfigForm
          operadores={operadoresOpc}
          vehiculos={vehiculosOpc}
          maquinas={maquinasOpc}
          horasBase={horasBase}
          esSabado={esSabado}
          modoSugerido={modoSugerido}
          visitasNecesarias={visitasNecesarias}
          accion={generarPropuesta}
        />
      )}

      {searchParams.error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {decodeURIComponent(searchParams.error)}
        </p>
      )}

      {!propuesta && (
        <div className="rounded-lg border border-zinc-200 bg-white p-6 text-sm text-zinc-600">
          {/*
            El cron está apagado a propósito (decisión de dirección, sep-2026):
            el agente solo corre con el botón. El texto decía que corría solo a
            las 6:00 y eso dejaba esperando una propuesta que nunca llegaba.
          */}
          Todavía no hay ninguna propuesta. El agente no corre solo: genérala
          con el botón de arriba cuando la quieras.
        </div>
      )}

      {propuesta?.estado === "error" && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          <div className="font-medium">La última corrida falló.</div>
          <div className="mt-1 font-mono text-xs">{propuesta.error}</div>
          <div className="mt-2 text-xs">
            {fmtCDMX(propuesta.created_at, {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
        </div>
      )}

      {propuesta && propuesta.estado !== "error" && (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm">
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                propuesta.estado === "generada"
                  ? "bg-blue-100 text-blue-700"
                  : propuesta.estado === "aceptada"
                    ? "bg-green-100 text-green-700"
                    : "bg-zinc-200 text-zinc-600"
              }`}
            >
              {propuesta.estado}
            </span>
            <span className="text-zinc-600">
              Para el <strong>{propuesta.fecha}</strong> · {plan.length} rutas ·{" "}
              {totalParadas} paradas · {totalKm} km
            </span>
            <span className="text-xs text-zinc-400">
              {propuesta.fuente === "cron" ? "automática" : "a petición"} ·{" "}
              {fmtCDMX(propuesta.created_at, {
                hour: "2-digit",
                minute: "2-digit",
              })}
              {propuesta.costo_usd != null &&
                ` · costó $${Number(propuesta.costo_usd).toFixed(2)} USD`}
            </span>
          </div>

          {propuesta.notas && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div className="text-xs font-medium uppercase tracking-wide text-amber-800">
                Lo que el agente quiere que sepas
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm text-amber-900">
                {propuesta.notas}
              </p>
            </div>
          )}

          {/* ── Mapa ───────────────────────────────────────────────────────── */}
          {rutasMapa.some((r) => r.paradas.length > 0) && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                {rutasMapa.map((r, i) => (
                  <span key={r.operador_id} className="flex items-center gap-1.5">
                    <span
                      className="inline-block h-3 w-3 rounded-full"
                      style={{ backgroundColor: COLORES[i % COLORES.length] }}
                    />
                    <span className="font-medium">{r.operador_nombre}</span>
                    <span className="text-zinc-500">
                      {r.paradas.length} paradas · {r.km_total} km
                    </span>
                  </span>
                ))}
                {sinAtenderMapa.length > 0 && (
                  <span className="flex items-center gap-1.5 text-zinc-500">
                    <span className="inline-block h-3 w-3 rounded-full border border-zinc-400 bg-zinc-300" />
                    sin atender hoy
                  </span>
                )}
              </div>
              <MapaRutasLazy
                rutas={rutasMapa}
                cedis={cedis}
                sinAtender={sinAtenderMapa}
              />
              <p className="text-xs text-zinc-500">
                El número es el orden de la parada. Las líneas salen del CEDIS;
                la de la camioneta cierra ahí de regreso.
              </p>
            </div>
          )}

          {/* ── Rutas ──────────────────────────────────────────────────────── */}
          <div className="space-y-4">
            {plan.map((ruta, i) => (
              <section
                key={ruta.operador_id}
                className="overflow-hidden rounded-lg border border-zinc-200 bg-white"
              >
                <div
                  className="flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-200 bg-zinc-50 px-4 py-3 border-l-4"
                  style={{ borderLeftColor: COLORES[i % COLORES.length] }}
                >
                  <div>
                    <span className="font-semibold">{ruta.operador_nombre}</span>
                    <span className="ml-2 text-xs text-zinc-500">
                      {ruta.puesto}
                      {ruta.vehiculo ? ` · ${ruta.vehiculo}` : ""}
                      {ruta.lleva_agua && " · lleva agua"}
                    </span>
                  </div>
                  <div className="text-xs tabular-nums text-zinc-600">
                    {ruta.paradas.length} paradas · {ruta.km_total} km ·{" "}
                    <span
                      className={
                        ruta.horas_estimadas > 8 ? "font-semibold text-red-700" : ""
                      }
                    >
                      {ruta.horas_estimadas} h
                    </span>
                  </div>
                </div>

                <ol className="divide-y divide-zinc-100">
                  {ruta.paradas.map((p) => (
                    <li key={p.maquina_id} className="flex gap-3 px-4 py-2.5">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-semibold text-white">
                        {p.orden}
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-medium">
                          {nombre(p.maquina_id)}
                          <span className="ml-2 text-xs font-normal text-zinc-400">
                            {p.km_desde_anterior} km
                          </span>
                        </div>
                        <div className="text-xs text-zinc-600">{p.motivo}</div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>

          {/* ── Lo que no entró ────────────────────────────────────────────── */}
          {(recortadas.length > 0 ||
            (propuesta.sin_atender ?? []).length > 0 ||
            (propuesta.escalamientos ?? []).length > 0) && (
            <div className="grid gap-4 md:grid-cols-3">
              {(propuesta.escalamientos ?? []).length > 0 && (
                <div className="rounded-lg border border-orange-200 bg-orange-50 p-4">
                  <h3 className="text-sm font-semibold text-orange-900">
                    Escalamientos
                  </h3>
                  <p className="mt-1 text-xs text-orange-800">
                    No las mandes a resurtir: el surtido no las arregla.
                  </p>
                  <ul className="mt-2 space-y-2">
                    {(
                      propuesta.escalamientos as { maquina_id: string; motivo: string }[]
                    ).map((e) => (
                      <li key={e.maquina_id} className="text-xs text-orange-900">
                        <span className="font-medium">{nombre(e.maquina_id)}</span>
                        <div className="text-orange-800">{e.motivo}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {(propuesta.sin_atender ?? []).length > 0 && (
                <div className="rounded-lg border border-zinc-200 bg-white p-4">
                  <h3 className="text-sm font-semibold">Sin atender hoy</h3>
                  <p className="mt-1 text-xs text-zinc-600">
                    El agente las dejó fuera y dice por qué.
                  </p>
                  <ul className="mt-2 space-y-2">
                    {(
                      propuesta.sin_atender as { maquina_id: string; motivo: string }[]
                    ).map((s) => (
                      <li key={s.maquina_id} className="text-xs">
                        <span className="font-medium">{nombre(s.maquina_id)}</span>
                        <div className="text-zinc-600">{s.motivo}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {recortadas.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-4">
                  <h3 className="text-sm font-semibold text-red-900">
                    Recortadas por el sistema
                  </h3>
                  <p className="mt-1 text-xs text-red-800">
                    El agente las propuso y no cupieron en la jornada.
                  </p>
                  <ul className="mt-2 space-y-2">
                    {recortadas.map((c) => (
                      <li key={c.maquina_id} className="text-xs text-red-900">
                        <span className="font-medium">{nombre(c.maquina_id)}</span>
                        <span className="text-red-700"> · {c.operador}</span>
                        <div className="text-red-800">{c.motivo}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* ── Decisión ───────────────────────────────────────────────────── */}
          {propuesta.estado === "generada" && (
            <div className="flex flex-wrap items-start gap-3 rounded-lg border border-zinc-300 bg-zinc-50 p-4">
              <form action={aceptarPropuesta}>
                <input type="hidden" name="propuesta_id" value={propuesta.id} />
                <button
                  type="submit"
                  className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800"
                >
                  Aceptar y crear las asignaciones
                </button>
              </form>
              <DescartarForm propuestaId={propuesta.id} />
              <p className="w-full text-xs text-zinc-500">
                Aceptar crea las asignaciones del día con el orden propuesto; de
                ahí las puedes editar como siempre.{" "}
                <Link href="/planeacion/asignaciones/dinamica" className="underline">
                  Armarla a mano
                </Link>{" "}
                sigue disponible.
              </p>
            </div>
          )}

          {propuesta.estado === "descartada" && propuesta.motivo_descarte && (
            <div className="rounded-lg border border-zinc-200 bg-white p-4 text-sm">
              <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                Por qué se descartó
              </span>
              <p className="mt-1 text-zinc-700">{propuesta.motivo_descarte}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
