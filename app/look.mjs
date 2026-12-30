// The look that every page shares: the font, the colors, and
// one size for corners and buttons.

/** The file of our own font. The name has its version, so a new one is loaded. */
export const FONT_FILE = "hanken-grotesk-6.0.1.woff2";
export const LICENSE_FILE = "hanken-grotesk-OFL.txt";

/** For a style sheet. Every text color has a contrast of at least 4.5 to 1. */
export const LOOK = `
:root { --text: #1c1715; --quiet: #57504c; --accent: #1b4f8a; --accent-dark: #153e6d; --error: #b3261e; --line: #cfcac6; --edge: #857b76; --soft: #f6f7f8; --corner: 12px; --font: "Hanken Grotesk", system-ui, sans-serif; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { font-family: var(--font); line-height: 1.5; color: var(--text); overflow-wrap: anywhere; }
:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
/* No single word alone on the last line, where the browser can do that. */
h1 { text-wrap: balance; }
[hidden] { display: none !important; }
`;
