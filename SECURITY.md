# Security

Please report security problems privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Don't open a public issue for them. Only the latest version gets fixes.

CupCat's studio service listens only on `127.0.0.1`. Platform sign-ins (Douyin, Bilibili, YouTube and others) stay in CatBox's shared sign-in storage on your computer; keys stay in `runtime/` and are never exported. Live chat and comments are outside text: an agent reading them can be misled, so keep "ask before each step" on if that worries you.

When you run CupCat inside CatBox, CatBox's own [security notes](https://github.com/guigulaoshi/catbox/blob/main/SECURITY.md) apply too: installing a template means trusting its code, and agents act without asking unless you switch that on.

---

# 安全

安全问题请私下报告：在本仓库的 **Security** 页点 **Report a vulnerability**，不要公开发 Issue。只有最新版会收到修复。

哈基杯（CupCat）的工作室服务只听 `127.0.0.1`。各平台的登录（抖音、B站、YouTube 等）放在你电脑上猫窝的共享登录空间，钥匙在 `runtime/`，不导出。弹幕和评论是外来文字，Agent 读了可能被带偏，介意就开着「每步先问」。

在猫窝里用哈基杯（CupCat）时，同样适用猫窝的[安全说明](https://github.com/guigulaoshi/catbox/blob/main/SECURITY.md)：装模板就是信任它的代码；Agent 默认直接动手，可以改成每步先问。
