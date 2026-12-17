const test = require('node:test');
const assert = require('node:assert/strict');
const { standAfterAction, runWhenIdle, runCommandWhenIdle } = require('../src/services/actionSequence.cjs');
const { createManualMovementService } = require('../src/services/manualMovementService.cjs');
const busyError = () => Object.assign(new Error('busy'), { code: 'ROBOT_REJECTED', details: { reason: 'another action is still running', outcomeUnknown: true } });

test('stand waits only on the explicit action-player busy rejection and is accepted once', async () => {
  let calls = 0, waits = 0;
  const service = { async sendCommand(id, method, params) {
    assert.deepEqual(params, ['ActionGroups', 'stand_slow', 1]);
    if (++calls < 3) throw busyError();
  } };
  await standAfterAction(service, 'robot', { wait: async () => { waits++; } });
  assert.equal(calls, 3);
  assert.equal(waits, 2);
});

test('uncertain transport failures and other robot rejections are never retried', async () => {
  for (const error of [new Error('timeout'), Object.assign(new Error('missing stand file'), { code: 'ROBOT_REJECTED', details: { reason: 'action file does not exist' } })]) {
    let calls = 0;
    await assert.rejects(standAfterAction({ async sendCommand() { calls++; throw error; } }, 'robot'), error);
    assert.equal(calls, 1);
  }
});

test('stand wait is bounded and can be cancelled before sending a command', async () => {
  let calls = 0;
  const service = { async sendCommand() { calls++; throw busyError(); } };
  await assert.rejects(standAfterAction(service, 'robot', { attempts: 2, wait: async () => {} }), /two minutes/);
  assert.equal(calls, 2);
  await assert.rejects(standAfterAction(service, 'robot', { cancelled: () => true }), /stopped/);
  assert.equal(calls, 2);
});

test('the next direction waits for standing to finish and release cancels that wait', async () => {
  const calls = []; let released = false;
  const service = { async sendCommand(id, method, params) { calls.push(params); throw busyError(); } };
  await assert.rejects(runWhenIdle(service, 'robot', ['ActionGroups', 'left_move', 0], {
    wait: async () => { released = true; }, cancelled: () => released
  }), /stopped/);
  assert.equal(calls.length, 1); // no delayed movement starts after releasing the key
});

test('play-user waits for a running action to finish, runs PlayUserAction, then stands (mixed sequence)', async () => {
  const calls = [];
  let busyCount = 0;
  const service = createManualMovementService({
    commandService: {
      async sendCommand(id, method, params) {
        calls.push([method, params]);
        // Simulate previous action's stand_slow still running on first attempt,
        // and Test1 still running on first stand_slow attempt.
        if (method === 'PlayUserAction' && ++busyCount === 1) throw busyError();
        if (method === 'RunActionFrom' && params[1] === 'stand_slow' && ++busyCount === 3) throw busyError();
        return { ok: true };
      }
    },
    wait: async () => {},
    standOptions: { wait: async () => {} }
  });
  const result = await service.handle('robot', { action: 'play-user', token: 'seq-user-1', actionName: 'Test1' });
  assert.deepEqual(result, { standingRequested: true, action: 'Test1' });
  assert.deepEqual(calls, [
    ['PlayUserAction', ['Test1', 1]],
    ['PlayUserAction', ['Test1', 1]],
    ['RunActionFrom', ['ActionGroups', 'stand_slow', 1]],
    ['RunActionFrom', ['ActionGroups', 'stand_slow', 1]]
  ]);
  await assert.rejects(
    runCommandWhenIdle({ async sendCommand() { throw new Error('network down'); } }, 'robot', 'PlayUserAction', ['Test1', 1], { wait: async () => {} }),
    /network down/
  );
});
