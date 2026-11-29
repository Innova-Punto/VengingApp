"use server";

import { revalidatePath } from "next/cache";

import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

export async function iniciarJornada(input: {
  asignacionId: string;
  lat: number | null;
  lng: number | null;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.asignacionId) {
    return { ok: false, message: "Falta asignación." };
  }

  const supabase = createClient();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabaseAny = supabase as any;
  const { error } = await supabaseAny.rpc("op_iniciar_jornada", {
    p_asignacion_id: input.asignacionId,
    p_lat: input.lat,
    p_lng: input.lng,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/campo");
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  return { ok: true, message: "Jornada iniciada." };
}

/**
 * Cierra la jornada al regresar al CEDIS.
 *
 * No toca el estado de la asignación a propósito: "ya terminé mi día" y "la
 * ruta quedó incompleta" son cosas distintas, y la segunda genera
 * devoluciones. Mezclarlas haría que este botón produjera efectos que el
 * operador no pidió.
 */
export async function cerrarJornada(input: {
  asignacionId: string;
  lat: number | null;
  lng: number | null;
  motivoLejos: string | null;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.asignacionId) {
    return { ok: false, message: "Falta asignación." };
  }

  const supabase = createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabaseAny = supabase as any;

  const { error } = await supabaseAny.rpc("op_cerrar_jornada", {
    p_asignacion_id: input.asignacionId,
    p_lat: input.lat,
    p_lng: input.lng,
    p_motivo_lejos: input.motivoLejos,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/campo");
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/admin/jornadas", "layout");
  revalidatePath("/admin/supervision");
  return { ok: true, message: "Jornada cerrada." };
}

export async function cerrarJornadaIncompleta(input: {
  asignacionId: string;
  motivo: string;
}): Promise<ActionResult> {
  await requireRole("operador", "admin", "direccion");

  if (!input.asignacionId) {
    return { ok: false, message: "Falta asignación." };
  }
  const motivo = input.motivo.trim();
  if (motivo.length < 3) {
    return { ok: false, message: "Debes indicar un motivo." };
  }

  const supabase = createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabaseAny = supabase as any;
  const { error } = await supabaseAny.rpc("op_cerrar_jornada_incompleta", {
    p_asignacion_id: input.asignacionId,
    p_motivo: motivo,
  });
  if (error) return { ok: false, message: error.message };

  revalidatePath("/campo");
  revalidatePath(`/campo/jornada/${input.asignacionId}`);
  revalidatePath("/admin/jornadas", "layout");
  revalidatePath("/admin/dashboard");
  revalidatePath("/admin/supervision");
  return { ok: true, message: "Jornada cerrada como incompleta." };
}
