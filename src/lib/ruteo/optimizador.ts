/**
 * Lo que hace el código y no el modelo.
 *
 * El modelo aporta el juicio —qué máquinas van juntas y por qué—; la aritmética
 * y las garantías las hace esto. Un modelo arma con toda confianza una ruta de
 * once horas y jura que cabe en ocho.
 *
 * Aquí se ordenan las paradas por cercanía, se suma el tiempo real de la
 * jornada y se recorta lo que no quepa, empezando por lo menos prioritario.
 */

export type Punto = { lat: number | null; lng: number | null };

export type ParadaPropuesta = {
  maquina_id: string;
  prioridad: number;
  motivo: string;
  /**
   * Esta parada además lleva limpieza profunda: desarmar batidores, tolvas y
   * compresor. Cuesta `minutosLimpieza` encima de la parada normal y va como
   * máximo una por ruta — el tope lo aplica `agente.ts`, aquí solo se paga.
   */
  limpieza_profunda?: boolean;
  /**
   * Esta parada además lleva pesaje de tolvas. No lo elige el modelo: es un
   * hecho de la máquina que `correr.ts` cuelga desde el estado, igual que la
   * Smart Energy del sitio.
   */
  requiere_pesaje?: boolean;
  /**
   * Planeación la marcó obligatoria. El recorte no la toca: si la jornada no
   * cierra, cae otra parada, y si solo quedan obligatorias se devuelve la ruta
   * larga con el exceso reportado. Entre dejar fuera algo que alguien pidió
   * expresamente y entregar una ruta que se pasa de la hora, lo segundo al
   * menos se ve y se puede negociar.
   */
  obligatoria?: boolean;
};

export type ParadaOrdenada = ParadaPropuesta & {
  orden: number;
  km_desde_anterior: number;
  /**
   * La Smart Energy que se atiende sin moverse de esta parada. La agrega
   * `correr.ts` después de ordenar, y `aceptar_propuesta_ruteo` la convierte en
   * su propio renglón de `asignacion_maquinas` para que le aparezca al
   * operador en campo.
   */
  servicio?: { id: string; alias: string | null };
  limpieza_profunda: boolean;
  requiere_pesaje: boolean;
  obligatoria: boolean;
};

export type RutaValidada = {
  operador_id: string;
  paradas: ParadaOrdenada[];
  km_total: number;
  horas_estimadas: number;
  recortadas: { maquina_id: string; motivo: string }[];
};

const RADIO_TIERRA_KM = 6371;

export function distanciaKm(a: Punto, b: Punto): number {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return 0;
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * RADIO_TIERRA_KM * Math.asin(Math.sqrt(s));
}

/**
 * Vecino más cercano desde el CEDIS. Es una heurística: no da el óptimo, pero
 * es estable y explicable, que para una ruta que una persona va a revisar vale
 * más que dos kilómetros menos.
 */
function vecinoMasCercano<T extends Punto>(origen: Punto, puntos: T[]): T[] {
  const pendientes = [...puntos];
  const ruta: T[] = [];
  let actual = origen;

  while (pendientes.length > 0) {
    let mejor = 0;
    let mejorD = Infinity;
    for (let i = 0; i < pendientes.length; i++) {
      const d = distanciaKm(actual, pendientes[i]);
      if (d < mejorD) {
        mejorD = d;
        mejor = i;
      }
    }
    const elegido = pendientes.splice(mejor, 1)[0];
    ruta.push(elegido);
    actual = elegido;
  }
  return ruta;
}

/**
 * 2-opt: deshace los cruces que deja el vecino más cercano. Se corta a 60
 * pasadas porque con 11 paradas converge muchísimo antes y no tiene caso
 * quemar tiempo de función serverless.
 */
function dosOpt<T extends Punto>(origen: Punto, ruta: T[], cerrar: Punto | null): T[] {
  const largo = (r: T[]): number => {
    let total = 0;
    let prev: Punto = origen;
    for (const p of r) {
      total += distanciaKm(prev, p);
      prev = p;
    }
    if (cerrar) total += distanciaKm(prev, cerrar);
    return total;
  };

  let mejor = [...ruta];
  let mejorLargo = largo(mejor);
  let mejoro = true;
  let pasadas = 0;

  while (mejoro && pasadas < 60) {
    mejoro = false;
    pasadas++;
    for (let i = 0; i < mejor.length - 1; i++) {
      for (let j = i + 1; j < mejor.length; j++) {
        const candidato = [
          ...mejor.slice(0, i),
          ...mejor.slice(i, j + 1).reverse(),
          ...mejor.slice(j + 1),
        ];
        const l = largo(candidato);
        if (l < mejorLargo - 0.01) {
          mejor = candidato;
          mejorLargo = l;
          mejoro = true;
        }
      }
    }
  }
  return mejor;
}

export type ParametrosJornada = {
  horasJornada: number;
  minutosCarga: number;
  minutosPorParada: number;
  velocidadKmh: number;
  maxParadas: number;
  regresaAResguardo: boolean;
  /** Lo que cuesta la limpieza profunda encima de la parada normal. */
  minutosLimpieza: number;
  /** Lo que cuesta pesar las tolvas encima de la parada normal. */
  minutosPesaje: number;
};

/**
 * Ordena, suma el tiempo y recorta lo que no quepa.
 *
 * El recorte va por prioridad descendente: la parada de menor prioridad es la
 * primera en caer. Se devuelve qué se recortó y por qué, porque una parada que
 * desaparece en silencio es justo lo que nadie quiere descubrir al día
 * siguiente.
 */
export function ordenarYValidar(
  cedis: Punto,
  paradas: (ParadaPropuesta & Punto)[],
  params: ParametrosJornada,
): RutaValidada & { operador_id: string } {
  const recortadas: { maquina_id: string; motivo: string }[] = [];

  // Techo de paradas: lo que sobra se recorta antes de calcular nada.
  let trabajo = [...paradas];
  if (trabajo.length > params.maxParadas) {
    // Solo se recortan las que NO son obligatorias. Si las obligatorias ya
    // pasan el techo, el techo cede: fueron una decisión de planeación.
    const sobran = [...trabajo]
      .filter((p) => !p.obligatoria)
      .sort((a, b) => b.prioridad - a.prioridad)
      .slice(0, Math.max(0, trabajo.length - params.maxParadas));
    for (const s of sobran) {
      recortadas.push({
        maquina_id: s.maquina_id,
        motivo: `Pasa del techo de ${params.maxParadas} paradas del día.`,
      });
    }
    const fuera = new Set(sobran.map((s) => s.maquina_id));
    trabajo = trabajo.filter((p) => !fuera.has(p.maquina_id));
  }

  const calcular = (lista: (ParadaPropuesta & Punto)[]) => {
    const ordenadas = dosOpt(
      cedis,
      vecinoMasCercano(cedis, lista),
      params.regresaAResguardo ? cedis : null,
    );
    let km = 0;
    let prev: Punto = cedis;
    const conOrden: ParadaOrdenada[] = ordenadas.map((p, i) => {
      const d = distanciaKm(prev, p);
      km += d;
      prev = p;
      return {
        maquina_id: p.maquina_id,
        prioridad: p.prioridad,
        motivo: p.motivo,
        limpieza_profunda: !!p.limpieza_profunda,
        requiere_pesaje: !!p.requiere_pesaje,
        obligatoria: !!p.obligatoria,
        orden: i + 1,
        km_desde_anterior: Math.round(d * 10) / 10,
      };
    });
    if (params.regresaAResguardo) km += distanciaKm(prev, cedis);

    // La Smart Energy que acompaña a algunas paradas no suma tiempo aquí, por
    // decisión de dirección: su checklist es corto y cabe dentro de lo que ya
    // se presupuesta por parada. Si algún día se alarga, el lugar de tocarlo
    // es éste.
    const minLimpieza =
      conOrden.filter((p) => p.limpieza_profunda).length * params.minutosLimpieza;

    // El pesaje no es opcional ni negociable: si la máquina lo debe, se hace.
    // Lo único que se puede ajustar es cuántas paradas caben ese día — que es
    // justo lo que el agente no estaba haciendo en los días de cierre.
    const minPesaje =
      conOrden.filter((p) => p.requiere_pesaje).length * params.minutosPesaje;

    const horas =
      params.minutosCarga / 60 +
      (km / params.velocidadKmh) +
      (conOrden.length * params.minutosPorParada) / 60 +
      minLimpieza / 60 +
      minPesaje / 60;

    return { conOrden, km, horas };
  };

  let resultado = calcular(trabajo);

  // Si no cabe, lo primero que cae es la limpieza profunda, no una máquina.
  // Visitar la máquina y saltarse el desarmado deja una máquina surtida; cortar
  // la parada deja una máquina sin tocar. Entre las dos, la segunda es peor.
  if (
    resultado.horas > params.horasJornada &&
    trabajo.some((p) => p.limpieza_profunda)
  ) {
    const conLimpieza = trabajo.find((p) => p.limpieza_profunda)!;
    trabajo = trabajo.map((p) =>
      p.limpieza_profunda ? { ...p, limpieza_profunda: false } : p,
    );
    const sinLimpieza = calcular(trabajo);
    recortadas.push({
      maquina_id: conLimpieza.maquina_id,
      motivo: `Se quitó la limpieza profunda (${params.minutosLimpieza} min) para que la ruta cupiera en la jornada. La máquina sí se visita.`,
    });
    resultado = sinLimpieza;
  }

  // Si no cabe en la jornada, cae la de menor prioridad y se recalcula. El
  // orden óptimo cambia al quitar una parada, así que no basta con restar.
  while (resultado.horas > params.horasJornada && trabajo.length > 0) {
    const candidatas = trabajo.filter((p) => !p.obligatoria);
    // Solo quedan obligatorias y aun así no cabe: se entrega la ruta como está
    // y el exceso se reporta. Recortar aquí sería desobedecer en silencio.
    if (candidatas.length === 0) {
      const excede = Math.round(
        (resultado.horas - params.horasJornada) * 60,
      );
      recortadas.push({
        maquina_id: "",
        motivo: `Las paradas obligatorias por sí solas se pasan ${excede} min de la jornada de ${params.horasJornada} h. No se recortó ninguna: hay que quitar una a mano o alargar el día.`,
      });
      break;
    }
    const menos = [...candidatas].sort((a, b) => b.prioridad - a.prioridad)[0];
    // En minutos y no en horas redondeadas: "daba 4.0 h y la jornada es de 4 h"
    // se lee como un absurdo cuando en realidad se pasaba por dos minutos.
    const excedeMin = Math.max(
      1,
      Math.round((resultado.horas - params.horasJornada) * 60),
    );
    recortadas.push({
      maquina_id: menos.maquina_id,
      motivo: `La ruta se pasaba ${excedeMin} min de la jornada de ${params.horasJornada} h (daba ${resultado.horas.toFixed(2)} h).`,
    });
    trabajo = trabajo.filter((p) => p.maquina_id !== menos.maquina_id);
    resultado = calcular(trabajo);
  }

  return {
    operador_id: "",
    paradas: resultado.conOrden,
    km_total: Math.round(resultado.km * 10) / 10,
    horas_estimadas: Math.round(resultado.horas * 100) / 100,
    recortadas,
  };
}
