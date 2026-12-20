// 上电视：上下两台老式显像管电视，下面那台里是人，上面那台放话题；人也要有显像管的弯曲、错位和质感。开了“上电视”时挂在摄像头上。人被缩进下面那台电视的屏幕（obs.mjs 的 slot），这一层把人做成显像管里的画面：
// 屏幕鼓出来的弯曲（边上往里收）、一条条扫描线、红蓝错开的色边、时不时一截画面横着错位、偶尔整幅抖一下，四角压暗；
// 颜色像老显像管电视：颜色更艳、黑的发青灰、亮的地方晕开一点、一竖条一竖条的红绿蓝荧光点；屏幕外面（取景框以外）整片透明，交给电视机壳去挡。
// bx0…by1 是取景框在摄像头原画面上的位置（0–1，服务每次摆摄像头时写进来）；turned 是摄像头转了 90°/270°（扫描线、错位要按屏幕上的横向）。

uniform float warp<
    string label = "屏幕弯曲";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 0.4;
    float step = 0.01;
> = 0.14;
uniform float lines<
    string label = "扫描线";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.3;
uniform float glitch<
    string label = "信号干扰";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.0;   // 默认不错位、不抖，免得看着像跳帧；要的话在设置里拉上来
uniform float fringe<
    string label = "色边";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.5;
uniform float tube<
    string label = "显像管色调";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.75;
uniform float bx0 = 0.0;
uniform float by0 = 0.0;
uniform float bx1 = 1.0;
uniform float by1 = 1.0;
uniform float turned = 0.0;

float rnd(float x)
{
    return frac(sin(x * 12.9898) * 43758.5453);
}

float4 mainImage(VertData v_in) : TARGET
{
    float2 lo = float2(bx0, by0), hi = float2(bx1, by1), span = hi - lo;
    float2 q = (v_in.uv - lo) / span * 2.0 - 1.0;              // 取景框里：-1 到 1
    if (abs(q.x) > 1.0 || abs(q.y) > 1.0) return float4(0.0, 0.0, 0.0, 0.0);
    float r2 = dot(q, q);
    float2 w = q * (1.0 + warp * r2) / (1.0 + warp);           // 显像管鼓出来：中间放大、边上往里收；除以 (1+warp)，四条边的正中正好到框边（只有四个角多出一点，被电视机壳的圆角挡住）
    w = clamp(w, -1.0, 1.0);   // 鼓到框外的地方取框边上的画面：人一直铺到屏幕外沿，切口交给电视机壳的弧形屏幕边去挡；这里要是透明，弧形屏幕边里面会露一道黑
    // 屏幕上的横、竖（摄像头转了 90° 时原画面的 y 是屏幕上的横向）
    float sy = turned > 0.5 ? w.x : w.y;
    float t = elapsed_time;
    // 信号干扰：一截一截的横条偶尔往旁边错一下；每隔几秒整幅上下抖一下
    float row = floor((sy * 0.5 + 0.5) * 36.0), tick = floor(t * 9.0);
    float n = rnd(row * 7.13 + tick * 1.37);
    float shift = n > 1.0 - glitch * 0.18 ? (rnd(row + tick) - 0.5) * 0.18 * glitch : 0.0;
    float jolt = rnd(floor(t * 1.3)) > 1.0 - glitch * 0.35 ? (rnd(floor(t * 24.0)) - 0.5) * 0.06 * glitch : 0.0;
    float2 off = turned > 0.5 ? float2(jolt, shift) : float2(shift, jolt);
    float2 uv = lo + (w * 0.5 + 0.5 + off) * span;
    // 色边：红、蓝沿屏幕横向各错一点
    float2 ca = (turned > 0.5 ? float2(0.0, 1.0) : float2(1.0, 0.0)) * span * 0.006 * fringe * (0.6 + r2);
    float4 g = image.Sample(textureSampler, uv);
    float red = image.Sample(textureSampler, uv + ca).r, blue = image.Sample(textureSampler, uv - ca).b;
    float3 col = float3(red, g.g, blue);
    // 扫描线：按屏幕上的高度，每两三个像素一条暗线
    float px = (turned > 0.5 ? span.x / uv_pixel_interval.x : span.y / uv_pixel_interval.y) * 0.5;
    float scan = 0.5 + 0.5 * cos((sy * 0.5 + 0.5) * px * 3.14159 * 0.9);
    col *= 1.0 - lines * 0.38 * scan;
    // 显像管的色调：亮处向四周晕一点（取四个邻点的亮）、颜色更艳、暗处偏青灰（荧光屏的底色）、整体偏一点冷，再加一竖条一竖条的红绿蓝荧光点
    float2 o4 = uv_pixel_interval * 3.0;
    float3 glow = (image.Sample(textureSampler, uv + float2(o4.x, 0)).rgb + image.Sample(textureSampler, uv - float2(o4.x, 0)).rgb
                 + image.Sample(textureSampler, uv + float2(0, o4.y)).rgb + image.Sample(textureSampler, uv - float2(0, o4.y)).rgb) * 0.25;
    col = lerp(col, max(col, glow * 1.05), tube * 0.5);
    float l = dot(col, float3(0.299, 0.587, 0.114));
    col = lerp(col, lerp(float3(l, l, l), col, 1.35), tube);                          // 颜色更艳
    col = lerp(col, col * float3(0.92, 1.0, 1.06) + float3(0.02, 0.05, 0.06) * (1.0 - l), tube);   // 偏冷、暗处发青灰
    float sx = (turned > 0.5 ? v_in.uv.y / uv_pixel_interval.y : v_in.uv.x / uv_pixel_interval.x);
    float k = frac(sx / 3.0);
    float3 mask = k < 0.333 ? float3(1.0, 0.82, 0.82) : k < 0.666 ? float3(0.82, 1.0, 0.82) : float3(0.82, 0.82, 1.0);
    col *= lerp(float3(1.0, 1.0, 1.0), mask, tube * 0.6);                               // 荧光点
    col = col * 1.12 + 0.02;                                   // 显像管的亮、微微发光
    col *= 1.0 - 0.45 * smoothstep(0.55, 1.6, r2);             // 四角压暗
    return float4(saturate(col), g.a);
}
