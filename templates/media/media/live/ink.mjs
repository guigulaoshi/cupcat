// 直播台的画笔：主播在预览上画的笔画，按增量转给直播画面人前面那一层（/wall?front=1）画出来。只在内存里，不存盘。
// 坐标是画面宽、高的比例（0–1），粗细是画面宽的比例。
const LIMIT = { strokes: 300, points: 4000, batch: 400 }, COLOR = /^#[0-9a-f]{6}$/i;
const unit = v => Math.round(Math.max(0, Math.min(1, v)) * 1e4) / 1e4;

// cast：把这一次的变化推给开着的页面
export function createInk({ cast }) {
  let strokes = [];
  return {
    // 页面刚连上时给一次全部
    all: () => strokes,
    // draw：往 id 那一笔上接几个点（没有就新起一笔）；undo：撤最后一笔；clear：全擦掉。返回现在有几笔。
    apply(value) {
      if (value.op === 'draw') {
        const id = String(value.id || '').slice(0, 40);
        const points = Array.isArray(value.points) ? value.points.slice(0, LIMIT.batch).filter(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)).map(([x, y]) => [unit(x), unit(y)]) : [];
        if (!id || !points.length) throw new Error('这一笔是空的');
        let stroke = strokes.find(s => s.id === id);
        if (!stroke) {
          stroke = { id, color: COLOR.test(value.color) ? value.color : '#f6d36b', size: Math.max(.002, Math.min(.05, Number(value.size) || .01)), points: [] };
          strokes.push(stroke);
          if (strokes.length > LIMIT.strokes) strokes.shift();
        }
        const room = LIMIT.points - stroke.points.length;
        if (room <= 0) return strokes.length;
        const added = points.slice(0, room);
        stroke.points.push(...added);
        cast({ op: 'draw', id, color: stroke.color, size: stroke.size, points: added });
      } else if (value.op === 'undo') {
        const gone = strokes.pop();
        if (gone) cast({ op: 'undo', id: gone.id });
      } else if (value.op === 'clear') {
        strokes = [];
        cast({ op: 'clear' });
      } else throw new Error('不支持的操作');
      return strokes.length;
    },
  };
}
