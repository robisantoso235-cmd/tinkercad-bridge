// canva-cli.mjs — gula sintaksis di atas Browser Bridge untuk tab Canva.
// Tujuan: terasa seperti `figma-cli eval` / `figma-cli run`.
//
//   node canva-cli.mjs state
//   node canva-cli.mjs list
//   node canva-cli.mjs texts
//   node canva-cli.mjs pages
//   node canva-cli.mjs sel
//   node canva-cli.mjs el LBF8Spm9P4jXnNM6
//   node canva-cli.mjs eval "return __bridgeCanva.zoom()"
//   node canva-cli.mjs run scripts-canva/02-inspect.js
//
// Semua perintah boleh memakai --tab <id> / --match <domain>.
// Helper window.__bridgeCanva disuntikkan otomatis oleh extension sebelum
// ekspresi dievaluasi (lihat CANVA_LIB di extension/background.js).

import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.BRIDGE_PORT || 8787);
const BASE = `http://127.0.0.1:${PORT}`;

const argv = process.argv.slice(2);
if (!argv.length) {
  console.error(
    "usage: node canva-cli.mjs <state|list|texts|pages|sel|el|eval|run> [...] [--tab <id>] [--match <domain>]"
  );
  process.exit(1);
}

let tabId = null;
let match = null;
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--tab" && argv[i + 1] !== undefined) tabId = Number(argv[++i]);
  else if (argv[i] === "--match" && argv[i + 1] !== undefined) match = argv[++i];
  else args.push(argv[i]);
}

const [cmd, ...rest] = args;

async function post(body) {
  const res = await fetch(`${BASE}/cmd`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

let body;
switch (cmd) {
  case "state":
    body = { type: "canvaState" };
    break;
  case "list":
    body = { type: "canvaList" };
    break;
  case "texts":
    body = { type: "canvaTexts" };
    break;
  case "pages":
    body = { type: "canvaPages" };
    break;
  case "sel":
    body = { type: "canvaSel" };
    break;
  case "el":
    if (!rest[0]) {
      console.error("usage: node canva-cli.mjs el <id|index>");
      process.exit(2);
    }
    body = { type: "canvaEl", params: { handle: rest[0] } };
    break;
  case "text":
    if (!rest[0] || rest[1] === undefined) {
      console.error('usage: node canva-cli.mjs text <id|sel> "teks baru"');
      process.exit(2);
    }
    body = { type: "canvaText", params: { handle: rest[0], text: rest.slice(1).join(" ") } };
    break;
  case "move":
    if (rest.length < 3) {
      console.error("usage: node canva-cli.mjs move <id|sel> <x> <y>   (model px)");
      process.exit(2);
    }
    body = {
      type: "canvaMove",
      params: { handle: rest[0], x: Number(rest[1]), y: Number(rest[2]) },
    };
    break;
  case "del":
  case "rm":
    if (!rest[0]) {
      console.error("usage: node canva-cli.mjs del <id|sel>");
      process.exit(2);
    }
    body = { type: "canvaDel", params: { handle: rest[0] } };
    break;
  case "dup":
    if (!rest[0]) {
      console.error("usage: node canva-cli.mjs dup <id|sel>");
      process.exit(2);
    }
    body = { type: "canvaDup", params: { handle: rest[0] } };
    break;
  case "undo":
    body = { type: "canvaUndo", params: { times: rest[0] ? Number(rest[0]) : 2 } };
    break;
  case "eval":
    if (!rest.length) {
      console.error('usage: node canva-cli.mjs eval "return __bridgeCanva.state()"');
      process.exit(2);
    }
    // Bungkus supaya `return` di string perintah tetap sah.
    body = {
      type: "canvaEval",
      params: { expression: `(() => { ${rest.join(" ")} })()` },
    };
    break;
  case "run": {
    if (!rest[0]) {
      console.error("usage: node canva-cli.mjs run scripts-canva/02-inspect.js");
      process.exit(2);
    }
    const file = path.resolve(rest.join(" "));
    if (!fs.existsSync(file)) {
      console.error("file not found: " + file);
      process.exit(2);
    }
    const code = fs.readFileSync(file, "utf8");
    // Konvensi skrip: badan fungsi, wajib `return`, jangan return node DOM.
    body = { type: "canvaEval", params: { expression: `(() => {\n${code}\n})()` } };
    break;
  }
  default:
    console.error(`unknown command: ${cmd}`);
    process.exit(1);
}

if (!body.params) body.params = {};
if (match) body.params.match = match;
if (tabId !== null && Number.isFinite(tabId)) body.params.tabId = tabId;

const out = await post(body);
console.log(JSON.stringify(out, null, 2));
if (out.ok === false) process.exit(1);
