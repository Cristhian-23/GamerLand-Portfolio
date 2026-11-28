export function migrateWarrantyCycles(db) {
  const columns=new Set(db.pragma('table_info(warranties)').map(column=>column.name));
  db.transaction(()=>{
    for(const [name,definition] of [
      ['workflow_status',"TEXT NOT NULL DEFAULT 'SOLICITADA'"],['intake_notes',"TEXT NOT NULL DEFAULT ''"],
      ['intake_shared_at','TEXT'],['received_at','TEXT'],['started_at','TEXT'],['finalized_at','TEXT'],['delivered_at','TEXT'],
    ])if(!columns.has(name))db.exec(`ALTER TABLE warranties ADD COLUMN ${name} ${definition}`);
    db.exec(`CREATE TABLE IF NOT EXISTS warranty_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,warranty_id INTEGER NOT NULL REFERENCES warranties(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',event TEXT NOT NULL DEFAULT 'UPDATE',at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS warranty_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,warranty_id INTEGER NOT NULL REFERENCES warranties(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK(purpose IN ('INITIAL_REVIEW','WORK')),filename TEXT NOT NULL UNIQUE,mime_type TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',visible INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS warranty_history_cycle ON warranty_history(warranty_id,id);
      CREATE INDEX IF NOT EXISTS warranty_evidence_cycle ON warranty_evidence(warranty_id,purpose);
      CREATE INDEX IF NOT EXISTS warranty_workflow_order ON warranties(order_id,workflow_status);`);
    if(!columns.has('workflow_status')){
      const history=db.prepare('INSERT INTO warranty_history(warranty_id,stage,note,event,at) VALUES(?,?,?,?,?)');
      for(const row of db.prepare('SELECT * FROM warranties').all()){
        const stage=({RESUELTA:'ENTREGADO',RECHAZADA:'RECHAZADA','EN PROCESO':'RECIBIDO'})[row.status] || 'SOLICITADA';
        db.prepare('UPDATE warranties SET workflow_status=? WHERE id=?').run(stage,row.id);
        history.run(row.id,stage,row.status==='EN PROCESO'
          ?'Garantía anterior en proceso. Se habilitó un nuevo ciclo con revisión pendiente; se conserva el estado anterior en este historial y no se reutilizan las evidencias del trabajo original.'
          :'Registro de garantía anterior incorporado al seguimiento por etapas. No se inventaron fechas de recepción o entrega.', 'MIGRATED',row.updated_at || row.created_at);
      }
    }
  })();
}
