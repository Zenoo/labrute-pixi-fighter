import { readFileSync } from 'node:fs';
import typescript from 'rollup-plugin-typescript2';
import json from '@rollup/plugin-json';
import { minify } from 'terser';
import svgCompiler from './scripts/compile-svg.cjs';

const symbolExports = [...readFileSync('src/symbols/index.ts', 'utf8')
  .matchAll(/export \{ (\w+) \}/g)].map((match) => match[1]);

const compile = (declaration) => typescript({
  include: /\.ts$/,
  exclude: [/\.d\.ts$/, /[\\/](test|examples|node_modules)[\\/]/],
  tsconfigDefaults: {
    compilerOptions: {
      target: 'ES2020', lib: ['ES2020', 'DOM'], skipLibCheck: true,
      moduleResolution: 'node', resolveJsonModule: true,
      allowSyntheticDefaultImports: true, declaration,
    },
  },
});

export default [
  // Bundle the object graph once, preserving references between symbols.
  {
    input: 'src/symbolData.ts',
    output: { file: 'dist/symbol-data.cjs', format: 'cjs' },
    plugins: [json(), compile(false), {
      name: 'compile-svg-templates',
      transform(code, id) {
        if (!/[\\/]src[\\/]symbols[\\/][^\\/]+\.ts$/.test(id)) return null;
        return { code: svgCompiler.compileSymbolSvgs(code), map: null };
      },
    }, {
      name: 'compact-published-symbols',
      async renderChunk(code) {
        // Source files stay readable. Published data needs neither whitespace
        // nor long local identifiers; public export/property names stay intact.
        const result = await minify(code, {
          compress: false,
          mangle: { toplevel: true },
          format: { comments: false },
        });
        return { code: result.code, map: null };
      },
    }],
  },
  {
    input: 'src/Symbols.ts',
    external: ['pixi.js'],
    output: [
      // The dataset exports immutable definitions. Direct references avoid
      // generating a live-binding getter for every CommonJS symbol export.
      { file: 'dist/Symbols.js', format: 'cjs', externalLiveBindings: false },
      { file: 'dist/Symbols.mjs', format: 'es' },
    ],
    plugins: [
      {
        name: 'shared-symbol-data',
        resolveId(source) {
          if (source === './symbols/index' || source === './santaHat') {
            return { id: './symbol-data.cjs', external: true };
          }
        },
        transform(code, id) {
          if (id.replaceAll('\\', '/').endsWith('/src/Symbols.ts')) {
            // Explicit names support native Node ESM's CJS export detection.
            return code.replace("export * from './symbols/index'",
              `export { ${symbolExports.join(', ')} } from './symbols/index'`);
          }
        },
      },
      compile(true),
    ],
  },
];
