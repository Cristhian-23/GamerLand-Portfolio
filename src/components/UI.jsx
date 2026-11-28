import React, { useEffect, useId, useRef } from 'react';
import { Bell, BellOff, BellRing, CheckCheck, CreditCard, Facebook, Instagram, Music2, PackagePlus, PackageSearch, PackageX, ShoppingCart, Star, Tags, Clock3 } from 'lucide-react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Boxes, CalendarCheck, CalendarClock, CalendarDays, CalendarX, Camera, ChartNoAxesCombined, Check, ChevronLeft, ChevronRight, Circle, CircleAlert, CircleCheck, Clock, CloudOff, Copy, Download, ExternalLink, Eye, FileText, Gamepad2, History, Images, Inbox, Info, LayoutDashboard, Link, LockKeyhole, LogOut, MapPin, Menu, MessageCircle, MessageSquare, Monitor, NotebookPen, Package, PackageCheck, PackageOpen, Pencil, Phone, Plus, Receipt, RefreshCw, Save, Search, Send, Settings, Settings2, ShieldCheck, ShoppingBag, Sparkles, Store, Trash2, TrendingUp, TriangleAlert, Truck, Upload, UserRound, Users, Wallet, WifiOff, Wrench, X } from 'lucide-react';
const icons = { ArrowLeft, ArrowRight, ArrowUpRight, Boxes, CalendarCheck, CalendarClock, CalendarDays, CalendarX, Camera, ChartNoAxesCombined, Check, ChevronLeft, ChevronRight, Circle, CircleAlert, CircleCheck, Clock, CloudOff, Copy, Download, ExternalLink, Eye, FileText, Gamepad2, History, Images, Inbox, Info, LayoutDashboard, Link, LockKeyhole, LogOut, MapPin, Menu, MessageCircle, MessageSquare, Monitor, NotebookPen, Package, PackageCheck, PackageOpen, Pencil, Phone, Plus, Receipt, RefreshCw, Save, Search, Send, Settings, Settings2, ShieldCheck, ShoppingBag, Sparkles, Store, Trash2, TrendingUp, TriangleAlert, Truck, Upload, UserRound, Users, Wallet, WifiOff, Wrench, X };
Object.assign(icons, { Bell, BellOff, BellRing, CheckCheck, CreditCard, Facebook, Instagram, Music2, PackagePlus, PackageSearch, PackageX, ShoppingCart, Star, Tags, Clock3 });
export function Icon({ name, size = 20, ...props }) { const Component = icons[name] || Circle; return <Component size={size} strokeWidth={1.8} aria-hidden="true" {...props} />; }
export function Brand({ compact = false, light = false, ...props }) { return <span className={`brand ${light ? 'brand-light' : ''}`} {...props}><img className="brand-logo" src="/assets/demo-logo.svg" alt={compact ? 'GAMERLAND PC' : ''} width="52" height="52" />{!compact && <span>GAMERLAND<span className="brand-dot"> PC</span><small>TIERRA SOÑADA DE JUGADORES</small></span>}</span>; }
export function Badge({ children, tone = 'neutral', ...props }) { return <span className={`badge ${tone}`} {...props}><span className="badge-dot" />{children}</span>; }
export function Field({ label, children, hint, ...props }) { return <label className="field" {...props}><span className="field-label">{label}</span>{children}{hint && <span className="field-hint">{hint}</span>}</label>; }
export function Empty({ icon = 'Inbox', title, description, children }) { return <div className="empty-state"><span className="empty-icon"><Icon name={icon} size={28} /></span><h3>{title}</h3>{description && <p>{description}</p>}{children}</div>; }
export function Spinner({ small = false }) { return <span className={`spinner ${small ? 'small' : ''}`} role="status" aria-label="Cargando" />; }
export function Modal({ title, children, onClose, wide = false }) {
  const titleId = useId(), panel = useRef(null), closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const originalFocus = document.activeElement, previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.querySelector('button, input, select, textarea, a[href]')?.focus();
    const handler = event => {
      if (event.key === 'Escape') closeRef.current?.();
      if (event.key === 'Tab') {
        const elements = [...(panel.current?.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]') || [])].filter(el => el.getClientRects().length);
        const first = elements[0], last = elements.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', handler);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', handler); originalFocus?.focus?.(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose?.()}><section ref={panel} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}><header className="modal-heading"><h2 id={titleId}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Cerrar"><Icon name="X" /></button></header><div className="modal-content">{children}</div></section></div>;
}
