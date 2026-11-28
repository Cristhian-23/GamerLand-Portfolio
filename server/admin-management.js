import fs from 'node:fs';
import path from 'node:path';
import { HttpError, parse, paramId, date, agendaBlockSchema } from './validation.js';
import { bogotaDate, occupied } from './domain.js';

const blockFromRow = row => row && ({ id: row.id, date: row.date, start: row.start, end: row.end, note: row.note });
const resources = {
  categories: { table: 'categories', label: 'la categoría', references: [['services', 'category_id'], ['inventory', 'category_id'], ['shop_order_items', 'category_id']],
    conflict: 'La categoría está asignada a servicios, productos o pedidos históricos. Reasigna los registros que puedas editar o inactiva la categoría para conservar el historial.' },
  services: { table: 'services', label: 'el servicio', photoKind: 'service', references: [['order_items', 'service_id']],
    conflict: 'El servicio está asociado a una orden de trabajo. Inactívalo para ocultarlo sin borrar el historial.' },
  inventory: { table: 'inventory', label: 'el producto', photoKind: 'product', references: [['order_parts', 'inventory_id'], ['sale_items', 'inventory_id'], ['shop_order_items', 'inventory_id'], ['inventory_purchases', 'inventory_id']],
    conflict: 'El producto tiene compras, ventas, repuestos u órdenes asociadas. Ocúltalo del catálogo para conservar el historial y la contabilidad.' },
  customers: { table: 'customers', label: 'el cliente', references: [['orders', 'customer_id'], ['shop_orders', 'customer_id'], ['sales', 'customer_id']],
    conflict: 'El cliente tiene órdenes, pedidos o ventas asociados. Conserva su registro para mantener el historial y la contabilidad.' },
};

// Registered after the shared /api/admin authentication and origin middleware.
export function registerAdminManagement(app, { db, uploadsDir, isoNow }) {
  for (const [resource, config] of Object.entries(resources)) {
    app.delete(`/api/admin/${resource}/:id`, (req, res) => {
      const recordId = paramId(req.params.id);
      const photos = db.transaction(() => {
        const row = db.prepare(`SELECT * FROM ${config.table} WHERE id=?`).get(recordId);
        if (!row) throw new HttpError(404, `No se encontró ${config.label}`);
        if (resource === 'inventory' && row.stock > 0) throw new HttpError(409, 'El producto todavía tiene existencias. Ocúltalo del catálogo o corrige las existencias antes de eliminarlo; los registros con compras o movimientos se conservan.');
        for (const [table, column] of config.references) {
          if (db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).get(recordId)) throw new HttpError(409, config.conflict);
        }
        const attached = config.photoKind ? db.prepare('SELECT filename FROM catalog_photos WHERE owner_type=? AND owner_id=?').all(config.photoKind, recordId) : [];
        if (config.photoKind) db.prepare('DELETE FROM catalog_photos WHERE owner_type=? AND owner_id=?').run(config.photoKind, recordId);
        db.prepare(`DELETE FROM ${config.table} WHERE id=?`).run(recordId);
        return attached;
      }).immediate();
      for (const photo of photos) fs.rmSync(path.join(uploadsDir, path.basename(photo.filename)), { force: true });
      res.json({ deleted: true });
    });
  }

  app.get('/api/admin/agenda-blocks', (req, res) => {
    const day = req.query.date === undefined ? null : parse(date, req.query.date);
    const rows = day
      ? db.prepare('SELECT * FROM agenda_blocks WHERE date=? ORDER BY start,id LIMIT 500').all(day)
      : db.prepare('SELECT * FROM agenda_blocks WHERE date>=? ORDER BY date,start,id LIMIT 500').all(bogotaDate(isoNow()));
    res.json({ blocks: rows.map(blockFromRow) });
  });
  const validateBlock = (input, excludeId = -1) => {
    const start = new Date(`${input.date}T${input.start}:00-05:00`).toISOString();
    const end = new Date(`${input.date}T${input.end}:00-05:00`).toISOString();
    if (occupied(db, start, end)) throw new HttpError(409, 'El bloqueo se cruza con una cita aprobada o propuesta. Reprograma esa cita antes de bloquear el intervalo.');
    if (db.prepare('SELECT id FROM agenda_blocks WHERE date=? AND start<? AND end>? AND id!=? LIMIT 1').get(input.date, input.end, input.start, excludeId)) {
      throw new HttpError(409, 'Ese intervalo se cruza con otro bloqueo. Edita el bloqueo existente o selecciona otro horario.');
    }
  };
  app.post('/api/admin/agenda-blocks', (req, res) => {
    const input = parse(agendaBlockSchema, req.body);
    const block = db.transaction(() => {
      validateBlock(input);
      const added = db.prepare('INSERT INTO agenda_blocks(date,start,end,note,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(input.date, input.start, input.end, input.note, isoNow(), isoNow());
      return blockFromRow(db.prepare('SELECT * FROM agenda_blocks WHERE id=?').get(added.lastInsertRowid));
    }).immediate();
    res.status(201).json({ block });
  });
  app.patch('/api/admin/agenda-blocks/:id', (req, res) => {
    const blockId = paramId(req.params.id);
    const block = db.transaction(() => {
      const old = blockFromRow(db.prepare('SELECT * FROM agenda_blocks WHERE id=?').get(blockId));
      if (!old) throw new HttpError(404, 'No se encontró el bloqueo');
      const input = parse(agendaBlockSchema, { ...old, ...req.body });
      validateBlock(input, blockId);
      db.prepare('UPDATE agenda_blocks SET date=?,start=?,end=?,note=?,updated_at=? WHERE id=?').run(input.date, input.start, input.end, input.note, isoNow(), blockId);
      return blockFromRow(db.prepare('SELECT * FROM agenda_blocks WHERE id=?').get(blockId));
    }).immediate();
    res.json({ block });
  });
  app.delete('/api/admin/agenda-blocks/:id', (req, res) => {
    const blockId = paramId(req.params.id);
    if (!db.prepare('DELETE FROM agenda_blocks WHERE id=?').run(blockId).changes) throw new HttpError(404, 'No se encontró el bloqueo');
    res.json({ deleted: true });
  });
}
