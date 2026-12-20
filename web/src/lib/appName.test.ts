import { describe, expect, it } from 'vitest';
import { brandStrings } from './appName';

describe('brandStrings', () => {
  const en = { setup: { title: 'Welcome to Patzer' }, play: { thinks: 'Patzer is thinking …', engine: "Patzer's engine" }, github: { thanks: 'Thanks for starring Patzer!' } };

  it('renames the app in English strings', () => {
    const out = brandStrings(en, 'Ziggy Chess');
    expect(out.setup.title).toBe('Welcome to Ziggy Chess');
    expect(out.play.thinks).toBe('Ziggy Chess is thinking …');
    expect(out.play.engine).toBe("Ziggy Chess's engine");
  });

  it('keeps the project name where the text is about Patzer itself', () => {
    expect(brandStrings(en, 'Ziggy Chess').github.thanks).toBe('Thanks for starring Patzer!');
  });

  it('changes nothing without a custom name', () => {
    expect(brandStrings(en, 'Patzer')).toBe(en);
  });
});
