/**
 * 服务器程序在黑窗口（终端）里说话用哪种语言：中文、英文、西班牙文。
 *
 * 为什么要挑：2026-11-27 有人在 Windows 上打开服务器，黑窗口里的中文全是乱码（一格一个小方块），第一次启动问密码的那几句根本看不懂。
 * Windows 的黑窗口能不能显示某种文字，取决于它当前的代码页和字体，程序改不了字体：
 *  - 代码页是 936 / 950（中文系统的默认）时中文一定能显示；
 *  - 代码页是 65001（UTF-8）时，点阵字体下中文、带重音的字母都可能显示不出来——而且在 65001 下启动过 PowerShell 以后，
 *    窗口的字体会被换成点阵字体（我们启动时正好会调一次 PowerShell 去关「快速编辑」）。所以启动脚本不再切到 65001，这里遇到 65001 一律用英文；
 *  - 其它代码页（437、850、1252……）显示不了中文，用英文。
 * 黑窗口里的西班牙文特意写成不带重音符号的（只用 ASCII），所以不挑代码页。
 * 英文只用 ASCII，什么环境下都能显示，所以拿不准的时候用英文。
 * Linux / macOS 的终端基本都是 UTF-8，按系统语言来；语言变量写明了不是 UTF-8 的（比如 zh_CN.GBK、C、POSIX）用英文。
 * 想指定：环境变量 HOUDAO_LANG=zh / en / es。
 */
import { execSync } from 'node:child_process';

export type Lang = 'zh' | 'en' | 'es';
const pick = (text: unknown): Lang | null => { const value = String(text ?? '').trim().toLowerCase(); return /^zh/.test(value) ? 'zh' : /^es/.test(value) ? 'es' : /^en/.test(value) ? 'en' : null; };

/** 这台电脑的系统语言（不管黑窗口显示不显示得了） */
export function systemLang(env: NodeJS.ProcessEnv = process.env, locale: string = Intl.DateTimeFormat().resolvedOptions().locale): Lang {
  return pick(env.HOUDAO_LANG) ?? pick(env.LC_ALL || env.LC_MESSAGES || env.LANG) ?? pick(locale) ?? 'en';
}
/** Windows 黑窗口当前的代码页；问不到返回 0 */
export function consoleCodePage(): number {
  try { return Number(/(\d{3,5})/.exec(execSync('chcp', { stdio: ['inherit', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }).toString('latin1'))?.[1] ?? 0); } catch { return 0; }
}
/** 按系统语言、平台、代码页决定黑窗口里用哪种语言（纯函数，测试用） */
export function chooseConsoleLang(o: { forced?: string; system: Lang; platform: string; tty: boolean; codePage: number; charset: string }): Lang {
  const forced = pick(o.forced); if (forced) return forced;
  if (o.system === 'en') return 'en';
  if (o.platform === 'win32') {
    if (!o.tty) return o.system;                                   // 输出被接到文件里：写的是 UTF-8，不经过黑窗口
    if (o.system === 'zh') return [936, 950].includes(o.codePage) ? 'zh' : 'en';
    return 'es';                                                   // 黑窗口里的西班牙文特意不带重音符号，只用 ASCII，什么代码页都能显示
  }
  // 语言变量里写明了字符集、又不是 UTF-8 的，显示不了
  return o.charset && !/utf-?8/i.test(o.charset) ? 'en' : o.system;
}
export function consoleLang(): Lang {
  const env = process.env, variable = env.LC_ALL || env.LC_MESSAGES || env.LANG || '', tty = !!process.stdout.isTTY;
  return chooseConsoleLang({
    forced: env.HOUDAO_LANG, system: systemLang(), platform: process.platform, tty,
    codePage: process.platform === 'win32' && tty && !pick(env.HOUDAO_LANG) ? consoleCodePage() : 0,
    charset: /^(c|posix)$/i.test(variable) ? 'ascii' : /\.([\w-]+)/.exec(variable)?.[1] ?? '',
  });
}
/** 三种语言里挑一句 */
export const sayIn = (lang: Lang) => (zh: string, en: string, es: string): string => lang === 'zh' ? zh : lang === 'es' ? es : en;
