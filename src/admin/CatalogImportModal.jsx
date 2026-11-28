import React, {useState} from 'react';
import {Field, Icon, Modal, Spinner} from '../components/UI';

const MIB = 1024 * 1024;
const validText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

function catalogSummary(catalog) {
  if (!catalog || catalog.format !== 'gamerland.catalog.v1') throw new Error('Este archivo no es un catálogo de GAMERLAND. Selecciona el JSON preparado para importar.');
  if (!Array.isArray(catalog.categories) || catalog.categories.length > 30) throw new Error('El catálogo debe incluir una lista de hasta 30 categorías.');
  if (!catalog.categories.every(category => category && validText(category.name, 80))) throw new Error('Revisa los nombres de las categorías del archivo.');
  if (!Array.isArray(catalog.products) || !catalog.products.length || catalog.products.length > 200) throw new Error('El catálogo debe contener entre 1 y 200 fichas de productos.');
  const skus = new Set();
  let photos = 0, imageBytes = 0;
  for (const product of catalog.products) {
    if (!product || !validText(product.sku, 60) || !validText(product.name, 160) || !validText(product.category, 80)) throw new Error('Cada producto necesita un SKU, un nombre y una categoría válidos.');
    if (product.description !== undefined && (typeof product.description !== 'string' || product.description.length > 3000)) throw new Error(`Revisa la descripción de ${product.sku}.`);
    const sku = product.sku.trim();
    if (skus.has(sku)) throw new Error(`El SKU ${sku} aparece más de una vez en el archivo.`);
    skus.add(sku);
    if (!Array.isArray(product.photos) || !product.photos.length || product.photos.length > 200) throw new Error(`El producto ${sku} necesita una lista de fotos.`);
    photos += product.photos.length;
    for (const photo of product.photos) {
      if (!photo || typeof photo.name !== 'string' || !photo.name.trim() || photo.mimeType !== 'image/jpeg' || typeof photo.data !== 'string' || !photo.data.length || photo.data.length % 4 !== 0) throw new Error(`Revisa las fotos de ${sku}: deben ser JPG con sus datos incluidos en el archivo.`);
      const bytes = photo.data.length * 3 / 4 - (photo.data.endsWith('==') ? 2 : photo.data.endsWith('=') ? 1 : 0);
      if (bytes > 8 * MIB) throw new Error(`Una foto de ${sku} supera los 8 MB permitidos.`);
      imageBytes += bytes;
    }
  }
  if (photos > 200 || imageBytes > 48 * MIB) throw new Error('El catálogo supera el límite de 200 fotos o 48 MB de imágenes. Divídelo en archivos más pequeños.');
  return {products: catalog.products.length, photos, categories: catalog.categories.length};
}

export default function CatalogImportModal({mutate, toast, onClose}) {
  const [selection, setSelection] = useState(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!busy) onClose(); };

  const chooseFile = async event => {
    const file = event.target.files?.[0];
    setSelection(null); setError('');
    if (!file) return;
    if (file.size > 64 * MIB) { setError('El archivo supera los 64 MB permitidos. Selecciona un catálogo más pequeño.'); return; }
    setReading(true);
    try {
      let catalog;
      try { catalog = JSON.parse(await file.text()); }
      catch { throw new Error('No pudimos leer este archivo. Selecciona el JSON del catálogo, sin comprimirlo en ZIP.'); }
      const summary = catalogSummary(catalog);
      setSelection({file, summary});
    } catch (err) { setError(err.message); }
    finally { setReading(false); }
  };

  const submit = async event => {
    event.preventDefault();
    if (!selection || busy || reading) return;
    setBusy(true); setError('');
    try {
      const body = new FormData();
      body.append('catalog', selection.file);
      const result = await mutate('/admin/inventory/import', body);
      toast(`Catálogo importado: ${result.imported} ficha(s), ${result.photosImported} foto(s) y ${result.categoriesCreated} categoría(s) nuevas.${result.skipped ? ` ${result.skipped} ficha(s) ya existían.` : ''}`);
      onClose();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  return <Modal title="Importar catálogo" onClose={close}>
    <form onSubmit={submit} className="stack" aria-busy={busy || reading}>
      <p className="muted">Carga el archivo JSON preparado con los nombres, SKU, categorías y fotos. Los productos nuevos quedarán privados, con precio y costo por completar y Disponible: Sí.</p>
      <Field label="Archivo JSON del catálogo" hint="Selecciona el catálogo preparado, hasta 64 MB. Las fotos JPG ya vienen incluidas.">
        <input type="file" accept=".json,application/json" onChange={chooseFile} disabled={busy || reading}/>
      </Field>
      {error && <div className="alert error" role="alert">{error}</div>}
      {reading && <p className="inline-success" role="status"><Spinner small/>Revisando el archivo…</p>}
      {selection && <section className="detail-summary" aria-label="Resumen del archivo seleccionado" aria-live="polite">
        <strong>{selection.summary.products} ficha(s) de productos</strong>
        <span>{selection.summary.photos} foto(s) · {selection.summary.categories} categoría(s) en el archivo</span>
        <span>{selection.file.name}</span>
      </section>}
      <div className="admin-guide">
        <strong>Revisa cada ficha antes de publicarla</strong>
        <p>Comprueba los nombres y modelos sugeridos. Algunas fotos muestran muestrarios o varios productos y necesitan revisión. Después ajusta costo, precio y Disponible: Sí/No en Inventario, y los plazos y garantía en Categorías.</p>
        <p>Las fichas que ya tengan el mismo SKU, nombre y categoría se omiten; sus datos y fotos se conservan.</p>
      </div>
      {busy && <p className="inline-success" role="status"><Spinner small/>Importando las fotos y creando los borradores. Mantén esta pantalla abierta.</p>}
      <div className="form-actions">
        <button type="button" className="btn secondary" disabled={busy} onClick={close}>Cancelar</button>
        <button type="submit" className="btn primary" disabled={busy || reading || !selection}><Icon name="Upload" size={18}/>{busy ? 'Importando…' : 'Importar borradores'}</button>
      </div>
    </form>
  </Modal>;
}
