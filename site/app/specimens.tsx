// The 2 reviewers, drawn from above. The page, the icons, and the share images all use these.

import type { ReactNode, SVGProps } from 'react';

export interface Colors {
  /** Outlines and legs. */
  line: string;
  /** The black parts of a body. */
  dark: string;
  /** Wasp's wings. */
  light: string;
  /** Beetle's green, or Wasp's amber. */
  tint: string;
}

const themed = (tint: string): Colors => ({
  line: 'var(--drawn-line)',
  dark: 'var(--drawn-dark)',
  light: 'var(--drawn-light)',
  tint,
});

type Props = Omit<SVGProps<SVGSVGElement>, 'children'> & { colors?: Colors };

function Drawing({ children, ...rest }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 240" fill="none" strokeLinecap="round" strokeLinejoin="round" {...rest}>
      {children}
    </svg>
  );
}

/** Both halves of something drawn on the right. */
const both = (right: ReactNode) => (
  <>
    <g>{right}</g>
    <g transform="matrix(-1 0 0 1 200 0)">{right}</g>
  </>
);

const leg = (line: string, thick: number, ...at: [string, string, string]) => (
  <g stroke={line}>
    <path d={at[2]} strokeWidth={2.2} strokeDasharray="4 3.4" />
    <path d={at[1]} strokeWidth={thick * 0.55} />
    <path d={at[0]} strokeWidth={thick} />
  </g>
);

/** The edge of a wing case, and the grooves inside it, `s` of the way out from the middle. */
const groove = (s: number, top: number, end: number) => {
  const x = (v: number) => (100 + s * v).toFixed(1);
  return `M${x(42)},${top} C${x(55)},128 ${x(52)},172 ${x(35)},196 C${x(27)},206 ${x(12)},${end - 1} ${x(0)},${end}`;
};

export function Beetle({ colors = themed('var(--beetle)'), ...rest }: Props) {
  const { line, dark, tint } = colors;
  return (
    <Drawing {...rest}>
      {both(
        <>
          {leg(line, 6, 'M124,74 L151,62', 'M151,62 L162,38', 'M162,38 L174,20')}
          {leg(line, 6, 'M138,112 L171,114', 'M171,114 L185,142', 'M185,142 L194,166')}
          {leg(line, 7, 'M138,146 L168,166', 'M168,166 L172,202', 'M172,202 L184,226')}
          <path className="antenna" d="M112,40 C122,24 138,14 160,16" stroke={line} strokeWidth={3} strokeDasharray="5 4" />
          <path d="M101,38 C103,30 102,25 99,19 C109,22 113,30 109,38 Z" fill={dark} stroke={line} strokeWidth={1.5} />
        </>,
      )}
      <path d="M82,60 C79,48 84,38 93,36 L107,36 C116,38 121,48 118,60 Z" fill={dark} stroke={line} strokeWidth={2} />
      {both(<ellipse cx={118.5} cy={48} rx={4.5} ry={6} fill={dark} stroke={line} strokeWidth={2} />)}
      <path d="M71,92 C62,80 65,64 78,58 C92,55 108,55 122,58 C135,64 138,80 129,92 C114,98 86,98 71,92 Z" fill={tint} stroke={line} strokeWidth={2.2} />
      <path d="M100,60 L100,92" stroke={line} strokeWidth={1.2} />
      <path d="M100,94 C74,92 60,96 57,106 C46,130 48,172 65,196 C73,206 88,214 100,214 C112,214 127,206 135,196 C152,172 154,130 143,106 C140,96 126,92 100,94 Z" fill={tint} stroke={line} strokeWidth={2.2} />
      {both([0.8, 0.6, 0.4, 0.2].map((s) => <path key={s} d={groove(s, 98, 212 - (1 - s) * 6)} stroke={line} strokeWidth={1.1} />))}
      <path d="M64,118 C59,138 61,160 68,176" stroke="#fff" strokeWidth={4} opacity={0.6} />
      <path d="M100,96 L100,214" stroke={line} strokeWidth={2} />
      <path d="M93,94.5 L107,94.5 L100,105 Z" fill={dark} stroke={line} strokeWidth={1.4} />
    </Drawing>
  );
}

const ABDOMEN = 'M100,114 C112,113 128,122 129,146 C129,174 112,200 100,226 C88,200 71,174 71,146 C72,122 88,113 100,114 Z';

export function Wasp({ colors = themed('var(--wasp)'), ...rest }: Props) {
  const { line, dark, light, tint } = colors;
  return (
    <Drawing {...rest}>
      {both(
        <>
          {leg(line, 4.6, 'M116,72 L142,58', 'M142,58 L150,34', 'M150,34 L160,18')}
          {leg(line, 4.6, 'M120,88 L158,86', 'M158,86 L176,108', 'M176,108 L190,122')}
          {leg(line, 5, 'M112,106 L146,150', 'M146,150 L148,196', 'M148,196 L160,224')}
          <path className="antenna" d="M106,38 L112,26 C120,14 128,10 140,2" stroke={line} strokeWidth={3.4} />
        </>,
      )}
      <clipPath id="wasp-abdomen">
        <path d={ABDOMEN} />
      </clipPath>
      <path d={ABDOMEN} fill={tint} />
      <g clipPath="url(#wasp-abdomen)" fill={dark}>
        <path d="M60,108 H140 V122 C120,120 108,124 100,134 C92,124 80,120 60,122 Z" />
        <path d="M60,136 C80,137 92,140 100,152 C108,140 120,137 140,136 V145 C120,144 80,144 60,145 Z" />
        <path d="M60,158 C80,159 93,161 100,172 C107,161 120,159 140,158 V167 C120,166 80,166 60,167 Z" />
        <path d="M60,180 C80,181 94,182 100,191 C106,182 120,181 140,180 V188 C120,187 80,187 60,188 Z" />
        <path d="M60,201 C80,201 120,201 140,201 V208 H60 Z" />
        {both(
          <>
            <circle cx={115} cy={153} r={3} />
            <circle cx={112} cy={174.5} r={2.6} />
          </>,
        )}
      </g>
      <path d={ABDOMEN} stroke={line} strokeWidth={2.2} />
      {both(
        <g stroke={line}>
          <path d="M114,92 C132,104 152,136 154,162 C153,172 144,170 137,160 C126,142 116,118 112,102 Z" fill={light} fillOpacity={0.8} strokeWidth={1.3} />
          <path d="M116,72 C144,76 184,116 194,164 C195,176 185,178 176,170 C152,150 128,118 114,88 Z" fill={light} fillOpacity={0.8} strokeWidth={1.8} />
          <path d="M117,76 C140,92 168,128 184,172 M138,90 C140,102 138,108 134,114 M156,107 C158,120 156,130 152,140 M150,117 C162,130 176,140 190,150 M176,132 C176,142 174,148 171,152" strokeWidth={1.1} />
        </g>,
      )}
      <path d="M100,60 C116,60 125,72 124,86 C123,102 112,112 100,113 C88,112 77,102 76,86 C75,72 84,60 100,60 Z" fill={dark} stroke={line} strokeWidth={2.2} />
      {both(
        <>
          <path d="M106,64 C114,66 119,72 120,80" stroke={tint} strokeWidth={4} />
          <path d="M104,98 L112,96" stroke={tint} strokeWidth={5} />
          <path d="M103,106 L107,105" stroke={tint} strokeWidth={3.4} />
        </>,
      )}
      <path d="M76,46 C76,36 88,31 100,31 C112,31 124,36 124,46 C124,56 112,61 100,61 C88,61 76,56 76,46 Z" fill={tint} stroke={line} strokeWidth={2.2} />
      <path d="M88,46 C92,38 108,38 112,46 C108,52 104,50 100,55 C96,50 92,52 88,46 Z" fill={dark} />
      {both(<path d="M114,35 C122,37 125,43 124,48 C123,54 118,57 114,58 C117,50 117,42 114,35 Z" fill={dark} stroke={line} strokeWidth={1.4} />)}
    </Drawing>
  );
}
