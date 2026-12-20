// 黑客帝国调色：人物也要有黑客帝国电影那种质感，不能只换背景。
// 挂在 OBS 摄像头那一项上（obs-shaderfilter 插件），只在“黑客帝国”那套特效里开，切到“黑板”那套就关（回到暖黄补光）。
// 整体偏绿、颜色淡一点、暗部压深一点带一点绿、亮部不发黄，反差稍微大一点——电影里“矩阵里面”那种冷绿的质感。只动人（透明的地方原样）。

uniform float strength<
    string label = "多浓（0 原样，1 是原来最浓，再往上更浓）";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 2.0;
    float step = 0.01;
> = 1.0;
uniform float desaturate<
    string label = "颜色淡多少";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.01;
> = 0.35;
uniform float contrast<
    string label = "反差";
    string widget_type = "slider";
    float minimum = 0.8;
    float maximum = 1.6;
    float step = 0.01;
> = 1.12;
uniform float4 tone<
    string label = "偏色（乘上去的颜色）";
> = {0.82, 1.0, 0.80, 1.0};

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = image.Sample(textureSampler, v_in.uv);
    if (c.a <= 0.0) return c;
    float3 rgb = c.rgb;
    float l = dot(rgb, float3(0.299, 0.587, 0.114));
    float3 g = lerp(float3(l, l, l), rgb, 1.0 - desaturate);
    g *= tone.rgb;
    g = pow(max(g, float3(0.0, 0.0, 0.0)), float3(1.1, 0.97, 1.12));   // 暗部红、蓝压得多一点，剩下偏绿
    g = (g - 0.5) * contrast + 0.5;
    g += float3(0.0, 0.012, 0.004) * (1.0 - l);   // 最暗的地方带一丝绿
    return float4(saturate(lerp(rgb, saturate(g), strength)), c.a);   // 过了 100% 往同一个方向再推，好让最浓比 1 更浓
}
