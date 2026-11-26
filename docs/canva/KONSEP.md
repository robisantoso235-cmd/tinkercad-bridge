# KONSEP — Canva Bridge

> Lanjutan dari **Browser Bridge** (`bridge-server.mjs` + `extension/` + `ab.mjs`).
> Tujuan: agent bisa **membaca dan mengedit desain Canva yang terbuka di tab Chrome user**,
> dengan ergonomi yang meniru **TIX ID Bridge** untuk Figma (`figma-cli eval` / `run scripts/…`).
> **Tanpa MCP, tanpa kuota eksternal** — semua lalu lintas hanya `127.0.0.1:8787` + tab Canva itu sendiri.

---

## 1. Kenapa jalur ini

| Jalur | Bisa sentuh tab yang terbuka? | Butuh akun/kuota? | Verdict |
|---|---|---|---|
| **CDP via Browser Bridge** (jalur ini) | **Ya, langsung** — tab Canva user yang sudah login | Tidak ada | ✅ dipakai |
| Canva Apps SDK (plugin resmi di dalam Canva) | Ya, tapi iframe sandbox, API terbatas (`canva.useSelection` dll), butuh `@canva/cli` + app dev | Akun developer Canva | ❌ opsional nanti |
| Canva Connect API (REST + OAuth) | Tidak — bekerja via API, bukan tab | Token OAuth + rate limit | ❌ bukan yang diminta |
| MCP server Canva | Tidak | **Ada kuota** (alasan utama dihindari) | ❌ dilarang |

Kuncinya: **Browser Bridge sudah generik**. `AGENTS.md` §5 memang menyediakan checklist
"pakai bridge ini di proyek lain". Canva tinggal jadi domain ke-3.

---

## 2. Arsitektur (meniru TIX ID Bridge)

```
agent / ab.mjs / canva-cli.mjs
        │  HTTP 127.0.0.1:8787  (localhost saja, tanpa kuota)
        ▼
  bridge-server.mjs  ◀── long-poll 25 s ── extension/background.js
                                                      │  chrome.debugger (CDP)
                                                      ▼
                                        tab Chrome: canva.com/design/<id>/edit
                                                      │  Runtime.evaluate
                                                      ▼
                                          window.__bridgeCanva  (helper di-inject)
```

Perbedaan dengan TIX ID Bridge: di Figma, plugin menjalankan **Figma Plugin API** yang sah.
Di Canva **tidak ada API plugin yang bisa dieval bebas**, jadi "otak"-nya dipindah ke helper
`__bridgeCanva` yang dibangun dari hasil **Phase 0** (lihat §5).

### Prinsip desain paling penting
**Interface stabil, backend boleh ditukar.** Semua perintah hanya memanggil
`__bridgeCanva.<method>()`. Apakah method itu membaca React fiber, memanggil endpoint internal,
atau meniru klik — itu urusan internal. CLI dan `case "canva*"` tidak berubah kalau strategi berubah.

---

## 3. Titik sentuh kode (persis)

| File | Perubahan | Pola yang ditiru |
|---|---|---|
| `extension/manifest.json` | tambah `https://www.canva.com/*` ke `host_permissions` | checklist §5.1 |
| `extension/background.js:12` | `DEFAULT_MATCHES = ["tinkercad.com", "logic.ly", "canva.com"]` | §5.2 |
| `extension/background.js` (dekat `LOGICLY_LIB`, ~L329) | tambah `CANVA_LIB` — source string helper yang di-inject | `LOGICLY_LIB` L329–602 |
| `extension/background.js` (dekat `logiclyEval`, L604) | tambah `canvaEval(tabId, expr)` = inject lib → eval → `JSON.parse` | `logiclyEval` L604–614 |
| `extension/background.js` (switch perintah, L911+) | tambah `case "canvaState"`, `canvaTexts"`, `canvaSetText"`, … | `case "logiclyState"` L911 |
| `ab.mjs` (namespace `logicly`, L200) | tambah `case "canva":` → mapping subperintah → `body.type` | `case "logicly"` L200 |
| **baru** `canva-cli.mjs` | wrapper tipis: `health` / `ping` / `eval "…"` / `run scripts/x.js` | `figma-cli.mjs` |
| **baru** `scripts-canva/*.js` | skrip inspeksi/edit, konvensi `return JSON.stringify(...)` | `figma-bridge/scripts/` |
| `AGENTS.md` | tambah §6 "Canva" + daftar perintah | §6 Logicly |

Reload extension manual setiap ubah `extension/` (R12), lalu pastikan `ping.version` naik.

---

## 4. Kontrak perintah

### Baca
```bash
node ab.mjs canva state          # url design, judul, page aktif, jumlah elemen, zoom, seleksi
node ab.mjs canva pages          # daftar halaman/slide
node ab.mjs canva list           # elemen halaman aktif: {id, type, name, x, y, w, h, text?}
node ab.mjs canva texts          # hanya elemen teks + isi aslinya (untuk verifikasi R6)
node ab.mjs canva sel            # apa yang sedang terpilih di editor
```

### Tulis (edit desain)
```bash
node ab.mjs canva text  <id|sel> "teks baru"     # ganti isi teks
node ab.mjs canva move  <id> <x> <y>
node ab.mjs canva style <id> --fill #9B1C1C --size 48 --bold
node ab.mjs canva del   <id>
node ab.mjs canva dup   <id> [dx dy]
node ab.mjs canva add   text|rect|image …        # hanya kalau Phase 0 menemukan jalurnya
```

### Util (sama seperti bridge lain)
```bash
node ab.mjs ping / info / dpr 1 / shot s0.png / click X Y / key Control+z / eval "…"
node ab.mjs --match canva canva state            # eksplisit pilih tab Canva
```

`canva-cli.mjs` hanya gula sintaksis supaya terasa seperti TIX ID Bridge:
```bash
node canva-cli.mjs eval "return window.__bridgeCanva.state()"
node canva-cli.mjs run scripts-canva/inspect-texts.js
```
Skrip **wajib `return`** dan **jangan return node DOM mentah** — selalu ringkasan `{id, type, …}`.

---

## 5. Phase 0 — DISCOVERY (hambatan utama, kerjakan sebelum menulis helper)

Canva tidak punya API plugin bebas, jadi **kita belum tahu otak model desainnya di mana**.
Phase 0 adalah tugas probe memakai perintah yang sudah ada — tanpa menulis `CANVA_LIB` dulu:

```bash
node ab.mjs ping
node ab.mjs --match canva tabs
node ab.mjs dpr 1
node ab.mjs --match canva shot canva-s0.png
node ab.mjs --match canva eval "location.href"
node ab.mjs --match canva eval "document.querySelectorAll('canvas').length + ' canvas, ' +
  document.querySelectorAll('[contenteditable]').length + ' editable'"
node ab.mjs --match canva eval "Object.keys(window).filter(k=>/canva|design|editor|app/i.test(k)).join(',')"
```

Tiga kandidat backend, diuji berurutan:

1. **State internal** (paling mirip Logicly): React fiber / global window yang menyimpan
   dokumen. Kalau ketemu → `canva state` jadi murah dan andal.
2. **Endpoint internal Canva** (paling kuat untuk baca+tulis): dari dalam page jalankan
   `fetch('/…')` memakai session cookie tab yang sudah login — tanpa simpan kredensial (R14).
   Amati lewat `chrome.debugger` domain `Network` apa yang dipanggil Canva saat kita
   *mengedit manual satu elemen*, lalu tiru endpoint itu.
3. **DOM + UI automation** (fallback, paling lambat tapi paling tahan banting):
   klik elemen → pakai keyboard (`key`/`type`) → verifikasi via `shot` + baca balik teksnya.

**Kriteria lulus Phase 0:** bisa menjawab, dari 1 perintah `eval`,
(a) daftar elemen halaman aktif + idnya, (b) isi sebuah teks, (c) membuktikan 1 edit kecil
tersimpan dan bisa dibatalkan `Ctrl+Z`. Kalau (c) gagal → jangan lanjut ke tulis.

---

## 6. Aturan operasional khusus Canva (adaptasi AGENTS.md)

| Aturan asal | Versi Canva |
|---|---|
| **R10 (jalan pulang)** | **Lebih kritis dari Logicly.** Canva **autosave ke cloud** — edit buruk langsung tersimpan permanen. Sebelum operasi tulis apa pun: **duplikat desain dulu** (`File → Make a copy`) atau ekspor PDF cadangan. |
| R6 (UI ≠ kebenaran) | Verifikasi ke `canva texts`, bukan ke screenshot. Autosave ≠ benar. |
| R2 (DPR) | Wajib `maximize` + `dpr 1` sebelum klik piksel; Canva sering terbuka di layar 150%. |
| R4 (DevTools) | Tab Canva dengan F12 terbuka → attach gagal. Tutup DevTools dulu. |
| R8 (DOM > piksel) | Zoom Canva mengubah segalanya. Utamakan `eval`/`canva <id>`; klik piksel hanya untuk canvas. |
| R12 | Setiap ubah `extension/` → reload manual di `chrome://extensions`, cek `ping.version`. |
| R14 | Tidak menyimpan cookie/token; kalau terasa butuh kredensial, pendekatannya salah. |
| R15 | Timebox 45 menit untuk Phase 0. Kalau otak Canva tak ketemu juga → stop, pakai jalan manual, laporkan. |
| **Baru — undo** | `Ctrl+Z` di Canva memang work, tapi **kehilangan tab/reload menghapus history undo**. Jangan reload di tengah operasi. |

---

## 7. Risiko

1. **Internal API berubah tanpa notice** → Canva merilis update kapan saja dan helper bisa
   mati. Mitigasi: interface `__bridgeCanva` yang stabil + Phase 0 bisa diulang kapan saja.
2. **Autosave menghapus jalan pulang** → aturan duplikat-dulu (§6) wajib, bukan opsional.
3. **Tidak resmi** → automasi UI bisa melanggar ToS Canva. Pakai pada desain sendiri,
   jangan untuk produksi massal/otomatisasi agresif.
4. **Blokir DevTools/CDP** → kalau suatu saat Canva menolak `chrome.debugger`, fallback:
   content script biasa (tanpa CDP) untuk `eval`, tapi `shot`/`click` hilang.
5. **Render bukan DOM** → kalau Phase 0 menemukan desain dirender di `<canvas>` WebGL,
   baca elemen lewat state internal (kandidat 1–2), jangan lewat DOM.

---

## 8. Checklist boot 5 menit

1. `node bridge-server.mjs` (background) — belum jalan kalau badge merah.
2. Tambah `canva.com` ke `host_permissions` + `DEFAULT_MATCHES` → **reload extension** (R12).
3. Buka design Canva di tab Chrome yang sama; pastikan **tidak ada F12** (R4).
4. `node ab.mjs ping` → pastikan `version` baru aktif.
5. `node ab.mjs --match canva tabs` → `info` → `maximize` → `dpr 1` → `shot` baseline.
6. **Duplikat desain Canva** sebelum percobaan edit apa pun (§6).

---

## 9. Keluaran yang dijanjikan

- **Phase 0** → laporan discovery: backend apa yang dipakai Canva (state internal / endpoint / DOM), bukti 1 edit tersimpan.
- **Phase 1 (baca)** → `canva state|pages|list|texts|sel` jalan.
- **Phase 2 (tulis)** → `canva text|move|style|del` jalan + verifikasi otomatis setelah tiap aksi.
- **Phase 3** → `canva-cli.mjs` + `scripts-canva/` + bagian §6 di `AGENTS.md`.
- **Opsional Phase 4** → jalur resmi (Canva Connect API / Apps SDK) untuk ekspor otomatis yang tidak butuh tab.
