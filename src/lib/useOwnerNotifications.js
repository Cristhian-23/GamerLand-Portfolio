import {useCallback,useEffect,useRef,useState} from 'react';
import {api} from './api';

const DEVICE_KEY='gamerland_owner_push_enabled';
const deviceEnabled=()=>{try{return localStorage.getItem(DEVICE_KEY)==='true';}catch{return false;}};
const rememberDevice=value=>{try{localStorage.setItem(DEVICE_KEY,String(value));}catch{}};
const applicationKey=value=>{
  const normalized=value.replace(/-/g,'+').replace(/_/g,'/');
  const raw=atob(normalized+'='.repeat((4-normalized.length%4)%4));
  return Uint8Array.from(raw,char=>char.charCodeAt(0));
};

export default function useOwnerNotifications(active,{onNew,onOpen,onUnauthorized}={}) {
  const [notifications,setNotifications]=useState([]),[unreadCount,setUnreadCount]=useState(0),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const [pushEnabled,setPushEnabled]=useState(deviceEnabled),[pushBusy,setPushBusy]=useState(false),[pushError,setPushError]=useState('');
  const supported=typeof window!=='undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const [permission,setPermission]=useState(()=>typeof Notification==='undefined'?'unavailable':Notification.permission);
  const callbacks=useRef({onNew,onOpen,onUnauthorized}),loaded=useRef(false),latestId=useRef(0),inFlight=useRef(false),pendingRefresh=useRef(false),activeRef=useRef(active);
  callbacks.current={onNew,onOpen,onUnauthorized};activeRef.current=active;
  const refresh=useCallback(async()=>{
    if(!activeRef.current)return;
    if(inFlight.current){pendingRefresh.current=true;return;}
    inFlight.current=true;if(!loaded.current)setLoading(true);
    try {
      const result=await api('/admin/notifications');
      if(!activeRef.current)return;
      const rows=result.notifications || [];
      const incoming=rows.filter(notification=>Number(notification.id)>latestId.current);
      if(loaded.current && incoming.length)callbacks.current.onNew?.(incoming);
      latestId.current=Math.max(latestId.current,Number(result.latestId || 0),...rows.map(notification=>Number(notification.id)));
      loaded.current=true;setNotifications(rows);setUnreadCount(Number(result.unreadCount || 0));setError('');
    }catch(error){if(activeRef.current){setError(error.message);if(error.status===401)callbacks.current.onUnauthorized?.();}}
    finally {inFlight.current=false;if(activeRef.current)setLoading(false);if(pendingRefresh.current){pendingRefresh.current=false;if(activeRef.current)void refresh();}}
  },[]);
  useEffect(()=>{
    if(!active){loaded.current=false;latestId.current=0;pendingRefresh.current=false;setNotifications([]);setUnreadCount(0);setLoading(false);return;}
    refresh();
    const visibleRefresh=()=>{if(document.visibilityState!=='hidden')refresh();};
    const timer=setInterval(visibleRefresh,30000);
    document.addEventListener('visibilitychange',visibleRefresh);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visibleRefresh);};
  },[active,refresh]);
  useEffect(()=>{
    if(!active || !supported)return;
    const message=event=>{
      if(event.data?.type==='GAMERLAND_NOTIFICATION'){
        refresh();
        if(event.data.notificationId)callbacks.current.onOpen?.(event.data.notificationId);
      }
    };
    navigator.serviceWorker.addEventListener('message',message);
    return()=>navigator.serviceWorker.removeEventListener('message',message);
  },[active,supported,refresh]);
  useEffect(()=>{
    if(!active || !supported || !deviceEnabled())return;
    let live=true;
    setPermission(Notification.permission);
    if(Notification.permission!=='granted'){rememberDevice(false);setPushEnabled(false);return;}
    // An earlier explicit opt-in may be restored after signing in; this never asks for permission.
    (async()=>{
      try {
        const registration=await navigator.serviceWorker.getRegistration('/sw.js');
        const subscription=registration && await registration.pushManager?.getSubscription();
        if(!live)return;
        if(!subscription){rememberDevice(false);setPushEnabled(false);return;}
        await api('/admin/notifications/subscriptions',{method:'POST',body:{subscription:subscription.toJSON()}});
        if(live)setPushEnabled(true);
      }catch(error){if(live){setPushEnabled(false);setPushError(error.message);}}
    })();
    return()=>{live=false;};
  },[active,supported]);
  const markRead=async id=>{await api(`/admin/notifications/${id}/read`,{method:'PATCH'});setNotifications(rows=>rows.map(row=>row.id===id?{...row,readAt:row.readAt || new Date().toISOString()}:row));await refresh();};
  const markAllRead=async()=>{await api('/admin/notifications/read-all',{method:'POST',body:{}});setNotifications(rows=>rows.map(row=>({...row,readAt:row.readAt || new Date().toISOString()})));setUnreadCount(0);await refresh();};
  const enablePush=async()=>{
    setPushBusy(true);setPushError('');
    try {
      if(!supported)throw new Error('Este navegador no admite avisos en segundo plano. Puedes consultar siempre la campana del panel.');
      const result=await Notification.requestPermission();setPermission(result);
      if(result!=='granted')throw new Error('El navegador no autorizó los avisos. Puedes cambiar el permiso en los ajustes de este sitio.');
      const {publicKey}=await api('/admin/notifications/push-config');
      if(!publicKey)throw new Error('Los avisos en segundo plano aún no están disponibles. Intenta de nuevo más tarde.');
      await navigator.serviceWorker.register('/sw.js');
      const registration=await navigator.serviceWorker.ready;
      const subscription=await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:applicationKey(publicKey)});
      await api('/admin/notifications/subscriptions',{method:'POST',body:{subscription:subscription.toJSON()}});
      rememberDevice(true);setPushEnabled(true);
    }catch(error){setPushError(error.message);}
    finally {setPushBusy(false);}
  };
  const revokeDevice=async()=>{
    if(typeof navigator!=='undefined' && 'serviceWorker' in navigator){
      const registration=await navigator.serviceWorker.getRegistration('/sw.js');
      const subscription=registration && await registration.pushManager?.getSubscription();
      if(subscription)await api('/admin/notifications/subscriptions',{method:'DELETE',body:{endpoint:subscription.endpoint}});
    }
    // Keep the browser subscription intact: the server revokes only this device's owner access.
    rememberDevice(false);setPushEnabled(false);
  };
  const disablePush=async()=>{setPushBusy(true);setPushError('');try{await revokeDevice();}catch(error){setPushError(error.message);}finally{setPushBusy(false);}};
  return {notifications,unreadCount,loading,error,refresh,markRead,markAllRead,pushEnabled,pushBusy,pushError,supported,permission,enablePush,disablePush,revokeDevice};
}
