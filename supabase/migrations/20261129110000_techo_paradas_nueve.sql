-- El techo de paradas de los operadores baja de 11 a 9.
--
-- El 11 era un número que nunca se tocaba: las propuestas aceptadas del 18 al
-- 24 de noviembre salieron todas en 8, 9 o 10 paradas, con 7.2 a 7.9 horas
-- estimadas y uno o dos recortes por ruta. Lo que frenaba la ruta era el
-- límite de 8 horas, no el techo, así que el techo no estaba haciendo nada.
--
-- Ponerlo en 9 lo alinea con lo que de verdad se hace. Y como desde hoy el
-- optimizador cobra el regreso al CEDIS —que en una ruta de 9 paradas son 16.5
-- km y 47 minutos que antes no aparecían—, el resultado es que van a salir en
-- 8: una parada menos, que es justo lo que dirección pidió para absorber el
-- regreso.
--
-- Diego se queda en 6. A él sí lo frena el techo (sale en exactamente 6 todos
-- los días, a 6.0-7.1 horas), así que bajárselo sería un recorte real sobre un
-- día que todavía tiene holgura, y su ruta es la de supervisión: menos paradas
-- y más tiempo en cada una, por diseño.
--
-- El sábado no se toca. Ahí manda la media jornada, no el techo, y el agente
-- todavía no ha corrido un sábado: cambiar un número que nunca se ha probado
-- es moverle a ciegas.

update operadores_ruteo
   set max_paradas = 9
 where activo
   and puesto = 'operador'
   and max_paradas > 9;
