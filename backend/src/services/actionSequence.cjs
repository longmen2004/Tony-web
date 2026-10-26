const { AppError } = require('../domain/errors.cjs');

// RunActionFrom replies when an action starts, not when it finishes. The robot
// explicitly rejects another action while its player is busy. Only that known
// rejection is safe to wait/recheck; uncertain network failures are never retried.
async function runWhenIdle(commandService, robotId, params, {
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  attempts = 1200,
  cancelled = () => false
} = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (cancelled()) throw new AppError('COMMAND_CANCELLED', 'Action sequence was stopped.', 409);
    try {
      await commandService.sendCommand(robotId, 'RunActionFrom', params);
      return;
    } catch (error) {
      if (error.code !== 'ROBOT_REJECTED' || error.details?.reason !== 'another action is still running') throw error;
      await wait(100);
    }
  }
  throw new AppError('ACTION_FINISH_TIMEOUT', `Action is still running; ${params[1]} was not accepted within two minutes.`, 504);
}

async function standAfterAction(commandService, robotId, options) {
  await runWhenIdle(commandService, robotId, ['ActionGroups', 'stand_slow', 1], options);
  return { standingRequested: true };
}

module.exports = { standAfterAction, runWhenIdle };
