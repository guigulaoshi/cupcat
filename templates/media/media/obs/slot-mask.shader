// 框外透明（比如报纸特效里人只在照片框里；不用前景整张报纸挖洞去盖伸出框的肩膀，那样会把话题也盖没）：
// 特效给了人一块地方时开（服务按版面开关），取景框以外的画面整片透明，人就只在那一块里，别的什么都不挡。
// bx0…by1 是取景框在摄像头原画面上的位置（0–1，服务每次摆摄像头时写进来，和上电视那一层同一套）。

uniform float bx0 = 0.0;
uniform float by0 = 0.0;
uniform float bx1 = 1.0;
uniform float by1 = 1.0;
uniform float circle = 0.0;   // 1：圆形切口（魔镜的圆镜），取景框里内切的那个圆（框是正方形时就是正圆），边上柔一点点

float4 mainImage(VertData v_in) : TARGET
{
    if (v_in.uv.x < bx0 || v_in.uv.x > bx1 || v_in.uv.y < by0 || v_in.uv.y > by1) return float4(0.0, 0.0, 0.0, 0.0);
    float4 c = image.Sample(textureSampler, v_in.uv);
    if (circle > 0.5) {
        float2 q = (v_in.uv - float2(bx0 + bx1, by0 + by1) * 0.5) / (float2(bx1 - bx0, by1 - by0) * 0.5);
        c.a *= 1.0 - smoothstep(0.985, 1.0, length(q));
    }
    return c;
}
