// Small deterministic CommonJS wrapper built with the already pinned TS compiler.
// No subprocess/native bundler, eval, network imports or Node runtime polyfills.
import ts from 'typescript';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
const requirePackage = createRequire(import.meta.url);

export function bundleBrowser(entry, root) {
  const modules = new Map();
  const visit = (file) => {
    file = resolve(file);
    const id = relative(root, file).replaceAll('\\', '/');
    if (id.startsWith('../')) throw Error('Bundle source escapes repository: ' + file);
    if (modules.has(id)) return id;
    modules.set(id, '');
    const result = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    });
    const code = result.outputText.replace(/require\(["']([^"']+)["']\)/g, (_, specifier) => {
      let dependency;
      if (specifier === '@genome-wallpaper/core') dependency = resolve(root, 'packages/core/src/index.ts');
      else if (specifier === 'three') dependency = requirePackage.resolve('three');
      else if (specifier.startsWith('.')) dependency = resolve(dirname(file), specifier);
      else throw Error('Unresolved browser dependency ' + specifier + ' in ' + id);
      if (!existsSync(dependency)) throw Error('Missing browser dependency: ' + dependency);
      return 'require(' + JSON.stringify(visit(dependency)) + ')';
    });
    modules.set(id, code);
    return id;
  };
  const main = visit(entry);
  return '(function(){"use strict";const modules={' + [...modules].map(([id, code]) => JSON.stringify(id) + ':function(require,module,exports){\n' + code + '\n}').join(',\n') + '};const cache={};function require(id){if(cache[id])return cache[id].exports;const module=cache[id]={exports:{}};if(!modules[id])throw Error("Unknown bundled module "+id);modules[id](require,module,module.exports);return module.exports;}require(' + JSON.stringify(main) + ');})();\n';
}
