// 黑客帝国特效的人物边缘：数码像素方块。挂在 OBS 摄像头那一项上、苹果抠像后面（obs-shaderfilter 插件）。
// 本意是遮掩抠像边缘的不完美，不是画一圈引人注意的东西；画得太显眼反而把不完美突出了。
// 厚度跟着边缘清不清楚走：
//   边缘清楚：贴着人外面一道窄窄的淡绿边，外面再稀稀地跟一圈小方块（约一格宽）；
//   边缘不清楚（周围透明度不上不下的点多，过渡的那一片宽）：贴着人外面碎成一格一格的绿色小方块，过渡越宽，这一圈越厚、越密，亮暗不一地闪。
// 只画在人外面，人身上不动。格子按画面上看到的来算：摄像头在 OBS 里转过、镜像过，用 rotation_deg、mirrored 告诉这里。

uniform float line_px<
    string label = "清楚的地方那道细边多宽（像素）";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 6.0;
    float step = 0.5;
> = 1.5;
uniform float line_strength<
    string label = "细边多亮";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.01;
> = 0.4;
uniform float band_px<
    string label = "不清楚的地方那圈方块最厚（像素）";
    string widget_type = "slider";
    float minimum = 2.0;
    float maximum = 60.0;
    float step = 1.0;
> = 14.0;
uniform float density<
    string label = "方块多密";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 2.0;
    float step = 0.01;
> = 1.0;
uniform float cell_px<
    string label = "方块多大（像素）";
    string widget_type = "slider";
    float minimum = 3.0;
    float maximum = 30.0;
    float step = 1.0;
> = 5.0;
uniform float strength<
    string label = "方块多明显";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 2.0;
    float step = 0.01;
> = 1.0;
uniform float flicker<
    string label = "闪的快慢（每秒换几次）";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 30.0;
    float step = 0.5;
> = 8.0;
uniform float4 tint<
    string label = "颜色";
> = {0.30, 1.0, 0.56, 1.0};
uniform int rotation_deg<
    string label = "摄像头在 OBS 里转了几度";
> = 0;
uniform bool mirrored<
    string label = "摄像头是镜像的";
> = false;

// 随机数：不用 sin（sin 的参数一大——OBS 开得越久越大——显卡上就算不准，随机数越来越不随机，边缘的方块全变成同一个样子）
float hash(float2 p) { float3 p3 = frac(float3(p.x, p.y, p.x) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return frac((p3.x + p3.y) * p3.z); }
float alphaAt(float2 px) { return image.Sample(textureSampler, px / uv_size).a; }
bool inside(float2 q) { return q.x >= 0.0 && q.y >= 0.0 && q.x <= uv_size.x && q.y <= uv_size.y; }
float edgeAt(float2 px, float r) {
    float lo = alphaAt(px), hi = lo;
    for (int i = 0; i < 12; i++) {
        float a = float(i) * 0.5235988;
        float2 q = px + float2(cos(a), sin(a)) * r;
        if (!inside(q)) continue;
        float s = alphaAt(q);
        lo = min(lo, s); hi = max(hi, s);
    }
    return smoothstep(0.35, 0.9, hi - lo);
}
// 这里的边缘有多不清楚：半径 r 以内（两圈）透明度不上不下的点占多少
float fuzzAt(float2 px, float r) {
    float n = 0.0, all = 0.0;
    for (int i = 0; i < 12; i++) {
        float a = float(i) * 0.5235988;
        float2 d = float2(cos(a), sin(a));
        float2 q1 = px + d * r * 0.5, q2 = px + d * r;
        if (inside(q1)) { float s = alphaAt(q1); n += step(0.08, s) * step(s, 0.92); all += 1.0; }
        if (inside(q2)) { float s = alphaAt(q2); n += step(0.08, s) * step(s, 0.92); all += 1.0; }
    }
    return all > 0.0 ? n / all : 0.0;
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 pix = image.Sample(textureSampler, v_in.uv);
    float th = radians(float(rotation_deg)), m = mirrored ? -1.0 : 1.0;
    float2 right = float2(cos(th) * m, -sin(th)), down = float2(sin(th) * m, cos(th));
    float2 p = v_in.uv * uv_size, s = float2(dot(p, right), dot(p, down));

    // 一、细边：贴在人外面窄窄一道淡绿（清楚的边缘只有这个）
    float4 base = pix;
    float margin = max(band_px, line_px) + 2.0;   // 摄像头画面四边那一圈不画：人被画面边截断的地方，抠像的透明度在那里乱跳
    if (p.x < margin || p.y < margin || p.x > uv_size.x - margin || p.y > uv_size.y - margin) return pix;
    if (line_px > 0.0 && pix.a < 0.5) { float l = edgeAt(p, line_px); if (l > 0.0) base = lerp(pix, float4(tint.rgb * 0.8, 1.0), l * line_strength); }

    // 二、不清楚的地方：一圈绿色小方块，过渡越宽越厚
    float2 cell = floor(s / cell_px), c = (cell + 0.5) * cell_px;
    float2 q = right * c.x + down * c.y;
    if (alphaAt(q) > 0.5) return base;   // 只画在人外面
    float fz = fuzzAt(q, band_px);
    float blur = smoothstep(0.08, 0.45, fz);
    // 边缘清楚的地方也留窄窄一圈稀稀的方块（约一格宽，好让方块看得到），不清楚的地方越往外越厚、越密
    float e = edgeAt(q, max(line_px + 1.0, max(cell_px * 1.2, band_px * fz * 1.6)));
    float tick = fmod(floor(elapsed_time * flicker + hash(cell) * 7.0), 4096.0);
    if (hash(cell + tick * 0.731) > e * density * (0.35 + 0.65 * blur)) return base;
    float2 f = frac(s / cell_px);
    if (f.x < 0.14 || f.y < 0.14) return base;   // 方块之间留一道缝，看得出是一格一格的
    float shade = 0.35 + 0.5 * hash(cell * 2.3 + tick);
    float3 col = tint.rgb * shade + (shade > 0.82 ? 0.15 : 0.0);
    // 多明显过了 100%：方块全不透明以后再更亮，让最大值能比默认更显眼
    col *= 1.0 + max(strength - 1.0, 0.0) * 0.8;
    return lerp(base, float4(saturate(col), 1.0), saturate(strength));
}
