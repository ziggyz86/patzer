// APP_NAME renames the app for its users (page title, Home Screen name, emails,
// notifications). Unset, it stays "Patzer". The web app reads the name from the
// <meta name="application-name"> tag that brandIndexHtml() fills in.
export const APP_NAME = process.env.APP_NAME?.trim() || 'Patzer';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function brandIndexHtml(html: string, name = APP_NAME): string {
  if (name === 'Patzer') return html;
  const n = escapeHtml(name);
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${n}</title>`)
    .replace(/(<meta name="(?:application-name|apple-mobile-web-app-title)" content=")[^"]*"/g, `$1${n}"`)
    .replace(/(<meta name="description" content=")Patzer/, `$1${n}`);
}

export function brandManifest(json: string, name = APP_NAME): string {
  if (name === 'Patzer') return json;
  const m = JSON.parse(json) as Record<string, unknown>;
  m.name = name;
  m.short_name = name;
  if (typeof m.description === 'string') m.description = m.description.replace(/^Patzer/, name);
  return JSON.stringify(m, null, 2);
}
