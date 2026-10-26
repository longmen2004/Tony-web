module.exports = {
  echo: {
    category: "system",
    parameters: ["text"],
    resultFormat: "raw"
  },

  add: {
    category: "system",
    parameters: ["a", "b"],
    resultFormat: "raw"
  },

  NetWorkTest: {
    category: "system",
    parameters: [],
    resultFormat: "vendor-array",
    timeoutMs: 10000,
    notes: "Checks access to www.baidu.com. A successful RPC reply can still contain a false connectivity result."
  }
};
