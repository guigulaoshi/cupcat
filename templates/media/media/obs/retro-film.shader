// 90年代怀旧滤镜（打光是 90 年代的感觉，配中国 90 年代的背景）：只在“90年代”那套里开（服务按特效开关）。
// 像那时候的彩色胶卷照片：白炽灯的暖黄光，颜色褪一点、黑的地方发灰（不是死黑），高光偏奶黄，四角稍暗，带一点会动的胶片颗粒。抠掉的地方（透明）不动。

uniform float warmth<
    string label = "灯光多暖";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.55;
uniform float fade<
    string label = "褪色";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.45;
uniform float grain<
    string label = "颗粒";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.35;

float hash(float2 p)
{
    return frac(sin(dot(p, float2(12.9898, 78.233))) * 43758.5453);
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = image.Sample(textureSampler, v_in.uv);
    if (c.a <= 0.002) return c;
    float3 col = c.rgb;
    float l = dot(col, float3(0.299, 0.587, 0.114));
    col = lerp(float3(l, l, l), col, 1.0 - fade * 0.4);                       // 颜色褪一点
    col *= lerp(float3(1.0, 1.0, 1.0), float3(1.12, 0.98, 0.76), warmth);     // 白炽灯的暖黄
    col = lerp(col, col * 0.86 + float3(0.09, 0.07, 0.05), fade);             // 黑的发灰、偏暖
    col = lerp(col, col * float3(1.0, 0.97, 0.88) + float3(0.02, 0.015, 0.0), smoothstep(0.6, 1.0, l) * fade);   // 高光奶黄
    float2 d = v_in.uv - 0.5;
    col *= 1.0 - dot(d, d) * 0.55;                                            // 四角稍暗
    float n = hash(floor(v_in.uv / uv_pixel_interval / 1.5) + frac(elapsed_time * 23.0) * 91.0) - 0.5;
    col += n * grain * 0.09;                                                  // 胶片颗粒（每帧都变）
    return float4(saturate(col), c.a);
}
