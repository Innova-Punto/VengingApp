import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  type ConfigCorrida,
  EN_SITIO_SUPERVISOR_COMO_OPERADOR,
  HORAS_DEFAULT,
  type ModoCorrida,
  TECHO_SUPERVISOR_COMO_OPERADOR,
  TECHO_SUPERVISOR_COMO_OPERADOR_SABADO,
  techoParadas,
} from "./config";

/**
 * El estado del parque que se le entrega al agente de ruteo.
 *
 * Todo lo que el modelo sabe sale de aquí: no consulta nada por su cuenta. Si
 * un criterio del prompt no tiene su dato en este objeto, el modelo lo va a
 * ignorar o —peor— lo va a inventar.
 */

export type MaquinaEstado = {
  id: string;
  serie: string;
  alias: string | null;
  tipo: string;
  cliente: string | null;
  ubicacion: string | null;
  lat: number | null;
  lng: number | null;
  criticidad: string | null;
  tolvas_cortas: number;
  dias_para_vaciarse: number | null;
  hueco_cartuchos: number;
  horas_sin_venta: number | null;
  abierta_ahora: boolean;
  dias_sin_visita: number | null;
  /** Cada máquina tiene la suya en el catálogo. Hoy todas están en 3 días. */
  frecuencia_visita_dias: number | null;
  visita_vencida: boolean;
  /**
   * Cuántos ciclos completos lleva sin que nadie la pise.
   *
   * `dias_sin_visita / frecuencia_visita_dias`. 1.0 = justo en su frecuencia;
   * 3.0 = se perdió tres rondas seguidas.
   *
   * Existe porque los días sueltos no comparan: una máquina de frecuencia 7 a
   * los 10 días va bien, y una de frecuencia 3 a los 10 días lleva tres rondas
   * perdidas. Cuando el parque entero está vencido —hoy 61 de 73— el booleano
   * `visita_vencida` deja de discriminar y esto es lo único que ordena.
   */
  rondas_sin_visita: number | null;
  venta_diaria_mxn: number;
  vasos_disponibles: number;
  agua_dias: number | null;
  agua_sin_medicion: boolean;
  /** Días desde la última carga de agua. null = nunca se le ha cargado. */
  dias_sin_agua: number | null;
  /**
   * Días desde que el supervisor pisó esta máquina. null = nunca.
   * El barrido de la camioneta se mide con esto: el objetivo es que Diego
   * revise todo el parque en 5 semanas, y el agua es lo que lo lleva ahí.
   */
  dias_sin_supervision: number | null;
  incidencias_abiertas: number;
  quejas_abiertas: number;
  quejas_tecnicas_30d: number;
  /**
   * Limpieza profunda: desarmar batidores, tolvas y compresor. Es trabajo
   * adicional que cuesta ~45 min encima de la parada normal, así que el agente
   * solo puede colgarle una a cada operador por jornada.
   *
   * `pendiente` la prende planeación a mano. `vencida` es la regla de
   * negocio: ninguna máquina debe pasar de 30 días sin limpieza.
   */
  limpieza_profunda_pendiente: boolean;
  /** Días desde la última limpieza completada. null = nunca se le ha hecho. */
  dias_sin_limpieza_profunda: number | null;
  limpieza_profunda_vencida: boolean;
  /**
   * Si en esta visita hay que pesar las tolvas. No lo decide el agente: sale
   * del cierre mensual abierto, del catálogo o de que la máquina nunca se haya
   * pesado. Cuesta ~12 min medidos, y durante el cierre aplica a TODAS, que es
   * casi dos horas de jornada que antes nadie presupuestaba.
   */
  /**
   * Planeación la marcó como parada obligatoria de hoy: una queja, un
   * compromiso con el cliente, algo que no puede esperar. El agente elige
   * DÓNDE acomodarla en la ruta, pero no si va: va.
   */
  obligatoria: boolean;
  motivo_obligatoria: string | null;
  requiere_pesaje_hoy: boolean;
  /** Por qué lo requiere, para que el agente lo pueda explicar en el motivo. */
  pesaje_motivo: string | null;
  /**
   * La máquina Smart Energy que vive en esta misma ubicación, si la hay.
   *
   * Las 10 Energy del parque comparten sitio con una de vending, una a una.
   * Para el operador **no es otra parada**: ya está ahí parado, abre la otra
   * máquina y le hace su checklist con firma. Por eso no entra a la lista de
   * máquinas del agente —no debe gastar presupuesto de paradas— pero sí viaja
   * pegada a su hermana y suma sus minutos.
   *
   * Cuando la Energy trae visita vencida, eso es razón para subir la prioridad
   * de la parada aunque la de vending no urja: es la única forma de llegar a
   * ella, porque sola nunca va a generar un viaje.
   */
  servicio_en_sitio: {
    id: string;
    alias: string | null;
    dias_sin_visita: number | null;
    frecuencia_visita_dias: number | null;
    visita_vencida: boolean;
  } | null;
};

export type PersonaEstado = {
  id: string;
  nombre: string;
  puesto: string;
  vehiculo: string | null;
  capacidad_cartuchos: number | null;
  capacidad_garrafones: number;
  regresa_a_resguardo: boolean;
  max_paradas: number;
  max_paradas_sabado: number;
  /**
   * Minutos DENTRO de la máquina. No incluye traslado ni el costo fijo de
   * estacionarse: esos se suman aparte, con la geometría real de la ruta.
   */
  minutos_en_sitio: number;
  /**
   * Horas hábiles de esta persona HOY.
   *
   * Antes era un solo número global para todos (`ruteo_horas_jornada`). Dejó
   * de servir en cuanto hubo días con medio equipo: planeación necesita poder
   * decir que alguien sale a las 2 sin cambiarle la jornada a los demás.
   */
  horas_jornada: number;
};

export type EstadoRuteo = {
  /**
   * Qué persigue esta corrida. `ronda` prioriza lo más abandonado para cerrar
   * una vuelta completa del parque; `urgencia` es el modo histórico, donde
   * manda el inventario. Lo elige planeación antes de correr.
   */
  modo: ModoCorrida;
  contexto: {
    fecha: string;
    dia_semana: string;
    es_sabado: boolean;
  };
  cedis: {
    nombre: string;
    lat: number;
    lng: number;
    minutos_carga: number;
  } | null;
  parametros: Record<string, number>;
  personas: PersonaEstado[];
  maquinas: MaquinaEstado[];
};

const DIAS = [
  "domingo",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
];

/**
 * Lanza todas las consultas a la vez, pero las entrega **por nombre**.
 *
 * Antes esto era un `Promise.all` con destructuring posicional, y al agregar
 * dos consultas en medio de la lista se desalinearon en silencio: a la venta
 * diaria le llegaban los check-ins, a la supervisión las cargas de agua y al
 * agua las ventas. Cada campo recibía los datos del vecino y nadie tronaba.
 * Por nombre, ese error no se puede cometer.
 */
async function enParalelo<T extends Record<string, Promise<unknown>>>(
  consultas: T,
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  const claves = Object.keys(consultas);
  const valores = await Promise.all(Object.values(consultas));
  return Object.fromEntries(
    claves.map((k, i) => [k, valores[i]]),
  ) as { [K in keyof T]: Awaited<T[K]> };
}

/** Fecha de hoy en CDMX, que es el día que se está planeando. */
export function hoyCDMX(): Date {
  const s = new Date().toLocaleString("en-US", {
    timeZone: "America/Mexico_City",
  });
  return new Date(s);
}

export async function construirEstado(
  corrida?: ConfigCorrida | null,
): Promise<EstadoRuteo> {
  // Cliente admin: el cron corre sin sesión de usuario.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = createAdminClient() as any;

  const hoy = hoyCDMX();
  const fecha = hoy.toISOString().slice(0, 10);

  // Quién supervisa hoy. Sale del catálogo y no de un nombre escrito a mano:
  // si mañana hay dos supervisores, el barrido los toma a los dos.
  const { data: supervisores } = await supabase
    .from("operadores_ruteo")
    .select("operador_id")
    .eq("puesto", "supervisor")
    .eq("activo", true);
  const idsSupervisores: string[] = (supervisores ?? []).map(
    (s: { operador_id: string }) => s.operador_id,
  );

  const r = await enParalelo({
    sugerencias: supabase.rpc("sugerencia_ruteo_diaria"),
    config: supabase.from("config_global").select("clave, valor, tipo_dato"),
    cedisRows: supabase
      .from("centros_distribucion")
      .select("nombre, lat, lng, minutos_carga")
      .eq("activo", true)
      .limit(1),
    operadores: supabase
      .from("operadores_ruteo")
      .select(
        `operador_id, puesto, max_paradas, max_paradas_sabado, min_en_sitio_estimado,
         operador:profiles(full_name),
         vehiculo:vehiculos(identificador, tipo, capacidad_cartuchos, capacidad_garrafones, regresa_a_resguardo)`,
      )
      .eq("activo", true),
    aguaRows: supabase
      .from("v_agua_maquina")
      .select("maquina_id, dias_para_vaciarse, sin_medicion"),
    quejasRows: supabase
      .from("v_quejas_por_maquina")
      .select("maquina_id, quejas_abiertas, quejas_tecnicas_30d"),
    incidenciasRows: supabase
      .from("incidencias")
      .select("maquina_id")
      .in("estado", ["abierta", "en_revision"]),
    maquinasRows: supabase
      .from("maquinas")
      .select(
        "id, vaso_inventario_actual, limpieza_profunda_pendiente, ultima_limpieza_profunda_at, requiere_pesaje",
      )
      .eq("activo", true),
    // ── Pesaje ───────────────────────────────────────────────────────────
    // Durante el cierre mensual se pesan TODAS las máquinas, y eso alarga la
    // jornada ~12 min por pesaje. Sin estas tres consultas el agente planea
    // los días de cierre como si el pesaje fuera gratis.
    cierreRows: supabase
      .from("cierres_mensuales")
      .select("id")
      .in("estado", ["abierto", "en_proceso"])
      .order("periodo_anio", { ascending: false })
      .order("periodo_mes", { ascending: false })
      .limit(1),
    pesajesRows: supabase.from("pesajes_maquina").select("maquina_id, cierre_id"),
    // Todos los vehículos, no solo el del catálogo de cada quien: hay días en
    // que se intercambian y planeación lo indica en la configuración.
    vehiculosRows: supabase
      .from("vehiculos")
      .select("id, identificador, tipo, capacidad_cartuchos, capacidad_garrafones, regresa_a_resguardo")
      .eq("activo", true),
    // Una máquina sin tolvas con producto no se pesa.
    tolvasRows: supabase
      .from("tolvas")
      .select("maquina_id, producto_id")
      .not("producto_id", "is", null),
    // Última visita del supervisor por máquina: el barrido de 5 semanas se
    // mide contra esto, no contra la visita de cualquiera.
    visitasSupervisor: supabase
      .from("check_ins")
      .select("maquina_id, fecha_entrada")
      .in("operador_id", idsSupervisores)
      .order("fecha_entrada", { ascending: false })
      .limit(2000),
    // Última carga de agua por máquina: es lo que hace cumplible el barrido
    // de 5 semanas sin que nadie tenga que acordarse de a quién le toca.
    cargasAgua: supabase
      .from("agua_maquina_eventos")
      .select("maquina_id, fecha")
      .eq("tipo", "carga")
      .order("fecha", { ascending: false }),
    // Venta diaria promedio de 30 días: es el desempate del prompt.
    ventasRows: supabase.rpc("venta_diaria_por_maquina_30d"),
  });

  // Cada consulta se lee por su nombre, no por su posición en la lista.
  const sugerencias = r.sugerencias.data;
  const errorSugerencias = r.sugerencias.error;
  const config = r.config.data;
  const cedisRows = r.cedisRows.data;
  const operadores = r.operadores.data;
  const aguaRows = r.aguaRows.data;
  const quejasRows = r.quejasRows.data;
  const incidenciasRows = r.incidenciasRows.data;
  const maquinasRows = r.maquinasRows.data;
  const cierreRows = r.cierreRows.data;
  const pesajesRows = r.pesajesRows.data;
  const tolvasRows = r.tolvasRows.data;
  const vehiculosRows = r.vehiculosRows.data;
  const visitasSupervisor = r.visitasSupervisor.data;
  const cargasAgua = r.cargasAgua.data;
  const ventasRows = r.ventasRows.data;

  // Si la consulta del parque falla, se truena aquí y se dice por qué. La
  // versión anterior se tragaba el error y le entregaba al modelo un catálogo
  // vacío: el agente contestaba "no hay máquinas" y parecía que el parque
  // estaba vacío, cuando lo que estaba roto era la consulta.
  if (errorSugerencias) {
    throw new Error(
      `No se pudo leer el estado de las máquinas: ${errorSugerencias.message}`,
    );
  }

  const parametros: Record<string, number> = {};
  for (const c of config ?? []) {
    if (c.tipo_dato === "numero") {
      const n = Number(c.valor);
      if (Number.isFinite(n)) parametros[c.clave] = n;
    }
  }

  const aguaPorMaquina = new Map<string, { dias: number | null; sin: boolean }>();
  for (const a of aguaRows ?? []) {
    aguaPorMaquina.set(a.maquina_id, {
      dias: a.dias_para_vaciarse != null ? Number(a.dias_para_vaciarse) : null,
      sin: !!a.sin_medicion,
    });
  }

  const quejasPorMaquina = new Map<string, { abiertas: number; tecnicas: number }>();
  for (const q of quejasRows ?? []) {
    quejasPorMaquina.set(q.maquina_id, {
      abiertas: Number(q.quejas_abiertas ?? 0),
      tecnicas: Number(q.quejas_tecnicas_30d ?? 0),
    });
  }

  const incidenciasPorMaquina = new Map<string, number>();
  for (const i of incidenciasRows ?? []) {
    if (!i.maquina_id) continue;
    incidenciasPorMaquina.set(
      i.maquina_id,
      (incidenciasPorMaquina.get(i.maquina_id) ?? 0) + 1,
    );
  }

  // ── ¿Qué máquinas traen pesaje hoy? ────────────────────────────────────────
  //
  // La regla se replica de `src/app/campo/maquinas/[id]/page.tsx`, que es la
  // que de verdad decide si al operador le sale el formulario. Si una cambia,
  // la otra tiene que cambiar: el agente presupuestando un pesaje que la app
  // no pide (o al revés) es peor que no presupuestarlo.
  const cierreActivoId: string | null = (cierreRows ?? [])[0]?.id ?? null;

  const tolvasConProducto = new Map<string, number>();
  for (const t of tolvasRows ?? []) {
    tolvasConProducto.set(
      t.maquina_id,
      (tolvasConProducto.get(t.maquina_id) ?? 0) + 1,
    );
  }

  const pesadaAlgunaVez = new Set<string>();
  const pesadaEnCierre = new Set<string>();
  for (const p of pesajesRows ?? []) {
    pesadaAlgunaVez.add(p.maquina_id);
    if (cierreActivoId && p.cierre_id === cierreActivoId) {
      pesadaEnCierre.add(p.maquina_id);
    }
  }

  const vasosPorMaquina = new Map<string, number>();
  const limpiezaPorMaquina = new Map<
    string,
    { pendiente: boolean; dias: number | null }
  >();
  const pesajePorMaquina = new Map<string, { requiere: boolean; motivo: string | null }>();
  for (const m of maquinasRows ?? []) {
    const conTolvas = (tolvasConProducto.get(m.id) ?? 0) > 0;
    const primera = !pesadaAlgunaVez.has(m.id);
    const porCierre = !!cierreActivoId && !pesadaEnCierre.has(m.id);
    const siempre = !!m.requiere_pesaje;

    const requiere = conTolvas && (primera || porCierre || siempre);
    pesajePorMaquina.set(m.id, {
      requiere,
      motivo: !requiere
        ? null
        : primera
          ? "nunca se ha pesado: inventario inicial"
          : porCierre
            ? "cierre mensual abierto y aún no se pesa"
            : "la máquina pide pesaje en cada visita",
    });

    vasosPorMaquina.set(m.id, Number(m.vaso_inventario_actual ?? 0));
    limpiezaPorMaquina.set(m.id, {
      pendiente: !!m.limpieza_profunda_pendiente,
      dias:
        m.ultima_limpieza_profunda_at == null
          ? null
          : Math.round(
              (Date.now() - new Date(m.ultima_limpieza_profunda_at).getTime()) /
                86_400_000,
            ),
    });
  }

  // La consulta viene ordenada por fecha descendente: la primera de cada
  // máquina es la última carga.
  const ultimaSupervision = new Map<string, string>();
  for (const v of visitasSupervisor ?? []) {
    if (!ultimaSupervision.has(v.maquina_id)) {
      ultimaSupervision.set(v.maquina_id, v.fecha_entrada);
    }
  }

  const ultimaCargaAgua = new Map<string, string>();
  for (const c of cargasAgua ?? []) {
    if (!ultimaCargaAgua.has(c.maquina_id)) {
      ultimaCargaAgua.set(c.maquina_id, c.fecha);
    }
  }
  const diasDesde = (iso: string | undefined): number | null =>
    iso == null
      ? null
      : Math.round(((Date.now() - new Date(iso).getTime()) / 86_400_000) * 10) / 10;

  const ventaPorMaquina = new Map<string, number>();
  for (const v of (ventasRows ?? []) as { maquina_id: string; venta_dia: number }[]) {
    ventaPorMaquina.set(v.maquina_id, Number(v.venta_dia ?? 0));
  }

  // Las Energy, indexadas por ubicación, para colgarlas de su hermana.
  //
  // Antes esta línea era un `.filter()` que simplemente las tiraba, y el
  // resultado fue que el 11-nov —primer día del agente— no se asignó **ni una
  // sola** de las 10, cuando con la ruta fija entraban 7 a 10 diarias. Se
  // caían del plan sin que nadie se enterara hasta que los operadores lo
  // notaron en campo. Siguen fuera de la lista de paradas, que es lo correcto,
  // pero ahora viajan pegadas a la máquina con la que comparten sitio.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const servicioPorUbicacion = new Map<string, any>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const m of (sugerencias ?? []) as any[]) {
    if (m.tipo === "servicio" && m.ubicacion_id) {
      servicioPorUbicacion.set(m.ubicacion_id, m);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const maquinas: MaquinaEstado[] = ((sugerencias ?? []) as any[])
    // Las de servicio no son parada propia: cuelgan de su hermana de sitio.
    .filter((m) => m.tipo !== "servicio")
    .map((m) => {
      const srv = m.ubicacion_id
        ? servicioPorUbicacion.get(m.ubicacion_id)
        : null;
      const agua = aguaPorMaquina.get(m.maquina_id);
      const quejas = quejasPorMaquina.get(m.maquina_id);
      const limp = limpiezaPorMaquina.get(m.maquina_id);
      const pes = pesajePorMaquina.get(m.maquina_id);
      return {
        id: m.maquina_id,
        serie: m.serie,
        alias: m.alias,
        tipo: m.tipo,
        cliente: m.cliente ?? null,
        ubicacion: m.ubicacion ?? null,
        lat: m.lat != null ? Number(m.lat) : null,
        lng: m.lng != null ? Number(m.lng) : null,
        criticidad: m.criticidad ?? null,
        tolvas_cortas: Number(m.tolvas_cortas ?? 0),
        dias_para_vaciarse:
          m.dias_min_vaciado != null ? Number(m.dias_min_vaciado) : null,
        hueco_cartuchos: Number(m.hueco_max_cartuchos ?? 0),
        horas_sin_venta:
          m.horas_sin_venta != null ? Number(m.horas_sin_venta) : null,
        abierta_ahora: !!m.abierta_ahora,
        dias_sin_visita:
          m.dias_sin_visita != null ? Number(m.dias_sin_visita) : null,
        frecuencia_visita_dias:
          m.frecuencia_dias != null ? Number(m.frecuencia_dias) : null,
        visita_vencida: !!m.visita_vencida,
        rondas_sin_visita:
          m.dias_sin_visita != null && Number(m.frecuencia_dias) > 0
            ? Math.round(
                (Number(m.dias_sin_visita) / Number(m.frecuencia_dias)) * 10,
              ) / 10
            : null,
        venta_diaria_mxn: Math.round(ventaPorMaquina.get(m.maquina_id) ?? 0),
        vasos_disponibles: vasosPorMaquina.get(m.maquina_id) ?? 0,
        agua_dias: agua?.dias ?? null,
        agua_sin_medicion: agua?.sin ?? true,
        dias_sin_agua: diasDesde(ultimaCargaAgua.get(m.maquina_id)),
        dias_sin_supervision: diasDesde(ultimaSupervision.get(m.maquina_id)),
        incidencias_abiertas: incidenciasPorMaquina.get(m.maquina_id) ?? 0,
        quejas_abiertas: quejas?.abiertas ?? 0,
        quejas_tecnicas_30d: quejas?.tecnicas ?? 0,
        limpieza_profunda_pendiente: limp?.pendiente ?? false,
        dias_sin_limpieza_profunda: limp?.dias ?? null,
        limpieza_profunda_vencida: (limp?.dias ?? Infinity) > 30,
        obligatoria: false,
        motivo_obligatoria: null as string | null,
        requiere_pesaje_hoy: pes?.requiere ?? false,
        pesaje_motivo: pes?.motivo ?? null,
        servicio_en_sitio: srv
          ? {
              id: srv.maquina_id,
              alias: srv.alias ?? null,
              dias_sin_visita:
                srv.dias_sin_visita != null ? Number(srv.dias_sin_visita) : null,
              frecuencia_visita_dias:
                srv.frecuencia_dias != null ? Number(srv.frecuencia_dias) : null,
              visita_vencida: !!srv.visita_vencida,
            }
          : null,
      };
    });

  const esSabado = hoy.getDay() === 6;

  // Las obligatorias que pidió planeación. Se marcan sobre la lista que ya
  // tenemos: si una no está en `sugerencias` (inactiva, de servicio) no se
  // inventa, y eso se reporta en la pantalla, no en silencio.
  const obligatorias = new Map(
    (corrida?.obligatorias ?? []).map((o) => [o.maquina_id, o.motivo]),
  );
  for (const m of maquinas) {
    if (obligatorias.has(m.id)) {
      m.obligatoria = true;
      m.motivo_obligatoria = obligatorias.get(m.id) || null;
    }
  }

  // Horas por default cuando no hay configuración: el parámetro global, a la
  // mitad en sábado. Es lo que usa el cron.
  const horasBase = parametros.ruteo_horas_jornada ?? HORAS_DEFAULT;
  const horasDefault = esSabado ? horasBase / 2 : horasBase;

  // La configuración manda sobre el catálogo: solo trabaja quien está en ella.
  // Sin configuración (cron) va el catálogo completo, como siempre.
  const porOperador = new Map(
    (corrida?.operadores ?? []).map((o) => [o.operador_id, o]),
  );
  const vehiculoPorId = new Map(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((vehiculosRows ?? []) as any[]).map((v) => [v.id, v]),
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const personas: PersonaEstado[] = ((operadores ?? []) as any[])
    .filter((o) => !corrida || porOperador.has(o.operador_id))
    .map((o) => {
    const perfil = Array.isArray(o.operador) ? o.operador[0] : o.operador;
    const cfg = porOperador.get(o.operador_id);
    // El vehículo de la configuración gana sobre el del catálogo: hay días en
    // que se intercambian y eso cambia cuántos cartuchos y garrafones caben.
    const vehCatalogo = Array.isArray(o.vehiculo) ? o.vehiculo[0] : o.vehiculo;
    const veh = cfg?.vehiculo_id
      ? (vehiculoPorId.get(cfg.vehiculo_id) ?? vehCatalogo)
      : vehCatalogo;
    // El papel de HOY, que no siempre es el puesto de catálogo: hay días en
    // que el supervisor sale a surtir como cualquiera. Cuando eso pasa su día
    // se arma con otra lógica —más paradas, menos holgura— y el prompt deja de
    // pedirle el barrido de supervisión, porque hoy no lo va a hacer.
    const puestoCatalogo = o.puesto ?? "operador";
    const papel = cfg?.papel ?? puestoCatalogo;
    const bajaDeSupervisor = puestoCatalogo === "supervisor" && papel === "operador";
    const esSupervisor = papel === "supervisor";
    const horas = cfg?.horas ?? horasDefault;
    const techoCatalogo = bajaDeSupervisor
      ? esSabado
        ? TECHO_SUPERVISOR_COMO_OPERADOR_SABADO
        : TECHO_SUPERVISOR_COMO_OPERADOR
      : Number(esSabado ? (o.max_paradas_sabado ?? 5) : (o.max_paradas ?? 11));
    return {
      id: o.operador_id,
      nombre: perfil?.full_name ?? "—",
      puesto: papel,
      vehiculo: veh?.identificador ?? null,
      // null = sin tope práctico (la camioneta).
      capacidad_cartuchos: veh?.capacidad_cartuchos ?? null,
      // Solo la camioneta reparte agua. Las motos van en 0 y por eso las
      // máquinas con agua baja solo pueden entrar a la ruta de quien sí carga.
      capacidad_garrafones: Number(veh?.capacidad_garrafones ?? 0),
      regresa_a_resguardo: !!veh?.regresa_a_resguardo,
      // El techo se reescala con las horas del día: dejarle el techo de una
      // jornada completa a quien trabaja media es prometer el doble de lo que
      // cabe. Sin configuración queda el del catálogo, intacto.
      max_paradas: cfg
        ? techoParadas(techoCatalogo, horas, horasBase)
        : Number(o.max_paradas ?? 11),
      max_paradas_sabado: cfg
        ? techoParadas(techoCatalogo, horas, horasBase)
        : Number(o.max_paradas_sabado ?? 5),
      horas_jornada: horas,
      // OJO: `ruteo_min_por_parada_*` (40 y 63.8) son el total puerta a puerta,
      // traslado incluido. Aquí NO se usan: como sí tenemos coordenadas, el
      // traslado se calcula con la ruta real. Usarlos sería cobrarlo dos veces.
      //
      // El 24 viene de cuadrar la parada completa, no solo el tiempo adentro.
      // Medido entre oct y nov-2026 (696 visitas, 833 tramos): en sitio 32.7
      // min y hueco entre paradas 18.2, o sea 50.9 por parada. El modelo cobra
      // `en_sitio + 14 fijos + km/21`, y esos 14 están medidos sobre la
      // camioneta —en moto el fijo real es de 4 a 9— así que sobran unos 7.
      // Subir el tiempo en sitio a 24 compensa ese exceso: 24 + 14 + 11 de
      // traslado = 49 contra 50.9 reales, dentro del 4%.
      //
      // Dicho de otro modo: 24 no es lo que tardan adentro de la máquina, es
      // el número que hace que la jornada completa cuadre con los otros dos
      // parámetros como están. Si algún día el fijo se parte por vehículo,
      // éste tiene que volver a ~32.7 el mismo día, o la cuenta se va al alza.
      minutos_en_sitio: bajaDeSupervisor
        ? EN_SITIO_SUPERVISOR_COMO_OPERADOR
        : Number(o.min_en_sitio_estimado ?? (esSupervisor ? 28.6 : 24)),
    };
  });

  const cedis = (cedisRows ?? [])[0];

  return {
    modo: corrida?.modo ?? "urgencia",
    contexto: {
      fecha,
      dia_semana: DIAS[hoy.getDay()],
      es_sabado: esSabado,
    },
    cedis: cedis
      ? {
          nombre: cedis.nombre,
          lat: Number(cedis.lat),
          lng: Number(cedis.lng),
          minutos_carga: Number(cedis.minutos_carga ?? 20),
        }
      : null,
    parametros,
    personas,
    maquinas,
  };
}
