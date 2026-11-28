export const COMMERCE_SETTINGS = {
  paymentKey: 'DEMO-NO-PAGAR', paymentLink: 'https://gamerland.example/payment-demo', paymentSurchargePercent: 5,
  paymentQrUrl: '/assets/demo-payment.svg', logoUrl: '/assets/demo-logo.svg',
  instagramUrl: 'https://gamerland.example/social-demo/instagram', tiktokUrl: 'https://gamerland.example/social-demo/tiktok',
  facebookUrl: 'https://gamerland.example/social-demo/reviews', facebookReviewUrl: 'https://gamerland.example/social-demo/reviews',
};

export function migrateCommerce(db) {
  const previousVersion = db.pragma('user_version', { simple: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL UNIQUE,description TEXT NOT NULL DEFAULT '',
      lead_days INTEGER NOT NULL DEFAULT 0,warranty_days INTEGER NOT NULL DEFAULT 0,made_to_order INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS catalog_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,owner_type TEXT NOT NULL CHECK(owner_type IN ('product','service')),owner_id INTEGER NOT NULL,
      filename TEXT UNIQUE NOT NULL,mime_type TEXT NOT NULL,caption TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS catalog_photos_owner ON catalog_photos(owner_type,owner_id);
    CREATE TABLE IF NOT EXISTS inventory_purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,inventory_id INTEGER NOT NULL REFERENCES inventory(id),quantity INTEGER NOT NULL CHECK(quantity>0),
      unit_cost REAL NOT NULL CHECK(unit_cost>=0),amount REAL NOT NULL CHECK(amount>=0),note TEXT NOT NULL DEFAULT '',at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shop_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,number TEXT NOT NULL UNIQUE,customer_id INTEGER NOT NULL REFERENCES customers(id),
      status TEXT NOT NULL DEFAULT 'SOLICITADO',fulfillment TEXT NOT NULL,shipping TEXT NOT NULL DEFAULT '{}',
      customer_notes TEXT NOT NULL DEFAULT '',public_notes TEXT NOT NULL DEFAULT '',internal_notes TEXT NOT NULL DEFAULT '',estimated_days INTEGER NOT NULL DEFAULT 0,
      delivery_fee INTEGER NOT NULL DEFAULT 0,payment_channel TEXT NOT NULL DEFAULT 'KEY',payment_surcharge_percent REAL NOT NULL DEFAULT 5,
      tracking_token TEXT UNIQUE NOT NULL,inventory_committed INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
      confirmed_at TEXT,shipped_at TEXT,delivered_at TEXT
    );
    CREATE TABLE IF NOT EXISTS shop_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL REFERENCES shop_orders(id),inventory_id INTEGER NOT NULL REFERENCES inventory(id),
      name TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),unit_price INTEGER NOT NULL CHECK(unit_price>=0),unit_cost REAL NOT NULL CHECK(unit_cost>=0),
      category_id INTEGER REFERENCES categories(id),lead_days INTEGER NOT NULL DEFAULT 0,warranty_days INTEGER NOT NULL DEFAULT 0,made_to_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE(order_id,inventory_id)
    );
    CREATE INDEX IF NOT EXISTS shop_order_items_inventory ON shop_order_items(inventory_id,order_id);
    CREATE TABLE IF NOT EXISTS shop_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL REFERENCES shop_orders(id),amount INTEGER NOT NULL CHECK(amount>0),method TEXT NOT NULL,at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shop_history (id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL REFERENCES shop_orders(id),status TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,order_kind TEXT NOT NULL CHECK(order_kind IN ('work','shop')),order_id INTEGER NOT NULL,
      rating INTEGER NOT NULL CHECK(rating>=1 AND rating<=5),comment TEXT NOT NULL DEFAULT '',publication_consent INTEGER NOT NULL DEFAULT 0 CHECK(publication_consent IN (0,1)),
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(order_kind,order_id)
    );
    CREATE TABLE IF NOT EXISTS shop_warranties (
      id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL REFERENCES shop_orders(id),item_id INTEGER NOT NULL REFERENCES shop_order_items(id),
      description TEXT NOT NULL,related INTEGER NOT NULL CHECK(related=1),status TEXT NOT NULL DEFAULT 'ABIERTA',resolution TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL
    );
  `);
  const columns = name => new Set(db.pragma(`table_info(${name})`).map(c => c.name));
  db.transaction(() => {
    // Existing feedback was submitted privately: only the customer can opt it into publication.
    if (!columns('reviews').has('publication_consent')) db.exec('ALTER TABLE reviews ADD COLUMN publication_consent INTEGER NOT NULL DEFAULT 0 CHECK(publication_consent IN (0,1))');
    db.exec('CREATE INDEX IF NOT EXISTS reviews_publication ON reviews(publication_consent,updated_at DESC,id DESC)');
    const inv = columns('inventory');
    if (!inv.has('category_id')) db.exec('ALTER TABLE inventory ADD COLUMN category_id INTEGER REFERENCES categories(id)');
    if (!inv.has('description')) db.exec("ALTER TABLE inventory ADD COLUMN description TEXT NOT NULL DEFAULT ''");
    if (!inv.has('visible')) db.exec('ALTER TABLE inventory ADD COLUMN visible INTEGER NOT NULL DEFAULT 0');
    if (!inv.has('stock_managed')) db.exec('ALTER TABLE inventory ADD COLUMN stock_managed INTEGER NOT NULL DEFAULT 1 CHECK(stock_managed IN (0,1))');
    if (!inv.has('manual_available')) db.exec('ALTER TABLE inventory ADD COLUMN manual_available INTEGER NOT NULL DEFAULT 1 CHECK(manual_available IN (0,1))');
    // The store now uses only availability. Convert current records once; later restarts
    // must preserve a product that the store deliberately marked unavailable.
    if (previousVersion < 9) db.prepare('UPDATE inventory SET stock_managed=0,manual_available=1').run();
    if (!columns('order_parts').has('stock_deducted')) db.exec('ALTER TABLE order_parts ADD COLUMN stock_deducted INTEGER NOT NULL DEFAULT 1 CHECK(stock_deducted IN (0,1))');
    const services = columns('services');
    if (!services.has('category_id')) db.exec('ALTER TABLE services ADD COLUMN category_id INTEGER REFERENCES categories(id)');
    db.exec('CREATE INDEX IF NOT EXISTS services_category ON services(category_id)');
    const ord = columns('orders');
    if (!ord.has('payment_channel')) db.exec("ALTER TABLE orders ADD COLUMN payment_channel TEXT NOT NULL DEFAULT 'KEY'");
    if (!ord.has('payment_surcharge_percent')) db.exec('ALTER TABLE orders ADD COLUMN payment_surcharge_percent REAL NOT NULL DEFAULT 5');
    // Existing merchandise orders keep their established prices, including historical zero totals.
    if (!columns('shop_orders').has('delivery_neighborhood')) db.exec("ALTER TABLE shop_orders ADD COLUMN delivery_neighborhood TEXT NOT NULL DEFAULT ''");
    if (!columns('shop_orders').has('price_confirmed')) db.exec('ALTER TABLE shop_orders ADD COLUMN price_confirmed INTEGER NOT NULL DEFAULT 1 CHECK(price_confirmed IN (0,1))');
    const shopItems = columns('shop_order_items');
    if (!shopItems.has('requested')) db.exec('ALTER TABLE shop_order_items ADD COLUMN requested INTEGER NOT NULL DEFAULT 0 CHECK(requested IN (0,1))');
    if (!shopItems.has('description')) db.exec("ALTER TABLE shop_order_items ADD COLUMN description TEXT NOT NULL DEFAULT ''");
    if (!shopItems.has('stock_deducted')) db.exec('ALTER TABLE shop_order_items ADD COLUMN stock_deducted INTEGER NOT NULL DEFAULT 1 CHECK(stock_deducted IN (0,1))');
    const insert = db.prepare('INSERT OR IGNORE INTO categories(name,description,lead_days,warranty_days,made_to_order) VALUES(?,?,?,?,?)');
    if (previousVersion < 3) {
      insert.run('Consolas', 'Consolas disponibles por pedido. Plazo y garantía se confirman con la tienda.', 0, 0, 1);
      insert.run('Controles', 'Controles disponibles por pedido. Plazo y garantía se confirman con la tienda.', 0, 0, 1);
      insert.run('Repuestos', 'Repuestos para reparación y mantenimiento.', 0, 0, 0);
      insert.run('Mercancía', 'Accesorios y mercancía.', 0, 0, 0);
    }
    for (const row of db.prepare('SELECT DISTINCT category FROM inventory WHERE category_id IS NULL').all()) insert.run(row.category, '', 0, 0, 0);
    db.exec('UPDATE inventory SET category_id=(SELECT id FROM categories WHERE name=inventory.category) WHERE category_id IS NULL');
    for (const row of db.prepare('SELECT DISTINCT category FROM services WHERE category_id IS NULL').all()) insert.run(row.category, '', 0, 0, 0);
    db.exec('UPDATE services SET category_id=(SELECT id FROM categories WHERE name=services.category) WHERE category_id IS NULL');
    const row = db.prepare('SELECT value FROM settings WHERE id=1').get();
    if (row) {
      const current = JSON.parse(row.value);
      const { googleReviewUrl, ...currentSettings } = current;
      const merged = { ...COMMERCE_SETTINGS, dateOverrides: [], ...currentSettings };
      if (current.paymentKey === '@davi3238034473' || !current.paymentKey) merged.paymentKey = COMMERCE_SETTINGS.paymentKey;
      if (!current.paymentQrUrl) merged.paymentQrUrl = COMMERCE_SETTINGS.paymentQrUrl;
      db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(merged));
    }
    db.pragma(`user_version = ${Math.max(previousVersion, 9)}`);
  })();
}

export const categoryFromRow = c => c && ({ id: c.id,name: c.name,description: c.description,leadDays: c.lead_days,warrantyDays: c.warranty_days,madeToOrder: !!c.made_to_order,active: !!c.active });
