import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requireRole } from "@/lib/auth";
import { fmtCDMX } from "@/lib/datetime";
import { createClient } from "@/lib/supabase/server";

import { mlALitros } from "@/lib/agua";

import AguaForm from "./AguaForm";
import CerrarSinLlenadoForm from "./CerrarSinLlenadoForm";
import CheckInForm from "./CheckInForm";
import IncidenciaForm from "./IncidenciaForm";
import LimpiezaProfundaForm, {
  type LimpiezaItemUI,
} from "./LimpiezaProfundaForm";
import LlenadoForm from "./LlenadoForm";
import PesajeForm from "./PesajeForm";
import ServicioForm, { type ChecklistItemUI } from "./ServicioForm";
import SustitucionForm, { type SustitucionPendiente } from "./SustitucionForm";

export default async function MaquinaCampoPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { asignacion?: string; error?: string; ok?: string };
}) {
  const user = await requireRole("operador", "admin", "direccion");
  const supabase = createClient();

  const asignacionId = searchParams.asignacion ?? "";
  if (!asignacionId) {
    redirect("/campo");
  }

  // Verifica asignación
  const { data: asig } = await supabase
    .from("asignaciones_diarias")
    .select(
      `id, operador_id, estado,
       jornada:jornadas(id),
       ruta:rutas(nombre, color_hex)`,
    )
    .eq("id", asignacionId)
    .maybeSingle();
  if (!asig) notFound();

  const esSuya = asig.operador_id === user.id;
  const esAdmin =
    user.roles.includes("admin") || user.roles.includes("direccion");
  if (!esSuya && !esAdmin) {
    return (
      <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
        Esta asignación no es tuya.
      </p>
    );
  }

  const jornada = Array.isArray(asig.jornada) ? asig.jornada[0] : asig.jornada;
  if (!jornada) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        Primero inicia la jornada.{" "}
        <Link
          href={`/campo/jornada/${asignacionId}`}
          className="font-medium underline"
        >
          Ir a la jornada
        </Link>
      </div>
    );
  }

  // Máquina + tolvas
  const { data: maquina } = await supabase
    .from("maquinas")
    .select(
      `id, serie, alias, tipo, vaso_producto_id, vaso_capacidad_max, vaso_inventario_actual,
       requiere_pesaje, requiere_agua, agua_capacidad_ml,
       limpieza_profunda_pendiente, ultima_limpieza_profunda_at,
       ubicacion:ubicaciones(nombre, lat, lng, cliente:clientes(nombre)),
       tolvas:tolvas(
         id, numero, producto_id, gramaje_servicio,
         inventario_actual_g, capacidad_max_g, capacidad_max_g_override,
         producto:productos(sku, nombre)
       ),
       vaso_producto:productos!maquinas_vaso_producto_id_fkey(sku, nombre)`,
    )
    .eq("id", params.id)
    .maybeSingle();
  if (!maquina) notFound();

  const ubic = Array.isArray(maquina.ubicacion)
    ? maquina.ubicacion[0]
    : maquina.ubicacion;
  const cliente = ubic
    ? Array.isArray(ubic.cliente)
      ? ubic.cliente[0]
      : ubic.cliente
    : null;

  const tolvas = (maquina.tolvas ?? []).slice().sort((a, b) => a.numero - b.numero);

  // Surtido de la asignación
  const { data: surtido } = await supabase
    .from("surtidos")
    .select("id, estado")
    .eq("asignacion_id", asignacionId)
    .maybeSingle();

  const { data: surtidoItems } = surtido
    ? await supabase
        .from("surtido_items")
        .select(
          `id, producto_id, cartuchos_entregados, vasos_entregados, encartuchado_id,
           producto:productos(sku, nombre, tipo),
           encartuchado:encartuchados(gramos_por_cartucho)`,
        )
        .eq("surtido_id", surtido.id)
        .eq("maquina_id", maquina.id)
        .or("cartuchos_entregados.gt.0,vasos_entregados.gt.0")
    : { data: [] };

  // Check-in existente
  const { data: checkIn } = await supabase
    .from("check_ins")
    .select(
      `id, fecha_entrada, fecha_salida, lat, lng, metodo, foto_evidencia_url,
       llenado:llenados(
         id, fecha, vasos_planeados, vasos_cargados,
         items:llenado_items(
           id, tolva_id, cartuchos_planeados, cartuchos_cargados,
           gramos_cargados
         )
       )`,
    )
    .eq("asignacion_id", asignacionId)
    .eq("maquina_id", params.id)
    .maybeSingle();

  const llenado = checkIn
    ? Array.isArray(checkIn.llenado)
      ? checkIn.llenado[0]
      : checkIn.llenado
    : null;

  // Incidencias del check-in
  const { data: incidencias } = checkIn
    ? await supabase
        .from("incidencias")
        .select("id, folio, tipo, severidad, descripcion, estado")
        .eq("check_in_id", checkIn.id)
        .order("created_at", { ascending: false })
    : { data: [] };

  const esServicio = maquina.tipo === "servicio";

  // Sustituciones de producto que planeación programó para esta máquina.
  // Son obligatorias: bloquean el llenado y el cierre de la visita.
  const { data: sustPendientes } = await supabase
    .from("sustituciones_tolva")
    .select(
      `id, motivo, tolva_id, campana_id,
       tolva:tolvas(numero, inventario_actual_g),
       saliente:productos!sustituciones_tolva_producto_saliente_id_fkey(nombre),
       entrante:productos!sustituciones_tolva_producto_entrante_id_fkey(nombre)`,
    )
    .eq("maquina_id", params.id)
    .eq("estado", "pendiente");

  type EmbS<T> = T | T[] | null;
  type FilaSust = {
    id: string;
    motivo: string | null;
    campana_id: string | null;
    tolva: EmbS<{ numero: number; inventario_actual_g: number | null }>;
    saliente: EmbS<{ nombre: string }>;
    entrante: EmbS<{ nombre: string }>;
  };
  // Los nombres nuevos de las bebidas, para que el operador sepa qué debe
  // decir el letrero de la pantalla y no tenga que adivinarlo.
  const campanaIds = ((sustPendientes ?? []) as { campana_id: string | null }[])
    .map((s) => s.campana_id)
    .filter((x): x is string => !!x);

  const { data: bebidasCampana } = campanaIds.length
    ? await supabase
        .from("campana_bebidas")
        .select("campana_id, nombre_nuevo")
        .in("campana_id", campanaIds)
    : { data: [] };

  const nombresPorCampana = new Map<string, string[]>();
  for (const b of (bebidasCampana ?? []) as {
    campana_id: string;
    nombre_nuevo: string;
  }[]) {
    const prev = nombresPorCampana.get(b.campana_id) ?? [];
    prev.push(b.nombre_nuevo);
    nombresPorCampana.set(b.campana_id, prev);
  }

  const sustituciones: SustitucionPendiente[] = ((sustPendientes ?? []) as FilaSust[]).map(
    (s) => {
      const t = Array.isArray(s.tolva) ? s.tolva[0] : s.tolva;
      const sal = Array.isArray(s.saliente) ? s.saliente[0] : s.saliente;
      const ent = Array.isArray(s.entrante) ? s.entrante[0] : s.entrante;
      return {
        id: s.id,
        tolva_numero: t?.numero ?? 0,
        producto_saliente: sal?.nombre ?? "—",
        producto_entrante: ent?.nombre ?? "—",
        gramos_en_tolva: t?.inventario_actual_g ?? 0,
        motivo: s.motivo,
        es_campana: !!s.campana_id,
        bebidas_nuevas: s.campana_id
          ? (nombresPorCampana.get(s.campana_id) ?? [])
          : [],
      };
    },
  );
  const haySustitucionPendiente = sustituciones.length > 0;

  // Visita de servicio existente (máquinas tipo 'servicio')
  const { data: servicioVisita } = checkIn
    ? await supabase
        .from("servicio_visitas")
        .select(
          `id, folio, fecha, producto_repuesto, cantidad_repuesta,
           lider_nombre, firma_no_disponible, firma_motivo, observaciones,
           respuestas:servicio_respuestas(
             id, estado, descripcion,
             item:checklist_items(seccion, orden, nombre)
           )`,
        )
        .eq("check_in_id", checkIn.id)
        .maybeSingle()
    : { data: null };

  // Plantilla de checklist activa (para el formulario de servicio).
  // El filtro por tipo no es decorativo: desde que existe la plantilla de
  // limpieza profunda hay más de una activa, y sin él esta consulta se vuelve
  // una moneda al aire entre las dos.
  const { data: plantilla } =
    esServicio && checkIn && !servicioVisita
      ? await supabase
          .from("checklist_plantillas")
          .select(
            `id, nombre, version,
             items:checklist_items(id, seccion, orden, nombre, tipo, obligatorio)`,
          )
          .eq("activo", true)
          .eq("tipo", "servicio")
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null };

  // ── Limpieza profunda ─────────────────────────────────────────────────────
  // Trabajo adicional a la ruta. Se muestra cuando planeación la marcó
  // pendiente y no se ha capturado en esta visita. No bloquea el llenado: si
  // el operador no puede hacerla, la difiere con motivo.
  const { data: limpiezaVisita } = checkIn
    ? await supabase
        .from("limpiezas_profundas")
        .select("id, folio, estado, motivo_diferida")
        .eq("check_in_id", checkIn.id)
        .maybeSingle()
    : { data: null };

  const limpiezaPendiente =
    !esServicio &&
    !!checkIn &&
    !limpiezaVisita &&
    ((maquina as { limpieza_profunda_pendiente?: boolean })
      .limpieza_profunda_pendiente ?? false);

  const { data: plantillaLimpieza } = limpiezaPendiente
    ? await supabase
        .from("checklist_plantillas")
        .select(
          `id, nombre, version,
           items:checklist_items(id, seccion, orden, nombre, tipo, obligatorio, critico)`,
        )
        .eq("activo", true)
        .eq("tipo", "limpieza_profunda")
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle()
    : { data: null };

  const ultimaLimpieza = (maquina as { ultima_limpieza_profunda_at?: string | null })
    .ultima_limpieza_profunda_at;
  const diasDesdeLimpieza = ultimaLimpieza
    ? Math.floor(
        (Date.now() - new Date(ultimaLimpieza).getTime()) / 86_400_000,
      )
    : null;

  const tieneCheckIn = !!checkIn;
  const visitaCerrada =
    !!checkIn?.fecha_salida || !!llenado || !!servicioVisita;

  // Cierre mensual activo (para habilitar pesaje)
  const { data: cierreActivo } = await supabase
    .from("cierres_mensuales")
    .select("id, periodo_mes, periodo_anio, estado")
    .in("estado", ["abierto", "en_proceso"])
    .order("periodo_anio", { ascending: false })
    .order("periodo_mes", { ascending: false })
    .limit(1)
    .maybeSingle();

  // ¿Esta máquina ya tiene pesaje en este check-in?
  const { data: pesajeExistente } = checkIn
    ? await supabase
        .from("pesajes_maquina")
        .select("id")
        .eq("check_in_id", checkIn.id)
        .maybeSingle()
    : { data: null };

  // ¿Esta máquina YA fue pesada en el cierre activo? (aunque haya sido en otra
  // visita/check-in). El constraint único es (cierre_id, maquina_id), así que
  // si ya existe, no debemos volver a pedir el pesaje.
  const { data: pesajeEnCierre } = cierreActivo
    ? await supabase
        .from("pesajes_maquina")
        .select("id")
        .eq("maquina_id", params.id)
        .eq("cierre_id", cierreActivo.id)
        .maybeSingle()
    : { data: null };

  // ¿Esta máquina ha sido pesada alguna vez? Si no, primera visita →
  // pesaje obligatorio para capturar inventario inicial.
  const { count: pesajesHistoricos } = await supabase
    .from("pesajes_maquina")
    .select("id", { count: "exact", head: true })
    .eq("maquina_id", params.id);
  const esPrimerPesaje = (pesajesHistoricos ?? 0) === 0;

  // ── Agua ──────────────────────────────────────────────────────────────────
  // Obligatoria en cada visita de máquina que lleve agua, y a propósito FUERA
  // de la puerta del pesaje mensual: el agua no tiene por qué esperar al cierre.
  const llevaAgua = !esServicio && (maquina.requiere_agua ?? false);

  const { data: aguaEventos } = llevaAgua && checkIn
    ? await supabase
        .from("agua_maquina_eventos")
        .select("id, tipo, origen, garrafones, ml_cargados, ml_medidos, ml_teoricos")
        .eq("check_in_id", checkIn.id)
    : { data: [] };

  const aguaMedicion = (aguaEventos ?? []).find((e) => e.tipo === "medicion");
  const aguaCargas = (aguaEventos ?? []).filter((e) => e.tipo === "carga");
  const aguaCapturada = !!aguaMedicion;
  const aguaPendiente = llevaAgua && !!checkIn && !aguaCapturada;

  // El estimado NO se le muestra al operador: si ve el número que el sistema
  // espera, lo va a repetir, y la comparación deja de servir para nada.
  const { data: aguaEstado } = llevaAgua
    ? await supabase
        .from("v_agua_maquina")
        .select("ml_estimado")
        .eq("maquina_id", params.id)
        .maybeSingle()
    : { data: null };

  // ¿El vehículo del día carga garrafones? Las motos van en 0.
  const { data: operadorRuteo } = llevaAgua
    ? await supabase
        .from("operadores_ruteo")
        .select("vehiculo:vehiculos(capacidad_garrafones)")
        .eq("operador_id", asig.operador_id ?? "")
        .maybeSingle()
    : { data: null };
  const vehiculo = operadorRuteo
    ? Array.isArray(operadorRuteo.vehiculo)
      ? operadorRuteo.vehiculo[0]
      : operadorRuteo.vehiculo
    : null;
  const puedeLlevarGarrafones = (vehiculo?.capacidad_garrafones ?? 0) > 0;

  // Solo tolvas con producto polvo asignado (donde se puede llenar)
  const tolvasPolvo = tolvas.filter((t) => t.producto_id !== null);
  type TolvaInfo = (typeof tolvasPolvo)[number];

  // Surtido items con info derivada. Unifica:
  //   - items de cartuchos (cada uno tiene tolvas_candidatas)
  //   - items de vasos (sin tolva, se descuentan a nivel máquina)
  // El LlenadoForm los renderiza igual visualmente.
  type ItemInfo = {
    id: string;
    producto_id: string;
    cartuchos_entregados: number;
    encartuchado_id: string | null;
    producto: { sku: string; nombre: string; tipo: string } | null;
    tolvas_candidatas: {
      id: string;
      numero: number;
      gramaje_servicio: number | null;
      inventario_actual_g: number | null;
      capacidad_g: number | null;
    }[];
    /** Lo que pesa cada cartucho de este renglón, para ver si cabe. */
    gramos_por_cartucho: number | null;
    es_vaso: boolean;
  };
  const surtidoItemsInfo: ItemInfo[] = (surtidoItems ?? []).flatMap((si): ItemInfo[] => {
    const prod = Array.isArray(si.producto) ? si.producto[0] : si.producto;
    const esVaso = prod?.tipo === "vaso";
    if (esVaso) {
      const item: ItemInfo = {
        id: si.id,
        producto_id: si.producto_id,
        cartuchos_entregados: si.vasos_entregados ?? 0,
        encartuchado_id: null,
        producto: prod,
        tolvas_candidatas: [],
        gramos_por_cartucho: null,
        es_vaso: true,
      };
      return [item];
    }
    if ((si.cartuchos_entregados ?? 0) === 0) return [];
    const enc = Array.isArray(si.encartuchado)
      ? si.encartuchado[0]
      : si.encartuchado;
    const tolvasCandidatas = tolvasPolvo.filter(
      (t: TolvaInfo) => t.producto_id === si.producto_id,
    );
    const item: ItemInfo = {
      id: si.id,
      producto_id: si.producto_id,
      cartuchos_entregados: si.cartuchos_entregados,
      encartuchado_id: si.encartuchado_id,
      producto: prod,
      tolvas_candidatas: tolvasCandidatas.map((t: TolvaInfo) => ({
        id: t.id,
        numero: t.numero,
        gramaje_servicio: t.gramaje_servicio,
        inventario_actual_g: t.inventario_actual_g,
        capacidad_g: t.capacidad_max_g_override ?? t.capacidad_max_g,
      })),
      gramos_por_cartucho: enc?.gramos_por_cartucho ?? null,
      es_vaso: false,
    };
    return [item];
  });

  return (
    <div className="space-y-5">
      <div>
        <Link
          href={`/campo/jornada/${asignacionId}`}
          className="text-sm text-zinc-600 active:text-zinc-900"
        >
          ← Máquinas
        </Link>
        <div className="mt-2">
          <div className="font-mono text-base font-semibold tracking-tight">
            {maquina.serie}
          </div>
          {maquina.alias && (
            <div className="text-sm text-zinc-700">{maquina.alias}</div>
          )}
          {(cliente || ubic) && (
            <div className="text-xs text-zinc-500">
              {cliente?.nombre ?? ""}
              {cliente && ubic ? " · " : ""}
              {ubic?.nombre ?? ""}
            </div>
          )}
        </div>
      </div>

      {searchParams.error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {decodeURIComponent(searchParams.error)}
        </p>
      )}
      {searchParams.ok && (
        <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-700">
          {decodeURIComponent(searchParams.ok)}
        </p>
      )}

      {!tieneCheckIn && (
        <CheckInForm
          asignacionId={asignacionId}
          maquinaId={maquina.id}
          serie={maquina.serie}
          ubicacionLat={ubic?.lat ?? null}
          ubicacionLng={ubic?.lng ?? null}
        />
      )}

      {/* Limpieza profunda.
          Va FUERA del candado de `visitaCerrada` a propósito. El llenado cierra
          la visita, así que si esto viviera dentro del bloque de abajo bastaba
          con que el operador surtiera primero para que el formulario
          desapareciera y la limpieza se perdiera en silencio. Es trabajo
          paralelo al surtido: ni lo bloquea ni lo bloquea el surtido a él, y el
          RPC tampoco cierra el check-in. */}
      {limpiezaPendiente &&
        (plantillaLimpieza ? (
          <LimpiezaProfundaForm
            checkInId={checkIn!.id}
            asignacionId={asignacionId}
            maquinaId={maquina.id}
            plantillaId={plantillaLimpieza.id}
            items={(plantillaLimpieza.items ?? []) as LimpiezaItemUI[]}
            diasDesdeUltima={diasDesdeLimpieza}
          />
        ) : (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Esta máquina tiene limpieza profunda pendiente pero no hay plantilla
            activa. Avisa a dirección.
          </div>
        ))}

      {limpiezaVisita && (
        <div
          className={`rounded-md border px-3 py-2 text-xs ${
            limpiezaVisita.estado === "completada"
              ? "border-green-200 bg-green-50 text-green-900"
              : "border-amber-200 bg-amber-50 text-amber-900"
          }`}
        >
          {limpiezaVisita.estado === "completada" ? (
            <>🧽 Limpieza profunda registrada · {limpiezaVisita.folio}</>
          ) : (
            <>
              🧽 Limpieza diferida: {limpiezaVisita.motivo_diferida}. La máquina
              sigue pendiente.
            </>
          )}
        </div>
      )}

      {tieneCheckIn && !visitaCerrada && (
        <>
          <div className="rounded-lg border border-zinc-200 bg-white p-4">
            <div className="text-xs uppercase tracking-wide text-zinc-500">
              Check-in
            </div>
            <div className="mt-1 text-sm text-zinc-900">
              {fmtCDMX(checkIn.fecha_entrada, {
                hour: "2-digit",
                minute: "2-digit",
              })}
              {checkIn.lat && checkIn.lng && (
                <span className="ml-2 text-xs text-zinc-500">
                  GPS {checkIn.lat.toFixed(5)}, {checkIn.lng.toFixed(5)}
                </span>
              )}
            </div>
          </div>

          {/* Agua: va arriba y fuera del candado del pesaje, para que se pueda
              capturar también en días de cierre mensual. */}
          {llevaAgua &&
            (aguaCapturada ? (
              <div className="rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2 text-xs text-sky-900">
                💧 Agua registrada: encontraste{" "}
                <strong>{mlALitros(aguaMedicion?.ml_medidos ?? null)}</strong>
                {aguaCargas.length > 0 && (
                  <>
                    {" "}
                    y cargaste{" "}
                    <strong>
                      {mlALitros(
                        aguaCargas.reduce((s, c) => s + (c.ml_cargados ?? 0), 0),
                      )}
                    </strong>
                    {aguaCargas.some((c) => c.origen === "compra_operador") &&
                      " (comprada en tienda)"}
                  </>
                )}
                .
              </div>
            ) : (
              <AguaForm
                checkInId={checkIn.id}
                asignacionId={asignacionId}
                maquinaId={maquina.id}
                capacidadMl={maquina.agua_capacidad_ml ?? 50000}
                mlEstimado={aguaEstado?.ml_estimado ?? null}
                puedeLlevarGarrafones={puedeLlevarGarrafones}
              />
            ))}

          {/* Instrucción de planeación: bloquea todo lo demás hasta ejecutarse */}
          {haySustitucionPendiente &&
            sustituciones.map((s) => (
              <SustitucionForm
                key={s.id}
                sustitucion={s}
                checkInId={checkIn.id}
                asignacionId={asignacionId}
                maquinaId={maquina.id}
              />
            ))}

          {haySustitucionPendiente ? (
            <p className="rounded-md border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
              🔒 El llenado y el cierre de la visita se habilitan cuando
              registres el cambio de producto de arriba.
            </p>
          ) : esServicio ? (
            plantilla ? (
              <ServicioForm
                checkInId={checkIn.id}
                asignacionId={asignacionId}
                maquinaId={maquina.id}
                plantillaId={plantilla.id}
                plantillaNombre={`${plantilla.nombre} v${plantilla.version}`}
                items={((plantilla.items ?? []) as ChecklistItemUI[])
                  .slice()
                  .sort((a, b) => a.orden - b.orden)}
              />
            ) : (
              <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                No hay un checklist de servicio activo. Contacta a dirección.
              </div>
            )
          ) : (() => {
            const maquinaRequierePesaje =
              (maquina as { requiere_pesaje?: boolean }).requiere_pesaje ?? false;
            const tolvasConProducto = tolvasPolvo.filter(
              (t) => t.producto_id,
            ).length;
            // Pesaje OBLIGATORIO si:
            //   - Es la primera vez que se pesa esta máquina (captura inicial), o
            //   - Hay cierre mensual activo, o
            //   - La máquina lo requiere en cada visita.
            // Si no, sigue disponible como opcional (sección colapsable).
            const requierePesaje =
              (esPrimerPesaje || !!cierreActivo || maquinaRequierePesaje) &&
              !pesajeExistente &&
              !pesajeEnCierre &&
              tolvasConProducto > 0;

            if (requierePesaje) {
              return (
                <>
                  <div className="rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-900">
                    📋 Debes pesar las tolvas <strong>antes</strong> de llenar
                    o cerrar la visita
                    {cierreActivo
                      ? ` (cierre ${String(cierreActivo.periodo_mes).padStart(2, "0")}/${cierreActivo.periodo_anio})`
                      : maquinaRequierePesaje
                        ? " — esta máquina lo requiere en cada visita."
                        : esPrimerPesaje
                          ? " — primer pesaje de esta máquina (inventario inicial)."
                          : "."}
                  </div>
                  <PesajeForm
                    checkInId={checkIn.id}
                    asignacionId={asignacionId}
                    maquinaId={maquina.id}
                    cierrePeriodo={
                      cierreActivo
                        ? {
                            mes: cierreActivo.periodo_mes,
                            anio: cierreActivo.periodo_anio,
                          }
                        : null
                    }
                    tolvas={tolvasPolvo
                      .filter((t) => t.producto_id)
                      .map((t) => {
                        const prod = Array.isArray(t.producto)
                          ? t.producto[0]
                          : t.producto;
                        return {
                          id: t.id,
                          numero: t.numero,
                          inventario_actual_g: t.inventario_actual_g ?? 0,
                          producto_nombre: prod?.nombre ?? "—",
                          producto_sku: prod?.sku ?? "—",
                        };
                      })}
                    vaso={
                      maquina.vaso_producto_id
                        ? (() => {
                            const vp = Array.isArray(maquina.vaso_producto)
                              ? maquina.vaso_producto[0]
                              : maquina.vaso_producto;
                            return {
                              producto_nombre: vp?.nombre ?? "—",
                              producto_sku: vp?.sku ?? "—",
                              inventario_actual:
                                maquina.vaso_inventario_actual ?? 0,
                            };
                          })()
                        : null
                    }
                  />
                </>
              );
            }

            // El agua es obligatoria antes de llenar o cerrar. El pesaje, si
            // aplicaba, ya se resolvió arriba.
            if (aguaPendiente) {
              return (
                <p className="rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-xs text-sky-900">
                  🔒 Registra el agua de arriba para poder llenar o cerrar la
                  visita.
                </p>
              );
            }

            return (
              <>
                {cierreActivo && (pesajeExistente || pesajeEnCierre) && (
                  <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                    ✓ Esta máquina ya fue pesada en el cierre{" "}
                    {String(cierreActivo.periodo_mes).padStart(2, "0")}/
                    {cierreActivo.periodo_anio}. No es necesario volver a
                    pesarla.
                  </div>
                )}

                {surtidoItemsInfo.length > 0 ? (
                  <LlenadoForm
                    checkInId={checkIn.id}
                    maquinaId={maquina.id}
                    asignacionId={asignacionId}
                    items={surtidoItemsInfo}
                  />
                ) : (
                  <CerrarSinLlenadoForm
                    checkInId={checkIn.id}
                    asignacionId={asignacionId}
                    maquinaId={maquina.id}
                  />
                )}
              </>
            );
          })()}

          <IncidenciaForm
            checkInId={checkIn.id}
            maquinaId={maquina.id}
            asignacionId={asignacionId}
          />

          {incidencias && incidencias.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs uppercase tracking-wide text-zinc-500">
                Incidencias reportadas
              </div>
              {incidencias.map((i) => (
                <div
                  key={i.id}
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs">{i.folio}</span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-xs">
                      {i.tipo}
                    </span>
                    <span className="text-xs text-amber-800">{i.severidad}</span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-700">{i.descripcion}</p>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {visitaCerrada && (
        <div className="space-y-3">
          <div className="rounded-lg border border-green-200 bg-green-50 p-4">
            <div className="text-sm font-medium text-green-900">
              Visita completada
            </div>
            {checkIn?.fecha_salida && (
              <div className="mt-1 text-xs text-green-800">
                Cerrada a las{" "}
                {fmtCDMX(checkIn.fecha_salida, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
            )}
          </div>

          {servicioVisita && (
            <div className="rounded-lg border border-zinc-200 bg-white">
              <div className="flex items-center justify-between border-b border-zinc-200 bg-zinc-50 px-3 py-2">
                <span className="text-xs uppercase tracking-wide text-zinc-500">
                  Servicio
                </span>
                <span className="font-mono text-xs text-zinc-700">
                  {servicioVisita.folio}
                </span>
              </div>
              <div className="space-y-2 p-3 text-sm">
                {(() => {
                  const resp = servicioVisita.respuestas ?? [];
                  const mal = resp.filter((r) => r.estado === "mal");
                  return (
                    <>
                      <div className="text-zinc-700">
                        {resp.length} puntos revisados ·{" "}
                        {mal.length === 0 ? (
                          <span className="font-medium text-green-700">
                            todo bien
                          </span>
                        ) : (
                          <span className="font-medium text-red-700">
                            {mal.length} con falla
                          </span>
                        )}
                      </div>
                      {mal.map((r) => {
                        const item = Array.isArray(r.item) ? r.item[0] : r.item;
                        return (
                          <div
                            key={r.id}
                            className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-xs"
                          >
                            <span className="font-medium text-red-900">
                              {item?.seccion} · {item?.nombre}
                            </span>
                            {r.descripcion && (
                              <p className="mt-0.5 text-red-800">
                                {r.descripcion}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </>
                  );
                })()}
                {servicioVisita.producto_repuesto && (
                  <div className="text-xs text-zinc-600">
                    Producto repuesto:{" "}
                    <span className="font-medium">
                      {servicioVisita.cantidad_repuesta ?? "sí"}
                    </span>
                  </div>
                )}
                <div className="text-xs text-zinc-600">
                  {servicioVisita.firma_no_disponible ? (
                    <>Sin firma: {servicioVisita.firma_motivo}</>
                  ) : (
                    <>Recibió: {servicioVisita.lider_nombre} ✓ firmado</>
                  )}
                </div>
                {servicioVisita.observaciones && (
                  <p className="text-xs text-zinc-600">
                    {servicioVisita.observaciones}
                  </p>
                )}
              </div>
            </div>
          )}

          {llenado?.items && llenado.items.length > 0 && (
            <div className="rounded-lg border border-zinc-200 bg-white">
              <div className="border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-xs uppercase tracking-wide text-zinc-500">
                Llenado
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-zinc-500">
                    <th className="px-3 py-1 font-medium">Tolva</th>
                    <th className="px-3 py-1 text-right font-medium">
                      Planeado
                    </th>
                    <th className="px-3 py-1 text-right font-medium">
                      Cargado
                    </th>
                    <th className="px-3 py-1 text-right font-medium">
                      Gramos
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {llenado.items.map((li: {
                    id: string;
                    tolva_id: string;
                    cartuchos_planeados: number;
                    cartuchos_cargados: number;
                    gramos_cargados: number;
                  }) => {
                    const tol = tolvas.find((t) => t.id === li.tolva_id);
                    return (
                      <tr key={li.id}>
                        <td className="px-3 py-1 font-mono">
                          #{tol?.numero ?? "?"}
                        </td>
                        <td className="px-3 py-1 text-right tabular-nums">
                          {li.cartuchos_planeados}
                        </td>
                        <td className="px-3 py-1 text-right tabular-nums">
                          {li.cartuchos_cargados}
                        </td>
                        <td className="px-3 py-1 text-right tabular-nums">
                          {li.gramos_cargados}g
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {llenado && (llenado.vasos_planeados ?? 0) > 0 && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
              <div className="font-semibold uppercase tracking-wide">Vasos</div>
              <div className="mt-1">
                Planeado: {llenado.vasos_planeados} · Cargado:{" "}
                <span className="font-semibold">
                  {llenado.vasos_cargados ?? 0}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
