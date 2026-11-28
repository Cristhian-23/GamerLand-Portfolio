const DEFAULT_PUBLIC_URL = 'https://gamerland.example/';
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const descriptionFor = name => `${name} en Villa Ejemplo: reparación y mantenimiento de consolas y controles. Repuestos, accesorios y agenda de servicios con seguimiento en línea.`;

// Never use a request Host or a customer token to construct search metadata.
export function seoPublicUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return DEFAULT_PUBLIC_URL;
    return `${url.origin}/`;
  } catch { return DEFAULT_PUBLIC_URL; }
}

export function businessStructuredData(settings) {
  const name = settings.businessName || 'GAMERLAND PC', url = seoPublicUrl(settings.publicUrl);
  const sameAs = [...new Set([settings.facebookUrl || settings.facebookReviewUrl, settings.instagramUrl, settings.tiktokUrl].filter(value => {
    try { const link = new URL(value); return ['https:', 'http:'].includes(link.protocol) && !link.username && !link.password; } catch { return false; }
  }))];
  const digits = String(settings.phone || '').replace(/\D/g, '');
  return {
    '@context': 'https://schema.org', '@graph': [
      { '@type': 'Organization', '@id': `${url}#business`, name, url, description: descriptionFor(name),
        logo: `${url}assets/demo-logo.svg`, image: `${url}assets/demo-workshop.svg`,
        ...(digits ? { telephone: `+${digits.length === 10 ? '57' : ''}${digits}` } : {}),
        ...(sameAs.length ? { sameAs } : {}),
        areaServed: { '@type': 'City', name: 'Villa Ejemplo', containedInPlace: { '@type': 'AdministrativeArea', name: 'Región Ejemplo, Colombia' } },
      },
      { '@type': 'WebSite', '@id': `${url}#website`, name, url, inLanguage: 'es-CO', publisher: { '@id': `${url}#business` } },
    ],
  };
}

function publicPreview(settings, services) {
  const name = escapeHtml(settings.businessName || 'GAMERLAND PC');
  const phone = String(settings.phone || '').replace(/\D/g, '');
  const whatsappPhone = phone.length === 10 ? `57${phone}` : phone;
  const names = services.map(service => `<li>${escapeHtml(service.name)}</li>`).join('');
  return `<main class="public-preview"><img src="/assets/demo-logo.svg" alt="${name}" width="112" height="112"/><h1>${name} en Villa Ejemplo</h1><p>Mantenimiento y reparación de consolas y controles de videojuegos en Villa Ejemplo, Región Ejemplo. Trabajamos con cita desde un taller en casa y puedes seguir el avance de tu equipo en línea.</p><h2>Servicios para tus equipos</h2>${names ? `<ul>${names}</ul>` : '<p>Mantenimiento, diagnóstico y reparación de consolas y controles.</p>'}<h2>Repuestos y accesorios</h2><p>Consulta nuestra tienda y solicita tus productos. El taller confirma la disponibilidad y las condiciones del pedido.</p><h2>Punto de encuentro para entregas con cita</h2><p>${escapeHtml(settings.meetingPoint || 'Coordinamos contigo la entrega y recogida en Villa Ejemplo.')}</p><p>El Punto Demo es el punto de encuentro para entregar y recoger equipos en el día y la hora acordados. Trabajamos desde un taller en casa; no tenemos un local comercial allí.</p><p>Domicilio dentro de Villa Ejemplo urbana, sin Barrio Ejemplo, veredas ni afueras.</p>${whatsappPhone ? `<a class="btn primary" href="https://gamerland.example/contact-demo/${whatsappPhone}">Contactar a ${name} por WhatsApp</a>` : ''}<noscript><p>Activa JavaScript para consultar la agenda, enviar solicitudes y seguir tus órdenes. También puedes contactarnos por WhatsApp.</p></noscript></main>`;
}

export function renderSeoHtml(template, { settings, services = [], indexable, owner = false, notFound = false }) {
  const name = settings.businessName || 'GAMERLAND PC', url = seoPublicUrl(settings.publicUrl);
  const title = indexable ? `${name} Villa Ejemplo | Reparación de consolas` : `${notFound ? 'Página no encontrada' : owner ? 'Acceso privado al taller' : 'Consulta privada'} | ${name}`;
  const description = indexable ? descriptionFor(name) : 'Acceso privado de GAMERLAND PC. Consulta tus solicitudes mediante tu enlace de seguimiento o ingresa al panel de la tienda.';
  const robots = indexable ? 'index, follow, max-image-preview:large' : 'noindex, nofollow';
  let head = `<meta name="robots" content="${robots}"/>`;
  if (indexable) {
    head += `<link rel="canonical" href="${escapeHtml(url)}"/><meta property="og:type" content="website"/><meta property="og:locale" content="es_CO"/><meta property="og:site_name" content="${escapeHtml(name)}"/><meta property="og:title" content="${escapeHtml(title)}"/><meta property="og:description" content="${escapeHtml(description)}"/><meta property="og:url" content="${escapeHtml(url)}"/><meta property="og:image" content="${escapeHtml(`${url}assets/demo-logo.svg`)}"/><meta property="og:image:alt" content="Logo de ${escapeHtml(name)}"/><meta name="twitter:card" content="summary"/>`;
    // JSON is data, never executable script. Escaping < prevents a stored </script> sequence.
    head += `<script type="application/ld+json">${JSON.stringify(businessStructuredData(settings)).replace(/</g, '\\u003c')}</script>`;
  }
  const preview = indexable ? publicPreview(settings, services) : `<main class="public-preview"><h1>${notFound ? 'Página no encontrada' : owner ? 'Acceso al taller' : 'Consulta privada'}</h1><p>${notFound ? 'La dirección solicitada no existe.' : 'Activa JavaScript para continuar.'}</p><a href="/">Volver a GAMERLAND PC</a></main>`;
  return template.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta\s+name="description"[^>]*>/i, () => `<meta name="description" content="${escapeHtml(description)}"/>`)
    .replace('</head>', () => `${head}</head>`)
    .replace(/<div id="root">[\s\S]*?<\/div>/, () => `<div id="root">${preview}</div>`);
}

export function registerSearchFiles(app, settings) {
  app.get('/robots.txt', (_req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=300').send(`User-agent: *\nAllow: /\n\n# Private pages return noindex; crawlers must be able to read that directive.\nSitemap: ${seoPublicUrl(settings().publicUrl)}sitemap.xml\n`));
  app.get('/sitemap.xml', (_req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=300').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${escapeHtml(seoPublicUrl(settings().publicUrl))}</loc></url></urlset>\n`));
}
