// The share images and the icons, all drawn from the 2 reviewers. Made once, when the site is built.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { Beetle, type Colors, Wasp } from './specimens';

const GROUND = '#eef1e8';
const INK = '#131f16';
const drawn = { line: INK, dark: '#1c291f', light: '#fbfdf8' };
const beetle: Colors = { ...drawn, tint: '#54a668' };
const wasp: Colors = { ...drawn, tint: '#eeb332' };

const HEADLINE = 'Reviewed by an agent that didn’t build it.';
const NAME = 'clud-bug';

export const alt = `${NAME}: ${HEADLINE} Drawings of a beetle and a wasp.`;
export const shareSize = { width: 1200, height: 630 };

export async function shareImage() {
  // Fraunces at its largest optical size, plain letters only. The site's own copy is WOFF2, which
  // ImageResponse can't read. Its license is beside it, in fraunces-OFL.txt.
  const data = await readFile(join(process.cwd(), 'app/fraunces.ttf'));
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', background: GROUND, color: INK, fontFamily: 'Fraunces' }}>
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', width: 640, padding: '64px 0 64px 72px' }}>
          <div style={{ fontSize: 40 }}>{NAME}</div>
          <div style={{ fontSize: 88, lineHeight: 1.04, letterSpacing: '-0.022em' }}>{HEADLINE}</div>
        </div>
        <div style={{ position: 'absolute', display: 'flex', left: 692, top: 266, transform: 'rotate(16deg)' }}>
          <Beetle colors={beetle} width={270} height={324} />
        </div>
        <div style={{ position: 'absolute', display: 'flex', left: 880, top: 44, transform: 'rotate(-16deg)' }}>
          <Wasp colors={wasp} width={270} height={324} />
        </div>
      </div>
    ),
    { ...shareSize, fonts: [{ name: 'Fraunces', data, weight: 400, style: 'normal' }] },
  );
}

/** Beetle alone, cropped close, `side` pixels square. */
export const iconImage = (side: number, radius: number) =>
  new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: GROUND, borderRadius: radius }}>
        <Beetle colors={beetle} viewBox="6 10 188 220" width={side * 0.86} height={side} />
      </div>
    ),
    { width: side, height: side },
  );
