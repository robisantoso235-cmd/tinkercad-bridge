# CANVA BRIDGE — Laporan Phase 0 (Discovery)

**Status: LULUS — 3/3 kriteria terpenuhi.** Tahap konsep selesai; siap masuk Phase 1 (implementasi perintah `canva.*`).

| Item | Nilai |
|---|---|
| Tanggal | 23 Nov 2026 |
| Tab target | `2019881639` — `https://www.canva.com/design/DAHbs4HzQu4/7LVG7uVwjlpq1cvXimDwnw/edit` |
| Design ID | `DAHbs4HzQu4` (extension token `7LVG7uVwjlpq1cvXimDwnw`) |
| User / brand | `UAE0XBswKLE` / `BAE0XML1c7M` |
| Jalur | CDP via Browser Bridge v1.4.1 — **tanpa MCP, tanpa kuota** |

---

## 1. Kriteria lulus & bukti

| # | Kriteria | Bukti |
|---|---|---|
| a | Baca daftar elemen halaman + ID-nya | `div[role=presentation][id]` → `LBF8Spm9P4jXnNM6` (412×43, teks cocok) |
| b | Baca isi sebuah teks | DOM berisi `Halo dari Canva Bridge` di dalam area halaman |
| c | Satu edit kecil tersimpan **dan** bisa dibatalkan | Ketik → ripple POST 200; `Ctrl+Z` balik ke "Tambahkan judul"; `Ctrl+Shift+Z` balik lagi; **reload penuh → elemen masih ada, ID sama** |

---

## 2. Temuan inti

### 2.1 Akses & pemilihan tab
- `chrome.debugger.attach` ke `canva.com` **jalan tanpa menambah `host_permissions`** → tidak perlu reload extension hanya untuk probe.
- `pickTab()` memilih **tab aktif dulu**, lalu kecocokan pertama. Karena ada 2 tab Canva (beranda + design), semua perintah **wajib `--tab <id>`** (atau tutup tab beranda).
- DPR default layar user = 1.5 → **PNG 1920×947 untuk viewport CSS 1280×631**. Wajib `dpr 1 --tab <id>` sebelum koordinat apa pun (R2).

### 2.2 Jalur API internal (kandidat #2 — TERKONFIRMASI)
Semua panggilan same-origin `https://www.canva.com/_ajax/<service>/<action>`, otomatis bawa session cookie,
di-prefix anti-XSSI `)]}while(1);</x>//` dan field-nya **diobfuskasi huruf tunggal** (`A`, `B`, `C`, …).

| Method | Endpoint | Peran | Status |
|---|---|---|---|
| GET | `/_ajax/design/<id>?extension=<ext>` | metadata dokumen (162 byte: id, brand, user, ts) | 200 |
| GET | `/_online` | pemula pipe, bukti fetch + cookie jalan | 200 |
| POST | `/_ajax/ripple/<id>/source/state` | **penanda simpan/sinkronisasi dokumen** | 200 |
| POST | `/_ajax/ripple/<id>/pagehashes` | hash per halaman | 405 (GET ditolak → POST-only) |
| POST | `/_ajax/session/validate` | bentuk payload: `{"A":userId,"B":brandId}` | 200 |
| POST | `/_ajax/designfrontend/create` | pembuatan design | terpanggil saat load |
| GET | `/_ajax/designspec/spec/...` | skema/token spesifikasi | terpanggil saat load |

Payload ripple yang terekam saat edit:
```json
{"A":"DAHbs4HzQu4","B":"CQ_wcQAqnEud8s2pA","C":"1795403773654-0","D":"7LVG7uVwjlpq1cvXimDwnw"}
```
`A`=designId, `B`=id bertipe sama dengan id elemen DOM (16–17 char), `C`=logical clock `timestamp-rev`, `D`=extension.

> **Catatan penting:** payload ini *penanda status*, **bukan** isi konten. Isi dokumen kemungkinan
> mengalir lewat kanal lain (Ripple CRDT — WS/ops lain). Itu PR Phase 2, bukan Phase 1.

### 2.3 Skema DOM elemen (kandidat #3 — dipakai untuk baca)
```html
<div id="LBF8Spm9P4jXnNM6" role="presentation" class="DF_utQ _682gpw _0xkaeQ"
     style="touch-action: pan-x pan-y pinch-zoom; width:1393.48px; height:146.46px">
  <div …><p class="_28USrA …"><span class="a_GcMg">Halo dari Canva Bridge</span></p></div>
</div>
```
- **ID ada di wrapper `role="presentation"`, bukan `data-id`** (probe `[data-id]`/`[data-testid]` → kosong).
- **ID stabil**: tidak berubah saat isi diedit, **dan bertahan lewat reload**.
- **React fiber ada**: `__reactFiber$2pl02rf5l2j` + `__reactProps$…` → kandidat #1 (panjat ke store editor) **bisa dibuka lagi**.
- Tanpa shadow DOM, tanpa iframe design; isi halaman dirender DOM biasa.

### 2.4 Perilaku editor yang wajib diketahui
- **Autosave server-side terbukti** (reload → konten hidup).
- **Auto-rename dokumen**: mengetik teks pertama mengubah judul jadi "Halo dari Canva Bridge - Presentasi";
  setelah `Ctrl+Z` judul balik ke "Desain tanpa judul". (Judul ≠ konten — jangan pakai `document.title` sebagai bukti konten.)
- **Undo butuh fokus kanvas**: `Ctrl+Z` pertama tidak berefek; setelah `click` di area kosong halaman, langsung bekerja.
- Jangan pakai `.find()` teks **tanpa batas area halaman** — teks yang sama muncul juga di header judul dokumen.

---

## 3. Bug yang diperbaiki (ikut-ikut ketemu)

1. **`ab.mjs shot` mengabaikan `--match`/`--tab`** — `case "shot"` POST duluan di dalam `case`, sehingga blok
   L347+ yang menyisipkan `params.match/tabId` tak pernah jalan → screenshot selalu kena tab default (Logicly).
   Diperbaiki: `shot` cukup set `savePath`, biar `savePath` (L352) yang menulis file setelah POST.
2. **`evalfile.mjs` tak bisa bidik tab** — tambah flag `--tab <id>` / `--match <domain>` supaya skrip
   `scripts-canva/*` bisa dijalankan tepat di tab Canva.

---

## 4. Artefak

| File | Isi |
|---|---|
| `scripts-canva/01-netlog.js` | hook `fetch`/`XHR`/`WebSocket` → `window.__canvaNetLog` (harus di-inject ulang tiap reload) |
| `netlog-phase0.json` | 45 request terekam (tanpa analytics); 1 jalur dokumen: ripple `source/state` |
| `canva-s0.png` … `canva-s5.png` | jejak visual: beranda → editor kosong → panel Teks → elemen → edit → post-reload |

---

## 5. Pekerjaan berikutnya (Phase 1 & 2)

**Phase 1 (baca — aman):** helper `CANVA_LIB` + `case "canvaState|canvaList|canvaTexts|canvaPages"` + namespace `canva` di `ab.mjs`.
Backend: DOM `div[role=presentation][id]` + filter area halaman. Butuh **reload manual extension** (R12).

**Phase 2 (tulis):** dua opsi —
- **2A (direkomendasikan dulu):** tulis lewat UI automation (`click-text`/`type`/`drag`) → sudah terbukti andal di Phase 0.
- **2B:** rekonstruksi payload ripple/CRDT → lebih cepat & bersih, tapi butuh dekode protokol (risiko lebih tinggi).

**Kekurangan hook saat ini:** response XHR belum terekam (`res: null`) — tambahkan `responseText` di handler `loadend` kalau perlu membaca balikan server.
