// src/auth/requestContext.js — the signed-in user for the current request, available
// to services (audit logging) without threading it through every call.
'use strict';
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

// Mount after requireAuth so req.user is set.
function bindRequestUser(req, _res, next) {
  als.run({ user: req.user || null }, next);
}

// Identity recorded in audit rows; null outside a signed-in request (scripts, startup).
function currentActor() {
  return als.getStore()?.user?.email || null;
}

module.exports = { bindRequestUser, currentActor };
