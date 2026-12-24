import test from 'node:test';
import assert from 'node:assert/strict';
import { Bot, botLoadout } from '../shared/ai.ts';
import { World } from '../shared/world.ts';
import { NO_INPUT, type Input } from '../shared/robot.ts';
import { RULESETS } from '../shared/rules.ts';

for (const team of [0, 1] as const) {
  test('随机靶机在两套规则下持续移动，始终不发弹 team=' + team, () => {
    const endpoints = new Set<string>();
    for (const rules of Object.values(RULESETS)) for (const seed of [1, 23, 1234]) {
      const load = botLoadout('target');
      const world = new World(rules, [load, load], seed);
      const bot = new Bot(team, 'target', seed);
      const robot = world.robots[team];
      const inputs: [Input, Input] = [{...NO_INPUT}, {...NO_INPUT}];
      let travel = 0;
      world.start();
      for (let i = 0; i < 120 * 120; i++) {
        const { x, y } = robot;
        inputs[team] = bot.think(world.robots, world.t, rules, load, true);
        assert.equal(inputs[team].fire, false);
        world.step(inputs);
        assert.equal(world.balls.length, 0);
        travel += Math.hypot(robot.x - x, robot.y - y);
        if (i === 1200) endpoints.add([robot.x.toFixed(2), robot.y.toFixed(2)].join(','));
      }
      console.log({team,seed,travel});
      assert.ok(travel > 20);
    }
    assert.ok(endpoints.size >= 3);
  });
}
