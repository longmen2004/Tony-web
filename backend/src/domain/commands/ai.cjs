module.exports = {
  SetAPIKey: {
    category: "ai",
    parameters: ["apiKey"],
    resultFormat: "vendor-array",
    sensitive: true
  },
  SetLLMKey: {
    category: "ai",
    parameters: ["apiKey"],
    resultFormat: "vendor-array",
    sensitive: true
  },
  SetVLLMKey: {
    category: "ai",
    parameters: ["apiKey"],
    resultFormat: "vendor-array",
    sensitive: true
  },
  GetAPIKey: {
    category: "ai",
    parameters: [],
    resultFormat: "vendor-array",
    sensitive: true,
    notes: "Returns stored API keys. Treat the response as secret."
  }
};
