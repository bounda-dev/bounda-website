// What every email of the newsletter is set in: the blog on Bone, as far as mail clients allow. They
// drop custom properties and most stylesheets, so each element carries its own style, and the faces
// of the brand show only where a client loads them (Apple Mail does, Gmail does not).

const SITE = "https://bounda.dev";

/** The Bone tokens of src/styles/tokens.css, as values. A test keeps them equal. */
export const BONE = {
  bg: "#eceae4",
  surface: "#f7f6f2",
  rule: "#d3cfc5",
  text: "#1a1916",
  muted: "#5f5b53",
  accent: "#b07114",
  "accent-text": "#8a5508",
  "code-string": "#4f6b5e",
  "code-type": "#4a4e57",
} as const;

// Single quotes, since these go inside a style attribute.
export const DISPLAY = "'Science Gothic',Eurostile,Bahnschrift,'Arial Black',sans-serif";
export const SANS = "'IBM Plex Sans',system-ui,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
export const MONO = "'Red Hat Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace";

export const LABEL = `font-family:${DISPLAY};font-weight:600;font-size:11px;letter-spacing:.14em;text-transform:uppercase;`;

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const face = (family: string, weight: number, file: string) =>
  `@font-face{font-family:'${family}';font-weight:${weight};font-style:normal;src:url(${SITE}/newsletter/${file}.woff2) format('woff2')}`;

const HEAD = [
  face("Science Gothic", 600, "science-gothic-600"),
  face("IBM Plex Sans", 400, "ibm-plex-sans-400"),
  face("IBM Plex Sans", 600, "ibm-plex-sans-600"),
  face("Red Hat Mono", 400, "red-hat-mono-400"),
  "@media (max-width:600px){.page{padding:24px 18px 32px!important}}",
].join("");

export interface FrameArgs {
  readonly title: string;
  /** What an inbox shows after the subject. */
  readonly preview: string;
  readonly body: string;
  readonly footer: string;
}

export const frame = ({ title, preview, body, footer }: FrameArgs): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light only">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${HEAD}</style>
</head>
<body style="margin:0;padding:0;background:${BONE.bg};">
<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${BONE.bg}" style="background:${BONE.bg};"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;"><tr><td class="page" align="left" style="padding:36px 28px 44px;color:${BONE.text};font-family:${SANS};font-size:16px;line-height:1.7;">
<a href="${SITE}/" style="text-decoration:none;color:${BONE.text};"><img src="${SITE}/newsletter/lockup.png" width="122" height="22" alt="Bounda" style="display:block;border:0;"></a>
${body}
<div style="margin:36px 0 0;padding:18px 0 0;border-top:1px solid ${BONE.rule};font-size:13px;line-height:1.6;color:${BONE.muted};">${footer}</div>
</td></tr></table>
</td></tr></table>
</body>
</html>
`;
