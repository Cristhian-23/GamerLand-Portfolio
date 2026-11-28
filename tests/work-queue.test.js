import test from 'node:test';
import assert from 'node:assert/strict';
import {getIntakeProgress, getWorkStage, getWorkPriority, filterWorkOrders, sortWorkOrders} from '../src/lib/workQueue.js';

const pending = {intake: {status: 'PENDIENTE', notes: '', photos: []}};
const shared = {intake: {status: 'COMPARTIDA', notes: 'Equipo probado y documentado.', photos: [{id: 1}]}};
const work = (id, overrides = {}) => ({id, bookingStatus: 'APROBADA', status: 'RECIBIDO', items: [pending], appointment: {arrivedAt:'2026-10-23T14:00:00Z'},
  appointmentStart: '2026-10-23T14:00:00Z', createdAt: '2026-10-22T14:00:00Z', ...overrides});
const ids = orders => orders.map(order => order.id);

test('La revisión sólo está completa cuando todos los equipos tienen notas y foto compartidas', () => {
  assert.deepEqual(getIntakeProgress(work(1, {items: [shared, shared]})),
    {status: 'COMPLETA', complete: 2, pending: 0, inProgress: 0, total: 2});
  assert.deepEqual(getIntakeProgress(work(1, {items: [shared, pending]})),
    {status: 'EN_CURSO', complete: 1, pending: 1, inProgress: 0, total: 2});
  assert.equal(getIntakeProgress(work(1, {items: [shared, shared, pending]})).status, 'EN_CURSO',
    'Añadir un equipo pendiente vuelve incompleta la revisión de toda la orden');
});

test('Los borradores con notas o fotos aparecen en curso y no como revisión completa', () => {
  for (const intake of [
    {status: 'PENDIENTE', notes: 'Todavía sin publicar', photos: []},
    {status: 'PENDIENTE', notes: '', photos: [{id: 1}]},
    {status: 'PENDIENTE', notes: 'Lista para compartir', photos: [{id: 1}]},
    {status: 'COMPARTIDA', notes: '  ', photos: [{id: 1}]},
    {status: 'COMPARTIDA', notes: 'Falta evidencia', photos: []},
  ]) {
    assert.deepEqual(getIntakeProgress({items: [{intake}]}),
      {status: 'EN_CURSO', complete: 0, pending: 0, inProgress: 1, total: 1});
  }
});

test('Una orden sin equipos o sin datos de revisión nunca figura como completa', () => {
  for (const order of [{}, {items: []}, {items: [{}, {intake: {notes: '   '}}]}]) {
    const result = getIntakeProgress(order);
    assert.equal(result.status, 'PENDIENTE');
    assert.equal(result.complete, 0);
    assert.equal(result.pending, result.total);
  }
});

test('La prioridad operativa pone equipos recibidos, revisados y activos antes de solicitudes y cierres', () => {
  const queue = [
    work(9, {bookingStatus: 'CANCELADA', appointment: {cancellationReason: 'NO_ASISTIO'}}),
    work(5, {status: 'FINALIZADO'}), work(8, {bookingStatus: 'RECHAZADA'}),
    work(3, {items: [shared]}), work(6, {status: 'ENTREGADO'}),
    work(4, {status: 'EN PROCESO'}), work(2), work(1, {bookingStatus: 'PENDIENTE'}),
  ];
  assert.deepEqual(ids(sortWorkOrders(queue)), [2, 3, 4, 5, 1, 6, 8, 9]);
  assert.equal(getWorkPriority(work(10, {bookingStatus: 'PROPUESTA'})), 5);
  assert.equal(getWorkPriority(work(11, {items: [{intake: {notes: 'Borrador'}}]})), 0);
});

test('Una cita aprobada aún no recogida no desplaza equipos en el taller y las revisiones legadas conservan prioridad', () => {
  const awaiting = work(1,{appointment:{arrivedAt:null},deliveryRequested:true});
  const received = work(2,{deliveryRequested:true});
  const reviewed = work(3,{appointment:{arrivedAt:null},items:[shared,shared]});
  const partial = work(4,{appointment:{arrivedAt:null},items:[shared,pending]});
  const draft = work(5,{appointment:{arrivedAt:null},items:[{intake:{notes:'Encendido probado'}}]});
  const requests = work(6,{bookingStatus:'PENDIENTE'});
  const progress = work(7,{status:'EN PROCESO'}), ready=work(8,{status:'FINALIZADO'});
  assert.deepEqual(ids(sortWorkOrders([requests,awaiting,reviewed,ready,progress,received,partial,draft])),[2,4,5,3,7,8,1,6]);
  assert.deepEqual(getWorkStage(awaiting),{key:'AWAITING_RECEIPT',label:'Por recoger',priority:4});
  assert.equal(getWorkStage({...awaiting,deliveryRequested:false}).label,'Por recibir');
  assert.equal(getWorkStage(received).label,'Recogido · revisión pendiente');
  assert.equal(getWorkStage(reviewed).key,'RECEIVED_REVIEWED');
  assert.equal(getWorkStage(partial).key,'RECEIVED_PENDING');
  assert.equal(reviewed.appointment.arrivedAt,null,'Clasificar una revisión antigua no inventa una llegada');
});

test('Las etiquetas distinguen todas las etapas y las decisiones de cita prevalecen sobre estado y revisión', () => {
  for (const [overrides,key,priority] of [
    [{bookingStatus:'RECHAZADA',status:'EN PROCESO'},'REJECTED',8],
    [{bookingStatus:'CANCELADA',items:[shared]},'CANCELLED',9],
    [{bookingStatus:'PENDIENTE',items:[shared]},'REQUESTED',5],
    [{bookingStatus:'PROPUESTA',items:[shared]},'PROPOSED',5],
    [{status:'EN PROCESO'},'IN_PROGRESS',2], [{status:'FINALIZADO'},'READY',3],
    [{status:'ENTREGADO'},'DELIVERED',6], [{status:'DESCONOCIDO'},'UNKNOWN',7],
    [{items:[]},'RECEIVED_PENDING',0], [{items:[],appointment:{}},'AWAITING_RECEIPT',4],
  ]) {
    const result=getWorkStage(work(1,overrides));
    assert.equal(result.key,key); assert.equal(result.priority,priority); assert.ok(result.label);
  }
  assert.equal(getWorkStage(null).key,'UNKNOWN');
});

test('El rechazo y la cancelación por inasistencia prevalecen aunque la orden siga RECIBIDO', () => {
  const active = work(1, {status: 'ENTREGADO', appointmentStart: '2027-01-01T14:00:00Z'});
  const rejected = work(2, {bookingStatus: 'RECHAZADA', appointmentStart: '2020-01-01T14:00:00Z'});
  const cancelled = work(3, {bookingStatus: 'CANCELADA', appointmentStart: '2019-01-01T14:00:00Z',
    appointment: {cancellationReason: 'NO_ASISTIO'}});
  for (const sort of ['priority', 'appointment', 'newest']) {
    assert.deepEqual(ids(sortWorkOrders([cancelled, rejected, active], {sort})), [1, 2, 3]);
  }
});

test('Dentro del grupo se atiende primero la cita más antigua y el desempate usa creación e id', () => {
  const queue = [
    work(12), work(10), work(3, {createdAt: '2026-10-21T14:00:00Z'}),
    work(4, {appointmentStart: '2026-10-24T14:00:00Z', createdAt: '2026-10-20T14:00:00Z'}),
    work(5, {appointmentStart: '2026-10-20T14:00:00Z'}),
  ];
  assert.deepEqual(ids(sortWorkOrders(queue)), [5, 3, 10, 12, 4]);
});

test('Fechas ausentes o inválidas van detrás de citas válidas sin romper un desempate estable', () => {
  const first = work('same', {appointmentStart: 'fecha inválida', createdAt: ''});
  const second = work('same', {appointmentStart: null, createdAt: null});
  const queue = [first, work(3, {appointmentStart: '', createdAt: '2026-10-21T14:00:00Z'}), work(2), second];
  const result = sortWorkOrders(queue);
  assert.deepEqual(ids(result), [2, 3, 'same', 'same']);
  assert.equal(result[2], first);
  assert.equal(result[3], second);
});

test('Los filtros combinados distinguen revisión pendiente, parcial y completa sin incluir otras citas', () => {
  const queue = [
    work(1, {items: [shared]}), work(2, {items: [shared, pending]}), work(3),
    work(4, {items: [shared], bookingStatus: 'RECHAZADA'}),
    work(5, {items: [shared], status: 'EN PROCESO'}),
  ];
  assert.deepEqual(ids(filterWorkOrders(queue, {status: 'RECIBIDO', bookingStatus: 'APROBADA', intakeStatus: 'COMPLETA'})), [1]);
  assert.deepEqual(ids(filterWorkOrders(queue, {status: 'RECIBIDO', bookingStatus: 'APROBADA', intakeStatus: 'EN_CURSO'})), [2]);
  assert.deepEqual(ids(filterWorkOrders(queue, {status: 'RECIBIDO', bookingStatus: 'APROBADA', intakeStatus: 'PENDIENTE'})), [3]);
  assert.deepEqual(ids(filterWorkOrders(queue, {bookingStatus: 'RECHAZADA'})), [4]);
  assert.equal(filterWorkOrders(queue, {status: 'ALL', bookingStatus: 'ALL', intakeStatus: 'ALL'}).length, queue.length);
});

test('Filtrar y ordenar no cambian la lista original ni sus objetos', () => {
  const first = Object.freeze(work(2));
  const second = Object.freeze(work(1, {bookingStatus: 'PENDIENTE'}));
  const queue = Object.freeze([first, second]);
  assert.notEqual(filterWorkOrders(queue), queue);
  assert.deepEqual(sortWorkOrders(queue), [first, second]);
  assert.deepEqual(queue, [first, second]);
  assert.equal(sortWorkOrders(queue)[0], first);
});

test('La alternativa más reciente ordena por creación, conserva citas sin fecha al final y respeta cierres', () => {
  const queue = [work(1, {createdAt: '2026-10-20T14:00:00Z'}), work(2), work(3, {createdAt: ''})];
  assert.deepEqual(ids(sortWorkOrders(queue, {sort: 'newest'})), [2, 1, 3]);
});
