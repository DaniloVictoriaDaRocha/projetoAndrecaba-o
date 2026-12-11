const express = require('express');
const { createClient } = require('@libsql/client');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');

const PORT = process.env.PORT || 3000;
// Com TURSO_DATABASE_URL usa o banco na nuvem (Turso); sem ela, usa o arquivo local catalogo.db
const db = createClient({
  url: process.env.TURSO_DATABASE_URL || 'file:' + path.join(__dirname, 'catalogo.db'),
  authToken: process.env.TURSO_AUTH_TOKEN
});
const q = async (sql, args = []) => {
  const r = await db.execute({ sql, args });
  return r.rows.map(row => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
};
const run = async (sql, args = []) => db.execute({ sql, args });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', price REAL NOT NULL, old_price REAL,
  image TEXT DEFAULT '', affiliate_url TEXT NOT NULL, category_id INTEGER, featured INTEGER DEFAULT 0,
  on_sale INTEGER DEFAULT 0, active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS images (id INTEGER PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS clicks (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, clicked_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_clicks_product ON clicks(product_id);`;

// ---------- autenticação ----------
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const verify = (pw, stored) => {
  const [salt, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const sessions = new Map();
const attempts = new Map();
const cookie = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')));
const requireAdmin = (req, res, next) => {
  const s = sessions.get(cookie(req).sid);
  if (!s || s.exp < Date.now()) return res.status(401).json({ error: 'Não autorizado' });
  next();
};

async function init() {
  await db.executeMultiple(SCHEMA);
  for (const n of ['Alimentos', 'Bebidas', 'Limpeza', 'Higiene pessoal', 'Mercearia', 'Rações e produtos para animais', 'Ofertas especiais'])
    await run('INSERT OR IGNORE INTO categories (name) VALUES (?)', [n]);
  const user = process.env.ADMIN_USER || 'admin';
  const exists = await q('SELECT id FROM admins WHERE username = ?', [user]);
  if (process.env.ADMIN_PASS) {
    // a senha definida no ambiente sempre vale (para trocar a senha, mude ADMIN_PASS e reinicie)
    if (exists.length) await run('UPDATE admins SET password_hash = ? WHERE username = ?', [hash(process.env.ADMIN_PASS), user]);
    else await run('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [user, hash(process.env.ADMIN_PASS)]);
  } else if (!(await q('SELECT 1 FROM admins')).length) {
    const pass = crypto.randomBytes(6).toString('hex');
    await run('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [user, hash(pass)]);
    console.log(`\n>>> Administrador criado. Usuário: ${user}  Senha: ${pass}\n`);
  }
}

// ---------- app ----------
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, f, cb) => cb(null, /^image\/(jpeg|png|webp|gif)$/.test(f.mimetype))
});
const validUrl = u => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };

// ---------- público ----------
app.get('/img/:id', wrap(async (req, res) => {
  const r = await q('SELECT mime, data FROM images WHERE id = ?', [req.params.id]);
  if (!r.length) return res.status(404).end();
  res.set({ 'Content-Type': r[0].mime, 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.send(Buffer.from(r[0].data));
}));

app.get('/api/categories', wrap(async (req, res) => {
  res.json(await q(`SELECT c.id, c.name, COUNT(p.id) AS total FROM categories c
    LEFT JOIN products p ON p.category_id = c.id AND p.active = 1 GROUP BY c.id ORDER BY c.name`));
}));

app.get('/api/products', wrap(async (req, res) => {
  const { q: term, cat, promo, sort } = req.query;
  let sql = `SELECT p.id, p.name, p.description, p.price, p.old_price, p.image, p.featured, p.on_sale,
    c.name AS category, p.category_id FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1`;
  const args = [];
  if (term) { sql += ' AND p.name LIKE ?'; args.push(`%${term}%`); }
  if (cat) { sql += ' AND p.category_id = ?'; args.push(Number(cat)); }
  if (promo === '1') sql += ' AND (p.on_sale = 1 OR p.old_price > p.price)';
  sql += sort === 'asc' ? ' ORDER BY p.price ASC' : sort === 'desc' ? ' ORDER BY p.price DESC' : ' ORDER BY p.featured DESC, p.id DESC';
  res.json(await q(sql, args));
}));

// registra o clique e redireciona para o link de afiliado exatamente como cadastrado
app.get('/go/:id', wrap(async (req, res) => {
  const r = await q('SELECT id, affiliate_url FROM products WHERE id = ? AND active = 1', [req.params.id]);
  if (!r.length) return res.status(404).send('Oferta indisponível.');
  await run('INSERT INTO clicks (product_id) VALUES (?)', [r[0].id]);
  res.set('Referrer-Policy', 'no-referrer');
  res.redirect(302, r[0].affiliate_url);
}));

// ---------- admin ----------
app.post('/api/admin/login', wrap(async (req, res) => {
  const ip = req.ip, a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 8) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const { username, password } = req.body || {};
  const u = (await q('SELECT * FROM admins WHERE username = ?', [String(username || '')]))[0];
  if (!u || !verify(String(password || ''), u.password_hash)) {
    attempts.set(ip, { n: a.n + 1, t: a.t });
    return res.status(401).json({ error: 'Usuário ou senha incorretos' });
  }
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { exp: Date.now() + 8 * 3600e3 });
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${req.secure ? '; Secure' : ''}`);
  res.json({ ok: true });
}));
app.post('/api/admin/logout', (req, res) => {
  sessions.delete(cookie(req).sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

app.get('/api/admin/products', requireAdmin, wrap(async (req, res) => {
  res.json(await q(`SELECT p.*, c.name AS category,
    (SELECT COUNT(*) FROM clicks WHERE product_id = p.id) AS clicks
    FROM products p LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.id DESC`));
}));

async function fields(b, file, old) {
  const price = parseFloat(String(b.price).replace(',', '.'));
  const op = b.old_price ? parseFloat(String(b.old_price).replace(',', '.')) : null;
  if (!b.name || !b.name.trim()) throw new Error('Informe o nome do produto');
  if (!(price >= 0)) throw new Error('Preço inválido');
  if (!validUrl(b.affiliate_url)) throw new Error('Link de afiliado inválido (use http:// ou https://)');
  let image = b.image_url || old?.image || '';
  if (file) {
    const r = await run('INSERT INTO images (mime, data) VALUES (?, ?)', [file.mimetype, file.buffer]);
    image = '/img/' + Number(r.lastInsertRowid);
  }
  return [b.name.trim(), (b.description || '').trim(), price, op, image, b.affiliate_url.trim(), // link preservado como cadastrado
    b.category_id ? Number(b.category_id) : null,
    b.featured === '1' || b.featured === 'true' ? 1 : 0,
    b.on_sale === '1' || b.on_sale === 'true' ? 1 : 0,
    b.active === '0' || b.active === 'false' ? 0 : 1];
}

app.post('/api/admin/products', requireAdmin, upload.single('image'), wrap(async (req, res) => {
  try {
    const f = await fields(req.body, req.file);
    const r = await run(`INSERT INTO products (name, description, price, old_price, image, affiliate_url, category_id, featured, on_sale, active)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, f);
    res.json({ id: Number(r.lastInsertRowid) });
  } catch (e) { res.status(400).json({ error: e.message }); }
}));
app.put('/api/admin/products/:id', requireAdmin, upload.single('image'), wrap(async (req, res) => {
  try {
    const old = (await q('SELECT * FROM products WHERE id = ?', [req.params.id]))[0];
    if (!old) return res.status(404).json({ error: 'Produto não encontrado' });
    const f = await fields(req.body, req.file, old);
    await run(`UPDATE products SET name=?, description=?, price=?, old_price=?, image=?, affiliate_url=?, category_id=?,
      featured=?, on_sale=?, active=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`, [...f, old.id]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
}));
app.patch('/api/admin/products/:id/active', requireAdmin, wrap(async (req, res) => {
  await run('UPDATE products SET active = ? WHERE id = ?', [req.body.active ? 1 : 0, req.params.id]);
  res.json({ ok: true });
}));
app.delete('/api/admin/products/:id', requireAdmin, wrap(async (req, res) => {
  await run('DELETE FROM clicks WHERE product_id = ?', [req.params.id]);
  await run('DELETE FROM products WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

app.post('/api/admin/categories', requireAdmin, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Informe o nome' });
  try { await run('INSERT INTO categories (name) VALUES (?)', [name]); res.json({ ok: true }); }
  catch { res.status(400).json({ error: 'Categoria já existe' }); }
}));
app.delete('/api/admin/categories/:id', requireAdmin, wrap(async (req, res) => {
  await run('UPDATE products SET category_id = NULL WHERE category_id = ?', [req.params.id]);
  await run('DELETE FROM categories WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/admin/stats', requireAdmin, wrap(async (req, res) => {
  res.json({
    total: (await q('SELECT COUNT(*) AS n FROM clicks'))[0].n,
    last7: (await q("SELECT COUNT(*) AS n FROM clicks WHERE clicked_at >= datetime('now','-7 day')"))[0].n,
    top: await q(`SELECT p.id, p.name, COUNT(c.id) AS clicks FROM products p
      JOIN clicks c ON c.product_id = p.id GROUP BY p.id ORDER BY clicks DESC LIMIT 10`)
  });
}));

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Erro interno' }); });

init().then(() => app.listen(PORT, () => console.log(`Catálogo em http://localhost:${PORT}  |  Painel em http://localhost:${PORT}/admin.html`)))
  .catch(e => { console.error('Falha ao iniciar:', e); process.exit(1); });
