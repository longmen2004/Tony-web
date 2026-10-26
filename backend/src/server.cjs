const http = require("node:http");

function createWebServer(handler) {
  return http.createServer({ requestTimeout: 20000, headersTimeout: 5000, keepAliveTimeout: 5000 }, handler);
}

module.exports = createWebServer;
