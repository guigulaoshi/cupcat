// 推送档用：node --import ./test/_need-browser.mjs --test …，没有无头浏览器就算没过，不跳过（见 _browser.mjs 的 missing）
process.env.CATBOX_NEED_BROWSER = '1';
