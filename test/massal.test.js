// Input banyak data sekaligus: siswa, nilai SAS semua mapel, kelas, dan pengguna.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapor-massal-'));
process.env.DATA_DIR = dir;
execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'seed-demo.js')], { env: { ...process.env, DATA_DIR: dir } });
// ZIP aplikasi Windows tiruan (kecil) sebagai dasar tombol "Unduh aplikasi (ZIP)" di server biasa
const zipDasar = path.join(dir, 'E-Rapor-SD-Windows.zip');
require('../src/lib/zip').writeZip(zipDasar, [{ name: 'E-Rapor-SD-Windows/Jalankan-Rapor.bat', data: '@echo off' }, { name: 'E-Rapor-SD-Windows/Pasang-E-Rapor-SD.exe', data: 'MZ' }, { name: 'E-Rapor-SD-Windows/node/node.exe', data: 'MZ' }, { name: 'E-Rapor-SD-Windows/data/', data: '' }]);
process.env.ZIP_WINDOWS = zipDasar;
const app = require('../server');
const { db } = require('../src/db');
const { buildStudentRapor, getActivePeriod } = require('../src/lib/rapor');

const kelas = db.prepare("SELECT id FROM classes WHERE nama = 'IV A'").get().id;
let server; let base;
function klien() {
  const jar = {};
  const req = async function (method, url, body) {
    const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
    // nilai berupa array dikirim sebagai beberapa field bernama sama (seperti kotak centang)
    const isi = body && new URLSearchParams(Object.entries(body).flatMap(([k, v]) => [].concat(v).map((x) => [k, x])));
    const res = await fetch(base + url, { method, headers, body: isi && isi.toString(), redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: res.status, text: await res.text(), location: res.headers.get('location') };
  };
  req.cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  return req;
}
const csrf = (html) => /name="_csrf" value="([^"]+)"/.exec(html)[1];
async function masuk(username, password) {
  const req = klien();
  const r = await req('GET', '/login');
  await req('POST', '/login', { _csrf: csrf(r.text), username, password });
  return { req, token: csrf((await req('GET', '/app')).text) };
}

test.before(() => new Promise((resolve) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); }); }));
test.after(() => server.close());

test('input banyak siswa: tambah baru dan ubah siswa lama dalam satu simpan', async () => {
  const { req, token } = await masuk('guru4a', 'guru123');
  const lama = db.prepare("SELECT * FROM students WHERE class_id = ? AND status = 'aktif' ORDER BY nama COLLATE NOCASE").all(kelas);
  let r = await req('GET', `/app/siswa/massal?kelas=${kelas}`);
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /data-row-template/);
  const n = lama.length + 10;
  assert.match(r.text, new RegExp(`name="n" value="${n}"`));
  const body = { _csrf: token, class_id: String(kelas), n: String(n + 2) };
  body[`id__0`] = String(lama[0].id); body[`nama__0`] = 'Nama Diubah Massal'; body[`nisn__0`] = '9990001';
  body[`jenis_kelamin__0`] = lama[0].jenis_kelamin || 'L'; body[`agama__0`] = lama[0].agama || 'Islam';
  body[`id__1`] = String(lama[1].id); body[`nama__1`] = ''; // nama dikosongkan: siswa tidak terhapus
  const baru = [['Ani Baru', 'P', 'Kristen', '17/07/2015'], ['Budi Baru', 'laki-laki', 'islam', '2015-01-02'], ['Cici Baru', 'P', 'Budha', '']];
  baru.forEach(([nama, jk, agama, tgl], k) => {
    const i = lama.length + k + (k === 2 ? 9 : 0); // baris terakhir di luar 10 baris awal (ditambah lewat tombol)
    Object.assign(body, { [`nama__${i}`]: nama, [`jenis_kelamin__${i}`]: jk, [`agama__${i}`]: agama, [`tanggal_lahir__${i}`]: tgl });
  });
  r = await req('POST', '/app/siswa/massal', body);
  assert.strictEqual(r.status, 302);
  const s0 = db.prepare('SELECT * FROM students WHERE id = ?').get(lama[0].id);
  assert.strictEqual(s0.nama, 'Nama Diubah Massal');
  assert.strictEqual(s0.nisn, '9990001');
  assert.strictEqual(db.prepare('SELECT nama FROM students WHERE id = ?').get(lama[1].id).nama, lama[1].nama);
  const ani = db.prepare("SELECT * FROM students WHERE nama = 'Ani Baru'").get();
  assert.deepStrictEqual([ani.class_id, ani.jenis_kelamin, ani.agama, ani.tanggal_lahir], [kelas, 'P', 'Kristen', '2015-07-17']);
  const budi = db.prepare("SELECT * FROM students WHERE nama = 'Budi Baru'").get();
  assert.deepStrictEqual([budi.jenis_kelamin, budi.agama, budi.tanggal_lahir], ['L', 'Islam', '2015-01-02']);
  assert.strictEqual(db.prepare("SELECT agama FROM students WHERE nama = 'Cici Baru'").get().agama, 'Buddha');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM students WHERE class_id = ? AND status = ?').get(kelas, 'aktif').n, lama.length + 3);
});

test('input banyak siswa: guru tidak bisa memakai kelas atau siswa milik guru lain', async () => {
  const kelasLain = db.prepare("INSERT INTO classes (nama, tingkat, fase) VALUES ('VI Z', 6, 'C')").run().lastInsertRowid;
  const siswaLain = db.prepare("INSERT INTO students (nama, class_id) VALUES ('Siswa Lain', ?)").run(kelasLain).lastInsertRowid;
  const { req, token } = await masuk('guru4a', 'guru123');
  const sebelum = db.prepare('SELECT COUNT(*) n FROM students').get().n;
  await req('POST', '/app/siswa/massal', { _csrf: token, class_id: String(kelasLain), n: '1', nama__0: 'Penyusup' });
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM students').get().n, sebelum);
  // id siswa kelas lain diselipkan ke kelas sendiri: tidak berubah dan tidak dipindah
  await req('POST', `/app/siswa/massal?kelas=${kelas}`, { _csrf: token, class_id: String(kelas), n: '1', id__0: String(siswaLain), nama__0: 'Diubah' });
  assert.deepStrictEqual({ ...db.prepare('SELECT nama, class_id FROM students WHERE id = ?').get(siswaLain) }, { nama: 'Siswa Lain', class_id: kelasLain });
});

test('input banyak siswa: NISN tidak dobel dan bisa hapus beberapa siswa sekaligus', async () => {
  const { req, token } = await masuk('guru4a', 'guru123');
  const siswa = db.prepare("SELECT * FROM students WHERE class_id = ? AND status = 'aktif' ORDER BY id").all(kelas);
  const n0 = siswa.length;
  // tempel ulang siswa yang sudah ada (NISN sama) → diperbarui, bukan ditambah; NISN siswa kelas lain → ditolak
  const lain = db.prepare("SELECT nisn FROM students WHERE nama = 'Siswa Lain'").get();
  db.prepare("UPDATE students SET nisn = '7770001' WHERE nama = 'Siswa Lain'").run();
  let r = await req('POST', '/app/siswa/massal', { _csrf: token, class_id: String(kelas), n: '4',
    nama__0: 'Ani Baru Diperbarui', nisn__0: siswa.find((s) => s.nama === 'Ani Baru').nisn || '',
    nama__1: 'Dobel A', nisn__1: '5550001', nama__2: 'Dobel A lagi', nisn__2: '5550001', nama__3: 'Pakai NISN Kelas Lain', nisn__3: '7770001' });
  assert.strictEqual(r.status, 302);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM students WHERE nisn = '5550001'").get().n, 1);
  assert.strictEqual(db.prepare("SELECT nama FROM students WHERE nisn = '5550001'").get().nama, 'Dobel A lagi');
  assert.ok(!db.prepare("SELECT 1 FROM students WHERE nama = 'Pakai NISN Kelas Lain'").get());
  r = await req('GET', `/app/siswa/massal?kelas=${kelas}`);
  assert.match(r.text, /Tidak disimpan: Pakai NISN Kelas Lain \(NISN 7770001 sudah terdaftar di kelas VI Z\)/);
  assert.ok(lain);
  // hapus dua siswa sekaligus
  const sekarang = db.prepare("SELECT id FROM students WHERE class_id = ? AND status = 'aktif' ORDER BY id").all(kelas);
  const hapus = sekarang.slice(-2).map((s) => s.id);
  r = await req('POST', '/app/siswa/massal', { _csrf: token, class_id: String(kelas), n: '2',
    id__0: String(hapus[0]), nama__0: 'x', hapus__0: '1', id__1: String(hapus[1]), nama__1: 'y', hapus__1: '1' });
  assert.strictEqual(db.prepare(`SELECT COUNT(*) n FROM students WHERE id IN (${hapus.join(',')})`).get().n, 0);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM students WHERE class_id = ? AND status = 'aktif'").get(kelas).n, sekarang.length - 2);
  assert.ok(n0 > 0);
});

test('nilai SAS semua mapel: satu lembar, agama mengikuti siswa, deskripsi manual tidak tertimpa', async () => {
  const { req, token } = await masuk('guru4a', 'guru123');
  const period = getActivePeriod();
  const r = await req('GET', `/app/kelas/${kelas}/sas`);
  assert.strictEqual(r.status, 200);
  const st = db.prepare("SELECT * FROM students WHERE class_id = ? AND status = 'aktif' AND agama = 'Islam' LIMIT 1").get(kelas);
  const mtk = db.prepare("SELECT id FROM subjects WHERE kode = 'MTK'").get().id;
  const agIslam = db.prepare("SELECT id FROM subjects WHERE kelompok = 'agama' AND agama = 'Islam'").get().id;
  db.prepare(`INSERT INTO nilai_akhir (period_id, subject_id, student_id, desk_tinggi) VALUES (?, ?, ?, 'Kalimat manual')
    ON CONFLICT DO UPDATE SET desk_tinggi = excluded.desk_tinggi`).run(period.id, mtk, st.id);
  assert.match(r.text, new RegExp(`name="nt_${mtk}_${st.id}"`));
  assert.match(r.text, new RegExp(`name="nt_agama_${st.id}"`));
  const res = await req('POST', `/app/kelas/${kelas}/sas`, { _csrf: token, [`nt_${mtk}_${st.id}`]: '81', [`t_${mtk}_${st.id}`]: '79,5', [`nt_agama_${st.id}`]: '90', [`t_agama_${st.id}`]: '' });
  assert.strictEqual(res.status, 302);
  const a = db.prepare('SELECT * FROM nilai_akhir WHERE period_id = ? AND subject_id = ? AND student_id = ?').get(period.id, mtk, st.id);
  assert.deepStrictEqual([a.sas_nontes, a.sas_tes, a.desk_tinggi], [81, 79.5, 'Kalimat manual']);
  const g = db.prepare('SELECT * FROM nilai_akhir WHERE period_id = ? AND subject_id = ? AND student_id = ?').get(period.id, agIslam, st.id);
  assert.deepStrictEqual([g.sas_nontes, g.sas_tes], [90, null]);
  // ikut dihitung di rapor
  const rapor = buildStudentRapor(period.id, st.id);
  assert.ok(rapor);
});

test('admin menambah banyak kelas dan banyak guru sekaligus', async () => {
  const { req, token } = await masuk('admin', 'admin123');
  const nKelas = db.prepare('SELECT COUNT(*) n FROM classes').get().n;
  let r = await req('POST', '/app/kelas', { _csrf: token, n: '4', nama__0: 'I A', tingkat__0: '1', nama__1: 'I B', tingkat__1: '1', nama__2: '', nama__3: 'VI A', tingkat__3: '6' });
  assert.strictEqual(r.location, '/app/kelas');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM classes').get().n, nKelas + 3);
  assert.strictEqual(db.prepare("SELECT fase FROM classes WHERE nama = 'VI A'").get().fase, 'C');
  // bentuk satu kelas lama tetap berfungsi
  r = await req('POST', '/app/kelas', { _csrf: token, nama: 'II A', tingkat: '2' });
  assert.match(r.location, /^\/app\/kelas\/\d+$/);

  r = await req('POST', '/app/pengguna', { _csrf: token, n: '4',
    nama__0: 'Guru Satu, S.Pd.', username__0: 'gurusatu', password__0: 'rahasia1', role__0: 'guru', nip__0: '1971',
    nama__1: 'Guru Dua', username__1: 'gurudua', password__1: 'rahasia2', role__1: 'guru',
    nama__2: 'Duplikat', username__2: 'guru4a', password__2: 'rahasia3',
    nama__3: 'Sandi Pendek', username__3: 'pendek', password__3: '123' });
  assert.ok(db.prepare("SELECT 1 FROM users WHERE username = 'gurusatu' AND nip = '1971'").get());
  assert.ok(db.prepare("SELECT 1 FROM users WHERE username = 'gurudua'").get());
  assert.ok(!db.prepare("SELECT 1 FROM users WHERE username = 'pendek'").get());
  r = await req('GET', '/app/pengguna');
  assert.match(r.text, /Tidak disimpan: guru4a \(username sudah dipakai\); pendek/);
  // guru baru bisa login
  const g = await masuk('gurudua', 'rahasia2');
  assert.ok(g.token);
});

test('menu yang sedang dibuka ditandai (sidebar, tab kelas, dan mapel)', async () => {
  const { req } = await masuk('guru4a', 'guru123');
  const aktif = (html, sel) => [...html.matchAll(new RegExp(`<a href="([^"]+)" class="${sel}"`, 'g'))].map((m) => m[1]);
  let r = await req('GET', `/app/kelas/${kelas}/nilai`);
  assert.strictEqual(r.status, 302);
  r = await req('GET', r.location);
  assert.deepStrictEqual(aktif(r.text, 'active'), ['/app/kelas', `/app/kelas/${kelas}/nilai`]);
  assert.match(r.text, /class="chip active"/);
  r = await req('GET', `/app/kelas/${kelas}/sas`);
  assert.deepStrictEqual(aktif(r.text, 'active'), ['/app/kelas', `/app/kelas/${kelas}/sas`]);
  r = await req('GET', `/app/kelas/${kelas}`);
  assert.deepStrictEqual(aktif(r.text, 'active'), ['/app/kelas', `/app/kelas/${kelas}`]);
  r = await req('GET', '/app');
  assert.deepStrictEqual(aktif(r.text, 'active'), ['/app']);
  r = await req('GET', '/app/siswa');
  assert.deepStrictEqual(aktif(r.text, 'active'), ['/app/siswa']);
});

test('kata sandi acak: kosong saat tambah guru dan reset sandi oleh admin', async () => {
  const { sandiAcak } = require('../src/lib/sandi-acak');
  const contoh = new Set(Array.from({ length: 50 }, () => sandiAcak()));
  assert.strictEqual(contoh.size, 50);
  for (const s of contoh) assert.match(s, /^(?=.*[A-Z])(?=.*[a-z])(?=.*[2-9])[A-HJ-NP-Za-km-z2-9]{12}$/);

  const { req, token } = await masuk('admin', 'admin123');
  let r = await req('POST', '/app/pengguna', { _csrf: token, n: '1', nama__0: 'Guru Acak', username__0: 'guruacak', password__0: '' });
  r = await req('GET', '/app/pengguna');
  const sandi = /guruacak \(sandi: ([A-Za-z0-9]{12})\)/.exec(r.text)[1];
  assert.ok((await masuk('guruacak', sandi)).token);

  const id = db.prepare("SELECT id FROM users WHERE username = 'guruacak'").get().id;
  await req('POST', `/app/pengguna/${id}`, { _csrf: token, action: 'sandi_acak' });
  r = await req('GET', '/app/pengguna');
  const baru = /Kata sandi baru untuk guruacak: ([A-Za-z0-9]{12})/.exec(r.text)[1];
  assert.notStrictEqual(baru, sandi);
  assert.ok((await masuk('guruacak', baru)).token);
  assert.match(r.text, /data-sandi-acak/);
});

test('piagam: tombol cetak membuka piagam (bukan rapor) dan isinya bisa diatur admin', async () => {
  const { req, token } = await masuk('admin', 'admin123');
  let r = await req('GET', `/app/kelas/${kelas}/cetak`);
  // formulir piagam tidak boleh berada di dalam formulir lain (formulir bersarang membuat tombol membuka rapor akhir)
  let dalam = 0;
  for (const m of r.text.matchAll(/<form\b|<\/form>/g)) { dalam += m[0] === '</form>' ? -1 : 1; assert.ok(dalam <= 1, 'ada formulir bersarang'); }
  assert.match(r.text, /<form class="cetak-tile" id="form-piagam" method="get" action="\/app\/kelas\/\d+\/cetak-semua\/piagam"/);
  await req('POST', '/app/pengaturan', { _csrf: token, bobot_f: '1', bobot_s: '2', bobot_as: '2', juara_jumlah: '3',
    piagam_judul: 'PIAGAM PRESTASI', piagam_kalimat: 'atas prestasi {nama} di kelas {kelas} ({tahun})', piagam_ttd_kanan: 'Wali Kelas', piagam_warna: 'emas' });
  r = await req('GET', `/app/kelas/${kelas}/cetak-semua/piagam?top=3`);
  assert.match(r.text, /PIAGAM PRESTASI/);
  assert.match(r.text, /Wali Kelas/);
  assert.match(r.text, /warna-emas/);
  assert.match(r.text, /atas prestasi .+ di kelas IV A \(\d{4}\/\d{4}\)/);
  assert.match(r.text, /contenteditable="true"/);
  assert.doesNotMatch(r.text, /RAPOR DAN PROFIL PESERTA DIDIK/);
});

test('piagam tetap bisa dilihat sebagai contoh walau belum ada nilai / siswa', async () => {
  const { req, token } = await masuk('admin', 'admin123');
  let r = await req('POST', '/app/kelas', { _csrf: token, nama: 'KELAS TANPA NILAI', tingkat: '2' });
  const id = /\/app\/kelas\/(\d+)/.exec(r.location)[1];
  r = await req('GET', `/app/kelas/${id}/cetak-semua/piagam?top=3`);
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Contoh tampilan piagam/);
  assert.match(r.text, /Nama Siswa/);
  assert.match(r.text, /Peringkat …\.\./);
  const sid = db.prepare("INSERT INTO students (nama, class_id) VALUES ('Siswa Belum Dinilai', ?)").run(id).lastInsertRowid;
  r = await req('GET', `/app/kelas/${id}/cetak-semua/piagam`);
  assert.match(r.text, /Siswa Belum Dinilai/);
  r = await req('GET', `/app/rapor/${sid}/piagam`);
  assert.match(r.text, /Contoh tampilan piagam/);
  r = await req('GET', `/app/kelas/${id}/cetak`);
  assert.match(r.text, new RegExp(`/app/rapor/${sid}/piagam`));
});

test('10 template piagam: galeri, pilih template (admin), dan pilihan saat mencetak', async () => {
  const { req, token } = await masuk('admin', 'admin123');
  let r = await req('GET', '/app/piagam/template');
  assert.strictEqual(r.status, 200);
  for (let n = 1; n <= 10; n += 1) assert.match(r.text, new RegExp(`piagam tpl-${n}[ "]`));
  r = await req('POST', '/app/piagam/template', { _csrf: token, tpl: '7' });
  assert.strictEqual(db.prepare("SELECT value FROM settings WHERE key = 'piagam_template'").get().value, '7');
  r = await req('GET', `/app/kelas/${kelas}/cetak-semua/piagam`);
  assert.match(r.text, /piagam tpl-7/);
  r = await req('GET', `/app/kelas/${kelas}/cetak-semua/piagam?tpl=3`);
  assert.match(r.text, /piagam tpl-3/);
  r = await req('GET', `/app/kelas/${kelas}/cetak-semua/piagam?tpl=99`);
  assert.match(r.text, /piagam tpl-7/);
  // guru boleh melihat galeri, tetapi tidak bisa mengganti template sekolah
  const g = await masuk('guru4a', 'guru123');
  r = await g.req('POST', '/app/piagam/template', { _csrf: g.token, tpl: '2' });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(db.prepare("SELECT value FROM settings WHERE key = 'piagam_template'").get().value, '7');
});

test('hapus siswa langsung dari daftar: satu per satu dan banyak sekaligus', async () => {
  const { req, token } = await masuk('guru4a', 'guru123');
  const buat = (nama) => db.prepare('INSERT INTO students (nama, class_id) VALUES (?, ?)').run(nama, kelas).lastInsertRowid;
  const a = buat('Hapus A'); const b = buat('Hapus B'); const c = buat('Hapus C'); const d = buat('Tetap D');
  let r = await req('GET', `/app/siswa?kelas=${kelas}`);
  assert.match(r.text, /id="form-hapus-siswa"/);
  assert.match(r.text, new RegExp(`name="satu" value="${a}"`));
  // tombol hapus di baris A walau B & C dicentang → hanya A
  r = await req('POST', '/app/siswa/hapus', { _csrf: token, kembali: `/app/siswa?kelas=${kelas}`, satu: String(a), ids: [String(b), String(c)] });
  assert.strictEqual(r.location, `/app/siswa?kelas=${kelas}`);
  const ada = (id) => !!db.prepare('SELECT 1 FROM students WHERE id = ?').get(id);
  assert.deepStrictEqual([ada(a), ada(b), ada(c), ada(d)], [false, true, true, true]);
  // banyak sekaligus
  const p = new URLSearchParams({ _csrf: token }); p.append('ids', String(b)); p.append('ids', String(c));
  await fetch(`${base}/app/siswa/hapus`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: req.cookie() }, body: p.toString() });
  assert.deepStrictEqual([ada(b), ada(c), ada(d)], [false, false, true]);
  // siswa kelas lain tidak bisa dihapus guru
  const lain = db.prepare("SELECT id FROM students WHERE nama = 'Siswa Lain'").get().id;
  await req('POST', '/app/siswa/hapus', { _csrf: token, satu: String(lain) });
  assert.ok(ada(lain));
});

test('Pengguna & Guru: daftar dengan Detail/Hapus, edit guru (username dan kelas yang diampu) di halaman detail', async () => {
  const { req, token } = await masuk('admin', 'admin123');
  const g = db.prepare("INSERT INTO users (username, password_hash, nama, role) VALUES ('guruedit', 'x', 'Guru Edit', 'guru')").run().lastInsertRowid;
  const kls = db.prepare('INSERT INTO classes (nama, tingkat, fase) VALUES (?, 5, ?)');
  const k1 = kls.run('V Edit', 'C').lastInsertRowid; const k2 = kls.run('VI Edit', 'C').lastInsertRowid;
  // daftar hanya menampilkan data + tombol Detail dan Hapus
  let r = await req('GET', '/app/pengguna');
  assert.match(r.text, new RegExp(`href="/app/pengguna/${g}"[^>]*>[^<]*<svg[\\s\\S]*?Detail</a>`));
  assert.match(r.text, /value="delete"[^>]*>[\s\S]*?Hapus<\/button>/);
  assert.doesNotMatch(r.text, /name="username" value="guruedit"/);
  r = await req('GET', `/app/pengguna/${g}`);
  assert.match(r.text, /name="username" value="guruedit"/);
  assert.match(r.text, new RegExp(`type="checkbox" name="kelas" value="${k1}"`));
  // ganti nama, username, dan ampu dua kelas
  r = await req('POST', `/app/pengguna/${g}`, { _csrf: token, nama: 'Guru Diubah', nip: '123', username: 'gurubaru', role: 'guru', atur_kelas: '1', kelas: [String(k1), String(k2)] });
  assert.strictEqual(r.location, '/app/pengguna');
  assert.deepStrictEqual({ ...db.prepare('SELECT nama, nip, username FROM users WHERE id = ?').get(g) }, { nama: 'Guru Diubah', nip: '123', username: 'gurubaru' });
  const guruDari = (id) => db.prepare('SELECT guru_id FROM classes WHERE id = ?').get(id).guru_id;
  assert.deepStrictEqual([guruDari(k1), guruDari(k2)], [g, g]);
  // lepas satu kelas; username yang sudah dipakai ditolak
  r = await req('POST', `/app/pengguna/${g}`, { _csrf: token, nama: 'Guru Diubah', username: 'admin', role: 'guru', atur_kelas: '1', kelas: String(k2) });
  assert.deepStrictEqual([guruDari(k1), guruDari(k2)], [null, g]);
  assert.strictEqual(db.prepare('SELECT username FROM users WHERE id = ?').get(g).username, 'gurubaru');
  // tanpa centang sama sekali → tidak mengampu kelas
  await req('POST', `/app/pengguna/${g}`, { _csrf: token, nama: 'Guru Diubah', username: 'gurubaru', role: 'guru', atur_kelas: '1' });
  assert.strictEqual(guruDari(k2), null);
});

test('unduh aplikasi (ZIP) untuk guru: membawa lisensi sekolah agar guru langsung login (tanpa kode aktivasi)', async () => {
  const { req, token } = await masuk('admin', 'admin123');
  const r = await req('GET', '/app/paket');
  assert.doesNotMatch(r.text, /name="bentuk" value="zip" disabled/);
  const guru = db.prepare("SELECT id FROM users WHERE username = 'guru4a'").get().id;
  // sekolah tanpa lisensi (dan bukan superadmin) → ditolak dengan penjelasan, bukan ZIP yang meminta kode aktivasi
  let res = await fetch(`${base}/app/paket/guru?guru=${guru}&bentuk=zip`, { headers: { cookie: req.cookie() }, redirect: 'manual' });
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.get('location'), /\/app\/paket/);
  // sekolah berlisensi → ZIP berisi lisensi di paket awal dan di kode-aktivasi.txt
  const KODE = 'ERAPOR-contoh.lisensi';
  db.prepare("INSERT INTO settings (key, value) VALUES ('_lisensi', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KODE);
  res = await fetch(`${base}/app/paket/guru?guru=${guru}&bentuk=zip`, { headers: { cookie: req.cookie() } });
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /E-Rapor-SD-NEGERI-1-NUSANTARA-10200000-GURU-guru4a\.zip/);
  const berkas = path.join(dir, 'hasil-guru.zip');
  fs.writeFileSync(berkas, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-tq', berkas]);
  const nama = execFileSync('unzip', ['-Z1', berkas]).toString().trim().split('\n');
  const folder = nama[0].split('/')[0];
  assert.ok(nama.every((n) => n.startsWith(`${folder}/`)));
  assert.strictEqual(folder, 'E-Rapor-10200000-GURU', 'folder di dalam ZIP pendek (batas jalur Windows 260 karakter)');
  assert.ok(nama.includes(`${folder}/Jalankan-Rapor.bat`));
  assert.strictEqual(execFileSync('unzip', ['-p', berkas, `${folder}/data/kode-aktivasi.txt`]).toString(), KODE);
  const paket = JSON.parse(execFileSync('unzip', ['-p', berkas, `${folder}/data/paket-awal.rapor.json`]).toString());
  assert.strictEqual(paket.lisensi, KODE);
  assert.ok(paket.akun.some((a) => a.username === 'guru4a'));
  void token;
});

// sesi login dipakai ulang antar-uji (batas 20 login per 15 menit)
const sesiTersimpan = {};
async function sesi(u, p) { if (!sesiTersimpan[u]) sesiTersimpan[u] = await masuk(u, p); return sesiTersimpan[u]; }

test('tanggal & tempat rapor per kelas: guru kelas (online juga) mengisi sendiri, kelas lain tetap memakai tanggal sekolah', async () => {
  const pid = db.prepare('SELECT id FROM periods WHERE is_active = 1').get().id;
  const sekolahAwal = db.prepare('SELECT tempat_rapor, tanggal_rapor, tanggal_rapor_tts FROM periods WHERE id = ?').get(pid);
  db.prepare("UPDATE periods SET tempat_rapor = 'Gunungsitoli', tanggal_rapor = '2026-12-18' WHERE id = ?").run(pid);
  const khusus = () => db.prepare('SELECT tempat_rapor, tanggal_rapor, tanggal_rapor_tts FROM tanggal_kelas WHERE period_id = ? AND class_id = ?').get(pid, kelas);
  const guru = (await sesi('guru4a', 'guru123')).req;
  const kirim = async (isi) => {
    const r = await guru('GET', `/app/kelas/${kelas}/cetak`);
    return { halaman: r.text, hasil: await guru('POST', `/app/kelas/${kelas}/cetak/tanggal?period=${pid}`, { _csrf: csrf(r.text), ...isi }) };
  };
  // kelas lain (tanpa tanggal khusus)
  const lain = db.prepare("INSERT INTO classes (nama, tingkat, fase) VALUES ('IV Z', 4, 'B')").run().lastInsertRowid;
  const siswaLain = db.prepare("INSERT INTO students (nama, class_id, status) VALUES ('Siswa Kelas Lain', ?, 'aktif')").run(lain).lastInsertRowid;
  try {
    db.prepare("DELETE FROM settings WHERE key = '_instalasi_guru'").run();
    let x = await kirim({ tempat_rapor: 'Teluk Dalam', tanggal_rapor: '2026-12-19', tanggal_rapor_tts: '2026-10-05' });
    assert.match(x.halaman, /name="tanggal_rapor"/);
    assert.match(x.halaman, /Kolom kosong = memakai tanggal sekolah \(Gunungsitoli, 18 Desember 2026\)/);
    assert.deepStrictEqual({ ...khusus() }, { tempat_rapor: 'Teluk Dalam', tanggal_rapor: '2026-12-19', tanggal_rapor_tts: '2026-10-05' });
    // tanggal sekolah tidak berubah
    assert.strictEqual(db.prepare('SELECT tanggal_rapor FROM periods WHERE id = ?').get(pid).tanggal_rapor, '2026-12-18');
    const siswa = db.prepare('SELECT id FROM students WHERE class_id = ? LIMIT 1').get(kelas).id;
    assert.match((await guru('GET', `/app/rapor/${siswa}/akhir`)).text, /Teluk Dalam, 19 Desember 2026/);
    assert.match((await guru('GET', `/app/rapor/${siswa}/tts`)).text, /Teluk Dalam, 5 Oktober 2026/);
    assert.match((await guru('GET', `/app/kelas/${kelas}/leger?print=1`)).text, /Teluk Dalam, 19 Desember 2026/);
    assert.match((await guru('GET', `/app/kelas/${kelas}/cetak`)).text, /Pakai tanggal sekolah/);
    // kelas lain memakai tanggal sekolah
    const r = buildStudentRapor(pid, siswaLain);
    assert.strictEqual(r.period.tempat_rapor, 'Gunungsitoli');
    assert.strictEqual(r.period.tanggal_rapor, '2026-12-18');
    // tanggal ikut di paket data kelas (guru → admin)
    const pkg = require('../src/lib/paket').exportPaket({ kelas: [kelas], denganNilai: true });
    assert.ok(pkg.kelas[0].data.some((d) => d.tanggal && d.tanggal.tanggal_rapor === '2026-12-19'));
    // tanggal tidak sah tidak disimpan apa adanya
    await kirim({ tempat_rapor: 'Teluk Dalam', tanggal_rapor: 'besok' });
    assert.strictEqual(khusus().tanggal_rapor, null);
    // kembali ke tanggal sekolah
    x = await kirim({ reset: '1' });
    assert.strictEqual(khusus(), undefined);
    assert.match((await guru('GET', `/app/rapor/${siswa}/akhir`)).text, /Gunungsitoli, 18 Desember 2026/);
    // impor paket lama mengembalikan tanggal khusus kelas
    require('../src/lib/paket').importPaket(pkg, { sekolah: false });
    assert.strictEqual(khusus().tanggal_rapor, '2026-12-19');
  } finally {
    db.prepare('DELETE FROM tanggal_kelas').run();
    db.prepare('DELETE FROM students WHERE id = ?').run(siswaLain);
    db.prepare('DELETE FROM classes WHERE id = ?').run(lain);
    db.prepare('UPDATE periods SET tempat_rapor = ?, tanggal_rapor = ?, tanggal_rapor_tts = ? WHERE id = ?')
      .run(sekolahAwal.tempat_rapor, sekolahAwal.tanggal_rapor, sekolahAwal.tanggal_rapor_tts, pid);
  }
});

test('kalimat pribadi guru muncul di isian guru itu saja; bank kalimat sekolah tidak berubah', async () => {
  const { req: guru } = await sesi('guru4a', 'guru123');
  const { req: admin } = await sesi('admin', 'admin123');
  const sekolahSebelum = db.prepare('SELECT COUNT(*) n FROM bank_kalimat').get().n;
  let r = await guru('GET', '/app/kalimat-saya');
  assert.strictEqual(r.status, 200);
  await guru('POST', '/app/kalimat-saya', { _csrf: csrf(r.text), jenis: 'catatan', teks: 'Kalimat pribadi Pak Budi satu.\n\n  Kalimat pribadi Pak Budi dua.  \nKalimat pribadi Pak Budi satu.' });
  await guru('POST', '/app/kalimat-saya', { _csrf: csrf(r.text), jenis: 'deskripsi', teks: '{nama} sudah lancar membaca teks pendek.' });
  await guru('POST', '/app/kalimat-saya', { _csrf: csrf(r.text), jenis: 'bukan-jenis', teks: 'x' });
  const uid = db.prepare("SELECT id FROM users WHERE username = 'guru4a'").get().id;
  assert.deepStrictEqual(db.prepare("SELECT teks FROM bank_kalimat_guru WHERE user_id = ? AND jenis = 'catatan' ORDER BY id").all(uid).map((x) => x.teks),
    ['Kalimat pribadi Pak Budi satu.', 'Kalimat pribadi Pak Budi dua.']);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM bank_kalimat').get().n, sekolahSebelum);
  r = await guru('GET', `/app/kelas/${kelas}/catatan`);
  assert.match(r.text, /<option value="Kalimat pribadi Pak Budi dua\.">/);
  const mapel = db.prepare("SELECT id FROM subjects WHERE kode = 'MTK'").get().id;
  r = await guru('GET', `/app/kelas/${kelas}/nilai/${mapel}`);
  assert.match(r.text, /class="sisip-kalimat"/);
  assert.match(r.text, /\{nama\} sudah lancar membaca/);
  r = await admin('GET', `/app/kelas/${kelas}/catatan`);
  assert.doesNotMatch(r.text, /Kalimat pribadi Pak Budi/);
  db.prepare('DELETE FROM bank_kalimat_guru').run();
});

test('dasbor guru menampilkan yang belum selesai; pratinjau rapor per siswa', async () => {
  const { req: guru } = await sesi('guru4a', 'guru123');
  const siswa = db.prepare("INSERT INTO students (nama, class_id, status, agama) VALUES ('Zaki Belum Dinilai', ?, 'aktif', 'Islam')").run(kelas).lastInsertRowid;
  try {
    let r = await guru('GET', '/app');
    assert.match(r.text, /Yang belum selesai/);
    assert.match(r.text, /Matematika: belum ada nilai/);
    assert.match(r.text, new RegExp(`href="/app/kelas/${kelas}/pratinjau"`));
    r = await guru('GET', `/app/kelas/${kelas}/pratinjau`);
    assert.strictEqual(r.status, 200);
    assert.match(r.text, /Zaki Belum Dinilai/);
    assert.match(r.text, /Lihat rapor/);
    assert.match(r.text, /Absensi belum disimpan/);
    const { periksaKelas } = require('../src/lib/kekurangan');
    const k = periksaKelas(getActivePeriod().id, { id: kelas });
    const z = k.siswa.find((x) => x.student.id === siswa);
    assert.ok(z.masalah.some((m) => m.teks === 'Matematika: belum ada nilai' && m.berat === 'nilai'));
    // halaman Kirim Data ke Admin: langkah periksa + kirim ke server (aplikasi offline)
    r = await guru('GET', '/app/paket');
    assert.match(r.text, /Periksa rapor sebelum dikirim/);
    assert.match(r.text, /Kirim ke server/);
  } finally { db.prepare('DELETE FROM students WHERE id = ?').run(siswa); }
});

test('kirim data langsung dari aplikasi offline ke kotak masuk admin, lalu admin memeriksa dan menerapkan', async () => {
  db.prepare('DELETE FROM kiriman_guru').run();
  const api = (isi) => fetch(`${base}/api/kirim-data`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(isi) })
    .then(async (r) => ({ status: r.status, json: await r.json() }));
  const paket = require('../src/lib/paket').exportPaket({ kelas: [kelas], denganNilai: true });
  // sandi salah
  let x = await api({ username: 'guru4a', password: 'salah', paket });
  assert.strictEqual(x.status, 401);
  assert.strictEqual(x.json.ok, false);
  // kelas bukan milik guru ini ditolak
  const lain = db.prepare("INSERT INTO users (username, password_hash, nama, role) VALUES ('guru-lain', ?, 'Guru Lain', 'guru')")
    .run(require('../src/lib/password').hashPassword('rahasia1')).lastInsertRowid;
  x = await api({ username: 'guru-lain', password: 'rahasia1', paket });
  assert.strictEqual(x.status, 403);
  assert.match(x.json.pesan, /tidak tercatat atas nama Guru Lain/);
  db.prepare('DELETE FROM users WHERE id = ?').run(lain);
  // bukan paket
  x = await api({ username: 'guru4a', password: 'guru123', paket: { a: 1 } });
  assert.strictEqual(x.status, 400);

  // dari halaman aplikasi guru (offline): tombol "Kirim ke server" (di uji ini server mengirim ke dirinya sendiri)
  const { req: guru } = await sesi('guru4a', 'guru123');
  let r = await guru('GET', '/app/paket');
  r = await guru('POST', '/app/paket/kirim', { _csrf: csrf(r.text), alamat: base + '/login', username: 'guru4a', password: 'guru123', kelas: String(kelas) });
  assert.strictEqual(r.location, '/app/paket#kirim');
  r = await guru('GET', '/app/paket');
  assert.match(r.text, /sudah diterima server/);
  assert.strictEqual(db.prepare("SELECT value FROM settings WHERE key = '_alamat_server'").get().value, base);
  // sandi salah lewat halaman: pesan jelas, tidak tersimpan
  r = await guru('POST', '/app/paket/kirim', { _csrf: csrf(r.text), username: 'guru4a', password: 'keliru', kelas: String(kelas) });
  r = await guru('GET', '/app/paket');
  assert.match(r.text, /Username atau kata sandi salah/);
  // alamat yang tidak bisa dihubungi
  r = await guru('POST', '/app/paket/kirim', { _csrf: csrf(r.text), alamat: 'http://127.0.0.1:1', password: 'guru123', kelas: String(kelas) });
  r = await guru('GET', '/app/paket');
  assert.match(r.text, /Tidak bisa terhubung ke server/);
  // kirim ulang: kiriman lama yang belum diterapkan diganti
  await api({ username: 'guru4a', password: 'guru123', paket });
  const rows = db.prepare('SELECT * FROM kiriman_guru').all();
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].kelas, 'IV A');
  assert.strictEqual(JSON.parse(rows[0].isi).sekolah, null);

  // admin: kotak masuk → periksa → terapkan
  const { req: admin } = await sesi('admin', 'admin123');
  r = await admin('GET', '/app/paket');
  assert.match(r.text, /Kotak masuk dari guru/);
  assert.match(r.text, /1 belum diterapkan/);
  r = await admin('GET', `/app/paket/kiriman/${rows[0].id}`);
  assert.match(r.text, /Kiriman langsung dari aplikasi offline/);
  assert.match(r.text, new RegExp(`name="kiriman_id" value="${rows[0].id}"`));
  // guru tidak boleh membuka kotak masuk
  assert.strictEqual((await guru('GET', `/app/paket/kiriman/${rows[0].id}`)).status, 403);
  const isi = /<textarea name="isi" hidden>([\s\S]*?)<\/textarea>/.exec(r.text)[1].replace(/&#34;/g, '"').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
  r = await admin('POST', '/app/paket/impor', { _csrf: csrf(r.text), isi, kelas: 'IV A', kiriman_id: String(rows[0].id) });
  assert.match(r.text, /Impor selesai|Kelas IV A/);
  assert.strictEqual(db.prepare('SELECT status FROM kiriman_guru WHERE id = ?').get(rows[0].id).status, 'diterapkan');
  r = await admin('GET', '/app/paket');
  assert.doesNotMatch(r.text, /\d+ belum diterapkan/);
  db.prepare('DELETE FROM kiriman_guru').run();
  db.prepare("DELETE FROM settings WHERE key IN ('_alamat_server', '_terakhir_kirim')").run();
});

test('fase kelas bisa diubah guru kelas sendiri (tidak terkunci pada tingkat) dan oleh admin', async () => {
  const fase = () => db.prepare('SELECT fase, tingkat FROM classes WHERE id = ?').get(kelas);
  const guruId = db.prepare('SELECT guru_id FROM classes WHERE id = ?').get(kelas).guru_id;
  const awal = fase();
  const { req: guru } = await sesi('guru4a', 'guru123');
  const { req: admin } = await sesi('admin', 'admin123');
  try {
    let r = await guru('GET', `/app/kelas/${kelas}`);
    assert.match(r.text, /Simpan fase/);
    await guru('POST', `/app/kelas/${kelas}/fase`, { _csrf: csrf(r.text), fase: 'C' });
    assert.strictEqual(fase().fase, 'C');
    await guru('POST', `/app/kelas/${kelas}/fase`, { _csrf: csrf(r.text), fase: 'Z' });
    assert.strictEqual(fase().fase, 'C');
    const siswa = db.prepare('SELECT id FROM students WHERE class_id = ? LIMIT 1').get(kelas).id;
    assert.match((await guru('GET', `/app/rapor/${siswa}/akhir`)).text, /Fase<\/td><td class="sep">:<\/td><td>C</);
    // fase ikut di paket data guru → admin
    assert.strictEqual(require('../src/lib/paket').exportPaket({ kelas: [kelas], denganNilai: false }).kelas[0].fase, 'C');
    // admin: pilih manual, atau otomatis sesuai tingkat
    r = await admin('GET', `/app/kelas/${kelas}`);
    assert.match(r.text, /Otomatis sesuai tingkat/);
    await admin('POST', `/app/kelas/${kelas}/ubah`, { _csrf: csrf(r.text), nama: 'IV A', tingkat: '4', fase: 'A', guru_id: String(guruId) });
    assert.strictEqual(fase().fase, 'A');
    await admin('POST', `/app/kelas/${kelas}/ubah`, { _csrf: csrf(r.text), nama: 'IV A', tingkat: '4', fase: '', guru_id: String(guruId) });
    assert.strictEqual(fase().fase, 'B');
  } finally { db.prepare('UPDATE classes SET fase = ? WHERE id = ?').run(awal.fase, kelas); }
});

test('header & footer rapor: tidak tercetak bila kosong; bila diisi admin, tercetak dengan isi yang diketik', async () => {
  const { req: admin } = await sesi('admin', 'admin123');
  const siswa = db.prepare('SELECT id, nama FROM students WHERE class_id = ? LIMIT 1').get(kelas);
  let r = await admin('GET', `/app/rapor/${siswa.id}/akhir`);
  assert.doesNotMatch(r.text, /class="(kepala|kaki)-cetak"/);
  assert.doesNotMatch(r.text, /class="foot"/);
  r = await admin('GET', '/app/pengaturan');
  assert.match(r.text, /Header &amp; footer rapor/);
  await admin('POST', '/app/pengaturan', { _csrf: csrf(r.text), bobot_f: '1', bobot_s: '2', bobot_sts: '1', bobot_as: '2',
    cetak_header: 'Dokumen {sekolah} | TP {tahun}', cetak_footer: '{nama} · Kelas {kelas}' });
  try {
    for (const jenis of ['akhir', 'tts']) {
      r = await admin('GET', `/app/rapor/${siswa.id}/${jenis}`);
      assert.match(r.text, /class="kepala-cetak"><span>Dokumen SD NEGERI 1 NUSANTARA<\/span><span>TP \d{4}\/\d{4}<\/span>/);
      assert.ok(r.text.includes(`class="kaki-cetak"><span>${siswa.nama} · Kelas IV A</span>`));
    }
  } finally {
    db.prepare("DELETE FROM settings WHERE key IN ('cetak_header', 'cetak_footer')").run();
  }
});

test('header & footer per kelas: guru memilih ikut sekolah, tidak dicetak, atau isi sendiri', async () => {
  const { req: guru } = await sesi('guru4a', 'guru123');
  const siswa = db.prepare('SELECT id, nama FROM students WHERE class_id = ? LIMIT 1').get(kelas);
  db.prepare("INSERT INTO settings (key, value) VALUES ('cetak_header', 'Header Sekolah {tahun}') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  const simpan = async (isi) => { const r = await guru('GET', `/app/kelas/${kelas}/cetak`); return guru('POST', `/app/kelas/${kelas}/cetak/kepala-kaki`, { _csrf: csrf(r.text), ...isi }); };
  try {
    let r = await guru('GET', `/app/kelas/${kelas}/cetak`);
    assert.match(r.text, /Header &amp; footer rapor kelas IV A/);
    assert.match((await guru('GET', `/app/rapor/${siswa.id}/akhir`)).text, /Header Sekolah \d{4}/);
    await simpan({ mode: 'sendiri', cetak_header: '', cetak_footer: 'Kaki Guru {kelas}' });
    r = await guru('GET', `/app/rapor/${siswa.id}/akhir`);
    assert.doesNotMatch(r.text, /Header Sekolah/);
    assert.match(r.text, /class="kaki-cetak"><span>Kaki Guru IV A<\/span>/);
    // ikut ke paket data guru → admin
    const k = require('../src/lib/paket').exportPaket({ kelas: [kelas], denganNilai: false }).kelas[0];
    assert.strictEqual(k.cetak_footer, 'Kaki Guru {kelas}');
    await simpan({ mode: 'kosong' });
    r = await guru('GET', `/app/rapor/${siswa.id}/akhir`);
    assert.doesNotMatch(r.text, /class="(kepala|kaki)-cetak"/);
    await simpan({ mode: 'sekolah' });
    assert.match((await guru('GET', `/app/rapor/${siswa.id}/akhir`)).text, /Header Sekolah \d{4}/);
    assert.deepStrictEqual({ ...db.prepare('SELECT cetak_header, cetak_footer FROM classes WHERE id = ?').get(kelas) }, { cetak_header: null, cetak_footer: null });
  } finally {
    db.prepare('UPDATE classes SET cetak_header = NULL, cetak_footer = NULL WHERE id = ?').run(kelas);
    db.prepare("DELETE FROM settings WHERE key IN ('cetak_header', 'cetak_footer')").run();
  }
});

test('atur agar muat: ukuran teks & jarak cetak rapor disimpan per kelas dan dipakai saat mencetak', async () => {
  const { req: guru } = await sesi('guru4a', 'guru123');
  const siswa = db.prepare('SELECT id FROM students WHERE class_id = ? LIMIT 1').get(kelas).id;
  try {
    let r = await guru('GET', `/app/rapor/${siswa}/akhir`);
    assert.match(r.text, /Atur agar muat/);
    assert.match(r.text, /<body class="tata baris-normal ttd-normal" style="--skala:1;--skala-desk:1">/);
    const res = await fetch(`${base}/app/kelas/${kelas}/cetak/tata`, { method: 'POST', redirect: 'manual',
      headers: { cookie: guru.cookie(), accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: csrf(r.text), teks: '90', desk: '85', baris: 'rapat', ttd: 'sangat' }).toString() });
    assert.deepStrictEqual(await res.json(), { ok: true, tata: { teks: 90, desk: 85, baris: 'rapat', ttd: 'sangat' } });
    r = await guru('GET', `/app/kelas/${kelas}/cetak-semua/akhir`);
    assert.match(r.text, /<body class="tata baris-rapat ttd-sangat" style="--skala:0.9;--skala-desk:0.85">/);
    // nilai di luar pilihan diabaikan; piagam tidak memakai pengaturan ini
    await guru('POST', `/app/kelas/${kelas}/cetak/tata`, { _csrf: csrf(r.text), teks: '10', desk: 'x', baris: 'aneh', ttd: '' });
    assert.strictEqual(db.prepare('SELECT cetak_tata FROM classes WHERE id = ?').get(kelas).cetak_tata, null);
    assert.doesNotMatch((await guru('GET', `/app/rapor/${siswa}/piagam`)).text, /Atur agar muat/);
  } finally { db.prepare('UPDATE classes SET cetak_tata = NULL WHERE id = ?').run(kelas); }
});
