// Daftar hal yang belum lengkap di sebuah kelas: dipakai Dasbor guru ("yang belum selesai")
// dan Pratinjau rapor per siswa sebelum data dikirim ke admin.
const { db } = require('../db');
const { buildClassReport, getSettings, periodeKelas } = require('./rapor');

/** Mapel yang wajib dinilai untuk seorang siswa (agama sesuai agamanya; seni hanya bila diikuti). */
function mapelWajib(report, row) {
  return report.subjects.filter((s) => {
    if (s.kelompok === 'agama') return s.agama === row.student.agama;
    if (s.kelompok === 'seni') return !!row.mapel[s.id];
    return true;
  });
}

/**
 * Pemeriksaan satu kelas.
 * @returns {{ siswa: Array<{student, masalah: Array<{teks, link, berat}>}>, ringkas: Array<{teks, link, jumlah}>, n }}
 *   berat: 'nilai' (nilai/SAS belum ada) atau 'data' (catatan/absensi/deskripsi).
 */
function periksaKelas(periodId, cls) {
  const settings = getSettings();
  const period = periodeKelas(db.prepare('SELECT * FROM periods WHERE id = ?').get(periodId), cls.id);
  const report = buildClassReport(periodId, cls.id, settings);
  const base = `/app/kelas/${cls.id}`;
  const q = `?period=${periodId}`;
  const ids = report.students.map((r) => r.student.id);
  const rs = new Map((ids.length ? db.prepare(`SELECT * FROM rapor_siswa WHERE period_id = ? AND student_id IN (${ids.map(() => '?').join(',')})`)
    .all(periodId, ...ids) : []).map((r) => [r.student_id, r]));
  const tpAda = new Set(db.prepare('SELECT DISTINCT subject_id FROM tujuan_pembelajaran WHERE period_id = ? AND class_id = ?')
    .all(periodId, cls.id).map((r) => r.subject_id));

  // ringkasan per mapel → { key: {teks, link, siswa: []} }
  const grup = new Map();
  const tambah = (key, teks, link, nama) => {
    if (!grup.has(key)) grup.set(key, { teks, link, siswa: [] });
    if (nama) grup.get(key).siswa.push(nama);
  };

  const siswa = report.students.map((row) => {
    const masalah = [];
    const nama = row.student.nama;
    for (const s of mapelWajib(report, row)) {
      const m = row.mapel[s.id];
      const linkNilai = `${base}/nilai/${s.id}${q}`;
      if (!tpAda.has(s.id)) {
        tambah(`tp:${s.id}`, `${s.nama}: tujuan pembelajaran (TP) belum diisi`, `${base}/tp/${s.id}${q}`);
        masalah.push({ teks: `${s.nama}: TP belum diisi`, link: `${base}/tp/${s.id}${q}`, berat: 'nilai' });
        continue;
      }
      if (!m || m.na == null) {
        tambah(`na:${s.id}`, `${s.nama}: belum ada nilai`, linkNilai, nama);
        masalah.push({ teks: `${s.nama}: belum ada nilai`, link: linkNilai, berat: 'nilai' });
        continue;
      }
      if (m.naF == null) {
        tambah(`f:${s.id}`, `${s.nama}: belum ada nilai formatif (TP)`, linkNilai, nama);
        masalah.push({ teks: `${s.nama}: nilai formatif kosong`, link: linkNilai, berat: 'nilai' });
      }
      if (m.naAS == null) {
        tambah(`sas:${s.id}`, `${s.nama}: belum ada nilai SAS`, `${base}/sas${q}`, nama);
        masalah.push({ teks: `${s.nama}: nilai SAS kosong`, link: `${base}/sas${q}`, berat: 'nilai' });
      }
      if (!m.deskripsi || !m.deskripsi.length) {
        tambah(`desk:${s.id}`, `${s.nama}: deskripsi capaian kosong`, linkNilai, nama);
        masalah.push({ teks: `${s.nama}: deskripsi kosong`, link: linkNilai, berat: 'data' });
      }
    }
    const r = rs.get(row.student.id);
    if (!r) {
      tambah('absen', 'Absensi belum disimpan', `${base}/absensi${q}`, nama);
      masalah.push({ teks: 'Absensi belum disimpan', link: `${base}/absensi${q}`, berat: 'data' });
    }
    if (!r || !String(r.catatan || '').trim()) {
      tambah('catatan', 'Catatan guru masih kosong', `${base}/catatan${q}`, nama);
      masalah.push({ teks: 'Catatan guru kosong', link: `${base}/catatan${q}`, berat: 'data' });
    }
    if (Number(period.semester) === 2 && (!r || r.naik == null)) {
      tambah('naik', 'Keputusan naik/tidak naik belum diisi', `${base}/kenaikan${q}`, nama);
      masalah.push({ teks: 'Naik/tidak naik belum diisi', link: `${base}/kenaikan${q}`, berat: 'data' });
    }
    return { student: row.student, rata: row.rata, masalah };
  });

  if (!period.tanggal_rapor) tambah('tanggal', 'Tanggal rapor belum diisi', `/app/kelas/${cls.id}/cetak${q}`);

  const ringkas = [...grup.values()].map((g) => ({ teks: g.teks, link: g.link, jumlah: g.siswa.length, siswa: g.siswa }));
  return { siswa, ringkas, n: report.students.length, period };
}

module.exports = { periksaKelas };
