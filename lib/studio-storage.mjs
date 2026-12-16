import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

// Each version owns an immutable manifest. Equal files are shared within one account.
export function projectStorage(db, secret) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_blobs (
      owner TEXT NOT NULL, digest TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(owner,digest));
    CREATE TABLE IF NOT EXISTS project_versions (
      owner TEXT NOT NULL, id TEXT PRIMARY KEY, entry TEXT NOT NULL, manifest TEXT NOT NULL)`);
  const master = Buffer.from(secret || '', 'base64url');
  function keys(owner) {
    if (master.length !== 32) throw Error('Для хранения ZIP настройте SSO_ENCRYPTION_KEY');
    const material = Buffer.from(hkdfSync('sha256',master,'opslands/project',owner,64));
    return { encryption:material.subarray(0,32), hash:material.subarray(32) };
  }
  const exists = db.prepare('SELECT 1 FROM project_blobs WHERE owner=? AND digest=?');
  const insert = db.prepare('INSERT INTO project_blobs VALUES (?,?,?)');
  const select = db.prepare('SELECT payload FROM project_blobs WHERE owner=? AND digest=?');
  function save(owner,id,{ entry, files }) {
    const { encryption, hash } = keys(owner);
    const manifest = Object.create(null);
    for (const [path,data] of Object.entries(files)) {
      const bytes = Buffer.from(data,'base64');
      const digest = createHmac('sha256',hash).update(bytes).digest('hex');
      manifest[path] = digest;
      if (exists.get(owner,digest)) continue;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',encryption,iv);
      cipher.setAAD(Buffer.from(digest));
      const encrypted = Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
      insert.run(owner,digest,encrypted);
    }
    db.prepare('INSERT INTO project_versions VALUES (?,?,?,?)').run(owner,id,entry,JSON.stringify(manifest));
  }
  function load(owner,id) {
    const row = db.prepare('SELECT entry,manifest FROM project_versions WHERE owner=? AND id=?').get(owner,id);
    if (!row) return null;
    const { encryption } = keys(owner);
    const files = Object.create(null);
    try {
      for (const [path,digest] of Object.entries(JSON.parse(row.manifest))) {
        const { payload } = select.get(owner,digest);
        const decipher = createDecipheriv('aes-256-gcm',encryption,payload.subarray(0,12));
        decipher.setAAD(Buffer.from(digest));
        decipher.setAuthTag(payload.subarray(-16));
        files[path] = Buffer.concat([decipher.update(payload.subarray(12,-16)),decipher.final()]).toString('base64');
      }
    } catch { throw Error('Не удалось восстановить файлы версии. Проверьте ключ шифрования сервера.'); }
    return { entry:row.entry, files };
  }
  // Called before deleting turns, while both source and edited version IDs are available.
  function removeChat(owner,chat) {
    const removed = db.prepare(`DELETE FROM project_versions WHERE owner=? AND id IN (
      SELECT id FROM studio_turns WHERE owner=? AND chat=?
      UNION ALL SELECT f.source_id FROM studio_files f JOIN studio_turns t ON f.turn=t.id
        WHERE t.owner=? AND t.chat=? AND f.source_id IS NOT NULL
    )`).run(owner,owner,chat,owner,chat);
    if (removed.changes) db.prepare(`DELETE FROM project_blobs WHERE owner=? AND digest NOT IN (
      SELECT f.value FROM project_versions v, json_each(v.manifest) f WHERE v.owner=?
    )`).run(owner,owner);
  }
  return { save,load,removeChat };
}
