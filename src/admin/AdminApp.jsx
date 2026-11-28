import React, {createContext, useContext, useEffect, useMemo, useState, useId, useRef} from 'react';
import {api, money, dateTime, dateOnly, whatsapp, phoneDisplay, statusTone, reviewInvitation} from '../lib/api';
import {approvalNotice, startNotice, finishNotice, intakeNotice, orderMessage, priceChangeNotice, itemsAddedNotice, extensionNotice, receiptNotice, deliveredNotice, proposalNotice, rejectionNotice, statusNotice, paymentKeyNotice} from '../lib/orderMessages';
import {Icon, Badge, Modal, Empty, Field, Spinner, Brand} from '../components/UI';
import {CommerceOrders, CategoriesAdmin, ReviewsAdmin, InventoryAdmin, CatalogPhotos, ShopWarrantiesAdmin} from './CommerceAdmin';
import DeleteRecordModal from './DeleteRecordModal';
import {AgendaManagement, AgendaBlockModal, effectiveHours} from './AgendaManagement';
import AppointmentManagement from './AppointmentManagement';
import DeliveryLocation from './DeliveryLocation';
import OrderEquipmentSummary from './OrderEquipmentSummary';
import WarrantyWorkspace, {warrantyWorkflowStage,warrantyWorkflowLabel} from './WarrantyWorkspace';
import DashboardWarranties from './DashboardWarranties';
import DashboardRepairTimelines from './DashboardRepairTimelines';
import EvidencePhotoManager from './EvidencePhotoManager';
import {hasWorkItemChanges} from '../lib/workOrderDraft';
import {WorkspaceTabs, WorkspacePanel} from './WorkspaceTabs';
import {getIntakeProgress, getWorkStage, getActiveWarranties, getEffectiveWorkStatus, getWorkCycleDate, filterWorkOrders, sortWorkOrders} from '../lib/workQueue';
import OwnerNotifications from './OwnerNotifications';
import useOwnerNotifications from '../lib/useOwnerNotifications';
import './admin.css';

const AdminContext = createContext(null);
const useAdmin = () => useContext(AdminContext);
const WORK_STATUSES = ['RECIBIDO', 'EN PROCESO', 'FINALIZADO', 'ENTREGADO'];
const COMPLEXITIES = [['BASICA','Básica'],['MEDIA','Media'],['ALTA','Alta']];
const NAV = [
  ['dashboard', 'LayoutDashboard', 'Resumen'], ['agenda', 'CalendarDays', 'Agenda y solicitudes'],
  ['orders', 'Wrench', 'Órdenes de trabajo'], ['shop', 'ShoppingBag', 'Pedidos de tienda'], ['customers', 'Users', 'Clientes'],
  ['inventory', 'Package', 'Inventario'], ['services', 'Settings2', 'Servicios'],
  ['sales', 'ShoppingBag', 'Ventas'], ['expenses', 'Receipt', 'Gastos'],
  ['warranties', 'ShieldCheck', 'Garantías'], ['categories', 'Tags', 'Categorías'], ['reviews','Star','Reseñas'], ['settings', 'Settings', 'Configuración'],
];
const NAV_GROUPS = [
  {label:'Día a día',ids:['dashboard','agenda','orders','shop']},
  {label:'Catálogo y clientes',ids:['customers','inventory','services','categories']},
  {label:'Administración',ids:['sales','expenses','warranties','reviews','settings']},
];
const WORK_TABS = [{id:'overview',label:'Seguimiento',icon:'Wrench'},{id:'work',label:'Equipos y precio',icon:'Gamepad2'},{id:'account',label:'Pagos',icon:'Wallet'},{id:'notes',label:'Notas',icon:'NotebookPen'},{id:'evidence',label:'Fotos',icon:'Camera'},{id:'history',label:'Historial',icon:'History'}];
const sectionForHash = hash => ({'#order-progress':'overview','#order-appointment':'overview','#order-work':'work','#order-account':'account','#order-notes':'notes','#order-evidence':'evidence','#order-history':'history'}[hash] || 'overview');
const EMPTY_DATA = {settings: null, services: [], inventory: [], customers: [], orders: [], expenses: [], sales: [], warranties: [], shopWarranties:[], shopOrders:[], categories:[], reviews:[]};
const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const isoDate = (value = new Date()) => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(value));
const inputDateTime = (value) => {
  if (!value) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(value));
  const v = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${v.year}-${v.month}-${v.day}T${v.hour}:${v.minute}`;
};
const bogotaIso = value => value ? new Date(`${value}${value.length === 16 ? ':00' : ''}-05:00`).toISOString() : undefined;
const nameOf = customer => [customer?.firstName, customer?.lastName].filter(Boolean).join(' ');
const inventoryAvailabilityText = product => product ? `Disponible: ${product.hasAvailability?'Sí':'No'}` : 'Disponibilidad por confirmar';
const reviewPayable = order => Number(order.diagnosticPaymentTotal ?? (Number(order.diagnosticFee || 0)+Math.round(Number(order.diagnosticFee || 0)*(order.paymentChannel==='LINK'?Number(order.paymentSurchargePercent || 5):0)/100)));
const totalWithChannel = (base,channel,percent) => base + (channel==='LINK'?Math.round(base*Number(percent ?? 5)/100):0);
const clientExcerpt=(value,max=280)=>{const text=String(value || '').trim().replace(/\s+/g,' ');return text.length>max?text.slice(0,max-1).trimEnd()+'…':text;};
const intakeReady = item => item.intake?.status === 'COMPARTIDA' && !!item.intake.notes?.trim() && item.intake.photos?.length > 0;
const itemAmount = item => Number(item.laborCost || 0) + (item.partLines || []).reduce((n, p) => n + Number(p.quantity) * Number(p.unitPrice), 0);
const addDays = (date, n) => { const d = new Date(`${date}T12:00:00-05:00`); d.setUTCDate(d.getUTCDate() + n); return isoDate(d); };
const shortDay = date => new Intl.DateTimeFormat('es-CO', {timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short'}).format(new Date(`${date}T12:00:00-05:00`));
const orderDuration = order => {
  const stored=Number(order.durationMinutes),delta=(new Date(order.appointmentEnd)-new Date(order.appointmentStart))/60000;
  const base=Number(order.baseDurationMinutes) || (order.items || []).reduce((sum,item)=>sum+Number(item.durationMinutes || 0),0);
  return stored>0?stored:delta>0?Math.round(delta):base>0?base:120;
};
const blockEnd = (start,minutes) => start && Number.isFinite(Number(minutes)) && Number(minutes)>0 ? new Date(new Date(start).getTime()+Number(minutes)*60000).toISOString() : '';

function Status({value}) { return <Badge tone={statusTone(value)}>{value}</Badge>; }
function FormActions({busy, disabled = false, onCancel, label = 'Guardar'}) { return <div className="form-actions"><button type="button" className="btn secondary" onClick={onCancel}>Cancelar</button><button className="btn primary" disabled={busy || disabled}>{busy ? 'Guardando…' : label}</button></div>; }
function Search({value, onChange, placeholder}) { const id=useId(); return <div className="admin-search-group"><label className="field-label" htmlFor={id}>Buscar</label><div className="admin-search"><Icon name="Search" size={20}/><input id={id} type="search" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}/>{value && <button type="button" aria-label="Limpiar búsqueda" onClick={() => onChange('')}><Icon name="X" size={20}/></button>}</div></div>; }
function Stat({icon, label, value, detail, accent}) { return <div className={`card metric ${accent ? 'metric-accent' : ''}`}><span className="metric-icon"><Icon name={icon} size={21}/></span><span className="muted">{label}</span><strong>{value}</strong>{detail && <small className="muted">{detail}</small>}</div>; }
function Heading({eyebrow, title, description, children}) { return <div className="page-heading"><div><p className="admin-eyebrow">{eyebrow || 'CENTRO DE TRABAJO'}</p><h1>{title}</h1>{description && <p className="muted">{description}</p>}</div>{children && <div className="heading-actions">{children}</div>}</div>; }
function WhatsAppLink({phone, text, children = 'Abrir WhatsApp', small = false}) { return <a className={`btn secondary ${small ? 'small' : ''}`} href={whatsapp(phone, text)} target="_blank" rel="noopener noreferrer"><Icon name="MessageCircle" size={17}/>{children}</a>; }

export default function AdminApp() {
  const [session, setSession] = useState(null);
  const [data, setData] = useState(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarRef = useRef(null); const menuRef = useRef(null);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [selectedShopId,setSelectedShopId]=useState(null);
  const [notificationTarget,setNotificationTarget]=useState(null);
  const [notificationRequestId,setNotificationRequestId]=useState(0);
  const [toasts, setToasts] = useState([]);
  const [notice, setNotice] = useState(null);
  const [revision, setRevision] = useState(0);
  const toast = (text, kind = 'success') => { const id = Date.now() + Math.random(); setToasts(t => [...t, {id, text, kind}]); setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 6500); };
  useEffect(() => { api('/auth/session').then(setSession).catch(e => { setSession({authenticated: false, configured: true}); toast(e.message, 'error'); }); }, []);
  useEffect(() => {
    if (!sidebarOpen) return;
    const first=sidebarRef.current?.querySelector('.sidebar-close'); first?.focus();
    const keydown=e=>{
      if(e.key==='Escape'){setSidebarOpen(false);menuRef.current?.focus();}
      if(e.key==='Tab'){
        const controls=Array.from(sidebarRef.current?.querySelectorAll('button:not(:disabled),a[href]') || []).filter(el=>el.getClientRects().length);
        const firstControl=controls[0],lastControl=controls[controls.length-1];
        if(e.shiftKey && document.activeElement===firstControl){e.preventDefault();lastControl?.focus();}
        else if(!e.shiftKey && document.activeElement===lastControl){e.preventDefault();firstControl?.focus();}
      }
    };
    document.addEventListener('keydown',keydown);return()=>document.removeEventListener('keydown',keydown);
  },[sidebarOpen]);
  const refresh = async () => {
    setLoading(true);
    try {
      const resources = ['settings', 'services', 'inventory', 'customers', 'orders', 'expenses', 'sales', 'warranties', 'shop-orders', 'shop-warranties', 'categories','reviews'];
      const results = await Promise.all(resources.map(r => api(`/admin/${r}`)));
      setData(Object.fromEntries(resources.map((r, i) => {const key=({'shop-orders':'shopOrders','shop-warranties':'shopWarranties'})[r] || r; return [key,results[i][key] || results[i][r] || (r==='shop-orders'?results[i].orders:r==='shop-warranties'?results[i].warranties:undefined)];})));
      setRevision(v => v + 1);
    } catch (e) { toast(e.message, 'error'); if (e.status === 401) setSession(s => ({...s, authenticated: false})); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (session?.authenticated) refresh(); }, [session?.authenticated]);
  const mutate = async (path, body, method = 'POST') => {
    try { const result = await api(path, {method, body}); await refresh(); return result; }
    catch (e) { toast(e.message, 'error'); throw e; }
  };
  const openOrder = id => { setSelectedOrderId(id); setPage('orders'); setSidebarOpen(false); };
  const openWarranty = (warranty,type='workWarranty') => {setNotificationTarget({entityType:type,entityId:warranty.id});setNotificationRequestId(value=>value+1);setSelectedOrderId(null);setSelectedShopId(null);setPage('warranties');setSidebarOpen(false);};
  const notifyOrder = (order,message,options) => setNotice({phone:order.customer.phone,text:orderMessage(order,data.settings,message,options)});
  const navigate = id => {setPage(id);setSelectedOrderId(null);setSelectedShopId(null);setNotificationTarget(null);setSidebarOpen(false);};
  useEffect(()=>{window.scrollTo({top:0,left:0,behavior:'instant'});},[page,selectedOrderId,selectedShopId]);
  const openNotification=async value=>{
    const notificationId=typeof value==='object'?value?.id:value;
    if(!notificationId)return;
    let notification;
    try {notification=(await api(`/admin/notifications/${notificationId}`)).notification;}catch(error){if(error.status===404)await notifications.refresh();throw error;}
    if(!notification)return;
    const type=notification.entityType;
    if(['work','order'].includes(type))await api(`/admin/orders/${notification.entityId}`);
    else if(['shop','shopOrder','shop_order'].includes(type))await api(`/admin/shop-orders/${notification.entityId}`);
    await refresh();
    setNotificationTarget(notification);setNotificationRequestId(request=>request+1);setSidebarOpen(false);
    if(['work','order'].includes(type))openOrder(Number(notification.entityId));
    else if(['shop','shopOrder','shop_order'].includes(type)){setSelectedShopId(Number(notification.entityId));setPage('shop');}
    else if(['workWarranty','shopWarranty','warranty','shop_warranty'].includes(type))setPage('warranties');
    else if(type==='review')setPage('reviews');
    else setPage('dashboard');
    try {await notifications.markRead(notification.id);}catch(error){toast(error.message,'error');}
  };
  const notifications=useOwnerNotifications(!!session?.authenticated,{onNew:rows=>toast(`${rows.length} nueva(s) notificación(es) en tu negocio.`),onOpen:id=>openNotification(id).catch(error=>toast(error.message,'error')),onUnauthorized:()=>setSession(session=>({...session,authenticated:false}))});
  useEffect(()=>{
    if(!session?.authenticated || !data.settings)return;
    const parameters=new URLSearchParams(window.location.search),id=parameters.get('notification');
    if(!id || !/^\d+$/.test(id))return;
    parameters.delete('notification');window.history.replaceState(null,'',`${window.location.pathname}${parameters.size?'?'+parameters.toString():''}${window.location.hash}`);
    openNotification(Number(id)).catch(error=>toast(error.message,'error'));
  },[session?.authenticated,!!data.settings]);
  if (!session) return <div className="admin-loading"><Spinner/><p>Abriendo tu espacio de trabajo…</p></div>;
  if (!session.authenticated) return <Login session={session} onLogin={() => {setLoading(true);setSession(s => ({...s,authenticated:true}));}}/>;
  const context = {data, refresh, mutate, toast, notifyOrder, openOrder, openWarranty, navigate, revision, loading};
  const pageLabel = NAV.find(n => n[0] === page)?.[2];
  return <AdminContext.Provider value={context}><div className="admin-shell">
    {sidebarOpen && <button className="sidebar-scrim" aria-label="Cerrar menú" onClick={() => setSidebarOpen(false)}/>}
    <aside ref={sidebarRef} className={`admin-sidebar ${sidebarOpen ? 'is-open' : ''}`} id="owner-navigation"><button className="btn sidebar-close" onClick={() => {setSidebarOpen(false);menuRef.current?.focus();}}><Icon name="X" size={22}/>Cerrar menú</button><a href="/" className="sidebar-brand"><Brand/></a><div className="sidebar-owner"><span className="owner-avatar"><Icon name="ShieldCheck" size={18}/></span><div><strong>Panel de la tienda</strong><small>Acceso privado</small></div></div><nav aria-label="Navegación de la tienda">{NAV_GROUPS.map(group=><div className="sidebar-nav-group" key={group.label}><p>{group.label}</p>{group.ids.map(id=>{const [,icon,label]=NAV.find(item=>item[0]===id);const count=id==='agenda'?data.orders.filter(o=>o.bookingStatus==='PENDIENTE').length:id==='shop'?data.shopOrders.filter(o=>o.status==='SOLICITADO').length:0;return <button key={id} aria-current={page===id?'page':undefined} className={page===id?'active':''} onClick={()=>navigate(id)}><Icon name={icon} size={19}/><span>{label}</span>{count>0 && <b className="nav-count">{count}</b>}</button>;})}</div>)}</nav><div className="sidebar-footer"><a href="/" target="_blank" rel="noopener noreferrer"><Icon name="ExternalLink" size={17}/>Ver portal de clientes</a><button onClick={async () => {try {await notifications.revokeDevice(); await api('/auth/logout', {method: 'POST'}); setSession(s => ({...s, authenticated: false})); setData(EMPTY_DATA);} catch(e) {toast(e.message, 'error');}}}><Icon name="LogOut" size={17}/>Cerrar sesión</button><small>GAMERLAND PC · Villa Ejemplo</small></div></aside>
    <div className="admin-main"><header className="admin-topbar"><div><button ref={menuRef} className="btn secondary mobile-menu" aria-label="Abrir menú de la tienda" aria-expanded={sidebarOpen} aria-controls="owner-navigation" onClick={() => setSidebarOpen(true)}><Icon name="Menu" size={22}/>Menú</button><span className="breadcrumb">Mi negocio <Icon name="ChevronRight" size={14}/> <strong>{pageLabel}</strong></span></div><div className="topbar-right"><span className="today-label"><Icon name="CalendarDays" size={16}/>{shortDay(isoDate())}</span><button className="btn ghost small" title="Actualizar datos" aria-label="Actualizar datos" onClick={refresh} disabled={loading}><Icon name="RefreshCw" size={20}/>{loading ? 'Actualizando…' : 'Actualizar'}</button><OwnerNotifications controller={notifications} onOpen={openNotification}/><span className="topbar-avatar">G</span></div></header><main className="admin-content">
      {!data.settings ? <div className="admin-loading">{loading ? <><Spinner/><p>Cargando tu negocio…</p></> : <><Icon name="CloudOff" size={28}/><p>No fue posible cargar los registros del negocio.</p><button className="btn secondary" onClick={refresh}>Intentar de nuevo</button></>}</div> : <>
        {page === 'dashboard' && <Dashboard/>}{page === 'agenda' && <Agenda/>}{page === 'orders' && <Orders selectedId={selectedOrderId} setSelectedId={setSelectedOrderId} notificationTarget={notificationTarget} openRequestId={notificationRequestId}/>}
        {page === 'customers' && <Customers/>}{page === 'inventory' && <InventoryAdmin {...context}/>}{page === 'services' && <Services/>}{page === 'sales' && <Sales/>}{page === 'expenses' && <Expenses/>}{page === 'warranties' && <Warranties notificationTarget={notificationTarget} openRequestId={notificationRequestId}/>}{page === 'settings' && <Settings/>}{page === 'shop' && <CommerceOrders {...context} initialSelectedId={selectedShopId} openRequestId={notificationRequestId}/>}{page === 'categories' && <CategoriesAdmin {...context}/>}{page === 'reviews' && <ReviewsAdmin {...context} focusId={notificationTarget?.entityType==='review'?notificationTarget.entityId:null} openRequestId={notificationRequestId}/>}
      </>}
    </main><footer className="admin-footer">Tu taller, bajo control.<span>Horarios en Colombia · Valores en COP</span></footer></div>
    <div className="admin-toasts" aria-live="polite">{toasts.map(t => <div key={t.id} className={`admin-toast ${t.kind}`}><Icon name={t.kind === 'error' ? 'CircleAlert' : 'CircleCheck'} size={20}/><span>{t.text}</span><button onClick={() => setToasts(v => v.filter(x => x.id !== t.id))} aria-label="Cerrar aviso"><Icon name="X" size={16}/></button></div>)}</div>
    {notice && <Modal title="Mensaje listo para tu cliente" onClose={() => setNotice(null)}><p className="muted">Abre WhatsApp, revisa el texto y pulsa enviar. Los mensajes no se envían automáticamente.</p><pre className="wa-preview">{notice.text}</pre><div className="form-actions"><button className="btn secondary" onClick={() => setNotice(null)}>Cerrar</button><WhatsAppLink phone={notice.phone} text={notice.text}/></div></Modal>}
  </div></AdminContext.Provider>;
}

function Login({session, onLogin}) {
  const [password, setPassword] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const submit = async e => {e.preventDefault(); setBusy(true); setError(''); try {await api('/auth/login', {method: 'POST', body: {password}}); onLogin();} catch(e) {setError(e.message);} finally {setBusy(false);}};
  return <div className="admin-login"><div className="login-art"><Brand/><div><span className="admin-eyebrow">TU TALLER. TU ESPACIO.</span><h1>Todo tu negocio,<br/><em>en orden.</em></h1><p>La agenda, los clientes y cada reparación de Gamerland, en un solo lugar.</p><div className="login-pills"><span><Icon name="CalendarDays" size={18}/>Agenda</span><span><Icon name="Wrench" size={18}/>Trabajos</span><span><Icon name="ChartNoAxesCombined" size={18}/>Finanzas</span></div></div><small>GAMERLAND PC · Villa Ejemplo, Colombia</small></div><div className="login-form-side"><form onSubmit={submit} className="login-card"><div className="login-icon"><Icon name="LockKeyhole" size={25}/></div><p className="admin-eyebrow">ACCESO PRIVADO</p><h2>Bienvenido a tu taller</h2><p className="muted">Ingresa la contraseña de la tienda para continuar.</p>{session.configured === false && <div className="alert">El acceso de la tienda aún no está configurado. Define <code>ADMIN_PASSWORD</code> en el archivo <code>.env</code> o en las variables de Railway y reinicia el servidor.</div>}{error && <div className="alert error" role="alert">{error}</div>}<Field label="Contraseña"><input type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Tu contraseña de acceso" disabled={session.configured === false}/></Field><button className="btn primary login-submit" disabled={busy || session.configured === false}>{busy ? 'Ingresando…' : 'Entrar al panel'}<Icon name="ArrowRight" size={18}/></button><a href="/" className="login-back"><Icon name="ArrowLeft" size={16}/>Volver al portal de clientes</a></form></div></div>;
}

function Dashboard() {
  const {data, revision, toast, openOrder, openWarranty, navigate} = useAdmin();
  const [view,setView]=useState('activity');
  const [period, setPeriod] = useState('month'); const [date, setDate] = useState(isoDate()); const [report, setReport] = useState(null); const [busy, setBusy] = useState(false);
  const [reportError,setReportError]=useState(''),[reportRetry,setReportRetry]=useState(0);
  const range = useMemo(() => {const y = date.slice(0, 4), m = date.slice(0, 7); if(period === 'day') return {from: date, to: date}; if(period === 'year') return {from: `${y}-01-01`, to: `${y}-12-31`}; const end = new Date(Number(y), Number(date.slice(5, 7)), 0).getDate(); return {from: `${m}-01`, to: `${m}-${end}`};}, [date, period]);
  useEffect(() => {let alive = true; setBusy(true);setReportError(''); api(`/admin/dashboard?from=${range.from}&to=${range.to}`).then(r => {if(alive) setReport(r);}).catch(e => {if(alive){setReportError(e.message);toast(e.message, 'error');}}).finally(() => {if(alive) setBusy(false);}); return () => {alive = false;};}, [range.from, range.to, revision,reportRetry]);
  const stats = report?.stats; const chart = report?.monthly || []; const max = Math.max(1, ...chart.map(m => Math.max(m.income, m.expenses)));
  const movements = [
    ...(report?.payments || []).map(p => ({key:`payment-${p.id}`,date:p.at,type:'Abono de trabajo',description:`${p.orderNumber || p.number} · ${p.customerName}`,method:p.method,amount:p.amount,orderId:p.orderId})),
    ...(report?.shopPayments || []).map(p=>({key:'shop-payment-'+p.id,date:p.at,type:'Abono de pedido',description:(p.orderNumber || p.number || 'Pedido')+' · '+(p.customerName || ''),method:p.method,amount:p.amount})),
    ...(report?.inventoryPurchases || []).map(p=>({key:'purchase-'+p.id,date:p.at || p.createdAt || p.date,type:'Compra de inventario',description:p.name || p.productName || p.note || 'Ingreso de mercancía',method:'Compra de mercancía',amount:-Number(p.total ?? Number(p.quantity)*Number(p.unitCost))})),
    ...(report?.sales || []).map(s => ({key:`sale-${s.id}`,date:s.date,type:'Venta',description:s.number || `Venta #${s.id}`,method:s.method,amount:s.total})),
    ...(report?.expenses || []).map(e => ({key:`expense-${e.id}`,date:e.date,type:'Gasto',description:e.description,method:e.category,amount:-e.amount})),
  ].sort((a,b) => String(b.date).localeCompare(String(a.date)));
  const pending=data.orders.filter(o=>o.bookingStatus==='PENDIENTE');
  const active=data.orders.filter(o=>o.bookingStatus==='APROBADA' && ['RECIBIDO','EN PROCESO'].includes(getEffectiveWorkStatus(o)));
  const ready=data.orders.filter(o=>getEffectiveWorkStatus(o)==='FINALIZADO' && o.bookingStatus!=='CANCELADA');
  const appointments=data.orders.filter(o=>o.bookingStatus==='APROBADA' && o.status==='RECIBIDO' && !o.appointment?.arrivedAt && o.appointmentStart && isoDate(o.appointmentStart)>=isoDate()).sort((a,b)=>String(a.appointmentStart).localeCompare(String(b.appointmentStart))).slice(0,5);
  return <>
    <Heading eyebrow="PANEL DE LA TIENDA" title="Tu taller hoy" description="Responde solicitudes, revisa las próximas citas y continúa los trabajos pendientes."><button className="btn primary" onClick={()=>navigate('agenda')}><Icon name="CalendarDays" size={18}/>Abrir agenda</button></Heading>
    <DashboardWarranties warranties={data.warranties} shopWarranties={data.shopWarranties} onOpen={openWarranty} onViewAll={()=>navigate('warranties')}/>
    <WorkspaceTabs id="dashboard" label="Vistas del resumen" tabs={[{id:'activity',label:'Actividad del taller',icon:'Wrench'},{id:'finance',label:'Finanzas',icon:'ChartNoAxesCombined'}]} value={view} onChange={setView}/>
    <WorkspacePanel id="dashboard" name="activity" active={view==='activity'}>
      <div className="dashboard-priorities">
        <button className={'priority-card '+(pending.length?'needs-attention':'')} onClick={()=>navigate('agenda')}><span className="priority-icon"><Icon name="Inbox" size={23}/></span><span><strong>{pending.length}</strong><span>Solicitudes por responder</span><small>Aprueba o propón otro horario</small></span><Icon name="ArrowUpRight" size={18}/></button>
        <button className="priority-card" onClick={()=>navigate('orders')}><span className="priority-icon"><Icon name="Wrench" size={23}/></span><span><strong>{active.length}</strong><span>Trabajos activos</span><small>Recibidos y en proceso</small></span><Icon name="ArrowUpRight" size={18}/></button>
        <button className="priority-card" onClick={()=>navigate('orders')}><span className="priority-icon"><Icon name="PackageCheck" size={23}/></span><span><strong>{ready.length}</strong><span>Listos para entregar</span><small>Revisa el saldo antes de entregar</small></span><Icon name="ArrowUpRight" size={18}/></button>
      </div>
      <DashboardRepairTimelines orders={report?.repairOrders || []} warranties={data.warranties} asOf={report?.asOf} onOpenOrder={openOrder} onOpenWarranty={warranty=>openWarranty(warranty,'workWarranty')} loading={busy} error={reportError} onRetry={()=>setReportRetry(value=>value+1)}/>
      <div className="dashboard-action-columns">
        <section className="card"><div className="section-title"><h2>Próximas citas</h2><button className="text-link" onClick={()=>navigate('agenda')}>Ver agenda<Icon name="ChevronRight" size={16}/></button></div>{appointments.length?<div className="compact-list">{appointments.map(o=><button key={o.id} className={"work-status-surface "+workStageClass(o)} data-work-stage={getWorkStage(o).key} onClick={()=>openOrder(o.id)}><span className="list-icon"><Icon name={o.deliveryRequested?'Truck':'CalendarClock'} size={21}/></span><span><strong>{nameOf(o.customer)}</strong><small>{dateTime(o.appointmentStart)} · {o.deliveryRequested?'Recogida a domicilio':'Punto de encuentro'}</small><small>{o.number}</small><WorkStageBadge order={o}/><OrderEquipmentSummary items={o.items}/></span><Icon name="ChevronRight" size={17}/></button>)}</div>:<Empty icon="CalendarDays" title="Sin próximas citas confirmadas" description="Las citas aprobadas aparecerán aquí."/>}</section>
        <section className="card"><div className="section-title"><h2>{pending.length?'Por responder':'Listos para entregar'}</h2><Badge tone={pending.length?'warning':'success'}>{pending.length || ready.length}</Badge></div>{(pending.length?pending:ready).length?<div className="compact-list">{(pending.length?pending:ready).slice(0,5).map(o=><button key={o.id} className={"work-status-surface "+workStageClass(o)} data-work-stage={getWorkStage(o).key} onClick={()=>openOrder(o.id)}><span className="list-icon"><Icon name={pending.length?'Inbox':'PackageCheck'} size={21}/></span><span><strong>{nameOf(o.customer)}</strong><small>{o.number} · {pending.length?dateTime(o.appointmentStart):`Saldo: ${money(o.balance || 0)}`}</small><WorkStageBadge order={o}/><OrderEquipmentSummary items={o.items}/></span><Icon name="ChevronRight" size={17}/></button>)}</div>:<Empty icon="CircleCheck" title="Sin solicitudes por responder" description="Las nuevas solicitudes y los trabajos listos se mostrarán aquí."/>}</section>
      </div>
      <section className="card"><div className="section-title"><h2>Órdenes recientes</h2><button className="text-link" onClick={()=>navigate('orders')}>Ver todas<Icon name="ChevronRight" size={16}/></button></div><OrderTable orders={(report?.recentOrders || []).slice(0,5)} openOrder={openOrder}/></section>
    </WorkspacePanel>
    <WorkspacePanel id="dashboard" name="finance" active={view==='finance'}>
      <section className="workspace-context"><div><strong>Balance del negocio</strong><p className="muted small-text">Selecciona el período que quieres consultar.</p></div><div className="period-selector">{[['day','Día'],['month','Mes'],['year','Año']].map(([v,l])=><button key={v} className={period===v?'selected':''} onClick={()=>setPeriod(v)}>{l}</button>)}</div><label className="admin-filter-field"><span className="field-label">Fecha del período</span><input className="date-filter" type="date" value={date} onChange={e=>e.target.value && setDate(e.target.value)}/></label></section>
    {busy && !report ? <Spinner/> : stats && <><div className="metrics-grid"><Stat icon="Wallet" label="Entradas" value={money(stats.income)} detail="Abonos, pedidos y ventas pagadas" accent/><Stat icon="Receipt" label="Gastos" value={money(stats.expenses)} detail="Gastos registrados en el período"/><Stat icon="Package" label="Costo de mercancía" value={money(stats.partCosts)} detail="Partes y productos consumidos"/><Stat icon="TrendingUp" label="Utilidad" value={money(stats.profit)} detail="Entradas − gastos − costo de mercancía"/></div><div className="work-stats"><span><i className="dot pending"/><b>{stats.pending}</b> solicitudes del taller</span><span><i className="dot active"/><b>{stats.active}</b> trabajos activos</span><span><i className="dot delivered"/><b>{stats.delivered}</b> trabajos entregados en el período</span><span><i className="dot pending"/><b>{stats.shopPending ?? stats.pendingShop ?? data.shopOrders.filter(o=>o.status==='SOLICITADO').length}</b> solicitudes de tienda</span><span><i className="dot active"/><b>{stats.shopActive ?? data.shopOrders.filter(o=>['CONFIRMADO','EN PREPARACION','LISTO','ENVIADO'].includes(o.status)).length}</b> pedidos activos</span><span><i className="dot delivered"/><b>{stats.shopDelivered ?? data.shopOrders.filter(o=>o.status==='ENTREGADO' && o.deliveredAt && isoDate(o.deliveredAt)>=range.from && isoDate(o.deliveredAt)<=range.to).length}</b> pedidos entregados en el período</span><span><Icon name="PackageOpen" size={17}/><b>{data.inventory.filter(product=>!product.hasAvailability).length}</b> productos por encargo</span></div></>}
<section className="card"><div className="section-title"><h2>Movimiento del negocio</h2><span className="chart-legend"><i className="dot active"/>Entradas <i className="dot expense"/>Gastos</span></div>{chart.length && chart.some(m => m.income || m.expenses) ? <div className="finance-chart">{chart.map(m => <div className="chart-group" key={m.month}><div className="chart-bars"><div className="chart-bar income" style={{height: `${Math.max(m.income ? 3 : 0, m.income / max * 100)}%`}} title={`Entradas: ${money(m.income)}`}/><div className="chart-bar expense" style={{height: `${Math.max(m.expenses ? 3 : 0, m.expenses / max * 100)}%`}} title={`Gastos: ${money(m.expenses)}`}/></div><small>{m.month}</small></div>)}</div> : <Empty icon="ChartNoAxesCombined" title="Tus números empiezan aquí" description="Registra abonos, ventas y gastos para ver el movimiento de tu negocio."/>}<p className="muted small-text">Período: {dateOnly(range.from)} al {dateOnly(range.to)}. Las cifras se calculan con los registros guardados.</p></section>    <div className="cash-summary"><div className="card"><span className="muted">Compras de inventario del período</span><strong>{money(report?.stats?.inventoryPurchases)}</strong><small className="muted">Se reflejan en el flujo de caja; el costo de la mercancía consumida se usa para calcular la utilidad.</small></div><div className="card"><span className="muted">Balance de caja del período</span><strong>{money(report?.stats?.cashBalance)}</strong><small className="muted">Entradas menos gastos operativos y compras de inventario.</small></div></div><section className="card movement-card"><div className="section-title"><h2>Movimientos del período</h2><span className="muted">{movements.length} registro(s)</span></div>{movements.length ? <div className="table-wrap"><table className="data-table responsive-table"><thead><tr><th>Fecha</th><th>Movimiento</th><th>Descripción</th><th>Medio / categoría</th><th>Valor</th></tr></thead><tbody>{movements.map(m => <tr key={m.key}><td data-label="Fecha">{dateOnly(m.date)}</td><td data-label="Movimiento"><Badge tone={m.amount < 0 ? 'warning' : 'success'}>{m.type}</Badge></td><td data-label="Descripción">{m.orderId ? <button className="text-link" onClick={() => openOrder(m.orderId)}>{m.description}</button> : m.description}</td><td data-label="Medio / categoría">{m.method}</td><td data-label="Valor"><strong className={m.amount < 0 ? 'movement-out' : 'movement-in'}>{m.amount < 0 ? '−' : '+'}{money(Math.abs(m.amount))}</strong></td></tr>)}</tbody></table></div> : <Empty icon="Wallet" title="Sin movimientos en este período" description="Los pagos de trabajos, ventas y gastos registrados se mostrarán aquí."/>}</section>
    </WorkspacePanel>
  </>;
}

function IntakeProgress({order}) {
  const progress=getIntakeProgress(order);
  const inactive=['RECHAZADA','CANCELADA'].includes(order.bookingStatus);
  const labels={PENDIENTE:inactive?'Sin revisión':'Pendiente',EN_CURSO:'En curso',COMPLETA:'Completa'};
  return <div className="order-intake-cell"><Badge tone={progress.status==='COMPLETA'?'success':progress.status==='EN_CURSO'?'info':'neutral'}>{labels[progress.status]}</Badge><small className="table-sub">{progress.complete} de {progress.total} equipo(s) compartidos</small></div>;
}

const workStageClass=order=>'work-stage-'+getWorkStage(order).key.toLowerCase();
const WORK_STAGE_LEGEND=[['RECEIVED_PENDING','Falta revisión'],['RECEIVED_REVIEWED','Revisión completa'],['IN_PROGRESS','En proceso'],['READY','Listo para entregar'],['AWAITING_RECEIPT','Por recibir o recoger'],['REQUESTED','Solicitud por aprobar'],['PROPOSED','Horario propuesto'],['DELIVERED','Entregado'],['REJECTED','Rechazado'],['CANCELLED','Cancelado por inasistencia']];
function WorkStageBadge({order}) {
  const stage=getWorkStage(order);
  return <span className={'badge work-stage-badge work-stage-'+stage.key.toLowerCase()}><span className="badge-dot"/>{stage.label}</span>;
}
function WorkStageLegend() {
  return <div className="work-stage-legend" role="list" aria-label="Colores de los estados">{WORK_STAGE_LEGEND.map(([key,label])=><span role="listitem" key={key} className={'work-stage-legend-item work-stage-'+key.toLowerCase()}><i aria-hidden="true"/>{label}</span>)}</div>;
}

function QueuedOrderEquipment({order}) {
  const active=getActiveWarranties(order);
  if(!active.length)return <OrderEquipmentSummary items={order.items}/>;
  const items=order.items.filter(item=>active.some(warranty=>warranty.itemId===item.id || warranty.itemCode===item.code));
  return <><small className="table-sub">{active.map(warranty=>warranty.reference || 'Garantía').join(' · ')}</small><OrderEquipmentSummary items={items.map(item=>({...item,serviceName:'Garantía · '+item.serviceName}))}/></>;
}

function WarrantyQueueDate({order}) {
  const active=getActiveWarranties(order);
  return <><strong>Atención en garantía</strong><small className="table-sub">Desde {dateTime(getWorkCycleDate(order))}</small>{active.some(warranty=>!warranty.receivedAt)&&<small className="table-sub">Coordina la nueva recepción con el cliente.</small>}<small className="table-sub">La cita del trabajo original es histórica.</small></>;
}

function OrderTable({orders, openOrder, showIntake=false}) {
  return orders.length ? <>{!showIntake&&<p className="table-help">Pulsa “Ver orden” para abrir el trabajo. En pantallas amplias, puedes desplazar la tabla hacia los lados si es necesario.</p>}<div className="table-wrap"><table className="data-table responsive-table"><thead><tr><th>Orden / equipo</th><th>Cliente</th><th>Agenda</th><th>{showIntake?'Estado / revisión':'Estado'}</th><th>Saldo</th><th>Acciones</th></tr></thead><tbody>{orders.map(o => <tr key={o.id} className={'work-status-surface '+workStageClass(o)} data-work-stage={getWorkStage(o).key}>
    <td data-label="Orden / equipo"><button className="text-link" onClick={() => openOrder(o.id)}>{o.number}</button><QueuedOrderEquipment order={o}/></td>
    <td data-label="Cliente">{nameOf(o.customer)}<small className="table-sub">Documento: {o.customer?.document}</small></td>
    <td data-label="Agenda">{getActiveWarranties(o).length?<WarrantyQueueDate order={o}/>:<>{o.bookingStatus==='CANCELADA'?'Sin reserva':o.appointmentStart ? dateTime(o.appointmentStart) : 'Sin cita'}<small className="table-sub">{o.bookingStatus==='CANCELADA'?`Cita anterior: ${dateTime(o.appointmentStart)}`:o.bookingStatus}</small></>}</td>
    <td data-label={showIntake?'Estado / revisión':'Estado'}><WorkStageBadge order={o}/>{o.bookingStatus==='CANCELADA' && <small className="table-sub">Sin reserva de horario</small>}{showIntake&&!['REQUESTED','PROPOSED','AWAITING_RECEIPT','REJECTED','CANCELLED'].includes(getWorkStage(o).key)&&<div className="order-state-intake"><small className="order-state-intake-label">Revisión inicial</small><IntakeProgress order={o}/></div>}</td>
    <td data-label="Saldo">{money(o.balance || 0)}{getActiveWarranties(o).length>0&&<small className="table-sub">Trabajo original</small>}</td>
    <td data-label="Acciones"><button className="btn secondary" onClick={() => openOrder(o.id)} aria-label={`Ver orden ${o.number}`}><Icon name="ArrowUpRight" size={20}/>Ver orden</button></td>
  </tr>)}</tbody></table></div></> : <Empty icon="Wrench" title="Aún no hay órdenes" description="Las solicitudes de tus clientes y las órdenes que registres aparecerán aquí."/>;
}

function Agenda() {
  const {data,mutate,toast,notifyOrder,openOrder,revision}=useAdmin();
  const [date,setDate]=useState(isoDate()),[view,setView]=useState('day'),[booking,setBooking]=useState(null),[create,setCreate]=useState(false);
  const [blocks,setBlocks]=useState([]),[editBlock,setEditBlock]=useState(null),[deletingBlock,setDeletingBlock]=useState(null),[blocksLoading,setBlocksLoading]=useState(false);
  const weekday=new Date(date+'T12:00:00-05:00').getUTCDay(),first=addDays(date,-(weekday===0?6:weekday-1));
  const days=view==='day'?[date]:Array.from({length:7},(_,index)=>addDays(first,index));
  const daysKey=days.join(',');
  useEffect(()=>{
    let live=true;setBlocksLoading(true);
    Promise.all(daysKey.split(',').map(day=>api('/admin/agenda-blocks?date='+day))).then(results=>{if(live)setBlocks(results.flatMap(result=>result.blocks || []));}).catch(error=>{if(live)toast(error.message,'error');}).finally(()=>{if(live)setBlocksLoading(false);});
    return()=>{live=false;};
  },[daysKey,revision]);
  const requests=data.orders.filter(order=>['PENDIENTE','PROPUESTA'].includes(order.bookingStatus));
  return <>
    <Heading eyebrow="ORGANIZA TU TIEMPO" title="Agenda y solicitudes" description="Aprueba cada solicitud y mantén el tiempo del taller bajo control."><button className="btn primary" onClick={()=>setCreate(true)}><Icon name="Plus" size={18}/>Nueva orden</button></Heading>
    <details className="admin-guide"><summary><Icon name="Info" size={17}/>Cómo usar la agenda</summary><p>Elige una fecha para ver las citas. En “Solicitudes por responder” puedes aprobar una cita, ofrecer otra fecha o rechazarla. Ajusta los horarios y las pausas desde esta misma agenda.</p></details>
    <AgendaManagement settings={data.settings} date={date} blocks={blocks} mutate={mutate} toast={toast}/>
    <div className="agenda-layout">
      <section className="card calendar-card">
        <div className="calendar-toolbar"><div className="calendar-nav"><button className="btn ghost small" aria-label="Período anterior" onClick={()=>setDate(addDays(date,view==='day'?-1:-7))}><Icon name="ChevronLeft" size={20}/>{view==='day'?'Día anterior':'Semana anterior'}</button><strong>{view==='day'?shortDay(date):shortDay(days[0])+' — '+shortDay(days[6])}</strong><button className="btn ghost small" aria-label="Período siguiente" onClick={()=>setDate(addDays(date,view==='day'?1:7))}>{view==='day'?'Día siguiente':'Semana siguiente'}<Icon name="ChevronRight" size={20}/></button></div><div className="calendar-tools"><button className="btn secondary small" onClick={()=>setDate(isoDate())}>Hoy</button><input type="date" aria-label="Fecha de agenda" value={date} onChange={event=>event.target.value && setDate(event.target.value)}/><div className="period-selector"><button className={view==='day'?'selected':''} onClick={()=>setView('day')}>Día</button><button className={view==='week'?'selected':''} onClick={()=>setView('week')}>Semana</button></div></div></div>
        <div className={'agenda-days '+(view==='day'?'day-view':'')} aria-busy={blocksLoading}>{days.map(day=>{
          const schedule=effectiveHours(data.settings,day);
          const orders=data.orders.filter(order=>order.appointmentStart && isoDate(order.appointmentStart)===day && ['APROBADA','PROPUESTA'].includes(order.bookingStatus) && new Date(order.agendaEnd || order.appointmentEnd)>new Date(order.appointmentStart));
          const cancelled=data.orders.filter(order=>order.bookingStatus==='CANCELADA' && order.appointmentStart && isoDate(order.appointmentStart)===day);
          const events=[...orders.map(order=>({kind:'order',start:inputDateTime(order.appointmentStart).slice(11),value:order})),...blocks.filter(block=>block.date===day).map(block=>({kind:'block',start:block.start,value:block}))].sort((a,b)=>a.start.localeCompare(b.start));
          return <div className={'agenda-day '+(day===isoDate()?'today':'')} key={day}><div className="day-label"><strong>{shortDay(day)}</strong><small>{schedule.enabled?schedule.start+' — '+schedule.end:'Sin atención'}</small>{schedule.custom && <Badge tone="info">Horario particular</Badge>}</div><div className="day-events">{events.map(event=>{
            if(event.kind==='block'){const block=event.value;return <article className="agenda-event private-block" key={'block-'+block.id}><strong>{block.start} — {block.end}</strong><Badge tone="neutral">Ocupado</Badge><span>{block.note || 'Tiempo reservado'}</span><small>Nota privada</small><div className="agenda-block-actions"><button type="button" className="btn secondary small" aria-label={`Editar bloqueo del ${dateOnly(block.date)}, de ${block.start} a ${block.end}`} onClick={()=>setEditBlock(block)}><Icon name="Pencil" size={17}/>Editar</button><button type="button" className="btn ghost small danger-text" aria-label={`Eliminar bloqueo del ${dateOnly(block.date)}, de ${block.start} a ${block.end}`} onClick={()=>setDeletingBlock(block)}><Icon name="Trash2" size={17}/>Eliminar bloqueo</button></div></article>;}
            const order=event.value;
            return <button className={'agenda-event work-status-surface '+workStageClass(order)} data-work-stage={getWorkStage(order).key} key={'order-'+order.id} onClick={()=>openOrder(order.id)}><strong>{inputDateTime(order.appointmentStart).slice(11)} — {inputDateTime(order.agendaEnd || order.appointmentEnd).slice(11)}</strong><span>{nameOf(order.customer)}</span><small>{order.number}</small><OrderEquipmentSummary items={order.items}/><WorkStageBadge order={order}/>{order.finalizedAt && <small>Tiempo restante liberado al finalizar.</small>}</button>;
          })}{!events.length && <span className="day-empty">{blocksLoading?'Consultando disponibilidad…':schedule.enabled?'Sin citas ni pausas':'Sin atención'}</span>}{cancelled.length>0 && <div className="agenda-cancellations"><small>Citas canceladas · No reservan horario</small>{cancelled.map(order=><button key={order.id} className={'agenda-event work-status-surface '+workStageClass(order)} data-work-stage={getWorkStage(order).key} onClick={()=>openOrder(order.id)}><WorkStageBadge order={order}/><small>Sin reserva de horario</small><span>{nameOf(order.customer)}</span><small>{order.number} · Cita anterior: {inputDateTime(order.appointmentStart).slice(11)}</small></button>)}</div>}</div></div>;
        })}</div>
        <p className="calendar-note"><Icon name="Info" size={20}/>{view==='week' && 'Desliza el calendario hacia los lados para ver los siete días. '}Las citas aprobadas, las propuestas y las pausas reservan su bloque. Al finalizar un trabajo, se libera el tiempo restante desde la finalización real. Al guardar se valida la disponibilidad para evitar cruces.</p>
      </section>
      <section className="card requests-card"><div className="section-title"><h2>Solicitudes por responder</h2><Badge tone="warning">{requests.length}</Badge></div>{requests.length?<div className="request-list">{requests.map(order=><article className={'request-card work-status-surface '+workStageClass(order)} data-work-stage={getWorkStage(order).key} key={order.id}><div><button className="text-link" onClick={()=>openOrder(order.id)}>{order.number}</button><WorkStageBadge order={order}/></div><h3>{nameOf(order.customer)}</h3><OrderEquipmentSummary items={order.items}/><p className="request-date"><Icon name="CalendarClock" size={15}/>{dateTime(order.appointmentStart)}</p>{order.deliveryRequested && <small><Icon name="Truck" size={14}/>Domicilio solicitado</small>}<div className="request-actions"><button className="btn primary small" onClick={()=>setBooking({order,action:'approve'})}>Aprobar</button><button className="btn secondary small" onClick={()=>setBooking({order,action:'propose'})}>Otra fecha</button><button className="btn ghost small" onClick={()=>setBooking({order,action:'reject'})}>Rechazar</button></div></article>)}</div>:<Empty icon="CalendarCheck" title="Todo al día" description="Las solicitudes nuevas aparecerán aquí para que puedas responderlas."/>}</section>
    </div>
    {booking && <BookingModal {...booking} onClose={()=>setBooking(null)}/>}
    {editBlock && <AgendaBlockModal block={editBlock} mutate={mutate} toast={toast} onClose={()=>setEditBlock(null)}/>}
    {deletingBlock && <DeleteRecordModal title="Eliminar pausa de la agenda" name={`${dateOnly(deletingBlock.date)} · ${deletingBlock.start} — ${deletingBlock.end}`} description="Este intervalo dejará de estar ocupado por esta pausa privada y volverá a estar disponible según el horario y las citas de ese día." hint="Solo se quita esta pausa privada. Se mantienen las citas y el horario del taller. No se eliminan órdenes, pagos ni historial." onClose={()=>setDeletingBlock(null)} onDelete={async()=>{await mutate(`/admin/agenda-blocks/${deletingBlock.id}`,undefined,'DELETE');toast('Bloqueo eliminado: disponibilidad actualizada');}}/>}
    {create && <CreateOrder onClose={()=>setCreate(false)} onCreated={order=>{setCreate(false);openOrder(order.id);notifyOrder(order,approvalNotice(order,data.settings),{includeTracking:true});}}/>}
  </>;
}

function BookingModal({order, action, onClose}) {
  const {data, mutate, toast, notifyOrder, refresh} = useAdmin(); const [paymentChannel,setPaymentChannel] = useState(order.paymentChannel || 'KEY'); const [date, setDate] = useState(order.appointmentStart ? isoDate(order.appointmentStart) : isoDate()); const [slots, setSlots] = useState([]); const [slot, setSlot] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [slotLoading, setSlotLoading] = useState(false); const [error, setError] = useState('');
  const [durationMinutes,setDurationMinutes]=useState(orderDuration(order));
  const [expectedAppointmentEnd]=useState(order.appointmentEnd);
  const [conflict,setConflict]=useState(false);
  const durationValid=Number.isInteger(Number(durationMinutes)) && Number(durationMinutes)>=15 && Number(durationMinutes)<=1440;
  const previewStart=action==='propose'?slot:order.appointmentStart;
  const previewEnd=durationValid?blockEnd(previewStart,durationMinutes):'';
  const [items,setItems] = useState(order.items.map(i => ({...i,complexity:i.complexity || 'BASICA',estimatedDays:i.estimatedDays ?? 0,timelineNotes:i.timelineNotes || ''}))); const [priceConfirmed,setPriceConfirmed] = useState(!!order.priceConfirmed); const [priceChangeReason,setPriceChangeReason]=useState('');
  const update = (index,key,value) => setItems(v => v.map((i,j) => j === index ? {...i,[key]:value} : i));
  useEffect(() => {
    if(action!=='propose')return;
    setSlot('');setSlots([]);setError('');setConflict(false);
    if(!date || !durationValid){setSlotLoading(false);return;}
    let live=true;setSlotLoading(true);
    api(`/admin/orders/${order.id}/availability?date=${date}&durationMinutes=${Number(durationMinutes)}`).then(r=>{if(live)setSlots(r.slots);}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setSlotLoading(false);});
    return()=>{live=false;};
  },[date,action,order.id,durationMinutes,durationValid]);
  const submit = async e => {e.preventDefault(); setBusy(true); setError(''); setConflict(false); try {const {order: updated,firstResponse} = await mutate(`/admin/orders/${order.id}/booking`, {action, expectedAppointmentEnd, appointmentStart: action === 'propose' ? slot : undefined, note, priceChangeReason:priceChangeReason.trim(), ...(action !== 'reject' ? {durationMinutes:Number(durationMinutes),priceConfirmed,paymentChannel,items:items.map(i => ({id:i.id,laborCost:Number(i.laborCost),complexity:i.complexity,estimatedDays:Number(i.estimatedDays),timelineNotes:i.timelineNotes}))} : {})}); toast(action === 'approve' ? 'Cita aprobada' : action === 'reject' ? 'Solicitud rechazada' : 'Nueva fecha propuesta'); onClose(); const message=action==='approve'?approvalNotice(updated,data.settings,note,{initial:firstResponse===true}):action==='reject'?rejectionNotice(note):proposalNotice(updated,note); const changed=action!=='reject' && (Number(updated.total)!==Number(order.total) || !!updated.priceConfirmed!==!!order.priceConfirmed); const adjustment=changed && order.priceConfirmed ? action==='approve'?`*Ajuste del valor*\nTotal anterior: ${money(order.total)}\nMotivo: ${clientExcerpt(priceChangeReason)}`:priceChangeNotice(order,updated,priceChangeReason.trim()) : ''; notifyOrder(updated,[message,adjustment].filter(Boolean).join('\n\n'),{includeTracking:firstResponse===true});} catch(e) {setError(e.message);setConflict(e.status===409);} finally {setBusy(false);}};
  const total = totalWithChannel(Math.max(Number(order.diagnosticFee || 0),items.reduce((n,i) => n+itemAmount(i),0))+Number(order.deliveryFee || 0),paymentChannel,order.paymentSurchargePercent ?? data.settings.paymentSurchargePercent);
  const bookingPriceChanged=total!==Number(order.total) || priceConfirmed!==!!order.priceConfirmed;
  const reasonRequired=action!=='reject' && bookingPriceChanged && (!!order.priceConfirmed || total<Number(order.paid));
  const initialAmount = totalWithChannel(Number(order.diagnosticFee || 0),paymentChannel,order.paymentSurchargePercent ?? data.settings.paymentSurchargePercent);
  return <Modal title={action === 'approve' ? 'Confirmar cita y condiciones' : action === 'reject' ? 'Rechazar solicitud' : 'Ofrecer otra disponibilidad'} onClose={onClose} wide={action !== 'reject'}><form onSubmit={submit} className="stack"><div className="detail-summary"><strong>{order.number} · {nameOf(order.customer)}</strong><span>Cita de recepción: {dateTime(order.appointmentStart)}</span></div>{error && <div className="alert error" role="alert">{error}</div>}{error && conflict && <div className="extension-conflict"><p>La agenda o el bloque de esta orden puede haber cambiado. Actualiza los datos antes de volver a confirmar la respuesta.</p><button type="button" className="btn secondary" disabled={busy} onClick={()=>{onClose();refresh();}}>Cerrar y actualizar</button></div>}{action !== 'reject' && <section className="booking-duration-panel"><h3>Tiempo reservado en la agenda</h3><p className="muted small-text">Elige cuánto tiempo reservar para esta orden. Puedes ampliar la duración prevista del servicio sin cambiar su configuración.</p><Field label="Duración del bloque (minutos)" hint={`Bloque actual: ${orderDuration(order)} minutos. Mínimo 15 y máximo 1440 minutos; puedes avanzar de 15 en 15.`}><input type="number" required min="15" max="1440" step="15" value={durationMinutes} onChange={e=>setDurationMinutes(e.target.value)}/></Field><div className="detail-summary"><span>Inicio: {previewStart ? dateTime(previewStart) : 'Selecciona un bloque disponible'}</span><strong>Fin previsto del bloque: {previewEnd ? dateTime(previewEnd) : 'Selecciona una duración y una hora'}</strong></div><p className="muted small-text">Este bloque organiza las citas del taller. El plazo aproximado de reparación en días se define por equipo más abajo.</p></section>}{action === 'propose' && <div className="grid-2"><Field label="Día de la propuesta"><input type="date" required min={isoDate()} value={date} onChange={e => setDate(e.target.value)}/></Field><Field label="Bloque disponible">{slotLoading ? <Spinner/> : slots.length ? <select required value={slot} onChange={e => setSlot(e.target.value)}><option value="">Selecciona una hora</option>{slots.map(s => <option key={s.start} value={s.start}>{s.label}</option>)}</select> : <div className="alert">No hay bloques disponibles para ese día. Prueba otra fecha.</div>}</Field></div>}{action !== 'reject' && <><div className="alert"><Icon name="Clock" size={18}/>La cita reserva tiempo de recepción y atención. El plazo de reparación se define por equipo y es aproximado; depende de la revisión, la complejidad y los repuestos.</div>{items.map((item,index) => <div className="item-editor" key={item.id}><h3>{item.code} · {item.device}</h3><div className="grid-3"><Field label="Complejidad"><select value={item.complexity} onChange={e => update(index,'complexity',e.target.value)}>{COMPLEXITIES.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></Field><Field label="Plazo estimado (días)" hint="0 = el mismo día. No es una fecha de entrega garantizada."><input type="number" required min="0" max="90" step="1" value={item.estimatedDays} onChange={e => update(index,'estimatedDays',e.target.value)}/></Field><Field label="Mano de obra (COP)"><input type="number" required min="0" step="1" value={item.laborCost} onChange={e => update(index,'laborCost',e.target.value)}/></Field></div><Field label="Condiciones del plazo / trabajo"><textarea rows={2} maxLength={700} value={item.timelineNotes} onChange={e => update(index,'timelineNotes',e.target.value)} placeholder="Ej. Depende de confirmar la falla y conseguir el repuesto."/></Field></div>)}<Field label="Forma de pago acordada" hint="Llave / QR y efectivo conservan el valor base. El link de pago agrega el recargo configurado. Elige el canal antes de registrar pagos."><select required value={paymentChannel} disabled={Number(order.paid)>0} onChange={e=>setPaymentChannel(e.target.value)}><option value="CASH">Efectivo al recibir el equipo</option><option value="KEY">Llave / QR · {data.settings.paymentKey}</option><option value="LINK">Link de pago · +{order.paymentSurchargePercent ?? data.settings.paymentSurchargePercent ?? 5}%</option></select></Field><label className="check-line"><input type="checkbox" checked={priceConfirmed} onChange={e => setPriceConfirmed(e.target.checked)}/>Confirmar precio para el cliente (opcional) · {money(total)}</label><p className="muted small-text">{priceConfirmed ? 'Con la cita aprobada, el cliente verá el valor confirmado y podrás registrar abonos hasta el total.' : `Puedes aprobar sin confirmar el precio. El cliente verá solo el abono inicial de revisión de ${money(initialAmount)} hasta confirmar el valor del trabajo.`}</p>{reasonRequired && <Field label="Motivo del ajuste de precio" hint="Se guarda en el historial y se incluye en el aviso al cliente."><textarea required rows={2} maxLength={2000} value={priceChangeReason} onChange={event=>setPriceChangeReason(event.target.value)}/></Field>}</>}<Field label={action === 'reject' ? 'Motivo o mensaje para el cliente' : 'Observación para el cliente'}><textarea value={note} onChange={e => setNote(e.target.value)} rows={3} required={action === 'reject'} placeholder="Explica la respuesta de forma breve…"/></Field><p className="muted small-text">Después de guardar podrás abrir WhatsApp con el mensaje preparado.</p><FormActions busy={busy} disabled={(reasonRequired && !priceChangeReason.trim()) || (action !== 'reject' && !durationValid) || (action === 'propose' && (!slot || slotLoading))} onCancel={onClose} label={action === 'approve' ? 'Aprobar cita' : action === 'reject' ? 'Rechazar solicitud' : 'Guardar propuesta'}/></form></Modal>;
}

function Orders({selectedId, setSelectedId, notificationTarget, openRequestId}) {
  const {data, openOrder, notifyOrder, revision, toast} = useAdmin();
  const [search,setSearch]=useState(''),[stage,setStage]=useState(''),[intakeStatus,setIntakeStatus]=useState('');
  const [create,setCreate]=useState(false),[rows,setRows]=useState(data.orders),[detail,setDetail]=useState(null);
  const [searching,setSearching]=useState(false),[loadError,setLoadError]=useState(''),[retry,setRetry]=useState(0);
  const workStatus=WORK_STATUSES.includes(stage)?stage:'';
  const bookingStatus=workStatus?'APROBADA':stage;
  const filtered=useMemo(()=>sortWorkOrders(filterWorkOrders(rows,{status:workStatus,bookingStatus,intakeStatus})),[rows,workStatus,bookingStatus,intakeStatus]);
  const hasFilters=!!(search || stage || intakeStatus);
  const clearFilters=()=>{setSearch('');setStage('');setIntakeStatus('');};
  useEffect(()=>{
    let alive=true;setSearching(true);setLoadError('');
    const timer=setTimeout(()=>{
      const query=new URLSearchParams({sort:'priority'});
      if(search)query.set('search',search);
      if(workStatus)query.set('status',workStatus);
      if(bookingStatus)query.set('bookingStatus',bookingStatus);
      if(intakeStatus)query.set('intakeStatus',intakeStatus);
      api('/admin/orders?'+query).then(result=>{if(alive)setRows(result.orders);})
        .catch(error=>{if(alive)setLoadError(error.message);})
        .finally(()=>{if(alive)setSearching(false);});
    },search?260:0);
    return()=>{alive=false;clearTimeout(timer);};
  },[search,workStatus,bookingStatus,intakeStatus,revision,retry]);
  useEffect(()=>{if(!selectedId){setDetail(null);return;}let alive=true;api('/admin/orders/'+selectedId).then(result=>{if(alive)setDetail(result.order);}).catch(error=>{if(alive){setDetail(null);if(error.status===404)setSelectedId(null);toast(error.message,'error');}});return()=>{alive=false;};},[selectedId,revision]);
  const order=selectedId?(detail?.id===selectedId?detail:data.orders.find(item=>item.id===selectedId) || rows.find(item=>item.id===selectedId)):null;
  if(order)return <OrderDetail key={order.id} order={order} onBack={()=>setSelectedId(null)} notificationTarget={notificationTarget} openRequestId={openRequestId}/>;
  return <>
    <Heading title="Órdenes de trabajo" description="Solicitudes y trabajos activos primero, con la revisión de cada orden a la vista."><button className="btn primary" onClick={()=>setCreate(true)}><Icon name="Plus" size={18}/>Nueva orden</button></Heading>
    <section className="card order-queue-filters" aria-label="Filtros de trabajos">
      <div className="admin-filters">
        <Search value={search} onChange={setSearch} placeholder="Orden, equipo, cliente, cédula o teléfono"/>
        <label className="admin-filter-field"><span className="field-label">Estado</span><select value={stage} onChange={event=>setStage(event.target.value)} aria-label="Filtrar estado">
          <option value="">Todos los estados</option><option value="PENDIENTE">Por aprobar</option><option value="PROPUESTA">Horario propuesto</option><option value="RECIBIDO">Recibidos</option><option value="EN PROCESO">En proceso</option><option value="FINALIZADO">Finalizados / por entregar</option><option value="ENTREGADO">Entregados</option><option value="RECHAZADA">Solicitudes rechazadas</option><option value="CANCELADA">Canceladas por inasistencia</option>
        </select></label>
        <label className="admin-filter-field"><span className="field-label">Revisión inicial</span><select value={intakeStatus} onChange={event=>setIntakeStatus(event.target.value)} aria-label="Filtrar revisión inicial">
          <option value="">Todas las revisiones</option><option value="PENDIENTE">Pendiente</option><option value="EN_CURSO">En curso / parcial</option><option value="COMPLETA">Completa y compartida</option>
        </select></label>
      </div>
      <div className="order-queue-filter-footer"><span><Icon name="Settings2" size={16}/>Orden automático por prioridad</span>{hasFilters&&<button className="btn ghost small" onClick={clearFilters}><Icon name="X" size={16}/>Limpiar filtros</button>}</div>
    </section>
    <details className="admin-guide order-queue-guide"><summary><Icon name="Info" size={17}/>Prioridad y colores de los trabajos</summary><p>Primero aparecen los equipos recibidos o recogidos con revisión pendiente o parcial, después los revisados, los trabajos en proceso y los finalizados por entregar. Luego quedan las citas por recibir o recoger, las solicitudes por aprobar, los horarios propuestos y los entregados. Rechazados y cancelados por inasistencia quedan al final. Dentro de cada grupo se atiende primero la cita más antigua.</p><WorkStageLegend/><p>Una revisión está completa cuando todos los equipos tienen notas y al menos una foto compartidas con el cliente. Aparece en curso cuando ya comenzó la revisión de algún equipo y todavía falta completar o compartir alguna. Puedes combinar los filtros con la búsqueda; al volver de una orden se conservan.</p></details>
    {loadError&&<div className="alert error" role="alert"><div><p>No pudimos actualizar los resultados: {loadError}</p><button className="btn secondary small" onClick={()=>setRetry(value=>value+1)}>Reintentar búsqueda</button></div></div>}
    <div className="order-queue-results" role="status" aria-live="polite"><strong>{searching?'Actualizando trabajos…':filtered.length+' orden(es)'}</strong><span>Rechazados e inasistencias al final</span></div>
    <section className="card order-queue-table" aria-busy={searching}>{filtered.length?<OrderTable orders={filtered} openOrder={openOrder} showIntake/>:searching?<div className="order-queue-loading"><Spinner/><span>Consultando trabajos…</span></div>:hasFilters?<Empty icon="Search" title="No hay trabajos con estos filtros" description="Prueba otro estado o revisión inicial, o limpia los filtros para ver todas las órdenes."><button className="btn secondary" onClick={clearFilters}>Ver todos los trabajos</button></Empty>:<OrderTable orders={filtered} openOrder={openOrder} showIntake/>}</section>
    {create&&<CreateOrder onClose={()=>setCreate(false)} onCreated={created=>{setCreate(false);openOrder(created.id);notifyOrder(created,approvalNotice(created,data.settings),{includeTracking:true});}}/>}
  </>;
}

function CreateOrder({onClose, onCreated}) {
  const {data, mutate} = useAdmin();
  const [customer, setCustomer] = useState({firstName:'', lastName:'', document:'', phone:'', address:''}); const [matched, setMatched] = useState(false);
  const newItem = () => ({serviceId: '', device: '', brand:'', model:'', serial:'', issue:'',laborCost:0,complexity:'BASICA',estimatedDays:0,timelineNotes:''});
  const [items, setItems] = useState([newItem()]); const [date, setDate] = useState(isoDate()); const [slots, setSlots] = useState([]); const [slot, setSlot] = useState(''); const [slotLoading, setSlotLoading] = useState(false);
  const [priceConfirmed,setPriceConfirmed] = useState(false); const [paymentChannel,setPaymentChannel] = useState(''); const [delivery, setDelivery] = useState(false); const [address, setAddress] = useState(''); const [neighborhood,setNeighborhood] = useState(''); const [notes, setNotes] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const serviceIds = items.map(i => i.serviceId).filter(Boolean).join(','); const allSelected = items.every(i => i.serviceId);
  useEffect(() => {setSlot(''); if(!date || !allSelected) {setSlots([]); return;} let live = true; setSlotLoading(true); api(`/public/availability?date=${date}&serviceIds=${serviceIds}`).then(r => {if(live) setSlots(r.slots);}).catch(e => {if(live) setError(e.message);}).finally(() => {if(live) setSlotLoading(false);}); return () => {live = false;};}, [date, serviceIds, allSelected]);
  const changeDocument = document => {const normalized = document.trim().replace(/[.-]/g,'').toUpperCase(); const found = data.customers.find(c => c.document === normalized); setMatched(!!found); if(found) {setCustomer({...found,phone:phoneDisplay(found.phone)}); setAddress(found.address || '');} else {setCustomer(c => matched ? {firstName:'',lastName:'',phone:'',address:'',document} : {...c,document}); if(matched) setAddress('');}};
  const updateItem = (index, key, value) => setItems(v => v.map((item, i) => i === index ? {...item, [key]:value,...(key === 'serviceId' ? {laborCost:data.services.find(s => s.id === Number(value))?.laborCost || 0} : {})} : item));
  const submit = async e => {e.preventDefault(); setBusy(true); setError(''); try {const {order} = await mutate('/admin/orders', {customer, items: items.map(i => ({...i, serviceId:Number(i.serviceId),laborCost:Number(i.laborCost),estimatedDays:Number(i.estimatedDays)})), priceConfirmed, paymentChannel, appointmentStart: slot, bookingStatus:'APROBADA', deliveryRequested:delivery, deliveryAddress:delivery ? address : '', deliveryNeighborhood:delivery ? neighborhood.trim() : '', deliveryNotes:notes}); onCreated(order);} catch(e) {setError(e.message);} finally {setBusy(false);}};
  const duration = items.reduce((n,i) => n + Number(data.services.find(s => s.id === Number(i.serviceId))?.durationMinutes || 0),0);
  return <Modal title="Registrar orden de trabajo" onClose={onClose} wide><form onSubmit={submit} className="stack">{error && <div className="alert error">{error}</div>}<div className="form-section-title"><span>01</span><h3>Cliente</h3></div><p className="muted small-text">Ingresa su cédula. Si el cliente ya existe, sus datos se completan automáticamente.</p><div className="grid-3"><Field label="Documento"><input required value={customer.document} onChange={e => changeDocument(e.target.value)} placeholder="Número de documento"/></Field><Field label="Nombre"><input required value={customer.firstName} onChange={e => setCustomer(c => ({...c, firstName:e.target.value}))}/></Field><Field label="Apellido"><input required value={customer.lastName} onChange={e => setCustomer(c => ({...c, lastName:e.target.value}))}/></Field></div>{matched && <div className="inline-success"><Icon name="CircleCheck" size={16}/>Cliente encontrado. Puedes actualizar sus datos.</div>}<div className="grid-2"><Field label="Teléfono / WhatsApp"><input required type="tel" value={customer.phone} onChange={e => setCustomer(c => ({...c, phone:e.target.value}))}/></Field><Field label="Dirección"><input required value={customer.address} onChange={e => setCustomer(c => ({...c, address:e.target.value}))}/></Field></div><div className="form-section-title"><span>02</span><h3>Equipos y trabajos</h3></div>{items.map((item,index) => <div className="item-editor" key={index}><div className="section-title"><h4>Equipo {index+1}</h4>{items.length > 1 && <button type="button" className="btn ghost small" onClick={() => setItems(v => v.filter((_,i) => i !== index))}><Icon name="Trash2" size={16}/>Quitar</button>}</div><div className="grid-2"><Field label="Tipo de equipo"><input required value={item.device} onChange={e => updateItem(index,'device',e.target.value)} placeholder="Consola, control, computador…"/></Field><Field label="Servicio"><select required value={item.serviceId} onChange={e => updateItem(index,'serviceId',e.target.value)}><option value="">Selecciona un servicio</option>{data.services.filter(s => s.active).map(s => <option key={s.id} value={s.id}>{s.name} · {s.durationMinutes} min</option>)}</select></Field></div><div className="grid-3"><Field label="Marca"><input value={item.brand} onChange={e => updateItem(index,'brand',e.target.value)}/></Field><Field label="Modelo"><input value={item.model} onChange={e => updateItem(index,'model',e.target.value)}/></Field><Field label="Serial (opcional)"><input value={item.serial} onChange={e => updateItem(index,'serial',e.target.value)}/></Field></div><div className="grid-3"><Field label="Complejidad"><select value={item.complexity} onChange={e => updateItem(index,'complexity',e.target.value)}>{COMPLEXITIES.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></Field><Field label="Plazo estimado (días)" hint="0 = el mismo día. Se ajusta según revisión y repuestos."><input type="number" min="0" max="90" step="1" required value={item.estimatedDays} onChange={e => updateItem(index,'estimatedDays',e.target.value)}/></Field><Field label="Mano de obra (COP)"><input type="number" min="0" step="1" required value={item.laborCost} onChange={e => updateItem(index,'laborCost',e.target.value)}/></Field></div><Field label="Condiciones del plazo"><textarea maxLength={700} rows={2} value={item.timelineNotes} onChange={e => updateItem(index,'timelineNotes',e.target.value)} placeholder="Ej. Reparación sin afán; confirmar plazo después de revisar."/></Field><Field label="Falla o trabajo solicitado"><textarea required rows={2} value={item.issue} onChange={e => updateItem(index,'issue',e.target.value)} placeholder="Describe lo que presenta el equipo…"/></Field></div>)}<button type="button" className="btn secondary add-item-btn" onClick={() => setItems(v => [...v,newItem()])}><Icon name="Plus" size={17}/>Agregar otro equipo</button>{!data.services.some(s => s.active) && <div className="alert">Crea al menos un servicio activo en el apartado Servicios para poder registrar trabajos.</div>}<div className="form-section-title"><span>03</span><h3>Cita y entrega</h3></div><div className="grid-2"><Field label="Día"><input required type="date" min={isoDate()} value={date} onChange={e => setDate(e.target.value)}/></Field><Field label="Hora disponible" hint={duration ? `Duración estimada total: ${duration} minutos` : 'Selecciona los servicios para consultar los bloques.'}>{slotLoading ? <Spinner/> : <select required value={slot} onChange={e => setSlot(e.target.value)} disabled={!allSelected}><option value="">{slots.length ? 'Selecciona un bloque' : 'Sin bloques disponibles'}</option>{slots.map(s => <option key={s.start} value={s.start}>{s.label}</option>)}</select>}</Field></div><label className="check-line"><input type="checkbox" checked={delivery} onChange={e => setDelivery(e.target.checked)}/>Domicilio de ida y vuelta · {money(data.settings?.deliveryFee)}</label>{delivery && <><div className="alert">Solo Villa Ejemplo urbana. No incluye veredas, afueras ni Barrio Ejemplo.</div><div className="grid-2"><Field label="Dirección del domicilio"><input required maxLength={250} value={address} onChange={e => setAddress(e.target.value)}/></Field><Field label="Barrio del domicilio"><input required aria-label="Barrio del domicilio" maxLength={120} value={neighborhood} onChange={e=>setNeighborhood(e.target.value)} placeholder="Ej. Santa Rita"/></Field></div></>}<Field label="Observaciones de la entrega"><textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)}/></Field><Field label="Forma de pago acordada"><select required value={paymentChannel} onChange={e=>setPaymentChannel(e.target.value)}><option value="">Selecciona una forma de pago</option><option value="CASH">Efectivo al recibir el equipo</option><option value="KEY">Llave / QR · {data.settings.paymentKey}</option><option value="LINK">Link de pago · +{data.settings.paymentSurchargePercent ?? 5}%</option></select></Field><label className="check-line"><input type="checkbox" checked={priceConfirmed} onChange={e => setPriceConfirmed(e.target.checked)}/>Confirmar precio para el cliente (opcional) · {money(totalWithChannel(Math.max(Number(data.settings.diagnosticFee),items.reduce((n,i) => n+Number(i.laborCost),0))+(delivery ? Number(data.settings.deliveryFee) : 0),paymentChannel,data.settings.paymentSurchargePercent))}</label><div className="alert">Revisión: {money(data.settings?.diagnosticFee)}, abonable al total del trabajo. El cliente puede pagar en efectivo al recibir el equipo, a la llave / QR {data.settings?.paymentKey} o por link de pago. Para llave, QR o link de pago, debe enviar el pantallazo al WhatsApp del negocio para su verificación. Si no confirmas el precio, solo se puede recibir el abono de revisión. El bloque de agenda es independiente del plazo aproximado de reparación.</div><FormActions busy={busy} disabled={!slot || !paymentChannel} onCancel={onClose} label="Crear orden confirmada"/></form></Modal>;
}

function OrderDetail({order, onBack, notificationTarget, openRequestId}) {
  const {data, mutate, refresh, toast, notifyOrder} = useAdmin();
  const editableItems = source => source.map(i => ({...i,complexity:i.complexity || 'BASICA',estimatedDays:i.estimatedDays ?? 0,timelineNotes:i.timelineNotes || '',partLines:(i.partLines || []).map(p => ({...p}))}));
  const appointmentTitleRef=useRef(null),tabsRef=useRef(null),invalidTargetRef=useRef(null);
  const [section,setSection]=useState(()=>sectionForHash(window.location.hash));
  const selectSection=value=>{setSection(value);requestAnimationFrame(()=>tabsRef.current?.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}));};
  useEffect(()=>{const followHash=()=>{setSection(sectionForHash(window.location.hash));};window.addEventListener('hashchange',followHash);return()=>window.removeEventListener('hashchange',followHash);},[]);
  const revealInvalidField=event=>{event.preventDefault();if(invalidTargetRef.current)return;const field=event.target;invalidTargetRef.current=field;const panel=field.closest('[role=tabpanel]');if(panel?.hidden)setSection(panel.id.endsWith('-notes')?'notes':'work');const disclosure=field.closest('details');if(disclosure)disclosure.open=true;const label=field.getAttribute('aria-label') || field.closest('label')?.querySelector('.field-label')?.textContent || 'campo señalado';setStatusError(`Revisa ${label.toLowerCase()}: ${field.validationMessage || 'completa un valor válido antes de guardar.'}`);requestAnimationFrame(()=>{field.focus();field.scrollIntoView({block:'center',behavior:'auto'});invalidTargetRef.current=null;});};
  useEffect(()=>{
    if(notificationTarget?.entityId!==order.id || !['appointment_reminder','attendance_due','appointment_confirmed','appointment_rescheduled'].includes(notificationTarget?.type))return;
    setSection('overview');
    const frame=requestAnimationFrame(()=>{appointmentTitleRef.current?.scrollIntoView({behavior:'smooth',block:'start'});appointmentTitleRef.current?.focus({preventScroll:true});});return()=>cancelAnimationFrame(frame);
  },[order.id,openRequestId]);
  const [items, setItems] = useState(() => editableItems(order.items));
  const [paymentChannel,setPaymentChannel] = useState(order.paymentChannel || 'KEY');
  const [priceConfirmed,setPriceConfirmed] = useState(!!order.priceConfirmed);
  const [priceChangeReason,setPriceChangeReason] = useState('');
  const [publicNotes,setPublicNotes] = useState(''), [internalNotes,setInternalNotes] = useState('');
  const [busy,setBusy] = useState(false), [statusError,setStatusError] = useState('');
  const [reviewItemId,setReviewItemId] = useState(null), [startWithoutDeposit,setStartWithoutDeposit] = useState(false);
  const [paymentModal,setPaymentModal] = useState(false), [booking,setBooking] = useState(null);
  const [warrantyCreate,setWarrantyCreate]=useState(false),[warrantyEditing,setWarrantyEditing]=useState(null);
  const [extendTime,setExtendTime] = useState(false), [addingItems,setAddingItems] = useState(false), [deleting,setDeleting] = useState(false);
  const [files,setFiles] = useState([]), [caption,setCaption] = useState(''), [visible,setVisible] = useState(true);
  const [uploadBusy,setUploadBusy] = useState(false), [evidencePreview,setEvidencePreview] = useState(null);
  const [evidenceAction,setEvidenceAction]=useState(null);
  useEffect(() => {
    setItems(editableItems(order.items));setPriceConfirmed(!!order.priceConfirmed);setPaymentChannel(order.paymentChannel || 'KEY');
    setPublicNotes(order.publicNotes || '');setInternalNotes(order.internalNotes || '');setPriceChangeReason('');
  }, [order.id,order.updatedAt,order.status,order.priceConfirmed]);
  const updateItem = (index,key,value) => setItems(v => v.map((item,i) => i===index ? {...item,[key]:value} : item));
  const addPart = (index,id) => {
    const part=data.inventory.find(p => p.id===Number(id));if(!part)return;
    const existing=items[index].partLines.find(p => p.inventoryId===part.id);
    updateItem(index,'partLines',existing ? items[index].partLines.map(p => p.inventoryId===part.id ? {...p,quantity:Number(p.quantity)+1} : p) : [...items[index].partLines,{inventoryId:part.id,name:part.name,quantity:1,unitCost:part.cost,unitPrice:part.price}]);
  };
  const updatePart = (index,partIndex,key,value) => updateItem(index,'partLines',items[index].partLines.map((p,j) => j===partIndex ? {...p,[key]:value} : p));
  const cancelledAppointment=order.bookingStatus==='CANCELADA';
  const locked=order.status==='ENTREGADO', canAddItems=!cancelledAppointment && ['RECIBIDO','EN PROCESO'].includes(order.status);
  const activeWarrantyCycles=getActiveWarranties(order);
  const warrantyReopened=locked && activeWarrantyCycles.length>0;
  const editingDisabled=locked || cancelledAppointment;
  const quote=totalWithChannel(Math.max(Number(order.diagnosticFee || 0),items.reduce((n,i)=>n+itemAmount(i),0))+Number(order.deliveryFee || 0),paymentChannel,order.paymentSurchargePercent ?? data.settings.paymentSurchargePercent);
  const amountChanged=quote!==Number(order.total);
  const priceChanged=amountChanged || priceConfirmed!==!!order.priceConfirmed;
  const reasonRequired=!locked && priceChanged && (!!order.priceConfirmed || quote<Number(order.paid));
  const finalizationReasonRequired=order.status==='EN PROCESO' && !order.priceConfirmed && quote<Number(order.paid);
  const reasonReady=!reasonRequired || !!priceChangeReason.trim();
  const statusReasonReady=reasonReady && (!finalizationReasonRequired || !!priceChangeReason.trim());
  const previewInitial=totalWithChannel(Number(order.diagnosticFee || 0),paymentChannel,order.paymentSurchargePercent ?? data.settings.paymentSurchargePercent);
  const reviewsComplete=order.items.length>0 && order.items.every(intakeReady);
  const reviewItem=order.items.find(item=>item.id===reviewItemId);
  const next=WORK_STATUSES[WORK_STATUSES.indexOf(order.status)+1];
  const finalStatus=['FINALIZADO','ENTREGADO'].includes(order.status);
  const knownTotal=order.priceConfirmed || finalStatus;
  const savedPaymentLimit=Math.max(0,Number(knownTotal?order.total:reviewPayable(order))-Number(order.paid || 0));
  const deliveryBalance=Number.isFinite(quote)?Math.max(0,quote-Number(order.paid || 0)):null;
  const latePayment=locked && savedPaymentLimit>0;
  const openPayment=()=>setPaymentModal({initialAmount:finalStatus?savedPaymentLimit:undefined});
  const unsavedChanges=hasWorkItemChanges(items,order.items) || publicNotes!==(order.publicNotes || '') || internalNotes!==(order.internalNotes || '') || priceConfirmed!==!!order.priceConfirmed || paymentChannel!==(order.paymentChannel || 'KEY');
  const payload=()=>({publicNotes,internalNotes,priceConfirmed,paymentChannel,priceChangeReason:priceChangeReason.trim(),items:items.map(i=>({id:i.id,laborCost:Number(i.laborCost),warrantyDays:Number(i.warrantyDays),complexity:i.complexity,estimatedDays:Number(i.estimatedDays),timelineNotes:i.timelineNotes || '',notes:i.notes || '',partLines:i.partLines.map(p=>({...p,quantity:Number(p.quantity),unitCost:Number(p.unitCost),unitPrice:Number(p.unitPrice)}))}))});
  const save=async event=>{
    event?.preventDefault();if(cancelledAppointment)return;if(!reasonReady){setStatusError('Escribe el motivo del cambio de precio antes de guardar.');return;}
    setBusy(true);setStatusError('');
    try{
      const {order:updated}=await mutate(`/admin/orders/${order.id}`,payload(),'PATCH');toast('Trabajo y valores guardados');
      const notices=[];
      if(priceChanged && (order.priceConfirmed || updated.priceConfirmed))notices.push(priceChangeNotice(order,updated,priceChangeReason.trim()));
      if(publicNotes!==(order.publicNotes || ''))notices.push(`*Nota del trabajo*\n${clientExcerpt(publicNotes) || 'Actualizamos las observaciones del trabajo.'}`);
      if(notices.length)notifyOrder(updated,notices.join('\n\n'));
    }catch(error){setStatusError(error.message);}finally{setBusy(false);}
  };
  const changeStatus=async(status,authorization={})=>{
    if(status==='ENTREGADO' && (deliveryBalance===null || deliveryBalance>0)){const error=new Error(deliveryBalance===null?'Revisa los valores del trabajo antes de entregar.':`Registra el saldo de ${money(deliveryBalance)} antes de entregar.`);setStatusError(error.message);throw error;}
    if(!reasonReady || (status==='FINALIZADO' && !statusReasonReady)){const error=new Error('Escribe el motivo del ajuste de precio antes de finalizar o actualizar el estado.');setStatusError(error.message);throw error;}
    setBusy(true);setStatusError('');
    try{
      const {order:updated}=await mutate(`/admin/orders/${order.id}`,{...payload(),status,...authorization},'PATCH');toast(`Estado actualizado: ${status}`);
      const update=priceChanged && (order.priceConfirmed || updated.priceConfirmed) ? status==='EN PROCESO'?priceChangeNotice(order,updated,priceChangeReason.trim()):`*Ajuste del valor*\n${order.priceConfirmed?`Total anterior: ${money(order.total)}\n`:''}${priceChangeReason.trim()?`Motivo: ${clientExcerpt(priceChangeReason)}`:'El valor final se confirmó al terminar.'}` : '';
      const statusNotice=status==='EN PROCESO'?startNotice(updated):status==='FINALIZADO'?finishNotice(updated):status==='ENTREGADO'?deliveredNotice(updated,data.settings):receiptNotice(updated);
      notifyOrder(updated,[statusNotice,update].filter(Boolean).join('\n\n'));return updated;
    }catch(error){setStatusError(error.message);throw error;}finally{setBusy(false);}
  };
  const upload=async event=>{
    event.preventDefault();
    if(cancelledAppointment)return;
    if(unsavedChanges || busy){toast('Guarda primero el trabajo y el precio para conservar los cambios antes de subir fotos.','error');return;}
    setUploadBusy(true);
    try{const body=new FormData();files.forEach(file=>body.append('photos',file));body.append('caption',caption);body.append('visible',String(visible));const {order:updated}=await mutate(`/admin/orders/${order.id}/evidence`,body);toast('Evidencias guardadas');setFiles([]);setCaption('');event.target.reset();if(visible)notifyOrder(updated,`*Nuevas fotos de tu trabajo*\n${clientExcerpt(caption) || 'Publicamos las evidencias del avance.'}\nPuedes verlas en el seguimiento.`);}catch{}finally{setUploadBusy(false);}
  };
  const startPreview={...order,paymentChannel,diagnosticPaymentTotal:previewInitial,priceConfirmed,total:quote,balance:Math.max(0,quote-Number(order.paid)),credit:Math.max(0,Number(order.paid)-quote)};
  const credit=Number(order.credit ?? Math.max(0,Number(order.paid)-Number(order.total)));
  const statusBlocked=busy || cancelledAppointment || (next==='ENTREGADO' && (deliveryBalance===null || deliveryBalance>0)) || !reasonReady || (next==='FINALIZADO' && !statusReasonReady) || (['EN PROCESO','FINALIZADO'].includes(next) && (!reviewsComplete || order.bookingStatus!=='APROBADA'));
  return <>
    <button className="btn ghost back-link" onClick={onBack}><Icon name="ArrowLeft" size={17}/>Todas las órdenes</button>
    <Heading eyebrow={warrantyReopened?'ORDEN CON GARANTÍA ACTIVA':'ORDEN DE TRABAJO'} title={order.number} description={`${nameOf(order.customer)} · Registrada el ${dateTime(order.createdAt)}`}>
      <WhatsAppLink phone={order.customer.phone} text={orderMessage(order,data.settings,statusNotice(order))}>Avisar estado</WhatsAppLink><WhatsAppLink phone={order.customer.phone} text={orderMessage(order,data.settings,'Consulta tu orden y sus evidencias aquí.',{includeTracking:true})}>Compartir seguimiento</WhatsAppLink>
      {canAddItems && <button className="btn primary" disabled={busy || uploadBusy || unsavedChanges || order.items.length>=20} onClick={()=>setAddingItems(true)}><Icon name="Plus" size={18}/>Agregar equipo o trabajo</button>}
      {locked && <><button className="btn secondary" onClick={()=>setWarrantyCreate(true)}><Icon name="ShieldCheck" size={18}/>Registrar garantía</button><a className="btn primary" href={`/api/admin/orders/${order.id}/invoice`} target="_blank" rel="noopener noreferrer"><Icon name="Download" size={18}/>Comprobante PDF</a><WhatsAppLink phone={order.customer.phone} text={reviewInvitation(order,data.settings)}>Invitar a reseñar</WhatsAppLink></>}
    </Heading>
    <section className="order-overview" aria-label="Resumen de la orden">
      <div><span>{warrantyReopened?'Estado del trabajo original':'Estado'}</span><Status value={cancelledAppointment?'CITA CANCELADA':order.status}/><small>{warrantyReopened?'Garantía activa · continúa en su nuevo ciclo':'Cita '+order.bookingStatus.toLowerCase()}</small></div>
      <div><span>{warrantyReopened?'Cita del trabajo original':'Bloque de agenda'}</span><strong>{cancelledAppointment?'Sin reserva':dateTime(order.appointmentStart)}</strong><small>{cancelledAppointment?`Cita anterior: ${dateTime(order.appointmentStart)}`:`${orderDuration(order)} minutos · ${order.items.length} equipo(s)`}</small></div>
      <div><span>{warrantyReopened?'Total del trabajo original':['FINALIZADO','ENTREGADO'].includes(order.status)?'Total final':order.priceConfirmed?'Total confirmado':'Precio por confirmar'}</span><strong>{knownTotal?money(order.total):'Pendiente de revisión'}</strong><small>Abonado: {money(order.paid)}{knownTotal?` · Saldo: ${money(Math.max(0,Number(order.balance)))}`:''}</small></div>
    </section>
    <div ref={tabsRef} className="order-tabs-anchor"><WorkspaceTabs id="work-order" label="Secciones de la orden" tabs={WORK_TABS.map(tab=>tab.id==='evidence'?{...tab,count:order.evidence?.length}:tab)} value={section} onChange={selectSection}/></div>
    {unsavedChanges && <div className="workspace-edit-bar" role="status"><span><Icon name="Save" size={18}/>Tienes cambios sin guardar. Puedes cambiar de pestaña sin perderlos.</span><button type="submit" form="work-order-editor" className="btn primary small" disabled={busy || cancelledAppointment || !reasonReady}>{busy?'Guardando…':'Guardar cambios'}</button></div>}
    {statusError && section!=='overview' && <div className="alert error" role="alert">{statusError}</div>}
    <WorkspacePanel id="work-order" name="overview" active={section==='overview'}>
    {locked&&activeWarrantyCycles.length>0&&<section className="alert warranty-active-order" aria-label="Atención de garantía activa"><Icon name="ShieldCheck" size={21}/><div><strong>Atención reabierta en garantía</strong><p>Hay {activeWarrantyCycles.length} ciclo(s) activo(s). Continúa con la nueva recepción, revisión y trabajo de cada equipo. La cuenta y la entrega del trabajo original se conservan.</p><div className="heading-actions">{activeWarrantyCycles.map(entry=><button type="button" className="btn secondary small" key={entry.id} onClick={()=>setWarrantyEditing(entry)}>Gestionar {entry.reference || 'GAR-'+entry.id} · {entry.itemCode || order.items.find(item=>item.id===entry.itemId)?.code}</button>)}</div></div></section>}
    {!canAddItems && <div className="alert order-closed-notice"><Icon name="Info" size={19}/>{warrantyReopened?'El trabajo original está entregado y su cuenta se conserva. La atención actual continúa en cada ciclo de garantía indicado arriba.':cancelledAppointment?'La cita se canceló por inasistencia y ya no ocupa la agenda. Esta orden queda en consulta; sus equipos, valores, pagos y registros se conservan. El cliente puede reabrirla desde el seguimiento y solicitar otro horario para volver a habilitar la edición.':`El trabajo de esta orden ya está ${order.status.toLowerCase()}. Para recibir otro equipo o trabajo, registra una nueva orden y reserva una nueva cita.`}</div>}
      <div className="order-layout work-order-overview"><div className="order-primary">
      <section id="order-progress" className="card order-status-card">
        <div><h2>{warrantyReopened?'Estado del trabajo original':'Estado y siguiente paso'}</h2><p className="muted">{warrantyReopened?'La entrega y los valores del trabajo anterior se conservan. Registra la nueva revisión y el avance desde su ciclo de garantía.':cancelledAppointment?'Espera una nueva solicitud de horario del cliente para volver a aprobar la cita.':locked?'Entrega registrada. Los valores y repuestos están cerrados.':`El siguiente paso es ${next?.toLowerCase() || 'completar el trabajo'}.`}</p>
          {order.status==='RECIBIDO' && !cancelledAppointment && <div className="start-checklist"><p><Icon name={reviewsComplete?'CircleCheck':'CircleAlert'} size={18}/>{reviewsComplete?'Revisión inicial publicada para todos los equipos.':'Publica notas y fotos de la revisión inicial de cada equipo antes de iniciar.'}</p><p><Icon name={Number(order.paid)>=previewInitial?'CircleCheck':'CircleAlert'} size={18}/>{Number(order.paid)>=previewInitial?`Abono inicial verificado: ${money(order.paid)}.`:`Revisión pendiente de pago: ${money(Math.max(0,previewInitial-Number(order.paid)))}. Registra el pago o autoriza el inicio sin completarlo.`}</p>{order.bookingStatus!=='APROBADA' && <p>Aprueba la cita antes de iniciar el trabajo.</p>}</div>}
          {order.status==='EN PROCESO' && !reviewsComplete && <p className="alert">Hay equipos con revisión inicial pendiente. Publica sus notas y fotos antes de finalizar la orden.</p>}
          {order.status==='FINALIZADO' && <p className="small-text">Agenda liberada desde {dateTime(order.finalizedAt || order.updatedAt)}. Recogida dentro de 30 días{order.pickupDeadline?`, hasta ${dateTime(order.pickupDeadline)}`:''}. Puedes corregir el importe antes de entregar; indica el motivo y avisa al cliente.</p>}
          {next==='ENTREGADO' && deliveryBalance>0 && <div className="alert warning"><Icon name="Wallet" size={19}/><div><strong>Registra el saldo de {money(deliveryBalance)} antes de entregar.</strong><p>{unsavedChanges?'Guarda primero los cambios del trabajo y del precio; después registra el pago del saldo actualizado.':'Verifica el pago recibido y regístralo. La entrega se habilita cuando el saldo queda cubierto.'}</p><button type="button" className="btn secondary small" disabled={busy || unsavedChanges || order.bookingStatus!=='APROBADA'} onClick={openPayment}>Registrar pago del saldo</button></div></div>}
          {next==='ENTREGADO' && deliveryBalance===null && <p className="alert error">Revisa los valores del trabajo antes de entregar.</p>}
          {latePayment && <p className="alert warning">Esta orden ya fue entregada y aún tiene {money(savedPaymentLimit)} pendientes de registrar. Usa “Registrar saldo omitido” en Cuenta y pagos para completar el pago recibido.</p>}
          {order.startWithoutDeposit && <details className="order-extra-details"><summary>Inicio autorizado sin completar el abono</summary><p>{order.startWithoutDepositReason}</p><small>{dateTime(order.startWithoutDepositAt)} · La autorización no registra un pago.</small></details>}
          {statusError && <div className="alert error" role="alert">{statusError}</div>}
        </div>
        {next && !cancelledAppointment && <button className="btn primary" disabled={statusBlocked} onClick={()=>{if(next==='EN PROCESO' && Number(order.paid)<previewInitial)setStartWithoutDeposit(true);else changeStatus(next).catch(()=>{});}}><Icon name={next==='ENTREGADO'?'PackageCheck':'ArrowRight'} size={17}/>{next==='EN PROCESO' && Number(order.paid)<previewInitial?'Autorizar inicio sin abono':`Marcar ${next.toLowerCase()}`}</button>}
      </section>
    {warrantyReopened&&<p className="muted small-text">Etapas del trabajo original. La garantía tiene su propio seguimiento.</p>}
    <div className="order-stepper" aria-label={warrantyReopened?'Etapas del trabajo original':'Etapas del trabajo'}>{WORK_STATUSES.map((s,index)=><div key={s} className={WORK_STATUSES.indexOf(order.status)>=index?'completed':''}><span>{WORK_STATUSES.indexOf(order.status)>index?<Icon name="Check" size={16}/>:index+1}</span><strong>{s}</strong></div>)}</div>
      {locked && <section className="card order-warranty-card" aria-label="Garantías de este trabajo">
        <div className="section-title"><h2>Garantías de este trabajo</h2><Icon name="ShieldCheck" size={20}/></div>
        <p className="muted small-text">Registra una falla relacionada con el servicio realizado. El plazo se valida por equipo desde la entrega; los pagos y la orden entregada se conservan.</p>
        {(order.warranties || []).map(entry=><article className="order-warranty-entry" key={entry.id}><div><strong>{order.items.find(item=>item.id===entry.itemId)?.code || 'Equipo de esta orden'}</strong><WarrantyWorkflowBadge warranty={entry}/></div><small className="muted">{entry.reference || 'GAR-'+entry.id} · Registrada el {dateOnly(entry.createdAt)}</small><p>{entry.description}</p>{entry.resolution&&<p className="muted">Resultado: {entry.resolution}</p>}<button className="btn secondary small" onClick={()=>setWarrantyEditing(entry)}>Gestionar garantía</button></article>)}
        {!(order.warranties || []).length && <p className="muted small-text">Esta orden todavía no tiene solicitudes de garantía.</p>}
        <button className="btn secondary" onClick={()=>setWarrantyCreate(true)}><Icon name="Plus" size={17}/>Registrar garantía de esta orden</button>
      </section>}
      <InitialReviews order={order} original={warrantyReopened} onOpen={setReviewItemId} disabled={busy || uploadBusy || unsavedChanges}/>
      </div><aside className="order-aside">
      <section id="order-appointment" className="card"><div className="section-title"><h2 ref={appointmentTitleRef} tabIndex={-1}>{warrantyReopened?'Cita del trabajo original':order.deliveryRequested?'Recogida y domicilio':'Cita y asistencia'}</h2><Icon name="CalendarDays" size={19}/></div><Status value={order.bookingStatus}/><p><strong>{cancelledAppointment?'Cita anterior: ':''}{dateTime(order.appointmentStart)}</strong></p><p className="muted small-text">{warrantyReopened?'Cita histórica. Coordina la nueva recepción desde la atención de garantía.':cancelledAppointment?'Este bloque ya está liberado.':`Bloque acordado: ${orderDuration(order)} minutos · Fin: ${dateTime(order.appointmentEnd)}`}</p>
        <AppointmentManagement order={order} settings={data.settings} mutate={mutate} refresh={refresh} toast={toast} notifyOrder={notifyOrder} disabled={busy || uploadBusy || unsavedChanges}/>
        {order.finalizedAt && <div className="finalization-summary"><Badge tone="success">Agenda liberada</Badge><p><strong>Finalización real:</strong> {dateTime(order.finalizedAt)}</p>{order.agendaEnd && (new Date(order.agendaEnd).getTime()<=new Date(order.appointmentStart).getTime()?<p>Todo el bloque reservado quedó disponible.</p>:<p><strong>Ocupación de agenda hasta:</strong> {dateTime(order.agendaEnd)}</p>)}<p><strong>Recoger dentro de 30 días:</strong> {order.pickupDeadline?dateTime(order.pickupDeadline):'desde la finalización'}.</p></div>}
        {order.bookingStatus==='APROBADA' && canAddItems && <div className="stack"><button className="btn secondary full-width" disabled={busy || unsavedChanges} onClick={()=>setExtendTime(true)}><Icon name="Clock" size={20}/>Ampliar tiempo</button>{unsavedChanges && <p className="muted small-text">Guarda los cambios antes de ampliar el tiempo.</p>}</div>}
        {order.deliveryRequested?<DeliveryLocation address={order.deliveryAddress} neighborhood={order.deliveryNeighborhood} notes={order.deliveryNotes}/>:<div className="issue-box"><small>PUNTO DE ENCUENTRO CON CITA</small><p>{data.settings.meetingPoint}</p>{order.deliveryNotes && <p className="muted">{order.deliveryNotes}</p>}</div>}
        {order.status==='RECIBIDO' && !cancelledAppointment && <div className="stack">{order.bookingStatus!=='APROBADA' && <button className="btn secondary small" disabled={busy || unsavedChanges} onClick={()=>setBooking({order,action:'approve'})}>Aprobar cita</button>}<button className="btn secondary small" disabled={busy || unsavedChanges} onClick={()=>setBooking({order,action:'propose'})}>Proponer otra fecha</button>{order.bookingStatus!=='RECHAZADA' && <button className="btn ghost small" disabled={busy || unsavedChanges} onClick={()=>setBooking({order,action:'reject'})}>Rechazar solicitud</button>}</div>}
      </section>
      <section className="card"><div className="section-title"><h2>Cliente</h2><Icon name="UserRound" size={19}/></div><h3>{nameOf(order.customer)}</h3><dl className="detail-dl"><dt>Documento</dt><dd>{order.customer.document}</dd><dt>Teléfono</dt><dd>{phoneDisplay(order.customer.phone)}</dd><dt>Dirección</dt><dd>{order.customer.address || 'No registrada'}</dd></dl></section>
      </aside></div>
    </WorkspacePanel>
    <form id="work-order-editor" className="work-order-editor" onSubmit={save} onInvalidCapture={revealInvalidField}>
      <WorkspacePanel id="work-order" name="work" active={section==='work'} className="stack">
        <section id="order-work" className="card"><div className="section-title"><h2>{warrantyReopened?'Equipos y valores del trabajo original':'Equipos y valores del trabajo'}</h2><span className="muted">{items.length} equipo(s)</span></div>
          <p className="muted small-text order-section-help">{warrantyReopened?'Consulta los equipos, repuestos y valores del trabajo original. Registra la nueva revisión, las notas y el resultado en el ciclo de garantía.':'Abre un equipo para registrar su trabajo, repuestos y garantía. Los valores sin confirmar son internos; el cliente recibe el total confirmado al finalizar.'}</p>
          {canAddItems && <div className="order-add-equipment"><button type="button" className="btn secondary" disabled={busy || uploadBusy || unsavedChanges} onClick={()=>setAddingItems(true)}><Icon name="Plus" size={18}/>Agregar equipo o trabajo</button><p className="muted small-text">Se conserva el número de orden y el bloque reservado.{unsavedChanges?' Guarda los cambios pendientes antes de agregar.':' Si necesitas más tiempo, amplíalo desde Cita y entrega.'}</p></div>}
          {items.map((item,index)=><details className="order-item order-item-disclosure" key={item.id} open={items.length===1?true:undefined}>
            <summary className="order-item-header"><span className="device-icon"><Icon name="Gamepad2" size={24}/></span><div><h3>{item.device} {item.brand} {item.model}</h3><div className="item-meta"><code>{item.code}</code><span>{item.serviceName}</span>{item.serial && <span>Serial: {item.serial}</span>}</div></div><strong>{money(itemAmount(item))}</strong><Icon name="ChevronDown" size={18}/></summary>
            <div className="order-item-body"><div className="issue-box"><small>FALLA / SOLICITUD</small><p>{item.issue}</p></div>
              <div className="grid-2"><Field label="Mano de obra (COP)"><input type="number" min="0" step="1" required disabled={editingDisabled} value={item.laborCost} onChange={e=>updateItem(index,'laborCost',e.target.value)}/></Field><Field label="Garantía de este trabajo (días)"><input type="number" min="0" max="3650" step="1" required disabled={editingDisabled} value={item.warrantyDays} onChange={e=>updateItem(index,'warrantyDays',e.target.value)}/></Field></div>
              <div className="grid-2"><Field label="Complejidad"><select disabled={editingDisabled} value={item.complexity} onChange={e=>updateItem(index,'complexity',e.target.value)}>{COMPLEXITIES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></Field><Field label="Plazo estimado (días)" hint="0 = el mismo día. Estimación sujeta a revisión y repuestos."><input type="number" min="0" max="90" step="1" required disabled={editingDisabled} value={item.estimatedDays} onChange={e=>updateItem(index,'estimatedDays',e.target.value)}/></Field></div>
              <Field label="Condiciones del plazo"><textarea disabled={editingDisabled} maxLength={700} rows={2} value={item.timelineNotes} onChange={e=>updateItem(index,'timelineNotes',e.target.value)}/></Field>
              <Field label="Trabajo realizado / observación del equipo"><textarea rows={2} value={item.notes || ''} disabled={editingDisabled} onChange={e=>updateItem(index,'notes',e.target.value)}/></Field>
              <div className="parts-header"><h4>Repuestos utilizados</h4>{!editingDisabled && <select aria-label={`Agregar repuesto a ${item.code}`} value="" onChange={e=>addPart(index,e.target.value)}><option value="">+ Agregar del inventario</option>{data.inventory.map(p=><option key={p.id} value={p.id}>{p.name} · {inventoryAvailabilityText(p)}</option>)}</select>}</div>
              {item.partLines.length?<div className="table-wrap"><table className="data-table parts-table"><thead><tr><th>Repuesto</th><th>Cantidad</th><th>Costo / ud.</th><th>Venta / ud.</th><th>Subtotal</th><th/></tr></thead><tbody>{item.partLines.map((p,j)=><tr key={j}><td>{p.name}<small className="table-sub">{inventoryAvailabilityText(data.inventory.find(x=>x.id===p.inventoryId))}</small></td><td><input type="number" aria-label={`Cantidad de ${p.name}`} min="1" step="1" required disabled={editingDisabled} value={p.quantity} onChange={e=>updatePart(index,j,'quantity',e.target.value)}/></td><td><input type="number" aria-label={`Costo de ${p.name}`} title="Costo congelado desde inventario al asignar" readOnly value={p.unitCost}/></td><td><input type="number" aria-label={`Precio de ${p.name}`} min="0" step="1" required disabled={editingDisabled} value={p.unitPrice} onChange={e=>updatePart(index,j,'unitPrice',e.target.value)}/></td><td>{money(Number(p.quantity)*Number(p.unitPrice))}</td><td>{!editingDisabled && <button type="button" className="btn ghost small" aria-label={`Quitar ${p.name}`} onClick={()=>updateItem(index,'partLines',item.partLines.filter((_,k)=>k!==j))}><Icon name="Trash2" size={20}/>Quitar repuesto</button>}</td></tr>)}</tbody></table></div>:<p className="muted small-text">Sin repuestos asignados.</p>}
            </div>
          </details>)}
        </section>
        <section className="card order-price-editor"><div className="section-title"><h2>Confirmación del precio</h2><Icon name="Wallet" size={20}/></div>
          <div className="account-row"><span>Total calculado{unsavedChanges?' con los cambios pendientes':''}</span><strong>{money(quote)}</strong></div>
          <label className="check-line"><input type="checkbox" disabled={editingDisabled || order.status==='FINALIZADO'} checked={priceConfirmed || finalStatus} onChange={e=>setPriceConfirmed(e.target.checked)}/>Precio confirmado para el cliente</label>
          <p className="muted small-text">{finalStatus?'El valor final del trabajo está confirmado. Registra los pagos pendientes desde Cuenta y pagos.':priceConfirmed?'Al guardar, el total confirmado aparece en el seguimiento. Una reducción o un aumento requiere explicar el motivo y prepara un aviso por WhatsApp.':'El total queda pendiente hasta confirmarlo o finalizar. Mientras tanto, solo se recibe el abono de revisión.'}</p>
          {!editingDisabled && <Field label="Motivo del ajuste de precio" hint={reasonRequired?'Obligatorio: cambia un precio informado o ajustas un total inferior a los pagos. El motivo se guarda en el historial y el aviso.':finalizationReasonRequired?'Para finalizar, explica por qué el total quedará por debajo de los pagos recibidos. Puedes guardar anotaciones sin cambiar el precio.':'Escribe el motivo si corriges un importe que ya fue confirmado.'}><textarea rows={2} maxLength={2000} required={reasonRequired} value={priceChangeReason} onChange={e=>setPriceChangeReason(e.target.value)} placeholder="Ej. Se redujo el valor porque un trabajo no pudo completarse."/></Field>}
          {quote<Number(order.paid) && <div className="alert">Los pagos superan el nuevo total en {money(Number(order.paid)-quote)}. Se registra saldo a favor para coordinar la diferencia con el cliente; no se registra una devolución automática.</div>}
          <div className="save-row"><p className="muted small-text">{editingDisabled?'Consulta los valores guardados. La edición está cerrada para esta orden.':'Guarda antes de abrir una revisión o agregar otro equipo.'}</p><button className="btn primary" disabled={editingDisabled || busy || !reasonReady}><Icon name="Save" size={17}/>{busy?'Guardando…':'Guardar trabajo y precio'}</button></div>
        </section>
      </WorkspacePanel>
      <WorkspacePanel id="work-order" name="notes" active={section==='notes'}>
        <section id="order-notes" className="card"><div className="section-title"><h2>Anotaciones</h2><Icon name="NotebookPen" size={20}/></div><Field label="Descripción visible para el cliente" hint="El cliente verá esta información al consultar su orden."><textarea disabled={cancelledAppointment} rows={3} value={publicNotes} onChange={e=>setPublicNotes(e.target.value)}/></Field><Field label="Notas internas" hint="Solo aparecen en el panel de la tienda."><textarea disabled={cancelledAppointment} rows={3} value={internalNotes} onChange={e=>setInternalNotes(e.target.value)}/></Field><div className="save-row"><p className="muted small-text">{cancelledAppointment?'Consulta las anotaciones guardadas de esta orden.':locked?'Puedes actualizar las anotaciones de la orden.':'Los repuestos se descuentan del inventario al entregar.'}</p><button className="btn secondary" disabled={cancelledAppointment || busy || !reasonReady}><Icon name="Save" size={17}/>{busy?'Guardando…':'Guardar cambios'}</button></div></section>
      </WorkspacePanel>
    </form>
    <WorkspacePanel id="work-order" name="account" active={section==='account'} className="work-payment-panel">
      <section id="order-account" className="card"><div className="section-title"><h2>{warrantyReopened?'Cuenta y pagos del trabajo original':'Cuenta y pagos'}</h2><Icon name="Wallet" size={19}/></div>
        <div className="account-row"><span>Trabajo y repuestos</span><strong>{money(Math.max(Number(order.diagnosticFee || 0),order.items.reduce((n,i)=>n+itemAmount(i),0)))}</strong></div>
        {order.deliveryRequested && <div className="account-row"><span>Domicilio</span><strong>{money(order.deliveryFee)}</strong></div>}
        {order.paymentFee>0 && <div className="account-row"><span>Recargo por link de pago ({order.paymentSurchargePercent}%)</span><strong>{money(order.paymentFee)}</strong></div>}
        <div className="account-row account-total"><span>{['FINALIZADO','ENTREGADO'].includes(order.status)?'Total final':order.priceConfirmed?'Total confirmado':'Estimación interna'}</span><strong>{money(order.total)}</strong></div>
        {amountChanged && <div className="alert">Nuevo total sin guardar: {money(quote)}</div>}
        <div className="account-row"><span>Abonado</span><strong>{money(order.paid)}</strong></div>
        <div className="account-row account-balance"><span>{knownTotal?'Saldo pendiente':'Saldo por confirmar'}</span><strong>{knownTotal?money(Math.max(0,Number(order.balance))):'Pendiente'}</strong></div>
        {credit>0 && knownTotal && <div className="order-credit-notice"><strong>Saldo a favor: {money(credit)}</strong><p>Coordina la diferencia con el cliente. No se registra una devolución automática.</p></div>}
        <Field label="Canal de pago" hint="El link de pago agrega el recargo acordado. El canal se elige antes de recibir abonos."><select value={paymentChannel} disabled={editingDisabled || Number(order.paid)>0} onChange={e=>setPaymentChannel(e.target.value)}><option value="CASH">Efectivo al recibir el equipo</option><option value="KEY">Llave / QR · {data.settings.paymentKey}</option><option value="LINK">Link de pago · +{data.settings.paymentSurchargePercent ?? 5}%</option></select></Field>
        {paymentChannel!==order.paymentChannel && <button className="btn secondary full-width" onClick={save} disabled={editingDisabled || busy || !reasonReady}>Guardar canal de pago</button>}
        <button className="btn primary full-width" disabled={busy || unsavedChanges || order.bookingStatus!=='APROBADA' || (!latePayment && editingDisabled) || savedPaymentLimit<=0} onClick={openPayment}><Icon name="Plus" size={17}/>{latePayment?'Registrar saldo omitido':finalStatus?'Registrar pago':'Registrar abono'}</button>
        <button type="button" className="btn secondary full-width" disabled={!String(data.settings.paymentKey || '').trim() || !String(order.customer?.phone || '').trim()} onClick={()=>notifyOrder(order,paymentKeyNotice(data.settings))}><Icon name="MessageCircle" size={17}/>Enviar llave al cliente</button>
        {(!String(data.settings.paymentKey || '').trim() || !String(order.customer?.phone || '').trim()) && <p className="muted small-text">{!String(data.settings.paymentKey || '').trim()?'Agrega la llave para pagos en Configuración para poder compartirla.':'Agrega el teléfono del cliente en Clientes para poder enviarle la llave.'}</p>}
        <p className="muted small-text">{latePayment?'Este pago completa un registro pendiente. Se conserva la fecha de entrega, el precio final y las garantías.':<>La revisión de {money(order.diagnosticFee)} se descuenta del total.</>} Verifica que el pago ingresó antes de registrarlo.{unsavedChanges?' Guarda los cambios antes de registrar un pago.':''}</p>
        {order.payments?.length>0 && <details className="order-extra-details"><summary>Ver {order.payments.length} pago(s) registrado(s)</summary><div className="payment-history">{order.payments.map(p=><div key={p.id}><span>{dateOnly(p.at)}<small>{p.method}</small></span><strong>{money(p.amount)}</strong></div>)}</div></details>}
      </section>
    </WorkspacePanel>
    <WorkspacePanel id="work-order" name="evidence" active={section==='evidence'}>
      <section id="order-evidence" className="card"><div className="section-title"><h2>{warrantyReopened?'Fotos y evidencias del trabajo original':'Fotos y evidencias del trabajo'}</h2><Icon name="Camera" size={20}/></div>
        {warrantyReopened&&<p className="muted small-text">Estas evidencias pertenecen al trabajo original. Sube las nuevas fotos desde la revisión inicial o los avances del ciclo de garantía para conservar su trazabilidad.</p>}
        {order.evidence?.length?<div className="evidence-grid">{order.evidence.map(e=><article key={e.id} className="evidence-photo-tile"><button type="button" className="evidence-card" onClick={()=>setEvidencePreview(e)} aria-label={`Ver foto ${e.id}: ${e.caption || 'Evidencia del trabajo'}`}><img src={e.url || `/api/admin/evidence/${e.id}`} alt={e.caption || 'Evidencia del trabajo'} loading="lazy"/><span>{e.caption || 'Evidencia del trabajo'}</span><small><Icon name={e.visible?'Eye':'LockKeyhole'} size={13}/>{e.visible?'Visible al cliente':'Solo la tienda'}</small></button><div className="evidence-photo-controls"><button type="button" className="btn secondary small" disabled={busy || uploadBusy || unsavedChanges} aria-label={`Reemplazar foto ${e.id}: ${e.caption || 'Evidencia del trabajo'}`} onClick={()=>setEvidenceAction({photo:e,action:'replace'})}><Icon name="RefreshCw" size={16}/>Reemplazar foto</button><button type="button" className="btn ghost small danger-text" disabled={busy || uploadBusy || unsavedChanges} aria-label={`Eliminar foto ${e.id}: ${e.caption || 'Evidencia del trabajo'}`} onClick={()=>setEvidenceAction({photo:e,action:'delete'})}><Icon name="Trash2" size={16}/>Eliminar foto</button></div></article>)}</div>:<Empty icon="Images" title="Documenta cada reparación" description="Agrega fotos de la recepción, el proceso y el resultado del trabajo."/>}
        {unsavedChanges&&order.evidence?.length>0&&<p className="muted small-text">Guarda los cambios del trabajo antes de reemplazar o eliminar una foto.</p>}
        <form onSubmit={upload} className="evidence-upload"><Field label="Fotos" hint="Hasta 8 archivos JPEG, PNG o WebP, máximo 8 MB cada uno."><input disabled={cancelledAppointment} type="file" accept="image/jpeg,image/png,image/webp" multiple required onChange={e=>{const chosen=Array.from(e.target.files || []);if(chosen.length>8 || chosen.some(f=>f.size>8*1024*1024)){toast('Selecciona máximo 8 fotos de hasta 8 MB cada una.','error');e.target.value='';setFiles([]);}else setFiles(chosen);}}/></Field><Field label="Descripción"><input disabled={cancelledAppointment} value={caption} onChange={e=>setCaption(e.target.value)} placeholder="Ej. Limpieza y cambio de pasta térmica"/></Field>{unsavedChanges && <div className="alert"><Icon name="Save" size={18}/>Hay cambios del trabajo sin guardar. Pulsa “Guardar cambios” en Anotaciones; después podrás subir las fotos seleccionadas.</div>}<div className="save-row"><label className="check-line"><input disabled={cancelledAppointment} type="checkbox" checked={visible} onChange={e=>setVisible(e.target.checked)}/>Mostrar estas fotos al cliente</label><button className="btn secondary" disabled={cancelledAppointment || uploadBusy || busy || unsavedChanges || !files.length}><Icon name="Upload" size={17}/>{uploadBusy?'Subiendo…':'Subir evidencias'}</button></div></form>
        <p className="muted small-text">El cliente consulta las fotos en el seguimiento. También puedes descargarlas y adjuntarlas manualmente en WhatsApp.</p>
      </section>
    </WorkspacePanel>
    <WorkspacePanel id="work-order" name="history" active={section==='history'} className="stack">
      <section id="order-history" className="card"><div className="section-title"><h2>Historial y cambios</h2><Icon name="History" size={19}/></div><div className="history-list">{order.history?.length?order.history.map((h,i)=><div key={i}><i/><strong>{h.status}</strong><small>{dateTime(h.at)}</small>{h.note && <p>{h.note}</p>}</div>):<p className="muted">Sin movimientos registrados.</p>}</div></section>
      <details className="card order-extra-details order-record-actions"><summary>Otras acciones de la orden</summary><p className="muted small-text">Eliminar borra de forma definitiva esta orden y su seguimiento.</p><button className="btn danger" disabled={busy || uploadBusy} onClick={()=>setDeleting(true)}><Icon name="Trash2" size={18}/>Eliminar orden</button></details>
    </WorkspacePanel>
    {warrantyCreate && <WarrantyModal initialOrder={order} onClose={()=>setWarrantyCreate(false)} onCreated={setWarrantyEditing}/>}
    {warrantyEditing && <WarrantyUpdate warranty={warrantyEditing} onClose={()=>setWarrantyEditing(null)}/>}
    {addingItems && <AddOrderItemsModal order={order} onClose={()=>setAddingItems(false)}/>}
    {reviewItem && <InitialReviewModal order={order} item={reviewItem} onClose={()=>setReviewItemId(null)}/>}
    {startWithoutDeposit && <StartWithoutDepositModal order={startPreview} onClose={()=>setStartWithoutDeposit(false)} onStart={authorization=>changeStatus('EN PROCESO',authorization)}/>}
    {paymentModal && <PaymentModal order={order} initialAmount={paymentModal.initialAmount} onClose={()=>setPaymentModal(false)}/>}
    {booking && <BookingModal {...booking} onClose={()=>setBooking(null)}/>}
    {extendTime && <ExtendTimeModal order={order} onClose={()=>setExtendTime(false)} onPropose={duration=>{setExtendTime(false);setBooking({order:{...order,durationMinutes:duration},action:'propose'});}}/>}
    {evidencePreview && <Modal title="Evidencia del trabajo" onClose={()=>setEvidencePreview(null)} wide><img className="evidence-large" src={evidencePreview.url || `/api/admin/evidence/${evidencePreview.id}`} alt={evidencePreview.caption || 'Evidencia'}/><p>{evidencePreview.caption}</p><a className="btn secondary" href={evidencePreview.url || `/api/admin/evidence/${evidencePreview.id}`} download target="_blank" rel="noopener noreferrer"><Icon name="Download" size={17}/>Descargar foto</a></Modal>}
    {evidenceAction&&<EvidencePhotoManager key={evidenceAction.photo.id+'-'+evidenceAction.action} photo={evidenceAction.photo} initialAction={evidenceAction.action} publicPhoto={!!evidenceAction.photo.visible} kindLabel={'Evidencia de '+order.number} mutate={mutate} toast={toast} onUpdated={()=>setEvidencePreview(null)} onClose={()=>setEvidenceAction(null)}/>}
    {deleting && <DeleteRecordModal title="Eliminar orden de trabajo" name={order.number+' · '+nameOf(order.customer)} description={`Se eliminarán esta orden, sus equipos, historial, evidencias, garantías, reseña y pagos registrados (${money(order.paid)}). La contabilidad se recalculará y su seguimiento y comprobante dejarán de estar disponibles. Los datos del cliente se conservan.`} hint="Esta acción es definitiva. Revisa el número y el cliente antes de eliminar la orden. Las existencias descontadas se conservan, salvo que marques la devolución al inventario." restoreStockLabel={(order.inventoryCommitted ?? order.inventoryApplied)?'Devolver al inventario los repuestos descontados':undefined} onClose={()=>setDeleting(false)} onDelete={async({restoreStock})=>{await mutate(`/admin/orders/${order.id}`,{restoreStock},'DELETE');toast('Orden eliminada');onBack();}}/>}
  </>;
}

function AddOrderItemsModal({order,onClose}) {
  const {data,mutate,toast,notifyOrder}=useAdmin();
  const emptyItem=()=>({serviceId:'',device:'',brand:'',model:'',serial:'',issue:'',laborCost:'',complexity:'BASICA',estimatedDays:0,timelineNotes:''});
  const [items,setItems]=useState([emptyItem()]), [reason,setReason]=useState('');
  const [priceConfirmed,setPriceConfirmed]=useState(false), [busy,setBusy]=useState(false), [error,setError]=useState('');
  const services=data.services.filter(service=>service.active);
  const update=(index,key,value)=>setItems(current=>current.map((item,i)=>i===index?{...item,[key]:value}:item));
  const selectService=(index,value)=>{
    const service=services.find(item=>item.id===Number(value));
    const maintenance=service?.name.toLowerCase().includes('mantenimiento');
    setItems(current=>current.map((item,i)=>i===index?{...item,serviceId:value,laborCost:service?.laborCost ?? '',complexity:service?(maintenance?'BASICA':'MEDIA'):'BASICA',estimatedDays:service?(maintenance?0:3):0}:item));
  };
  const base=Math.max(Number(order.diagnosticFee || 0),order.items.reduce((sum,item)=>sum+itemAmount(item),0)+items.reduce((sum,item)=>sum+Number(item.laborCost || 0),0))+Number(order.deliveryFee || 0);
  const total=totalWithChannel(base,order.paymentChannel,order.paymentSurchargePercent ?? data.settings.paymentSurchargePercent);
  const close=()=>{if(!busy)onClose();};
  const submit=async event=>{
    event.preventDefault();setBusy(true);setError('');
    try{
      const {order:updated}=await mutate(`/admin/orders/${order.id}/items`,{items:items.map(item=>({...item,serviceId:Number(item.serviceId),laborCost:Number(item.laborCost || 0),estimatedDays:Number(item.estimatedDays)})),reason:reason.trim(),priceConfirmed});
      toast('Equipos agregados a la misma orden');onClose();notifyOrder(updated,itemsAddedNotice(order,updated,reason.trim()));
    }catch(err){setError(err.message);}finally{setBusy(false);}
  };
  return <Modal title="Agregar equipos o trabajos a la orden" onClose={close} wide><form className="stack add-order-items-form" onSubmit={submit} aria-busy={busy}>
    <div className="detail-summary"><strong>{order.number} · {nameOf(order.customer)}</strong><span>Estado: {order.status} · {order.items.length} equipo(s) actuales</span><span>Se conserva el bloque: {dateTime(order.appointmentStart)} · {orderDuration(order)} minutos.</span></div>
    <p className="muted">Agrega lo que el cliente también entregó. Cada equipo tendrá un código y una revisión inicial con sus propias fotos. El bloque no aumenta automáticamente; puedes ampliarlo desde Cita y entrega.</p>
    {error && <div className="alert error" role="alert">{error}</div>}
    {items.map((item,index)=><section className="item-editor" key={index}><div className="section-title"><h3>Equipo nuevo {index+1}</h3>{items.length>1 && <button type="button" className="btn ghost small" disabled={busy} onClick={()=>setItems(current=>current.filter((_,i)=>i!==index))}><Icon name="Trash2" size={17}/>Quitar</button>}</div>
      <div className="grid-2"><Field label="Tipo de equipo"><input required maxLength={80} disabled={busy} value={item.device} onChange={e=>update(index,'device',e.target.value)} placeholder="Consola, control, computador…"/></Field><Field label="Servicio"><select required disabled={busy} value={item.serviceId} onChange={e=>selectService(index,e.target.value)}><option value="">Selecciona un servicio</option>{services.map(service=><option key={service.id} value={service.id}>{service.name}</option>)}</select></Field></div>
      <div className="grid-3"><Field label="Marca (opcional)"><input disabled={busy} maxLength={80} value={item.brand} onChange={e=>update(index,'brand',e.target.value)}/></Field><Field label="Modelo (opcional)"><input disabled={busy} maxLength={100} value={item.model} onChange={e=>update(index,'model',e.target.value)}/></Field><Field label="Serial (opcional)"><input disabled={busy} maxLength={100} value={item.serial} onChange={e=>update(index,'serial',e.target.value)}/></Field></div>
      <Field label="Falla o trabajo solicitado"><textarea required rows={2} maxLength={2000} disabled={busy} value={item.issue} onChange={e=>update(index,'issue',e.target.value)} placeholder="Describe lo que necesita este equipo."/></Field>
      <div className="grid-3"><Field label="Complejidad"><select disabled={busy} value={item.complexity} onChange={e=>update(index,'complexity',e.target.value)}>{COMPLEXITIES.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field><Field label="Plazo estimado (días)" hint="0 = el mismo día. Sujeto a revisión y repuestos."><input type="number" min="0" max="90" step="1" required disabled={busy} value={item.estimatedDays} onChange={e=>update(index,'estimatedDays',e.target.value)}/></Field><Field label="Mano de obra estimada (COP)" hint="Puedes dejarla en 0 si aún no sabes el importe."><input type="number" min="0" step="1" disabled={busy} value={item.laborCost} onChange={e=>update(index,'laborCost',e.target.value)} placeholder="0 · pendiente"/></Field></div>
      <Field label="Condiciones del plazo (opcional)"><textarea rows={2} maxLength={700} disabled={busy} value={item.timelineNotes} onChange={e=>update(index,'timelineNotes',e.target.value)}/></Field>
    </section>)}
    <button type="button" className="btn secondary add-item-btn" disabled={busy || items.length+order.items.length>=20} onClick={()=>setItems(current=>[...current,emptyItem()])}><Icon name="Plus" size={18}/>Agregar otro equipo</button>
    {!services.length && <div className="alert">Activa o crea un servicio antes de agregar equipos a la orden.</div>}
    <Field label="Motivo para el cliente" hint="Se conserva en el historial y se incluye en el aviso por WhatsApp."><textarea required rows={2} maxLength={2000} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Ej. El cliente entregó también un control para reparar."/></Field>
    <section className="booking-duration-panel"><h3>Valor de la orden al agregar</h3><p className="muted small-text">Por defecto, el total vuelve a quedar pendiente para calcularlo al finalizar. Si ya acordaste el precio de todos los trabajos, puedes confirmarlo aquí.</p><label className="check-line"><input type="checkbox" disabled={busy} checked={priceConfirmed} onChange={e=>setPriceConfirmed(e.target.checked)}/>Confirmar el total actualizado: {money(total)}</label><p className="muted small-text">{priceConfirmed?'Se avisará al cliente del total actualizado y los pagos registrados se conservan.':'Se avisará al cliente que el valor final está por confirmar. Los importes estimados quedan solo en tu panel.'}</p></section>
    <FormActions busy={busy} disabled={!services.length || !reason.trim()} onCancel={close} label="Agregar y preparar aviso"/>
  </form></Modal>;
}

function InitialReviews({order,onOpen,disabled=false,original=false}) {
  const complete=order.items.filter(intakeReady).length;
  const canReview=order.bookingStatus==='APROBADA' && ['RECIBIDO','EN PROCESO'].includes(order.status);
  return <section className="card initial-reviews" aria-label={original?'Revisión inicial del trabajo original':'Revisión inicial de cada equipo'}>
    <div className="section-title"><h2>{original?'Revisión inicial del trabajo original':'Revisión inicial de cada equipo'}</h2><Badge tone={complete===order.items.length?'success':'warning'}>{complete} de {order.items.length} completas</Badge></div>
    <p className="muted">{original?'Estas revisiones se conservan como antecedentes. La garantía requiere nuevas notas y fotos en su propio ciclo antes de iniciar el trabajo.':'Antes de trabajar en cada equipo, publica sus observaciones y al menos una foto. Si agregaste un equipo con la orden en proceso, también debes revisar ese equipo antes de finalizar.'}</p>
    {!original && !canReview && complete<order.items.length && <div className="alert">{order.bookingStatus==='CANCELADA'?'La cita está cancelada. Espera que el cliente reabra la orden y aprueba su nuevo horario antes de recibir los equipos.':order.bookingStatus!=='APROBADA'?'Aprueba la cita para registrar y publicar las revisiones iniciales.':'Abre las revisiones publicadas para corregir sus fotos, incluso después de finalizar o entregar el trabajo.'}</div>}
    <div className="initial-review-list">{order.items.map(item=>{
      const ready=intakeReady(item),hasPublication=!!item.intake?.sharedAt || item.intake?.status==='COMPARTIDA',photos=item.intake?.photos || [];
      return <article className="initial-review-card" key={item.id}>
        <div className="initial-review-heading"><div><h3>{item.code} · {item.device}</h3><p className="muted small-text">{[item.brand,item.model].filter(Boolean).join(' ') || item.serviceName}</p></div><Badge tone={ready?'success':'warning'}>{ready?'Publicada en seguimiento':hasPublication?'Publicada · revisar evidencias':'Pendiente de publicar'}</Badge></div>
        {item.intake?.notes && <p className="initial-review-notes">{item.intake.notes}</p>}
        <div className="initial-review-meta"><span>{photos.length} foto(s) vinculada(s) a este equipo</span>{item.intake?.sharedAt && <span>Publicada: {dateTime(item.intake.sharedAt)}</span>}</div>
        <button type="button" className="btn secondary" disabled={disabled || (!canReview && !hasPublication)} aria-label={`${hasPublication?(ready?'Ver revisión y preparar WhatsApp':'Corregir fotos de la revisión'):'Registrar revisión inicial'} de ${item.code}, ${item.device}`} onClick={()=>onOpen(item.id)}><Icon name={hasPublication?'Eye':'Camera'} size={18}/>{hasPublication?(ready?'Ver revisión / avisar por WhatsApp':'Corregir fotos de la revisión'):'Registrar revisión inicial'}</button>
      </article>;
    })}</div>
    {disabled && <p className="muted small-text">Guarda los cambios del trabajo antes de abrir una revisión para conservarlos.</p>}
  </section>;
}

function InitialReviewModal({order,item,onClose}) {
  const {mutate,toast,notifyOrder}=useAdmin();
  const [intake,setIntake]=useState(item.intake || {notes:'',photos:[],status:'PENDIENTE'});
  const [notes,setNotes]=useState(item.intake?.notes || '');
  const [files,setFiles]=useState([]),[caption,setCaption]=useState('');
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[photoAction,setPhotoAction]=useState(null),[photoBusy,setPhotoBusy]=useState(false);
  const fileInput=useRef(null);
  const published=intake.status==='COMPARTIDA';
  const photos=intake.photos || [];
  const canEdit=!published && order.bookingStatus==='APROBADA' && ['RECIBIDO','EN PROCESO'].includes(order.status);
  const canAddPhotos=published || canEdit;
  const close=()=>{if(!busy&&!photoBusy)onClose();};
  const setUpdated=updated=>{
    const updatedItem=updated.items.find(value=>value.id===item.id);
    if(!updatedItem)throw new Error('El equipo ya no está disponible. Cierra la revisión y actualiza la orden.');
    setIntake(updatedItem.intake || {notes:'',photos:[],status:'PENDIENTE'});
    return updatedItem;
  };
  const persistDraft=async()=>{
    let updated=order;
    if(canEdit&&notes!==intake.notes){const result=await mutate(`/admin/orders/${order.id}/items/${item.id}/intake`,{notes},'PATCH');updated=result.order;setUpdated(updated);}
    if(canAddPhotos&&files.length){
      const body=new FormData();files.forEach(file=>body.append('photos',file));body.append('caption',caption);
      const result=await mutate(`/admin/orders/${order.id}/items/${item.id}/intake/photos`,body);updated=result.order;setUpdated(updated);
      setFiles([]);setCaption('');if(fileInput.current)fileInput.current.value='';
    }
    return updated;
  };
  const save=async event=>{
    event.preventDefault();if(photoAction || photoBusy || busy)return;setBusy('saving');setError('');
    try{await persistDraft();toast(published?'Fotos añadidas a la revisión publicada':'Borrador de revisión guardado; todavía es privado');}catch(err){setError(err.message);}finally{setBusy('');}
  };
  const publish=async()=>{
    if(!canEdit || !notes.trim() || (!photos.length && !files.length))return;
    setBusy('publishing');setError('');
    try{
      await persistDraft();
      const {order:updated}=await mutate(`/admin/orders/${order.id}/items/${item.id}/intake/share`,{});
      const updatedItem=setUpdated(updated);toast('Revisión publicada en el seguimiento');onClose();notifyOrder(updated,intakeNotice(updatedItem));
    }catch(err){setError(err.message);}finally{setBusy('');}
  };
  return <Modal title={`Revisión inicial · ${item.code}`} onClose={close} wide><form className="stack intake-form" onSubmit={save} aria-busy={!!busy || photoBusy}>
    <div className="detail-summary"><strong>{item.device} {item.brand} {item.model}</strong><span>{order.number} · {item.code} · {nameOf(order.customer)}</span><Badge tone={published?'success':'warning'}>{published?'Publicada en seguimiento':'Borrador privado'}</Badge></div>
    <p className="muted">{published?'Las observaciones iniciales y su fecha de publicación se conservan. Puedes reemplazar, eliminar o agregar fotos; las correcciones de imágenes publicadas quedan en el historial y se actualizan en el seguimiento.':'Documenta el estado inicial y lo que encontraste al revisar este equipo. Las notas y fotos quedan privadas hasta que publiques la revisión.'}</p>
    {error && <div className="alert error" role="alert">{error}</div>}
    <Field label="Observaciones de la revisión inicial" hint="Describe el estado, las pruebas y las fallas encontradas. Para publicar, escribe una observación y agrega al menos una foto."><textarea rows={5} maxLength={3000} value={notes} readOnly={!canEdit} disabled={!!busy || !!photoAction} onChange={event=>setNotes(event.target.value)} placeholder="Ej. Carcasa con rayones, falla de encendido confirmada y estado de los conectores."/></Field>
    <section className="intake-photos" aria-label={`Fotos de la revisión de ${item.code}`}><h3>Fotos de este equipo</h3>{photos.length?<div className="intake-photo-grid">{photos.map(photo=><figure key={photo.id}><a href={photo.url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir foto de ${item.code}: ${photo.caption || 'revisión inicial'}`}><img src={photo.url} alt={photo.caption || `Revisión inicial de ${item.code}`} loading="lazy"/></a><figcaption>{photo.caption || 'Revisión inicial'}<span>{published?'Visible en seguimiento':'Borrador privado'}</span></figcaption><div className="evidence-photo-controls"><button type="button" className="btn secondary small" disabled={!!busy || !!photoAction} aria-label={`Reemplazar foto ${photo.id} de ${item.code}`} onClick={()=>setPhotoAction({photo,action:'replace'})}><Icon name="RefreshCw" size={16}/>Reemplazar foto</button><button type="button" className="btn ghost small danger-text" disabled={!!busy || !!photoAction} aria-label={`Eliminar foto ${photo.id} de ${item.code}`} onClick={()=>setPhotoAction({photo,action:'delete'})}><Icon name="Trash2" size={16}/>Eliminar foto</button></div></figure>)}</div>:<p className="muted">Todavía no hay fotos vinculadas a esta revisión.</p>}</section>
    {published&&!photos.length&&<div className="alert warning evidence-photo-empty-warning"><Icon name="TriangleAlert" size={20}/><p>La revisión conserva sus notas, pero ya no tiene fotos. Agrega una imagen correcta.{['RECIBIDO','EN PROCESO'].includes(order.status)?' Para iniciar o finalizar el trabajo se requiere al menos una foto de revisión.':''}</p></div>}
    {photoAction&&<div className="intake-photo-editor"><EvidencePhotoManager key={photoAction.photo.id+'-'+photoAction.action} inline photo={photoAction.photo} initialAction={photoAction.action} publicPhoto={published || !!photoAction.photo.visible} kindLabel={'Revisión inicial de '+item.code} mutate={mutate} toast={toast} onBusyChange={setPhotoBusy} onUpdated={result=>setUpdated(result.order)} onClose={()=>setPhotoAction(null)}/></div>}
    {canAddPhotos && <><Field label="Agregar fotos de la revisión inicial" hint={`JPEG, PNG o WebP, máximo 8 MB por foto. Hasta 8 archivos por carga y 20 fotos por equipo. Ya tienes ${photos.length}.${published?' Las fotos nuevas serán visibles en el seguimiento.':''}`}><input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!!busy || !!photoAction || photos.length>=20} onChange={event=>{
      const selected=Array.from(event.target.files || []);
      if(selected.length>8 || photos.length+selected.length>20 || selected.some(file=>file.size>8*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(file.type))){setError('Selecciona hasta 8 fotos JPEG, PNG o WebP de máximo 8 MB cada una, sin superar 20 fotos por equipo.');event.target.value='';setFiles([]);return;}
      setError('');setFiles(selected);
    }}/></Field>{files.length>0 && <p className="inline-success" role="status">{files.length} foto(s) seleccionada(s); se cargarán al guardar{published?'':' o publicar'}.</p>}<Field label="Descripción de las fotos nuevas (opcional)"><textarea rows={2} maxLength={2000} value={caption} disabled={!!busy || !!photoAction} onChange={event=>setCaption(event.target.value)}/></Field></>}
    <p className="muted small-text">El cliente consulta las fotos publicadas desde el link de seguimiento compartido al confirmar la orden. Puedes preparar un aviso breve por WhatsApp después de guardar.</p>
    <div className="intake-actions"><button type="button" className="btn secondary" disabled={!!busy || photoBusy} onClick={close}>Cerrar</button>{canEdit && <><button type="submit" className="btn secondary" disabled={!!busy || !!photoAction || (!files.length && notes===(intake.notes || ''))}><Icon name="Save" size={18}/>{busy==='saving'?'Guardando borrador…':'Guardar borrador privado'}</button><button type="button" className="btn primary" disabled={!!busy || !!photoAction || !notes.trim() || (!photos.length && !files.length)} onClick={publish}><Icon name="MessageCircle" size={18}/>{busy==='publishing'?'Publicando revisión…':'Publicar revisión y avisar por WhatsApp'}</button></>}{published&&<button type="submit" className="btn secondary" disabled={!!busy || !!photoAction || !files.length}><Icon name="Upload" size={18}/>{busy==='saving'?'Agregando fotos…':'Agregar fotos a la revisión publicada'}</button>}{published && <button type="button" className="btn primary" disabled={!!busy || !!photoAction || !photos.length || !!files.length} onClick={()=>{onClose();notifyOrder(order,intakeNotice({...item,intake}));}}><Icon name="MessageCircle" size={18}/>Preparar aviso por WhatsApp</button>}</div>
  </form></Modal>;
}

function StartWithoutDepositModal({order,onClose,onStart}) {
  const [authorized,setAuthorized]=useState(false),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const submit=async event=>{
    event.preventDefault();if(!authorized || !reason.trim())return;setBusy(true);setError('');
    try{await onStart({startWithoutDeposit:true,startWithoutDepositReason:reason.trim()});onClose();}catch(err){setError(err.message);}finally{setBusy(false);}
  };
  return <Modal title="Autorizar inicio sin completar el abono" onClose={()=>{if(!busy)onClose();}}><form className="stack" onSubmit={submit} aria-busy={busy}>
    <div className="detail-summary"><strong>{order.number} · {nameOf(order.customer)}</strong><span>Abono inicial requerido: {money(reviewPayable(order))}</span><span>Pagos verificados registrados: {money(order.paid)}</span></div>
    <div className="alert"><Icon name="TriangleAlert" size={20}/>Esta autorización inicia el trabajo y guarda el motivo. No registra un pago ni reduce el saldo.</div>
    <p className="muted">Las revisiones iniciales de todos los equipos deben estar publicadas. Se preparará un mensaje para avisar al cliente que se inició sin completar el abono inicial.</p>
    <p>{order.priceConfirmed?`Precio confirmado: ${money(order.total)} · Saldo pendiente: ${money(order.balance)}.`:'El precio y el saldo final están pendientes de confirmar.'}</p>
    {error && <div className="alert error" role="alert">{error}</div>}
    <Field label="Motivo de la autorización" hint="Este motivo se conserva en la orden y se incluye en el aviso preparado para el cliente."><textarea required rows={3} maxLength={2000} value={reason} disabled={busy} onChange={event=>setReason(event.target.value)} placeholder="Explica por qué autorizas comenzar sin completar el abono."/></Field>
    <label className="check-line"><input type="checkbox" required checked={authorized} disabled={busy} onChange={event=>setAuthorized(event.target.checked)}/>Como responsable de la tienda, autorizo expresamente iniciar este trabajo sin completar el abono inicial.</label>
    <FormActions busy={busy} disabled={!authorized || !reason.trim()} onCancel={onClose} label="Autorizar inicio y preparar aviso"/>
  </form></Modal>;
}

function ExtendTimeModal({order,onClose,onPropose}) {
  const {mutate,toast,notifyOrder}=useAdmin();
  const [additionalMinutes,setAdditionalMinutes]=useState(60);
  const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [conflict,setConflict]=useState(false);
  const [originalEnd]=useState(order.appointmentEnd);
  const valid=Number.isInteger(Number(additionalMinutes)) && Number(additionalMinutes)>=15 && Number(additionalMinutes)<=1440;
  const newEnd=valid?blockEnd(originalEnd,additionalMinutes):'';
  const submit=async event=>{
    event.preventDefault();setBusy(true);setError('');setConflict(false);
    try{
      const {order:updated}=await mutate(`/admin/orders/${order.id}/extend`,{
        additionalMinutes:Number(additionalMinutes),reason:reason.trim(),expectedAppointmentEnd:originalEnd,
      });
      toast(`Bloque ampliado ${Number(additionalMinutes)} minutos`);onClose();
      notifyOrder(updated,extensionNotice(updated,Number(additionalMinutes),reason.trim()));
    }catch(err){setError(err.message);setConflict(err.status===409);}
    finally{setBusy(false);}
  };
  return <Modal title="Ampliar tiempo de atención" onClose={onClose}><form className="stack" onSubmit={submit} aria-busy={busy}>
    <div className="detail-summary"><strong>{order.number} · {nameOf(order.customer)}</strong><span>Inicio del bloque: {dateTime(order.appointmentStart)}</span><span>Fin actual: {dateTime(originalEnd)}</span><strong>Nuevo fin: {newEnd?dateTime(newEnd):'Ingresa los minutos adicionales'}</strong></div>
    <p className="muted">La ampliación reserva más tiempo en la agenda. El valor del trabajo y el plazo de reparación por equipo conservan las condiciones guardadas.</p>
    <Field label="Minutos adicionales" hint="Puedes añadir de 15 en 15 minutos, hasta 1440 minutos por ampliación."><input required type="number" min="15" max="1440" step="15" value={additionalMinutes} onChange={event=>setAdditionalMinutes(event.target.value)}/></Field>
    <button type="button" className="btn secondary" onClick={()=>setAdditionalMinutes(60)}>Añadir una hora (60 minutos)</button>
    <Field label="Motivo para el cliente" hint="Este motivo se guardará en el historial y aparecerá en el mensaje de WhatsApp."><textarea required rows={3} maxLength={2000} value={reason} onChange={event=>setReason(event.target.value)} placeholder="Ej. Necesitamos completar pruebas después del cambio de repuesto."/></Field>
    {error && <div className="alert error" role="alert">{error}</div>}
    {conflict && <div className="extension-conflict"><p>La ampliación no se guardó. El bloque debe respetar el horario del taller y las citas reservadas.</p>{order.status==='RECIBIDO'?<button type="button" className="btn secondary" disabled={busy} onClick={()=>onPropose(orderDuration(order)+Number(additionalMinutes))}>Proponer otra fecha</button>:<p>Revisa en la agenda el horario del taller y las reservas que impiden ampliar. Resuelve el cruce antes de intentar de nuevo. Si otro cambio modificó esta orden, cierra este diálogo y pulsa “Actualizar”.</p>}</div>}
    <p className="muted small-text">Después de guardar podrás abrir WhatsApp con el aviso preparado y enviarlo manualmente.</p>
    <FormActions busy={busy} disabled={!valid || !reason.trim()} onCancel={onClose} label="Guardar ampliación y preparar aviso"/>
  </form></Modal>;
}

function PaymentModal({order, onClose, initialAmount, initialMethod}) {
  const {mutate,toast,notifyOrder}=useAdmin();
  const latePayment=order.status==='ENTREGADO';
  const finalStatus=['FINALIZADO','ENTREGADO'].includes(order.status);
  const knownTotal=order.priceConfirmed || finalStatus;
  const limit=Math.max(0,Number(knownTotal?order.total:reviewPayable(order))-Number(order.paid || 0));
  const approved=order.bookingStatus==='APROBADA';
  const defaultAmount=finalStatus?limit:Math.min(limit,Math.max(0,reviewPayable(order)-Number(order.paid || 0))) || limit;
  const [amount,setAmount]=useState(initialAmount ?? defaultAmount),[method,setMethod]=useState(initialMethod || (order.paymentChannel==='CASH'?'Efectivo':order.paymentChannel==='LINK'?'Link de pago':'Llave / QR'));
  const [verified,setVerified]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const validAmount=Number.isInteger(Number(amount)) && Number(amount)>0 && Number(amount)<=limit;
  const submit=async event=>{
    event.preventDefault();
    if(!approved || !verified || !validAmount || busy){setError(!validAmount?`Registra un valor mayor que cero y hasta ${money(limit)}.`:'Verifica el ingreso del pago antes de registrarlo.');return;}
    setBusy(true);setError('');
    try{
      const {order:updated}=await mutate(`/admin/orders/${order.id}/payments`,{amount:Number(amount),method});
      toast(latePayment?'Pago pendiente registrado; entrega conservada':'Pago registrado');onClose();
      if(!latePayment)notifyOrder(updated,`*Pago registrado*\nRecibimos: ${money(amount)} · ${method}\nAbonos acumulados: ${money(updated.paid)}\n${updated.priceConfirmed || ['FINALIZADO','ENTREGADO'].includes(updated.status)?`Saldo pendiente: ${money(Math.max(0,Number(updated.balance)))}`:'El valor final se confirmará al terminar.'}`);
    }catch(failure){setError(failure.message);}finally{setBusy(false);}
  };
  return <Modal title={`${latePayment?'Registrar saldo omitido':'Registrar pago'} · ${order.number}`} onClose={()=>{if(!busy)onClose();}}><form onSubmit={submit} className="stack">
    {error&&<div className="alert error" role="alert">{error}</div>}<p className="muted">Abonado: {money(order.paid)} · Máximo permitido ahora: {money(limit)}</p>
    <div className="alert">{!approved?'Aprueba la cita antes de recibir pagos del cliente.':latePayment?'Registra el pago que recibió la tienda y faltaba en la cuenta. Se conservan el precio, la entrega y la garantía.':knownTotal?'El valor del trabajo está confirmado. Puedes registrar pagos hasta completar el saldo.':`El precio final aún no está confirmado. Sólo se puede recibir la revisión de ${money(reviewPayable(order))} en total, abonable al trabajo.`}</div>
    <Field label="Valor del pago (COP)"><input type="number" min="1" max={limit} step="1" required disabled={!approved || !limit || busy} value={amount} onChange={event=>setAmount(event.target.value)}/></Field>
    <Field label="Medio de pago" hint={latePayment?'Selecciona el medio con el que recibiste el dinero. Esta corrección conserva el canal y el total acordados de la orden.':'Registra el medio con el que recibiste este pago. El canal acordado de la orden se conserva después del primer abono.'}><select disabled={busy} value={method} onChange={event=>setMethod(event.target.value)}><option>Efectivo</option><option>Llave / QR</option><option>Link de pago</option><option>Transferencia</option><option>Otro</option></select></Field>
    <label className="check-line"><input type="checkbox" required disabled={busy} checked={verified} onChange={event=>setVerified(event.target.checked)}/>Verifiqué que el pago ingresó al negocio</label>
    <FormActions busy={busy} disabled={!approved || !limit || !verified || !validAmount} onCancel={()=>{if(!busy)onClose();}} label={latePayment?'Registrar saldo omitido':'Registrar pago'}/>
  </form></Modal>;
}

function Customers() {
  const {data,mutate,toast} = useAdmin(); const [search,setSearch] = useState(''); const [edit,setEdit] = useState(null); const [deleting,setDeleting]=useState(null);
  const customers = data.customers.filter(c => `${nameOf(c)} ${c.document} ${c.phone}`.toLowerCase().includes(search.toLowerCase()));
  return <><Heading title="Clientes" description="Toda la información para reconocer y atender a tus clientes."><button className="btn primary" onClick={() => setEdit({})}><Icon name="Plus" size={18}/>Nuevo cliente</button></Heading><div className="admin-filters"><Search value={search} onChange={setSearch} placeholder="Buscar nombre, documento o teléfono"/><span className="muted">{customers.length} cliente(s)</span></div><section className="card">{customers.length ? <div className="table-wrap"><table className="data-table responsive-table"><thead><tr><th>Cliente</th><th>Documento</th><th>WhatsApp</th><th>Dirección</th><th>Trabajos</th><th>Acciones</th></tr></thead><tbody>{customers.map(c => <tr key={c.id}><td data-label="Cliente"><span className="customer-cell"><span className="customer-avatar">{c.firstName?.[0]}{c.lastName?.[0]}</span><strong>{nameOf(c)}</strong></span></td><td data-label="Documento">{c.document}</td><td data-label="WhatsApp"><a className="text-link" href={whatsapp(c.phone,`Hola ${c.firstName}, te escribe ${data.settings.businessName}.`)} target="_blank" rel="noopener noreferrer">{phoneDisplay(c.phone)}<Icon name="ArrowUpRight" size={13}/></a></td><td data-label="Dirección">{c.address || '—'}</td><td data-label="Trabajos">{data.orders.filter(o => o.customer.id === c.id).length}</td><td data-label="Acciones"><button className="btn ghost small" onClick={() => setEdit(c)} aria-label={`Editar ${nameOf(c)}`}><Icon name="Pencil" size={20}/>Editar cliente</button><button className="btn ghost small danger-text" onClick={()=>setDeleting(c)}><Icon name="Trash2" size={17}/>Eliminar cliente</button></td></tr>)}</tbody></table></div> : <Empty icon="Users" title="Una comunidad por construir" description="Los clientes se guardan automáticamente con su primera orden. También puedes registrarlos aquí."/>}</section>{edit && <CustomerModal customer={edit} onClose={() => setEdit(null)}/>} {deleting && <DeleteRecordModal title="Eliminar cliente" name={nameOf(deleting)} description="Sus datos se eliminarán del registro de clientes. Los clientes con órdenes, pedidos o ventas deben conservarse para mantener el historial." onClose={()=>setDeleting(null)} onDelete={async()=>{await mutate(`/admin/customers/${deleting.id}`,undefined,'DELETE');toast('Cliente eliminado');}}/>}</>;
}
function CustomerModal({customer,onClose}) {
  const {mutate,toast} = useAdmin(); const [form,setForm] = useState({firstName:'',lastName:'',document:'',address:'',...customer,phone:phoneDisplay(customer?.phone)}); const [busy,setBusy] = useState(false); const [error,setError] = useState('');
  const submit = async e => {e.preventDefault(); setBusy(true); try {await mutate(`/admin/customers${customer.id ? `/${customer.id}` : ''}`,form,customer.id ? 'PATCH' : 'POST'); toast('Cliente guardado'); onClose();} catch(e) {setError(e.message);} finally {setBusy(false);}};
  return <Modal title={customer.id ? 'Editar cliente' : 'Registrar cliente'} onClose={onClose}><form onSubmit={submit} className="stack">{error && <div className="alert error">{error}</div>}<div className="grid-2">{[['firstName','Nombre'],['lastName','Apellido'],['document','Documento'],['phone','Teléfono / WhatsApp']].map(([k,l]) => <Field label={l} key={k}><input required type={k === 'phone' ? 'tel' : 'text'} value={form[k]} onChange={e => setForm(v => ({...v,[k]:e.target.value}))}/></Field>)}</div><Field label="Dirección"><input required value={form.address} onChange={e => setForm(v => ({...v,address:e.target.value}))}/></Field><FormActions busy={busy} onCancel={onClose}/></form></Modal>;
}

function Services() {
  const {data,mutate,toast} = useAdmin(); const [search,setSearch] = useState(''); const [edit,setEdit] = useState(null); const [deleting,setDeleting]=useState(null);
  const services = data.services.filter(s => `${s.name} ${s.category}`.toLowerCase().includes(search.toLowerCase()));
  return <><Heading title="Servicios y trabajos" description="Define la duración, la mano de obra y la garantía de cada servicio."><button className="btn primary" onClick={() => setEdit({})}><Icon name="Plus" size={18}/>Crear servicio</button></Heading><div className="admin-filters"><Search value={search} onChange={setSearch} placeholder="Buscar servicio o categoría"/><span className="muted">Los clientes no ven estos precios al agendar.</span></div>{services.length ? <div className="services-grid">{services.map(s => <article className={`card service-card ${!s.active ? 'inactive' : ''}`} key={s.id}>{s.photos?.[0]?.url && <img className="admin-service-photo" src={s.photos[0].url} alt={s.name}/>}<div className="section-title"><span className="service-icon"><Icon name="Wrench" size={23}/></span><Badge tone={s.active ? 'success' : 'neutral'}>{s.active ? 'Activo' : 'Inactivo'}</Badge></div><small className="admin-eyebrow">{s.category}</small><h2>{s.name}</h2><p className="muted">{s.description || 'Sin descripción adicional.'}</p><div className="service-facts"><span><Icon name="Clock" size={16}/>{s.durationMinutes} min</span><span><Icon name="ShieldCheck" size={16}/>{s.warrantyDays} días</span></div><div className="service-bottom"><div><small className="muted">Mano de obra base</small><strong>{money(s.laborCost)}</strong></div><button className="btn secondary small" onClick={() => setEdit(s)}><Icon name="Pencil" size={15}/>Editar</button><button className="btn ghost small danger-text" onClick={()=>setDeleting(s)}><Icon name="Trash2" size={17}/>Eliminar</button></div></article>)}</div> : <section className="card"><Empty icon="Wrench" title="Prepara tu catálogo de trabajos" description="Crea servicios como mantenimiento de consola, reparación de control o revisión técnica, con su duración estimada."/></section>}{edit && <ServiceModal service={edit} onClose={() => setEdit(null)}/>} {deleting && <DeleteRecordModal title="Eliminar servicio" name={deleting.name} description="El servicio se quitará del catálogo. Si ya se ha usado en un trabajo, puedes conservarlo e inactivarlo desde Editar." onClose={()=>setDeleting(null)} onDelete={async()=>{await mutate(`/admin/services/${deleting.id}`,undefined,'DELETE');toast('Servicio eliminado');}}/>}</>;
}
function ServiceModal({service,onClose}) {
  const {data,mutate,toast}=useAdmin();
  const categories=data.categories || [];
  const previousCategory=categories.find(category=>String(category.id)===String(service.categoryId)) || (!service.categoryId && categories.find(category=>category.name===service.category));
  const originalCategoryId=service.categoryId?String(service.categoryId):previousCategory?String(previousCategory.id):'';
  const previousChoice=originalCategoryId || (service.id && service.category?'previous':'');
  const [form,setForm]=useState({name:'',description:'',durationMinutes:120,laborCost:0,warrantyDays:data.settings.warrantyDays,active:true,...service,categoryId:previousChoice,category:previousCategory?.name || service.category || ''});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');const set=(k,v)=>setForm(f=>({...f,[k]:v}));
  const selectedCategory=categories.find(category=>String(category.id)===String(form.categoryId));
  const preservingPrevious=!!service.id && !!previousChoice && String(form.categoryId)===previousChoice;
  const validCategory=selectedCategory?selectedCategory.active || preservingPrevious:preservingPrevious;
  const chooseCategory=value=>{
    const category=categories.find(item=>String(item.id)===value);
    setForm(current=>({...current,categoryId:value,category:category?.name || (value===previousChoice?service.category:'') || ''}));
  };
  const current=data.services.find(v=>v.id===service.id) || service;
  const submit=async e=>{
    e.preventDefault();setError('');
    if(!validCategory){setError('Selecciona una categoría activa. Puedes crearla en el apartado Categorías.');return;}
    setBusy(true);
    try{
      const payload={...form,durationMinutes:Number(form.durationMinutes),laborCost:Number(form.laborCost),warrantyDays:Number(form.warrantyDays)};
      if(form.categoryId==='previous') delete payload.categoryId;
      else payload.categoryId=Number(form.categoryId);
      await mutate('/admin/services'+(service.id?'/'+service.id:''),payload,service.id?'PATCH':'POST');toast('Servicio guardado');onClose();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  };
  return <Modal title={service.id?'Editar servicio':'Crear servicio'} onClose={onClose} wide><form onSubmit={submit} className="stack">{error&&<div className="alert error" role="alert">{error}</div>}<Field label="Nombre del servicio"><input required value={form.name} onChange={e=>set('name',e.target.value)}/></Field><Field label="Descripción para el cliente (opcional)"><textarea rows={3} value={form.description} onChange={e=>set('description',e.target.value)}/></Field><div className="grid-2"><Field label="Categoría" hint="Selecciona una categoría del catálogo. Puedes crear o editar categorías en el apartado Categorías."><select required value={form.categoryId} onChange={e=>chooseCategory(e.target.value)}><option value="">Selecciona una categoría</option>{service.id && previousChoice && !categories.some(category=>String(category.id)===previousChoice) && <option value={previousChoice}>{service.category || 'Categoría anterior'} (categoría anterior)</option>}{categories.map(category=><option key={category.id} value={category.id} disabled={!category.active && String(category.id)!==originalCategoryId}>{category.name}{!category.active?' (inactiva)':''}</option>)}</select></Field><Field label="Duración del bloque de agenda (minutos)"><input required type="number" min="15" max="1440" step="15" value={form.durationMinutes} onChange={e=>set('durationMinutes',e.target.value)}/></Field><Field label="Mano de obra base (COP)"><input required type="number" min="0" step="1" value={form.laborCost} onChange={e=>set('laborCost',e.target.value)}/></Field><Field label="Garantía (días)"><input required type="number" min="0" max="3650" step="1" value={form.warrantyDays} onChange={e=>set('warrantyDays',e.target.value)}/></Field></div>{selectedCategory && !selectedCategory.active && <div className="alert">Esta categoría está inactiva. Puedes conservarla en este servicio o elegir una categoría activa.</div>}{!categories.some(category=>category.active) && !preservingPrevious && <div className="alert">Crea o activa una categoría en el apartado Categorías antes de guardar un servicio nuevo.</div>}<label className="check-line"><input type="checkbox" checked={form.active} onChange={e=>set('active',e.target.checked)}/>Disponible para nuevas solicitudes</label><p className="muted small-text">Los repuestos y el plazo aproximado de reparación se definen para cada equipo. El bloque de cita no determina una fecha exacta de entrega.</p><FormActions busy={busy} disabled={!validCategory} onCancel={onClose}/></form>{service.id?<CatalogPhotos kind="services" item={current} mutate={mutate} toast={toast}/>:<p className="muted small-text">Después de guardar podrás agregar fotos al editar este servicio.</p>}</Modal>;
}

function Sales() {
  const {data} = useAdmin(); const [create,setCreate] = useState(false); const [date,setDate] = useState('');
  const rows = data.sales.filter(s => !date || String(s.date || s.createdAt).slice(0,10) === date);
  return <><Heading title="Ventas de mercancía" description="Registra las ventas de productos y accesorios de tu inventario."><button className="btn primary" onClick={() => setCreate(true)}><Icon name="Plus" size={18}/>Registrar venta</button></Heading><div className="admin-filters"><label className="admin-filter-field"><span className="field-label">Fecha de ventas</span><input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Fecha de ventas"/></label>{date && <button className="btn ghost small" onClick={() => setDate('')}>Ver todas</button>}<span className="muted">{rows.length} venta(s) · {money(rows.reduce((n,s) => n+Number(s.total || 0),0))}</span></div><section className="card">{rows.length ? <div className="table-wrap"><table className="data-table responsive-table"><thead><tr><th>Venta</th><th>Fecha</th><th>Productos</th><th>Cliente</th><th>Pago</th><th>Total</th></tr></thead><tbody>{rows.map(s => <tr key={s.id}><td data-label="Venta"><strong>{s.number || `Venta #${s.id}`}</strong></td><td data-label="Fecha">{dateOnly(s.date || s.createdAt)}</td><td data-label="Productos">{s.items?.map((i,index) => <span className="table-sub" key={index}>{i.quantity} × {i.name || data.inventory.find(p => p.id === i.inventoryId)?.name || 'Producto'}</span>)}</td><td data-label="Cliente">{nameOf(s.customer || data.customers.find(c => c.id === s.customerId)) || 'Venta sin cliente registrado'}</td><td data-label="Pago">{s.method}</td><td data-label="Total"><strong>{money(s.total)}</strong></td></tr>)}</tbody></table></div> : <Empty icon="ShoppingBag" title="Tu próxima venta empieza aquí" description="Las ventas quedan registradas en el balance del negocio."/>}</section>{create && <SaleModal onClose={() => setCreate(false)}/>}</>;
}
function SaleModal({onClose}) {
  const {data,mutate,toast} = useAdmin(); const [items,setItems] = useState([{inventoryId:'',quantity:1,unitPrice:0}]); const [customerId,setCustomerId] = useState(''); const [method,setMethod] = useState('Efectivo'); const [date,setDate] = useState(isoDate()); const [busy,setBusy] = useState(false); const [error,setError] = useState('');
  const update = (index,key,value) => setItems(rows => rows.map((i,j) => {if(j !== index) return i; if(key === 'inventoryId') {const found = data.inventory.find(p => p.id === Number(value)); return {...i,inventoryId:value,unitPrice:found?.price || 0};} return {...i,[key]:value};}));
  const submit = async e => {e.preventDefault(); if(items.some(i=>!Number.isFinite(Number(i.unitPrice)) || Number(i.unitPrice)<=0)){setError('Define el precio de cada producto antes de registrar la venta.');return;}setError('');setBusy(true); try {await mutate('/admin/sales',{customerId:customerId ? Number(customerId) : undefined,items:items.map(i => ({inventoryId:Number(i.inventoryId),quantity:Number(i.quantity),unitPrice:Number(i.unitPrice)})),method,date}); toast('Venta registrada en el balance'); onClose();} catch(e) {setError(e.message);} finally {setBusy(false);}};
  const total = items.reduce((n,i) => n+Number(i.quantity)*Number(i.unitPrice),0);
  return <Modal title="Registrar venta" onClose={onClose} wide><form onSubmit={submit} className="stack">{error && <div className="alert error">{error}</div>}<div className="grid-3"><Field label="Fecha"><input type="date" required value={date} onChange={e => setDate(e.target.value)}/></Field><Field label="Cliente (opcional)"><select value={customerId} onChange={e => setCustomerId(e.target.value)}><option value="">Sin cliente registrado</option>{data.customers.map(c => <option key={c.id} value={c.id}>{nameOf(c)} · {c.document}</option>)}</select></Field><Field label="Medio de pago"><select value={method} onChange={e => setMethod(e.target.value)}><option>Efectivo</option><option>Daviplata</option><option>Nequi</option><option>Transferencia</option><option>Otro</option></select></Field></div>{items.map((item,index) => <div className="sale-item-row" key={index}><Field label="Producto"><select required value={item.inventoryId} onChange={e => update(index,'inventoryId',e.target.value)}><option value="">Selecciona un producto</option>{data.inventory.map(i => <option key={i.id} value={i.id} disabled={!i.hasAvailability}>{i.name} · {inventoryAvailabilityText(i)}</option>)}</select></Field><Field label="Cantidad"><input required type="number" min="1" step="1" value={item.quantity} onChange={e => update(index,'quantity',e.target.value)}/></Field><Field label="Venta unitaria (COP)" hint="Define un precio mayor que cero antes de registrar la venta."><input required type="number" min="1" step="1" value={item.unitPrice} onChange={e => update(index,'unitPrice',e.target.value)}/></Field><div className="sale-line-total"><small className="muted">Subtotal</small><strong>{money(Number(item.quantity)*Number(item.unitPrice))}</strong></div>{items.length > 1 && <button type="button" className="btn ghost small" aria-label="Quitar producto" onClick={() => setItems(v => v.filter((_,j) => j !== index))}><Icon name="Trash2" size={20}/>Quitar producto</button>}</div>)}<button type="button" className="btn secondary add-item-btn" onClick={() => setItems(v => [...v,{inventoryId:'',quantity:1,unitPrice:0}])}><Icon name="Plus" size={17}/>Agregar producto</button><div className="sale-total"><span>Total de la venta</span><strong>{money(total)}</strong></div><p className="muted small-text">Registra aquí ventas pagadas e indica la cantidad que vendiste. La disponibilidad del producto se define con Sí o No desde Inventario; cada venta se agrega una sola vez al balance.</p><FormActions busy={busy || !items.every(i => i.inventoryId)} onCancel={onClose} label="Guardar venta pagada"/></form></Modal>;
}

function Expenses() {
  const {data,mutate,toast} = useAdmin(); const [create,setCreate] = useState(false); const [deleting,setDeleting] = useState(null); const [busy,setBusy] = useState(false); const [date,setDate] = useState('');
  const rows = data.expenses.filter(e => !date || String(e.date).slice(0,10) === date);
  const remove = async () => {setBusy(true); try {await mutate(`/admin/expenses/${deleting.id}`,undefined,'DELETE'); toast('Gasto eliminado'); setDeleting(null);} catch{} finally {setBusy(false);}};
  return <><Heading title="Gastos del negocio" description="Lleva un registro de lo que sale para conocer el balance real."><button className="btn primary" onClick={() => setCreate(true)}><Icon name="Plus" size={18}/>Registrar gasto</button></Heading><div className="admin-filters"><label className="admin-filter-field"><span className="field-label">Fecha de gastos</span><input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Fecha de gastos"/></label>{date && <button className="btn ghost small" onClick={() => setDate('')}>Ver todos</button>}<span className="muted">{rows.length} gasto(s) · {money(rows.reduce((n,e) => n+Number(e.amount),0))}</span></div><section className="card">{rows.length ? <div className="table-wrap"><table className="data-table responsive-table"><thead><tr><th>Descripción</th><th>Categoría</th><th>Fecha</th><th>Valor</th><th>Acciones</th></tr></thead><tbody>{rows.map(e => <tr key={e.id}><td data-label="Descripción"><strong>{e.description}</strong></td><td data-label="Categoría">{e.category}</td><td data-label="Fecha">{dateOnly(e.date)}</td><td data-label="Valor">{money(e.amount)}</td><td data-label="Acciones"><button className="btn ghost small" onClick={() => setDeleting(e)} aria-label={`Eliminar gasto ${e.description}`}><Icon name="Trash2" size={20}/>Eliminar gasto</button></td></tr>)}</tbody></table></div> : <Empty icon="Receipt" title="Cada gasto, registrado" description="Agrega insumos, transporte, servicios u otros gastos para calcular tu utilidad."/>}</section>{create && <ExpenseModal onClose={() => setCreate(false)}/>} {deleting && <Modal title="Eliminar gasto" onClose={() => setDeleting(null)}><p>¿Eliminar el gasto <strong>{deleting.description}</strong> por {money(deleting.amount)}? El balance se actualizará.</p><div className="form-actions"><button className="btn secondary" onClick={() => setDeleting(null)}>Cancelar</button><button className="btn danger" disabled={busy} onClick={remove}>{busy ? 'Eliminando…' : 'Eliminar gasto'}</button></div></Modal>}</>;
}
function ExpenseModal({onClose}) {
  const {mutate,toast} = useAdmin(); const [form,setForm] = useState({description:'',category:'Insumos',amount:'',date:isoDate()}); const [busy,setBusy] = useState(false); const [error,setError] = useState('');
  const submit = async e => {e.preventDefault(); setBusy(true); try {await mutate('/admin/expenses',{...form,amount:Number(form.amount)}); toast('Gasto registrado'); onClose();} catch(e) {setError(e.message);} finally {setBusy(false);}};
  return <Modal title="Registrar gasto" onClose={onClose}><form className="stack" onSubmit={submit}>{error && <div className="alert error">{error}</div>}<Field label="Descripción"><input required value={form.description} onChange={e => setForm(f => ({...f,description:e.target.value}))} placeholder="¿En qué se gastó?"/></Field><Field label="Categoría"><input required value={form.category} onChange={e => setForm(f => ({...f,category:e.target.value}))} list="expense-categories"/><datalist id="expense-categories"><option>Insumos</option><option>Transporte</option><option>Servicios</option><option>Herramientas</option><option>Otros</option></datalist></Field><div className="grid-2"><Field label="Valor (COP)"><input type="number" required min="1" step="1" value={form.amount} onChange={e => setForm(f => ({...f,amount:e.target.value}))}/></Field><Field label="Fecha"><input type="date" required value={form.date} onChange={e => setForm(f => ({...f,date:e.target.value}))}/></Field></div><p className="muted small-text">El costo de los repuestos consumidos ya se resta en el balance. Registra aquí los demás gastos para evitar contarlos dos veces.</p><FormActions busy={busy} onCancel={onClose} label="Registrar gasto"/></form></Modal>;
}

function itemWarrantyEnd(order,item) {
  if(item.warrantyUntil) return item.warrantyUntil;
  const days=Number(item.warrantyDays);
  if(!Number.isFinite(days) || days<=0) return null;
  const delivered=order.deliveredAt;
  const timestamp=new Date(delivered || '').getTime();
  return Number.isFinite(timestamp)?new Date(timestamp+days*86400000).toISOString():null;
}
function itemWarrantyAvailability(order,item) {
  const until=itemWarrantyEnd(order,item);
  const active=(order.warranties || []).some(entry=>entry.itemId===item.id && ['ABIERTA','EN PROCESO'].includes(entry.status));
  const covered=order.status==='ENTREGADO' && !!until && Number(item.warrantyDays)>0 && new Date(until).getTime()>=Date.now();
  return {until,eligible:covered&&!active,label:active?'Ya tiene una garantía abierta':covered?'Hasta '+dateOnly(until):'Garantía vencida o sin cobertura'};
}
function WarrantyWorkflowBadge({warranty}) {
  const stage=warrantyWorkflowStage(warranty);
  return <Badge tone={stage==='RECHAZADA'?'danger':['FINALIZADO','ENTREGADO'].includes(stage)?'success':stage==='EN PROCESO'?'info':stage==='SOLICITADA'?'warning':'neutral'}>{warrantyWorkflowLabel(warranty)}</Badge>;
}
function Warranties({notificationTarget,openRequestId}) {
  const context=useAdmin(); const {data,openOrder}=context;
  const [create,setCreate]=useState(false),[edit,setEdit]=useState(null),[filter,setFilter]=useState('');
  const priority={RECIBIDO:0,'EN PROCESO':1,FINALIZADO:2,SOLICITADA:3,ENTREGADO:4,RECHAZADA:5};
  const rows=data.warranties.filter(warranty=>!filter || warrantyWorkflowStage(warranty)===filter)
    .sort((a,b)=>(priority[warrantyWorkflowStage(a)]??6)-(priority[warrantyWorkflowStage(b)]??6) || String(a.createdAt).localeCompare(String(b.createdAt)));
  useEffect(()=>{if(!notificationTarget || !['workWarranty','warranty'].includes(notificationTarget.entityType))return;const found=data.warranties.find(warranty=>warranty.id===Number(notificationTarget.entityId));if(found)setEdit(found);},[openRequestId]);
  return <>
    <Heading title="Garantías" description="Cada garantía abre un nuevo ciclo con recepción, revisión, trabajo y entrega."><button className="btn primary" onClick={()=>setCreate(true)}><Icon name="Plus" size={18}/>Registrar garantía</button></Heading>
    <div className="alert"><Icon name="ShieldCheck" size={20}/><p>La cobertura se valida por equipo desde la entrega original. El nuevo ciclo conserva sus propias fotos, notas y estados, junto al historial anterior. Al recibir el equipo, comparte una nueva revisión antes de empezar.</p></div>
    <div className="admin-filters warranty-filters"><select value={filter} onChange={event=>setFilter(event.target.value)} aria-label="Filtrar garantías"><option value="">Todas las etapas</option>{['SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO','ENTREGADO','RECHAZADA'].map(stage=><option key={stage} value={stage}>{{SOLICITADA:'Recepción pendiente',RECIBIDO:'Recibidas / revisión pendiente','EN PROCESO':'En proceso',FINALIZADO:'Finalizadas por entregar',ENTREGADO:'Entregadas',RECHAZADA:'Rechazadas'}[stage]}</option>)}</select><span className="muted">{rows.length} garantía(s)</span></div>
    <section className="card">{rows.length?<div className="table-wrap"><table className="data-table responsive-table"><thead><tr><th>Ciclo / equipo</th><th>Cliente</th><th>Falla reportada</th><th>Registro</th><th>Etapa</th><th>Acciones</th></tr></thead><tbody>{rows.map(warranty=>{
      const order=data.orders.find(entry=>entry.id===warranty.orderId),item=order?.items.find(entry=>entry.id===warranty.itemId);
      return <tr key={warranty.id}><td data-label="Ciclo / equipo"><strong>{warranty.reference || 'GAR-'+warranty.id}</strong><small className="table-sub">{warranty.itemCode || item?.code} · {warranty.itemName || [item?.device,item?.brand,item?.model].filter(Boolean).join(' ')}</small><button type="button" className="text-link" onClick={()=>openOrder(warranty.orderId)}>{warranty.orderNumber || order?.number || 'Ver orden original'}</button></td><td data-label="Cliente">{warranty.customerName || nameOf(order?.customer) || '—'}</td><td data-label="Falla reportada" className="wrap-cell">{warranty.description}{warranty.resolution&&<small className="table-sub">Resultado: {warranty.resolution}</small>}</td><td data-label="Registro">{dateOnly(warranty.createdAt)}<small className="table-sub">{warranty.requestedBy==='CLIENTE'?'Solicitada por el cliente':'Registrada por la tienda'}</small></td><td data-label="Etapa"><WarrantyWorkflowBadge warranty={warranty}/></td><td data-label="Acciones"><button type="button" className="btn secondary small" onClick={()=>setEdit(warranty)}>Gestionar garantía</button></td></tr>;
    })}</tbody></table></div>:<Empty icon="ShieldCheck" title="Garantías bajo control" description="Registra una falla relacionada con un trabajo entregado para iniciar su nuevo ciclo de atención."/>}</section>
    {create&&<WarrantyModal onClose={()=>setCreate(false)} onCreated={setEdit}/>}
    {edit&&<WarrantyUpdate warranty={edit} onClose={()=>setEdit(null)}/>}
    <ShopWarrantiesAdmin {...context} initialSelectedId={['shopWarranty','shop_warranty'].includes(notificationTarget?.entityType)?Number(notificationTarget.entityId):null} openRequestId={openRequestId}/>
  </>;
}
function WarrantyModal({onClose,initialOrder=null,onCreated}) {
  const {data,mutate,toast,revision}=useAdmin();
  const [search,setSearch]=useState(''),[orderId,setOrderId]=useState(initialOrder?String(initialOrder.id):'');
  const [orders,setOrders]=useState(()=>data.orders.filter(order=>order.status==='ENTREGADO'));
  const [selectedOrder,setSelectedOrder]=useState(initialOrder),[loading,setLoading]=useState(!initialOrder);
  const [itemId,setItemId]=useState(''),[description,setDescription]=useState(''),[related,setRelated]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[searchError,setSearchError]=useState(''),[retry,setRetry]=useState(0);
  useEffect(()=>{
    if(initialOrder)return;
    let live=true;setLoading(true);setSearchError('');
    const timer=setTimeout(()=>api('/admin/orders?'+new URLSearchParams({originalStatus:'ENTREGADO',search})).then(result=>{if(live)setOrders(result.orders);}).catch(issue=>{if(live)setSearchError(issue.message);}).finally(()=>{if(live)setLoading(false);}),search?260:0);
    return()=>{live=false;clearTimeout(timer);};
  },[search,revision,retry,initialOrder?.id]);
  const order=initialOrder || orders.find(entry=>entry.id===Number(orderId)) || (selectedOrder?.id===Number(orderId)?selectedOrder:null);
  const options=selectedOrder && !orders.some(entry=>entry.id===selectedOrder.id)?[selectedOrder,...orders]:orders;
  const item=order?.items.find(entry=>entry.id===Number(itemId));
  const valid=!!item && itemWarrantyAvailability(order,item).eligible;
  const hasEligible=order?.items.some(entry=>itemWarrantyAvailability(order,entry).eligible);
  const submit=async event=>{event.preventDefault();setError('');if(!valid || !related){setError('Selecciona un equipo con garantía vigente y confirma la relación con el trabajo realizado.');return;}setBusy(true);try{const {warranty:created}=await mutate('/admin/warranties',{orderId:order.id,itemId:item.id,description:description.trim(),related:true});toast('Garantía registrada: nuevo ciclo de atención abierto');onClose();onCreated?.(created);}catch(issue){setError(issue.message);}finally{setBusy(false);}};
  return <Modal title="Registrar atención de garantía" onClose={onClose}><form onSubmit={submit} className="stack" aria-busy={busy}>
    {error&&<div className="alert error" role="alert">{error}</div>}
    {initialOrder?<div className="detail-summary"><strong>{initialOrder.number}</strong><span>{nameOf(initialOrder.customer)} · Trabajo entregado</span></div>:<><Search value={search} onChange={setSearch} placeholder="Buscar orden entregada, cliente, documento o código de equipo"/>{loading&&<p className="muted" role="status">Buscando trabajos entregados…</p>}{searchError&&<div className="alert error" role="alert"><p>{searchError}</p><button type="button" className="btn secondary small" onClick={()=>setRetry(value=>value+1)}>Reintentar búsqueda</button></div>}<Field label="Orden entregada" hint="La búsqueda incluye órdenes antiguas, aunque no aparezcan entre las recientes."><select required aria-label="Orden entregada" value={orderId} onChange={event=>{setOrderId(event.target.value);setSelectedOrder(options.find(entry=>entry.id===Number(event.target.value)) || null);setItemId('');}}><option value="">{!loading&&!options.length?'Sin órdenes entregadas con esa búsqueda':'Selecciona una orden'}</option>{options.map(entry=><option key={entry.id} value={entry.id}>{entry.number} · {nameOf(entry.customer)}</option>)}</select></Field></>}
    <Field label="Equipo cubierto"><select required aria-label="Equipo cubierto" value={itemId} onChange={event=>setItemId(event.target.value)} disabled={!order || busy}><option value="">Selecciona un equipo</option>{order?.items.map(entry=>{const coverage=itemWarrantyAvailability(order,entry);return <option key={entry.id} value={entry.id} disabled={!coverage.eligible}>{entry.code} · {[entry.device,entry.brand,entry.model].filter(Boolean).join(' ')} · {coverage.label}</option>;})}</select></Field>
    {order&&!hasEligible&&<div className="alert">No hay equipos disponibles para una nueva garantía: revisa sus plazos o gestiona la garantía que ya esté abierta.</div>}
    <Field label="Descripción de la falla" hint="Indica qué volvió a fallar y cómo se relaciona con el servicio realizado."><textarea required aria-label="Descripción de la falla" maxLength={3000} rows={4} value={description} onChange={event=>setDescription(event.target.value)}/></Field>
    <label className="check-line"><input type="checkbox" required checked={related} onChange={event=>setRelated(event.target.checked)}/>La falla está relacionada con el trabajo realizado</label>
    <p className="muted small-text">Se abre un nuevo ciclo con recepción, revisión inicial, trabajo y entrega para este equipo. La orden conserva el historial, los pagos y las evidencias del trabajo original.</p>
    <FormActions busy={busy} disabled={!valid || !related || !description.trim()} onCancel={onClose} label="Registrar garantía"/>
  </form></Modal>;
}
function WarrantyUpdate({warranty,onClose}) {
  const {data,mutate,toast,notifyOrder}=useAdmin();
  return <WarrantyWorkspace key={warranty.id} warranty={warranty} order={data.orders.find(entry=>entry.id===warranty.orderId)} onClose={onClose} mutate={mutate} toast={toast} notifyOrder={notifyOrder}/>;
}

function Settings() {
  const {data,mutate,toast} = useAdmin(); const [form,setForm] = useState(data.settings); const [blocked,setBlocked] = useState((data.settings.blockedDates || []).join('\n')); const [busy,setBusy] = useState(false); const [error,setError] = useState('');
  useEffect(() => {setForm(data.settings); setBlocked((data.settings.blockedDates || []).join('\n'));}, [data.settings]);
  const set = (key,value) => setForm(f => ({...f,[key]:value}));
  const schedule = Array.from({length:7},(_,day) => form.workingHours?.find(h => h.day === day) || {day,enabled:false,start:'09:00',end:'18:00'});
  const updateHour = (day,key,value) => set('workingHours',schedule.map(h => h.day === day ? {...h,[key]:value} : h));
  const submit = async e => {e.preventDefault(); setBusy(true); setError(''); try {const blockedDates = [...new Set(blocked.split(/[\n,]/).map(d => d.trim()).filter(Boolean))]; if(blockedDates.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(new Date(`${d}T12:00:00-05:00`).getTime()))) throw new Error('Escribe las fechas bloqueadas con el formato AAAA-MM-DD, una por línea.'); if(schedule.some(h => h.enabled && h.start >= h.end)) throw new Error('La hora de cierre debe ser posterior a la apertura en cada día activo.'); await mutate('/admin/settings',{...form,diagnosticFee:Number(form.diagnosticFee),warrantyDays:Number(form.warrantyDays),deliveryFee:Number(form.deliveryFee),slotMinutes:Number(form.slotMinutes),paymentSurchargePercent:Number(form.paymentSurchargePercent ?? 5),workingHours:schedule,blockedDates},'PATCH'); toast('Configuración actualizada');} catch(e) {setError(e.message);} finally {setBusy(false);}};
  return <><Heading title="Configuración del negocio" description="Ajusta los datos, las reglas y los horarios del taller."><a className="btn secondary" href="/api/admin/export" download><Icon name="Download" size={17}/>Exportar respaldo</a></Heading><form onSubmit={submit} className="settings-layout">{error && <div className="alert error settings-full" role="alert">{error}</div>}<section className="card settings-full"><div className="section-title"><h2>Datos del negocio</h2><Icon name="Store" size={20}/></div><div className="grid-3"><Field label="Nombre del negocio"><input required value={form.businessName || ''} onChange={e => set('businessName',e.target.value)}/></Field><Field label="Nombre del emisor (opcional)"><input value={form.ownerName || ''} onChange={e => set('ownerName',e.target.value)}/></Field><Field label="NIT / documento del emisor"><input required value={form.taxId || ''} onChange={e => set('taxId',e.target.value)}/></Field><Field label="WhatsApp del negocio"><input type="tel" value={form.phone || ''} onChange={e => set('phone',e.target.value)} placeholder="Número colombiano de 10 dígitos"/></Field><Field label="URL pública del portal" hint="Tu dirección Railway o dominio. Se usa en enlaces enviados al cliente."><input type="url" value={form.publicUrl || ''} onChange={e => set('publicUrl',e.target.value)} placeholder="https://gamerland.example"/></Field><Field label="Llave para pagos"><input required value={form.paymentKey || ''} onChange={e => set('paymentKey',e.target.value)}/></Field></div><Field label="Punto de entrega y recogida"><textarea required rows={2} value={form.meetingPoint || ''} onChange={e => set('meetingPoint',e.target.value)}/></Field></section><section className="card settings-full"><div className="section-title"><h2>Pagos, marca y redes</h2><Icon name="CreditCard" size={20}/></div><div className="grid-3"><Field label="Link de pago Wompi" hint="Opcional. Los pagos realizados mediante este link se verifican manualmente."><input type="url" value={form.paymentLink || ''} onChange={e=>set('paymentLink',e.target.value)} placeholder="https://gamerland.example/…"/></Field><Field label="Recargo del link de pago (%)"><input type="number" min="0" max="100" step="0.1" required value={form.paymentSurchargePercent ?? 5} onChange={e=>set('paymentSurchargePercent',e.target.value)}/></Field><Field label="Logo del negocio (URL o ruta pública)"><input value={form.logoUrl || ''} onChange={e=>set('logoUrl',e.target.value)}/></Field><Field label="Instagram (opcional)"><input type="url" value={form.instagramUrl || ''} onChange={e=>set('instagramUrl',e.target.value)}/></Field><Field label="TikTok (opcional)"><input type="url" value={form.tiktokUrl || ''} onChange={e=>set('tiktokUrl',e.target.value)}/></Field><Field label="Facebook del negocio (opcional)"><input type="url" value={form.facebookUrl || ''} onChange={e=>set('facebookUrl',e.target.value)}/></Field><Field label="Reseñas en Facebook (opcional)" hint="Se ofrece a todos los clientes, cualquiera que sea su calificación."><input type="url" value={form.facebookReviewUrl || ''} onChange={e=>set('facebookReviewUrl',e.target.value)}/></Field></div><div className="settings-payment-preview">{form.paymentQrUrl && <img src={form.paymentQrUrl} alt="Código QR recortado de pagos del negocio"/>}<div><strong>Llave / QR: {form.paymentKey}</strong><p className="muted small-text">Se utiliza el código QR recortado para facilitar su lectura. Comprueba el ingreso del dinero y registra cada abono desde la orden o pedido. El recargo del link de pago se calcula una sola vez sobre el total base.</p></div></div></section><section className="card"><div className="section-title"><h2>Valores y condiciones</h2><Icon name="Wallet" size={20}/></div><div className="grid-2"><Field label="Revisión técnica abonable (COP)"><input type="number" min="0" step="1" required value={form.diagnosticFee} onChange={e => set('diagnosticFee',e.target.value)}/></Field><Field label="Domicilio ida y vuelta (COP)"><input type="number" min="0" step="1" required value={form.deliveryFee} onChange={e => set('deliveryFee',e.target.value)}/></Field></div><Field label="Garantía base (días)" hint="Se usa como valor inicial en los nuevos servicios. Las órdenes conservan la garantía asignada a sus equipos."><input type="number" min="0" max="3650" step="1" required value={form.warrantyDays} onChange={e => set('warrantyDays',e.target.value)}/></Field><div className="alert"><Icon name="MapPin" size={18}/>Domicilios solo dentro de Villa Ejemplo urbana. No incluye veredas, afueras ni Barrio Ejemplo.</div><p className="muted small-text">Puedes aprobar una cita sin precio o confirmar el valor desde su detalle. El precio se publica al confirmarlo o finalizar el trabajo. La revisión se toma como abono del valor total. Pagar mediante el link de pago agrega el recargo configurado; el pago por llave o QR conserva el valor base.</p></section><section className="card"><div className="section-title"><h2>Días bloqueados</h2><Icon name="CalendarX" size={20}/></div><Field label="Fechas sin atención" hint="Una fecha por línea, con formato AAAA-MM-DD. También admite fechas separadas por comas."><textarea rows={6} value={blocked} onChange={e => setBlocked(e.target.value)} placeholder={'2026-12-25\n2027-01-01'}/></Field><p className="muted small-text">Usa este apartado para vacaciones, festivos o días en los que no puedas recibir nuevos trabajos. Las citas existentes se conservan.</p></section><section className="card settings-full"><div className="section-title"><h2>Disponibilidad del taller</h2><Icon name="CalendarClock" size={20}/></div><div className="schedule-header"><p className="muted">Los bloques disponibles respetan la duración de cada trabajo y las citas ya reservadas.</p><Field label="Intervalo entre horas de inicio (minutos)"><input type="number" min="15" max="240" step="15" required value={form.slotMinutes} onChange={e => set('slotMinutes',e.target.value)}/></Field></div><div className="schedule-grid">{[1,2,3,4,5,6,0].map(day => {const h = schedule.find(v => v.day === day); return <div className={`schedule-row ${h.enabled ? '' : 'closed'}`} key={day}><label className="check-line"><input type="checkbox" checked={h.enabled} onChange={e => updateHour(day,'enabled',e.target.checked)}/><strong>{dayNames[day]}</strong></label><Field label="Apertura"><input type="time" required={h.enabled} disabled={!h.enabled} value={h.start} onChange={e => updateHour(day,'start',e.target.value)}/></Field><span className="schedule-separator">a</span><Field label="Cierre"><input type="time" required={h.enabled} disabled={!h.enabled} value={h.end} onChange={e => updateHour(day,'end',e.target.value)}/></Field><Badge tone={h.enabled ? 'success' : 'neutral'}>{h.enabled ? 'Disponible' : 'Cerrado'}</Badge></div>;})}</div></section><div className="settings-save settings-full"><span className="muted small-text">Los cambios se aplican al guardar.</span><button className="btn primary" disabled={busy}><Icon name="Save" size={18}/>{busy ? 'Guardando…' : 'Guardar configuración'}</button></div></form></>;
}
