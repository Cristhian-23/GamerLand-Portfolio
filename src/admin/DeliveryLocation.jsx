import React, {useId} from 'react';
import {Icon} from '../components/UI';
import {deliveryMapLinks} from '../lib/deliveryLocation';
import './delivery-location.css';

export default function DeliveryLocation({address, neighborhood, notes, city, department, country, heading = 'Recogida y entrega a domicilio'}) {
  const headingId = useId();
  const location = deliveryMapLinks(address, {neighborhood, city, department, country});
  return <section className="delivery-location" aria-labelledby={headingId}>
    <div className="delivery-location-heading"><Icon name="Truck" size={19}/><h3 id={headingId}>{heading}</h3></div>
    {location ? <>
      <p className="delivery-location-address"><Icon name="MapPin" size={17}/><span>{address.trim()}</span></p>
      {neighborhood?.trim() && <p className="delivery-location-neighborhood"><strong>Barrio:</strong> {neighborhood.trim()}</p>}
      {notes?.trim() && <p className="delivery-location-notes">{notes.trim()}</p>}
      <iframe className="delivery-location-map" title="Mapa de la dirección registrada para el domicilio" src={location.embed} loading="lazy" referrerPolicy="no-referrer" allowFullScreen/>
      <div className="delivery-location-actions">
        <a className="btn secondary small" href={location.directions} target="_blank" rel="noopener noreferrer"><Icon name="MapPin" size={16}/>Cómo llegar</a>
        <a className="text-link" href={location.search} target="_blank" rel="noopener noreferrer">Abrir en Google Maps<Icon name="ArrowUpRight" size={16}/></a>
      </div>
      <p className="delivery-location-hint">El mapa busca la dirección escrita en la orden. Confirma con el cliente el punto exacto de recogida.</p>
    </> : <p className="delivery-location-hint">La orden no tiene una dirección de domicilio registrada. Confírmala con el cliente antes de recoger los equipos.</p>}
  </section>;
}
