// 黑客帝国特效的人物边缘：绿色乱码数字。挂在 OBS 摄像头那一项上、苹果抠像后面（obs-shaderfilter 插件）。
// 本意是遮掩抠像边缘的不完美，不是画一圈引人注意的东西；画得太显眼反而把不完美突出了。
// 厚度跟着边缘清不清楚走（看自己的透明度高低、附近有多少半透明的点）：
//   边缘清楚：贴着人外面一道窄窄的淡绿边，外面再稀稀地跟一圈小字（约一个字宽，清楚的地方也要看得到字）；
//   边缘不清楚（周围透明度不上不下的点多，过渡的那一片宽）：贴着人外面一圈乱码小字，过渡越宽，这一圈越厚、越密，正好盖住毛糙的那一片。
// 字和背景数字雨是一套（服务给的字表：半角片假名、数字、符号、几个汉字；没有字表时退回 3×5 点阵数字），不停在变，亮度像背景的数字雨从上往下流。只画在人外面，人身上不动。
// 格子、往下流的方向按画面上看到的来算：摄像头在 OBS 里转过、镜像过，用 rotation_deg、mirrored 告诉这里（服务照摄像头的摆法填）。

uniform float line_px<
    string label = "清楚的地方那道细边多宽（像素）";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 6.0;
    float step = 0.5;
> = 3.0;
uniform float line_strength<
    string label = "细边多亮";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.01;
> = 0.4;
uniform float band_px<
    string label = "不清楚的地方那圈字最厚（像素）";
    string widget_type = "slider";
    float minimum = 2.0;
    float maximum = 60.0;
    float step = 1.0;
> = 35.0;
uniform float density<
    string label = "字多密";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.01;
> = 0.41;
uniform float char_px<
    string label = "字多大（像素）";
    string widget_type = "slider";
    float minimum = 6.0;
    float maximum = 40.0;
    float step = 1.0;
> = 16.0;
uniform float strength<
    string label = "字多明显";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 2.0;
    float step = 0.01;
> = 1.0;
uniform float change<
    string label = "字变的快慢（每秒换几次）";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 30.0;
    float step = 0.5;
> = 5.0;
uniform float fall<
    string label = "亮度往下流多快";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 3.0;
    float step = 0.05;
> = 0.5;
uniform float4 tint<
    string label = "颜色";
> = {0.30, 1.0, 0.56, 1.0};
uniform int rotation_deg<
    string label = "摄像头在 OBS 里转了几度";
> = 0;
// 字表（边缘的乱码要和背景数字雨是同一套字）：服务用 mac/Glyphs.swift 把背景数字雨的那批字（半角片假名、数字、符号，再加几个汉字）画成一张图，
// 路径和格子数填在这几个数里（has_glyphs 是 1 才用）；没有字表就退回下面 3×5 点阵的数字。
uniform texture2d glyphs<
    string label = "字表（服务填）";
>;
uniform float has_glyphs = 0.0;
uniform float glyph_cols = 16.0;
uniform float glyph_rows = 6.0;
uniform float glyph_base = 76.0;
uniform float glyph_han = 16.0;
uniform bool mirrored<
    string label = "摄像头是镜像的";
> = false;

// 随机数：不用 sin（sin 的参数一大——OBS 开得越久越大——显卡上就算不准，随机数越来越不随机，边缘的字全变成同一个“0”）
float hash(float2 p) { float3 p3 = frac(float3(p.x, p.y, p.x) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return frac((p3.x + p3.y) * p3.z); }
float alphaAt(float2 px) { return image.Sample(textureSampler, px / uv_size).a; }
bool inside(float2 q) { return q.x >= 0.0 && q.y >= 0.0 && q.x <= uv_size.x && q.y <= uv_size.y; }
// 离人和背景的分界有多近：半径 r 那一圈里透明度一边是人、一边是背景（差得多）就算在分界上。摄像头画面的四边不算。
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
// 这里的边缘有多不清楚：半径 r 以内（两圈）透明度不上不下（既不是人也不是背景）的点占多少。苹果抠像拿不准的地方，过渡的那一片又宽又乱。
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
float digitMask(float d) {
    if (d < 0.5) return 31599.0;
    if (d < 1.5) return 11415.0;
    if (d < 2.5) return 29671.0;
    if (d < 3.5) return 29647.0;
    if (d < 4.5) return 23497.0;
    if (d < 5.5) return 31183.0;
    if (d < 6.5) return 31215.0;
    if (d < 7.5) return 29257.0;
    if (d < 8.5) return 31727.0;
    return 31695.0;
}
// 格子里这一点在不在字的笔画上（3×5 点阵，从左上角起一行一行，最高位是左上角；右边、下边各空一点当字距、行距）
float glyphAt(float2 f, float mask) {
    float gx = floor(f.x * 4.0), gy = floor(f.y * 6.0);
    if (gx > 2.0 || gy > 4.0) return 0.0;
    float bit = 14.0 - (gy * 3.0 + gx);
    return step(0.5, frac(mask / exp2(bit + 1.0)));
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 pix = image.Sample(textureSampler, v_in.uv);
    float th = radians(float(rotation_deg)), m = mirrored ? -1.0 : 1.0;
    float2 right = float2(cos(th) * m, -sin(th)), down = float2(sin(th) * m, cos(th));
    float2 p = v_in.uv * uv_size, s = float2(dot(p, right), dot(p, down));
    float t = elapsed_time;

    // 一、细边：贴在人外面窄窄一道淡绿（清楚的边缘只有这个）
    float4 base = pix;
    float margin = max(band_px, line_px) + 2.0;   // 摄像头画面四边那一圈不画：人被画面边截断的地方，抠像的透明度在那里乱跳
    if (p.x < margin || p.y < margin || p.x > uv_size.x - margin || p.y > uv_size.y - margin) return pix;
    if (line_px > 0.0 && pix.a < 0.5) { float l = edgeAt(p, line_px); if (l > 0.0) base = lerp(pix, float4(tint.rgb * 0.8, 1.0), l * line_strength); }

    // 二、不清楚的地方：一圈乱码小字，过渡越宽越厚
    float2 size = has_glyphs > 0.5 ? float2(char_px, char_px) : float2(char_px * 0.75, char_px);   // 字表的字是方的（和背景一样），点阵数字窄一点
    float2 cell = floor(s / size), c = (cell + 0.5) * size;
    float2 q = right * c.x + down * c.y;
    if (alphaAt(q) > 0.5) return base;   // 只画在人外面
    float fz = fuzzAt(q, band_px);
    float blur = smoothstep(0.08, 0.45, fz);
    // 边缘清楚的地方也留窄窄一圈稀稀的字（约一个字宽，好让字看得到），不清楚的地方越往外越厚、越密
    float e = edgeAt(q, max(line_px + 1.0, max(char_px * 1.2, band_px * fz * 1.6)));
    float weight = e * density * (0.35 + 0.65 * blur);
    if (weight <= 0.0) return base;
    float tick = fmod(floor(t * change + hash(cell) * 5.0), 4096.0);   // 换了第几次：限在一个小范围里，开多久都不会让随机数失准
    if (hash(cell * 0.913 + tick * 0.37) > weight) return base;
    float ink = 1.0;
    if (has_glyphs > 0.5) {
        // 和背景一样：大多是片假名、数字、符号（78%），掺一些汉字
        float idx = hash(cell * 1.7 + tick * 0.61) < 0.78 ? floor(hash(cell + tick) * glyph_base) : glyph_base + floor(hash(cell * 3.1 + tick) * glyph_han);
        float2 at = float2(fmod(idx, glyph_cols), floor(idx / glyph_cols));
        ink = glyphs.Sample(textureSampler, (at + frac(s / size)) / float2(glyph_cols, glyph_rows)).a;
        if (ink < 0.08) return base;
    } else {
        float mask = hash(cell * 1.7 + tick * 0.61) < 0.65 ? digitMask(floor(hash(cell + tick) * 10.0)) : floor(hash(cell * 3.1 + tick) * 32767.0);   // 大多是数字，掺一些乱码
        if (glyphAt(frac(s / size), mask) <= 0.0) return base;
    }
    float flow = frac(cell.y * 0.07 - t * fall + hash(float2(cell.x, 7.0)) * 3.0), b = pow(flow, 3.0);
    float3 col = lerp(tint.rgb * 0.35, tint.rgb * 0.85, b) + (b > 0.9 ? 0.2 : 0.0);
    // 多明显过了 100%：字（方块）全不透明以后再更亮，让最大值能比默认更显眼
    col *= 1.0 + max(strength - 1.0, 0.0) * 0.8;
    return lerp(base, float4(saturate(col), 1.0), saturate(strength) * ink);
}
