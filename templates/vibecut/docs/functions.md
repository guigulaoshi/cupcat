# 功能和实现

功能是固定的（降噪、抠像、识别字幕……），用什么做能换。剪辑页工具条（手机在卡片那一排）最右边的「功能」列的就是这一份：只列靠外部的库、模型、服务做的；自己写的算法（踩点、去停顿这类）不列。

用户在功能页点「更改」或「换成它」，会变成他自己的一句话发到这段对话，编号和命令收在后面的说明里，照下面做。

## 看、换

都从 `templates/vibecut/` 里跑：

| 命令 | 做什么 |
|---|---|
| `node engine/tools/cli.mjs functions [--json]` | 列出功能：现在用哪种、装没装、还有哪几种 |
| `… functions show <功能>` | 一个功能的详情：每种怎么做的、用了什么、许可、怎么装 |
| `… functions use <功能> <实现>` | 换一种，对全部视频生效 |
| `… functions reset <功能>` | 用回默认的 |
| `… <功能> <工程> <片段>… --with <实现>` | 只这一次用另一种，不改选择 |

- 换之前先说清几种各有什么不同（效果、快慢、大小、能不能商用），拿不准就用 `--with` 各做一小段给用户听、看，他定了再 `use`。
- 改选择不动已经做过的；用户要把旧的也换掉，片段先换回原声、原画面，再用新的做。
- 选的那种没了、坏了、没装，命令会报出来，工程不变：照实告诉用户，由他定是修、是装还是换，不自己换成别的接着做。
- 装：照 `functions show` 里写的功能清单编号看 `setup`；要下大文件先告诉用户多大。
- 写着「写在程序里」的（找晃动的镜头、挡脸、动画、导出、花字配图）没有能直接换的位置，要改得改剪辑程序。

## 自己做一种

用户想用别的模型、别的服务或自己的做法时，做成一个插件放进他自己的目录，不改 `engine/plugins/` 里自带的，升级也不会丢：

1. 目录：`functions use` 记选择的地方旁边的 `plugins/<编号>/`。在 CatBox 里是自媒体那段对话的 `.catbox/edit/plugins/<编号>/`，单独用剪辑时是工作区的 `.local/vibecut/plugins/<编号>/`。编号不跟自带的重。
2. `plugin.json`：规矩在 [engine/core/plugins.mjs](../engine/core/plugins.mjs) 开头，照同一个功能自带的那份抄一份改。必须写 `functions: ["<功能>"]`；再写 `by`（用的是什么）、`about`（什么时候用）、`how`（一步一句）、`speed`、`needs`（要哪些命令、文件在），设置页照着显示。`input`、`apply`、`outputs`、`params` 要跟自带的对得上，对不上选的时候会说差哪样。
3. 入口脚本：从标准输入读 JSON，把结果文件写进 `work`，标准输出最后一行交回 JSON。Node 写的用 `const { read, done, run, path } = await import(process.env.VIBECUT_PLUGIN_LIB)`。
4. 要用的模型记在 `plugins/` 旁边的 `models.json`，写法跟 `engine/models.json` 一样（https 地址、sha256、大小、许可，只收能商用的）；环境和大文件放 `~/CatBox/tools/<名>/`，不放进插件目录。要钥匙的在线服务，钥匙不写进插件，声音、画面要传出去的先问用户。
5. 声音类的跟自带的用同样的参数名，自动处理声音才调得了轻重：降噪 `limit`（最多压多少 dB），去风声 `breath`（false 是不顺带压换气），去气口 `level`（`soft`、`strong`）。没有这个参数的，那一步没过复核就直接不做。要每个字起止时间的写 `words: true`，宿主听写好了给。
6. 念稿、听写这类由 Agent 自己跑的，写 `kind: "tool"` 和 `usage`（命令怎么跑），不写 `input`、`apply`。
7. 验：`functions show <功能>` 里没有报错 → `--with <编号>` 做一小段 → 给用户听、看 → `functions use`。改了做法就把 `version` 加一，不然会拿到以前做好的那份。

## 加一种自带的

1. `engine/plugins/<编号>/` 放 `plugin.json` 和入口脚本，`functions` 写上是哪个功能的；字要有英文（`en`）。
2. 模型登记进 `engine/models.json`，依赖和装法登记进 [功能清单](../features/README.md)，`plugin.json` 的 `feature` 写那条的编号。名字、许可里有中文的配 `en`、`licenseEn`。
3. 跑 `test/functions.test.mjs`。设置页、命令和说明不用改。

换默认的那种：改 `engine/functions.json` 里那个功能的 `default`，要有用户试听或试看认可。加一个新功能：在 `engine/functions.json` 加一条，编号就是命令名。

## 候选

剪映里常有、这里还没做的，做好了再列进功能表：变声、智能去水印和杂物、画质提升和补帧、美颜、自动调色、字幕翻译、数字人、配乐生成、文字转普通音色的朗读。
