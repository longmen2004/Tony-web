const { AppError } = require('../domain/errors.cjs');

// Only these explicit busy rejections from the Pi's action player are safe to
// wait/recheck; uncertain network failures or other rejections are never retried.
function isActionBusyError(error) {
  if (error?.code !== 'ROBOT_REJECTED') return false;
  const reason = String(error.details?.reason || '').trim().toLowerCase();
  return reason === 'another action is still running'
    || reason === 'a user action is already running'
    || reason === 'user action is still running';
}

// RunActionFrom and PlayUserAction reply when an action starts, not when it finishes.
// The robot explicitly rejects another action while its player is busy.
async function runCommandWhenIdle(commandService, robotId, method, params, {
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  attempts = 1200,
  cancelled = () => false,
  actionLabel
} = {}) {
  const label = actionLabel || (method === 'PlayUserAction' ? params[0] : params[1]) || method;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (cancelled()) throw new AppError('COMMAND_CANCELLED', 'Action sequence was stopped.', 409);
    try {
      await commandService.sendCommand(robotId, method, params);
      return;
    } catch (error) {
      if (!isActionBusyError(error)) throw error;
      await wait(100);
    }
  }
  throw new AppError('ACTION_FINISH_TIMEOUT', `Action is still running; ${label} was not accepted within two minutes.`, 504);
}

async function runWhenIdle(commandService, robotId, params, options) {
  return runCommandWhenIdle(commandService, robotId, 'RunActionFrom', params, options);
}

async function standAfterAction(commandService, robotId, options) {
  await runWhenIdle(commandService, robotId, ['ActionGroups', 'stand_slow', 1], options);
  return { standingRequested: true };
}

module.exports = { standAfterAction, runWhenIdle, runCommandWhenIdle };
