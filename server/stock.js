export function reservedStock(db, inventoryId, beforeOrder = null) {
  if (db.prepare('SELECT stock_managed FROM inventory WHERE id=?').get(inventoryId)?.stock_managed === 0) return 0;
  const params = [inventoryId];
  let priority = '';
  if (beforeOrder) {
    priority = ' AND (o.confirmed_at < ? OR (o.confirmed_at = ? AND o.id < ?))';
    params.push(beforeOrder.confirmed_at, beforeOrder.confirmed_at, beforeOrder.id);
  }
  return db.prepare(`SELECT COALESCE(SUM(i.quantity),0) AS n FROM shop_order_items i JOIN shop_orders o ON o.id=i.order_id
    WHERE i.inventory_id=? AND o.inventory_committed=0 AND o.status IN ('CONFIRMADO','EN PREPARACION','LISTO')${priority}`).get(...params).n;
}
export function availableForManual(db, inventoryId) {
  const row = db.prepare('SELECT stock,stock_managed,manual_available FROM inventory WHERE id=?').get(inventoryId);
  if (!row) return 0;
  if (row.stock_managed === 0) return row.manual_available ? 1000000 : 0;
  return Math.max(0, row.stock - reservedStock(db, inventoryId));
}
