// 场景补光：人身上的光跟着背景动，舞台聚光灯扫来扫去时脸上的颜色也跟着变。
// 舞台、仙侠、星空三套里开（服务按特效开关）。背景那一页（wall.js 的 sceneLight）每十分之一秒从正在放的背景视频里量一次左边、右边的光是什么颜色、整体多亮，
// 经服务写进这一层的 lr…rb、amb（obs.mjs 的 light）：人被染上背景的光色（左半身照左边的光、右半身照右边的光），明暗跟着背景走，边上再加一圈同色的轮廓光。
// 舞台光束扫过去，脸上的颜色跟着一会紫一会蓝。

uniform float strength<
    string label = "光色多浓";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.55;
uniform float level<
    string label = "明暗跟背景";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.0;
    float step = 0.05;
> = 0.5;
uniform float rim<
    string label = "轮廓光";
    string widget_type = "slider";
    float minimum = 0.0;
    float maximum = 1.5;
    float step = 0.05;
> = 0.7;
// 下面这几个由服务一直在写（背景视频里量出来的），不在直播台上调
uniform float lr = 1.0;
uniform float lg = 1.0;
uniform float lb = 1.0;
uniform float rr = 1.0;
uniform float rg = 1.0;
uniform float rb = 1.0;
uniform float amb = 0.5;

float3 hue(float3 c)
{
    float m = max(max(c.r, c.g), max(c.b, 0.03));
    return c / m;
}

float4 mainImage(VertData v_in) : TARGET
{
    float4 c = image.Sample(textureSampler, v_in.uv);
    if (c.a <= 0.002) return c;
    float3 L = hue(float3(lr, lg, lb)), R = hue(float3(rr, rg, rb));
    float3 side = lerp(L, R, smoothstep(0.2, 0.8, v_in.uv.x));
    float3 lit = c.rgb * lerp(float3(1.0, 1.0, 1.0), side, strength);
    lit *= lerp(1.0, clamp(0.6 + amb * 1.1, 0.6, 1.15), level);
    // 轮廓光：透明度在附近掉下去的地方（人的边上）加一圈背景的光色
    float2 o = uv_pixel_interval * 7.0;
    float a = min(min(image.Sample(textureSampler, v_in.uv + float2(o.x, 0)).a, image.Sample(textureSampler, v_in.uv - float2(o.x, 0)).a),
                  min(image.Sample(textureSampler, v_in.uv + float2(0, o.y)).a, image.Sample(textureSampler, v_in.uv - float2(0, o.y)).a));
    float edge = saturate(c.a - a);
    lit += side * edge * rim * (0.35 + amb * 0.65);
    return float4(saturate(lit), c.a);
}
