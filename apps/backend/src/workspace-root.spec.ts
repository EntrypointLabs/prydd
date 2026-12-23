import { readFileSync } from 'fs';
import { join } from 'path';

// The image installs the workspace root next to the backend
// (--include-workspace-root in the Dockerfile), so anything declared as a
// dependency there ships to production, as an `npm install` run from the
// repository root would add.
describe('workspace root manifest', () => {
  it('declares no runtime dependencies', () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '../../../package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };

    expect(manifest.dependencies ?? {}).toEqual({});
  });
});
