// Source of truth for tokens. Run: npm run tokens -> src/styles/tokens.json + tokens.css
import fs from 'node:fs'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/styles');
const d = (desktop, mobile) => ({desktop, mobile});          // design px at 1440 / 390
const type = (family, size, lh, ls) => ({family, size, lineHeight: lh, letterSpacing: ls + 'em'});
const tokens = {
  primitive: {
    color: {grey700:'#5c5c5c', grey900:'#393838', grey200:'#ebebeb', grey500:'#858585', grey100:'#f5f5f5', white:'#ffffff', violet:'#594ce9', scrim:'rgba(0,0,0,0.3)', violetLight:'#8b82ff', indigo:'#3b2fc9', ink:'#0f0f10', inkText:'#a1a1aa', inkLine:'rgba(255,255,255,0.1)'},
    font: {brand:'"Host Grotesk", sans-serif', display:'"Geist", sans-serif', text:'"Geist", sans-serif', mono:'"Geist Mono", monospace'},
    // Strings, so they stay plain numbers. Figures are light, headings medium, tickers semibold.
    weight: {figure:'300', text:'400', heading:'500', ticker:'600'},
    space: {gap:d(8,8), margin:d(24,16), s12:d(12,12), s16:d(16,16), s24:d(24,24), s32:d(32,32), s64:d(64,48), s120:d(120,48), section:d(176,92)},
    radius: {s:d(8,8), m:d(12,12), l:d(28,28), pill:'100px', round:'50%'},
    ease: {outExpo:'cubic-bezier(0.19, 1, 0.22, 1)', outQuad:'cubic-bezier(0.25, 0.46, 0.45, 0.94)', standard:'ease', linear:'linear'},
    duration: {hover:'300ms', small:'400ms', move:'500ms', panel:'600ms', draw:'1000ms', loop:'1500ms', rotate:'4000ms'}
  },
  semantic: {
    color: {surface:'{color.white}', surfaceQuiet:'{color.grey100}', surfaceControl:'{color.grey200}', text:'{color.grey900}', textQuiet:'{color.grey700}', textLong:'{color.grey900}', textOnAccent:'{color.white}', accent:'{color.violet}', line:'{color.grey200}', lineField:'{color.grey500}', lineActive:'{color.violet}', overlay:'{color.scrim}', footer:'{color.ink}', footerText:'{color.inkText}', footerTitle:'{color.white}', footerLine:'{color.inkLine}', footerAccent:'{color.violetLight}', footerGlow:'{color.indigo}'},
    type: {
      display:  type('{font.display}', d(48,44), d(0.96,1), -0.05),
      headline: type('{font.display}', d(48,32), d(1.02,1.1), -0.045),
      title:    type('{font.display}', d(32,24), d(1.15,1.2), -0.04),
      subtitle: type('{font.display}', d(24,20), d(1.2,1.2), -0.03),
      link:     type('{font.display}', d(20,16), d(1,1), -0.02),
      body:     type('{font.text}', d(16,13), d(1.2,1.2), -0.02),
      label:    type('{font.text}', d(16,16), d(0.9,0.9), -0.02),
      caption:  type('{font.text}', d(13,13), d(1.2,1.2), -0.02)
    },
    motion: {
      reveal:{duration:'{duration.move}', ease:'{ease.outExpo}'}, line:{duration:'{duration.move}', ease:'{ease.outQuad}'},
      hover:{duration:'{duration.hover}', ease:'{ease.standard}'}, fade:{duration:'{duration.small}', ease:'{ease.outExpo}'},
      panel:{duration:'{duration.panel}', ease:'{ease.outExpo}'}, ambient:{duration:'{duration.loop}', ease:'{ease.linear}'}
    },
    stagger: {tight:'100ms', base:'200ms', curve:'300ms'},
    scroll: {trackStart:0.75, trackEnd:0.75, wallEnd:0.9, lerp:0.1, headerCollapsePx:25, headerHideVh:0.64, cardScaleTo:0.96}
  },
  component: {
    button:  {bg:'{color.accent}', fg:'{color.textOnAccent}', padY:'0.625em', padX:'1em', radius:'{radius.pill}'},
    control: {bg:'{color.surfaceControl}', height:d(36,36), padX:d(16,16), radius:'{radius.pill}'},
    eyebrow: {bg:'{color.surfaceQuiet}', padY:'0.385em', padX:'0.615em', radius:'{radius.pill}'},
    card:    {bg:'{color.surface}', border:'1px solid #ebebeb', radius:'{radius.m}'},
    iconTile:{size:d(64,64), bg:'{color.surfaceQuiet}', radius:'{radius.m}'},
    input:   {width:d(230,230), padY:d(11,11), padX:d(16,16), radius:'{radius.s}'},
    photo:   {width:d(145,84), height:d(173,100), radius:'{radius.s}'},
    thumb:   {width:d(72,72), height:d(48,48), radius:'{radius.s}'},
    menuItem:{radius:'{radius.l}', bg:'{color.surface}'},
    path:    {width:'2px', idle:'{color.line}', active:'{color.lineActive}'},
    tile:    {height:d(95,71), gap:d(8,8), activeMs:'{duration.small}'}
  }
};
const kebab = s => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const desktop = [], mobile = [];
const isPair = v => v && typeof v === 'object' && 'desktop' in v && 'mobile' in v;
const val = (v, unitless, unit = '--u') => typeof v === 'string' ? v.replace(/\{([^}]+)\}/g, (_, r) => `var(--${kebab(r.replaceAll('.', '-'))})`) : unitless ? String(v) : `calc(${v} * var(${unit}))`;
const walk = (o, name) => { for (const [k, v] of Object.entries(o)) { const n = [...name, kebab(k)]; const unitless = k === 'lineHeight' || name.includes('scroll'); const unit = name[0] === 'type' ? '--t' : '--u';
  if (isPair(v)) { desktop.push([n, val(v.desktop, unitless, unit)]); mobile.push([n, val(v.mobile, unitless, unit)]); }
  else if (v && typeof v === 'object') walk(v, n); else desktop.push([n, val(v, unitless)]); } };
for (const layer of Object.values(tokens)) walk(layer, []);
const line = ([n, v]) => `  --${n.join('-')}: ${v};`;
fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify(tokens, null, 2) + '\n');
fs.writeFileSync(path.join(dir, 'tokens.css'), `/* Generated by build-tokens.mjs. Edit that file, not this one. */
:root {
  --u: calc(100vw / 1440);                 /* one layout design pixel */
  --t: calc(min(100vw, 1920px) / 1440);    /* one type design pixel: text stops growing at 1920 */
  --grid-columns: 12;
${desktop.map(line).join('\n')}
}
@media (max-width: 799px) {
  :root {
  --u: calc(100vw / 390);
  --t: var(--u);
  --grid-columns: 4;
${mobile.map(line).join('\n')}
  }
}
`);
