// 抠像边缘的风格：每套特效的人物边缘按这套的画法风格化（黑白是素描、上电视是显像管的错位感），目的只是遮住抠得不完美的边，
// 不是额外加一个特效，所以不能喧宾夺主。只动人边上那一窄条（透明度在附近有变化的地方），
// 让抠得不齐的边看起来像这套特效本来的画法；人身上、背景都不动。默认都很轻。服务按特效写 style 和颜色（obs.mjs 的 edgeStyle）：
// 1 素描（黑白）：边上带铅笔排线、边缘不规则地淡掉；2 显像管（上电视）：边上一条条扫描线似的过渡、一点红蓝色边；3 网点（旧报纸）：边上散成小圆点；
// 4 柔光（舞台、仙侠、星空）：边上往外晕一圈这套场景的光色；5 胶片（90年代）：边上像颗粒一样淡掉；6 粉笔（博主小讲堂）：边上一点粉笔灰。

uniform float amount<
    string label = "边缘风格多重";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.55;
uniform float width<
    string label = "边缘多宽";
    string widget_type = "slider";
    float minimum = 1.0;
    float maximum = 16.0;
    float step = 0.5;
> = 6.0;
uniform float style = 0.0;
uniform float opacity = 1.0;   // 整个人的不透明度（星空那套是 0.8，人半透明地融进星空）
uniform float cr = 1.0;
uniform float cg = 1.0;
uniform float cb = 1.0;

float hash(float2 p)
{
    return frac(sin(dot(p, float2(127.1, 311.7))) * 43758.5453);
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = image.Sample(textureSampler, v_in.uv);
    float2 r = uv_pixel_interval * width;
    // 附近八个方向的透明度：最大减最小就是“离边多近”
    float mn = c.a, mx = c.a, s;
    s = image.Sample(textureSampler, v_in.uv + float2(r.x, 0)).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv - float2(r.x, 0)).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv + float2(0, r.y)).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv - float2(0, r.y)).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv + r * 0.7071).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv - r * 0.7071).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv + float2(r.x, -r.y) * 0.7071).a; mn = min(mn, s); mx = max(mx, s);
    s = image.Sample(textureSampler, v_in.uv + float2(-r.x, r.y) * 0.7071).a; mn = min(mn, s); mx = max(mx, s);
    float band = saturate(mx - mn) * amount;
    if (band < 0.01 || style < 0.5) return float4(c.rgb, c.a * opacity);
    float2 p = v_in.uv / uv_pixel_interval;
    float3 col = c.rgb;
    float a = c.a;
    float3 tint = float3(cr, cg, cb);
    if (style < 1.5) {
        // 素描：沿 45° 的铅笔排线，线上压暗成石墨灰，边缘随排线和噪点不规则地淡掉
        float hatch = abs(frac((p.x + p.y) / 5.0) - 0.5) * 2.0;
        float stroke = hatch < 0.35 ? 1.0 : 0.0;
        float n = hash(floor(p / 3.0));
        col = lerp(col, float3(0.18, 0.18, 0.18), band * stroke * 0.7);
        a *= 1.0 - band * (0.35 + 0.5 * n) * (1.0 - stroke * 0.5);
    } else if (style < 2.5) {
        // 显像管：边上按一行一行的扫描线淡掉，加一点红蓝色边
        float line = 0.5 + 0.5 * sin(p.y * 1.4);
        a *= 1.0 - band * 0.7 * line;
        col += band * float3(0.12, -0.03, 0.16) * (0.5 + line);
    } else if (style < 3.5) {
        // 网点：边上那一条变成一个个小圆点（点的大小照透明度），像报纸印出来的边
        float d = length(frac(p / 5.0) - 0.5) * 2.0;
        float dot2 = d < c.a * 1.1 ? 1.0 : 0.0;
        a = lerp(a, a * dot2, saturate(band * 1.6));
    } else if (style < 4.5) {
        // 柔光：边里面染一点场景的光色，边外面晕出一圈同色的淡光
        col = lerp(col, max(col, tint), band * 0.45);
        float halo = band * mx * 0.4 * (1.0 - c.a);
        if (halo > a * 0.5) return float4(lerp(col, tint, 1.0 - c.a), max(a, halo) * opacity);
    } else if (style < 5.5) {
        // 胶片：边上像颗粒一样一点点淡掉（颗粒每帧都变一点）
        float n = hash(floor(p / 2.0) + floor(fmod(elapsed_time, 60.0) * 12.0));
        a *= 1.0 - band * 0.8 * n;
    } else {
        // 粉笔：边上散一点白色的粉笔灰
        float n = hash(floor(p / 2.0));
        col = lerp(col, float3(0.92, 0.92, 0.88), band * 0.35 * n);
        a *= 1.0 - band * 0.45 * (1.0 - n);
    }
    return float4(saturate(col), saturate(a) * opacity);
}
