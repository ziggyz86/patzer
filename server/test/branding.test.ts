import { describe, expect, it } from 'vitest';
import { brandIndexHtml, brandManifest } from '../src/branding.js';

const html = `<meta name="application-name" content="Patzer" />
<meta name="apple-mobile-web-app-title" content="Patzer" />
<meta name="description" content="Patzer — your private Chess.com." />
<title>Patzer</title>`;

describe('branding', () => {
  it('renames the page and Home Screen titles', () => {
    const out = brandIndexHtml(html, 'Ziggy <Chess>');
    expect(out).toContain('<title>Ziggy &lt;Chess&gt;</title>');
    expect(out).toContain('<meta name="application-name" content="Ziggy &lt;Chess&gt;" />');
    expect(out).toContain('<meta name="apple-mobile-web-app-title" content="Ziggy &lt;Chess&gt;" />');
    expect(out).toContain('content="Ziggy &lt;Chess&gt; — your private Chess.com."');
    expect(out).not.toContain('Patzer');
  });

  it('renames the installed app', () => {
    const m = JSON.parse(brandManifest(JSON.stringify({ name: 'Patzer', short_name: 'Patzer', description: 'Patzer — chess', start_url: '/' }), 'Ziggy Chess'));
    expect(m).toEqual({ name: 'Ziggy Chess', short_name: 'Ziggy Chess', description: 'Ziggy Chess — chess', start_url: '/' });
  });

  it('leaves both untouched by default', () => {
    expect(brandIndexHtml(html, 'Patzer')).toBe(html);
    expect(brandManifest('{"name":"Patzer"}', 'Patzer')).toBe('{"name":"Patzer"}');
  });
});
