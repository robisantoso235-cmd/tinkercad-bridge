# Logicly (web demo) — catatan bridge

Target: **Logicly Online Demo** `https://logic.ly/demo/`.
Aplikasi desktop Logicly tidak bisa dikendalikan `chrome.debugger` karena berjalan di luar Chrome.

Semua yang ada di dokumen ini ditemukan dari bundle web demo (Nov 2026) dan sudah diuji
di Chrome headless sebelum dipakai di extension.

---

## 1. Mengapa `.logiclyx` lebih baik daripada drag-and-drop

Sidebar Logicly memakai React DnD. Mensimulasikan drag dari sidebar ke kanvas bisa berhasil,
tetapi rapuh: posisi drop, zoom, dan prompt simpan ikut memengaruhi. Sebaliknya, **`.logiclyx`
adalah XML biasa**. Buat file XML di luar Logicly, lalu muat lewat input file:

```bash
node ab.mjs newtab https://logic.ly/demo/
node ab.mjs click-text "D Latch"
node ab.mjs logicly open C:\path\rangkaian.logiclyx
```

`logicly open` memakai `DOM.setFileInputFiles` lewat CDP, jadi file lokal bisa dibaca
tanpa izin tambahan. Dialog *"Do you want to save the changes?"* otomatis dijawab
**Don't Save**.

---

## 2. Skema `.logiclyx`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<logicly xmlns="http://ns.logic.ly/1.6">
  <object type="switch@logic.ly" uid="11111111-1111-4111-8111-111111111111"
          x="80" y="120" rotation="0" outputs="false"/>
  <object type="constant_high@logic.ly" uid="22222222-2222-4222-8222-222222222222"
          x="80" y="240" rotation="0"/>
  <object type="and@logic.ly" uid="33333333-3333-4333-8333-333333333333"
          x="320" y="150" rotation="0" inputs="2"/>
  <object type="light_bulb@logic.ly" uid="44444444-4444-4444-8444-444444444444"
          x="520" y="160" rotation="0"/>

  <connection outputUID="11111111-1111-4111-8111-111111111111" outputIndex="0"
              inputUID="33333333-3333-4333-8333-333333333333" inputIndex="0"/>
  <connection outputUID="22222222-2222-4222-8222-222222222222" outputIndex="0"
              inputUID="33333333-3333-4333-8333-333333333333" inputIndex="1"/>
  <connection outputUID="33333333-3333-4333-8333-333333333333" outputIndex="0"
              inputUID="44444444-4444-4444-8444-444444444444" inputIndex="0"/>

  <setting name="defaultFloatSignal" value="null"/>
  <setting name="strictMode" value="true"/>
</logicly>
```

Aturan:

| Atribut | Arti |
|---|---|
| `type` | ID komponen, mis. `and@logic.ly` |
| `uid` | UUID unik; boleh uppercase atau lowercase, harus unik |
| `x`, `y` | Koordinat kanvas (piksel; grid 20) |
| `rotation` | Derajat: `0`, `90`, `180`, `270` (Logicly juga memakai `-90`) |
| `inputs` | Jumlah input untuk gerbang/flip-flop; mis. `inputs="2"` |
| `outputs` | Nilai awal output untuk input controls, mis. `outputs="false"` atau `"true"` |
| `frequency` | Periode clock dalam milidetik, mis. `frequency="500"` |
| `text` | Teks untuk `label@logic.ly`; newline ditulis `&#xA;` |
| `exportName` | Nama sinyal opsional |

`<connection>` menghubungkan **output** komponen `outputUID` indeks `outputIndex` ke
**input** komponen `inputUID` indeks `inputIndex`. Indeks mulai dari 0.

Contoh lengkap: [`examples/half-adder.md`](../examples/half-adder.md) dan
[`examples/half-adder.logiclyx`](../examples/half-adder.logiclyx).

---

## 3. Tipe komponen yang tersedia di sidebar

| Kategori | `type` | Nama UI |
|---|---|---|
| Input | `switch@logic.ly` | Toggle Switch |
| Input | `push_button@logic.ly` | Push Button |
| Input | `clock@logic.ly` | Clock |
| Input | `constant_high@logic.ly` | High Constant |
| Input | `constant_low@logic.ly` | Low Constant |
| Output | `light_bulb@logic.ly` | Light Bulb |
| Output | `digit@logic.ly` | 4-Bit Digit |
| Gate | `buffer@logic.ly` | Buffer |
| Gate | `not@logic.ly` | NOT Gate |
| Gate | `and@logic.ly` | AND Gate |
| Gate | `nand@logic.ly` | NAND Gate |
| Gate | `or@logic.ly` | OR Gate |
| Gate | `nor@logic.ly` | NOR Gate |
| Gate | `xor@logic.ly` | XOR Gate |
| Gate | `xnor@logic.ly` | XNOR Gate |
| Gate | `tri_state@logic.ly` | Tri-State |
| Flip-flop | `sr_flip_flop@logic.ly` | SR Flip-Flop |
| Flip-flop | `d_flip_flop@logic.ly` | D Flip-Flop |
| Flip-flop | `jk_flip_flop@logic.ly` | JK Flip-Flop |
| Flip-flop | `t_flip_flop@logic.ly` | T Flip-Flop |
| Lain | `label@logic.ly` | Label |
| Lain | `bus@logic.ly` | Bus |
| Lain | `pull_up@logic.ly` | Pull Up |
| Lain | `pull_down@logic.ly` | Pull Down |

---

## 4. Model internal (React fiber)

Logicly menyimpan state editor di props React, bukan di DOM. Extension menyuntikkan
`window.__bridgeLogicly` yang berisi:

| Fungsi | Kegunaan |
|---|---|
| `findEditor()` | Menelusuri fiber dari `.primary-editor` / `.circuit` sampai props dengan `objects` + `onAddObject` |
| `palette()` | Daftar item sidebar `{name, type, factory}` |
| `state(editor)` | Ringkasan objek + nilai `inputs`/`outputs` |
| `makeSignal(editor, "true"\|"false")` | Membuat objek sinyal Logicly yang benar |
| `pump(editor)` | Menghabiskan `simulator._propagationQueue` dengan `propagateNext()` |

### Bentuk objek

Objek di `editor.objects` adalah wrapper:

```js
{
  objectUID: "…",
  objectType: "and@logic.ly",
  readableType: "AND Gate",
  circuit: <instance gerbang>,
  x: 320, y: 150,
  rotation: 0
}
```

`circuit._inputs` dan `circuit._outputs` berisi objek sinyal `{name: "true"|"false"}`,
bukan boolean. Jangan memanggil `setOutputAt(0, true)` dengan boolean mentah: output
gerbang bisa tidak terpropagasi. Gunakan `logicly set` yang membuat sinyal yang benar.

### Menambah komponen

```js
const entry = palette().find((x) => x.name === "AND Gate");
const obj = entry.factory();       // sudah berisi objectUID, objectType, circuit
obj.x = 320; obj.y = 150;
editor.onAddObject(obj);
```

`factory()` mengembalikan wrapper siap pakai; cukup ubah `x`, `y`, dan `rotation`.

### Mengubah input

```js
const ci = switchObject.circuit;
const sig = makeSignal(editor, "true");
ci.setDefaultOutputAt(0, sig);
ci.setOutputAt(0, sig);
pump(editor);                      // penting di tab background
```

`setDefaultOutputAt` menyimpan nilai default (ikut tersimpan saat file diekspor);
`setOutputAt` mengubah output saat ini dan memicu propagasi. Keduanya diperlukan.

### Pompa antrean simulator

Di tab yang tidak fokus, `requestAnimationFrame` bisa throttle sehingga antrean propagasi
tidak habis. `pump()` memanggil `simulator.propagateNext()` sampai antrean kosong. Ini
membuat hasil gerbang langsung terbaca tanpa menunggu frame.

---

## 5. Perintah bridge

```bash
node ab.mjs logicly state
node ab.mjs logicly palette
node ab.mjs logicly add "AND Gate" 320 150
node ab.mjs logicly set 0 1
node ab.mjs logicly set 11111111-1111-4111-8111-111111111111 1
node ab.mjs logicly open C:\path\rangkaian.logiclyx
```

`logicly state` mengembalikan `title`, `url`, `count`, dan `objects[]` dengan
`inputs`/`outputs` yang sudah dinormalisasi menjadi boolean.

---

## 6. Batasan

- Hanya web demo; aplikasi desktop tidak didukung.
- `.logicly` (binary) belum didukung; gunakan `.logiclyx`.
- Belum ada perintah ekspor/simpan otomatis. Untuk sekarang, file XML dibuat di luar
  Logicly lalu dimuat. Ekspor manual bisa lewat **File → Save**.
- Prompt simpan harus dijawab; `logicly open` sudah menangani, `open-file` biasa belum.
