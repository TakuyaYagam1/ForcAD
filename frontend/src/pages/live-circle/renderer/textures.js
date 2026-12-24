import { G } from './shared.js';

// Pre-filtered 3:2 mipmap pyramid per flag URL so both 16px comets and 4K hero flags
// render cleanly without single-step Canvas 2D downscale aliasing.
const MIP_LEVELS = [
  [768, 512],
  [384, 256],
  [192, 128],
  [96, 64],
  [48, 32],
];

const textures = new Map();
const mipCache = new WeakMap();

function makeMipCanvas(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function buildMipPyramid(img) {
  const levels = [];
  let prev = img;
  for (const [w, h] of MIP_LEVELS) {
    const level = makeMipCanvas(prev, w, h);
    if (!level) {
      return [];
    }

    levels.push(level);
    prev = level;
  }

  return levels;
}

G.flagTex = (url) => {
  if (!url) {
    return null;
  }

  const cached = textures.get(url);
  if (cached && (cached.image || Date.now() < cached.retryAt)) {
    return cached.image;
  }

  const entry = {
    image: null,
    retryAt: Infinity,
    delay: cached?.delay ?? 1000,
  };
  textures.set(url, entry);
  const img = new Image();
  img.decoding = 'async';
  img.onerror = () => {
    entry.retryAt = Date.now() + entry.delay;
    entry.delay = Math.min(30_000, entry.delay * 2);
  };
  img.onload = () => {
    entry.image = img;
  };
  img.src = url;
  return null;
};

/** Select the sharpest pre-filtered mip level >= targetPixelWidth (with slight supersampling). */
G.flagMip = (tex, targetPixelWidth) => {
  if (!tex) {
    return null;
  }

  let levels = mipCache.get(tex);
  if (!levels && tex.width > 0 && tex.height > 0) {
    try {
      levels = buildMipPyramid(tex);
    } catch (error) {
      if (!(error instanceof DOMException)) {
        throw error;
      }

      // A browser may reject an otherwise decoded image as a canvas source.
      console.warn('Flag texture scaling unavailable', error.name);
      levels = [];
    }

    mipCache.set(tex, levels);
  }

  if (!levels || !levels.length) {
    return tex;
  }

  const desired = Math.max(32, targetPixelWidth * 1.25);
  for (let i = levels.length - 1; i >= 0; i--) {
    if (levels[i].width >= desired) {
      return levels[i];
    }
  }

  return levels[0];
};
