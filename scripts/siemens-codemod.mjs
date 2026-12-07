#!/usr/bin/env node
/**
 * Siemens restyle codemod for frontend/src.
 *
 * Rewrites hard-coded color literals to Siemens design tokens
 * (var(--sx-*) from frontend/src/siemens-tokens.css), caps corner radii at
 * 4px and points ad-hoc monospace stacks at var(--font-mono).
 * Visual only: it never touches identifiers, handlers or control flow.
 *
 * Classification: each color is bucketed by chroma/hue/lightness and by the
 * CSS property it's assigned to (background vs text vs border), so e.g.
 * `color: '#fff'` becomes on-color text while `background: '#fff'` becomes a
 * surface that turns dark in dark mode.
 *
 * Canvas-drawing files do string math on colors (`${c}22`), which var()
 * would break; they receive the static light-mode Siemens hex instead.
 *
 * Usage: node scripts/siemens-codemod.mjs [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../frontend/src');
const DRY = process.argv.includes('--dry');

// Files whose colors feed canvas / string math -> static hex, no var().
const STATIC_FILES = new Set([
  'HierarchyDiagram.jsx',
  'JellyProgressBar.jsx',
  'UnitTypeSpirograph.jsx',
  path.join('auth', 'useScrubFrames.js'),
]);
const SKIP_FILES = new Set(['siemens-tokens.css']);
const SKIP_DIRS = new Set(['__tests__', 'node_modules']);

// Light-mode token values, parsed from the token sheet (used for STATIC_FILES).
const tokenCss = fs.readFileSync(path.join(ROOT, 'siemens-tokens.css'), 'utf8');
const rootBlock = tokenCss.slice(tokenCss.indexOf(':root'), tokenCss.indexOf('html[data-ix-color-schema="dark"]'));
const LIGHT = {};
for (const m of rootBlock.matchAll(/--sx-([\w-]+):\s*(#[0-9A-Fa-f]{6})/g)) LIGHT[m[1]] = m[2];

// ---------- classification ----------
function parseHex(h) {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}

function roleOf(key) {
  if (!key) return null;
  const k = key.toLowerCase();
  if (k.includes('shadow')) return 'border';
  if (/background|^bg|bg$|bgcolor|surface|^bg-/.test(k)) return 'bg';
  if (/border|outline|stroke|divider|ring/.test(k)) return 'border';
  if (/color|^text|text$|^fg|fg$|foreground|caret|^ink/.test(k)) return 'fg';
  return null; // fill, stopColor, unknown constants: lightness only
}

function classify(hex, role) {
  const [r, g, b] = parseHex(hex);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const chroma = (max - min) / 255;
  const L = (max + min) / 510;
  const s = chroma === 0 ? 0 : chroma / (1 - Math.abs(2 * L - 1));
  let h = 0;
  if (chroma > 0) {
    if (max === r) h = ((g - b) / (max - min)) % 6;
    else if (max === g) h = (b - r) / (max - min) + 2;
    else h = (r - g) / (max - min) + 4;
    h = (h * 60 + 360) % 360;
  }

  const neutral = chroma < 0.08 || (chroma < 0.16 && s < 0.25);
  if (neutral) {
    if (role === 'bg' && L < 0.4) return 'inverse-bg';
    if (role === 'fg' && L > 0.85) return L > 0.95 ? 'on-color' : 'on-color-muted';
    if (L >= 0.985) return 'surface';
    if (L >= 0.955) return 'surface-2';
    if (L >= 0.915) return role === 'fg' ? 'text-disabled' : 'surface-3';
    if (L >= 0.83) return role === 'fg' ? 'text-disabled' : 'border';
    if (L >= 0.70) return role === 'fg' ? 'text-disabled' : 'border-strong';
    if (L >= 0.55) return 'text-disabled';
    if (L >= 0.36) return 'text-secondary';
    if (L >= 0.2) return 'text-2';
    return 'text';
  }

  const fam =
    h < 12 || h >= 345 ? 'red' :
    h < 40 ? 'orange' :
    h < 62 ? 'yellow' :
    h < 165 ? 'green' :
    h < 255 ? 'petrol' : 'purple';
  let tier = L >= 0.88 ? 'bg' : L >= 0.72 ? 'border' : L >= 0.40 ? 'base' : 'strong';
  if (role === 'bg' && (tier === 'base' || tier === 'strong')) tier = 'fill';
  if (role === 'fg' && tier === 'bg') return 'on-color';
  return tier === 'base' ? fam : `${fam}-${tier}`;
}

// ---------- rewriting ----------
const HEX_RE = /(?<![\w&])#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})(?![0-9A-Za-z_-])/g;
const BLACKISH_RGBA_RE = /rgba?\(\s*(0\s*,\s*0\s*,\s*0|28\s*,\s*27\s*,\s*25)\s*,\s*(0?\.\d+|1|0)\s*\)/g;
const KEY_RE = /([A-Za-z_$-][\w$-]*)\s*["']?\s*[:=]\s*(?:\{\s*)?[^,;{}]*$/;

function keyBefore(text, idx) {
  const lineStart = text.lastIndexOf('\n', idx) + 1;
  const prefix = text.slice(lineStart, idx);
  const m = prefix.match(KEY_RE);
  return m ? m[1] : null;
}

const stats = { files: 0, hex: 0, hexSkipped: 0, rgba: 0, radius: 0, mono: 0, named: 0 };
const tokenUse = {};

function rewrite(text, isStatic, isCss) {
  const out = (token) => {
    tokenUse[token] = (tokenUse[token] || 0) + 1;
    return isStatic ? LIGHT[token] : `var(--sx-${token})`;
  };

  // Colors
  text = text.replace(HEX_RE, (full, digits, idx, src) => {
    const prev = src.slice(Math.max(0, idx - 4), idx);
    if (prev.endsWith('url(')) { stats.hexSkipped++; return full; }
    const key = keyBefore(src, idx);
    const role = roleOf(key);
    // 3-digit hex could be an id/anchor ("#add"); only rewrite when it sits
    // in a recognisable color position.
    if (digits.length === 3) {
      const colorish = role || /(fill|stroke|stopColor|color)\s*=\s*\{?\s*["'`]$/.test(src.slice(Math.max(0, idx - 20), idx)) ||
        /(solid|dashed|dotted)\s+$/.test(src.slice(Math.max(0, idx - 10), idx));
      if (!colorish) { stats.hexSkipped++; return full; }
    }
    if (key && key.startsWith('--')) { stats.hexSkipped++; return full; } // legacy CSS var defs handled by hand
    const token = classify(full, role);
    if (!LIGHT[token]) throw new Error(`No token ${token} for ${full}`);
    stats.hex++;
    return out(token);
  });

  // Named white/black as whole values of color properties
  text = text.replace(/((?:background(?:Color)?|color|border(?:Color)?)\s*:\s*)(["'])(white|black)\2/g, (full, pre, q, name) => {
    const role = roleOf(pre.split(':')[0]);
    const token = name === 'white' ? (role === 'fg' ? 'on-color' : 'surface') : (role === 'bg' ? 'inverse-bg' : 'text');
    stats.named++;
    return `${pre}${q}${out(token)}${q}`;
  });
  if (isCss) {
    text = text.replace(/((?:background(?:-color)?|color|border(?:-color)?)\s*:\s*)(white|black)\s*;/g, (full, pre, name) => {
      const role = roleOf(pre.split(':')[0]);
      const token = name === 'white' ? (role === 'fg' ? 'on-color' : 'surface') : (role === 'bg' ? 'inverse-bg' : 'text');
      stats.named++;
      return `${pre}${out(token)};`;
    });
  }

  // Black-alpha borders/tints -> ink alpha that flips in dark mode.
  // Overlays/shadows (alpha >= .3 or in a shadow) keep a static deep-blue tint.
  text = text.replace(BLACKISH_RGBA_RE, (full, rgb, a, idx, src) => {
    const key = (keyBefore(src, idx) || '').toLowerCase();
    stats.rgba++;
    if (isStatic || key.includes('shadow') || parseFloat(a) >= 0.3) return `rgba(0, 0, 40, ${a})`;
    return `rgb(var(--sx-ink) / ${a})`;
  });

  // Corner radii: cap at 4px (keep circles/50% and large pill values >= 50)
  const cap = (n) => (n > 4 && n < 50 ? 4 : n);
  text = text.replace(/(borderRadius\s*:\s*)(\d+)(?![\w.%])/g, (f, pre, n) => {
    const c = cap(+n); if (c !== +n) stats.radius++; return `${pre}${c}`;
  });
  text = text.replace(/((?:borderRadius|border-radius|border-(?:top|bottom)-(?:left|right)-radius)\s*:\s*["']?)([\d.px\s]+)(?=["';}\n])/g, (f, pre, vals) => {
    const nv = vals.replace(/(\d+(?:\.\d+)?)px/g, (m, n) => { const c = cap(+n); if (c !== +n) stats.radius++; return `${c}px`; });
    return pre + nv;
  });

  // Ad-hoc monospace stacks -> token
  text = text.replace(/fontFamily\s*:\s*(["'])(?:monospace|ui-monospace,\s*monospace)\1/g, (f, q) => {
    stats.mono++; return `fontFamily: ${q}var(--font-mono)${q}`;
  });

  return text;
}

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (!SKIP_DIRS.has(ent.name)) walk(p); continue; }
    if (!/\.(jsx?|tsx?|css)$/.test(ent.name) || SKIP_FILES.has(ent.name) || /\.test\./.test(ent.name)) continue;
    const rel = path.relative(ROOT, p);
    const src = fs.readFileSync(p, 'utf8');
    const res = rewrite(src, STATIC_FILES.has(rel), ent.name.endsWith('.css'));
    if (res !== src) {
      stats.files++;
      if (!DRY) fs.writeFileSync(p, res, 'utf8');
    }
  }
}

walk(ROOT);
console.log(JSON.stringify(stats, null, 2));
console.log(Object.entries(tokenUse).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n}\t${t}`).join('\n'));
