// 守卫：Windows 跳过名单只放明确不支持的模块，每条必须有理由且文件真实存在；对外声明支持 Windows 的剪辑和数据页测试不得被跳过
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { WIN_SKIP_FILES } from './_run.mjs';

const MUST_RUN_ON_WINDOWS = /^(?:agents|titles|cue-|edit-|engine-|cut-|accounts|youtube-api|instagram-api|ui-engine|ui-accounts|ui-materials|ui-settings|ui-edit-subapps|ui-film|ui-graphic|net-path|store-safety|windows-coverage)/;

test('Windows 跳过名单每项都有真实文件和理由，且不包含对外支持的剪辑与数据页测试', () => {
  const dir = import.meta.dirname;
  for (const [file, reason] of Object.entries(WIN_SKIP_FILES)) {
    assert.ok(existsSync(path.join(dir, file)), `跳过名单里登记了不存在的测试文件：${file}`);
    assert.ok(typeof reason === 'string' && reason.trim().length >= 4, `${file} 必须写明跳过原因`);
    assert.ok(!MUST_RUN_ON_WINDOWS.test(file), `${file} 属于 Windows 对外支持的功能，不能放进跳过名单`);
  }
});
