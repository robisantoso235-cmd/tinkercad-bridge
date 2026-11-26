# Contoh: half adder di Logicly

Contoh ini memakai file XML polos `half-adder.logiclyx` (dua saklar, XOR, AND,
dua lampu). Tidak ada drag-and-drop; semuanya dimuat lewat file.

## Jalankan

```bash
# 1. pastikan bridge hidup
node ab.mjs ping

# 2. buka demo Logicly (bukan halaman depan logic.ly)
node ab.mjs newtab https://logic.ly/demo/

# 3. masuk ke editor. Klik salah satu sample, lalu tunggu editor muncul.
node ab.mjs click-text "D Latch"
node ab.mjs wait ".primary-editor" 15000

# 4. muat contoh (pakai `load`, bukan `open`, karena file ini XML polos)
node ab.mjs logicly load examples/half-adder.logiclyx

# 5. baca state
node ab.mjs logicly state
```

`logicly load` menerima path relatif maupun absolut. Di Windows, path absolut
seperti `C:\Users\...\half-adder.logiclyx` juga boleh.

## Hasil yang diharapkan

Dengan kedua saklar `false`, lampu XOR dan AND padam. Ubah saklar pertama:

```bash
node ab.mjs logicly set 0 1
node ab.mjs logicly state
```

Lampu XOR (`e555...`) menyala, lampu AND (`f666...`) tetap padam. Ubah saklar
kedua juga:

```bash
node ab.mjs logicly set 1 1
node ab.mjs logicly state
```

Sekarang XOR padam dan AND menyala — perilaku half adder.

## Kalau gagal

| Gejala | Penyebab |
|---|---|
| `Logicly editor not found` | Masih di halaman sample. Klik sample dulu (`click-text "D Latch"`). |
| `Logicly did not open ...` | Kamu memakai `logicly open` untuk file XML. Pakai `logicly load`. |
| `count: 0` | File gagal dimuat; cek path dan jalankan `logicly state` lagi. |
| `logicly set` → `Object is not settable` | Target bukan saklar/konstanta. Lihat `logicly state` untuk tipe objek. |
