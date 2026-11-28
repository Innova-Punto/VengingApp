"use server";

import { revalidatePath } from "next/cache";

import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

/**
 * Prende o apaga la bandera de limpieza profunda de una máquina.
 *
 * Es la vía manual, para los días de ruta fija: Mariana decide a qué máquina
 * se le pide la limpieza, igual que con el pesaje. En ruta dinámica el agente
 * propone solo, leyendo la fecha de la última limpieza.
 */
export async function marcarLimpiezaProfunda(input: {
  maquinaId: string;
  pendiente: boolean;
}): Promise<ActionResult> {
  await requireRole("admin", "direccion", "planeador");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = createClient() as any;

  const { data: maquina, error: errLeer } = await supabase
    .from("maquinas")
    .select("id, serie, tipo")
    .eq("id", input.maquinaId)
    .maybeSingle();

  if (errLeer) return { ok: false, message: errLeer.message };
  if (!maquina) return { ok: false, message: "Máquina no encontrada." };
  if (maquina.tipo === "servicio") {
    return {
      ok: false,
      message: "Las máquinas Smart Energy no llevan limpieza profunda.",
    };
  }

  const { error } = await supabase
    .from("maquinas")
    .update({ limpieza_profunda_pendiente: input.pendiente })
    .eq("id", input.maquinaId);

  if (error) return { ok: false, message: error.message };

  revalidatePath("/planeacion/limpieza-profunda");
  return {
    ok: true,
    message: input.pendiente
      ? `${maquina.serie}: limpieza marcada.`
      : `${maquina.serie}: limpieza desmarcada.`,
  };
}

/** Marca de golpe todas las máquinas que ya pasaron de 30 días sin limpieza. */
export async function marcarVencidas(): Promise<ActionResult> {
  await requireRole("admin", "direccion", "planeador");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = createClient() as any;

  const corte = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const { data, error } = await supabase
    .from("maquinas")
    .update({ limpieza_profunda_pendiente: true })
    .eq("activo", true)
    .neq("tipo", "servicio")
    .eq("limpieza_profunda_pendiente", false)
    .or(`ultima_limpieza_profunda_at.is.null,ultima_limpieza_profunda_at.lt.${corte}`)
    .select("id");

  if (error) return { ok: false, message: error.message };

  revalidatePath("/planeacion/limpieza-profunda");
  const n = (data ?? []).length;
  return {
    ok: true,
    message:
      n === 0
        ? "No hay máquinas vencidas sin marcar."
        : `${n} máquina${n === 1 ? "" : "s"} marcada${n === 1 ? "" : "s"}.`,
  };
}
