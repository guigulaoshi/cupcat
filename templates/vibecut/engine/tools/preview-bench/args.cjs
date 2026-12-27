// 从 Electron 的命令行里取视频和结果文件：只认脚本（或它所在目录）后面的参数，脚本按相对路径启动也不会被当成视频
const path = require('node:path');

module.exports = (argv, script = path.join(__dirname, 'main.cjs'), cwd = process.cwd()) => {
  const i = argv.findIndex((a, n) => n > 0 && [script, path.dirname(script)].includes(path.resolve(cwd, a)));
  const [video, out] = i < 0 ? [] : argv.slice(i + 1).filter(a => !a.startsWith('-'));
  if (!video) throw new Error('用法：Electron main.cjs <视频文件> [结果.json]');
  if (out && path.resolve(cwd, out) === path.resolve(cwd, video)) throw new Error('结果文件不能就是输入视频');
  return { video: path.resolve(cwd, video), out };
};
