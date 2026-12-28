-- La corrida del agente guarda con qué capacidad se armó.
--
-- Hasta hoy el agente leía la plantilla del catálogo y punto: quién está
-- activo en `operadores_ruteo`, y una sola jornada global en
-- `ruteo_horas_jornada` para todos. Eso sirve mientras el equipo no cambia,
-- pero la realidad es otra: hay días en que falta alguien, días en que el
-- supervisor sale a media tarde, y días en que hay que pasar por una máquina
-- sí o sí por una queja.
--
-- Ahora planeación decide eso antes de correr, y la configuración que usó
-- queda escrita aquí. Importa guardarla: sin ella, una propuesta de 14 paradas
-- es indistinguible de un mal día del agente, cuando lo que pasó es que ese
-- día había dos personas en vez de cuatro.
--
-- Null = corrida del cron, con la plantilla del catálogo.

alter table propuestas_ruteo
  add column if not exists config_corrida jsonb;

comment on column propuestas_ruteo.config_corrida is
  'Capacidad con la que se pidió la corrida: operadores incluidos con sus horas y vehículo, y paradas obligatorias. Null = corrida automática con el catálogo.';
