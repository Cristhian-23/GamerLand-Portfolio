# Visibilidad gratuita en buscadores

La portada identifica a **GAMERLAND PC en Villa Ejemplo, Región Ejemplo** y explica sus servicios de reparación y mantenimiento de consolas y controles. No se añadieron anuncios, suscripciones ni APIs pagadas.

## Qué entrega la aplicación

- Título y descripción con nombre, ubicación y servicios; metadatos para compartir la página.
- Dirección canónica tomada de la URL pública configurada, sin depender del encabezado de la solicitud.
- Información estructurada de la organización y del sitio, con logo, teléfono público, redes y zona atendida. No publica el domicilio privado ni inventa reseñas o un local abierto al público.
- Contenido inicial en HTML con los servicios activos, disponible antes de cargar React. La aplicación mantiene su navegación y formularios habituales.
- `/robots.txt` con referencia a `/sitemap.xml`. El mapa incluye únicamente la portada pública.
- `noindex` en el panel, las consultas con parámetros y las respuestas de la API. Los enlaces de seguimiento, fotos privadas y facturas no se incluyen en el mapa. La autorización del servidor continúa protegiendo los registros; las instrucciones de buscadores no reemplazan esa protección.

En Railway, conserva `PUBLIC_URL=https://gamerland.example` mientras ésa sea la dirección compartida. Si cambias a otro dominio, actualiza la variable y reinicia el despliegue. El generador de metadatos admite una URL raíz HTTP/HTTPS completa, sin credenciales, rutas, parámetros ni fragmentos.

## Comprobación opcional sin pagar

Puedes registrar la dirección en [Google Search Console](https://search.google.com/search-console/about), verificar su propiedad y enviar `https://gamerland.example/sitemap.xml`. Si eliges la verificación mediante etiqueta HTML, tendrás que incorporar a la portada la etiqueta exacta que Google entregue. Esta cuenta y su verificación no se configuraron automáticamente.

Estas mejoras facilitan que el buscador comprenda y descubra la página. No garantizan una posición, la aparición en sugerencias ni una fecha de indexación. Google describe estas limitaciones en su [guía de SEO](https://developers.google.com/search/docs/fundamentals/seo-starter-guide).

## Verificación técnica

`tests/seo.test.js` comprueba el contenido público, mapa, metadatos, exclusión de consultas privadas, URL canónica, redirección de variantes de `index.html` y escape de nombres guardados. No crea registros en el taller publicado.
