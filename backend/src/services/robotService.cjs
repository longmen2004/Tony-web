const defaultRepository = require("../repositories/robotRepository.cjs");
const discoverRobots = require("../discover.cjs");

function createRobotService({ repository = defaultRepository, discover = discoverRobots, now = Date.now } = {}) {
  let pending;
  let lastScanAt = null;
  let lastError = null;
  function discoverAndSaveRobots() {
    if (pending) return pending;
    pending = Promise.resolve().then(discover).then(robots => {
      for (const robot of robots) repository.saveRobot(robot);
      lastScanAt = new Date(now()).toISOString();
      lastError = null;
      return repository.getAllRobots();
    }).catch(error => {
      lastError = error.message;
      throw error;
    }).finally(() => { pending = undefined; });
    return pending;
  }
  function getState() {
    return { scanning: Boolean(pending), lastScanAt, lastError };
  }
  function waitForScan() {
    return pending ? pending.catch(() => {}) : Promise.resolve();
  }
  return { discoverAndSaveRobots, getState, waitForScan };
}

module.exports = { ...createRobotService(), createRobotService };
