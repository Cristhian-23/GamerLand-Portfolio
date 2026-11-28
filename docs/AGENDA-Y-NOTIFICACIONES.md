# Agenda, eliminación y avisos del taller

En **Agenda y solicitudes** puedes establecer el horario semanal y una excepción para una fecha concreta: abrir más tarde, cerrar antes o indicar que ese día no atiendes. La excepción tiene prioridad sobre el horario semanal. Los días bloqueados desde Configuración siguen cerrados.

Para un compromiso de algunas horas, registra un **bloqueo de intervalo** con fecha, inicio y fin. Puedes editarlo o eliminarlo después. Los clientes ven ese horario como **No disponible**; el motivo escrito queda privado. No se ofrecen citas que crucen el bloqueo, aunque su inicio sea anterior. El servidor vuelve a comprobarlo al solicitar, aprobar, proponer o ampliar una cita. Un bloqueo nuevo no puede cruzar una cita aprobada o propuesta: primero reprograma esa cita.

Si cancelas tu compromiso, busca el bloqueo en la vista **Día** o **Semana** y pulsa **Eliminar bloqueo** en su tarjeta. También puedes hacerlo en el apartado superior de pausas de la fecha seleccionada. La confirmación muestra la fecha y las horas. Al eliminarlo se libera ese intervalo para nuevas solicitudes, siempre dentro del horario del taller y sin cruzar citas aprobadas, propuestas u otros bloqueos. No se eliminan órdenes, pagos ni citas.

Una excepción de fecha que deje una cita confirmada fuera del horario tampoco se guarda. Cambiar el horario semanal o los días cerrados no cancela las citas existentes: revisa la agenda y reprograma las que corresponda.

## Eliminar o inactivar

Categorías, servicios e inventario conservan la opción de inactivar u ocultar para utilizarlos más adelante. También ofrecen **Eliminar**, con confirmación del registro elegido. Clientes permite eliminar registros sin historial.

La eliminación requiere que el registro no esté asociado a órdenes, compras de inventario, ventas, repuestos o pedidos. Un producto con existencias debe conservarse. Si existe alguna relación, se explica en pantalla y no se elimina ningún dato. Para categorías utilizadas, puedes reasignar servicios o productos editables, o inactivar la categoría. Las políticas guardadas de pedidos anteriores se conservan.

No se borran órdenes ni movimientos financieros al eliminar registros de catálogo. Las categorías y servicios iniciales no reaparecen al reiniciar si fueron eliminados.

### Eliminar una orden o pedido

Abre su detalle en **Órdenes de trabajo** o **Pedidos de tienda** y pulsa **Eliminar orden** o **Eliminar pedido**. La confirmación identifica el número y cliente y explica qué se borrará. Está disponible en cualquier estado, incluso entregado.

La eliminación es definitiva: retira los equipos/productos del registro, historial, pagos, evidencias, garantías y calificación asociados. El ingreso y costo de esa orden dejan de formar parte del balance. No realiza una devolución de dinero en Nequi ni en ningún otro medio de pago. El cliente y el catálogo se conservan, se libera su cita o reserva y sus enlaces de seguimiento y PDF dejan de estar disponibles.

Si se descontaron repuestos o mercancía del inventario, puedes marcar **Devolver al inventario** únicamente cuando esas unidades deban volver físicamente al stock. La casilla empieza desmarcada: una eliminación no implica que el cliente haya devuelto los productos. Al marcarla, se suman las unidades descontadas y se recalcula el costo promedio con su costo histórico, sin registrar otra compra ni gasto. Un pedido confirmado pero no despachado sólo libera la reserva; no suma existencias. El sistema también retira los avisos asociados para que no sigan apuntando a registros eliminados.

## Notificaciones

### Recordatorios, asistencia y cambio de cita

Las citas aprobadas que aún esperan recibir equipos generan un aviso privado **15 minutos antes**. Abre el aviso para ir a **Cita y asistencia** en la orden y pulsa **Preparar recordatorio**: WhatsApp abre el mensaje con fecha, hora y seguimiento privado, donde el cliente puede confirmar que llegará a tiempo o elegir otra disponibilidad. Debes pulsar Enviar en WhatsApp. El sistema no envía mensajes por su cuenta.

En el Punto Demo se recomienda llegar con anticipación. La espera máxima es de **10 minutos después de la hora de la cita**. Cuando el cliente llega, registra su llegada en la orden; su confirmación de puntualidad no equivale a recibir los equipos. Al cumplirse los 10 minutos sin llegada registrada, recibirás otro aviso para verificar lo sucedido. **La cancelación por inasistencia la marca la tienda**, nunca se aplica automáticamente. Esta política del Punto Demo no cancela citas a domicilio.

El cliente puede elegir otra fecha desde la misma orden antes de que termine el plazo de espera, siempre que los equipos aún no se hayan recibido o revisado. Al confirmar el cambio, se libera el bloque antiguo y la nueva solicitud queda **PENDIENTE**: requiere tu aprobación y no reserva el nuevo bloque todavía. El servidor valida nuevamente el horario, los bloqueos y otras reservas al confirmar y al aprobar.

Si se canceló por inasistencia, el seguimiento ofrece **Reabrir y reagendar**. Se conserva el número, cliente, equipos, abonos y trazabilidad; sólo cambia la cita, que vuelve a esperar aprobación. No es necesario volver a registrar los datos. Las órdenes con equipos ya recibidos, con revisión inicial o con trabajo iniciado no permiten reagendar su recepción desde el portal del cliente.

Los avisos se comprueban cada 30 segundos mientras el servicio de Railway esté activo, también con el panel cerrado. Se guardan una sola vez por horario y tipo de aviso, sobreviven a reinicios y llegan a los dispositivos que hayan activado las notificaciones. Los recordatorios pendientes de una cita cambiada o con llegada registrada se retiran para evitar enviar avisos del horario anterior. Si el servicio estuvo detenido, al volver se comprueban las citas que siguen dentro de la ventana de recordatorio y las esperas vencidas del día; no se prometen alertas mientras esté detenido.

La campana del panel muestra solicitudes de reparación, pedidos, cambios de estado/horario, pagos registrados, garantías y calificaciones. Desde un aviso puedes abrir su detalle y marcarlo leído; las lecturas se sincronizan entre dispositivos. El panel consulta novedades cada 30 segundos mientras está visible, sin interrumpir formularios.

Para recibir avisos del navegador, activa las notificaciones desde la campana en cada dispositivo y acepta el permiso. Necesitan HTTPS, como el dominio de Railway, y un navegador compatible. En iPhone/iPad, añade la web a la pantalla de inicio y ábrela desde ese icono antes de activarlas. El funcionamiento en segundo plano depende del navegador, de los permisos y de los ajustes del sistema. [Documentación de WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

Se utiliza Web Push, sin API de WhatsApp. Los avisos del sistema muestran el número de orden y la novedad; no muestran documento, teléfono, direcciones, notas privadas ni claves. Abrir un aviso lleva al panel privado, que sigue solicitando sesión.

Las claves y suscripciones se guardan automáticamente en SQLite dentro del volumen persistente: no necesitas añadir variables a Railway. La exportación JSON no incluye claves de envío ni suscripciones. La copia completa de SQLite debe tratarse como privada. Si cambia la contraseña de la tienda, se revocan los dispositivos anteriores. Al cerrar sesión se desactivan los avisos de ese dispositivo; puedes activarlos al volver a entrar.

Si el servicio de push falla temporalmente, el aviso queda pendiente y se reintenta. Un dispositivo con suscripción vencida se retira. La campana conserva las novedades aunque el navegador no permita recibir alertas.
