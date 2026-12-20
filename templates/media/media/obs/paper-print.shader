// 旧报纸网点：人像是发黄旧报纸里的一张网点照片。
// 只在“旧报纸”那套里开（服务按特效开关）。人像印在发黄旧报纸上的照片：暗处实墨（偏棕的旧油墨），亮处是发黄的纸色，中间一层斜 45° 网点（越暗点越大），轮廓描墨线。
// 抠掉的地方（透明）不动。

uniform float contrast<
    string label = "对比";
    string widget_type = "slider";
    float minimum = 0.6;
    float maximum = 2.4;
    float step = 0.05;
> = 1.4;
uniform float black<
    string label = "多暗算黑";
    string widget_type = "slider";
    float minimum = 0.05;
    float maximum = 0.5;
    float step = 0.01;
> = 0.28;
uniform float white<
    string label = "多亮算白";
    string widget_type = "slider";
    float minimum = 0.5;
    float maximum = 0.95;
    float step = 0.01;
> = 0.7;
uniform float cell<
    string label = "网点多大";
    string widget_type = "slider";
    float minimum = 3.0;
    float maximum = 24.0;
    float step = 0.5;
> = 13.0;   // 网点按摄像头原画面的像素算，画面缩进照片框时大约缩一半：太细会和屏幕像素打架，脸上出干涉条纹，所以默认粗一些
uniform float ink<
    string label = "墨线多重";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.75;

float lum(float2 uv)
{
    float4 c = image.Sample(textureSampler, uv);
    return dot(c.rgb, float3(0.299, 0.587, 0.114)) * c.a;
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = image.Sample(textureSampler, v_in.uv);
    if (c.a <= 0.002) return c;
    float g = saturate((dot(c.rgb, float3(0.299, 0.587, 0.114)) - 0.5) * contrast + 0.5);
    // 网点：按像素算、转 45°；越暗点越大（点是墨）
    float2 p = v_in.uv / uv_pixel_interval;
    float2 q = float2(p.x + p.y, p.y - p.x) * 0.70710678 / cell;
    float d = length(frac(q) - 0.5) * 2.0;
    float r = sqrt(saturate(1.0 - g)) * 1.05;
    float halftone = smoothstep(r - 0.12, r + 0.12, d);   // 1 纸，0 墨
    // 三层：黑、网点灰、白，交界处柔一点
    float toBlack = smoothstep(black - 0.03, black + 0.03, g);
    float toWhite = smoothstep(white - 0.03, white + 0.03, g);
    float tone = lerp(lerp(0.04, halftone * 0.92 + 0.04, toBlack), 0.96, toWhite);
    // 墨线：亮度变化大的地方描黑
    float2 o = uv_pixel_interval * 2.0;
    float e = abs(lum(v_in.uv + float2(o.x, 0)) - lum(v_in.uv - float2(o.x, 0))) + abs(lum(v_in.uv + float2(0, o.y)) - lum(v_in.uv - float2(0, o.y)));
    tone *= 1.0 - smoothstep(0.12, 0.32, e) * ink;
    float3 paper = float3(0.91, 0.84, 0.66), inkc = float3(0.17, 0.13, 0.09);   // 发黄的纸、偏棕的旧油墨
    return float4(lerp(inkc, paper, tone), c.a);
}
