import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { COMMERCE_SETTINGS, migrateCommerce } from './commerce-database.js';
import { migrateWarrantyCycles } from './warranty-database.js';

export const DEFAULT_SETTINGS = {
  businessName: 'GAMERLAND PC', ownerName: '', taxId: 'DEMO-NIT', phone: '570000000000', publicUrl: '',
  meetingPoint: 'Punto de encuentro de prueba (ubicación ficticia)',
  ...COMMERCE_SETTINGS, diagnosticFee: 20000, warrantyDays: 30, deliveryFee: 10000,
  deliveryZone: 'Zona urbana ficticia para probar recogida y entrega.',
  slotMinutes: 30,
  workingHours: Array.from({ length: 7 }, (_, day) => ({ day, enabled: day >= 1 && day <= 6, start: '09:00', end: '18:00' })),
  blockedDates: [], dateOverrides: [],
};

export function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const db = new Database(path.join(dataDir, 'gamerland.sqlite'));
  const initialVersion = db.pragma('user_version', { simple: true });
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
      document TEXT NOT NULL UNIQUE, phone TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK(duration_minutes>0), labor_cost INTEGER NOT NULL CHECK(labor_cost>=0),
      warranty_days INTEGER NOT NULL DEFAULT 30 CHECK(warranty_days>=0), active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL,
      cost INTEGER NOT NULL CHECK(cost>=0), markup REAL NOT NULL CHECK(markup>=0), price INTEGER NOT NULL CHECK(price>=0),
      stock INTEGER NOT NULL CHECK(stock>=0), min_stock INTEGER NOT NULL DEFAULT 1 CHECK(min_stock>=0)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT UNIQUE NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id),
      booking_status TEXT NOT NULL DEFAULT 'PENDIENTE', status TEXT NOT NULL DEFAULT 'RECIBIDO',
      appointment_start TEXT NOT NULL, appointment_end TEXT NOT NULL, delivery_requested INTEGER NOT NULL DEFAULT 0,
      delivery_address TEXT NOT NULL DEFAULT '', delivery_notes TEXT NOT NULL DEFAULT '',
      public_notes TEXT NOT NULL DEFAULT '', internal_notes TEXT NOT NULL DEFAULT '',
      diagnostic_fee INTEGER NOT NULL DEFAULT 20000, delivery_fee INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, delivered_at TEXT,
      tracking_token TEXT NOT NULL UNIQUE, inventory_committed INTEGER NOT NULL DEFAULT 0, price_confirmed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      code TEXT UNIQUE NOT NULL, device TEXT NOT NULL, brand TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      serial TEXT NOT NULL DEFAULT '', issue TEXT NOT NULL, service_id INTEGER NOT NULL REFERENCES services(id),
      service_name TEXT NOT NULL, duration_minutes INTEGER NOT NULL, labor_cost INTEGER NOT NULL CHECK(labor_cost>=0),
      warranty_days INTEGER NOT NULL DEFAULT 30 CHECK(warranty_days>=0), notes TEXT NOT NULL DEFAULT '',
      complexity TEXT NOT NULL DEFAULT 'BASICA' CHECK(complexity IN ('BASICA','MEDIA','ALTA')),
      estimated_days INTEGER NOT NULL DEFAULT 0 CHECK(estimated_days>=0 AND estimated_days<=90), timeline_notes TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS order_parts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
      inventory_id INTEGER NOT NULL REFERENCES inventory(id), name TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0),
      unit_cost INTEGER NOT NULL CHECK(unit_cost>=0), unit_price INTEGER NOT NULL CHECK(unit_price>=0), UNIQUE(item_id,inventory_id)
    );
    CREATE TABLE IF NOT EXISTS evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id), filename TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL, caption TEXT NOT NULL DEFAULT '', visible INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id), status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '', at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id),
      amount INTEGER NOT NULL CHECK(amount>0), method TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER REFERENCES customers(id), method TEXT NOT NULL,
      date TEXT NOT NULL, total INTEGER NOT NULL CHECK(total>=0), cost INTEGER NOT NULL CHECK(cost>=0), created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL REFERENCES sales(id), inventory_id INTEGER NOT NULL REFERENCES inventory(id),
      name TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0), unit_price INTEGER NOT NULL CHECK(unit_price>=0), unit_cost INTEGER NOT NULL CHECK(unit_cost>=0)
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT, description TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
      date TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS warranties (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id), item_id INTEGER NOT NULL REFERENCES order_items(id),
      description TEXT NOT NULL, related INTEGER NOT NULL CHECK(related=1), status TEXT NOT NULL DEFAULT 'ABIERTA',
      resolution TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_config (id INTEGER PRIMARY KEY CHECK(id=1), password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agenda_blocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK(end>start)
    );
    CREATE INDEX IF NOT EXISTS agenda_blocks_date ON agenda_blocks(date,start,end);
    CREATE INDEX IF NOT EXISTS orders_appointment ON orders(appointment_start,appointment_end,booking_status);
    CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS payments_order ON payments(order_id);
    CREATE INDEX IF NOT EXISTS payments_date ON payments(at);
    CREATE INDEX IF NOT EXISTS evidence_order ON evidence(order_id);
  `);
  // Incremental migrations preserve existing orders and uploaded evidence.
  const orderColumns = new Set(db.pragma('table_info(orders)').map(c => c.name));
  const itemColumns = new Set(db.pragma('table_info(order_items)').map(c => c.name));
  const evidenceColumns = new Set(db.pragma('table_info(evidence)').map(c => c.name));
  const warrantyColumns = new Set(db.pragma('table_info(warranties)').map(c => c.name));
  db.transaction(() => {
    if (!orderColumns.has('delivery_neighborhood')) db.exec("ALTER TABLE orders ADD COLUMN delivery_neighborhood TEXT NOT NULL DEFAULT ''");
    if (!warrantyColumns.has('requested_by')) db.exec("ALTER TABLE warranties ADD COLUMN requested_by TEXT NOT NULL DEFAULT 'TIENDA' CHECK(requested_by IN ('TIENDA','CLIENTE'))");
    if (!orderColumns.has('price_confirmed')) {
      db.exec('ALTER TABLE orders ADD COLUMN price_confirmed INTEGER NOT NULL DEFAULT 0');
      db.exec("UPDATE orders SET price_confirmed=1 WHERE status IN ('FINALIZADO','ENTREGADO')");
    }
    if (!itemColumns.has('complexity')) db.exec("ALTER TABLE order_items ADD COLUMN complexity TEXT NOT NULL DEFAULT 'BASICA' CHECK(complexity IN ('BASICA','MEDIA','ALTA'))");
    if (!itemColumns.has('estimated_days')) db.exec('ALTER TABLE order_items ADD COLUMN estimated_days INTEGER NOT NULL DEFAULT 0 CHECK(estimated_days>=0 AND estimated_days<=90)');
    if (!itemColumns.has('timeline_notes')) db.exec("ALTER TABLE order_items ADD COLUMN timeline_notes TEXT NOT NULL DEFAULT ''");
    if (!itemColumns.has('complexity')) db.exec("UPDATE order_items SET complexity='MEDIA',estimated_days=3 WHERE LOWER(service_name) NOT LIKE '%mantenimiento%'");
    if (!itemColumns.has('intake_notes')) db.exec("ALTER TABLE order_items ADD COLUMN intake_notes TEXT NOT NULL DEFAULT ''");
    if (!itemColumns.has('intake_shared_at')) db.exec('ALTER TABLE order_items ADD COLUMN intake_shared_at TEXT');
    if (!evidenceColumns.has('item_id')) db.exec('ALTER TABLE evidence ADD COLUMN item_id INTEGER REFERENCES order_items(id)');
    if (!evidenceColumns.has('purpose')) db.exec("ALTER TABLE evidence ADD COLUMN purpose TEXT NOT NULL DEFAULT 'WORK' CHECK(purpose IN ('WORK','INITIAL_REVIEW'))");
    db.exec('CREATE INDEX IF NOT EXISTS evidence_item ON evidence(item_id,purpose)');
    if (!orderColumns.has('finalized_at')) db.exec('ALTER TABLE orders ADD COLUMN finalized_at TEXT');
    if (!orderColumns.has('pickup_deadline')) db.exec('ALTER TABLE orders ADD COLUMN pickup_deadline TEXT');
    if (!orderColumns.has('start_without_deposit')) db.exec('ALTER TABLE orders ADD COLUMN start_without_deposit INTEGER NOT NULL DEFAULT 0 CHECK(start_without_deposit IN (0,1))');
    if (!orderColumns.has('start_without_deposit_reason')) db.exec("ALTER TABLE orders ADD COLUMN start_without_deposit_reason TEXT NOT NULL DEFAULT ''");
    if (!orderColumns.has('start_without_deposit_at')) db.exec('ALTER TABLE orders ADD COLUMN start_without_deposit_at TEXT');
    if (!orderColumns.has('appointment_confirmed_at')) db.exec('ALTER TABLE orders ADD COLUMN appointment_confirmed_at TEXT');
    if (!orderColumns.has('appointment_arrived_at')) db.exec('ALTER TABLE orders ADD COLUMN appointment_arrived_at TEXT');
    if (!orderColumns.has('appointment_cancelled_at')) db.exec('ALTER TABLE orders ADD COLUMN appointment_cancelled_at TEXT');
    if (!orderColumns.has('appointment_cancellation_reason')) db.exec('ALTER TABLE orders ADD COLUMN appointment_cancellation_reason TEXT');
    if (!orderColumns.has('first_booking_response_at')) {
      // This records a store decision, never delivery of a WhatsApp message.
      // Legacy pending orders may have custom history notes: their next decision
      // includes the link once because a previous response cannot be established.
      db.exec('ALTER TABLE orders ADD COLUMN first_booking_response_at TEXT');
      db.exec(`UPDATE orders SET first_booking_response_at=COALESCE(updated_at,created_at)
        WHERE booking_status!='PENDIENTE' OR status!='RECIBIDO'`);
    }
    if (!orderColumns.has('finalized_at')) {
      // Recover an existing completion timestamp from real history only. Do not
      // fabricate a review, an owner exception, or a completion for active work.
      const completed = db.prepare("SELECT id,(SELECT MIN(at) FROM history WHERE order_id=o.id AND status='FINALIZADO') AS finalizedAt FROM orders o WHERE status IN ('FINALIZADO','ENTREGADO')").all();
      for (const row of completed) {
        const at = row.finalizedAt && new Date(row.finalizedAt);
        if (at && Number.isFinite(at.getTime())) db.prepare('UPDATE orders SET finalized_at=?,pickup_deadline=? WHERE id=?').run(at.toISOString(), new Date(at.getTime() + 30 * 86400000).toISOString(), row.id);
      }
    }
    if (db.pragma('user_version', { simple: true }) < 2) db.pragma('user_version = 2');
  })();
  db.prepare('INSERT OR IGNORE INTO settings(id,value) VALUES(1,?)').run(JSON.stringify(DEFAULT_SETTINGS));
  // Seed a new installation once. An intentionally emptied catalog stays empty after restart.
  if (initialVersion === 0 && !db.prepare('SELECT id FROM services LIMIT 1').get()) {
    const add = db.prepare('INSERT INTO services(name,description,category,duration_minutes,labor_cost,warranty_days) VALUES(?,?,?,?,?,?)');
    db.transaction(() => {
      add.run('Mantenimiento de consola', 'Limpieza, revisión y mantenimiento preventivo de consola.', 'Consolas', 120, 0, 30);
      add.run('Reparación de consola', 'Diagnóstico y reparación según el fallo encontrado. El valor se informa al finalizar.', 'Consolas', 180, 0, 30);
      add.run('Mantenimiento de control', 'Limpieza y revisión de controles de videojuegos.', 'Controles', 60, 0, 30);
      add.run('Reparación de control', 'Revisión de botones, sticks, conectores y otros fallos.', 'Controles', 90, 0, 30);
    })();
  }
  migrateCommerce(db);
  migrateWarrantyCycles(db);
  db.pragma(`user_version = ${Math.max(initialVersion, db.pragma('user_version', { simple: true }), 8)}`);
  return db;
}

export function customerFromRow(r) {
  return r && { id: r.id, firstName: r.first_name, lastName: r.last_name, document: r.document, phone: r.phone, address: r.address, createdAt: r.created_at };
}
export function saveCustomer(db, customer, now) {
  // The document identifies the profile; corrections keep its ID and all linked orders.
  db.prepare(`INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(document) DO UPDATE SET first_name=excluded.first_name,last_name=excluded.last_name,
      phone=excluded.phone,address=excluded.address`).run(customer.firstName, customer.lastName, customer.document, customer.phone, customer.address, now);
  return db.prepare('SELECT * FROM customers WHERE document=?').get(customer.document);
}
export function serviceFromRow(r) {
  return r && { id: r.id, name: r.name, description: r.description, category: r.category, categoryId: r.category_id ?? null, durationMinutes: r.duration_minutes, laborCost: r.labor_cost, warrantyDays: r.warranty_days, active: !!r.active };
}
export function inventoryFromRow(r) {
  return r && { id: r.id, sku: r.sku, name: r.name, category: r.category, categoryId: r.category_id ?? null, description: r.description || '', visible: !!r.visible,
    cost: r.cost, markup: r.markup, price: r.price, stock: r.stock, minStock: r.min_stock,
    stockManaged: r.stock_managed !== 0, hasAvailability: r.manual_available !== 0, photos: [] };
}
