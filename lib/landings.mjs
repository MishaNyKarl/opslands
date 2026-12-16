import { requireAdmin } from './auth.mjs';

// Project only names and revision identifiers. Chat messages and archive contents stay private.
export function landingGroups(db, user) {
  const owner = user.role === 'admin' ? null : user.id;
  const rows = db.prepare(`SELECT t.owner,t.chat,t.id,t.created,t.parent,
      json_extract(t.page,'$.title') AS title, json_extract(t.page,'$.projectVersion') AS edited,
      json_extract(f.metadata,'$.project') AS imported, f.source_id AS source,
      json_extract(f.metadata,'$.name') AS filename
    FROM studio_turns t LEFT JOIN studio_files f ON f.turn=t.id
    WHERE (? IS NULL OR t.owner=?) AND (t.page IS NOT NULL OR f.source_id IS NOT NULL)
    ORDER BY t.created,t.rowid`).all(owner,owner);
  const names = new Map(db.prepare(`SELECT id,json_extract(payload,'$.name') AS name
    FROM records WHERE kind='user' AND (? IS NULL OR id=?)`).all(owner,owner).map(row => [row.id,row.name]));
  const groups = new Map();
  const byVersion = new Map();
  const numbers = new Map();
  for (const row of rows) {
    const thread = row.owner + '/' + row.chat;
    const project = row.source || byVersion.get(thread + '/' + row.parent) || row.chat;
    const key = thread + '/' + project;
    if (!groups.has(key)) {
      groups.set(key,{
        owner:row.owner, buyer:names.get(row.owner) || row.owner,
        chat:row.owner === user.id ? row.chat : null,
        title:row.source ? row.filename : row.title, versions:[]
      });
    }
    const group = groups.get(key);
    function add(id,source,title) {
      const number = (numbers.get(thread) || 0) + 1;
      numbers.set(thread,number);
      byVersion.set(thread + '/' + id,project);
      group.versions.push({ id, number, source, title, project:Boolean(source ? row.imported : row.edited), created:row.created });
    }
    if (row.source) add(row.source,true,row.filename);
    if (row.title) add(row.id,false,row.title);
  }
  const previous = db.prepare(`SELECT id,json_extract(payload,'$.ownerId') AS owner,
      json_extract(payload,'$.name') AS title,json_extract(payload,'$.entry') AS entry,
      json_extract(payload,'$.parentId') AS parent,json_extract(payload,'$.createdAt') AS created
    FROM records WHERE kind='landing' AND json_extract(payload,'$.ownerId') IS NOT NULL
      AND COALESCE(json_extract(payload,'$.demo'),0)=0
      AND (? IS NULL OR json_extract(payload,'$.ownerId')=?)
    ORDER BY created,rowid`).all(owner,owner);
  for (const row of previous) {
    const prefix = 'legacy/' + row.owner + '/';
    const key = byVersion.get(prefix + row.parent) || prefix + row.id;
    byVersion.set(prefix + row.id,key);
    if (!groups.has(key)) groups.set(key,{ owner:row.owner, buyer:names.get(row.owner) || row.owner, title:row.title, versions:[] });
    const versions = groups.get(key).versions;
    versions.push({ id:row.id, number:versions.length + 1, title:row.title, created:Date.parse(row.created), entry:row.entry });
  }
  return [...groups.values()].sort((a,b) => b.versions.at(-1).created - a.versions.at(-1).created);
}

export function previewOwner(db,user,id) {
  if (user.role !== 'admin') return user.id;
  const row = db.prepare(`SELECT owner FROM studio_turns WHERE id=?
    UNION ALL SELECT t.owner FROM studio_files f JOIN studio_turns t ON t.id=f.turn WHERE f.source_id=?`).get(id,id);
  return row?.owner || user.id;
}

export function readDialog(db,user,chats,params) {
  requireAdmin(user);
  const version = params.get('version');
  if (version) {
    const row = db.prepare(`SELECT t.owner,t.chat FROM studio_turns t LEFT JOIN studio_files f ON f.turn=t.id
      WHERE t.id=? OR f.source_id=?`).get(version,version);
    return row ? chats.history(row.owner,row.chat) : [];
  }
  return chats.history(params.get('owner'),params.get('chat'));
}
