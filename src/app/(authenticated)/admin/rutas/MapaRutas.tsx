"use client";

import "leaflet/dist/leaflet.css";

import { useMemo, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Polygon,
  Popup,
  TileLayer,
  Tooltip,
} from "react-leaflet";
import L from "leaflet";

export type MaquinaMapa = {
  id: string;
  serie: string;
  alias: string | null;
  tipo: string;
  lat: number;
  lng: number;
  ubicacion: string | null;
  cliente: string | null;
  ruta_id: string | null;
  ruta_nombre: string | null;
  color: string | null;
};

export type CedisMapa = { nombre: string; lat: number; lng: number } | null;

const CENTRO_CDMX: [number, number] = [19.4, -99.14];
const GRIS = "#a1a1aa";

type P = [number, number]; // [lng, lat] para la geometría; se voltea al pintar

/**
 * Convex hull por cadena monótona de Andrew. O(n log n).
 *
 * Es la "geocerca" de la ruta: el polígono más chico que encierra sus
 * máquinas. No está guardada en la base —`rutas` no tiene geometría— así que
 * se calcula aquí. Sirve para lo que importa en esta pantalla: ver de un
 * vistazo qué territorio cubre cada ruta y dónde se encaraman unas con otras.
 */
function hull(pts: P[]): P[] {
  if (pts.length < 3) return pts;
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cruz = (o: P, a: P, b: P) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const abajo: P[] = [];
  for (const q of p) {
    while (abajo.length >= 2 && cruz(abajo[abajo.length - 2], abajo[abajo.length - 1], q) <= 0)
      abajo.pop();
    abajo.push(q);
  }
  const arriba: P[] = [];
  for (const q of [...p].reverse()) {
    while (arriba.length >= 2 && cruz(arriba[arriba.length - 2], arriba[arriba.length - 1], q) <= 0)
      arriba.pop();
    arriba.push(q);
  }
  abajo.pop();
  arriba.pop();
  return [...abajo, ...arriba];
}

/**
 * Infla el polígono hacia afuera desde su centroide, para que los marcadores
 * queden dentro y no encima del borde. Con menos de 3 puntos no hay polígono
 * que inflar: una ruta de una o dos máquinas se dibuja como círculo.
 */
function inflar(poly: P[], factor = 1.12, minGrados = 0.004): P[] {
  if (poly.length < 3) return poly;
  const cx = poly.reduce((s, q) => s + q[0], 0) / poly.length;
  const cy = poly.reduce((s, q) => s + q[1], 0) / poly.length;
  return poly.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const d = Math.hypot(dx, dy) || 1;
    const extra = Math.max(d * (factor - 1), minGrados);
    return [x + (dx / d) * extra, y + (dy / d) * extra] as P;
  });
}

function iconoCedis(): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div style="background:#18181b;color:#fff;padding:3px 7px;border-radius:4px;
      font:600 11px/1 system-ui,sans-serif;border:2px solid #fff;
      box-shadow:0 1px 3px rgba(0,0,0,.4);white-space:nowrap">CEDIS</div>`,
    iconSize: [52, 20],
    iconAnchor: [26, 10],
  });
}

export default function MapaRutas({
  maquinas,
  cedis,
}: {
  maquinas: MaquinaMapa[];
  cedis: CedisMapa;
}) {
  // Las rutas del mapa salen de las máquinas que sí tienen coordenada: una
  // ruta cuyas máquinas no están geocodificadas no puede dibujarse.
  const rutas = useMemo(() => {
    const map = new Map<string, { id: string; nombre: string; color: string; pts: P[]; n: number }>();
    for (const m of maquinas) {
      if (!m.ruta_id) continue;
      const r = map.get(m.ruta_id) ?? {
        id: m.ruta_id,
        nombre: m.ruta_nombre ?? "Sin nombre",
        color: m.color ?? GRIS,
        pts: [],
        n: 0,
      };
      r.pts.push([m.lng, m.lat]);
      r.n += 1;
      map.set(m.ruta_id, r);
    }
    return Array.from(map.values()).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  }, [maquinas]);

  const [ocultas, setOcultas] = useState<Set<string>>(new Set());
  const [verCercas, setVerCercas] = useState(true);
  const visible = (id: string | null) => !id || !ocultas.has(id);

  function toggle(id: string) {
    setOcultas((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });
  }

  // Una máquina por ubicación encimaría los marcadores: las 10 Smart Energy
  // comparten coordenada exacta con su hermana de sitio. Se agrupa por punto
  // y el popup lista lo que hay ahí.
  const puntos = useMemo(() => {
    const map = new Map<string, { lat: number; lng: number; ms: MaquinaMapa[] }>();
    for (const m of maquinas) {
      const k = `${m.lat.toFixed(6)},${m.lng.toFixed(6)}`;
      const p = map.get(k) ?? { lat: m.lat, lng: m.lng, ms: [] };
      p.ms.push(m);
      map.set(k, p);
    }
    return Array.from(map.values());
  }, [maquinas]);

  const sinRuta = maquinas.filter((m) => !m.ruta_id).length;
  const centro: [number, number] = cedis ? [cedis.lat, cedis.lng] : CENTRO_CDMX;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {rutas.map((r) => {
          const off = ocultas.has(r.id);
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => toggle(r.id)}
              title={off ? "Mostrar en el mapa" : "Ocultar del mapa"}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                off
                  ? "border-zinc-200 bg-white text-zinc-400"
                  : "border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50"
              }`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: off ? "#e4e4e7" : r.color }}
              />
              {r.nombre}
              <span className="tabular-nums text-zinc-400">{r.n}</span>
            </button>
          );
        })}
        {sinRuta > 0 && (
          <span className="flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-500">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: GRIS }} />
            Sin ruta <span className="tabular-nums">{sinRuta}</span>
          </span>
        )}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-zinc-600">
          <input
            type="checkbox"
            checked={verCercas}
            onChange={(e) => setVerCercas(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-zinc-300"
          />
          Geocercas
        </label>
      </div>

      <div className="h-[560px] w-full overflow-hidden rounded-lg border border-zinc-200">
        <MapContainer
          center={centro}
          zoom={11}
          scrollWheelZoom
          style={{ height: "100%", width: "100%" }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          {verCercas &&
            rutas.filter((r) => visible(r.id)).map((r) => {
              const poly = inflar(hull(r.pts));
              if (poly.length < 3) return null;
              return (
                <Polygon
                  key={`cerca-${r.id}`}
                  positions={poly.map(([lng, lat]) => [lat, lng] as [number, number])}
                  pathOptions={{
                    color: r.color,
                    weight: 1.5,
                    opacity: 0.7,
                    fillColor: r.color,
                    fillOpacity: 0.08,
                  }}
                >
                  <Tooltip sticky>
                    <span className="font-medium">{r.nombre}</span> · {r.n} máquinas
                  </Tooltip>
                </Polygon>
              );
            })}

          {puntos.map((p) => {
            const ms = p.ms.filter((m) => visible(m.ruta_id));
            if (ms.length === 0) return null;
            const principal = ms.find((m) => m.tipo !== "servicio") ?? ms[0];
            const color = principal.ruta_id ? principal.color ?? GRIS : GRIS;
            return (
              <CircleMarker
                key={`${p.lat},${p.lng}`}
                center={[p.lat, p.lng]}
                radius={ms.length > 1 ? 8 : 6}
                pathOptions={{
                  color: "#fff",
                  weight: 1.5,
                  fillColor: color,
                  fillOpacity: 0.95,
                }}
              >
                <Tooltip direction="top" offset={[0, -6]}>
                  <span className="font-medium">
                    {principal.alias ?? principal.serie}
                  </span>
                  {ms.length > 1 && ` +${ms.length - 1}`}
                </Tooltip>
                <Popup>
                  <div className="space-y-1 text-sm">
                    <div className="text-xs text-zinc-500">
                      {principal.cliente ? `${principal.cliente} · ` : ""}
                      {principal.ubicacion ?? "—"}
                    </div>
                    {ms.map((m) => (
                      <div key={m.id} className="flex items-baseline gap-1.5">
                        <span
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: m.ruta_id ? m.color ?? GRIS : GRIS }}
                        />
                        <span className="font-mono text-xs">{m.serie}</span>
                        <span className="text-xs">{m.alias ?? ""}</span>
                        {m.tipo === "servicio" && (
                          <span className="text-[10px] uppercase text-zinc-400">energy</span>
                        )}
                      </div>
                    ))}
                    <div className="pt-0.5 text-xs font-medium">
                      {principal.ruta_nombre ?? (
                        <span className="text-amber-700">Sin ruta asignada</span>
                      )}
                    </div>
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}

          {cedis && <Marker position={[cedis.lat, cedis.lng]} icon={iconoCedis()} />}
        </MapContainer>
      </div>

      <p className="text-xs text-zinc-500">
        La geocerca es el polígono que encierra las máquinas de cada ruta, calculado
        al vuelo — no es un área guardada ni editable. Donde dos se encaraman, las
        rutas comparten territorio. Haz clic en una ruta para esconderla.
      </p>
    </div>
  );
}
