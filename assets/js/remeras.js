(() => {
  const section = document.getElementById('remeras');
  const canvas = document.getElementById('remeras-canvas');
  const configEl = document.getElementById('remeras-config');
  if (!section || !canvas || !configEl) return;

  let config;
  try {
    config = JSON.parse(configEl.textContent);
  } catch (err) {
    return;
  }
  if (!config || !Array.isArray(config.designs) || !config.designs.length) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;

  const palette = (Array.isArray(config.colors) && config.colors.length)
    ? config.colors.map((c) => ({
      name: c.name || '',
      color: c.color || '#f2f0eb',
      image: c.image || '',
      gain: Array.isArray(c.gain) && c.gain.length === 3
        ? c.gain.map((v) => Number(v) || 1)
        : [1, 1, 1],
    }))
    : [{ name: 'Blanco', color: '#f2f0eb', image: '', gain: [1, 1, 1] }];
  const sizes = Array.isArray(config.sizes) ? config.sizes : [];
  const designs = config.designs.map((d) => ({
    title: d.title || '',
    print: d.print || '',
    scale: Number(d.scale) || 45,
    offsetY: Number(d.offsetY) || 0,
  }));
  const printCenterY = Number(config.printCenterY) || 0.4;
  const mapUrls = {
    normals: config.normals || '',
    depth: config.depth || '',
  };

  const state = { design: 0, color: 0, size: 0 };

  const summaryEl = document.getElementById('remeras-summary');
  const printButtons = Array.from(document.querySelectorAll('#remeras-prints .remeras-print'));
  const colorButtons = Array.from(document.querySelectorAll('#remeras-colors .remeras-color'));
  const sizeButtons = Array.from(document.querySelectorAll('#remeras-sizes .remeras-size'));

  const images = new Map();
  const baseCache = new Map();
  const printSourceCache = new Map();

  const loadImage = (src) => {
    if (!src) return Promise.reject(new Error('missing image'));
    if (images.has(src)) return images.get(src);
    const promise = new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image failed: ' + src));
      img.src = src;
    });
    images.set(src, promise);
    return promise;
  };

  const makeCanvas = (w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };

  const hexLuminance = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 1;
    const n = parseInt(m[1], 16);
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * lin(((n >> 16) & 255) / 255)
      + 0.7152 * lin(((n >> 8) & 255) / 255)
      + 0.0722 * lin((n & 255) / 255);
  };

  const findAlphaBox = (data) => {
    let minX = W;
    let minY = H;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < H; y += 1) {
      const row = y * W * 4;
      for (let x = 0; x < W; x += 1) {
        if (data[row + x * 4 + 3] > 32) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return { x: 0, y: 0, w: W, h: H };
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  };

  // Carga una imagen base, corrige su exposición por canal y calcula el recuadro
  // de la remera. Se cachean las últimas dos bases para no recrear todo al cambiar.
  const getBaseEntry = (index) => {
    if (baseCache.has(index)) return Promise.resolve(baseCache.get(index));
    const color = palette[index];
    if (!color || !color.image) return Promise.reject(new Error('missing base'));

    return loadImage(color.image).then((img) => {
      const c = makeCanvas(W, H);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, W, H);
      const imageData = x.getImageData(0, 0, W, H);
      const d = imageData.data;
      const g = color.gain;
      const needsGain = Math.abs(g[0] - 1) > 0.001
        || Math.abs(g[1] - 1) > 0.001
        || Math.abs(g[2] - 1) > 0.001;
      if (needsGain) {
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue;
          d[i] = Math.max(0, Math.min(255, Math.round(d[i] * g[0])));
          d[i + 1] = Math.max(0, Math.min(255, Math.round(d[i + 1] * g[1])));
          d[i + 2] = Math.max(0, Math.min(255, Math.round(d[i + 2] * g[2])));
        }
        x.putImageData(imageData, 0, 0);
      }
      const entry = { canvas: c, box: findAlphaBox(d) };
      baseCache.set(index, entry);
      if (baseCache.size > 2) {
        const oldest = baseCache.keys().next().value;
        baseCache.delete(oldest);
      }
      return entry;
    });
  };

  // Mapas auxiliares del render 3D: normales en espacio de cámara y profundidad Z.
  let normalData = null;
  let normalW = 0;
  let normalH = 0;
  let depthData = null;
  let depthW = 0;
  let depthH = 0;
  let mapsPromise = null;

  const loadMap = (src) => {
    if (!src) return Promise.resolve(null);
    return loadImage(src).then((img) => {
      const w = img.naturalWidth || 1;
      const h = img.naturalHeight || 1;
      const c = makeCanvas(w, h);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, w, h);
      return { data: x.getImageData(0, 0, w, h).data, w, h };
    }).catch(() => null);
  };

  const loadMaps = () => {
    if (!mapsPromise) {
      mapsPromise = Promise.all([loadMap(mapUrls.normals), loadMap(mapUrls.depth)])
        .then(([n, d]) => {
          if (n) {
            normalData = n.data;
            normalW = n.w;
            normalH = n.h;
          }
          if (d) {
            depthData = d.data;
            depthW = d.w;
            depthH = d.h;
          }
        });
    }
    return mapsPromise;
  };

  // La estampa se dibuja una vez al tamaño final de la estampa y desde ahí se
  // muestrea con interpolación bilineal durante el warp.
  const getPrintSource = (img, pw, ph) => {
    const sw = Math.max(1, Math.round(pw));
    const sh = Math.max(1, Math.round(ph));
    const key = img.src + '|' + sw + 'x' + sh;
    if (printSourceCache.has(key)) return printSourceCache.get(key);
    try {
      const c = makeCanvas(sw, sh);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, sw, sh);
      const entry = { data: x.getImageData(0, 0, sw, sh).data, w: sw, h: sh };
      printSourceCache.set(key, entry);
      if (printSourceCache.size > 3) {
        const oldest = printSourceCache.keys().next().value;
        printSourceCache.delete(oldest);
      }
      return entry;
    } catch (err) {
      return null;
    }
  };

  const printC = makeCanvas(W, H);
  const printX = printC.getContext('2d', { willReadFrequently: true });

  let baseCanvas = null;
  let baseBox = null;
  let printImg = null;
  let printToken = 0;
  let baseToken = 0;
  let raf = 0;

  // Luz principal en espacio de cámara (+X derecha, +Y arriba, +Z hacia cámara).
  const LX = 0.379;
  const LY = 0.449;
  const LZ = 0.809;
  const WARP_STRENGTH = 0.04;

  const drawFlatFallback = (img, pw, ph, px, py) => {
    printX.globalCompositeOperation = 'source-over';
    printX.clearRect(0, 0, W, H);
    printX.drawImage(img, px, py, pw, ph);
  };

  const warpPrintToLayer = (img, pw, ph, px, py, darkShirt) => {
    printX.globalCompositeOperation = 'source-over';
    printX.clearRect(0, 0, W, H);

    const source = getPrintSource(img, pw, ph);
    if (!source) {
      drawFlatFallback(img, pw, ph, px, py);
    } else {
      const left = Math.max(0, Math.floor(px));
      const top = Math.max(0, Math.floor(py));
      const right = Math.min(W, Math.ceil(px + pw));
      const bottom = Math.min(H, Math.ceil(py + ph));
      if (right <= left || bottom <= top) return;

      const rectW = right - left;
      const rectH = bottom - top;
      const out = printX.createImageData(rectW, rectH);
      const od = out.data;
      const sd = source.data;
      const sw = source.w;
      const sh = source.h;
      const specStrength = darkShirt ? 28 : 10;

      for (let y = top; y < bottom; y += 1) {
        const v = (y + 0.5 - py) / ph;
        const yn = y / H;
        const nyMap = Math.min(normalH - 1, Math.max(0, (yn * normalH) | 0));
        const ydMap = Math.min(depthH - 1, Math.max(0, (yn * depthH) | 0));
        const outRow = (y - top) * rectW * 4;

        for (let x = left; x < right; x += 1) {
          const xn = x / W;
          let nx = 0;
          let ny = 0;
          let nz = 1;
          if (normalData) {
            const mx = Math.min(normalW - 1, Math.max(0, (xn * normalW) | 0));
            const ni = (nyMap * normalW + mx) * 4;
            if (normalData[ni + 3] > 0) {
              nx = normalData[ni] / 127.5 - 1;
              ny = normalData[ni + 1] / 127.5 - 1;
              nz = normalData[ni + 2] / 127.5 - 1;
            }
          }
          let t = 0.5;
          if (depthData) {
            const mx = Math.min(depthW - 1, Math.max(0, (xn * depthW) | 0));
            const di = (ydMap * depthW + mx) * 4;
            if (depthData[di + 3] > 0) t = depthData[di] / 255;
          }
          const z = 0.8 + t * 0.8;
          const depthFactor = Math.max(0.75, Math.min(1.25, 1 + (0.98 - z) * 0.45));
          const u = (x + 0.5 - px) / pw + nx * WARP_STRENGTH * depthFactor;
          const vv = v - ny * WARP_STRENGTH * depthFactor;
          if (u < 0 || u > 1 || vv < 0 || vv > 1) continue;

          const sx = u * (sw - 1);
          const sy = vv * (sh - 1);
          const x0 = sx | 0;
          const y0 = sy | 0;
          const x1 = x0 < sw - 1 ? x0 + 1 : x0;
          const y1 = y0 < sh - 1 ? y0 + 1 : y0;
          const fx = sx - x0;
          const fy = sy - y0;
          const i00 = (y0 * sw + x0) * 4;
          const i10 = (y0 * sw + x1) * 4;
          const i01 = (y1 * sw + x0) * 4;
          const i11 = (y1 * sw + x1) * 4;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;
          const a = sd[i00 + 3] * w00 + sd[i10 + 3] * w10 + sd[i01 + 3] * w01 + sd[i11 + 3] * w11;
          if (a <= 1) continue;

          const r = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
          const g = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
          const b = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;

          const diffuse = Math.max(0, nx * LX + ny * LY + nz * LZ);
          const shade = 0.74 + 0.26 * diffuse;
          const depthShade = 1 - 0.08 * Math.max(0, Math.min(1, (z - 1.02) / 0.12));
          const bright = shade * depthShade;
          const half = 2 * diffuse * nz - LZ;
          const spec = half > 0 ? Math.pow(Math.min(1, half), 14) * specStrength : 0;

          const o = outRow + (x - left) * 4;
          od[o] = Math.max(0, Math.min(255, r * bright + spec));
          od[o + 1] = Math.max(0, Math.min(255, g * bright + spec));
          od[o + 2] = Math.max(0, Math.min(255, b * bright + spec));
          od[o + 3] = Math.max(0, Math.min(255, a));
        }
      }

      printX.putImageData(out, left, top);
    }

    // Recortar la estampa a la silueta real de la remera.
    printX.globalCompositeOperation = 'destination-in';
    printX.drawImage(baseCanvas, 0, 0);
    printX.globalCompositeOperation = 'source-over';
  };

  const render = () => {
    if (!baseCanvas || !baseBox) return;
    const color = palette[state.color] || palette[0];
    const darkShirt = hexLuminance(color.color) < 0.35;

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(baseCanvas, 0, 0);

    if (!printImg) return;
    const design = designs[state.design] || designs[0];
    const pw = baseBox.w * (design.scale / 100);
    const aspect = (printImg.naturalHeight || 1) / (printImg.naturalWidth || 1);
    const ph = pw * aspect;
    const px = baseBox.x + baseBox.w / 2 - pw / 2;
    const py = baseBox.y + baseBox.h * printCenterY + baseBox.h * (design.offsetY / 100) - ph / 2;

    warpPrintToLayer(printImg, pw, ph, px, py, darkShirt);

    ctx.globalCompositeOperation = darkShirt ? 'source-over' : 'multiply';
    ctx.globalAlpha = darkShirt ? 0.97 : 0.96;
    ctx.drawImage(printC, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };

  const requestRender = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  };

  const updateSummary = () => {
    if (!summaryEl) return;
    const design = designs[state.design];
    const color = palette[state.color] || palette[0];
    const parts = [design.title, color.name];
    if (sizes.length) parts.push('Talle ' + sizes[state.size]);
    summaryEl.textContent = parts.filter(Boolean).join(' · ');
  };

  const setActive = (buttons, index) => {
    buttons.forEach((btn, i) => btn.classList.toggle('active', i === index));
  };

  const selectDesign = (index) => {
    if (index < 0 || index >= designs.length) return Promise.resolve();
    state.design = index;
    const token = ++printToken;
    return loadImage(designs[index].print)
      .then((img) => {
        if (token !== printToken) return;
        printImg = img;
        requestRender();
      })
      .catch(() => {
        if (token !== printToken) return;
        printImg = null;
        requestRender();
      });
  };

  const selectColor = (index) => {
    if (index < 0 || index >= palette.length) return;
    state.color = index;
    const token = ++baseToken;
    getBaseEntry(index)
      .then((entry) => {
        if (token !== baseToken) return;
        baseCanvas = entry.canvas;
        baseBox = entry.box;
        requestRender();
      })
      .catch(() => {});
  };

  printButtons.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      if (state.design === index && printImg) return;
      setActive(printButtons, index);
      selectDesign(index);
      updateSummary();
    });
  });

  colorButtons.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      setActive(colorButtons, index);
      selectColor(index);
      updateSummary();
    });
  });

  sizeButtons.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      state.size = index;
      setActive(sizeButtons, index);
      updateSummary();
    });
  });

  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    const token = ++baseToken;
    Promise.all([loadMaps(), getBaseEntry(state.color)])
      .then(([, entry]) => {
        if (token === baseToken && entry) {
          baseCanvas = entry.canvas;
          baseBox = entry.box;
        }
        updateSummary();
        return selectDesign(state.design);
      })
      .catch(() => {
        // Sin base ni mapas no hay vista previa.
      });
  };

  updateSummary();

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries, observer) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          observer.disconnect();
          start();
          break;
        }
      }
    }, { rootMargin: '300px 0px' });
    io.observe(section);
  } else {
    start();
  }
})();
