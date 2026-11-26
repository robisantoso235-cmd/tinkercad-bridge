// CLI client for the local bridge.
// Usage: node ab.mjs <command> [...args] [--match <domain>] [--tab <id>]
//   node ab.mjs health
//   node ab.mjs tabs [--all]
//   node ab.mjs newtab https://logic.ly/demo/
//   node ab.mjs info
//   node ab.mjs shot [out.png]
//   node ab.mjs click 812 434
//   node ab.mjs click-text "D Latch"
//   node ab.mjs open-file "#menu-open-document-file" C:\path\lift.logiclyx
//   node ab.mjs logicly state
//   node ab.mjs logicly palette
//   node ab.mjs logicly add "AND Gate" 320 150
//   node ab.mjs logicly set 0 1
//   node ab.mjs eval "document.title"
//   node ab.mjs nav https://www.tinkercad.com/dashboard

import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.BRIDGE_PORT || 8787);
const BASE = `http://127.0.0.1:${PORT}`;

const HELP = `Browser Bridge CLI

Usage:
  node ab.mjs <command> [...args] [--match <domain>] [--tab <id>]

Connection:
  health                     status bridge (connected bisa false saat long-poll menunggu)
  ping                       bukti extension hidup + versinya
  doctor                     cek Node, bridge, dan extension dalam satu perintah
  tabs [--all]               daftar tab (default: domain yang dikonfigurasi)
  match <text>               daftar tab yang URL/judulnya mengandung text
  newtab <url> [waitMs]      buka tab baru dan tunggu selesai load

Halaman:
  info                       judul, URL, ukuran viewport
  maximize                   maksimalkan window
  dpr <scale>                paksa devicePixelRatio (0 = reset)
  shot [out.png]             screenshot
  nav <url>                  navigasi
  reload                     muat ulang halaman
  wait <ms>                  tunggu milidetik
  wait <selector> [timeoutMs] tunggu sampai selector muncul

Input:
  click <x> <y>              klik kiri (koordinat CSS viewport)
  dblclick <x> <y>
  drag <x1> <y1> <x2> <y2> [steps]
  wheel <x> <y> <dy>
  key <Control+s>            tombol / kombinasi
  type <text>                ketik (insertText)
  move <x> <y>               pindahkan kursor

DOM:
  eval <expression>          jalankan JS di halaman
  click-sel <selector>
  click-text <text>
  fill-sel <selector> <text>
  text <selector>
  open-file <selector> <path>

Logicly (https://logic.ly/demo/):
  logicly state | palette | wires
  logicly add <name> [x] [y] [rotation]
  logicly connect <from> <fromIndex> <to> <toIndex>
  logicly disconnect <wireIndex|uid>
  logicly set <uid|index> <0|1>
  logicly move <uid|index> <x> <y>
  logicly rotate <uid|index> [cw|ccw]
  logicly remove <uid|index>
  logicly clear
  logicly save <path.logiclyx> [--raw]
  logicly load <path.logiclyx>
  logicly open <path.logiclyx>

Canva (Phase 2A, experimental):
  canva state | list | texts | pages | sel
  canva el <id|index>
  canva text <id|sel> <text>
  canva move <id|sel> <x> <y>
  canva dup <id|sel>
  canva del <id|sel>
  canva undo [n]

Examples:
  node ab.mjs ping
  node ab.mjs newtab https://logic.ly/demo/
  node ab.mjs --match logic.ly logicly state
  node ab.mjs shot out.png
`;

const argv = process.argv.slice(2);
if (!argv.length) {
  console.error(HELP);
  process.exit(1);
}
if (argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
  console.log(HELP);
  process.exit(0);
}

// Global tab-selection flags may appear anywhere and are removed before the
// command-specific parsing. Without them the extension prefers the active tab
// among tinkercad.com, logic.ly, and canva.com.
let tabId = null;
let match = null;
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--match" && argv[i + 1] !== undefined) {
    match = argv[++i];
  } else if (argv[i] === "--tab" && argv[i + 1] !== undefined) {
    tabId = Number(argv[++i]);
  } else {
    args.push(argv[i]);
  }
}

const [cmd, ...rest] = args;

function num(v, name) {
  const n = Number(v);
  if (!Number.isFinite(n)) {
    console.error(`${name} must be a number, got: ${v}`);
    process.exit(2);
  }
  return n;
}

function bool(v) {
  return /^(1|true|on|high|yes)$/i.test(String(v == null ? "" : v));
}

// Logicly object references are either an array index ("0", "12") or a UUID.
function target(v) {
  if (v === undefined) return undefined;
  return /^-?\d+$/.test(String(v)) ? Number(v) : String(v);
}

async function post(body) {
  let res;
  try {
    res = await fetch(`${BASE}/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(
      `bridge tidak merespons di ${BASE}. Jalankan "npm start" (node bridge-server.mjs) lalu coba lagi.`
    );
  }
  return res.json();
}

async function main() {
  if (cmd === "doctor") {
    const report = {
      node: process.version,
      hint: "connected:false normal saat long-poll menunggu; yang menentukan adalah extension.pong",
      bridge: null,
      extension: null,
    };
    try {
      const res = await fetch(`${BASE}/health`);
      report.bridge = await res.json();
    } catch {
      report.bridge = {
        ok: false,
        error: `tidak bisa menghubungi ${BASE}; jalankan "npm start"`,
      };
    }
    if (report.bridge && report.bridge.ok !== false) {
      try {
        report.extension = await post({ type: "ping" });
      } catch (error) {
        report.extension = { ok: false, error: String(error.message || error) };
      }
    }
    console.log(JSON.stringify(report, null, 2));
    const healthy =
      report.bridge &&
      report.bridge.ok !== false &&
      report.extension &&
      report.extension.ok !== false;
    if (!healthy) process.exit(1);
    return;
  }

  if (cmd === "health") {
    const res = await fetch(`${BASE}/health`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  let body;
  let savePath = null;
  switch (cmd) {
    case "tabs":
      body = { type: "tabs", params: args.indexOf("--all") >= 0 ? { all: true } : {} };
      break;
    case "match":
      body = { type: "tabs", params: { match: rest[0] } };
      break;
    case "newtab":
      if (!rest[0]) {
        console.error("usage: node ab.mjs newtab <url> [waitMs]");
        process.exit(2);
      }
      body = {
        type: "newTab",
        params: { url: rest[0], waitMs: rest[1] ? num(rest[1], "waitMs") : undefined },
      };
      break;
    case "click-sel":
      body = { type: "clickSel", params: { selector: rest[0] } };
      break;
    case "click-text":
      body = { type: "clickText", params: { text: rest.join(" ") } };
      break;
    case "fill-sel":
      body = { type: "fillSel", params: { selector: rest[0], text: rest.slice(1).join(" ") } };
      break;
    case "text":
      body = { type: "text", params: { selector: rest[0] } };
      break;
    case "wait": {
      const v = rest[0];
      const asNumber = v !== undefined && Number.isFinite(Number(v));
      body = {
        type: "wait",
        params: asNumber
          ? { ms: Number(v) }
          : { selector: v, timeoutMs: rest[1] ? num(rest[1], "timeoutMs") : undefined },
      };
      break;
    }
    case "open-file": {
      if (!rest[0] || !rest[1]) {
        console.error("usage: node ab.mjs open-file <selector> <path>");
        process.exit(2);
      }
      body = {
        type: "openFile",
        params: { selector: rest[0], file: path.resolve(rest.slice(1).join(" ")) },
      };
      break;
    }
    case "info":
      body = { type: "info" };
      break;
    case "maximize":
      body = { type: "maximize" };
      break;
    case "dpr":
      body = { type: "dpr", params: { scale: rest[0] === undefined ? 1 : num(rest[0], "scale") } };
      break;
    case "ping":
      body = { type: "ping" };
      break;
    case "shot":
      // Jangan POST di sini: --match/--tab baru disisipkan di blok pasca-switch.
      // Cukup catat path-nya, biar savePath (L352) yang menulis file setelah POST.
      body = { type: "screenshot" };
      savePath = rest[0] || `shot-${Date.now()}.png`;
      break;
    case "click":
      body = { type: "click", params: { x: num(rest[0], "x"), y: num(rest[1], "y") } };
      break;
    case "dblclick":
      body = { type: "dblclick", params: { x: num(rest[0], "x"), y: num(rest[1], "y") } };
      break;
    case "move":
      body = { type: "move", params: { x: num(rest[0], "x"), y: num(rest[1], "y") } };
      break;
    case "drag":
      body = {
        type: "drag",
        params: {
          from: { x: num(rest[0], "x1"), y: num(rest[1], "y1") },
          to: { x: num(rest[2], "x2"), y: num(rest[3], "y2") },
          steps: rest[4] ? num(rest[4], "steps") : 24,
        },
      };
      break;
    case "wheel":
      body = {
        type: "wheel",
        params: { x: num(rest[0], "x"), y: num(rest[1], "y"), dy: num(rest[2], "dy") },
      };
      break;
    case "key":
      body = { type: "key", params: { key: rest[0] } };
      break;
    case "type":
      body = { type: "type", params: { text: rest.join(" ") } };
      break;
    case "eval":
      body = { type: "eval", params: { expression: rest.join(" ") } };
      break;
    case "nav":
      body = { type: "nav", params: { url: rest[0] } };
      break;
    case "reload":
      body = { type: "reload" };
      break;
    case "logicly": {
      const sub = rest[0];
      if (sub === "state") {
        body = { type: "logiclyState" };
      } else if (sub === "palette") {
        body = { type: "logiclyPalette" };
      } else if (sub === "wires") {
        body = { type: "logiclyWires" };
      } else if (sub === "connect") {
        if (rest.length < 5) {
          console.error("usage: node ab.mjs logicly connect <fromUid|index> <fromIndex> <toUid|index> <toIndex>");
          process.exit(2);
        }
        body = {
          type: "logiclyConnect",
          params: {
            from: target(rest[1]),
            fromIndex: num(rest[2], "fromIndex"),
            to: target(rest[3]),
            toIndex: num(rest[4], "toIndex"),
          },
        };
      } else if (sub === "disconnect") {
        if (rest[1] === undefined) {
          console.error("usage: node ab.mjs logicly disconnect <wireIndex|uid>");
          process.exit(2);
        }
        body = { type: "logiclyDisconnect", params: { target: target(rest[1]) } };
      } else if (sub === "move") {
        if (rest.length < 4) {
          console.error("usage: node ab.mjs logicly move <uid|index> <x> <y>");
          process.exit(2);
        }
        body = {
          type: "logiclyMove",
          params: { target: target(rest[1]), x: num(rest[2], "x"), y: num(rest[3], "y") },
        };
      } else if (sub === "rotate") {
        if (rest[1] === undefined) {
          console.error("usage: node ab.mjs logicly rotate <uid|index> [cw|ccw]");
          process.exit(2);
        }
        body = {
          type: "logiclyRotate",
          params: { target: target(rest[1]), direction: rest[2] || "cw" },
        };
      } else if (sub === "remove" || sub === "rm") {
        if (rest[1] === undefined) {
          console.error("usage: node ab.mjs logicly remove <uid|index>");
          process.exit(2);
        }
        body = { type: "logiclyRemove", params: { target: target(rest[1]) } };
      } else if (sub === "clear") {
        body = { type: "logiclyClear" };
      } else if (sub === "save") {
        if (!rest[1]) {
          console.error("usage: node ab.mjs logicly save <path.logiclyx> [--raw]");
          process.exit(2);
        }
        savePath = rest.slice(1).filter((v) => v !== "--raw").join(" ");
        body = {
          type: "logiclySave",
          params: { deflate: rest.indexOf("--raw") < 0 },
        };
      } else if (sub === "load") {
        if (!rest[1]) {
          console.error("usage: node ab.mjs logicly load <path.logiclyx>");
          process.exit(2);
        }
        const file = path.resolve(rest.slice(1).join(" "));
        if (!fs.existsSync(file)) {
          console.error("file not found: " + file);
          process.exit(2);
        }
        body = {
          type: "logiclyLoad",
          params: {
            dataBase64: fs.readFileSync(file).toString("base64"),
            name: path.basename(file),
          },
        };
      } else if (sub === "open") {
        if (!rest[1]) {
          console.error("usage: node ab.mjs logicly open <path.logiclyx>");
          process.exit(2);
        }
        const file = path.resolve(rest.slice(1).join(" "));
        if (!/\.logiclyx?$/i.test(file)) {
          console.error("logicly open needs a .logiclyx or .logicly file (the demo ignores .xml)");
          process.exit(2);
        }
        // The demo's File > Open reads .logiclyx as text, so a compressed
        // .logiclyx is parsed as garbage and resets the document. Refuse it
        // here instead of destroying the user's current circuit. The legacy
        // .logicly path is read as binary and may still be valid.
        if (/\.logiclyx$/i.test(file)) {
          const head = fs.readFileSync(file).subarray(0, 64);
          let i = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
          while (i < head.length && (head[i] === 9 || head[i] === 10 || head[i] === 13 || head[i] === 32)) i++;
          if (head[i] !== 0x3c) {
            console.error("file is compressed; use `node ab.mjs logicly load` (open only reads plain XML)");
            process.exit(2);
          }
        }
        body = {
          type: "logiclyOpen",
          params: { file },
        };
      } else if (sub === "add") {
        if (!rest[1]) {
          console.error("usage: node ab.mjs logicly add <component name> [x] [y] [rotation]");
          process.exit(2);
        }
        body = {
          type: "logiclyAdd",
          params: {
            name: rest[1],
            x: rest[2] ? num(rest[2], "x") : 300,
            y: rest[3] ? num(rest[3], "y") : 200,
            rotation: rest[4] ? num(rest[4], "rotation") : undefined,
          },
        };
      } else if (sub === "set") {
        if (rest[1] === undefined || rest[2] === undefined) {
          console.error("usage: node ab.mjs logicly set <uid|index> <0|1>");
          process.exit(2);
        }
        const asIndex = Number.isFinite(Number(rest[1])) && /^-?\d+$/.test(rest[1]);
        body = {
          type: "logiclySet",
          params: asIndex
            ? { index: Number(rest[1]), value: bool(rest[2]) }
            : { uid: rest[1], value: bool(rest[2]) },
        };
      } else {
        console.error(
          "usage: node ab.mjs logicly <state|palette|wires|add|connect|disconnect|set|move|rotate|remove|clear|save|load|open> ..."
        );
        process.exit(2);
      }
      break;
    }
    case "canva": {
      const sub = rest[0];
      if (sub === "state") {
        body = { type: "canvaState" };
      } else if (sub === "list") {
        body = { type: "canvaList" };
      } else if (sub === "texts") {
        body = { type: "canvaTexts" };
      } else if (sub === "pages") {
        body = { type: "canvaPages" };
      } else if (sub === "sel") {
        body = { type: "canvaSel" };
      } else if (sub === "el") {
        if (rest[1] === undefined) {
          console.error("usage: node ab.mjs canva el <id|index>");
          process.exit(2);
        }
        body = { type: "canvaEl", params: { handle: rest[1] } };
      } else if (sub === "text") {
        if (rest[1] === undefined || rest[2] === undefined) {
          console.error('usage: node ab.mjs canva text <id|sel> "teks baru"');
          process.exit(2);
        }
        body = { type: "canvaText", params: { handle: rest[1], text: rest.slice(2).join(" ") } };
      } else if (sub === "move") {
        if (rest.length < 4) {
          console.error("usage: node ab.mjs canva move <id|sel> <x> <y>   (model px, 1920x1080)");
          process.exit(2);
        }
        body = {
          type: "canvaMove",
          params: { handle: rest[1], x: num(rest[2], "x"), y: num(rest[3], "y") },
        };
      } else if (sub === "del" || sub === "rm") {
        if (rest[1] === undefined) {
          console.error("usage: node ab.mjs canva del <id|sel>");
          process.exit(2);
        }
        body = { type: "canvaDel", params: { handle: rest[1] } };
      } else if (sub === "dup") {
        if (rest[1] === undefined) {
          console.error("usage: node ab.mjs canva dup <id|sel>");
          process.exit(2);
        }
        body = { type: "canvaDup", params: { handle: rest[1] } };
      } else if (sub === "undo") {
        body = { type: "canvaUndo", params: { times: rest[1] ? num(rest[1], "times") : 2 } };
      } else {
        console.error(
          "usage: node ab.mjs canva <state|list|texts|pages|sel|el> ...        (baca)\n" +
            "       node ab.mjs canva <text|move|del|dup|undo> ...             (tulis, Phase 2A)"
        );
        process.exit(2);
      }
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
  if (savePath && out.ok && out.data && out.data.base64) {
    const file = path.resolve(savePath);
    fs.writeFileSync(file, Buffer.from(out.data.base64, "base64"));
    delete out.data.base64;
    out.data.file = file;
  }
  console.log(JSON.stringify(out, null, 2));
  if (out.ok === false) process.exit(1);
}

main().catch((e) => {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
});
