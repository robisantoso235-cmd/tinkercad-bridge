# AGENTS.md — Aturan pakai Browser Bridge

Dokumen ini adalah **aturan operasional** untuk agent AI yang mengendalikan Chrome lewat
`browser-bridge`. Ditulis dari pengalaman nyata sesi 18 Nov 2026. Berlaku untuk proyek apa pun,
bukan hanya Tinkercad.

---

## 1. Arsitektur

```
[Agent AI] --HTTP 127.0.0.1:8787--> bridge-server.mjs
                                        ^
                                        | long-poll (25 s)
                                        |
                              extension/background.js
                                        |
                                        | chrome.debugger (CDP)
                                        v
                                  tab Chrome asli
```

Tiga komponen:

| File | Peran | Hidup di |
|---|---|---|
| `bridge-server.mjs` | antrean perintah + hasil, HTTP | Node, background |
| `extension/` | eksekutor CDP di dalam Chrome | Chrome (Load unpacked) |
| `ab.mjs` | CLI untuk agent | dipanggil per perintah |

**Konsekuensi:** setiap perintah adalah satu proses Node baru yang HTTP POST ke bridge.
Tidak ada state di CLI. State ada di Chrome (tab, scroll, fokus).

---

## 2. Aturan wajib

### R1 — Cek koneksi dengan `ping`, bukan `health`

`health` melaporkan `connected:false` ketika long-poll sedang menunggu (25 detik).
Itu **normal**, bukan tanda mati. Yang menentukan adalah `ping` berhasil.

```bash
node ab.mjs ping      # { pong: true, version: "1.2.0" }  <- satu-satunya bukti hidup
```

### R2 — Skala screenshot ≠ skala klik

Screenshot Chrome mengikuti `devicePixelRatio`. Pada layar 150%, PNG 1920×863 tapi
halaman hanya 1280×575. **Klik selalu memakai koordinat CSS.**

Selalu cek dulu:

```bash
node ab.mjs eval "devicePixelRatio + ' ' + innerWidth + 'x' + innerHeight"
node -e "const b=require('fs').readFileSync('shot.png');console.log(b.readUInt32BE(16),b.readUInt32BE(20))"
```

Kalau `PNG_width / CSS_width ≠ 1`, bagi semua koordinat gambar dengan rasio itu.
Cara paling aman: paksa 1:1 sebelum mulai.

```bash
node ab.mjs maximize
node ab.mjs dpr 1        # screenshot jadi sama persis dengan koordinat klik
```

### R3 — Koordinat relatif viewport, bukan layar

`(0,0)` adalah pojok kiri-atas area halaman, bukan pojok monitor. Sidebar Chrome,
bookmark bar, dan window frame tidak dihitung.

### R4 — Satu tab hanya boleh punya satu debugger

Kalau DevTools (`F12`) terbuka di tab yang sama, `chrome.debugger.attach` gagal.
Tutup DevTools dulu. Sebaliknya, setelah extension menempel, F12 di tab itu akan
"mengambil alih" dan memutus bridge.

### R5 — Infobar menggeser viewport

Saat pertama menempel, Chrome menampilkan banner *"… started debugging this browser"*.
Banner itu **memakan tinggi halaman beberapa piksel**. Selalu ambil screenshot
**setelah** attach, jangan pakai screenshot lama.

### R6 — UI bukan sumber kebenaran

Ini kesalahan paling mahal di sesi pertama:

> Dialog menampilkan `33 Ω`, tapi model aplikasi masih menyimpan `1 Ω`.

Framework (React) bisa me-render nilai yang belum ter-commit. Kalau aplikasi punya
state internal yang bisa dibaca, **verifikasi ke state itu**, bukan ke tampilan.

```bash
node ab.mjs eval "JSON.stringify(app.getState())"
```

Kalau tidak ada state yang bisa dibaca: lakukan aksi, lalu **pindah fokus**
(`Tab`, klik di tempat lain), lalu screenshot ulang untuk memastikan nilai bertahan.

### R7 — Input React: jangan andalkan `value =`

Menulis `el.value = "x"` tidak memicu `onChange`. Dua cara yang bekerja:

1. **Keyboard asli** (paling andal): `click` → `key Control+a` → `type "x"` → `key Tab`
2. **Native setter + event**:
   ```js
   const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
   set.call(el, 'x');
   el.dispatchEvent(new Event('input', { bubbles: true }));
   el.dispatchEvent(new Event('change', { bubbles: true }));
   ```

Dan selalu **verifikasi setelahnya** (R6). Re-render bisa mengembalikan nilai lama.

### R8 — Pilih DOM sebelum piksel

Urutan preferensi:

1. `eval` / `fill-sel` / `click-sel` — kalau target punya selector stabil
2. `click x y` — kalau target hanya ada di canvas/WebGL
3. `drag` — untuk memindahkan objek di canvas

Piksel itu rapuh: berubah saat zoom, scroll, resize, atau banner muncul.

### R9 — Screenshot setelah setiap aksi destruktif

Drag, klik, hapus, submit. Satu screenshot per aksi bukan pemborosan — itu satu-satunya
cara tahu perintah benar-benar terjadi. Perintah `ok:true` hanya berarti CDP menerima
event, **bukan** berarti aplikasi bereaksi.

### R10 — Selalu sisakan jalan pulang

Sebelum operasi berisiko: `eval` untuk mencatat state, atau pastikan `Ctrl+Z` berfungsi.
Jangan pernah menghapus/ menimpa tanpa cadangan.

### R11 — Jangan mematikan service worker dengan kode yang salah

MV3 mematikan service worker saat idle. Jaga hidup dengan long-poll + `chrome.alarms`.
Tapi jangan pernah menulis:

```js
chrome.alarms.create("x", {...}).catch(() => {})   // FATAL
```

`chrome.alarms.create()` bisa mengembalikan `undefined`, dan `.catch` pada `undefined`
akan melempar TypeError yang **mematikan service worker saat load**. Bungkus try/catch.

### R12 — Reload extension itu manual

Agent tidak bisa me-reload extension yang sedang berjalan. Setiap kali
`extension/` diubah, minta user klik **↻ Reload** di `chrome://extensions`.
Cek `ping.version` untuk memastikan versi baru benar-benar aktif.

### R13 — Bridge hanya di 127.0.0.1

Jangan pernah bind ke `0.0.0.0`. Jangan buka port ke jaringan. Jangan menambahkan
endpoint yang bisa dieksekusi tanpa konfirmasi user.

### R14 — Jangan simpan kredensial

Extension ini **tidak** perlu password, cookie, atau token apa pun. Kalau sebuah tugas
terasa butuh kredensial, itu tanda pendekatannya salah.

### R15 — Timebox

Automasi UI selalu lebih lambat dari perkiraan. Tetapkan batas (mis. 45 menit), siapkan
fallback manual, dan berhenti kalau batas tercapai. Jangan mengejar automasi saat deadline
lebih penting daripada automasi itu sendiri.

---

## 3. Alur kerja standar

```
1. node ab.mjs ping                     -> pastikan hidup
2. node ab.mjs tabs                     -> pastikan tab target ada
3. node ab.mjs info                     -> catat viewport
4. node ab.mjs dpr 1                    -> samakan skala (opsional, sangat disarankan)
5. node ab.mjs shot s0.png              -> baseline visual
6. aksi (satu perintah, satu kali)
7. node ab.mjs shot s1.png              -> verifikasi
8. ulangi 6-7
```

Untuk tugas yang bisa dibaca dari DOM, sisipkan `eval` sebagai verifikasi:
`shot` untuk mata, `eval` untuk kebenaran data.

---

## 4. Referensi perintah

```bash
node ab.mjs health                 # status bridge
node ab.mjs ping                   # bukti extension hidup
node ab.mjs doctor                 # cek Node + bridge + extension
node ab.mjs tabs [--all]           # daftar tab (default: Tinkercad + Logicly)
node ab.mjs match github.com       # daftar tab berisi string tertentu
node ab.mjs newtab https://...     # buka tab baru, tunggu load
node ab.mjs info                   # judul, URL, ukuran viewport
node ab.mjs maximize               # maksimalkan window
node ab.mjs dpr 1                  # paksa skala 1:1 (dpr 0 = reset)
node ab.mjs shot out.png           # screenshot
node ab.mjs click X Y              # klik kiri
node ab.mjs dblclick X Y
node ab.mjs drag X1 Y1 X2 Y2 [n]   # drag & drop
node ab.mjs wheel X Y DY           # scroll / zoom di posisi
node ab.mjs key Control+s          # tombol / kombinasi
node ab.mjs type "teks"            # ketik (insertText)
node ab.mjs eval "ekspresi JS"     # jalankan JS di halaman
node ab.mjs click-sel "#tombol"    # klik elemen via selector
node ab.mjs click-text "D Latch"   # klik elemen berdasarkan teks
node ab.mjs fill-sel "#input" teks # isi input via selector
node ab.mjs text "#hasil"          # ambil teks elemen
node ab.mjs wait 1000              # tunggu milidetik
node ab.mjs wait "#siap" 15000     # tunggu selector muncul
node ab.mjs open-file "#file" path # isi input file dengan path lokal
node ab.mjs nav https://...        # navigasi
node ab.mjs reload                 # muat ulang halaman
node ab.mjs logicly state          # state editor + sinyal + koneksi Logicly
node ab.mjs logicly palette        # daftar komponen Logicly
node ab.mjs logicly wires          # daftar kabel
node ab.mjs logicly add "AND Gate" 320 150
node ab.mjs logicly connect 0 0 1 0  # output objek 0 -> input objek 1
node ab.mjs logicly disconnect 0   # hapus kabel indeks 0
node ab.mjs logicly set <uid|index> <0|1>
node ab.mjs logicly move <uid|index> <x> <y>
node ab.mjs logicly rotate <uid|index> [cw|ccw]
node ab.mjs logicly remove <uid|index>
node ab.mjs logicly clear
node ab.mjs logicly save C:\path\lengkap.logiclyx
node ab.mjs logicly load C:\path\lengkap.logiclyx
node ab.mjs logicly open C:\path\lengkap.logiclyx

# Canva — baca
node ab.mjs canva state            # url/designId, zoom, halaman, jumlah elemen, seleksi
node ab.mjs canva list             # elemen halaman aktif: {id,type,text,x,y,w,h,model}
node ab.mjs canva texts            # hanya elemen yang punya teks
node ab.mjs canva pages            # halaman aktif/total + thumbnail + dimensi halaman
node ab.mjs canva sel              # apa yang sedang terpilih (best-effort)
node ab.mjs canva el <id|index>    # detail satu elemen
# Canva — tulis (Phase 2A, UI automation)
node ab.mjs canva text <id|sel> "teks baru"
node ab.mjs canva move <id|sel> <x> <y>     # koordinat model px (1920x1080)
node ab.mjs canva dup <id|sel>
node ab.mjs canva del <id|sel>
node ab.mjs canva undo [n]
node canva-cli.mjs run scripts-canva/02-inspect.js
node canva-cli.mjs eval "return __bridgeCanva.zoom()"
```

Semua perintah tab mendukung `--match <domain>` dan `--tab <id>`:
`node ab.mjs --match logic.ly logicly state`

Untuk Logicly, **model dulu, piksel belakangan**: `logicly add/connect/set` mengubah
objek dan kabel lewat API internal editor. Jangan drag mouse kecuali perintah model
gagal. Setelah `connect`, verifikasi lewat `logicly state` atau `logicly wires` —
indeks kabel bisa berubah setelah `load`.

---

## 5. Memakai bridge ini di proyek lain

Checklist 5 menit:

1. **Domain.** Tambahkan host di `extension/manifest.json`:
   ```json
   "host_permissions": ["https://www.tinkercad.com/*", "https://logic.ly/*", "https://app-kamu.com/*", "http://127.0.0.1/*"]
   ```
2. **Domain default (opsional).** Tambahkan domain ke
   `const DEFAULT_MATCHES = ["tinkercad.com", "logic.ly", "canva.com"];` di `extension/background.js`
   supaya `tabs` otomatis mencari domain baru. Atau biarkan, dan pakai `--match` / `--tab`.
3. **Reload extension** di `chrome://extensions` (R12), lalu `node ab.mjs ping`
   dan pastikan `version` berubah.
4. **Jalankan bridge** kalau belum: `node bridge-server.mjs` (background).
5. **Kalibrasi**: `info` → `maximize` → `dpr 1` → `shot` (R2).

Tidak ada bagian lain yang terikat Tinkercad. Semua perintah bersifat generik.

---

## 6. Logicly (web demo)

Yang didukung adalah **Logicly Online Demo** di `https://logic.ly/demo/`. Aplikasi
desktop Logicly berjalan di luar Chrome, jadi tidak bisa ditempel `chrome.debugger`.

Alur yang sudah teruji:

```bash
node ab.mjs newtab https://logic.ly/demo/
node ab.mjs click-text "D Latch"          # masuk editor dari halaman samples
node ab.mjs logicly state                 # baca model + nilai sinyal
node ab.mjs logicly palette               # daftar komponen sidebar
node ab.mjs logicly add "AND Gate" 320 150
node ab.mjs logicly set 0 1               # switch/input indeks 0 -> true
node ab.mjs logicly load C:\path\lengkap.logiclyx
```

Hal penting:

- **Jangan memakai drag dari sidebar.** `.logiclyx` bisa dibuat sebagai XML lalu dimuat
  dengan `logicly open` / `open-file`. Ini jauh lebih stabil daripada drag-and-drop.
- **State ada di React fiber**, bukan di DOM. `logicly state`, `logicly add`, dan
  `logicly set` membaca/menulis model editor lewat `window.__bridgeLogicly` yang
  disuntikkan extension.
- **Sinyal Logicly adalah objek `{name:"true"|"false"}` dengan singleton kanonik.** `logicly set`
  sudah memakai `Signal.TRUE` / `Signal.FALSE` yang benar. Jangan membuat instance baru
  (`new Signal("true")`) atau memanggil `setOutputAt(0, true)` dengan boolean mentah: gerbang
  strict membandingkan sinyal berdasarkan identitas, sehingga instance asing dianggap `false`.
- **Pompa antrean simulator.** Di tab background, `requestAnimationFrame` bisa throttle.
  `logicly state` dan `logicly set` memanggil `propagateNext()` sampai antrean kosong,
  jadi output langsung terbaca.
- **Dialog simpan.** Saat membuka dokumen baru, Logicly menanyakan *"Do you want to save
  the changes?"*. `logicly open` memilih **Don't Save**. Untuk `open-file` biasa,
  tambahkan `node ab.mjs click-text "Don't Save"`.

Format `.logiclyx` dan daftar tipe komponen: `docs/logicly.md`.

---

## 7. Canva (editor desain)

**Fase saat ini: baca + tulis terbatas (Phase 2A, UI automation).**
Tulis = klik/drag/ketik asli di UI, bukan API internal. Semua perintah tulis
mengembalikan `verified: true|false` hasil baca balik model.

Konsep & hasil discovery: `docs/canva/KONSEP.md`, `docs/canva/PHASE0.md`,
`docs/canva/PHASE1.md`.

Hal penting:

- **Pilih tab desain, bukan beranda.** Helper otomatis memilih tab ber-URL
  `canva.com/design/…`; kalau ada dua tab desain, pakai `--tab <id>`.
- **Desain Canva = DOM biasa.** Elemen ada di `div[role="presentation"][id]`, ID-nya
  stabil lintas edit dan reload. Tidak ada shadow DOM / iframe desain / `<canvas>`.
- **Model lebih benar dari piksel.** React fiber di atas wrapper menyimpan entity
  (`type`, `left/top/width/height` dalam **px desain** 1920×1080, `rotation`, `locked`).
  `model` dan `x/y/w/h` (viewport CSS, sudah ter-zoom) sengaja dikembalikan keduanya.
  `canva move` memakai koordinat **model**, bukan CSS.
- **`innerText` bisa kosong di tab background** → helper memakai `textContent`.
- **Autosave ke cloud.** Begitu ada operasi tulis: duplikat desain dulu (R10 versi Canva).
- **Reload/nav bisa kena 405.** `reload` pada URL dengan `?ui=e30` pernah menghasilkan
  halaman "Kesalahan: 405". `nav` ke URL `…/edit` (tanpa query) berhasil. Kalau 405:
  `nav` ulang, jangan panik menghapus tab.
- **`canva sel` best-effort.** Canva tidak menandai elemen terpilih dengan
  `aria-selected`; helper hanya bisa menebak dari fokus. Verifikasi seleksi lewat `shot`.
- **Zoom dan nomor halaman** dibaca dari bilah status kanan-bawah (pola `NN%` dan `N/M`),
  bukan dari label berbahasa tertentu — locale user bisa ID/EN.

Aturan tulis (temuan Phase 2A, jangan dilanggar):

| Aturan | Kenapa |
|---|---|
| **`Escape` dulu sebelum klik/Delete** | Kalau `.ql-editor` masih aktif, `Delete` menghapus **isi teks**, bukan elemen. Terbukti: elemen jadi `text:null, width:1` |
| **`canva text` butuh double-click** | Single click hanya memilih; double-click masuk mode edit (`.ql-editor`) |
| **`Ctrl+A` lalu ketik** | Mengganti seluruh isi teks, bukan menambah |
| **`Escape` setelah ketik** | Commit; tanpa ini aksi berikutnya bisa masuk ke editor teks |
| **Drag ≤ 8 langkah** | 24 langkah + CDP roundtrip pernah melewati timeout 60 s bridge |
| **Undo bisa perlu 2×** | `Ctrl+Z` pertama sering dimakan perpindahan fokus; `canva undo` mengirim 2× |
| **Verifikasi ke model** | `verified:false` = jangan lanjut; cek `canva el` / `shot` |

Alur aman (baca → tulis → verifikasi):

```bash
node ab.mjs ping                                  # versi extension baru?
node ab.mjs --tab <id> info                       # pastikan tab desain
node ab.mjs canva state                           # bukti desain terbaca
node ab.mjs canva texts                           # baseline sebelum menulis
node ab.mjs canva text <id> "teks baru"           # -> {before, after, verified}
node ab.mjs canva move <id> 400 500               # koordinat model px
node ab.mjs canva dup <id>                        # -> {created:[idBaru]}
node ab.mjs canva del <id>                        # -> {removed, verified}
node ab.mjs canva undo 2                          # -> {changed, before, after}
node ab.mjs canva texts                           # verifikasi akhir (R6)
```

---

## 8. Anti-pattern

| Jangan | Kenapa |
|---|---|
| Klik pakai koordinat gambar tanpa cek DPR | Meleset 50% di layar 150% |
| Percaya `ok:true` sebagai bukti aksi berhasil | CDP hanya menerima event, bukan hasil |
| Memakai screenshot lama setelah attach | Infobar menggeser tata letak |
| Mengubah `el.value` saja | React tidak melihat perubahan |
| Chaining `.catch()` pada `chrome.alarms.create` | Mematikan service worker |
| Mencoba login SSO di browser automation | Google memblokir; pakai browser asli user |
| Mengejar automasi saat ada jalan manual yang lebih cepat | Deadline tidak menunggu |

---

## 9. Kalau macet

| Gejala | Cek |
|---|---|
| `timeout: no result from extension` | Service worker mati / extension di-reload / DevTools terbuka |
| `unknown command: X` | Versi extension lama (R12) — cek `ping.version` |
| Badge `x` merah | `bridge-server.mjs` tidak jalan, atau port bukan 8787 |
| Badge `ok` tapi klik tidak berpengaruh | Tab tidak fokus, banner menutupi, atau koordinat salah skala |
| `Another debugger is already attached` | Tutup F12 di tab itu |
| `Logicly editor not found` | Masih di halaman samples — `click-text "D Latch"` dulu |
| `logicly state` kosong / `count: 0` | Dokumen belum terbuka, atau file `.logiclyx` gagal dimuat |
| Output gerbang tidak berubah setelah `logicly set` | Cek `ping.version` ≥ 1.6.0 (helper memakai sinyal kanonik `Signal.TRUE/FALSE`); lalu pastikan target adalah saklar/konstanta, bukan gerbang |
| `canva state` → "editor not ready" | Desain belum selesai load, atau tab yang dipilih tab beranda (pakai `--tab`) |
| `canva state` → "Kesalahan: 405" di layar | `nav` ulang ke `…/edit` tanpa query `?ui=…` |
| `canva` menemukan 0 elemen padahal ada isi | Halaman aktif kosong, atau elemen masih dirender; tunggu lalu `shot` |
