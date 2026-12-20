// 黑白：人整个只剩黑白灰，画法跟背景那张钢笔画一致，免得人和背景不搭。
// 只在“黑白”那套里开（服务按特效开关）。和背景那张黑白钢笔画一样：人变成黑白灰，暗的地方用斜着交叉的排线压暗（越暗线越密、越粗、再加一层反方向的），轮廓描墨线，亮处留白。
// 网点画法在“旧报纸”那一套（paper-print.shader）。抠掉的地方（透明）不动。

uniform float contrast<
    string label = "对比";
    string widget_type = "slider";
    float minimum = 0.6;
    float maximum = 2.4;
    float step = 0.05;
> = 1.35;
uniform float hatch<
    string label = "排线多重";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.6;
uniform float spacing<
    string label = "排线多密";
    string widget_type = "slider";
    float minimum = 3.0;
    float maximum = 14.0;
    float step = 0.5;
> = 5.5;
uniform float ink<
    string label = "墨线多重";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.7;

float lum(float2 uv)
{
    float4 c = image.Sample(textureSampler, uv);
    return dot(c.rgb, float3(0.299, 0.587, 0.114)) * c.a;
}
// 一组斜线：d 是转过的坐标，暗多少（0–1）决定线有多粗
float lines(float d, float dark)
{
    float f = abs(frac(d) - 0.5) * 2.0;   // 0 在线中间，1 在两条线正中
    return 1.0 - smoothstep(dark - 0.15, dark + 0.15, f);   // 1 是墨
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = image.Sample(textureSampler, v_in.uv);
    if (c.a <= 0.002) return c;
    float g = saturate((dot(c.rgb, float3(0.299, 0.587, 0.114)) - 0.5) * contrast + 0.5);
    float2 p = v_in.uv / uv_pixel_interval / spacing;
    float dark = 1.0 - g;
    // 先是一个方向的排线（中间调开始有），更暗再加反方向的一层（交叉排线）
    float a = lines(p.x + p.y, saturate((dark - 0.25) * 1.3)) * (dark > 0.3 ? 1.0 : 0.0);
    float b = lines(p.x - p.y, saturate((dark - 0.55) * 1.6)) * (dark > 0.58 ? 1.0 : 0.0);
    float tone = g * (1.0 - hatch * 0.55) + (1.0 - max(a, b)) * hatch * 0.55;   // 底下是灰度，排线叠在上面
    tone = lerp(tone, tone * (1.0 - max(a, b)), hatch * 0.5);
    float2 o = uv_pixel_interval * 2.0;
    float e = abs(lum(v_in.uv + float2(o.x, 0)) - lum(v_in.uv - float2(o.x, 0))) + abs(lum(v_in.uv + float2(0, o.y)) - lum(v_in.uv - float2(0, o.y)));
    tone *= 1.0 - smoothstep(0.12, 0.32, e) * ink;
    return float4(tone, tone, tone, c.a);
}
