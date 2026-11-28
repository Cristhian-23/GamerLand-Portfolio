import PDFDocument from 'pdfkit';

const cop = n => `$ ${Math.round(n).toLocaleString('es-CO')} COP`;
const day = v => new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium' }).format(new Date(v));

export function sendInvoice(res, order, settings) {
  const pdf = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 55, left: 48, right: 48 }, bufferPages: true,
    info: { Title: `Factura ${order.number}`, Author: settings.businessName } });
  res.type('application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="factura-${order.number}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  pdf.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
  pdf.pipe(res);
  const width = pdf.page.width - 96;
  const ensure = height => { if (pdf.y + height > pdf.page.height - 70) { pdf.addPage(); pdf.x = 48; } };
  const body = (value, options = {}) => pdf.text(value, 48, pdf.y, { width, ...options });
  const line = (label, value, bold = false) => {
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
    ensure(Math.max(24, pdf.heightOfString(label, { width: width - 130 }) + 8));
    const y = pdf.y;
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor('#17243c').text(label, 48, y, { width: width - 130 });
    const leftEnd = pdf.y;
    pdf.text(value, 48 + width - 130, y, { width: 130, align: 'right' });
    pdf.y = Math.max(leftEnd, pdf.y) + 7;
    pdf.x = 48;
  };
  pdf.font('Helvetica-Bold').fontSize(23).fillColor('#133D42');
  body(settings.businessName);
  pdf.font('Helvetica').fontSize(10).fillColor('#41546a');
  body(`NIT ${settings.taxId || 'No configurado'}`);
  if (settings.ownerName) body(settings.ownerName);
  if (settings.phone) body(`Contacto: +${settings.phone}`);
  pdf.moveDown(1.1);
  pdf.font('Helvetica-Bold').fontSize(17).fillColor('#17243c');
  body(`Factura / comprobante ${order.number}`);
  pdf.font('Helvetica').fontSize(10);
  body(`Entrega: ${day(order.deliveredAt)}`);
  body(`Cliente: ${order.customer.firstName} ${order.customer.lastName}`);
  body(`Documento: ${order.customer.document}   |   Teléfono: +${order.customer.phone}`);
  if (order.customer.address) body(`Dirección: ${order.customer.address}`);
  pdf.moveDown(1);
  let subtotal = 0;
  for (const item of order.items) {
    ensure(90);
    pdf.font('Helvetica-Bold').fontSize(11).fillColor('#133D42');
    body(`${item.code} · ${item.device} ${item.brand} ${item.model}`.trim());
    pdf.font('Helvetica').fontSize(9).fillColor('#41546a');
    if (item.serial) body(`Serie: ${item.serial}`);
    body(`Trabajo: ${item.serviceName}`);
    if (item.notes) {
      const height = pdf.heightOfString(item.notes, { width });
      ensure(Math.min(height + 20, 550));
      body(item.notes);
    }
    pdf.moveDown(0.6);
    if (order.orderType !== 'shop') line('Mano de obra', cop(item.laborCost));
    subtotal += item.laborCost;
    for (const part of item.partLines) {
      line(`${part.name} · ${part.quantity} × ${cop(part.unitPrice)}`, cop(part.quantity * part.unitPrice));
      subtotal += part.quantity * part.unitPrice;
    }
    line(order.orderType === 'shop' ? item.warrantyDays ? `Garantía del producto: ${item.warrantyDays} días` : 'Garantía del producto: por confirmar'
      : `Garantía relacionada con el trabajo: ${item.warrantyDays} días`, item.warrantyUntil ? day(item.warrantyUntil) : order.orderType === 'shop' ? 'Consulta a la tienda' : 'Sin garantía');
    pdf.moveDown(0.5);
  }
  ensure(160);
  if (subtotal < order.diagnosticFee) line('Ajuste al valor mínimo de revisión', cop(order.diagnosticFee - subtotal));
  if (order.deliveryFee) line('Recogida y entrega a domicilio', cop(order.deliveryFee));
  if (order.paymentFee) {
    line('Subtotal antes del medio de pago', cop(order.baseTotal));
    line(`Recargo por link de pago · ${order.paymentSurchargePercent}%`, cop(order.paymentFee));
  }
  line('TOTAL', cop(order.total), true);
  line('Pagos / abonos recibidos', cop(order.paid));
  line('SALDO', cop(order.balance), true);
  if (order.credit) line('SALDO A FAVOR', cop(order.credit), true);
  pdf.moveDown(0.7);
  pdf.font('Helvetica-Bold').fontSize(10);
  body('Pagos registrados');
  if (!order.payments.length) { pdf.font('Helvetica').fontSize(9); body('Sin pagos registrados.'); }
  for (const payment of order.payments) line(`${day(payment.at)} · ${payment.method}`, cop(payment.amount));
  ensure(65);
  pdf.moveDown(1);
  pdf.font('Helvetica').fontSize(9).fillColor('#41546a');
  body(order.orderType === 'shop' ? `Compra de mercancía. ${order.fulfillment === 'SHIPPING' ? 'El envío externo está a cargo del cliente y se paga por separado.' : 'Entrega según la modalidad acordada con la tienda.'} La garantía depende de la cobertura indicada para cada producto.`
    : `La revisión de ${cop(order.diagnosticFee)} se abona al valor total del trabajo. Garantía únicamente para fallos relacionados con el trabajo realizado.`);
  pdf.moveDown(0.6).fontSize(8);
  body('Comprobante comercial generado por GAMERLAND PC. No es una factura electrónica validada por la DIAN.');
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    const bottomMargin = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    pdf.font('Helvetica').fontSize(8).fillColor('#65778b').text(`${order.number} · Página ${i + 1} de ${range.count}`, 48, pdf.page.height - 42,
      { width, align: 'center', lineBreak: false });
    pdf.page.margins.bottom = bottomMargin;
  }
  pdf.end();
}

export function sendShopInvoice(res, order, settings) {
  const invoice = { ...order, diagnosticFee: 0,
    items: order.items.map((item, index) => ({ ...item, code: `${order.number}-P${String(index + 1).padStart(2, '0')}`,
      device: item.name, brand: '', model: '', serial: '', serviceName: 'Venta de mercancía', laborCost: 0,
      notes: item.warrantyDays ? `Garantía del producto: ${item.warrantyDays} días.` : 'La cobertura de garantía de esta categoría está pendiente de confirmación con la tienda.',
      partLines: [{ name: item.name, quantity: item.quantity, unitPrice: item.unitPrice }] })),
  };
  sendInvoice(res, invoice, settings);
}
