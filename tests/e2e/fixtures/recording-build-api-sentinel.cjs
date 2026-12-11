const Module = require('node:module');
const path = require('node:path');
const originalLoad = Module._load;
// This preload runs only in the isolated renderer BUILD process. Runtime API
// processes use the memory-pinned launcher; they never install this sentinel.
Module._load = function (request, parent, isMain) {
  const candidate = request.startsWith('.') && parent?.filename ? path.resolve(path.dirname(parent.filename), request) : request;
  if (/(?:^|[\\/])apps[\\/]api[\\/]src[\\/](?:database|db[\\/]connection|firebasePublisher)(?:\.js)?$/.test(candidate)
    || /^(?:firebase-admin|@google-cloud\/firestore)(?:\/|$)/.test(request)) {
    throw Error('API data-store/provider imports are blocked during an isolated renderer build.');
  }
  return originalLoad.call(this, request, parent, isMain);
};
