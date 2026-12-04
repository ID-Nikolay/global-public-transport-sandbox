// Global Public Transport Sandbox Editor — grid designer: export (issue #11).
// Download the grid map as an SVG (sharp at any size, editable in design tools)
// or a PNG picture. The export is cropped to the drawing and always light.
{
  'use strict';

  const Grid = window.GPTSGrid;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FONT = "Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif";
  const PAD = 48, TITLE_H = 44, FOOT_H = 28;

  // The look of the exported map, independent of the page's light/dark theme.
  const STYLE = `
    .g-ln{fill:none;stroke-linecap:round;stroke-linejoin:round}
    .g-st-dot{fill:#fff;stroke:#14201d}
    .g-st-name{font:600 13px ${FONT};fill:#14201d;paint-order:stroke;stroke:#fff;stroke-width:4px;stroke-linejoin:round}
    .g-st-name.in{font-size:11px;stroke:none}
    .g-river{fill:none;stroke:#b9dcf4;stroke-linecap:round;stroke-linejoin:round}
    .g-river-name{font:italic 500 12px ${FONT};fill:#3d7fb3}
    .g-zone{fill-opacity:.12;stroke-width:2;stroke-dasharray:8 6;stroke-linejoin:round}
    .g-zone-name{font:700 12px ${FONT};letter-spacing:.06em;fill-opacity:.85}
    .t{font:700 22px ${FONT};fill:#14201d}
    .f{font:400 11px ${FONT};fill:#7a8a85}`;

  const slug = s => String(s || 'map').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'map';

  function buildSvg() {
    const world = $('gWorld');
    const parts = [world.querySelector('.g-extras'), world.querySelector('.g-lines'), world.querySelector('.g-stations')].filter(Boolean);
    if ((!Object.keys(Grid.doc.stations).length && !(Grid.doc.extras || []).length) || !parts.length) return null;

    // size of the drawing (in world px, the groups have no transform of their own)
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const g of parts) {
      const b = g.getBBox();
      if (!b.width && !b.height) continue;
      x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height);
    }
    if (!isFinite(x1)) return null;

    const title = $('gTitle').textContent || 'Grid map';
    const vx = Math.floor(x1 - PAD), vy = Math.floor(y1 - PAD - TITLE_H);
    const w = Math.max(320, Math.ceil(x2 - x1 + PAD * 2)), h = Math.ceil(y2 - y1 + PAD * 2 + TITLE_H + FOOT_H);

    // copy what's drawn, without the editing helpers (click areas, selection, previews)
    const body = parts.map(g => {
      const c = g.cloneNode(true);
      c.querySelectorAll('.g-ln-hit, .g-ln-draft, .g-st-ring, .g-st-hit, .g-ex-hit, .g-ex-draft, .g-vx').forEach(n => n.remove());
      c.querySelectorAll('.dim, .sel').forEach(n => n.classList.remove('dim', 'sel'));
      c.querySelectorAll('*').forEach(n => { for (const a of [...n.attributes]) if (a.name.startsWith('data-')) n.removeAttribute(a.name); });
      c.removeAttribute('class');
      return new XMLSerializer().serializeToString(c).replace(/ xmlns="[^"]*"/g, '');
    }).join('\n');

    const date = new Date().toISOString().slice(0, 10);
    return {
      w, h, title,
      text: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${vx} ${vy} ${w} ${h}">
<title>${esc(title)}</title>
<style>${STYLE}</style>
<rect x="${vx}" y="${vy}" width="${w}" height="${h}" fill="#ffffff"/>
<text class="t" x="${vx + 24}" y="${vy + 34}">${esc(title)}</text>
${body}
<text class="f" x="${vx + 24}" y="${vy + h - 12}">Made with Global Public Transport Sandbox Editor · ${date}</text>
</svg>`
    };
  }

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  $('gSvg').addEventListener('click', () => {
    const s = buildSvg();
    if (!s) { Grid.note('Draw something first.'); return; }
    download(new Blob([s.text], { type: 'image/svg+xml' }), 'grid-map-' + slug(s.title) + '.svg');
    Grid.note('SVG downloaded.');
  });

  $('gPng').addEventListener('click', () => {
    const s = buildSvg();
    if (!s) { Grid.note('Draw something first.'); return; }
    // sharp picture: twice the size, but not bigger than browsers can handle
    const scale = Math.min(2, 8000 / Math.max(s.w, s.h));
    const img = new Image();
    const url = URL.createObjectURL(new Blob([s.text], { type: 'image/svg+xml' }));
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = Math.round(s.w * scale); c.height = Math.round(s.h * scale);
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => {
        if (!b) { Grid.note('Couldn’t make the picture. Try the SVG instead.'); return; }
        download(b, 'grid-map-' + slug(s.title) + '.png');
        Grid.note('PNG downloaded.');
      }, 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); Grid.note('Couldn’t make the picture. Try the SVG instead.'); };
    img.src = url;
  });

  // for testing and for later features (e.g. auto-generate in #12)
  Grid.exportSvg = () => { const s = buildSvg(); return s && s.text; };
}
