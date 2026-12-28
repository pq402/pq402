// Source of truth for tokens. Run: npm run tokens -> src/styles/tokens.json + tokens.css
import fs from 'node:fs'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/styles');
const d = (desktop, mobile) => ({desktop, mobile});          // design px at 1440 / 390
const type = (family, size, lh, ls) => ({family, size, lineHeight: lh, letterSpacing: ls + 'em'});
const tokens = {
  primitive: {
    color: {grey700:'#5c5c5c', grey900:'#393838', grey200:'#ebebeb', grey500:'#858585', grey100:'#f5f5f5', white:'#ffffff', orange:'#ff4b1f', scrim:'rgba(0,0,0,0.3)', orangeLight:'#ff8a68', rust:'#bf310b', ink:'#1b181e', inkText:'#aaa4a8', inkLine:'rgba(255,255,255,0.1)', pink:'#fff0f9', pinkSoft:'#ffdef2', charcoal:'#1b181e', paper:'#fef6f0', orangeSoft:'#ff9d80', dark72:'#5f5559', dark88:'#38333a', dark55:'#857b7f', dark10:'#efe5df', dark08:'#f6e7e1'},
    // Geist throughout. Serif: headlines. Sans: text and controls. Pixel: small labels and figures, in round dots when a figure is large enough to show them. Mono: code and addresses.
    font: {brand:'"Geist", sans-serif', display:'"Geist", sans-serif', text:'"Geist", sans-serif', mono:'"Geist Mono", monospace', serif:'"Geist Serif", "Times New Roman", serif', pixel:'"Geist Pixel Square", "Geist Mono", monospace', dots:'"Geist Pixel Circle", "Geist Mono", monospace'},
    // The homepage colors. `deep` is for halftone dots, `gold` for solid accents in the large drawings.
    pq: {orange:'#ff4b1f', pink:'#ffb2e7', pale:'#ffdef2', dark:'#1b181e', paper:'#fef6f0', white:'#ffffff', spark:'#e8ff47', gold:'#ffdb4d', deep:'#d8330d'},
    // Strings, so they stay plain numbers. Serif and Pixel have one weight each, so contrast comes from Sans.
    weight: {figure:'400', text:'400', heading:'500', ticker:'600'},
    space: {gap:d(8,8), margin:d(48,16), s12:d(12,12), s16:d(16,16), s24:d(24,24), s32:d(32,32), s64:d(64,48), s120:d(120,48), section:d(176,92)},
    radius: {s:d(8,8), m:d(10,10), l:d(28,28), pill:'100px', round:'50%'},
    ease: {outExpo:'cubic-bezier(0.19, 1, 0.22, 1)', outQuad:'cubic-bezier(0.25, 0.46, 0.45, 0.94)', standard:'ease', linear:'linear', out:'cubic-bezier(.2,.8,.2,1)', settle:'cubic-bezier(.22,1,.36,1)', travel:'cubic-bezier(.65,0,.35,1)'},
    duration: {hover:'300ms', small:'400ms', move:'500ms', panel:'600ms', draw:'1000ms', loop:'1500ms', rotate:'4000ms', press:'90ms', release:'120ms', slide:'240ms'}
  },
  semantic: {
    color: {surface:'{pq.white}', surfaceQuiet:'{pq.paper}', surfaceControl:'{color.dark08}', text:'{pq.dark}', textQuiet:'{color.dark72}', textLong:'{color.dark88}', textOnAccent:'{pq.dark}', accent:'{pq.orange}', accentText:'{color.rust}', line:'{color.dark10}', lineField:'{color.dark55}', lineActive:'{pq.orange}', overlay:'{color.scrim}', footer:'{color.ink}', footerText:'{color.inkText}', footerTitle:'{color.white}', footerLine:'{color.inkLine}', footerAccent:'{color.orangeLight}', footerGlow:'{color.rust}', bandPink:'{pq.pink}', bandInk:'{pq.dark}', bandOrange:'{pq.orange}', bandLight:'{pq.paper}', cardPink:'{color.pinkSoft}'},
    type: {
      hero:     type('{font.serif}', d(76,38), d(1.02,1.06), -0.035),
      band:     type('{font.serif}', d(58,36), d(1.06,1.08), -0.035),
      card:     type('{font.display}', d(28,25), d(1.12,1.14), -0.035),
      lead:     type('{font.text}', d(19,17), d(1.45,1.45), -0.015),
      copy:     type('{font.text}', d(16,16), d(1.45,1.45), -0.01),
      display:  type('{font.serif}', d(48,44), d(0.96,1), -0.05),
      headline: type('{font.serif}', d(46,31), d(1.08,1.1), -0.03),
      title:    type('{font.serif}', d(33,25), d(1.12,1.14), -0.025),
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
    dot:     {pitch:d(10,8)},
    button:  {bg:'{color.accent}', fg:'{color.textOnAccent}', padY:'0.625em', padX:'1em', radius:d(8,8)},
    control: {bg:'{color.surfaceControl}', height:d(36,36), padX:d(16,16), radius:d(8,8)},
    eyebrow: {bg:'{color.surfaceQuiet}', padY:'0.385em', padX:'0.615em', radius:d(5,5)},
    card:    {bg:'{color.surface}', border:'1px solid {color.line}', radius:'{radius.m}'},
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
  --u: min(calc(100vw / 390), 1.2px);      /* stops growing at 468, so tablets keep phone-sized text */
  --t: var(--u);
  --grid-columns: 4;
${mobile.map(line).join('\n')}
  }
}
`);
