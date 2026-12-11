import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import productionConfig from '../../../vite.config.ts';
import { measureProfileBundle, profileBuildReceiptName } from './profile-command-bundle.mjs';

export default { ...productionConfig, envDir: false, plugins: [...(productionConfig.plugins || []), {
  name: 'isolated-profile-initial-bundle-budget',
  async writeBundle(options, bundle) {
    const chunks = new Map(Object.values(bundle).filter(value => value.type === 'chunk').map(value => [value.fileName, value]));
    const initial = new Set();
    const visit = name => { if (initial.has(name) || !chunks.has(name)) return; initial.add(name); chunks.get(name).imports.forEach(visit); };
    for (const chunk of chunks.values()) if (chunk.isEntry) visit(chunk.fileName);
    // Read emitted bytes: Vite can inject preload code after generateBundle hooks.
    const directory = path.resolve(options.dir || 'dist');
    const initialJavaScript = await measureProfileBundle(directory, [...initial]);
    console.log(JSON.stringify({ check: 'profile-ui-bundle', initialJavaScript }));
    await writeFile(path.join(directory, profileBuildReceiptName), JSON.stringify({
      fixtureMode: 'true', firebaseSync: 'false', apiUrl: 'http://127.0.0.1:4185', envDir: false, initialJavaScript
    }));
  }
}] };
