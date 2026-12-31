import type { Metadata } from 'next';
import { Fraunces, JetBrains_Mono } from 'next/font/google';
import './globals.css';

// Fetched when the site is built, and served from here.
const serif = Fraunces({ subsets: ['latin'], variable: '--font-serif', axes: ['opsz'], display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });

const title = 'clud-bug: reviewed by an agent that didn’t build it';
const description =
  'clud-bug makes sure that work landing on a shared branch was reviewed by an agent that didn’t build it. It runs on your machine, inside Claude Code.';

export const metadata: Metadata = {
  metadataBase: new URL('https://cludbug.dev'),
  title,
  description,
  openGraph: { title, description, url: '/', siteName: 'clud-bug', type: 'website' },
  twitter: { card: 'summary_large_image', title, description },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${serif.variable} ${mono.variable}`}>
      <body>
        <header className="folio">
          <a href="/">A field guide to code specimens</a>
          <a href="https://github.com/thrillmade/clud-bug">GitHub</a>
        </header>
        {children}
        <footer className="folio">
          <span>MIT license</span>
          <a href="/privacy">Privacy</a>
        </footer>
      </body>
    </html>
  );
}
