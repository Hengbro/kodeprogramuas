// Bank kalimat: kalimat sekolah (diatur admin) + kalimat pribadi guru (hanya terlihat oleh guru itu).
const { db } = require('../db');

const JENIS_PRIBADI = {
  catatan: 'Catatan guru untuk siswa',
  ekskul: 'Keterangan ekstrakurikuler',
  proses: 'Catatan proses projek P5',
  deskripsi: 'Deskripsi capaian mapel (ditulis manual)',
};

function kalimatPribadi(userId, jenis) {
  return db.prepare('SELECT teks FROM bank_kalimat_guru WHERE user_id = ? AND jenis = ? ORDER BY id').all(userId, jenis).map((r) => r.teks);
}

/** Kalimat pribadi guru lebih dulu, lalu kalimat sekolah (tanpa duplikat). */
function bankUntuk(user, jenis) {
  const sekolah = jenis === 'deskripsi' ? [] : db.prepare('SELECT teks FROM bank_kalimat WHERE jenis = ? ORDER BY id').all(jenis).map((r) => r.teks);
  const pribadi = user ? kalimatPribadi(user.id, jenis) : [];
  return [...new Set([...pribadi, ...sekolah])];
}

function simpanPribadi(userId, jenis, teks) {
  const baris = [...new Set(String(teks || '').split(/\r?\n/).map((t) => t.trim().slice(0, 500)).filter(Boolean))].slice(0, 200);
  db.transaction(() => {
    db.prepare('DELETE FROM bank_kalimat_guru WHERE user_id = ? AND jenis = ?').run(userId, jenis);
    const ins = db.prepare('INSERT INTO bank_kalimat_guru (user_id, jenis, teks) VALUES (?, ?, ?)');
    for (const t of baris) ins.run(userId, jenis, t);
  })();
  return baris.length;
}

module.exports = { JENIS_PRIBADI, kalimatPribadi, bankUntuk, simpanPribadi };
