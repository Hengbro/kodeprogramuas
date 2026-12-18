// API untuk aplikasi offline guru: "Kirim ke server" mengirim paket data kelas langsung ke kotak masuk admin.
// Tanpa cookie/sesi: setiap permintaan membawa username + kata sandi guru (lewat HTTPS), jadi tidak memakai token CSRF.
const express = require('express');
const { db } = require('../db');
const { verifyPassword } = require('../lib/password');
const { parsePaket, ringkas } = require('../lib/paket');

const router = express.Router();

// batas percobaan GAGAL per alamat IP (sandi salah dsb.): 10 kali per 15 menit
const gagal = new Map();
const JENDELA = 15 * 60 * 1000;
setInterval(() => { const t = Date.now(); for (const [k, v] of gagal) if (v.reset < t) gagal.delete(k); }, JENDELA).unref();
function terblokir(ip) { const g = gagal.get(ip); return g && g.reset > Date.now() && g.n >= 10; }
function catatGagal(ip) {
  const t = Date.now();
  let g = gagal.get(ip);
  if (!g || g.reset < t) { g = { n: 0, reset: t + JENDELA }; gagal.set(ip, g); }
  g.n += 1;
}

const tolak = (res, status, pesan) => res.status(status).json({ ok: false, pesan });

router.post('/api/kirim-data', express.json({ limit: '50mb' }), (req, res) => {
  if (terblokir(req.ip)) return tolak(res, 429, 'Terlalu banyak percobaan gagal. Tunggu 15 menit lalu coba lagi.');
  const { username, password, paket } = req.body || {};
  const u = username && db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username).trim());
  if (!u || !password || !verifyPassword(String(password), u.password_hash)) {
    catatGagal(req.ip);
    return tolak(res, 401, 'Username atau kata sandi salah. Gunakan akun yang sama seperti saat login di server sekolah.');
  }
  let pkg;
  try { pkg = parsePaket(JSON.stringify(paket)); } catch (e) { return tolak(res, 400, e.message); }
  // guru hanya boleh mengirim kelas yang di server tercatat atas namanya
  const milik = u.role === 'admin'
    ? db.prepare('SELECT nama FROM classes').all()
    : db.prepare('SELECT nama FROM classes WHERE guru_id = ?').all(u.id);
  const boleh = new Set(milik.map((c) => c.nama.toLowerCase()));
  const ditolak = pkg.kelas.filter((k) => !boleh.has(String(k.nama).toLowerCase())).map((k) => k.nama);
  pkg.kelas = pkg.kelas.filter((k) => boleh.has(String(k.nama).toLowerCase()));
  if (!pkg.kelas.length) {
    return tolak(res, 403, ditolak.length
      ? `Kelas ${ditolak.join(', ')} di server tidak tercatat atas nama ${u.nama}. Minta admin memeriksa guru kelas di menu Kelas.`
      : 'Paket tidak berisi data kelas.');
  }
  const bersih = { ...pkg, sekolah: null, akun: undefined, lisensi: undefined, alamatServer: undefined };
  const info = ringkas(bersih);
  const namaKelas = pkg.kelas.map((k) => k.nama).join(', ');
  db.transaction(() => {
    // kiriman lama yang belum diterapkan untuk kelas yang sama diganti kiriman terbaru
    db.prepare("DELETE FROM kiriman_guru WHERE user_id = ? AND kelas = ? AND status = 'baru'").run(u.id, namaKelas);
    db.prepare('INSERT INTO kiriman_guru (user_id, nama, kelas, ringkasan, isi) VALUES (?, ?, ?, ?, ?)')
      .run(u.id, u.nama, namaKelas, JSON.stringify(info.kelas.map((k) => ({ nama: k.nama, siswa: k.siswa, nilai: k.nilai, tp: k.tp }))), JSON.stringify(bersih));
  })();
  const siswa = info.kelas.reduce((a, k) => a + k.siswa, 0);
  res.json({
    ok: true,
    pesan: `Data kelas ${namaKelas} (${siswa} siswa) sudah diterima server. Admin sekolah akan memeriksa dan menerapkannya.`
      + (ditolak.length ? ` Kelas ${ditolak.join(', ')} tidak dikirim karena tidak tercatat atas nama Anda.` : ''),
  });
});

// galat JSON (berkas terlalu besar / bukan JSON) dijawab sebagai JSON juga
router.use('/api', (err, req, res, next) => { // eslint-disable-line no-unused-vars
  tolak(res, err.status || 400, err.type === 'entity.too.large' ? 'Data terlalu besar untuk dikirim.' : 'Permintaan tidak valid.');
});

module.exports = router;
