import test from 'node:test';
import assert from 'node:assert/strict';
import { orderMessage, approvalNotice, priceChangeNotice, itemsAddedNotice, finishNotice, deliveredNotice, shopStatusNotice, shopUpdateNotice, intakeNotice, startNotice, statusNotice, receiptNotice, extensionNotice, appointmentReminderNotice, appointmentNoShowNotice, proposalNotice } from '../src/lib/orderMessages.js';

const settings = { businessName: 'GAMERLAND PC', publicUrl: 'https://gamerland.example', diagnosticFee: 20000, paymentKey: 'DEMO-NO-PAGAR', paymentLink: 'https://checkout.example/pagar', meetingPoint: 'Punto de encuentro de prueba (ubicación ficticia)', facebookReviewUrl: 'https://facebook.example/gamerland' };
const item = { id: 1, code: 'GL-2026-00001-P01', device: 'Consola', brand: 'Sony', model: 'PS4', serviceName: 'Mantenimiento', estimatedDays: 1, laborCost: 80000, serial: 'NO-COMPARTIR-SERIE', intake: { notes: 'La consola enciende; ventilador con ruido.', photos: [] } };
const base = { number: 'GL-2026-00001', trackingToken: 'privado-de-prueba', status: 'RECIBIDO', bookingStatus: 'APROBADA', customer: { firstName: 'Laura', document: 'NO-COMPARTIR-DOCUMENTO' }, appointmentStart: '2026-10-13T14:00:00Z', appointmentEnd: '2026-10-13T16:00:00Z', items: [item], total: 80000, paid: 20000, balance: 60000, diagnosticFee: 20000, diagnosticPaymentTotal: 20000, paymentChannel: 'KEY', paymentSurchargePercent: 5, priceConfirmed: false, internalNotes: 'NO-COMPARTIR-NOTA' };

test('La aprobación explica revisión y horario sin divulgar una cotización pendiente ni datos privados', () => {
  const order = { ...base, paid: 0 };
  const message = orderMessage(order, settings, approvalNotice(order, settings), {includeTracking:true});
  assert.match(message, /\*Cita aprobada\*/);
  assert.match(message, /\*Revisión inicial obligatoria\*/);
  assert.match(message, /20.000/);
  assert.match(message, /DEMO-NO-PAGAR/);
  assert.match(message, /pantallazo/);
  assert.match(message, /30 días/);
  assert.match(message, /Esperamos 10 minutos/);
  assert.match(message, /Confirma tu asistencia o solicita reagendar/);
  assert.match(message, /Punto de encuentro con cita \(sin local\)/);
  assert.match(message, /Valor total pendiente/);
  assert.ok(!message.includes('80.000'));
  for (const secret of ['NO-COMPARTIR-SERIE', 'NO-COMPARTIR-DOCUMENTO', 'NO-COMPARTIR-NOTA']) assert.ok(!message.includes(secret));
  assert.equal(message.split('https://').length - 1, 1, 'Un solo link de seguimiento en el aviso de llave/QR');
});

test('El recargo del link se informa una vez y las notas y muchos equipos no vuelven ilimitado el aviso', () => {
  const order = { ...base, paid: 0, paymentChannel: 'LINK', diagnosticPaymentTotal: 21000, items: Array.from({ length: 20 }, (_, n) => ({ ...item, code: `P${n}`, model: 'Modelo '.repeat(50) })) };
  const message = orderMessage(order, settings, approvalNotice(order, settings, 'Observación '.repeat(1000)), {includeTracking:true});
  assert.match(message, /21.000/);
  assert.match(message, /\+5%/);
  assert.match(message, /más: consulta el seguimiento/);
  assert.ok(message.length < 1800, `Longitud acotada: ${message.length}`);
  assert.ok(message.includes('https://checkout.example/pagar'));
});

test('Aprobar una cita reabierta conserva la revisión abonada y no pide pagarla de nuevo', () => {
  const message = approvalNotice(base, settings);
  assert.match(message, /Revisión ya abonada/);
  assert.match(message, /No debes pagarla de nuevo/);
  assert.match(message, /Abonos conservados/);
  assert.ok(!message.includes('Si no pagas antes'));
  assert.ok(!message.includes('DEMO-NO-PAGAR'));
  const partial = approvalNotice({ ...base, paid: 10000 }, settings);
  assert.match(partial, /Pendiente de abonar:.*10.000/);
  assert.match(partial, /sólo falta este importe/);
});

test('Una reaprobación comunica la cita sin repetir equipos, políticas, QR ni links', () => {
  const message = orderMessage(base, settings, approvalNotice(base, settings, 'Esta es la nueva hora acordada.', {initial:false}));
  assert.match(message, /Cita aprobada/);
  assert.match(message, /Fecha y hora/);
  assert.match(message, /nueva hora acordada/);
  assert.match(message, /revisión abonada se conserva/);
  assert.ok(!message.includes('Sony'));
  assert.ok(!message.includes('30 días'));
  assert.ok(!message.includes('DEMO-NO-PAGAR'));
  assert.ok(!message.includes('https://'));
  assert.ok(!message.includes('80.000'));
  assert.ok(message.length < 750);
  const linkPayment = approvalNotice({...base,paid:0,paymentChannel:'LINK',diagnosticPaymentTotal:21000}, settings, '', {initial:false});
  assert.match(linkPayment, /Revisión pendiente:.*21.000/);
  assert.match(linkPayment, /\+5% incluido/);
  assert.match(linkPayment, /salvo autorización expresa de la tienda/);
  const priceKnown = approvalNotice({...base,priceConfirmed:true}, settings, '', {initial:false});
  assert.match(priceKnown, /Total confirmado actualmente:.*80.000/);
  assert.match(priceKnown, /Saldo por pagar:.*60.000/);
});

test('Un equipo añadido conserva abonos y no publica un total desconocido', () => {
  const after = { ...base, total: 200000, paid: 80000, items: [item, { ...item, id: 2, code: 'GL-2026-00001-P02', device: 'Control', serviceName: 'Reparación' }] };
  const message = itemsAddedNotice({ ...base, priceConfirmed: true }, after, 'El cliente también entregó su control.');
  assert.match(message, /P02/);
  assert.ok(!message.includes('P01'));
  assert.match(message, /mismo número de orden y horario/);
  assert.match(message, /Abonos conservados/);
  assert.ok(message.includes('80.000'));
  assert.ok(!message.includes('200.000'));
  assert.match(message, /revisión inicial/);
});

test('Un ajuste identifica importe anterior, total nuevo, motivo y saldo a favor sin afirmar una devolución', () => {
  const before = { ...base, priceConfirmed: true, paid: 80000 };
  const after = { ...before, status: 'FINALIZADO', total: 50000, balance: 0, credit: 30000, pickupDeadline: '2026-11-12T14:00:00Z' };
  const message = priceChangeNotice(before, after, 'No fue posible completar un servicio.');
  assert.match(message, /Total anterior/);
  assert.match(message, /80.000/);
  assert.match(message, /Total final/);
  assert.match(message, /50.000/);
  assert.match(message, /30.000/);
  assert.match(message, /Motivo: No fue posible/);
  assert.match(message, /Coordina la diferencia/);
  assert.ok(!message.includes('Saldo por pagar: $ -'));
  const final = finishNotice(after);
  assert.match(final, /Fecha límite/);
  assert.match(final, /Cuenta final/);
  assert.match(statusNotice(after), /Saldo a tu favor/);
});

test('Al finalizar con domicilio se pide disponibilidad para devolver los equipos y se conservan saldo y plazo',()=>{
  const order={...base,status:'FINALIZADO',deliveryRequested:true,pickupDeadline:'2026-11-12T14:00:00Z'};
  const message=orderMessage(order,settings,finishNotice(order));
  assert.match(message,/Tu equipo está listo/);
  assert.match(message,/Entrega a domicilio/);
  assert.match(message,/¿Qué día y a qué hora podemos llevarte el equipo a domicilio\?/);
  assert.match(message,/Saldo por pagar:.*60.000/);
  assert.match(message,/Fecha límite:/);
  assert.doesNotMatch(message,/\*Recogida\*|13\/10\/2026|https?:/);
  assert.match(finishNotice({...order,items:[item,{...item,id:2}]}),/llevarte los equipos a domicilio/);
  const pickup=finishNotice({...order,deliveryRequested:false});
  assert.match(pickup,/\*Recogida\*/);
  assert.doesNotMatch(pickup,/Entrega a domicilio|Qué día y a qué hora/);
});

test('El aviso de estado pide coordinar domicilio sólo cuando el trabajo o todas sus garantías activas están listos',()=>{
  const final={...base,status:'FINALIZADO',deliveryRequested:true};
  assert.match(statusNotice(final),/llevarte el equipo a domicilio/);
  assert.doesNotMatch(statusNotice({...final,status:'EN PROCESO'}),/llevarte/);
  assert.doesNotMatch(statusNotice({...final,deliveryRequested:false}),/llevarte/);
  const warranty={reference:'GAR-2',itemCode:item.code,workflowStatus:'FINALIZADO'};
  const delivered={...final,status:'ENTREGADO',warranties:[warranty]};
  assert.match(statusNotice(delivered),/llevarte el equipo a domicilio/);
  assert.doesNotMatch(statusNotice({...delivered,warranties:[warranty,{...warranty,itemCode:'P02',workflowStatus:'EN PROCESO'}]}),/llevarte/);
  assert.doesNotMatch(statusNotice(delivered),/Saldo por pagar|https?:/);
});

test('Las revisiones extensas remiten al seguimiento y la entrega invita a reseñar una sola vez', () => {
  const intake = intakeNotice({ ...item, intake: { notes: 'Anotación '.repeat(500) } });
  assert.ok(intake.length < 500);
  assert.match(intake, /anotaciones completas/);
  const delivered = orderMessage({ ...base, status: 'ENTREGADO', priceConfirmed: true }, settings, deliveredNotice({ ...base, status: 'ENTREGADO', priceConfirmed: true }, settings));
  assert.match(delivered, /Facebook \(opcional\)/);
  assert.equal((delivered.match(/\*¿Cómo te fue\?\*/g) || []).length, 1);
  const shop = { ...base, orderType: 'shop', status: 'ENTREGADO', items: [{ name: 'Control', quantity: 1 }] };
  assert.match(shopStatusNotice(shop, settings), /tipo=shop/);
  const cash = shopStatusNotice({ ...shop, status: 'CONFIRMADO', paymentChannel: 'CASH' }, settings);
  assert.match(cash, /efectivo/);
  assert.ok(!cash.includes('pantallazo'));
  const card = shopStatusNotice({ ...shop, status: 'CONFIRMADO', paymentChannel: 'LINK' }, settings);
  assert.match(card, /5% incluido en el total/);
  assert.ok(card.includes(settings.paymentLink));
});

test('El recordatorio ofrece confirmar o reagendar sin repetir el link compartido inicialmente', () => {
  const message = orderMessage(base, settings, appointmentReminderNotice(base, settings));
  assert.match(message, /Recordatorio de tu cita/);
  assert.match(message, /Fecha y hora:.*9:00/);
  assert.ok(message.includes(`Punto de encuentro: ${settings.meetingPoint}`));
  assert.match(message, /sin local comercial/);
  assert.match(message, /Esperamos 10 minutos/);
  assert.match(message, /Confirma que asistirás o elige otro horario/);
  assert.match(message, /se libera el bloque anterior/);
  assert.match(message, /espera aprobación/);
  assert.equal(message.split('https://').length - 1, 0);
  assert.ok(message.length < 600);
  for (const privateValue of ['80.000', 'NO-COMPARTIR-DOCUMENTO', 'NO-COMPARTIR-NOTA', 'NO-COMPARTIR-SERIE']) assert.ok(!message.includes(privateValue));
});

test('La espera del Punto Demo no se aplica a las citas de domicilio', () => {
  const home = {...base, deliveryRequested:true, deliveryAddress:'Dirección acordada en Villa Ejemplo'};
  const reminder = appointmentReminderNotice(home, settings);
  assert.match(reminder, /Recogida a domicilio: Dirección acordada/);
  assert.ok(!reminder.includes('10 minutos'));
  assert.ok(!reminder.includes('Punto Demo'));
  assert.ok(!approvalNotice(home, settings).includes('10 minutos'));
  assert.ok(!proposalNotice(home).includes('10 minutos'));
  assert.match(proposalNotice(base), /esperamos 10 minutos/);
});

test('La inasistencia invita a reabrir la misma orden y no anuncia una cancelación automática', () => {
  const order = {...base, bookingStatus:'CANCELADA'};
  const message = orderMessage(order, settings, appointmentNoShowNotice());
  assert.match(message, /La tienda registró que no asististe/);
  assert.match(message, /bloque quedó disponible/);
  assert.match(message, /reabrir esta misma orden/);
  assert.match(message, /sin repetir tus datos ni equipos/);
  assert.match(message, /pendiente de aprobación/);
  assert.equal(message.split('https://').length - 1, 0);
  assert.ok(!message.includes('automáticamente'));
  assert.match(statusNotice(order), /Cita cancelada por inasistencia/);
  assert.ok(!statusNotice(order).includes('RECIBIDO'));
});

test('El link privado se comparte sólo de forma explícita y también admite pedidos y reenvíos', () => {
  const ordinary = orderMessage(base, settings, 'Publicamos nuevas fotos.');
  assert.ok(!ordinary.includes('privado-de-prueba'));
  assert.ok(!ordinary.includes('Hola, Laura'));
  assert.ok(ordinary.includes(base.number), 'Cada novedad conserva una referencia clara a la orden');
  for (const order of [base, {...base, orderType:'shop'}]) {
    const first = orderMessage(order, settings, 'Guarda este seguimiento.', {includeTracking:true});
    assert.match(first, /Hola, Laura/);
    assert.equal((first.match(/privado-de-prueba/g) || []).length, 1);
    assert.match(first, order.orderType === 'shop' ? /\?pedido=/ : /\?seguimiento=/);
    assert.equal(first, orderMessage(order, settings, 'Guarda este seguimiento.', {includeTracking:true}), 'No se afirma que abrir un borrador equivalga a enviarlo');
  }
  assert.ok(!orderMessage({...base, trackingToken:''}, settings, 'Solicitud recibida.', {includeTracking:true}).includes('https://'));
});

test('Las novedades del trabajo conservan sólo su acción y no repiten links, saludo, cita ni condiciones iniciales', () => {
  const final = {...base, status:'FINALIZADO', priceConfirmed:true};
  const bodies = [startNotice(base), receiptNotice(base), intakeNotice(item), extensionNotice(base, 60, 'Faltan pruebas del puerto HDMI.'), finishNotice(final), priceChangeNotice({...base, priceConfirmed:true}, {...final, total:90000, balance:70000}, 'Se añadió un repuesto.')];
  for (const body of bodies) {
    const message = orderMessage(base, settings, body);
    assert.ok(!message.includes('https://'), body);
    assert.ok(!message.includes('Hola,'), body);
    assert.ok(!message.includes('DEMO-NO-PAGAR'), body);
    assert.ok(!message.includes('Punto Demo'), body);
    assert.ok(!message.includes('Revisión inicial obligatoria'), body);
    assert.ok(message.length < 600, `Novedad breve: ${message.length}`);
  }
  assert.ok(!startNotice(base).includes('60.000'), 'El inicio normal no repite un saldo sin cambios');
});

test('Autorizar el inicio sin abono conserva la excepción y sólo revela el valor si está confirmado', () => {
  const order = {...base, startWithoutDeposit:true, startWithoutDepositReason:'El cliente pagará al entregar.', paid:0};
  const pending = startNotice(order);
  assert.match(pending, /Inicio autorizado sin abono inicial/);
  assert.match(pending, /no registra un pago/);
  assert.match(pending, /Valor total pendiente/);
  assert.ok(!pending.includes('80.000'));
  const confirmed = startNotice({...order, priceConfirmed:true, balance:80000});
  assert.match(confirmed, /80.000/);
  assert.match(confirmed, /Saldo por pagar/);
});

test('La recogida a domicilio queda confirmada por la tienda sin pedir confirmación de asistencia', () => {
  const order = {...base, deliveryRequested:true, deliveryAddress:'Calle 1 # 2-3, Villa Ejemplo'};
  for (const initial of [true, false]) {
    const approval = approvalNotice(order, settings, '', {initial});
    assert.match(approval, /Recogida confirmada por la tienda/);
    assert.match(approval, /Fecha y hora:.*9:00/);
    assert.match(approval, /Recogida a domicilio: Calle 1 # 2-3/);
    assert.match(approval, /Ten listos tus equipos/);
    assert.match(approval, /pendiente del teléfono/);
    assert.match(approval, /Si necesitas reagendar, usa tu seguimiento/);
    assert.ok(!approval.includes('Confirma la recogida'));
    assert.ok(!approval.includes('asistencia'));
    assert.ok(!approval.includes('asistirás'));
    assert.ok(!approval.includes('Punto Demo'));
  }
  const reminder = orderMessage(order, settings, appointmentReminderNotice(order, settings));
  assert.match(reminder, /Recordatorio de recogida a domicilio/);
  assert.match(reminder, /Fecha y hora:.*9:00/);
  assert.match(reminder, /Tenlos listos y mantente pendiente del teléfono/);
  assert.match(reminder, /dirección y hora acordadas/);
  assert.match(reminder, /Si necesitas reagendar/);
  assert.ok(reminder.length < 500);
  assert.ok(!reminder.includes('https://'));
  assert.ok(!reminder.includes('privado-de-prueba'));
  assert.ok(!reminder.includes('confirm'));
  assert.ok(!reminder.includes('en camino'));
  assert.ok(!reminder.includes('GPS'));
  assert.ok(!reminder.includes('10 minutos'));
  for (const message of [approvalNotice(order, settings), reminder]) {
    assert.match(message, /Recogida a domicilio: Calle 1 # 2-3/);
    assert.ok(!message.includes('asistencia'));
    assert.ok(!message.includes('asistirás'));
    assert.ok(!message.includes('Punto Demo'));
  }
});

test('La propuesta de otra recogida sigue necesitando aceptar el horario, sin solicitar asistencia presencial', () => {
  const order = {...base, deliveryRequested:true, deliveryAddress:'Calle 1 # 2-3, Villa Ejemplo'};
  const proposal = orderMessage(order, settings, proposalNotice(order, 'Necesitamos ajustar la ruta de recogida.'));
  assert.match(proposal, /Te proponemos otro horario de recogida/);
  assert.match(proposal, /Recogida a domicilio: Calle 1 # 2-3/);
  assert.match(proposal, /Acepta o rechaza la propuesta desde tu seguimiento/);
  assert.match(proposal, /ajustar la ruta/);
  assert.ok(!proposal.includes('confirmada'));
  assert.ok(!proposal.includes('asistencia'));
  assert.ok(!proposal.includes('10 minutos'));
  assert.ok(!proposal.includes('https://'));
});

test('Los avisos de recogida incluyen el barrio sin añadir links ni cambiar la política de asistencia', () => {
  const order = {...base, deliveryRequested:true, deliveryAddress:'Calle 1 # 2-3', deliveryNeighborhood:'Centro'};
  const reminder = appointmentReminderNotice(order, settings);
  for (const message of [approvalNotice(order, settings), approvalNotice(order, settings, '', {initial:false}), proposalNotice(order), reminder]) {
    assert.match(message, /Recogida a domicilio: Calle 1 # 2-3, barrio Centro/);
    assert.doesNotMatch(message, /Confirma tu asistencia|Punto Demo|https:\/\//);
  }
  assert.ok(reminder.length < 550);
  assert.doesNotMatch(appointmentReminderNotice({...order, deliveryNeighborhood:''}, settings), /barrio/);
});

test('El aviso de una orden con garantía activa informa el ciclo nuevo y no repite la entrega ni cobros originales',()=>{
  const order={...base,status:'ENTREGADO',warranties:[{reference:'GAR-2',itemCode:item.code,workflowStatus:'EN PROCESO',status:'EN PROCESO'}]};
  const message=orderMessage(order,settings,statusNotice(order));
  assert.match(message,/GAR-2/);assert.match(message,/Trabajo en proceso/);
  assert.doesNotMatch(message,/ENTREGADO|Saldo por pagar|60\.000|80\.000|https?:/);
});

test('La reseña de una entrega tiene su propio link sin añadir otro de seguimiento', () => {
  for (const order of [{...base, status:'ENTREGADO'}, {...base, orderType:'shop', status:'ENTREGADO'}]) {
    const body = order.orderType === 'shop' ? shopStatusNotice(order, settings) : deliveredNotice(order, settings);
    const message = orderMessage(order, settings, body);
    assert.match(message, /\?resena=privado-de-prueba/);
    assert.match(message, /#resena-calificacion/);
    assert.ok(!message.includes('?seguimiento='));
    assert.ok(!message.includes('?pedido='));
    assert.equal((message.match(/privado-de-prueba/g) || []).length, 1);
  }
});

test('Las novedades de pedidos incluyen sólo cambios públicos, sin repetir productos o valores sin cambios', () => {
  const before = {...base, orderType:'shop', quotePending:false, estimatedDays:2, publicNotes:'', internalNotes:'Nota interna anterior', items:[{id:1,name:'Control PS4',leadDays:2,warrantyDays:30}]};
  const internalOnly = shopUpdateNotice(before, {...before, internalNotes:'NO-COMPARTIR-NOTA'});
  assert.equal(internalOnly, '');
  const notes = shopUpdateNotice(before, {...before, publicNotes:'Guía de envío 123456. Empresa: transportadora.'});
  assert.match(notes, /Guía de envío 123456/);
  assert.ok(!notes.includes('80.000'));
  assert.ok(!notes.includes('Control PS4'));
  assert.ok(!notes.includes('NO-COMPARTIR'));
  const updated = shopUpdateNotice(before, {...before, total:90000, balance:70000, paymentChannel:'LINK', estimatedDays:3, items:[{...before.items[0],warrantyDays:90}]});
  assert.match(updated, /Total anterior:.*80.000/);
  assert.match(updated, /Total actualizado:.*90.000/);
  assert.match(updated, /Saldo:.*70.000/);
  assert.match(updated, /\+5% incluido en el total/);
  assert.match(updated, /aprox. 3 día/);
  assert.match(updated, /90 días de garantía/);
  assert.ok(updated.length < 600);
});

test('Los estados intermedios del pedido no repiten cobros y el envío incluye las indicaciones útiles', () => {
  const shop = {...base, orderType:'shop', publicNotes:'Guía 123456, transportadora. Entrega estimada el viernes.'};
  for (const status of ['EN PREPARACION','LISTO','ENVIADO','CANCELADO']) {
    const message = orderMessage(shop, settings, shopStatusNotice({...shop,status}, settings, 'Cancelado a solicitud del cliente.'));
    assert.ok(message.length < 300);
    assert.ok(!message.includes('https://'));
    assert.ok(!message.includes('80.000'));
    assert.ok(!message.includes('DEMO-NO-PAGAR'));
  }
  assert.match(shopStatusNotice({...shop,status:'ENVIADO'}, settings), /Guía 123456/);
  const pending = shopStatusNotice({...shop,quotePending:true,status:'SOLICITADO'}, settings);
  assert.match(pending, /Todavía no debes pagar/);
  assert.ok(!pending.includes('80.000'));
  const becamePending = shopUpdateNotice(shop, {...shop,quotePending:true,total:100000});
  assert.match(becamePending, /No envíes abonos todavía/);
  assert.ok(!becamePending.includes('100.000'));
});
