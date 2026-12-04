import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname) } },
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**', '.next/**', '.stryker-tmp/**'],
    environment: 'node',
    testTimeout: 30000,
    // Lo schema completo su PGlite (setup + catene ensure*) può superare i 10 s predefiniti.
    hookTimeout: 60000,
    // Nei test l'admin del gestionale è l'indirizzo finto usato dai test (lib/admin-email.ts).
    env: { ADMIN_EMAIL: 'admin@esempio.test' },
  },
});
