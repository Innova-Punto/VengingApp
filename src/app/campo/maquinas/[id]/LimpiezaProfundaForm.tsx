"use client";

import { useMemo, useState, useTransition } from "react";

import { compressImage } from "@/lib/image-compress";
import { subirFotoCliente } from "@/lib/storage-upload";

import { diferirLimpiezaProfunda, registrarLimpiezaProfunda } from "./actions";

export type LimpiezaItemUI = {
  id: string;
  seccion: string;
  orden: number;
  nombre: string;
  tipo: string;
  obligatorio: boolean;
  critico: boolean;
};

type Estado = "bien" | "mal" | "na";

type Respuesta = {
  estado: Estado | null;
  descripcion: string;
  foto: File | null;
  /**
   * Cuándo se tomó la foto, leído del archivo ORIGINAL.
   *
   * Tiene que capturarse antes de comprimir: `compressImage` re-codifica en un
   * canvas —lo que borra el EXIF— y escribe `lastModified: Date.now()` en el
   * archivo resultante. Después de comprimir ya no hay forma de saberlo.
   */
  fotoTomadaAt: number | null;
  valor: string;
};

type Etapa = "idle" | "subiendo" | "guardando" | "error";

const VACIA: Respuesta = {
  estado: null,
  descripcion: "",
  foto: null,
  fotoTomadaAt: null,
  valor: "",
};

/**
 * Qué tan vieja puede ser una foto para seguir contando como evidencia.
 *
 * Se compara contra el reloj del mismo teléfono que tomó la foto, así que no
 * hay problema de desfase con el servidor. Dos horas es holgado a propósito:
 * una visita con limpieza dura ~85 minutos, y el abuso que esto ataca no es
 * la foto de hace una hora sino la de la semana pasada.
 *
 * Nada de esto vuelve imposible hacer trampa: desde el servidor no se puede
 * distinguir una foto de cámara de una del carrete. Mata el reuso, no más.
 */
const MAX_ANTIGUEDAD_MIN = 120;

export default function LimpiezaProfundaForm({
  checkInId,
  asignacionId,
  maquinaId,
  plantillaId,
  items,
  diasDesdeUltima,
}: {
  checkInId: string;
  asignacionId: string;
  maquinaId: string;
  plantillaId: string;
  items: LimpiezaItemUI[];
  diasDesdeUltima: number | null;
}) {
  const ordenados = useMemo(
    () => items.slice().sort((a, b) => a.orden - b.orden),
    [items],
  );

  const secciones = useMemo(() => {
    const map = new Map<string, LimpiezaItemUI[]>();
    for (const it of ordenados) {
      const arr = map.get(it.seccion) ?? [];
      arr.push(it);
      map.set(it.seccion, arr);
    }
    return Array.from(map.entries());
  }, [ordenados]);

  const [respuestas, setRespuestas] = useState<Record<string, Respuesta>>({});
  const [observaciones, setObservaciones] = useState("");
  const [abrirDiferir, setAbrirDiferir] = useState(false);
  const [motivoDiferir, setMotivoDiferir] = useState("");
  const [etapa, setEtapa] = useState<Etapa>("idle");
  const [progreso, setProgreso] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function setResp(itemId: string, patch: Partial<Respuesta>) {
    setRespuestas((prev) => ({
      ...prev,
      [itemId]: { ...(prev[itemId] ?? VACIA), ...patch },
    }));
  }

  /**
   * Acepta la foto solo si es de hace un rato. Lee la fecha del archivo tal
   * como llega del selector, ANTES de comprimir, porque la compresión la
   * sobrescribe.
   *
   * Si el navegador no reporta fecha (`lastModified` ausente o en 0) se acepta
   * y se registra como desconocida: bloquear por falta de metadato dejaría sin
   * trabajar al operador honesto con un teléfono raro.
   */
  async function tomarFoto(it: LimpiezaItemUI, f: File | null) {
    if (!f) {
      setResp(it.id, { foto: null, fotoTomadaAt: null });
      return;
    }

    const tomadaAt = f.lastModified > 0 ? f.lastModified : null;

    if (tomadaAt !== null) {
      const antiguedadMin = (Date.now() - tomadaAt) / 60_000;
      if (antiguedadMin > MAX_ANTIGUEDAD_MIN) {
        const horas = Math.round(antiguedadMin / 60);
        setError(
          `Esa foto es de hace ${horas > 48 ? `${Math.round(horas / 24)} días` : `${horas} horas`}. ` +
            "La evidencia de limpieza tiene que tomarse en el momento: vuelve a tomarla con la cámara.",
        );
        setEtapa("error");
        setResp(it.id, { foto: null, fotoTomadaAt: null });
        return;
      }
    }

    setError(null);
    if (etapa === "error") setEtapa("idle");

    try {
      setResp(it.id, { foto: await compressImage(f), fotoTomadaAt: tomadaAt });
    } catch {
      setResp(it.id, { foto: f, fotoTomadaAt: tomadaAt });
    }
  }

  /**
   * Un punto numérico cuelga del punto bien/mal que lo precede: el conteo de
   * soportes dañados solo tiene sentido si los soportes salieron mal.
   */
  function dependeDe(it: LimpiezaItemUI): LimpiezaItemUI | null {
    if (it.tipo !== "numero") return null;
    const i = ordenados.findIndex((o) => o.id === it.id);
    for (let j = i - 1; j >= 0; j -= 1) {
      if (ordenados[j].tipo === "bien_mal") return ordenados[j];
    }
    return null;
  }

  function visible(it: LimpiezaItemUI): boolean {
    const padre = dependeDe(it);
    if (!padre) return true;
    return respuestas[padre.id]?.estado === "mal";
  }

  const fotos = ordenados.filter((it) => it.tipo === "foto");
  const fotosListas = fotos.filter((it) => respuestas[it.id]?.foto).length;
  const condicion = ordenados.filter((it) => it.tipo === "bien_mal");
  const condicionListos = condicion.filter(
    (it) => respuestas[it.id]?.estado,
  ).length;

  function validar(): string | null {
    for (const it of ordenados) {
      if (!visible(it)) continue;
      const r = respuestas[it.id];
      if (it.tipo === "foto") {
        if (it.obligatorio && !r?.foto) return `Falta la foto: ${it.nombre}`;
        continue;
      }
      if (it.tipo === "numero") {
        if (!r?.valor.trim()) return `Falta el dato: ${it.nombre}`;
        continue;
      }
      if (it.obligatorio && !r?.estado) return `Falta responder: ${it.nombre}`;
      if (r?.estado === "mal" && !r.descripcion.trim()) {
        return `Describe qué está mal en: ${it.nombre}`;
      }
    }
    return null;
  }

  async function enviar() {
    setError(null);
    const err = validar();
    if (err) {
      setError(err);
      setEtapa("error");
      return;
    }

    setEtapa("subiendo");
    try {
      const base = `${asignacionId}/${maquinaId}-${Date.now()}`;
      const payload: {
        item_id: string;
        estado: string | null;
        descripcion: string | null;
        foto_url: string | null;
        valor: string | null;
        foto_tomada_at: string | null;
      }[] = [];

      let n = 0;
      for (const it of ordenados) {
        if (!visible(it)) continue;
        const r = respuestas[it.id];
        if (!r) continue;

        let fotoUrl: string | null = null;
        if (r.foto && r.foto.size > 0) {
          n += 1;
          setProgreso(`Subiendo foto ${n} de ${fotos.length}…`);
          const up = await subirFotoCliente({
            bucket: "evidencias-limpieza",
            path: `${base}-p${it.orden}`,
            file: r.foto,
          });
          fotoUrl = up.path;
        }

        if (it.tipo === "foto" && !fotoUrl) continue;
        if (it.tipo !== "foto" && !r.estado && !r.valor.trim()) continue;

        payload.push({
          item_id: it.id,
          estado: it.tipo === "foto" ? "hecho" : r.estado,
          descripcion: r.descripcion.trim() || null,
          foto_url: fotoUrl,
          valor: r.valor.trim() || null,
          foto_tomada_at:
            r.fotoTomadaAt === null
              ? null
              : new Date(r.fotoTomadaAt).toISOString(),
        });
      }

      setEtapa("guardando");
      setProgreso("");
      startTransition(async () => {
        const res = await registrarLimpiezaProfunda({
          checkInId,
          asignacionId,
          maquinaId,
          plantillaId,
          respuestas: payload,
          observaciones: observaciones.trim() || null,
        });
        if (!res.ok) {
          setError(res.message);
          setEtapa("error");
        }
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setEtapa("error");
    }
  }

  function diferir() {
    if (!motivoDiferir.trim()) {
      setError("Escribe por qué no pudiste hacer la limpieza.");
      setEtapa("error");
      return;
    }
    setError(null);
    setEtapa("guardando");
    startTransition(async () => {
      const res = await diferirLimpiezaProfunda({
        checkInId,
        asignacionId,
        maquinaId,
        plantillaId,
        motivo: motivoDiferir.trim(),
      });
      if (!res.ok) {
        setError(res.message);
        setEtapa("error");
      }
    });
  }

  const enviando = etapa === "subiendo" || etapa === "guardando";

  return (
    <div className="space-y-4 rounded-lg border-2 border-amber-300 bg-amber-50/40 p-4">
      <div>
        <h3 className="text-sm font-semibold text-zinc-900">
          🧽 Limpieza profunda
        </h3>
        <p className="mt-0.5 text-xs text-zinc-600">
          Fotos {fotosListas}/{fotos.length} · Revisión {condicionListos}/
          {condicion.length}
          {diasDesdeUltima === null
            ? " · nunca se le ha hecho"
            : ` · última hace ${diasDesdeUltima} días`}
        </p>
      </div>

      {secciones.map(([seccion, its]) => (
        <div key={seccion} className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
            {seccion}
          </div>

          {its.map((it) => {
            if (!visible(it)) return null;
            const r = respuestas[it.id];

            if (it.tipo === "foto") {
              return (
                <div
                  key={it.id}
                  className="rounded-md border border-zinc-200 bg-white p-2"
                >
                  <div className="text-sm text-zinc-800">{it.nombre}</div>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => tomarFoto(it, e.target.files?.[0] ?? null)}
                    className="mt-1.5 block w-full text-xs text-zinc-700"
                  />
                  {r?.foto ? (
                    <p className="mt-1 text-[11px] font-medium text-green-700">
                      ✓ Foto lista
                      {r.fotoTomadaAt === null && (
                        <span className="font-normal text-zinc-500">
                          {" "}
                          · sin fecha del archivo
                        </span>
                      )}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-amber-700">
                      Tómala en el momento. Sin foto no cuenta como hecha.
                    </p>
                  )}
                </div>
              );
            }

            if (it.tipo === "numero") {
              return (
                <div
                  key={it.id}
                  className="rounded-md border border-red-200 bg-white p-2"
                >
                  <label className="text-sm text-zinc-800">{it.nombre}</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={r?.valor ?? ""}
                    onChange={(e) => setResp(it.id, { valor: e.target.value })}
                    className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm focus:border-zinc-900 focus:outline-none"
                  />
                </div>
              );
            }

            return (
              <div
                key={it.id}
                className="rounded-md border border-zinc-200 bg-white p-2"
              >
                <div className="text-sm text-zinc-800">
                  {it.nombre}
                  {it.critico && (
                    <span className="ml-1 text-[11px] text-red-600">
                      · abre incidencia si falla
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex gap-1.5">
                  {(
                    [
                      ["bien", "Bien", "border-green-700 bg-green-100 text-green-900"],
                      ["mal", "Mal", "border-red-700 bg-red-100 text-red-900"],
                      ["na", "N/A", "border-zinc-500 bg-zinc-100 text-zinc-700"],
                    ] as const
                  ).map(([val, label, activo]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setResp(it.id, { estado: val })}
                      className={`flex-1 rounded-md border px-2 py-1.5 text-xs font-medium ${
                        r?.estado === val
                          ? activo
                          : "border-zinc-300 bg-white text-zinc-600"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {r?.estado === "mal" && (
                  <textarea
                    value={r.descripcion}
                    onChange={(e) =>
                      setResp(it.id, { descripcion: e.target.value })
                    }
                    rows={2}
                    placeholder="¿Qué está mal? (obligatorio)"
                    className="mt-2 w-full rounded-md border border-red-300 px-2 py-1 text-sm focus:border-red-500 focus:outline-none"
                  />
                )}
              </div>
            );
          })}
        </div>
      ))}

      <textarea
        value={observaciones}
        onChange={(e) => setObservaciones(e.target.value)}
        rows={2}
        placeholder="Observaciones (opcional)"
        className="w-full rounded-md border border-zinc-300 px-2 py-1 text-sm shadow-sm focus:border-zinc-900 focus:outline-none"
      />

      <button
        type="button"
        onClick={enviar}
        disabled={enviando}
        className="w-full rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white shadow-sm active:bg-zinc-800 disabled:opacity-60"
      >
        {etapa === "subiendo"
          ? progreso || "Subiendo fotos…"
          : etapa === "guardando"
            ? "Guardando limpieza…"
            : "Registrar limpieza profunda"}
      </button>

      {!abrirDiferir ? (
        <button
          type="button"
          onClick={() => setAbrirDiferir(true)}
          disabled={enviando}
          className="w-full text-xs text-zinc-600 underline active:text-zinc-900 disabled:opacity-60"
        >
          No pude hacerla hoy
        </button>
      ) : (
        <div className="space-y-2 rounded-md border border-amber-300 bg-white p-3">
          <div className="text-xs font-medium text-zinc-800">
            ¿Por qué no pudiste hacer la limpieza?
          </div>
          <textarea
            value={motivoDiferir}
            onChange={(e) => setMotivoDiferir(e.target.value)}
            rows={2}
            placeholder="Ej. no traía las herramientas, el gimnasio no dejó desarmar"
            className="w-full rounded-md border border-amber-300 px-2 py-1 text-sm focus:border-amber-500 focus:outline-none"
          />
          <p className="text-[11px] text-zinc-500">
            La máquina sigue pendiente de limpieza.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setAbrirDiferir(false)}
              className="flex-1 rounded-md border border-zinc-300 px-3 py-1.5 text-xs text-zinc-700"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={diferir}
              disabled={enviando}
              className="flex-1 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
            >
              Diferir limpieza
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
