// RVM 抠像（比苹果抠像干净，所以自己跑 RVM）：挂在 OBS 摄像头那一项上（obs-shaderfilter 插件），
// 排在苹果抠像那一层的位置（数字边缘、暖黄这些在它后面，照常拿到抠好的人）。自媒体抠像器（matte/matte.py）读同一个摄像头、在 Mac 的 GPU 上跑 RVM，
// 把这一帧的画面和这一帧的遮罩合成一张带透明度的图，经 Syphon 送进 OBS 的「抠像遮罩」那个画面（不放进直播画面），这一层直接换成它：
// 画面和遮罩是同一帧，晃头时不会露背景（只送遮罩、套在 OBS 自己的画面上的话，遮罩会晚两三帧）。
// 摄像头本身的画面在这一层被替换掉；旋转、取景、镜像都在这一层之后，所以方向照旧。

uniform texture2d mask<
    string label = "抠好的画面（OBS 里的 Syphon 画面）";
    string widget_type = "source";
>;
uniform float low<
    string label = "遮罩下限（低于它算背景）";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 0.5;
    float step = 0.01;
> = 0.04;
uniform float high<
    string label = "遮罩上限（高于它算人）";
    string widget_type = "slider";
    float minimum = 0.5;
    float maximum = 1.0;
    float step = 0.01;
> = 0.96;

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = mask.Sample(textureSampler, float2(v_in.uv.x, 1.0 - v_in.uv.y));   // 上下翻：Syphon 和 OBS 的上下方向约定相反（不翻，人头朝下）
    return float4(c.rgb, smoothstep(low, high, c.a));
}
