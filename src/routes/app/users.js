const express = require('express');
const { db } = require('../../db');
const { requireAdmin } = require('../../lib/auth');
const { hashPassword, verifyPassword } = require('../../lib/password');
const { str } = require('./_util');
const { sandiAcak } = require('../../lib/sandi-acak');
const { catat: catatSandi } = require('../../lib/sandi-simpan');

const router = express.Router();

router.get('/pengguna', requireAdmin, (req, res) => {
  const users = db.prepare(`SELECT u.*, (SELECT GROUP_CONCAT(nama, ', ') FROM classes WHERE guru_id = u.id) AS kelas
    FROM users u ORDER BY u.role, u.nama`).all();
  res.render('app/pengguna', { title: 'Pengguna & Guru', users });
});

router.post('/pengguna', requireAdmin, (req, res) => {
  // satu atau banyak baris: nama__0, nip__0, username__0, password__0, role__0, ...
  const n = req.body.n ? Math.min(200, Number(req.body.n) || 0) : 1;
  const ambil = (k, i) => (req.body.n ? req.body[`${k}__${i}`] : req.body[k]);
  const ins = db.prepare('INSERT INTO users (username, password_hash, nama, nip, role) VALUES (?, ?, ?, ?, ?)');
  const ada = db.prepare('SELECT 1 FROM users WHERE username = ?');
  const masuk = []; const gagal = [];
  for (let i = 0; i < n; i += 1) {
    const username = str(ambil('username', i));
    const nama = str(ambil('nama', i));
    let password = String(ambil('password', i) || '');
    if (!username && !nama && !password) continue;
    const label = username || nama;
    // sandi dikosongkan → dibuat acak dan ditampilkan sekali
    const acak = !password;
    if (acak) password = sandiAcak();
    if (!username || !nama || password.length < 6) { gagal.push(`${label} (nama, username, dan kata sandi min. 6 karakter wajib)`); continue; }
    if (ada.get(username)) { gagal.push(`${username} (username sudah dipakai)`); continue; }
    catatSandi(db, ins.run(username, hashPassword(password), nama, str(ambil('nip', i)), ambil('role', i) === 'admin' ? 'admin' : 'guru').lastInsertRowid, password);
    masuk.push(acak ? `${username} (sandi: ${password})` : username);
  }
  const catat = masuk.some((x) => x.includes('(sandi:')) ? ' Catat kata sandi yang dibuat otomatis sekarang — hanya ditampilkan sekali.' : '';
  if (gagal.length) req.flash('error', `${masuk.length ? `Ditambahkan: ${masuk.join(', ')}.${catat} ` : ''}Tidak disimpan: ${gagal.join('; ')}.`);
  else if (masuk.length) req.flash('success', `Pengguna ditambahkan: ${masuk.join(', ')}.${catat}`);
  else req.flash('error', 'Nama dan username wajib diisi.');
  res.redirect('/app/pengguna');
});

router.get('/pengguna/:id', requireAdmin, (req, res, next) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return next();
  const kelas = db.prepare(`SELECT c.id, c.nama, c.guru_id, g.nama AS guru_nama FROM classes c
    LEFT JOIN users g ON g.id = c.guru_id ORDER BY c.tingkat, c.nama`).all();
  res.render('app/pengguna-detail', { title: u.nama, u, kelas });
});

router.post('/pengguna/:id', requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.redirect('/app/pengguna');
  if (req.body.action === 'delete') {
    if (u.id === res.locals.user.id) req.flash('error', 'Tidak dapat menghapus akun sendiri.');
    else { db.prepare('DELETE FROM users WHERE id = ?').run(u.id); req.flash('success', 'Pengguna dihapus.'); }
    return res.redirect('/app/pengguna');
  }
  if (req.body.action === 'sandi_acak') {
    const sandi = sandiAcak();
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(sandi), u.id);
    catatSandi(db, u.id, sandi);
    req.flash('success', `Kata sandi baru untuk ${u.username}: ${sandi} — catat sekarang, hanya ditampilkan sekali.`);
    return res.redirect(`/app/pengguna/${u.id}`);
  }
  const role = u.id === res.locals.user.id ? u.role : (req.body.role === 'admin' ? 'admin' : 'guru');
  // username boleh diganti asal belum dipakai pengguna lain
  let username = str(req.body.username) || u.username;
  const dobel = username !== u.username && db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(username, u.id);
  if (dobel) username = u.username;
  db.transaction(() => {
    db.prepare('UPDATE users SET nama = ?, nip = ?, role = ?, username = ? WHERE id = ?')
      .run(str(req.body.nama) || u.nama, str(req.body.nip), role, username, u.id);
    // kelas yang diampu (centang di kolom "Guru kelas"); kelas yang dicentang berpindah ke guru ini
    if (req.body.atur_kelas) {
      const pilih = [...new Set([].concat(req.body.kelas || []).map(Number).filter(Boolean))];
      const lepas = db.prepare('UPDATE classes SET guru_id = NULL WHERE guru_id = ? AND id = ?');
      for (const c of db.prepare('SELECT id FROM classes WHERE guru_id = ?').all(u.id)) if (!pilih.includes(c.id)) lepas.run(u.id, c.id);
      const ampu = db.prepare('UPDATE classes SET guru_id = ? WHERE id = ?');
      for (const id of pilih) ampu.run(u.id, id);
    }
  })();
  if (dobel) {
    req.flash('error', `Data disimpan, tetapi username "${str(req.body.username)}" sudah dipakai pengguna lain sehingga tidak diubah.`);
  } else if (req.body.password && String(req.body.password).length < 6) {
    req.flash('error', 'Data disimpan, tetapi kata sandi tidak diubah (minimal 6 karakter).');
  } else {
    if (req.body.password) { db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.password), u.id); catatSandi(db, u.id, req.body.password); }
    req.flash('success', 'Data pengguna diperbarui.');
  }
  res.redirect('/app/pengguna');
});

// ===== Kalimat pribadi guru (melengkapi bank kalimat sekolah; tidak mengubah kalimat sekolah) =====
const { JENIS_PRIBADI, kalimatPribadi, simpanPribadi } = require('../../lib/bank');

router.get('/kalimat-saya', (req, res) => {
  const pribadi = {};
  for (const j of Object.keys(JENIS_PRIBADI)) pribadi[j] = kalimatPribadi(res.locals.user.id, j);
  const sekolah = {};
  for (const j of ['catatan', 'ekskul', 'proses']) sekolah[j] = db.prepare('SELECT teks FROM bank_kalimat WHERE jenis = ? ORDER BY id').all(j).map((r) => r.teks);
  res.render('app/kalimat-saya', { title: 'Kalimat Saya', JENIS_PRIBADI, pribadi, sekolah });
});

router.post('/kalimat-saya', (req, res) => {
  const jenis = String(req.body.jenis || '');
  if (JENIS_PRIBADI[jenis]) {
    const n = simpanPribadi(res.locals.user.id, jenis, req.body.teks);
    req.flash('success', `${JENIS_PRIBADI[jenis]}: ${n} kalimat pribadi disimpan.`);
  }
  res.redirect(`/app/kalimat-saya#${jenis}`);
});

router.get('/akun', (req, res) => res.render('app/akun', { title: 'Akun Saya' }));

router.post('/akun', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(res.locals.user.id);
  db.prepare('UPDATE users SET nama = ?, nip = ? WHERE id = ?').run(str(req.body.nama) || u.nama, str(req.body.nip), u.id);
  if (req.body.new_password) {
    if (!verifyPassword(req.body.old_password || '', u.password_hash)) {
      req.flash('error', 'Kata sandi lama salah.');
      return res.redirect('/app/akun');
    }
    if (String(req.body.new_password).length < 6) {
      req.flash('error', 'Kata sandi baru minimal 6 karakter.');
      return res.redirect('/app/akun');
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.new_password), u.id);
    catatSandi(db, u.id, req.body.new_password);
  }
  req.flash('success', 'Akun diperbarui.');
  res.redirect('/app/akun');
});

module.exports = router;
