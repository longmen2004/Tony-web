const { AppError } = require("../domain/errors.cjs");

function createRobotRepository({ now = Date.now, ttlMs = 30000 } = {}) {
  const robots = new Map();
  function saveRobot(robot) {
    let record = robots.get(robot.id);
    if (!record) {
      record = { id: robot.id, addresses: new Map(), health: null };
      robots.set(robot.id, record);
    }
    record.model = robot.model;
    record.version = robot.version;
    const previousSeen = record.addresses.get(robot.ip);
    if (previousSeen === undefined || now() - previousSeen > ttlMs) record.health = null;
    record.addresses.set(robot.ip, now());
  }
  function activeAddresses(record) {
    return [...record.addresses].filter(([, seen]) => now() - seen <= ttlMs);
  }
  function view(record) {
    const active = activeAddresses(record);
    const latest = [...record.addresses].sort((a, b) => b[1] - a[1])[0];
    const conflictIds = [...robots.values()].filter(other => other.id !== record.id &&
      activeAddresses(other).some(([ip]) => active.some(([own]) => own === ip))).map(other => other.id);
    const conflict = active.length > 1 || conflictIds.length > 0;
    return {
      id: record.id, model: record.model, version: record.version,
      ip: conflict ? null : (active[0]?.[0] || latest[0]),
      ips: active.map(([ip]) => ip),
      online: active.length > 0,
      status: conflict ? "conflict" : active.length ? "online" : "stale",
      conflictIds,
      lastSeen: new Date(Math.max(...record.addresses.values())).toISOString(),
      apiHealth: record.health ? { ...record.health } : null
    };
  }
  function getRobot(id) {
    const record = robots.get(id);
    return record ? view(record) : undefined;
  }
  function getAllRobots() {
    return [...robots.values()].map(view).sort((a, b) => a.id.localeCompare(b.id));
  }
  function requireRobot(id) {
    const robot = getRobot(id);
    if (!robot) throw new AppError("ROBOT_NOT_FOUND", "Robot not found; run discovery first", 404);
    if (robot.status === "conflict") throw new AppError("IDENTITY_CONFLICT", "Robot identity is advertised at conflicting addresses", 409);
    if (!robot.online) throw new AppError("ROBOT_STALE", "Robot has not been seen recently; run discovery again", 503);
    return robot;
  }
  function setHealth(id, health) {
    const record = robots.get(id);
    if (record) record.health = { ...health, checkedAt: new Date(now()).toISOString() };
  }
  return { saveRobot, getRobot, getAllRobots, requireRobot, setHealth };
}

module.exports = { ...createRobotRepository(), createRobotRepository };
