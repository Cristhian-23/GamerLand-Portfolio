export const shopQuotePending = order => order?.quotePending === true || order?.priceVisible === false || order?.total == null || (order?.quotePending == null && Number(order.total) <= 0);
export const productPricePending = product => product?.pricePending === true || product?.price == null || Number(product.price) <= 0;
export const hasAvailability = product => product?.hasAvailability === true;
export const availabilityLabel = product => hasAvailability(product) ? 'Hay disponibilidad' : product?.madeToOrder || product?.requested ? 'Por encargo' : 'Sin disponibilidad inmediata';
