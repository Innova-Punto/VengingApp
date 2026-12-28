/**
 * La capacidad con la que se pide una corrida del agente.
 *
 * Vive en su propio archivo a propósito: lo necesitan el formulario (cliente),
 * la acción de servidor y el motor de ruteo. `estado.ts` importa `server-only`,
 * así que no se puede compartir desde ahí sin arrastrar el servidor al browser.
 *
 * Null en la corrida = plantilla del catálogo, que es lo que usa el cron.
 */

export type OperadorConfig = {
  operador_id: string;
  /** Horas hábiles de ESA persona ESE día. No es el global del parámetro. */
  horas: number;
  /** Puede no ser el de su catálogo: hay días en que se intercambian. */
  vehiculo_id: string | null;
};

export type ObligatoriaConfig = {
  maquina_id: string;
  /** Por qué es obligatoria. Va al prompt para que el agente lo explique. */
  motivo: string;
};

/**
 * Qué persigue la corrida de hoy.
 *
 * `urgencia` es como operó el agente hasta ahora: manda el inventario, y una
 * máquina entra porque está por vaciarse. Funciona cuando la capacidad alcanza
 * para cubrir el parque.
 *
 * `ronda` es para cuando no alcanza. Entonces manda el abandono: primero las
 * que más ciclos llevan sin que nadie las pise, para cerrar una vuelta
 * completa del parque lo antes posible. Se eligió porque con la capacidad de
 * hoy —2 personas para 73 máquinas que piden 24 visitas diarias— el modo
 * urgencia se come a sí mismo: las que más venden se vacían más rápido,
 * disparan "tolva crítica" y vuelven a entrar, mientras las de poca rotación
 * nunca disparan un criterio de inventario y solo envejecen. Medido el
 * 28-dic-2026: 6 máquinas con 10+ visitas en 30 días contra 4 con una o dos.
 */
export type ModoCorrida = "urgencia" | "ronda";

export type ConfigCorrida = {
  /** Solo quien esté aquí trabaja hoy. Lo que no aparece, no se asigna. */
  operadores: OperadorConfig[];
  obligatorias: ObligatoriaConfig[];
  modo: ModoCorrida;
};

/** Horas por default cuando no hay configuración: el parámetro global. */
export const HORAS_DEFAULT = 8;

/** Rango aceptable de horas. Fuera de esto es casi seguro un dedazo. */
export const HORAS_MIN = 1;
export const HORAS_MAX = 14;

/**
 * El techo de paradas se reescala con las horas.
 *
 * El número del catálogo está pensado para una jornada completa: si alguien
 * trabaja la mitad del día, dejarle el mismo techo es prometer el doble de lo
 * que cabe. Se redondea hacia abajo y nunca baja de 1, porque una persona que
 * sale a trabajar hace al menos una parada.
 */
export function techoParadas(
  maxCatalogo: number,
  horas: number,
  horasBase = HORAS_DEFAULT,
): number {
  if (!Number.isFinite(horas) || horas <= 0) return maxCatalogo;
  return Math.max(1, Math.floor((maxCatalogo * horas) / horasBase));
}

/** Normaliza lo que llega del formulario antes de confiar en ello. */
export function limpiarConfig(raw: unknown): ConfigCorrida | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Partial<ConfigCorrida>;

  const operadores = (Array.isArray(c.operadores) ? c.operadores : [])
    .filter((o) => o && typeof o.operador_id === "string" && o.operador_id)
    .map((o) => ({
      operador_id: o.operador_id,
      horas: Math.min(
        HORAS_MAX,
        Math.max(HORAS_MIN, Number(o.horas) || HORAS_DEFAULT),
      ),
      vehiculo_id:
        typeof o.vehiculo_id === "string" && o.vehiculo_id ? o.vehiculo_id : null,
    }));

  const obligatorias = (Array.isArray(c.obligatorias) ? c.obligatorias : [])
    .filter((m) => m && typeof m.maquina_id === "string" && m.maquina_id)
    .map((m) => ({
      maquina_id: m.maquina_id,
      motivo: String(m.motivo ?? "").trim().slice(0, 300),
    }));

  if (operadores.length === 0) return null;

  // Una máquina repetida se cuenta una vez: duplicarla en el prompt haría que
  // el modelo crea que son dos paradas distintas.
  const vistas = new Set<string>();
  return {
    modo: c.modo === "ronda" ? "ronda" : "urgencia",
    operadores,
    obligatorias: obligatorias.filter((m) => {
      if (vistas.has(m.maquina_id)) return false;
      vistas.add(m.maquina_id);
      return true;
    }),
  };
}
