/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const Module = require("node:module");
const path = require("node:path");

const compiledSrcRoot = path.resolve(
  __dirname,
  "..",
  ".next",
  "test-dist",
  "src",
);

const originalResolveFilename = Module._resolveFilename;

Module._resolveFilename = function resolveWithAlias(request, parent, isMain, options) {
  if (typeof request === "string" && request.startsWith("@/")) {
    const mapped = path.join(compiledSrcRoot, request.slice(2));
    return originalResolveFilename.call(this, mapped, parent, isMain, options);
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};
