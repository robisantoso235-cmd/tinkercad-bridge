// 02-inspect.js — ringkasan halaman aktif lewat helper __bridgeCanva.
// Dipakai: node canva-cli.mjs run scripts-canva/02-inspect.js
// Konvensi: badan fungsi, wajib `return`, jangan return node DOM mentah.
const C = window.__bridgeCanva;
if (!C || !C.pageRoot()) return { error: "Canva editor not ready" };

const state = C.state();
const els = C.elements();
return {
  state: state,
  pages: C.pageCounter(),
  thumbs: C.thumbs(),
  elements: els.map((e) => ({
    id: e.id,
    type: e.type,
    text: e.text,
    model: e.model || null,
  })),
};
