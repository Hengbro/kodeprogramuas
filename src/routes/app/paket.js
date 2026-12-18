const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { db } = require('../../db');
const { requireAdmin, allowedClasses } = require('../../lib/auth');
const { exportPaket, parsePaket, ringkas, importPaket, exportPaketGuru } = require('../../lib/paket');
const { writeZip, listFiles, buatZipDenganFolder, periksaZip } = require('../../lib/zip');
const { NAMA: NAMA_PAKET_AWAL } = require('../../lib/paket-otomatis');
const { periksaKelas } = require('../../lib/kekurangan');

const router = express.Router();

// Folder paket Windows: <root>/app (kode ini), <root>/node/node.exe, <root>/Jalankan-Rapor.bat
const APP_DIR = path.join(__dirname, '..', '..', '..');
const ROOT = path.dirname(APP_DIR);
function paketWindowsTersedia() {
  return fs.existsSync(path.join(ROOT, 'node', 'node.exe')) && fs.existsSync(path.join(ROOT, 'Jalankan-Rapor.bat'));
}
// Di server (bukan paket Windows): pakai ZIP aplikasi Windows yang sudah dibangun (scripts/build-windows.sh)
const ZIP_DASAR = process.env.ZIP_WINDOWS || path.join(APP_DIR, 'dist', 'E-Rapor-SD-Windows.zip');
const zipDasarTersedia = () => fs.existsSync(ZIP_DASAR);

function guruList() {
  return db.prepare(`SELECT u.id, u.nama, u.username, (SELECT GROUP_CONCAT(nama, ', ') FROM classes WHERE guru_id = u.id) AS kelas
    FROM users u WHERE u.role = 'guru' ORDER BY u.nama`).all();
}

router.get('/paket', (req, res) => {
  const isAdmin = res.locals.user.role === 'admin';
  const classes = isAdmin
    ? db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status = 'aktif') AS jumlah
      FROM classes c ORDER BY tingkat, nama`).all()
    : allowedClasses(res.locals.user).map((c) => ({ ...c, jumlah: c.jumlah_siswa }));
  const period = res.locals.activePeriod;
  // guru: ringkasan kelengkapan rapor per kelas sebelum mengirim
  if (!isAdmin) for (const c of classes) { const k = periksaKelas(period.id, c); c.lengkap = k.siswa.filter((x) => !x.masalah.length).length; c.n = k.n; }
  const kiriman = isAdmin ? db.prepare('SELECT id, dibuat, nama, kelas, ringkasan, status, diterapkan_pada FROM kiriman_guru ORDER BY id DESC LIMIT 100').all()
    .map((k) => ({ ...k, ringkasan: (() => { try { return JSON.parse(k.ringkasan) || []; } catch { return []; } })() })) : [];
  res.render('app/paket', {
    title: isAdmin ? 'Paket Data' : 'Kirim Data ke Admin', classes, isAdmin, kiriman,
    gurus: isAdmin ? guruList() : [], windows: paketWindowsTersedia() || zipDasarTersedia(),
    alamatServer: res.locals.settings._alamat_server || '', hasilKirim: req.session.hasilKirim || null,
  });
  delete req.session.hasilKirim;
});

router.get('/paket/ekspor', (req, res) => {
  const isAdmin = res.locals.user.role === 'admin';
  const boleh = new Set(allowedClasses(res.locals.user).map((c) => c.id));
  const kelas = [].concat(req.query.kelas || []).map(Number).filter((id) => id && boleh.has(id));
  const sekolah = isAdmin && !!req.query.sekolah;
  if (!sekolah && !kelas.length) {
    req.flash('error', 'Pilih minimal satu isi paket.');
    return res.redirect('/app/paket');
  }
  const awal = isAdmin && req.query.isi === 'awal';
  const pkg = exportPaket({ sekolah, kelas, denganNilai: !awal });
  const namaKelas = pkg.kelas.map((k) => k.nama.replace(/\s+/g, '')).join('-');
  const file = `${awal ? 'paket-awal' : 'paket-data'}${namaKelas ? `-${namaKelas}` : ''}-${new Date().toISOString().slice(0, 10)}.rapor.json`;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  res.send(JSON.stringify(pkg));
});

// ===== Bagikan aplikasi ke guru =====
function guruTerpilih(req) {
  const gurus = guruList();
  if (req.query.guru === 'semua') return gurus;
  return gurus.filter((g) => String(g.id) === String(req.query.guru));
}

router.get('/paket/guru', requireAdmin, (req, res, next) => {
  const gurus = guruTerpilih(req);
  if (!gurus.length) { req.flash('error', 'Pilih guru terlebih dahulu.'); return res.redirect('/app/paket#bagikan'); }
  const pkg = exportPaketGuru(gurus.map((g) => g.id));
  // alamat server sekolah ini: aplikasi offline guru bisa mengirim data langsung ke sini (tombol "Kirim ke server")
  // (alamat localhost tidak berguna di laptop guru: dilewati, guru bisa mengetik alamatnya sendiri)
  const host = process.env.ALAMAT_PUBLIK ? process.env.ALAMAT_PUBLIK.replace(/\/+$/, '') : `${req.protocol}://${req.get('host')}`;
  if (!/^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(host)) {
    pkg.alamatServer = `${host}${res.locals.multi && res.locals.sekolah ? `/sekolah/${res.locals.sekolah.kode}` : ''}`;
  }
  const label = gurus.length === 1 ? gurus[0].username : 'semua-guru';

  if (req.query.bentuk !== 'zip') {
    // paket yang dipasang manual di folder data juga harus membawa lisensi sekolah (bila ada), agar guru tidak diminta aktivasi
    if (!pkg.lisensi) {
      try {
        const st = res.locals.settings || {};
        const l = require('../../lib/master').lisensiSekolah({ sekolahKode: res.locals.sekolah && res.locals.sekolah.kode, npsn: st.npsn, sekolah: st.nama_sekolah, bolehBuat: false });
        if (l) pkg.lisensi = l.kode;
      } catch (e) { /* tanpa lisensi: paket tetap diberikan */ }
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${NAMA_PAKET_AWAL.replace('.rapor.json', '')}-${label}.rapor.json"`);
    return res.send(JSON.stringify(pkg));
  }
  if (!paketWindowsTersedia()) {
    if (!zipDasarTersedia()) {
      req.flash('error', res.locals.multi
        ? 'ZIP aplikasi Windows belum diunggah ke server. Minta superadmin mengunggah E-Rapor-SD-Windows.zip di panel superadmin (bagian Sekolah versi offline), atau klik "Unduh paketnya saja".'
        : 'Berkas aplikasi Windows (E-Rapor-SD-Windows.zip) belum ada di folder dist server ini. Letakkan file itu di sana, atau klik "Unduh paketnya saja".');
      return res.redirect('/app/paket#bagikan');
    }
    if (!periksaZip(ZIP_DASAR).nama.some((name) => /(?:^|\/)Pasang-E-Rapor-SD\.exe$/i.test(name))) {
      req.flash('error', 'ZIP dasar aplikasi di server belum berisi Pasang-E-Rapor-SD.exe. Minta pengembang mengirim ZIP dasar yang lengkap (tidak perlu NSIS di komputer ini), lalu unggah di panel superadmin.');
      return res.redirect('/app/paket#bagikan');
    }
    try {
      // Aplikasi guru harus membawa lisensi sekolahnya, kalau tidak ia meminta kode aktivasi.
      // Sekolah di server tidak punya lisensi tersimpan: ambil dari daftar lisensi offline (superadmin: dibuat otomatis).
      let lisensi = pkg.lisensi;
      let l = null;
      if (!lisensi) {
        const master = require('../../lib/master');
        const st = res.locals.settings || {};
        try {
          l = master.lisensiSekolah({ sekolahKode: res.locals.sekolah && res.locals.sekolah.kode, npsn: st.npsn, sekolah: st.nama_sekolah, bolehBuat: !!res.locals.dariSuper });
        } catch (e) { req.flash('error', `Lisensi offline sekolah belum bisa dibuat: ${e.message}`); return res.redirect('/app/paket#bagikan'); }
        if (!l) {
          req.flash('error', 'Sekolah ini belum punya lisensi aplikasi offline, jadi ZIP guru belum bisa dibuat. Minta penyedia aplikasi membuat lisensi offline untuk sekolah ini.');
          return res.redirect('/app/paket#bagikan');
        }
        lisensi = l.kode;
        pkg.lisensi = lisensi;
      }
      // ZIP guru: folder bernama sekolah + NPSN + guru, lisensi ikut di dalamnya (login langsung dengan akun dari admin)
      const master = require('../../lib/master');
      const { periksaKode } = require('../../lib/lisensi');
      const info = periksaKode(lisensi) || {};
      const sekolahInfo = { sekolah: info.sekolah || (res.locals.settings || {}).nama_sekolah, npsn: info.npsn || (res.locals.settings || {}).npsn };
      // nama berkas ZIP memuat sekolah + guru; folder DI DALAM ZIP pendek agar jalur di Windows tidak melewati 260 karakter
      const dasar = `${master.namaPaketSekolah(sekolahInfo)}-GURU-${String(label).replace(/[^A-Za-z0-9]/g, '').slice(0, 14) || 'guru'}`;
      const tmp = path.join(os.tmpdir(), `${dasar}-${Date.now()}.zip`);
      const baru = require('../../lib/segarkan-zip').kodeTerbaru(); // kode aplikasi terbaru dari server ini
      buatZipDenganFolder(ZIP_DASAR, tmp, { folder: `${master.folderPaketSekolah(sekolahInfo)}-GURU`, hapus: baru.hapus, entries: [
        ...baru.entries,
        { name: `data/${NAMA_PAKET_AWAL}`, data: JSON.stringify(pkg) },
        { name: 'data/kode-aktivasi.txt', data: lisensi },
      ] });
      master.periksaHasilZip(tmp, [...master.BERKAS_INTI_ZIP, `data/${NAMA_PAKET_AWAL}`, 'data/kode-aktivasi.txt']);
      return res.download(tmp, `${dasar}.zip`, () => fs.unlink(tmp, () => {}));
    } catch (e) { return next(e); }
  }
  if (!fs.existsSync(path.join(ROOT, 'Pasang-E-Rapor-SD.exe'))) {
    req.flash('error', 'Pasang-E-Rapor-SD.exe belum ada di paket ini. Minta pengembang mengirim paket Windows yang lengkap sebelum membagikan ZIP ke guru.');
    return res.redirect('/app/paket#bagikan');
  }
  try {
    const folder = `E-Rapor-SD-${label}`;
    const entries = [];
    for (const name of fs.readdirSync(ROOT)) {
      const abs = path.join(ROOT, name);
      // aplikasi yang dipasang lewat pemasang: jangan ikutkan program penghapus & pemasang
      if (name === 'data' || /\.zip$/i.test(name) || (/\.exe$/i.test(name) && name !== 'Pasang-E-Rapor-SD.exe')) continue;
      if (fs.statSync(abs).isDirectory()) {
        for (const [rel, file] of listFiles(abs, name)) entries.push({ name: `${folder}/${rel}`, file });
      } else {
        entries.push({ name: `${folder}/${name}`, file: abs });
      }
    }
    entries.push({ name: `${folder}/data/${NAMA_PAKET_AWAL}`, data: JSON.stringify(pkg) });
    const tmp = path.join(os.tmpdir(), `${folder}-${Date.now()}.zip`);
    writeZip(tmp, entries);
    res.download(tmp, `${folder}.zip`, () => fs.unlink(tmp, () => {}));
  } catch (e) { next(e); }
});

// ===== Kirim langsung ke server (aplikasi offline di laptop guru) =====
function rapikanAlamat(v) {
  let a = String(v || '').trim().replace(/\s+/g, '');
  if (!a) return '';
  if (!/^https?:\/\//i.test(a)) a = `https://${a}`;
  a = a.replace(/\/(app|login)(\/.*)?$/i, '').replace(/\/+$/, '');
  try { const u = new URL(a); return `${u.origin}${u.pathname.replace(/\/+$/, '')}`; } catch { return ''; }
}

router.post('/paket/kirim', async (req, res) => {
  const user = res.locals.user;
  const kembali = (jenis, pesan) => { req.session.hasilKirim = { jenis, pesan }; res.redirect('/app/paket#kirim'); };
  if (res.locals.multi) return kembali('error', 'Anda sedang memakai aplikasi online: data sudah langsung tersimpan di server, tidak perlu dikirim.');
  const alamat = rapikanAlamat(req.body.alamat || res.locals.settings._alamat_server);
  if (!alamat) return kembali('error', 'Alamat server belum diisi. Tanyakan alamat aplikasi online sekolah kepada admin, mis. https://e-rapor-sd.xxx.ts.net/sekolah/sdn1.');
  if (!req.body.password) return kembali('error', 'Ketik kata sandi akun Anda di server sekolah.');
  const boleh = new Set(allowedClasses(user).map((c) => c.id));
  const kelas = [].concat(req.body.kelas || []).map(Number).filter((id) => boleh.has(id));
  if (!kelas.length) return kembali('error', 'Pilih minimal satu kelas yang dikirim.');
  const pkg = exportPaket({ sekolah: false, kelas, denganNilai: true });
  let jawab;
  try {
    const r = await fetch(`${alamat}/api/kirim-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username: String(req.body.username || user.username).trim(), password: String(req.body.password), paket: pkg }),
      signal: AbortSignal.timeout(90000),
    });
    try { jawab = await r.json(); } catch { jawab = null; }
    if (!jawab) return kembali('error', `Alamat server tidak dikenali (${alamat}). Periksa lagi alamatnya: harus alamat aplikasi online sekolah Anda.`);
  } catch (e) {
    const waktu = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return kembali('error', waktu
      ? 'Server terlalu lama menjawab. Periksa sinyal internet lalu coba lagi. Data Anda tetap aman di laptop ini.'
      : 'Tidak bisa terhubung ke server. Pastikan laptop tersambung internet dan alamat server benar. Data Anda tetap aman di laptop ini; bisa juga memakai cara "Unduh file data kelas" di bawah.');
  }
  if (!jawab.ok) return kembali('error', jawab.pesan || 'Server menolak data.');
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('_alamat_server', alamat);
  set.run('_terakhir_kirim', new Date().toISOString());
  return kembali('success', jawab.pesan || 'Data terkirim.');
});

// ===== Kotak masuk admin: data yang dikirim guru dari aplikasi offline =====
function ambilKiriman(req, res) {
  const k = db.prepare('SELECT * FROM kiriman_guru WHERE id = ?').get(req.params.id);
  if (!k) { req.flash('error', 'Kiriman tidak ditemukan (mungkin sudah dihapus).'); res.redirect('/app/paket#kotak-masuk'); }
  return k;
}

router.get('/paket/kiriman/:id', requireAdmin, (req, res) => {
  const k = ambilKiriman(req, res);
  if (!k) return;
  try {
    const pkg = parsePaket(k.isi);
    res.render('app/paket-periksa', { title: 'Periksa Kiriman Guru', info: ringkas(pkg), isi: k.isi, kiriman: k });
  } catch (e) { req.flash('error', e.message); res.redirect('/app/paket#kotak-masuk'); }
});

router.post('/paket/kiriman/:id/hapus', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM kiriman_guru WHERE id = ?').run(req.params.id);
  req.flash('success', 'Kiriman dihapus dari kotak masuk.');
  res.redirect('/app/paket#kotak-masuk');
});

router.post('/paket/periksa', requireAdmin, (req, res) => {
  try {
    const pkg = parsePaket(req.body.isi);
    res.render('app/paket-periksa', { title: 'Periksa Paket Data', info: ringkas(pkg), isi: req.body.isi, kiriman: null });
  } catch (e) {
    req.flash('error', e.message);
    res.redirect('/app/paket');
  }
});

router.post('/paket/impor', requireAdmin, (req, res) => {
  try {
    const pkg = parsePaket(req.body.isi);
    const hasil = importPaket(pkg, {
      sekolah: !!req.body.sekolah,
      aktifkanPeriode: !!req.body.aktifkan,
      kelas: [].concat(req.body.kelas || []),
    });
    if (req.body.kiriman_id) {
      db.prepare("UPDATE kiriman_guru SET status = 'diterapkan', diterapkan_pada = datetime('now', 'localtime') WHERE id = ?").run(req.body.kiriman_id);
    }
    res.render('app/paket-hasil', { title: 'Impor Selesai', hasil });
  } catch (e) {
    console.error(e);
    req.flash('error', `Impor gagal: ${e.message}`);
    res.redirect('/app/paket');
  }
});

module.exports = router;
