const defaultRepository = require("../repositories/robotRepository.cjs");
const discoverRobots = require("../discover.cjs");

function createRobotService({ repository = defaultRepository, discover = discoverRobots, now = Date.now } = {}) {
  const pending = new Map();
  let lastScanAt = null;
  let lastError = null;
  // LAN broadcast and each targeted address have separate slots. Identical scans
  // share work; a targeted lookup never receives an in-flight broadcast result.
  function discoverAndSaveRobots(scan = {}) {
    const key = scan.address ? `address:${scan.address}` : 'broadcast';
    if (pending.has(key)) return pending.get(key);
    const work = Promise.resolve().then(() => discover(scan)).then(robots => {
      for (const robot of robots) repository.saveRobot(robot);
      lastScanAt = new Date(now()).toISOString();
      lastError = null;
      return repository.getAllRobots();
    }).catch(error => {
      lastError = error.message;
      throw error;
    }).finally(() => { if (pending.get(key) === work) pending.delete(key); });
    pending.set(key, work);
    return work;
  }
  function getState() {
    return { scanning: pending.size > 0, activeScans: [...pending.keys()], lastScanAt, lastError };
  }
  function waitForScan() {
    return pending.size ? Promise.allSettled([...pending.values()]).then(() => undefined) : Promise.resolve();
  }
  return { discoverAndSaveRobots, getState, waitForScan };
}

module.exports = { ...createRobotService(), createRobotService };
