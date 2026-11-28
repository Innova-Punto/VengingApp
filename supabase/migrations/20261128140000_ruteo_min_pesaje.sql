-- El agente de ruteo aprende cuánto cuesta un pesaje.
--
-- Hasta hoy el optimizador presupuestaba cada parada en `min_en_sitio` + los
-- minutos fijos, sin saber que el pesaje de tolvas existe. En día de cierre
-- mensual se pesan todas, así que planeaba rutas de ~10 horas creyendo que
-- eran de 8, y el operador terminaba eligiendo entre saltarse paradas o
-- saltarse el pesaje. La segunda es peor: el consumo real solo es auditable
-- entre dos pesajes físicos, así que un pesaje que no se hizo rompe el cierre
-- del mes entero, no solo ese día.
--
-- Los 12 minutos están medidos, no estimados: comparando jornadas con 3 o más
-- pesajes contra jornadas sin ninguno, con el mismo número de máquinas (8.7
-- contra 8.6), la jornada pasa de 375 a 454 minutos. Son 79 minutos repartidos
-- en 6.8 pesajes promedio.
--
-- La medición por visita daba solo +3 min, pero subestima: los check-out se
-- capturan tarde y en bloque, así que el tiempo por máquina está sucio. El
-- dato de jornada no depende de esa captura.

insert into config_global (clave, valor, tipo_dato, descripcion)
select 'ruteo_min_pesaje', '12', 'numero',
       'Minutos que suma el pesaje de tolvas encima de la parada normal. Medido contra jornadas de cierre.'
where not exists (
  select 1 from config_global c
   where c.clave = 'ruteo_min_pesaje' and c.vigente_hasta is null
);
