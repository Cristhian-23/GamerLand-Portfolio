import { useCallback, useEffect, useRef, useState } from 'react';
import { api, phoneDisplay } from './api';

const EMPTY_CUSTOMER = { firstName: '', lastName: '', document: '', phone: '', address: '' };
const documentKey = value => String(value || '').trim().replace(/[.-]/g, '').toUpperCase();
const validDocument = value => /^[\dA-Za-z.-]{3,25}$/.test(String(value || '').trim()) && documentKey(value).length >= 3;
const contactFromResponse = value => ({ ...Object.fromEntries(Object.keys(EMPTY_CUSTOMER).map(field => [field, String(value[field] || '')])), phone: phoneDisplay(value.phone) });

export function useCustomerRegistration({ active = true, initialCustomer = EMPTY_CUSTOMER } = {}) {
  const [customer, setCustomer] = useState(() => contactFromResponse({ ...EMPTY_CUSTOMER, ...initialCustomer }));
  const [lookup, setLookup] = useState('');
  const [lookupStatus, setLookupStatus] = useState('idle');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [customerConfirmed, setCustomerConfirmed] = useState(false);
  const [confirmationBusy, setConfirmationBusy] = useState(false);
  const [confirmationMessage, setConfirmationMessage] = useState('');
  const [confirmationError, setConfirmationError] = useState('');
  const currentCustomer = useRef(customer);
  const activeRef = useRef(active);
  const controller = useRef(null);
  const requestNumber = useRef(0);
  const resolvedDocument = useRef('');
  const contactVersion = useRef(0);
  const saving = useRef(false);
  const mounted = useRef(true);
  currentCustomer.current = customer;
  activeRef.current = active;
  const key = documentKey(customer.document);
  const valid = validDocument(customer.document);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const findCustomer = useCallback(async () => {
    if (saving.current) return;
    const value = currentCustomer.current.document;
    if (!activeRef.current || !validDocument(value)) {
      setLookup('Escribe un documento válido, sin espacios, para buscar tu registro.');
      return;
    }
    const requestedDocument = documentKey(value);
    controller.current?.abort();
    const abortController = new AbortController();
    controller.current = abortController;
    const number = ++requestNumber.current;
    resolvedDocument.current = '';
    contactVersion.current++;
    setLookupBusy(true);
    setLookupStatus('pending');
    setCustomerConfirmed(false);
    setConfirmationMessage('');
    setConfirmationError('');
    setLookup('Buscando tu documento…');
    try {
      const data = await api('/public/customer-lookup', { method: 'POST', body: { document: requestedDocument }, signal: abortController.signal });
      if (number !== requestNumber.current || requestedDocument !== documentKey(currentCustomer.current.document) || !activeRef.current) return;
      resolvedDocument.current = requestedDocument;
      if (data.customer) {
        const filled = contactFromResponse(data.customer);
        currentCustomer.current = filled;
        setCustomer(filled);
        setLookupStatus('found');
        setLookup('Cliente encontrado. Completamos tus datos, incluido tu WhatsApp. Revisa y corrige lo que haya cambiado.');
      } else {
        setLookupStatus('new');
        setLookup('No encontramos un cliente con este documento. Completa tus datos y confirma que están correctos para guardar tu registro.');
      }
    } catch (error) {
      if (abortController.signal.aborted || number !== requestNumber.current || !activeRef.current) return;
      resolvedDocument.current = '';
      setLookupStatus('error');
      setLookup(error.message || 'No pudimos consultar tu documento. Intenta buscarlo nuevamente.');
    } finally {
      if (number === requestNumber.current && activeRef.current) setLookupBusy(false);
    }
  }, []);

  useEffect(() => {
    const cancelLookup = () => {
      controller.current?.abort();
      requestNumber.current++;
    };
    if (!active || !valid) { setLookupBusy(false); return cancelLookup; }
    // Returning to the contact step must preserve the client's corrections.
    if (resolvedDocument.current === key) return cancelLookup;
    setLookupBusy(true);
    setLookupStatus('pending');
    setLookup('Buscando tu documento…');
    const timer = window.setTimeout(findCustomer, 600);
    return () => {
      window.clearTimeout(timer);
      cancelLookup();
    };
  }, [active, key, valid, findCustomer]);

  const changeCustomer = useCallback((field, value) => {
    if (!(field in EMPTY_CUSTOMER) || saving.current) return;
    const previous = currentCustomer.current;
    const changedIdentity = field === 'document' && documentKey(value) !== documentKey(previous.document);
    if (changedIdentity) {
      controller.current?.abort();
      requestNumber.current++;
      resolvedDocument.current = '';
      setLookup('');
      setLookupStatus('idle');
      setLookupBusy(false);
    }
    const next = { ...(changedIdentity ? EMPTY_CUSTOMER : previous), [field]: field === 'phone' ? phoneDisplay(value) : value };
    contactVersion.current++;
    currentCustomer.current = next;
    setCustomer(next);
    setCustomerConfirmed(false);
    setConfirmationMessage('');
    setConfirmationError('');
  }, []);

  const confirmCustomer = useCallback(async () => {
    if (saving.current) return false;
    setConfirmationMessage('');
    setConfirmationError('');
    setCustomerConfirmed(false);
    const snapshot = Object.fromEntries(Object.entries(currentCustomer.current).map(([field, value]) => [field, String(value || '').trim()]));
    const requestedDocument = documentKey(snapshot.document);
    const digits = snapshot.phone.replace(/\D/g, '');
    const issue = !activeRef.current || !validDocument(snapshot.document) || resolvedDocument.current !== requestedDocument
      ? 'Busca primero tu documento para confirmar tus datos.'
      : !snapshot.firstName ? 'Escribe tu nombre antes de confirmar.'
      : !snapshot.lastName ? 'Escribe tu apellido antes de confirmar.'
      : !/^\d{8,15}$/.test(digits) ? 'Revisa tu teléfono antes de confirmar los datos.' : '';
    if (issue) { setConfirmationError(issue); return false; }
    const version = contactVersion.current;
    saving.current = true;
    setConfirmationBusy(true);
    try {
      const data = await api('/public/customer-confirmation', { method: 'POST', body: { customer: snapshot, confirmed: true } });
      // A late response must not replace another document or newly edited contact data.
      if (!mounted.current || version !== contactVersion.current || requestedDocument !== documentKey(currentCustomer.current.document)) return false;
      const saved = contactFromResponse(data.customer);
      currentCustomer.current = saved;
      setCustomer(saved);
      resolvedDocument.current = documentKey(saved.document);
      setLookupStatus('found');
      setCustomerConfirmed(true);
      setLookup('Registro de cliente guardado. Tus datos están disponibles para tus próximas solicitudes.');
      setConfirmationMessage('Datos guardados. Ya puedes continuar; no necesitas enviar toda la solicitud para conservar estos cambios.');
      return true;
    } catch (error) {
      if (mounted.current && version === contactVersion.current) setConfirmationError(error.message || 'No pudimos guardar tus datos. Intenta confirmar nuevamente.');
      return false;
    } finally {
      saving.current = false;
      if (mounted.current) setConfirmationBusy(false);
    }
  }, []);

  const readyToContinue = valid && resolvedDocument.current === key && !lookupBusy && !confirmationBusy && ['found', 'new'].includes(lookupStatus) && customerConfirmed;
  return { customer, changeCustomer, lookup, lookupBusy, lookupStatus, findCustomer, customerConfirmed, confirmCustomer, confirmationBusy, confirmationMessage, confirmationError, readyToContinue };
}
