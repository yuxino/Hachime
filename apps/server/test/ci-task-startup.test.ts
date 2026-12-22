import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('CI task store startup wiring', () => {
  it('initializes the durable store before the API starts listening', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/app.ts'), 'utf8');
    const initializeIndex = source.indexOf('ciTaskService.initialize()');
    const listenIndex = source.indexOf('return app.listen(');

    expect(initializeIndex).toBeGreaterThan(0);
    expect(listenIndex).toBeGreaterThan(initializeIndex);
  });
});
