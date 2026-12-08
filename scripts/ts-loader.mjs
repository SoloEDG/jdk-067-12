// 仅供 Node 直跑 TS 脚本时补齐 bundler 风格的无扩展名相对导入，并识别 .tsx。
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
    const base = new URL(specifier, context.parentURL);
    const path = fileURLToPath(base);
    for (const candidate of [path + '.ts', path + '.tsx', path + '/index.ts', path + '/index.tsx']) {
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.tsx')) {
    // 纯逻辑测试路径不会真正渲染组件；按 ESM 模块交给 Node 的类型剥离处理。
    return nextLoad(url, { ...context, format: 'module' });
  }
  return nextLoad(url, context);
}
