/**
 * Pure-JS fallback Spine runtime & workspace engine for static Web builds
 * (when hosted on static web servers without `spine_toolkit_web` / `--web`).
 * Supports Spine 3.8 & 4.3 JSON/Binary (.skel), Atlas (.atlas), PNG textures,
 * interactive editing, animation evaluation, and JSON/Binary/Atlas export.
 */
(function initSpineWebStandalone(global) {
  "use strict";

  // ── In-Memory VFS & Browser Pickers ─────────────────────────────────────────

  const vfsFolders = new Map(); // folderKey -> { name, dirHandle, files: Map<relPath, FileEntry> }
  const dirHandlesByPath = new Map(); // folderKey -> FileSystemDirectoryHandle
  let activeSession = null;

  function normPath(p) {
    return String(p || "").replace(/\\/g, "/").replace(/\/+/g, "/");
  }

  function fileExt(name) {
    const idx = name.lastIndexOf(".");
    return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
  }

  function fileStem(name) {
    const base = name.split("/").pop() || name;
    const idx = base.lastIndexOf(".");
    return idx >= 0 ? base.slice(0, idx) : base;
  }

  function parentDir(p) {
    const s = normPath(p);
    const idx = s.lastIndexOf("/");
    return idx >= 0 ? s.slice(0, idx) : "";
  }

  async function readEntryBytes(entry) {
    if (entry.bytes) return entry.bytes;
    if (entry.file) {
      const ab = await entry.file.arrayBuffer();
      entry.bytes = new Uint8Array(ab);
      return entry.bytes;
    }
    return new Uint8Array(0);
  }

  async function readEntryText(entry) {
    if (typeof entry.text === "string") return entry.text;
    const bytes = await readEntryBytes(entry);
    entry.text = new TextDecoder("utf-8").decode(bytes);
    return entry.text;
  }

  async function readEntryDataUrl(entry) {
    if (entry.dataUrl) return entry.dataUrl;
    const bytes = await readEntryBytes(entry);
    const blob = new Blob([bytes], { type: "image/png" });
    entry.dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(`Không đọc được PNG ${entry.relPath}`));
      reader.readAsDataURL(blob);
    });
    return entry.dataUrl;
  }

  async function collectDirHandleFiles(dirHandle, prefix = "", depth = 0, outMap = new Map()) {
    if (depth > 4) return outMap;
    for await (const [name, handle] of dirHandle.entries()) {
      if (handle.kind === "directory") {
        if (!name.startsWith(".") && name !== "target" && name !== "node_modules") {
          await collectDirHandleFiles(handle, prefix ? `${prefix}/${name}` : name, depth + 1, outMap);
        }
      } else if (handle.kind === "file") {
        const ext = fileExt(name);
        if (ext === "json" || ext === "skel" || ext === "atlas" || ext === "png") {
          const rel = prefix ? `${prefix}/${name}` : name;
          const file = await handle.getFile();
          outMap.set(rel, { relPath: rel, depth, ext, file });
        }
      }
    }
    return outMap;
  }

  async function registerFileList(fileList, label = "spine-folder") {
    const files = new Map();
    let rootName = label;
    for (const file of fileList) {
      const rawRel = normPath(file.webkitRelativePath || file.name);
      const parts = rawRel.split("/").filter(Boolean);
      if (parts.length > 1 && rootName === label) rootName = parts[0];
      const rel = parts.length > 1 ? parts.slice(1).join("/") : parts[0];
      const ext = fileExt(rel);
      if (ext === "json" || ext === "skel" || ext === "atlas" || ext === "png") {
        const depth = Math.max(0, rel.split("/").length - 1);
        files.set(rel, { relPath: rel, depth, ext, file });
      }
    }
    if (!files.size) return null;
    const key = `mem://${rootName}`;
    vfsFolders.set(key, { name: rootName, dirHandle: null, files });
    return key;
  }

  async function readEntryRecursively(entry, prefix = "", depth = 0, outMap = new Map()) {
    if (depth > 4 || !entry) return outMap;
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const ext = fileExt(rel);
      if (ext === "json" || ext === "skel" || ext === "atlas" || ext === "png") {
        outMap.set(rel, { relPath: rel, depth, ext, file });
      }
    } else if (entry.isDirectory) {
      if (entry.name.startsWith(".") || entry.name === "target" || entry.name === "node_modules") {
        return outMap;
      }
      const reader = entry.createReader();
      const children = [];
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        children.push(...batch);
      }
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      for (const child of children) {
        await readEntryRecursively(child, nextPrefix, depth + 1, outMap);
      }
    }
    return outMap;
  }

  async function ingestDataTransfer(dt) {
    if (!dt) return null;
    if (dt.items?.length) {
      const files = new Map();
      let rootName = "dropped";
      for (const item of dt.items) {
        const entry = item.webkitGetAsEntry?.();
        if (entry) {
          if (entry.isDirectory) rootName = entry.name;
          await readEntryRecursively(entry, "", 0, files);
        }
      }
      if (files.size) {
        const key = `mem://${rootName}`;
        vfsFolders.set(key, { name: rootName, dirHandle: null, files });
        return key;
      }
    }
    if (dt.files?.length) {
      return registerFileList(dt.files, "dropped");
    }
    return null;
  }

  function pickFilesFallback({ directory = false, accept = "", multiple = false } = {}) {
    return new Promise(resolve => {
      const input = document.createElement("input");
      input.type = "file";
      input.style.display = "none";
      if (directory) {
        input.webkitdirectory = true;
        input.multiple = true;
      } else {
        if (accept) input.accept = accept;
        input.multiple = Boolean(multiple);
      }
      document.body.append(input);
      let settled = false;
      const done = val => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(val);
      };
      input.addEventListener("change", () => done(input.files ? [...input.files] : []));
      input.addEventListener("cancel", () => done(null));
      global.addEventListener("focus", () => setTimeout(() => done(null), 500), { once: true });
      input.click();
    });
  }

  async function dialogOpen(opts = {}) {
    if (opts.directory) {
      const isExportModalOpen = !document.getElementById("exportModal")?.classList.contains("hidden");
      if (typeof global.showDirectoryPicker === "function") {
        try {
          const handle = await global.showDirectoryPicker({
            mode: isExportModalOpen ? "readwrite" : "read",
          });
          const key = `mem://${handle.name}`;
          dirHandlesByPath.set(key, handle);
          if (!isExportModalOpen) {
            const files = await collectDirHandleFiles(handle);
            vfsFolders.set(key, { name: handle.name, dirHandle: handle, files });
          }
          return key;
        } catch (err) {
          if (err?.name === "AbortError") return null;
        }
      }
      if (isExportModalOpen) {
        return "download://export";
      }
      const picked = await pickFilesFallback({ directory: true });
      if (!picked?.length) return null;
      return registerFileList(picked, "folder");
    }

    const accept = (opts.filters || [])
      .flatMap(f => (f.extensions || []).map(e => `.${e}`))
      .join(",");
    const picked = await pickFilesFallback({ directory: false, accept, multiple: Boolean(opts.multiple) });
    if (!picked?.length) return null;
    const file = picked[0];
    const key = `preset://${file.name}`;
    vfsFolders.set(key, { name: file.name, singleText: await file.text() });
    return key;
  }

  async function dialogSave(opts = {}) {
    return `preset-save://${opts.defaultPath || "export.json"}`;
  }

  function triggerBrowserDownload(filename, bytes, mime = "application/octet-stream") {
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function findVfsEntry(pathStr) {
    const norm = normPath(pathStr);
    const slash = norm.indexOf("/", "mem://".length);
    if (norm.startsWith("mem://") && slash > 0) {
      const folderKey = norm.slice(0, slash);
      const rel = norm.slice(slash + 1);
      const folder = vfsFolders.get(folderKey);
      if (folder?.files?.has(rel)) return { folderKey, folder, entry: folder.files.get(rel) };
    }
    return null;
  }

  function resolveRelativeVfs(folderKey, baseDir, name) {
    const folder = vfsFolders.get(folderKey);
    if (!folder?.files) return null;
    const target = baseDir ? normPath(`${baseDir}/${name}`) : normPath(name);
    if (folder.files.has(target)) return folder.files.get(target);
    const tail = normPath(name).split("/").pop();
    for (const [rel, entry] of folder.files.entries()) {
      if (rel === name || rel.endsWith(`/${tail}`) || rel === tail) return entry;
    }
    return null;
  }

  // ── Atlas Parser & Renderer (3.8 & 4.3) ─────────────────────────────────────

  function detectAtlasVersion(text) {
    for (const raw of String(text || "").split(/\r?\n/)) {
      const trimmed = raw.trim();
      const colon = trimmed.indexOf(":");
      if (colon > 0) {
        const k = trimmed.slice(0, colon).trim();
        if (k === "bounds" || k === "offsets" || k === "pma") return "4.3";
        if (k === "xy" || k === "orig" || k === "offset") return "3.8";
      }
    }
    return "3.8";
  }

  function parseAtlasText(text) {
    const version = detectAtlasVersion(text);
    const pages = [];
    let curPage = null;
    let curRegion = null;
    const regionMap = new Map();

    const finishRegion = () => {
      if (curPage && curRegion) {
        curPage.regions.push(curRegion);
        if (!regionMap.has(curRegion.name)) {
          regionMap.set(curRegion.name, { pageIndex: pages.length, region: curRegion });
        }
        curRegion = null;
      }
    };
    const finishPage = () => {
      finishRegion();
      if (curPage) {
        pages.push(curPage);
        curPage = null;
      }
    };

    const numList = s => s.split(",").map(v => parseInt(v.trim(), 10) || 0);

    for (const raw of String(text || "").split(/\r?\n/)) {
      const trimmed = raw.trim();
      if (!trimmed) {
        finishPage();
        continue;
      }
      const isIndented = raw.startsWith(" ") || raw.startsWith("\t");
      const colon = trimmed.indexOf(":");

      if (!curPage) {
        curPage = {
          image: trimmed,
          width: 0,
          height: 0,
          format: "RGBA8888",
          filter: ["Linear", "Linear"],
          repeat: "none",
          pma: false,
          scale: null,
          regions: [],
        };
        continue;
      }

      if (!isIndented) {
        if (colon > 0 && !curPage.regions.length && !curRegion) {
          const k = trimmed.slice(0, colon).trim();
          const v = trimmed.slice(colon + 1).trim();
          if (k === "size") {
            const [w, h] = numList(v);
            curPage.width = w;
            curPage.height = h;
          } else if (k === "format") curPage.format = v;
          else if (k === "filter") curPage.filter = v.split(",").map(s => s.trim());
          else if (k === "repeat") curPage.repeat = v;
          else if (k === "pma") curPage.pma = v.toLowerCase() === "true";
          else if (k === "scale") curPage.scale = parseFloat(v) || null;
          continue;
        }
        if (colon < 0 && !trimmed.includes(",")) {
          // New page without blank line if current line ends in .png
          if (trimmed.toLowerCase().endsWith(".png") && curPage.regions.length > 0) {
            finishPage();
            curPage = {
              image: trimmed,
              width: 0,
              height: 0,
              format: "RGBA8888",
              filter: ["Linear", "Linear"],
              repeat: "none",
              pma: false,
              scale: null,
              regions: [],
            };
          } else {
            finishRegion();
            curRegion = {
              name: trimmed,
              rotate: 0,
              x: 0,
              y: 0,
              width: 0,
              height: 0,
              origWidth: 0,
              origHeight: 0,
              offsetX: 0,
              offsetY: 0,
              index: -1,
              splits: null,
              pads: null,
            };
          }
          continue;
        }
      }

      if (curRegion && colon > 0) {
        const k = trimmed.slice(0, colon).trim();
        const v = trimmed.slice(colon + 1).trim();
        if (k === "rotate") {
          const lo = v.toLowerCase();
          curRegion.rotate = lo === "true" ? 90 : lo === "false" ? 0 : (parseInt(lo, 10) || 0);
        } else if (k === "bounds") {
          const [x, y, w, h] = numList(v);
          curRegion.x = x;
          curRegion.y = y;
          curRegion.width = w;
          curRegion.height = h;
        } else if (k === "offsets") {
          const [ox, oy, ow, oh] = numList(v);
          curRegion.offsetX = ox;
          curRegion.offsetY = oy;
          curRegion.origWidth = ow;
          curRegion.origHeight = oh;
        } else if (k === "xy") {
          const [x, y] = numList(v);
          curRegion.x = x;
          curRegion.y = y;
        } else if (k === "size") {
          const [w, h] = numList(v);
          curRegion.width = w;
          curRegion.height = h;
        } else if (k === "orig") {
          const [ow, oh] = numList(v);
          curRegion.origWidth = ow;
          curRegion.origHeight = oh;
        } else if (k === "offset") {
          const [ox, oy] = numList(v);
          curRegion.offsetX = ox;
          curRegion.offsetY = oy;
        } else if (k === "split") {
          curRegion.splits = numList(v);
        } else if (k === "pad") {
          curRegion.pads = numList(v);
        } else if (k === "index") {
          curRegion.index = parseInt(v, 10);
        }
      }
    }
    finishPage();
    return { version, pages, regionMap };
  }

  function renderAtlasText(doc, targetVer) {
    const out = [];
    for (let pi = 0; pi < doc.pages.length; pi += 1) {
      const p = doc.pages[pi];
      if (pi > 0) out.push("");
      out.push(p.image);
      out.push(`size: ${p.width}, ${p.height}`);
      out.push(`filter: ${p.filter[0] || "Linear"}, ${p.filter[1] || "Linear"}`);
      if (targetVer === "4.3") {
        if (p.format && p.format !== "RGBA8888") out.push(`format: ${p.format}`);
        if (p.repeat && p.repeat !== "none") out.push(`repeat: ${p.repeat}`);
        if (p.pma) out.push("pma: true");
        if (p.scale && Math.abs(p.scale - 1) > 1e-6) out.push(`scale: ${p.scale}`);
        for (const r of p.regions) {
          out.push(r.name);
          if (r.rotate) out.push(`  rotate: ${r.rotate}`);
          out.push(`  bounds: ${r.x}, ${r.y}, ${r.width}, ${r.height}`);
          if (r.splits) out.push(`  split: ${r.splits.join(", ")}`);
          if (r.pads) out.push(`  pad: ${r.pads.join(", ")}`);
          const ow = r.origWidth || r.width;
          const oh = r.origHeight || r.height;
          if (r.offsetX || r.offsetY || ow !== r.width || oh !== r.height) {
            out.push(`  offsets: ${r.offsetX}, ${r.offsetY}, ${ow}, ${oh}`);
          }
          if (r.index >= 0) out.push(`  index: ${r.index}`);
        }
      } else {
        out.push(`format: ${p.format || "RGBA8888"}`);
        out.push(`repeat: ${p.repeat || "none"}`);
        if (p.scale && Math.abs(p.scale - 1) > 1e-6) out.push(`scale: ${p.scale}`);
        for (const r of p.regions) {
          out.push(r.name);
          const rotVal = r.rotate === 90 ? "true" : r.rotate === 0 ? "false" : String(r.rotate);
          out.push(`  rotate: ${rotVal}`);
          out.push(`  xy: ${r.x}, ${r.y}`);
          out.push(`  size: ${r.width}, ${r.height}`);
          if (r.splits) out.push(`  split: ${r.splits.join(", ")}`);
          if (r.pads) out.push(`  pad: ${r.pads.join(", ")}`);
          out.push(`  orig: ${r.origWidth || r.width}, ${r.origHeight || r.height}`);
          out.push(`  offset: ${r.offsetX}, ${r.offsetY}`);
          out.push(`  index: ${r.index}`);
        }
      }
    }
    return `${out.join("\n")}\n`;
  }

  // ── Binary .skel Reader/Writer Helpers (4.3 & 3.8) ──────────────────────────

  class BinReader {
    constructor(bytes) {
      this.b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      this.dv = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength);
      this.pos = 0;
      this.strings = [];
    }
    u8() { return this.b[this.pos++]; }
    s8() { const v = this.dv.getInt8(this.pos); this.pos += 1; return v; }
    bool() { return this.u8() !== 0; }
    i16() { const v = this.dv.getInt16(this.pos, false); this.pos += 2; return v; }
    u16() { const v = this.dv.getUint16(this.pos, false); this.pos += 2; return v; }
    i32() { const v = this.dv.getInt32(this.pos, false); this.pos += 4; return v; }
    f32() { const v = this.dv.getFloat32(this.pos, false); this.pos += 4; return v; }
    bytes(n) { const s = this.b.subarray(this.pos, this.pos + n); this.pos += n; return s; }
    varint(opt = true) {
      let r = 0, shift = 0;
      for (let i = 0; i < 5; i++) {
        const b = this.u8();
        r |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      return opt ? (r >>> 0) : ((r >>> 1) ^ -(r & 1));
    }
    str() {
      const len = this.varint(true);
      if (len === 0) return null;
      if (len === 1) return "";
      const sl = this.bytes(len - 1);
      return new TextDecoder("utf-8").decode(sl);
    }
    strRef() {
      const idx = this.varint(true);
      return idx === 0 ? null : (this.strings[idx - 1] ?? "");
    }
    rgbaHex() {
      const r = this.u8(), g = this.u8(), b = this.u8(), a = this.u8();
      return [r, g, b, a].map(x => x.toString(16).padStart(2, "0")).join("");
    }
    f32Array(n) {
      const out = [];
      for (let i = 0; i < n; i++) out.push(Math.round(this.f32() * 1e6) / 1e6);
      return out;
    }
    varintArray(n) {
      const out = [];
      for (let i = 0; i < n; i++) out.push(this.varint(true));
      return out;
    }
  }

  class BinWriter {
    constructor() {
      this.buf = new Uint8Array(16384);
      this.dv = new DataView(this.buf.buffer);
      this.pos = 0;
      this.strMap = new Map();
      this.strings = [];
    }
    grow(n) {
      if (this.pos + n <= this.buf.length) return;
      let next = this.buf.length * 2;
      while (next < this.pos + n) next *= 2;
      const nb = new Uint8Array(next);
      nb.set(this.buf.subarray(0, this.pos));
      this.buf = nb;
      this.dv = new DataView(this.buf.buffer);
    }
    u8(v) { this.grow(1); this.buf[this.pos++] = v & 255; }
    s8(v) { this.grow(1); this.dv.setInt8(this.pos, v); this.pos += 1; }
    bool(v) { this.u8(v ? 1 : 0); }
    i16(v) { this.grow(2); this.dv.setInt16(this.pos, v, false); this.pos += 2; }
    u16(v) { this.grow(2); this.dv.setUint16(this.pos, v, false); this.pos += 2; }
    i32(v) { this.grow(4); this.dv.setInt32(this.pos, v, false); this.pos += 4; }
    f32(v) { this.grow(4); this.dv.setFloat32(this.pos, Number(v) || 0, false); this.pos += 4; }
    raw(arr) { this.grow(arr.length); this.buf.set(arr, this.pos); this.pos += arr.length; }
    varint(val, opt = true) {
      let v = opt ? (val >>> 0) : (((val << 1) ^ (val >> 31)) >>> 0);
      while (true) {
        if ((v & ~0x7f) === 0) { this.u8(v); break; }
        this.u8((v & 0x7f) | 0x80);
        v >>>= 7;
      }
    }
    str(s) {
      if (s === null || s === undefined) { this.u8(0); return; }
      if (s === "") { this.u8(1); return; }
      const enc = new TextEncoder().encode(String(s));
      this.varint(enc.length + 1, true);
      this.raw(enc);
    }
    intern(s) {
      if (s === null || s === undefined) return 0;
      const key = String(s);
      if (this.strMap.has(key)) return this.strMap.get(key);
      const id = this.strings.length + 1;
      this.strings.push(key);
      this.strMap.set(key, id);
      return id;
    }
    strRef(s) { this.varint(s === null || s === undefined ? 0 : this.intern(s), true); }
    rgba(hex, defHex = "ffffffff") {
      const clean = (hex || defHex).replace(/^#/, "");
      const norm = clean.length === 6 ? `${clean}ff` : clean.padEnd(8, "f");
      for (let i = 0; i < 8; i += 2) this.u8(parseInt(norm.slice(i, i + 2), 16) || 0);
    }
    finish() { return this.buf.slice(0, this.pos); }
  }

  function b64ToBytes8(b64) {
    try {
      const bin = atob(String(b64 || "").replace(/-/g, "+").replace(/_/g, "/"));
      const out = new Uint8Array(8);
      for (let i = 0; i < Math.min(8, bin.length); i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (_) {
      return new Uint8Array(8);
    }
  }

  function bytes8ToB64(bytes) {
    let s = "";
    for (let i = 0; i < 8; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/=+$/, "");
  }

  function detectSkelVersionBytes(bytes) {
    if (bytes.length > 10) {
      let p = 8;
      let len = 0, shift = 0;
      for (let i = 0; i < 5 && p < bytes.length; i++) {
        const b = bytes[p++];
        len |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      if (len >= 4 && len <= 20 && p + len - 1 <= bytes.length) {
        const ver = new TextDecoder("utf-8").decode(bytes.subarray(p, p + len - 1));
        if (ver.startsWith("4.")) return { version: "4.3", raw: ver };
      }
    }
    const r = new BinReader(bytes);
    r.str();
    const ver3 = r.str();
    if (ver3 && ver3.startsWith("3.")) return { version: "3.8", raw: ver3 };
    return { version: "3.8", raw: ver3 || "3.8.75" };
  }

  const INHERIT_NAMES = ["normal", "onlyTranslation", "noRotationOrReflection", "noScale", "noScaleOrReflection"];
  const BLEND_NAMES = ["normal", "additive", "multiply", "screen"];
  const POS_MODES = ["fixed", "percent"];
  const SPC_MODES = ["length", "fixed", "percent", "proportional"];
  const ROT_MODES = ["tangent", "chain", "chainScale"];

  function roundF(v) {
    return Math.round(v * 1e6) / 1e6;
  }

  function read43Vertices(r, weighted) {
    const vc = r.varint(true);
    if (!weighted) return { vc, verts: r.f32Array(vc * 2) };
    r.varint(true); // total bones/weights entry count
    const out = [];
    for (let vi = 0; vi < vc; vi++) {
      const bc = r.varint(true);
      out.push(bc);
      for (let i = 0; i < bc; i++) {
        out.push(r.varint(true), roundF(r.f32()), roundF(r.f32()), roundF(r.f32()));
      }
    }
    return { vc, verts: out };
  }

  function apply43Curve(r, frames, prevFrameIdx, curveDims) {
    const ctype = r.u8();
    if (ctype === 1) {
      frames[prevFrameIdx].curve = "stepped";
    } else if (ctype === 2) {
      const arr = [];
      for (let i = 0; i < 4 * curveDims; i++) arr.push(roundF(r.f32()));
      frames[prevFrameIdx].curve = arr;
    }
  }

  function read43SkelToJson(bytes) {
    const TR_PROP_NAMES = ["rotate", "x", "y", "scaleX", "scaleY", "shearY"];
    const TR_OFF_NAMES = ["rotation", "x", "y", "scaleX", "scaleY", "shearY"];
    const TR_MIX_NAMES = ["mixRotate", "mixX", "mixY", "mixScaleX", "mixScaleY", "mixShearY"];
    const PHYS_NAMES = ["x", "y", "rotate", "scaleX", "shearX", "limit"];
    const PHYS_GKEYS = ["inertiaGlobal", "strengthGlobal", "dampingGlobal", "massGlobal", "windGlobal", "gravityGlobal", "mixGlobal"];
    const PHYS_TL_NAMES = ["inertia", "strength", "damping", "mass", "wind", "gravity", "mix", "reset"];

    const r = new BinReader(bytes);
    const hash = bytes8ToB64(r.bytes(8));
    const spineVer = r.str() || "4.3.26";
    const sx = roundF(r.f32()), sy = roundF(r.f32()), sw = roundF(r.f32()), sh = roundF(r.f32()), refScale = roundF(r.f32());
    const noness = r.bool();
    const skeleton = { hash, spine: spineVer, x: sx, y: sy, width: sw, height: sh };
    if (Math.abs(refScale - 100) > 1e-4) skeleton.referenceScale = refScale;
    if (noness) {
      const fps = roundF(r.f32());
      const images = r.str();
      const audio = r.str();
      if (Math.abs(fps - 30) > 1e-4) skeleton.fps = fps;
      if (images) skeleton.images = images;
      skeleton.audio = audio ?? null;
    }

    const strCount = r.varint(true);
    r.strings = [];
    for (let i = 0; i < strCount; i++) r.strings.push(r.str() || "");

    const boneCount = r.varint(true);
    const boneNames = [];
    const bones = [];
    for (let i = 0; i < boneCount; i++) {
      const name = r.str() || "";
      const pIdx = i > 0 ? r.varint(true) : null;
      const rot = r.f32(), x = r.f32(), y = r.f32(), scx = r.f32(), scy = r.f32(), shx = r.f32(), shy = r.f32();
      const inherit = r.u8();
      const length = r.f32();
      const skin = r.bool();
      let color = null, icon = null, visible = true;
      if (noness) {
        color = r.rgbaHex();
        icon = r.str();
        r.f32(); r.f32();
        visible = r.bool();
      }
      const b = { name };
      if (pIdx !== null && boneNames[pIdx]) b.parent = boneNames[pIdx];
      if (Math.abs(length) > 1e-6) b.length = roundF(length);
      if (Math.abs(rot) > 1e-6) b.rotation = roundF(rot);
      if (Math.abs(x) > 1e-6) b.x = roundF(x);
      if (Math.abs(y) > 1e-6) b.y = roundF(y);
      if (Math.abs(scx - 1) > 1e-6) b.scaleX = roundF(scx);
      if (Math.abs(scy - 1) > 1e-6) b.scaleY = roundF(scy);
      if (Math.abs(shx) > 1e-6) b.shearX = roundF(shx);
      if (Math.abs(shy) > 1e-6) b.shearY = roundF(shy);
      if (inherit > 0 && INHERIT_NAMES[inherit]) b.inherit = INHERIT_NAMES[inherit];
      if (skin) b.skin = true;
      if (color && color !== "9b9b9bff") b.color = color;
      if (icon) b.icon = icon;
      if (!visible) b.visible = false;
      boneNames.push(name);
      bones.push(b);
    }

    const slotCount = r.varint(true);
    const slotNames = [];
    const slots = [];
    for (let i = 0; i < slotCount; i++) {
      const name = r.str() || "";
      const bi = r.varint(true);
      const col = r.rgbaHex();
      const dark = r.rgbaHex();
      const att = r.strRef();
      const blend = r.varint(true);
      const vis = noness ? r.bool() : true;
      const sl = { name, bone: boneNames[bi] || "" };
      if (col !== "ffffffff") sl.color = col;
      if (dark !== "ffffffff") sl.dark = dark.slice(0, 6);
      if (att !== null) sl.attachment = att;
      if (blend > 0 && BLEND_NAMES[blend]) sl.blend = BLEND_NAMES[blend];
      if (!vis) sl.visible = false;
      slotNames.push(name);
      slots.push(sl);
    }

    const conCount = r.varint(true);
    const conNames = [];
    const constraints = [];
    for (let i = 0; i < conCount; i++) {
      const name = r.str() || "";
      const ctype = r.u8();
      const obj = { type: ["ik", "path", "transform", "physics"][ctype] || "ik", name };
      if (ctype === 0) {
        const nb = r.varint(true);
        obj.bones = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
        obj.target = boneNames[r.varint(true)];
        const fl = r.u8();
        if (fl & 0x01) obj.skin = true;
        if (fl & 0x02) obj.uniform = true;
        if (fl & 0x04) obj.bendPositive = false;
        if (fl & 0x08) obj.compress = true;
        if (fl & 0x10) obj.stretch = true;
        const mix = (fl & 0x20) ? 1 : (fl & 0x40) ? 0 : roundF(r.f32());
        if (Math.abs(mix - 1) > 1e-6) obj.mix = mix;
        if (fl & 0x80) {
          const soft = roundF(r.f32());
          if (Math.abs(soft) > 1e-6) obj.softness = soft;
        }
      } else if (ctype === 1) {
        const nb = r.varint(true);
        obj.bones = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
        obj.slot = slotNames[r.varint(true)];
        const fl = r.u8();
        if (fl & 0x01) obj.skin = true;
        if (((fl >> 1) & 1) === 0) obj.positionMode = "fixed";
        const sm = SPC_MODES[(fl >> 2) & 3];
        if (sm && sm !== "length") obj.spacingMode = sm;
        const rm = ROT_MODES[(fl >> 4) & 3];
        if (rm && rm !== "tangent") obj.rotateMode = rm;
        if (fl & 0x40) obj.rotation = roundF(r.f32());
        const pos = roundF(r.f32()), spc = roundF(r.f32()), mrot = roundF(r.f32()), mx = roundF(r.f32()), my = roundF(r.f32());
        if (Math.abs(pos) > 1e-6) obj.position = pos;
        if (Math.abs(spc) > 1e-6) obj.spacing = spc;
        if (Math.abs(mrot - 1) > 1e-6) obj.mixRotate = mrot;
        if (Math.abs(mx - 1) > 1e-6) obj.mixX = mx;
        if (Math.abs(my - 1) > 1e-6) obj.mixY = my;
      } else if (ctype === 2) {
        const nb = r.varint(true);
        obj.bones = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
        obj.source = boneNames[r.varint(true)];
        const fl = r.u8();
        if (fl & 0x01) obj.skin = true;
        if (fl & 0x02) obj.localSource = true;
        if (fl & 0x04) obj.localTarget = true;
        if (fl & 0x08) obj.additive = true;
        if (fl & 0x10) obj.clamp = true;
        const pcount = fl >> 5;
        const props = {};
        const activeProps = [false, false, false, false, false, false];
        for (let p = 0; p < pcount; p++) {
          const fromId = r.u8();
          const fromOff = roundF(r.f32());
          const tc = r.varint(true);
          const toObj = {};
          for (let t = 0; t < tc; t++) {
            const toId = r.u8();
            const toOff = roundF(r.f32()), tmax = roundF(r.f32()), tscale = roundF(r.f32());
            const tname = TR_PROP_NAMES[toId] || "rotate";
            const oneTo = {};
            if (Math.abs(toOff) > 1e-6) oneTo.offset = toOff;
            if (Math.abs(tmax - 1) > 1e-6) oneTo.max = tmax;
            if (Math.abs(tscale - 1) > 1e-6) oneTo.scale = tscale;
            toObj[tname] = oneTo;
          }
          const fname = TR_PROP_NAMES[fromId] || "rotate";
          if (fromId < 6) activeProps[fromId] = true;
          const oneFrom = {};
          if (Math.abs(fromOff) > 1e-6) oneFrom.offset = fromOff;
          oneFrom.to = toObj;
          props[fname] = oneFrom;
        }
        const offMask = r.u8();
        for (let b = 0; b < 6; b++) {
          if (offMask & (1 << b)) {
            const v = roundF(r.f32());
            if (Math.abs(v) > 1e-6) obj[TR_OFF_NAMES[b]] = v;
          }
        }
        if (Object.keys(props).length) obj.properties = props;
        const mixMask = r.u8();
        for (let b = 0; b < 6; b++) {
          if (mixMask & (1 << b)) {
            const v = roundF(r.f32());
            if (Math.abs(v - 1) > 1e-6) obj[TR_MIX_NAMES[b]] = v;
          } else if (activeProps[b]) {
            obj[TR_MIX_NAMES[b]] = 0;
          }
        }
      } else if (ctype === 3) {
        obj.bone = boneNames[r.varint(true)];
        const fl = r.u8();
        if (fl & 0x01) obj.skin = true;
        for (let b = 0; b < PHYS_NAMES.length; b++) {
          if (fl & (1 << (b + 1))) obj[PHYS_NAMES[b]] = roundF(r.f32());
        }
        const step = r.u8();
        if (step !== 60 && step > 0) obj.fps = step;
        const inertia = roundF(r.f32()), strength = roundF(r.f32()), damping = roundF(r.f32());
        const mass = (fl & 0x80) ? roundF(r.f32()) : 1;
        const wind = roundF(r.f32()), gravity = roundF(r.f32());
        const fl2 = r.u8();
        const mix = (fl2 & 0x80) ? roundF(r.f32()) : 1;
        if (Math.abs(inertia - 0.5) > 1e-6) obj.inertia = inertia;
        if (Math.abs(strength - 100) > 1e-4) obj.strength = strength;
        if (Math.abs(damping - 0.85) > 1e-4) obj.damping = damping;
        if (Math.abs(mass - 1) > 1e-6) obj.mass = mass;
        if (Math.abs(wind) > 1e-6) obj.wind = wind;
        if (Math.abs(gravity) > 1e-6) obj.gravity = gravity;
        if (Math.abs(mix - 1) > 1e-6) obj.mix = mix;
        for (let b = 0; b < PHYS_GKEYS.length; b++) {
          if (fl2 & (1 << b)) obj[PHYS_GKEYS[b]] = true;
        }
      }
      conNames.push(name);
      constraints.push(obj);
    }

    const skinNames = ["default"];
    const readSkinAttachments = skinObj => {
      const sc = r.varint(true);
      const atts = {};
      for (let i = 0; i < sc; i++) {
        const sname = slotNames[r.varint(true)] || "";
        const ac = r.varint(true);
        const slotAtts = {};
        for (let j = 0; j < ac; j++) {
          const attKey = r.strRef() || "";
          const fl = r.u8();
          const atype = fl & 0x07;
          const attName = (fl & 0x08) ? (r.strRef() || attKey) : attKey;
          const att = {};
          if (attName !== attKey) att.name = attName;
          const weighted = (fl & 0x80) !== 0;
          if (atype === 0) {
            const path = (fl & 0x10) ? r.strRef() : null;
            if (path && path !== attName) att.path = path;
            if (fl & 0x20) { const c = r.rgbaHex(); if (c !== "ffffffff") att.color = c; }
            if (fl & 0x40) att.sequence = { count: r.varint(true), start: r.varint(true), digits: r.varint(true), setupIndex: r.varint(true) };
            const rot = (fl & 0x80) ? r.f32() : 0;
            const x = r.f32(), y = r.f32(), scx = r.f32(), scy = r.f32(), w = r.f32(), h = r.f32();
            if (Math.abs(x) > 1e-6) att.x = roundF(x);
            if (Math.abs(y) > 1e-6) att.y = roundF(y);
            if (Math.abs(scx - 1) > 1e-6) att.scaleX = roundF(scx);
            if (Math.abs(scy - 1) > 1e-6) att.scaleY = roundF(scy);
            if (Math.abs(rot) > 1e-6) att.rotation = roundF(rot);
            att.width = roundF(w);
            att.height = roundF(h);
          } else if (atype === 1) {
            att.type = "boundingbox";
            const col1 = (fl & 0x20) ? r.rgbaHex() : null;
            const { vc, verts } = read43Vertices(r, weighted);
            const col2 = (noness && !(fl & 0x20)) ? r.rgbaHex() : null;
            att.vertexCount = vc;
            att.vertices = verts;
            const c = col1 || col2;
            if (c && c !== "ffffffff" && c !== "60f000ff") att.color = c;
          } else if (atype === 2) {
            att.type = "mesh";
            if (fl & 0x10) { const p = r.strRef(); if (p && p !== attName) att.path = p; }
            if (fl & 0x20) { const c = r.rgbaHex(); if (c !== "ffffffff") att.color = c; }
            const hull = r.varint(true);
            const { vc, verts } = read43Vertices(r, weighted);
            att.uvs = r.f32Array(vc * 2);
            const tc = Math.max(0, vc * 2 - hull - 2) * 3;
            att.triangles = r.varintArray(tc);
            const seqFlag = r.u8();
            if (seqFlag) att.sequence = { count: r.varint(true), start: r.varint(true), digits: r.varint(true), setupIndex: r.varint(true) };
            const edges = r.varintArray(r.varint(true));
            att.vertices = verts;
            att.hull = hull;
            if (edges.length) att.edges = edges;
            if (noness) {
              att.width = roundF(r.f32());
              att.height = roundF(r.f32());
            }
          } else if (atype === 3) {
            att.type = "linkedmesh";
            if (fl & 0x10) { const p = r.strRef(); if (p && p !== attName) att.path = p; }
            if (fl & 0x20) { const c = r.rgbaHex(); if (c !== "ffffffff") att.color = c; }
            att.skin = skinNames[r.varint(true)] || "default";
            att.source = r.strRef() || "";
            if (!(fl & 0x80)) att.timelines = false;
            if (fl & 0x40) att.sequence = { count: r.varint(true), start: r.varint(true), digits: r.varint(true), setupIndex: r.varint(true) };
            if (noness) { att.width = roundF(r.f32()); att.height = roundF(r.f32()); }
          } else if (atype === 4) {
            att.type = "path";
            if (fl & 0x10) att.closed = true;
            if (!(fl & 0x20)) att.constantSpeed = false;
            const { vc, verts } = read43Vertices(r, weighted);
            att.lengths = r.f32Array(Math.floor(vc / 3));
            att.vertexCount = vc;
            att.vertices = verts;
            if (noness) { const c = r.rgbaHex(); if (c !== "ff7f00ff") att.color = c; }
          } else if (atype === 5) {
            att.type = "point";
            const rot = r.f32(), x = r.f32(), y = r.f32();
            if (Math.abs(x) > 1e-6) att.x = roundF(x);
            if (Math.abs(y) > 1e-6) att.y = roundF(y);
            if (Math.abs(rot) > 1e-6) att.rotation = roundF(rot);
            if (noness) { const c = r.rgbaHex(); if (c !== "f1f100ff") att.color = c; }
          } else if (atype === 6) {
            att.type = "clipping";
            att.end = slotNames[r.varint(true)];
            const { vc, verts } = read43Vertices(r, weighted);
            att.vertexCount = vc;
            att.vertices = verts;
            if (noness) att.color = r.rgbaHex();
          }
          slotAtts[attKey] = att;
        }
        atts[sname] = slotAtts;
      }
      if (Object.keys(atts).length) skinObj.attachments = atts;
    };

    const skins = [];
    const defSkin = { name: "default" };
    readSkinAttachments(defSkin);
    skins.push(defSkin);
    const extraSkinCount = r.varint(true);
    for (let i = 0; i < extraSkinCount; i++) {
      const sname = r.str() || "";
      skinNames.push(sname);
      const skObj = { name: sname };
      if (noness) {
        const col = r.rgbaHex();
        if (col !== "9b9b9bff") skObj.color = col;
      }
      const nb = r.varint(true);
      if (nb > 0) skObj.bones = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
      const nc = r.varint(true);
      if (nc > 0) skObj.constraints = Array.from({ length: nc }, () => conNames[r.varint(true)]);
      readSkinAttachments(skObj);
      skins.push(skObj);
    }

    const evCount = r.varint(true);
    const evNames = [];
    const evHasAudio = [];
    const events = {};
    for (let i = 0; i < evCount; i++) {
      const name = r.str() || "";
      evNames.push(name);
      const ev = {};
      const iv = r.varint(false);
      const fv = r.f32();
      const sv = r.str();
      const ap = r.str();
      if (iv) ev.int = iv;
      if (Math.abs(fv) > 1e-6) ev.float = roundF(fv);
      if (sv) ev.string = sv;
      if (ap) {
        ev.audio = ap;
        ev.volume = roundF(r.f32());
        ev.balance = roundF(r.f32());
        evHasAudio.push(true);
      } else {
        evHasAudio.push(false);
      }
      events[name] = ev;
    }

    const animCount = r.varint(true);
    const animations = {};
    for (let ai = 0; ai < animCount; ai++) {
      const animName = r.str() || "";
      r.varint(true); // num_timelines
      const anim = {};

      // Slots timelines
      const slTlCount = r.varint(true);
      if (slTlCount > 0) {
        anim.slots = {};
        for (let si = 0; si < slTlCount; si++) {
          const sname = slotNames[r.varint(true)];
          const tc = r.varint(true);
          const slMap = {};
          for (let ti = 0; ti < tc; ti++) {
            const tt = r.u8();
            const fc = r.varint(true);
            const frames = [];
            if (tt === 0) {
              for (let fi = 0; fi < fc; fi++) {
                frames.push({ time: roundF(r.f32()), name: r.strRef() });
              }
              slMap.attachment = frames;
            } else if (tt === 1) {
              r.varint(true);
              for (let fi = 0; fi < fc; fi++) {
                frames.push({ time: roundF(r.f32()), color: r.rgbaHex() });
                if (fi > 0) apply43Curve(r, frames, fi - 1, 4);
              }
              slMap.rgba = frames;
            } else if (tt === 2) {
              r.varint(true);
              for (let fi = 0; fi < fc; fi++) {
                const t = roundF(r.f32());
                const rb = r.u8(), gb = r.u8(), bb = r.u8();
                frames.push({ time: t, color: [rb, gb, bb].map(x => x.toString(16).padStart(2, "0")).join("") });
                if (fi > 0) apply43Curve(r, frames, fi - 1, 3);
              }
              slMap.rgb = frames;
            } else if (tt === 3) {
              r.varint(true);
              for (let fi = 0; fi < fc; fi++) {
                const t = roundF(r.f32());
                const light = r.rgbaHex();
                const dark = [r.u8(), r.u8(), r.u8()].map(x => x.toString(16).padStart(2, "0")).join("");
                frames.push({ time: t, light, dark });
                if (fi > 0) apply43Curve(r, frames, fi - 1, 7);
              }
              slMap.rgba2 = frames;
            } else if (tt === 4) {
              r.varint(true);
              for (let fi = 0; fi < fc; fi++) {
                const t = roundF(r.f32());
                const light = [r.u8(), r.u8(), r.u8()].map(x => x.toString(16).padStart(2, "0")).join("");
                const dark = [r.u8(), r.u8(), r.u8()].map(x => x.toString(16).padStart(2, "0")).join("");
                frames.push({ time: t, light, dark });
                if (fi > 0) apply43Curve(r, frames, fi - 1, 6);
              }
              slMap.rgb2 = frames;
            } else if (tt === 5) {
              r.varint(true);
              for (let fi = 0; fi < fc; fi++) {
                frames.push({ time: roundF(r.f32()), value: roundF(r.u8() / 255) });
                if (fi > 0) apply43Curve(r, frames, fi - 1, 1);
              }
              slMap.alpha = frames;
            } else if (tt === 6) {
              const sc = r.varint(true);
              for (let fi = 0; fi < sc; fi++) {
                const t = roundF(r.f32());
                const m = r.u8();
                const fr = { time: t };
                if (m === 0) fr.mode = "stop";
                else if (m === 1) fr.mode = "start";
                else if (m === 2) fr.mode = "loop";
                else if (m === 3) fr.mode = "pingpong";
                else if (m === 4) fr.mode = "once";
                else if (m === 5) fr.mode = "loopReverse";
                else if (m === 6) fr.mode = "pingpongReverse";
                frames.push(fr);
              }
              slMap.sequence = frames;
            }
          }
          anim.slots[sname] = slMap;
        }
      }

      // Bones timelines
      const bTlCount = r.varint(true);
      if (bTlCount > 0) {
        anim.bones = {};
        for (let bi = 0; bi < bTlCount; bi++) {
          const bname = boneNames[r.varint(true)];
          const tc = r.varint(true);
          const bMap = {};
          for (let ti = 0; ti < tc; ti++) {
            const tt = r.u8();
            const fc = r.varint(true);
            const frames = [];
            if (tt === 10) {
              for (let fi = 0; fi < fc; fi++) {
                const t = roundF(r.f32()), inh = INHERIT_NAMES[r.u8()] || "normal";
                const fr = { inherit: inh };
                if (Math.abs(t) > 1e-6) fr.time = t;
                frames.push(fr);
              }
              bMap.inherit = frames;
              continue;
            }
            r.varint(true); // bezier count
            const specs = [
              ["rotate", 1, 0],
              ["translate", 2, 0],
              ["translatex", 1, 0],
              ["translatey", 1, 0],
              ["scale", 2, 1],
              ["scalex", 1, 1],
              ["scaley", 1, 1],
              ["shear", 2, 0],
              ["shearx", 1, 0],
              ["sheary", 1, 0],
            ];
            const [pname, dims, defVal] = specs[tt] || ["rotate", 1, 0];
            for (let fi = 0; fi < fc; fi++) {
              const t = roundF(r.f32());
              const fr = {};
              if (Math.abs(t) > 1e-6) fr.time = t;
              if (dims === 2) {
                const vx = roundF(r.f32()), vy = roundF(r.f32());
                if (Math.abs(vx - defVal) > 1e-6) fr.x = vx;
                if (Math.abs(vy - defVal) > 1e-6) fr.y = vy;
              } else {
                const v = roundF(r.f32());
                if (Math.abs(v - defVal) > 1e-6) fr.value = v;
              }
              if (fi > 0) apply43Curve(r, frames, fi - 1, dims);
              frames.push(fr);
            }
            bMap[pname] = frames;
          }
          anim.bones[bname] = bMap;
        }
      }

      // IK timelines
      const ikTl = r.varint(true);
      if (ikTl > 0) {
        anim.ik = {};
        for (let i = 0; i < ikTl; i++) {
          const cname = conNames[r.varint(true)];
          const fc = r.varint(true);
          r.varint(true);
          const frames = [];
          for (let fi = 0; fi < fc; fi++) {
            const fl = r.u8();
            const t = roundF(r.f32());
            const mBits = fl & 3;
            const mix = mBits === 1 ? 1 : mBits === 2 ? 0 : mBits === 3 ? roundF(r.f32()) : 1;
            const soft = (fl & 4) ? roundF(r.f32()) : 0;
            if (fi > 0) {
              const ctype = fl >> 6;
              if (ctype === 1) frames[fi - 1].curve = "stepped";
              else if (ctype === 2) frames[fi - 1].curve = r.f32Array(8);
            }
            const fr = {};
            if (Math.abs(t) > 1e-6) fr.time = t;
            if (Math.abs(mix - 1) > 1e-6) fr.mix = mix;
            if (Math.abs(soft) > 1e-6) fr.softness = soft;
            if (!(fl & 8)) fr.bendPositive = false;
            if (fl & 16) fr.compress = true;
            if (fl & 32) fr.stretch = true;
            frames.push(fr);
          }
          anim.ik[cname] = frames;
        }
      }

      // Transform timelines
      const tfTl = r.varint(true);
      if (tfTl > 0) {
        anim.transform = {};
        for (let i = 0; i < tfTl; i++) {
          const ci = r.varint(true);
          const cname = conNames[ci];
          const con = constraints[ci] || {};
          const activeProps = TR_PROP_NAMES.map(k => Boolean(con.properties?.[k]));
          const fc = r.varint(true);
          r.varint(true);
          const frames = [];
          for (let fi = 0; fi < fc; fi++) {
            const t = roundF(r.f32());
            const fr = {};
            if (Math.abs(t) > 1e-6) fr.time = t;
            for (let mi = 0; mi < 6; mi++) {
              const mv = roundF(r.f32());
              if (activeProps[mi] && Math.abs(mv - 1) > 1e-6) fr[TR_MIX_NAMES[mi]] = mv;
              else if (!activeProps[mi] && Math.abs(mv) > 1e-6) fr[TR_MIX_NAMES[mi]] = mv;
            }
            if (fi > 0) apply43Curve(r, frames, fi - 1, 6);
            frames.push(fr);
          }
          anim.transform[cname] = frames;
        }
      }

      // Path timelines (none expected in 4.3 test assets; skip count cleanly)
      const pathTl = r.varint(true);
      for (let i = 0; i < pathTl; i++) {
        r.varint(true);
        const tc = r.varint(true);
        for (let ti = 0; ti < tc; ti++) {
          const tt = r.u8(), fc = r.varint(true);
          r.varint(true);
          const dims = tt === 2 ? 3 : 1;
          for (let fi = 0; fi < fc; fi++) {
            for (let k = 0; k < dims + 1; k++) r.f32();
            if (fi > 0) { const ct = r.u8(); if (ct === 2) r.f32Array(4 * dims); }
          }
        }
      }

      // Physics timelines
      const physTl = r.varint(true);
      if (physTl > 0) {
        anim.physics = {};
        for (let i = 0; i < physTl; i++) {
          const cname = conNames[r.varint(true)];
          const tc = r.varint(true);
          const pmap = {};
          for (let ti = 0; ti < tc; ti++) {
            const tt = r.u8(), fc = r.varint(true);
            const tname = PHYS_TL_NAMES[tt] || "mix";
            const frames = [];
            if (tt === 7) {
              for (let fi = 0; fi < fc; fi++) {
                const t = roundF(r.f32());
                frames.push(Math.abs(t) > 1e-6 ? { time: t } : {});
              }
            } else {
              r.varint(true);
              for (let fi = 0; fi < fc; fi++) {
                const t = roundF(r.f32()), v = roundF(r.f32());
                const fr = { value: v };
                if (Math.abs(t) > 1e-6) fr.time = t;
                if (fi > 0) apply43Curve(r, frames, fi - 1, 1);
                frames.push(fr);
              }
            }
            pmap[tname] = frames;
          }
          anim.physics[cname] = pmap;
        }
      }

      r.varint(true); // slider timelines

      // Attachments (Deform / Sequence)
      const attTl = r.varint(true);
      if (attTl > 0) {
        anim.attachments = {};
        for (let i = 0; i < attTl; i++) {
          const skName = skinNames[r.varint(true)] || "default";
          const sc = r.varint(true);
          anim.attachments[skName] = anim.attachments[skName] || {};
          for (let j = 0; j < sc; j++) {
            const slName = slotNames[r.varint(true)];
            const tc = r.varint(true);
            anim.attachments[skName][slName] = anim.attachments[skName][slName] || {};
            for (let k = 0; k < tc; k++) {
              const attName = r.strRef() || "";
              const tt = r.u8();
              const fc = r.varint(true);
              if (tt === 0) {
                r.varint(true);
                const frames = [];
                for (let fi = 0; fi < fc; fi++) {
                  const t = roundF(r.f32());
                  if (fi > 0) apply43Curve(r, frames, fi - 1, 1);
                  const end = r.varint(true);
                  const fr = {};
                  if (Math.abs(t) > 1e-6) fr.time = t;
                  if (end > 0) {
                    const offset = r.varint(true);
                    const verts = r.f32Array(end);
                    if (offset) fr.offset = offset;
                    fr.vertices = verts;
                  }
                  frames.push(fr);
                }
                anim.attachments[skName][slName][attName] = { deform: frames };
              }
            }
          }
        }
      }

      const drawCnt = r.varint(true);
      if (drawCnt > 0) {
        anim.drawOrder = [];
        for (let di = 0; di < drawCnt; di++) {
          const t = roundF(r.f32());
          const oc = r.varint(true);
          const offsets = [];
          for (let oi = 0; oi < oc; oi++) {
            offsets.push({ slot: slotNames[r.varint(true)], offset: r.varint(true) | 0 });
          }
          const fr = {};
          if (Math.abs(t) > 1e-6) fr.time = t;
          if (offsets.length) fr.offsets = offsets;
          anim.drawOrder.push(fr);
        }
      }

      r.varint(true); // reserved count before events
      const evTl = r.varint(true);
      if (evTl > 0) {
        anim.events = [];
        for (let ei = 0; ei < evTl; ei++) {
          const t = roundF(r.f32());
          const eIdx = r.varint(true);
          const iv = r.varint(false), fv = roundF(r.f32());
          const sv = r.bool() ? r.str() : null;
          if (evHasAudio[eIdx]) { r.f32(); r.f32(); }
          const fr = { name: evNames[eIdx] };
          if (Math.abs(t) > 1e-6) fr.time = t;
          if (iv) fr.int = iv;
          if (Math.abs(fv) > 1e-6) fr.float = fv;
          if (sv !== null && sv !== undefined) fr.string = sv;
          anim.events.push(fr);
        }
      }
      r.i32(); // end sentinel -1
      animations[animName] = anim;
    }

    const doc = { skeleton, bones };
    if (slots.length) doc.slots = slots;
    if (constraints.length) doc.constraints = constraints;
    if (skins.length) doc.skins = skins;
    if (Object.keys(events).length) doc.events = events;
    if (Object.keys(animations).length) doc.animations = animations;
    return doc;
  }

  function read38SkelToJson(bytes) {
    const r = new BinReader(bytes);
    const hash = r.str() || "";
    const ver = r.str() || "3.8.75";
    const sx = roundF(r.f32()), sy = roundF(r.f32()), sw = roundF(r.f32()), sh = roundF(r.f32());
    const noness = r.bool();
    const skeleton = { hash, spine: ver, x: sx, y: sy, width: sw, height: sh };
    if (noness) {
      skeleton.fps = roundF(r.f32());
      skeleton.images = r.str() || "";
      skeleton.audio = r.str() || "";
    }
    const strCount = r.varint(true);
    r.strings = [];
    for (let i = 0; i < strCount; i++) r.strings.push(r.str() || "");

    const TMODES = ["normal", "onlyTranslation", "noRotationOrReflection", "noScale", "noScaleOrReflection"];
    const boneCount = r.varint(true);
    const boneNames = [];
    const bones = [];
    for (let i = 0; i < boneCount; i++) {
      const name = r.str() || "";
      const pIdx = i > 0 ? r.varint(true) : null;
      const rot = r.f32(), x = r.f32(), y = r.f32(), scx = r.f32(), scy = r.f32(), shx = r.f32(), shy = r.f32();
      const length = r.f32();
      const tm = r.varint(true);
      const skin = r.bool();
      const color = noness ? r.rgbaHex() : null;
      const b = { name };
      if (pIdx !== null && boneNames[pIdx]) b.parent = boneNames[pIdx];
      if (Math.abs(length) > 1e-6) b.length = roundF(length);
      if (Math.abs(rot) > 1e-6) b.rotation = roundF(rot);
      if (Math.abs(x) > 1e-6) b.x = roundF(x);
      if (Math.abs(y) > 1e-6) b.y = roundF(y);
      if (Math.abs(scx - 1) > 1e-6) b.scaleX = roundF(scx);
      if (Math.abs(scy - 1) > 1e-6) b.scaleY = roundF(scy);
      if (Math.abs(shx) > 1e-6) b.shearX = roundF(shx);
      if (Math.abs(shy) > 1e-6) b.shearY = roundF(shy);
      if (tm > 0 && TMODES[tm]) b.transform = TMODES[tm];
      if (skin) b.skin = true;
      if (color && color !== "9b9b9bff") b.color = color;
      boneNames.push(name);
      bones.push(b);
    }

    const slotCount = r.varint(true);
    const slotNames = [];
    const slots = [];
    for (let i = 0; i < slotCount; i++) {
      const name = r.str() || "";
      const bi = r.varint(true);
      const col = r.rgbaHex();
      const dark = r.rgbaHex();
      const att = r.strRef();
      const blend = r.varint(true);
      const sl = { name, bone: boneNames[bi] || "" };
      if (col !== "ffffffff") sl.color = col;
      if (dark !== "ffffffff") sl.dark = dark.slice(0, 6);
      if (att !== null) sl.attachment = att;
      if (blend > 0 && BLEND_NAMES[blend]) sl.blend = BLEND_NAMES[blend];
      slotNames.push(name);
      slots.push(sl);
    }

    const ik = [];
    const ikCount = r.varint(true);
    for (let i = 0; i < ikCount; i++) {
      const name = r.str() || "";
      const order = r.varint(true);
      const skin = r.bool();
      const nb = r.varint(true);
      const bs = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
      const target = boneNames[r.varint(true)];
      const mix = roundF(r.f32());
      const softness = roundF(r.f32());
      const bendDir = r.s8();
      const compress = r.bool();
      const stretch = r.bool();
      const uniform = r.bool();
      const obj = { name, order, bones: bs, target };
      if (skin) obj.skin = true;
      if (Math.abs(mix - 1) > 1e-6) obj.mix = mix;
      if (Math.abs(softness) > 1e-6) obj.softness = softness;
      if (bendDir < 0) obj.bendPositive = false;
      if (compress) obj.compress = true;
      if (stretch) obj.stretch = true;
      if (uniform) obj.uniform = true;
      ik.push(obj);
    }

    const tf = [];
    const tfCount = r.varint(true);
    for (let i = 0; i < tfCount; i++) {
      const name = r.str() || "";
      const order = r.varint(true);
      const skin = r.bool();
      const nb = r.varint(true);
      const bs = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
      const target = boneNames[r.varint(true)];
      const local = r.bool(), relative = r.bool();
      const rot = r.f32(), ox = r.f32(), oy = r.f32(), sx2 = r.f32(), sy2 = r.f32(), shy2 = r.f32();
      const rMix = r.f32(), tMix = r.f32(), sMix = r.f32(), shMix = r.f32();
      const obj = { name, order, bones: bs, target };
      if (skin) obj.skin = true;
      if (local) obj.local = true;
      if (relative) obj.relative = true;
      if (Math.abs(rot) > 1e-6) obj.rotation = roundF(rot);
      if (Math.abs(ox) > 1e-6) obj.x = roundF(ox);
      if (Math.abs(oy) > 1e-6) obj.y = roundF(oy);
      if (Math.abs(sx2) > 1e-6) obj.scaleX = roundF(sx2);
      if (Math.abs(sy2) > 1e-6) obj.scaleY = roundF(sy2);
      if (Math.abs(shy2) > 1e-6) obj.shearY = roundF(shy2);
      if (Math.abs(rMix - 1) > 1e-6) obj.rotateMix = roundF(rMix);
      if (Math.abs(tMix - 1) > 1e-6) obj.translateMix = roundF(tMix);
      if (Math.abs(sMix - 1) > 1e-6) obj.scaleMix = roundF(sMix);
      if (Math.abs(shMix - 1) > 1e-6) obj.shearMix = roundF(shMix);
      tf.push(obj);
    }

    const pathCons = [];
    const pcCount = r.varint(true);
    for (let i = 0; i < pcCount; i++) {
      const name = r.str() || "";
      const order = r.varint(true);
      const skin = r.bool();
      const nb = r.varint(true);
      const bs = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
      const target = slotNames[r.varint(true)];
      const pm = POS_MODES[r.varint(true)] || "percent";
      const sm = ["length", "fixed", "percent"][r.varint(true)] || "length";
      const rm = ROT_MODES[r.varint(true)] || "tangent";
      const rot = r.f32(), pos = r.f32(), spc = r.f32(), rMix = r.f32(), tMix = r.f32();
      pathCons.push({
        name, order, bones: bs, target,
        ...(skin ? { skin: true } : {}),
        positionMode: pm, spacingMode: sm, rotateMode: rm,
        rotation: roundF(rot), position: roundF(pos), spacing: roundF(spc),
        rotateMix: roundF(rMix), translateMix: roundF(tMix),
      });
    }

    const read38Vertices = vc => {
      if (!r.bool()) return r.f32Array(vc * 2);
      const out = [];
      for (let vi = 0; vi < vc; vi++) {
        const bc = r.varint(true);
        out.push(bc);
        for (let j = 0; j < bc; j++) {
          out.push(r.varint(true), roundF(r.f32()), roundF(r.f32()), roundF(r.f32()));
        }
      }
      return out;
    };

    const read38Skin = (skinObj, isDefault) => {
      if (!isDefault) {
        skinObj.name = r.strRef() || "";
        const nb = r.varint(true);
        if (nb > 0) skinObj.bones = Array.from({ length: nb }, () => boneNames[r.varint(true)]);
        const ikN = r.varint(true);
        const tfN = r.varint(true);
        const pcN = r.varint(true);
        const cs = [];
        for (let k = 0; k < ikN; k++) cs.push(ik[r.varint(true)]?.name || `ik_${k}`);
        for (let k = 0; k < tfN; k++) cs.push(tf[r.varint(true)]?.name || `tf_${k}`);
        for (let k = 0; k < pcN; k++) cs.push(pathCons[r.varint(true)]?.name || `path_${k}`);
        if (cs.length) skinObj.constraints = cs;
      }
      const sc = r.varint(true);
      if (isDefault && sc === 0) return false;
      const atts = {};
      for (let i = 0; i < sc; i++) {
        const slName = slotNames[r.varint(true)] || "";
        const ac = r.varint(true);
        const sMap = {};
        for (let j = 0; j < ac; j++) {
          const attKey = r.strRef() || "";
          const name = r.strRef() || attKey;
          const atype = r.u8();
          const att = {};
          if (name !== attKey) att.name = name;
          if (atype === 0) {
            const p = r.strRef(); if (p && p !== name) att.path = p;
            const rot = r.f32(), x = r.f32(), y = r.f32(), scx = r.f32(), scy = r.f32(), w = r.f32(), h = r.f32();
            const col = r.rgbaHex();
            if (Math.abs(x) > 1e-6) att.x = roundF(x);
            if (Math.abs(y) > 1e-6) att.y = roundF(y);
            if (Math.abs(scx - 1) > 1e-6) att.scaleX = roundF(scx);
            if (Math.abs(scy - 1) > 1e-6) att.scaleY = roundF(scy);
            if (Math.abs(rot) > 1e-6) att.rotation = roundF(rot);
            att.width = roundF(w);
            att.height = roundF(h);
            if (col !== "ffffffff") att.color = col;
          } else if (atype === 1) {
            att.type = "boundingbox";
            const vc = r.varint(true);
            att.vertexCount = vc;
            att.vertices = read38Vertices(vc);
            if (noness) r.rgbaHex();
          } else if (atype === 2) {
            att.type = "mesh";
            const p = r.strRef(); if (p && p !== name) att.path = p;
            const col = r.rgbaHex(); if (col !== "ffffffff") att.color = col;
            const vc = r.varint(true);
            att.uvs = r.f32Array(vc * 2);
            att.triangles = Array.from({ length: r.varint(true) }, () => r.i16());
            att.vertices = read38Vertices(vc);
            att.hull = r.varint(true);
            if (noness) {
              att.edges = Array.from({ length: r.varint(true) }, () => r.i16());
              att.width = roundF(r.f32());
              att.height = roundF(r.f32());
            }
          } else if (atype === 3) {
            att.type = "linkedmesh";
            const p = r.strRef(); if (p && p !== name) att.path = p;
            const col = r.rgbaHex(); if (col !== "ffffffff") att.color = col;
            att.skin = r.strRef();
            att.parent = r.strRef();
            att.deform = r.bool();
            if (noness) { r.f32(); r.f32(); }
          } else if (atype === 4) {
            att.type = "path";
            att.closed = r.bool();
            att.constantSpeed = r.bool();
            const vc = r.varint(true);
            att.vertexCount = vc;
            att.vertices = read38Vertices(vc);
            att.lengths = r.f32Array(Math.floor(vc / 3));
            if (noness) r.rgbaHex();
          } else if (atype === 5) {
            att.type = "point";
            att.rotation = roundF(r.f32());
            att.x = roundF(r.f32());
            att.y = roundF(r.f32());
            if (noness) r.rgbaHex();
          } else if (atype === 6) {
            att.type = "clipping";
            att.end = slotNames[r.varint(true)];
            const vc = r.varint(true);
            att.vertexCount = vc;
            att.vertices = read38Vertices(vc);
            if (noness) r.rgbaHex();
          }
          sMap[attKey] = att;
        }
        atts[slName] = sMap;
      }
      if (Object.keys(atts).length) skinObj.attachments = atts;
      return true;
    };

    const skins = [];
    const defSkin = { name: "default" };
    if (r.pos < r.b.length) {
      if (read38Skin(defSkin, true)) skins.push(defSkin);
      const extraSkins = r.varint(true);
      for (let i = 0; i < extraSkins; i++) {
        const sk = { name: "" };
        read38Skin(sk, false);
        skins.push(sk);
      }
    }

    const read38Curve = fr => {
      const ct = r.u8();
      if (ct === 1) fr.curve = "stepped";
      else if (ct === 2) {
        const c1 = roundF(r.f32()), c2 = roundF(r.f32()), c3 = roundF(r.f32()), c4 = roundF(r.f32());
        fr.curve = [c1, c2, c3, c4];
      }
    };

    const evNames = [];
    const events = {};
    if (r.pos < r.b.length) {
      const evc = r.varint(true);
      for (let i = 0; i < evc; i++) {
        const name = r.str() || "";
        evNames.push(name);
        const iv = r.varint(false), fv = r.f32(), sv = r.str(), au = r.str();
        const ev = {};
        if (iv) ev.int = iv;
        if (Math.abs(fv) > 1e-6) ev.float = roundF(fv);
        if (sv) ev.string = sv;
        if (au) { ev.audio = au; ev.volume = roundF(r.f32()); ev.balance = roundF(r.f32()); }
        events[name] = ev;
      }
    }

    const animations = {};
    if (r.pos < r.b.length) {
      const ac = r.varint(true);
      for (let ai = 0; ai < ac; ai++) {
        const aname = r.str() || "";
        const anim = {};
        const slc = r.varint(true);
        if (slc > 0) {
          anim.slots = {};
          for (let i = 0; i < slc; i++) {
            const sname = slotNames[r.varint(true)];
            const tc = r.varint(true);
            anim.slots[sname] = {};
            for (let j = 0; j < tc; j++) {
              const tt = r.u8(), fc = r.varint(true), frames = [];
              if (tt === 0) {
                for (let f = 0; f < fc; f++) frames.push({ time: roundF(r.f32()), name: r.strRef() });
                anim.slots[sname].attachment = frames;
              } else if (tt === 1) {
                for (let f = 0; f < fc; f++) {
                  const fr = { time: roundF(r.f32()), color: r.rgbaHex() };
                  if (f < fc - 1) read38Curve(fr);
                  frames.push(fr);
                }
                anim.slots[sname].color = frames;
              } else if (tt === 2) {
                for (let f = 0; f < fc; f++) {
                  const fr = { time: roundF(r.f32()), light: r.rgbaHex(), dark: r.rgbaHex().slice(0, 6) };
                  if (f < fc - 1) read38Curve(fr);
                  frames.push(fr);
                }
                anim.slots[sname].twoColor = frames;
              }
            }
          }
        }
        const bc = r.varint(true);
        if (bc > 0) {
          anim.bones = {};
          for (let i = 0; i < bc; i++) {
            const bname = boneNames[r.varint(true)];
            const tc = r.varint(true);
            anim.bones[bname] = {};
            for (let j = 0; j < tc; j++) {
              const tt = r.u8(), fc = r.varint(true), frames = [];
              if (tt === 0) {
                for (let f = 0; f < fc; f++) {
                  const fr = { time: roundF(r.f32()), angle: roundF(r.f32()) };
                  if (f < fc - 1) read38Curve(fr);
                  frames.push(fr);
                }
                anim.bones[bname].rotate = frames;
              } else {
                const pname = tt === 1 ? "translate" : tt === 2 ? "scale" : "shear";
                for (let f = 0; f < fc; f++) {
                  const fr = { time: roundF(r.f32()), x: roundF(r.f32()), y: roundF(r.f32()) };
                  if (f < fc - 1) read38Curve(fr);
                  frames.push(fr);
                }
                anim.bones[bname][pname] = frames;
              }
            }
          }
        }
        const ikc = r.varint(true);
        if (ikc > 0) {
          anim.ik = {};
          for (let i = 0; i < ikc; i++) {
            const cname = ik[r.varint(true)]?.name || `ik_${i}`;
            const fc = r.varint(true), frames = [];
            for (let f = 0; f < fc; f++) {
              const fr = {
                time: roundF(r.f32()),
                mix: roundF(r.f32()),
                softness: roundF(r.f32()),
                bendPositive: r.s8() >= 0,
                compress: r.bool(),
                stretch: r.bool(),
              };
              if (f < fc - 1) read38Curve(fr);
              frames.push(fr);
            }
            anim.ik[cname] = frames;
          }
        }
        const tfc = r.varint(true);
        for (let i = 0; i < tfc; i++) {
          r.varint(true);
          const fc = r.varint(true);
          for (let f = 0; f < fc; f++) { r.f32(); r.f32(); r.f32(); r.f32(); r.f32(); if (f < fc - 1) read38Curve({}); }
        }
        const pfc = r.varint(true);
        for (let i = 0; i < pfc; i++) {
          r.varint(true);
          const tc = r.varint(true);
          for (let j = 0; j < tc; j++) {
            const tt = r.u8(), fc = r.varint(true);
            for (let f = 0; f < fc; f++) {
              r.f32(); r.f32(); if (tt === 2) r.f32();
              if (f < fc - 1) read38Curve({});
            }
          }
        }
        const dfc = r.varint(true);
        if (dfc > 0) {
          anim.deform = {};
          for (let i = 0; i < dfc; i++) {
            const sk = skins[r.varint(true)]?.name || "default";
            const sc = r.varint(true);
            anim.deform[sk] = anim.deform[sk] || {};
            for (let j = 0; j < sc; j++) {
              const sl = slotNames[r.varint(true)];
              const ac2 = r.varint(true);
              anim.deform[sk][sl] = anim.deform[sk][sl] || {};
              for (let k = 0; k < ac2; k++) {
                const an = r.strRef() || "";
                const fc = r.varint(true), frames = [];
                for (let f = 0; f < fc; f++) {
                  const t = roundF(r.f32());
                  const end = r.varint(true);
                  const fr = { time: t };
                  if (end > 0) {
                    const offset = r.varint(true);
                    const verts = r.f32Array(end);
                    if (offset) fr.offset = offset;
                    fr.vertices = verts;
                  }
                  if (f < fc - 1) read38Curve(fr);
                  frames.push(fr);
                }
                anim.deform[sk][sl][an] = frames;
              }
            }
          }
        }
        const dc = r.varint(true);
        if (dc > 0) {
          anim.drawOrder = [];
          for (let i = 0; i < dc; i++) {
            const t = roundF(r.f32()), oc = r.varint(true), offsets = [];
            for (let o = 0; o < oc; o++) offsets.push({ slot: slotNames[r.varint(true)], offset: r.varint(true) });
            anim.drawOrder.push(offsets.length ? { time: t, offsets } : { time: t });
          }
        }
        const ec = r.varint(true);
        if (ec > 0) {
          anim.events = [];
          for (let i = 0; i < ec; i++) {
            const t = roundF(r.f32()), evn = evNames[r.varint(true)];
            const iv = r.varint(false), fv = r.f32(), sv = r.bool() ? r.str() : null;
            const fr = { time: t, name: evn };
            if (iv) fr.int = iv;
            if (Math.abs(fv) > 1e-6) fr.float = roundF(fv);
            if (sv) fr.string = sv;
            anim.events.push(fr);
          }
        }
        animations[aname] = anim;
      }
    }

    const doc = { skeleton, bones };
    if (slots.length) doc.slots = slots;
    if (ik.length) doc.ik = ik;
    if (tf.length) doc.transform = tf;
    if (pathCons.length) doc.path = pathCons;
    if (skins.length) doc.skins = skins;
    if (Object.keys(events).length) doc.events = events;
    if (Object.keys(animations).length) doc.animations = animations;
    return doc;
  }

  // ── 4.3 <-> 3.8 JSON Normalization & Conversion ─────────────────────────────

  function detectJsonVersion(doc) {
    const sp = doc?.skeleton?.spine;
    if (typeof sp === "string") {
      if (sp.trim().startsWith("4.")) return { version: "4.3", raw: sp.trim() };
      return { version: "3.8", raw: sp.trim() };
    }
    if (Array.isArray(doc?.constraints)) return { version: "4.3", raw: "4.3.26" };
    return { version: "3.8", raw: "3.8.75" };
  }

  function convertCurve43To38(fr) {
    if (!fr || fr.curve === undefined) return {};
    if (fr.curve === "stepped") return { curve: "stepped" };
    if (Array.isArray(fr.curve) && fr.curve.length >= 4) {
      // Approximate single cubic bezier (normalize in 0..1 when needed or pass cx1/cy1/cx2/cy2)
      return { curve: fr.curve.slice(0, 4) };
    }
    return {};
  }

  function convert43To38(v43) {
    const out = structuredClone(v43);
    if (!out.skeleton) out.skeleton = {};
    out.skeleton.spine = "3.8.75";
    delete out.skeleton.referenceScale;

    if (Array.isArray(out.bones)) {
      for (const b of out.bones) {
        if (b.inherit) {
          b.transform = b.inherit;
          delete b.inherit;
        }
        delete b.icon;
        delete b.visible;
      }
    }
    if (Array.isArray(out.slots)) {
      for (const s of out.slots) delete s.visible;
    }
    if (Array.isArray(out.constraints)) {
      const ik = [], tf = [], path = [];
      for (const c of out.constraints) {
        if (c.type === "ik") {
          const m = { ...c };
          delete m.type; delete m.scaleY;
          ik.push(m);
        } else if (c.type === "transform") {
          const m = { name: c.name, bones: c.bones, target: c.source || c.target };
          if (c.skin) m.skin = true;
          if (c.local) m.local = true;
          if (c.relative) m.relative = true;
          if (c.rotation !== undefined) m.rotation = c.rotation;
          if (c.x !== undefined) m.x = c.x;
          if (c.y !== undefined) m.y = c.y;
          if (c.scaleX !== undefined) m.scaleX = c.scaleX;
          if (c.scaleY !== undefined) m.scaleY = c.scaleY;
          if (c.shearY !== undefined) m.shearY = c.shearY;
          if (c.mixRotate !== undefined) m.rotateMix = c.mixRotate;
          if (c.mixX !== undefined) m.translateMix = c.mixX;
          if (c.mixScaleX !== undefined) m.scaleMix = c.mixScaleX;
          if (c.mixShearY !== undefined) m.shearMix = c.mixShearY;
          tf.push(m);
        } else if (c.type === "path") {
          const m = { ...c };
          delete m.type;
          if (m.mixRotate !== undefined) { m.rotateMix = m.mixRotate; delete m.mixRotate; }
          if (m.mixX !== undefined) { m.translateMix = m.mixX; delete m.mixX; }
          delete m.mixY;
          path.push(m);
        }
      }
      if (ik.length) out.ik = ik;
      if (tf.length) out.transform = tf;
      if (path.length) out.path = path;
      delete out.constraints;
    }
    if (Array.isArray(out.skins)) {
      for (const sk of out.skins) {
        delete sk.color;
      }
    }
    if (out.animations && typeof out.animations === "object") {
      for (const anim of Object.values(out.animations)) {
        if (anim.bones) {
          for (const bmap of Object.values(anim.bones)) {
            if (Array.isArray(bmap.rotate)) {
              bmap.rotate = bmap.rotate.map(f => {
                const nf = { time: f.time || 0, angle: f.value ?? f.angle ?? 0 };
                Object.assign(nf, convertCurve43To38(f));
                return nf;
              });
            }
            for (const p of ["translate", "scale", "shear"]) {
              if (Array.isArray(bmap[p])) {
                bmap[p] = bmap[p].map(f => ({ ...f, ...convertCurve43To38(f) }));
              }
            }
          }
        }
        if (anim.slots) {
          for (const smap of Object.values(anim.slots)) {
            if (Array.isArray(smap.rgba)) {
              smap.color = smap.rgba.map(f => ({ time: f.time || 0, color: f.color, ...convertCurve43To38(f) }));
              delete smap.rgba;
            }
          }
        }
        if (anim.attachments) {
          anim.deform = anim.attachments;
          delete anim.attachments;
        }
      }
    }
    return out;
  }

  function convert38To43(v38, baseV43, targetVer = "4.3.26") {
    const out = structuredClone(v38);
    if (!out.skeleton) out.skeleton = {};
    out.skeleton.spine = targetVer;
    if (Array.isArray(out.bones)) {
      for (const b of out.bones) {
        if (b.transform) {
          b.inherit = b.transform;
          delete b.transform;
        }
      }
    }
    const cons = [];
    for (const c of out.ik || []) cons.push({ ...c, type: "ik" });
    for (const c of out.path || []) {
      const m = { ...c, type: "path" };
      if (m.rotateMix !== undefined) { m.mixRotate = m.rotateMix; delete m.rotateMix; }
      if (m.translateMix !== undefined) { m.mixX = m.translateMix; m.mixY = m.translateMix; delete m.translateMix; }
      cons.push(m);
    }
    for (const c of out.transform || []) {
      const m = {
        name: c.name,
        type: "transform",
        bones: c.bones,
        source: c.target,
      };
      if (c.skin) m.skin = true;
      if (c.local) m.local = true;
      if (c.relative) m.relative = true;
      if (c.rotation !== undefined) m.rotation = c.rotation;
      if (c.x !== undefined) m.x = c.x;
      if (c.y !== undefined) m.y = c.y;
      if (c.scaleX !== undefined) m.scaleX = c.scaleX;
      if (c.scaleY !== undefined) m.scaleY = c.scaleY;
      if (c.shearY !== undefined) m.shearY = c.shearY;
      if (c.rotateMix !== undefined) m.mixRotate = c.rotateMix;
      if (c.translateMix !== undefined) { m.mixX = c.translateMix; m.mixY = c.translateMix; }
      if (c.scaleMix !== undefined) { m.mixScaleX = c.scaleMix; m.mixScaleY = c.scaleMix; }
      if (c.shearMix !== undefined) m.mixShearY = c.shearMix;
      cons.push(m);
    }
    if (baseV43?.constraints) {
      for (const c of baseV43.constraints) {
        if (c.type === "physics") cons.push(structuredClone(c));
      }
    }
    delete out.ik; delete out.transform; delete out.path;
    if (cons.length) out.constraints = cons;
    if (out.animations) {
      for (const anim of Object.values(out.animations)) {
        if (anim.bones) {
          for (const bmap of Object.values(anim.bones)) {
            if (Array.isArray(bmap.rotate)) {
              bmap.rotate = bmap.rotate.map(f => {
                const nf = { time: f.time || 0, value: f.angle ?? f.value ?? 0 };
                if (f.curve !== undefined) nf.curve = f.curve;
                return nf;
              });
            }
          }
        }
        if (anim.slots) {
          for (const smap of Object.values(anim.slots)) {
            if (Array.isArray(smap.color)) {
              smap.rgba = smap.color;
              delete smap.color;
            }
          }
        }
        if (anim.deform) {
          anim.attachments = anim.deform;
          delete anim.deform;
        }
      }
    }
    return out;
  }

  // Write Spine 4.3 binary .skel from parsed JSON document
  function encode43SkelFromJson(doc, noness = true) {
    const TR_PROP_NAMES = ["rotate", "x", "y", "scaleX", "scaleY", "shearY"];
    const TR_OFF_NAMES = ["rotation", "x", "y", "scaleX", "scaleY", "shearY"];
    const TR_MIX_NAMES = ["mixRotate", "mixX", "mixY", "mixScaleX", "mixScaleY", "mixShearY"];
    const PHYS_NAMES = ["x", "y", "rotate", "scaleX", "shearX", "limit"];
    const PHYS_GKEYS = ["inertiaGlobal", "strengthGlobal", "dampingGlobal", "massGlobal", "windGlobal", "gravityGlobal", "mixGlobal"];
    const PHYS_TL_NAMES = ["inertia", "strength", "damping", "mass", "wind", "gravity", "mix", "reset"];

    const hdr = new BinWriter();
    const skel = doc.skeleton || {};
    hdr.raw(b64ToBytes8(skel.hash));
    hdr.str(skel.spine || "4.3.26");
    hdr.f32(skel.x || 0);
    hdr.f32(skel.y || 0);
    hdr.f32(skel.width || 0);
    hdr.f32(skel.height || 0);
    hdr.f32(skel.referenceScale ?? 100);
    hdr.bool(Boolean(noness));
    if (noness) {
      hdr.f32(skel.fps ?? 30);
      hdr.str(skel.images ?? null);
      hdr.str(skel.audio ?? null);
    }

    const body = new BinWriter();
    const bones = doc.bones || [];
    const boneIdx = new Map(bones.map((b, i) => [b.name, i]));
    body.varint(bones.length, true);
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      body.str(b.name);
      if (i > 0) body.varint(boneIdx.get(b.parent) ?? 0, true);
      body.f32(b.rotation || 0);
      body.f32(b.x || 0);
      body.f32(b.y || 0);
      body.f32(b.scaleX ?? 1);
      body.f32(b.scaleY ?? 1);
      body.f32(b.shearX || 0);
      body.f32(b.shearY || 0);
      const inh = INHERIT_NAMES.indexOf(b.inherit || b.transform || "normal");
      body.u8(inh >= 0 ? inh : 0);
      body.f32(b.length || 0);
      body.bool(Boolean(b.skin));
      if (noness) {
        body.rgba(b.color, "9b9b9bff");
        body.str(b.icon ?? null);
        body.f32(1); body.f32(0);
        body.bool(b.visible !== false);
      }
    }

    const slots = doc.slots || [];
    const slotIdx = new Map(slots.map((s, i) => [s.name, i]));
    body.varint(slots.length, true);
    for (const sl of slots) {
      body.str(sl.name);
      body.varint(boneIdx.get(sl.bone) ?? 0, true);
      body.rgba(sl.color, "ffffffff");
      body.rgba(sl.dark, "ffffffff");
      body.strRef(sl.attachment ?? null);
      const bi = BLEND_NAMES.indexOf(sl.blend || "normal");
      body.varint(bi >= 0 ? bi : 0, true);
      if (noness) body.bool(sl.visible !== false);
    }

    const cons = doc.constraints || [];
    const conIdx = new Map(cons.map((c, i) => [c.name, i]));
    body.varint(cons.length, true);
    for (const c of cons) {
      body.str(c.name);
      const ctype = ["ik", "path", "transform", "physics"].indexOf(c.type || "ik");
      body.u8(ctype >= 0 ? ctype : 0);
      if (ctype === 0) {
        const bs = c.bones || [];
        body.varint(bs.length, true);
        for (const b of bs) body.varint(boneIdx.get(b) ?? 0, true);
        body.varint(boneIdx.get(c.target) ?? 0, true);
        const mix = c.mix ?? 1, soft = c.softness ?? 0;
        let fl = (c.skin ? 0x01 : 0) | (c.uniform ? 0x02 : 0) |
          (c.bendPositive === false ? 0x04 : 0) | (c.compress ? 0x08 : 0) | (c.stretch ? 0x10 : 0);
        let customMix = false;
        if (Math.abs(mix - 1) < 1e-6) fl |= 0x20;
        else if (Math.abs(mix) < 1e-6) fl |= 0x40;
        else customMix = true;
        if (Math.abs(soft) > 1e-6) fl |= 0x80;
        body.u8(fl);
        if (customMix) body.f32(mix);
        if (Math.abs(soft) > 1e-6) body.f32(soft);
      } else if (ctype === 1) {
        const bs = c.bones || [];
        body.varint(bs.length, true);
        for (const b of bs) body.varint(boneIdx.get(b) ?? 0, true);
        body.varint(slotIdx.get(c.slot || c.target) ?? 0, true);
        const posM = c.positionMode === "fixed" ? 0 : 1;
        const spcM = Math.max(0, SPC_MODES.indexOf(c.spacingMode || "length"));
        const rotM = Math.max(0, ROT_MODES.indexOf(c.rotateMode || "tangent"));
        let fl = (c.skin ? 1 : 0) | (posM << 1) | (spcM << 2) | (rotM << 4);
        if (c.rotation !== undefined) fl |= 0x40;
        body.u8(fl);
        if (fl & 0x40) body.f32(c.rotation || 0);
        body.f32(c.position || 0); body.f32(c.spacing || 0);
        body.f32(c.mixRotate ?? 1); body.f32(c.mixX ?? 1); body.f32(c.mixY ?? c.mixX ?? 1);
      } else if (ctype === 2) {
        const bs = c.bones || [];
        body.varint(bs.length, true);
        for (const b of bs) body.varint(boneIdx.get(b) ?? 0, true);
        body.varint(boneIdx.get(c.source || c.target) ?? 0, true);
        const props = c.properties || {};
        const ordered = TR_PROP_NAMES.filter(k => props[k]);
        let fl = (c.skin ? 0x01 : 0) | (c.localSource ? 0x02 : 0) | (c.localTarget ? 0x04 : 0) |
          (c.additive ? 0x08 : 0) | (c.clamp ? 0x10 : 0) | (Math.min(7, ordered.length) << 5);
        body.u8(fl);
        const active = [false, false, false, false, false, false];
        for (const fk of ordered) {
          const fid = TR_PROP_NAMES.indexOf(fk);
          if (fid >= 0 && fid < 6) active[fid] = true;
          const fobj = props[fk];
          body.u8(Math.max(0, fid));
          body.f32(fobj.offset || 0);
          const toMap = fobj.to || {};
          const toKeys = TR_PROP_NAMES.filter(k => toMap[k] !== undefined);
          body.varint(toKeys.length, true);
          for (const tk of toKeys) {
            const tv = toMap[tk] || {};
            body.u8(Math.max(0, TR_PROP_NAMES.indexOf(tk)));
            body.f32(tv.offset || 0);
            const defMax = (tk === "scaleX" || tk === "scaleY") ? 1 : 100;
            body.f32(tv.max ?? defMax);
            body.f32(tv.scale ?? 1);
          }
        }
        let offMask = 0; const offVals = [];
        TR_OFF_NAMES.forEach((k, bit) => {
          const v = c[k] || 0;
          if (Math.abs(v) > 1e-6) { offMask |= 1 << bit; offVals.push(v); }
        });
        body.u8(offMask);
        for (const v of offVals) body.f32(v);
        let mixMask = 0; const mixVals = [];
        TR_MIX_NAMES.forEach((k, bit) => {
          let eff = c[k];
          if (eff === undefined) {
            if (bit === 2 && active[2]) eff = c.mixX ?? 1;
            else if (bit === 4 && active[4]) eff = c.mixScaleX ?? 1;
            else eff = active[bit] ? 1 : 0;
          }
          if (Math.abs(eff) > 1e-6) { mixMask |= 1 << bit; mixVals.push(eff); }
        });
        body.u8(mixMask);
        for (const v of mixVals) body.f32(v);
      } else if (ctype === 3) {
        body.varint(boneIdx.get(c.bone) ?? 0, true);
        let fl = c.skin ? 1 : 0;
        const optVals = [];
        PHYS_NAMES.forEach((k, idx) => {
          if (c[k] !== undefined) { fl |= 1 << (idx + 1); optVals.push(c[k]); }
        });
        const mass = c.mass ?? 1;
        if (Math.abs(mass - 1) > 1e-6) fl |= 0x80;
        body.u8(fl);
        for (const v of optVals) body.f32(v);
        body.u8(Math.max(1, Math.min(255, Math.round(c.fps ?? (1 / (c.step || (1 / 60)))))));
        body.f32(c.inertia ?? 0.5); body.f32(c.strength ?? 100); body.f32(c.damping ?? 0.85);
        if (fl & 0x80) body.f32(mass);
        body.f32(c.wind || 0); body.f32(c.gravity || 0);
        let fl2 = 0;
        PHYS_GKEYS.forEach((k, bit) => { if (c[k]) fl2 |= 1 << bit; });
        const mix = c.mix ?? 1;
        if (Math.abs(mix - 1) > 1e-6) fl2 |= 0x80;
        body.u8(fl2);
        if (fl2 & 0x80) body.f32(mix);
      }
    }

    const writeVertices43 = (verts, vc, weighted) => {
      body.varint(vc, true);
      if (!weighted) {
        for (let i = 0; i < vc * 2; i++) body.f32(verts[i] ?? 0);
        return;
      }
      let p = 0, totalBonesLen = 0;
      for (let vi = 0; vi < vc; vi++) {
        const bc = Math.round(verts[p] || 0);
        totalBonesLen += 1 + bc;
        p += 1 + bc * 4;
      }
      body.varint(totalBonesLen, true);
      p = 0;
      for (let vi = 0; vi < vc; vi++) {
        const bc = Math.round(verts[p++] || 0);
        body.varint(bc, true);
        for (let j = 0; j < bc; j++) {
          body.varint(Math.round(verts[p++] || 0), true);
          body.f32(verts[p++] || 0); body.f32(verts[p++] || 0); body.f32(verts[p++] || 0);
        }
      }
    };

    const rawSkins = Array.isArray(doc.skins) ? doc.skins : [];
    const defSkin = rawSkins.find(s => s.name === "default") || { name: "default", attachments: {} };
    const extraSkins = rawSkins.filter(s => s.name !== "default");
    const skinOrder = [defSkin, ...extraSkins];
    const skinIdx = new Map(skinOrder.map((s, i) => [s.name, i]));

    const writeSkinAttachments = sk => {
      const entries = Object.entries(sk?.attachments || {});
      body.varint(entries.length, true);
      for (const [slName, slMap] of entries) {
        body.varint(slotIdx.get(slName) ?? 0, true);
        const attEntries = Object.entries(slMap || {});
        body.varint(attEntries.length, true);
        for (const [attKey, att] of attEntries) {
          body.strRef(attKey);
          const atype = Math.max(0, ["region", "boundingbox", "mesh", "linkedmesh", "path", "point", "clipping"].indexOf(att.type || "region"));
          const explicitName = (att.name && att.name !== attKey) ? att.name : null;
          let fl = atype | (explicitName ? 0x08 : 0);
          if (atype === 0) {
            const path = att.path || null;
            const col = att.color && att.color.toLowerCase() !== "ffffffff" ? att.color : null;
            const rot = att.rotation || 0;
            if (path) fl |= 0x10;
            if (col) fl |= 0x20;
            if (att.sequence) fl |= 0x40;
            if (Math.abs(rot) > 1e-6) fl |= 0x80;
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            if (path) body.strRef(path);
            if (col) body.rgba(col);
            if (att.sequence) {
              body.varint(att.sequence.count || 0, true); body.varint(att.sequence.start || 0, true);
              body.varint(att.sequence.digits || 0, true); body.varint(att.sequence.setupIndex || 0, true);
            }
            if (fl & 0x80) body.f32(rot);
            body.f32(att.x || 0); body.f32(att.y || 0);
            body.f32(att.scaleX ?? 1); body.f32(att.scaleY ?? 1);
            body.f32(att.width ?? 32); body.f32(att.height ?? 32);
          } else if (atype === 1) {
            const verts = att.vertices || [];
            const vc = att.vertexCount ?? Math.floor(verts.length / 2);
            const weighted = verts.length > vc * 2;
            if (weighted) fl |= 0x80;
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            writeVertices43(verts, vc, weighted);
            if (noness) body.rgba(att.color, "60f000ff");
          } else if (atype === 2) {
            const path = att.path || null;
            const col = att.color && att.color.toLowerCase() !== "ffffffff" ? att.color : null;
            const uvs = att.uvs || [], verts = att.vertices || [], tris = att.triangles || [];
            const vc = Math.floor(uvs.length / 2);
            const weighted = verts.length > vc * 2;
            if (path) fl |= 0x10;
            if (col) fl |= 0x20;
            if (weighted) fl |= 0x80;
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            if (path) body.strRef(path);
            if (col) body.rgba(col);
            const rawHull = att.hull || 0;
            const expectedTris = Math.max(0, 2 * vc - (rawHull + 2)) * 3;
            const hull = expectedTris === tris.length ? rawHull : (tris.length % 3 === 0 ? Math.max(0, 2 * vc - 2 - tris.length / 3) : rawHull);
            body.varint(hull, true);
            writeVertices43(verts, vc, weighted);
            for (let i = 0; i < vc * 2; i++) body.f32(uvs[i] ?? 0);
            for (const t of tris) body.varint(t, true);
            if (att.sequence) {
              body.u8(1);
              body.varint(att.sequence.count || 0, true); body.varint(att.sequence.start || 0, true);
              body.varint(att.sequence.digits || 0, true); body.varint(att.sequence.setupIndex || 0, true);
            } else {
              body.u8(0);
            }
            const edges = att.edges || [];
            body.varint(edges.length, true);
            for (const e of edges) body.varint(e, true);
            if (noness) { body.f32(att.width ?? 32); body.f32(att.height ?? 32); }
          } else if (atype === 3) {
            const path = att.path || null;
            const col = att.color && att.color.toLowerCase() !== "ffffffff" ? att.color : null;
            const tl = att.timelines ?? true;
            if (path) fl |= 0x10;
            if (col) fl |= 0x20;
            if (att.sequence) fl |= 0x40;
            if (tl) fl |= 0x80;
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            if (path) body.strRef(path);
            if (col) body.rgba(col);
            body.varint(skinIdx.get(att.skin || "default") ?? 0, true);
            body.strRef(att.source || att.parent || "");
            if (att.sequence) {
              body.varint(att.sequence.count || 0, true); body.varint(att.sequence.start || 0, true);
              body.varint(att.sequence.digits || 0, true); body.varint(att.sequence.setupIndex || 0, true);
            }
            if (noness) { body.f32(att.width ?? 32); body.f32(att.height ?? 32); }
          } else if (atype === 4) {
            const verts = att.vertices || [], vc = att.vertexCount ?? Math.floor(verts.length / 2);
            const weighted = verts.length > vc * 2;
            if (att.closed) fl |= 0x10;
            if (att.constantSpeed !== false) fl |= 0x20;
            if (weighted) fl |= 0x80;
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            writeVertices43(verts, vc, weighted);
            const ls = att.lengths || [];
            for (let i = 0; i < Math.floor(vc / 3); i++) body.f32(ls[i] || 0);
            if (noness) body.rgba(att.color, "ff7f00ff");
          } else if (atype === 5) {
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            body.f32(att.rotation || 0); body.f32(att.x || 0); body.f32(att.y || 0);
            if (noness) body.rgba(att.color, "f1f100ff");
          } else if (atype === 6) {
            const verts = att.vertices || [], vc = att.vertexCount ?? Math.floor(verts.length / 2);
            const weighted = verts.length > vc * 2;
            if (weighted) fl |= 0x80;
            body.u8(fl);
            if (explicitName) body.strRef(explicitName);
            body.varint(slotIdx.get(att.end) ?? 0, true);
            writeVertices43(verts, vc, weighted);
            if (noness) body.rgba(att.color, "ce3a3aff");
          }
        }
      }
    };

    writeSkinAttachments(defSkin);
    body.varint(extraSkins.length, true);
    for (const sk of extraSkins) {
      body.str(sk.name);
      if (noness) body.rgba(sk.color, "9b9b9bff");
      const bs = sk.bones || [];
      body.varint(bs.length, true);
      for (const b of bs) body.varint(boneIdx.get(b) ?? 0, true);
      const cs = sk.constraints || [];
      body.varint(cs.length, true);
      for (const c of cs) body.varint(conIdx.get(c) ?? 0, true);
      writeSkinAttachments(sk);
    }

    const evEntries = Object.entries(doc.events || {});
    const evIdx = new Map(evEntries.map(([n], i) => [n, i]));
    body.varint(evEntries.length, true);
    for (const [name, ev] of evEntries) {
      body.str(name);
      body.varint(ev.int || 0, false);
      body.f32(ev.float || 0);
      body.str(ev.string ?? null);
      body.str(ev.audio ?? null);
      if (ev.audio) { body.f32(ev.volume ?? 1); body.f32(ev.balance || 0); }
    }

    const writeCurve = (fr, dims) => {
      if (fr.curve === "stepped") { body.u8(1); return; }
      if (Array.isArray(fr.curve) && fr.curve.length >= 4) {
        body.u8(2);
        for (let d = 0; d < dims; d++) {
          const base = Math.min(d * 4, fr.curve.length - 4);
          for (let k = 0; k < 4; k++) body.f32(fr.curve[base + k] ?? 0);
        }
        return;
      }
      body.u8(0);
    };

    const countBezier = (frames, dims) => {
      let c = 0;
      for (let i = 0; i + 1 < frames.length; i++) if (Array.isArray(frames[i]?.curve)) c++;
      return Math.max(c * dims, c);
    };

    const animEntries = Object.entries(doc.animations || {});
    body.varint(animEntries.length, true);
    for (const [animName, anim] of animEntries) {
      const slotTls = Object.entries(anim.slots || {});
      const boneTls = Object.entries(anim.bones || {});
      const ikTls = Object.entries(anim.ik || {});
      const tfTls = Object.entries(anim.transform || {});
      const physTls = Object.entries(anim.physics || {});
      const attTls = Object.entries(anim.attachments || {});
      const drawFrames = anim.drawOrder || [];
      const evFrames = anim.events || [];

      let totalTl = 0;
      for (const [, m] of slotTls) totalTl += Object.keys(m || {}).length;
      for (const [, m] of boneTls) totalTl += Object.keys(m || {}).length;
      totalTl += ikTls.length + tfTls.length;
      for (const [, m] of physTls) totalTl += Object.keys(m || {}).length;
      for (const [, sm] of attTls) for (const [, am] of Object.entries(sm || {})) totalTl += Object.keys(am || {}).length;
      if (drawFrames.length) totalTl += 1;
      if (evFrames.length) totalTl += 1;

      body.str(animName);
      body.varint(totalTl, true);

      body.varint(slotTls.length, true);
      for (const [sName, sMap] of slotTls) {
        body.varint(slotIdx.get(sName) ?? 0, true);
        const tracks = Object.entries(sMap || {});
        body.varint(tracks.length, true);
        for (const [tName, frames] of tracks) {
          const fc = (frames || []).length;
          if (tName === "attachment") {
            body.u8(0); body.varint(fc, true);
            for (const fr of frames) { body.f32(fr.time || 0); body.strRef(fr.name ?? null); }
          } else if (tName === "rgba" || tName === "color") {
            body.u8(1); body.varint(fc, true); body.varint(countBezier(frames, 4), true);
            for (let fi = 0; fi < fc; fi++) {
              body.f32(frames[fi].time || 0); body.rgba(frames[fi].color, "ffffffff");
              if (fi > 0) writeCurve(frames[fi - 1], 4);
            }
          } else if (tName === "rgb") {
            body.u8(2); body.varint(fc, true); body.varint(countBezier(frames, 3), true);
            for (let fi = 0; fi < fc; fi++) {
              body.f32(frames[fi].time || 0);
              const col = String(frames[fi].color || "ffffff").replace("#", "").padEnd(6, "f");
              body.u8(parseInt(col.slice(0, 2), 16) || 0); body.u8(parseInt(col.slice(2, 4), 16) || 0); body.u8(parseInt(col.slice(4, 6), 16) || 0);
              if (fi > 0) writeCurve(frames[fi - 1], 3);
            }
          } else if (tName === "rgba2") {
            body.u8(3); body.varint(fc, true); body.varint(countBezier(frames, 7), true);
            for (let fi = 0; fi < fc; fi++) {
              body.f32(frames[fi].time || 0);
              body.rgba(frames[fi].light, "ffffffff");
              const dk = String(frames[fi].dark || "ffffff").replace("#", "").padEnd(6, "f");
              body.u8(parseInt(dk.slice(0, 2), 16) || 0); body.u8(parseInt(dk.slice(2, 4), 16) || 0); body.u8(parseInt(dk.slice(4, 6), 16) || 0);
              if (fi > 0) writeCurve(frames[fi - 1], 7);
            }
          } else if (tName === "rgb2") {
            body.u8(4); body.varint(fc, true); body.varint(countBezier(frames, 6), true);
            for (let fi = 0; fi < fc; fi++) {
              body.f32(frames[fi].time || 0);
              const lt = String(frames[fi].light || "ffffff").replace("#", "").padEnd(6, "f");
              const dk = String(frames[fi].dark || "ffffff").replace("#", "").padEnd(6, "f");
              body.u8(parseInt(lt.slice(0, 2), 16) || 0); body.u8(parseInt(lt.slice(2, 4), 16) || 0); body.u8(parseInt(lt.slice(4, 6), 16) || 0);
              body.u8(parseInt(dk.slice(0, 2), 16) || 0); body.u8(parseInt(dk.slice(2, 4), 16) || 0); body.u8(parseInt(dk.slice(4, 6), 16) || 0);
              if (fi > 0) writeCurve(frames[fi - 1], 6);
            }
          } else {
            body.u8(5); body.varint(fc, true); body.varint(countBezier(frames, 1), true);
            for (let fi = 0; fi < fc; fi++) {
              body.f32(frames[fi].time || 0);
              body.u8(Math.round((frames[fi].alpha ?? frames[fi].value ?? 1) * 255));
              if (fi > 0) writeCurve(frames[fi - 1], 1);
            }
          }
        }
      }

      body.varint(boneTls.length, true);
      for (const [bName, bMap] of boneTls) {
        body.varint(boneIdx.get(bName) ?? 0, true);
        const tracks = Object.entries(bMap || {});
        body.varint(tracks.length, true);
        for (const [tName, frames] of tracks) {
          const fc = (frames || []).length;
          if (tName === "inherit") {
            body.u8(10); body.varint(fc, true);
            for (const fr of frames) { body.f32(fr.time || 0); body.u8(Math.max(0, INHERIT_NAMES.indexOf(fr.inherit || "normal"))); }
            continue;
          }
          const table = {
            rotate: [0, 1, 0], translate: [1, 2, 0], translatex: [2, 1, 0], translatey: [3, 1, 0],
            scale: [4, 2, 1], scalex: [5, 1, 1], scaley: [6, 1, 1],
            shear: [7, 2, 0], shearx: [8, 1, 0], sheary: [9, 1, 0],
          };
          const [code, dims, defVal] = table[tName] || [0, 1, 0];
          body.u8(code); body.varint(fc, true); body.varint(countBezier(frames, dims), true);
          for (let fi = 0; fi < fc; fi++) {
            const fr = frames[fi];
            body.f32(fr.time || 0);
            if (dims === 2) {
              body.f32(fr.x ?? defVal); body.f32(fr.y ?? defVal);
            } else {
              body.f32(fr.value ?? fr.angle ?? defVal);
            }
            if (fi > 0) writeCurve(frames[fi - 1], dims);
          }
        }
      }

      body.varint(ikTls.length, true);
      for (const [cName, frames] of ikTls) {
        const ci = conIdx.get(cName) ?? 0;
        const defBend = cons[ci]?.bendPositive ?? true;
        body.varint(ci, true);
        const fc = (frames || []).length;
        body.varint(fc, true); body.varint(countBezier(frames, 2), true);
        for (let fi = 0; fi < fc; fi++) {
          const fr = frames[fi];
          const mix = fr.mix ?? 1, soft = fr.softness ?? 0;
          const prev = fi > 0 ? frames[fi - 1] : null;
          const ctype = prev?.curve === "stepped" ? 1 : Array.isArray(prev?.curve) ? 2 : 0;
          let fl = Math.abs(mix - 1) < 1e-6 ? 1 : Math.abs(mix) < 1e-6 ? 2 : 3;
          fl |= (ctype << 6) | (Math.abs(soft) > 1e-6 ? 4 : 0) | ((fr.bendPositive ?? defBend) ? 8 : 0) |
            (fr.compress ? 16 : 0) | (fr.stretch ? 32 : 0);
          body.u8(fl);
          body.f32(fr.time || 0);
          if ((fl & 3) === 3) body.f32(mix);
          if (fl & 4) body.f32(soft);
          if (ctype === 2) for (let c = 0; c < 8; c++) body.f32(prev.curve[c] ?? 0);
        }
      }

      body.varint(tfTls.length, true);
      for (const [cName, frames] of tfTls) {
        const ci = conIdx.get(cName) ?? 0;
        const con = cons[ci] || {};
        const active = TR_PROP_NAMES.map(k => Boolean(con.properties?.[k]));
        body.varint(ci, true);
        const fc = (frames || []).length;
        body.varint(fc, true); body.varint(countBezier(frames, 6), true);
        for (let fi = 0; fi < fc; fi++) {
          const fr = frames[fi];
          body.f32(fr.time || 0);
          for (let mi = 0; mi < 6; mi++) body.f32(fr[TR_MIX_NAMES[mi]] ?? (active[mi] ? 1 : 0));
          if (fi > 0) writeCurve(frames[fi - 1], 6);
        }
      }

      body.varint(0, true); // path

      body.varint(physTls.length, true);
      for (const [cName, pmap] of physTls) {
        body.varint(conIdx.get(cName) ?? 0, true);
        const tracks = Object.entries(pmap || {});
        body.varint(tracks.length, true);
        for (const [tName, frames] of tracks) {
          const tt = Math.max(0, PHYS_TL_NAMES.indexOf(tName));
          const fc = (frames || []).length;
          body.u8(tt); body.varint(fc, true);
          if (tt === 7) {
            for (const fr of frames) body.f32(fr.time || 0);
          } else {
            body.varint(countBezier(frames, 1), true);
            for (let fi = 0; fi < fc; fi++) {
              body.f32(frames[fi].time || 0); body.f32(frames[fi].value ?? 0);
              if (fi > 0) writeCurve(frames[fi - 1], 1);
            }
          }
        }
      }

      body.varint(0, true); // slider

      body.varint(attTls.length, true);
      for (const [skName, slMap] of attTls) {
        body.varint(skinIdx.get(skName) ?? 0, true);
        const sEntries = Object.entries(slMap || {});
        body.varint(sEntries.length, true);
        for (const [slName, aMap] of sEntries) {
          body.varint(slotIdx.get(slName) ?? 0, true);
          const aEntries = Object.entries(aMap || {});
          body.varint(aEntries.length, true);
          for (const [attName, attTl] of aEntries) {
            const frames = Array.isArray(attTl) ? attTl : (attTl?.deform || []);
            body.strRef(attName); body.u8(0);
            const fc = frames.length;
            body.varint(fc, true); body.varint(countBezier(frames, 1), true);
            for (let fi = 0; fi < fc; fi++) {
              const fr = frames[fi];
              body.f32(fr.time || 0);
              if (fi > 0) writeCurve(frames[fi - 1], 1);
              const vs = fr.vertices || [];
              body.varint(vs.length, true);
              if (vs.length > 0) {
                body.varint(fr.offset || 0, true);
                for (const v of vs) body.f32(v);
              }
            }
          }
        }
      }

      body.varint(drawFrames.length, true);
      for (const fr of drawFrames) {
        body.f32(fr.time || 0);
        const offs = fr.offsets || [];
        body.varint(offs.length, true);
        for (const o of offs) {
          body.varint(slotIdx.get(o.slot) ?? 0, true);
          body.varint(o.offset | 0, true);
        }
      }

      body.varint(0, true);
      body.varint(evFrames.length, true);
      for (const fr of evFrames) {
        body.f32(fr.time || 0);
        const ei = evIdx.get(fr.name) ?? 0;
        const defEv = evEntries[ei]?.[1];
        body.varint(ei, true);
        body.varint((fr.int ?? defEv?.int) || 0, false);
        body.f32((fr.float ?? defEv?.float) || 0);
        if (fr.string !== undefined) { body.bool(true); body.str(fr.string); } else body.bool(false);
        if (defEv?.audio) {
          body.f32(fr.volume ?? defEv.volume ?? 1);
          body.f32(fr.balance ?? defEv.balance ?? 0);
        }
      }
      body.i32(-1);
    }

    const strTbl = new BinWriter();
    strTbl.varint(body.strings.length, true);
    for (const s of body.strings) strTbl.str(s);

    const p1 = hdr.finish();
    const p2 = strTbl.finish();
    const p3 = body.finish();
    const combined = new Uint8Array(p1.length + p2.length + p3.length);
    combined.set(p1, 0);
    combined.set(p2, p1.length);
    combined.set(p3, p1.length + p2.length);
    return combined;
  }

  // ── Pure-JS Spine Evaluator (Pose, IK, Skins, Batches) ──────────────────────

  function parseRgbaFloats(hex, def = [1, 1, 1, 1]) {
    if (!hex || typeof hex !== "string") return def;
    const c = hex.replace(/^#/, "");
    if (c.length < 6) return def;
    const r = parseInt(c.slice(0, 2), 16) / 255;
    const g = parseInt(c.slice(2, 4), 16) / 255;
    const b = parseInt(c.slice(4, 6), 16) / 255;
    const a = c.length >= 8 ? parseInt(c.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }

  function packColorLe(r, g, b, a) {
    const rb = Math.max(0, Math.min(255, Math.round(r * 255)));
    const gb = Math.max(0, Math.min(255, Math.round(g * 255)));
    const bb = Math.max(0, Math.min(255, Math.round(b * 255)));
    const ab = Math.max(0, Math.min(255, Math.round(a * 255)));
    return (((ab << 24) | (bb << 16) | (gb << 8) | rb) >>> 0);
  }

  function evalBezierT(x1, y1, x2, y2, u) {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    let lo = 0, hi = 1;
    for (let i = 0; i < 12; i++) {
      const t = (lo + hi) * 0.5;
      const omt = 1 - t;
      const x = 3 * omt * omt * t * x1 + 3 * omt * t * t * x2 + t * t * t;
      if (x < u) lo = t; else hi = t;
    }
    const t = (lo + hi) * 0.5;
    const omt = 1 - t;
    return 3 * omt * omt * t * y1 + 3 * omt * t * t * y2 + t * t * t;
  }

  function evalCurveProgress(f0, f1, time, dimIdx = 0) {
    const t0 = f0.time || 0;
    const t1 = f1.time || 0;
    if (t1 <= t0) return 0;
    if (f0.curve === "stepped") return 0;
    const percent = Math.max(0, Math.min(1, (time - t0) / (t1 - t0)));
    if (Array.isArray(f0.curve) && f0.curve.length >= 4) {
      if (f0.curve.length >= 4 * (dimIdx + 1) && f0.curve.length > 4) {
        const cx1 = f0.curve[dimIdx * 4], cy1 = f0.curve[dimIdx * 4 + 1];
        const cx2 = f0.curve[dimIdx * 4 + 2], cy2 = f0.curve[dimIdx * 4 + 3];
        const u = evalBezierT((cx1 - t0) / (t1 - t0), cy1, (cx2 - t0) / (t1 - t0), cy2, percent);
        return u;
      }
      return evalBezierT(f0.curve[0], f0.curve[1], f0.curve[2], f0.curve[3], percent);
    }
    return percent;
  }

  function sampleTrack1D(frames, time, key, fallback) {
    if (!frames?.length) return fallback;
    if (time <= (frames[0].time || 0)) return frames[0][key] ?? fallback;
    const last = frames[frames.length - 1];
    if (time >= (last.time || 0)) return last[key] ?? fallback;
    for (let i = 0; i < frames.length - 1; i++) {
      const f0 = frames[i], f1 = frames[i + 1];
      if (time < (f1.time || 0)) {
        const p = evalCurveProgress(f0, f1, time);
        const v0 = f0[key] ?? fallback;
        const v1 = f1[key] ?? fallback;
        return v0 + (v1 - v0) * p;
      }
    }
    return last[key] ?? fallback;
  }

  function sampleRotateTrack(frames, time, setupRot) {
    if (!frames?.length) return setupRot;
    const val = f => f.angle ?? f.value ?? 0;
    if (time <= (frames[0].time || 0)) return setupRot + val(frames[0]);
    const last = frames[frames.length - 1];
    if (time >= (last.time || 0)) return setupRot + val(last);
    for (let i = 0; i < frames.length - 1; i++) {
      const f0 = frames[i], f1 = frames[i + 1];
      if (time < (f1.time || 0)) {
        const p = evalCurveProgress(f0, f1, time);
        const r0 = val(f0), r1 = val(f1);
        const diff = ((((r1 - r0) % 360) + 540) % 360) - 180;
        return setupRot + r0 + diff * p;
      }
    }
    return setupRot + val(last);
  }

  function sampleTrack2D(frames, time, setupX, setupY, multiplicative = false) {
    if (!frames?.length) return [setupX, setupY];
    const getXY = f => [f.x ?? (multiplicative ? 1 : 0), f.y ?? (multiplicative ? 1 : 0)];
    let rx, ry;
    if (time <= (frames[0].time || 0)) [rx, ry] = getXY(frames[0]);
    else {
      const last = frames[frames.length - 1];
      if (time >= (last.time || 0)) [rx, ry] = getXY(last);
      else {
        [rx, ry] = getXY(last);
        for (let i = 0; i < frames.length - 1; i++) {
          const f0 = frames[i], f1 = frames[i + 1];
          if (time < (f1.time || 0)) {
            const p = evalCurveProgress(f0, f1, time);
            const [x0, y0] = getXY(f0), [x1, y1] = getXY(f1);
            rx = x0 + (x1 - x0) * p;
            ry = y0 + (y1 - y0) * p;
            break;
          }
        }
      }
    }
    return multiplicative ? [setupX * rx, setupY * ry] : [setupX + rx, setupY + ry];
  }

  function updateBoneWorld(b, parent) {
    const rad = ((b.rotation + b.shearX) * Math.PI) / 180;
    const rad2 = ((b.rotation + 90 + b.shearY) * Math.PI) / 180;
    const la = Math.cos(rad) * b.scaleX;
    const lc = Math.sin(rad) * b.scaleX;
    const lb = Math.cos(rad2) * b.scaleY;
    const ld = Math.sin(rad2) * b.scaleY;
    if (!parent) {
      b.worldX = b.x; b.worldY = b.y;
      b.a = la; b.b = lb; b.c = lc; b.d = ld;
      return;
    }
    const mode = b.transform || b.inherit || "normal";
    if (mode === "normal") {
      b.worldX = parent.worldX + parent.a * b.x + parent.b * b.y;
      b.worldY = parent.worldY + parent.c * b.x + parent.d * b.y;
      b.a = parent.a * la + parent.b * lc;
      b.b = parent.a * lb + parent.b * ld;
      b.c = parent.c * la + parent.d * lc;
      b.d = parent.c * lb + parent.d * ld;
    } else if (mode === "onlyTranslation") {
      b.worldX = parent.worldX + parent.a * b.x + parent.b * b.y;
      b.worldY = parent.worldY + parent.c * b.x + parent.d * b.y;
      b.a = la; b.b = lb; b.c = lc; b.d = ld;
    } else {
      b.worldX = parent.worldX + parent.a * b.x + parent.b * b.y;
      b.worldY = parent.worldY + parent.c * b.x + parent.d * b.y;
      const ps = Math.hypot(parent.a, parent.c) || 1;
      const pa = parent.a / ps, pc = parent.c / ps;
      b.a = pa * la - pc * lc;
      b.b = pa * lb - pc * ld;
      b.c = pc * la + pa * lc;
      b.d = pc * lb + pa * ld;
    }
  }

  function applyIk1(bone, target, mix, bonesByIndex) {
    const parent = bone.parent_index !== null ? bonesByIndex[bone.parent_index] : null;
    const pa = parent ? parent.a : 1, pb = parent ? parent.b : 0;
    const pc = parent ? parent.c : 0, pd = parent ? parent.d : 1;
    const targetRot = Math.atan2(target.worldY - bone.worldY, target.worldX - bone.worldX);
    const curRot = Math.atan2(bone.c, bone.a);
    let diff = ((((targetRot - curRot) * 180 / Math.PI) % 360) + 540) % 360 - 180;
    bone.rotation += diff * mix;
    updateBoneWorld(bone, parent);
    void pa; void pb; void pc; void pd;
  }

  function applyIk2(parentB, childB, target, mix, bendDir, bonesByIndex) {
    if (mix === 0) return;
    const px = parentB.worldX, py = parentB.worldY;
    const l1 = Math.max(0.001, parentB.length * Math.hypot(parentB.a, parentB.c));
    const l2 = Math.max(0.001, childB.length * Math.hypot(childB.a, childB.c));
    const tx = target.worldX - px, ty = target.worldY - py;
    const dd = tx * tx + ty * ty;
    const baseAngle = Math.atan2(ty, tx);
    let cosAngle2 = (dd - l1 * l1 - l2 * l2) / (2 * l1 * l2);
    cosAngle2 = Math.max(-1, Math.min(1, cosAngle2));
    const a2 = Math.acos(cosAngle2) * (bendDir >= 0 ? 1 : -1);
    const adj1 = Math.atan2(l2 * Math.sin(a2), l1 + l2 * Math.cos(a2));
    const a1World = baseAngle - adj1;

    const pParent = parentB.parent_index !== null ? bonesByIndex[parentB.parent_index] : null;
    const curA1 = Math.atan2(parentB.c, parentB.a);
    const d1 = ((((a1World - curA1) * 180 / Math.PI) % 360) + 540) % 360 - 180;
    parentB.rotation += d1 * mix;
    updateBoneWorld(parentB, pParent);
    updateBoneWorld(childB, parentB);

    const curA2World = Math.atan2(childB.c, childB.a);
    const targetA2World = a1World + a2;
    const d2 = ((((targetA2World - curA2World) * 180 / Math.PI) % 360) + 540) % 360 - 180;
    childB.rotation += d2 * mix;
    updateBoneWorld(childB, parentB);
  }

  function evaluateSessionPose(session, animName = null, time = 0, overrides = null) {
    const doc = session.sourceJson;
    const jsonBones = doc?.bones || [];
    const boneIdx = new Map(jsonBones.map((b, i) => [b.name, i]));
    const bones = jsonBones.map((b, i) => ({
      name: b.name,
      parent_index: b.parent && boneIdx.has(b.parent) ? boneIdx.get(b.parent) : null,
      length: Number(b.length || 0),
      x: Number(b.x || 0),
      y: Number(b.y || 0),
      rotation: Number(b.rotation || 0),
      scale_x: b.scaleX !== undefined ? Number(b.scaleX) : 1,
      scale_y: b.scaleY !== undefined ? Number(b.scaleY) : 1,
      scaleX: b.scaleX !== undefined ? Number(b.scaleX) : 1,
      scaleY: b.scaleY !== undefined ? Number(b.scaleY) : 1,
      shearX: Number(b.shearX || 0),
      shearY: Number(b.shearY || 0),
      transform: b.transform || b.inherit || "normal",
      color: b.color || null,
      ik: false,
      worldX: 0, worldY: 0, a: 1, b: 0, c: 0, d: 1,
    }));

    const anim = animName && doc?.animations?.[animName] ? doc.animations[animName] : null;
    if (anim?.bones) {
      for (const [bname, tracks] of Object.entries(anim.bones)) {
        const idx = boneIdx.get(bname);
        if (idx === undefined) continue;
        const b = bones[idx];
        const sb = jsonBones[idx];
        if (tracks.rotate) b.rotation = sampleRotateTrack(tracks.rotate, time, Number(sb.rotation || 0));
        if (tracks.translate) {
          const [nx, ny] = sampleTrack2D(tracks.translate, time, Number(sb.x || 0), Number(sb.y || 0), false);
          b.x = nx; b.y = ny;
        }
        if (tracks.scale) {
          const [sx, sy] = sampleTrack2D(tracks.scale, time, Number(sb.scaleX ?? 1), Number(sb.scaleY ?? 1), true);
          b.scaleX = sx; b.scaleY = sy; b.scale_x = sx; b.scale_y = sy;
        }
        if (tracks.shear) {
          const [hx, hy] = sampleTrack2D(tracks.shear, time, Number(sb.shearX || 0), Number(sb.shearY || 0), false);
          b.shearX = hx; b.shearY = hy;
        }
      }
    }

    if (overrides) {
      for (const ov of overrides) {
        const idx = boneIdx.get(ov.bone);
        if (idx === undefined) continue;
        const b = bones[idx];
        b.x = ov.x; b.y = ov.y; b.rotation = ov.rotation;
        b.scaleX = ov.scale_x; b.scaleY = ov.scale_y;
        b.scale_x = ov.scale_x; b.scale_y = ov.scale_y;
      }
    }

    for (let i = 0; i < bones.length; i++) {
      const p = bones[i].parent_index !== null ? bones[bones[i].parent_index] : null;
      updateBoneWorld(bones[i], p);
    }

    for (const c of doc?.ik || []) {
      const target = bones[boneIdx.get(c.target)];
      const cb = (c.bones || []).map(n => bones[boneIdx.get(n)]).filter(Boolean);
      if (!target || !cb.length) continue;
      for (const b of cb) b.ik = true;
      const mix = anim?.ik?.[c.name] ? sampleTrack1D(anim.ik[c.name], time, "mix", c.mix ?? 1) : (c.mix ?? 1);
      if (cb.length === 1) applyIk1(cb[0], target, mix, bones);
      else if (cb.length >= 2) applyIk2(cb[0], cb[1], target, mix, c.bendPositive === false ? -1 : 1, bones);
      // Update downstream descendants
      for (let i = 0; i < bones.length; i++) {
        const p = bones[i].parent_index !== null ? bones[bones[i].parent_index] : null;
        updateBoneWorld(bones[i], p);
      }
    }

    // Build active skin attachment resolver
    const skinsArr = Array.isArray(doc?.skins)
      ? doc.skins
      : Object.entries(doc?.skins || {}).map(([name, attachments]) => ({ name, attachments }));
    const skinMap = new Map(skinsArr.map(s => [s.name, s.attachments || {}]));
    const searchSkins = [...session.activeSkins.filter(n => n !== "default"), "default"];

    const findAttachment = (slotName, attName) => {
      for (const sk of searchSkins) {
        const atts = skinMap.get(sk)?.[slotName];
        if (atts && atts[attName]) return { skin: sk, att: atts[attName] };
      }
      return null;
    };

    const slots = doc?.slots || [];
    let drawSlots = slots.map((s, i) => ({ ...s, _idx: i }));
    if (anim?.drawOrder?.length) {
      let activeFrame = null;
      for (const fr of anim.drawOrder) {
        if ((fr.time || 0) <= time + 1e-5) activeFrame = fr;
      }
      if (activeFrame?.offsets?.length) {
        const slotIdxByName = new Map(slots.map((s, i) => [s.name, i]));
        const nextOrder = new Array(slots.length).fill(null);
        const unchanged = [];
        for (let i = 0; i < slots.length; i++) unchanged.push(i);
        const offMap = new Map(activeFrame.offsets.map(o => [o.slot, o.offset | 0]));
        const placed = new Set();
        for (const o of activeFrame.offsets) {
          const si = slotIdxByName.get(o.slot);
          if (si === undefined) continue;
          const targetIdx = Math.max(0, Math.min(slots.length - 1, si + (o.offset | 0)));
          nextOrder[targetIdx] = slots[si];
          placed.add(si);
        }
        let cursor = 0;
        for (let i = 0; i < slots.length; i++) {
          if (placed.has(i)) continue;
          while (nextOrder[cursor]) cursor++;
          nextOrder[cursor] = slots[i];
        }
        drawSlots = nextOrder.filter(Boolean);
      }
    }

    const batches = [];
    for (const sl of drawSlots) {
      let attName = sl.attachment ?? null;
      const slTracks = anim?.slots?.[sl.name];
      if (slTracks?.attachment?.length) {
        attName = sl.attachment ?? null;
        for (const fr of slTracks.attachment) {
          if ((fr.time || 0) <= time + 1e-5) attName = fr.name ?? null;
        }
      }
      if (!attName) continue;
      let col = parseRgbaFloats(sl.color, [1, 1, 1, 1]);
      if (slTracks?.color?.length) {
        const frames = slTracks.color;
        if (time <= (frames[0].time || 0)) col = parseRgbaFloats(frames[0].color);
        else if (time >= (frames[frames.length - 1].time || 0)) col = parseRgbaFloats(frames[frames.length - 1].color);
        else {
          for (let i = 0; i < frames.length - 1; i++) {
            const f0 = frames[i], f1 = frames[i + 1];
            if (time < (f1.time || 0)) {
              const p = evalCurveProgress(f0, f1, time);
              const c0 = parseRgbaFloats(f0.color), c1 = parseRgbaFloats(f1.color);
              col = c0.map((v, k) => v + (c1[k] - v) * p);
              break;
            }
          }
        }
      }

      const found = findAttachment(sl.name, attName);
      if (!found) continue;
      let att = found.att;
      let attType = att.type || "region";
      if (attType === "linkedmesh") {
        const parentSkin = att.skin || "default";
        const parentAtt = skinMap.get(parentSkin)?.[sl.name]?.[att.parent];
        if (parentAtt) att = { ...parentAtt, ...att, uvs: parentAtt.uvs, triangles: parentAtt.triangles, vertices: parentAtt.vertices, hull: parentAtt.hull, type: "mesh" };
        attType = "mesh";
      }

      const bone = bones[boneIdx.get(sl.bone)];
      if (!bone) continue;

      const regKey = att.path || att.name || attName;
      const regHit = session.atlasDoc?.regionMap?.get(regKey);
      const pageIndex = regHit ? regHit.pageIndex : 0;
      const reg = regHit?.region;
      const page = regHit ? session.atlasDoc.pages[pageIndex] : null;
      const pw = page?.width || 1, ph = page?.height || 1;
      const rot90 = reg ? (reg.rotate === 90) : false;
      const u = reg ? reg.x / pw : 0;
      const v = reg ? reg.y / ph : 0;
      const u2 = reg ? (reg.x + (rot90 ? reg.height : reg.width)) / pw : 1;
      const v2 = reg ? (reg.y + (rot90 ? reg.width : reg.height)) / ph : 1;

      const attCol = parseRgbaFloats(att.color, [1, 1, 1, 1]);
      const packed = packColorLe(col[0] * attCol[0], col[1] * attCol[1], col[2] * attCol[2], col[3] * attCol[3]);
      const blendMode = Math.max(0, BLEND_NAMES.indexOf(sl.blend || "normal"));

      if (attType === "region") {
        const w = Number(att.width || reg?.origWidth || reg?.width || 32);
        const h = Number(att.height || reg?.origHeight || reg?.height || 32);
        const rw = reg ? reg.width : w;
        const rh = reg ? reg.height : h;
        const ow = reg ? (reg.origWidth || rw) : w;
        const oh = reg ? (reg.origHeight || rh) : h;
        const ox = reg ? reg.offsetX : 0;
        const oy = reg ? reg.offsetY : 0;
        const sx = (att.scaleX ?? 1) * (w / ow);
        const sy = (att.scaleY ?? 1) * (h / oh);
        const lx = (-w / 2) * (att.scaleX ?? 1) + ox * sx;
        const ly = (-h / 2) * (att.scaleY ?? 1) + oy * sy;
        const lx2 = lx + rw * sx;
        const ly2 = ly + rh * sy;
        const rad = ((att.rotation || 0) * Math.PI) / 180;
        const cosR = Math.cos(rad), sinR = Math.sin(rad);
        const ax = att.x || 0, ay = att.y || 0;

        const blx = lx * cosR - ly * sinR + ax, bly = lx * sinR + ly * cosR + ay;
        const ulx = lx * cosR - ly2 * sinR + ax, uly = lx * sinR + ly2 * cosR + ay;
        const urx = lx2 * cosR - ly2 * sinR + ax, ury = lx2 * sinR + ly2 * cosR + ay;
        const brx = lx2 * cosR - ly * sinR + ax, bry = lx2 * sinR + ly * cosR + ay;

        const toWorld = (px, py) => ({
          x: bone.worldX + bone.a * px + bone.b * py,
          y: bone.worldY + bone.c * px + bone.d * py,
        });
        const pBR = toWorld(brx, bry);
        const pBL = toWorld(blx, bly);
        const pUL = toWorld(ulx, uly);
        const pUR = toWorld(urx, ury);

        // Match spine-cpp RegionAttachment::computeWorldVertices & setUVs index-for-index
        const uvs = rot90
          ? [[u2, v], [u2, v2], [u, v2], [u, v]]
          : [[u2, v2], [u, v2], [u, v], [u2, v]];

        batches.push({
          page_index: pageIndex,
          blend_mode: blendMode,
          slot_name: sl.name,
          attachment_name: attName,
          is_mesh: false,
          vertices: [
            { x: pBR.x, y: pBR.y, u: uvs[0][0], v: uvs[0][1], color: packed },
            { x: pBL.x, y: pBL.y, u: uvs[1][0], v: uvs[1][1], color: packed },
            { x: pUL.x, y: pUL.y, u: uvs[2][0], v: uvs[2][1], color: packed },
            { x: pUR.x, y: pUR.y, u: uvs[3][0], v: uvs[3][1], color: packed },
          ],
          indices: [0, 1, 2, 2, 3, 0],
        });
      } else if (attType === "mesh" && Array.isArray(att.uvs) && Array.isArray(att.triangles)) {
        const vc = Math.floor(att.uvs.length / 2);
        const vertsRaw = att.vertices || [];
        const weighted = vertsRaw.length > vc * 2;
        const deg = reg?.rotate || 0;
        const rU = u, rV = v, rU2 = u2, rV2 = v2;
        const rw = reg ? reg.width : 1, rh = reg ? reg.height : 1;
        const ow = reg ? (reg.origWidth || rw) : rw, oh = reg ? (reg.origHeight || rh) : rh;
        const ox = reg ? reg.offsetX : 0, oy = reg ? reg.offsetY : 0;

        const outVerts = [];
        let p = 0;
        for (let k = 0; k < vc; k++) {
          let wx = 0, wy = 0;
          if (!weighted) {
            const lx = vertsRaw[k * 2] || 0, ly = vertsRaw[k * 2 + 1] || 0;
            wx = bone.worldX + bone.a * lx + bone.b * ly;
            wy = bone.worldY + bone.c * lx + bone.d * ly;
          } else {
            const bc = vertsRaw[p++] | 0;
            for (let j = 0; j < bc; j++) {
              const bi = vertsRaw[p++] | 0;
              const bx = vertsRaw[p++] || 0, by = vertsRaw[p++] || 0, w = vertsRaw[p++] || 0;
              const bb = bones[bi] || bone;
              wx += (bb.worldX + bb.a * bx + bb.b * by) * w;
              wy += (bb.worldY + bb.c * bx + bb.d * by) * w;
            }
          }
          const ru = att.uvs[k * 2] || 0, rv = att.uvs[k * 2 + 1] || 0;
          let tu = ru, tv = rv;
          if (reg) {
            if (deg === 90) {
              const tw = rh / Math.max(1e-6, rU2 - rU), th = rw / Math.max(1e-6, rV2 - rV);
              const bu = rU - (oh - oy - rh) / tw, bv = rV - (ow - ox - rw) / th;
              tu = bu + rv * (oh / tw);
              tv = bv + (1 - ru) * (ow / th);
            } else if (deg === 180) {
              const tw = rw / Math.max(1e-6, rU2 - rU), th = rh / Math.max(1e-6, rV2 - rV);
              const bu = rU - (ow - ox - rw) / tw, bv = rV - oy / th;
              tu = bu + (1 - ru) * (ow / tw);
              tv = bv + (1 - rv) * (oh / th);
            } else if (deg === 270) {
              const tw = rw / Math.max(1e-6, rU2 - rU), th = rh / Math.max(1e-6, rV2 - rV);
              const bu = rU - oy / tw, bv = rV - ox / th;
              tu = bu + (1 - rv) * (oh / tw);
              tv = bv + ru * (ow / th);
            } else {
              const tw = rw / Math.max(1e-6, rU2 - rU), th = rh / Math.max(1e-6, rV2 - rV);
              const bu = rU - ox / tw, bv = rV - (oh - oy - rh) / th;
              tu = bu + ru * (ow / tw);
              tv = bv + rv * (oh / th);
            }
          }
          outVerts.push({ x: wx, y: wy, u: tu, v: tv, color: packed });
        }
        batches.push({
          page_index: pageIndex,
          blend_mode: blendMode,
          slot_name: sl.name,
          attachment_name: attName,
          is_mesh: true,
          vertices: outVerts,
          indices: att.triangles,
        });
      }
    }

    const boneInfos = bones.map(b => ({
      name: b.name,
      parent_index: b.parent_index,
      length: b.length,
      x: b.x,
      y: b.y,
      rotation: b.rotation,
      scale_x: b.scaleX,
      scale_y: b.scaleY,
      world_x: b.worldX,
      world_y: b.worldY,
      a: b.a,
      b: b.b,
      c: b.c,
      d: b.d,
      color: b.color,
      ik: b.ik,
    }));

    return { batches, bones: boneInfos };
  }

  // ── Session Summary & JSON Editors ──────────────────────────────────────────

  function computeAnimDuration(anim) {
    let maxT = 0;
    const scan = node => {
      if (Array.isArray(node)) {
        for (const item of node) {
          if (item && typeof item === "object" && typeof item.time === "number") {
            maxT = Math.max(maxT, item.time);
          }
        }
      } else if (node && typeof node === "object") {
        for (const v of Object.values(node)) scan(v);
      }
    };
    scan(anim);
    return maxT;
  }

  function buildSummary(session) {
    const doc = session.sourceJson;
    const pose = evaluateSessionPose(session);
    const setupPose = evaluateSessionPose({ ...session, activeSkins: [] });
    const boneTransforms = {};
    for (const b of doc.bones || []) {
      boneTransforms[b.name] = b.transform || b.inherit || "normal";
    }
    const slots = (doc.slots || []).map(sl => {
      const c = parseRgbaFloats(sl.color, [1, 1, 1, 1]);
      return {
        name: sl.name,
        bone_name: sl.bone || "",
        attachment_name: sl.attachment ?? null,
        color: { r: c[0], g: c[1], b: c[2], a: c[3] },
      };
    });

    const skinsRaw = Array.isArray(doc.skins)
      ? doc.skins
      : Object.entries(doc.skins || {}).map(([name, attachments]) => ({ name, attachments }));
    const skinAttachments = [];
    const attachmentDetails = [];
    const meshes = [];
    const skins = skinsRaw.map(sk => {
      const attsMap = sk.attachments || {};
      const slotList = Object.keys(attsMap).sort().map(slotName => {
        const attNames = Object.keys(attsMap[slotName] || {}).sort();
        for (const attName of attNames) {
          const att = attsMap[slotName][attName] || {};
          const kind = att.type || "region";
          skinAttachments.push({
            skin_name: sk.name,
            slot_name: slotName,
            attachment_name: attName,
            attachment_type: kind,
          });
          attachmentDetails.push({
            skin: sk.name,
            slot: slotName,
            name: attName,
            kind,
            path: att.path ?? null,
            color: att.color ?? null,
            export: att.export !== false,
            x: Number(att.x || 0),
            y: Number(att.y || 0),
            rotation: Number(att.rotation || 0),
            scale_x: att.scaleX !== undefined ? Number(att.scaleX) : 1,
            scale_y: att.scaleY !== undefined ? Number(att.scaleY) : 1,
          });
          if (kind === "mesh") {
            const vc = Array.isArray(att.uvs) ? Math.floor(att.uvs.length / 2) : Math.floor((att.vertices?.length || 0) / 2);
            const raw = att.vertices || [];
            const editable = raw.length === vc * 2;
            const pairs = [];
            if (editable) {
              for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i], raw[i + 1]]);
            }
            meshes.push({
              id: `${sk.name}::${slotName}::${attName}`,
              skin: sk.name,
              slot: slotName,
              name: attName,
              vertex_count: vc,
              editable,
              vertices: pairs,
              x: Number(att.x || 0),
              y: Number(att.y || 0),
              rotation: Number(att.rotation || 0),
              scale_x: att.scaleX !== undefined ? Number(att.scaleX) : 1,
              scale_y: att.scaleY !== undefined ? Number(att.scaleY) : 1,
            });
          }
        }
        return { name: slotName, attachments: attNames };
      });
      return {
        name: sk.name,
        slots: slotList,
        attachment_count: slotList.reduce((acc, s) => acc + s.attachments.length, 0),
        attachments_available: true,
      };
    });

    const animations = Object.entries(doc.animations || {}).map(([name, anim]) => ({
      name,
      duration: computeAnimDuration(anim),
    }));

    const constraints = [];
    for (const kind of ["ik", "transform", "path"]) {
      for (const c of doc[kind] || []) {
        const fields = Object.entries(c)
          .filter(([k]) => !["name", "target", "bones"].includes(k))
          .map(([name, value]) => ({ name, value }));
        constraints.push({
          id: `${kind}:${c.name}`,
          kind,
          name: c.name,
          target: c.target ?? null,
          fields,
        });
      }
    }

    const timelines = [];
    const walkTl = (val, animName, path) => {
      if (Array.isArray(val)) {
        if (val.length && val.every(x => x && typeof x === "object" && !Array.isArray(x))) {
          timelines.push({
            id: `timeline-${timelines.length}`,
            animation: animName,
            path: [...path],
            label: path.join(" / "),
            keyframe_count: val.length,
            frames: val,
          });
        }
        return;
      }
      if (val && typeof val === "object") {
        for (const [k, child] of Object.entries(val)) {
          walkTl(child, animName, [...path, k]);
        }
      }
    };
    for (const [animName, anim] of Object.entries(doc.animations || {})) {
      walkTl(anim, animName, []);
    }

    return {
      source: session.inputPath,
      spine_version: session.rawSpineVersion || (session.sourceVersion === "4.3" ? "4.3.26" : "3.8.75"),
      export_version: session.sourceVersion === "4.3" ? "4.3.26" : "3.8.75",
      editable: true,
      bone_count: pose.bones.length,
      slot_count: slots.length,
      skin_count: skins.length,
      animation_count: animations.length,
      bones: pose.bones,
      setup_bones: setupPose.bones,
      bone_transforms: boneTransforms,
      slots,
      skins,
      skin_attachments: skinAttachments,
      attachment_details: attachmentDetails,
      animations,
      constraints,
      meshes,
      timelines,
      textures: session.textures.map(t => t.name),
      can_undo: session.undoStack.length > 0,
      can_redo: session.redoStack.length > 0,
    };
  }

  function pushUndo(session) {
    session.undoStack.push(structuredClone(session.sourceJson));
    if (session.undoStack.length > 50) session.undoStack.shift();
    session.redoStack = [];
    session.sourceEdited = true;
  }

  function findSkinAttachments(doc, skinName) {
    if (Array.isArray(doc.skins)) {
      const sk = doc.skins.find(s => s.name === skinName);
      if (!sk) throw new Error(`Không tìm thấy skin ${skinName}.`);
      sk.attachments = sk.attachments || {};
      return sk.attachments;
    }
    doc.skins = doc.skins || {};
    if (!doc.skins[skinName]) throw new Error(`Không tìm thấy skin ${skinName}.`);
    return doc.skins[skinName];
  }

  function mutateSource(session, fn) {
    const next = structuredClone(session.sourceJson);
    const ret = fn(next);
    pushUndo(session);
    session.sourceJson = next;
    return ret;
  }

  // ── Command Dispatcher ──────────────────────────────────────────────────────

  function requireSession() {
    if (!activeSession) throw new Error("Chưa nạp dữ liệu Spine.");
    return activeSession;
  }

  async function loadFolderSession(folderKey) {
    const folder = vfsFolders.get(folderKey);
    if (!folder?.files) {
      throw new Error(`Thư mục không hợp lệ hoặc chưa được chọn trong trình duyệt: ${folderKey}`);
    }
    const skels = [];
    const atlases = [];
    let pngCount = 0;

    for (const entry of folder.files.values()) {
      if (entry.ext === "skel") {
        skels.push({ depth: entry.depth, isJson: false, entry });
      } else if (entry.ext === "json") {
        try {
          const parsed = JSON.parse(await readEntryText(entry));
          if (parsed && typeof parsed === "object" && (parsed.bones || parsed.skeleton || parsed.slots || parsed.skins || parsed.animations)) {
            skels.push({ depth: entry.depth, isJson: true, entry, parsed });
          }
        } catch (_) {}
      } else if (entry.ext === "atlas") {
        atlases.push({ depth: entry.depth, entry });
      } else if (entry.ext === "png") {
        pngCount += 1;
      }
    }

    const missing = [];
    if (!skels.length) missing.push(".skel/.json");
    if (!atlases.length) missing.push(".atlas");
    if (!pngCount) missing.push(".png");
    if (missing.length) {
      throw new Error(`Thư mục phải chứa đủ cả .skel/.json, .atlas và .png. Đang thiếu: ${missing.join(", ")}.`);
    }

    let best = null;
    for (const s of skels) {
      const sStem = fileStem(s.entry.relPath).toLowerCase();
      const sDir = parentDir(s.entry.relPath);
      for (const a of atlases) {
        const aStem = fileStem(a.entry.relPath).toLowerCase();
        const aDir = parentDir(a.entry.relPath);
        const score = [
          !(sStem === aStem && sDir === aDir) ? 1 : 0,
          s.depth + a.depth,
          s.isJson ? 0 : 1,
          s.entry.relPath,
        ];
        if (!best || score.some((v, idx) => v !== best.score[idx] && v < best.score[idx])) {
          let better = !best;
          if (best) {
            for (let k = 0; k < score.length; k++) {
              if (score[k] < best.score[k]) { better = true; break; }
              if (score[k] > best.score[k]) break;
            }
          }
          if (better) best = { score, s, a };
        }
      }
    }

    const atlasText = await readEntryText(best.a.entry);
    const atlasDoc = parseAtlasText(atlasText);
    const atlasDir = parentDir(best.a.entry.relPath);
    const textures = [];
    for (const page of atlasDoc.pages) {
      const pngEntry = resolveRelativeVfs(folderKey, atlasDir, page.image);
      if (!pngEntry) throw new Error(`Không tìm thấy ảnh PNG "${page.image}" trong thư mục.`);
      const dataUrl = await readEntryDataUrl(pngEntry);
      if ((!page.width || !page.height) && typeof Image !== "undefined") {
        await new Promise(res => {
          const im = new Image();
          im.onload = () => { page.width = im.naturalWidth; page.height = im.naturalHeight; res(); };
          im.onerror = res;
          im.src = dataUrl;
        });
      }
      textures.push({ name: page.image, data_url: dataUrl, bytes: await readEntryBytes(pngEntry) });
    }

    let sourceVersion = "3.8", rawSpineVersion = "3.8.75", sourceV43Json = null, sourceJson = null;
    if (best.s.isJson) {
      const doc = best.s.parsed || JSON.parse(await readEntryText(best.s.entry));
      const det = detectJsonVersion(doc);
      sourceVersion = det.version;
      rawSpineVersion = det.raw;
      if (sourceVersion === "4.3") {
        sourceV43Json = doc;
        sourceJson = convert43To38(doc);
      } else {
        sourceJson = doc;
      }
    } else {
      const bytes = await readEntryBytes(best.s.entry);
      const det = detectSkelVersionBytes(bytes);
      sourceVersion = det.version;
      rawSpineVersion = det.raw;
      if (sourceVersion === "4.3") {
        sourceV43Json = read43SkelToJson(bytes);
        sourceJson = convert43To38(sourceV43Json);
      } else {
        sourceJson = read38SkelToJson(bytes);
      }
    }

    const inputPath = `${folderKey}/${best.s.entry.relPath}`;
    const atlasPath = `${folderKey}/${best.a.entry.relPath}`;
    activeSession = {
      folderKey,
      inputPath,
      atlasPath,
      atlasText,
      atlasDoc,
      textures,
      sourceVersion,
      rawSpineVersion,
      sourceV43Json,
      sourceJson,
      sourceEdited: false,
      activeSkins: [],
      undoStack: [],
      redoStack: [],
      previewState: { anim: null, looping: false, time: 0 },
    };
    return {
      input: inputPath,
      atlas: atlasPath,
      png_count: pngCount,
      summary: buildSummary(activeSession),
    };
  }

  function formatJsonMinimalOrJs(val, fmt, pretty, depth = 0) {
    if (val === null || val === undefined) return "null";
    if (typeof val === "boolean" || typeof val === "number") return String(val);
    if (typeof val === "string") {
      if (fmt === "minimal" && !["true", "false", "null"].includes(val) && val &&
          !/^[0-9.+-]/.test(val) && !/[\s:{}\[\],"\\]/.test(val)) {
        return val;
      }
      return JSON.stringify(val);
    }
    if (Array.isArray(val)) {
      if (!val.length) return "[]";
      const allPrim = val.every(v => v === null || typeof v !== "object");
      const pad = "  ".repeat(depth + 1);
      const padEnd = "  ".repeat(depth);
      const items = val.map(v => formatJsonMinimalOrJs(v, fmt, pretty, depth + 1));
      if (!pretty) return `[${items.join(",")}]`;
      if (allPrim) return `[${items.join(", ")}]`;
      return `[\n${items.map(s => `${pad}${s}`).join(",\n")}\n${padEnd}]`;
    }
    const entries = Object.entries(val);
    if (!entries.length) return "{}";
    const pad = "  ".repeat(depth + 1);
    const padEnd = "  ".repeat(depth);
    const lines = entries.map(([k, v]) => {
      const bare = fmt === "javascript"
        ? /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k)
        : (k && !["true", "false", "null"].includes(k) && !/^[0-9.+-]/.test(k) && !/[\s:{}\[\],"\\]/.test(k));
      const keyStr = bare ? k : JSON.stringify(k);
      const vStr = formatJsonMinimalOrJs(v, fmt, pretty, depth + 1);
      return `${pretty ? pad : ""}${keyStr}${pretty ? ": " : ":"}${vStr}`;
    });
    return pretty ? `{\n${lines.join(",\n")}\n${padEnd}}` : `{${lines.join(",")}}`;
  }

  function prepareExportJsonDoc(raw, nonessential, animCleanup, warnings) {
    const doc = structuredClone(raw);
    let excluded = 0;
    const skins = Array.isArray(doc.skins) ? doc.skins : Object.values(doc.skins || {});
    for (const sk of skins) {
      const atts = Array.isArray(doc.skins) ? sk.attachments : sk;
      for (const slotMap of Object.values(atts || {})) {
        for (const [k, att] of Object.entries(slotMap || {})) {
          if (att?.export === false) {
            delete slotMap[k];
            excluded++;
          } else if (att && typeof att === "object") {
            delete att.export;
            if (!nonessential && (att.type === "mesh" || att.type === "linkedmesh")) {
              delete att.edges; delete att.width; delete att.height;
            }
          }
        }
      }
    }
    if (excluded > 0) warnings.push(`Đã bỏ qua ${excluded} attachment có tùy chọn Export = false.`);
    if (!nonessential) {
      if (doc.skeleton) { delete doc.skeleton.images; delete doc.skeleton.audio; delete doc.skeleton.fps; }
      for (const b of doc.bones || []) { delete b.color; delete b.icon; }
    }
    if (animCleanup && doc.animations) {
      let cleaned = 0;
      for (const anim of Object.values(doc.animations)) {
        if (!anim.bones) continue;
        for (const [bKey, tracks] of Object.entries(anim.bones)) {
          for (const [pKey, frames] of Object.entries(tracks)) {
            if (!Array.isArray(frames) || !frames.length || frames.every(f => {
              if (pKey === "rotate") return Math.abs(f.value ?? f.angle ?? 0) < 1e-4;
              if (pKey === "translate" || pKey === "shear") return Math.abs(f.x || 0) < 1e-4 && Math.abs(f.y || 0) < 1e-4;
              if (pKey === "scale") return Math.abs((f.x ?? 1) - 1) < 1e-4 && Math.abs((f.y ?? 1) - 1) < 1e-4;
              return false;
            })) {
              delete tracks[pKey];
              cleaned++;
            }
          }
          if (!Object.keys(tracks).length) delete anim.bones[bKey];
        }
        if (!Object.keys(anim.bones).length) delete anim.bones;
      }
      if (cleaned > 0) warnings.push(`Animation clean up: đã lược bỏ ${cleaned} track mặc định.`);
    }
    return doc;
  }

  async function writeExportOutput(outputDir, filename, bytes) {
    const dirHandle = dirHandlesByPath.get(outputDir);
    if (dirHandle) {
      const fh = await dirHandle.getFileHandle(filename, { create: true });
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();
      return `${outputDir}/${filename}`;
    }
    if (typeof document !== "undefined") {
      triggerBrowserDownload(filename, bytes);
    }
    return `download://${filename}`;
  }

  async function invoke(cmd, args = {}) {
    switch (cmd) {
      case "default_export_dir":
        return "download://export";

      case "import_folder_assets":
        return loadFolderSession(args.folder);

      case "inspect_spine": {
        const s = requireSession();
        return buildSummary(s);
      }

      case "reload_spine":
        return loadFolderSession(requireSession().folderKey);

      case "workspace_frame": {
        const s = requireSession();
        const pose = evaluateSessionPose(s);
        return {
          batches: pose.batches,
          bones: pose.bones,
          textures: s.textures.map(t => ({ data_url: t.data_url })),
        };
      }

      case "start_preview": {
        const s = requireSession();
        s.previewState = { anim: args.animation, looping: Boolean(args.looping), time: Math.max(0, Number(args.startTime || 0)) };
        const pose = evaluateSessionPose(s, args.animation, s.previewState.time);
        return { batches: pose.batches, bones: pose.bones, textures: s.textures.map(t => ({ data_url: t.data_url })) };
      }

      case "next_preview_frame": {
        const s = requireSession();
        const animName = s.previewState.anim;
        const dur = animName ? computeAnimDuration(s.sourceJson.animations?.[animName]) : 0;
        let nextT = s.previewState.time + Math.max(0, Math.min(0.1, Number(args.delta || 0)));
        if (s.previewState.looping && dur > 1e-4) nextT = nextT % dur;
        else if (dur > 0) nextT = Math.min(nextT, dur);
        s.previewState.time = nextT;
        const pose = evaluateSessionPose(s, animName, nextT);
        return { batches: pose.batches, bones: pose.bones };
      }

      case "seek_animation": {
        const s = requireSession();
        const t = Math.max(0, Number(args.time || 0));
        s.previewState = { ...s.previewState, anim: args.animation, time: t };
        const pose = evaluateSessionPose(s, args.animation, t);
        return { batches: pose.batches, bones: pose.bones };
      }

      case "set_active_skins": {
        const s = requireSession();
        s.activeSkins = Array.isArray(args.skinNames) ? [...args.skinNames] : [];
        const useAnim = args.reapplyAnimation ? s.previewState.anim : null;
        const pose = evaluateSessionPose(s, useAnim, s.previewState.time);
        return { batches: pose.batches, bones: pose.bones, textures: [] };
      }

      case "preview_bone_transform": {
        const s = requireSession();
        const pose = evaluateSessionPose(s, null, 0, [args]);
        return { batches: pose.batches, bones: pose.bones };
      }

      case "preview_pose_bone_transform": {
        const s = requireSession();
        const pose = evaluateSessionPose(s, args.animation, Number(args.time || 0), [args]);
        return { batches: pose.batches, bones: pose.bones };
      }

      case "preview_pose_bone_transforms": {
        const s = requireSession();
        const pose = evaluateSessionPose(s, args.animation, Number(args.time || 0), args.transforms || []);
        return { batches: pose.batches, bones: pose.bones };
      }

      case "undo_spine": {
        const s = requireSession();
        if (!s.undoStack.length) throw new Error("Không có thao tác nào để hoàn tác.");
        s.redoStack.push(structuredClone(s.sourceJson));
        s.sourceJson = s.undoStack.pop();
        s.sourceEdited = true;
        return buildSummary(s);
      }

      case "redo_spine": {
        const s = requireSession();
        if (!s.redoStack.length) throw new Error("Không có thao tác nào để làm lại.");
        s.undoStack.push(structuredClone(s.sourceJson));
        s.sourceJson = s.redoStack.pop();
        s.sourceEdited = true;
        return buildSummary(s);
      }

      case "create_animation": {
        const s = requireSession();
        const name = String(args.name || "").trim();
        if (!name) throw new Error("Tên animation không được để trống.");
        mutateSource(s, doc => {
          doc.animations = doc.animations || {};
          if (doc.animations[name]) throw new Error(`Animation "${name}" đã tồn tại.`);
          doc.animations[name] = {};
        });
        return buildSummary(s);
      }

      case "apply_bone_edit": {
        const s = requireSession();
        mutateSource(s, doc => {
          const b = (doc.bones || []).find(item => item.name === args.bone);
          if (!b) throw new Error(`Không tìm thấy bone "${args.bone}".`);
          const propMap = { scale_x: "scaleX", scale_y: "scaleY", shear_x: "shearX", shear_y: "shearY" };
          b[propMap[args.property] || args.property] = Number(args.value);
        });
        return buildSummary(s);
      }

      case "apply_bone_transform": {
        const s = requireSession();
        mutateSource(s, doc => {
          const b = (doc.bones || []).find(item => item.name === args.bone);
          if (!b) throw new Error(`Không tìm thấy bone "${args.bone}".`);
          b.x = args.x;
          b.y = args.y;
          b.rotation = args.rotation;
          b.scaleX = args.scaleX ?? args.scale_x ?? 1;
          b.scaleY = args.scaleY ?? args.scale_y ?? 1;
        });
        return buildSummary(s);
      }

      case "apply_bone_transforms": {
        const s = requireSession();
        mutateSource(s, doc => {
          for (const t of args.transforms || []) {
            const b = (doc.bones || []).find(item => item.name === t.bone);
            if (!b) throw new Error(`Không tìm thấy bone "${t.bone}".`);
            b.x = t.x; b.y = t.y; b.rotation = t.rotation; b.scaleX = t.scale_x; b.scaleY = t.scale_y;
          }
        });
        return buildSummary(s);
      }

      case "apply_bone_properties": {
        const s = requireSession();
        mutateSource(s, doc => {
          const b = (doc.bones || []).find(item => item.name === args.bone);
          if (!b) throw new Error(`Không tìm thấy bone "${args.bone}".`);
          if (args.transformMode) b.transform = args.transformMode;
          if (args.clearColor) delete b.color;
          else if (args.color) b.color = args.color;
          if (args.clearParent) delete b.parent;
          else if (args.parent) b.parent = args.parent;
          if (args.newName && args.newName !== args.bone) {
            const old = args.bone;
            b.name = args.newName;
            for (const other of doc.bones || []) if (other.parent === old) other.parent = args.newName;
            for (const sl of doc.slots || []) if (sl.bone === old) sl.bone = args.newName;
            for (const anim of Object.values(doc.animations || {})) {
              if (anim.bones?.[old]) {
                anim.bones[args.newName] = anim.bones[old];
                delete anim.bones[old];
              }
            }
          }
        });
        return buildSummary(s);
      }

      case "edit_bone_structure": {
        const s = requireSession();
        mutateSource(s, doc => {
          doc.bones = doc.bones || [];
          if (args.operation === "create") {
            if (doc.bones.some(b => b.name === args.name)) throw new Error(`Bone "${args.name}" đã tồn tại.`);
            const nb = { name: args.name, x: args.x, y: args.y, rotation: args.rotation, length: args.length };
            if (args.parent) nb.parent = args.parent;
            doc.bones.push(nb);
          } else if (args.operation === "delete") {
            if (doc.bones.some(b => b.parent === args.name)) throw new Error("Không thể xóa bone đang có bone con.");
            const target = doc.bones.find(b => b.name === args.name);
            const fallback = target?.parent || doc.bones[0]?.name || "root";
            doc.bones = doc.bones.filter(b => b.name !== args.name);
            for (const sl of doc.slots || []) if (sl.bone === args.name) sl.bone = fallback;
            for (const anim of Object.values(doc.animations || {})) if (anim.bones) delete anim.bones[args.name];
          }
        });
        return buildSummary(s);
      }

      case "upsert_bone_keyframe":
        return invoke("upsert_bone_keyframes", {
          ...args,
          items: [{
            bone: args.bone,
            property: args.property,
            time: args.time,
            angle: args.angle,
            x: args.x,
            y: args.y,
          }],
        });

      case "upsert_bone_keyframes": {
        const s = requireSession();
        mutateSource(s, doc => {
          doc.animations = doc.animations || {};
          doc.animations[args.animation] = doc.animations[args.animation] || {};
          const anim = doc.animations[args.animation];
          anim.bones = anim.bones || {};
          for (const it of args.items || []) {
            anim.bones[it.bone] = anim.bones[it.bone] || {};
            const track = anim.bones[it.bone][it.property] || [];
            const fr = { time: Math.round(it.time * 1e4) / 1e4 };
            if (it.property === "rotate") fr.angle = it.angle ?? 0;
            else { fr.x = it.x ?? (it.property === "scale" ? 1 : 0); fr.y = it.y ?? (it.property === "scale" ? 1 : 0); }
            const existingIdx = track.findIndex(k => Math.abs((k.time || 0) - fr.time) < 1e-4);
            if (existingIdx >= 0) track[existingIdx] = { ...track[existingIdx], ...fr };
            else track.push(fr);
            track.sort((a, b) => (a.time || 0) - (b.time || 0));
            anim.bones[it.bone][it.property] = track;
          }
        });
        return buildSummary(s);
      }

      case "delete_keyframe":
        return invoke("delete_keyframes", {
          ...args,
          items: [{ path: args.path, frame_index: args.frameIndex ?? args.frame_index ?? 0 }],
        });

      case "delete_keyframes": {
        const s = requireSession();
        mutateSource(s, doc => {
          const anim = doc.animations?.[args.animation];
          if (!anim) return;
          const byPath = new Map();
          for (const it of args.items || []) {
            const key = JSON.stringify(it.path);
            if (!byPath.has(key)) byPath.set(key, { path: it.path, idxs: [] });
            byPath.get(key).idxs.push(it.frame_index);
          }
          for (const { path, idxs } of byPath.values()) {
            let cur = anim;
            for (let i = 0; i < path.length - 1; i++) cur = cur?.[path[i]];
            const arr = cur?.[path[path.length - 1]];
            if (Array.isArray(arr)) {
              for (const idx of [...idxs].sort((a, b) => b - a)) arr.splice(idx, 1);
            }
          }
        });
        return buildSummary(s);
      }

      case "move_keyframe":
        return invoke("move_keyframes", {
          ...args,
          moves: [{ path: args.path, frame_index: args.frameIndex ?? args.frame_index ?? 0, new_time: args.newTime ?? args.new_time ?? 0 }],
        });

      case "move_keyframes": {
        const s = requireSession();
        const moved = [];
        mutateSource(s, doc => {
          const anim = doc.animations?.[args.animation];
          for (const m of args.moves || []) {
            let cur = anim;
            for (const p of m.path) cur = cur?.[p];
            if (Array.isArray(cur) && cur[m.frame_index]) {
              const target = cur[m.frame_index];
              target.time = Math.round(m.new_time * 1e4) / 1e4;
              cur.sort((a, b) => (a.time || 0) - (b.time || 0));
              moved.push({ path: m.path, time: target.time, frame_index: cur.indexOf(target) });
            }
          }
        });
        return { summary: buildSummary(s), moved };
      }

      case "apply_attachment_transform": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const att = atts?.[args.slot]?.[args.attachment];
          if (!att) throw new Error(`Không tìm thấy attachment ${args.attachment}`);
          if ((att.type || "region") === "region") {
            att.x = (att.x || 0) + args.dx;
            att.y = (att.y || 0) + args.dy;
            att.rotation = (att.rotation || 0) + args.dRot;
            att.scaleX = (att.scaleX ?? 1) * args.scaleFx;
            att.scaleY = (att.scaleY ?? 1) * args.scaleFy;
          } else if (att.type === "mesh" && Array.isArray(att.vertices)) {
            const px = args.pivotX || 0, py = args.pivotY || 0;
            const rad = (args.dRot * Math.PI) / 180;
            const cosR = Math.cos(rad), sinR = Math.sin(rad);
            for (let i = 0; i + 1 < att.vertices.length; i += 2) {
              const lx = (att.vertices[i] - px) * args.scaleFx;
              const ly = (att.vertices[i + 1] - py) * args.scaleFy;
              att.vertices[i] = px + args.dx + lx * cosR - ly * sinR;
              att.vertices[i + 1] = py + args.dy + lx * sinR + ly * cosR;
            }
          }
        });
        return buildSummary(s);
      }

      case "update_attachment_properties": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const slotMap = atts?.[args.slot];
          const att = slotMap?.[args.attachment];
          if (!att) throw new Error(`Không tìm thấy attachment ${args.attachment}`);
          if (args.clearPath) delete att.path; else if (args.path !== undefined) att.path = args.path;
          if (args.clearColor) delete att.color; else if (args.color !== undefined) att.color = args.color;
          if (args.export !== undefined) att.export = Boolean(args.export);
          if (args.newName && args.newName !== args.attachment) {
            delete slotMap[args.attachment];
            slotMap[args.newName] = att;
          }
        });
        return buildSummary(s);
      }

      case "delete_attachment": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          delete atts?.[args.slot]?.[args.attachment];
        });
        return buildSummary(s);
      }

      case "duplicate_attachment": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const sm = atts?.[args.slot];
          if (!sm?.[args.attachment]) throw new Error("Attachment không tồn tại.");
          let copyName = `${args.attachment}_copy`;
          let idx = 2;
          while (sm[copyName]) copyName = `${args.attachment}_copy${idx++}`;
          sm[copyName] = structuredClone(sm[args.attachment]);
          if (!sm[copyName].path) sm[copyName].path = args.attachment;
        });
        return buildSummary(s);
      }

      case "remove_attachment_mesh": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const sm = atts?.[args.slot];
          const oldAtt = sm?.[args.attachment];
          if (!oldAtt) throw new Error(`Không tìm thấy attachment ${args.attachment}`);
          if (oldAtt.type !== "mesh" && !(Array.isArray(oldAtt.uvs) && Array.isArray(oldAtt.triangles))) {
            throw new Error("Attachment này hiện đã là region (chưa có mesh).");
          }
          const reg = s.atlasDoc?.regionMap?.get(oldAtt.path || oldAtt.name || args.attachment)?.region;
          const w = oldAtt.width || reg?.origWidth || reg?.width || 100;
          const h = oldAtt.height || reg?.origHeight || reg?.height || 100;
          const next = { type: "region", width: w, height: h };
          if (oldAtt.name && oldAtt.name !== args.attachment) next.name = oldAtt.name;
          if (oldAtt.path) next.path = oldAtt.path;
          if (oldAtt.color) next.color = oldAtt.color;
          sm[args.attachment] = next;
        });
        return buildSummary(s);
      }

      case "reset_attachment_mesh": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const oldAtt = atts?.[args.slot]?.[args.attachment];
          if (!oldAtt) throw new Error(`Không tìm thấy attachment ${args.attachment}`);
          if (oldAtt.type === "mesh") {
            const reg = s.atlasDoc?.regionMap?.get(oldAtt.path || oldAtt.name || args.attachment)?.region;
            const w = oldAtt.width || reg?.origWidth || reg?.width || 100;
            const h = oldAtt.height || reg?.origHeight || reg?.height || 100;
            const hw = w * 0.5, hh = h * 0.5;
            oldAtt.uvs = [0, 0, 1, 0, 1, 1, 0, 1];
            oldAtt.vertices = [-hw, hh, hw, hh, hw, -hh, -hw, -hh];
            oldAtt.triangles = [0, 1, 2, 0, 2, 3];
            oldAtt.hull = 4;
            oldAtt.edges = [0, 2, 2, 4, 4, 6, 6, 0];
            oldAtt.width = w;
            oldAtt.height = h;
          }
          delete oldAtt.color;
        });
        return buildSummary(s);
      }

      case "auto_mesh_attachment": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const sm = atts?.[args.slot];
          const oldAtt = sm?.[args.attachment];
          if (!oldAtt) throw new Error(`Không tìm thấy attachment ${args.attachment}`);
          const reg = s.atlasDoc?.regionMap?.get(oldAtt.path || oldAtt.name || args.attachment)?.region;
          const w = oldAtt.width || reg?.origWidth || reg?.width || 100;
          const h = oldAtt.height || reg?.origHeight || reg?.height || 100;
          const cx = Number(oldAtt.x || 0), cy = Number(oldAtt.y || 0);
          const rot = ((Number(oldAtt.rotation || 0)) * Math.PI) / 180;
          const sx = Number(oldAtt.scaleX ?? 1), sy = Number(oldAtt.scaleY ?? 1);
          const cosR = Math.cos(rot), sinR = Math.sin(rot);
          const grid = Math.max(2, Math.min(8, Math.round((Number(args.detail ?? 50) / 20) + 1)));
          const uvs = [];
          const vertices = [];
          const triangles = [];
          for (let gy = 0; gy <= grid; gy++) {
            const v = gy / grid;
            const ly = (0.5 - v) * h * sy;
            for (let gx = 0; gx <= grid; gx++) {
              const u = gx / grid;
              const lx = (u - 0.5) * w * sx;
              uvs.push(u, v);
              vertices.push(cx + lx * cosR - ly * sinR, cy + lx * sinR + ly * cosR);
            }
          }
          const stride = grid + 1;
          for (let gy = 0; gy < grid; gy++) {
            for (let gx = 0; gx < grid; gx++) {
              const tl = gy * stride + gx;
              const tr = tl + 1;
              const bl = tl + stride;
              const br = bl + 1;
              triangles.push(tl, tr, br, tl, br, bl);
            }
          }
          const edges = [];
          for (let gx = 0; gx < grid; gx++) edges.push(gx * 2, (gx + 1) * 2);
          for (let gy = 0; gy < grid; gy++) edges.push((gy * stride + grid) * 2, ((gy + 1) * stride + grid) * 2);
          for (let gx = grid; gx > 0; gx--) edges.push((grid * stride + gx) * 2, (grid * stride + gx - 1) * 2);
          for (let gy = grid; gy > 0; gy--) edges.push((gy * stride) * 2, ((gy - 1) * stride) * 2);
          const next = {
            type: "mesh",
            uvs,
            triangles,
            vertices,
            hull: grid * 4,
            width: w,
            height: h,
            edges,
          };
          if (oldAtt.name) next.name = oldAtt.name;
          if (oldAtt.path) next.path = oldAtt.path;
          if (oldAtt.color) next.color = oldAtt.color;
          sm[args.attachment] = next;
        });
        return buildSummary(s);
      }

      case "apply_mesh_vertex_transform": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const att = atts?.[args.slot]?.[args.attachment];
          if (att?.vertices && args.vertexIndex * 2 + 1 < att.vertices.length) {
            att.vertices[args.vertexIndex * 2] = args.x;
            att.vertices[args.vertexIndex * 2 + 1] = args.y;
          }
        });
        return buildSummary(s);
      }

      case "apply_mesh_vertex_edit": {
        const s = requireSession();
        mutateSource(s, doc => {
          const atts = findSkinAttachments(doc, args.skin);
          const att = atts?.[args.slot]?.[args.attachment];
          if (att?.vertices && args.componentIndex < att.vertices.length) {
            att.vertices[args.componentIndex] = args.value;
          }
        });
        return buildSummary(s);
      }

      case "apply_slot_edit": {
        const s = requireSession();
        mutateSource(s, doc => {
          const sl = (doc.slots || []).find(item => item.name === args.slot);
          if (!sl) throw new Error(`Không tìm thấy slot "${args.slot}".`);
          sl.color = (args.color || [1, 1, 1, 1]).map(c => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, "0")).join("");
          if (args.attachment) sl.attachment = args.attachment;
          else delete sl.attachment;
        });
        return buildSummary(s);
      }

      case "set_slot_bone": {
        const s = requireSession();
        mutateSource(s, doc => {
          const sl = (doc.slots || []).find(item => item.name === args.slot);
          if (sl) sl.bone = args.bone;
        });
        return buildSummary(s);
      }

      case "apply_keyframe_edit": {
        const s = requireSession();
        mutateSource(s, doc => {
          let cur = doc.animations?.[args.animation];
          for (const p of args.path || []) cur = cur?.[p];
          if (Array.isArray(cur) && cur[args.frameIndex]) {
            const num = Number(args.value);
            cur[args.frameIndex][args.property] = Number.isFinite(num) && args.value !== "" ? num : args.value;
          }
        });
        return buildSummary(s);
      }

      case "edit_constraint_structure": {
        const s = requireSession();
        mutateSource(s, doc => {
          const arrKey = args.kind;
          doc[arrKey] = doc[arrKey] || [];
          if (args.operation === "create") {
            doc[arrKey].push({ name: args.name, bones: [args.bone], target: args.target });
          } else if (args.operation === "delete") {
            doc[arrKey] = doc[arrKey].filter(c => c.name !== args.name);
          }
        });
        return buildSummary(s);
      }

      case "apply_constraint_edit": {
        const s = requireSession();
        mutateSource(s, doc => {
          const item = (doc[args.kind] || []).find(c => c.name === args.name);
          if (item) {
            const num = Number(args.value);
            item[args.property] = args.value === "true" ? true : args.value === "false" ? false : (Number.isFinite(num) && args.value !== "" ? num : args.value);
          }
        });
        return buildSummary(s);
      }

      case "save_export_preset": {
        triggerBrowserDownload(args.path.split(/[\\/]/).pop() || "export.json", new TextEncoder().encode(args.content), "application/json");
        return null;
      }

      case "load_export_preset": {
        const folder = vfsFolders.get(args.path);
        if (folder?.singleText !== undefined) return folder.singleText;
        throw new Error("Không đọc được file cấu hình export.");
      }

      case "export_spine": {
        const s = requireSession();
        const targetVer = String(args.spineVersion || "").trim().startsWith("4.3") ? "4.3.26" : (args.spineVersion ? "3.8.75" : (s.sourceVersion === "4.3" ? "4.3.26" : "3.8.75"));
        const isV43 = targetVer.startsWith("4.3");
        const noness = args.nonessential !== false;
        const animCleanup = Boolean(args.animationCleanup);
        const pretty = args.prettyPrint !== false;
        const jfmt = (args.jsonFormat || "json").toLowerCase();
        const warnings = [];
        const docToPrepare = isV43
          ? (s.sourceVersion === "4.3" && !s.sourceEdited && s.sourceV43Json
              ? { ...structuredClone(s.sourceV43Json), skeleton: { ...(s.sourceV43Json.skeleton || {}), spine: targetVer } }
              : convert38To43(s.sourceJson, s.sourceV43Json, targetVer))
          : { ...structuredClone(s.sourceJson), skeleton: { ...(s.sourceJson.skeleton || {}), spine: targetVer } };

        const prepared = prepareExportJsonDoc(docToPrepare, noness, animCleanup, warnings);
        const stem = fileStem(s.inputPath.split("/").pop() || "skeleton");
        const extRaw = String(args.extension || "").trim();
        const defaultExt = args.format === "binary" ? ".skel" : ".json";
        const ext = !extRaw ? defaultExt : extRaw.startsWith(".") ? extRaw : `.${extRaw}`;
        const outName = `${stem}${ext}`;
        let outBytes;
        if (args.format === "binary") {
          if (!isV43) {
            throw new Error("Trình duyệt tĩnh chưa chạy được encoder nhị phân 3.8 C++; hãy chọn phiên bản 4.3.26 hoặc JSON, hoặc chạy `spine_toolkit_web` để export nhị phân 3.8.");
          }
          outBytes = encode43SkelFromJson(prepared, noness);
        } else {
          const text = (jfmt === "javascript" || jfmt === "minimal")
            ? formatJsonMinimalOrJs(prepared, jfmt, pretty)
            : (pretty ? JSON.stringify(prepared, null, 2) : JSON.stringify(prepared));
          outBytes = new TextEncoder().encode(text);
        }

        const written = [];
        written.push(await writeExportOutput(args.outputDir, outName, outBytes));
        if (args.copyTextures && s.atlasDoc) {
          const targetAtlasVer = isV43 ? "4.3" : "3.8";
          const atlasOut = detectAtlasVersion(s.atlasText) === targetAtlasVer
            ? s.atlasText
            : renderAtlasText(s.atlasDoc, targetAtlasVer);
          const atlasName = s.atlasPath.split("/").pop() || `${stem}.atlas`;
          written.push(await writeExportOutput(args.outputDir, atlasName, new TextEncoder().encode(atlasOut)));
          for (const t of s.textures) {
            written.push(await writeExportOutput(args.outputDir, t.name.split("/").pop() || "atlas.png", t.bytes));
          }
        }
        return { files: written, warnings: args.warnings === false ? [] : warnings };
      }

      default:
        throw new Error(`Lệnh standalone Web chưa hỗ trợ: ${cmd}`);
    }
  }

  const api = {
    invoke,
    dialogOpen,
    dialogSave,
    ingestDataTransfer,
    parseAtlasText,
    renderAtlasText,
    detectSkelVersionBytes,
    read43SkelToJson,
    read38SkelToJson,
    encode43SkelFromJson,
    convert43To38,
    convert38To43,
    evaluateSessionPose,
  };

  global.SpineWebStandalone = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
