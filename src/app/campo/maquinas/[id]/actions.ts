"use server";

import { revalidatePath } from "next/cache";

import { ML_POR_GARRAFON } from "@/lib/agua";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = any;

async function subirFoto(
  supabase: AnyClient,
  bucket: string,
  path: string,
  foto: File,
): Promise<string | null> {
  const buf = Buffer.from(await foto.arrayBuffer());
  const ext = (foto.name.split(".").pop() ?? "jpg").toLowerCase();
  const fullPath = `${path}.${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(fullPath, buf, {
    contentType: foto.type || "image/jpeg",
    upsert: true,
  });
  if (error) {
    throw new Error(`Error subiendo foto: ${error.message}`);
  }
  return `${bucket}/${fullPath}`;
}

// ============================================================================
// Check-in
// ============================================================================

export async function hacerCheckIn(formData: FormData): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  const asignacion_id = String(formData.get("asignacion_id") ?? "");
  const maquina_id = String(formData.get("maquina_id") ?? "");
  if (!asignacion_id || !maquina_id) {
    return { ok: false, message: "Faltan datos del check-in." };
  }

  const latRaw = formData.get("lat");
  const lngRaw = formData.get("lng");
  const precRaw = formData.get("precision_m");
  const notas = String(formData.get("notas") ?? "") || null;
  const foto = formData.get("foto");

  const lat = latRaw ? Number(latRaw) : null;
  const lng = lngRaw ? Number(lngRaw) : null;
  const precision_m = precRaw ? Number(precRaw) : null;
  const metodo = lat !== null && lng !== null ? "gps" : "manual_supervisado";

  const supabase = createClient() as AnyClient;

  let foto_url: string | null = null;
  if (foto instanceof File && foto.size > 0) {
    try {
      foto_url = await subirFoto(
        supabase,
        "evidencias-checkin",
        `${asignacion_id}/${maquina_id}-${Date.now()}`,
        foto,
      );
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  const { error } = await supabase.rpc("op_check_in", {
    p_asignacion_id: asignacion_id,
    p_maquina_id: maquina_id,
    p_metodo: metodo,
    p_lat: lat,
    p_lng: lng,
    p_precision_m: precision_m,
    p_foto_url: foto_url,
    p_notas: notas,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${maquina_id}`);
  revalidatePath(`/campo/jornada/${asignacion_id}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/jornadas", "layout");
  return { ok: true, message: "Check-in registrado." };
}

// ============================================================================
// Registrar llenado (cierra la visita)
// ============================================================================

export async function registrarLlenado(
  formData: FormData,
): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  const check_in_id = String(formData.get("check_in_id") ?? "");
  const asignacion_id = String(formData.get("asignacion_id") ?? "");
  const maquina_id = String(formData.get("maquina_id") ?? "");
  const itemsRaw = String(formData.get("items") ?? "[]");
  const notas = String(formData.get("notas") ?? "") || null;
  const vasosCargadosRaw = formData.get("vasos_cargados");
  const vasos_cargados = vasosCargadosRaw
    ? Math.max(0, Number(vasosCargadosRaw) || 0)
    : 0;
  const vasosPlaneadosRaw = formData.get("vasos_planeados");
  const vasos_planeados = vasosPlaneadosRaw
    ? Math.max(0, Number(vasosPlaneadosRaw) || 0)
    : 0;
  // Las fotos ahora se suben desde el cliente directo a Storage. Aquí solo
  // recibimos las rutas resultantes (formato `bucket/path.ext`).
  const fotoUrlRaw = formData.get("foto_url");
  const fotoSalidaUrlRaw = formData.get("foto_salida_url");
  const foto_url =
    typeof fotoUrlRaw === "string" && fotoUrlRaw.length > 0 ? fotoUrlRaw : null;
  const foto_salida_url =
    typeof fotoSalidaUrlRaw === "string" && fotoSalidaUrlRaw.length > 0
      ? fotoSalidaUrlRaw
      : null;

  const checkoutNayaxOk = formData.get("checkout_nayax_ok");
  const checkoutMaquinaLimpia = formData.get("checkout_maquina_limpia");
  const checkoutProductosOk = formData.get("checkout_productos_ok");

  if (!check_in_id) return { ok: false, message: "Falta check-in." };

  if (
    !["true", "false"].includes(String(checkoutNayaxOk)) ||
    !["true", "false"].includes(String(checkoutMaquinaLimpia)) ||
    !["true", "false"].includes(String(checkoutProductosOk))
  ) {
    return { ok: false, message: "Completa los 3 puntos del checklist de salida." };
  }

  let items: unknown;
  try {
    items = JSON.parse(itemsRaw);
  } catch {
    return { ok: false, message: "Items inválidos." };
  }
  if (!Array.isArray(items)) {
    return { ok: false, message: "Items inválidos." };
  }
  // Lo que se exige es que la visita tenga algo PLANEADO que rendir, no que el
  // operador haya cargado algo. Cargar cero es un desenlace legítimo: la máquina
  // ya estaba surtida y todo lo que llevaba se regresa al almacén como
  // devolución pendiente. El RPC genera esa devolución tanto para cartuchos como
  // para vasos.
  //
  // La validación anterior pedía "al menos un cartucho o vaso cargado", y dejaba
  // a Jorge atorado en las máquinas con surtido de puros vasos: al cargar 0 no
  // había renglón de cartucho que salvara el cierre. En las máquinas con polvo
  // el mismo caso sí pasaba, porque los renglones de cartucho se mandan aunque
  // vayan en cero — la regla nunca fue pareja.
  //
  // Si de plano no hay surtido planeado, la pantalla muestra "Cerrar sin
  // llenado" y esta acción ni se invoca.
  if (items.length === 0 && vasos_planeados === 0) {
    return {
      ok: false,
      message:
        "Esta visita no tiene surtido planeado. Ciérrala con «Cerrar sin llenado».",
    };
  }

  const supabase = createClient() as AnyClient;

  const { error } = await supabase.rpc("op_registrar_llenado", {
    p_check_in_id: check_in_id,
    p_items: items,
    p_evidencia_url: foto_url,
    p_notas: notas,
    p_vasos_cargados: vasos_cargados,
    p_foto_salida_url: foto_salida_url,
    p_checkout_nayax_ok: checkoutNayaxOk === "true",
    p_checkout_maquina_limpia: checkoutMaquinaLimpia === "true",
    p_checkout_productos_ok: checkoutProductosOk === "true",
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${maquina_id}`);
  revalidatePath(`/campo/jornada/${asignacion_id}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/cierres", "layout");
  revalidatePath("/admin/jornadas", "layout");
  revalidatePath("/almacen/devoluciones");
  return { ok: true, message: "Visita completada." };
}

// ============================================================================
// Cerrar visita sin llenado (cuando no hay surtido planeado en la máquina)
// ============================================================================

export async function cerrarVisitaSinLlenado(input: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  notas: string | null;
  /**
   * Ruta de la foto YA subida desde el cliente (formato `bucket/path.ext`).
   * El cliente la sube directo a Storage para evitar que un upload pesado
   * tumbe el Server Action bajo señal débil. Si es null, la visita se
   * cierra sin foto (la foto de salida es opcional).
   */
  fotoSalidaPath: string | null;
  checkoutNayaxOk: boolean | null;
  checkoutMaquinaLimpia: boolean | null;
  checkoutProductosOk: boolean | null;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.checkInId) return { ok: false, message: "Falta check-in." };

  if (
    input.checkoutNayaxOk === null ||
    input.checkoutMaquinaLimpia === null ||
    input.checkoutProductosOk === null
  ) {
    return { ok: false, message: "Completa los 3 puntos del checklist de salida." };
  }

  const supabase = createClient() as AnyClient;

  const { error } = await supabase.rpc("op_cerrar_check_in_sin_llenado", {
    p_check_in_id: input.checkInId,
    p_notas: input.notas,
    p_foto_salida_url: input.fotoSalidaPath,
    p_checkout_nayax_ok: input.checkoutNayaxOk,
    p_checkout_maquina_limpia: input.checkoutMaquinaLimpia,
    p_checkout_productos_ok: input.checkoutProductosOk,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/jornadas", "layout");
  return { ok: true, message: "Visita cerrada." };
}

// ============================================================================
// Agua del tanque
// ============================================================================

/**
 * Registra el agua de la visita: el nivel que el operador encontró al llegar y,
 * si le echó, de dónde salió.
 *
 * Se mide **antes** de cargar a propósito. El nivel de salida es aritmética
 * —lo que había más lo que echó—, pero el de llegada es el único que se puede
 * contrastar contra lo que el sistema esperaba. Ahí aparece la fuga.
 *
 * El teórico se guarda en el momento porque después ya no se puede
 * reconstruir: las ventas siguen corriendo y mueven el estimado.
 *
 * No toca el inventario de polvo ni de vasos, ni el kardex, ni el cierre. El
 * agua lleva sus propios libros y no se valúa.
 */
export async function registrarAgua(input: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  /** Nivel encontrado al llegar, en ml. Obligatorio. */
  mlMedidos: number;
  /** null = no le echó agua en esta visita. */
  carga:
    | { origen: "almacen"; garrafones: number }
    | { origen: "compra_operador"; litros: number }
    | null;
  nota: string | null;
}): Promise<ActionResult> {
  const user = await requireRole("operador", "admin", "direccion");

  if (!input.checkInId) return { ok: false, message: "Falta check-in." };
  if (!Number.isFinite(input.mlMedidos) || input.mlMedidos < 0) {
    return { ok: false, message: "Falta el nivel del tanque." };
  }

  const supabase = createClient() as AnyClient;

  const { data: maquina } = await supabase
    .from("maquinas")
    .select("requiere_agua, agua_capacidad_ml")
    .eq("id", input.maquinaId)
    .maybeSingle();

  if (!maquina?.requiere_agua) {
    return { ok: false, message: "Esta máquina no lleva agua." };
  }

  const capacidad = maquina.agua_capacidad_ml ?? 50_000;
  const mlMedidos = Math.min(Math.trunc(input.mlMedidos), capacidad);

  // Lo que el sistema esperaba encontrar. Null la primera vez: sin medición
  // previa no hay baseline, y un teórico inventado sería peor que ninguno.
  const { data: estado } = await supabase
    .from("v_agua_maquina")
    .select("ml_estimado")
    .eq("maquina_id", input.maquinaId)
    .maybeSingle();

  const { error: errMed } = await supabase.from("agua_maquina_eventos").insert({
    maquina_id: input.maquinaId,
    tipo: "medicion",
    ml_medidos: mlMedidos,
    ml_teoricos: estado?.ml_estimado ?? null,
    check_in_id: input.checkInId,
    operador_id: user.id,
    created_by: user.id,
    nota: input.nota,
  });
  if (errMed) return { ok: false, message: errMed.message };

  if (input.carga) {
    const fila =
      input.carga.origen === "almacen"
        ? {
            origen: "almacen" as const,
            garrafones: Math.max(1, Math.trunc(input.carga.garrafones)),
            ml_cargados:
              Math.max(1, Math.trunc(input.carga.garrafones)) * ML_POR_GARRAFON,
          }
        : {
            origen: "compra_operador" as const,
            garrafones: null,
            // Litros que ENTRARON AL TANQUE, no los que compró: si sobró agua
            // en la moto, no se cuenta. Lo que pagó no se captura aquí — el
            // reembolso vive en tesorería y este módulo es solo operación.
            ml_cargados: Math.max(1, Math.trunc(input.carga.litros * 1000)),
          };

    const { error: errCarga } = await supabase
      .from("agua_maquina_eventos")
      .insert({
        maquina_id: input.maquinaId,
        tipo: "carga",
        ...fila,
        check_in_id: input.checkInId,
        operador_id: user.id,
        created_by: user.id,
      });
    // La medición ya quedó: si falla la carga, se avisa sin perder el nivel.
    if (errCarga) {
      return {
        ok: false,
        message: `Se guardó el nivel, pero no la carga de agua: ${errCarga.message}`,
      };
    }
  }

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/planeacion/salud-maquinas");
  return { ok: true, message: "Agua registrada." };
}

// ============================================================================
// Ejecutar sustitución de producto en tolva (instrucción de planeación)
// ============================================================================

/**
 * El operador NO decide la sustitución: planeación la programó. Aquí solo
 * registra cuánto polvo retiró. La RPC descuenta la tolva, cambia el producto,
 * versiona el planograma y manda el polvo a almacén en tránsito.
 */
export async function ejecutarSustitucion(input: {
  sustitucionId: string;
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  gramosRetirados: number;
  /** Ruta de la foto ya subida desde el cliente (`bucket/path.ext`). */
  fotoPath: string | null;
  notas: string | null;
  /**
   * El operador confirma que ya cambió el letrero de la pantalla Nayax.
   * Solo se exige en sustituciones de campaña de temporada: son las que
   * renombran la bebida, y el letrero es lo único que el cliente ve.
   */
  letreroConfirmado: boolean;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.sustitucionId) return { ok: false, message: "Falta la sustitución." };
  if (!input.checkInId) return { ok: false, message: "Falta check-in." };
  if (
    !Number.isInteger(input.gramosRetirados) ||
    input.gramosRetirados < 0
  ) {
    return { ok: false, message: "Los gramos retirados deben ser un entero ≥ 0." };
  }

  const supabase = createClient() as AnyClient;

  // El letrero se marca ANTES de ejecutar, porque la base no deja cerrar una
  // sustitución de campaña sin él. Si el operador no lo confirmó, se le dice
  // aquí con claridad en vez de dejar que truene con un error de constraint.
  const { data: sust } = await supabase
    .from("sustituciones_tolva")
    .select("campana_id")
    .eq("id", input.sustitucionId)
    .maybeSingle();

  if (sust?.campana_id) {
    if (!input.letreroConfirmado) {
      return {
        ok: false,
        message:
          "Falta confirmar que ya cambiaste el letrero de la pantalla. Es lo único que el cliente ve: si el polvo cambia y el letrero no, compra un sabor y recibe otro.",
      };
    }
    // Por RPC y no con un update directo: la policy de `sustituciones_tolva`
    // no deja escribir al operador, y un update bloqueado por RLS no falla —
    // simplemente no afecta renglones. Eso hacía que la casilla se marcara en
    // la pantalla, no se guardara, y el cierre reventara contra el check.
    const { error: errLetrero } = await supabase.rpc("op_confirmar_letrero", {
      p_sustitucion_id: input.sustitucionId,
    });
    if (errLetrero) return { ok: false, message: errLetrero.message };
  }

  const { error } = await supabase.rpc("op_ejecutar_sustitucion", {
    p_sustitucion_id: input.sustitucionId,
    p_check_in_id: input.checkInId,
    p_gramos_retirados: input.gramosRetirados,
    p_foto_url: input.fotoPath,
    p_notas: input.notas,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/planeacion/sustituciones");
  revalidatePath("/almacen/retornos");
  revalidatePath("/admin/dashboard");
  return { ok: true, message: "Producto sustituido. Ya puedes cargar el nuevo." };
}

// ============================================================================
// Registrar visita de servicio (máquinas tipo 'servicio' — cierra la visita)
// ============================================================================

export async function registrarServicio(input: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  plantillaId: string;
  respuestas: {
    item_id: string;
    estado: "bien" | "mal" | "na";
    descripcion: string | null;
    foto_url: string | null;
  }[];
  inventarioSf: string | null;
  productoRepuesto: boolean;
  cantidadRepuesta: number | null;
  /** Rutas ya subidas desde el cliente (`bucket/path.ext`). */
  fotoGeneralPath: string | null;
  liderNombre: string | null;
  firmaPath: string | null;
  firmaNoDisponible: boolean;
  firmaMotivo: string | null;
  observaciones: string | null;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.checkInId) return { ok: false, message: "Falta check-in." };
  if (!input.plantillaId) return { ok: false, message: "Falta la plantilla del checklist." };
  if (!Array.isArray(input.respuestas) || input.respuestas.length === 0) {
    return { ok: false, message: "El checklist está vacío." };
  }

  const supabase = createClient() as AnyClient;

  const { error } = await supabase.rpc("op_registrar_servicio", {
    p_check_in_id: input.checkInId,
    p_plantilla_id: input.plantillaId,
    p_respuestas: input.respuestas,
    p_inventario_sf: input.inventarioSf,
    p_producto_repuesto: input.productoRepuesto,
    p_cantidad_repuesta: input.cantidadRepuesta,
    p_foto_general_url: input.fotoGeneralPath,
    p_lider_nombre: input.liderNombre,
    p_firma_url: input.firmaPath,
    p_firma_no_disponible: input.firmaNoDisponible,
    p_firma_motivo: input.firmaMotivo,
    p_observaciones: input.observaciones,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/jornadas", "layout");
  return { ok: true, message: "Servicio registrado." };
}

// ============================================================================
// Limpieza profunda
// ============================================================================
//
// Trabajo adicional dentro de una visita normal. No cierra el check-in: la
// visita sigue su curso con el agua, el pesaje y el llenado.

export async function registrarLimpiezaProfunda(input: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  plantillaId: string;
  respuestas: {
    item_id: string;
    estado: string | null;
    descripcion: string | null;
    /** Ruta ya subida desde el cliente (`bucket/path.ext`). */
    foto_url: string | null;
    valor: string | null;
    /**
     * Cuándo se tomó la foto, leído del archivo original antes de comprimir.
     * Null = el navegador no reportó fecha, no que la foto sea vieja.
     */
    foto_tomada_at: string | null;
  }[];
  observaciones: string | null;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.checkInId) return { ok: false, message: "Falta check-in." };
  if (!input.plantillaId) {
    return { ok: false, message: "Falta la plantilla de limpieza." };
  }
  if (!Array.isArray(input.respuestas) || input.respuestas.length === 0) {
    return { ok: false, message: "La limpieza no trae ningún punto." };
  }

  const supabase = createClient() as AnyClient;

  const { error } = await supabase.rpc("op_registrar_limpieza_profunda", {
    p_check_in_id: input.checkInId,
    p_plantilla_id: input.plantillaId,
    p_respuestas: input.respuestas,
    p_observaciones: input.observaciones,
    p_diferida: false,
    p_motivo_diferida: null,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/planeacion/limpieza-profunda");
  return { ok: true, message: "Limpieza profunda registrada." };
}

export async function diferirLimpiezaProfunda(input: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  plantillaId: string;
  motivo: string;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.motivo.trim()) {
    return { ok: false, message: "Escribe por qué no pudiste hacerla." };
  }

  const supabase = createClient() as AnyClient;

  const { error } = await supabase.rpc("op_registrar_limpieza_profunda", {
    p_check_in_id: input.checkInId,
    p_plantilla_id: input.plantillaId,
    p_respuestas: [],
    p_observaciones: null,
    p_diferida: true,
    p_motivo_diferida: input.motivo.trim(),
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/planeacion/limpieza-profunda");
  return { ok: true, message: "Limpieza diferida. La máquina sigue pendiente." };
}

// ============================================================================
// Pesaje de tolvas en máquina (requiere cierre mensual abierto)
// ============================================================================

export async function registrarPesaje(input: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  items: { tolva_id: string; gramos_medidos: number }[];
  notas: string | null;
  /** Conteo físico de vasos en la máquina. null = no se contaron. */
  vasosMedidos: number | null;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.checkInId) return { ok: false, message: "Falta check-in." };
  if (
    (!input.items || input.items.length === 0) &&
    input.vasosMedidos === null
  ) {
    return { ok: false, message: "Captura al menos una tolva o el conteo de vasos." };
  }

  const supabase = createClient() as AnyClient;

  const { error } = await supabase.rpc("op_registrar_pesaje_maquina", {
    p_check_in_id: input.checkInId,
    p_items: input.items,
    p_notas: input.notas,
    p_vasos_medidos: input.vasosMedidos,
  });

  if (error) {
    // 23505 = unique_violation en (cierre_id, maquina_id): ya fue pesada.
    if (
      (error as { code?: string }).code === "23505" ||
      /duplicate key|pesajes_maquina_cierre_id_maquina_id/i.test(error.message)
    ) {
      return {
        ok: false,
        message:
          "Esta máquina ya fue pesada en este cierre. No es necesario volver a pesarla; puedes continuar con el llenado o cerrar la visita.",
      };
    }
    return { ok: false, message: error.message };
  }

  revalidatePath(`/campo/maquinas/${input.maquinaId}`);
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/cierres", "layout");
  return { ok: true, message: "Pesaje registrado." };
}

// ============================================================================
// Reportar incidencia (insert directo, RLS permite al operador)
// ============================================================================

export async function reportarIncidencia(
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireRole("operador", "admin", "direccion");

  const check_in_id = String(formData.get("check_in_id") ?? "");
  const maquina_id = String(formData.get("maquina_id") ?? "");
  const asignacion_id = String(formData.get("asignacion_id") ?? "");
  const tipo = String(formData.get("tipo") ?? "");
  const severidad = String(formData.get("severidad") ?? "media");
  const descripcion = String(formData.get("descripcion") ?? "").trim();
  const foto = formData.get("foto");

  if (!check_in_id || !maquina_id || !tipo || !descripcion) {
    return { ok: false, message: "Datos incompletos." };
  }

  const supabase = createClient() as AnyClient;

  let foto_url: string | null = null;
  if (foto instanceof File && foto.size > 0) {
    try {
      foto_url = await subirFoto(
        supabase,
        "evidencias-incidencias",
        `${asignacion_id}/${maquina_id}-${Date.now()}`,
        foto,
      );
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  const { error } = await supabase.from("incidencias").insert({
    tipo,
    severidad,
    maquina_id,
    operador_id: user.id,
    check_in_id,
    descripcion,
    foto_url,
    folio: "", // generado por trigger trg_incidencia_folio
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath(`/campo/maquinas/${maquina_id}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/incidencias", "layout");
  return { ok: true, message: "Incidencia reportada." };
}
