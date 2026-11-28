const hasText = value => typeof value === 'string' && value.trim().length > 0;
const hasPhotos = intake => Array.isArray(intake?.photos) && intake.photos.length > 0;
const warrantyWorkflow = warranty => warranty.workflowStatus || ({ABIERTA:'SOLICITADA','EN PROCESO':'RECIBIDO',RESUELTA:'ENTREGADO',RECHAZADA:'RECHAZADA'})[warranty.status] || '';

export function getActiveWarranties(order) {
  if (order?.status !== 'ENTREGADO' || order?.bookingStatus !== 'APROBADA') return [];
  return (order.warranties || []).filter(warranty => ['SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO'].includes(warrantyWorkflow(warranty)));
}

function itemIntakeStatus(item) {
  const intake = item?.intake;
  if (intake?.status === 'COMPARTIDA' && hasText(intake.notes) && hasPhotos(intake)) return 'COMPLETA';
  if (hasText(intake?.notes) || hasPhotos(intake) || intake?.status === 'COMPARTIDA' || intake?.sharedAt) return 'EN_CURSO';
  return 'PENDIENTE';
}

export function getIntakeProgress(order) {
  const warranties = getActiveWarranties(order);
  const items = warranties.length ? warranties : Array.isArray(order?.items) ? order.items : [];
  const counts = {complete: 0, pending: 0, inProgress: 0};
  for (const item of items) {
    const status = itemIntakeStatus(item);
    if (status === 'COMPLETA') counts.complete += 1;
    else if (status === 'EN_CURSO') counts.inProgress += 1;
    else counts.pending += 1;
  }
  const total = items.length;
  const status = total > 0 && counts.complete === total ? 'COMPLETA'
    : counts.complete > 0 || counts.inProgress > 0 ? 'EN_CURSO' : 'PENDIENTE';
  return {status, ...counts, total};
}

// A booking decision is distinct from having the equipment in the workshop.
// Initial-review activity also identifies legacy receipts that lack an arrival timestamp.
export function getWorkStage(order) {
  const stage = (key,label,priority) => ({key,label,priority});
  if (order?.bookingStatus === 'RECHAZADA') return stage('REJECTED','Rechazada',8);
  if (order?.bookingStatus === 'CANCELADA') return stage('CANCELLED','Cancelada por inasistencia',9);
  if (order?.bookingStatus === 'PENDIENTE') return stage('REQUESTED','Solicitud por aprobar',5);
  if (order?.bookingStatus === 'PROPUESTA') return stage('PROPOSED','Horario propuesto',5);
  const warranties = getActiveWarranties(order);
  if (warranties.length) {
    const stages = warranties.map(warranty => {
      const current = warrantyWorkflow(warranty);
      if (current === 'RECIBIDO') return itemIntakeStatus(warranty) === 'COMPLETA'
        ? stage('RECEIVED_REVIEWED','Garantía · lista para trabajar',1)
        : stage('RECEIVED_PENDING','Garantía · revisión pendiente',0);
      if (current === 'EN PROCESO') return stage('IN_PROGRESS','Garantía · en proceso',2);
      if (current === 'FINALIZADO') return stage('READY','Garantía · por entregar',3);
      return stage('AWAITING_RECEIPT',order.deliveryRequested?'Garantía · por recoger':'Garantía · por recibir',4);
    });
    return {...stages.sort((a,b)=>a.priority-b.priority)[0],warranty:true,warrantyCount:warranties.length};
  }
  if (order?.bookingStatus === 'APROBADA' && order.status === 'RECIBIDO') {
    const progress = getIntakeProgress(order);
    if (!order.appointment?.arrivedAt && progress.status === 'PENDIENTE') {
      return stage('AWAITING_RECEIPT',order.deliveryRequested?'Por recoger':'Por recibir',4);
    }
    const receipt = order.deliveryRequested?'Recogido':'Recibido';
    return progress.status === 'COMPLETA'
      ? stage('RECEIVED_REVIEWED',`${receipt} · revisión completa`,1)
      : stage('RECEIVED_PENDING',`${receipt} · revisión pendiente`,0);
  }
  if (order?.status === 'EN PROCESO') return stage('IN_PROGRESS','En proceso',2);
  if (order?.status === 'FINALIZADO') return stage('READY','Finalizado · por entregar',3);
  if (order?.status === 'ENTREGADO') return stage('DELIVERED','Entregado',6);
  return stage('UNKNOWN','Estado por revisar',7);
}

export function getWorkPriority(order) {
  return getWorkStage(order).priority;
}

const selected = value => !!value && value !== 'ALL';

export function getEffectiveWorkStatus(order) {
  if (!getActiveWarranties(order).length) return order.status;
  return ({RECEIVED_PENDING:'RECIBIDO',RECEIVED_REVIEWED:'RECIBIDO',AWAITING_RECEIPT:'RECIBIDO',IN_PROGRESS:'EN PROCESO',READY:'FINALIZADO'})[getWorkStage(order).key] || order.status;
}

export function filterWorkOrders(orders, {status = '', bookingStatus = '', intakeStatus = ''} = {}) {
  return orders.filter(order => (!selected(status) || getEffectiveWorkStatus(order) === status)
    && (!selected(bookingStatus) || order.bookingStatus === bookingStatus)
    && (!selected(intakeStatus) || getIntakeProgress(order).status === intakeStatus));
}

const dateValue = value => {
  if (!value) return Number.POSITIVE_INFINITY;
  const date = new Date(value).getTime();
  return Number.isFinite(date) ? date : Number.POSITIVE_INFINITY;
};
const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const compareId = (left, right) => String(left ?? '').localeCompare(String(right ?? ''), 'en', {numeric: true});
const inactivePriority = order => order.bookingStatus === 'RECHAZADA' ? 1 : order.bookingStatus === 'CANCELADA' ? 2 : 0;

export function getWorkCycleDate(order) {
  const dates = getActiveWarranties(order).map(warranty=>dateValue(warranty.receivedAt || warranty.createdAt)).filter(Number.isFinite);
  return dates.length ? new Date(Math.min(...dates)).toISOString() : order.appointmentStart;
}

export function sortWorkOrders(orders, {sort = 'priority'} = {}) {
  return orders.map((order, index) => ({order, index})).sort((left, right) => {
    const a = left.order, b = right.order;
    const inactive = compare(inactivePriority(a), inactivePriority(b));
    if (inactive) return inactive;
    if (sort === 'priority') {
      const priority = compare(getWorkPriority(a), getWorkPriority(b));
      if (priority) return priority;
    }
    if (sort === 'newest') {
      const aCreated = dateValue(a.createdAt), bCreated = dateValue(b.createdAt);
      const created = Number.isFinite(aCreated) && Number.isFinite(bCreated)
        ? compare(bCreated, aCreated) : compare(aCreated, bCreated);
      if (created) return created;
    }
    return compare(dateValue(getWorkCycleDate(a)), dateValue(getWorkCycleDate(b)))
      || compare(dateValue(a.createdAt), dateValue(b.createdAt))
      || compareId(a.id, b.id)
      || left.index - right.index;
  }).map(entry => entry.order);
}
