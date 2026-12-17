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

  // Mapas auxiliares del render 3D. Las normales se suavizan para iluminar; la
  // profundidad se usa para deformar con un gradiente continuo, no con la normal.
  let normalData = null;
  let normalW = 0;
  let normalH = 0;
  let depthData = null;
  let depthW = 0;
  let depthH = 0;
  let depthGradX = null;
  let depthGradY = null;
  let mapsPromise = null;

  // Desenfoque de caja por canal (dos pasadas). Se usa una sola vez al cargar
  // los mapas y otra vez sobre el alfa de la estampa para suavizar el contorno.
  const boxBlurChannel = (data, w, h, radius, channel) => {
    if (radius <= 0 || w < 1 || h < 1) return;
    const src = new Float32Array(w * h);
    const tmp = new Float32Array(w * h);
    const size = radius * 2 + 1;
    for (let i = 0; i < w * h; i += 1) src[i] = data[i * 4 + channel];

    for (let y = 0; y < h; y += 1) {
      const row = y * w;
      let sum = 0;
      for (let x = -radius; x <= radius; x += 1) {
        sum += src[row + Math.min(w - 1, Math.max(0, x))];
      }
      for (let x = 0; x < w; x += 1) {
        tmp[row + x] = sum / size;
        sum += src[row + Math.min(w - 1, x + radius + 1)]
          - src[row + Math.max(0, x - radius)];
      }
    }

    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      for (let y = -radius; y <= radius; y += 1) {
        sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      }
      for (let y = 0; y < h; y += 1) {
        data[(y * w + x) * 4 + channel] = Math.round(sum / size);
        sum += tmp[Math.min(h - 1, y + radius + 1) * w + x]
          - tmp[Math.max(0, y - radius) * w + x];
      }
    }
  };

  const sampleBilinear = (data, w, h, u, v) => {
    const sx = Math.max(0, Math.min(w - 1, u * (w - 1)));
    const sy = Math.max(0, Math.min(h - 1, v * (h - 1)));
    const x0 = sx | 0;
    const y0 = sy | 0;
    const x1 = x0 < w - 1 ? x0 + 1 : x0;
    const y1 = y0 < h - 1 ? y0 + 1 : y0;
    const fx = sx - x0;
    const fy = sy - y0;
    const i00 = y0 * w + x0;
    const i10 = y0 * w + x1;
    const i01 = y1 * w + x0;
    const i11 = y1 * w + x1;
    return (data[i00] * (1 - fx) + data[i10] * fx) * (1 - fy)
      + (data[i01] * (1 - fx) + data[i11] * fx) * fy;
  };

  const prepareMap = (img, maxWidth) => {
    const naturalW = img.naturalWidth || 1;
    const naturalH = img.naturalHeight || 1;
    const scale = Math.min(1, maxWidth / naturalW);
    const w = Math.max(1, Math.round(naturalW * scale));
    const h = Math.max(1, Math.round(naturalH * scale));
    const c = makeCanvas(w, h);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, w, h);
    return { data: x.getImageData(0, 0, w, h).data, w, h };
  };

  // Desenfoque en punto flotante para la profundidad: redondear a 8 bits en
  // cada pasada introduce escalones visibles en el warp.
  const boxBlurFloat = (src, w, h, radius) => {
    if (radius <= 0) return Float32Array.from(src);
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    const size = radius * 2 + 1;
    for (let y = 0; y < h; y += 1) {
      const row = y * w;
      let sum = 0;
      for (let x = -radius; x <= radius; x += 1) {
        sum += src[row + Math.min(w - 1, Math.max(0, x))];
      }
      for (let x = 0; x < w; x += 1) {
        tmp[row + x] = sum / size;
        sum += src[row + Math.min(w - 1, x + radius + 1)]
          - src[row + Math.max(0, x - radius)];
      }
    }
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      for (let y = -radius; y <= radius; y += 1) {
        sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      }
      for (let y = 0; y < h; y += 1) {
        out[y * w + x] = sum / size;
        sum += tmp[Math.min(h - 1, y + radius + 1) * w + x]
          - tmp[Math.max(0, y - radius) * w + x];
      }
    }
    return out;
  };

  const buildDepthGradients = (smooth) => {
    if (!smooth) return;
    depthGradX = new Float32Array(depthW * depthH);
    depthGradY = new Float32Array(depthW * depthH);
    for (let y = 0; y < depthH; y += 1) {
      const yt = y > 0 ? y - 1 : y;
      const yb = y < depthH - 1 ? y + 1 : y;
      for (let x = 0; x < depthW; x += 1) {
        const xl = x > 0 ? x - 1 : x;
        const xr = x < depthW - 1 ? x + 1 : x;
        const i = y * depthW + x;
        depthGradX[i] = (smooth[y * depthW + xr] - smooth[y * depthW + xl]) / 2;
        depthGradY[i] = (smooth[yb * depthW + x] - smooth[yt * depthW + x]) / 2;
      }
    }
  };

  const loadMaps = () => {
    if (!mapsPromise) {
      mapsPromise = Promise.all([
        mapUrls.normals ? loadImage(mapUrls.normals).catch(() => null) : Promise.resolve(null),
        mapUrls.depth ? loadImage(mapUrls.depth).catch(() => null) : Promise.resolve(null),
      ]).then(([normalImg, depthImg]) => {
        if (normalImg) {
          const n = prepareMap(normalImg, 512);
          // Suavizar las normales evita que cada pliegue chico marque dientes.
          boxBlurChannel(n.data, n.w, n.h, 2, 0);
          boxBlurChannel(n.data, n.w, n.h, 2, 1);
          boxBlurChannel(n.data, n.w, n.h, 2, 2);
          normalData = n.data;
          normalW = n.w;
          normalH = n.h;
        }
        if (depthImg) {
          const d = prepareMap(depthImg, 512);
          depthData = d.data;
          depthW = d.w;
          depthH = d.h;
          const smooth = new Float32Array(d.w * d.h);
          for (let i = 0; i < smooth.length; i += 1) smooth[i] = d.data[i * 4];
          buildDepthGradients(boxBlurFloat(smooth, d.w, d.h, 4));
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
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'high';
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
  // El desplazamiento sale del gradiente de profundidad (continuo), no de la
  // normal (que cambia de golpe en cada pliegue). Se mide en píxeles de canvas.
  const WARP_STRENGTH = 5;
  const WARP_MAX = 6;
  const WARP_EDGE = 0.06;
  const SUPERSAMPLE = 2;
  const FEATHER_RADIUS = 2; // píxeles del buffer 2x = 1 px final

  const smoothstep = (a, b, value) => {
    const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  const drawFlatFallback = (img, pw, ph, px, py) => {
    printX.globalCompositeOperation = 'source-over';
    printX.clearRect(0, 0, W, H);
    printX.imageSmoothingEnabled = true;
    printX.imageSmoothingQuality = 'high';
    printX.drawImage(img, px, py, pw, ph);
  };

  const warpPrintToLayer = (img, pw, ph, px, py) => {
    printX.globalCompositeOperation = 'source-over';
    printX.clearRect(0, 0, W, H);

    const source = getPrintSource(
      img,
      Math.round(pw * SUPERSAMPLE),
      Math.round(ph * SUPERSAMPLE),
    );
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
      const hiW = Math.max(1, Math.round(rectW * SUPERSAMPLE));
      const hiH = Math.max(1, Math.round(rectH * SUPERSAMPLE));
      const hiCanvas = makeCanvas(hiW, hiH);
      const hiCtx = hiCanvas.getContext('2d', { willReadFrequently: true });
      const out = hiCtx.createImageData(hiW, hiH);
      const od = out.data;
      const sd = source.data;
      const sw = source.w;
      const sh = source.h;
      const invS = 1 / SUPERSAMPLE;

      for (let iy = 0; iy < hiH; iy += 1) {
        const y = top + (iy + 0.5) * invS;
        const v0 = (y - py) / ph;
        const yn = y / H;
        const nyMap = Math.min(normalH - 1, Math.max(0, (yn * normalH) | 0));
        const ydMap = Math.min(depthH - 1, Math.max(0, (yn * depthH) | 0));
        const outRow = iy * hiW * 4;

        for (let ix = 0; ix < hiW; ix += 1) {
          const x = left + (ix + 0.5) * invS;
          const u0 = (x - px) / pw;
          if (u0 < 0 || u0 > 1 || v0 < 0 || v0 > 1) continue;

          // Deformación: gradiente de profundidad suavizado y con caída a cero
          // en el borde de la estampa para no forzar esquinas rectas.
          let du = 0;
          let dv = 0;
          if (depthGradX) {
            const xn = x / W;
            const edge = Math.min(u0, 1 - u0, v0, 1 - v0);
            const falloff = smoothstep(0, WARP_EDGE, edge);
            if (falloff > 0) {
              let wx = sampleBilinear(depthGradX, depthW, depthH, xn, yn)
                * WARP_STRENGTH * falloff;
              let wy = sampleBilinear(depthGradY, depthW, depthH, xn, yn)
                * WARP_STRENGTH * falloff;
              const mag = Math.hypot(wx, wy);
              if (mag > WARP_MAX) {
                const scale = WARP_MAX / mag;
                wx *= scale;
                wy *= scale;
              }
              du = wx / pw;
              dv = wy / ph;
            }
          }

          const u = u0 + du;
          const v = v0 + dv;
          if (u < 0 || u > 1 || v < 0 || v > 1) continue;

          const sx = u * (sw - 1);
          const sy = v * (sh - 1);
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

          // Muestreo con alfa premultiplicado: el color se pondera por la
          // cobertura de cada texel y no aparecen halos en los bordes.
          const w00 = (1 - fx) * (1 - fy) * sd[i00 + 3];
          const w10 = fx * (1 - fy) * sd[i10 + 3];
          const w01 = (1 - fx) * fy * sd[i01 + 3];
          const w11 = fx * fy * sd[i11 + 3];
          const sumA = w00 + w10 + w01 + w11;
          if (sumA <= 0.5) continue;

          const r = (sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11) / sumA;
          const g = (sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11) / sumA;
          const b = (sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11) / sumA;

          let nx = 0;
          let ny = 0;
          let nz = 1;
          if (normalData) {
            const mx = Math.min(normalW - 1, Math.max(0, (x / W * normalW) | 0));
            const ni = (nyMap * normalW + mx) * 4;
            if (normalData[ni + 3] > 0) {
              nx = normalData[ni] / 127.5 - 1;
              ny = normalData[ni + 1] / 127.5 - 1;
              nz = normalData[ni + 2] / 127.5 - 1;
            }
          }
          let t = 0.5;
          if (depthData) {
            const mx = Math.min(depthW - 1, Math.max(0, (x / W * depthW) | 0));
            const di = (ydMap * depthW + mx) * 4;
            if (depthData[di + 3] > 0) t = depthData[di] / 255;
          }
          const z = 0.8 + t * 0.8;
          const diffuse = Math.max(0, nx * LX + ny * LY + nz * LZ);
          const shade = 0.8 + 0.2 * diffuse;
          const depthShade = 1 - 0.05 * Math.max(0, Math.min(1, (z - 1.02) / 0.12));
          const bright = shade * depthShade;

          // Se guarda premultiplicado para que el suavizado y la reducción no
          // arrastren negro desde los píxeles transparentes.
          const pa = sumA / 255;
          const o = outRow + ix * 4;
          od[o] = r * bright * pa;
          od[o + 1] = g * bright * pa;
          od[o + 2] = b * bright * pa;
          od[o + 3] = sumA;
        }
      }

      // Suavizar el borde completo en premultiplicado: el arte queda nítido,
      // pero el contorno deja de dentarse sobre los pliegues.
      boxBlurChannel(od, hiW, hiH, FEATHER_RADIUS, 0);
      boxBlurChannel(od, hiW, hiH, FEATHER_RADIUS, 1);
      boxBlurChannel(od, hiW, hiH, FEATHER_RADIUS, 2);
      boxBlurChannel(od, hiW, hiH, FEATHER_RADIUS, 3);

      // Reducción manual 2x -> 1x. Se promedia premultiplicado y recién al
      // final se vuelve a color recto, evitando halos y dientes.
      const rectOut = printX.createImageData(rectW, rectH);
      const rd = rectOut.data;
      for (let y = 0; y < rectH; y += 1) {
        const hy0 = Math.floor((y * hiH) / rectH);
        const hy1 = Math.max(hy0 + 1, Math.ceil(((y + 1) * hiH) / rectH));
        for (let x = 0; x < rectW; x += 1) {
          const hx0 = Math.floor((x * hiW) / rectW);
          const hx1 = Math.max(hx0 + 1, Math.ceil(((x + 1) * hiW) / rectW));
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let sa = 0;
          let count = 0;
          for (let hy = hy0; hy < hy1; hy += 1) {
            const row = hy * hiW * 4;
            for (let hx = hx0; hx < hx1; hx += 1) {
              const i = row + hx * 4;
              sr += od[i];
              sg += od[i + 1];
              sb += od[i + 2];
              sa += od[i + 3];
              count += 1;
            }
          }
          const o = (y * rectW + x) * 4;
          if (sa <= 0.5) {
            rd[o + 3] = 0;
          } else {
            rd[o] = (sr * 255) / sa;
            rd[o + 1] = (sg * 255) / sa;
            rd[o + 2] = (sb * 255) / sa;
            rd[o + 3] = sa / count;
          }
        }
      }
      printX.putImageData(rectOut, left, top);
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

    warpPrintToLayer(printImg, pw, ph, px, py);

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
