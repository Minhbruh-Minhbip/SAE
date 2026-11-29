/**
 * Shared WebGPU & WebGL2/WebGL Spine 2D Batch Renderer.
 * Renders Spine meshes/regions (position, UV, vertex RGBA tint, 4 blend modes)
 * plus world origin axes onto `#workspaceGpuCanvas` behind `#workspaceCanvas`.
 */
(function initSpineGpuRendererModule(global) {
  "use strict";

  const STORAGE_KEY = "spineToolkitRendererMode";
  const BYTES_PER_VERTEX = 20; // f32 x, f32 y, f32 u, f32 v, u32 rgba8

  function packRgbaBytes(r, g, b, aByte) {
    return ((aByte & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
  }

  function buildRenderCommands(batches, viewportTransform, showImages, showAxes) {
    const groups = [];
    let totalVerts = 0;
    let totalIndices = 0;

    // 1) World-origin axes rendered as 1px quads before batches
    if (showAxes && viewportTransform && viewportTransform.scale > 0) {
      const halfW = viewportTransform.width / (2 * viewportTransform.scale);
      const halfH = viewportTransform.height / (2 * viewportTransform.scale);
      const minX = viewportTransform.centerX - halfW;
      const maxX = viewportTransform.centerX + halfW;
      const minY = viewportTransform.centerY - halfH;
      const maxY = viewportTransform.centerY + halfH;
      const px = 0.5 / viewportTransform.scale;
      const axisColor = packRgbaBytes(18, 19, 20, 158) >>> 0;
      const axisVerts = [];
      const axisIndices = [];

      const pushQuad = (x0, y0, x1, y1) => {
        const base = axisVerts.length;
        axisVerts.push(
          { x: x0, y: y0, u: 0.5, v: 0.5, color: axisColor },
          { x: x1, y: y0, u: 0.5, v: 0.5, color: axisColor },
          { x: x1, y: y1, u: 0.5, v: 0.5, color: axisColor },
          { x: x0, y: y1, u: 0.5, v: 0.5, color: axisColor },
        );
        axisIndices.push(base, base + 1, base + 2, base + 2, base + 3, base);
      };

      if (minX <= 0 && maxX >= 0) pushQuad(-px, minY, px, maxY);
      if (minY <= 0 && maxY >= 0) pushQuad(minX, -px, maxX, px);

      if (axisIndices.length > 0) {
        groups.push({
          pageIndex: -1,
          blendMode: 0,
          vertices: axisVerts,
          indices: axisIndices,
        });
        totalVerts += axisVerts.length;
        totalIndices += axisIndices.length;
      }
    }

    // 2) Spine batches (merge adjacent compatible runs up to 60k vertices)
    if (showImages && Array.isArray(batches)) {
      let cur = null;
      for (const batch of batches) {
        const verts = batch?.vertices;
        const idxs = batch?.indices;
        if (!verts?.length || !idxs?.length) continue;
        const pageIndex = typeof batch.page_index === "number" ? batch.page_index : -1;
        const blendMode = Number.isInteger(batch.blend_mode) ? (batch.blend_mode & 3) : 0;
        const canMerge =
          cur &&
          cur.pageIndex === pageIndex &&
          cur.blendMode === blendMode &&
          cur.vertices.length + verts.length <= 60000;

        if (!canMerge) {
          cur = {
            pageIndex,
            blendMode,
            vertices: [],
            indices: [],
          };
          groups.push(cur);
        }

        const base = cur.vertices.length;
        for (let i = 0; i < verts.length; i += 1) {
          const v = verts[i];
          cur.vertices.push({
            x: v.x,
            y: v.y,
            u: v.u,
            v: v.v,
            color: (v.color ?? 0xffffffff) >>> 0,
          });
        }
        for (let i = 0; i + 2 < idxs.length; i += 3) {
          const i0 = idxs[i];
          const i1 = idxs[i + 1];
          const i2 = idxs[i + 2];
          if (i0 < verts.length && i1 < verts.length && i2 < verts.length) {
            cur.indices.push(base + i0, base + i1, base + i2);
          }
        }
      }
      for (const g of groups) {
        totalVerts += g.vertices.length;
        totalIndices += g.indices.length;
      }
    } else if (groups.length > 0) {
      for (const g of groups) {
        totalVerts += g.vertices.length;
        totalIndices += g.indices.length;
      }
    }

    return { groups, totalVerts, totalIndices };
  }

  function ensureStaging(staging, vertexCount, indexCount) {
    if (!staging.vBuf || staging.vCap < vertexCount) {
      staging.vCap = Math.max(4096, vertexCount * 2);
      staging.vBuf = new ArrayBuffer(staging.vCap * BYTES_PER_VERTEX);
      staging.vF32 = new Float32Array(staging.vBuf);
      staging.vU32 = new Uint32Array(staging.vBuf);
    }
    const alignedIndices = (Math.max(4096, indexCount * 2) + 1) & ~1;
    if (!staging.iU16 || staging.iCap < indexCount) {
      staging.iCap = alignedIndices;
      staging.iU16 = new Uint16Array(alignedIndices);
    }
  }

  // ── WebGPU Backend ──────────────────────────────────────────────────────────

  class WebGpuBackend {
    constructor(canvas, device, context, format) {
      this.kind = "webgpu";
      this.canvas = canvas;
      this.device = device;
      this.context = context;
      this.format = format;
      this.staging = { vCap: 0, iCap: 0, vBuf: null, vF32: null, vU32: null, iU16: null };
      this.pageEntries = new Map();
      this.nextTexId = 1;
      this.imageIds = new WeakMap();
      this.vGpuBuf = null;
      this.vGpuBytes = 0;
      this.iGpuBuf = null;
      this.iGpuBytes = 0;
      this.initResources();
    }

    static async create(canvas) {
      if (!global.navigator?.gpu) {
        throw new Error("Trình duyệt/WebView hiện tại chưa hỗ trợ WebGPU.");
      }
      const adapter = await global.navigator.gpu.requestAdapter();
      if (!adapter) {
        throw new Error("Không tìm thấy GPU adapter hỗ trợ WebGPU.");
      }
      const device = await adapter.requestDevice();
      const context = canvas.getContext("webgpu");
      if (!context) {
        throw new Error("Không khởi tạo được WebGPU canvas context.");
      }
      const format = global.navigator.gpu.getPreferredCanvasFormat();
      context.configure({
        device,
        format,
        alphaMode: "premultiplied",
      });
      return new WebGpuBackend(canvas, device, context, format);
    }

    initResources() {
      const wgsl = /* wgsl */ `
        struct ViewUniform {
          view: vec4<f32>, // centerX, centerY, sx, sy
        };
        @group(0) @binding(0) var<uniform> uView: ViewUniform;
        @group(1) @binding(0) var uSampler: sampler;
        @group(1) @binding(1) var uTex: texture_2d<f32>;

        struct VsOut {
          @builtin(position) pos: vec4<f32>,
          @location(0) uv: vec2<f32>,
          @location(1) color: vec4<f32>,
        };

        @vertex
        fn vsMain(
          @location(0) inPos: vec2<f32>,
          @location(1) inUv: vec2<f32>,
          @location(2) inCol: vec4<f32>,
        ) -> VsOut {
          var out: VsOut;
          let nx = (inPos.x - uView.view.x) * uView.view.z;
          let ny = (inPos.y - uView.view.y) * uView.view.w;
          out.pos = vec4<f32>(nx, ny, 0.0, 1.0);
          out.uv = inUv;
          out.color = inCol;
          return out;
        }

        @fragment
        fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
          let sampled = textureSample(uTex, uSampler, in.uv);
          let c = sampled * in.color;
          return vec4<f32>(c.rgb * c.a, c.a);
        }
      `;
      const module = this.device.createShaderModule({ code: wgsl });
      const viewBgl = this.device.createBindGroupLayout({
        entries: [{
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "uniform" },
        }],
      });
      this.texBgl = this.device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        ],
      });
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [viewBgl, this.texBgl] });

      this.uniformBuf = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.viewBindGroup = this.device.createBindGroup({
        layout: viewBgl,
        entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
      });
      this.sampler = this.device.createSampler({
        magFilter: "linear",
        minFilter: "linear",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge",
      });

      const blendDefs = [
        // 0: Normal (premultiplied)
        {
          color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        },
        // 1: Additive
        {
          color: { srcFactor: "one", dstFactor: "one", operation: "add" },
          alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" },
        },
        // 2: Multiply
        {
          color: { srcFactor: "dst", dstFactor: "one-minus-src-alpha", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        },
        // 3: Screen
        {
          color: { srcFactor: "one", dstFactor: "one-minus-src", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        },
      ];

      this.pipelines = blendDefs.map(blend =>
        this.device.createRenderPipeline({
          layout,
          vertex: {
            module,
            entryPoint: "vsMain",
            buffers: [{
              arrayStride: BYTES_PER_VERTEX,
              attributes: [
                { shaderLocation: 0, offset: 0, format: "float32x2" },
                { shaderLocation: 1, offset: 8, format: "float32x2" },
                { shaderLocation: 2, offset: 16, format: "unorm8x4" },
              ],
            }],
          },
          fragment: {
            module,
            entryPoint: "fsMain",
            targets: [{ format: this.format, blend }],
          },
          primitive: { topology: "triangle-list", cullMode: "none" },
        }),
      );

      // Solid 1x1 white fallback texture for axes / untextured triangles
      const whiteTex = this.device.createTexture({
        size: [1, 1],
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.device.queue.writeTexture(
        { texture: whiteTex },
        new Uint8Array([255, 255, 255, 255]),
        { bytesPerRow: 4 },
        [1, 1],
      );
      this.whiteEntry = {
        tex: whiteTex,
        bindGroup: this.device.createBindGroup({
          layout: this.texBgl,
          entries: [
            { binding: 0, resource: this.sampler },
            { binding: 1, resource: whiteTex.createView() },
          ],
        }),
      };
    }

    ensureGpuBuffers(vBytesNeeded, iBytesNeeded) {
      const vSize = Math.max(16384, vBytesNeeded);
      const iSize = Math.max(8192, (iBytesNeeded + 3) & ~3);
      if (!this.vGpuBuf || this.vGpuBytes < vSize) {
        this.vGpuBuf?.destroy();
        this.vGpuBytes = vSize * 2;
        this.vGpuBuf = this.device.createBuffer({
          size: this.vGpuBytes,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }
      if (!this.iGpuBuf || this.iGpuBytes < iSize) {
        this.iGpuBuf?.destroy();
        this.iGpuBytes = iSize * 2;
        this.iGpuBuf = this.device.createBuffer({
          size: this.iGpuBytes,
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
      }
    }

    getImageId(img) {
      let id = this.imageIds.get(img);
      if (!id) {
        id = this.nextTexId++;
        this.imageIds.set(img, id);
      }
      return id;
    }

    setTextures(images) {
      const keepIds = new Set();
      if (Array.isArray(images)) {
        for (const img of images) {
          if (img) keepIds.add(this.getImageId(img));
        }
      }
      for (const [id, entry] of this.pageEntries.entries()) {
        if (!keepIds.has(id)) {
          entry.tex?.destroy();
          this.pageEntries.delete(id);
        }
      }
    }

    getTextureBindGroup(pageIndex, textures) {
      if (pageIndex < 0 || !textures?.[pageIndex]) return this.whiteEntry.bindGroup;
      const img = textures[pageIndex];
      if (!img.complete || !img.naturalWidth || !img.naturalHeight) {
        return this.whiteEntry.bindGroup;
      }
      const id = this.getImageId(img);
      const cached = this.pageEntries.get(id);
      if (cached) return cached.bindGroup;

      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const tex = this.device.createTexture({
        size: [w, h],
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      try {
        this.device.queue.copyExternalImageToTexture(
          { source: img, flipY: false },
          { texture: tex },
          [w, h],
        );
      } catch {
        const tmp = document.createElement("canvas");
        tmp.width = w;
        tmp.height = h;
        tmp.getContext("2d").drawImage(img, 0, 0);
        this.device.queue.copyExternalImageToTexture(
          { source: tmp, flipY: false },
          { texture: tex },
          [w, h],
        );
      }
      const bindGroup = this.device.createBindGroup({
        layout: this.texBgl,
        entries: [
          { binding: 0, resource: this.sampler },
          { binding: 1, resource: tex.createView() },
        ],
      });
      this.pageEntries.set(id, { tex, bindGroup });
      return bindGroup;
    }

    resize(width, height) {
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      this.context.configure({
        device: this.device,
        format: this.format,
        alphaMode: "premultiplied",
      });
    }

    clear() {
      if (!this.canvas.width || !this.canvas.height) return;
      const encoder = this.device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: "clear",
          storeOp: "store",
        }],
      });
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    }

    render(batches, textures, viewportTransform, showImages, showAxes) {
      if (!this.canvas.width || !this.canvas.height || !viewportTransform) {
        this.clear();
        return;
      }
      const { groups, totalVerts, totalIndices } = buildRenderCommands(
        batches,
        viewportTransform,
        showImages,
        showAxes,
      );
      if (totalIndices === 0) {
        this.clear();
        return;
      }

      const uniform = new Float32Array([
        viewportTransform.centerX,
        viewportTransform.centerY,
        (2 * viewportTransform.scale) / Math.max(1, viewportTransform.width),
        (2 * viewportTransform.scale) / Math.max(1, viewportTransform.height),
      ]);
      this.device.queue.writeBuffer(this.uniformBuf, 0, uniform);

      ensureStaging(this.staging, totalVerts, totalIndices);
      const { vF32, vU32, iU16 } = this.staging;

      const drawList = [];
      let vCursor = 0;
      let iCursor = 0;
      for (const g of groups) {
        if (!g.indices.length) continue;
        const firstVertByte = vCursor * BYTES_PER_VERTEX;
        for (let k = 0; k < g.vertices.length; k += 1) {
          const v = g.vertices[k];
          const base5 = (vCursor + k) * 5;
          vF32[base5] = v.x;
          vF32[base5 + 1] = v.y;
          vF32[base5 + 2] = v.u;
          vF32[base5 + 3] = v.v;
          vU32[base5 + 4] = v.color >>> 0;
        }
        const firstIndex = iCursor;
        for (let k = 0; k < g.indices.length; k += 1) {
          iU16[iCursor++] = g.indices[k];
        }
        vCursor += g.vertices.length;
        drawList.push({
          pageIndex: g.pageIndex,
          blendMode: g.blendMode,
          firstVertByte,
          vertByteLen: g.vertices.length * BYTES_PER_VERTEX,
          firstIndex,
          indexCount: g.indices.length,
        });
      }

      const vBytesUsed = vCursor * BYTES_PER_VERTEX;
      const iBytesUsed = ((iCursor * 2) + 3) & ~3;
      if ((iCursor & 1) !== 0) iU16[iCursor] = 0;
      this.ensureGpuBuffers(vBytesUsed, iBytesUsed);
      this.device.queue.writeBuffer(this.vGpuBuf, 0, this.staging.vBuf, 0, vBytesUsed);
      this.device.queue.writeBuffer(this.iGpuBuf, 0, iU16.buffer, 0, iBytesUsed);

      const encoder = this.device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: "clear",
          storeOp: "store",
        }],
      });
      pass.setIndexBuffer(this.iGpuBuf, "uint16");

      let lastPipe = -1;
      for (const cmd of drawList) {
        if (cmd.blendMode !== lastPipe) {
          pass.setPipeline(this.pipelines[cmd.blendMode] ?? this.pipelines[0]);
          pass.setBindGroup(0, this.viewBindGroup);
          lastPipe = cmd.blendMode;
        }
        pass.setBindGroup(1, this.getTextureBindGroup(cmd.pageIndex, textures));
        pass.setVertexBuffer(0, this.vGpuBuf, cmd.firstVertByte, cmd.vertByteLen);
        pass.drawIndexed(cmd.indexCount, 1, cmd.firstIndex, 0, 0);
      }
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    }

    destroy() {
      for (const entry of this.pageEntries.values()) entry.tex?.destroy();
      this.pageEntries.clear();
      this.whiteEntry?.tex?.destroy();
      this.vGpuBuf?.destroy();
      this.iGpuBuf?.destroy();
      this.uniformBuf?.destroy();
      try { this.device?.destroy?.(); } catch (_) {}
    }
  }

  // ── WebGL2 / WebGL1 Backend ─────────────────────────────────────────────────

  class WebGlBackend {
    constructor(canvas, gl, isWebGl2) {
      this.kind = isWebGl2 ? "webgl2" : "webgl";
      this.canvas = canvas;
      this.gl = gl;
      this.staging = { vCap: 0, iCap: 0, vBuf: null, vF32: null, vU32: null, iU16: null };
      this.pageTextures = new Map();
      this.imageIds = new WeakMap();
      this.nextTexId = 1;
      this.initResources();
    }

    static create(canvas) {
      const opts = { alpha: true, premultipliedAlpha: true, antialias: true };
      let gl = canvas.getContext("webgl2", opts);
      let isWebGl2 = true;
      if (!gl) {
        isWebGl2 = false;
        gl = canvas.getContext("webgl", opts) || canvas.getContext("experimental-webgl", opts);
      }
      if (!gl) {
        throw new Error("Trình duyệt/WebView hiện tại không hỗ trợ WebGL.");
      }
      return new WebGlBackend(canvas, gl, isWebGl2);
    }

    initResources() {
      const gl = this.gl;
      const vsSrc = `
        attribute vec2 aPos;
        attribute vec2 aUv;
        attribute vec4 aColor;
        uniform vec4 uView;
        varying vec2 vUv;
        varying vec4 vColor;
        void main() {
          gl_Position = vec4((aPos.x - uView.x) * uView.z, (aPos.y - uView.y) * uView.w, 0.0, 1.0);
          vUv = aUv;
          vColor = aColor;
        }
      `;
      const fsSrc = `
        precision mediump float;
        uniform sampler2D uTex;
        varying vec2 vUv;
        varying vec4 vColor;
        void main() {
          vec4 c = texture2D(uTex, vUv) * vColor;
          gl_FragColor = vec4(c.rgb * c.a, c.a);
        }
      `;
      const compile = (type, src) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(`WebGL shader error: ${gl.getShaderInfoLog(shader)}`);
        }
        return shader;
      };
      const prog = gl.createProgram();
      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(`WebGL link error: ${gl.getProgramInfoLog(prog)}`);
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      this.program = prog;
      this.locPos = gl.getAttribLocation(prog, "aPos");
      this.locUv = gl.getAttribLocation(prog, "aUv");
      this.locCol = gl.getAttribLocation(prog, "aColor");
      this.locView = gl.getUniformLocation(prog, "uView");
      this.locTex = gl.getUniformLocation(prog, "uTex");
      this.vbo = gl.createBuffer();
      this.ibo = gl.createBuffer();

      this.whiteTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }

    getImageId(img) {
      let id = this.imageIds.get(img);
      if (!id) {
        id = this.nextTexId++;
        this.imageIds.set(img, id);
      }
      return id;
    }

    setTextures(images) {
      const keepIds = new Set();
      if (Array.isArray(images)) {
        for (const img of images) {
          if (img) keepIds.add(this.getImageId(img));
        }
      }
      for (const [id, tex] of this.pageTextures.entries()) {
        if (!keepIds.has(id)) {
          this.gl.deleteTexture(tex);
          this.pageTextures.delete(id);
        }
      }
    }

    getTexture(pageIndex, textures) {
      if (pageIndex < 0 || !textures?.[pageIndex]) return this.whiteTex;
      const img = textures[pageIndex];
      if (!img.complete || !img.naturalWidth || !img.naturalHeight) return this.whiteTex;
      const id = this.getImageId(img);
      const cached = this.pageTextures.get(id);
      if (cached) return cached;

      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      this.pageTextures.set(id, tex);
      return tex;
    }

    applyBlendMode(mode) {
      const gl = this.gl;
      switch (mode) {
        case 1:
          gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
          break;
        case 2:
          gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          break;
        case 3:
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          break;
        default:
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          break;
      }
    }

    resize(width, height) {
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      this.gl.viewport(0, 0, width, height);
    }

    clear() {
      const gl = this.gl;
      if (!this.canvas.width || !this.canvas.height) return;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    render(batches, textures, viewportTransform, showImages, showAxes) {
      const gl = this.gl;
      if (!this.canvas.width || !this.canvas.height || !viewportTransform) {
        this.clear();
        return;
      }
      const { groups, totalVerts, totalIndices } = buildRenderCommands(
        batches,
        viewportTransform,
        showImages,
        showAxes,
      );
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (totalIndices === 0) return;

      ensureStaging(this.staging, totalVerts, totalIndices);
      const { vF32, vU32, iU16 } = this.staging;

      gl.useProgram(this.program);
      gl.uniform4f(
        this.locView,
        viewportTransform.centerX,
        viewportTransform.centerY,
        (2 * viewportTransform.scale) / Math.max(1, viewportTransform.width),
        (2 * viewportTransform.scale) / Math.max(1, viewportTransform.height),
      );
      gl.enable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(this.locTex, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.enableVertexAttribArray(this.locPos);
      gl.enableVertexAttribArray(this.locUv);
      gl.enableVertexAttribArray(this.locCol);

      let vCursor = 0;
      let iCursor = 0;
      const drawList = [];
      for (const g of groups) {
        if (!g.indices.length) continue;
        const firstVertByte = vCursor * BYTES_PER_VERTEX;
        for (let k = 0; k < g.vertices.length; k += 1) {
          const v = g.vertices[k];
          const base5 = (vCursor + k) * 5;
          vF32[base5] = v.x;
          vF32[base5 + 1] = v.y;
          vF32[base5 + 2] = v.u;
          vF32[base5 + 3] = v.v;
          vU32[base5 + 4] = v.color >>> 0;
        }
        const firstIndex = iCursor;
        for (let k = 0; k < g.indices.length; k += 1) {
          iU16[iCursor++] = g.indices[k];
        }
        vCursor += g.vertices.length;
        drawList.push({
          pageIndex: g.pageIndex,
          blendMode: g.blendMode,
          firstVertByte,
          firstIndex,
          indexCount: g.indices.length,
        });
      }

      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(this.staging.vBuf, 0, vCursor * BYTES_PER_VERTEX), gl.DYNAMIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, iU16.subarray(0, iCursor), gl.DYNAMIC_DRAW);

      let lastBlend = -1;
      for (const cmd of drawList) {
        if (cmd.blendMode !== lastBlend) {
          this.applyBlendMode(cmd.blendMode);
          lastBlend = cmd.blendMode;
        }
        gl.bindTexture(gl.TEXTURE_2D, this.getTexture(cmd.pageIndex, textures));
        gl.vertexAttribPointer(this.locPos, 2, gl.FLOAT, false, BYTES_PER_VERTEX, cmd.firstVertByte);
        gl.vertexAttribPointer(this.locUv, 2, gl.FLOAT, false, BYTES_PER_VERTEX, cmd.firstVertByte + 8);
        gl.vertexAttribPointer(this.locCol, 4, gl.UNSIGNED_BYTE, true, BYTES_PER_VERTEX, cmd.firstVertByte + 16);
        gl.drawElements(gl.TRIANGLES, cmd.indexCount, gl.UNSIGNED_SHORT, cmd.firstIndex * 2);
      }
    }

    destroy() {
      const gl = this.gl;
      for (const tex of this.pageTextures.values()) gl.deleteTexture(tex);
      this.pageTextures.clear();
      if (this.whiteTex) gl.deleteTexture(this.whiteTex);
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.ibo) gl.deleteBuffer(this.ibo);
      if (this.program) gl.deleteProgram(this.program);
    }
  }

  // ── Unified Manager ─────────────────────────────────────────────────────────

  class SpineGpuRenderer {
    constructor() {
      this.backend = null;
      this.modePreference = this.loadSavedMode();
      this.activeBackendName = "2d";
      this.lastError = null;
      this.textures = [];
      this.width = 960;
      this.height = 540;
      this.initSeq = 0;
    }

    loadSavedMode() {
      try {
        const val = global.localStorage?.getItem(STORAGE_KEY);
        if (val === "webgpu" || val === "webgl" || val === "auto") return val;
      } catch (_) {}
      return "auto";
    }

    saveMode(mode) {
      try {
        global.localStorage?.setItem(STORAGE_KEY, mode);
      } catch (_) {}
    }

    recreateGpuCanvas() {
      const overlay = document.getElementById("workspaceCanvas");
      const stage = overlay?.parentElement;
      if (!stage) return null;
      const prev = document.getElementById("workspaceGpuCanvas");
      const canvas = document.createElement("canvas");
      canvas.id = "workspaceGpuCanvas";
      canvas.className = "workspace-gpu-canvas";
      canvas.width = Math.max(1, overlay.width || this.width);
      canvas.height = Math.max(1, overlay.height || this.height);
      canvas.setAttribute("aria-hidden", "true");
      if (prev) {
        prev.replaceWith(canvas);
      } else {
        stage.insertBefore(canvas, overlay);
      }
      this.width = canvas.width;
      this.height = canvas.height;
      return canvas;
    }

    async init(modePreference = this.modePreference) {
      const pref = modePreference === "webgpu" || modePreference === "webgl" ? modePreference : "auto";
      this.modePreference = pref;
      this.saveMode(pref);
      const seq = ++this.initSeq;

      this.backend?.destroy();
      this.backend = null;
      this.lastError = null;

      const order = pref === "webgl" ? ["webgl"] : ["webgpu", "webgl"];
      const errors = [];

      for (const candidate of order) {
        const canvas = this.recreateGpuCanvas();
        if (!canvas) break;
        try {
          let nextBackend = null;
          if (candidate === "webgpu") {
            nextBackend = await WebGpuBackend.create(canvas);
          } else {
            nextBackend = WebGlBackend.create(canvas);
          }
          if (seq !== this.initSeq) {
            nextBackend.destroy();
            return { activeBackend: this.activeBackendName };
          }
          this.backend = nextBackend;
          this.activeBackendName = nextBackend.kind;
          if (this.textures.length) {
            this.backend.setTextures(this.textures);
          }
          canvas.classList.remove("hidden");
          if (errors.length && pref === "webgpu") {
            this.lastError = `${errors[0]} -> chuyển sang ${nextBackend.kind.toUpperCase()}.`;
          }
          return { activeBackend: this.activeBackendName, warning: this.lastError };
        } catch (err) {
          errors.push(err?.message || String(err));
        }
      }

      const stale = document.getElementById("workspaceGpuCanvas");
      stale?.classList.add("hidden");
      this.activeBackendName = "2d";
      this.lastError = errors.join(" | ") || "Canvas 2D fallback";
      return { activeBackend: "2d", warning: this.lastError };
    }

    isActive() {
      return Boolean(this.backend);
    }

    setTextures(images) {
      this.textures = Array.isArray(images) ? images : [];
      this.backend?.setTextures(this.textures);
    }

    resize(width, height) {
      this.width = Math.max(1, width | 0);
      this.height = Math.max(1, height | 0);
      this.backend?.resize(this.width, this.height);
    }

    clear() {
      this.backend?.clear();
    }

    render(batches, viewportTransform, showImages = true, showAxes = true) {
      if (!this.backend) return false;
      this.backend.render(batches, this.textures, viewportTransform, showImages, showAxes);
      return true;
    }
  }

  global.SpineGpuRenderer = SpineGpuRenderer;
  global.spineGpuRenderer = new SpineGpuRenderer();
})(window);
