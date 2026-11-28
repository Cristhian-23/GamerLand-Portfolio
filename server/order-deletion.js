import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { HttpError, parse, paramId } from './validation.js';

const deletionSchema = z.object({ restoreStock: z.boolean().default(false) });
const generatedImage = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\.(jpg|png|webp)$/i;
const kinds = {
  orders: { kind: 'work', table: 'orders', items: 'order_items', payments: 'payments', history: 'history', warranties: 'warranties',
    notificationTypes: "('work','order')", warrantyTypes: "('workWarranty','warranty')", label: 'la orden de trabajo' },
  'shop-orders': { kind: 'shop', table: 'shop_orders', items: 'shop_order_items', payments: 'shop_payments', history: 'shop_history', warranties: 'shop_warranties',
    notificationTypes: "('shop','shopOrder','shop_order')", warrantyTypes: "('shopWarranty','shop_warranty')", label: 'el pedido' },
};

function restoreInventory(db, kind, orderId) {
  const quantities = kind === 'work'
    ? db.prepare(`SELECT p.inventory_id AS inventoryId,SUM(p.quantity) AS quantity,SUM(p.quantity*p.unit_cost) AS returnedCost
        FROM order_parts p JOIN order_items i ON i.id=p.item_id WHERE i.order_id=? AND p.stock_deducted=1 GROUP BY p.inventory_id`).all(orderId)
    : db.prepare(`SELECT inventory_id AS inventoryId,SUM(quantity) AS quantity,SUM(quantity*unit_cost) AS returnedCost
        FROM shop_order_items WHERE order_id=? AND stock_deducted=1 GROUP BY inventory_id`).all(orderId);
  for (const item of quantities) {
    const inventory = db.prepare('SELECT stock,cost FROM inventory WHERE id=?').get(item.inventoryId);
    if (!inventory) throw new HttpError(409, 'No se encontró un producto que debía regresar al inventario. No se eliminó ningún registro.');
    const stock = inventory.stock + item.quantity;
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0 || !Number.isSafeInteger(stock) || stock > 1000000) {
      throw new HttpError(409, 'La devolución superaría el máximo de existencias permitido. Revisa el inventario antes de eliminar; no se cambió ningún registro.');
    }
    // These are returned units, not a new purchase: preserve the original cost snapshots
    // and the remaining stock's current average without rounding each return to pesos.
    const average = (inventory.stock * inventory.cost + item.returnedCost) / stock;
    if (!Number.isFinite(average) || average < 0 || average > 10000000000) {
      throw new HttpError(409, 'No se pudo calcular un costo válido para las unidades devueltas. No se eliminó ningún registro.');
    }
    db.prepare('UPDATE inventory SET stock=?,cost=? WHERE id=?').run(stock, average, item.inventoryId);
  }
  return quantities.length > 0;
}

export function removeEvidenceFiles(uploadsDir, files) {
  const folder = path.resolve(uploadsDir);
  for (const filename of files) {
    // Only files created by our uploader may be removed. A legacy/corrupt filename
    // must never turn a database deletion into access outside the uploads folder.
    if (typeof filename !== 'string' || filename !== path.basename(filename) || !generatedImage.test(filename)) continue;
    const target = path.resolve(folder, filename);
    if (path.dirname(target) !== folder) continue;
    try {
      if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    } catch {
      // The database transaction already committed. A locked/orphan file must not
      // report a false failed deletion or invite a second inventory return.
      console.warn('No se pudo retirar un archivo de evidencia.');
    }
  }
}

// Common /api/admin middleware authenticates and checks the request origin first.
export function registerOrderDeletion(app, { db, uploadsDir }) {
  for (const [resource, config] of Object.entries(kinds)) {
    app.delete(`/api/admin/${resource}/:id`, (req, res) => {
      const orderId = paramId(req.params.id), input = parse(deletionSchema, req.body ?? {});
      const result = db.transaction(() => {
        const row = db.prepare(`SELECT id,inventory_committed FROM ${config.table} WHERE id=?`).get(orderId);
        if (!row) throw new HttpError(404, `No se encontró ${config.label}`);
        const files = config.kind === 'work' ? [...db.prepare('SELECT filename FROM evidence WHERE order_id=?').all(orderId),
          ...db.prepare('SELECT e.filename FROM warranty_evidence e JOIN warranties w ON w.id=e.warranty_id WHERE w.order_id=?').all(orderId)].map(photo => photo.filename) : [];
        const stockRestored = input.restoreStock && !!row.inventory_committed ? restoreInventory(db, config.kind, orderId) : false;
        // Reviews/notifications are polymorphic rather than protected by foreign keys.
        // Filter both entity type and id: a shop and a work order can share the same id.
        db.prepare(`DELETE FROM owner_notifications WHERE entity_type IN ${config.notificationTypes} AND entity_id=?`).run(orderId);
        db.prepare(`DELETE FROM owner_notifications WHERE entity_type IN ${config.warrantyTypes} AND entity_id IN
          (SELECT id FROM ${config.warranties} WHERE order_id=?)`).run(orderId);
        db.prepare("DELETE FROM owner_notifications WHERE entity_type='review' AND entity_id IN (SELECT id FROM reviews WHERE order_kind=? AND order_id=?)").run(config.kind, orderId);
        db.prepare('DELETE FROM reviews WHERE order_kind=? AND order_id=?').run(config.kind, orderId);
        db.prepare(`DELETE FROM ${config.warranties} WHERE order_id=?`).run(orderId);
        db.prepare(`DELETE FROM ${config.payments} WHERE order_id=?`).run(orderId);
        db.prepare(`DELETE FROM ${config.history} WHERE order_id=?`).run(orderId);
        if (config.kind === 'work') {
          db.prepare('DELETE FROM evidence WHERE order_id=?').run(orderId);
          db.prepare('DELETE FROM order_parts WHERE item_id IN (SELECT id FROM order_items WHERE order_id=?)').run(orderId);
        }
        db.prepare(`DELETE FROM ${config.items} WHERE order_id=?`).run(orderId);
        db.prepare(`DELETE FROM ${config.table} WHERE id=?`).run(orderId);
        // Do not delete customers, catalog entries, purchases, or sqlite_sequence.
        return { files, stockRestored };
      }).immediate();
      removeEvidenceFiles(uploadsDir, result.files);
      res.json({ deleted: true, stockRestored: result.stockRestored });
    });
  }
}
