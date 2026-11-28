# Importar un catálogo con fotos

En el panel de la tienda, abre **Inventario → Importar catálogo**, selecciona el archivo JSON preparado y revisa el número de fichas, fotos y categorías. Pulsa **Importar borradores** para cargarlo en la instalación donde tienes la sesión abierta.

Los productos nuevos se crean privados, con costo y precio por completar y **Disponible: Sí**. Revisa los nombres sugeridos, modelos y fotos que contienen surtidos antes de publicarlos. Desde **Editar**, ajusta costo, precio y **¿Disponible? Sí / No**. Configura plazos y garantías en **Categorías**.

**Publicar catálogo con fotos** muestra las fichas seleccionadas y conserva su disponibilidad Sí/No. El cliente verá disponibilidad y, si falta el precio, **Precio por confirmar**. Puede enviar su solicitud sin pagar; la tienda cotiza todos los artículos del pedido antes de confirmar el total y recibir abonos. **Marcar todo disponible** pone Sí en todos los productos actuales mediante una acción explícita; luego puedes cambiar cualquier ficha a No y el sistema conserva esa elección.

Si el cliente no encuentra un producto, puede describirlo desde **Solicitar por encargo**. La solicitud usa el mismo registro de cliente, opciones de entrega y seguimiento de pedidos, y genera un aviso en el panel de la tienda. El artículo solicitado se crea como una ficha privada para gestionar su costo y disponibilidad, dentro de **Solicitudes por encargo**.

El importador conserva los productos y categorías existentes. Omite una ficha cuando coincide su SKU, nombre y categoría; no agrega fotos ni cambia sus precios o disponibilidad. Un SKU existente con otro nombre o categoría genera un conflicto que debes resolver antes de importar.

## Formato del archivo

El JSON usa `format: "gamerland.catalog.v1"`, una lista `categories` y una lista `products`. Cada producto necesita `sku`, `name`, `category`, una descripción opcional y `photos`. Cada foto incluye su nombre, `mimeType: "image/jpeg"` y `data` con el JPEG codificado en base64, sin prefijo `data:`.

```json
{
  "format": "gamerland.catalog.v1",
  "categories": [{"name": "Cables y adaptadores"}],
  "products": [{
    "sku": "GL-CAB-AUX-001",
    "name": "Cable auxiliar de audio",
    "category": "Cables y adaptadores",
    "description": "Cable de audio con conectores de 3,5 mm.",
    "photos": [{
      "name": "cable-auxiliar.jpg",
      "mimeType": "image/jpeg",
      "data": "BASE64_DEL_ARCHIVO_JPG"
    }]
  }]
}
```

El texto `BASE64_DEL_ARCHIVO_JPG` del ejemplo es un marcador, no una foto válida. El archivo final debe incluir los datos reales de cada imagen.

Límites por importación: JSON de hasta 64 MiB, 30 categorías, 200 productos y 200 fotos; cada JPEG admite hasta 8 MiB y las imágenes suman hasta 48 MiB una vez decodificadas. Los textos admiten SKU de 60 caracteres, nombre de 160, categoría de 80 y descripción de 3000. Las categorías nuevas quedan activas, con plazo y garantía por confirmar y venta bajo pedido desactivada.

La carga usa la sesión privada existente de la tienda y `POST /api/admin/inventory/import`, con el JSON adjunto como archivo multipart en el campo `catalog`. El servidor valida nuevamente el contenido y devuelve cuántas fichas, fotos y categorías creó y cuántas fichas omitió.
