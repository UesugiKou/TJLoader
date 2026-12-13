/**
 * 编译 Electron 主进程 TS。
 *
 * package.json 是 "type": "module"，而 Electron 主进程编译产物是 CommonJS；
 * 若不处理，Node/Electron 会把 electron-dist/main.js 当成 ESM 加载并报
 * "ReferenceError: exports is not defined in ES module scope"。
 * 因此编译后在 electron-dist/ 里写一个 {"type":"commonjs"}，
 * 让该目录下的 .js 按 CommonJS 解析（与打包后行为一致）。
 */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

execSync('npx tsc -p electron/tsconfig.json', { stdio: 'inherit' });
writeFileSync('electron-dist/package.json', JSON.stringify({ type: 'commonjs' }) + '\n');
console.log('[electron:compile] electron-dist/package.json written (type: commonjs)');
