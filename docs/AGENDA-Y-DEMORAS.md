# Duración de la cita y ampliaciones por demora

Cada servicio tiene una duración de referencia para solicitar la cita. Al aprobar una orden u ofrecer otro horario, la tienda puede personalizar el tiempo reservado de esa orden en minutos. La modificación no cambia la duración del servicio en el catálogo, los valores del trabajo ni los días aproximados de reparación de cada equipo.

La agenda conserva el inicio y fin de cada reserva. La disponibilidad de otras citas se calcula usando todo el bloque guardado, incluyendo las ampliaciones. Al aceptar una propuesta, el cliente conserva la duración personalizada por el taller.

## Ampliar un trabajo

En una orden con cita aprobada y estado RECIBIDO o EN PROCESO, se puede abrir «Ampliar tiempo», indicar los minutos adicionales (por defecto una hora) y explicar el motivo visible para el cliente. Antes de guardar se muestra el fin actual y el nuevo fin del bloque.

La ampliación se valida contra los horarios de atención, días bloqueados y reservas de otras órdenes. Un conflicto no modifica ninguna orden. Si el trabajo ya comenzó, sólo se permite ampliar una cita del día actual en Colombia y el nuevo fin debe quedar en el futuro. Para una reserva de otro día, se debe coordinar otra disponibilidad.

La operación registra el motivo y los horarios en el historial y prepara un mensaje para abrir en WhatsApp. La tienda revisa el texto y pulsa enviar: el enlace oficial de WhatsApp no permite enviar mensajes automáticamente. El cliente puede consultar el nuevo bloque y el historial en la web.

El fin del bloque es el final del tiempo reservado en agenda; el plazo aproximado de entrega de la reparación se gestiona por equipo y sigue siendo flexible.

## Persistencia

La duración personalizada se obtiene de las fechas de inicio y fin de la orden, ya guardadas en la base de datos. Las órdenes anteriores conservan sus horarios y no se necesita una migración. Al guardar una ampliación, el servidor comprueba el fin que vio la tienda para evitar duplicar una ampliación por reintentos o peticiones simultáneas.

Los formularios de aprobación, propuesta y rechazo también envían el fin original que vio la tienda. Si otro dispositivo ya cambió el horario, el servidor devuelve un conflicto sin editar la cita, los precios ni el historial; la tienda puede cerrar el formulario y actualizar los datos.

## Verificación

La compilación de producción y las 38 pruebas del proyecto pasan, incluidas 8 pruebas de duración y ampliación. Cubren bloques de varios equipos, propuestas aceptadas, conflictos, horarios bloqueados, citas iniciadas hoy, reintentos, formularios desactualizados y privacidad.

En la vista local con datos ficticios se aprobó una cita de 180 minutos y se amplió 60 minutos. La agenda mostró 09:00–13:00, el seguimiento público mostró cuatro horas y el motivo en el historial, y se preparó el enlace oficial de WhatsApp sin enviar mensajes. Los nuevos formularios y el seguimiento se revisaron a 1366 y 390 píxeles de ancho, conservando el tamaño de lectura del taller y de clientes.
