import Link from "next/link";

import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import MapaRutasLazy from "./MapaRutasLazy";
import type { MaquinaMapa } from "./MapaRutas";
import { toggleActivaRuta } from "./actions";

export const metadata = { title: "Rutas · Innovaypunto" };

type SearchParams = { estado?: string };

export default async function RutasPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireRole("admin", "direccion", "planeador");

  const estado = searchParams.estado === "inactivas" ? "inactivas" : "activas";

  const supabase = createClient();
  let query = supabase
    .from("rutas")
    .select(
      `id, nombre, descripcion, color_hex, activa,
       operador:profiles(full_name),
       maquinas:ruta_maquinas(maquina_id)`,
    )
    .order("nombre");

  if (estado === "activas") query = query.eq("activa", true);
  else query = query.eq("activa", false);

  const { data: rutas, error } = await query;

  // ── Datos del mapa ────────────────────────────────────────────────────────
  // El mapa siempre pinta el reparto VIGENTE, sin importar el filtro de la
  // tabla: su trabajo es mostrar qué territorio cubre cada ruta activa y dónde
  // se encaraman. Una máquina que solo pertenece a rutas inactivas sale en
  // gris, que es la verdad operativa: hoy no la cubre nadie.
  //
  // El reparto se arma con tres consultas planas y se cruza en memoria, en vez
  // de con un embed anidado `ruta_maquinas(rutas(...))`. La primera versión usó
  // el embed y tiraba la pantalla entera: cuando la llave no venía en la
  // respuesta, el `.map()` sobre ella reventaba en el servidor. Son 82 renglones
  // en total; cruzarlos aquí no cuesta nada y no puede fallar así.
  type Emb<T> = T | T[] | null;
  const uno = <T,>(v: Emb<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
  const lista = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

  const [maqRes, rmRes, rutasRes, cedisRes] = await Promise.all([
    supabase
      .from("maquinas")
      .select(
        `id, serie, alias, tipo,
         ubicacion:ubicaciones(nombre, lat, lng, cliente:clientes(nombre))`,
      )
      .eq("activo", true),
    supabase.from("ruta_maquinas").select("maquina_id, ruta_id"),
    supabase.from("rutas").select("id, nombre, color_hex, activa").eq("activa", true),
    supabase
      .from("centros_distribucion")
      .select("nombre, lat, lng")
      .eq("activo", true)
      .limit(1),
  ]);

  // Si algo falla, se dice. Un mapa vacío sin explicación manda a buscar el
  // problema en el lugar equivocado.
  const errorMapa =
    maqRes.error?.message ??
    rmRes.error?.message ??
    rutasRes.error?.message ??
    cedisRes.error?.message ??
    null;

  type FilaRuta = {
    id: string;
    nombre: string;
    color_hex: string | null;
    activa: boolean;
  };

  const rutaPorId = new Map<string, FilaRuta>(
    lista(rutasRes.data as unknown as FilaRuta[] | null).map((r) => [r.id, r]),
  );
  const rutaDeMaquina = new Map<string, FilaRuta>();
  for (const rm of lista(
    rmRes.data as unknown as { maquina_id: string; ruta_id: string }[] | null,
  )) {
    const r = rutaPorId.get(rm.ruta_id);
    if (r && !rutaDeMaquina.has(rm.maquina_id)) {
      rutaDeMaquina.set(rm.maquina_id, r);
    }
  }

  type FilaMaq = {
    id: string;
    serie: string;
    alias: string | null;
    tipo: string;
    ubicacion: Emb<{
      nombre: string | null;
      lat: number | null;
      lng: number | null;
      cliente: Emb<{ nombre: string | null }>;
    }>;
  };

  const maquinasMapa: MaquinaMapa[] = lista(
    maqRes.data as unknown as FilaMaq[] | null,
  ).flatMap((m) => {
    const u = uno(m.ubicacion);
    // Sin coordenada no hay nada que pintar: se queda fuera del mapa y sigue
    // en la tabla, que es donde se nota que le falta geocodificar.
    if (!u || u.lat == null || u.lng == null) return [];
    const r = rutaDeMaquina.get(m.id) ?? null;
    return [
      {
        id: m.id,
        serie: m.serie,
        alias: m.alias,
        tipo: m.tipo,
        lat: Number(u.lat),
        lng: Number(u.lng),
        ubicacion: u.nombre,
        cliente: uno(u.cliente)?.nombre ?? null,
        ruta_id: (r?.id as string) ?? null,
        ruta_nombre: (r?.nombre as string) ?? null,
        color: (r?.color_hex as string) ?? null,
      },
    ];
  });

  const cedisRow = lista(cedisRes.data)[0];
  const cedis =
    cedisRow && cedisRow.lat != null && cedisRow.lng != null
      ? {
          nombre: cedisRow.nombre,
          lat: Number(cedisRow.lat),
          lng: Number(cedisRow.lng),
        }
      : null;

  const sinCoordenada = lista(maqRes.data).length - maquinasMapa.length;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Rutas</h1>
          <p className="text-sm text-zinc-600">
            Conjuntos de máquinas que visita el mismo operador. Base para la
            planeación diaria.
          </p>
        </div>
        <Link
          href="/admin/rutas/nuevo"
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-800"
        >
          Nueva ruta
        </Link>
      </div>

      <section className="space-y-2 rounded-lg border border-zinc-200 bg-white p-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold text-zinc-900">
            Territorio de las rutas
          </h2>
          <p className="text-xs text-zinc-500">
            Reparto vigente · {maquinasMapa.length} máquinas
            {sinCoordenada > 0 && (
              <span className="text-amber-700">
                {" "}
                · {sinCoordenada} sin coordenada, fuera del mapa
              </span>
            )}
          </p>
        </div>
        {errorMapa ? (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            No se pudo cargar el mapa: {errorMapa}
          </p>
        ) : (
          <MapaRutasLazy maquinas={maquinasMapa} cedis={cedis} />
        )}
      </section>

      <form
        method="get"
        className="flex items-end gap-3 rounded-lg border border-zinc-200 bg-white p-4"
      >
        <div>
          <label className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Estado
          </label>
          <select
            name="estado"
            defaultValue={estado}
            className="mt-1 w-36 rounded-md border border-zinc-300 px-3 py-1.5 text-sm shadow-sm focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900"
          >
            <option value="activas">Activas</option>
            <option value="inactivas">Inactivas</option>
          </select>
        </div>
        <button
          type="submit"
          className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
        >
          Filtrar
        </button>
      </form>

      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          Error: {error.message}
        </p>
      )}

      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
        <table className="w-full text-sm">
          <thead className="border-b border-zinc-200 bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="px-4 py-2 font-medium w-8"></th>
              <th className="px-4 py-2 font-medium">Nombre</th>
              <th className="px-4 py-2 font-medium">Operador titular</th>
              <th className="px-4 py-2 text-right font-medium">Máquinas</th>
              <th className="px-4 py-2 text-right font-medium">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {(rutas ?? []).map((r) => {
              const op = Array.isArray(r.operador)
                ? r.operador[0]
                : r.operador;
              const maquinasCount = Array.isArray(r.maquinas)
                ? r.maquinas.length
                : 0;
              return (
                <tr key={r.id} className="hover:bg-zinc-50">
                  <td className="px-4 py-2">
                    <div
                      className="h-6 w-2 rounded-sm"
                      style={{
                        backgroundColor: r.color_hex ?? "#a1a1aa",
                      }}
                    />
                  </td>
                  <td className="px-4 py-2 font-medium text-zinc-900">
                    <Link
                      href={`/admin/rutas/${r.id}`}
                      className="hover:underline"
                    >
                      {r.nombre}
                    </Link>
                    {r.descripcion && (
                      <div className="text-xs text-zinc-500">
                        {r.descripcion}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2 text-zinc-700">
                    {op?.full_name ?? "—"}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {maquinasCount}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <div className="flex justify-end gap-3">
                      <Link
                        href={`/admin/rutas/${r.id}`}
                        className="text-xs font-medium text-zinc-600 hover:text-zinc-900"
                      >
                        Editar
                      </Link>
                      <form action={toggleActivaRuta} className="inline">
                        <input type="hidden" name="id" value={r.id} />
                        <input
                          type="hidden"
                          name="activa"
                          value={r.activa ? "false" : "true"}
                        />
                        <button
                          type="submit"
                          className="text-xs font-medium text-zinc-600 hover:text-zinc-900"
                        >
                          {r.activa ? "Desactivar" : "Activar"}
                        </button>
                      </form>
                    </div>
                  </td>
                </tr>
              );
            })}
            {(rutas ?? []).length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="px-4 py-8 text-center text-zinc-500"
                >
                  Aún no hay rutas. Crea la primera para empezar a planear.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
