import { strict as assert } from 'node:assert';
import test from 'node:test';
import { endpoints } from '../../src/features/views/endpoints.ts';

test('卡片交换相对位置后，线从相邻边进出，不穿过起点或终点', () => {
  for (const [x, y] of [[0, 140], [0, -140], [220, 0], [-220, 0], [-220, 100], [320, -180], [30, -120]]) {
    const start = { x: 0, y: 0 }, end = { x, y };
    const [a, b] = endpoints(start, end);
    assert.ok((b.x - a.x) * x + (b.y - a.y) * y > 0);
    for (let i = 0; i <= 50; i++) {
      for (const p of [start, end]) {
        const dx = Math.abs(a.x * (1 - i / 50) + b.x * i / 50 - p.x);
        const dy = Math.abs(a.y * (1 - i / 50) + b.y * i / 50 - p.y);
        assert.ok(dx >= 84 || dy >= 32);
      }
    }
  }
});
