const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3000;
const UPLOADS = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const db = new DatabaseSync(path.join(__dirname, 'catalogo.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  price REAL NOT NULL,
  old_price REAL,
  image TEXT DEFAULT '',
  affiliate_url TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  featured INTEGER DEFAULT 0,
  on_sale INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS clicks (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  clicked_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_clicks_product ON clicks(product_id);
`);

// categorias iniciais (apenas categorias; nenhum produto fictício é criado)
const insCat = db.prepare('INSERT OR IGNORE INTO categories (name) VALUES (?)');
['Alimentos','Bebidas','Limpeza','Higiene pessoal','Mercearia','Rações e produtos para animais','Ofertas especiais'].forEach(n => insCat.run(n));

// ---------- autenticação ----------
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const verify = (pw, stored) => {
  const [salt, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
if (!db.prepare('SELECT 1 FROM admins').get()) {
  const user = process.env.ADMIN_USER || 'admin';
  const pass = process.env.ADMIN_PASS || crypto.randomBytes(6).toString('hex');
  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(user, hash(pass));
  console.log(`\n>>> Administrador criado. Usuário: ${user}  Senha: ${pass}\n    Guarde a senha: ela não será exibida novamente.\n`);
}
const sessions = new Map();
const cookie = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')));
const requireAdmin = (req, res, next) => {
  const s = sessions.get(cookie(req).sid);
  if (!s || s.exp < Date.now()) return res.status(401).json({ error: 'Não autorizado' });
  next();
};
const attempts = new Map();

// ---------- app ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (req, f, cb) => cb(null, crypto.randomBytes(12).toString('hex') + path.extname(f.originalname).toLowerCase())
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, f, cb) => cb(null, /^image\/(jpeg|png|webp|gif)$/.test(f.mimetype))
});

const validUrl = u => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };

// ---------- público ----------
app.get('/api/categories', (req, res) => {
  res.json(db.prepare(`SELECT c.id, c.name, COUNT(p.id) AS total FROM categories c
    LEFT JOIN products p ON p.category_id = c.id AND p.active = 1 GROUP BY c.id ORDER BY c.name`).all());
});

app.get('/api/products', (req, res) => {
  const { q, cat, promo, sort } = req.query;
  let sql = `SELECT p.id, p.name, p.description, p.price, p.old_price, p.image, p.featured, p.on_sale,
    c.name AS category, p.category_id FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1`;
  const args = [];
  if (q) { sql += ' AND p.name LIKE ?'; args.push(`%${q}%`); }
  if (cat) { sql += ' AND p.category_id = ?'; args.push(Number(cat)); }
  if (promo === '1') sql += ' AND (p.on_sale = 1 OR p.old_price > p.price)';
  sql += sort === 'asc' ? ' ORDER BY p.price ASC' : sort === 'desc' ? ' ORDER BY p.price DESC' : ' ORDER BY p.featured DESC, p.id DESC';
  res.json(db.prepare(sql).all(...args));
});

// registra o clique e redireciona para o link de afiliado exatamente como cadastrado
app.get('/go/:id', (req, res) => {
  const p = db.prepare('SELECT id, affiliate_url FROM products WHERE id = ? AND active = 1').get(req.params.id);
  if (!p) return res.status(404).send('Oferta indisponível.');
  db.prepare('INSERT INTO clicks (product_id) VALUES (?)').run(p.id);
  res.set('Referrer-Policy', 'no-referrer');
  res.redirect(302, p.affiliate_url);
});

// ---------- admin ----------
app.post('/api/admin/login', (req, res) => {
  const ip = req.ip, a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 8) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM admins WHERE username = ?').get(String(username || ''));
  if (!u || !verify(String(password || ''), u.password_hash)) {
    attempts.set(ip, { n: a.n + 1, t: a.t });
    return res.status(401).json({ error: 'Usuário ou senha incorretos' });
  }
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { exp: Date.now() + 8 * 3600e3 });
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);
  res.json({ ok: true });
});
app.post('/api/admin/logout', (req, res) => {
  sessions.delete(cookie(req).sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

app.get('/api/admin/products', requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT p.*, c.name AS category,
    (SELECT COUNT(*) FROM clicks WHERE product_id = p.id) AS clicks
    FROM products p LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.id DESC`).all());
});

const fields = (b, file, old) => {
  const price = parseFloat(String(b.price).replace(',', '.'));
  const op = b.old_price ? parseFloat(String(b.old_price).replace(',', '.')) : null;
  if (!b.name || !b.name.trim()) throw new Error('Informe o nome do produto');
  if (!(price >= 0)) throw new Error('Preço inválido');
  if (!validUrl(b.affiliate_url)) throw new Error('Link de afiliado inválido (use http:// ou https://)');
  return {
    name: b.name.trim(), description: (b.description || '').trim(), price, old_price: op,
    image: file ? '/uploads/' + file.filename : (b.image_url || old?.image || ''),
    affiliate_url: b.affiliate_url.trim(), // preservado exatamente como cadastrado
    category_id: b.category_id ? Number(b.category_id) : null,
    featured: b.featured === '1' || b.featured === 'true' ? 1 : 0,
    on_sale: b.on_sale === '1' || b.on_sale === 'true' ? 1 : 0,
    active: b.active === '0' || b.active === 'false' ? 0 : 1
  };
};

app.post('/api/admin/products', requireAdmin, upload.single('image'), (req, res) => {
  try {
    const f = fields(req.body, req.file);
    const r = db.prepare(`INSERT INTO products (name, description, price, old_price, image, affiliate_url, category_id, featured, on_sale, active)
      VALUES (@name, @description, @price, @old_price, @image, @affiliate_url, @category_id, @featured, @on_sale, @active)`).run(f);
    res.json({ id: Number(r.lastInsertRowid) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/admin/products/:id', requireAdmin, upload.single('image'), (req, res) => {
  try {
    const old = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
    if (!old) return res.status(404).json({ error: 'Produto não encontrado' });
    const f = fields(req.body, req.file, old);
    db.prepare(`UPDATE products SET name=@name, description=@description, price=@price, old_price=@old_price, image=@image,
      affiliate_url=@affiliate_url, category_id=@category_id, featured=@featured, on_sale=@on_sale, active=@active,
      updated_at=CURRENT_TIMESTAMP WHERE id=@id`).run({ ...f, id: old.id });
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.patch('/api/admin/products/:id/active', requireAdmin, (req, res) => {
  db.prepare('UPDATE products SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, req.params.id);
  res.json({ ok: true });
});
app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/admin/categories', requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Informe o nome' });
  try { db.prepare('INSERT INTO categories (name) VALUES (?)').run(name); res.json({ ok: true }); }
  catch { res.status(400).json({ error: 'Categoria já existe' }); }
});
app.delete('/api/admin/categories/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM categories WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  res.json({
    total: db.prepare('SELECT COUNT(*) n FROM clicks').get().n,
    last7: db.prepare("SELECT COUNT(*) n FROM clicks WHERE clicked_at >= datetime('now','-7 day')").get().n,
    top: db.prepare(`SELECT p.id, p.name, COUNT(c.id) AS clicks FROM products p
      JOIN clicks c ON c.product_id = p.id GROUP BY p.id ORDER BY clicks DESC LIMIT 10`).all()
  });
});

app.listen(PORT, () => console.log(`Catálogo em http://localhost:${PORT}  |  Painel em http://localhost:${PORT}/admin.html`));