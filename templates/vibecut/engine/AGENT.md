# 剪辑：Agent 怎么剪

这一篇只讲怎么操作剪辑的工程；片子要剪成什么样看剪辑技能（vibecut）。

## 规矩

- 视频项目的工程在 `videos/<项目>/project/剪辑.otio`（别的版本是 `剪辑.<版本>.otio`，版本名在同目录 `剪辑版本.json`），就是自媒体剪辑页右栏打开的那个。
- 工程是一个 `.otio` 文件，它是唯一的原本。用户在界面上改的、你用命令改的，都在这一个文件里。**不要自己读写这个 JSON**，一律走下面的命令：命令每次先读文件里最新的工程，在它上面改，再写回去，所以用户刚在界面上做的改动都在，不会被盖掉。
- 每次动手前先 `show` 看现在的工程，不凭之前看到的编号和位置改：用户可能刚改过。
- 会改工程的命令在跑的时候界面是锁着的（用户能看能放、不能改），命令结束后几秒自己解开；你在剪辑页中栏干活、一直在出字的整段时间也锁着。不用自己加锁解锁；一批改动尽量放进一条 `do` 里。
- 时间一律是**帧**（整数），帧率看 `show` 第一行。片段编号 `c…`、轨道编号 `t…`、素材编号 `m…`，以 `show` 打出来的为准。
- 一步做不成（比如素材不够长、轨道锁着）命令会说原因、工程不变；一条 `do` 里有一步做不成，整条都不生效。
- 素材只存原片：剪、去停顿都是时间轴上的操作，降噪、抠像这些由插件做（结果是可删可重做的缓存，记着从哪个原片做的）。不导出 trim、tight、母版这类中间文件再加进来，不为同一个素材另存一份。

## 命令

都从 `templates/vibecut/` 里跑：`node engine/tools/cli.mjs <命令> <工程.otio> …`

| 命令 | 做什么 |
|---|---|
| `new <工程> [--name 名字] [--width 1080] [--height 1440] [--fps 30]` | 新建空工程（不给宽高的，第一段画面进时间轴时画幅跟它走；剪辑页自己建的工程也一样） |
| `show <工程> [--json]` | 看工程：素材表、轨道从上到下、每段的编号和起止帧；`--json` 是完整内容 |
| `media <工程> <文件>…` | 把视频、图片、音频文件加进素材表（只登记，不放进时间轴），回素材编号；表里已经有同样内容的（同一个文件或一模一样的另一份）回已有的编号，不加第二个。图片收 PNG、JPEG、WebP、GIF、BMP（HEIC、TIFF 先转成 JPEG）；带封面的歌算音频 |
| `do <工程> '<操作>' ['<操作>'…]` | 照顺序做几步操作，一起存；回每一步的结果（比如新片段的编号）。`do <工程> -` 从标准输入读一个 JSON 数组 |
| `srt-in <工程> <字幕.srt>` | SRT 放进一条新字幕轨 |
| `srt-out <工程> <字幕.srt>` | 字幕轨写成 SRT（没有字幕轨就写文字轨） |
| `plugins [--json]` | 列出插件：处理插件（编号、简写、处理什么、结果放哪、参数），还有放错了用不了的 |
| `run <工程> <插件> [片段…] [--参数 值…]` | 用一个处理插件（见下面「插件」）：片段的声音或画面换成它做出来的新素材，或者标节拍、出字幕 |
| `denoise <工程> <片段>…` | 降噪（DeepFilterNet3，插件 `denoise-df3`）：室内口播平常用这个。音频片段换成降好的素材；视频片段不拆开，声音换成降好的那份（`props.sound`） |
| `repair <工程> <片段>…` | 去风声和换气（ClearerVoice，插件 `repair-clearvoice`）：户外风声大、换气声明显时代替 `denoise`，换法一样 |
| `separate <工程> <片段>… [--keep vocals\|music]` | 人声分离（Demucs，插件 `separate-demucs`）：声音换成人声（`vocals`，默认）或伴奏（`music`），换法跟 `denoise` 一样 |
| `beats <工程> <片段>… [--every 1]` | 踩点（插件 `beats`）：片段上标出节拍，回速度（BPM）和片段里有几拍；`--every 2` 隔一拍一个（挑响的那一组）。再做一次是换掉上次的 |
| `captions <工程> [--lang zh] [--max-len 14]` | 识别字幕（whisper.cpp，插件 `captions-whisper`）：把成片的声音识别成字幕（标点处断句，一条最多 `max-len` 个字），放进一条新字幕轨 |
| `matte <工程> <片段>… [--size 1024]` | 抠像（BiRefNet-portrait，插件 `matte-birefnet`）：片段的画面换成人像背景透明的那份（只做片段用到的那一截，带原声），片段上显示「抠像」角标；1080×1920 约两三秒一帧 |
| `pauses <工程> <片段>… [--min 0.5] [--pad 0.15] [--db -38]` | 去停顿：听片段现在放的声音（降过噪的听降好的），比 `min` 秒长、比 `db` 安静的地方去掉，两头各留 `pad` 秒，后面的往前合上（操作 `drop`）；回每段去掉几处、多少帧。先降噪再去停顿 |
| `tidy <工程>` | 收拾：插件做出来、没有片段在用的版本从素材表去掉；工程旁路文件夹里没人用的文件移到废纸篓（要用时再做一次）。只记数据的清单和十分钟内改过的文件不动 |
| `export <工程> <成片.mp4>` | 导出成片（H.264 + AAC，画幅帧率照工程） |
| `import-fablecut <新工程> <剪辑后台的工程名或编号>` | 把剪辑后台（FableCut）那个工程的最新版单向转成新工程；原工程不动，工程文件已经有了不覆盖。剪辑页第一次打开项目时会自己转，一般用不着 |

## 操作（`do` 里的 JSON）

每个操作是 `{"type": "名字", …}`。

| 操作 | 参数 | 做什么 |
|---|---|---|
| `add` | `item`、`track` 或 `newTrack: {type}`、`at` | 加一段。`item` 是 `{kind, media, duration, in, name, props}`：`kind` 是 `video`、`image`、`audio`、`text`；`duration` 是时间轴上的帧数；`in` 是从素材第几帧用起。视频、图片不给 `track` 就进主轨（磁吸开着时插在 `at` 所在的那一段前后，后面的往后让）；音频必须给 `track` 或 `newTrack`。`newTrack` 的 `type` 是 `video`（主轨上面的视频轨，可以有好几条）、`audio`、`text` |
| `delete` | `ids` | 删掉这几段；主轨磁吸开着时后面的补上来 |
| `move` | `ids`、`track` 或 `newTrack`、`at`、`side` | 挪：`ids` 第一段到 `track` 的 `at`，别的挪一样多 |
| `split` | `ids`、`at` | 在第 `at` 帧切开这几段；`ids` 给 `[]` 就是切那一帧上的主轨片段 |
| `splitAll` | `at` | 所有没锁的轨道在第 `at` 帧切开 |
| `cut` | `side`（`left` 或 `right`）、`ids`、`at` | 删掉这几段在 `at` 左边或右边的那一截；不给 `ids` 就是那一帧上的主轨片段 |
| `trim` | `id`、`edge`（`start` 或 `end`）、`delta` | 裁头或裁尾 `delta` 帧，正的往里裁、负的往外拉 |
| `roll` | `id`（右边那段）、`delta` | 挪两段紧挨着的片段中间那条线：前一段长 `delta` 帧、这一段短 `delta` 帧，总长和后面的都不动；负的往左挪 |
| `slip` | `id`、`in` | 重选时段：位置长度不变，改从素材第 `in` 帧用起 |
| `replace` | `id`、`media`、`in` | 换成另一个素材，位置长度不变 |
| `freeze` | `id`、`at` | 在 `at` 处插一段 3 秒的定格 |
| `speed` | `id`、`value` | 变速（倍数） |
| `props` | `ids`、`props` | 改属性，见下面；给 `null` 的键去掉 |
| `text` | `id`、`value` | 改字幕的字 |
| `splitText` | `id`、`at` | 字幕在第 `at` 个字前面拆成两条，时间按字数分 |
| `captions` | `items: [{start, end, text}]` | 一批字幕放进一条新字幕轨 |
| `toggleEnabled` | `ids` | 停用、启用 |
| `trackFlag` | `id`（轨道）、`key`（`locked`、`hidden`、`muted`） | 轨道锁定、隐藏、静音，再做一次取消 |
| `marker` | `id`（可不给）、`at` | 加标记，同一处再做一次取消 |
| `beats` | `id`、`frames`（素材第几帧的数组，给 `[]` 去掉） | 片段的节拍换成这些（一般用 `beats` 命令） |
| `pluginData` | `id`（插件编号）、`data`（给 `null` 去掉） | 插件自己的数据（一般由插件交回的操作写） |
| `group` / `ungroup` | `ids` / `id` | 组合、解组 |
| `detachAudio` / `restoreAudio` | `id` | 分离音频、还原 |
| `setting` | `key`（`magnet`、`snap`、`link`、`preview`）、`value` | 四个开关 |
| `linkTypes` | `value` | 哪几类副轨片段跟着主轨联动 |
| `paste` | `items`、`at` | 贴一批片段 |
| `addMedia` | `media` | 手工登记一个素材（一般用 `media` 命令） |
| `version` | `id`、`media` | 片段换用同一个原片的另一个版本（素材表里 `from` 连着的），内容时间对得上、位置长度不变；视频片段选只有声音的版本是换声音（要跟画面版本从原片同一帧做起，对不上的不让换；回原声用 `props` 把 `sound` 给 `null`）；换画面时换上的声音对不上就去掉 |
| `removeMedia` | `ids` | 从素材表去掉（文件不动）；还有片段在用的不去 |
| `drop` | `id`、`ranges`（`[[起, 止], …]`，片段里第几帧） | 去掉片段里的几截，后面的往前合上（主轨磁吸开着时整条合；别的轨道只合这一段的几截）；一般用 `pauses` 命令 |

## 轨道

- 从上到下：文字轨、视频轨（好几条，上面的盖住下面的）、主轨、音频轨。主轨只有一条，`show` 里标着主轨。
- 文字轨分两种：**字幕轨**（`role: "captions"`，成片的字幕，钉在画面下方，`captions`、`srt-in` 建的就是）和**文字轨**（画面上摆的字，用 `props.transform` 定位置，用户也能在播放器里拖）。`add` 用 `newTrack: {type: "text"}` 建的是文字轨；字幕一律走 `captions`。
- 主轨放视频、图片，也能放音频：做只有声音的片子（歌、播客配画面）时，把音频 `add` 到主轨的轨道编号上，画面都放在上面的视频轨里。主轨上没有画面的地方成片是黑的。
- 视频、图片跟不跟主轨，看它的起点落在主轨的哪一段上：落在音频上就跟着那段音频走（挪它、删它、它前面的变长变短，上面的画面一起动）；落在视频上或空处就不跟（`linkTypes` 里勾了 `video` 的照勾的来）。文字跟不跟看 `linkTypes`。

## 属性（`props`）

界面上没有这些的开关，都由你写，预览和导出照着画：

- `transform`：`{x, y, scale, rotation}`，挪多少像素、缩放几倍、转多少度。视频和图片从画面正中挪；**文字片段从文字的默认位置挪**（见下面 `style`），`y: 0` 是字底边在画面 85% 处，不是居中。
- `opacity`：0 到 1。
- `volume`：音量倍数，0 到 10，1 是原样。
- `sound`：视频片段放的声音换成另一个素材（降噪、分离出来的，一般由命令填）。
- `beats`：节拍，素材第几帧（一般由 `beats` 命令填）。记在素材上的位置，裁剪、重选时段、变速、切开以后都还在拍上；时间轴上只画落在片段里的，吸附和 ⇧M 跳标记也认它们。
- `fadeIn`、`fadeOut`：淡入、淡出多少帧。两样加起来比片段长时按比例缩短。切开时淡入留在前半、淡出留在后半；分离音频时音量和淡入淡出跟着声音走。
- 文字片段的 `style`：`{size, color, stroke, strokeWidth, weight, font}`，`size` 是字高占画面高的几分之几（默认 0.045），`strokeWidth` 是描边占字高的几分之几（默认 0.12，粗描边 0.2 左右；写成大于 1 的数当像素）；位置用 `transform`：默认横向居中、字的底边在画面高度 85% 处，`x`、`y` 是从这里挪多少像素。想让一行字正好在画面正中，`y = 字高 / 2 - 画面高 × 0.35`（字高 = `size` × 画面高）。

## 插件

- 剪辑以外的活都是处理插件做的：降噪、去风声、分离、踩点、识别字幕、抠像，以后再加的。`plugins` 看有哪些。没有转场，剪切点一律硬切。
- 处理插件做出来的是新素材，存在工程文件旁边的「<工程名>.made/」文件夹里，工程只引用，原素材不动、不删。同一份素材同样的做法再做一次直接用做好的，不重算。素材表里的 `made` 记着是哪个插件做的、`from` 是从哪个素材做的、`offset` 是从那个素材第几帧做起（只做了一截的）、`label` 是叫法、`badge` 是片段上的角标。
- 做出来的都算原片的版本：界面素材栏只露原片，用户在「属性」里换用哪个版本（操作 `version`）。没人用的版本 `tidy` 收掉。
- 做的时候先处理文件（界面不锁，长素材要等一会儿），做好了才改工程。处理的时候用户在界面上把那段换了素材，命令不改工程、报出来，再做一次就行。
- 口播降噪用 `denoise`（户外风声大用 `repair`），不用 `separate` 代替；降过噪、分离出来的声音不再降噪，分离出来的不再分离，抠过的不再抠（命令会拒绝）。
- 一段视频的声音已经分离出去了，就对分离出来的那段音频做。
- 抠像要在处理声音之前做：声音换过的片段先抠像会报错（换画面会把换上的声音清掉）。
- 插件放进 `engine/plugins/` 或环境变量 `VIBECUT_PLUGINS` 指的目录就能用，不用重启。规矩见 `engine/core/plugins.mjs` 开头；要用的模型记在 `engine/models.json`（地址、大小、sha256、许可，只收能商用的），不在本机就先下、核对了再用。

## 例子

```bash
node engine/tools/cli.mjs show 工程.otio
node engine/tools/cli.mjs media 工程.otio /路径/口播.mp4
node engine/tools/cli.mjs do 工程.otio '{"type":"add","item":{"kind":"video","media":"m2","duration":900},"at":0}' '{"type":"cut","side":"left","at":45}'
node engine/tools/cli.mjs captions 工程.otio
node engine/tools/cli.mjs do 工程.otio '{"type":"text","id":"c9","value":"大家好"}'
node engine/tools/cli.mjs denoise 工程.otio c4
node engine/tools/cli.mjs pauses 工程.otio c4
node engine/tools/cli.mjs beats 工程.otio c12
node engine/tools/cli.mjs matte 工程.otio c7
node engine/tools/cli.mjs do 工程.otio '{"type":"props","ids":["c12"],"props":{"volume":0.3,"fadeIn":30,"fadeOut":60}}'
```
