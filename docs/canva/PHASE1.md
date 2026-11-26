# CANVA BRIDGE — Laporan Phase 1 (baca)

**Status: JALAN — 5/5 perintah baca berfungsi lewat jalur asli (extension v1.5.x, tanpa injeksi manual).**

| Item | Nilai |
|---|---|
| Tanggal | 23 Nov 2026 |
| Extension | `1.5.1` (Phase 0: 1.4.1) |
| Tab target | `2019881639` — `canva.com/design/DAHbs4HzQu4/…/edit` |
| Design ID | `DAHbs4HzQu4` (extension `7LVG7uVwjlpq1cvXimDwnw`) |
| Halaman uji | 1 halaman, 1920×1080, 1 elemen teks |

---

## 1. Perintah yang sekarang ada

```bash
node ab.mjs canva state          # ringkasan desain
node ab.mjs canva list           # semua elemen halaman aktif
node ab.mjs canva texts          # elemen yang punya teks
node ab.mjs canva pages          # halaman aktif/total + thumbnail + dimensi
node ab.mjs canva sel            # seleksi (best-effort, lihat §4)
node ab.mjs canva el <id|index>  # detail satu elemen
node canva-cli.mjs run scripts-canva/02-inspect.js
node canva-cli.mjs eval "return __bridgeCanva.zoom()"
```

Semua menerima `--tab <id>` / `--match <domain>`. Tanpa itu, perintah `canva*` otomatis
memilih tab ber-URL `canva.com/design/…` (tab beranda Canva diabaikan).

---

## 2. Bukti keluaran (satu sesi, v1.5.0 aktif)

`canva state`
```json
{ "designId": "DAHbs4HzQu4", "extension": "7LVG7uVwjlpq1cvXimDwnw",
  "title": "Desain tanpa judul - Presentasi", "zoom": 0.3,
  "page": 1, "pages": 1, "elementCount": 1, "types": { "text": 1 },
  "selection": { "selected": false } }
```

`canva el 0` (sama dengan `canva el LBF8Spm9P4jXnNM6`)
```json
{ "id": "LBF8Spm9P4jXnNM6", "type": "text", "text": "Halo dari Canva Bridge",
  "x": 470, "y": 278, "w": 412, "h": 43,
  "model": { "left": 263, "top": 467, "width": 1393, "height": 146,
             "rotation": 0, "locked": false } }
```

`canva pages`
```json
{ "current": 1, "total": 1,
  "dimensions": { "width": 1920, "height": 1080 },
  "pages": [ { "index": 1, "current": true,
               "thumb": { "x": 553, "y": 515, "w": 114, "h": 64 } } ] }
```

`canva texts` → `{ count: 1, texts: [ …elemen di atas… ] }`

`canva sel` (tidak ada yang terpilih; `focus` sengaja dilaporkan)
```json
{ "selected": false,
  "focus": { "tag": "INPUT", "id": null, "role": "application", "ariaLabel": "" } }
```

`--tab <tab beranda Canva> canva state` → gagal dengan pesan jelas:
`"Canva editor not ready (no page container found). Wait for the design to load."`

Semua keluaran di atas diambil ulang lewat jalur asli pada **extension v1.5.1**
(`ping.version` = 1.5.1), bukan injeksi manual.

---

## 3. Cara bacanya (implementasi)

Helper `window.__bridgeCanva` (`CANVA_LIB`) di `extension/background.js`, semuanya **read-only**:

| Method | Backend |
|---|---|
| `pageRoot()` | `div[role="application"]` (a11y tree) → `parentElement` = kontainer halaman. Ini yang membuat teks judul dokumen di header tidak ikut terbaca. |
| `wrappers()` | `pageRoot().querySelectorAll('div[role="presentation"][id]')`, buang wrapper yang bersarang (grup). |
| `entityOf()` | panjat React fiber sampai `memoizedProps.element.entity` → `type`, `left/top/width/height` (px desain), `rotation`, `locked`. |
| `describe()` | gabungan entity + `getBoundingClientRect()` (CSS px, sudah ter-zoom) + `textContent` (bukan `innerText`, lihat §4). |
| `zoom()` / `pageCounter()` | bilah status kanan-bawah, pola `NN%` dan `N/M`, dipilih yang paling kanan-bawah. Tidak bergantung bahasa UI. |
| `thumbs()` | node `[aria-label]` yang diakhiri angka dan berada di rail bawah (label boleh ID/EN, angkanya sama). |

Konsekuensi penting: **dua sistem koordinat** dikembalikan sekaligus —
`x/y/w/h` (viewport CSS, tergantung zoom/scroll) dan `model` (px desain 1920×1080,
tidak berubah saat zoom). Untuk Phase 2 pakai `model`.

---

## 4. Temuan baru (di luar Phase 0)

1. **`innerText` kosong di tab background.** Di tab yang tidak aktif, `innerText` mengembalikan
   `""` padahal DOM berisi teks. `textContent` tetap benar → helper memakai `textContent`.
2. **Reload bisa memicu "Kesalahan: 405".** `reload` pada URL dengan `?ui=e30` menghasilkan
   halaman error Canva. `nav` ke `…/edit` (tanpa query) pulih normal. Masuk AGENTS.md §7/§9.
3. **Seleksi kanvas tidak punya sinyal DOM.** Setelah klik elemen, tidak ada `aria-selected`,
   `data-selected`, maupun kelas penanda; `document.activeElement` justru `INPUT` (judul).
   `canva sel` karena itu **best-effort**: fokus wrapper → `aria-selected` tunggal → kalau
   tidak ada, kembalikan `{selected:false, focus:{tag,id,role,ariaLabel}}` sebagai petunjuk.
   Verifikasi seleksi tetap lewat `shot`.
4. **Model dokumen lengkap ada di fiber**, tapi terobfuskasi (`wf`, `d6i`, `Pd`, `tc`) dan
   hanya terjangkau lewat pencarian 3.000–4.000 node fiber. Sengaja **tidak** dipakai:
   `page.entity` + entity elemen sudah cukup, dan biaya pencariannya mahal/rapuh.
5. **Tab beranda vs tab desain** hampir selalu dua-duanya terbuka → resolusi tab khusus
   `canva*` di extension (bukan di CLI) supaya `--tab` tetap opsional.

---

## 5. Artefak

| File | Isi |
|---|---|
| `extension/background.js` | `CANVA_LIB`, `canvaEval()`, case `canvaEval/State/List/Texts/Pages/Sel/El`, resolusi tab `canva*` |
| `extension/manifest.json` | v1.5.1, `https://www.canva.com/*` di `host_permissions` |
| `ab.mjs` | `case "canva"` → 6 subperintah |
| `canva-cli.mjs` | `state/list/texts/pages/sel/el/eval/run` (gaya `figma-cli`) |
| `scripts-canva/02-inspect.js` | ringkasan halaman: state + pages + elemen |
| `AGENTS.md` | §4 daftar perintah, §7 Canva, §9 gejala |
| `canva-p1-*.png` | jejak visual: seleksi teks, state setelah reload 405, klik elemen |

---

## 6. Kekurangan / belum diuji

- **Multi-halaman** belum diuji (dokumen uji hanya 1 halaman). Logika `pages` memakai
  `total` dari penghitung `N/M`, jadi seharusnya jalan; thumbnail >1 belum dilihat.
- **Grup/elemen bersarang**: `wrappers()` hanya mengembalikan elemen top-level, isi grup
  tidak dirinci.
- **Tipe non-teks** hanya terdeteksi benar kalau fiber memberi `entity.type`; kalau tidak,
  fallback heuristik (`img` → image, `svg` → shape, sisanya `unknown`).
- **Zoom** dibaca dari teks bilah status; kalau Canva mengganti kontrol zoom jadi ikon saja,
  `zoom` akan `null` (bukan salah, hanya kosong).
- **Seleksi** seperti §4.3 — jangan dijadikan dasar operasi tulis.

---

## 7. Berikutnya (Phase 2 — tulis)

Rencana tetap **2A (UI automation) lebih dulu**, karena Phase 0 sudah membuktikan
klik → ketik → `Ctrl+Z` → `Ctrl+Shift+Z` → reload semuanya bekerja.

Urutan aman per operasi:

1. **Duplikat desain dulu** (R10 versi Canva: autosave langsung permanen).
2. `canva texts` → simpan baseline (bukti sebelum).
3. `click` elemen (pakai `model` → layar lewat zoom) atau `click-text` untuk teks unik.
4. Aksi: `type` / `key Control+a` / `key Tab`.
5. `canva texts` / `canva el <id>` → verifikasi (R6: bukan screenshot).
6. `shot` untuk mata + `Ctrl+Z` bila hasil salah.

Kandidat perintah Phase 2: `canva text <id|sel> "…"`, `canva move <id> <x> <y>`,
`canva dup`, `canva del`. `style` (font/size/warna) butuh probe toolbar dulu.
